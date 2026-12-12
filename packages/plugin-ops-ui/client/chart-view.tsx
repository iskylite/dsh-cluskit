import {useContext,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {Button,IconCloseOutlineRegular,IconFullscreenOutlineRegular,Modal,Tooltip} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {makeChartTiles,trendPlots,type TrendChartData,type BenchmarkChartSnapshot} from './chart-data.ts'
import {AssistantChartView,ChartMenuPortal,measured} from './chart-plot.tsx'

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
    aria-haspopup="dialog" aria-expanded={expanded} onClick={e=>{e.currentTarget.focus({preventScroll:true});setExpanded(true)}}>
    <IconFullscreenOutlineRegular size={15} aria-hidden="true"/>
   </Button></Tooltip>
  </div>}
  <div className="cluskit-chart-slot" ref={inline}/>
  <Modal headless open={expanded} title="全屏性能图表" className="cluskit-chart-viewport" onClose={close}>
   <div className="cluskit-chart-viewport-bar">
    <strong>性能图表</strong>
    <Tooltip label="退出全屏" side="left"><Button variant="ghost" size="sm" data-modal-autofocus aria-label="退出全屏" onClick={close}>
     <IconCloseOutlineRegular size={15} aria-hidden="true"/>
    </Button></Tooltip>
   </div>
   <div className="cluskit-chart-slot" ref={fullscreen}/>
  </Modal>
  {chart&&createPortal(<ChartMenuPortal.Provider value={!expanded}>{children}</ChartMenuPortal.Provider>,chart)}
 </>
}
/** The loader belongs to the owner-scoped Dock/Card. All controls below are local display only. */
export function BenchmarkChartView({snapshot,emptyText='尚无可显示的实测记录。'}:
 {snapshot:BenchmarkChartSnapshot|null;emptyText?:string}){
 const tiles=useMemo(()=>snapshot?makeChartTiles(snapshot):[],[snapshot])
 const [selected,select]=useState(''),tile=tiles.find(t=>t.id===selected)??tiles[0]
 if(!snapshot)return <p className="cluskit-muted" role="status">{emptyText}</p>
 return <ChartViewport expandable={Boolean(tile||snapshot.residuals.length)}>
  <BenchmarkChartReport snapshot={snapshot} emptyText={emptyText} tiles={tiles} tile={tile} select={select}/>
 </ChartViewport>
}

function BenchmarkChartReport({snapshot,emptyText,tiles,tile,select}:{
 snapshot:BenchmarkChartSnapshot;emptyText:string;tiles:ReturnType<typeof makeChartTiles>;
 tile:ReturnType<typeof makeChartTiles>[number]|undefined;select:(value:string)=>void;
}){
 const portal=useContext(ChartMenuPortal)
 return <section className="cluskit-chart-report" aria-label="性能图表">
  {snapshot.warnings.map(w=><p key={w} className="cluskit-muted">{w}</p>)}
  {!tile&&!snapshot.residuals.length&&<p className="cluskit-muted" role="status">{emptyText} 缺测不代表零。</p>}
  {tiles.length>1&&<DshSelect label="测量指标" value={tile?.id??''} onChange={select} portal={portal}
    options={tiles.map(t=>({value:t.id,label:t.model.title+' · '+t.description}))}/>}
  {tile&&<section key={tile.id}>
   <p className="cluskit-muted">{tile.description} · {tile.verified?'已校验原始证据':'观测记录（不作为验收通过依据）'}</p>
   <AssistantChartView model={tile.model}/>
   <OpsDisclosure title="查看证据来源"><ul>{tile.references.slice(0,32).map(ref=><li key={ref}><small>{ref}</small></li>)}</ul>
   {tile.references.length>32&&<p>另有 {tile.references.length-32} 条关联记录。</p>}</OpsDisclosure>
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
