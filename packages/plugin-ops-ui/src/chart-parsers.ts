// Deterministic view projection, separate from benchmark acceptance. Source
// archives are already identity- and SHA-bound before these parsers see bytes.
import type {ChartPoint} from './chart-contract.ts'

const number='[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?'
export const measuredNumber=(v:unknown)=>{
 if(typeof v==='string'&&v.length<=64&&new RegExp('^'+number+'$','u').test(v))v=Number(v)
 return typeof v==='number'&&Number.isFinite(v)&&v>=0?v:null
}
const exactInt=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
const formalFinal=new RegExp('^W[RC][A-Za-z0-9]+\\s+(?:[^ \\t]+\\s+)?([1-9][0-9]*)\\s+[1-9][0-9]*\\s+[1-9][0-9]*\\s+[1-9][0-9]*\\s+'+number+'\\s+'+number+'$')
const kv='\\s*[:=]\\s*'
const hplKeyed=new RegExp('^(?:step'+kv+'(\\d+)\\s+)?(?:column'+kv+'(\\d+)\\s+)?fraction'+kv+'('+number+')\\s*%\\s+([MGT])flop(?:s|/s)'+kv+'('+number+')(?:\\s+time'+kv+number+'(?:\\s+step_time'+kv+number+')?)?$','iu')
export function hplLines(text:string){
 const output:{metric:string;unit:string;phase:number;point:ChartPoint}[]=[]
 let formal=false,warming=false,pending:string[]=[],width=0,last=-1,phase=1
 for(const line of text.split(/\r?\n/u).map(x=>x.trim())){
  const n=/^N\s*:\s*(\d+(?:\s+\d+)*)$/u.exec(line)
  if(n){pending=n[1]!.split(/\s+/u).slice(0,-1);formal=!pending.length;width=0;continue}
  if(/^(?:begin(?:ning)?\s+warm[- ]?up|warming\s+up|warm[- ]?up(?:\s+(?:begin|start)(?:ning|ed)?)?)[ .:!]*$/iu.test(line)){
   warming=true;width=0;continue
  }
  if(/^(?:end\s+(?:of\s+)?warm[- ]?up|warm[- ]?up\s+(?:done|complete[d]?|end(?:ed)?|finish(?:ed)?))[ .:!]*$/iu.test(line)){
   warming=false;formal=!pending.length;width=0;continue
  }
  if(warming)continue
  const final=formalFinal.exec(line)
  if(final){if(pending.length&&pending[0]===final[1]){pending.shift();formal=!pending.length}else if(formal)formal=false;width=0;continue}
  if(!formal)continue
  const add=(x:number, value:number, metric:string, unit:string,label?:string)=>{
   if(output.length<8192)output.push({metric,unit,phase,point:{x,value,...(label?{label}:{})}})
  }
  if(line.startsWith('%')){
   const header=line.replace(/\s+/gu,' ')
   width=header==='% | Column | Step Time (s) | Overall GFLOPS'?4:
    header.startsWith('% | Column | Step Time (s) || DGEMM GFLOPS ||')&&header.endsWith('| Step GFLOPS | Overall GFLOPS')?13:0
   continue
  }
  const keyed=hplKeyed.exec(line)
  if(keyed){
   const pc=measuredNumber(keyed[3]),v=measuredNumber(keyed[5]),step=keyed[1]&&Number(keyed[1]),column=keyed[2]&&Number(keyed[2])
   if(pc===null||pc>100||v===null||step&&!exactInt(step)||column&&!exactInt(column))continue
   if(pc<last)phase++;last=pc
   add(pc,v,'Throughput',keyed[4]!.toUpperCase()+'FLOPS',[column!==undefined?'列 '+column:'',step!==undefined?'步 '+step:''].filter(Boolean).join(' · '));continue
  }
  if(!width)continue
  const cells=line.split('|').map(x=>x.trim())
  if(cells.length!==width||!cells[0]!.endsWith('%'))continue
  const pc=measuredNumber(cells[0]!.slice(0,-1)),time=measuredNumber(cells[2]),overall=measuredNumber(cells.at(-1)),column=Number(cells[1])
  if(pc===null||pc>100||!/^\d+$/u.test(cells[1]!)||!exactInt(column)||time===null||overall===null||
    cells.slice(3,-1).some(x=>x!==''&&measuredNumber(x)===null))continue
  if(pc<last)phase++;last=pc
  const label='列 '+column
  add(pc,overall,'FactorizationThroughput','GFLOPS',label)
  const step=width===13?measuredNumber(cells.at(-2)):null
  if(step!==null)add(pc,step,'StepThroughput','GFLOPS',label)
 }
 return output
}

export function osuLines(text:string){
 const lines=text.split(/\r?\n/u)
 const header=lines.findIndex((line,i)=>/^\s*#\s*Size\b/u.test(line)&&lines.slice(0,i).some(x=>/^\s*#\s*OSU\s/iu.test(x)))
 if(header<0)return null
 const title=lines[header]!,latency=/Latency\s*\(us\)|Overall\s*\(us\)/iu.test(title),bandwidth=/\bMB\/s\b/iu.test(title)
 if(latency===bandwidth)return null
 const points:ChartPoint[]=[]
 for(const line of lines.slice(header+1)){
  if(!line.trim()&&!points.length)continue
  const row=/^\s*(\d+)\s+([0-9.eE+-]+)(?:\s+[0-9.eE+-]+)*\s*$/u.exec(line)
  if(!row)break
  const x=Number(row[1]),value=measuredNumber(row[2])
  if(!exactInt(x)||value===null||points.length&&x<=points.at(-1)!.x||points.length>=4096)return null
  points.push({x,value})
 }
 return points.length?{metric:latency?'Latency':'Bandwidth',unit:latency?'us':'MB/s',points}:null
}

export function streamLines(text:string){
 const output:{metric:string;unit:string;stat?:string;value:number}[]=[]
 for(const match of text.matchAll(/^[ \t]*(Copy|Scale|Add|Triad|Mul|Dot):[ \t]+([0-9.eE+-]+)[ \t]+([0-9.eE+-]+)[ \t]+([0-9.eE+-]+)[ \t]+([0-9.eE+-]+)[ \t]*\r?$/gmu)){
  const name=match[1]!,v=match.slice(2).map(measuredNumber)
  const [bw,avg,min,max]=v
  if(bw==null||avg==null||min==null||max==null||min>avg||avg>max)continue
  output.push({metric:name,unit:'MB/s',value:bw},...([['avg',avg],['min',min],['max',max]] as const).map(([stat,value])=>({metric:name+' 时长',unit:'s',stat,value})))
 }
 return output.length<=24?output:[]
}
