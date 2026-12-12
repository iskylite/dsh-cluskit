import {useState,useSyncExternalStore} from 'react'
import type {PropsRuntime} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {ContextBreakdownProjection} from '@deepseek-ai/dsh-token-meter/client'
import {Button,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import type {OpsContextPressure} from '../../plugin-rsi-eval/src/context-budget.ts'
import {assistantOnly,type AssistantStore} from './model.ts'
import {pressureReading,pressureLimitText} from './context-pressure-model.ts'
import './context-pressure.css'

const number=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0})
function amount(value:number){return number.format(value)}
export function PressureDetails({p,composition}:{p:OpsContextPressure;composition:ContextBreakdownProjection|undefined}){
 return <div className="cluskit-pressure-details">
  <p>{pressureLimitText(p).description} 以下数值来自最近一次完整请求测量。</p>
  <dl>
   <div><dt>Token 用量（含预留）</dt><dd>{amount(p.estimated+p.reserve)} / {amount(p.tokenCeiling)}</dd></div>
   <div><dt>请求估算 + 输出预留</dt><dd>{amount(p.estimated)} + {amount(p.reserve)} Token</dd></div>
   <div><dt>模型窗口</dt><dd>{amount(p.window)} Token</dd></div>
   <div><dt>请求字节</dt><dd>{amount(p.bytes)} / {amount(p.byteCeiling)} B</dd></div>
   <div><dt>其中：运行时注入</dt><dd>约 {amount(p.runtimeEstimated)} Token · {amount(p.runtimeBytes)} B</dd></div>
  </dl>
  {composition&&<><p>宿主估算的内容构成（不用于预算判定）</p><dl>
   <div><dt>系统提示</dt><dd>约 {amount(composition.systemTokens)} Token</dd></div>
   <div><dt>工具定义</dt><dd>约 {amount(composition.toolsTokens)} Token</dd></div>
   <div><dt>对话</dt><dd>约 {amount(composition.messageTokens)} Token</dd></div>
  </dl></>}
 </div>
}

function Meter({p,composition}:{p:OpsContextPressure;composition:Parameters<typeof PressureDetails>[0]['composition']}){
 const [open,setOpen]=useState(false)
 const reading=pressureReading(p.ratio),{over}=pressureLimitText(p)
 const label='上下文已用 '+reading+(over?'，'+over+'已超限':'')
 return <span data-cluskit-ops-pressure="" data-cluskit-session-ui="">
  <Button size="sm" className="cluskit-pressure-trigger" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open}
   data-over={over||undefined} onClick={()=>setOpen(true)}>
   <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" strokeWidth="2">
    <circle cx="8" cy="8" r="6" stroke="var(--dsw-alias-border-l3)"/>
    <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="100"
     strokeDasharray={Math.min(100,100*p.ratio)+' 100'} transform="rotate(-90 8 8)"/>
   </svg>{reading}{over?' · '+over+'超限':''}
  </Button>
  <Modal open={open} title={'上下文已用 '+reading} closeLabel="关闭" onClose={()=>setOpen(false)}>
   <PressureDetails p={p} composition={composition}/>
  </Modal>
 </span>
}

export function mountOpsPressure(slots:SlotRegistry,store:AssistantStore){
 const slot='conversation.composer.dock'
 return slots.inject(slot,()=>slots.register({name:slot,id:'cluskit-ops-context-pressure',order:100},function OpsPressure({sessionId,useProjection}:PropsRuntime<typeof slot>){
  const scope=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
  const p=useProjection('cluskitOpsContextPressure'),composition=useProjection('contextBreakdown')
  if(!assistantOnly(scope)||scope.current!==sessionId)return null
  // No current private measurement: retain the existing native dock unchanged.
  return p?<Meter key={sessionId} p={p} composition={composition}/>:null
 }))
}
