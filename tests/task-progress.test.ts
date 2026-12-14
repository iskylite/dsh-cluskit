import {expect,it} from 'vitest'
import {taskProgress} from '../packages/plugin-ops-ui/client/task-progress.ts'
import type {RuntimeTaskView} from '@cluskit/plugin-ops-store'
import type {DockReceipt} from '../packages/plugin-ops-ui/src/dock-contract.ts'

const run:RuntimeTaskView['runs'][number]={runId:'a',stage:'initial',state:'completed',createdAt:100,updatedAt:300,assignmentId:null,executionSessionId:null,fence:null}
const report:RuntimeTaskView['reports'][number]={reportId:'report',sha256:'private',summary:'private',runId:'a',kind:'ready',storedAt:150,appliedAt:250,staleReason:null}
const receipt:DockReceipt={id:'r',label:'private',kind:'effect',status:'accepted',at:200}

it('shows dated evidence, not a guessed start, task completion, acceptance or raw text',()=>{
 const rows=taskProgress({runs:[run],reports:[report]},[receipt])
 expect(rows.map(r=>[r.at,r.label,r.badge[0]])).toEqual([[300,'首次执行','本段结束'],[250,'报告','已记录'],[200,'远端作业','已受理']])
 expect(JSON.stringify(rows)).not.toContain('private')
})
it('keeps a late report separate from acceptance and does not claim a remote exit on unknown',()=>{
 const rows=taskProgress({runs:[],reports:[{...report,staleReason:'stale_runtime_assignment'}]},
  [{...receipt,kind:'acceptance'},{...receipt,id:'unknown',status:'unknown'}])
 expect(rows.map(r=>r.badge[0])).toEqual(['验收通过','待核对','未采用'])
 expect(rows.at(-1)?.at).toBe(150)
})
it('skips missing and out of range timestamps, preserving valid tied records',()=>{
 const rows=taskProgress({runs:[{...run,updatedAt:NaN}],reports:[{...report,appliedAt:0}]},[{...receipt,at:Number.MAX_SAFE_INTEGER}])
 expect(rows).toEqual([])
 const held={...receipt,kind:'physical_hold',status:'held'} as const
 const tied=taskProgress({runs:[],reports:[]},[{...held,operationId:'1'},{...held,operationId:'2'}])
 expect(new Set(tied.map(r=>r.key)).size).toBe(2)
})
