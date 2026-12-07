import {useMemo,useState} from 'react'
import {makeChartTiles,trendPlots,type TrendChartData,type BenchmarkChartSnapshot} from './chart-data.ts'
import {AssistantChartView,measured} from './chart-plot.tsx'

/** The loader belongs to the owner-scoped Dock/Card. All controls below are local display only. */
export function BenchmarkChartView({snapshot,emptyText='尚无可显示的实测记录。'}:
 {snapshot:BenchmarkChartSnapshot|null;emptyText?:string}){
 const tiles=useMemo(()=>snapshot?makeChartTiles(snapshot):[],[snapshot])
 const [selected,select]=useState(''),tile=tiles.find(t=>t.id===selected)??tiles[0]
 if(!snapshot)return <p className="cluskit-muted" role="status">{emptyText}</p>
 return <section className="cluskit-chart-report" aria-label="性能图表">
  {snapshot.warnings.map(w=><p key={w} className="cluskit-muted">{w}</p>)}
  {!tile&&!snapshot.residuals.length&&<p className="cluskit-muted" role="status">{emptyText} 缺测不代表零。</p>}
  {tiles.length>1&&<label>测量指标
   <select value={tile?.id??''} onChange={e=>select(e.currentTarget.value)}>
    {tiles.map(t=><option key={t.id} value={t.id}>{t.model.title} · {t.description}</option>)}
   </select>
  </label>}
  {tile&&<section key={tile.id}>
   <p className="cluskit-muted">{tile.description} · {tile.verified?'已校验原始证据':'观测记录（不作为验收通过依据）'}</p>
   <AssistantChartView model={tile.model}/>
   <details><summary>查看证据来源</summary><ul>{tile.references.slice(0,32).map(ref=><li key={ref}><small>{ref}</small></li>)}</ul>
   {tile.references.length>32&&<p>另有 {tile.references.length-32} 条关联记录。</p>}</details>
  </section>}
  {!!snapshot.residuals.length&&<section aria-label="残差与精化判定"><h3>残差与精化判定</h3>
   {snapshot.residuals.map(r=><details key={r.id}><summary>{r.targets.join('、')}{r.round!==undefined&&' · 第 '+r.round+' 轮'} · {measured(r.value)}
    {r.threshold===null?' · 阈值未知':' / 该轮冻结阈值 '+measured(r.threshold)} · {r.verdict==='passed'?'通过':r.verdict==='failed'?'未通过':'判定未知'}</summary>
    <p>原证据 <code>{r.evidenceRef}</code></p></details>)}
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
