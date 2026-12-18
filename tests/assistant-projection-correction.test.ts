import {afterEach,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {issueReadPlanWorkMandateIn} from '../packages/plugin-ops-store/src/action-authority.ts'
import {projectRunIn} from '../packages/plugin-ops-store/src/task-runs.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'
import {projectionCorrectionIn} from '../packages/plugin-rsi-eval/src/projection-correction.ts'

const stores:OpsDatabase[]=[]
afterEach(()=>{for(const db of stores.splice(0))db.close()})

function fixture(split=false){
  const db=new OpsDatabase(':memory:',true)
  stores.push(db)
  const identity=new AssistantIdentity(db),binding=identity.bind('owner')
  const inbox=new AssistantInbox(db)
  const sessionId='owner',content='核对任务报告'
  const admitted=inbox.admit({sessionId,clientMessageId:'a',content})
  const choice={kind:'accept' as const,title:'报告',quote:content}
  const decision=inbox.commit({sessionId,requestKey:'accept',decisions:[split
    ?{inputId:admitted.inputId,intents:[choice]}:{inputId:admitted.inputId,kind:'accept',title:'报告'}]})
  const {inputId,taskId}=decision.results[0]!
  db.writeTx(tx=>issueReadPlanWorkMandateIn(tx,taskId!,inputId))
  db.writeTx(tx=>projectRunIn(tx,taskId!,'仅供核对的回复',Date.now()))
  const item=inbox.timeline(sessionId).find(item=>item.kind==='reply')!
  const {projectionId,messageId}=item
  const generation=db.readTx(tx=>Number(tx.prepare('SELECT recovery_generation FROM runtime_state').get()!.recovery_generation))
  const pointer={sessionId,messageId,projectionId,taskId:taskId!,generation,bindingRevision:binding.revision,controlRevision:1,contractRevision:1}
  const event={seq:0,ignorable:true,type:'plugin:cluskit/assistant-output',data:{projectionId,messageId,inputId,kind:'reply',content:item.content}}
  const snapshot={session:{id:sessionId},events:[event],inheritedEventCount:0}
  const verify=(change:Partial<typeof pointer>={},source:unknown=snapshot,principal='owner')=>
    db.readTx(tx=>projectionCorrectionIn(tx,{...pointer,...change},source,principal))
  return {db,inbox,identity,binding,pointer,inputId,event,snapshot,verify,flush:()=>inbox.markProjected(projectionId,messageId)}
}

for(const split of [false,true])it('verifies a flushed owner reply without copying its text or issuing a draft: split='+split,()=>{
  const f=fixture(split)
  expect(f.verify()).toBeNull()
  f.flush()
  const receipt=f.verify()
  expect(receipt).toMatchObject({...f.pointer,assistantId:f.binding.assistantId,seq:0,contentSha256:sha(f.event.data.content),inputId:f.inputId})
  expect(JSON.stringify(receipt)).not.toContain(f.event.data.content)
  expect(f.verify()).toEqual(receipt)
  for(const table of ['experience_candidates','skill_proposals','skill_bundles','ops_operations'])
    expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()!.n)).toBe(0)
})

it('rejects non-owner, inherited, replayed, mismatched and uncommitted assistant records',()=>{
  const f=fixture(),{event,snapshot}=f
  f.flush()
  expect(f.verify({},snapshot,'worker')).toBeNull()
  for(const change of [{session:{id:'foreign'}},{inheritedEventCount:1,events:[event,{...event,seq:1}]},{inheritedEventCount:1},{inheritedEventCount:-1},{events:[]},{events:[event,{...event,seq:3}]}])
    expect(f.verify({},{...snapshot,...change})).toBeNull()
  for(const change of [{type:'assistant/message'},{ignorable:false},{seq:5},
    ...[{kind:'input'},{messageId:'other'},{projectionId:'other'},{content:'替换回复'},{inputId:'other'},{ownerCommandId:'other'}].map(c=>({data:{...event.data,...c}}))])
    expect(f.verify({},{...snapshot,events:[{...event,...change}]})).toBeNull()
  for(const change of [{taskId:'other'},{sessionId:'other'},{contractRevision:2},{controlRevision:2},{bindingRevision:2},{generation:9}])
    expect(f.verify(change)).toBeNull()
})

it('does not revive a reply after quarantine even with a refreshed generation pointer',()=>{
  const f=fixture()
  f.flush()
  expect(f.verify()).not.toBeNull()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  expect(f.verify()).toBeNull()
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=0,recovery_generation=recovery_generation+1'))
  expect(f.verify()).toBeNull()
  expect(f.verify({generation:f.pointer.generation+1})).toBeNull()
})

it('does not turn a historical delivery on a rebound display into new authority',()=>{
  const f=fixture()
  f.flush()
  const target='new-display'
  const binding=f.identity.rebind({sessionId:'owner',targetSessionId:target,expectedRevision:1,requestKey:'rebind',cutoff:2})
  const item=f.inbox.timeline(target).find(x=>x.projectionId===f.pointer.projectionId)!
  f.inbox.markProjected(item.projectionId,item.messageId)
  expect(f.verify()).toBeNull()
  const replay={...f.event,data:{...f.event.data,messageId:item.messageId}}
  expect(f.verify({sessionId:target,bindingRevision:binding.revision,messageId:item.messageId},
    {session:{id:target},events:[replay],inheritedEventCount:0})).toBeNull()
})

it('rejects ownership history A → B → A, even with A as the only active owner',()=>{
  const f=fixture(true)
  f.flush()
  const second=f.inbox.admit({sessionId:'owner',clientMessageId:'b',content:'另一项工作'})
  const taskB=f.inbox.commit({sessionId:'owner',requestKey:'accept-b',decisions:[{inputId:second.inputId,kind:'accept',title:'B'}]}).results[0]!.taskId!
  f.db.writeTx(tx=>issueReadPlanWorkMandateIn(tx,taskB,second.inputId))
  expect(f.verify({taskId:taskB})).toBeNull()
  expect(f.verify()).not.toBeNull()
  f.db.writeTx(tx=>tx.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','handback',1,1,0)").run(f.inputId,taskB))
  expect(f.verify()).toBeNull()
})

for(const sql of [
  "UPDATE assistant_input_ownership SET state='released'",
  "UPDATE assistant_input_ownership SET mode='context'",
  "UPDATE assistant_sources SET enabled=0",
  "UPDATE tasks SET control_revision=control_revision+1",
  "UPDATE tasks SET scope_label='different'",
  "INSERT INTO work_mandate_revocations SELECT mandate_id,'withdrawn','withdraw',100 FROM work_mandates",
])it('rejects stale provenance: '+sql,()=>{
  const f=fixture(true)
  f.flush()
  expect(f.verify()).not.toBeNull()
  f.db.writeTx(tx=>tx.exec(sql))
  expect(f.verify()).toBeNull()
})

it('requires an exact owner command and original mandate for a typed reply, not text or the first of multiple commands',()=>{
  const db=new OpsDatabase(':memory:',true)
  stores.push(db)
  const sessionId='owner',binding=new AssistantIdentity(db).bind(sessionId),inbox=new AssistantInbox(db)
  const taskId=db.writeTx(tx=>TaskControl.createTaskIn(tx,sessionId,'本地计划','benchmark'))
  const generation=db.readTx(tx=>Number(tx.prepare('SELECT recovery_generation FROM runtime_state').get()!.recovery_generation))
  const revisions={taskId,generation,bindingRevision:binding.revision,contractRevision:1,controlRevision:1}
  const body=JSON.stringify({...revisions,issuer:{kind:'typed_command'},kind:'benchmark_work'})
  const addCommand=(id:string)=>db.writeTx(tx=>tx.prepare(`INSERT INTO action_owner_commands
    VALUES(?,?,?,?,1,1,1,1,?,'typed_command',NULL,NULL,NULL,NULL,?,?,?,0)`)
    .run(id,binding.assistantId,taskId,sessionId,generation,body,sha(body),'request:'+id))
  addCommand('command')
  db.writeTx(tx=>{
    const contract=String(tx.prepare('SELECT content_digest FROM task_revisions WHERE task_id=?').get(taskId)!.content_digest)
    const scope={actionKinds:[],materialIds:[],objectRefs:[]}
    tx.prepare(`INSERT INTO work_mandates VALUES('m',?,?,1,?,1,NULL,NULL,NULL,NULL,?,?,1,?,1,0,'command')`)
      .run(taskId,binding.assistantId,contract,JSON.stringify(scope),sha(JSON.stringify({commandId:'command',contract,scope})),generation)
    projectRunIn(tx,taskId,'仅核验归属',Date.now())
  })
  const {projectionId,messageId,content,kind}=inbox.timeline(sessionId)[0]!
  inbox.markProjected(projectionId,messageId)
  const event={seq:0,type:'plugin:cluskit/assistant-output',ignorable:true,data:{projectionId,messageId,inputId:null,ownerCommandId:'command',content,kind}}
  const verify=()=>db.readTx(tx=>projectionCorrectionIn(tx,{sessionId,projectionId,messageId,...revisions},
    {session:{id:sessionId},inheritedEventCount:0,events:[event]},'owner'))
  expect(verify()).toMatchObject({taskId,ownerCommandId:'command',inputId:null})
  addCommand('another')
  expect(verify()).toBeNull()
})

