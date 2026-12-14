import {useEffect,useId,useRef,useState} from 'react'
import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {probeOutcome,probePreview} from './settings-probe.ts'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure} from './settings-controls.tsx'
import type {ModelChoice,PolicyDraft,PolicyProbeResult,PolicySettingsSnapshot,Role,SettingsRoute} from '../src/settings-policy.ts'
import type {PolicyMode} from '../src/policy.ts'
import './settings-policy.css'

export type PolicySettingsCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type Props={call:PolicySettingsCall;openNativeModels:()=>void;onSaved?:()=>void}
type State=Omit<PolicySettingsSnapshot,'models'|'unavailable'>
const modes={staged_routing:['智能路由','分诊与执行可用不同模型'],single_model:['单模型','路由与执行共用所选模型'],
 deterministic_only:['仅规则（不调模型）','不调用模型，继续使用确定性工作流']} as const
const roles=['router','worker','eval'] as const
const roleCopy={router:['路由模型','识别意图，分配任务并回答简单问题。'],
 worker:['执行模型','分析预演参数、比对故障证据并起草报告。'],
 eval:['评测模型','三组 Skill 共用模型盲测，不调用工具。']} as const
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
 const usable=(m:ModelChoice)=>m.canUseForConversation
 const available=models.map(model=>{
  const name=model.modelName+' · '+model.providerName
  const allowed=usable(model)
  const state=!allowed?(model.blockedReason??'模型配置无效'):!model.proven?'试答路径未核验':!model.budget?'使用估算预算':undefined
  return {value:routes(model),label:state?name+'（'+state+'）':name,group:model.providerName,disabled:!allowed}
 })
 const options=[{value:'',label:'未配置'},...(current&&!r?[{value,label:label(models,current)+'（不在当前模型列表）',disabled:true}]:[]),...available]
 const efforts=[{value:'',label:'提供方默认'+(r?.defaultEffort?' · '+(r.efforts.find(e=>e.id===r.defaultEffort)?.name??r.defaultEffort):'')},
  ...(current?.reasoningEffort!==undefined&&!knownEffort?[{value:current.reasoningEffort,label:current.reasoningEffort+'（不再提供）',disabled:true}]:[]),
  ...(r?.efforts.map(e=>({value:e.id,label:e.name}))??[])]
 return <div className="cluskit-policy-row">
  <div><h3>{title}</h3><p>{body}</p>
   {r&&usable(r)&&!r.proven&&<p role="alert">{r.routeReason?`路径核验失败：${r.routeReason}`:`当前客户端未核验该路径，不发送试答${role==='eval'?'或评测用的 Skill 正文':''}。`}</p>}
   {r&&!usable(r)&&<p role="alert">{r.blockedReason??'模型配置无效'}，请更换模型。</p>}</div>
  <div className="cluskit-policy-selects">
   <DshSelect label={title} value={value} options={options} disabled={disabled} onChange={next=>{
    if(!next){update(null);return}
    const selected=models.find(model=>routes(model)===next&&usable(model))
    if(selected)update(selectedRoute(selected))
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
 if(code.includes('quarantine'))return '处于恢复隔离期，模型策略暂不可写。'
 if(code.includes('effort'))return '模型的推理强度已变化，请重新选择。'
 if(code.includes('unproven_route'))return '模型发送路径已变化，请刷新模型目录后重试。'
 if(code.includes('unproven_capabilities'))return '模型的文本输入或 Token 限制不可用，请刷新模型目录查看原因。'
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
    if(!c.signal.aborted){
     setBefore({...before,...response});setDraft(response.draft)
     setNote('策略已保存。')
     onSaved?.()
    }
   }
  }catch(e){
   if(c.signal.aborted)return
   // A missing RPC reply is not a failed preflight. Some or all routes
   // may have answered before a dropped acknowledgement or revision change.
   const uncertain=action==='probe'?'未能确认试答结果，可能已产生费用。请勿重复提交。当前草稿已保留。':''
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
 const locked=before.quarantined||busy
 const ready=hasRequired(draft),preview=probePreview(draft,before.models),allowProbe=preview.eligible>0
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
   {roles.map(role=><RoutePicker key={role} role={role} models={before.models} current={draft[role]}
    disabled={locked||draft.mode==='deterministic_only'||draft.mode==='single_model'&&role==='router'}
    update={r=>update({...draft,[role]:r})}/>)}
   {before.models.length===0&&<p>原生目录没有可用模型，可继续使用确定性查询。</p>}
   {before.unavailable>0&&<p>{before.unavailable} 个提供方的模型目录未完整读取。</p>}
  </div>
  <div className="cluskit-policy-footer">
   {!ready&&<p role="status">必要模型未选齐，保存后将使用「仅规则（不调模型）」。</p>}
   <p>助手使用 DSH 模型目录，不另存密钥，不继承普通会话的默认模型。</p>
   {before.localProbeOnly&&<p>试答由当前客户端发送，不经过独立后台。结果不代表后台问答或任务的可用性。</p>}
   <p>更改对新任务或下一回合生效，不中断当前回复。保存策略不会重发已搁置的消息。</p>
   {before.quarantined&&<p role="status">恢复隔离中，可核对配置，暂不能试答或保存。</p>}
   {conflict&&<div className="cluskit-policy-notice" role="alert">
    <strong>策略已由其他窗口保存为版本 {conflict.revision}。当前草稿已保留。</strong>
    <p>最新策略：{modes[conflict.draft.mode][0]}。执行模型：{label(conflict.models,conflict.draft.worker)}。</p>
    <div className="cluskit-policy-actions"><Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);setConflict(null)}}>保留草稿并核对新版</Button>
     <Button variant="outline" disabled={busy} onClick={()=>{setBefore(conflict);update(conflict.draft);setConflict(null)}}>改用已保存版本</Button></div>
   </div>}
   {error&&<p role="alert" className="cluskit-policy-notice">{error}</p>}
   {note&&<p role="status">{note}</p>}
   {!locked&&preview.total>0&&!allowProbe&&<p role="status">当前客户端没有可试答的已选模型：{draft.worker&&match(before.models,draft.worker)?.routeReason||draft.router&&match(before.models,draft.router)?.routeReason||'请核对发送路径、模型限额和推理强度，或刷新模型目录。'}</p>}
   {probed&&<ul aria-label="连通性结果">{probed.checked.map(row=><li key={row.roles.join(',')}>{row.roles.map(r=>roleCopy[r][0]).join('、')}：{probeOutcome(row)}</li>)}</ul>}
   {confirming&&allowProbe&&<div className="cluskit-policy-notice" role="group" aria-label="确认试答">
    <p>当前客户端最多发送 {preview.total} 次试答，每种模型配置只发送一条固定短句，可能产生费用。不发送对话、Skill 正文、集群数据或工具。</p>
    {preview.eligible<preview.total&&<p>当前目录仅有 {preview.eligible} 种配置符合条件。发送前逐一核对，不符合的不会发送。</p>}
    <div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(false)}>不试答</Button>
     <Button variant="outline" onClick={()=>void run('probe')} disabled={locked||!!conflict}>确认发送试答</Button>
    </div></div>}
   <div className="cluskit-policy-toolbar">
    <p>策略版本 {before.revision}{!same(before.active,before.draft)&&' · 待下一回合生效'}</p>
    <div className="cluskit-policy-actions">
     <Button variant="outline" onClick={()=>confirm(v=>!v)} disabled={locked||!allowProbe||!!conflict}>试答连通性</Button>
     <Button variant="primary" onClick={()=>void run('save')} disabled={locked||!!conflict||same(draft,before.draft)}>保存策略</Button>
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
