import type {AssistantPanel} from './assistant-panel.tsx'
import {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import type {ChatNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import {Button,Checkbox,IconFullscreenOutlineRegular,IconSearchOutlineRegular,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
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
import {emitUiInvalidation,subscribeUiInvalidation} from './ui-invalidation.ts'
import {AssetTag,Tag} from './dock-pages.tsx'
import {taskOption,assistantOnly,type AssistantStore} from './model.ts'
import {installCardReviewPane,type CardReviewProps} from './card-review-pane.tsx'
import {CardReviewGate,CardReviewLocks,type CardReview,type CardRef} from './card-review.ts'
import {LocalRsiActions,QuoteActionButton} from './assistant-bubbles.tsx'
import {OpsMarkdown} from './ops-markdown.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {StageArtifactCard,type StageCardState} from './stage-artifact-card.tsx'
import {RuntimeAuthCard} from './runtime-auth-card.tsx'
import type {VaultCredRow} from './settings-credentials.tsx'
import './biz-cards.css'

type Call=<T>(method:BenchmarkDraftMethod|'cardView'|'offerCard'|'cardSources'|'dockChart'|'actCard',request:object,signal?:AbortSignal)=>Promise<T>
type Body=ActionCardBodyProps<'actionCards'>
type Json=ActionCardFields[string]
const labels={
 'cluskit.action.review':'动作预演与批准',
 'cluskit.discovery.review':'发现设备纳管确认','cluskit.benchmark.preview':'基准测试预演','cluskit.pod.delivery_gate':'POD 交付确认',
 'cluskit.delivery.gate':'交付确认',
 'cluskit.mcp.tool_review':'MCP 工具审查','cluskit.workspace.publish':'工作区成果发布','cluskit.chart.metric_view':'运维查询与图表',
 'intake.gaps':'立项前缺漏检查','intake.template':'模板选单','intake.batch_precheck':'批量目标与 D-17 预检','intake.seed_confirm':'标杆采集确认','intake.seed_review':'回填草案审校与发布','intake.diff_actions':'配置检查差异与下一步','intake.dual_sync':'历史卡已同步',
 'intake.template_diff':'创建 / 更新运维模板确认','intake.ledger_field_diff':'资产台账字段变更确认',
 'cluskit.task.proposal':'跨领域联动任务提案',
 'cluskit.artifact.stage':'本地文件投递确认',
 'cluskit.auth.credential':'节点认证凭据补录',
} satisfies Record<CardAction,string>
const verbs:Record<string,string>={
 authorize_benchmark_work:'授权并预演本次基准',approve_benchmark_work:'批准并启动这组基准动作',reject_benchmark_work:'拒绝这组基准动作',
 confirm_action:'确认并启动这组动作',reject_action:'拒绝',
 scan_once:'确认一次性只读发现',admit_selected:'确认纳管选中设备',defer:'暂缓处理',request_revise:'调整测项 ›',
 accept_only:'签署交付验收',activate_in_service:'签署交付并上线',rehandshake:'重新握手校验',save_authorized_tools:'保存授权',
 confirm_proposal:'确认创建联动流程',
 confirm_publish:'确认保存报告',reject:'拒绝写入',refresh_snapshot:'刷新快照',
 waive_diff:'豁免只读差异并跑基准',preview_update:'预演更新',incident_ticket:'转故障单',publish_seed:'确认生成基线与组合模板 v1',save_seed_draft:'存草稿并去设置精修 ›',confirm_seed:'确认开始只读采集',confirm_selection:'确认所选目标立项',open_mcp_settings:'若缺只读授权点此去设置 ›',open_template_settings:'查看/编辑',start_seed_flow:'+ 从节点采集建模板',choose_template:'选择模板',edit_template:'查看/编辑',seed_template:'+ 从节点采集建模板',save_draft:'存草稿去设置精修 ›',cancel:'取消',publish_and_bind:'确认发布并绑定',confirm_apply:'确认修改',
}
const primaryVerbs = new Set(['scan_once','authorize_benchmark_work','approve_benchmark_work','confirm_action','admit_selected','accept_only','activate_in_service','rehandshake','confirm_publish','refresh_snapshot'])
const riskVerbs = new Set(['confirm_action','confirm_action_final','approve_benchmark_work','approve_benchmark_work_final'])
const stati:Record<CardView['state'],string>={open:'可操作',settled:'已处理',expired:'已失效',unavailable:'暂不可用'}
const cardState=(view:CardView)=>view.state==='open'&&!view.actions.length?'只读':stati[view.state]
const arr=(v:Json|undefined):Record<string,Json>[]=>Array.isArray(v)?v.filter((r):r is Record<string,Json>=>r!==null&&typeof r==='object'&&!Array.isArray(r)):[]
const obj=(v:Json|undefined):Record<string,Json>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v:{}
const val=(v:Json|undefined,alt='未记录')=>typeof v==='number'||typeof v==='string'?String(v):alt
const fmtTime=(v:Json|undefined)=>typeof v==='number'&&v>0?new Date(v).toLocaleString('zh-CN',{hour12:false}):val(v)
const fmtDataVal=(v:Json|undefined,alt='空值'):string=>{
 if(v===null||v===undefined||v==='')return alt
 if(typeof v==='string'||typeof v==='number'||typeof v==='boolean')return String(v)
 return JSON.stringify(v)
}
const fmtSize=(bytes:number)=>bytes>=1024?(bytes/1024).toFixed(1)+' KiB':bytes+' B'
const list=(v:Json|undefined)=>Array.isArray(v)?v.map(part=>val(part)):[]
const candidates:Record<string,string>={ready:'可直接纳管',conflict:'身份冲突',admitted:'已纳管',deferred:'已暂缓',unreachable:'不可达'}
const resultLabel=(row:Record<string,Json>)=>{
 if(row.receiptState==='unselected')return '未选择'
 const st=val(row.receiptState??row.state)
 if(st==='deferred'&&row.rawReason==='identity_unavailable'&&!row.receiptState)return '缺少有效物理标识'
 return candidates[st]??'待核对'
}
function discoveryTierInfo(r:Record<string,Json>):{badge:string;tone:string;detail:string}{
 const st=val(r.state)
 const rawReason=typeof r.rawReason==='string'?r.rawReason:''
 if(st==='conflict'||/conflict/u.test(rawReason)){
  return {badge:'身份冲突',tone:'amber',detail:typeof r.conflictAssetRef==='string'?'与已纳管资产冲突，需先核对':'硬件标识冲突，需先核对'}
 }
 const pk=typeof r.primaryKind==='string'?r.primaryKind:''
 const pv=typeof r.primaryValue==='string'?r.primaryValue:''
 if(pk==='serial'||(!pk&&typeof r.serial==='string'&&r.serial))return {badge:'梯队 1 · SN',tone:'green',detail:'主板序列号：'+(pv||val(r.serial))}
 if(pk==='system_uuid'||(!pk&&typeof r.uuid==='string'&&r.uuid))return {badge:'梯队 2 · UUID',tone:'blue',detail:'主板 UUID：'+(pv||val(r.uuid))}
 if(pk==='ethernet_mac'||(!pk&&typeof r.mac==='string'&&r.mac))return {badge:'梯队 3 · NIC0 MAC',tone:'blue',detail:'首物理 MAC：'+(pv||val(r.mac))}
 return {badge:'缺少有效物理标识',tone:'gray',detail:'缺少主板 SN/UUID 与有效物理以太网 MAC'}
}
function DiscoveryResult({view}:{view:CardView}){
 const r=obj(view.facts.receipt)
 if(view.state!=='settled'||typeof r.count!=='number'||typeof r.selected!=='number')return null
 return <p>本次已{r.defer?'暂缓':'纳管'} {r.count} 台 · 已选 {r.selected} 台 / 共 {val(view.facts.total)} 台{!r.defer&&Number(view.facts.total)>r.selected?'（其余未选择设备可随时继续纳管）':''}</p>
}
const taskStates:Record<string,string>={active:'运行中',waiting_user:'待补充答复',completed:'已完成',cancelled:'已取消',interrupted:'已中断'}
export function nativeCardPhaseFeedback(phase:string){
 if(phase==='rejected')return '本次操作已拒绝。'
 if(phase==='approved')return '批准已记录；执行结果以作业回执为准。'
 if(phase==='dismissed')return '卡片已关闭。'
 if(phase==='benchmark_previewed')return '本次基准已授权并生成预演。请核对整组动作后再决定。'
 if(phase==='confirm_required')return '确认已记录；执行结果以作业回执为准。'
 return '已收到回执。'
}
export function nativePlanStepRows(value:Json|undefined){return arr(value).map((step,index)=>({
 number:index+1,name:val(step.name??step.action),targets:list(step.targets),
 mandatory:step.mandatory===true,
 supported:typeof step.supported==='boolean'?step.supported:null,reason:typeof step.reason==='string'?step.reason:'',
 after:list(step.dependsOn??step.after),
 risk:step.risk==='destructive'?'破坏性动作（同卡勾选风险确认后一次启动）':step.risk==='write'?'设备写入':step.risk==='read'?'只读':'风险待核定',
 isDestructive:step.risk==='destructive',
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
   {step.auditTargets.length>0&&<Facts entries={[["原目标记录",step.auditTargets.join('、')]]}/> }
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
 const kpis=useMemo(()=>{
  if(!data?.series?.length)return []
  type Agg={metric:string;unit:string;vals:number[];bestTarget:string;bestVal:number;targets:Set<string>;points:number}
  const byMetric=new Map<string,Agg>()
  const allTargets=new Set<string>()
  let totalPoints=0
  for(const s of data.series){
   const key=`${s.metric}::${s.unit}`
   const targetName=s.targets.join('、')
   for(const t of s.targets)if(t)allTargets.add(t)
   const nums=s.points.map(p=>p.value).filter((x):x is number=>typeof x==='number'&&Number.isFinite(x))
   totalPoints+=nums.length
   const prev=byMetric.get(key)??{metric:s.metric,unit:s.unit,vals:[],bestTarget:targetName,bestVal:-Infinity,targets:new Set<string>(),points:0}
   if(targetName)prev.targets.add(targetName)
   prev.points+=nums.length
   for(const v of nums){
    prev.vals.push(v)
    if(v>prev.bestVal){prev.bestVal=v;prev.bestTarget=targetName}
   }
   byMetric.set(key,prev)
  }
  const rmax=[...byMetric.values()].find(a=>a.metric==='Rmax'&&a.vals.length>0)
  const rpeak=[...byMetric.values()].find(a=>a.metric==='Rpeak'&&a.unit===rmax?.unit&&a.vals.length>0)
  if(rmax&&rpeak){
   const avgRmax=rmax.vals.reduce((a,b)=>a+b,0)/rmax.vals.length
   const peakVal=Math.max(...rpeak.vals)
   const avgEff=peakVal>0?avgRmax/peakVal*100:null
   const out:Array<{key:string;label:string;value:string;sub?:string}>=[
    {key:'rmax',label:'最高 Rmax',value:`${Number(rmax.bestVal.toFixed(2))} ${rmax.unit}`,...(rmax.targets.size>1&&rmax.bestTarget?{sub:rmax.bestTarget}:{})},
    {key:'rpeak',label:'参考峰值 Rpeak',value:`${Number(peakVal.toFixed(2))} ${rpeak.unit}`},
   ]
   if(avgEff!==null)out.push({key:'eff',label:'平均效率',value:`${avgEff.toFixed(1)}%`})
   out.push({key:'scope',label:'测试范围',value:`${allTargets.size} 节点 · ${rmax.vals.length} 项`})
   return out
  }
  return [...byMetric.entries()].slice(0,4).map(([key,a])=>{
   const max=a.vals.length?Math.max(...a.vals):null
   return {
    key,
    label:a.targets.size>1?`最高 ${a.metric}`:a.metric,
    value:max!==null?`${Number(max.toFixed(2))} ${a.unit}`:'—',
    ...(a.targets.size>1&&a.bestTarget?{sub:a.bestTarget}:{}),
   }
  })
 },[data])
 if(!data)return <p role="status">{err?'图表证据暂时无法读取。':'正在读取测量证据…'}</p>
 return <div className="cluskit-chart-inline">
  {kpis.length>0&&<div className="cluskit-chart-kpi-row">{kpis.map(k=><div key={k.key} className="cluskit-chart-kpi">
   <span>{k.label}{k.sub?` · ${k.sub}`:''}</span>
   <strong>{k.value}</strong>
  </div>)}</div>}
  <BenchmarkChartView snapshot={data} inline sessionId={target.sessionId}/>
 </div>
}
function notifyDockRefresh(sessionId?:string,taskId?:string){
 emitUiInvalidation({domains:['all'],...(sessionId?{sessionId}:{}),...(taskId?{taskId}:{})})
}
function openDock(sessionId:string,taskId:string,kind:string){return !window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{cancelable:true,detail:{sessionId,taskId,kind}}))}
function openLedger(sessionId?:string){
 if(sessionId)return !window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{cancelable:true,detail:{sessionId,kind:'cluskit-resource-ledger'}}))
 return false
}
type CardNavigation=(source:CardRef)=>boolean
type CardUpdate=(source:CardRef)=>void

const naturalCompare=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}).compare

export interface AdaptiveA2uiColumn{
 key:string
 header:string
 title?:string
 role:'primary'|'secondary'|'status'|'action'|'metric'
}
export interface AdaptiveA2uiRow{
 key:string
 cells:Record<string,ReactNode>
 subLines?:ReactNode[]
}
export interface AdaptiveA2uiSelection {
 selectedKeys:string[]
 selectableKeys:string[]
 onChange:(next:string[])=>void
 disabled?:boolean
 label?:string
}
export function AdaptiveA2uiTable({
 className,
 title,
 columns,
 rows,
 pageSize=10,
 selection,
}:{
 className?:string
 title?:string
 columns:AdaptiveA2uiColumn[]
 rows:AdaptiveA2uiRow[]
 pageSize?:number
 selection?:AdaptiveA2uiSelection|undefined
}){
 const [fullOpen,setFullOpen]=useState(false)
 const [page,setPage]=useState(0)
 const effectivePageSize=Math.max(1,pageSize)
 const totalPages=Math.max(1,Math.ceil(rows.length/effectivePageSize))
 const safePage=Math.min(page,totalPages-1)
 useEffect(()=>{if(page>=totalPages)setPage(0)},[page,totalPages])
 const pagedRows=rows.length>effectivePageSize?rows.slice(safePage*effectivePageSize,(safePage+1)*effectivePageSize):rows
 const selectableSet=useMemo(()=>new Set(selection?.selectableKeys??[]),[selection?.selectableKeys])
 const selectedInSelectable=useMemo(()=>{
  if(!selection)return 0
  let n=0
  for(const k of selection.selectedKeys)if(selectableSet.has(k))n++
  return n
 },[selection,selectableSet])
 const allSelected=Boolean(selection&&selection.selectableKeys.length>0&&selectedInSelectable===selection.selectableKeys.length)
 const someSelected=selectedInSelectable>0&&!allSelected
 const toggleAll=(checked:boolean)=>{
  if(!selection)return
  if(checked)selection.onChange([...new Set([...selection.selectedKeys,...selection.selectableKeys])])
  else selection.onChange(selection.selectedKeys.filter(k=>!selectableSet.has(k)))
 }
 const selectAllControl=selection?<Checkbox
  label={selection.label??`全选 (${selection.selectableKeys.length})`}
  checked={allSelected}
  indeterminate={someSelected}
  disabled={Boolean(selection.disabled)||selection.selectableKeys.length===0}
  onChange={toggleAll}/>:null
 const podGroups=useMemo(()=>{
  if(rows.length<=effectivePageSize)return null
  const counts=new Map<string,number>()
  for(const r of rows){
   const m=/^(p\d+|pod[-_]?\w+)/i.exec(r.key)
   const g=m?m[1]!.toUpperCase():'其他'
   counts.set(g,(counts.get(g)??0)+1)
  }
  if(counts.size<=1)return null
  return [...counts.entries()].sort((a,b)=>naturalCompare(a[0],b[0])).slice(0,8)
 },[rows,effectivePageSize])
 const isWide=columns.length>=8
 const tableCols=useMemo<OpsTableColumn<AdaptiveA2uiRow>[]>(()=>columns.map((c,idx)=>{
  const cls=c.role==='secondary'?'cluskit-col-secondary':c.role==='status'?'is-status':c.role==='action'?'is-action':c.role==='primary'?'is-primary':undefined
  return {
   key:c.key,
   header:idx===0&&selectAllControl?selectAllControl:c.header,
   title:c.title,
   className:cls,
   render:r=><>
    {r.cells[c.key]}
    {c.role==='primary'&&r.subLines&&r.subLines.length>0&&<div className="cluskit-a2ui-subcell">
     {r.subLines.map((line,i)=><div key={i}>{line}</div>)}
    </div>}
   </>,
  }
 }),[columns,selectAllControl])
 const renderTable=(full=false)=><OpsDataTable
  columns={tableCols}
  rows={rows}
  getRowKey={r=>r.key}
  scrollClassName="cluskit-a2ui-table-scroll"
  tableClassName={['cluskit-a2ui-table',isWide?'is-wide':'',className].filter(Boolean).join(' ')}
  freezeFirstColumn="auto"
  maxHeight={full?'min(58vh, 520px)':260}
  paginationMode={full?'client':'controlled'}
  page={full?undefined:safePage}
  totalItems={rows.length}
  pageSize={effectivePageSize}
  onPageChange={full?undefined:setPage}
  paginationAriaLabel="表格分页"
  paginationSummary={({page:p,totalPages:tp,totalItems:ti})=><>第 {p+1} / {tp} 页 · 共 <span className="mono">{ti}</span> 条（翻页保留已勾选）</>}
  ariaLabel={title}
 />
 return <>
  {(isWide||podGroups)&&rows.length>0&&<div className="cluskit-a2ui-table-headbar">
   {podGroups&&<div className="cluskit-icon-bar" aria-label="POD 分组统计">
    {podGroups.map(([pod,count])=><Tag key={pod} label={`${pod}: ${count}`} tone="gray"/>)}
   </div>}
   {isWide&&<Button type="button" size="sm" variant="ghost" title="右栏/全屏展开宽表" onClick={()=>setFullOpen(true)}>
    <IconFullscreenOutlineRegular size={13}/> 展开全屏宽表
   </Button>}
  </div>}
  {selectAllControl&&rows.length>0&&<div className="cluskit-a2ui-select-bar">
   {selectAllControl}
   <span>已选 <span className="mono">{selectedInSelectable}</span> / <span className="mono">{selection!.selectableKeys.length}</span></span>
  </div>}
  <OpsDataTable
   columns={tableCols}
   rows={pagedRows}
   getRowKey={r=>r.key}
   scrollClassName="cluskit-a2ui-table-scroll"
   tableClassName={['cluskit-a2ui-table',isWide?'is-wide':'',className].filter(Boolean).join(' ')}
   freezeFirstColumn="auto"
   maxHeight={260}
   paginationMode="controlled"
   page={safePage}
   totalItems={rows.length}
   pageSize={effectivePageSize}
   onPageChange={setPage}
   paginationAriaLabel="表格分页"
   paginationSummary={({page:p,totalPages:tp,totalItems:ti})=><>第 {p+1} / {tp} 页 · 共 <span className="mono">{ti}</span> 条（翻页保留已勾选）</>}
   ariaLabel={title}
  />
  {isWide&&<Modal open={fullOpen} title={title??'宽表详情'} closeLabel="关闭" onClose={()=>setFullOpen(false)} className="cluskit-business-modal cluskit-wide-modal" contentClassName="cluskit-business-modal-content"
   footer={<Button variant="outline" onClick={()=>setFullOpen(false)}>关闭</Button>}>
   {renderTable(true)}
  </Modal>}
 </>
}

function DiscoveryTierTable({rows,openReview,ready,pending,selected,onSelect,onInspect,deferReceipt,receiptMode}:{
 rows:Record<string,Json>[]
 openReview:boolean
 ready:boolean
 pending:boolean
 selected:string[]
 onSelect:(next:string[])=>void
 onInspect:(row:Record<string,Json>)=>void
 deferReceipt?:boolean
 receiptMode?:boolean
}){
 const [filter,setFilter]=useState<'all'|'ready'|'blocked'>('all')
 const sortedRows=useMemo(()=>[...rows].sort((a,b)=>
  naturalCompare(val(a.label),val(b.label))||naturalCompare(val(a.address),val(b.address))||val(a.id).localeCompare(val(b.id))
 ),[rows])
 const readyIds=useMemo(()=>sortedRows.filter(r=>r.state==='ready').map(r=>val(r.id)),[sortedRows])
 const blockedCount=useMemo(()=>sortedRows.filter(r=>r.state==='conflict'||(r.state==='deferred'&&!r.receiptState)||(r.state==='deferred'&&r.rawReason==='identity_unavailable')).length,[sortedRows])
 const filteredRows=useMemo(()=>{
  if(filter==='ready')return sortedRows.filter(r=>r.state==='ready')
  if(filter==='blocked')return sortedRows.filter(r=>r.state==='conflict'||r.state==='deferred')
  return sortedRows
 },[sortedRows,filter])
 const tableRows:AdaptiveA2uiRow[]=filteredRows.map(r=>{
  const id=val(r.id),state=val(r.state),addr=val(r.address,'—'),labelText=val(r.label)
  const podMatch=/^p(\d+)/i.exec(labelText)
  const pod=typeof r.pod==='string'&&r.pod.trim()?r.pod.trim():podMatch?`POD${podMatch[1]}`:'—'
  const tier=discoveryTierInfo(r)
  const tone=r.receiptState?(r.receiptState==='admitted'?'green':r.receiptState==='conflict'?'amber':'gray'):(state==='ready'?'green':state==='admitted'?'green':state==='conflict'?'amber':'gray')
  const canCheck=r.forceEligible===true||['conflict','ready'].includes(state)||(state==='deferred'&&r.rawReason==='identity_unavailable')
  return {
   key:id,
   cells:{
    device:openReview?<Checkbox label={labelText} checked={selected.includes(id)}
     disabled={!ready||pending||!canCheck}
     onChange={on=>onSelect(on?[...new Set([...selected,id])]:selected.filter(k=>k!==id))}/>:labelText,
    address:<span title={addr}>{addr}</span>,
    pod:<span title={pod}>{pod}</span>,
    identity:<span className="cluskit-discovery-tier-cell"><Tag label={tier.badge} tone={tier.tone}/> <small title={tier.detail}>{tier.detail}</small></span>,
    status:<Tag label={resultLabel(r)} tone={tone}/>,
    inspect:<Button type="button" variant="ghost" size="sm" className="cluskit-icon-22" title="查看节点与台账详情" aria-label={'查看 '+labelText} onClick={()=>onInspect(r)}>
     <IconSearchOutlineRegular size={13}/>
    </Button>,
   },
   subLines:[
    <span>管理地址：{addr}</span>,
    <span>POD：{pod}</span>,
    <span>{tier.badge} · {tier.detail}</span>,
   ],
  }
 })
 const selectableIds=useMemo(()=>filteredRows.filter(r=>{
  const state=val(r.state)
  return r.forceEligible===true||['conflict','ready'].includes(state)||(state==='deferred'&&r.rawReason==='identity_unavailable')
 }).map(r=>val(r.id)),[filteredRows])
 return <>
  {rows.length>0&&<div className="cluskit-discovery-pills" role="group" aria-label="发现设备筛选">
   <Button type="button" size="sm" variant={filter==='all'?'primary':'outline'} onClick={()=>setFilter('all')}>全部 ({rows.length})</Button>
   <Button type="button" size="sm" variant={filter==='ready'?'primary':'outline'} onClick={()=>setFilter('ready')}>可直接纳管 ({readyIds.length})</Button>
   <Button type="button" size="sm" variant={filter==='blocked'?'primary':'outline'} onClick={()=>setFilter('blocked')}>冲突/缺标识 ({blockedCount})</Button>
   {openReview&&readyIds.length>0&&<Button type="button" size="sm" variant="outline" disabled={!ready||pending} onClick={()=>onSelect(readyIds)}>全选可直接 ({readyIds.length})</Button>}
  </div>}
  {filteredRows.length>0&&<AdaptiveA2uiTable className="cluskit-discovery-table" title="发现设备列表"
   selection={openReview?{selectedKeys:selected,selectableKeys:selectableIds,onChange:onSelect,disabled:!ready||pending,label:`全选 (${selectableIds.length})`}:undefined}
   columns={[
    {key:'device',header:'设备',role:'primary'},
    {key:'address',header:'管理地址',role:'secondary'},
    {key:'pod',header:'POD',role:'secondary'},
    {key:'identity',header:'唯一标识 (SN/UUID/MAC)',title:'三梯队唯一标识（SN→UUID→首物理MAC）',role:'secondary'},
    {key:'status',header:receiptMode&&deferReceipt===false?'纳管结果':receiptMode?'处理结果':'判定',role:'status'},
    {key:'inspect',header:'详情',role:'action'},
   ]}
   rows={tableRows}/>}
 </>
}

function DiscoveryReceiptSummary({view,sessionId,call,onOffered,onViewDetail}:{
 view:CardView;sessionId:string;call?:Call|undefined;onOffered?:(()=>void)|undefined;onViewDetail?:(()=>void)|undefined
}){
 const rows=arr(view.facts.candidates)
 const r=obj(view.facts.receipt)
 const autoCheck=obj(view.facts.autoConfigCheck)
 const totalCount=typeof view.facts.total==='number'?view.facts.total:rows.length
 const admittedRows=rows.filter(x=>x.receiptState==='admitted'||x.state==='admitted')
 const admittedCount=typeof r.count==='number'&&!r.defer?r.count:admittedRows.length
 const pendingCount=Math.max(0,totalCount-admittedCount)
 const admittedNames=admittedRows.slice(0,4).map(x=>val(x.label)).filter(Boolean)
 const [reopening,setReopening]=useState(false)
 const [receiptNote,setReceiptNote]=useState('')
 if(view.state!=='settled'&&admittedCount===0)return null
 const batchId=view.subject.batchId
 const canContinue=pendingCount>0&&rows.some(x=>x.state==='ready'||x.state==='conflict'||x.rawReason==='identity_unavailable')
 const startFullFlow=()=>{
  const targetText=admittedNames.length?admittedNames.join('、'):`已纳管的 ${admittedCount} 台设备`
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:`请对刚纳管的 ${targetText} 发起完整上线流（配置检查 → 压测 → 交付）`}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
 }
 const continueRemaining=async()=>{
  if(!call||!batchId||reopening)return
  setReopening(true);setReceiptNote('')
  try{
   await call('offerCard',{sessionId,action:'cluskit.discovery.review',batchId})
   setReceiptNote('已在下方打开剩余设备的纳管确认卡。')
   onOffered?.()
  }catch{
   openLedger(sessionId)
  }finally{
   setReopening(false)
  }
 }
 return <div className="cluskit-discovery-receipt" data-testid="cluskit-discovery-receipt">
  <DiscoveryResult view={view}/>
  <div className="cluskit-discovery-kpi-grid">
   <div className="cluskit-discovery-kpi"><span>本次发现总数</span><strong>{totalCount}</strong></div>
   <div className="cluskit-discovery-kpi"><span>本次已纳管（可用）</span><strong>{admittedCount}</strong></div>
   <div className="cluskit-discovery-kpi"><span>待人工处理</span><strong>{pendingCount}</strong></div>
  </div>
  {(autoCheck.triggered===true||(typeof view.facts.nextStep==='string'&&view.facts.nextStep)||admittedCount>0)&&<div className="cluskit-discovery-blue-banner">
   <strong>{autoCheck.triggered===true?val(autoCheck.summary):(typeof view.facts.nextStep==='string'&&view.facts.nextStep?view.facts.nextStep:'已进入可用态「待调试」，可随时发起纯只读配置基线核查')}</strong>
   <span>零写入、不重启；修改配置、压测或故障自愈仍需人工确认，绝不静默变更。</span>
  </div>}
  {receiptNote&&<p role="status">{receiptNote}</p>}
  <div className="cluskit-discovery-receipt-actions">
   {onViewDetail&&<Button type="button" variant="outline" size="sm" onClick={onViewDetail}>查看详情</Button>}
   {pendingCount>0&&<Button type="button" variant="outline" size="sm" disabled={reopening} onClick={()=>{if(canContinue&&call&&batchId)void continueRemaining();else openLedger(sessionId)}}>继续处理剩余 {pendingCount} 台</Button>}
   <Button type="button" variant="outline" size="sm" onClick={()=>openLedger(sessionId)}>查看资源台账</Button>
   {admittedCount>0&&<Button type="button" variant="outline" size="sm" onClick={()=>{
    const targetText=admittedNames.length?admittedNames.join('、'):`已纳管的 ${admittedCount} 台设备`
    window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:`请对刚纳管的 ${targetText} 发起免调试直入在役检查（NHC 核验通过后直入在役）`}}))
    window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
   }}>免调试入在役</Button>}
   {admittedCount>0&&<Button type="button" variant="primary" size="sm" onClick={startFullFlow}>发起完整上线流 ›</Button>}
  </div>
 </div>
}

function IntakeSurface({source,open,call}:{source:CardRef;open:(x:any)=>boolean;call:Call}){
 const {sessionId,cardId,action}=source
 const [view,setView]=useState<CardView|null|undefined>(undefined),[rev,setRev]=useState(0),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
 const [picked,setPicked]=useState<string[]>([]),[rebootAck,setRebootAck]=useState(false)
 useEffect(()=>{const c=new AbortController();void call<CardView|null>('cardView',{sessionId,cardId},c.signal).then(v=>{if(!c.signal.aborted)setView(v)},()=>{if(!c.signal.aborted)setView(null)});return()=>c.abort()},[sessionId,cardId,rev,call])
 useEffect(()=>subscribeUiInvalidation(()=>setRev(n=>n+1),{sessionId,domains:['configuration','discovery','general','all']}),[sessionId])
 useEffect(()=>{if(view?.action==='intake.seed_review'&&view.state==='open'){const c=Array.isArray(view.facts.candidates)?view.facts.candidates:[];setPicked(c.filter((x:any)=>x&&x.selected===true).map((x:any)=>String(x.instance)))}},[view,rev])
 useEffect(()=>{if(view?.action==='intake.batch_precheck'&&view.state==='open'){const c=Array.isArray(view.facts.targets)?view.facts.targets:[];setPicked(c.filter((x:any)=>x&&x.usable===true&&x.selected!==false).map((x:any)=>String(x.objectRef)))}},[view,rev])
 useEffect(()=>{setRebootAck(false)},[cardId,rev])
 if(view===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!view)return <p role="status">这条卡片无法核验。</p>
 const f=view.facts
 const rows=arr(f.candidates??f.rows??f.targets)
 const diffs=arr(f.diffs)
 const diffByInst=new Map(diffs.map(d=>[val(d.instance),d]))
 const hasRebootDiff=action==='intake.diff_actions'&&rows.some(r=>r.status==='different'&&r.capability==='updatable'&&r.postaction==='REBOOT')
 const effectLabel=(r:Record<string,Json>)=>r.capability==='check_only'?'仅检查':r.postaction==='REBOOT'?'更新后需重启主机':r.postaction==='RESET'?'仅复位 BMC':'即时更新'
 const go=(target:string)=>{const sec=target==='settings.mcp'?'mcp':'templates';window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:sec,...(target==='seed_flow'?{seedObjectRef:typeof f.objectRef==='string'&&f.objectRef?f.objectRef:'auto'}:{})},cancelable:true}))}
 const act=async(verb:string,payload?:Json):Promise<any>=>{if(busy)return undefined;setBusy(true);setNotice('');try{const a=await call<{status:string}>('actCard',{sessionId,cardId,verb,...payload===undefined?{}:{payload}});setNotice(a.status==='refused'?'当前状态已变化，请重新核对。':'已收到回执。');setRev(n=>n+1);if(a.status!=='refused')notifyDockRefresh(sessionId,view.subject.taskId);return a}catch{setNotice('未收到回执，请核对原卡片。');return undefined}finally{setBusy(false)}}
 const nav=async(verb:string)=>{if(verb==='open_mcp_settings')go('settings.mcp');else if(verb==='start_seed_flow'||verb==='seed_template')go('seed_flow');else if(verb==='open_template_settings'||verb==='edit_template'||verb==='choose_template')go('settings.templates');await act(verb)}
 return <div className="cluskit-business-card cluskit-intake-card" data-testid="cluskit-intake-card" data-intake-kind={action} data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={view.state==='open'?'blue':view.state==='settled'?'green':'amber'}/></header>
  <p>{view.brief}</p>
  {action==='intake.gaps'&&<ul>{arr(f.gaps).map((g,i)=>{const a=obj(g.action);return <li key={i}><span>{val(g.label)}</span> <Button size="sm" variant="outline" type="button" onClick={()=>go(val(a.target))}>{val(a.label,'去设置 ›')}</Button></li>})}</ul>}
  {action==='intake.template'&&<><ul>{arr(f.templates).map((t)=>{const key=val(t.templateId??t.template_id)+'@'+val(t.version??t.template_version);return <li key={key}><Checkbox label={'选择模板 '+val(t.name)} checked={picked.includes(key)} onChange={on=>setPicked(p=>on?[key]:p.filter(x=>x!==key))}/> <span>{val(t.name)} · v{val(t.version??t.template_version)}</span> <Button size="sm" variant="outline" type="button" onClick={()=>go('settings.templates')}>查看/编辑</Button></li>})}</ul>{typeof f.objectRef!=='string'&&<p role="note">未指定目标节点，请在设置页管理模板或先指定节点。</p>}</>}
  {action==='intake.batch_precheck'&&(()=>{
   const usableIds=rows.filter(r=>r.usable===true).map(r=>val(r.objectRef))
   return <AdaptiveA2uiTable title="批量目标预检"
    selection={{selectedKeys:picked,selectableKeys:usableIds,onChange:setPicked,label:`全选可入调 (${usableIds.length})`}}
    columns={[{key:'target',header:'目标',role:'primary'},{key:'check',header:'预检',role:'status'}]}
    rows={rows.map(r=>{const id=val(r.objectRef);const usable=r.usable===true;return {key:id,cells:{
     target:<Checkbox label={val(r.label)} checked={picked.includes(id)} disabled={!usable} onChange={on=>setPicked(p=>on?[...p,id]:p.filter(x=>x!==id))}/>,
     check:usable?<Tag label="可入调" tone="green"/>:<Tag label={'已剔除：'+val(r.reason)} tone="amber"/>,
    }}})}/>
  })()}
  {action==='intake.seed_confirm'&&<p>将从 {val(f.objectRef)} 实时只读采集配置。采集完成后请审校候选项，再选择保存草稿或发布。</p>}
  {action==='intake.seed_review'&&<>
   <div className="cluskit-seed-steps">
    <Tag label={'1. 选标杆 '+val(f.objectRef)} tone="green"/>
    <Tag label="2. 与当前草稿差异勾选" tone="blue"/>
    <Tag label="3. 发布并同步台账" tone="gray"/>
   </div>
   <p>采样：{fmtTime(f.sampledAt)} · {val(f.source)} · 候选 {rows.length} 项（勾选 {picked.length} 项）</p>
   <AdaptiveA2uiTable title="标杆采集候选"
    selection={{selectedKeys:picked,selectableKeys:rows.map(c=>val(c.instance)),onChange:setPicked,label:`全选 (${rows.length})`}}
    columns={[{key:'item',header:'配置 / 基准项',role:'primary'},{key:'current',header:'当前草稿原值',role:'secondary'},{key:'incoming',header:'标杆采集新值',role:'status'}]}
    rows={rows.map(c=>{
     const inst=val(c.instance),diff=diffByInst.get(inst)
     const currentVal=diff?fmtDataVal(diff.current,'空值'):'—'
     const incomingVal=c.anomaly?'空值（默认不覆盖）':fmtDataVal(c.want??diff?.incoming,'空值')
     const nextLabel=incomingVal+(diff?.change==='new'?' · 新增':diff?.change==='changed'?' · 变更':'')
     return {key:inst,cells:{
      item:<>{<Checkbox label={'选择 '+inst} checked={picked.includes(inst)} onChange={on=>setPicked(p=>on?[...p,inst]:p.filter(x=>x!==inst))}/>}{c.anomaly?<Tag label="异常：默认不勾选" tone="amber"/>:null}</>,
      current:currentVal,
      incoming:nextLabel,
     },subLines:[<span>当前草稿：{currentVal}</span>]}
    })}/>
  </>}
  {action==='intake.diff_actions'&&<>
   <AdaptiveA2uiTable title="配置检查差异"
    columns={[{key:'item',header:'Cluskit2 配置项',role:'primary'},{key:'effect',header:'生效动作',role:'status'},{key:'compare',header:'期望 vs 实测值',role:'secondary'},{key:'status',header:'状态',role:'status'}]}
    rows={rows.map((r,i)=>({
     key:String(i),
     cells:{
      item:val(r.instance),
      effect:<Tag label={effectLabel(r)} tone={r.postaction==='REBOOT'?'red':r.postaction==='RESET'?'amber':'gray'}/>,
      compare:`${fmtDataVal(r.expected)} ≠ ${fmtDataVal(r.observed)}`,
      status:r.status==='match'?'一致':r.status==='different'?'有差异':r.status==='missing'?'缺失':val(r.status),
     },
     subLines:[<span>{fmtDataVal(r.expected)} ≠ {fmtDataVal(r.observed)}</span>],
    }))}/>
   {view.state==='open'&&hasRebootDiff&&<Checkbox label="我已知晓 BIOS 更新需重启宿主机（BMC 仅复位 BMC），恢复后自动复检" checked={rebootAck} disabled={busy} onChange={setRebootAck}/>}
  </>}
  {action==='intake.dual_sync'&&<p>{val(f.conclusion)}</p>}
  {action==='intake.template_diff'&&<>
   {typeof f.name==='string'&&f.name&&<p><strong>{f.name}</strong>{typeof f.baseLabel==='string'?' · '+f.baseLabel+' → '+val(f.nextLabel,'新版本'):''}</p>}
   <AdaptiveA2uiTable className="cluskit-intake-diff-table" title="运维模板变更确认"
    columns={[{key:'field',header:'枚举字段 / 测项',role:'primary'},{key:'old',header:'原值',role:'secondary'},{key:'next',header:'新值',role:'secondary'},{key:'impact',header:'生效影响',role:'status'}]}
    rows={arr(f.rows).map((r,i)=>{
     const impact=val(r.impact)
     const toneText=impact.includes('复位')?'amber':impact.includes('重启')?'red':impact.includes('标准')?'blue':'gray'
     return {
      key:val(r.instance)+':'+i,
      cells:{
       field:<strong>{val(r.label??r.instance)}</strong>,
       old:val(r.oldValue,'空'),
       next:<strong>{val(r.newValue)}</strong>,
       impact:<Tag label={impact} tone={toneText}/>,
      },
      subLines:[<span>原：{val(r.oldValue,'空')} → 新：{val(r.newValue)}</span>],
     }
    })}/>
   {typeof f.bindingPreview==='string'&&<p role="note">{f.bindingPreview}</p>}
   {typeof f.objectRef==='string'&&f.objectRef&&<p role="note">仅改模板不写节点；确认发布后新建版本并绑定 {f.objectRef}。</p>}
  </>}
  {action==='intake.ledger_field_diff'&&<>
   {typeof f.displayName==='string'&&f.displayName&&<p><strong>@{f.displayName}</strong>{typeof f.objectRef==='string'?' · '+f.objectRef:''}</p>}
   <AdaptiveA2uiTable className="cluskit-intake-diff-table" title="台账字段变更确认"
    columns={[{key:'field',header:'台账字段',role:'primary'},{key:'old',header:'原值',role:'secondary'},{key:'next',header:'新值',role:'status'}]}
    rows={arr(f.rows).map((r,i)=>({
     key:val(r.field)+':'+i,
     cells:{
      field:<><strong>{val(r.label??r.field)}</strong> <Tag label="手工录入" tone="gray"/></>,
      old:val(r.oldValue,'空（未采集）'),
      next:<strong>{val(r.newValue)}</strong>,
     },
     subLines:[<span>原值：{val(r.oldValue,'空（未采集）')}</span>],
    }))}/>
   <p role="note">仅更新本机资源台账并记审计日志，不修改远端设备；若后续实测冲突将标黄提示。</p>
  </>}
  {notice&&<p role="status">{notice}</p>}
  <footer>{view.actions.filter(v=>!['open_mcp_settings','open_template_settings','edit_template'].includes(v)).map(v=><Button key={v} size="sm" type="button" variant={v==='publish_seed'||v==='confirm_selection'||v==='confirm_seed'||v==='publish_and_bind'||v==='confirm_apply'?'primary':'outline'} disabled={busy||(action==='intake.seed_review'&&['publish_seed','save_seed_draft'].includes(v)&&picked.length===0)||(action==='intake.template'&&v==='choose_template'&&(typeof f.objectRef!=='string'||picked.length!==1))||(action==='intake.batch_precheck'&&v==='confirm_selection'&&picked.length===0)||(action==='intake.diff_actions'&&v==='preview_update'&&hasRebootDiff&&!rebootAck)} onClick={()=>{if(v==='start_seed_flow'||v==='seed_template'){void nav(v)}else if(v==='confirm_selection')void act(v,{objectRefs:picked});else if(action==='intake.seed_review'&&(v==='publish_seed'||v==='save_seed_draft')){void(async()=>{const a=await act(v,{selectedInstances:picked});if(v==='save_seed_draft'&&a&&a.status!=='refused'){const detail:any={section:'templates'};if(typeof a.draftSpecId==='string')detail.draftSpecId=a.draftSpecId;if(typeof a.draftVersion==='number')detail.draftVersion=a.draftVersion;window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail,cancelable:true}))}})()}else if(action==='intake.template_diff'&&v==='save_draft'){void(async()=>{const a=await act(v);if(a&&a.status!=='refused'){const detail:any={section:'templates'};if(typeof a.draftSpecId==='string')detail.draftSpecId=a.draftSpecId;if(typeof a.draftVersion==='number')detail.draftVersion=a.draftVersion;window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail,cancelable:true}))}})()}else if(action==='intake.template'&&v==='choose_template'){const t=arr(f.templates).find(x=>val(x.templateId??x.template_id)+'@'+val(x.version??x.template_version)===picked[0]);if(t)void act(v,{templateId:val(t.templateId??t.template_id),templateVersion:Number(t.version??t.template_version),...(typeof f.objectRef==='string'?{objectRef:f.objectRef}:{})})}else if(action==='intake.diff_actions'&&v==='preview_update'&&hasRebootDiff){void act(v,{riskAcknowledged:true})}else void act(v)}}>{v==='preview_update'?(hasRebootDiff?'预演更新（需重启主机）':rows.some(r=>r.status==='different'&&r.postaction==='RESET')?'预演更新（仅复位 BMC，主机不重启）':'预演更新'):verbs[v]??v}</Button>)}
   <Button size="sm" type="button" variant="outline" disabled={busy} onClick={()=>open({sessionId,cardId,action})}>查看详情</Button></footer>
 </div>
}

function RuntimeAuthCardWrapper({view,call,onCancel,onRefresh}:{view:CardView;call?:Call|undefined;onCancel:()=>void;onRefresh?:(()=>void)|undefined}){
 const f=view.facts
 const [creds,setCreds]=useState<VaultCredRow[]>([])
 useEffect(()=>{
  if(!call)return
  const rawCall=call as unknown as <T>(m:string,r:object)=>Promise<T>
  void rawCall<{items:VaultCredRow[]}>('listCredentials',{}).then(r=>setCreds(r?.items??[])).catch(()=>{})
 },[call])
 return <RuntimeAuthCard
  cardId={val(f.cardId,'auth')}
  taskId={val(f.taskId,'')}
  taskLabel={val(f.taskLabel,'运维任务')}
  targetScopeLabel={val(f.targetScopeLabel,'')}
  channel={f.channel==='outband_bmc'?'outband_bmc':'inband_ssh'}
  state={f.authState==='auth_failed'?'auth_failed':'waiting_auth'}
  reason={val(f.reason,'需要认证凭据以继续执行')}
  {...(typeof f.credId==='string'?{credId:f.credId}:{})}
  {...(typeof f.credName==='string'?{credName:f.credName}:{})}
  existingCreds={creds}
  onSubmit={async payload=>{
   if(!call)return
   const rawCall=call as unknown as <T>(m:string,r:object)=>Promise<T>
   await rawCall('submitCredential',payload)
   onRefresh?.()
  }}
  onCancel={onCancel}
 />
}

export function BusinessSummary({view,phase,open,call,sessionId,cardId,onRefresh}:{
 view:CardView;phase:string|undefined;open:()=>boolean;call?:Call|undefined;sessionId?:string|undefined;cardId?:string|undefined;onRefresh?:(()=>void)|undefined
}){
 const {action,state,facts:f,subject}=view
 const [failed,fail]=useState(false)
 const [fullscreen,setFullscreen]=useState(false)
 const [busy,setBusy]=useState(false)
 const [riskChecked,setRiskChecked]=useState(false)
 const [online,setOnline]=useState(false)
 const [notice,setNotice]=useState('')
 const [uncertain,setUncertain]=useState(false)
 const locked=useRef(false)
 useEffect(()=>{setRiskChecked(false);setOnline(false)},[cardId,view.state,view.actions.join(',')])
 const taskId=subject.taskId
 const allow=state==='open'&&view.actions.length>0&&!!call&&!!sessionId&&!!cardId
 const provider=obj(f.providerReview)
 const steps=nativePlanStepRows(f.steps)
 const submit=async(verb:string,payload?:ActionCardFields):Promise<boolean>=>{
  if(locked.current||!call||!sessionId||!cardId)return false
  locked.current=true;setBusy(true);setNotice('');setUncertain(false)
  try{
   const res=await call<{status:string;decision?:{phase?:string}}>('actCard',{sessionId,cardId,verb,...(payload===undefined?{}:{payload})})
   if(res.status==='refused'){setNotice('当前状态或授权已变化，请核对原卡片。');onRefresh?.();return false}
   setNotice(nativeCardPhaseFeedback(res.decision?.phase??verb))
   notifyDockRefresh(sessionId,taskId)
   onRefresh?.()
   return true
  }catch{
   setUncertain(true)
   setNotice('未收到明确回执，不会重复发送。')
   return false
  }finally{
   locked.current=false;setBusy(false)
  }
 }
 const submitBenchmark=async()=>{
  if(locked.current||!call||!sessionId||!cardId||!riskChecked)return
  if(view.actions.includes('approve_benchmark_work')){await submit('approve_benchmark_work',{riskAcknowledged:true});return}
  if(!view.actions.includes('authorize_benchmark_work'))return
  locked.current=true;setBusy(true);setNotice('');setUncertain(false)
  try{
   const auth=await call<{status:string;decision?:{phase?:string}}>('actCard',{sessionId,cardId,verb:'authorize_benchmark_work'})
   if(auth.status==='refused'){setNotice('当前状态或授权已变化，请核对原卡片。');onRefresh?.();return}
   const app=await call<{status:string;decision?:{phase?:string}}>('actCard',{sessionId,cardId,verb:'approve_benchmark_work',payload:{riskAcknowledged:true}})
   if(app.status==='refused'){setNotice('已生成基准预演，但当前状态已变化，请核对后重新启动。');onRefresh?.();return}
   setNotice(nativeCardPhaseFeedback(app.decision?.phase??'approved'))
   notifyDockRefresh(sessionId,taskId)
   onRefresh?.()
  }catch{
   setUncertain(true)
   setNotice('未收到明确回执，请先核对原卡片状态，不要重复派发。')
  }finally{
   locked.current=false;setBusy(false)
  }
 }
 const diffStr=useMemo(()=>action==='cluskit.workspace.publish'&&f.diff!=null?diffText(f.diff):'',[action,f.diff])
 const fileSize=useMemo(()=>{
  if(action!=='cluskit.workspace.publish')return ''
  if(typeof f.sizeBytes==='number'&&f.sizeBytes>=0)return fmtSize(f.sizeBytes)
  const len=new TextEncoder().encode(diffStr).length
  return len>0?fmtSize(len):''
 },[action,f.sizeBytes,diffStr])
 const badgeLabel=state==='open'&&action==='cluskit.benchmark.preview'&&f.destructive===true?'高风险确认':
  state==='open'&&action==='cluskit.action.review'?'等待批准':
  state==='open'&&(action==='cluskit.pod.delivery_gate'||action==='cluskit.delivery.gate')&&arr(f.blockers).length===0?'核验通过':
  cardState(view)
 const badgeTone=state==='open'&&action==='cluskit.benchmark.preview'&&f.destructive===true?'amber':
  state==='open'?'blue':state==='settled'?'green':'amber'
 const bodyContent=<>
  {action==='cluskit.action.review'&&<>
   <p>{view.brief}</p>
   {(typeof f.nodeset==='string'||Array.isArray(f.waves))&&<OpsDisclosure title={`目标范围与滚动波次${typeof f.nodeset==='string'?' · '+f.nodeset:''}`}>
    <Facts entries={[
     ...(typeof f.nodeset==='string'?[['目标范围',<span className="mono">{f.nodeset}</span>] as [string,ReactNode]]:[]),
     ...(typeof f.waveCount==='number'?[['波次数量',<span className="mono">{f.waveCount}</span>] as [string,ReactNode]]:[]),
     ...(typeof f.maxUnavailable==='number'?[['最大不可用',<span className="mono">{f.maxUnavailable}</span>] as [string,ReactNode]]:[]),
    ]}/>
    {Array.isArray(f.waves)&&f.waves.length>0&&<ul className="cluskit-card-items">{f.waves.map((w,idx)=>{
     const wave=obj(w)
     return <li key={idx}><strong>波次 {idx+1}</strong>：{val(wave.label,val(wave.nodeset,`目标 ${arr(wave.targets).length}`))}</li>
    })}</ul>}
   </OpsDisclosure>}
   {steps.length>0&&<ul className="cluskit-card-items">{steps.map(s=><li key={s.number}>
    <div className="cluskit-action-step-row">
     <div>
      <strong>{s.number}. {s.name}</strong> <Tag label={s.risk} tone={s.isDestructive?'red':'blue'}/>
      <small>影响设备：{s.targets.join('、')||'未记录'}{s.expectedEffect?' · '+s.expectedEffect:''}</small>
     </div>
     <OpsDisclosure title="查看参数明细"><pre>{s.args}</pre>
      {s.verification&&<p>{s.verification}</p>}
      {s.rollback&&<p>{s.rollback}</p>}
     </OpsDisclosure>
    </div>
   </li>)}</ul>}
   {state==='open'&&f.destructive===true&&<div className="cluskit-card-risk-box">
    <p role="status">这组动作包含破坏性操作：请核对目标与影响范围并勾选风险确认。</p>
    <Checkbox label="我已核对目标与影响，确认执行以上破坏性动作" checked={riskChecked} disabled={busy||!allow} onChange={setRiskChecked}/>
   </div>}
  </>}

  {action==='cluskit.benchmark.preview'&&<>
   <p>目标与方案：<strong>{typeof f.profile==='string'?`${f.profile} · v${val(f.version)}`:'基准方案'}</strong>
    {typeof f.scopeNodes==='number'?` · 共 ${f.scopeNodes} 节点`:''}
    {typeof f.devices==='number'&&f.devices>0?` ${f.devices} 卡`:''}</p>
   {steps.length>0&&<ol className="cluskit-bench-steps">{steps.map(s=><li key={s.number}>
    <span>{s.number}. {s.name}{s.targets.length?`（${s.targets.join('、')}）`:''}</span>
    {s.mandatory&&<Tag label="必测" tone="gray"/>}
    {s.supported===false&&<Tag label="未接入" tone="amber"/>}
   </li>)}</ol>}
   <p className="cluskit-card-risk-note">影响说明：压测期间独占目标节点全部计算与显存资源，若节点有在途作业会被中断。不会修改系统配置或固件；随时可在右侧栏取消。</p>
   <OpsDisclosure title="展开详细参数与审计">
    <PlanSteps steps={f.steps} checkSupport/>
    {typeof f.digest==='string'&&<Facts entries={[['预演校验值',f.digest]]}/>}
   </OpsDisclosure>
   {state==='open'&&view.actions.includes('publish_benchmark_provider')&&typeof provider.previewDigest==='string'&&<div className="cluskit-card-risk-box">
    <p>当前基准执行端尚未审核（{val(provider.providerId)} · {val(provider.toolName)}）。单步确认发布能力绑定后即可直接启动压测。</p>
   </div>}
   {state==='open'&&!view.actions.includes('publish_benchmark_provider')&&<div className="cluskit-card-risk-box">
    <Checkbox label="我已确认目标节点当前空闲，同意占用算力并立即启动压测" checked={riskChecked} disabled={busy||!allow} onChange={setRiskChecked}/>
   </div>}
   {typeof f.reason==='string'&&<p>{f.reason}</p>}
  </>}

  {(action==='cluskit.pod.delivery_gate'||action==='cluskit.delivery.gate')&&<>
   <Facts entries={[
    ['交付对象',<span>{val(f.name)} {typeof f.assetState==='string'&&<AssetTag state={val(f.assetState)}/>}</span>],
    ['独立健康复检',val(f.nhc,'已有独立复检记录')],
    ['服务状态',val(f.serviceAdmission,'实际服务状态：未知')],
   ]}/>
   <Denom title="基线与配置覆盖" row={obj(f.required)}/>
   <Denom title="CPU + DCU 压测覆盖" row={obj(f.planned)}/>
   {state==='open'&&f.servingAvailable===true&&view.actions.includes('activate_in_service')?<Checkbox label={'同时发起上线计划（'+val(f.profileName)+'），签收后核对远端上线验证'} checked={online} disabled={busy||!allow} onChange={setOnline}/>:
    <p className="cluskit-card-note">签收后归档报告并转入在役监控；未接上线 MCP 时仅签收资产交付（实际服务状态：未知）。</p>}
   {typeof f.receiptNote==='string'&&<p role="status">{f.receiptNote}</p>}
   {list(f.blockers).map((reason,index)=><p key={index} role="status">{reason}</p>)}
  </>}

  {action==='cluskit.workspace.publish'&&<>
   <p>目标路径：<strong>{val(f.path)}</strong>（{f.oldSha256?'更新文件':'新建文件'}{fileSize?` · ${fileSize}`:''}）</p>
   {diffStr&&<pre className="cluskit-publish-snippet" aria-label="改动摘要">{diffStr.split('\n').slice(0,5).join('\n')}</pre>}
   <OpsDisclosure title="展开完整改动预览与文件校验指纹">
    <Facts entries={[['目标文件',val(f.path)],['原 SHA-256',val(f.oldSha256,'新文件')],['新 SHA-256',val(f.digest)],['有效期至',fmtTime(f.expiresAt)]]}/>
    {diffStr&&<pre aria-label="文件改动预览">{diffStr}</pre>}
   </OpsDisclosure>
   <p className="cluskit-card-note">仅写入本地助手工作区，不修改集群设备</p>
  </>}

  {action==='cluskit.chart.metric_view'&&<>
   <p>{val(f.title)} · {taskStates[val(f.status)]??'待核对'}</p>
   {call&&sessionId&&taskId&&state!=='unavailable'&&state!=='expired'&&<Chart target={{sessionId,taskId,...(subject.operationId?{operationId:subject.operationId}:{})}} call={call}/>}
  </>}

  {action==='cluskit.task.proposal'&&<>
   <div className="cluskit-card-scroll-body">
    <OpsMarkdown text={typeof f.summary==='string'&&f.summary?f.summary:view.brief}/>
   </div>
   {Array.isArray(f.items)&&f.items.length>0&&<ul className="cluskit-card-items">{arr(f.items).map((item,i)=><li key={i}>{val(item.label,val(item.title,'条目 '+(i+1)))}{typeof item.detail==='string'&&item.detail?` · ${item.detail}`:''}</li>)}</ul>}
   {typeof f.reason==='string'&&f.reason&&<p className="cluskit-card-note">{f.reason}</p>}
  </>}

  {action==='cluskit.artifact.stage'&&<StageArtifactCard
   stageId={val(f.stageId,'stage')}
   sourcePath={val(f.sourcePath,'')}
   sizeBytes={typeof f.sizeBytes==='number'?f.sizeBytes:0}
   sha256={val(f.sha256,'')}
   connectionName={val(f.connectionName,'')}
   remotePath={val(f.remotePath,'')}
   stagingDir={val(f.stagingDir,'/var/tmp/cluskit-staging')}
   state={(typeof f.stageState==='string'?f.stageState:'pending_confirm') as StageCardState}
   onConfirm={()=>void submit('confirm_stage')}
   onCancel={()=>void submit('cancel')}
   onRetryWithDir={dir=>void submit('confirm_stage',{stagingDir:dir})}
  />}

  {action==='cluskit.auth.credential'&&<RuntimeAuthCardWrapper view={view} call={call} onCancel={()=>void submit('cancel')} onRefresh={onRefresh}/>}

  {action==='cluskit.mcp.tool_review'&&<p>{val(f.name)} · {arr(f.tools).length} 个工具</p>}
  {action==='cluskit.discovery.review'&&state==='settled'&&f.receipt&&<DiscoveryResult view={view}/>}

  {state==='expired'?<p role="status">原依据已变化，这张卡片已失效。</p>:
   uncertain?<p role="status">{notice}<Button type="button" variant="outline" size="sm" onClick={()=>onRefresh?.()}>核对原回执</Button></p>:
   notice?<p role="status">{notice}</p>:
   phase?<p role="status">{nativeCardPhaseFeedback(phase)}</p>:null}
 </>
 const renderFooter=(inModal:boolean)=>{
  const closeIfModal=()=>{if(inModal)setFullscreen(false)}
  return <footer aria-busy={busy}>
   {inModal&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>setFullscreen(false)}>关闭</Button>}
   {action==='cluskit.action.review'&&<>
    {!inModal&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>fail(!open())}>查看详情</Button>}
    {allow&&view.actions.includes('reject_action')&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('reject_action')}}>拒绝</Button>}
    {allow&&view.actions.includes('confirm_action')&&<Button type="button" variant="primary" size="sm" disabled={busy||(f.destructive===true&&!riskChecked)} onClick={()=>{closeIfModal();void submit('confirm_action',f.destructive===true?{riskAcknowledged:true}:undefined)}}>确认并启动这组动作</Button>}
   </>}

   {action==='cluskit.benchmark.preview'&&<>
    {allow&&view.actions.includes('publish_benchmark_provider')&&typeof provider.previewDigest==='string'?<>
     {!inModal&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>fail(!open())}>查看详情</Button>}
     <Button type="button" variant="primary" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('publish_benchmark_provider',{previewDigest:String(provider.previewDigest)})}}>确认并发布基准执行端</Button>
    </>:<>
     <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();if(allow&&view.actions.includes('request_revise'))void submit('request_revise').then(ok=>{if(ok&&sessionId&&taskId)openDock(sessionId,taskId,'cluskit-bench-revise')});else if(sessionId&&taskId)openDock(sessionId,taskId,'cluskit-bench-revise');else fail(!open())}}>调整测项 ›</Button>
     {allow&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();if(view.actions.includes('reject_benchmark_work'))void submit('reject_benchmark_work');else fail(!open())}}>取消</Button>}
     {allow&&<Button type="button" variant="primary" size="sm" disabled={busy||!riskChecked} onClick={()=>{closeIfModal();void submitBenchmark()}}>确认并启动压测</Button>}
     {!inModal&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>fail(!open())}>查看详情</Button>}
    </>}
   </>}

   {(action==='cluskit.pod.delivery_gate'||action==='cluskit.delivery.gate')&&<>
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();if(sessionId&&taskId)openDock(sessionId,taskId,'cluskit-matter-detail');else fail(!open())}}>查看交付报告 ›</Button>
    {allow&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();fail(!open())}}>驳回并补充</Button>}
    {allow&&(view.actions.includes('accept_only')||view.actions.includes('activate_in_service'))&&<Button type="button" variant="primary" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit(online&&f.servingAvailable===true&&view.actions.includes('activate_in_service')?'activate_in_service':'accept_only')}}>{online&&f.servingAvailable===true?'签署交付并上线':'签署交付验收'}</Button>}
   </>}

   {action==='cluskit.workspace.publish'&&<>
    {allow&&view.actions.includes('reject')&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('reject')}}>拒绝写入</Button>}
    {allow&&view.actions.includes('confirm_publish')&&<Button type="button" variant="primary" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('confirm_publish')}}>确认保存报告</Button>}
    {!allow&&!inModal&&<Button type="button" variant="outline" size="sm" onClick={()=>fail(!open())}>查看详情</Button>}
   </>}

   {action==='cluskit.chart.metric_view'&&<>
    {allow&&view.actions.includes('refresh_snapshot')&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>void submit('refresh_snapshot')}>刷新快照</Button>}
    <Button type="button" variant="primary" size="sm" disabled={busy} onClick={()=>{closeIfModal();if(sessionId&&taskId)openDock(sessionId,taskId,'cluskit-perf-chart');else fail(!open())}}>查看完整性能曲线 ›</Button>
   </>}

   {action==='cluskit.task.proposal'&&<>
    {!inModal&&<Button type="button" variant="outline" size="sm" onClick={()=>fail(!open())}>查看详情</Button>}
    {allow&&view.actions.includes('cancel')&&<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('cancel')}}>暂不采纳</Button>}
    {allow&&view.actions.includes('confirm_proposal')&&<Button type="button" variant="primary" size="sm" disabled={busy} onClick={()=>{closeIfModal();void submit('confirm_proposal')}}>确认创建联动流程</Button>}
   </>}

   {!inModal&&!['cluskit.action.review','cluskit.benchmark.preview','cluskit.pod.delivery_gate','cluskit.delivery.gate','cluskit.workspace.publish','cluskit.chart.metric_view','cluskit.task.proposal'].includes(action)&&
    <Button type="button" variant="outline" size="sm" onClick={()=>fail(!open())}>查看详情</Button>}
  </footer>
 }
 return <div className="cluskit-business-card" data-testid="cluskit-business-card" data-card-action={action} data-cluskit-session-ui>
  <header>
   <h3>{view.title}</h3>
   <span style={{display:'inline-flex',alignItems:'center',gap:6,flex:'0 0 auto'}}>
    {['cluskit.discovery.review','cluskit.action.review','cluskit.benchmark.preview','cluskit.pod.delivery_gate','cluskit.delivery.gate','cluskit.workspace.publish','cluskit.mcp.tool_review','cluskit.task.proposal'].includes(action)&&
     <Button type="button" variant="ghost" size="sm" title="全屏浮窗查看与操作" onClick={()=>setFullscreen(true)}>
      <IconFullscreenOutlineRegular size={12} aria-hidden/> 全屏浮窗
     </Button>}
    <Tag label={badgeLabel} tone={badgeTone}/>
   </span>
  </header>
  {bodyContent}
  {renderFooter(false)}
  {failed&&<p role="status">右栏暂不可用，请返回原卡片重试。未执行操作。</p>}
  <Modal open={fullscreen} title={view.title} closeLabel="关闭" className="cluskit-business-modal cluskit-wide-modal" contentClassName="cluskit-business-modal-content" onClose={()=>setFullscreen(false)}>
   <div className="cluskit-business-card" data-card-action={action}>
    {bodyContent}
    {renderFooter(true)}
   </div>
  </Modal>
 </div>
}

function BusinessBody({wire,sessionId,decision,open,watch,call}:{wire:Body['proposal'];sessionId:SessionId;decision:Body['decision'];open:CardNavigation;watch:Set<CardUpdate>;call:Call}){
 const [view,set]=useState<CardView|null|undefined>(undefined),[rev,refresh]=useState(0)
 useEffect(()=>{
  const update:CardUpdate=source=>{if(source.sessionId===sessionId&&source.cardId===wire.cardId&&source.action===wire.action)refresh(n=>n+1)}
  watch.add(update)
  const stopSync=subscribeUiInvalidation(()=>refresh(n=>n+1),{sessionId,domains:['all','discovery','configuration','benchmark','delivery','incident','general']})
  return ()=>{watch.delete(update);stopSync()}
 },[watch,wire.cardId,wire.action,sessionId])
 useEffect(()=>{const c=new AbortController()
  void call<CardView|null>('cardView',{sessionId,cardId:wire.cardId},c.signal).then(v=>{if(!c.signal.aborted)set(v?.action===wire.action?v:null)},()=>{if(!c.signal.aborted)set(null)})
  return ()=>c.abort()
 },[wire.cardId,wire.action,sessionId,decision,rev,call])
 if(view===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!view)return <div className="cluskit-card-untrusted" role="status">这条卡片无法核验，未提供可执行操作。</div>
 const phase=decision?.cardId===wire.cardId&&decision.action===view.action?decision.phase:undefined
 return <BusinessSummary view={view} phase={phase} open={()=>open({sessionId,cardId:wire.cardId,action:view.action})} call={call} sessionId={sessionId} cardId={wire.cardId} onRefresh={()=>refresh(n=>n+1)}/>
}

function DiscoverySurface({source,gate,open,watch,phase,call}:{
 source:CardRef;gate:CardReviewGate;open:CardNavigation;watch:Set<CardUpdate>;phase?:string|undefined;call?:Call
}){
 const {sessionId,cardId,action}=source
 const [review,set]=useState<CardReview|null>(),[rev,reload]=useState(0),[notice,feedback]=useState('')
 const [pending,wait]=useState(false),locked=useRef(false)
 const [selected,choose]=useState<string[]>([])
 const [fullscreen,setFullscreen]=useState(false)
 useLayoutEffect(()=>{
  const update:CardUpdate=r=>{if(r.cardId===cardId&&r.sessionId===sessionId&&r.action===action)reload(n=>n+1)}
  watch.add(update)
  const stopSync=subscribeUiInvalidation(()=>reload(n=>n+1),{sessionId,domains:['discovery','configuration','all']})
  return ()=>{watch.delete(update);stopSync()}
 },[watch,sessionId,cardId,action])
 useLayoutEffect(()=>{
  const controller=new AbortController()
  const intent=gate.open({sessionId,cardId,action})
  void gate.read(intent,controller.signal).then(next=>{
   if(controller.signal.aborted)return
   set(next)
   choose([])
  })
  return ()=>{controller.abort();gate.clear()}
 },[gate,sessionId,cardId,action,phase,rev])
 if(review===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!review)return <p role="status">这条卡片无法核验，未提供可执行操作。<Button type="button" variant="outline" size="sm" onClick={()=>reload(n=>n+1)}>重新核对</Button></p>
 const {view,uncertain}=review,rows=arr(view.facts.candidates)
 const ready=view.state==='open'&&!uncertain&&!!view.subject.batchId&&
  rows.length>0&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every(r=>
   typeof r.id==='string'&&r.id&&typeof r.label==='string'&&r.label&&typeof r.state==='string'&&Object.hasOwn(candidates,r.state))
 const force=rows.some(r=>r.forceEligible===true&&selected.includes(val(r.id)))
 const can=(verb:string)=>ready&&!locked.current&&view.actions.includes(verb)&&selected.length>0&&
  selected.every(id=>rows.some(row=>row.id===id&&(row.state==='ready'||(verb==='admit_selected'&&row.forceEligible===true)||(verb==='defer'&&row.state!=='admitted'))))
 const submit=async(verb:string)=>{
  if(!can(verb))return
  locked.current=true;wait(true)
  try{
   const result=await review.act(verb,{candidateIds:selected,...force&&verb==='admit_selected'?{force:true,reason:'人工确认纳管'}:{}})
   if(result?.status!=='refused'&&result?.status!=='unconfirmed')notifyDockRefresh(sessionId,view.subject.taskId)
   if(result.status==='refused'){
    const code=typeof (result as {reason?:unknown}).reason==='string'?(result as {reason:string}).reason:'unavailable'
    if(/^(?:unavailable|preview_digest_mismatch|discovery_preview_stale|revision_conflict|card_owner_required|quarantine_active)$/u.test(code))feedback('依据或授权已变化，请重新复核。')
    else if(code==='discovery_no_candidates')feedback('当前批次没有可处理的候选设备，请刷新查看最新状态。')
    else feedback(`操作执行失败（${code}），请查看服务端日志或重试。`)
   }else feedback('')
  }catch{feedback('未收到明确回执，请先核对原卡片。')}
  finally{locked.current=false;wait(false);set(undefined);reload(n=>n+1)}
 }
 const openReview=view.state==='open'&&view.actions.length>0
 const receiptObj=obj(view.facts.receipt)
 return <div className="cluskit-business-card cluskit-discovery-surface" data-cluskit-session-ui>
  <header>
   <h3>{view.title}</h3>
   <span style={{display:'inline-flex',alignItems:'center',gap:6,flex:'0 0 auto'}}>
    <Button type="button" variant="ghost" size="sm" title="全屏浮窗查看与操作" onClick={()=>setFullscreen(true)}>
     <IconFullscreenOutlineRegular size={12} aria-hidden/> 全屏浮窗
    </Button>
    <Tag label={openReview?'待选择':cardState(view)} tone={openReview?'blue':view.state==='settled'?'green':'amber'}/>
   </span>
  </header>
  <DiscoveryTierTable rows={rows} openReview={openReview} ready={ready} pending={pending} selected={selected} onSelect={choose}
   onInspect={()=>{if(!openLedger(sessionId))open(source)}} deferReceipt={receiptObj.defer===true} receiptMode={Boolean(view.facts.receipt)}/>
  {openReview&&<p className="cluskit-discovery-hint">按「主板 SN → 主板 UUID → 首物理以太网永久 MAC」三梯队逐级判定唯一标识；满足任一梯队即可直接纳管进入「待调试」。</p>}
  <DiscoveryReceiptSummary view={view} sessionId={sessionId} call={call} onOffered={()=>reload(n=>n+1)}
   onViewDetail={view.state==='settled'?()=>{if(!open(source))feedback('暂时无法查看详情。')}:undefined}/>
  {view.state==='expired'?<p role="status">原依据已变化，这张卡片已失效。请重新复核。</p>:
   uncertain?<p role="status">未收到明确回执，不会重新发送。<Button type="button" variant="outline" size="sm" onClick={()=>reload(n=>n+1)}>核对原回执</Button></p>:
   notice?<p role="status">{notice}</p>:null}
  {view.state!=='settled'&&<footer aria-busy={pending}>
   {openReview&&<span>已选 {selected.length} 台</span>}
   <span data-testid="cluskit-business-card"><Button size="sm" type="button" variant="outline" disabled={pending} onClick={()=>{if(!open(source))feedback('暂时无法查看详情。')}}>查看详情</Button></span>
   {openReview&&['defer','admit_selected'].filter(v=>view.actions.includes(v)).map(v=>
    <Button key={v} type="button" variant={v==='defer'?'outline':'primary'} disabled={pending||!can(v)} onClick={()=>void submit(v)}>{verbs[v]}</Button>)}
  </footer>}
  <Modal open={fullscreen} title={view.title} closeLabel="关闭" className="cluskit-business-modal cluskit-wide-modal" contentClassName="cluskit-business-modal-content" onClose={()=>setFullscreen(false)}>
   <div className="cluskit-discovery-surface">
    <DiscoveryTierTable rows={rows} openReview={openReview} ready={ready} pending={pending} selected={selected} onSelect={choose}
     onInspect={()=>{setFullscreen(false);if(!openLedger(sessionId))open(source)}} deferReceipt={receiptObj.defer===true} receiptMode={Boolean(view.facts.receipt)}/>
    {openReview&&<p className="cluskit-discovery-hint">按「主板 SN → 主板 UUID → 首物理以太网永久 MAC」三梯队逐级判定唯一标识；满足任一梯队即可直接纳管进入「待调试」。</p>}
    <footer aria-busy={pending}>
     {openReview&&<span>已选 {selected.length} 台</span>}
     <Button type="button" variant="outline" onClick={()=>setFullscreen(false)}>关闭</Button>
     {openReview&&['defer','admit_selected'].filter(v=>view.actions.includes(v)).map(v=>
      <Button key={v} type="button" variant={v==='defer'?'outline':'primary'} disabled={pending||!can(v)} onClick={()=>{setFullscreen(false);void submit(v)}}>{verbs[v]}</Button>)}
    </footer>
   </div>
  </Modal>
 </div>
}

export function ReviewBody({source,review:current,refresh,call}:CardReviewProps&{call:Call}){
 const {view,act}=current,{sessionId}=source
 const [online,setOnline]=useState(false)
 const [inFlight,wait]=useState(false),[reviewDigest,review]=useState<string>(),[checked,choose]=useState<string[]>([]),[riskChecked,setRiskChecked]=useState(false)
 const mounted=useRef(false),locked=useRef(false)
 useLayoutEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
 const run=async(verb:string,payload?:ActionCardFields)=>{
  if(locked.current||!view.actions.includes(verb))return
  const needsRisk=view.facts.destructive===true&&riskVerbs.has(verb)
  if(needsRisk&&!riskChecked){refresh('请先在卡片内勾选风险确认，再一次点击启动。');return}
  locked.current=true;wait(true)
  let notice='操作未确认，请先核对原回执。'
  try{
   const ack=await act(verb,needsRisk?{...payload,riskAcknowledged:true}:payload)
   if(!mounted.current)return
   if(ack.status==='refused')notice='当前状态或授权已变化，请核对原卡片。'
   else if(ack.status==='unconfirmed')notice='没有收到确认。请先核对已有记录，不要重复派发。'
   else if(verb==='publish_benchmark_provider'&&ack.status==='settled'&&ack.decision.phase==='refreshed')notice='基准能力已发布。尚未批准或启动任何作业。'
   else if(verb==='request_revise'&&ack.status==='settled'&&ack.decision.phase==='revising'&&view.subject.taskId)
    notice=openDock(sessionId,view.subject.taskId,'cluskit-bench-revise')?'请在基准修订中核对方案。':'修订页暂不可用。'
   else notice=ack.status==='settled'?nativeCardPhaseFeedback(ack.decision.phase):'已收到回执。'
   if(ack.status!=='refused'&&ack.status!=='unconfirmed')notifyDockRefresh(sessionId,view.subject.taskId)
  }catch{/* Do not replay. The pane re-reads only the original card. */}
  finally{if(mounted.current)refresh(notice)}
 }
 const {action,facts:f,state,subject}=view
 const rows=arr(f.candidates),tools=arr(f.tools),provider=obj(f.providerReview)
 const allow=state==='open'&&view.actions.length>0
 const chart=action==='cluskit.chart.metric_view',taskId=subject.taskId
 const force=rows.some(r=>r.forceEligible===true&&checked.includes(val(r.id)))
 return <div className="cluskit-business-card" data-testid="cluskit-card-review-body" data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={cardState(view)} tone={state==='open'?'blue':state==='settled'?'green':'amber'}/></header>
  <p>{view.brief}</p>
  {action==='cluskit.action.review'&&<>
   {(typeof f.nodeset==='string'||Array.isArray(f.waves))&&<OpsDisclosure title={`目标范围与滚动波次${typeof f.nodeset==='string'?' · '+f.nodeset:''}`}>
    <Facts entries={[
     ...(typeof f.nodeset==='string'?[['目标范围',<span className="mono">{f.nodeset}</span>] as [string,ReactNode]]:[]),
     ...(typeof f.maxUnavailable==='number'?[['最大不可用',<span className="mono">{f.maxUnavailable}</span>] as [string,ReactNode]]:[]),
    ]}/>
   </OpsDisclosure>}
   <PlanSteps steps={f.steps}/>
   {allow&&f.destructive===true&&<>
    <p role="status">这组动作包含破坏性操作：请勾选风险确认，再一次点击启动。</p>
    <Checkbox label="我已核对目标与影响，确认执行以上破坏性动作" checked={riskChecked} disabled={inFlight} onChange={on=>setRiskChecked(on)}/>
   </>}
  </>}
  {action==='cluskit.discovery.review'&&<>
   <DiscoveryTierTable rows={rows} openReview={allow} ready={!inFlight&&!current.uncertain} pending={inFlight} selected={checked} onSelect={choose}
    onInspect={()=>openLedger(sessionId)} deferReceipt={obj(f.receipt).defer===true} receiptMode={Boolean(f.receipt)}/>
   <DiscoveryReceiptSummary view={view} sessionId={sessionId} call={call}/>
  </>}
  {action==='cluskit.benchmark.preview'&&<>
   <div style={{display:'flex',flexWrap:'wrap',gap:6,marginBottom:8}}>
    <Tag label={typeof f.profile==='string'?'按已发布基准判定':'无基线即席运行（支持 -c 多测项）'} tone={typeof f.profile==='string'?'blue':'amber'}/>
    <Tag label={f.routingTier==='L2'?'L2 Skill 指南':f.routingTier==='L3'?'L3 AI 方案确认':'L1 MCP 原生'} tone="gray"/>
   </div>
   <Facts entries={[
    ['已发布方案',typeof f.profile==='string'?f.profile+' · v'+String(f.version):'无基线标准 · 仅实测'],['目标范围节点',val(f.scopeNodes,'—')],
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
      <Facts entries={[[ '动作','benchmark.execute'],['工具',val(provider.toolName)],['风险','破坏性动作，每次执行须同卡勾选风险确认。']]}/>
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
    {allow&&f.domainReady===true&&f.destructive===true&&<>
     <p role="status">本次预演包含破坏性动作：请勾选风险确认，再一次点击启动。</p>
     <Checkbox label="我已核对目标与影响，确认执行以上破坏性基准动作" checked={riskChecked} disabled={inFlight} onChange={on=>setRiskChecked(on)}/>
     {arr(f.actionSteps).some(step=>step.action==='benchmark.execute'&&step.risk==='destructive')&&
      <p role="status">助手未核对节点上的其他作业。请逐台确认空闲后再启动；更换节点需重新预演。</p>}
    </>}
   </>:arr(f.steps).map((step,index)=><p key={index}>{val(step.name)}{typeof step.targets==='number'?' · '+step.targets+' 个目标':''}</p>)}
   {typeof f.reason==='string'&&<p>{f.reason}</p>}
   {typeof f.digest==='string'&&<OpsDisclosure title="预演依据"><Facts entries={[["预演校验值",f.digest]]}/></OpsDisclosure>}
  </>}
  {(action==='cluskit.pod.delivery_gate'||action==='cluskit.delivery.gate')&&<><Facts entries={[
   ['交付对象',val(f.name)],...(action==='cluskit.delivery.gate'?[['交付范围',val(f.scope)] as [string,ReactNode]]:[['资产状态',<AssetTag state={val(f.assetState)}/>] as [string,ReactNode],['独立健康复检',val(f.nhc)] as [string,ReactNode]]),['服务状态',val(f.serviceAdmission)],
  ]}/><Denom title="受理基线" row={obj(f.required)}/><Denom title="修订计划" row={obj(f.planned)}/>
   {f.servingAvailable===true&&view.actions.includes('activate_in_service')&&<Checkbox label={'同时发起上线计划（'+val(f.profileName)+'），需在任务详情批准并核对回执'} checked={online} disabled={inFlight} onChange={setOnline}/>}
   {typeof f.receiptNote==='string'&&<p role="status">{f.receiptNote}</p>}
   {list(f.blockers).map((reason,index)=><p key={index} role="status">{reason}</p>)}
  </>}
  {action==='cluskit.mcp.tool_review'&&<><strong>{val(f.name)}</strong><ul className="cluskit-card-items">{tools.map(t=><li key={val(t.name)}>
   <strong>{val(t.name)}</strong> <small>{!t.allowed?'待复核':t.risk==='destructive'?'破坏性 · 同卡确认':t.risk==='write'?'写入 · 按权限确认':'只读'} · {t.authorized?'已授权':'未授权'}</small>
   {allow&&t.allowed&&view.actions.includes('save_authorized_tools')&&<Button type="button" variant="outline" size="sm" disabled={inFlight} onClick={()=>void run('save_authorized_tools',{toolName:val(t.name),digest:val(t.digest),authorized:!t.authorized})}>{t.authorized?'撤销授权':'授权此工具'}</Button>}
  </li>)}</ul></>}
  {action==='cluskit.task.proposal'&&<>
   <OpsMarkdown text={typeof f.summary==='string'&&f.summary?f.summary:view.brief}/>
   {typeof f.reason==='string'&&f.reason&&<p className="cluskit-card-note">{f.reason}</p>}
  </>}
  {action==='cluskit.workspace.publish'&&<><Facts entries={[['目标文件',val(f.path)],['原 SHA-256',val(f.oldSha256,'新文件')],['新 SHA-256',val(f.digest)],['有效期至',typeof f.expiresAt==='number'?new Date(f.expiresAt).toLocaleString():'未知']]}/>
   {f.diff!=null&&<pre aria-label="文件改动预览">{diffText(f.diff)}</pre>}</>}
  {action==='cluskit.chart.metric_view'&&<><p>{val(f.title)} · {taskStates[val(f.status)]??'待核对'}</p>{taskId&&state!=='unavailable'&&state!=='expired'&&<Chart target={{sessionId,taskId,...subject.operationId?{operationId:subject.operationId}:{}}} call={call}/>}</>}
  <OpsDisclosure title="关联记录"><Facts entries={Object.entries(subject).map(([k,v])=>[({taskId:'任务',batchId:'发现批次',assetRef:'资产',podRef:'POD',connectionId:'连接',publicationId:'发布回执',operationId:'作业'} as Record<string,string>)[k]??'关联记录',v])}/></OpsDisclosure>
  {state==='expired'&&<p role="status">原依据已变化，这张卡片已失效。请重新预演或复核。</p>}
  <footer aria-busy={inFlight}>
   {taskId&&<Button type="button" variant="outline" size="sm" disabled={inFlight} onClick={()=>openDock(sessionId,taskId,chart?'cluskit-perf-chart':'cluskit-matter-detail')}>{chart?'全部性能图表':'查看任务'}</Button>}
   {allow&&view.actions.filter(v=>Object.hasOwn(verbs,v)&&v!=='save_authorized_tools'&&(v!=='accept_only'||!online||!view.actions.includes('activate_in_service'))&&(v!=='activate_in_service'||online&&f.servingAvailable===true)).map(v=><Button key={v} type="button" variant={primaryVerbs.has(v)?'primary':'outline'} size="sm" disabled={inFlight||(riskVerbs.has(v)&&f.destructive===true&&!riskChecked)||(['admit_selected','defer'].includes(v)&&(!checked.length||(v==='admit_selected'&&rows.some(r=>checked.includes(val(r.id))&&r.state!=='ready'&&r.forceEligible!==true))))} onClick={()=>void run(v,['admit_selected','defer'].includes(v)?{candidateIds:checked,...(v==='admit_selected'&&force?{force:true,reason:'人工确认纳管'}:{})}:undefined)}>{v==='accept_only'&&typeof f.buttonLabel==='string'?f.buttonLabel:verbs[v]}</Button>)}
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
   if(key==='conversation.chat.assistant-actions'||key==='cluskit.conversation.chat.assistant-actions'){
    const owner=args[0] as {messageId?:string}|undefined
    const cardExcerpt=cleanText.trim().slice(0,120)||'交互卡片消息'
    return owner?.messageId?<>
     <QuoteActionButton messageId={owner.messageId} excerpt={cardExcerpt}/>
     <LocalRsiActions messageId={owner.messageId} text={cleanText}/>
    </>:null
   }
   return typed.renderSlot?.(key,...args)??null
  }
  return <View {...props} node={nextNode} useAccess={wrappedUseAccess} renderSlot={wrappedRenderSlot}/>
 }
}

export function installBusinessCards(ctx:Context,store:AssistantStore,call:Call,assistant?:AssistantPanel){
 const registry=ctx.get('actionCards') as unknown as ActionCardRegistry
 const watch=new Set<CardUpdate>(),locks=new CardReviewLocks()
 const open:CardNavigation=ctx.get('sidebarRight')&&ctx.get('sidebarRightTabs')?
  installCardReviewPane(ctx,store,call,props=><ReviewBody {...props} call={call} refresh={message=>{
   for(const listener of watch)listener(props.source)
   props.refresh(message)
  }}/>,assistant,{locks}):()=>false
 for(const action of Object.keys(labels)){
  ctx.effect(()=>registry.register({action,locale:'actionCards',Body:function CluskitAction(p:Body){
   const snap=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
   const [gate]=useState(()=>new CardReviewGate(store.snapshot,(assistant?.mounted??ctx.sidebarRight.mounted).getSnapshot,call,locks))
   if(!assistantOnly(snap)||snap.current!==p.sessionId||p.proposal.action!==action)return null
   const key=JSON.stringify([p.sessionId,p.proposal.cardId,action,snap.data?.assistantId,snap.data?.bindingRevision,
    snap.data?.recovery.generation,snap.data?.recovery.quarantined,snap.phase])
   return <div className="cluskit-a2ui-card" data-cluskit-surface={p.proposal.cardId} key={key}>
    {action==='cluskit.discovery.review'?
     <DiscoverySurface gate={gate} source={{sessionId:p.sessionId,cardId:p.proposal.cardId,action}}
      phase={p.decision?.phase} open={open} watch={watch} call={call}/>:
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