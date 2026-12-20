import {useId,useMemo,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import './bench-views.css'

export interface MatrixDataSet {
 id:string
 label:string
 unit:string
 headers:readonly string[]
 rows?:readonly string[]
 values:readonly (readonly (number|null)[])[]
}

export interface HslSummaryMetrics {
 d2rd?:number|null
 rd2d?:number|null
 h2rd?:number|null
 rd2h?:number|null
 unit?:string
}

export interface MatrixHeatmapViewProps {
 mode:'hsl'|'rocm'
 title:string
 matrices:readonly MatrixDataSet[]
 anchorOptions?:readonly string[]
 selectedAnchor?:string
 onAnchorChange?:(anchor:string)=>void
 hslSummary?:HslSummaryMetrics|undefined
 headerActions?:React.ReactNode
}

function heatColor(value:number|null|undefined,min:number,max:number):{bg:string;fg:string}{
 if(value===null||value===undefined||!Number.isFinite(value))return {bg:'#f1f5f9',fg:'#64748b'}
 const span=Math.max(1e-6,max-min)
 const t=Math.max(0,Math.min(1,(value-min)/span))
 // Light sky -> deep indigo/blue scale
 const l=94-Math.round(t*46)
 const s=Math.round(35+t*48)
 return {bg:`hsl(217, ${s}%, ${l}%)`,fg:t>0.55?'#ffffff':'#0f172a'}
}

function HeatmapTable({matrix}:{matrix:MatrixDataSet}){
 const rowLabels=matrix.rows??matrix.headers
 const {min,max}=useMemo(()=>{
  let lo=Infinity,hi=-Infinity
  for(const row of matrix.values){
   for(const v of row){
    if(typeof v==='number'&&Number.isFinite(v)){
     if(v<lo)lo=v
     if(v>hi)hi=v
    }
   }
  }
  return lo===Infinity?{min:0,max:1}:{min:lo,max:hi}
 },[matrix.values])

 return <div className="ck-hm-block" data-testid={`heatmap-${matrix.id}`}>
  <div className="ck-hm-block-head">
   <strong>{matrix.label}</strong>
   <span className="ck-td-muted mono">{matrix.unit} · {min.toFixed(1)}–{max.toFixed(1)}</span>
  </div>
  <div className="ck-hm-scroll">
   <table className="ck-hm-table">
    <thead>
     <tr>
      <th className="ck-hm-corner">源\宿</th>
      {matrix.headers.map(h=><th key={h} className="mono" title={h}>{h}</th>)}
     </tr>
    </thead>
    <tbody>
     {matrix.values.map((row,ri)=><tr key={rowLabels[ri]??ri}>
      <th className="mono" title={rowLabels[ri]??String(ri)}>{rowLabels[ri]??ri}</th>
      {row.map((val,ci)=>{
       const c=heatColor(val,min,max)
       const text=typeof val==='number'&&Number.isFinite(val)?val.toFixed(1):'—'
       return <td key={ci} className="mono ck-hm-cell" style={{backgroundColor:c.bg,color:c.fg}}
        title={`${rowLabels[ri]??ri} → ${matrix.headers[ci]??ci}: ${text} ${matrix.unit}`}>
        {text}
       </td>
      })}
     </tr>)}
    </tbody>
   </table>
  </div>
 </div>
}

/**
 * Unified MatrixHeatmapView (UI_V2/17):
 * - HSL inter-node: bidirectional 8x8 + unidirectional Forward/Reverse + Anchor switcher + D2RD/RD2D/H2RD/RD2H summary
 * - ROCm intra-node: all 6 real heatmaps (Uni/Bi x D2D/D2H/H2D)
 * Uses semantic <table>/<td> to satisfy ops-ui-native-controls audit.
 */
export function MatrixHeatmapView({
 mode,
 title,
 matrices,
 anchorOptions,
 selectedAnchor,
 onAnchorChange,
 hslSummary,
 headerActions,
}:MatrixHeatmapViewProps){
 const uid=useId()
 const [rocmDir,setRocmDir]=useState<'all'|'uni'|'bi'>('all')
 const visible=useMemo(()=>{
  if(mode!=='rocm'||rocmDir==='all')return matrices
  return matrices.filter(m=>rocmDir==='uni'?/uni|单向/i.test(m.id+m.label):/bi|双向/i.test(m.id+m.label))
 },[mode,matrices,rocmDir])

 return <DomainCardFrame title={title} subtitle={mode==='hsl'?'HSL 卡对卡带宽矩阵':'ROCm 单机全 6 带宽矩阵'} headerActions={headerActions} testId={`matrix-heatmap-${mode}`}>
  <div className="ck-hm-root">
   {mode==='hsl'&&anchorOptions&&anchorOptions.length>0&&<div className="ck-hm-toolbar">
    <span className="ck-td-muted">Anchor 节点:</span>
    <SegmentedTabs size="sm" label="Anchor 切换" value={selectedAnchor??anchorOptions[0]!}
     onChange={v=>onAnchorChange?.(v)}
     items={anchorOptions.map(a=>({id:`${uid}-hm-tab-${a}`,value:a,label:a,panelId:`${uid}-hm-panel-${a}`})) as [{id:string;value:string;label:string;panelId:string},...{id:string;value:string;label:string;panelId:string}[]]}/>
   </div>}
   {mode==='hsl'&&hslSummary&&<div className="ck-hm-summary" data-testid="hsl-summary-metrics">
    {([['D2RD',hslSummary.d2rd],['RD2D',hslSummary.rd2d],['H2RD',hslSummary.h2rd],['RD2H',hslSummary.rd2h]] as const).map(([k,v])=>(
     <div key={k} className="ck-hm-summary-chip">
      <span className="ck-td-muted">{k}</span>
      <strong className="mono">{typeof v==='number'&&Number.isFinite(v)?`${v.toFixed(1)} ${hslSummary.unit??'GB/s'}`:'—'}</strong>
     </div>
    ))}
   </div>}
   {mode==='rocm'&&<div className="ck-hm-toolbar">
    <SegmentedTabs size="sm" label="方向筛选" value={rocmDir} onChange={v=>setRocmDir(v as 'all'|'uni'|'bi')} items={[
     {id:`${uid}-tab-all`,value:'all',label:`全部 (${matrices.length})`,panelId:`${uid}-panel-all`},
     {id:`${uid}-tab-uni`,value:'uni',label:'单向 Uni',panelId:`${uid}-panel-uni`},
     {id:`${uid}-tab-bi`,value:'bi',label:'双向 Bi',panelId:`${uid}-panel-bi`},
    ]}/>
   </div>}
   {visible.length===0?<div className="ck-db-empty">暂无矩阵数据</div>:visible.map(m=><HeatmapTable key={m.id} matrix={m}/>)}
  </div>
 </DomainCardFrame>
}
