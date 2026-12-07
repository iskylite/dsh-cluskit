import {useEffect,useId,useRef,useState} from 'react'
import type {ModelChoice,PolicyDraft,PolicyProbeResult,PolicySettingsSnapshot,Role,SettingsRoute} from '../src/settings-policy.ts'
import type {PolicyMode} from '../src/policy.ts'
import './settings-policy.css'

export type PolicySettingsCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type Props={call:PolicySettingsCall;openNativeModels:()=>void;onSaved?:()=>void}
type State=Omit<PolicySettingsSnapshot,'models'|'unavailable'>
const modes={staged_routing:['按阶段路由（默认）','分诊与执行可用不同模型'],single_model:['单模型统一执行','路由与执行共用所选模型'],
 deterministic_only:['仅确定性查询（零模型）','不调用模型，继续使用确定性工作流']} as const
const roles=['router','worker','eval'] as const
const roleCopy={router:['路由模型（Router）','意图分诊','识别补充要求、定位事项，回答轻量只读问题。'],
 worker:['执行模型（Worker）','编排分析','分析预演参数、比较故障证据、起草报告。'],
 eval:['评测模型（Eval）','盲测冻结','用于 Skill 三组离线盲测；冻结同一模型，不使用工具。']} as const
const routes=(p:SettingsRoute)=>JSON.stringify([p.provider,p.model])
const selectedRoute=(option:ModelChoice)=>({provider:option.provider,model:option.model})
export function displayPolicyRef(ref:string|null):string{
 if(ref===null)return '未配置'
 if(!ref.startsWith('['))return ref
 try{
  const [provider,model,effort]=JSON.parse(ref)
  if(typeof provider==='string'&&typeof model==='string'&&typeof effort==='string')return provider+'/'+model+' · '+effort
 }catch{/* stored historical labels remain inspectable without leaking raw structured data */}
 return '无法识别'
}
function match(models:ModelChoice[],r:SettingsRoute|null){return r===null?undefined:models.find(m=>m.provider===r.provider&&m.model===r.model)}
function label(models:ModelChoice[],r:SettingsRoute|null){
 const m=match(models,r)
 return r===null?'未配置':(m?m.modelName+' · '+m.providerName:r.provider+'/'+r.model)+
   (r.reasoningEffort?' · '+(m?.efforts.find(e=>e.id===r.reasoningEffort)?.name??r.reasoningEffort):'')
}
function ModePicker({draft,update,disabled}:{draft:PolicyDraft;update:(p:PolicyDraft)=>void;disabled:boolean}){
 const name=useId()
 return <fieldset className="cluskit-policy-mode-list" disabled={disabled}><legend>默认调度模式与生效边界</legend>
  {(Object.entries(modes) as [PolicyMode,readonly [string,string]][]).map(([mode,[title,info]])=>
   <label key={mode}><input type="radio" name={name} value={mode} checked={draft.mode===mode} onChange={()=>update({...draft,mode})}/>
    <span><strong>{title}</strong><small>{info}</small></span></label>)}
 </fieldset>
}
function RoutePicker({role,models,current,disabled,update}:{role:Role;models:ModelChoice[];current:SettingsRoute|null;disabled:boolean;update:(r:SettingsRoute|null)=>void}){
 const [title,badge,body]=roleCopy[role],r=match(models,current),knownEffort=current?.reasoningEffort!==undefined&&r?.efforts.some(e=>e.id===current.reasoningEffort)
 const groups=new Map<string,ModelChoice[]>()
 for(const m of models)groups.set(m.provider,[...(groups.get(m.provider)??[]),m])
 return <div className="cluskit-policy-binding">
  <div><strong>{title}</strong> <span className="cluskit-policy-chip" data-domain={role}>{badge}</span><p>{body}</p>
   {r&&(!r.proven||!r.budget)&&<small>尚未核验可用的运维通道或文本预算，不能保存。</small>}</div>
  <div className="cluskit-policy-selects">
   <select aria-label={title} disabled={disabled} value={current===null?'':routes(current)} onChange={e=>{
    const selected=models.find(m=>routes(m)===e.currentTarget.value&&m.proven&&m.budget)
    update(selected?selectedRoute(selected):null)
   }}>
    <option value="">未配置</option>
    {current&&!r&&<option value={routes(current)} disabled>{label(models,current)}（不在当前目录）</option>}
    {[...groups.entries()].map(([provider,group])=><optgroup key={provider} label={group[0]!.providerName}>
     {group.map(m=><option key={routes(m)} value={routes(m)} disabled={!m.proven||!m.budget}>{m.modelName}{!m.proven?'（运维通道未核验）':!m.budget?'（能力未核验）':''}</option>)}
    </optgroup>)}
   </select>
   {current&&(!disabled&&r?.efforts.length||current.reasoningEffort!==undefined)?<select value={current.reasoningEffort??''} aria-label={title+'推理强度'}
      disabled={disabled||!r?.efforts.length} onChange={e=>update({provider:current.provider,model:current.model,...e.currentTarget.value?{reasoningEffort:e.currentTarget.value}:{}})}>
    <option value="">提供方默认{r?.defaultEffort?' · '+(r.efforts.find(l=>l.id===r.defaultEffort)?.name??r.defaultEffort):''}</option>
    {current.reasoningEffort!==undefined&&!knownEffort&&<option disabled value={current.reasoningEffort}>{current.reasoningEffort}（不再提供）</option>}
    {r?.efforts.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}
   </select>:null}
  </div>
 </div>
}
function errorText(error:unknown){
 const code=error instanceof Error?error.message:''
 if(code.includes('quarantine'))return '处于恢复隔离期，模型策略暂不可写。'
 if(code.includes('effort'))return '模型的推理强度已变化，请重新选择。'
 if(code.includes('unproven'))return '无法核验所选模型的运维通道或输入预算，请更换模型。'
 if(code.includes('unavailable'))return '所选模型已不可用，请重新核对原生模型目录。'
 return '此次请求没有收到确认，未清除当前草稿。'
}
const hasRequired=(d:PolicyDraft)=>d.mode==='deterministic_only'||!!d.worker&&(d.mode==='single_model'||!!d.router)
const same=(a:PolicyDraft,b:PolicyDraft)=>JSON.stringify(a)===JSON.stringify(b)
export function PolicySettings({call,openNativeModels,onSaved}:Props){
 const [before,setBefore]=useState<PolicySettingsSnapshot|null>(null),[draft,setDraft]=useState<PolicyDraft|null>(null)
 const [conflict,setConflict]=useState<PolicySettingsSnapshot|null>(null),[busy,working]=useState(false),[error,setError]=useState('')
 const [note,setNote]=useState(''),[probed,probes]=useState<PolicyProbeResult|null>(null),[confirming,confirm]=useState(false)
 const pending=useRef<AbortController|null>(null)
 const update=(next:PolicyDraft)=>{setDraft(next);setError('');setNote('');probes(null);confirm(false)}
 useEffect(()=>{
  const c=new AbortController()
  pending.current?.abort();pending.current=c
  void call<PolicySettingsSnapshot>('cluskit.ui/policySettings',{},c.signal).then(v=>{
   if(!c.signal.aborted){setBefore(v);setDraft(v.draft)}
  },e=>{if(!c.signal.aborted)setError(errorText(e))})
  return ()=>{pending.current?.abort();pending.current=null}
 },[call])
 const loadLatest=async(signal:AbortSignal)=>call<PolicySettingsSnapshot>('cluskit.ui/policySettings',{},signal)
 const run=async(action:'save'|'probe'|'refresh')=>{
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
   }else{
    const response=await call<State>('cluskit.ui/savePolicySettings',requested,c.signal)
    if(!c.signal.aborted){
     setBefore({...before,...response});setDraft(response.draft)
     setNote('策略已保存。只对新任务或下一回合生效；在途回复不中断。')
     onSaved?.()
    }
   }
  }catch(e){
   if(c.signal.aborted)return
   if(e instanceof Error&&e.message.includes('conflict')){
    try{const latest=await loadLatest(c.signal);if(!c.signal.aborted)setConflict(latest)}catch{if(!c.signal.aborted)setError('策略已由别处修改。当前草稿仍保留；请重新读取当前版本。')}
   }else setError(errorText(e))
  }finally{if(!c.signal.aborted)working(false)}
 }
 if(!before||!draft)return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  <p role={error?'alert':'status'}>{error||'正在读取原生模型目录…'}</p>
  {error&&<button type="button" onClick={()=>void run('refresh')} disabled={busy}>重新读取</button>}
 </section>
 const locked=before.quarantined||busy
 const ready=hasRequired(draft),allowProbe=ready&&draft.mode!=='deterministic_only'
 return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  <div className="cluskit-policy-intro"><p>直接使用 DSH 原生「设置 → 模型」中的提供方。这里不另存密钥，只配置个人运维助手。</p>
   <button type="button" onClick={openNativeModels}>前往「模型」添加 ›</button></div>
  <div className="cluskit-policy-card">
   <div className="cluskit-policy-current">
    <span>配置修订 #{before.revision}</span>
    {!same(before.active,before.draft)&&<span>已保存，待下一回合</span>}
   </div>
   <ModePicker draft={draft} update={update} disabled={locked}/>
   <p className="cluskit-policy-hint">仅对「新发起任务」或「旧任务的下一回合」生效，绝不打断在途回复。</p>
  </div>
  <div className="cluskit-policy-card" aria-labelledby="cluskit-policy-select-title">
   <h3 id="cluskit-policy-select-title">阶段模型绑定明细</h3>
   {roles.map(role=><RoutePicker key={role} role={role} models={before.models} current={draft[role]}
    disabled={locked||draft.mode==='deterministic_only'||draft.mode==='single_model'&&role==='router'}
    update={r=>update({...draft,[role]:r})}/>)}
   {before.models.length===0&&<p>原生目录没有可用模型，可继续使用确定性查询。</p>}
   {before.unavailable>0&&<p>{before.unavailable} 个提供方的模型目录未完整读取。</p>}
   <button type="button" onClick={()=>void run('refresh')} disabled={busy}>刷新模型目录</button>
  </div>
  <div className="cluskit-policy-card">
   <h3>策略校验与版本保存</h3>
   {!ready&&<p role="status">当前策略未选齐必要模型；保存后会使用「仅确定性查询（零模型）」。</p>}
   <p className="cluskit-policy-hint">保存前核对原生模型、能力、推理强度及配置修订。卡片审批及只读采集不要求模型。</p>
   {before.quarantined&&<p role="status">恢复隔离中，可核对配置，暂不能试答或保存。</p>}
   {conflict&&<div className="cluskit-policy-notice" role="alert">
    <strong>策略已更新为 #{conflict.revision}。当前草稿已保留。</strong>
    <p>最新策略：{modes[conflict.draft.mode][0]}。执行模型：{label(conflict.models,conflict.draft.worker)}。</p>
    <div className="cluskit-policy-actions"><button type="button" disabled={busy} onClick={()=>{setBefore(conflict);setConflict(null)}}>保留草稿并核对新版</button>
     <button type="button" disabled={busy} onClick={()=>{setBefore(conflict);update(conflict.draft);setConflict(null)}}>改用已保存版本</button></div>
   </div>}
   {error&&<p role="alert" className="cluskit-policy-notice">{error}</p>}
   {note&&<p role="status">{note}</p>}
   {probed&&<ul aria-label="连通性结果">{probed.checked.map(row=><li key={row.roles.join(',')}>{row.roles.map(r=>roleCopy[r][0]).join('、')}：{row.state==='answered'?'收到实际回复':'尚未收到有效回复'}</li>)}</ul>}
   {confirming&&<div className="cluskit-policy-notice" role="group" aria-label="确认试答">
    <p>发送一条固定测试短句，可能产生模型费用。不发送对话、集群数据或工具。</p><div className="cluskit-policy-actions">
     <button type="button" onClick={()=>confirm(false)}>不试答</button>
     <button type="button" onClick={()=>void run('probe')} disabled={locked||!!conflict}>确认发送试答</button>
    </div></div>}
   <div className="cluskit-policy-actions"><button type="button" onClick={()=>confirm(v=>!v)} disabled={locked||!allowProbe||!!conflict}>试答连通性</button>
    <button type="button" className="cluskit-policy-primary" onClick={()=>void run('save')} disabled={locked||!!conflict||same(draft,before.draft)}>保存策略 #{Math.max(1,before.revision)+1}</button>
   </div>
  </div>
 </section>
}
