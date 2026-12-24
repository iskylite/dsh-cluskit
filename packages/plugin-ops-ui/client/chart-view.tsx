import {useContext,useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {Button,IconCloseOutlineRegular,IconFullscreenOutlineRegular,Modal,SegmentedTabs,Tooltip} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {makeChartTiles,trendPlots,type TrendChartData,type BenchmarkChartSnapshot,type ChartTile} from './chart-data.ts'
import {AssistantChartView,ChartMenuPortal,alignedRows,measured,type ChartBaseline} from './chart-plot.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {convertUnit,type Plot} from './chart-model.ts'

/** A portal with a changing destination remounts its children. Keep one
 * destination for the life of the chart and move only that DOM container. */
function placeChart(slot:HTMLElement,chart:HTMLElement){
 if(typeof slot.moveBefore==='function'&&slot.isConnected&&chart.isConnected)slot.moveBefore(chart,null)
 else slot.append(chart)
}

function ChartViewport({children,expandable}:{children:ReactNode;expandable:boolean}){
 const inline=useRef<HTMLDivElement>(null),fullscreen=useRef<HTMLDivElement>(null)
 const trigger=useRef<HTMLButtonElement>(null)
 const [chart,setChart]=useState<HTMLDivElement|null>(null)
 const [expanded,setExpanded]=useState(false)
 useLayoutEffect(()=>{
  const slot=inline.current!,node=slot.ownerDocument.createElement('div')
  slot.append(node)
  setChart(node)
  return ()=>node.remove()
 },[])
 useLayoutEffect(()=>{
  const slot=inline.current,layer=fullscreen.current
  if(!expanded||!chart||!slot||!layer)return
  // Hold the sidebar's scroll extent. A table which fits the larger viewport
  // loses its horizontal offset when its overflow disappears; restore it only
  // if the user returns to the same live table.
  const scrolls=Array.from(chart.querySelectorAll<HTMLElement>('.cluskit-chart-scroll'),node=>({node,left:node.scrollLeft,top:node.scrollTop}))
  slot.style.blockSize=slot.getBoundingClientRect().height+'px'
  placeChart(layer,chart)
  return ()=>{
   placeChart(slot,chart)
   slot.style.removeProperty('block-size')
   for(const {node,left,top} of scrolls)if(chart.contains(node)){node.scrollLeft=left;node.scrollTop=top}
  }
 },[chart,expanded])
 function close(){
  // A state-preserving DOM move also carries focus. Hand it back before
  // React records the focused chart control for this closing commit.
  if(chart?.contains(chart.ownerDocument.activeElement))trigger.current?.focus({preventScroll:true})
  setExpanded(false)
 }
 return <>
  {(expandable||expanded)&&<div className="cluskit-chart-viewport-bar">
   <Tooltip label="全屏放大性能图表" side="left"><Button ref={trigger} variant="ghost" size="sm" aria-label="全屏放大性能图表"
    data-cluskit-overflow-managed=""
    aria-haspopup="dialog" aria-expanded={expanded} onClick={e=>{e.currentTarget.focus({preventScroll:true});setExpanded(true)}}>
    <IconFullscreenOutlineRegular size={15} aria-hidden="true"/>
   </Button></Tooltip>
  </div>}
  <div className="cluskit-chart-slot" ref={inline}/>
  <Modal headless open={expanded} title="全屏性能图表" className="cluskit-chart-viewport" onClose={close}>
   <div className="cluskit-chart-viewport-bar">
    <strong>性能图表</strong>
    <Tooltip label="退出全屏" side="left"><Button variant="ghost" size="sm" data-modal-autofocus aria-label="退出全屏" data-cluskit-overflow-managed="" onClick={close}>
     <IconCloseOutlineRegular size={15} aria-hidden="true"/>
    </Button></Tooltip>
   </div>
   <div className="cluskit-chart-slot" ref={fullscreen}/>
  </Modal>
  {chart&&createPortal(<ChartMenuPortal.Provider value={!expanded}>{children}</ChartMenuPortal.Provider>,chart)}
 </>
}

function asBaseline(value:unknown,fallbackUnit?:string):ChartBaseline|undefined{
 if(typeof value==='number'&&Number.isFinite(value)&&value>0)return {value,...(fallbackUnit?{unit:fallbackUnit}:{})}
 if(value&&typeof value==='object'&&!Array.isArray(value)){
  const raw=value as Record<string,unknown>
  const candidate=typeof raw.value==='number'?raw.value:typeof raw.threshold==='number'?raw.threshold:
   typeof raw.min==='number'?raw.min:typeof raw.y==='number'?raw.y:undefined
  if(candidate===undefined||!Number.isFinite(candidate)||candidate<=0)return undefined
  return {value:candidate,...(typeof raw.unit==='string'?{unit:raw.unit}:fallbackUnit?{unit:fallbackUnit}:{}),
   ...(typeof raw.label==='string'?{label:raw.label}:{})}
 }
 return undefined
}
/** Acceptance thresholds are optional evidence supplied by the snapshot/model;
 * a chart without one stays an observation and never invents a pass line. */
function resolveBaseline(snapshot:BenchmarkChartSnapshot,tile:ChartTile|undefined,explicit?:ChartBaseline):ChartBaseline|undefined{
 const model=tile?.model,unit=model?.unit
 if(explicit)return explicit
 const fromModel=model&&asBaseline((model as unknown as Record<string,unknown>).baseline
  ??(model as unknown as Record<string,unknown>).threshold??(model as unknown as Record<string,unknown>).acceptanceThreshold,unit)
 if(fromModel)return fromModel
 const raw=snapshot as unknown as Record<string,unknown>
 const candidates=[raw.baseline,raw.acceptanceBaseline,raw.acceptance_baseline,raw.threshold,
  raw.acceptanceThreshold,raw.acceptance_threshold,raw.thresholds,raw.acceptanceThresholds,raw.acceptance_thresholds,raw.baselines]
 const keys=[model&&model.kind!=='heatmap'?model.title:undefined,
  ...(model&&model.kind!=='heatmap'?model.series.map(s=>s.label):[])].filter((key):key is string=>Boolean(key))
 for(const candidate of candidates){
  if(candidate===undefined||candidate===null)continue
  const direct=asBaseline(candidate,unit)
  if(direct)return direct
  if(typeof candidate==='object'&&!Array.isArray(candidate)){
   const map=candidate as Record<string,unknown>
   for(const key of keys){const found=asBaseline(map[key],unit);if(found)return found}
  }
 }
 return undefined
}

function trimNumber(value:number){const text=value>=10?value.toFixed(1).replace(/\.0$/u,''):value.toFixed(2).replace(/\.?0+$/u,'');return text||'0'}
function formatSize(value:number){
 const abs=Math.abs(value)
 if(abs>=1024**4)return trimNumber(value/1024**4)+' TB'
 if(abs>=1024**3)return trimNumber(value/1024**3)+' GB'
 if(abs>=1024**2)return trimNumber(value/1024**2)+' MB'
 if(abs>=1024)return trimNumber(value/1024)+' KB'
 return trimNumber(value)+' B'
}
function pointLabel(model:Plot,row:{x:number;label:string}){
 if(model.xType==='category'||model.timeAxis)return row.label
 if(model.xUnit==='B')return formatSize(row.x)
 if(model.xUnit)return measured(row.x)+' '+model.xUnit
 return row.label
}
function findSeriesIndex(model:Plot,pattern:RegExp){
 return model.series.findIndex(s=>pattern.test(s.label))
}
function verdictFor(model:Plot,row:{values:(number|null)[]},baseline?:ChartBaseline){
 if(!baseline){
  if(model.xUnit==='B')return {text:'参考档',tone:'muted' as const}
  const rmaxIdx=findSeriesIndex(model,/Rmax|最终性能/iu)
  const rpeakIdx=findSeriesIndex(model,/Rpeak|参考峰值/iu)
  if(rmaxIdx>=0&&rpeakIdx>=0){
   const rmax=convertUnit(row.values[rmaxIdx]??null,model.series[rmaxIdx]!.unit??model.unit,model.unit)
   const rpeak=convertUnit(row.values[rpeakIdx]??null,model.series[rpeakIdx]!.unit??model.unit,model.unit)
   if(rmax!==null&&rpeak!==null&&rpeak>0)return {text:`${(rmax/rpeak*100).toFixed(1)}%`,tone:'muted' as const}
  }
  return {text:'实测值',tone:'muted' as const}
 }
 const threshold=convertUnit(baseline.value,baseline.unit??model.unit,model.unit)
 if(threshold===null||threshold<=0)return {text:'基线单位不匹配',tone:'muted' as const}
 const values=model.series.map((series,index)=>convertUnit(row.values[index]??null,series.unit??model.unit,model.unit))
 const bus=model.series.findIndex(series=>/busbw|总线带宽/iu.test(series.label))
 const compare=bus>=0&&values[bus]!==null&&values[bus]!==undefined?values[bus]!
  :values.filter((value):value is number=>value!==null).sort((a,b)=>b-a)[0]
 if(compare===undefined)return {text:'缺测',tone:'muted' as const}
 const delta=(compare/threshold-1)*100
 if(compare>=threshold)return {text:'达标（'+(delta>=0?'+':'')+delta.toFixed(1)+'%）',tone:'pass' as const}
 return {text:'未达标（'+delta.toFixed(1)+'%）',tone:'fail' as const}
}
function tileSeriesSignature(tile:ChartTile):string{
 const m=tile.model
 if(m.kind==='heatmap')return `heatmap:${m.title}:${m.unit}`
 return `plot:${m.title}:${m.unit}:${m.xLabel}:${m.xUnit??''}:${m.series.map(s=>`${s.label}(${s.unit??m.unit})`).join('|')}`
}
function nodeLabelFromDescription(desc:string):string{
 const parts=desc.split(' · ').map(x=>x.trim()).filter(Boolean)
 return parts[2]??parts[1]??desc
}
function KeyPointTable({tile,peers,baseline}:{tile:ChartTile;peers?:readonly ChartTile[];baseline?:ChartBaseline|undefined}){
 const model=tile.model
 if(model.kind==='heatmap')return <p className="cluskit-muted">当前指标为矩阵热力图，请在「曲线图」查看或导出完整矩阵 CSV。</p>
 const grouped=peers&&peers.length>1?peers:[tile]
 const multiNode=grouped.length>1
 const isByteSweep=model.xUnit==='B'
 const combinedRows=grouped.flatMap((t,tIdx)=>{
  const m=t.model
  if(m.kind==='heatmap')return []
  const nodeName=nodeLabelFromDescription(t.description)
  return alignedRows(m).map(r=>({
   ...r,
   key:`${tIdx}:${r.key}`,
   nodeName,
   sourceModel:m,
  }))
 })
 if(!combinedRows.length)return <p className="cluskit-muted" role="status">尚无可汇总的实测记录。</p>
 const baselineText=baseline?'验收基线 '+measured(baseline.value)+' '+(baseline.unit??model.unit):''
 const verdictHeader=baselineText
  ?`达标结论 · ${baselineText}`
  :isByteSweep?'达标结论'
  :(findSeriesIndex(model,/Rmax|最终性能/iu)>=0&&findSeriesIndex(model,/Rpeak|参考峰值/iu)>=0?'效率':'状态')
 const columns:OpsTableColumn<typeof combinedRows[number]>[]=[
  ...(multiNode?[{key:'node',header:'节点',mono:true,render:(row:typeof combinedRows[number])=>row.nodeName}]:[]),
  {key:'x',header:model.xLabel,mono:true,render:row=>pointLabel(row.sourceModel,row)},
  ...model.series.map((series,index):OpsTableColumn<typeof combinedRows[number]>=>({
   key:`s-${index}`,
   header:`${series.label}（${series.unit??model.unit}）`,
   mono:true,
   render:row=>measured(row.values[index]??null),
  })),
  {key:'verdict',header:verdictHeader,render:row=>{
   const verdict=verdictFor(row.sourceModel,row,baseline)
   return <span className={'cluskit-chart-verdict cluskit-chart-verdict--'+verdict.tone}>{verdict.text}</span>
  }},
 ]
 const captionTitle=isByteSweep?'关键档位测量明细与达标结论':'实测明细'
 return <OpsDataTable
  columns={columns}
  rows={combinedRows}
  getRowKey={row=>row.key}
  scrollClassName="cluskit-chart-scroll cluskit-chart-detail-table"
  caption={`${captionTitle}${baselineText?'（'+baselineText+'）':''}`}
  compact
  freezeFirstColumn="auto"
  pageSize={16}
  paginationAriaLabel="实测明细分页"
 />
}

/** The loader belongs to the owner-scoped Dock/Card. All controls below are local display only. */
export function BenchmarkChartView({snapshot,emptyText='尚无可显示的实测记录。',sessionId,onBack,baseline,inline}:{
 snapshot:BenchmarkChartSnapshot|null;emptyText?:string;sessionId?:string|undefined;onBack?:(()=>void)|undefined;baseline?:ChartBaseline|undefined;inline?:boolean|undefined}){
 const tiles=useMemo(()=>snapshot?makeChartTiles(snapshot):[],[snapshot])
 const [selected,select]=useState(''),tile=tiles.find(t=>t.id===selected)??tiles[0]
 if(!snapshot)return <p className="cluskit-muted" role="status">{emptyText}</p>
 return <ChartViewport expandable={Boolean(tile||snapshot.residuals.length)}>
  <BenchmarkChartReport snapshot={snapshot} emptyText={emptyText} tiles={tiles} tile={tile} select={select}
   sessionId={sessionId} onBack={onBack} baseline={baseline} inline={inline}/>
 </ChartViewport>
}

function BenchmarkChartReport({snapshot,emptyText,tiles,tile,select,sessionId,onBack,baseline,inline}:{
 snapshot:BenchmarkChartSnapshot;emptyText:string;tiles:ReturnType<typeof makeChartTiles>;
 tile:ReturnType<typeof makeChartTiles>[number]|undefined;select:(value:string)=>void;
 sessionId?:string|undefined;onBack?:(()=>void)|undefined;baseline?:ChartBaseline|undefined;inline?:boolean|undefined;
}){
 const portal=useContext(ChartMenuPortal)
 const uid=useId(),panelId=uid+'-panel'
 const [view,setView]=useState<'chart'|'detail'>('chart')
 const resolved=resolveBaseline(snapshot,tile,baseline)
 const peers=useMemo(()=>{
  if(!tile)return []
  const sig=tileSeriesSignature(tile)
  return tiles.filter(t=>tileSeriesSignature(t)===sig)
 },[tiles,tile])
 const isByteSweep=Boolean(tile&&tile.model.kind!=='heatmap'&&tile.model.xUnit==='B')
 const detailHeading=isByteSweep?'关键档位测量明细':(peers.length>1?'全节点逐项实测明细':'实测明细')
 const detailNote=resolved
  ?'达标结论按验收基线 '+measured(resolved.value)+' '+(resolved.unit??tile?.model.unit??'')+' 比较；缺测不代表零，也不自动判定达标。'
  :isByteSweep?'尚未设置验收基线，当前档位仅作参考；未测和缺失数据不补成 0。'
  :'未设置验收基线，仅展示实测结果；未测和缺失数据不补成 0。'
 function back(){
  if(onBack)return onBack()
  if(!snapshot.taskId)return
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{
   kind:'cluskit-matter-detail',taskId:snapshot.taskId,...(sessionId?{sessionId}:{}),
  },cancelable:true}))
 }
 function openFullChart(){
  if(!snapshot.taskId)return
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{
   kind:'cluskit-perf-chart',taskId:snapshot.taskId,...(sessionId?{sessionId}:{}),
  },cancelable:true}))
 }
 return <section className="cluskit-chart-report" aria-label="性能图表" data-testid="cluskit-benchmark-chart">
  {snapshot.warnings.map(w=><p key={w} className="cluskit-muted">{w}</p>)}
  {!tile&&!snapshot.residuals.length&&<p className="cluskit-muted" role="status">{emptyText} 缺测不代表零。</p>}
  <div className="cluskit-chart-viewbar">
   <SegmentedTabs<'chart'|'detail'> size="sm" label="性能曲线视图" className="cluskit-chart-tabs"
    items={[
     {id:uid+'-chart',panelId,value:'chart',label:'曲线图'},
     {id:uid+'-detail',panelId,value:'detail',label:'明细表'},
    ]} value={view} onChange={setView}/>
   {view==='chart'&&tiles.length>1&&<DshSelect label="测量指标" value={tile?.id??''} onChange={select} portal={portal}
     options={tiles.map(t=>({value:t.id,label:t.model.title+' · '+t.description}))}/>}
   {snapshot.taskId&&(inline
    ?<Button variant="outline" size="sm" className="cluskit-chart-back" onClick={openFullChart}>查看完整曲线 ›</Button>
    :<Button variant="outline" size="sm" className="cluskit-chart-back" onClick={back}>返回任务详情</Button>)}
  </div>
  {tile&&<section key={tile.id} id={panelId} role="tabpanel" aria-labelledby={uid+'-'+(view==='chart'?'chart':'detail')} className="cluskit-chart-panel">
   <p className="cluskit-muted">{view==='detail'&&peers.length>1?`汇总 ${peers.length} 个节点的实测记录`:tile.description} · {tile.verified?'已校验原始证据':'观测记录（不作为验收通过依据）'}</p>
   {view==='chart'?<>
    <AssistantChartView model={tile.model} baseline={resolved} hideTableToggle/>
    <OpsDisclosure title={`查看证据来源（${tile.references.length} 条）`}><ul>{tile.references.map(ref=><li key={ref}><small className="mono">{ref}</small></li>)}</ul></OpsDisclosure>
   </>:<div className="cluskit-chart-detail">
    <dl className="cluskit-chart-detail-meta">
     <div><dt>指标</dt><dd>{tile.model.title}</dd></div>
     <div><dt>范围</dt><dd>{peers.length>1?peers.map(p=>nodeLabelFromDescription(p.description)).join('、'):tile.description}</dd></div>
     <div><dt>证据状态</dt><dd>{tile.verified?'已校验原始证据':'观测记录（不作为验收通过依据）'}</dd></div>
     <div><dt>验收基线</dt><dd>{resolved?measured(resolved.value)+' '+(resolved.unit??tile.model.unit):'未设置验收基线'}</dd></div>
    </dl>
    <section className="cluskit-chart-keypoints" aria-label={detailHeading}>
     <header className="cluskit-chart-keypoints-head">
      <h3>{detailHeading}</h3>
      {resolved&&<span className="cluskit-chart-baseline-label">验收基线 {measured(resolved.value)} {resolved.unit??tile.model.unit}</span>}
     </header>
     <KeyPointTable tile={tile} peers={peers} baseline={resolved}/>
     <p className="cluskit-chart-baseline-note">{detailNote}</p>
    </section>
    <OpsDisclosure title={`查看证据来源（${tile.references.length} 条）`}><ul>{tile.references.map(ref=><li key={ref}><small className="mono">{ref}</small></li>)}</ul></OpsDisclosure>
   </div>}
  </section>}
  {!!snapshot.residuals.length&&<section aria-label="残差与精化判定"><h3>残差与精化判定</h3>
   {snapshot.residuals.map(r=><OpsDisclosure key={r.id}
    title={r.targets.join('、')+(r.round===undefined?'':' · 第 '+r.round+' 轮')+' · '+measured(r.value)
    +(r.threshold===null?' · 阈值未知':' / 该轮冻结阈值 '+measured(r.threshold))+' · '+(r.verdict==='passed'?'通过':r.verdict==='failed'?'未通过':'判定未知')}>
    <p>原证据 <code>{r.evidenceRef}</code></p></OpsDisclosure>)}
  </section>}
 </section>
}

export function ClusterTrendCharts({data}:{data:TrendChartData}){
 const {health,faults}=useMemo(()=>trendPlots(data),[data])
 return <section aria-label="在役趋势和故障分布">
  <AssistantChartView model={health}/>
  <AssistantChartView model={faults}/>
  <p className="cluskit-muted">由已记录的资产状态与故障汇总。没有完整状态的时段留空；故障项为 0 表示该时段没有记录，不代表没有发生故障。</p>
 </section>
}
