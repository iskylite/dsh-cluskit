import {useId,useMemo,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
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
 const sweepCols=useMemo<OpsTableColumn<RcclSizeRow>[]>(()=>[
  {key:'size',header:'Size',mono:true,render:r=>r.size},
  {key:'algBw',header:'AlgBW (GB/s)',mono:true,render:r=>r.algBw.toFixed(2)},
  {key:'busBw',header:'BusBW (GB/s)',mono:true,render:r=><strong>{r.busBw.toFixed(2)}</strong>},
  {key:'baseline',header:'基线',mono:true,render:r=>r.baselineBusBw!==undefined?r.baselineBusBw.toFixed(2):'—'},
 ],[])
 const scalingCols=useMemo<OpsTableColumn<RcclScalingRow>[]>(()=>[
  {key:'scale',header:'规模',mono:true,render:r=>r.scale},
  {key:'nodes',header:'节点数',mono:true,render:r=>`${r.nodes}N`},
  {key:'cards',header:'卡数',mono:true,render:r=>`${r.cards}C`},
  {key:'op',header:'算子',mono:true,render:r=>r.op},
  {key:'peak',header:'Peak BusBW',mono:true,render:r=><strong>{r.peakBusBw.toFixed(1)}</strong>},
  {key:'p50',header:'P50',mono:true,render:r=>r.p50BusBw!==undefined?r.p50BusBw.toFixed(1):'—'},
  {key:'p95',header:'P95',mono:true,render:r=>r.p95BusBw!==undefined?r.p95BusBw.toFixed(1):'—'},
  {key:'status',header:'状态',render:r=><DshTag tone={r.status==='ok'?'success':r.status==='warn'?'warning':'danger'}>{r.status==='ok'?'达标':r.status==='warn'?'偏低':'异常'}</DshTag>},
 ],[])

 return <div className="ck-bb-stack" data-testid="rccl-body">
  <SegmentedTabs size="sm" label="RCCL 视图" value={tab} onChange={v=>setTab(v as 'sweep'|'scaling')} items={[
   {id:`${uid}-tab-sweep`,value:'sweep',label:`Size 扫频 (${sweepRows.length})`,panelId:`${uid}-panel-sweep`},
   {id:`${uid}-tab-scaling`,value:'scaling',label:`梯度扩展 (${scalingRows.length})`,panelId:`${uid}-panel-scaling`},
  ]}/>
  {tab==='sweep'&&<DomainCardFrame title="RCCL Size 扫频结果" headerActions={logBtn} testId="rccl-sweep-card">
   <OpsDataTable
    columns={sweepCols}
    rows={sweepRows}
    getRowKey={r=>r.size}
    tableClassName="ck-db-table"
    emptyText="暂无扫频数据"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="RCCL 扫频分页"
   />
  </DomainCardFrame>}
  {tab==='scaling'&&<DomainCardFrame title="RCCL 梯度扩展（2卡 → 10节点40卡）" headerActions={logBtn} testId="rccl-scaling-card">
   <OpsDataTable
    columns={scalingCols}
    rows={scalingRows}
    getRowKey={r=>`${r.scale}-${r.op}`}
    tableClassName="ck-db-table ck-bb-wide-table"
    emptyText="暂无梯度数据"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="RCCL 梯度扩展分页"
   />
  </DomainCardFrame>}
 </div>
}
