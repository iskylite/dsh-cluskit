import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'

function fixture(){
 const db=new OpsDatabase(':memory:',true),inbox=new AssistantInbox(db)
 db.writeTx(tx=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const delegation=inbox.admit({sessionId:'assistant',clientMessageId:'original',content:'整理原始只读清单'})
 const taskId=inbox.commit({sessionId:'assistant',requestKey:'accept-original',decisions:[{inputId:delegation.inputId,kind:'accept',title:'清单'}]}).results[0]!.taskId!
 const supplement=inbox.admit({sessionId:'assistant',clientMessageId:'supplement',content:'补充核对这一条材料',taskId,expectedRevision:1,expectedControlRevision:1})
 inbox.returnInput({sessionId:'assistant',taskId,inputId:supplement.inputId,expectedRevision:1,expectedControlRevision:1,expectedOwnershipRevision:1,requestKey:'return',reason:'交回协调重新安排'})
 return {db,inbox,taskId,supplement}
}
for(const kind of ['attach','revise'] as const)it(`keeps root handback authority when a returned direct task input is split into a derived ${kind} intent`,()=>{
 const f=fixture()
 try{
  expect(()=>f.inbox.commit({sessionId:'assistant',requestKey:'reroute-'+kind,decisions:[{inputId:f.supplement.inputId,intents:[{kind,quote:'补充核对这一条材料',taskId:f.taskId,expectedRevision:1,expectedControlRevision:1}]}]})).toThrow('assistant_handback_reassignment')
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM assistant_intents WHERE parent_input_id=?').get(f.supplement.inputId)?.n)).toBe(0)
  expect(f.db.readTx(tx=>tx.prepare('SELECT state FROM assistant_input_ownership WHERE input_id=? AND task_id=?').get(f.supplement.inputId,f.taskId)?.state)).toBe('handback')
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM tasks').get()?.n)).toBe(1)
 }finally{f.db.close()}
})
it('allows a different task to take the returned input and a fresh explicit user input to revise the previous task',()=>{
 const f=fixture()
 try{
  const routed=f.inbox.commit({sessionId:'assistant',requestKey:'different-task',decisions:[{inputId:f.supplement.inputId,intents:[{kind:'accept',quote:'补充核对这一条材料',title:'另行安排'}]}]})
  expect(routed.results[0]!.taskId).not.toBe(f.taskId)
  const fresh=f.inbox.admit({sessionId:'assistant',clientMessageId:'fresh-delegation',content:'新要求改为核对两条材料'})
  const revised=f.inbox.commit({sessionId:'assistant',requestKey:'fresh-revision',decisions:[{inputId:fresh.inputId,intents:[{kind:'revise',quote:'新要求改为核对两条材料',taskId:f.taskId,expectedRevision:1,expectedControlRevision:1}]}]})
  expect(revised.results[0]!.taskId).toBe(f.taskId)
  expect(f.db.readTx(tx=>tx.prepare('SELECT requirements FROM tasks WHERE id=?').get(f.taskId)?.requirements)).toBe('新要求改为核对两条材料')
 }finally{f.db.close()}
})

it('asks for a new choice after consecutive handbacks instead of creating a third task for the same fragment',()=>{
 const f=fixture()
 try{
  const first=f.inbox.commit({sessionId:'assistant',requestKey:'take-over',decisions:[{inputId:f.supplement.inputId,intents:[{kind:'accept',quote:'补充核对这一条材料',title:'接手任务'}]}]}).results[0]!
  f.inbox.handback({sessionId:'assistant',inputId:first.inputId,taskId:first.taskId!,expectedOwnershipRevision:1,reason:'也无法处理'})
  expect(f.inbox.pendingForRouter('assistant').map(i=>i.inputId)).toEqual([first.inputId])
  const retry={sessionId:'assistant',requestKey:'third-attempt',decisions:[{inputId:first.inputId,intents:[{kind:'accept' as const,quote:'补充核对这一条材料',title:'再次创建同一任务'}]}]}
  const settled=f.inbox.commit(retry)
  expect(settled.results[0]?.kind).toBe('clarify')
  expect(f.inbox.commit(retry)).toMatchObject({duplicate:true,results:settled.results})
  expect(f.inbox.pendingForRouter('assistant')).toEqual([])
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM tasks').get()?.n)).toBe(2)
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM task_runs WHERE task_id<>?').get(f.taskId)?.n)).toBe(1)
  expect(f.inbox.timeline('assistant').filter(m=>m.kind==='reply'&&m.inputId===first.inputId)).toHaveLength(1)
 }finally{f.db.close()}
})

for(const method of ['handback','returnInput'] as const)it('settles an already handled shared fragment after its last owner uses '+method,()=>{
 const db=new OpsDatabase(':memory:',true),inbox=new AssistantInbox(db),sessionId='assistant'
 try{
  db.writeTx(tx=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
  const root=inbox.admit({sessionId,clientMessageId:'two',content:'处理甲；处理乙'})
  const [a,b]=inbox.commit({sessionId,requestKey:'split',decisions:[{inputId:root.inputId,intents:[{kind:'accept',quote:'处理甲',title:'甲'},{kind:'accept',quote:'处理乙',title:'乙'}]}]}).results
  const inputId=a!.inputId,expectedOwnershipRevision=1
  db.writeTx(tx=>tx.prepare("INSERT INTO assistant_input_ownership(input_id,task_id,mode,state,task_revision,control_revision,updated_at) VALUES(?,?,'own','assigned',1,1,1)").run(inputId,b!.taskId!))
  for(const state of ['delivered','included','handled'] as const)inbox.advanceOwnership({sessionId,inputId,taskId:a!.taskId!,expectedOwnershipRevision,state})
  expect(inbox.pendingForRouter(sessionId)).toEqual([])
  const q={sessionId,inputId,taskId:b!.taskId!,expectedOwnershipRevision,reason:'第二经办者无法处理甲',requestKey:'return-a',expectedRevision:1,expectedControlRevision:1}
  inbox[method](q)
  expect(inbox.pendingForRouter(sessionId)).toEqual([])
  expect(db.readTx(tx=>tx.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(inputId)?.state)).toBe('handled')
  expect(db.readTx(tx=>tx.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(b!.inputId)?.state)).toBe('assigned')
 }finally{db.close()}
})
