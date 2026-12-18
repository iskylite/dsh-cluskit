import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {projectRunIn} from '../packages/plugin-ops-store/src/task-runs.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'
import {ReplayEval} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {RsiRemote} from '../packages/plugin-rsi-eval/src/index.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const stop of cleanup.splice(0))stop()})

function fixture(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'projection-sources-')))
  const db=new Ops.OpsDatabase(':memory:',true),sessionId='owner'
  const identity=new Ops.AssistantIdentity(db)
  identity.bind(sessionId)
  const inbox=new Ops.AssistantInbox(db)
  const accept=(key:string)=>{
    const {inputId}=inbox.admit({sessionId,clientMessageId:key,content:'原始委托'+key})
    const taskId=inbox.commit({sessionId,requestKey:'accept:'+key,decisions:[{inputId,kind:'accept',title:'报告'}]}).results[0]!.taskId!
    db.writeTx(tx=>issueReadPlanWorkMandateIn(tx,taskId,inputId))
    return taskId
  }
  const taskId=accept('A'),other=accept('B'),request={sessionId,taskId}
  const events:{type:string;seq:number;ignorable:true;data:{content:string;inputId:string|null;projectionId:string;messageId:string;kind:string}}[]=[]
  const snapshot={session:{id:sessionId},inheritedEventCount:0,events}
  const project=(content:string,task=taskId,flush=true)=>{
    db.writeTx(tx=>projectRunIn(tx,task,content,Date.now()))
    const {inputId,messageId,projectionId,kind,content:published}=inbox.timeline(sessionId).at(-1)!
    const data={inputId,messageId,projectionId,kind,content:published}
    events.push({type:'plugin:cluskit/assistant-output',ignorable:true,seq:events.length,data})
    if(flush)inbox.markProjected(projectionId,messageId)
    return data
  }
  let reads=0
  const replay=new ReplayEval(db,async()=>{throw Error('no model')},join(dir,'private-skills'),{
    getProjectionSession:async id=>{expect(id).toBe(sessionId);reads++;return snapshot},
  })
  cleanup.push(()=>{replay.close();db.close();rmSync(dir,{recursive:true,force:true})})
  const list=(change:Partial<{sessionId:string;taskId:string;limit:number;before:string}>={})=>
    replay.listCorrectionSources({...request,...change},'owner')
  return {db,identity,request,taskId,other,snapshot,replay,list,project,reads:()=>reads}
}

it('lists only the selected task’s proven replies with one server read per bounded page and no mutations',async()=>{
  const f=fixture()
  expect((await f.list()).items).toEqual([])
  expect(f.reads()).toBe(0)
  const first=f.project('核验驱动')
  f.project('不相关的另一任务',f.other)
  f.project('未落盘',f.taskId,false)
  f.project('核验版本')
  f.project('核验结果')
  const one=await f.list({limit:2})
  expect(one.items.map(x=>x.content)).toEqual(['「报告 · 1」核验结果','「报告 · 1」核验版本'])
  expect(one.nextCursor).toBeTruthy()
  expect(JSON.stringify(one)).not.toMatch(/原始委托|不相关|未落盘|inputId|mandateId|ownerCommandId/)
  expect(f.reads()).toBe(1)
  const two=await f.list({limit:2,before:one.nextCursor!})
  expect(two.items).toEqual([{projectionId:first.projectionId,messageId:first.messageId,seq:0,content:first.content,
    contentSha256:sha(first.content),recorded:false}])
  expect(two.nextCursor).toBeUndefined()
  expect(f.reads()).toBe(2)
  for(const table of ['experience_candidates','skill_proposals','skill_bundles','ops_operations'])
    expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
  await expect(f.list({taskId:f.other,before:one.nextCursor!})).rejects.toThrow()
  expect(f.reads()).toBe(2)
})

it('owner-only RPC and bounded fields are enforced before consulting any session',async()=>{
  const f=fixture()
  const remote=(kind:string)=>Object.assign(Object.create(RsiRemote.prototype),{
    ctx:{rsiEval:{replay:f.replay},invocation:{peer:{principal:{kind}}}},
  }) as RsiRemote
  expect(()=>remote('non-owner').listCorrectionSources(f.request)).toThrow('rsi_owner_required')
  expect(()=>remote('owner').listCorrectionSources({...f.request,content:'外部文本'})).toThrow()
  await expect(f.replay.listCorrectionSources(f.request)).rejects.toThrow('rsi_owner_required')
  for(const limit of [0,-1,6,1.5,NaN])await expect(f.list({limit})).rejects.toThrow()
  await expect(f.list({sessionId:'foreign'})).rejects.toThrow()
  await expect(f.list({before:'not-an-event'})).rejects.toThrow()
  expect(f.reads()).toBe(0)
})

it('rejects rebind or generation change during the SessionQuery; no fallback to historical display',async()=>{
  const f=fixture()
  f.project('本轮')
  const stale=f.list()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
  await expect(stale).rejects.toThrow()
  expect((await f.list()).items).toEqual([])
  f.identity.rebind({sessionId:'owner',targetSessionId:'other',expectedRevision:1,requestKey:'change',cutoff:2})
  await expect(f.list()).rejects.toThrow()
  await expect(f.list({sessionId:'other'})).rejects.toThrow()
})

it('does not leak invalid or inherited text; an empty filtered page can still reach older verified replies',async()=>{
  const f=fixture()
  f.project('可信')
  f.project('已损坏')
  f.snapshot.events[1]!.data.content='被替换'
  const page=await f.list({limit:1})
  expect(page.items).toEqual([])
  expect(JSON.stringify(page)).not.toMatch(/已损坏|被替换/)
  expect((await f.list({before:page.nextCursor!})).items.map(i=>i.content)).toEqual(['「报告 · 1」可信'])
  f.snapshot.inheritedEventCount=1
  expect((await f.list()).items).toEqual([])
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  await expect(f.list()).rejects.toThrow()
})

it('shows only that a correction is recorded, never the owner draft, and hides it on mandate revocation',async()=>{
  const f=fixture(),data=f.project('报告')
  await f.replay.markCorrection({taskId:f.taskId,projectionId:data.projectionId,assistantMessageId:data.messageId,correction:'独立纠正内容'},'owner')
  const page=await f.list()
  expect(page.items).toMatchObject([{recorded:true}])
  expect(JSON.stringify(page)).not.toContain('独立纠正内容')
  f.db.writeTx(tx=>tx.exec("INSERT INTO work_mandate_revocations SELECT mandate_id,'withdrawn','withdraw',100 FROM work_mandates WHERE task_id=(SELECT task_id FROM experience_candidates LIMIT 1)"))
  expect((await f.list()).items).toHaveLength(0)
})

