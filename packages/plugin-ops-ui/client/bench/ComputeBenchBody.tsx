import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {useEffect,useId,useMemo,useRef,useState} from 'react'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import {RawLogButton,type RawLogSource} from './RawLogViewer.tsx'
import type {DockStreamCardRow} from '../../src/dock-contract.ts'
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
 streamCards?:readonly DockStreamCardRow[]
 streamOps?:readonly StreamOpRow[]
 gemmRows?:readonly GemmPrecisionRow[]
 requestedMetrics?:readonly string[]
 rawLogs?:readonly RawLogSource[]
}

/**
 * ComputeBenchBody (UI_V2/15):
 * Dynamically shows only metrics that have data or were requested by the user.
 * Hides SegmentedTabs when only a single metric is visible.
 */
export function ComputeBenchBody({hplSingle,hplMp,streamCards,streamOps,gemmRows,requestedMetrics=[],rawLogs=[]}:ComputeBenchBodyProps){
 const uid=useId()
 const userPicked=useRef(false)
 const hasHpl=Boolean(hplSingle)||requestedMetrics.includes('hpl')
 const hasMp=Boolean(hplMp)||requestedMetrics.includes('mp')
 const hasStream=Boolean(streamCards?.length||streamOps?.length)||requestedMetrics.includes('stream')
 const hasGemm=Boolean(gemmRows?.length)||requestedMetrics.includes('gemm')
 const visibleTabs=useMemo(()=>{
  const list:Array<{key:'hpl'|'mp'|'stream'|'gemm';label:string}>=[]
  if(hasHpl)list.push({key:'hpl',label:'HPL 单机'})
  if(hasMp)list.push({key:'mp',label:'HPL 联机'})
  if(hasStream)list.push({key:'stream',label:streamCards?.length?`STREAM (${streamCards.length} 卡)`:'STREAM (5)'})
  if(hasGemm)list.push({key:'gemm',label:'GEMM (7)'})
  return list
 },[hasHpl,hasMp,hasStream,hasGemm,streamCards?.length])
 const preferredTab:'hpl'|'stream'|'gemm'|'mp'=
  streamCards?.length||streamOps?.length?'stream'
  :hplMp?'mp'
  :hplSingle?'hpl'
  :gemmRows?.length?'gemm'
  :(visibleTabs[0]?.key??'stream')
 const [tab,setTab]=useState<'hpl'|'stream'|'gemm'|'mp'>(preferredTab)
 const activeTab=visibleTabs.length>0&&!visibleTabs.some(t=>t.key===tab)?visibleTabs[0]!.key:tab
 useEffect(()=>{
  if(userPicked.current)return
  if(visibleTabs.length>0&&!visibleTabs.some(t=>t.key===tab))setTab(preferredTab)
  else if(activeTab!==tab)setTab(activeTab)
 },[tab,activeTab,preferredTab,visibleTabs])
 const logBtn=<RawLogButton sources={rawLogs} title="算力基准原始日志（run.log）"/>

 // Check strict residual string equality across rounds
 const residualEqualWarning=(()=>{
  if(!hplSingle||hplSingle.rounds.length<2)return false
  const first=hplSingle.rounds[0]!.residualText
  return hplSingle.rounds.every(r=>r.residualText===first)
 })()

 const maxMp=Math.max(1,...(hplMp?.progress.map(p=>p.gflops)??[1]))
 const streamCardStats=useMemo(()=>{
  if(!streamCards?.length)return null
  const vals=streamCards.map(c=>c.rmaxGBs)
  const min=Math.min(...vals),max=Math.max(...vals),avg=vals.reduce((a,b)=>a+b,0)/vals.length
  const passed=streamCards.filter(c=>c.passed).length
  return {count:streamCards.length,min,avg,max,passed}
 },[streamCards])
 const hplCols=useMemo<OpsTableColumn<HplRoundRow>[]>(()=>[
  {key:'node',header:'节点',mono:true,render:r=>r.node},
  {key:'round',header:'轮次',mono:true,render:r=>`R${r.round}`},
  {key:'gflops',header:'算力',mono:true,render:r=>r.gflops.toFixed(1)},
  {key:'residual',header:'残差文本',mono:true,render:r=>r.residualText},
  {key:'passed',header:'结果',render:r=><DshTag tone={r.passed?'success':'danger'}>{r.passed?'通过':'异常'}</DshTag>},
 ],[])
 const streamCardCols=useMemo<OpsTableColumn<DockStreamCardRow>[]>(()=>[
  {key:'node',header:'节点',mono:true,render:s=>s.node},
  {key:'device',header:'卡',mono:true,render:s=>s.device},
  {key:'rmax',header:'Rmax (GB/s)',mono:true,render:s=><strong>{s.rmaxGBs.toFixed(1)}{s.rmaxOp?<small className="cluskit-muted"> ({s.rmaxOp})</small>:null}</strong>},
  {key:'rpeak',header:'Rpeak (GB/s)',mono:true,render:s=>s.rpeakGBs!==undefined?s.rpeakGBs.toFixed(1):'—'},
  {key:'eff',header:'效率 (%)',mono:true,render:s=>s.efficiencyPct!==undefined?`${s.efficiencyPct.toFixed(1)}%`:'—'},
  {key:'passed',header:'状态',render:s=><DshTag tone={s.passed?'success':'danger'}>{s.passed?'通过':'异常'}</DshTag>},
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

 if(!visibleTabs.length){
  return <div className="ck-bb-stack" data-testid="compute-bench-body">
   <DomainCardFrame title="算力基准" headerActions={logBtn} testId="compute-empty-card">
    <div className="ck-db-empty">暂无已采集的算力基准数据</div>
   </DomainCardFrame>
  </div>
 }

 return <div className="ck-bb-stack" data-testid="compute-bench-body">
  {visibleTabs.length>1&&<SegmentedTabs size="sm" label="算力基准视图" value={activeTab} onChange={v=>{userPicked.current=true;setTab(v as typeof tab)}} items={
   visibleTabs.map(t=>({id:`${uid}-tab-${t.key}`,value:t.key,label:t.label,panelId:`${uid}-panel-${t.key}`})) as [{id:string;value:'hpl'|'mp'|'stream'|'gemm';label:string;panelId:string},...{id:string;value:'hpl'|'mp'|'stream'|'gemm';label:string;panelId:string}[]]
  }/>}
  {activeTab==='hpl'&&<DomainCardFrame title="单机 HPL 基准" subtitle={hplSingle?.cardArg?`参数 ${hplSingle.cardArg}`:undefined} headerActions={logBtn} testId="compute-hpl-card">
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
  {activeTab==='mp'&&<DomainCardFrame title="联机 MP HPL 实时进度" subtitle={hplMp?.groupLabel} headerActions={logBtn} testId="compute-mp-card">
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
  {activeTab==='stream'&&<DomainCardFrame title={streamCards?.length?'DCU STREAM 显存带宽（逐卡）':'STREAM 内存带宽（5 算子）'} headerActions={logBtn} testId="compute-stream-card">
   {!streamCards?.length&&!streamOps?.length?<div className="ck-db-empty">暂无 STREAM 数据</div>:<>
    {streamCardStats&&<div className="ck-db-kv-row" data-testid="stream-card-summary">
     <span>卡数 <strong>{streamCardStats.count}</strong> · 通过 <strong>{streamCardStats.passed}/{streamCardStats.count}</strong></span>
     <span className="mono">min {streamCardStats.min.toFixed(1)} / avg <strong>{streamCardStats.avg.toFixed(1)}</strong> / max {streamCardStats.max.toFixed(1)} GB/s</span>
    </div>}
    {streamCards&&streamCards.length>0&&<OpsDataTable
     columns={streamCardCols}
     rows={streamCards}
     getRowKey={(s,i)=>`${s.node}:${s.device}:${s.step??i}`}
     tableClassName="ck-db-table"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="DCU STREAM 逐卡分页"
    />}
    {streamOps&&streamOps.length>0&&<OpsDataTable
     columns={streamCols}
     rows={streamOps}
     getRowKey={s=>s.operator}
     tableClassName="ck-db-table"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
    />}
   </>}
  </DomainCardFrame>}
  {activeTab==='gemm'&&<DomainCardFrame title="GEMM 算力（7 精度）" headerActions={logBtn} testId="compute-gemm-card">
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
