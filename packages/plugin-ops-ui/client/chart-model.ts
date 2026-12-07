// Port of Clusclaw/web/src/assistantCharts.ts; local view models only, not external chart catalogs.
type Common={title:string;xLabel:string;yLabel:string;unit:string}
export type PlotPoint={x:number;label?:string;value:number|null}
export type Plot=Common&{kind:'line'|'scatter'|'bar';xType:'number'|'category';xUnit?:string;timeAxis?:boolean;stacked?:boolean;series:{label:string;unit?:string;points:PlotPoint[]}[]}
export type Heatmap=Common&{kind:'heatmap';rows:string[];columns:string[];cells:(number|null)[][];reachable?:(boolean|null)[][]}
export type ChartModel=Plot|Heatmap
// Deliberately finite display-only conversion table: precision, bit/byte, FLOPs vs rates,
// binary vs decimal prefixes and unknown vendor units must never be silently conflated.
const units=new Map<string,{family:string;factor:number}>()
function family(name:string,values:Record<string,number>){for(const [k,factor] of Object.entries(values))units.set(k,{family:name,factor})}
family('time',{ns:1,us:1000,'µs':1000,'μs':1000,ms:1000000,s:1000000000})
const bytes={B:1,kB:1e3,KB:1e3,MB:1e6,GB:1e9,TB:1e12,KiB:1024,MiB:2**20,GiB:2**30,TiB:2**40}
family('bytes',{...bytes,bytes:1})
family('bytes_per_second',{...Object.fromEntries(Object.entries(bytes).map(([k,f])=>[k+'/s',f])),'GB/sec':1e9})
family('bits_per_second',{'Gb/s':1e9,'Gb/sec':1e9})
family('flops',{'FLOP/s':1,FLOPS:1,'kFLOP/s':1e3,kFLOPS:1e3,KFLOPS:1e3,'MFLOP/s':1e6,MFLOPS:1e6,'GFLOP/s':1e9,GFLOPS:1e9,'TFLOP/s':1e12,TFLOPS:1e12,'PFLOP/s':1e15,PFLOPS:1e15})
family('integer_ops',{GOPS:1e9,TOPS:1e12})
export function compatibleUnits(a:string,b:string){return a===b||!!units.get(a)&&units.get(a)?.family===units.get(b)?.family}
export function displayUnits(base:string){
  const entry=units.get(base);if(!entry)return [base]
  const seen=new Set<number>([entry.factor])
  return [base,...[...units].flatMap(([k,v])=>{if(v.family!==entry.family||seen.has(v.factor))return [];seen.add(v.factor);return [k]})]
}
export function convertUnit(value:number|null,from:string,to:string):number|null{
  if(value===null||!Number.isFinite(value)||!compatibleUnits(from,to))return null
  if(from===to)return value
  const v=value*(units.get(from)!.factor/units.get(to)!.factor)
  return Number.isFinite(v)&&(v!==0||value===0)?v:null
}
