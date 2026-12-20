import {useRef,useState} from 'react'
import {Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {RuntimeTaskView} from '@cluskit/plugin-ops-store'
import {assistantOnly,type AssistantStore,type Snapshot} from './model.ts'
import {ConfirmAction} from './ops-content-controls.tsx'
import type {RuntimeCall} from './runtime-task.tsx'

type Props={sessionId:string;view:RuntimeTaskView;scope:Snapshot;store:AssistantStore;call:RuntimeCall;refresh:()=>void;disabled:boolean}
type Receipt={sourceId:string;revision:number;enabled:boolean;nextUtc:number|null}
const utc=(ms:number)=>new Date(ms).toISOString()

/** This owner action records due times, not the task's business request.
 * No natural-language answer, tool call or Worker may click through it. */
export function ScheduleObservation({sessionId,view,scope,store,call,refresh,disabled}:Props){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('')
 const locked=useRef(false)
 const {taskId,revision,controlRevision}=view.task,x=view.observation!,current=scope.data
 if(!current)return null
 const valid=()=>{
  const s=store.snapshot(),item=s.data?.items?.find(t=>t.id===taskId)
  return s.phase==='ready'&&assistantOnly(s)&&s.current===sessionId&&s.data?.assistantId===current.assistantId&&
   s.data?.bindingRevision===current.bindingRevision&&s.data?.recovery.generation===current.recovery.generation&&!s.data?.recovery.quarantined&&
   item?.controlRevision===controlRevision&&item.revision===revision
 }
 const start=!x.enabled&&x.revision>0,expired=start&&x.firstUtc<=Date.now()
 const label=x.enabled?'停用':start?'仅观察':'保存为停用'
 const description='「'+x.name+'」从 '+x.stamp+' 开始，每 '+(x.intervalMs/1000)+' 秒一次，错过'+(x.misfire==='skip'?'跳过':'补一次')+'。'
 const limit=x.enabled?'停用后不再记录新的到期时间。':start?'只记录到期时间，不调用模型或执行任务。该计划独立运行，需另行停用。':'本次只保存时间安排，不启用，不执行任务。'
 const requestKey=['observation',taskId,current.bindingRevision,current.recovery.generation,revision,controlRevision,x.revision].join(':')
 const confirm=async()=>{
  if(locked.current||disabled||!valid()||!x.enabled&&!x.canPublish||start&&x.firstUtc<=Date.now())return
  locked.current=true;setBusy(true);setMessage('')
  const stamp={sessionId,expectedBindingRevision:current.bindingRevision,expectedGeneration:current.recovery.generation,
   scheduleId:x.scheduleId,expectedRevision:x.revision,requestKey,origin:{taskId,expectedTaskRevision:revision,expectedControlRevision:controlRevision}}
  try{
   const r=x.enabled?await call<Receipt>('disableAssistantSchedule',stamp):await call<Receipt>('publishAssistantSchedule',
    {...stamp,firstUtc:x.firstUtc,intervalMs:x.intervalMs,misfire:x.misfire,enabled:start})
   if(!r?.sourceId||r.revision!==x.revision+1||r.enabled!==start||r.nextUtc!==(start?x.firstUtc:null))throw Error('receipt_mismatch')
   if(valid())setMessage('计划已更新，正在核对状态。')
  }catch{if(valid())setMessage('未能确认结果，正在核对原计划。重试只核对同一请求。')}
  finally{locked.current=false;if(valid()){setBusy(false);refresh()}}
 }
 return <section className="cluskit-card-frame" aria-label="通用计划"><div className="cluskit-business-card" aria-busy={busy}>
  <header><h3>通用计划</h3><Tag tone="neutral">{x.enabled?(x.stale?'已失效 · 不再触发':'已启用 · 仅观察'):x.revision?'已停用':'尚未保存'}</Tag></header>
  <p>{description}<br/>首次时间（UTC）：{utc(x.firstUtc)}</p>
  <p>只记录到期时间，不调用模型或执行任务，不操作设备。启用后独立运行，需另行停用。</p>
  {x.stale&&<p>原计划的生效条件已变化，不会触发。请核对后另建计划。</p>}
  {x.nextUtc!==null&&<p>下次到期：{utc(x.nextUtc)}</p>}
  {x.last&&<p>最近到期：{utc(x.last.at)} · {x.last.disposition==='observed'?'已记录，未执行任务':x.last.disposition==='skipped'?'已跳过':'请核对记录'}</p>}
  {x.stale&&!x.enabled?null:expired?<p>首次时间已过，请重新指定未来的时间。</p>:!x.enabled&&!x.canPublish?<p>任务已变化，请重新核对时间安排。</p>:
   <footer><ConfirmAction variant="primary" disabled={disabled||busy||!valid()} onConfirm={()=>void confirm()}
    confirmation={{key:requestKey,title:'确认'+label+'计划',description:description+limit,confirmLabel:'确认'+label}}>复核{start?'仅观察':'停用计划'}</ConfirmAction></footer>}
  {message&&<p role="status">{message}</p>}
 </div></section>
}
