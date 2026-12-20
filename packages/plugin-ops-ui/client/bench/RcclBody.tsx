import {useId,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {RawLogButton,type RawLogSource} from './RawLogViewer.tsx'
import './bench-views.css'

export interface RcclSizeRow {
 size:string
 algBw:number
 busBw:number
 timeUs?:number
 baselineBusBw?:number
}

export interface RcclScalingRow {
 scale:string
 nodes:number
 cards:number
 op:string
 peakBusBw:number
 p50BusBw?:number
 p95BusBw?:number
 status:'ok'|'warn'|'fail'
}

export interface RcclBodyProps {
 sweepRows:readonly RcclSizeRow[]
 scalingRows:readonly RcclScalingRow[]
 rawLogs?:readonly RawLogSource[]
}

/**
 * RcclBody (UI_V2/16):
 * - Single-run Size sweep table
 * - 2-card -> 10-node 40-card scaling wide table
 */
export function RcclBody({sweepRows,scalingRows,rawLogs=[]}:RcclBodyProps){
 const uid=useId()
 const [tab,setTab]=useState<'sweep'|'scaling'>('sweep')
 const logBtn=<RawLogButton sources={rawLogs} title="RCCL 集合通信原始日志（run.log）"/>

 return <div className="ck-bb-stack" data-testid="rccl-body">
  <SegmentedTabs size="sm" label="RCCL 视图" value={tab} onChange={v=>setTab(v as 'sweep'|'scaling')} items={[
   {id:`${uid}-tab-sweep`,value:'sweep',label:`Size 扫频 (${sweepRows.length})`,panelId:`${uid}-panel-sweep`},
   {id:`${uid}-tab-scaling`,value:'scaling',label:`梯度扩展 (${scalingRows.length})`,panelId:`${uid}-panel-scaling`},
  ]}/>
  {tab==='sweep'&&<DomainCardFrame title="RCCL Size 扫频结果" headerActions={logBtn} testId="rccl-sweep-card">
   <table className="ck-db-table">
    <thead><tr><th>Size</th><th>AlgBW (GB/s)</th><th>BusBW (GB/s)</th><th>基线</th></tr></thead>
    <tbody>{sweepRows.length===0?<tr><td colSpan={4} className="ck-db-empty">暂无扫频数据</td></tr>:sweepRows.map(r=><tr key={r.size}>
     <td className="mono">{r.size}</td>
     <td className="mono">{r.algBw.toFixed(2)}</td>
     <td className="mono"><strong>{r.busBw.toFixed(2)}</strong></td>
     <td className="mono ck-td-muted">{r.baselineBusBw!==undefined?r.baselineBusBw.toFixed(2):'—'}</td>
    </tr>)}</tbody>
   </table>
  </DomainCardFrame>}
  {tab==='scaling'&&<DomainCardFrame title="RCCL 梯度扩展（2卡 → 10节点40卡）" headerActions={logBtn} testId="rccl-scaling-card">
   <div className="ck-bb-scroll-x">
    <table className="ck-db-table ck-bb-wide-table">
     <thead><tr><th>规模</th><th>节点/卡</th><th>算子</th><th>Peak BusBW</th><th>P50</th><th>P95</th><th>状态</th></tr></thead>
     <tbody>{scalingRows.length===0?<tr><td colSpan={7} className="ck-db-empty">暂无梯度数据</td></tr>:scalingRows.map(r=><tr key={`${r.scale}-${r.op}`}>
      <td className="mono">{r.scale}</td>
      <td className="mono">{r.nodes}N / {r.cards}C</td>
      <td className="mono">{r.op}</td>
      <td className="mono"><strong>{r.peakBusBw.toFixed(1)}</strong></td>
      <td className="mono">{r.p50BusBw!==undefined?r.p50BusBw.toFixed(1):'—'}</td>
      <td className="mono">{r.p95BusBw!==undefined?r.p95BusBw.toFixed(1):'—'}</td>
      <td><DshTag tone={r.status==='ok'?'success':r.status==='warn'?'warning':'danger'}>{r.status==='ok'?'达标':r.status==='warn'?'偏低':'异常'}</DshTag></td>
     </tr>)}</tbody>
    </table>
   </div>
  </DomainCardFrame>}
 </div>
}
