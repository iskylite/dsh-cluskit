import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import * as Rsi from '../packages/plugin-rsi-eval/src/index.ts'
import {projectRunIn} from '../packages/plugin-ops-store/src/task-runs.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'
import {ReplayEval,syncExperienceIn} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {draftExperience} from '../packages/plugin-rsi-eval/src/experience-worker.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const stop of cleanup.splice(0))stop()})
function reply(db:Pick<Ops.OpsStore,'readTx'|'writeTx'>,inbox:Ops.AssistantInbox,sessionId:string){
  const {inputId}=inbox.admit({sessionId,clientMessageId:'owner-input',content:'核对任务报告'})
  const taskId=inbox.commit({sessionId,requestKey:'owner-accept',decisions:[{inputId,kind:'accept',title:'报告'}]}).results[0]!.taskId!
  db.writeTx(tx=>issueReadPlanWorkMandateIn(tx,taskId,inputId))
  db.writeTx(tx=>projectRunIn(tx,taskId,'仅来自投影的原文，不得写入技能',Date.now()))
  const {projectionId,messageId,content,kind}=inbox.timeline(sessionId).find(item=>item.kind==='reply')!
  const data={projectionId,messageId,content,kind,inputId}
  const request={taskId,projectionId,assistantMessageId:messageId,correction:'先确认驱动版本'}
  return {data,request,flush:()=>inbox.markProjected(projectionId,messageId)}
}

function split(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rsi-projection-'))),file=join(dir,'ops.db')
  const db=new Ops.OpsDatabase(file,true)
  const sessionId='owner'
  new Ops.AssistantIdentity(db).bind(sessionId)
  const item=reply(db,new Ops.AssistantInbox(db),sessionId)
  item.flush()
  const event={seq:0,type:'plugin:cluskit/assistant-output',ignorable:true,data:item.data}
  const snapshot={session:{id:sessionId},events:[event],inheritedEventCount:0}
  let reads=0
  const service=new ReplayEval({writeTx:db.writeTx.bind(db),readTx:db.readTx.bind(db),controlPlane:{role:'ui'}},
    async()=>{throw Error('no model')},join(dir,'private-skills'),{
      getProjectionSession:async(sid:string)=>{expect(sid).toBe(sessionId);reads++;return snapshot},
    })
  cleanup.push(()=>{service.close();db.close();rmSync(dir,{recursive:true,force:true})})
  const rows=()=>db.readTx(tx=>tx.prepare('SELECT e.*,s.source_json FROM experience_candidates e JOIN rsi_candidate_sources s USING(candidate_id)').all())
  const mark=()=>service.markCorrection(item.request,'owner')
  const consume=()=>db.writeTx(tx=>syncExperienceIn(tx))
  return {db,service,rows,mark,consume,event,snapshot,reads:()=>reads,...item}
}

it('preserves legacy turn receipt bytes; only projection evidence uses the new attribution line',()=>{
  const event={taskId:'owner',evidence:'correction:local',scope:'global',contractRevision:1,summary:'核对',
    kind:'user_correction' as const,correction:'保留事实',counter:null}
  const prior=draftExperience(event)
  expect(prior.receipt).toMatchObject({
    inputSha256:'abf34e293f1fa42a22b02532935f11ee42990f635fe381e711e0252ea409858c',
    bodySha256:'ad1eac48b55d28d1310d372041ba070e8cd691858605ccbad4c3dc540bcbe660',
  })
  const projected=draftExperience({...event,sourceKind:'projection'})
  expect(projected.body).toBe(prior.body.replace('已核对原消息归属','已核对原生回复投影与任务归属'))
  expect(projected.receipt.bodySha256).not.toBe(prior.receipt.bodySha256)
})

it('split: first proof requires actual session data, replay uses the immutable receipt without a synthetic turn',async()=>{
  const f=split()
  await expect(f.service.markCorrection(f.request)).rejects.toThrow('rsi_owner_required')
  expect(f.reads()).toBe(0)
  f.snapshot.inheritedEventCount=1
  await expect(f.mark()).rejects.toThrow('rsi_correction_source_unverified')
  f.snapshot.inheritedEventCount=0
  expect(f.rows()).toHaveLength(0)
  const [a,b]=await Promise.all([f.mark(),f.mark()])
  expect(a).toEqual(b)
  expect(f.rows()).toHaveLength(1)
  const row=f.rows()[0]!
  expect(row.draft_skill_md).toBe('')
  expect(row.source_json).not.toContain(f.data.content)
  const source=JSON.parse(String(row.source_json))
  expect(source.projection).toMatchObject({projectionId:f.data.projectionId,messageId:f.data.messageId,
    seq:0,inputId:f.data.inputId,taskId:f.request.taskId,contentSha256:sha(f.data.content)})
  expect(source.pendingCorrection).toMatchObject({inputSha256:expect.stringMatching(/^[0-9a-f]{64}$/)})
  const count=f.reads()
  f.consume();f.consume()
  expect(f.reads()).toBe(count)
  expect(f.rows()[0]!.draft_skill_md).toContain(f.request.correction)
  expect(f.rows()[0]!.draft_skill_md).not.toContain(f.data.content)
  expect(f.rows()[0]!.draft_skill_md).not.toContain('任务回合')
  expect(await f.mark()).toEqual(a)
  await expect(f.service.markCorrection({...f.request,correction:'换个要求'},'owner')).rejects.toThrow('revision_conflict')
  expect(f.rows()).toHaveLength(1)
  for(const table of ['task_turns','task_turn_facts','skill_proposals','skill_bundles','ops_operations'])
    expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
})

it('never retries a forged, unflushed or replaced event as a legacy turn',async()=>{
  const f=split()
  f.event.data={...f.data,content:'伪造文本'}
  await expect(f.mark()).rejects.toThrow('rsi_correction_source_unverified')
  f.event.data=f.data
  const request=f.mark()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
  await expect(request).rejects.toThrow('revision_conflict')
  expect(f.rows()).toHaveLength(0)
})

for(const sql of [
  'UPDATE runtime_state SET recovery_generation=recovery_generation+1',
  'UPDATE tasks SET control_revision=control_revision+1',
  "INSERT INTO work_mandate_revocations SELECT mandate_id,'withdrawn','withdraw',100 FROM work_mandates",
  "UPDATE assistant_input_ownership SET state='handback'",
])it('daemon refuses stale projection and retry: '+sql,async()=>{
  const f=split()
  await f.mark()
  f.db.writeTx(tx=>tx.exec(sql))
  f.consume()
  await expect(f.mark()).rejects.toThrow()
  expect(f.rows()).toMatchObject([{status:'rejected',draft_skill_md:''}])
})

it('rejects a swapped receipt before drafting, even if the candidate and queue still exist',async()=>{
  const f=split()
  await f.mark()
  // Model a corrupt replacement on an isolated DB. Keep immutability triggers enabled.
  f.db.writeTx(tx=>{
    const row=tx.prepare('SELECT * FROM rsi_candidate_sources').get()!
    const s=JSON.parse(String(row.source_json))
    s.projection.contentSha256=sha('替换文本')
    tx.prepare('INSERT OR REPLACE INTO rsi_candidate_sources VALUES(?,?,?)').run(row.candidate_id!,row.source_key!,JSON.stringify(s))
  })
  f.consume()
  expect(f.rows()).toMatchObject([{status:'rejected',draft_skill_md:''}])
})

it('revalidates a drafted correction on owner proposal after revocation, without rewriting the audit source',async()=>{
  const f=split()
  const {candidateId}=await f.mark()
  f.consume()
  const original=f.rows()[0]!
  const policy=f.service.bindEvalPolicy({provider:'local-fixture',model:'not-called',revision:1})
  f.service.freezeSuite({suiteId:'fixture',cases:[{goal:'确认任务',scope_label:'global',prompt:'本地验证',
    required_text:['证据'],forbidden_reuse:['禁止复用'],holdout_task_ids:[]}]})
  const q={candidateId,skillId:'report-check',draftMarkdown:String(original.draft_skill_md),suiteId:'fixture',expectedPolicyRevision:policy.revision}
  f.db.writeTx(tx=>tx.exec("INSERT INTO work_mandate_revocations SELECT mandate_id,'withdrawn','withdraw',100 FROM work_mandates"))
  expect(()=>f.service.createProposal(q)).toThrow('rsi_stale_candidate_source')
  expect(f.rows()[0]!.source_json).toBe(original.source_json)
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM skill_proposals').get()!.n)).toBe(0)
})

it('real owner-only Typert method resolves a native assistant-output, no assistant/message or Router',async()=>{
  const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
  const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
  const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)
  const home=realpathSync(mkdtempSync(join(tmpdir(),'projection-rpc-'))),previous=process.env.DSH_HOME
  process.env.DSH_HOME=home
  const {Context}=await load('@deepseek-ai/cordis',req),ctx=new Context()
  let handle:{dispose:()=>Promise<void>}|undefined
  try{
    await ctx.plugin((await load('@deepseek-ai/dsh-llm')).default)
    for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway','dsh-session-store','dsh-session-projection','dsh-tools','dsh-agent','dsh-system-prompt','dsh-fs-local'])
      await ctx.plugin((await load('@deepseek-ai/'+name)).default)
    await ctx.plugin((await load('@deepseek-ai/dsh-working-directory')).default,{defaultDirectory:home})
    await ctx.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:join(home,'search.db')})
    await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
    await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
    await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
    await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
    await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
    await ctx.plugin(Ops);await ctx.plugin(Rsi)
    const {Peer}=await load('@deepseek-ai/dsh-client-connection',req)
    const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
    const send=(request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.rsi',method:'markCorrection',args:{request}})
    const sid='projection-owner'
    const native=await ctx.agents.create({sessionId:sid})
    handle=native
    const session=native.agent.session
    new Ops.AssistantIdentity(ctx.cluskitDb).bind(sid)
    const item=reply(ctx.cluskitDb,new Ops.AssistantInbox(ctx.cluskitDb),sid)
    const {appendPluginRecord}=await load('@deepseek-ai/dsh-session-store')
    appendPluginRecord(session,'plugin:cluskit/assistant-output',item.data)
    await expect(send(item.request)).rejects.toThrow()
    expect(await ctx.sessions.flush(session)).toBeTruthy()
    item.flush()
    await expect(send(item.request,guest)).rejects.toThrow()
    for(const invalid of [{principalKind:'owner'},{sessionId:sid},{seq:0},{content:item.data.content},{projectionId:'x'.repeat(260)}])
      await expect(send({...item.request,...invalid})).rejects.toThrow()
    const {projectionId,...legacy}=item.request
    await expect(send(legacy)).rejects.toThrow()
    const result=await send(item.request)
    expect(result).toMatchObject({candidateId:expect.any(String)})
    expect(await send({...legacy,projectionId})).toEqual(result)
    const store=ctx.cluskitDb as Ops.OpsStore
    expect(store.readTx(tx=>tx.prepare('SELECT count(*) n FROM task_turns').get()!.n)).toBe(0)
    expect(store.readTx(tx=>tx.prepare('SELECT count(*) n FROM experience_candidates').get()!.n)).toBe(1)
  }finally{
    await handle?.dispose();await ctx.fiber.dispose()
    if(previous===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previous
    rmSync(home,{recursive:true,force:true})
  }
})

