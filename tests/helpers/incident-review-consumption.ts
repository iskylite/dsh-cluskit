import {Context} from '@deepseek-ai/cordis'
import {join} from 'node:path'
import {chmodSync,writeFileSync,mkdirSync} from 'node:fs'
import {expect,vi} from 'vitest'
import {apply as bootStore,TaskControl,type OpsStore,acquireRuntimeOwner,AssistantIdentity,OpsDatabase} from '../../packages/plugin-ops-store/src/index.ts'
import {ReplayEval} from '../../packages/plugin-rsi-eval/src/replay-eval.ts'
import {installReplay,bindExperienceOwner,startExperienceConsumer} from '../../packages/plugin-rsi-eval/src/replay-host.ts'

const tick=()=>new Promise<void>(resolve=>setImmediate(resolve))
/** Each case gets an independent copy of the same owner-closed SQLite fact,
 * not a synthetic acceptance or a test-only consumer. */
export async function assertIncidentConsumption(f:{db:OpsDatabase;root:string;targetRef:string},privateStrings:string[]){
 const snapshot=(name:string)=>{
  const home=join(f.root,name),file=join(home,'cluskit','ops.db')
  mkdirSync(join(home,'cluskit'),{mode:0o700,recursive:true})
  f.db.vacuumInto(file)
  return {home,file}
 }
 const pending=(db:OpsDatabase)=>db.readTx(d=>d.prepare(`SELECT e.*,s.source_key,s.source_json FROM experience_candidates e
   LEFT JOIN rsi_candidate_sources s USING(candidate_id) WHERE e.source_kind='incident_recovery_review' ORDER BY e.rowid`).all())
 const run=async(db:OpsDatabase,home:string,fail=false)=>{
  const owner=acquireRuntimeOwner(home,'daemon'),warn=vi.fn()
  try{
   const consumer=startExperienceConsumer(db,owner,warn)
   try{await tick()}finally{consumer.close()}
   expect(warn).toHaveBeenCalledTimes(fail?1:0)
  }finally{owner.close()}
 }
 const {home,file}=snapshot('restart')
 const db=new OpsDatabase(file,false)
 const model=vi.fn(async()=>{throw Error('no model allowed')})
 const counts=(db:OpsDatabase)=>db.readTx(tx=>['skill_bundles','skill_proposals','skill_evaluation_runs','ops_operations','router_epochs']
   .map(t=>tx.prepare('SELECT count(*) n FROM '+t).get()!.n))
 const before=counts(db)
 const first=await (async()=>{
  try{
   for(const role of ['ui','embedded','daemon'] as const){
    const svc=new ReplayEval({controlPlane:{role},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)},model,join(home,'private-skills'))
    try{svc.syncAccepted();expect(pending(db)).toEqual([])}finally{svc.close()}
   }
   await run(db,home)
   const rows=pending(db)
   expect(rows).toHaveLength(1)
   const row=rows[0]!,event=db.readTx(d=>d.prepare('SELECT * FROM incident_recovery_review_events').get()!)
   expect(row).toMatchObject({status:'pending',counter_artifact_id:null,source_key:'incident-recovery:'+event.event_key,
     source_json:JSON.stringify({kind:'incident_recovery_review',version:1,scope:'node',generation:1,sourceSha256:event.source_sha256})})
   expect(String(row.draft_skill_md)).toContain(String(event.source_sha256))
   expect(String(row.draft_skill_md)).toContain('业务探针失败')
   expect(Buffer.byteLength(String(row.draft_skill_md))).toBeLessThanOrEqual(32768)
   for(const value of privateStrings)expect(JSON.stringify(row)).not.toContain(value)
   const ui=new ReplayEval({controlPlane:{role:'ui'},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db)},model,join(home,'private-skills'))
   try{
    expect(ui.listReplay().candidates.some(c=>c.candidateId===row.candidate_id)).toBe(false)
    ui.bindEvalPolicy({revision:1,provider:'fixture',model:'fake'})
    expect(()=>ui.createProposal({candidateId:String(row.candidate_id),skillId:'review',draftMarkdown:String(row.draft_skill_md),
      suiteId:'unused',expectedPolicyRevision:2})).toThrow('rsi_incident_review_draft_only')
   }finally{ui.close()}
   expect(counts(db)).toEqual(before)
   expect(model).not.toHaveBeenCalled()
   return rows
  }finally{db.close()}
 })()
 const reopened=new OpsDatabase(file,false)
 try{
  await run(reopened,home)
  expect(pending(reopened)).toEqual(first)
  expect(counts(reopened)).toEqual(before)
 }finally{reopened.close()}

 // Production embedded boot must supply the live lease without a test-side bind.
 {
  const {home,file}=snapshot('embedded-host'),ctx=new Context(),prior=process.env.DSH_HOME
  chmodSync(file,0o600)
  writeFileSync(join(home,'cluskit','instance.key'),Buffer.alloc(32,1),{mode:0o600})
  process.env.DSH_HOME=home
  try{
   await ctx.plugin({name:'embedded-store',apply:bootStore})
   ctx.provide('llm',{prepareCall:model} as unknown as Context['llm'])
   const candidates=()=>ctx.cluskitDb.readTx(d=>d.prepare("SELECT status FROM experience_candidates WHERE source_kind='incident_recovery_review'").all())
   expect(candidates()).toEqual([])
   await ctx.plugin({name:'embedded-replay',inject:['cluskitDb','llm'],apply(scope:Context){
    installReplay(scope,join(home,'private-skills'),()=>{throw Error('no model allowed')})
   }})
   await tick()
   expect(candidates()).toEqual([{status:'pending'}])
  }finally{await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior}
 }
 // Profile-enabled installation must use the same live owner and consume
 // through the Cordis effect, without a second observer or a model call.
 {
  const {home,file}=snapshot('profile'),db=new OpsDatabase(file,false)
  const owner=acquireRuntimeOwner(home,'daemon'),ctx=new Context(),signal=vi.fn()
  try{
   const store:OpsStore={controlPlane:{role:'daemon'},readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),
    getRuntimeState:db.getRuntimeState.bind(db),onWriteCommit:db.onWriteCommit.bind(db),tasks:new TaskControl(db),
    releaseQuarantine:()=>{throw Error('not allowed')}}
   expect(()=>bindExperienceOwner(store,{...owner})).toThrow('runtime_owner_required')
   expect(()=>bindExperienceOwner({...store,controlPlane:{role:'ui'}},owner)).toThrow('experience_consumer_not_available')
   bindExperienceOwner(store,owner)
   ctx.provide('cluskitDb',store)
   ctx.provide('llm',{prepareCall:signal} as unknown as Context['llm'])
   await ctx.plugin({name:'test-rsi-effect',inject:['cluskitDb','llm'],apply(scope:Context){
     installReplay(scope,join(home,'private-skills'),()=>{throw Error('no model allowed')})
   }})
   expect(()=>startExperienceConsumer(db,owner,signal)).toThrow('experience_consumer_not_available')
   await tick()
   expect(pending(db).map(r=>r.status)).toEqual(['pending'])
   expect(signal).not.toHaveBeenCalled()
   expect(counts(db)).toEqual(before)
   await ctx.fiber.dispose()
   const rebound=startExperienceConsumer(db,owner,signal)
   try{await tick();expect(pending(db)).toHaveLength(1)}finally{rebound.close()}
  }finally{await ctx.fiber.dispose();owner.close();db.close()}
 }

 for(const scenario of ['quarantine','rebind','contract','drift','physical','incomplete','raw','stamp','missing','partial','batch'] as const){
  const {home,file}=snapshot(scenario),db=new OpsDatabase(file,false)
  try{
   if(scenario==='quarantine'){
    db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2,recovery_quarantine=1'))
    await run(db,home);expect(pending(db)).toEqual([])
    db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0'))
   }else if(scenario==='rebind'){
    new AssistantIdentity(db).rebind({sessionId:'owner-session',targetSessionId:'owner-new',expectedRevision:1,requestKey:'move',cutoff:10})
   }else if(scenario==='contract'){
    db.writeTx(d=>d.exec("UPDATE tasks SET control_revision=control_revision+1 WHERE task_kind='incident'"))
   }else if(scenario==='drift'){
    db.writeTx(d=>d.prepare(`INSERT INTO asset_drift_events SELECT 'changed',?,'hardware_changed','local',created_at+1,created_at+1 FROM incident_recovery_review_events`).run(f.targetRef))
   }else if(scenario==='physical'){
    db.writeTx(d=>d.prepare("UPDATE ops_assets SET physical_key='replacement' WHERE object_ref=?").run(f.targetRef))
   }else if(scenario==='incomplete'){
    db.writeTx(d=>d.exec("CREATE TEMP VIEW serving_observations AS SELECT rowid AS rowid,* FROM main.serving_observations WHERE outcome<>'healthy'"))
   }else if(scenario==='raw'){
    db.writeTx(d=>d.exec(`CREATE TEMP VIEW serving_observations AS SELECT rowid AS rowid,observation_id,serving_plan_id,object_ref,
     kind,CASE WHEN outcome='unhealthy' THEN json_set(source_json,'$.result.raw.extra','unexpected') ELSE source_json END AS source_json,
     digest,observed_at,recorded_at,outcome FROM main.serving_observations`))
   }else if(scenario==='stamp'){
    db.writeTx(d=>d.exec(`CREATE TEMP VIEW incident_recovery_review_events AS SELECT event_key,kind,version,close_digest,generation,
     binding_revision,assistant_sha256,physical_key_sha256,asset_revision,contract_revision,contract_sha256,control_revision,
     source_sha256,lower(hex(zeroblob(32))) AS trigger_sha256,created_at FROM main.incident_recovery_review_events`))
   }else if(scenario==='missing'){
    // Simulate an incomplete read projection without deleting an actual task.
    db.writeTx(d=>d.exec("CREATE TEMP VIEW tasks AS SELECT * FROM main.tasks WHERE task_kind<>'incident'"))
   }else if(scenario==='partial'){
    db.writeTx(d=>d.exec(`CREATE TEMP TRIGGER receipt_unavailable BEFORE INSERT ON rsi_candidate_sources
      WHEN NEW.source_key GLOB 'incident-recovery:*' BEGIN SELECT RAISE(ABORT,'receipt_unavailable'); END`))
    await run(db,home,true)
    expect(pending(db)).toEqual([])
    db.writeTx(d=>d.exec('DROP TRIGGER receipt_unavailable'))
   }else{
    // Additional ambiguous closes are never eligible, but each original
    // event must be retired at most once and no more than 8 per commit.
    db.writeTx(d=>{
     for(let i=1;i<=8;i++){
      const digest=String(i).repeat(64)
      d.prepare(`INSERT INTO incident_commands SELECT ?,incident_id,action,?,revision,generation,detail_json,saved_at
        FROM incident_commands WHERE request_key='close-verified'`).run('ambiguous-'+i,digest)
      d.prepare(`INSERT INTO incident_recovery_review_events SELECT ?,kind,version,?,generation,binding_revision,
        assistant_sha256,physical_key_sha256,asset_revision,contract_revision,contract_sha256,control_revision,source_sha256,
        trigger_sha256,created_at FROM incident_recovery_review_events WHERE close_digest<>event_key LIMIT 1`).run(digest,digest)
     }
    })
   }
   await run(db,home)
   const rows=pending(db)
   if(scenario==='partial')expect(rows.map(r=>r.status)).toEqual(['pending'])
   else if(scenario==='missing')expect(rows).toEqual([])
   else{
    expect(rows).toHaveLength(scenario==='batch'?8:1)
    for(const row of rows)expect(row).toMatchObject({status:'rejected',draft_skill_md:''})
   }
   await run(db,home)
   if(scenario==='batch'){
    expect(pending(db)).toHaveLength(9)
    expect(pending(db).every(r=>r.status==='rejected'&&r.draft_skill_md==='')).toBe(true)
   }else expect(pending(db)).toEqual(rows)
   expect(counts(db)).toEqual(before)
  }finally{db.close()}
 }
}
