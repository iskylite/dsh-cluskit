import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat,open,realpath} from 'node:fs/promises'
import {isAbsolute,join,sep} from 'node:path'
import {isIP} from 'node:net'
import {record} from './coverage.ts'

export interface OriginalSelector {
 id:string;generation:string;sequence:number;benchmark:string;item:number;step:number;nodes:string[];
 group?:number;pair?:string[];deviceIndex?:string
}
const cap=262144,indexCap=4*1024*1024
const pos=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0
export function sameEndpoint(input:unknown,expected:string){
 if(typeof input!=='string'||input.length>250||/[\s\x00-\x1f\x7f]/u.test(input))return false
 const raw=input.slice(input.lastIndexOf('@')+1)
 const address=isIP(raw)?raw:/^\[([^\]]+)\](?::[0-9]{1,5})?$/u.exec(raw)?.[1]??/^([0-9.]+):[0-9]{1,5}$/u.exec(raw)?.[1]
 if(!address)return false
 if(isIP(address)===6&&isIP(expected)===6)return new URL('http://['+address+']/').hostname===new URL('http://['+expected+']/').hostname
 return address===expected
}
export const sameParts=(x:unknown,y:readonly string[])=>Array.isArray(x)&&x.length===y.length&&x.every((v,i)=>sameEndpoint(v,y[i]!))
const digest=(x:Buffer)=>createHash('sha256').update(x).digest('hex')

async function privateFile(p:string,max:number,range?:{offset:number;size:number}){
 const fd=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const s=await fd.stat()
  if(!s.isFile()||s.nlink!==1||s.uid!==process.geteuid?.()||(s.mode&0o077))throw Error('untrusted_benchmark_original')
  const offset=range?.offset??0,len=range?.size??s.size
  if(len<1||len>max||offset>s.size-len)throw Error('untrusted_benchmark_original')
  const bytes=Buffer.alloc(len);let total=0
  while(total<len){const {bytesRead}=await fd.read(bytes,total,len-total,offset+total);if(!bytesRead)throw Error('unstable_benchmark_original');total+=bytesRead}
  const after=await fd.stat()
  if(after.ino!==s.ino||after.size!==s.size||after.mtimeMs!==s.mtimeMs||after.ctimeMs!==s.ctimeMs)throw Error('unstable_benchmark_original')
  return bytes
 }finally{await fd.close()}
}
async function safeDirs(root:string,parts:readonly string[]){
 let cur=root
 for(const part of parts){
  cur=join(cur,part);const s=await lstat(cur)
  if(!s.isDirectory()||s.uid!==process.geteuid?.()||(s.mode&0o077)||await realpath(cur)!==cur)throw Error('untrusted_benchmark_archive')
 }
 return cur
}
/** Reads the stock benchmark-owned sealed RawLogStore, never a user upload,
 * text in a model reply or a synthetic task_artifacts execution_events page. */
export async function nativeOriginals(taskRoot:string,jobId:string,selectors:readonly OriginalSelector[]){
 const result=new Map<string,Buffer>()
 if(!selectors.length)return result
 const root=await realpath(taskRoot)
 let task='',state='',index:Record<string,unknown>|null,manifest:Record<string,unknown>|null
 try{task=await safeDirs(root,[jobId]);state=await safeDirs(task,['.state'])
  manifest=record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await privateFile(join(state,'bench-result-rows.json'),16*1024))))
  index=record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await privateFile(join(state,'benchmark-logs.json'),indexCap))))
 }catch{return result}
 if(!index||!manifest||manifest.version!==1||manifest.task_id!==jobId||!pos(manifest.last_sequence)||
    !pos(manifest.delivered_through)||manifest.delivered_through>manifest.last_sequence)return result
 const raw=Object.values(index).flatMap(v=>{const r=record(v),m=record(r?.meta);return r&&m?[{r,m}]:[]})
 let total=0
 for(const x of selectors){
  if(manifest.generation!==x.generation||x.sequence<1||x.sequence>manifest.last_sequence)continue
  const candidates=raw.filter(({m})=>m.task_id===jobId&&(m.generation===undefined||m.generation===jobId)&&m.benchmark===x.benchmark&&
   (m.item??0)===x.item&&(m.step??0)===x.step&&
   (x.pair?sameParts(m.pair,x.pair):sameParts(m.nodes,x.nodes))&&
   (x.group===undefined?(m.group??0)===0:m.group===x.group)&&(x.deviceIndex===undefined?!m.dcu:m.dcu===x.deviceIndex)&&
   (!x.group||m.grouped===true&&m.launcher===true)&&m.internal!==true&&!m.rank)
  if(candidates.length!==1)continue
  const {r}=candidates[0]!,rel=r.path,offset=r.offset??0,size=r.size,sha=r.sha256
  if(typeof rel!=='string'||isAbsolute(rel)||rel.includes('\\')||rel.length>1024||!pos(offset)||!pos(size)||size===0||size>cap||
     total+size>4*1024*1024||typeof sha!=='string'||!/^[0-9a-f]{64}$/u.test(sha))continue
  const parts=rel.split(sep)
  if(parts.some(p=>!p||p==='.'||p==='..'||/[\x00-\x1f\x7f]/u.test(p))||!parts.at(-1)!.endsWith('.log'))continue
  try{
   const dir=await safeDirs(task,parts.slice(0,-1)),bytes=await privateFile(join(dir,parts.at(-1)!),cap,{offset,size})
   if(digest(bytes)===sha){result.set(x.id,bytes);total+=bytes.length}
  }catch{/* An unavailable original remains unavailable; the observation is still historical. */}
 }
 return result
}
