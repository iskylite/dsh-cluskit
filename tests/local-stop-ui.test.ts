import {expect,it} from 'vitest'
import {localStop} from '../packages/plugin-ops-ui/client/local-stop.ts'
import {taskLabel,type Snapshot} from '../packages/plugin-ops-ui/client/model.ts'
import type {TaskItem,UiState} from '../packages/plugin-ops-ui/src/contract.ts'
import type {DockOverview} from '../packages/plugin-ops-ui/src/dock-contract.ts'
const target={sessionId:'display',taskId:'task'}
const item:TaskItem={id:'task',title:'核对',status:'active',reason:'running',controlIntent:'run',controlRevision:4,revision:3,anchorTurnId:null,updatedAt:0,children:[]}
const o:DockOverview={task:{...item,kind:'general',scope:'local',accepted:false},recoveryGeneration:7}
const mode={mode:'staged_routing',router:null,worker:null,eval:null} as const
const data:UiState={assistantSessionId:'display',assistantId:'assistant',bindingRevision:2,recovery:{generation:7,quarantined:false},pendingCount:0,policy:{active:mode,effectiveNext:mode,revision:1},items:[item]}
const snapshot:Snapshot={current:'display',phase:'ready',data}
it('keys irreversible review to the current scope and all four owner revisions',()=>{
 const plan=localStop(snapshot,target,o)!
 expect(plan.request).toEqual({...target,intent:'stop',expectedRevision:3,expectedControlRevision:4,expectedGeneration:7,expectedBindingRevision:2,reason:expect.any(String)})
 for(const delta of [{assistantId:'other'},{bindingRevision:3}])
  expect(localStop({...snapshot,data:{...data,...delta}},target,o)!.key).not.toBe(plan.key)
 for(const delta of [{phase:'loading' as const},{current:'other'},{phase:'disconnected' as const},{data:null}])
  expect(localStop({...snapshot,...delta},target,o)).toBeUndefined()
 for(const delta of [{bindingRevision:0},{items:[]},{assistantSessionId:'other'},{recovery:{generation:8,quarantined:false}},{recovery:{generation:7,quarantined:true}}])
  expect(localStop({...snapshot,data:{...data,...delta}},target,o)).toBeUndefined()
 for(const change of [{id:'other'},{accepted:true},{controlRevision:5},{controlIntent:'stop'},{revision:4},{status:'cancelled'}])
  expect(localStop(snapshot,target,{...o,task:{...o.task,...change}})).toBeUndefined()
 for(const kind of ['discovery','incident','benchmark','pod_delivery']){
  const kindPlan=localStop(snapshot,target,{...o,task:{...o.task,kind}})
  expect(kindPlan?.request).toEqual({...target,intent:'stop',expectedRevision:3,expectedControlRevision:4,expectedGeneration:7,expectedBindingRevision:2,reason:expect.any(String)})
 }
})
it('local stop does not claim remote exit or infer a remote job from an absent identifier',()=>{
 const stopped={...item,status:'cancelled',controlIntent:'stop' as const}
 const child={id:'op',kind:'operation' as const,status:'awaiting_confirmation',label:'作业'}
 expect(taskLabel({...stopped,children:[child]})).toEqual({text:'本地已停止',tone:'gray'})
 expect(taskLabel({...stopped,children:[{...child,remoteJobId:'job'}]})).toEqual({text:'本地已停止',tone:'gray',secondary:'远端待核对'})
 expect(taskLabel({...stopped,children:[{...child,remoteJobId:'job',status:'completed'}]})).toEqual({text:'本地已停止',tone:'gray'})
})
