import {afterEach,expect,it,vi} from 'vitest'
import {mkdtempSync,mkdirSync,rmSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {installReplay,startExperienceConsumer} from '../packages/plugin-rsi-eval/src/replay-host.ts'
import {ReplayEval,assertSignedSkillCurrentIn} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {acquireRuntimeOwner,openRuntimeStore} from '../packages/plugin-ops-store/src/index.ts'
import * as worker from '../packages/plugin-rsi-eval/src/experience-worker.ts'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const stop of cleanup.splice(0))stop()})
function fixture(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'experience-worker-'))),db=new OpsDatabase(join(dir,'ops.db'),true)
  new AssistantIdentity(db).bind('owner')
  let calls=0
  const svc=new ReplayEval(db,async()=>{calls++;throw Error('no model allowed')},join(dir,'private-skills'),{
    getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
  })
  cleanup.push(()=>{svc.close();db.close();rmSync(dir,{recursive:true,force:true})})
  db.writeTx(tx=>{
    tx.exec("INSERT INTO tasks(id,session_id,task_kind,title,scope_label,status,status_reason,created_at,updated_at) VALUES('t','owner','general','never read 192.0.2.7','POD7','completed','accepted',0,0)")
    tx.exec("INSERT INTO task_turns(session_id,turn,task_id,control_revision,state) VALUES('owner',1,'t',1,'ended')")
    tx.exec("INSERT INTO task_turn_facts(session_id,turn,seq,event_type) VALUES('owner',1,1,'assistant/message')")
  })
  const accept=()=>db.writeTx(tx=>tx.prepare("INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at) VALUES('accepted','t',1,?,'accepted',10)").run(sha('verified bytes')))
  const correct=(correction:string)=>svc.markCorrection({taskId:'t',assistantMessageId:'answer',correction})
  const drafts=()=>db.readTx(tx=>tx.prepare('SELECT source_key,source_json,draft_skill_md,status FROM experience_candidates JOIN rsi_candidate_sources USING(candidate_id) ORDER BY source_key').all())
  return {svc,db,dir,drafts,accept,correct,calls:()=>calls}
}

it('directly drafts once per verified acceptance and correction without routing, evaluating, signing or issuing an operation',async()=>{
  const f=fixture()
  f.accept()
  expect(f.svc.syncAccepted()).toEqual({newCandidates:1})
  expect(f.svc.syncAccepted()).toEqual({newCandidates:0})
  const correction=await f.correct('先确认驱动版本')
  expect(await f.correct('先确认驱动版本')).toEqual(correction)
  await expect(f.correct('意见已变')).rejects.toThrow('revision_conflict')
  const rows=f.drafts()
  expect(rows).toHaveLength(2)
  for(const row of rows){
    const source=JSON.parse(String(row.source_json)),text=String(row.draft_skill_md)
    expect(row.status).toBe('pending')
    expect(source.evidence).toBe(row.source_key)
    expect(source.draftReceipt).toMatchObject({version:1,contractRevision:1,bodySha256:sha(text)})
    expect(text).not.toContain('192.0.2.7')
    for(const key of ['POD7','前提','反例','失败尝试','验证','回滚'])expect(text).toContain(key)
  }
  expect(rows[0]!.draft_skill_md).toContain('先确认驱动版本')
  expect(rows[1]!.draft_skill_md).toContain(sha('verified bytes'))
  expect(f.calls()).toBe(0)
  for(const table of ['skill_bundles','skill_proposals','skill_evaluation_runs','ops_operations'])
    expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
})
it('refuses temporary addresses and secrets without recording a partial correction',async()=>{
  const f=fixture()
  for(const text of ['主机 192.0.2.9:22','主机：192.0.2.9','节点 [2001:db8::1]','节点：2001:db8::1','密码：demo','password=x',
    '确认 /tmp/fixture/test-run-123.log 内容','读取/private/var/folders/xx/log','查看 /Users/operator/.ssh/id_rsa',
    '查看 %2Ftmp%2Fthis.log', '使用 ~/.config/local','检查 C:\\Users\\name\\trace.log','Authorization: Bearer ABCD'])
    await expect(f.correct(text)).rejects.toThrow('rsi_invalid_or_sensitive_text')
  expect(f.drafts()).toHaveLength(0)
  expect(f.calls()).toBe(0)
})

it('split UI only records corrections; owner boot and commit consume once',async()=>{
  const f=fixture()
  const store={writeTx:f.db.writeTx.bind(f.db),readTx:f.db.readTx.bind(f.db),onWriteCommit:f.db.onWriteCommit.bind(f.db)}
  const ui=new ReplayEval({...store,controlPlane:{role:'ui'}},async()=>{throw Error('not allowed')},join(f.dir,'private-skills'),{
    getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
  })
  const request={taskId:'t',assistantMessageId:'answer',correction:'先确认驱动版本'}
  const id=await ui.markCorrection(request)
  expect(ui.listReplay().candidates).toEqual([])
  expect(f.drafts()[0]!.draft_skill_md).toBe('')
  const effectCallbacks:(()=>void)[]=[]
  const ctx={cluskitDb:{...store,controlPlane:{role:'daemon'}},logger:{warn:(m:string)=>{throw Error(m)}},
    effect:(fn:()=>()=>void)=>effectCallbacks.push(fn())}
  const owner=installReplay(ctx as unknown as Parameters<typeof installReplay>[0],join(f.dir,'private-skills'),()=>{throw Error('no model allowed')})
  const tick=()=>new Promise<void>(resolve=>setImmediate(resolve))
  try{
    await tick()
    expect(JSON.parse(String(f.drafts()[0]!.source_json)).pendingCorrection).toMatchObject({
      generation:1,bindingRevision:1,controlRevision:1,inputSha256:expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(f.drafts()[0]!.draft_skill_md).toContain('先确认驱动版本')
    expect(await ui.markCorrection(request)).toEqual(id)
    f.accept()
    expect(ui.listReplay().candidates).toHaveLength(1)
    await tick()
    expect(f.drafts()).toHaveLength(2)
    expect(owner.syncAccepted()).toEqual({newCandidates:0})
  }finally{for(const off of effectCallbacks)off();ui.close()}
})

it('quarantine defers queued work; a changed task scope then rejects it without a draft or a new event',async()=>{
  const f=fixture()
  const ui=new ReplayEval({writeTx:f.db.writeTx.bind(f.db),readTx:f.db.readTx.bind(f.db),controlPlane:{role:'ui'}},
    async()=>{throw Error('not allowed')},join(f.dir,'private-skills'),{
      getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
    })
  const q={taskId:'t',assistantMessageId:'answer',correction:'请核验实际状态'}
  try{
    await ui.markCorrection(q)
    f.db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=1"))
    expect(f.svc.syncAccepted()).toEqual({newCandidates:0})
    expect(f.drafts()[0]).toMatchObject({draft_skill_md:'',status:'pending'})
    f.db.writeTx(d=>d.exec("UPDATE tasks SET scope_label='elsewhere' WHERE id='t';UPDATE runtime_state SET recovery_quarantine=0"))
    expect(f.svc.listReplay().candidates).toEqual([])
    expect(f.drafts()).toMatchObject([{draft_skill_md:'',status:'rejected'}])
    await expect(ui.markCorrection(q)).rejects.toThrow('rsi_stale_candidate_source')
    expect(f.drafts()).toHaveLength(1)
  }finally{ui.close()}
})

it.each(['recovery_generation','control_revision','binding_revision'] as const)('rejects queued input across a changed %s, including same-key catch-up',async field=>{
  const f=fixture()
  const ui=new ReplayEval({writeTx:f.db.writeTx.bind(f.db),readTx:f.db.readTx.bind(f.db),controlPlane:{role:'ui'}},
    async()=>{throw Error('not allowed')},join(f.dir,'private-skills'),{
      getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
    })
  const q={taskId:'t',assistantMessageId:'answer',correction:'核对原件'}
  try{
    await ui.markCorrection(q)
    const original=f.drafts()[0]!.source_json
    f.db.writeTx(d=>d.exec({
      recovery_generation:'UPDATE runtime_state SET recovery_quarantine=1, recovery_generation=recovery_generation+1',
      control_revision:'UPDATE tasks SET control_revision=control_revision+1',
      binding_revision:'UPDATE assistant_display_bindings SET revision=revision+1',
    }[field]))
    f.svc.syncAccepted()
    if(field==='recovery_generation'){
      expect(f.drafts()[0]).toMatchObject({status:'pending',draft_skill_md:''})
      f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0'))
    }
    f.svc.syncAccepted()
    expect(f.drafts()).toMatchObject([{status:'rejected',draft_skill_md:'',source_json:original}])
    await expect(ui.markCorrection(q)).rejects.toThrow('rsi_stale_candidate_source')
    expect(f.calls()).toBe(0)
  }finally{ui.close()}
})

it('accepts stable documentation links but detects tampering with split draft output before proposal',async()=>{
  const f=fixture()
  const ui=new ReplayEval({writeTx:f.db.writeTx.bind(f.db),readTx:f.db.readTx.bind(f.db),controlPlane:{role:'ui'}},
    async()=>{throw Error('not allowed')},join(f.dir,'private-skills'),{
      getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
    })
  try{
    const {candidateId}=await ui.markCorrection({taskId:'t',assistantMessageId:'answer',correction:'参照 https://docs.example.org/manual'})
    f.svc.syncAccepted()
    expect(f.drafts()[0]!.draft_skill_md).toContain('docs.example.org')
    f.svc.bindEvalPolicy({provider:'fixture',model:'no-model',revision:1})
    f.svc.freezeSuite({suiteId:'suite',cases:[{goal:'review',scope_label:'POD7',prompt:'test',required_text:['pass'],forbidden_reuse:[],holdout_task_ids:[]}]})
    const req={candidateId,skillId:'triage',suiteId:'suite',draftMarkdown:'reviewed',expectedPolicyRevision:2}
    expect(()=>f.svc.createProposal({...req,draftMarkdown:'read /tmp/fixture/unsafe'})).toThrow('rsi_invalid_or_sensitive_text')
    f.db.writeTx(d=>d.exec("UPDATE experience_candidates SET draft_skill_md='different'"))
    expect(()=>f.svc.createProposal(req)).toThrow('rsi_stale_candidate_source')
  }finally{ui.close()}
})

it('rejects unsafe historical proposals before signing and at signed use without rewriting the original',async()=>{
  const f=fixture(),old='检查 /tmp/fixture/test-run-123.log'
  f.accept()
  const svc=new ReplayEval(f.db,async(_policy,text)=>({text:text.includes(old)?'pass':'no',usage:null}),join(f.dir,'legacy'))
  const candidateId=svc.listReplay().candidates[0]!.candidateId
  svc.bindEvalPolicy({provider:'offline',model:'fake',revision:1})
  svc.freezeSuite({suiteId:'suite',cases:[{goal:'review',scope_label:'POD7',prompt:'test',required_text:['pass'],forbidden_reuse:[],holdout_task_ids:[]}]})
  // Simulate the earlier binary only while seeding historical rows. No DB
  // triggers, signatures, digests or actual gates under test are bypassed.
  const legacy=()=>vi.spyOn(worker,'assertPortableExperience').mockImplementation(()=>{})
  const seed=legacy()
  try{
    const p=svc.createProposal({candidateId,skillId:'triage',suiteId:'suite',draftMarkdown:old,expectedPolicyRevision:2})
    const evalResult=await svc.runReplay(p)
    const q={...p,revision:evalResult.revision}
    seed.mockRestore()
    await expect(svc.signProposal(q)).rejects.toThrow('rsi_invalid_or_sensitive_text')
    const prior=legacy()
    try{await svc.signProposal(q)}finally{prior.mockRestore()}
    expect(()=>f.db.readTx(d=>assertSignedSkillCurrentIn(d,'triage',1))).toThrow('rsi_invalid_or_sensitive_text')
    expect(f.db.readTx(d=>d.prepare('SELECT instructions FROM skill_bundles').get()!.instructions)).toBe(old)
  }finally{seed.mockRestore();svc.close()}
})

it('requires a real live daemon owner, coalesces one consumer, drains and resumes under a new owner',async()=>{
  const f=fixture(),warn=vi.fn(),tick=()=>new Promise<void>(resolve=>setImmediate(resolve))
  mkdirSync(join(f.dir,'cluskit'),{mode:0o700})
  expect(()=>startExperienceConsumer(f.db,undefined!,warn)).toThrow('runtime_owner_required')
  const owner=acquireRuntimeOwner(f.dir,'daemon')
  const first=startExperienceConsumer(f.db,owner,warn)
  try{
    expect(()=>startExperienceConsumer(f.db,owner,warn)).toThrow('experience_consumer_not_available')
    expect(()=>startExperienceConsumer(f.db,{...owner},warn)).toThrow('runtime_owner_required')
    owner.close()
    f.accept()
    await tick()
    expect(warn).toHaveBeenCalledOnce()
    expect(f.drafts()).toHaveLength(0)
  }finally{first.close();owner.close()}
  const next=acquireRuntimeOwner(f.dir,'daemon')
  try{
    const stopping=startExperienceConsumer(f.db,next,warn)
    stopping.close()
    await tick()
    expect(f.drafts()).toHaveLength(0)
    const active=startExperienceConsumer(f.db,next,warn)
    try{await tick();expect(f.drafts()).toHaveLength(1)}finally{active.close()}
  }finally{next.close()}
})

it.each([false,true])('split entry consumes boot and peer events without a model, missing profile: %s',async missing=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'experience-split-')))
  const entry=pathToFileURL(fileURLToPath(new URL('../packages/bundle-cluskit/control-plane.mjs',import.meta.url))).href
  const {serve}=await import(entry)
  writeFileSync(join(home,'cluskit-control-plane.json'),JSON.stringify({version:1,...missing?{cognition:{profile:'missing'}}:{}}),{mode:0o600})
  const ui=openRuntimeStore(home,'ui',()=>{})
  const store={controlPlane:ui.controlPlane,writeTx:ui.db.writeTx.bind(ui.db),readTx:ui.db.readTx.bind(ui.db)}
  const svc=new ReplayEval(store,async()=>{throw Error('not allowed')},join(home,'private-skills'),{
    getAssistantSource:async(sessionId,messageId)=>({sessionId,messageId,seq:1}),
  })
  try{
    new AssistantIdentity(ui.db).bind('owner')
    ui.db.writeTx(tx=>{
      tx.exec("INSERT INTO tasks(id,session_id,task_kind,title,scope_label,status,status_reason,created_at,updated_at) VALUES('t','owner','general','isolated','POD7','completed','accepted',0,0)")
      tx.exec("INSERT INTO task_turns(session_id,turn,task_id,control_revision,state) VALUES('owner',1,'t',1,'ended')")
      tx.exec("INSERT INTO task_turn_facts(session_id,turn,seq,event_type) VALUES('owner',1,1,'assistant/message')")
      tx.prepare("INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at) VALUES('accepted','t',1,?,'accepted',10)").run(sha('verified bytes'))
    })
    const stop=new AbortController(),run=serve(home,stop.signal)
    try{
      const kinds=()=>svc.listReplay().candidates.map(c=>c.sourceKind).sort()
      await expect.poll(kinds).toEqual(['accepted_task'])
      const q={taskId:'t',assistantMessageId:'answer',correction:'核对原件'}
      await svc.markCorrection(q)
      await expect.poll(kinds,{timeout:4000}).toEqual(['accepted_task','user_correction'])
      await svc.markCorrection(q)
      expect(kinds()).toHaveLength(2)
    }finally{stop.abort();await run}
    for(const table of ['skill_proposals','skill_bundles','run_model_charges','ops_operations'])
      expect(ui.db.readTx(d=>d.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
  }finally{svc.close();ui.close();rmSync(home,{recursive:true,force:true})}
})
