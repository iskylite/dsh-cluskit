import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import {Button,Checkbox,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {BenchmarkDraft,ConfiguredBenchmarkReview,type BenchmarkDraftMethod} from './benchmark-draft.tsx'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ActionCardBodyProps,ActionCardRegistry} from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards/types'
import type {PropsRuntime,InjectFace,PropsLocale,HostObservable,Translate} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {CardView,CardAction} from '../src/cards-domains.ts'
import type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'
import {BenchmarkChartView} from './chart-view.tsx'
import {AssetTag,Tag} from './dock-pages.tsx'
import {assistantOnly,type AssistantStore} from './model.ts'
import {installCardReviewPane,type CardReviewProps} from './card-review-pane.tsx'
import type {CardRef} from './card-review.ts'
import './biz-cards.css'
type Call=<T>(method:BenchmarkDraftMethod|'cardView'|'offerCard'|'cardSources'|'dockChart'|'actCard',request:object,signal?:AbortSignal)=>Promise<T>
type Body=ActionCardBodyProps<'actionCards'>
type Json=ActionCardFields[string]
const labels={
 'cluskit.action.review':'动作预演与批准',
 'cluskit.discovery.review':'发现候选复核','cluskit.benchmark.preview':'基准测试预演','cluskit.pod.delivery_gate':'POD 交付确认',
 'cluskit.delivery.gate':'交付确认',
 'cluskit.mcp.tool_review':'MCP 工具审查','cluskit.workspace.publish':'工作区成果发布','cluskit.chart.metric_view':'运维查询与图表',
} satisfies Record<CardAction,string>
const verbs:Record<string,string>={
 authorize_benchmark_work:'授权并预演本次基准',approve_benchmark_work:'批准这组基准动作',approve_benchmark_work_final:'最终确认启动基准',reject_benchmark_work:'拒绝这组基准动作',
 confirm_action:'批准这组动作',confirm_action_final:'最终确认启动',reject_action:'拒绝这组动作',
 admit_selected:'确认纳管选中设备',defer:'暂缓处理',request_revise:'调整测试方案',
 accept_only:'签署验收',rehandshake:'重新握手校验',save_authorized_tools:'保存授权',
 confirm_publish:'确认发布成果',reject:'拒绝写入',refresh_snapshot:'刷新快照',
}
const primaryVerbs = new Set(['authorize_benchmark_work','approve_benchmark_work','approve_benchmark_work_final','confirm_action','confirm_action_final','admit_selected','accept_only','rehandshake','confirm_publish','refresh_snapshot'])
const stati:Record<CardView['state'],string>={open:'可操作',settled:'已处理',expired:'已失效',unavailable:'暂不可用'}
const cardState=(view:CardView)=>view.state==='open'&&!view.actions.length?'只读':stati[view.state]
const arr=(v:Json|undefined):Record<string,Json>[]=>Array.isArray(v)?v.filter((r):r is Record<string,Json>=>r!==null&&typeof r==='object'&&!Array.isArray(r)):[]
const obj=(v:Json|undefined):Record<string,Json>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v:{}
const val=(v:Json|undefined,alt='未记录')=>typeof v==='number'||typeof v==='string'?String(v):alt
const list=(v:Json|undefined)=>Array.isArray(v)?v.map(part=>val(part)):[]
const candidates:Record<string,string>={ready:'可纳管',conflict:'需复核',admitted:'已纳管',deferred:'已暂缓',unreachable:'不可达'}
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
export function BusinessSummary({view,phase,open}:{view:CardView;phase:string|undefined;open:()=>boolean}){
 const {action,state,facts:f}=view
 const [failed,fail]=useState(false)
 const summary=action==='cluskit.benchmark.preview'&&typeof f.profile==='string'?f.profile+' · v'+val(f.version):
  action==='cluskit.discovery.review'?val(f.total,String(arr(f.candidates).length))+' 个候选设备':
  action==='cluskit.mcp.tool_review'?arr(f.tools).length+' 个工具':
  action==='cluskit.chart.metric_view'?val(f.title,''):''
 return <div className="cluskit-business-card" data-testid="cluskit-business-card" data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={state==='open'?'blue':state==='settled'?'green':'amber'}/></header>
  {summary&&<p>{summary}</p>}
  <p>{view.brief}</p>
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
  {action==='cluskit.discovery.review'&&<ul className="cluskit-card-items">{rows.map(r=>{const id=val(r.id);return <li key={id}><Checkbox label={val(r.label)} checked={checked.includes(id)} disabled={!allow||inFlight||r.state==='admitted'||r.state==='deferred'} onChange={()=>pick(id)}/>
   <Tag label={candidates[val(r.state)]??'待核对'} tone={r.state==='conflict'?'amber':'gray'}/><small>SN {val(r.serial??r.sn,'—')} · UUID {val(r.uuid,'—')} · MAC {val(r.mac,'—')}</small>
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

type Tail=PropsRuntime<'conversation.chat.turnTail'>
const seat='conversation.chat.turnTail' as const,nativeId='@deepseek-ai/dsh-client-ui-action-cards'
type StdInjected={sessionId:SessionId;hooks:{bodies:HostObservable<ReadonlyMap<string,{locale:string;render:(p:Omit<Body,'t'>,t:Translate)=>ReactNode}>>};bind:(s:string)=>Translate;act:(cardId:Body['proposal']['cardId'],verb:string,payload?:ActionCardFields)=>ReturnType<Body['act']>}
type NativeProps=Tail&PropsLocale<'actionCards'>&InjectFace<StdInjected>
/** The pinned slot is a LIST. Decorate just the native card entry; unrelated
 * tags, native cards and other turn-tail contributions keep their original reader. */
export function installBusinessCards(ctx:Context,store:AssistantStore,call:Call){
 const registry=ctx.get('actionCards') as unknown as ActionCardRegistry
 const watch=new Set<CardUpdate>()
 const open:CardNavigation=ctx.get('sidebarRight')&&ctx.get('sidebarRightTabs')?
  installCardReviewPane(ctx,store,call,props=><ReviewBody {...props} call={call} refresh={message=>{
   for(const listener of watch)listener(props.source)
   props.refresh(message)
  }}/>):()=>false
 for(const action of Object.keys(labels)){
  // The provider outlives this plugin on HMR. Its returned disposer must be owned here.
  ctx.effect(()=>registry.register({action,locale:'actionCards',Body:(p:Body)=><BusinessBody key={JSON.stringify([p.sessionId,p.proposal.cardId,p.proposal.action])} sessionId={p.sessionId} wire={p.proposal} decision={p.decision} open={open} watch={watch} call={call}/>}), `Cluskit: native card body ${action}`)
 }
 ctx.effect(()=>ctx.slots.inject(seat,()=>{
  let remove:(()=>void)|undefined,previous:unknown,active=true
  const sync=()=>{
   if(!active)return
   const native=ctx.slots.entries(seat).find(e=>e.options.id===nativeId&&e.module===nativeId)
   if(!native||native===previous)return
   previous=native
   remove?.()
   const Original=native.component as ComponentType<NativeProps>
   const nativeInject=native.inject as unknown as (id:SessionId)=>StdInjected
   remove=ctx.slots.register({name:seat,id:nativeId,order:native.options.order??0,priority:-15,locale:'actionCards',inject:nativeInject},(p:NativeProps)=>{
    const snap=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
    const projection=p.useProjection('actionCards')
    const proposal=Object.values(projection?.proposals??{}).filter(c=>c.turn===p.turn.turn).sort((a,b)=>a.cardId.localeCompare(b.cardId))[0]
    if(!proposal||!proposal.action.startsWith('cluskit.'))return <Original {...p}/>
    if(!assistantOnly(snap)||snap.current!==p.sessionId||!Object.hasOwn(labels,proposal.action)||p.turn.end===undefined||p.turn.data.get('turn-tail')?.closing==null)return null
    return <ReservedCard key={JSON.stringify([snap.data?.assistantId,snap.data?.bindingRevision,snap.data?.recovery.generation,snap.data?.recovery.quarantined])} {...p} proposal={proposal} decision={projection?.decisions[proposal.cardId]}/>
   })
  }
  sync()
  const unsub=ctx.slots.subscribe(seat,()=>queueMicrotask(sync))
  return ()=>{active=false;unsub();remove?.()}
 }), 'Cluskit: reserved action-card reader')
}
function ReservedCard(p:NativeProps&{proposal:Body['proposal'];decision:Body['decision']}){
 const body=p.useBodies(map=>map.get(p.proposal.action))
 if(!body)return null
 // Never display untrusted Markdown's title, brief, URLs or verb labels.
 const title=labels[p.proposal.action as CardAction]
 return <section className="cluskit-card-frame" data-action-card={p.proposal.cardId} data-action={p.proposal.action} aria-label={title}>{body.render({
   sessionId:p.sessionId,proposal:p.proposal,decision:p.decision,summary:null,fallback:null,Folded:({text})=><p>{text}</p>,
   act:(verb,payload)=>p.act(p.proposal.cardId,verb,payload)},p.bind(body.locale))}</section>
}
type Source={label:string;request:{sessionId:string;action:CardAction;[key:string]:string}}
export function CardSources({call,sessionId,tasks}:{call:Call;sessionId:string;tasks:readonly {id:string;title:string}[]}){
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
  {open&&tasks.length>0&&<DshSelect label="关联事项" value={taskId??''} onChange={change} options={[{value:'',label:'发现与连接'},...tasks.map(t=>({value:t.id,label:t.title+' · #'+t.id}))]}/>}
  {open&&!sources&&!notice&&<p>正在读取可用事项…</p>}{sources?.length===0&&<p>当前没有需要展示的卡片。</p>}
  {sources?.map(r=><Button key={JSON.stringify(r.request)} type="button" variant="outline" size="sm" disabled={busy} onClick={async()=>{wait(true);feedback('')
    try{await call('offerCard',r.request);feedback('卡片已加入会话。')}catch{feedback('未能出示卡片，请检查原事项。')}finally{wait(false)}
  }}>{r.label}</Button>)}{notice&&<p role="status">{notice}</p>}</OpsDisclosure>
  <BenchmarkDraft open={draftOpen} sessionId={sessionId} call={call} onClose={()=>setDraftOpen(false)}/>
  <ConfiguredBenchmarkReview open={reviewOpen} sessionId={sessionId} call={call} onClose={()=>setReviewOpen(false)}/>
 </>
}
