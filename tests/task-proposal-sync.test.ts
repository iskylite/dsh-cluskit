import {describe,expect,it} from 'vitest'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {
 AssistantIdentity,
 OpsDatabase,
 TaskControl,
 deriveTaskDisplayState,
 enqueueRunIn,
 stampAssistantObjectIn,
} from '../packages/plugin-ops-store/src/index.ts'
import {resolveTaskProposalIn} from '../packages/plugin-ops-ui/src/cards-domains.ts'

async function withFixture(run:(ctx:{store:OpsDatabase;sessionId:string;taskId:string;questionId:string;proposalId:string})=>void){
 const dir=await mkdtemp(join(tmpdir(),'cluskit-proposal-sync-'))
 const store=new OpsDatabase(join(dir,'ops.db'),true)
 try{
  const sessionId='sess-prop-1'
  const identity=new AssistantIdentity(store)
  const {assistantId}=identity.bind(sessionId)
  const now=Date.now()
  let taskId=''
  const questionId='q-prop-1'
  const proposalId='task_proposal_sync01'
  store.writeTx(d=>{
   taskId=TaskControl.createTaskIn(d,sessionId,'导入表格并纳管','discovery')
   stampAssistantObjectIn(d,'task',taskId,assistantId)
   const runId=enqueueRunIn(d,{taskId,causeKind:'admission',causeRef:'in-prop-1',causeVersion:1,stage:'initial',inputIds:[]},now)
   d.prepare("UPDATE task_runs SET state='waiting',updated_at=? WHERE run_id=?").run(now,runId)
   d.prepare("UPDATE tasks SET status='waiting_user',status_reason='input_required',updated_at=? WHERE id=?").run(now,taskId)
   d.prepare("INSERT INTO run_wait_groups(group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage) VALUES('g-prop-1',?,1,'all','resume','blocked','blocked')").run(runId)
   d.prepare("INSERT INTO run_wait_members(wait_id,group_id,kind,target_ref,target_version,state) VALUES('w-prop-1','g-prop-1','user_input',?,1,'open')").run(questionId)
   d.prepare("INSERT INTO run_questions(question_id,run_id,wait_id,task_id,version,contract_revision,control_revision,generation,prompt,options_json,state) VALUES(?,?, 'w-prop-1', ?, 1, 1, 1, 1, '已发起提案，等待用户确认', '[]', 'pending')").run(questionId,runId,taskId)
   const list=[{
    proposalId,
    taskId,
    requestKey:'assign-1:rk-1',
    domain:'general',
    title:'转换两行表头 Excel',
    objective:'生成单行表头 CSV 供 discovery 导入',
    targets:[],
    reason:'两行表头需要预处理',
    evidenceRefs:[],
    state:'proposed',
    createdAt:now,
   }]
   d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run('worker_task_proposals:'+taskId,JSON.stringify(list))
  })
  run({store,sessionId,taskId,questionId,proposalId})
 }finally{
  store.close()
  await rm(dir,{recursive:true,force:true})
 }
}

describe('Cross-domain task proposal sync & lifecycle closure',()=>{
 it('prioritizes pending proposal over duplicate fallback question in deriveTaskDisplayState',async()=>{
  await withFixture(({store,taskId,proposalId})=>{
   const state=store.readTx(d=>deriveTaskDisplayState(d,taskId))
   expect(state).not.toBeNull()
   expect(state?.status).toBe('waiting_approval')
   expect(state?.badgeText).toBe('待确认联动')
   expect(state?.tone).toBe('amber')
   expect(state?.pendingAction?.kind).toBe('proposal')
   if(state?.pendingAction?.kind==='proposal'){
    expect(state.pendingAction.proposalId).toBe(proposalId)
    expect(state.pendingAction.title).toBe('转换两行表头 Excel')
    expect(state.pendingAction.domains).toEqual(['general'])
   }
  })
 })

 it('confirm_proposal creates linked task, is idempotent, and resolves source task pending question',async()=>{
  await withFixture(({store,sessionId,taskId,questionId,proposalId})=>{
   const res1=store.writeTx(d=>resolveTaskProposalIn(d,sessionId,proposalId,'confirm_proposal'))
   expect(res1.phase).toBe('applied')
   expect(res1.taskId).toBeTruthy()
   expect(res1.sourceTaskId).toBe(taskId)

   const res2=store.writeTx(d=>resolveTaskProposalIn(d,sessionId,proposalId,'confirm_proposal'))
   expect(res2.phase).toBe('applied')
   expect(res2.taskId).toBe(res1.taskId)

   const q=store.readTx(d=>d.prepare('SELECT state,answer FROM run_questions WHERE question_id=?').get(questionId))
   expect(q?.state).toBe('answered')
   expect(String(q?.answer)).toContain(res1.taskId!)

   const after=store.readTx(d=>deriveTaskDisplayState(d,taskId))
   expect(after?.pendingAction?.kind).not.toBe('proposal')
  })
 })

 it('cancel marks proposal cancelled and resolves source task pending question to wake it',async()=>{
  await withFixture(({store,sessionId,taskId,questionId,proposalId})=>{
   const res=store.writeTx(d=>resolveTaskProposalIn(d,sessionId,proposalId,'cancel'))
   expect(res.phase).toBe('rejected')
   expect(res.sourceTaskId).toBe(taskId)

   const raw=store.readTx(d=>d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('worker_task_proposals:'+taskId))
   const list=JSON.parse(String(raw?.value)) as Array<{state:string}>
   expect(list[0]?.state).toBe('cancelled')

   const q=store.readTx(d=>d.prepare('SELECT state,answer FROM run_questions WHERE question_id=?').get(questionId))
   expect(q?.state).toBe('answered')
   expect(String(q?.answer)).toContain('暂不采纳')

   const after=store.readTx(d=>deriveTaskDisplayState(d,taskId))
   expect(after?.pendingAction?.kind).not.toBe('proposal')
  })
 })
})
