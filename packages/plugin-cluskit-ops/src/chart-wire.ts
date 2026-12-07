// Native result observations that are useful for display, not for acceptance.
// Source binding, request/job/result identity, and frozen scope are checked by the caller.
const obj=(x:unknown):Record<string,unknown>|null=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null
const tok=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9 .:_/+()-]{0,127}$/u.test(x)
const unitName=(x:unknown):x is string=>tok(x)||x==='μs'||x==='µs'
const fieldKeys=['fraction_pct','column','iteration_step','size_bytes','placement','count','datatype','reduction','root','function','statistic','precision','direction'] as const
const matrixKeys=['DeviceHeaders','BidirectionalMatrix','UnidirectionalMatrix','InterDeviceAccessMatrix','InterDeviceNumaMatrix'] as const
const endpoint=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9_.:@%+\[\]-]{1,200}$/u.test(x)
const card=(x:unknown):string|number|null=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<2048?x:tok(x)?x:null
export function chartWire(data:Record<string,unknown>,row:Record<string,unknown>){
 if(row.status!=='succeeded'&&row.status!=='failed')return null
 const extract=obj(row.metrics),details=obj(extract?.details),metrics=obj(data.metrics)
 const observations:unknown[]=[]
 const raw=Array.isArray(data.observations)?data.observations:[]
 if(raw.length<=4096)for(const observation of raw){
  const o=obj(observation),d=obj(o?.dimensions)
  if(!o||!tok(o.metric)||!unitName(o.unit)||typeof o.value!=='number'||!Number.isFinite(o.value)||o.value<0)continue
  const dimensions:Record<string,string|number>=Object.create(null)
  for(const key of fieldKeys){
   const v=d?.[key]
   if(typeof v==='number'&&(Number.isSafeInteger(v)||key==='fraction_pct'&&Number.isFinite(v)&&v>=0&&v<=100)||tok(v)||key==='root'&&(v==='-'||v==='n/a'))dimensions[key]=v as number|string
  }
  observations.push({metric:o.metric,unit:o.unit,value:o.value,dimensions})
 }
 const matrices:Record<string,string>=Object.create(null)
 for(const key of matrixKeys){
  const val=details?.[key]
  if(typeof val==='string'&&val.length<=262144)matrices[key]=val
 }
 const warnings:string[]=[]
 if(data.observation_error||raw.length>4096)warnings.push('生产者明细不完整；只显示取得的实测数据。')
 if(Array.isArray(data.missing_functions)){
  const names=data.missing_functions.filter(x=>['Copy','Scale','Add','Triad','Mul','Dot'].includes(String(x)))
  if(names.length)warnings.push('STREAM 未取得 '+[...new Set(names)].join('、')+' 的观测。')
 }
 const fields=obj(extract?.fields),scalars:Record<string,number>=Object.create(null)
 for(const key of ['Rmax','Rpeak','Time','GEMM','Performance','Copy','Scale','Add','Triad','Mul','Dot']){
  const n=fields?.[key]??metrics?.[key]
  if(typeof n==='number'&&Number.isFinite(n)&&n>=0)scalars[key]=n
 }
 const c=obj(metrics?.Card),cardName=card(c?.index??c?.id??c?.name??metrics?.Card)
 const rawResidual=metrics?.Residual,extractResidual=extract?.residual
 // Go omits zero numeric residual; an explicit metrics field remains valid including 0.
 const residual=typeof rawResidual==='string'&&/^\d[\d.eE+-]{0,63}$/u.test(rawResidual)?Number(rawResidual):
   typeof rawResidual==='number'?rawResidual:typeof extractResidual==='number'?extractResidual:null
 const variant=extract?.variant??metrics?.['T/V']
 const receipt={observations,matrices,scalars,warnings,device:tok(row.device)?row.device:null,card:cardName,
  unit:unitName(extract?.unit)?extract.unit:unitName(metrics?.Unit)?metrics.Unit:null,variant:tok(variant)?variant:null,
  residual:residual!==null&&Number.isFinite(residual)&&residual>=0?residual:null,
  reason:extract?.reason==='BENCHMARK_RESIDUAL_ERROR'?'residual_failed':null,
  explicitScope:Array.isArray(data.nodes)?data.nodes.filter(endpoint).slice(0,1024):[],
 }
 const json=JSON.stringify(receipt)
 if(json.length>262144)return JSON.stringify({...receipt,observations:[],matrices:{},warnings:[...warnings,'观测超出图表读取上限，未截取部分结果。']})
 return json
}
