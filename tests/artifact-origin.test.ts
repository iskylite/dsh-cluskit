import {afterEach,expect,it} from 'vitest'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {migrate,verifySchema} from '../packages/plugin-ops-store/src/migrations.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskRuntime,type WorkerClaim} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'

const actor={invocation:{peer:{principal:{kind:'owner'}}}} as Parameters<WorkspaceIO['stageArtifact']>[1]
const cleanup:string[]=[]
afterEach(()=>{for(const dir of cleanup.splice(0))rmSync(dir,{recursive:true,force:true})})
const sessionId='assistant'
function legacy(){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'dsh-origin-')))
 cleanup.push(dir)
 const home=join(dir,'home'),ops=join(home,'cluskit'),file=join(ops,'ops.db')
 mkdirSync(ops,{mode:0o700,recursive:true})
 writeFileSync(join(ops,'instance.key'),randomBytes(32),{mode:0o600})
 writeFileSync(file,'',{mode:0o600})
 const sql=new DatabaseSync(file),src=new URL('../packages/plugin-ops-store/migrations/',import.meta.url)
 try{
  for(const name of readdirSync(src).filter(n=>/^\d{3}_.*\.sql$/.test(n)&&Number(n.slice(0,3))<=33).sort()){
   sql.exec(readFileSync(new URL(name,src),'utf8'))
   sql.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
  }
  expect(verifySchema(sql)).toBe(33)
 }finally{sql.close()}
 const handle=openStore(home,()=>{},{preserveVersion:true}),owner=acquireRuntimeOwner(home,'embedded')
 try{
  const db=handle.db,inbox=new AssistantInbox(db),runtime=new TaskRuntime(db,owner)
  db.writeTx(d=>d.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant'); INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)"))
  const admit=()=>inbox.admit({sessionId,clientMessageId:crypto.randomUUID(),content:'检查原件'}).inputId
  const taskId=inbox.commit({sessionId,requestKey:'start',decisions:[{inputId:admit(),kind:'accept',title:'检查'}]}).results[0]!.taskId!
  const first=runtime.claimNext()!
  inbox.commit({sessionId,requestKey:'again',decisions:[{inputId:admit(),kind:'attach',taskId,expectedRevision:1,expectedControlRevision:1}]})
  function report(claim:WorkerClaim){
   for(const d of runtime.deliveries(claim)){
    if(d.state==='pending')runtime.markDelivered(claim,d.messageId,2)
    if(d.state!=='included')runtime.markIncluded(claim,d.messageId,1)
   }
   const r=runtime.storeResult(claim,crypto.randomUUID(),{kind:'ready',summary:'验'.repeat(3000)})
   runtime.applyResult(r.resultId);runtime.endAssignment(claim)
   return r.resultId
  }
  const oldId=report(first),next=runtime.claimNext()!,reportId=report(next)
  runtime.accept({sessionId,taskId,reportId,expectedRevision:1,expectedControlRevision:1,requestKey:'accept'})
  const row=db.readTx(d=>d.prepare(`SELECT a.id,z.body_hash,z.body_json FROM task_acceptances a,run_results z
    WHERE a.task_id=? AND z.result_id=? AND z.body_json=(SELECT body_json FROM run_results WHERE result_id=?)`).get(taskId,reportId,oldId)!)
  const reportRef={kind:'report' as const,reportId,runId:next.runId,acceptanceId:String(row.id),bindingRevision:1,generation:1,sha256:String(row.body_hash)}
  const common={sessionId,taskId,expectedRevision:1,filename:'report.json'}
  const manual={...common,text:String(row.body_json),requestKey:'manual'}
  const previous=new WorkspaceIO(db,home).stageArtifact(manual)
  expect(previous.sizeBytes).toBe(9029)
  return {home,dir,file,oldId,oldRun:first.runId,manual,previous,reportRef,exact:{...common,reportRef,requestKey:'chosen'}}
 }finally{owner.close();handle.close()}
}
function run(home:string,fn:(db:OpsDatabase,io:WorkspaceIO)=>void){
 const h=openStore(home,()=>{})
 try{fn(h.db,new WorkspaceIO(h.db,home))}finally{h.close()}
}
const count=(db:OpsDatabase,t:string)=>db.readTx(d=>d.prepare('SELECT count(*) n FROM '+t).get()!.n)
it('rolls back interrupted nonempty 33 migration, then preserves text and requires explicit exact reviewed source',()=>{
 const f=legacy(),d=new DatabaseSync(f.file)
 try{
  d.exec("CREATE TEMP TRIGGER interrupt BEFORE INSERT ON schema_migrations WHEN NEW.version=34 BEGIN SELECT RAISE(ABORT,'interrupted'); END; BEGIN IMMEDIATE")
  try{expect(()=>migrate(d,false)).toThrow('interrupted')}finally{d.exec('ROLLBACK')}
  expect(verifySchema(d)).toBe(33)
 }finally{d.close()}
 run(f.home,(db,io)=>{
  expect(count(db,'artifact_origins')).toBe(0)
  expect(count(db,'artifacts')).toBe(1)
  expect(count(db,'run_results')).toBe(2)
  expect(io.stageArtifact(f.manual)).toEqual(f.previous)
  expect(()=>io.stageArtifact({...f.exact,requestKey:'manual'},actor)).toThrow('workspace_request_key_conflict')
  expect(()=>io.stageArtifact(f.exact)).toThrow()
  for(const change of [{reportId:f.oldId},{runId:f.oldRun},{reportId:f.oldId,runId:f.oldRun},{bindingRevision:2},{generation:2},{acceptanceId:'unknown'}])
   expect(()=>io.stageArtifact({...f.exact,reportRef:{...f.reportRef,...change}},actor)).toThrow()
  expect(count(db,'artifacts')).toBe(1)
  expect(count(db,'rsi_workspace_requests')).toBe(1)
  const staged=io.stageArtifact(f.exact,actor)
  expect(io.stageArtifact(f.exact,actor)).toEqual(staged)
  expect(staged.artifactId).not.toBe(f.previous.artifactId)
  expect(()=>io.stageArtifact({...f.manual,requestKey:'chosen'})).toThrow('workspace_request_key_conflict')
  const proof=db.readTx(d=>d.prepare('SELECT * FROM artifact_origins JOIN artifacts USING(artifact_id)').get()!)
  expect(proof).toMatchObject({artifact_id:staged.artifactId,report_id:f.reportRef.reportId,run_id:f.reportRef.runId,sha:f.previous.sha256,acceptance_id:f.reportRef.acceptanceId})
  expect(Buffer.from(proof.content as Uint8Array)).toEqual(Buffer.from(f.manual.text))
  for(const cmd of ["UPDATE artifact_origins SET generation=2","DELETE FROM artifact_origins","INSERT OR REPLACE INTO artifact_origins SELECT * FROM artifact_origins","DELETE FROM rsi_workspace_requests WHERE request_key='chosen'","INSERT OR REPLACE INTO rsi_workspace_requests SELECT * FROM rsi_workspace_requests WHERE request_key='chosen'"])
   expect(()=>db.writeTx(d=>d.exec(cmd))).toThrow(/origin_/)
  expect(()=>db.writeTx(d=>d.prepare("UPDATE rsi_workspace_requests SET object_id=? WHERE request_key='manual'")
   .run(staged.artifactId))).toThrow('origin_request_immutable')
  expect(count(db,'artifact_origins')).toBe(1)
  expect(count(db,'publications')).toBe(0)
  expect(count(db,'ops_operations')).toBe(0)
 })
})
it('restores genuine 33 archive without retroactively attributing any manual stage to a report',()=>{
 const f=legacy(),archive=join(f.dir,'old')
 backup(f.home,archive)
 run(f.home,db=>expect(count(db,'artifact_origins')).toBe(0))
 expect(restore(f.home,archive)).toMatchObject({generation:2,quarantined:true})
 run(f.home,db=>{expect(count(db,'artifact_origins')).toBe(0);expect(count(db,'artifacts')).toBe(1)})
})
it('protects unpublished origins against rollback to either old or current schema and restores an exact archive as history only',()=>{
 const f=legacy(),v33=join(f.dir,'old'),before=join(f.dir,'before'),after=join(f.dir,'after')
 backup(f.home,v33)
 run(f.home,()=>{})
 backup(f.home,before)
 run(f.home,(_,io)=>io.stageArtifact(f.exact,actor))
 backup(f.home,after)
 for(const archive of [v33,before]){
  expect(()=>restore(f.home,archive)).toThrow(/unrepresented live evidence: artifact_origins/)
  run(f.home,db=>{expect(count(db,'artifact_origins')).toBe(1);expect(db.getRuntimeState().recovery_generation).toBe(1)})
 }
 expect(restore(f.home,after)).toMatchObject({generation:2,quarantined:true})
 run(f.home,(db,io)=>{
  expect(count(db,'artifact_origins')).toBe(1)
  expect(()=>io.stageArtifact({...f.exact,requestKey:'new'},actor)).toThrow()
  const witness=db.readTx(d=>d.prepare("SELECT * FROM artifact_origins WHERE stage_key='chosen'").get())
  expect(witness).toMatchObject({generation:1,run_id:f.reportRef.runId,report_id:f.reportRef.reportId})
  expect(count(db,'publications')).toBe(0)
 })
})
it('rejects startup and backup when an accepted source is replaced with a byte-identical older run witness',async()=>{
 const f=legacy(),h=openStore(f.home,()=>{})
 try{
  const io=new WorkspaceIO(h.db,f.home),staged=io.stageArtifact(f.exact,actor)
  const p=await io.previewPublication({sessionId,taskId:f.exact.taskId,artifactId:staged.artifactId,requestKey:'preview',expectedRevision:1,targetRelPath:'report.json'})
  h.db.writeTx(d=>d.prepare("UPDATE task_acceptances SET note=? WHERE id=?").run('runtime report '+f.oldId,f.reportRef.acceptanceId))
  await expect(io.confirmPublication({sessionId,publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null})).rejects.toThrow('workspace_artifact_origin_changed')
  expect(count(h.db,'ops_operations')).toBe(0)
 }finally{h.close()}
 expect(()=>run(f.home,()=>{})).toThrow('workspace_artifact_origin_changed')
 expect(()=>backup(f.home,join(f.dir,'bad'))).toThrow('workspace_artifact_origin_changed')
})

it('retains a local external decision across restore without turning history into permission',async()=>{
 const {externalReview}=await import('../packages/plugin-rsi-eval/src/external-review.ts')
 const f=legacy(),old=join(f.dir,'old'),pending=join(f.dir,'pending'),sealed=join(f.dir,'sealed')
 backup(f.home,old)
 const review={taskId:f.exact.taskId,selection:f.reportRef,requestKey:'review',purpose:'handoff',
  destination:{channelId:'channelA',recipientId:'recipientA'}}
 let decision:object
 run(f.home,db=>{
  const first=externalReview(actor!,db,'preview',review)
  const q={...review,previewDigest:first.previewDigest}
  const confirmed=externalReview(actor!,db,'confirm',q)
  if(!('confirmationDigest' in confirmed))throw Error()
  decision={...q,confirmationDigest:confirmed.confirmationDigest,decision:'reject'}
 })
 backup(f.home,pending)
 run(f.home,db=>{
  expect(externalReview(actor!,db,'decide',decision)).toMatchObject({decision:'reject',dispatchable:false})
  expect(count(db,'publications')).toBe(0)
  expect(count(db,'ops_operations')).toBe(0)
 })
 backup(f.home,sealed)
 for(const archive of [old,pending])expect(()=>restore(f.home,archive)).toThrow(/unrepresented live evidence: action_owner_receipts/)
 expect(restore(f.home,sealed)).toMatchObject({generation:2,quarantined:true})
 run(f.home,db=>{
  expect(()=>externalReview(actor!,db,'decide',decision)).toThrow()
  expect(db.readTx(d=>d.prepare("SELECT count(*) n FROM action_owner_receipts WHERE kind='external_review_decide_v1'").get()?.n)).toBe(1)
 })
})
