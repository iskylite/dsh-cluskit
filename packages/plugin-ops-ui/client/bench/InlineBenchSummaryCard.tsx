import {useEffect,useMemo,useState} from 'react'
import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import {subscribeUiInvalidation} from '../ui-invalidation.ts'
import type {DockBenchProjection,DockOverview,DockStreamCardRow} from '../../src/dock-contract.ts'
import './bench-views.css'

type BenchCall=<T>(method:'dockOverview',request:object,signal?:AbortSignal)=>Promise<T>

function hasBenchMetrics(b:DockBenchProjection|undefined):boolean{
 if(!b)return false
 return Boolean(
  b.streamCards?.length||
  b.streamOps?.length||
  b.hplSingle||
  b.gemmRows?.length||
  b.rcclSweep?.length||
  b.osuPt2Pt?.length||
  b.osuColl?.length||
  b.ibPerf?.length||
  b.hslMatrices?.length||
  b.deepEpRows?.length,
 )
}

export function InlineBenchSummaryCard({
 sessionId,
 taskId,
 call,
 onOpenDetail,
}:{
 sessionId?:string
 taskId?:string
 call?:BenchCall
 onOpenDetail?:()=>void
}){
 const [overview,setOverview]=useState<DockOverview|null>(null)
 const [rev,setRev]=useState(0)
 useEffect(()=>{
  if(!sessionId||!taskId)return
  return subscribeUiInvalidation(()=>setRev(n=>n+1),{sessionId,taskId,domains:['benchmark','delivery','general','all']})
 },[sessionId,taskId])
 useEffect(()=>{
  if(!call||!sessionId||!taskId)return
  const ac=new AbortController()
  void call<DockOverview>('dockOverview',{sessionId,taskId},ac.signal).then(data=>{
   if(!ac.signal.aborted&&data)setOverview(data)
  }).catch(()=>{/* inline bench summary card is optional when overview is unavailable */})
  return ()=>ac.abort()
 },[call,sessionId,taskId,rev])

 const bench=overview?.benchData
 const streamCardCols=useMemo<OpsTableColumn<DockStreamCardRow>[]>(()=>[
  {key:'node',header:'节点',mono:true,render:s=>s.node},
  {key:'device',header:'卡',mono:true,render:s=>s.device},
  {key:'rmax',header:'Rmax (GB/s)',mono:true,render:s=><strong>{s.rmaxGBs.toFixed(1)}</strong>},
  {key:'rpeak',header:'Rpeak (GB/s)',mono:true,render:s=>s.rpeakGBs!==undefined?s.rpeakGBs.toFixed(1):'—'},
  {key:'eff',header:'效率',mono:true,render:s=>s.efficiencyPct!==undefined?`${s.efficiencyPct.toFixed(1)}%`:'—'},
  {key:'state',header:'状态',render:s=><Tag tone={s.passed?'success':'danger'}>{s.passed?'通过':'异常'}</Tag>},
 ],[])

 if(!bench||!hasBenchMetrics(bench)||!sessionId||!taskId)return null

 const streamStats=bench.streamCards?.length?(()=>{
  const vals=bench.streamCards.map(c=>c.rmaxGBs)
  return {
   count:bench.streamCards.length,
   passed:bench.streamCards.filter(c=>c.passed).length,
   min:Math.min(...vals),
   avg:vals.reduce((a,b)=>a+b,0)/vals.length,
   max:Math.max(...vals),
  }
 })():null

 const openChart=()=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{
   detail:{kind:'cluskit-perf-chart',sessionId,taskId},
   cancelable:true,
  }))
 }

 return <section className="cluskit-a2ui-card cluskit-inline-flow-card" data-testid="cluskit-inline-bench-card" aria-label="性能实测摘要">
  <header>
   <strong>性能实测摘要</strong>
   <Tag tone={bench.hasBaseline?'info':'warning'}>{bench.hasBaseline?'按基线阈值判定':'无基线标准 · 仅实测'}</Tag>
   <Tag tone="neutral">{bench.routingTier==='L2'?'L2 Skill 指南':bench.routingTier==='L3'?'L3 AI 方案确认':'L1 MCP 原生'}</Tag>
  </header>
  {streamStats&&<div className="ck-db-kv-row" data-testid="inline-bench-stream-kpis">
   <span>DCU STREAM · <strong>{streamStats.count}</strong> 卡 · 通过 <strong>{streamStats.passed}/{streamStats.count}</strong></span>
   <span className="mono">min {streamStats.min.toFixed(1)} / avg <strong>{streamStats.avg.toFixed(1)}</strong> / max {streamStats.max.toFixed(1)} GB/s</span>
  </div>}
  {bench.streamCards&&bench.streamCards.length>0&&<OpsDataTable
   columns={streamCardCols}
   rows={bench.streamCards}
   getRowKey={(s,i)=>`${s.node}:${s.device}:${s.step??i}`}
   tableClassName="ck-db-table"
   compact
   freezeFirstColumn="auto"
   pageSize={8}
   paginationAriaLabel="实测结果分页"
  />}
  {!bench.streamCards?.length&&bench.streamOps&&bench.streamOps.length>0&&<OpsDataTable
   columns={[
    {key:'op',header:'算子',mono:true,render:r=>r.operator},
    {key:'bw',header:'带宽 (GB/s)',mono:true,render:r=><strong>{r.bwGBs.toFixed(1)}</strong>},
    {key:'state',header:'状态',render:r=><Tag tone={r.passed?'success':'warning'}>{r.passed?'达标':'偏低'}</Tag>},
   ]}
   rows={bench.streamOps}
   getRowKey={r=>r.operator}
   tableClassName="ck-db-table"
   compact
   pageSize={8}
  />}
  {bench.hplSingle&&<div className="ck-db-kv-row">
   <span>单机 HPL 终值</span>
   <strong className="mono">{bench.hplSingle.finalGflops.toFixed(2)} {bench.hplSingle.unit}</strong>
  </div>}
  {bench.gemmRows&&bench.gemmRows.length>0&&<OpsDataTable
   columns={[
    {key:'precision',header:'精度',mono:true,render:r=>r.precision},
    {key:'tflops',header:'算力 (TFLOPS)',mono:true,render:r=><strong>{r.tflops.toFixed(1)}</strong>},
    {key:'state',header:'状态',render:r=><Tag tone={r.passed?'success':'warning'}>{r.passed?'达标':'偏低'}</Tag>},
   ]}
   rows={bench.gemmRows}
   getRowKey={r=>r.precision}
   tableClassName="ck-db-table"
   compact
   pageSize={8}
  />}
  {bench.rcclSweep&&bench.rcclSweep.length>0&&<OpsDataTable
   columns={[
    {key:'size',header:'Size',mono:true,render:r=>r.size},
    {key:'alg',header:'AlgBW (GB/s)',mono:true,render:r=>r.algBw.toFixed(2)},
    {key:'bus',header:'BusBW (GB/s)',mono:true,render:r=><strong>{r.busBw.toFixed(2)}</strong>},
   ]}
   rows={bench.rcclSweep}
   getRowKey={r=>r.size}
   tableClassName="ck-db-table"
   compact
   pageSize={8}
  />}
  <footer className="cluskit-iq-foot">
   {onOpenDetail?<Button size="sm" variant="ghost" onClick={onOpenDetail}>查看右侧详情 ›</Button>:<span/>}
   <Button size="sm" variant="outline" onClick={openChart}>性能曲线 ›</Button>
  </footer>
 </section>
}
