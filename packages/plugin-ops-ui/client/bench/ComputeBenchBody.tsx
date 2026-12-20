import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {useEffect,useId,useMemo,useRef,useState} from 'react'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import {RawLogButton,type RawLogSource} from './RawLogViewer.tsx'
import './bench-views.css'

export interface HplRoundRow {
 round:number
 node:string
 gflops:number
 residualText:string
 passed:boolean
}

export interface HplProgressPoint {
 fractionPct:number
 gflops:number
}

export interface StreamOpRow {
 operator:'Copy'|'Scale'|'Add'|'Triad'|'Fill'
 bwGBs:number
 baseline?:number
 passed:boolean
}

export interface GemmPrecisionRow {
 precision:'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
 tflops:number
 baseline?:number
 passed:boolean
}

export interface ComputeBenchBodyProps {
 hplSingle?:{finalGflops:number;unit:string;cardArg?:string;rounds:readonly HplRoundRow[]}
 hplMp?:{groupLabel:string;progress:readonly HplProgressPoint[];streamStatus?:string;finalGflops?:number}
 streamOps?:readonly StreamOpRow[]
 gemmRows?:readonly GemmPrecisionRow[]
 rawLogs?:readonly RawLogSource[]
}

/**
 * ComputeBenchBody (UI_V2/15):
 * - Single-node HPL final score + multi-round strict residual equality warning + single-card -S
 * - STREAM 5 operators (Copy/Scale/Add/Triad/Fill)
 * - GEMM 7 precisions (FP64/FP32/TF32/FP16/BF16/FP8/INT8)
 * - Online MP HPL real-time CLUSKIT_HPL_PROGRESS bar curve + task_stream status (no removed MMP/group_size)
 */
export function ComputeBenchBody({hplSingle,hplMp,streamOps,gemmRows,rawLogs=[]}:ComputeBenchBodyProps){
 const uid=useId()
 const userPicked=useRef(false)
 const preferredTab:'hpl'|'stream'|'gemm'|'mp'=hplMp?'mp':hplSingle?'hpl':streamOps?.length?'stream':gemmRows?.length?'gemm':'hpl'
 const [tab,setTab]=useState<'hpl'|'stream'|'gemm'|'mp'>(preferredTab)
 useEffect(()=>{
  if(userPicked.current)return
  const hasCurrent=(tab==='mp'&&Boolean(hplMp))||(tab==='hpl'&&Boolean(hplSingle))||(tab==='stream'&&Boolean(streamOps?.length))||(tab==='gemm'&&Boolean(gemmRows?.length))
  if(!hasCurrent&&preferredTab!==tab)setTab(preferredTab)
 },[tab,preferredTab,hplMp,hplSingle,streamOps?.length,gemmRows?.length])
 const logBtn=<RawLogButton sources={rawLogs} title="算力基准原始日志（run.log）"/>

 // Check strict residual string equality across rounds
 const residualEqualWarning=(()=>{
  if(!hplSingle||hplSingle.rounds.length<2)return false
  const first=hplSingle.rounds[0]!.residualText
  return hplSingle.rounds.every(r=>r.residualText===first)
 })()

 const maxMp=Math.max(1,...(hplMp?.progress.map(p=>p.gflops)??[1]))
 const hplCols=useMemo<OpsTableColumn<HplRoundRow>[]>(()=>[
  {key:'node',header:'节点',mono:true,render:r=>r.node},
  {key:'round',header:'轮次',mono:true,render:r=>`R${r.round}`},
  {key:'gflops',header:'算力',mono:true,render:r=>r.gflops.toFixed(1)},
  {key:'residual',header:'残差文本',mono:true,render:r=>r.residualText},
  {key:'passed',header:'结果',render:r=><DshTag tone={r.passed?'success':'danger'}>{r.passed?'通过':'异常'}</DshTag>},
 ],[])
 const streamCols=useMemo<OpsTableColumn<StreamOpRow>[]>(()=>[
  {key:'operator',header:'算子',mono:true,render:s=>s.operator},
  {key:'bw',header:'实测 (GB/s)',mono:true,render:s=>s.bwGBs.toFixed(1)},
  {key:'baseline',header:'基线',mono:true,render:s=>s.baseline!==undefined?s.baseline.toFixed(1):'—'},
  {key:'passed',header:'结果',render:s=><DshTag tone={s.passed?'success':'warning'}>{s.passed?'达标':'偏低'}</DshTag>},
 ],[])
 const gemmCols=useMemo<OpsTableColumn<GemmPrecisionRow>[]>(()=>[
  {key:'precision',header:'精度',mono:true,render:g=>g.precision},
  {key:'tflops',header:'实测 (TFLOPS)',mono:true,render:g=>g.tflops.toFixed(1)},
  {key:'baseline',header:'基线',mono:true,render:g=>g.baseline!==undefined?g.baseline.toFixed(1):'—'},
  {key:'passed',header:'结果',render:g=><DshTag tone={g.passed?'success':'warning'}>{g.passed?'达标':'偏低'}</DshTag>},
 ],[])

 return <div className="ck-bb-stack" data-testid="compute-bench-body">
  <SegmentedTabs size="sm" label="算力基准视图" value={tab} onChange={v=>{userPicked.current=true;setTab(v as typeof tab)}} items={[
   {id:`${uid}-tab-hpl`,value:'hpl',label:'HPL 单机',panelId:`${uid}-panel-hpl`},
   {id:`${uid}-tab-mp`,value:'mp',label:'HPL 联机',panelId:`${uid}-panel-mp`},
   {id:`${uid}-tab-stream`,value:'stream',label:'STREAM (5)',panelId:`${uid}-panel-stream`},
   {id:`${uid}-tab-gemm`,value:'gemm',label:'GEMM (7)',panelId:`${uid}-panel-gemm`},
  ]}/>
  {tab==='hpl'&&<DomainCardFrame title="单机 HPL 基准" subtitle={hplSingle?.cardArg?`参数 ${hplSingle.cardArg}`:undefined} headerActions={logBtn} testId="compute-hpl-card">
   {!hplSingle?<div className="ck-db-empty">暂无单机 HPL 数据</div>:<>
    <div className="ck-db-kv-row">
     <span>终值算力</span>
     <strong className="mono">{hplSingle.finalGflops.toFixed(2)} {hplSingle.unit}</strong>
    </div>
    {residualEqualWarning&&<div className="ck-bb-warn-box" role="alert">
     ⚠ 检测到多轮残差文本严格相等（可能存在缓存复用或参数未变化），建议查看原始日志核验。
    </div>}
    <OpsDataTable
     columns={hplCols}
     rows={hplSingle.rounds}
     getRowKey={r=>`${r.node}-${r.round}`}
     tableClassName="ck-db-table"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="HPL 轮次分页"
    />
   </>}
  </DomainCardFrame>}
  {tab==='mp'&&<DomainCardFrame title="联机 MP HPL 实时进度" subtitle={hplMp?.groupLabel} headerActions={logBtn} testId="compute-mp-card">
   {!hplMp?<div className="ck-db-empty">暂无联机 MP HPL 数据</div>:<>
    <div className="ck-db-kv-row">
     <span>task_stream</span>
     <DshTag tone="info">{hplMp.streamStatus??'已同步'}</DshTag>
    </div>
    {hplMp.finalGflops!==undefined&&<div className="ck-db-kv-row">
     <span>联机终值</span>
     <strong className="mono">{hplMp.finalGflops.toFixed(2)} Gflop/s</strong>
    </div>}
    <div className="ck-bb-progress-list" aria-label="CLUSKIT_HPL_PROGRESS 进度曲线">
     {hplMp.progress.map(p=><div key={p.fractionPct} className="ck-bb-progress-row">
      <span className="mono">{p.fractionPct}%</span>
      <div className="ck-db-bar-track"><div className="ck-db-bar-fill" style={{width:`${Math.max(3,Math.round(p.gflops/maxMp*100))}%`}}/></div>
      <span className="mono">{p.gflops.toFixed(0)}</span>
     </div>)}
    </div>
   </>}
  </DomainCardFrame>}
  {tab==='stream'&&<DomainCardFrame title="STREAM 内存带宽（5 算子）" headerActions={logBtn} testId="compute-stream-card">
   {!streamOps?.length?<div className="ck-db-empty">暂无 STREAM 数据</div>:<OpsDataTable
    columns={streamCols}
    rows={streamOps}
    getRowKey={s=>s.operator}
    tableClassName="ck-db-table"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
   />}
  </DomainCardFrame>}
  {tab==='gemm'&&<DomainCardFrame title="GEMM 算力（7 精度）" headerActions={logBtn} testId="compute-gemm-card">
   {!gemmRows?.length?<div className="ck-db-empty">暂无 GEMM 数据</div>:<OpsDataTable
    columns={gemmCols}
    rows={gemmRows}
    getRowKey={g=>g.precision}
    tableClassName="ck-db-table"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
   />}
  </DomainCardFrame>}
 </div>
}
