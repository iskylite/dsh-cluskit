import {useEffect,useId,useRef,useState} from 'react'
import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import type {ModelChoice,PolicyDraft,PolicyProbeResult,PolicySettingsSnapshot,Role,SettingsRoute} from '../src/settings-policy.ts'
import type {PolicyMode} from '../src/policy.ts'
import './settings-policy.css'

export type PolicySettingsCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type Props={call:PolicySettingsCall;openNativeModels:()=>void;onSaved?:()=>void}
type State=Omit<PolicySettingsSnapshot,'models'|'unavailable'>
const modes={staged_routing:['智能路由','分诊与执行可用不同模型'],single_model:['单模型','路由与执行共用所选模型'],
 deterministic_only:['仅规则（不调模型）','不调用模型，继续使用确定性工作流']} as const
const roles=['router','worker','eval'] as const
const roleCopy={router:['路由模型','意图分诊','识别补充要求、定位事项，回答轻量只读问题。'],
 worker:['执行模型','编排分析','分析预演参数、比较故障证据、起草报告。'],
 eval:['评测模型','离线评测','用于三组 Skill 离线盲测。三组使用同一模型，不调用工具。']} as const
const routes=(p:SettingsRoute)=>JSON.stringify([p.provider,p.model])
const selectedRoute=(option:ModelChoice)=>({provider:option.provider,model:option.model})
function match(models:ModelChoice[],r:SettingsRoute|null){return r===null?undefined:models.find(m=>m.provider===r.provider&&m.model===r.model)}
function label(models:ModelChoice[],r:SettingsRoute|null){
 const m=match(models,r)
 return r===null?'未配置':(m?m.modelName+' · '+m.providerName:r.provider+'/'+r.model)+
   (r.reasoningEffort?' · '+(m?.efforts.find(e=>e.id===r.reasoningEffort)?.name??r.reasoningEffort):'')
}
function ModePicker({draft,update,disabled}:{draft:PolicyDraft;update:(p:PolicyDraft)=>void;disabled:boolean}){
 const help=useId(),options=(Object.keys(modes) as PolicyMode[]).map(value=>({value,label:modes[value][0],title:modes[value][1]}))
 return <fieldset className="cluskit-policy-mode-list" disabled={disabled} aria-describedby={help}><legend>默认调度模式与生效边界</legend>
  <div className="cluskit-policy-selects" style={{gridColumn:'1 / -1'}}>
   <DshSelect label="默认调度模式" value={draft.mode} options={options} disabled={disabled} onChange={mode=>update({...draft,mode})}/>
  </div>
  <div id={help} className="cluskit-policy-mode-list" style={{gridColumn:'1 / -1'}}>
   {options.map(({value,label,title})=><div key={value}><strong>{label}</strong><small>{title}</small></div>)}
  </div>
 </fieldset>
}
function RoutePicker({role,models,current,disabled,update}:{role:Role;models:ModelChoice[];current:SettingsRoute|null;disabled:boolean;update:(r:SettingsRoute|null)=>void}){
 const [title,badge,body]=roleCopy[role],r=match(models,current),knownEffort=current?.reasoningEffort!==undefined&&r?.efforts.some(e=>e.id===current.reasoningEffort)
 const value=current===null?'':routes(current)
 const usable=(m:ModelChoice)=>role==='eval'?m.proven&&m.budget:m.canUseForConversation
 const available=models.map(model=>{
  const name=model.modelName+' · '+model.providerName
  const allowed=usable(model)
  const state=!allowed?'能力不满足此用途':!model.proven?'发送路径未核验':!model.budget?'使用估算预算':undefined
  return {value:routes(model),label:state?name+'（'+state+'）':name,group:model.providerName,disabled:!allowed}
 })
 const options=[{value:'',label:'未配置'},...(current&&!r?[{value,label:label(models,current)+'（不在当前模型列表）',disabled:true}]:[]),...available]
 const efforts=[{value:'',label:'提供方默认'+(r?.defaultEffort?' · '+(r.efforts.find(e=>e.id===r.defaultEffort)?.name??r.defaultEffort):'')},
  ...(current?.reasoningEffort!==undefined&&!knownEffort?[{value:current.reasoningEffort,label:current.reasoningEffort+'（不再提供）',disabled:true}]:[]),
  ...(r?.efforts.map(e=>({value:e.id,label:e.name}))??[])]
 return <div className="cluskit-policy-binding">
  <div className="cluskit-policy-binding-copy"><strong>{title}</strong> <Tag tone="neutral">{badge}</Tag><p>{body}</p>
   {r&&(!r.proven||!r.budget)&&<small>{usable(r)?'可保存为对话模型；未核验的发送路径或估算预算将在本轮记录。':'该模型不满足此用途，不能保存。'}</small>}</div>
  <div className="cluskit-policy-selects">
   <DshSelect label={title} value={value} options={options} disabled={disabled} onChange={next=>{
    if(!next){update(null);return}
    const selected=models.find(model=>routes(model)===next&&usable(model))
    if(selected)update(selectedRoute(selected))
   }}/>
   {current&&(!disabled&&r?.efforts.length||current.reasoningEffort!==undefined)?
    <DshSelect label={title+'推理强度'} value={current.reasoningEffort??''} options={efforts} disabled={disabled||!r?.efforts.length}
     onChange={next=>update({provider:current.provider,model:current.model,...next?{reasoningEffort:next}:{}})}/>:null}
  </div>
 </div>
}
function errorText(error:unknown){
 const code=error instanceof Error?error.message:''
 if(code.includes('quarantine'))return '处于恢复隔离期，模型策略暂不可写。'
 if(code.includes('effort'))return '模型的推理强度已变化，请重新选择。'
 if(code.includes('unproven'))return '所选模型不满足运维通道或上下文预算要求，请检查模型配置或更换模型。'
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
  {error&&<Button variant="outline" onClick={()=>void run('refresh')} disabled={busy}>重新读取</Button>}
 </section>
 const locked=before.quarantined||busy
 const ready=hasRequired(draft),allowProbe=ready&&draft.mode!=='deterministic_only'
 return <section data-testid="cluskit-policy-settings" className="cluskit-policy-settings" aria-label="模型策略">
  <div className="cluskit-policy-intro"><p>沿用 DSH「设置 → 模型」中的 DeepSeek 官方及 pi-ai 兼容提供方（如 Magpie），不另存密钥。新助手不继承普通会话的默认模型。手动选择并保存后，助手可能开始处理之前收到、尚未处理的消息。</p>
   <Button variant="outline" onClick={openNativeModels}>前往「模型」添加 ›</Button></div>
  <div className="cluskit-policy-card">
   <div className="cluskit-policy-current">
    <Tag tone="neutral">当前策略版本 {before.revision}</Tag>
    {!same(before.active,before.draft)&&<Tag tone="warning">已保存，待下一回合</Tag>}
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
   <Button variant="outline" onClick={()=>void run('refresh')} disabled={busy}>刷新模型目录</Button>
  </div>
  <div className="cluskit-policy-card">
   <h3>核对与保存策略</h3>
   {!ready&&<p role="status">当前策略未选齐必要模型；保存后会使用「仅规则（不调模型）」。</p>}
   <p className="cluskit-policy-hint">保存前核对原生模型、能力、推理强度及当前设置。卡片审批及只读采集不要求模型。</p>
   {before.quarantined&&<p role="status">恢复隔离中，可核对配置，暂不能试答或保存。</p>}
   {conflict&&<div className="cluskit-policy-notice" role="alert">
    <strong>策略已由其他窗口保存为版本 {conflict.revision}。当前草稿已保留。</strong>
    <p>最新策略：{modes[conflict.draft.mode][0]}。执行模型：{label(conflict.models,conflict.draft.worker)}。</p>
    <div className="cluskit-policy-actions"><Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);setConflict(null)}}>保留草稿并核对新版</Button>
     <Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);update(conflict.draft);setConflict(null)}}>改用已保存版本</Button></div>
   </div>}
   {error&&<p role="alert" className="cluskit-policy-notice">{error}</p>}
   {note&&<p role="status">{note}</p>}
   {probed&&<ul aria-label="连通性结果">{probed.checked.map(row=><li key={row.roles.join(',')}>{row.roles.map(r=>roleCopy[r][0]).join('、')}：{row.state==='answered'?'收到实际回复':'尚未收到有效回复'}</li>)}</ul>}
   {confirming&&<div className="cluskit-policy-notice" role="group" aria-label="确认试答">
    <p>发送一条固定测试短句，可能产生模型费用。不发送对话、集群数据或工具。</p><div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(false)}>不试答</Button>
     <Button variant="outline" onClick={()=>void run('probe')} disabled={locked||!!conflict}>确认发送试答</Button>
    </div></div>}
   <div className="cluskit-policy-actions"><Button variant="outline" onClick={()=>confirm(v=>!v)} disabled={locked||!allowProbe||!!conflict}>试答连通性</Button>
    <Button variant="primary" onClick={()=>void run('save')} disabled={locked||!!conflict||same(draft,before.draft)}>保存策略 #{Math.max(1,before.revision)+1}</Button>
   </div>
  </div>
 </section>
}
