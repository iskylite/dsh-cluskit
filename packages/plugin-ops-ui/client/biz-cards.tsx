import type {AssistantPanel} from './assistant-panel.tsx'
import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import type {ChatNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import {Button,Checkbox,Input,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {BenchmarkDraft,ConfiguredBenchmarkReview,type BenchmarkDraftMethod} from './benchmark-draft.tsx'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ActionCardBodyProps,ActionCardRegistry} from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards/types'
import type {CardView,CardAction} from '../src/cards-domains.ts'
import type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'
import {BenchmarkChartView} from './chart-view.tsx'
import {AssetTag,Tag} from './dock-pages.tsx'
import {taskOption,assistantOnly,type AssistantStore} from './model.ts'
import {installCardReviewPane,type CardReviewProps} from './card-review-pane.tsx'
import {CardReviewGate,CardReviewLocks,type CardReview,type CardRef} from './card-review.ts'
import {LocalRsiActions} from './assistant-bubbles.tsx'
import './biz-cards.css'
type Call=<T>(method:BenchmarkDraftMethod|'cardView'|'offerCard'|'cardSources'|'dockChart'|'actCard',request:object,signal?:AbortSignal)=>Promise<T>
type Body=ActionCardBodyProps<'actionCards'>
type Json=ActionCardFields[string]
const labels={
 'cluskit.action.review':'动作预演与批准',
 'cluskit.discovery.once':'一次性资产发现确认',
 'cluskit.discovery.review':'发现设备纳管确认','cluskit.benchmark.preview':'基准测试预演','cluskit.pod.delivery_gate':'POD 交付确认',
 'cluskit.delivery.gate':'交付确认',
 'cluskit.mcp.tool_review':'MCP 工具审查','cluskit.workspace.publish':'工作区成果发布','cluskit.chart.metric_view':'运维查询与图表',
 'intake.gaps':'立项前缺漏检查','intake.template':'模板选单','intake.batch_precheck':'批量目标与 D-17 预检','intake.seed_confirm':'标杆采集确认','intake.seed_review':'回填草案审校与发布','intake.diff_actions':'配置检查差异与下一步','intake.dual_sync':'历史卡已同步',
} satisfies Record<CardAction,string>
const verbs:Record<string,string>={
 authorize_benchmark_work:'授权并预演本次基准',approve_benchmark_work:'批准这组基准动作',approve_benchmark_work_final:'最终确认启动基准',reject_benchmark_work:'拒绝这组基准动作',
 confirm_action:'批准这组动作',confirm_action_final:'最终确认启动',reject_action:'拒绝这组动作',
 scan_once:'确认一次性只读发现',admit_selected:'确认纳管选中设备',defer:'暂缓处理',request_revise:'调整测试方案',
 accept_only:'签署验收',rehandshake:'重新握手校验',save_authorized_tools:'保存授权',
 confirm_publish:'确认发布成果',reject:'拒绝写入',refresh_snapshot:'刷新快照',
 waive_diff:'豁免只读差异并跑基准',preview_update:'预演更新(含重启)',incident_ticket:'转故障单',publish_seed:'确认生成基线与组合模板 v1',save_seed_draft:'存草稿并去设置精修 ›',confirm_seed:'确认开始只读采集',confirm_selection:'确认所选目标立项',open_mcp_settings:'若缺只读授权点此去设置 ›',open_template_settings:'查看/编辑',start_seed_flow:'+ 从节点采集建模板',choose_template:'选择模板',edit_template:'查看/编辑',seed_template:'+ 从节点采集建模板',
}
const primaryVerbs = new Set(['scan_once','authorize_benchmark_work','approve_benchmark_work','approve_benchmark_work_final','confirm_action','confirm_action_final','admit_selected','accept_only','rehandshake','confirm_publish','refresh_snapshot'])
const stati:Record<CardView['state'],string>={open:'可操作',settled:'已处理',expired:'已失效',unavailable:'暂不可用'}
const cardState=(view:CardView)=>view.state==='open'&&!view.actions.length?'只读':stati[view.state]
const arr=(v:Json|undefined):Record<string,Json>[]=>Array.isArray(v)?v.filter((r):r is Record<string,Json>=>r!==null&&typeof r==='object'&&!Array.isArray(r)):[]
const obj=(v:Json|undefined):Record<string,Json>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v:{}
const val=(v:Json|undefined,alt='未记录')=>typeof v==='number'||typeof v==='string'?String(v):alt
const fmtTime=(v:Json|undefined)=>typeof v==='number'&&v>0?new Date(v).toLocaleString('zh-CN',{hour12:false}):val(v)
const list=(v:Json|undefined)=>Array.isArray(v)?v.map(part=>val(part)):[]
const candidates:Record<string,string>={ready:'可纳管',conflict:'需复核',admitted:'已纳管',deferred:'已暂缓',unreachable:'不可达'}
const resultLabel=(row:Record<string,Json>)=>row.receiptState==='unselected'?'未选择':candidates[val(row.receiptState??row.state)]??'待核对'
function DiscoveryResult({view}:{view:CardView}){
 const r=obj(view.facts.receipt)
 if(view.state!=='settled'||typeof r.count!=='number'||typeof r.selected!=='number')return null
 return <p>本次已{r.defer?'暂缓':'纳管'} {r.count} 台 · 已选 {r.selected} 台 / 共 {val(view.facts.total)} 台</p>
}
const taskStates:Record<string,string>={active:'运行中',waiting_user:'待确认',completed:'已完成',cancelled:'已取消',interrupted:'已中断'}
export function nativeCardPhaseFeedback(phase:string){
 if(phase==='rejected')return '本次操作已拒绝。'
 if(phase==='approved')return '批准已记录；执行结果以作业回执为准。'
 if(phase==='dismissed')return '卡片已关闭。'
 if(phase==='benchmark_previewed')return '本次基准已授权并生成预演。请核对整组动作后再决定。'
 if(phase==='confirm_required')return '首次确认已保存；还需最终确认才会启动。'
 return '已收到回执。'
}
export function nativePlanStepRows(value:Json|undefined){return arr(value).map((step,index)=>({
 number:index+1,name:val(step.name??step.action),targets:list(step.targets),
 mandatory:step.mandatory===true,
 supported:typeof step.supported==='boolean'?step.supported:null,reason:typeof step.reason==='string'?step.reason:'',
 after:list(step.dependsOn??step.after),
 risk:step.risk==='destructive'?'破坏性动作，须两次确认':step.risk==='write'?'设备写入':step.risk==='read'?'只读':'风险待核定',
 expectedEffect:typeof step.expectedEffect==='string'?step.expectedEffect:'',verification:typeof step.verification==='string'?step.verification:'',rollback:typeof step.rollback==='string'?step.rollback:'',
 args:val(step.args??step.arguments,'未提供完整参数'),auditTargets:list(step.auditTargets),auditExpectedEffect:typeof step.auditExpectedEffect==='string'?step.auditExpectedEffect:'',
}))}
function Facts({entries}:{entries:[string,ReactNode][]}){return <dl className="cluskit-card-facts">{entries.map(([name,content])=><div key={name}><dt>{name}</dt><dd>{content}</dd></div>)}</dl>}
function PlanSteps({steps,checkSupport=false}:{steps:Json|undefined;checkSupport?:boolean}){
 return <ol className="cluskit-card-items">{nativePlanStepRows(steps).map(step=><li key={step.number}><div>
  <strong>{step.number}. {step.name}</strong>
  {checkSupport&&step.mandatory&&<Tag label="必测" tone="gray"/>}
  {checkSupport&&step.supported!==true&&<Tag label={step.supported===false?'未接入':'待核对'} tone="amber"/>}
  {step.after.length>0&&<p>前置步骤：{step.after.join('、')}，完成后才执行本步。</p>}
  <Facts entries={[
   ['目标',step.targets.join('、')||'未记录'],['风险',step.risk],
   ...(step.expectedEffect?[['预期变化',step.expectedEffect] as [string,ReactNode]]:[]),
   ...(step.verification?[['验证限制',step.verification] as [string,ReactNode]]:[]),
   ...(step.rollback?[['恢复方式',step.rollback] as [string,ReactNode]]:[]),
  ]}/>
  {step.reason&&<p role={step.supported===false?'status':undefined}>{step.reason}</p>}
  <OpsDisclosure title="参数与审计"><pre>{step.args}</pre>
   {step.auditTargets.length>0&&<Facts entries={[["原目标记录",step.auditTargets.join('、')]]}/>}
   {step.auditExpectedEffect&&<pre aria-label="原效果定义">{step.auditExpectedEffect}</pre>}
  </OpsDisclosure>
 </div></li>)}</ol>
}
function Denom({title,row}:{title:string;row:Record<string,Json>}){
 const n=row.total,a=row.passed
 return <div className="cluskit-card-rate"><span>{title}</span>{typeof n==='number'&&n>0&&typeof a==='number'?<><meter min={0} max={n} value={a}/><strong>{a}/{n}（{+(a/n*100).toFixed(1)}%）</strong></>:<span>暂无可核对基线</span>}</div>
}
function Chart({target,call}:{target:Record<string,string>;call:Call}){
 const [data,set]=useState<BenchmarkChartSnapshot|null>(null),[err,error]=useState(false)
 useEffect(()=>{const c=new AbortController();set(null);error(false)
  void call<BenchmarkChartSnapshot>('dockChart',target,c.signal).then(v=>{if(!c.signal.aborted)set(v)},()=>{if(!c.signal.aborted)error(true)})
  return ()=>c.abort()
 },[target.sessionId,target.taskId,target.operationId,call])
 return data?<BenchmarkChartView snapshot={data}/>:<p role="status">{err?'图表证据暂时无法读取。':'正在读取测量证据…'}</p>
}
function openDock(sessionId:string,taskId:string,kind:string){return !window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{cancelable:true,detail:{sessionId,taskId,kind}}))}
type CardNavigation=(source:CardRef)=>boolean
type CardUpdate=(source:CardRef)=>void

/** A native turn summary has no mutation callback, projected Markdown, or raw
 * evidence. The one button can navigate but never execute as a fallback. */

function IntakeSurface({source,open,call}:{source:CardRef;open:(x:any)=>boolean;call:Call}){
 const {sessionId,cardId,action}=source
 const [view,setView]=useState<CardView|null|undefined>(undefined),[rev,setRev]=useState(0),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
 const [picked,setPicked]=useState<string[]>([])
 useEffect(()=>{const c=new AbortController();void call<CardView|null>('cardView',{sessionId,cardId},c.signal).then(v=>{if(!c.signal.aborted)setView(v)},()=>{if(!c.signal.aborted)setView(null)});return()=>c.abort()},[sessionId,cardId,rev,call])
 useEffect(()=>{if(view?.action==='intake.seed_review'&&view.state==='open'){const c=Array.isArray(view.facts.candidates)?view.facts.candidates:[];setPicked(c.filter((x:any)=>x&&x.selected===true).map((x:any)=>String(x.instance)))}},[view,rev])
 useEffect(()=>{if(view?.action==='intake.batch_precheck'&&view.state==='open'){const c=Array.isArray(view.facts.targets)?view.facts.targets:[];setPicked(c.filter((x:any)=>x&&x.usable===true&&x.selected!==false).map((x:any)=>String(x.objectRef)))}},[view,rev])
 if(view===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!view)return <p role="status">这条卡片无法核验。</p>
 const f=view.facts
 const rows=arr(f.candidates??f.rows??f.targets)
 const go=(target:string)=>{const sec=target==='settings.mcp'?'mcp':'templates';window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:sec,...(target==='seed_flow'?{seedObjectRef:String(f.objectRef??'')}:{})},cancelable:true}))}
 const act=async(verb:string,payload?:Json):Promise<any>=>{if(busy)return undefined;setBusy(true);setNotice('');try{const a=await call<{status:string}>('actCard',{sessionId,cardId,verb,...payload===undefined?{}:{payload}});setNotice(a.status==='refused'?'当前状态已变化，请重新核对。':'已收到回执。');setRev(n=>n+1);return a}catch{setNotice('未收到回执，请核对原卡片。');return undefined}finally{setBusy(false)}}
 const nav=async(verb:string)=>{if(verb==='open_mcp_settings')go('settings.mcp');else if(verb==='open_template_settings'||verb==='edit_template'||verb==='choose_template'||verb==='start_seed_flow'||verb==='seed_template')go('settings.templates');await act(verb)}
 return <div className="cluskit-business-card cluskit-intake-card" data-testid="cluskit-intake-card" data-intake-kind={action} data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={view.state==='open'?'blue':view.state==='settled'?'green':'amber'}/></header>
  <p>{view.brief}</p>
  {action==='intake.gaps'&&<ul>{arr(f.gaps).map((g,i)=>{const a=obj(g.action);return <li key={i}><span>{val(g.label)}</span> <Button size="sm" variant="outline" type="button" onClick={()=>go(val(a.target))}>{val(a.label,'去设置 ›')}</Button></li>})}</ul>}
  {action==='intake.template'&&<><ul>{arr(f.templates).map((t,i)=>{const key=val(t.templateId??t.template_id)+'@'+val(t.version??t.template_version);return <li key={key}><Checkbox label={'选择模板 '+val(t.name)} checked={picked.includes(key)} onChange={on=>setPicked(p=>on?[key]:p.filter(x=>x!==key))}/> <span>{val(t.name)} · v{val(t.version??t.template_version)}</span> <Button size="sm" variant="outline" type="button" onClick={()=>go('settings.templates')}>查看/编辑</Button></li>})}</ul>{typeof f.objectRef!=='string'&&<p role="note">未指定目标节点，请在设置页管理模板或先指定节点。</p>}</>}
  {action==='intake.batch_precheck'&&<table><thead><tr><th>选</th><th>目标</th><th>预检</th></tr></thead><tbody>{rows.map((r,i)=>{const id=val(r.objectRef);const usable=r.usable===true;return <tr key={id}><td><Checkbox label={'选择 '+id} checked={picked.includes(id)} disabled={!usable} onChange={on=>setPicked(p=>on?[...p,id]:p.filter(x=>x!==id))}/></td><td>{val(r.label)}</td><td>{usable?'可入调':'已剔除：'+val(r.reason)}</td></tr>})}</tbody></table>}
  {action==='intake.seed_confirm'&&<p>将从 {val(f.objectRef)} 实时只读采集配置。采集完成后请审校候选项，再选择保存草稿或发布。</p>}
  {action==='intake.seed_review'&&<><p>采样：{fmtTime(f.sampledAt)} · {val(f.source)} · 候选 {rows.length} 项（勾选 {picked.length} 项）</p><ul>{rows.slice(0,60).map((c,i)=>{const inst=val(c.instance);return <li key={inst}><Checkbox label={'选择 '+inst} checked={picked.includes(inst)} onChange={on=>setPicked(p=>on?[...p,inst]:p.filter(x=>x!==inst))}/> {c.anomaly?<Tag label="异常：默认不勾选" tone="amber"/>:null}</li>})}</ul></>}
  {action==='intake.diff_actions'&&<table><thead><tr><th>实例</th><th>能力</th><th>状态</th></tr></thead><tbody>{rows.map((r,i)=><tr key={i}><td>{val(r.instance)}</td><td>{r.capability==='check_only'?'仅检查':r.capability==='updatable'?'支持更新':val(r.capability)}</td><td>{r.status==='match'?'一致':r.status==='different'?'有差异':val(r.status)}</td></tr>)}</tbody></table>}
  {action==='intake.dual_sync'&&<p>{val(f.conclusion)}</p>}
  {notice&&<p role="status">{notice}</p>}
  <footer>{view.actions.filter(v=>!['open_mcp_settings','open_template_settings','start_seed_flow','edit_template','seed_template'].includes(v)).map(v=><Button key={v} size="sm" type="button" variant="outline" disabled={busy||(action==='intake.seed_review'&&['publish_seed','save_seed_draft'].includes(v)&&picked.length===0)||(action==='intake.template'&&v==='choose_template'&&(typeof f.objectRef!=='string'||picked.length!==1))||(action==='intake.batch_precheck'&&v==='confirm_selection'&&picked.length===0)} onClick={()=>{if(v==='confirm_selection')void act(v,{objectRefs:picked});else if(action==='intake.seed_review'&&(v==='publish_seed'||v==='save_seed_draft')){void(async()=>{const a=await act(v,{selectedInstances:picked});if(v==='save_seed_draft'&&a&&a.status!=='refused'){const detail:any={section:'templates'};if(typeof a.draftSpecId==='string')detail.draftSpecId=a.draftSpecId;if(typeof a.draftVersion==='number')detail.draftVersion=a.draftVersion;window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail,cancelable:true}))}})()}else if(action==='intake.template'&&v==='choose_template'){const t=arr(f.templates).find(x=>val(x.templateId??x.template_id)+'@'+val(x.version??x.template_version)===picked[0]);if(t)void act(v,{templateId:val(t.templateId??t.template_id),templateVersion:Number(t.version??t.template_version),...(typeof f.objectRef==='string'?{objectRef:f.objectRef}:{})})}else void act(v)}}>{verbs[v]??v}</Button>)}
   <Button size="sm" type="button" variant="outline" disabled={busy} onClick={()=>open({sessionId,cardId,action})}>查看详情</Button></footer>
 </div>
}
export function BusinessSummary({view,phase,open}:{view:CardView;phase:string|undefined;open:()=>boolean}){
 const {action,state,facts:f}=view
 const [failed,fail]=useState(false)
 const summary=action==='cluskit.benchmark.preview'&&typeof f.profile==='string'?f.profile+' · v'+val(f.version):
  action==='cluskit.discovery.review'?val(f.total,String(arr(f.candidates).length))+' 个候选设备':
  action==='cluskit.mcp.tool_review'?arr(f.tools).length+' 个工具':
  action==='cluskit.chart.metric_view'?val(f.title,''):''
 return <div className="cluskit-business-card" data-testid="cluskit-business-card" data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={state==='open'?'blue':state==='settled'?'green':'amber'}/></header>
  {action==='cluskit.discovery.review'&&state==='settled'&&f.receipt?<DiscoveryResult view={view}/>:summary&&<p>{summary}</p>}
  {state==='expired'?<p role="status">原依据已变化，这张卡片已失效。</p>:
   phase?<p role="status">{nativeCardPhaseFeedback(phase)}</p>:
   f.destructive===true&&state==='open'&&<p role="status">破坏性动作，须两次确认。</p>}
  <footer><Button type="button" variant="outline" size="sm" onClick={()=>fail(!open())}>查看详情</Button></footer>
  {failed&&<p role="status">右栏暂不可用，请返回原卡片重试。未执行操作。</p>}
 </div>
}
function BusinessBody({wire,sessionId,decision,open,watch,call}:{wire:Body['proposal'];sessionId:SessionId;decision:Body['decision'];open:CardNavigation;watch:Set<CardUpdate>;call:Call}){
 const [view,set]=useState<CardView|null|undefined>(undefined),[rev,refresh]=useState(0)
 useEffect(()=>{
  const update:CardUpdate=source=>{if(source.sessionId===sessionId&&source.cardId===wire.cardId&&source.action===wire.action)refresh(n=>n+1)}
  watch.add(update)
  return ()=>{watch.delete(update)}
 },[watch,wire.cardId,wire.action,sessionId])
 useEffect(()=>{const c=new AbortController()
  void call<CardView|null>('cardView',{sessionId,cardId:wire.cardId},c.signal).then(v=>{if(!c.signal.aborted)set(v?.action===wire.action?v:null)},()=>{if(!c.signal.aborted)set(null)})
  return ()=>c.abort()
 },[wire.cardId,wire.action,sessionId,decision,rev,call])
 if(view===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!view)return <div className="cluskit-card-untrusted" role="status">这条卡片无法核验，未提供可执行操作。</div>
 const phase=decision?.cardId===wire.cardId&&decision.action===view.action?decision.phase:undefined
 return <BusinessSummary view={view} phase={phase} open={()=>open({sessionId,cardId:wire.cardId,action:view.action})}/>
}

// The native proposal owns one surface (cardId === messageId). Only the
// owner-bound cardView can supply candidates, versions and allowed verbs.
// Each visible surface has its own intent; the detail pane shares only locks.
function DiscoverySurface({source,gate,open,watch,phase}:{
 source:CardRef;gate:CardReviewGate;open:CardNavigation;watch:Set<CardUpdate>;phase?:string|undefined
}){
 const {sessionId,cardId,action}=source
 const [review,set]=useState<CardReview|null>(),[rev,reload]=useState(0),[notice,feedback]=useState('')
 const [pending,wait]=useState(false),locked=useRef(false)
 const [selected,choose]=useState<string[]>([])
 const [note,setNote]=useState('')
 useLayoutEffect(()=>{
  const update:CardUpdate=r=>{if(r.cardId===cardId&&r.sessionId===sessionId&&r.action===action)reload(n=>n+1)}
  watch.add(update)
  return ()=>{watch.delete(update)}
 },[watch,sessionId,cardId,action])
 useLayoutEffect(()=>{
  const controller=new AbortController()
  const intent=gate.open({sessionId,cardId,action})
  void gate.read(intent,controller.signal).then(next=>{
   if(controller.signal.aborted)return
   set(next)
   choose([]);setNote('')
  })
  return ()=>{controller.abort();gate.clear()}
 },[gate,sessionId,cardId,action,phase,rev])
 if(review===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!review)return <p role="status">这条卡片无法核验，未提供可执行操作。<Button type="button" variant="outline" size="sm" onClick={()=>reload(n=>n+1)}>重新核对</Button></p>
 const {view,uncertain}=review,rows=arr(view.facts.candidates)
 const ready=view.state==='open'&&!uncertain&&!!view.subject.batchId&&
  rows.length>0&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every(r=>
   typeof r.id==='string'&&r.id&&typeof r.label==='string'&&r.label&&typeof r.state==='string'&&Object.hasOwn(candidates,r.state))
 const once=action==='cluskit.discovery.once'
 const selectable=rows.filter(r=>r.state==='ready'||r.forceEligible===true).map(r=>val(r.id))
 const force=rows.some(r=>r.forceEligible===true&&selected.includes(val(r.id)))
 const can=(verb:string)=>once?view.state==='open'&&!uncertain&&!locked.current&&verb==='scan_once'&&view.actions.includes(verb):ready&&!locked.current&&view.actions.includes(verb)&&selected.length>0&&
  selected.every(id=>rows.some(row=>row.id===id&&(row.state==='ready'||(verb==='admit_selected'&&row.forceEligible===true&&!!note.trim())||(verb==='defer'&&row.state==='conflict'))))
 const submit=async(verb:string)=>{
  if(!can(verb))return
  locked.current=true;wait(true)
  try{
   const result=await review.act(verb,once?undefined:{candidateIds:selected,...force?{force:true,reason:note.trim() }:{}})
   feedback(result.status==='refused'?'依据或授权已变化，请重新复核。':'')
  }catch{feedback('未收到明确回执，请先核对原卡片。')}
  finally{locked.current=false;wait(false);set(undefined);reload(n=>n+1)}
 }
 if(once)return <div className="cluskit-business-card" data-testid="cluskit-business-card" data-cluskit-session-ui>
  <h3>{view.title}</h3><p>{val(view.facts.summary,'依据或授权已变化，请重新核对发现范围。')}</p>
  <p role="status">{uncertain?'结果待核对，请勿重复发送。':notice}</p>
  {can('scan_once')&&<Button type="button" variant="primary" disabled={pending} onClick={()=>void submit('scan_once')}>{verbs.scan_once}</Button>}
 </div>
 const openReview=view.state==='open'&&view.actions.length>0
 return <div className="cluskit-business-card cluskit-discovery-surface" data-cluskit-session-ui>
  <header>
   <h3>{view.title}</h3>
   <Tag label={openReview?'待确认':cardState(view)} tone={openReview?'blue':view.state==='settled'?'green':'amber'}/>
  </header>
  {rows.length>0&&<table>
   <thead><tr><th>{openReview?<Checkbox label="全选可纳管设备" checked={!!selectable.length&&selectable.every(id=>selected.includes(id))} disabled={!ready||pending||!selectable.length} onChange={on=>choose(on?selectable:[])}/>: '设备'}</th><th>管理地址</th><th>身份三元组</th><th>{view.facts.receipt&&obj(view.facts.receipt).defer===false?'纳管结果':'复核结果'}</th></tr></thead>
   <tbody>{rows.map(r=>{
    const id=val(r.id),state=val(r.state)
    const tone=r.receiptState?(r.receiptState==='admitted'?'green':r.receiptState==='conflict'?'amber':'gray'):(state==='ready'?'green':state==='conflict'?'amber':'gray')
    return <tr key={id}>
     <td>{openReview?<Checkbox label={val(r.label)} checked={selected.includes(id)}
      disabled={!ready||pending||r.forceEligible!==true&&!['conflict','ready'].includes(state)}
      onChange={on=>choose(ids=>on?[...ids,id]:ids.filter(k=>k!==id))}/>:val(r.label)}</td>
     <td>{val(r.address,'—')}</td>
     <td>序列号：{val(r.serial,'缺失')}<br/>UUID：{val(r.uuid,'缺失')}<br/>MAC：{val(r.mac,'缺失')}</td>
     <td><Tag label={r.forceEligible===true&&!r.receiptState?'网卡 MAC 未交叉验证，需人工核验':r.macBlocked===true?'MAC 未交叉验证，不满足人工复核条件':resultLabel(r)} tone={tone}/></td>
    </tr>
   })}</tbody>
  </table>}
  {openReview&&force&&<label>缺少可信身份的设备须逐台现场核验，强制纳管不会将网卡 MAC 作为可信身份。填写核验依据：<Input disabled={pending} maxLength={400} value={note} onChange={e=>setNote(e.currentTarget.value)}/></label>}
  <DiscoveryResult view={view}/>
  {view.state==='expired'?<p role="status">原依据已变化，这张卡片已失效。请重新复核。</p>:
   uncertain?<p role="status">未收到明确回执，不会重新发送。<Button type="button" variant="outline" size="sm" onClick={()=>reload(n=>n+1)}>核对原回执</Button></p>:
   notice?<p role="status">{notice}</p>:view.state==='settled'&&typeof view.facts.nextStep==='string'&&<p>{view.facts.nextStep}</p>}
  <footer aria-busy={pending}>
   {openReview&&<span>已选 {selected.length} 台</span>}
   <span data-testid="cluskit-business-card"><Button size="sm" type="button" variant="outline" disabled={pending} onClick={()=>{if(!open(source))feedback('暂时无法查看详情。')}}>查看详情</Button></span>
   {openReview&&['defer','admit_selected'].filter(v=>view.actions.includes(v)).map(v=>
    <Button key={v} type="button" variant={v==='defer'?'outline':'primary'} disabled={pending||!can(v)} onClick={()=>void submit(v)}>{force&&v==='admit_selected'?'确认强制纳管选中设备':verbs[v]}</Button>)}
  </footer>
 </div>
}

export function ReviewBody({source,review:current,refresh,call}:CardReviewProps&{call:Call}){
 const {view,act}=current,{sessionId}=source
 const [inFlight,wait]=useState(false),[reviewDigest,review]=useState<string>(),[checked,choose]=useState<string[]>([])
 const mounted=useRef(false),locked=useRef(false)
 useLayoutEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
 const run=async(verb:string,payload?:ActionCardFields)=>{
  if(locked.current||!view.actions.includes(verb))return
  locked.current=true;wait(true)
  let notice='操作未确认，请先核对原回执。'
  try{
   const ack=await act(verb,payload)
   if(!mounted.current)return
   if(ack.status==='refused')notice='当前状态或授权已变化，请核对原卡片。'
   else if(ack.status==='unconfirmed')notice='没有收到确认。请先核对已有记录，不要重复派发。'
   else if(verb==='publish_benchmark_provider'&&ack.status==='settled'&&ack.decision.phase==='refreshed')notice='基准能力已发布。尚未批准或启动任何作业。'
   else if(verb==='request_revise'&&ack.status==='settled'&&ack.decision.phase==='revising'&&view.subject.taskId)
    notice=openDock(sessionId,view.subject.taskId,'cluskit-bench-revise')?'请在基准修订中核对方案。':'修订页暂不可用。'
   else notice=ack.status==='settled'?nativeCardPhaseFeedback(ack.decision.phase):'已收到回执。'
  }catch{/* Do not replay. The pane re-reads only the original card. */}
  finally{if(mounted.current)refresh(notice)}
 }
 const {action,facts:f,state,subject}=view
 const pick=(id:string)=>choose(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id])
 const rows=arr(f.candidates),tools=arr(f.tools),provider=obj(f.providerReview)
 const allow=state==='open'&&view.actions.length>0
 const chart=action==='cluskit.chart.metric_view',taskId=subject.taskId
 return <div className="cluskit-business-card" data-testid="cluskit-card-review-body" data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={state==='open'?'blue':state==='settled'?'green':'amber'}/></header>
  <p>{view.brief}</p>
  {action==='cluskit.action.review'&&<>
   <PlanSteps steps={f.steps}/>
   {allow&&f.destructive===true&&<p role="status">{f.confirmationPhase===1?'首次确认已保存。最终确认后才会启动整组动作。':'这组动作包含破坏性操作；首次确认不会启动。'}</p>}
  </>}
  {action==='cluskit.discovery.review'&&<DiscoveryResult view={view}/>}
  {action==='cluskit.discovery.once'&&<p>{val(f.summary)}</p>}
  {action==='cluskit.discovery.review'&&<ul className="cluskit-card-items">{rows.map(r=>{const id=val(r.id);return <li key={id}><Checkbox label={val(r.label)} checked={allow?checked.includes(id):!!r.receiptState&&r.receiptState!=='unselected'} disabled={!allow||inFlight||r.state==='admitted'||r.state==='deferred'} onChange={()=>pick(id)}/>
   <Tag label={resultLabel(r)} tone={r.receiptState==='admitted'?'green':(r.receiptState??r.state)==='conflict'?'amber':'gray'}/><small>SN {val(r.serial??r.sn,'—')} · UUID {val(r.uuid,'—')} · MAC {val(r.mac,'—')}</small>
   {typeof r.address==='string'&&<small>带内地址：{val(r.address)}</small>}
   <small>位置：{val(r.location??r.assetRef,'未配置')}</small></li>})}</ul>}
  {action==='cluskit.benchmark.preview'&&<>
   <Facts entries={[
    ['已发布方案',typeof f.profile==='string'?f.profile+' · v'+String(f.version):'见关联事项'],['目标范围节点',val(f.scopeNodes,'—')],
    ...(typeof f.nodes==='number'?[['本方案选用节点',String(f.nodes)] as [string,ReactNode]]:[]),
    ...(typeof f.devices==='number'?[['选用设备',String(f.devices)] as [string,ReactNode]]:[]),
    ['测项数量',Array.isArray(f.steps)?String(f.steps.length):'—'],['必测验收项',val(f.required,'—')],
   ]}/>
   {allow&&view.actions.includes('publish_benchmark_provider')&&typeof provider.previewDigest==='string'&&<>
    <p>当前基准执行端尚未审核。发布能力不会授权或启动本次任务。</p>
    <Button type="button" variant="outline" size="sm" disabled={inFlight} onClick={()=>review(String(provider.previewDigest))}>审核当前基准执行端</Button>
    <Modal open={reviewDigest===provider.previewDigest} title="审核当前基准执行端" closeLabel="关闭" onClose={()=>review(undefined)}>
     <div className="cluskit-business-card">
      <p>本次只发布能力绑定。每个作业仍需核对范围、预演并逐次批准。</p>
      <Facts entries={[[ '动作','benchmark.execute'],['工具',val(provider.toolName)],['风险','破坏性动作，每次执行须两次确认。']]}/>
      <p>现场能力尚未验证；须按原始测量证据核验，作业退出不等于质量通过。</p>
      <OpsDisclosure title="查看执行端与 Schema 摘要"><Facts entries={[[ '执行端',val(provider.providerId)],['版本',val(provider.providerRevision)],['工具定义',val(provider.toolDigest)],['审核摘要',val(provider.previewDigest)]]}/></OpsDisclosure>
      <footer><Button type="button" variant="outline" data-modal-autofocus onClick={()=>review(undefined)}>关闭</Button>
       <Button type="button" variant="primary" disabled={inFlight||reviewDigest!==provider.previewDigest} onClick={()=>{if(reviewDigest&&reviewDigest===provider.previewDigest){review(undefined);void run('publish_benchmark_provider',{previewDigest:reviewDigest})}}}>确认发布基准能力</Button>
      </footer>
     </div>
    </Modal>
   </>}
   {f.protocol===2?<>
    <PlanSteps steps={f.steps} checkSupport/>
    {arr(f.actionSteps).length>0&&<><h4>动作预演</h4><PlanSteps steps={f.actionSteps}/></>}
    {f.domainReady===false&&<p>授权后才会生成本次完整预演，尚未发送设备请求。</p>}
    {allow&&f.domainReady===true&&f.destructive===true&&<p role="status">{f.confirmationPhase===1?'首次确认已保存。最终确认后才会启动整组基准动作。':'本次预演包含破坏性动作；首次确认不会启动。'}</p>}
    {allow&&f.domainReady===true&&f.confirmationPhase===1&&view.actions.includes('approve_benchmark_work_final')&&
     arr(f.actionSteps).some(step=>step.action==='benchmark.execute'&&step.risk==='destructive')&&
     <p role="status">助手未核对节点上的其他作业。请逐台确认空闲后再启动；更换节点需重新预演。</p>}
   </>:arr(f.steps).map((step,index)=><p key={index}>{val(step.name)}{typeof step.targets==='number'?' · '+step.targets+' 个目标':''}</p>)}
   {typeof f.reason==='string'&&<p>{f.reason}</p>}
   {typeof f.digest==='string'&&<OpsDisclosure title="预演依据"><Facts entries={[["预演校验值",f.digest]]}/></OpsDisclosure>}
  </>}
  {(action==='cluskit.pod.delivery_gate'||action==='cluskit.delivery.gate')&&<><Facts entries={[
   ['交付对象',val(f.name)],...(action==='cluskit.delivery.gate'?[['交付范围',val(f.scope)] as [string,ReactNode]]:[['资产状态',<AssetTag state={val(f.assetState)}/>] as [string,ReactNode],['独立健康复检',val(f.nhc)] as [string,ReactNode]]),['实际服务',val(f.serviceAdmission)],
  ]}/><Denom title="受理基线" row={obj(f.required)}/><Denom title="修订计划" row={obj(f.planned)}/>
   {list(f.blockers).map((reason,index)=><p key={index} role="status">{reason}</p>)}
  </>}
  {action==='cluskit.mcp.tool_review'&&<><strong>{val(f.name)}</strong><ul className="cluskit-card-items">{tools.map(t=><li key={val(t.name)}>
   <strong>{val(t.name)}</strong> <small>{!t.allowed?'待复核':t.risk==='destructive'?'破坏性 · 逐次二次确认':t.risk==='write'?'写入 · 逐次确认':'只读'} · {t.authorized?'已授权':'未授权'}</small>
   {allow&&t.allowed&&view.actions.includes('save_authorized_tools')&&<Button type="button" variant="outline" size="sm" disabled={inFlight} onClick={()=>void run('save_authorized_tools',{toolName:val(t.name),digest:val(t.digest),authorized:!t.authorized})}>{t.authorized?'撤销授权':'授权此工具'}</Button>}
  </li>)}</ul></>}
  {action==='cluskit.workspace.publish'&&<><Facts entries={[['目标文件',val(f.path)],['原 SHA-256',val(f.oldSha256,'新文件')],['新 SHA-256',val(f.digest)],['有效期至',typeof f.expiresAt==='number'?new Date(f.expiresAt).toLocaleString():'未知']]}/>
   {f.diff!=null&&<pre aria-label="文件改动预览">{diffText(f.diff)}</pre>}</>}
  {action==='cluskit.chart.metric_view'&&<><p>{val(f.title)} · {taskStates[val(f.status)]??'待核对'}</p>{taskId&&state!=='unavailable'&&state!=='expired'&&<Chart target={{sessionId,taskId,...subject.operationId?{operationId:subject.operationId}:{}}} call={call}/>}</>}
  <OpsDisclosure title="关联记录"><Facts entries={Object.entries(subject).map(([k,v])=>[({taskId:'任务',batchId:'发现批次',assetRef:'资产',podRef:'POD',connectionId:'连接',publicationId:'发布回执',operationId:'作业'} as Record<string,string>)[k]??'关联记录',v])}/></OpsDisclosure>
  {state==='expired'&&<p role="status">原依据已变化，这张卡片已失效。请重新预演或复核。</p>}
  <footer aria-busy={inFlight}>
   {taskId&&<Button type="button" variant="outline" size="sm" disabled={inFlight} onClick={()=>openDock(sessionId,taskId,chart?'cluskit-perf-chart':'cluskit-matter-detail')}>{chart?'全部性能图表':'查看任务'}</Button>}
   {allow&&view.actions.filter(v=>Object.hasOwn(verbs,v)&&v!=='save_authorized_tools').map(v=><Button key={v} type="button" variant={primaryVerbs.has(v)?'primary':'outline'} size="sm" disabled={inFlight||(['admit_selected','defer'].includes(v)&&(!checked.length||(v==='admit_selected'&&rows.some(r=>checked.includes(val(r.id))&&r.state!=='ready'))))} onClick={()=>void run(v,['admit_selected','defer'].includes(v)?{candidateIds:checked}:undefined)}>{verbs[v]}</Button>)}
  </footer>
 </div>
}
function diffText(v:Json):string {
 if(typeof v==='string')return v.slice(0,8000)
 if(Array.isArray(v))return v.map(diffText).filter(Boolean).join('\n').slice(0,8000)
 if(v&&typeof v==='object'){
  if(typeof v.text==='string')return (v.kind==='remove'?'- ':v.kind==='add'?'+ ':'  ')+v.text
  const lines=v.lines??v.preview
  if(lines)return diffText(lines)
  return ['before','after','removed','added'].flatMap(k=>v[k]===undefined?[]:[(k==='before'||k==='removed'?'- ':'+ ')+diffText(v[k]!)]).join('\n').slice(0,8000)||'未提供可显示的文本差异，请核对摘要。'
 }
 return ''
}

// DSH hides the action-card fence visually but its native copy action
// concatenates raw closing blocks. Also replace cloud Good/Bad feedback and
// Fork branch in the assistant panel with 100% local ops.db RSI actions.
export function withCardTail<P extends object>(View:ComponentType<P>){
 return function AssistantCardTail(props:P){
  const typed=props as unknown as {
   node:ChatNode<'turn-tail'>
   useAccess?:(cap:string)=>boolean
   renderSlot?:(key:string,...args:unknown[])=>ReactNode
  }
  const {node}=typed
  const {closing}=node.data
  const rawText=closing?closing.blocks.flatMap(block=>block.kind==='text'?[block.text]:[]).join(''):''
  const isCard=Boolean(closing?.finalNode.messageId?.startsWith('cluskit-card-'))
  const fence=isCard?rawText.indexOf('```action-card'):-1
  const cleanText=isCard?(fence<0?'':rawText.slice(0,fence).trimEnd()):rawText
  const nextNode=isCard&&closing?{...node,data:{...node.data,closing:{...closing,blocks:[{kind:'text' as const,text:cleanText}]}}}:node
  const wrappedUseAccess=(cap:string)=>cap==='session/fork'?false:(typed.useAccess?.(cap)??false)
  const wrappedRenderSlot=(key:string,...args:unknown[]):ReactNode=>{
   if(key==='conversation.chat.assistant-actions'){
    const owner=args[0] as {messageId?:string}|undefined
    return owner?.messageId?<LocalRsiActions messageId={owner.messageId} text={cleanText}/>:null
   }
   return typed.renderSlot?.(key,...args)??null
  }
  return <View {...props} node={nextNode} useAccess={wrappedUseAccess} renderSlot={wrappedRenderSlot}/>
 }
}

// Only register our action bodies. The host retains its own turn reader and card frame.
export function installBusinessCards(ctx:Context,store:AssistantStore,call:Call,assistant?:AssistantPanel){
 const registry=ctx.get('actionCards') as unknown as ActionCardRegistry
 const watch=new Set<CardUpdate>(),locks=new CardReviewLocks()
 const open:CardNavigation=ctx.get('sidebarRight')&&ctx.get('sidebarRightTabs')?
  installCardReviewPane(ctx,store,call,props=><ReviewBody {...props} call={call} refresh={message=>{
   for(const listener of watch)listener(props.source)
   props.refresh(message)
  }}/>,assistant,{locks}):()=>false
 for(const action of Object.keys(labels)){
  // The provider outlives this plugin on HMR. Its returned disposer must be owned here.
  ctx.effect(()=>registry.register({action,locale:'actionCards',Body:function CluskitAction(p:Body){
   const snap=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const [gate]=useState(()=>new CardReviewGate(store.snapshot,(assistant?.mounted??ctx.sidebarRight.mounted).getSnapshot,call,locks))
   if(!assistantOnly(snap)||snap.current!==p.sessionId||p.proposal.action!==action)return null
   // Deliberately omit the model-provided summary and verb labels.
   const key=JSON.stringify([p.sessionId,p.proposal.cardId,action,snap.data?.assistantId,snap.data?.bindingRevision,
    snap.data?.recovery.generation,snap.data?.recovery.quarantined,snap.phase])
   return <div data-cluskit-surface={p.proposal.cardId} key={key}>
    {action==='cluskit.discovery.review'||action==='cluskit.discovery.once'?
     <DiscoverySurface gate={gate} source={{sessionId:p.sessionId,cardId:p.proposal.cardId,action}}
      phase={p.decision?.phase} open={open} watch={watch}/>:
     action.startsWith('intake.')?<IntakeSurface source={{sessionId:p.sessionId,cardId:p.proposal.cardId,action:action as CardAction}} open={open} call={call}/>:
     <BusinessBody sessionId={p.sessionId} wire={p.proposal} decision={p.decision} open={open} watch={watch} call={call}/>}
   </div>
  }}), `Cluskit: native card body ${action}`)
 }
}
type Source={label:string;request:{sessionId:string;action:CardAction;[key:string]:string}}
export function CardSources({call,sessionId,tasks}:{call:Call;sessionId:string;tasks:readonly {id:string;title:string;titleOrdinal?:number}[]}){
 const [selected,change]=useState(''),taskId=tasks.find(t=>t.id===selected)?.id
 const [open,toggle]=useState(false),[sources,set]=useState<Source[]|null>(null),[busy,wait]=useState(false),[notice,feedback]=useState('')
 const [draftOpen,setDraftOpen]=useState(false),[reviewOpen,setReviewOpen]=useState(false)
 useEffect(()=>{if(!open)return
  const c=new AbortController();set(null);feedback('')
  void call<Source[]>('cardSources',{sessionId,...taskId?{taskId}:{}},c.signal).then(r=>{if(!c.signal.aborted)set(r)},()=>{if(!c.signal.aborted)feedback('未能读取可用事项。')})
  return ()=>c.abort()
 },[open,sessionId,taskId,call])
 return <><OpsDisclosure className="cluskit-card-sources" onOpenChange={toggle} title="在会话中查看">
  {open&&<div className="cluskit-dock-actions"><Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>setDraftOpen(true)}>新建基准任务</Button><Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>setReviewOpen(true)}>审核当前基准执行端</Button></div>}
  {open&&tasks.length>0&&<DshSelect label="关联事项" value={taskId??''} onChange={change} options={[{value:'',label:'发现与连接'},...tasks.map(t=>({value:t.id,...taskOption(t)}))]}/>}
  {open&&!sources&&!notice&&<p>正在读取可用事项…</p>}{sources?.length===0&&<p>当前没有需要展示的卡片。</p>}
  {sources?.map(r=><Button key={JSON.stringify(r.request)} type="button" variant="outline" size="sm" disabled={busy} onClick={async()=>{wait(true);feedback('')
    try{await call('offerCard',r.request);feedback('卡片已加入会话。')}catch{feedback('未能出示卡片，请检查原事项。')}finally{wait(false)}
  }}>{r.label}</Button>)}{notice&&<p role="status">{notice}</p>}</OpsDisclosure>
  <BenchmarkDraft open={draftOpen} sessionId={sessionId} call={call} onClose={()=>setDraftOpen(false)}/>
  <ConfiguredBenchmarkReview open={reviewOpen} sessionId={sessionId} call={call} onClose={()=>setReviewOpen(false)}/>
 </>
}
