import {useContext,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {Button,Tooltip} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import {makeChartTiles,trendPlots,type TrendChartData,type BenchmarkChartSnapshot} from './chart-data.ts'
import {AssistantChartView,ChartMenuPortal,measured} from './chart-plot.tsx'

/** One live chart tree: changing presentation must not reset the Recharts
 * controls, selected metric, heatmap focus, or the range exported to CSV. */
function ChartViewport({children,expandable}:{children:ReactNode;expandable:boolean}){
 const view=useRef<HTMLDialogElement>(null),control=useRef<HTMLButtonElement>(null)
 const [expanded,setExpanded]=useState(false)
 function collapse(){
  const node=view.current
  if(!node?.isConnected)return
  if(node.matches(':modal'))node.close()
  if(!node.open)node.show()
  setExpanded(false)
  control.current?.focus({preventScroll:true})
 }
 function toggle(){
  const node=view.current
  if(!node)return
  if(node.matches(':modal')){collapse();return}
  // Promote the existing inline surface rather than remounting its contents.
  if(node.open)node.close()
  node.showModal()
  setExpanded(true)
  control.current?.focus({preventScroll:true})
 }
 useLayoutEffect(()=>{
  if(!expanded)return
  const node=view.current
  if(!node)return
  const doc=node.ownerDocument
  // Do not let the host close the Dock when Escape targets an inner chart.
  // Leave the default key action to the browser's own modal cancel event.
  const escape=(e:KeyboardEvent)=>{
   if(e.key==='Escape'&&Array.from(doc.querySelectorAll('dialog:modal')).at(-1)===node&&!node.querySelector('[role="menu"]'))e.stopImmediatePropagation()
  }
  doc.addEventListener('keydown',escape,true)
  return ()=>doc.removeEventListener('keydown',escape,true)
 },[expanded])
 const action=expanded?'退出全屏':'全屏放大性能图表'
 return <dialog className="cluskit-chart-viewport" ref={view} open role={expanded?'dialog':'none'}
  aria-label={expanded?'全屏性能图表':undefined} aria-modal={expanded||undefined}
  onClose={event=>{if(event.currentTarget.isConnected&&!event.currentTarget.open)collapse()}}
  onCancel={event=>{if(event.currentTarget.matches(':modal')){event.preventDefault();collapse()}}}>
  {(expandable||expanded)&&<div className="cluskit-chart-viewport-bar">
   {expanded&&<strong>性能图表</strong>}
   <Tooltip label={action} side="left"><Button ref={control} variant="ghost" size="sm" aria-label={action} aria-expanded={expanded} onClick={toggle}>
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
     <path d={expanded?'M2 5h3V2M11 2v3h3M5 14v-3H2m12 0h-3v3':'M5 2H2v3m9-3h3v3M2 11v3h3m6 0h3v-3'}
      stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
   </Button></Tooltip>
  </div>}
  <ChartMenuPortal.Provider value={!expanded}>{children}</ChartMenuPortal.Provider>
 </dialog>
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
