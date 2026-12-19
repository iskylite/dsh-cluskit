import {useEffect,useId,useRef,useState} from 'react'
import {Button,Checkbox,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {probeOutcome,probePreview} from './settings-probe.ts'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure} from './settings-controls.tsx'
import type {ModelChoice,PolicyDraft,PolicyProbeResult,PolicySettingsSnapshot,Role,SettingsRoute} from '../src/settings-policy.ts'
import type {PolicyMode} from '../src/policy.ts'
import './settings-policy.css'

export type PolicySettingsCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type Props={call:PolicySettingsCall;openNativeModels:()=>void;onSaved?:()=>void}
type State=Omit<PolicySettingsSnapshot,'models'|'unavailable'>
const modes={staged_routing:['智能路由','路由模型快速分拣意图并派发；自由对话与复杂任务交给执行模型并发流式处理'],single_model:['单模型','问答与任务共用同一个模型'],
 deterministic_only:['仅规则（不调模型）','不调用模型，继续使用内置规则与手动任务操作']} as const
const roles=['router','worker','eval','watchdog','errorAnalyst'] as const
const roleCopy={
 router:['1. 主助手协调模型（Router）','L1 对话 / TaskFlow 编排 / 同步期 AI 域分类。推荐响应快、结构化输出稳定的模型（默认关闭深度思考保证秒回）。'],
 worker:['2. 任务执行模型（Worker）','L2 Task Worker / 受控 Subagent / 并发流式作答。解除步数/超时/Token 截断，仅由 Watchdog 守护异常停滞或死循环。'],
 eval:['3. 评测与提炼模型（Eval）','可选 · 用于 Skill 提炼提案与离线对比评测；可复用任务执行模型。'],
 watchdog:['4. Watchdog 监控模型','默认启用 · 后台每 10s 巡检运行中 Worker，检测长时间无输出或原地反复重复调用并决定告警或中止（仅无工具确认）。'],
 errorAnalyst:['5. 报错分析模型','默认启用 · Worker 异常终止且原生退出码不足以定位时触发（零工具、仅读表面调用链，10s 内输出原因与建议）。'],
} as const
interface RuntimeSettings{revision:number;modelSlots:number;maxResident:number;maxCalls:number;maxTokens:number}
const runtimeErrorText=(error:unknown)=>{
 const code=error instanceof Error?error.message:''
 if(code.includes('conflict'))return '并发槽位设置已被其他窗口修改，请刷新后重试。'
 if(code.includes('quarantine'))return '处于恢复隔离期，并发槽位暂不可更改。'
 if(code.includes('assistant'))return '尚未初始化运维助手，请先初始化后再调整并发槽位。'
 return '并发槽位设置未收到确认，当前草稿已保留。'
}
const runtimeChanged=(a:RuntimeSettings|null,b:RuntimeSettings|null)=>!!a&&!!b&&(a.modelSlots!==b.modelSlots||a.maxResident!==b.maxResident||a.maxCalls!==b.maxCalls||a.maxTokens!==b.maxTokens)
const routes=(p:SettingsRoute)=>JSON.stringify([p.provider,p.model])
export const selectedRoute=(role:Role,option:ModelChoice):SettingsRoute=>{
 const reasoningEffort=role==='router'?(['off','minimal','low'] as const).find(id=>option.efforts.some(e=>e.id===id)):undefined
 return {provider:option.provider,model:option.model,...(reasoningEffort?{reasoningEffort}:{})}
}
function match(models:ModelChoice[],r:SettingsRoute|null){return r===null?undefined:models.find(m=>m.provider===r.provider&&m.model===r.model)}
function label(models:ModelChoice[],r:SettingsRoute|null){
 const m=match(models,r)
 return r===null?'未配置':(m?m.modelName+' · '+m.providerName:r.provider+'/'+r.model)+
   (r.reasoningEffort?' · '+(m?.efforts.find(e=>e.id===r.reasoningEffort)?.name??r.reasoningEffort):'')
}
function ModePicker({draft,update,disabled}:{draft:PolicyDraft;update:(p:PolicyDraft)=>void;disabled:boolean}){
 const help=useId(),options=(Object.keys(modes) as PolicyMode[]).map(value=>({value,label:modes[value][0],title:modes[value][1]}))
 return <div className="cluskit-policy-row" role="group" aria-label="默认调度模式与生效边界" aria-describedby={help}>
  <div>
   <h3>默认调度模式</h3>
   <p>{modes[draft.mode][1]}</p>
   <span hidden id={help}>{options.map(o=>o.label+'：'+o.title).join('。')}</span>
  </div>
  <DshSelect label="默认调度模式" value={draft.mode} options={options} disabled={disabled} onChange={mode=>update({...draft,mode})}/>
 </div>
}
function RoutePicker({role,models,current,disabled,update}:{role:Role;models:ModelChoice[];current:SettingsRoute|null;disabled:boolean;update:(r:SettingsRoute|null)=>void}){
 const [title,body]=roleCopy[role],r=match(models,current),knownEffort=current?.reasoningEffort!==undefined&&r?.efforts.some(e=>e.id===current.reasoningEffort)
 const value=current===null?'':routes(current)
 const usable=(m:ModelChoice)=>role==='router'?m.canUseForRouter:m.canUseForConversation
 const blockReason=(m:ModelChoice)=>role==='router'?m.routerBlockedReason:m.blockedReason
 const available=models.map(model=>{
  const name=model.modelName+' · '+model.providerName
  const allowed=usable(model)
  const state=!allowed?(blockReason(model)??'模型配置无效'):!model.proven?(model.routeReason??'提供方未就绪'):undefined
  return {value:routes(model),label:state?name+'（'+state+'）':name,group:model.providerName,disabled:!allowed}
 })
 const options=[{value:'',label:'未配置'},...(current&&!r?[{value,label:label(models,current)+'（不在当前模型列表）',disabled:true}]:[]),...available]
 const efforts=[{value:'',label:'提供方默认'+(r?.defaultEffort?' · '+(r.efforts.find(e=>e.id===r.defaultEffort)?.name??r.defaultEffort):'')},
  ...(current?.reasoningEffort!==undefined&&!knownEffort?[{value:current.reasoningEffort,label:current.reasoningEffort+'（不再提供）',disabled:true}]:[]),
  ...(r?.efforts.map(e=>({value:e.id,label:e.name}))??[])]
 return <div className="cluskit-policy-row">
  <div><h3>{title}</h3><p>{body}</p>
   {role==='router'&&r&&usable(r)&&!r.efforts.some(e=>e.id==='off')&&<p>{r.efforts.length?'该模型没有 off 档位，推理可能增加路由延迟。':'使用提供方默认设置，不保证关闭推理。'}</p>}
   {r&&usable(r)&&!r.proven&&<p role="alert">{r.routeReason?`当前不可用：${r.routeReason}。`:'所选模型提供方尚未就绪，请检查「模型」设置中的接口与密钥，暂不发送测试请求。'}</p>}
   {r&&!usable(r)&&<p role="alert">{blockReason(r)??'模型配置无效'}，请更换模型。</p>}</div>
  <div className="cluskit-policy-selects">
   <DshSelect label={title} value={value} options={options} disabled={disabled} onChange={next=>{
    if(!next){update(null);return}
    const selected=models.find(model=>routes(model)===next&&usable(model))
    if(selected)update(selectedRoute(role,selected))
   }}/>
   {current&&(!disabled&&r?.efforts.length||current.reasoningEffort!==undefined)?
    <div className="cluskit-policy-effort"><span>推理强度</span>
     <DshSelect label={title+'推理强度'} value={current.reasoningEffort??''} options={efforts} disabled={disabled||!r?.efforts.length}
     onChange={next=>update({provider:current.provider,model:current.model,...next?{reasoningEffort:next}:{}})}/>
    </div>:null}
  </div>
 </div>
}
function errorText(error:unknown){
 const code=error instanceof Error?error.message:''
 if(code.includes('quarantine'))return '处于恢复隔离期，模型策略暂不可更改。'
 if(code.includes('effort'))return '模型的推理强度选项已变化，请重新选择。'
 if(code.includes('router_reasoning'))return '请选择未声明推理档位或支持 off、minimal、low 之一的路由模型。'
 if(code.includes('unproven_route'))return '所选模型提供方未就绪，请先检查「设置 → 模型」中的配置。'
 if(code.includes('unproven_capabilities'))return '该模型不支持文本输入或上下文参数配置有误，请刷新模型目录查看。'
 if(code.includes('unavailable'))return '所选模型当前不可用，请刷新模型目录后重新选择。'
 return '此次请求没有收到确认，未清除当前草稿。'
}
const hasRequired=(d:PolicyDraft)=>d.mode==='deterministic_only'||!!d.worker&&(d.mode==='single_model'||!!d.router)
const same=(a:PolicyDraft,b:PolicyDraft)=>JSON.stringify(a)===JSON.stringify(b)

export function PolicySettings({call,openNativeModels,onSaved}:Props){
 const [before,setBefore]=useState<PolicySettingsSnapshot|null>(null),[draft,setDraft]=useState<PolicyDraft|null>(null)
 const [conflict,setConflict]=useState<PolicySettingsSnapshot|null>(null),[busy,working]=useState(false),[error,setError]=useState('')
 const [note,setNote]=useState(''),[probed,probes]=useState<PolicyProbeResult|null>(null),[confirming,confirm]=useState(false)
 const [sessionId,setSessionId]=useState<string|null>(null),[runtime,setRuntime]=useState<RuntimeSettings|null>(null),[runtimeDraft,setRuntimeDraft]=useState<RuntimeSettings|null>(null)
 const [runtimeBusy,setRuntimeBusy]=useState(false),[runtimeError,setRuntimeError]=useState(''),[runtimeNote,setRuntimeNote]=useState('')
 const pending=useRef<AbortController|null>(null)
 const update=(next:PolicyDraft)=>{setDraft(next);setError('');setNote('');probes(null);confirm(false)}
 async function loadRuntime(signal?:AbortSignal){
  setRuntimeError('')
  try{
   const state=await call<{assistantSessionId?:string|null}>('cluskit.ui/state',{},signal)
   if(signal?.aborted)return
   const sid=typeof state?.assistantSessionId==='string'?state.assistantSessionId:null
   setSessionId(sid)
   if(!sid){setRuntime(null);setRuntimeDraft(null);return}
   const settings=await call<RuntimeSettings>('cluskit.ui/runtimeSettings',{sessionId:sid},signal)
   if(signal?.aborted)return
   setRuntime(settings);setRuntimeDraft(settings)
  }catch(e){if(!signal?.aborted)setRuntimeError(runtimeErrorText(e))}
 }
 async function initAssistant(){
  if(runtimeBusy)return
  setRuntimeBusy(true);setRuntimeError('')
  try{
   await call('cluskit.ui/openAssistant',{})
   await loadRuntime(pending.current?.signal)
  }catch(e){setRuntimeError(runtimeErrorText(e))}
  finally{setRuntimeBusy(false)}
 }
 useEffect(()=>{
  const c=new AbortController()
  pending.current?.abort();pending.current=c
  void call<PolicySettingsSnapshot>('cluskit.ui/policySettings',{},c.signal).then(v=>{
   if(!c.signal.aborted){setBefore(v);setDraft(v.draft)}
  },e=>{if(!c.signal.aborted)setError(errorText(e))})
  const runtimeLoad=new AbortController()
  void loadRuntime(runtimeLoad.signal)
  return ()=>{pending.current?.abort();pending.current=null;runtimeLoad.abort()}
 },[call])
 const loadLatest=async(signal:AbortSignal)=>call<PolicySettingsSnapshot>('cluskit.ui/policySettings',{},signal)
 const run=async(action:'save'|'probe'|'refresh'|'rollback',targetRevision?:number)=>{
  if(pending.current&&busy)return
  pending.current?.abort()
  const c=new AbortController()
  pending.current=c;working(true);setError('');setNote('');probes(null);confirm(false)
  try{
   if(action==='refresh'){
    const v=await loadLatest(c.signal)
    if(c.signal.aborted)return
    if(draft&&before&&!same(draft,before.draft)&&v.revision!==before.revision)setConflict(v)
    else{setBefore(v);if(!draft||!before||same(draft,before.draft))setDraft(v.draft)}
    return
   }
   if(!draft||!before||conflict)return
   const requested={...draft,expectedRevision:before.revision}
   if(action==='probe'){
    const response=await call<PolicyProbeResult>('cluskit.ui/probePolicySettings',requested,c.signal)
    if(!c.signal.aborted)probes(response)
   }else if(action==='rollback'&&targetRevision!==undefined){
    const response=await call<State>('cluskit.ui/rollbackPolicySettings',{targetRevision,expectedRevision:before.revision},c.signal)
    if(!c.signal.aborted){
     setBefore({...before,...response});setDraft(response.draft)
     setNote(`已将策略回滚至版本 v${targetRevision}（对新任务或下一回合生效）。`)
     onSaved?.()
    }
   }else{
    const response=await call<State>('cluskit.ui/savePolicySettings',requested,c.signal)
    if(c.signal.aborted)return
    setBefore({...before,...response});setDraft(response.draft)
    let savedRuntime=false
    if(sessionId&&runtime&&runtimeDraft&&runtimeChanged(runtimeDraft,runtime)){
     try{
      const configured=await call<RuntimeSettings>('cluskit.ui/configureRuntime',{sessionId,expectedRevision:runtime.revision,requestKey:crypto.randomUUID(),modelSlots:runtimeDraft.modelSlots,maxResident:runtimeDraft.maxResident,maxCalls:runtimeDraft.maxCalls,maxTokens:runtimeDraft.maxTokens},c.signal)
      if(c.signal.aborted)return
      setRuntime(configured);setRuntimeDraft(configured);savedRuntime=true
      setRuntimeNote('并发槽位与预算已保存，仅对新任务或旧任务下一推理回合生效。')
     }catch(e){if(!c.signal.aborted)setRuntimeError(runtimeErrorText(e))}
    }
    if(!c.signal.aborted){
     setNote(savedRuntime?'策略与并发槽位已保存。':'策略已保存。')
     onSaved?.()
    }
   }
  }catch(e){
   if(c.signal.aborted)return
   // A missing RPC reply is not a failed preflight. Some or all routes
   // may have answered before a dropped acknowledgement or revision change.
   const uncertain=action==='probe'?'未能确认测试结果（如果请求已发出可能产生少量费用），请核对后再试，当前草稿已保留。':''
   if(e instanceof Error&&e.message.includes('conflict')){
    if(uncertain)setError(uncertain)
    try{const latest=await loadLatest(c.signal);if(!c.signal.aborted)setConflict(latest)}catch{if(!c.signal.aborted)setError(uncertain?uncertain+'策略已由别处修改，请重新读取当前版本。':'策略已由别处修改。当前草稿仍保留；请重新读取当前版本。')}
   }else setError(uncertain||errorText(e))
  }finally{if(!c.signal.aborted)working(false)}
 }
 if(!before||!draft)return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  <p role={error?'alert':'status'}>{error||'正在读取原生模型目录…'}</p>
  {error&&<Button variant="outline" onClick={()=>void run('refresh')} disabled={busy}>重新读取</Button>}
 </section>
 const locked=before.quarantined||busy||runtimeBusy
 const ready=hasRequired(draft),preview=probePreview(draft,before.models),allowProbe=preview.eligible>0
 const evalReusesWorker=!!draft.worker&&!!draft.eval&&draft.eval.provider===draft.worker.provider&&draft.eval.model===draft.worker.model
 const runtimeDirty=runtimeChanged(runtimeDraft,runtime)
 const runtimeLocked=locked||!runtimeDraft
 const slotOptions=(values:number[],current:number,unit:string)=>[...new Set([...values,current])].sort((a,b)=>a-b).map(n=>({value:String(n),label:`${n} ${unit}`}))
 return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  <ModePicker draft={draft} update={update} disabled={locked}/>
  <div className="cluskit-policy-toolbar">
   <h3>模型配置</h3>
   <div className="cluskit-policy-actions">
    <Button size="sm" variant="ghost" onClick={()=>void run('refresh')} disabled={busy}>刷新模型目录</Button>
    <Button size="sm" variant="outline" onClick={openNativeModels}>前往「模型」添加</Button>
   </div>
  </div>
  <div>
   {roles.map(role=><div key={role} className="cluskit-policy-role">
    <RoutePicker role={role} models={before.models} current={draft[role]??null}
     disabled={locked||(draft.mode==='deterministic_only'&&role!=='watchdog'&&role!=='errorAnalyst')||(draft.mode==='single_model'&&role==='router')||(role==='watchdog'&&draft.watchdogEnabled===false)||(role==='errorAnalyst'&&draft.errorAnalystEnabled===false)}
     update={r=>update({...draft,[role]:r,...role==='worker'&&evalReusesWorker?{eval:r}:{}})}/>
    {role==='eval'&&<div className="cluskit-policy-reuse">
     <Checkbox label={`复用任务执行模型（${label(before.models,draft.worker)}）`} checked={evalReusesWorker}
      disabled={locked||draft.mode==='deterministic_only'||!draft.worker}
      onChange={next=>update({...draft,eval:next?draft.worker:null})}/>
    </div>}
    {role==='watchdog'&&<div className="cluskit-policy-reuse cluskit-policy-watchdog-opts">
     <Checkbox label="启用 Watchdog 监控" checked={draft.watchdogEnabled??true} disabled={locked}
      onChange={next=>update({...draft,watchdogEnabled:next})}/>
     {(draft.watchdogEnabled??true)&&<div className="cluskit-policy-watchdog-fields">
      <div className="cluskit-policy-inline-field"><span>静默阈值</span>
       <DshSelect label="无输出静默阈值" value={String(draft.watchdogSilentSec??90)} disabled={locked}
        options={[{value:'60',label:'60 秒'},{value:'90',label:'90 秒（默认）'},{value:'120',label:'120 秒'},{value:'180',label:'180 秒'},{value:'300',label:'300 秒'}]}
        onChange={v=>update({...draft,watchdogSilentSec:Number(v)})}/>
      </div>
      <div className="cluskit-policy-inline-field"><span>超时动作</span>
       <DshSelect label="触发动作策略" value={draft.watchdogAction??'alert_and_abort'} disabled={locked}
        options={[{value:'alert_and_abort',label:'告警并中止（默认）'},{value:'alert_only',label:'仅告警不中止'}]}
        onChange={v=>update({...draft,watchdogAction:v as 'alert_only'|'alert_and_abort'})}/>
      </div>
     </div>}
    </div>}
    {role==='errorAnalyst'&&<div className="cluskit-policy-reuse">
     <Checkbox label="启用报错分析（异常结束无明面报错时自动分析表层调用链）" checked={draft.errorAnalystEnabled??true} disabled={locked}
      onChange={next=>update({...draft,errorAnalystEnabled:next})}/>
    </div>}
   </div>)}
   {before.models.length===0&&<p>「设置 → 模型」中暂无可用模型，请先添加提供方，或继续使用「仅规则」模式。</p>}
   {before.unavailable>0&&<p>有 {before.unavailable} 个模型提供方目录读取失败，请检查其接口配置。</p>}
  </div>
  <section className="cluskit-policy-concurrency" aria-label="并发槽位与预算控制">
   <header className="cluskit-policy-concurrency-head">
    <h3>并发槽位与预算控制（TaskFlow 并行 + 受控 Subagent）</h3>
    <Tag tone={runtimeDirty?'warning':'neutral'}>{runtimeDirty?'有未保存更改':'已同步调度器'}</Tag>
   </header>
   {!sessionId?<div className="cluskit-policy-notice" role="status">
     <p>尚未初始化运维助手，初始化后可读取并保存调度器并发槽位。</p>
     <div className="cluskit-policy-actions"><Button size="sm" variant="outline" disabled={runtimeBusy} onClick={()=>void initAssistant()}>{runtimeBusy?'正在初始化…':'初始化运维助手'}</Button></div>
    </div>:!runtimeDraft?<p role={runtimeError?'alert':'status'}>{runtimeError||'正在读取调度器并发设置…'}</p>:<>
     <div className="cluskit-policy-row">
      <div><h3>最大并行 Worker 槽位（TaskFlow 并行度）</h3><p>控制同一时间可并行执行的任务与节点数；复杂多节点运维建议 6～16。</p></div>
      <DshSelect label="最大并行 Worker 槽位" value={String(runtimeDraft.modelSlots)} disabled={runtimeLocked}
       options={slotOptions([1,2,4,6,8,12,16],runtimeDraft.modelSlots,'个并发槽')}
       onChange={value=>{setRuntimeDraft(d=>d?{...d,modelSlots:Number(value)}:d);setRuntimeError('');setRuntimeNote('')}}/>
     </div>
     <div className="cluskit-policy-row">
      <div><h3>单 Worker 最大并行受控 Subagent 数量</h3><p>单任务分片只读排查时同时派发的子智能体数量上限。</p></div>
      <DshSelect label="单 Worker 最大并行受控 Subagent 数量" value={String(runtimeDraft.maxResident)} disabled={runtimeLocked}
       options={slotOptions([1,2,3,4,6,8,12,16],runtimeDraft.maxResident,'个子智能体')}
       onChange={value=>{setRuntimeDraft(d=>d?{...d,maxResident:Number(value)}:d);setRuntimeError('');setRuntimeNote('')}}/>
     </div>
    </>}
   <p className="cluskit-policy-concurrency-note">切换模型或并发上限仅对新任务或旧任务下一推理回合生效，不中断在途作业。</p>
   {runtimeError&&<p role="alert">{runtimeError}</p>}
   {runtimeNote&&<p role="status">{runtimeNote}</p>}
  </section>
  <div className="cluskit-policy-footer">
   {!ready&&<p role="status">路由或执行模型未选全，保存后将使用「仅规则（不调模型）」。</p>}
   {before.localProbeOnly&&<p>连通性测试由当前界面直接发送，结果不代表后台问答或任务的可用性。</p>}
   {before.quarantined&&<p role="status">恢复隔离期只读：可查看配置，暂不能测试连通性或保存更改。</p>}
   {conflict&&<div className="cluskit-policy-notice" role="alert">
    <strong>策略已由其他窗口保存为版本 {conflict.revision}。当前草稿已保留。</strong>
    <p>最新策略：{modes[conflict.draft.mode][0]}。执行模型：{label(conflict.models,conflict.draft.worker)}。</p>
    <div className="cluskit-policy-actions"><Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);setConflict(null)}}>保留草稿并核对新版</Button>
     <Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);update(conflict.draft);setConflict(null)}}>改用已保存版本</Button></div>
   </div>}
   {error&&<p role="alert" className="cluskit-policy-notice">{error}</p>}
   {note&&<p role="status">{note}</p>}
   {!locked&&preview.total>0&&!allowProbe&&<p role="status">当前所选模型暂不可测试连通性：{
    (draft.worker&&match(before.models,draft.worker)?.routeReason)||
    (draft.mode!=='single_model'&&draft.router&&(!match(before.models,draft.router)?.canUseForRouter?match(before.models,draft.router)?.routerBlockedReason:match(before.models,draft.router)?.routeReason))||
    '请确认已在「设置 → 模型」完成接口与密钥配置，或点击「刷新模型目录」。'
   }</p>}
   {probed&&<ul aria-label="连通性结果">{probed.checked.map(row=><li key={row.roles.join(',')}>{row.roles.map(r=>roleCopy[r][0]).join('、')}：{probeOutcome(row)}</li>)}</ul>}
   {confirming&&allowProbe&&<div className="cluskit-policy-notice" role="group" aria-label="确认测试连通性">
    <p>将向所选模型发送 {preview.total} 组固定短句（仅测试能否正常回复，可能产生极少费用），不发送任何对话记录、Skill、设备数据或工具。</p>
    {preview.eligible<preview.total&&<p>当前仅有 {preview.eligible} 项符合条件；未就绪的模型不会发送请求。</p>}
    <div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(false)}>取消</Button>
     <Button variant="outline" onClick={()=>void run('probe')} disabled={locked||!!conflict}>确认发送测试</Button>
    </div></div>}
   <div className="cluskit-policy-toolbar">
    <p>策略版本 {before.revision}{!same(before.active,before.draft)&&' · 保存的更改将在下一轮生效'}</p>
    <div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(v=>!v)} disabled={locked||!allowProbe||!!conflict}>测试连通性</Button>
     <Button variant="primary" onClick={()=>void run('save')} disabled={locked||!!conflict||(!runtimeDirty&&same(draft,before.draft))}>保存策略</Button>
    </div>
   </div>
   {before.history.length>0&&<SettingsDisclosure title={`策略修订历史（${before.history.length} 条）`} className="cluskit-policy-history">
    <ul className="cluskit-policy-history-list">
     {before.history.map(item=><li key={item.revision}>
      <div>
       <strong>v{item.revision} · {modes[item.draft.mode][0]}{item.revision===before.revision&&' '}</strong>
       {item.revision===before.revision&&<Tag tone="info">当前待生效/生效版</Tag>}
       <p>路由：{label(before.models,item.draft.router)} · 执行：{label(before.models,item.draft.worker)}</p>
       <p>{item.note||'策略修订'} · {new Date(item.createdAt).toLocaleString('zh-CN',{hour12:false})}</p>
      </div>
      {item.revision!==before.revision&&<Button size="sm" variant="outline" disabled={locked||!!conflict} onClick={()=>void run('rollback',item.revision)}>回滚到此版本</Button>}
     </li>)}
    </ul>
   </SettingsDisclosure>}
  </div>
 </section>
}
