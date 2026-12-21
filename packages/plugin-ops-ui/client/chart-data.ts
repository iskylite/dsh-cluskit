import {STREAM_OPERATORS} from '../src/dock-contract.ts'
import {compatibleUnits,type Plot,type Heatmap} from './chart-model.ts'
import type {BenchmarkChartSnapshot,ChartAxis,ChartBinding,ChartMatrix,ChartSeries} from '../src/chart-contract.ts'
export type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'

export const axisLabels:Record<ChartAxis,string>={bytes:'消息大小',size:'问题规模',progress_pct:'已处理矩阵列比例',round:'轮次',category:'项目',none:'测项',epoch_ms:'时间'}
export const metricLabels:Record<string,string>={Rmax:'最终性能（Rmax）',Residual:'残差',Rpeak:'参考峰值（Rpeak）',Time:'耗时',
 Throughput:'求解吞吐',FactorizationThroughput:'累计求解吞吐',StepThroughput:'单步求解吞吐',DGEMMThroughput:'矩阵乘计算吞吐',
 Bandwidth:'带宽',Latency:'延迟',Errors:'错误数',AlgBW:'AlgBW',BusBW:'BusBW',BidirectionalMatrix:'双向带宽',
 UnidirectionalMatrix:'单向带宽',InterDeviceAccessMatrix:'可达性',InterDeviceNumaMatrix:'NUMA 距离',
 in_service:'在役率',nhc:'节点健康',oob_alert:'带外告警',network:'网络故障',service:'服务故障',other:'其他故障'}
const scopeLabel={node:'节点',device:'设备',pair:'有向链路',group:'联机组'}
const streamOrder:readonly string[]=STREAM_OPERATORS
const seriesName=(s:ChartBinding)=>Object.hasOwn(metricLabels,s.metric)?metricLabels[s.metric]!:s.metric
const context=(s:ChartBinding)=>[s.benchmark.toUpperCase(),scopeLabel[s.scope],s.targets.join(s.scope==='pair'?' → ':'、'),s.variant,s.round===undefined?'':`第 ${s.round} 轮`].filter(Boolean).join(' · ')
export interface ChartTile {id:string;description:string;model:Plot|Heatmap;references:string[];verified:boolean}
const discontinuous=(s:ChartSeries)=>{
 const coords=s.points.map(x=>x.x)
 return new Set(coords).size!==coords.length||s.axis==='round'&&coords.some((x,i)=>i>0&&x!==coords[i-1]!+1)
}
/** Bind overlay by the same physical scope, operation, frame, variant and round, never by mutable name. */
export function makeChartTiles(snapshot:BenchmarkChartSnapshot):ChartTile[]{
 const bins=new Map<string,ChartSeries[]>()
 for(const s of snapshot.series){
  const stream=s.benchmark==='stream'&&(streamOrder.includes(s.metric)||s.metric==='Rmax'||s.metric==='Rpeak')&&compatibleUnits(s.unit,'GB/s')
  const rccl=s.benchmark.startsWith('rccl')&&(s.metric==='AlgBW'||s.metric==='BusBW')&&compatibleUnits(s.unit,'GB/s')
  const faults=s.axis==='epoch_ms'&&s.unit==='count'&&s.benchmark==='health'
  const group=stream?(s.metric==='Rmax'||s.metric==='Rpeak'?'DCU STREAM 带宽':'STREAM 带宽'):rccl?'通信带宽':faults?'故障分布':s.metric
  const key=JSON.stringify([s.operationId,s.benchmark,s.scope,s.targets,s.variant,s.round,s.axis,s.source,s.verified,group,
   stream||rccl?'GB/s':s.unit])
  const old=bins.get(key)
  if(old)old.push(s);else bins.set(key,[s])
 }
 const out:ChartTile[]=[]
 for(const [key,all] of bins){
  const counts=new Map<string,number>()
  for(const s of all)counts.set(s.metric,(counts.get(s.metric)??0)+1)
  // Competing identical metrics are distinct evidence, never averaged or overwritten.
  const parts=Array.from(counts.values()).some(n=>n>1)?all.map(s=>[s]):[all]
  for(const series of parts){
   const s=series[0]!,category=s.axis==='none'||s.axis==='category'
   const stream=s.benchmark==='stream'&&series.every(x=>streamOrder.includes(x.metric)&&compatibleUnits(x.unit,'GB/s'))
   const dcuStream=s.benchmark==='stream'&&series.every(x=>(x.metric==='Rmax'||x.metric==='Rpeak')&&compatibleUnits(x.unit,'GB/s'))
   if(stream)series.sort((a,b)=>streamOrder.indexOf(a.metric)-streamOrder.indexOf(b.metric))
   const faults=s.axis==='epoch_ms'&&s.benchmark==='health'&&s.unit==='count'
   const kind=faults||category?'bar':series.some(discontinuous)||new Set(series.flatMap(x=>x.points.map(p=>p.x))).size<=1?'scatter':'line'
   const title=dcuStream?'DCU STREAM 带宽':stream?'STREAM 带宽':series.length===1?seriesName(s):faults?'故障分布':'RCCL 通信带宽'
   const xUnit=s.axis==='bytes'?'B':s.axis==='progress_pct'?'%':undefined
   out.push({id:parts.length===1?key:s.id,description:context(s),verified:series.every(x=>x.verified),
    model:{kind,title,xLabel:axisLabels[s.axis],...(xUnit?{xUnit}:{}),yLabel:title,xType:category?'category':'number',unit:s.unit,
      ...(faults?{stacked:true}:{}),...(s.axis==='epoch_ms'?{timeAxis:true}:{}),
      series:series.map(x=>({label:seriesName(x),unit:x.unit,points:x.points.map(p=>({...p,
       ...(category&&!p.label?{label:'测量值'}:{})}))}))},
    references:[...new Set(series.flatMap(x=>[x.evidenceRef,...x.points.flatMap(p=>p.evidenceRef?[p.evidenceRef]:[])]))]})
  }
 }
 for(const m of snapshot.matrices)out.push(matrixTile(m))
 return out
}
function matrixTile(m:ChartMatrix):ChartTile{
 return {id:m.id,description:context(m),verified:m.verified,references:[m.evidenceRef],
  model:{kind:'heatmap',title:seriesName(m),unit:m.unit,rows:m.rows,columns:m.columns,cells:m.cells,xLabel:'目标端',yLabel:'源端'}}
}
const csvCell=(v:string|number|null)=>typeof v==='number'?String(v):v===null?'':'"'+(/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(v)?"'":'')+v.replaceAll('"','""')+'"'
/** Serialize the selected range independently of pagination, preserving original value/unit and null vs zero. */
export function chartCsv(rows:readonly (readonly (string|number|null)[])[]){return rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'}
export function saveChartCsv(rows:readonly (readonly (string|number|null)[])[]){
 const url=URL.createObjectURL(new Blob(['\uFEFF',chartCsv(rows)],{type:'text/csv;charset=utf-8'})),link=document.createElement('a')
 link.href=url;link.download='cluskit-measurements.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}

const faultKeys=['nhc','oob_alert','network','service','other'] as const
export interface TrendChartData {
 buckets:{start:number;end:number;observed_until:number;total_nodes:number;unknown_nodes:number;
  in_service_percent:number|null;fault_segments:Record<typeof faultKeys[number],number>}[]
}
export function trendPlots(data:TrendChartData):{health:Plot;faults:Plot}{
 const labels=(b:TrendChartData['buckets'][number])=>new Date(b.start).toISOString()
 const rows=data.buckets.filter(b=>Number.isSafeInteger(b.start)&&b.start>=0&&b.start<=8_640_000_000_000_000)
 const health:Plot={kind:'line',title:'计算节点在役率',xLabel:'时间',xType:'number',timeAxis:true,yLabel:'在役率',unit:'%',
  series:[{label:'在役率',points:rows.map(b=>({x:b.start,label:labels(b),
   value:b.total_nodes>0&&b.unknown_nodes===0&&b.in_service_percent!==null&&b.in_service_percent>=0&&b.in_service_percent<=100?b.in_service_percent:null}))}]}
 const faults:Plot={kind:'bar',title:'故障分类',xLabel:'时间',xType:'number',timeAxis:true,stacked:true,yLabel:'已记录故障',unit:'项',
  series:faultKeys.map(key=>({label:metricLabels[key]!,points:rows.map(b=>{
   const n=b.fault_segments?.[key]
   return {x:b.start,label:labels(b),value:Number.isSafeInteger(n)&&n>=0&&b.observed_until>b.start?n:null}
  })}))}
 return {health,faults}
}
