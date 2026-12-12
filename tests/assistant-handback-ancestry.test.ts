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
