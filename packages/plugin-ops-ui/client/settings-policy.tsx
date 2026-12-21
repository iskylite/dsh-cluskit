import {useEffect,useRef,useState} from 'react'
import {Button,IconCheckOutlineRegular,Switch,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {probeOutcome,probePreview} from './settings-probe.ts'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure} from './settings-controls.tsx'
import type {ModelChoice,PolicyDraft,PolicyProbeResult,PolicySettingsSnapshot,Role,SettingsRoute} from '../src/settings-policy.ts'
import './settings-policy.css'

export type PolicySettingsCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type Props={call:PolicySettingsCall;openNativeModels:()=>void;onSaved?:()=>void}
type State=Omit<PolicySettingsSnapshot,'models'|'unavailable'>

const REUSE_WORKER='__reuse_worker__'
const REUSE_ROUTER='__reuse_router__'

const roleShortNames:Record<Role,string>={
 router:'主助手协调模型',
 worker:'任务执行模型',
 eval:'评测与提炼模型',
 watchdog:'Watchdog 监控 Agent',
 errorAnalyst:'AI Worker 报错分析 Agent',
}

interface RuntimeSettings{revision:number;modelSlots:number;maxResident:number;maxCalls:number;maxTokens:number;workerSessionReuseSec:number}
const reuseOptions=(current:number)=>{
 const presets=[
  {value:'0',label:'不复用（每次新建）'},
  {value:'900',label:'15 分钟'},
  {value:'1800',label:'30 分钟（默认）'},
  {value:'3600',label:'1 小时'},
  {value:'21600',label:'6 小时'},
  {value:'86400',label:'24 小时'},
  {value:'-1',label:'始终复用'},
 ]
 const cur=String(current)
 return presets.some(p=>p.value===cur)?presets:[...presets,{value:cur,label:`${current} 秒`}]
}
const runtimeErrorText=(error:unknown)=>{
 const code=error instanceof Error?error.message:''
 if(code.includes('conflict'))return '并发槽位设置已被其他窗口修改，请刷新后重试。'
 if(code.includes('quarantine'))return '处于恢复隔离期，并发槽位暂不可更改。'
 if(code.includes('assistant'))return '尚未初始化运维助手，请先初始化后再调整并发槽位。'
 return '并发槽位设置未收到确认，当前草稿已保留。'
}
const runtimeChanged=(a:RuntimeSettings|null,b:RuntimeSettings|null)=>!!a&&!!b&&(a.modelSlots!==b.modelSlots||a.maxResident!==b.maxResident||a.maxCalls!==b.maxCalls||a.maxTokens!==b.maxTokens||a.workerSessionReuseSec!==b.workerSessionReuseSec)
const routes=(p:SettingsRoute)=>JSON.stringify([p.provider,p.model])
const samePair=(a:SettingsRoute|null|undefined,b:SettingsRoute|null|undefined)=>!!a&&!!b&&a.provider===b.provider&&a.model===b.model

export const selectedRoute=(role:Role,option:ModelChoice):SettingsRoute=>{
 const reasoningEffort=role==='router'?(['off','minimal','low'] as const).find(id=>option.efforts.some(e=>e.id===id)):undefined
 return {provider:option.provider,model:option.model,...(reasoningEffort?{reasoningEffort}:{})}
}

function match(models:ModelChoice[],r:SettingsRoute|null|undefined){
 return !r?undefined:models.find(m=>m.provider===r.provider&&m.model===r.model)
}
function shortModelLabel(models:ModelChoice[],r:SettingsRoute|null|undefined){
 if(!r)return '未配置'
 const m=match(models,r)
 return m?m.modelName:r.model
}
function label(models:ModelChoice[],r:SettingsRoute|null|undefined){
 const m=match(models,r)
 return !r?'未配置':(m?m.modelName+' · '+m.providerName:r.provider+'/'+r.model)+
   (r.reasoningEffort?' · '+(m?.efforts.find(e=>e.id===r.reasoningEffort)?.name??r.reasoningEffort):'')
}
function modelOptions(role:Role,models:ModelChoice[],current:SettingsRoute|null|undefined,extra?:{value:string;label:string}[]){
 const usable=(m:ModelChoice)=>role==='router'?m.canUseForRouter:m.canUseForConversation
 const blockReason=(m:ModelChoice)=>role==='router'?m.routerBlockedReason:m.blockedReason
 const r=match(models,current)
 const available=models.map(model=>{
  const name=model.modelName+' · '+model.providerName
  const allowed=usable(model)
  const state=!allowed?(blockReason(model)??'模型配置无效'):!model.proven?(model.routeReason??'提供方未就绪'):undefined
  return {value:routes(model),label:state?name+'（'+state+'）':name,group:model.providerName,disabled:!allowed}
 })
 return [
  ...(extra??[]),
  {value:'',label:'未配置'},
  ...(current&&!r?[{value:routes(current),label:label(models,current)+'（不在当前模型列表）',disabled:true}]:[]),
  ...available,
 ]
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
const hasRequired=(d:PolicyDraft)=>!!d.worker&&!!d.router
const same=(a:PolicyDraft,b:PolicyDraft)=>JSON.stringify(a)===JSON.stringify(b)

export function PolicySettings({call,openNativeModels,onSaved}:Props){
 const [before,setBefore]=useState<PolicySettingsSnapshot|null>(null),[draft,setDraft]=useState<PolicyDraft|null>(null)
 const [conflict,setConflict]=useState<PolicySettingsSnapshot|null>(null),[busy,working]=useState(false),[error,setError]=useState('')
 const [note,setNote]=useState(''),[probed,probes]=useState<PolicyProbeResult|null>(null),[confirming,confirm]=useState(false)
 const [sessionId,setSessionId]=useState<string|null>(null),[runtime,setRuntime]=useState<RuntimeSettings|null>(null),[runtimeDraft,setRuntimeDraft]=useState<RuntimeSettings|null>(null)
 const [runtimeBusy,setRuntimeBusy]=useState(false),[runtimeError,setRuntimeError]=useState(''),[runtimeNote,setRuntimeNote]=useState('')
 const pending=useRef<AbortController|null>(null)
 const update=(next:PolicyDraft)=>{
  setDraft(next);setError('');setNote('');probes(null);confirm(false)
 }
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
   const effectiveMode=draft.router&&draft.worker?'staged_routing':draft.mode
   const requested={...draft,mode:effectiveMode,expectedRevision:before.revision}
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
      const configured=await call<RuntimeSettings>('cluskit.ui/configureRuntime',{sessionId,expectedRevision:runtime.revision,requestKey:crypto.randomUUID(),modelSlots:runtimeDraft.modelSlots,maxResident:runtimeDraft.maxResident,maxCalls:runtimeDraft.maxCalls,maxTokens:runtimeDraft.maxTokens,workerSessionReuseSec:runtimeDraft.workerSessionReuseSec},c.signal)
      if(c.signal.aborted)return
      setRuntime(configured);setRuntimeDraft(configured);savedRuntime=true
      setRuntimeNote('并发槽位已保存，仅对新任务或旧任务下一推理回合生效。')
     }catch(e){if(!c.signal.aborted)setRuntimeError(runtimeErrorText(e))}
    }
    if(!c.signal.aborted){
     setNote(savedRuntime?'策略与并发槽位已保存。':'策略已保存。')
     onSaved?.()
    }
   }
  }catch(e){
   if(c.signal.aborted)return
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
 const routerChoice=match(before.models,draft.router)
 const workerChoice=match(before.models,draft.worker)
 const evalReusesWorker=!draft.eval||samePair(draft.eval,draft.worker)
 const watchdogOn=draft.watchdogEnabled??true
 const watchdogReusesRouter=!draft.watchdog||samePair(draft.watchdog,draft.router)
 const analystOn=draft.errorAnalystEnabled??true
 const analystReusesRouter=!draft.errorAnalyst||samePair(draft.errorAnalyst,draft.router)
 const runtimeDirty=runtimeChanged(runtimeDraft,runtime)
 const runtimeLocked=locked||!runtimeDraft
 const slotOptions=(values:number[],current:number,unit:string)=>[...new Set([...values,current])].sort((a,b)=>a-b).map(n=>({value:String(n),label:`${n} ${unit}`}))

 const pickModel=(role:Role,next:string,reuseTarget?:SettingsRoute|null):SettingsRoute|null=>{
  if(next===REUSE_WORKER||next===REUSE_ROUTER)return reuseTarget??null
  if(!next)return null
  const usable=(m:ModelChoice)=>role==='router'?m.canUseForRouter:m.canUseForConversation
  const found=before.models.find(m=>routes(m)===next&&usable(m))
  return found?selectedRoute(role,found):null
 }

 const workerEffortKnown=draft.worker?.reasoningEffort!==undefined&&workerChoice?.efforts.some(e=>e.id===draft.worker?.reasoningEffort)
 const workerEffortOptions=[
  {value:'',label:'推理强度：'+(workerChoice?.defaultEffort?(workerChoice.efforts.find(e=>e.id===workerChoice.defaultEffort)?.name??workerChoice.defaultEffort):'默认')},
  ...(draft.worker?.reasoningEffort!==undefined&&!workerEffortKnown?[{value:draft.worker.reasoningEffort,label:`推理强度：${draft.worker.reasoningEffort}（失效）`,disabled:true}]:[]),
  ...(workerChoice?.efforts.map(e=>({value:e.id,label:`推理强度：${e.name}`}))??[]),
 ]

 const historyTitle=`策略修订历史（当前生效：第 ${before.revision} 版${watchdogOn&&analystOn?' · 已启用 Watchdog 与报错分析 Agent':watchdogOn?' · 已启用 Watchdog':analystOn?' · 已启用报错分析 Agent':''}）`

 return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  {(before.models.length===0||before.unavailable>0)&&<div className="cluskit-policy-notice" role="status">
   {before.models.length===0&&<p>「设置 → 模型」中暂无可用模型，请先添加提供方。</p>}
   {before.unavailable>0&&<p>有 {before.unavailable} 个模型提供方目录读取失败，请检查其接口配置。</p>}
   <div className="cluskit-policy-actions">
    <Button size="sm" variant="ghost" onClick={()=>void run('refresh')} disabled={busy}>刷新模型目录</Button>
    <Button size="sm" variant="outline" onClick={openNativeModels}>前往「模型」添加</Button>
   </div>
  </div>}

  {/* Card 1: Router */}
  <article className="ckp-card">
   <h3>1. 主助手协调模型（L1 对话 / TaskFlow 编排 / 同步期 AI 域分类）</h3>
   <p>推荐响应快、结构化输出稳定的模型（系统固定锁定不思考，自动回填 off/最低档）</p>
   <DshSelect className="ckp-select-full" label="1. 主助手协调模型" value={draft.router?routes(draft.router):''}
    options={modelOptions('router',before.models,draft.router)} disabled={locked}
    onChange={next=>{
     const r=pickModel('router',next)
     update({
      ...draft,
      router:r,
      ...(watchdogReusesRouter?{watchdog:r}:{}),
      ...(analystReusesRouter?{errorAnalyst:r}:{}),
     })
    }}/>
   {routerChoice&&routerChoice.canUseForRouter&&!routerChoice.efforts.some(e=>e.id==='off')&&<p className="ckp-hint">{routerChoice.efforts.length?'该模型没有 off 档位，推理可能增加路由延迟。':'使用提供方默认设置，不保证关闭推理。'}</p>}
   {routerChoice&&routerChoice.canUseForRouter&&!routerChoice.proven&&<p role="alert">{routerChoice.routeReason?`当前不可用：${routerChoice.routeReason}。`:'所选模型提供方尚未就绪，请检查「模型」设置中的接口与密钥。'}</p>}
   {routerChoice&&!routerChoice.canUseForRouter&&<p role="alert">{routerChoice.routerBlockedReason??'模型配置无效'}，请更换模型。</p>}
  </article>

  {/* Card 2: Worker */}
  <article className="ckp-card">
   <h3>2. 任务执行模型（L2 Task Worker / 受控 Subagent / 并发流式作答）</h3>
   <p>不限制步数、单轮超时与 Token 上限，由下方 Watchdog 负责失控监控</p>
   <div className="ckp-worker-row">
    <DshSelect className="ckp-select-full" label="2. 任务执行模型" value={draft.worker?routes(draft.worker):''}
     options={modelOptions('worker',before.models,draft.worker)} disabled={locked}
     onChange={next=>{
      const r=pickModel('worker',next)
      update({...draft,worker:r,...(evalReusesWorker?{eval:r}:{})})
     }}/>
    <DshSelect className="ckp-select-effort" label="任务执行模型推理强度"
     value={draft.worker?.reasoningEffort??''} options={workerEffortOptions}
     disabled={locked||!draft.worker||!workerChoice?.efforts.length}
     onChange={next=>{
      if(!draft.worker)return
      const r:SettingsRoute={provider:draft.worker.provider,model:draft.worker.model,...(next?{reasoningEffort:next}:{})}
      update({...draft,worker:r,...(evalReusesWorker?{eval:r}:{})})
     }}/>
   </div>
   {workerChoice&&workerChoice.canUseForConversation&&!workerChoice.proven&&<p role="alert">{workerChoice.routeReason?`当前不可用：${workerChoice.routeReason}。`:'所选模型提供方尚未就绪，请检查「模型」设置中的接口与密钥。'}</p>}
   {workerChoice&&!workerChoice.canUseForConversation&&<p role="alert">{workerChoice.blockedReason??'模型配置无效'}，请更换模型。</p>}
  </article>

  {/* Card 3: Eval */}
  <article className="ckp-card">
   <h3>3. 评测与提炼模型（可选 · 用于 Skill 提炼提案与离线对比评测）</h3>
   <DshSelect className="ckp-select-full" label="3. 评测与提炼模型"
    value={evalReusesWorker?REUSE_WORKER:(draft.eval?routes(draft.eval):'')}
    options={modelOptions('eval',before.models,draft.eval,[{value:REUSE_WORKER,label:`复用任务执行模型（${shortModelLabel(before.models,draft.worker)}）`}])}
    disabled={locked}
    onChange={next=>update({...draft,eval:pickModel('eval',next,draft.worker)})}/>
  </article>

  {/* Card 4: Watchdog Agent (blue highlight) */}
  <article className="ckp-card ckp-card-watchdog">
   <header className="ckp-card-head">
    <h3>4. Watchdog 监控 Agent（监控运行中 Worker 卡死与反复输出）</h3>
    <div className="ckp-switch-wrap">
     <span className="ckp-switch-label">{watchdogOn?'默认启用':'已停用'}</span>
     <Switch checked={watchdogOn} disabled={locked} label="启用 Watchdog 监控 Agent"
      onChange={next=>update({...draft,watchdogEnabled:next})}/>
    </div>
   </header>
   <p>有任务运行时自动巡检：检出长时间无输出不动或持续反复循环时直接反馈并记录轨迹</p>
   <div className="ckp-watchdog-row">
    <DshSelect className="ckp-select-full" label="Watchdog 监控模型"
     value={watchdogReusesRouter?REUSE_ROUTER:(draft.watchdog?routes(draft.watchdog):'')}
     options={modelOptions('watchdog',before.models,draft.watchdog,[{value:REUSE_ROUTER,label:`复用主助手协调模型（${shortModelLabel(before.models,draft.router)}）`}])}
     disabled={locked||!watchdogOn}
     onChange={next=>update({...draft,watchdog:pickModel('watchdog',next,draft.router)})}/>
    <DshSelect className="ckp-select-compact" label="无输出静默阈值"
     value={String(draft.watchdogSilentSec??90)} disabled={locked||!watchdogOn}
     options={[{value:'60',label:'无输出：60s'},{value:'90',label:'无输出：90s'},{value:'120',label:'无输出：120s'},{value:'180',label:'无输出：180s'},{value:'300',label:'无输出：300s'}]}
     onChange={v=>update({...draft,watchdogSilentSec:Number(v)})}/>
    <DshSelect className="ckp-select-compact" label="触发动作策略"
     value={draft.watchdogAction??'alert_only'} disabled={locked||!watchdogOn}
     options={[{value:'alert_only',label:'仅告警提醒'},{value:'alert_and_abort',label:'告警并中止'}]}
     onChange={v=>update({...draft,watchdogAction:v as 'alert_only'|'alert_and_abort'})}/>
   </div>
   <p className="ckp-hint">长耗时远端作业（如压测/升级）仅盯控制面心跳不误判；所有判定写入原生「轨迹」可追溯</p>
  </article>

  {/* Card 5: AI Worker Failure Analyst Agent (red highlight) */}
  <article className="ckp-card ckp-card-analyst">
   <header className="ckp-card-head">
    <h3>5. AI Worker 报错分析 Agent（自动提取明面报错 · 不深挖）</h3>
    <div className="ckp-switch-wrap">
     <span className="ckp-switch-label">{analystOn?'默认启用':'已停用'}</span>
     <Switch checked={analystOn} disabled={locked} label="启用 AI Worker 报错分析 Agent"
      onChange={next=>update({...draft,errorAnalystEnabled:next})}/>
    </div>
   </header>
   <p>当 Worker 异常结束且原生退出码/工具错误未给出明确原因时自动介入，仅读表面输出提炼报错</p>
   <div className="ckp-analyst-row">
    <DshSelect className="ckp-select-full" label="报错分析模型"
     value={analystReusesRouter?REUSE_ROUTER:(draft.errorAnalyst?routes(draft.errorAnalyst):'')}
     options={modelOptions('errorAnalyst',before.models,draft.errorAnalyst,[{value:REUSE_ROUTER,label:`复用主助手协调模型（${shortModelLabel(before.models,draft.router)}）`}])}
     disabled={locked||!analystOn}
     onChange={next=>update({...draft,errorAnalyst:pickModel('errorAnalyst',next,draft.router)})}/>
    <div className="ckp-readonly-box" aria-label="报错分析边界">仅表面分析 · 无工具</div>
   </div>
   <p className="ckp-hint">不重跑远端命令、不深挖历史；分析结果同步写入「轨迹」并置顶展示于任务详情失败卡</p>
  </article>

  {/* Concurrency & Session Reuse Card */}
  <article className="ckp-card ckp-card-concurrency" aria-label="并发槽位与会话复用">
   <header className="ckp-concurrency-head">
    <h3>并发槽位与会话复用（已解除 Worker 步数 / 超时 / Token 硬上限）</h3>
    {runtimeDirty&&<Tag tone="warning">有未保存更改</Tag>}
   </header>
   <div className="ckp-concurrency-body">
    {!sessionId?<div className="cluskit-policy-notice" role="status">
     <p>尚未初始化运维助手，初始化后可读取并保存调度器并发槽位。</p>
     <div className="cluskit-policy-actions"><Button size="sm" variant="outline" disabled={runtimeBusy} onClick={()=>void initAssistant()}>{runtimeBusy?'正在初始化…':'初始化运维助手'}</Button></div>
    </div>:!runtimeDraft?<p role={runtimeError?'alert':'status'}>{runtimeError||'正在读取调度器并发设置…'}</p>:<>
     <div className="ckp-concurrency-row">
      <span>最大并行 Worker 槽位（TaskFlow 并行度）</span>
      <DshSelect className="ckp-select-slot" label="最大并行 Worker 槽位" value={String(runtimeDraft.modelSlots)} disabled={runtimeLocked}
       options={slotOptions([1,2,4,6,8,12,16,24,32,48,64,96,128],runtimeDraft.modelSlots,'个并发槽')}
       onChange={value=>{setRuntimeDraft(d=>d?{...d,modelSlots:Number(value)}:d);setRuntimeError('');setRuntimeNote('')}}/>
     </div>
     <div className="ckp-concurrency-row">
      <span>单 Worker 最大并行受控 Subagent 数量</span>
      <DshSelect className="ckp-select-slot" label="单 Worker 最大并行受控 Subagent 数量" value={String(runtimeDraft.maxResident)} disabled={runtimeLocked}
       options={slotOptions([1,2,3,4,6,8,12,16,24,32,48,64,96,128],runtimeDraft.maxResident,'个子智能体')}
       onChange={value=>{setRuntimeDraft(d=>d?{...d,maxResident:Number(value)}:d);setRuntimeError('');setRuntimeNote('')}}/>
     </div>
     <div className="ckp-concurrency-row">
      <span>同任务 Worker 会话复用时限（答复/追问/恢复复用 · 不占槽位）</span>
      <DshSelect className="ckp-select-slot" label="同任务 Worker 会话复用时限" value={String(runtimeDraft.workerSessionReuseSec??1800)} disabled={runtimeLocked}
       options={reuseOptions(runtimeDraft.workerSessionReuseSec??1800)}
       onChange={value=>{setRuntimeDraft(d=>d?{...d,workerSessionReuseSec:Number(value)}:d);setRuntimeError('');setRuntimeNote('')}}/>
     </div>
    </>}
    <div className="ckp-green-banner" role="note"><IconCheckOutlineRegular size={13} aria-hidden/><span>并发默认等于宿主机 CPU 核心数；同任务续跑会话默认保留 30 分钟按需 resume（释放内存、不占并发槽位）；异常卡死/循环交由 Watchdog 处置</span></div>
    {runtimeError&&<p role="alert">{runtimeError}</p>}
    {runtimeNote&&<p role="status">{runtimeNote}</p>}
   </div>
  </article>

  {/* Revision History Disclosure Bar */}
  <SettingsDisclosure title={historyTitle} className="ckp-history-bar">
   {before.history.length===0?<p className="ckp-hint">暂无历史修订记录。</p>:
   <ul className="cluskit-policy-history-list">
    {before.history.map(item=><li key={item.revision}>
     <div>
      <strong>v{item.revision}</strong>
      {item.revision===before.revision&&<Tag tone="info">当前生效</Tag>}
      <p>路由：{label(before.models,item.draft.router)} · 执行：{label(before.models,item.draft.worker)}</p>
      <p>{item.note||'策略修订'} · {new Date(item.createdAt).toLocaleString('zh-CN',{hour12:false})}</p>
     </div>
     {item.revision!==before.revision&&<Button size="sm" variant="outline" disabled={locked||!!conflict} onClick={()=>void run('rollback',item.revision)}>回滚到此版本</Button>}
    </li>)}
   </ul>}
  </SettingsDisclosure>

  {/* Feedback & Footer */}
  <div className="cluskit-policy-footer">
   {!ready&&<p role="status">请先选全当前模式所需的协调模型与执行模型后再保存。</p>}
   {before.localProbeOnly&&<p>连通性测试由当前界面直接发送，结果不代表后台问答或任务的可用性。</p>}
   {before.quarantined&&<p role="status">恢复隔离期只读：可查看配置，暂不能测试连通性或保存更改。</p>}
   {conflict&&<div className="cluskit-policy-notice" role="alert">
    <strong>策略已由其他窗口保存为版本 {conflict.revision}。当前草稿已保留。</strong>
    <p>执行模型：{label(conflict.models,conflict.draft.worker)}。</p>
    <div className="cluskit-policy-actions">
     <Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);setConflict(null)}}>保留草稿并核对新版</Button>
     <Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);update(conflict.draft);setConflict(null)}}>改用已保存版本</Button>
    </div>
   </div>}
   {error&&<p role="alert" className="cluskit-policy-notice">{error}</p>}
   {note&&<p role="status">{note}</p>}
   {!locked&&preview.total>0&&!allowProbe&&<p role="status">当前所选模型暂不可测试连通性：{
    (draft.worker&&match(before.models,draft.worker)?.routeReason)||
    (draft.router&&(!match(before.models,draft.router)?.canUseForRouter?match(before.models,draft.router)?.routerBlockedReason:match(before.models,draft.router)?.routeReason))||
    '请确认已在「设置 → 模型」完成接口与密钥配置。'
   }</p>}
   {probed&&<ul aria-label="连通性结果">{probed.checked.map(row=><li key={row.roles.join(',')}>{row.roles.map(r=>roleShortNames[r]).join('、')}：{probeOutcome(row)}</li>)}</ul>}
   {confirming&&allowProbe&&<div className="cluskit-policy-notice" role="group" aria-label="确认测试连通性">
    <p>将向所选模型发送 {preview.total} 组固定短句（仅测试能否正常回复，可能产生极少费用），不发送任何对话记录、Skill、设备数据或工具。</p>
    {preview.eligible<preview.total&&<p>当前仅有 {preview.eligible} 项符合条件；未就绪的模型不会发送请求。</p>}
    <div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(false)}>取消</Button>
     <Button variant="outline" onClick={()=>void run('probe')} disabled={locked||!!conflict}>确认发送测试</Button>
    </div>
   </div>}
   <div className="ckp-footer-bar">
    <Button variant="outline" onClick={()=>confirm(v=>!v)} disabled={locked||!allowProbe||!!conflict}>测试模型连通性</Button>
    <Button variant="primary" onClick={()=>void run('save')} disabled={locked||!!conflict||(!runtimeDirty&&same(draft,before.draft))}>保存策略</Button>
   </div>
  </div>
 </section>
}
