import {assistantOnly,type Snapshot} from './model.ts'
import type {DockOverview,DockTarget} from '../src/dock-contract.ts'

/** Only submit the exact owner projection reviewed alongside this overview. */
export function localStop(s:Snapshot|undefined,target:DockTarget,o:DockOverview){
 const d=s?.data,t=o.task
 if(!s||s.phase!=='ready'||!assistantOnly(s)||s.current!==target.sessionId||!d?.assistantId||d.recovery.quarantined||
    t.id!==target.taskId||t.kind!=='general'||t.accepted||!['active','waiting_user','interrupted'].includes(t.status)||
    !['run','pause'].includes(t.controlIntent)||o.recoveryGeneration!==d.recovery.generation)return
 const item=d.items?.find(x=>x.id===t.id),binding=d.bindingRevision
 if(!item||item.accepted||item.status!==t.status||item.controlIntent!==t.controlIntent||
    item.revision!==t.revision||item.controlRevision!==t.controlRevision||!binding||
    ![binding,t.revision,t.controlRevision,d.recovery.generation].every(x=>Number.isSafeInteger(x)&&x>0))return
 const request={sessionId:target.sessionId,taskId:t.id,intent:'stop' as const,expectedRevision:item.revision,
  expectedControlRevision:item.controlRevision,expectedBindingRevision:binding,expectedGeneration:d.recovery.generation,
  reason:'用户在事项详情确认停止本地推进'}
 return {key:JSON.stringify([d.assistantId,request,t.title,t.status,t.controlIntent]),request}
}
