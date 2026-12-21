import {readFileSync,statSync} from 'node:fs'
import {isAbsolute,resolve,sep} from 'node:path'
import {zstdDecompressSync} from 'node:zlib'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {STREAM_OPERATORS,type DockBenchProjection,type DockRawLogSource,type DockStreamCardRow,type StreamOperatorName} from './dock-contract.ts'

function extractStreamOperators(sources:Record<string,unknown>[]):{operators:Partial<Record<StreamOperatorName,number>>;rmaxGBs?:number;rmaxOp?:StreamOperatorName}{
 const operators:Partial<Record<StreamOperatorName,number>>={}
 let rmaxGBs:number|undefined
 let rmaxOp:StreamOperatorName|undefined
 for(const src of sources){
  for(const op of STREAM_OPERATORS){
   if(operators[op]!==undefined)continue
   const raw=src[op]
   const val=typeof raw==='number'?raw:typeof raw==='string'?Number(raw):NaN
   if(Number.isFinite(val)&&val>0){
    operators[op]=val
    if(rmaxGBs===undefined||val>rmaxGBs){rmaxGBs=val;rmaxOp=op}
   }
  }
 }
 return {operators,...(rmaxGBs!==undefined?{rmaxGBs}:{}),...(rmaxOp!==undefined?{rmaxOp}:{})}
}

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]

export interface RawMcpCallRow {
 call_id?:unknown
 tool_name?:unknown
 public_name?:unknown
 args_redacted_json?:unknown
 preview_text?:unknown
 archive_rel_path?:unknown
 truncated?:unknown
 status?:unknown
 duration_ms?:unknown
 created_at?:unknown
}

export interface ParsedClusbenchTables {
 streamCards:DockStreamCardRow[]
 hplRounds:Array<{round:number;node:string;gflops:number;residualText:string;passed:boolean}>
 gemmRows:Array<{precision:'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8';tflops:number;baseline?:number;passed:boolean}>
}

export interface V2BenchExtraction {
 mode:DockBenchProjection['mode']
 routingTier:'L1'|'L2'|'L3'
 requestedMetrics:string[]
 hplSingle?:DockBenchProjection['hplSingle']
 streamCards:DockStreamCardRow[]
 streamOps:NonNullable<DockBenchProjection['streamOps']>
 gemmRows:NonNullable<DockBenchProjection['gemmRows']>
 rcclSweep:NonNullable<DockBenchProjection['rcclSweep']>
 osuPt2Pt:NonNullable<DockBenchProjection['osuPt2Pt']>
 osuColl:NonNullable<DockBenchProjection['osuColl']>
 ibPerf:NonNullable<DockBenchProjection['ibPerf']>
 hslMatrices:NonNullable<DockBenchProjection['hslMatrices']>
 rocmMatrices:NonNullable<DockBenchProjection['rocmMatrices']>
 deepEpRows:NonNullable<DockBenchProjection['deepEpRows']>
 otherCases:NonNullable<DockBenchProjection['otherCases']>
 rawLogs:DockRawLogSource[]
 hasData:boolean
}

const MAX_ARCHIVE_BYTES=512*1024

function readSafeArchive(relPath:unknown):string{
 if(typeof relPath!=='string'||!relPath.trim()||isAbsolute(relPath)||relPath.includes('\0'))return ''
 try{
  const root=resolve(resolveDshHome())
  const candidate=resolve(root,relPath)
  if(!candidate.startsWith(root+sep))return ''
  const st=statSync(candidate)
  if(!st.isFile()||st.size<=0||st.size>MAX_ARCHIVE_BYTES)return ''
  if(candidate.endsWith('.zst')){
   const buf=zstdDecompressSync(readFileSync(candidate))
   if(buf.byteLength>MAX_ARCHIVE_BYTES*4)return ''
   return buf.toString('utf8')
  }
  return readFileSync(candidate,'utf8')
 }catch{
  return ''
 }
}

/** Return full archived MCP output (decompressing .json.zst when present), falling back to preview_text. */
export function loadMcpCallText(row:RawMcpCallRow):string{
 const preview=typeof row.preview_text==='string'?row.preview_text:''
 if(row.archive_rel_path){
  const full=readSafeArchive(row.archive_rel_path)
  if(full.length>=preview.length)return full
 }
 return preview
}

function tryParseJson(raw:string):unknown{
 const t=raw.trim()
 if(!t||(t[0]!=='{'&&t[0]!=='['))return undefined
 try{return JSON.parse(t) as unknown}catch{return undefined}
}

/** Unwrap MCP JSON envelopes (structuredContent.command_results[].data.output, content[].text, bench_run). */
export function unwrapMcpResultTexts(raw:string):{texts:string[];objects:Record<string,unknown>[]}{
 const texts:string[]=[]
 const objects:Record<string,unknown>[]=[]
 const seenTexts=new Set<string>()
 const pushText=(s:unknown)=>{
  if(typeof s!=='string')return
  const t=s.trim()
  if(!t||seenTexts.has(t))return
  seenTexts.add(t)
  texts.push(t)
 }
 const visit=(val:unknown,depth:number)=>{
  if(depth>4||val===null||val===undefined)return
  if(typeof val==='string'){
   pushText(val)
   const parsed=tryParseJson(val)
   if(parsed!==undefined)visit(parsed,depth+1)
   return
  }
  if(Array.isArray(val)){
   for(const item of val)visit(item,depth+1)
   return
  }
  if(typeof val!=='object')return
  const obj=val as Record<string,unknown>
  objects.push(obj)
  if(obj.structuredContent!==undefined)visit(obj.structuredContent,depth+1)
  if(Array.isArray(obj.command_results)){
   for(const cr of obj.command_results){
    if(!cr||typeof cr!=='object')continue
    const rec=cr as Record<string,unknown>
    const data=rec.data&&typeof rec.data==='object'?rec.data as Record<string,unknown>:undefined
    if(data){
     if(typeof data.output==='string')pushText(data.output)
     if(typeof data.stdout==='string')pushText(data.stdout)
     if(typeof data.stderr==='string')pushText(data.stderr)
     if(typeof data.result==='string')pushText(data.result)
     else if(data.result&&typeof data.result==='object')visit(data.result,depth+1)
     if(data.metrics&&typeof data.metrics==='object')objects.push(data.metrics as Record<string,unknown>)
     if(data.table!==undefined)visit(data.table,depth+1)
     if(Array.isArray(data.results))visit(data.results,depth+1)
     if(Array.isArray(data.rows))visit(data.rows,depth+1)
     if(Array.isArray(data.cards))visit(data.cards,depth+1)
     if(data.event==='BASE_BENCH_STEP')objects.push(rec)
    }
    if(typeof rec.output==='string')pushText(rec.output)
   }
  }
  if(Array.isArray(obj.content)){
   for(const blk of obj.content){
    if(!blk||typeof blk!=='object')continue
    const b=blk as Record<string,unknown>
    if(typeof b.text==='string')visit(b.text,depth+1)
   }
  }
  if(typeof obj.output==='string')pushText(obj.output)
  if(typeof obj.stdout==='string')pushText(obj.stdout)
  if(obj.Details&&typeof obj.Details==='object')visit(obj.Details,depth+1)
 }
 if(raw.trim()){
  const parsed=tryParseJson(raw)
  if(parsed!==undefined){
   visit(parsed,0)
   if(!texts.length)pushText(raw)
  }else{
   pushText(raw)
  }
 }
 return {texts,objects}
}

function parseNumberWithUnit(raw:string,target:'GB/s'|'GFLOPS'|'TFLOPS'):number|undefined{
 const m=raw.replaceAll(',','').match(/(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(TB\/s|GB\/s|GiB\/s|MB\/s|MiB\/s|KB\/s|TFLOP\/?s|GFLOP\/?s|MFLOP\/?s|%|s)?/i)
 if(!m)return undefined
 const n=Number(m[1])
 if(!Number.isFinite(n))return undefined
 const unit=(m[2]??'').toLowerCase()
 if(target==='GB/s'){
  if(unit==='tb/s')return n*1000
  if(unit==='mb/s'||unit==='mib/s')return n/1000
  if(unit==='kb/s')return n/1_000_000
  return n
 }
 if(target==='TFLOPS'){
  if(unit.startsWith('gflop'))return n/1000
  if(unit.startsWith('mflop'))return n/1_000_000
  return n
 }
 if(unit.startsWith('tflop'))return n*1000
 if(unit.startsWith('mflop'))return n/1000
 return n
}

function parsePct(raw:string):number|undefined{
 const m=raw.replaceAll(',','').match(/(-?\d+(?:\.\d+)?)\s*%?/)
 if(!m)return undefined
 const n=Number(m[1])
 return Number.isFinite(n)?n:undefined
}

function isPassState(raw:string,defaultOk=true):boolean{
 const s=raw.trim().toLowerCase()
 if(!s)return defaultOk
 if(/(?:fail|err|timeout|abort|invalid|异常|失败|未通过)/u.test(s))return false
 if(/(?:pass|ok|success|succeeded|done|完成|通过|达标|^0$)/u.test(s))return true
 return defaultOk
}

function splitTableCells(line:string):string[]{
 const trimmed=line.trim()
 if(trimmed.includes('|')||trimmed.includes('│')){
  return trimmed
   .replace(/^[|│]+/u,'')
   .replace(/[|│]+$/u,'')
   .split(/[|│]/u)
   .map(c=>c.trim())
 }
 return trimmed.split(/\t+|\s{2,}/u).map(c=>c.trim()).filter(Boolean)
}

function isSeparatorLine(line:string):boolean{
 const t=line.trim()
 if(!t)return true
 return /^[|+\-─═━┬┴┼┌┐└┘├┤\s:]+$/u.test(t)
}

/** Parse clusbench tabular output (Markdown pipe, Unicode box, or multi-space delimited). */
export function parseClusbenchTable(text:string,defaultOk=true):ParsedClusbenchTables{
 const streamCards:DockStreamCardRow[]=[]
 const hplRounds:ParsedClusbenchTables['hplRounds']=[]
 const gemmRows:ParsedClusbenchTables['gemmRows']=[]
 const seenStream=new Set<string>()
 const seenGemm=new Set<string>()
 const lines=text.split(/\r?\n/u)
 let cols:{
  node:number;benchmark:number;device:number;step:number;
  rmax:number;rpeak:number;efficiency:number;state:number;message:number
 }|null=null
 let lastNode=''
 let lastBenchmark=''
 for(const rawLine of lines){
  const line=rawLine.trim()
  if(!line||isSeparatorLine(line))continue
  const cells=splitTableCells(line)
  if(cells.length<3)continue
  const lowerCells=cells.map(c=>c.toLowerCase())
  const nodeIdx=lowerCells.findIndex(c=>/^(?:node|host|节点)$/u.test(c))
  const benchIdx=lowerCells.findIndex(c=>/^(?:benchmark|bench|case|test|测项)$/u.test(c))
  const devIdx=lowerCells.findIndex(c=>/^(?:device|dev|card|gpu|dcu|卡|设备)$/u.test(c))
  const rmaxIdx=lowerCells.findIndex(c=>/^(?:rmax|actual|bandwidth|bw|实测|result)$/u.test(c)||c.includes('rmax'))
  if((nodeIdx>=0||benchIdx>=0||devIdx>=0)&&rmaxIdx>=0){
   cols={
    node:nodeIdx,
    benchmark:benchIdx,
    device:devIdx,
    step:lowerCells.findIndex(c=>/^(?:step|round|iter|轮次|步骤)$/u.test(c)),
    rmax:rmaxIdx,
    rpeak:lowerCells.findIndex(c=>c.includes('rpeak')||/^(?:peak|baseline|峰值|基线)$/u.test(c)),
    efficiency:lowerCells.findIndex(c=>c.includes('eff')||c.includes('效率')||c.includes('ratio')),
    state:lowerCells.findIndex(c=>/^(?:state|status|result|状态|结果)$/u.test(c)&&lowerCells.indexOf(c)!==rmaxIdx),
    message:lowerCells.findIndex(c=>/^(?:msg|message|note|detail|备注|说明)$/u.test(c)),
   }
   lastNode=''
   lastBenchmark=''
   continue
  }
  if(!cols)continue
  if(cells.length<=cols.rmax)continue
  const node=(cols.node>=0?cells[cols.node]:'')||lastNode||'node'
  const benchRaw=(cols.benchmark>=0?cells[cols.benchmark]:'')||lastBenchmark||''
  if(cols.node>=0&&cells[cols.node])lastNode=cells[cols.node]!
  if(cols.benchmark>=0&&cells[cols.benchmark])lastBenchmark=cells[cols.benchmark]!
  const device=cols.device>=0?(cells[cols.device]??''):''
  const stepRaw=cols.step>=0?(cells[cols.step]??''):''
  const stepNum=stepRaw&&/^\d+$/u.test(stepRaw.replace(/^[rRsS]/u,''))?Number(stepRaw.replace(/^[rRsS]/u,'')):undefined
  const rmaxRaw=cells[cols.rmax]??''
  const rpeakRaw=cols.rpeak>=0?(cells[cols.rpeak]??''):''
  const effRaw=cols.efficiency>=0?(cells[cols.efficiency]??''):''
  const stateRaw=cols.state>=0?(cells[cols.state]??''):''
  const msgRaw=cols.message>=0?(cells[cols.message]??''):''
  const passed=isPassState(stateRaw,defaultOk)
  const benchLower=benchRaw.toLowerCase()
  const isStream=/stream/i.test(benchLower)||(!benchLower&&/dcu|card|gpu/i.test(device))
  if(isStream){
   const rmaxGBs=parseNumberWithUnit(rmaxRaw,'GB/s')
   if(rmaxGBs===undefined||rmaxGBs<=0)continue
   const rpeakGBs=rpeakRaw?parseNumberWithUnit(rpeakRaw,'GB/s'):undefined
   let efficiencyPct=effRaw?parsePct(effRaw):undefined
   if(efficiencyPct!==undefined&&efficiencyPct>0&&efficiencyPct<=1.5&&!effRaw.includes('%'))efficiencyPct=Number((efficiencyPct*100).toFixed(2))
   if(efficiencyPct===undefined&&rpeakGBs&&rpeakGBs>0)efficiencyPct=Number((rmaxGBs/rpeakGBs*100).toFixed(2))
   const devLabel=device||`card-${streamCards.length}`
   const dedupKey=`${node}|${devLabel}|${stepNum??''}`
   if(!seenStream.has(dedupKey)){
    seenStream.add(dedupKey)
    streamCards.push({
     node,
     device:devLabel,
     ...(stepNum!==undefined?{step:stepNum}:{}),
     rmaxGBs,
     ...(rpeakGBs!==undefined&&rpeakGBs>0?{rpeakGBs}:{}),
     ...(efficiencyPct!==undefined?{efficiencyPct}:{}),
     passed,
     ...(msgRaw?{message:msgRaw}:{}),
    })
   }
  }else if(/hpl/i.test(benchLower)){
   const gflops=parseNumberWithUnit(rmaxRaw,'GFLOPS')
   if(gflops===undefined||gflops<=0)continue
   hplRounds.push({round:stepNum??hplRounds.length+1,node,gflops,residualText:msgRaw||'—',passed})
  }else if(/gemm/i.test(benchLower)){
   const precMatch=`${benchRaw} ${device}`.match(/\b(FP64|FP32|TF32|FP16|BF16|FP8|INT8)\b/i)
   const tflops=parseNumberWithUnit(rmaxRaw,'TFLOPS')
   if(precMatch&&tflops!==undefined&&tflops>0){
    const precision=precMatch[1]!.toUpperCase() as 'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
    if(!seenGemm.has(precision)){
     seenGemm.add(precision)
     const baseline=rpeakRaw?parseNumberWithUnit(rpeakRaw,'TFLOPS'):undefined
     gemmRows.push({precision,tflops,...(baseline!==undefined&&baseline>0?{baseline}:{}),passed})
    }
   }
  }
 }
 return {streamCards,hplRounds,gemmRows}
}

export function inferRequestedMetrics(titleAndPrompt:string,toolArgs:readonly string[]):string[]{
 const combined=`${titleAndPrompt} ${toolArgs.join(' ')}`.toLowerCase()
 const out=new Set<string>()
 if(/\b(?:dcu_stream|cpu_stream|stream)\b/u.test(combined)||/显存带宽|内存带宽/u.test(combined))out.add('stream')
 if(/\bhpl_?mp\b|联机\s*hpl/u.test(combined))out.add('mp')
 if(/\bhpl\b/u.test(combined)&&!(/\bhpl_?mp\b|联机\s*hpl/u.test(combined)&&!/单机/u.test(combined)))out.add('hpl')
 if(/\bgemm|dgemm|sgemm|hgemm\b/u.test(combined))out.add('gemm')
 if(/\brccl\b/u.test(combined)){
  if(/gradient|scaling|梯度|扩展/u.test(combined))out.add('scaling')
  else out.add('sweep')
 }
 if(/\bhsl\b/u.test(combined))out.add('hsl')
 if(/\brocm[_-]?bw|rocm-bandwidth-test\b/u.test(combined))out.add('rocm')
 if(/\bosu\b/u.test(combined)){
  if(/coll|allreduce|allgather|alltoall|broadcast|bcast|barrier|集合/u.test(combined))out.add('coll')
  else out.add('pt2pt')
 }
 if(/\bibperf|ib_write|ib_read\b/u.test(combined))out.add('pt2pt')
 if(/\bdeepep\b/u.test(combined))out.add('deepep')
 if(/\bsmoke[_-]?rdma\b/u.test(combined))out.add('smoke_rdma')
 if(/\binference|单机推理/u.test(combined))out.add('inference')
 if(/\bpd[_-]?分离|pd_split\b/u.test(combined))out.add('pd')
 if(/\btrain|训练算例/u.test(combined))out.add('train')
 return [...out]
}

/**
 * Determine routingTier accurately:
 * - L1 when native bench_run / runc_exec succeeded
 * - L2 when fallback via run+clusbench or skill_* reading occurred
 */
export function determineRoutingTier(calls:readonly RawMcpCallRow[],hasV1Run:boolean):'L1'|'L2'|'L3'{
 let hasNativeSuccess=false
 let hasL2Fallback=false
 for(const c of calls){
  const tn=String(c.tool_name??c.public_name??'')
  const st=String(c.status??'ok').toLowerCase()
  const ok=st!=='failed'&&st!=='error'&&st!=='denied'&&st!=='rejected'
  const argsText=typeof c.args_redacted_json==='string'?c.args_redacted_json:''
  if(ok&&/(?:^|__|_)bench_run$|(?:^|__|_)runc_exec$/i.test(tn)){
   const isHelpOnly=/help_args["']?\s*:\s*true/i.test(argsText)
   if(!isHelpOnly)hasNativeSuccess=true
  }
  if(/skill_/i.test(tn)&&/clusbench|runc|bench/i.test(argsText+tn))hasL2Fallback=true
  if(/(?:^|__|_)run$/i.test(tn)&&/\bclusbench\b/i.test(argsText))hasL2Fallback=true
  if(/skill_/i.test(tn))hasL2Fallback=true
 }
 if(hasNativeSuccess)return 'L1'
 if(hasL2Fallback)return 'L2'
 return hasV1Run?'L1':'L1'
}

export function extractV2BenchProjection(tx:Tx,taskId:string,titleStr:string,hasV1Run:boolean):V2BenchExtraction{
 const mode:DockBenchProjection['mode']=/rccl/i.test(titleStr)?'rccl':/(hsl|osu|ibperf|rocm)/i.test(titleStr)?'network':/(runc|deepep)/i.test(titleStr)?'runc':'compute'
 const rawLogs:DockRawLogSource[]=[]
 const streamCards:DockStreamCardRow[]=[]
 const streamOps:NonNullable<DockBenchProjection['streamOps']>=[]
 const gemmRows:NonNullable<DockBenchProjection['gemmRows']>=[]
 const rcclSweep:NonNullable<DockBenchProjection['rcclSweep']>=[]
 const osuPt2Pt:NonNullable<DockBenchProjection['osuPt2Pt']>=[]
 const osuColl:NonNullable<DockBenchProjection['osuColl']>=[]
 const ibPerf:NonNullable<DockBenchProjection['ibPerf']>=[]
 const hslMatrices:NonNullable<DockBenchProjection['hslMatrices']>=[]
 const rocmMatrices:NonNullable<DockBenchProjection['rocmMatrices']>=[]
 const deepEpRows:NonNullable<DockBenchProjection['deepEpRows']>=[]
 const otherCases:NonNullable<DockBenchProjection['otherCases']>=[]
 const toolArgsList:string[]=[]
 let hplSingle:DockBenchProjection['hplSingle']|undefined
 let calls:RawMcpCallRow[]=[]

 try{
  const runIds=tx.prepare('SELECT execution_session_id FROM run_assignments WHERE task_id=? ORDER BY claimed_at DESC LIMIT 6').all(taskId).map(x=>String(x.execution_session_id)).filter(Boolean)
  if(runIds.length){
   const ph=runIds.map(()=>'?').join(',')
   calls=tx.prepare(`SELECT call_id,tool_name,public_name,args_redacted_json,preview_text,archive_rel_path,truncated,status,duration_ms,created_at FROM mcp_connection_calls WHERE session_id IN (${ph}) ORDER BY rowid DESC LIMIT 24`).all(...runIds) as RawMcpCallRow[]
  }
 }catch{}

 const routingTier=determineRoutingTier(calls,hasV1Run)
 const seenStreamKey=new Set<string>()
 const pushStreamCard=(row:DockStreamCardRow)=>{
  const k=`${row.node}|${row.device}|${row.step??''}`
  if(seenStreamKey.has(k))return
  seenStreamKey.add(k)
  streamCards.push(row)
 }

 for(const c of calls){
  const tn=String(c.tool_name??c.public_name??'')
  const argsText=typeof c.args_redacted_json==='string'?c.args_redacted_json:''
  if(argsText)toolArgsList.push(argsText)
  const callOk=String(c.status??'ok')!=='failed'&&String(c.status??'ok')!=='error'
  const rawText=loadMcpCallText(c)
  if(rawText&&(/bench|stream|rccl|hsl|osu|rocm|runc|hpl|gemm|hy-smi|run$/i.test(tn)||rawText.length>20)){
   rawLogs.push({
    id:String(c.call_id??rawLogs.length),
    label:`${tn||'call'} (${String(c.status??'ok')})`,
    content:rawText.slice(0,4000),
    ...(typeof c.archive_rel_path==='string'&&c.archive_rel_path?{path:c.archive_rel_path}:{}),
   })
  }
  const {texts,objects}=unwrapMcpResultTexts(rawText)
  for(const text of texts){
   const parsed=parseClusbenchTable(text,callOk)
   for(const sc of parsed.streamCards)pushStreamCard(sc)
   if(parsed.hplRounds.length&&!hplSingle){
    const max=parsed.hplRounds.reduce((m,r)=>Math.max(m,r.gflops),0)
    hplSingle={finalGflops:max,unit:'Gflop/s',rounds:parsed.hplRounds}
   }
   for(const gr of parsed.gemmRows){
    if(!gemmRows.some(g=>g.precision===gr.precision))gemmRows.push(gr)
   }
   if(!streamOps.length&&!streamCards.length&&/stream/i.test(tn+titleStr+text)){
    for(const op of ['Copy','Scale','Add','Triad','Fill'] as const){
     const m=text.match(new RegExp(`\\b${op}\\b\\s*[:=]?\\s*([0-9]+(?:\\.[0-9]+)?)\\s*(GB\\/s|MB\\/s)?`,'i'))
     if(m){
      const val=Number(m[1])
      if(Number.isFinite(val))streamOps.push({operator:op,bwGBs:/mb\/s/i.test(m[2]??'')?val/1000:val,passed:callOk})
     }
    }
   }
  }
  for(const j of objects){
   // Live cluskit2-mcp bench_run envelope: command_results[].data.row (card_level: true)
   const crData=j.data&&typeof j.data==='object'?j.data as Record<string,unknown>:undefined
   const crRow=crData?.row&&typeof crData.row==='object'?crData.row as Record<string,unknown>:undefined
   if(crData?.event==='BASE_BENCH_STEP'&&crRow){
    const benchName=String(crRow.benchmark??crData.benchmark??'').toLowerCase()
    const rowMetrics=crRow.metrics&&typeof crRow.metrics==='object'?crRow.metrics as Record<string,unknown>:{}
    const dataMetrics=crData.metrics&&typeof crData.metrics==='object'?crData.metrics as Record<string,unknown>:{}
    const fieldsObj=rowMetrics.fields&&typeof rowMetrics.fields==='object'?rowMetrics.fields as Record<string,unknown>:dataMetrics
    const nodeName=String(crRow.node??j.node??'node').replace(/:\d+$/u,'')
    const devType=String(crRow.device??crData.device??'dcu').toLowerCase()
    const devIdx=fieldsObj.DCU??fieldsObj.dcu??fieldsObj.GPU??fieldsObj.gpu??fieldsObj.card??crData.item_index
    const device=devIdx!==undefined?`${devType}${String(devIdx)}`:`${devType}${streamCards.length}`
    const stepNum=typeof crData.item_index==='number'?crData.item_index+1:undefined
    if(benchName==='stream'){
     const opInfo=extractStreamOperators([fieldsObj,dataMetrics])
     const fallbackRaw=rowMetrics.rmax??rowMetrics.primary??rowMetrics.bandwidth
     const fallbackVal=typeof fallbackRaw==='number'?fallbackRaw:Number(fallbackRaw)
     const rmaxGBs=opInfo.rmaxGBs??fallbackVal
     const rpeakRaw=rowMetrics.rpeak??fieldsObj.Rpeak
     const rpeakGBs=typeof rpeakRaw==='number'?rpeakRaw:Number(rpeakRaw)
     const hasOps=Object.keys(opInfo.operators).length>0
     const effRaw=rowMetrics.efficiency??fieldsObj.Efficiency
     let efficiencyPct=typeof effRaw==='number'?effRaw:Number(effRaw)
     if(Number.isFinite(rmaxGBs)&&Number.isFinite(rpeakGBs)&&rpeakGBs>0&&opInfo.rmaxGBs!==undefined){
      efficiencyPct=Number((rmaxGBs/rpeakGBs*100).toFixed(2))
     }else if(Number.isFinite(efficiencyPct)&&efficiencyPct>0&&efficiencyPct<=1.5){
      efficiencyPct=Number((efficiencyPct*100).toFixed(2))
     }else if((!Number.isFinite(efficiencyPct)||efficiencyPct<=0)&&Number.isFinite(rmaxGBs)&&Number.isFinite(rpeakGBs)&&rpeakGBs>0){
      efficiencyPct=Number((rmaxGBs/rpeakGBs*100).toFixed(2))
     }
     if(Number.isFinite(rmaxGBs)&&rmaxGBs>0){
      pushStreamCard({
       node:nodeName,
       device,
       ...(stepNum!==undefined?{step:stepNum}:{}),
       rmaxGBs,
       ...(opInfo.rmaxOp?{rmaxOp:opInfo.rmaxOp}:{}),
       ...(hasOps?{operators:opInfo.operators}:{}),
       ...(Number.isFinite(rpeakGBs)&&rpeakGBs>0?{rpeakGBs}:{}),
       ...(Number.isFinite(efficiencyPct)&&efficiencyPct>0?{efficiencyPct}:{}),
       passed:isPassState(String(rowMetrics.state??rowMetrics.reason??j.state??''),callOk),
       ...(typeof crData.message==='string'&&crData.message?{message:crData.message}:{}),
      })
     }
    }else if(benchName==='hpl'||benchName==='hplmxp'){
     const gflops=Number(rowMetrics.primary??fieldsObj.Rmax??fieldsObj.Gflops??NaN)
     if(Number.isFinite(gflops)&&gflops>0){
      if(!hplSingle)hplSingle={finalGflops:gflops,unit:String(rowMetrics.unit??'Gflop/s'),rounds:[]}
      hplSingle.finalGflops=Math.max(hplSingle.finalGflops,gflops)
      hplSingle.rounds.push({round:stepNum??hplSingle.rounds.length+1,node:nodeName,gflops,residualText:String(fieldsObj.Residual??rowMetrics.reason??'—'),passed:isPassState(String(rowMetrics.state??''),callOk)})
     }
    }else if(benchName.includes('gemm')){
     const precMatch=`${benchName} ${String(fieldsObj.Precision??'')}`.match(/\b(FP64|FP32|TF32|FP16|BF16|FP8|INT8)\b/i)
     const tflops=Number(rowMetrics.primary??fieldsObj.TFLOPS??NaN)
     if(precMatch&&Number.isFinite(tflops)&&tflops>0){
      const precision=precMatch[1]!.toUpperCase() as 'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
      if(!gemmRows.some(g=>g.precision===precision))gemmRows.push({precision,tflops,passed:isPassState(String(rowMetrics.state??''),callOk)})
     }
    }
    continue
   }
   const details=(j.Details&&typeof j.Details==='object'?j.Details:j) as Record<string,unknown>
   if(Array.isArray(details.DeviceHeaders)&&Array.isArray(details.BidirectionalMatrix)){
    const headers=details.DeviceHeaders.map(String)
    const values=(details.BidirectionalMatrix as unknown[]).map(row=>Array.isArray(row)?row.map(Number):[])
    if(headers.length&&values.length&&!hslMatrices.some(m=>m.id===`hsl-bi-${String(c.call_id)}`))
     hslMatrices.push({id:`hsl-bi-${String(c.call_id)}`,label:'HSL 双向带宽 (Bi)',headers,values,unit:'GB/s',direction:'bi'})
   }
   if(Array.isArray(details.DeviceHeaders)&&Array.isArray(details.UnidirectionalMatrix)){
    const headers=details.DeviceHeaders.map(String)
    const values=(details.UnidirectionalMatrix as unknown[]).map(row=>Array.isArray(row)?row.map(Number):[])
    if(headers.length&&values.length&&!hslMatrices.some(m=>m.id===`hsl-uni-${String(c.call_id)}`))
     hslMatrices.push({id:`hsl-uni-${String(c.call_id)}`,label:'HSL 单向带宽 (Uni)',headers,values,unit:'GB/s',direction:'fwd'})
   }
   for(const [k,v] of Object.entries(details)){
    const mOp=k.match(/^(copy|scale|add|triad|fill)(?:_?(?:bw|bandwidth|gbps|mbs|rate))?$/i)
    if(mOp){
     const n=typeof v==='number'?v:(v&&typeof v==='object'&&typeof (v as {value?:unknown}).value==='number'?(v as {value:number}).value:Number(v))
     const op=(mOp[1]![0]!.toUpperCase()+mOp[1]!.slice(1).toLowerCase()) as 'Copy'|'Scale'|'Add'|'Triad'|'Fill'
     if(Number.isFinite(n)&&n>0&&!streamOps.some(s=>s.operator===op))streamOps.push({operator:op,bwGBs:/mbs/i.test(k)?n/1000:n,passed:callOk})
    }
    const mGemm=k.match(/^(fp64|fp32|tf32|fp16|bf16|fp8|int8)(?:_?tflops?)?$/i)
    if(mGemm){
     const n=typeof v==='number'?v:Number(v)
     const precision=mGemm[1]!.toUpperCase() as 'FP64'|'FP32'|'TF32'|'FP16'|'BF16'|'FP8'|'INT8'
     if(Number.isFinite(n)&&n>0&&!gemmRows.some(g=>g.precision===precision))gemmRows.push({precision,tflops:n,passed:callOk})
    }
   }
   const listRows=Array.isArray(details.results)?details.results:Array.isArray(details.rows)?details.rows:Array.isArray(details.cards)?details.cards:[]
   for(const item of listRows as unknown[]){
    if(!item||typeof item!=='object')continue
    const row=item as Record<string,unknown>
    const nodeVal=typeof row.node==='string'?row.node:typeof row.Node==='string'?row.Node:''
    const devVal=typeof row.device==='string'?row.device:typeof row.Device==='string'?row.Device:typeof row.card==='string'?row.card:typeof row.card==='number'?String(row.card):''
    const rmaxRaw=row.rmax??row.Rmax??row.rmaxGBs??row.bwGBs
    if((nodeVal||devVal)&&rmaxRaw!==undefined&&/stream/i.test(String(row.benchmark??row.Benchmark??tn+titleStr))){
     const rmaxGBs=typeof rmaxRaw==='number'?rmaxRaw:parseNumberWithUnit(String(rmaxRaw),'GB/s')
     const rpeakRaw=row.rpeak??row.Rpeak??row.rpeakGBs
     const rpeakGBs=rpeakRaw!==undefined?(typeof rpeakRaw==='number'?rpeakRaw:parseNumberWithUnit(String(rpeakRaw),'GB/s')):undefined
     const effRaw=row.efficiency??row.Efficiency??row.efficiencyPct
     const efficiencyPct=effRaw!==undefined?(typeof effRaw==='number'?effRaw:parsePct(String(effRaw))):undefined
     if(rmaxGBs!==undefined&&rmaxGBs>0){
      pushStreamCard({
       node:nodeVal||'node',
       device:devVal||`card-${streamCards.length}`,
       ...(typeof (row.step??row.Step)==='number'?{step:Number(row.step??row.Step)}:{}),
       rmaxGBs,
       ...(rpeakGBs!==undefined&&rpeakGBs>0?{rpeakGBs}:{}),
       ...(efficiencyPct!==undefined?{efficiencyPct}:{}),
       passed:isPassState(String(row.state??row.State??row.status??''),callOk),
       ...(typeof (row.message??row.Message)==='string'?{message:String(row.message??row.Message)}:{}),
      })
     }
    }else if(typeof row.size!=='undefined'&&(typeof row.bus_bw==='number'||typeof row.busBw==='number')){
     const alg=Number(row.alg_bw??row.algBw??0),bus=Number(row.bus_bw??row.busBw??0)
     if(Number.isFinite(bus))rcclSweep.push({size:String(row.size),algBw:Number.isFinite(alg)?alg:0,busBw:bus,...(Number.isFinite(Number(row.time_us??row.timeUs))?{timeUs:Number(row.time_us??row.timeUs)}:{})})
    }else if(typeof row.size!=='undefined'&&(typeof row.latency_us==='number'||typeof row.latencyUs==='number'||typeof row.bw_mbs==='number'||typeof row.bwMBs==='number')){
     const testName=String(row.test??tn??'osu')
     const entry={test:testName,size:String(row.size),...(Number.isFinite(Number(row.latency_us??row.latencyUs))?{latencyUs:Number(row.latency_us??row.latencyUs)}:{}),...(Number.isFinite(Number(row.bw_mbs??row.bwMBs))?{bwMBs:Number(row.bw_mbs??row.bwMBs)}:{})}
     if(/allreduce|allgather|alltoall|bcast|broadcast|barrier|reduce/i.test(testName))osuColl.push(entry)
     else osuPt2Pt.push(entry)
    }else if(typeof row.bw_gb==='number'||typeof row.bwGb==='number'){
     const bwGb=Number(row.bw_gb??row.bwGb)
     if(Number.isFinite(bwGb))ibPerf.push({tool:String(row.tool??tn??'ibperf'),pair:String(row.pair??'—'),bwGb,status:callOk?'ok':'warn'})
    }
   }
   const hplVal=Number(details.gflops??details.Gflops??details.finalGflops??NaN)
   if(Number.isFinite(hplVal)&&hplVal>0&&!hplSingle&&/hpl/i.test(tn+titleStr)){
    hplSingle={finalGflops:hplVal,unit:String(details.unit??'Gflop/s'),rounds:[{round:1,node:String(details.node??'node'),gflops:hplVal,residualText:String(details.residual??'—'),passed:callOk}]}
   }
  }
 }

 const requestedMetrics=inferRequestedMetrics(titleStr,toolArgsList)
 if(streamCards.length||streamOps.length)if(!requestedMetrics.includes('stream'))requestedMetrics.push('stream')
 if(hplSingle&&!requestedMetrics.includes('hpl'))requestedMetrics.push('hpl')
 if(gemmRows.length&&!requestedMetrics.includes('gemm'))requestedMetrics.push('gemm')
 if(rcclSweep.length&&!requestedMetrics.includes('sweep'))requestedMetrics.push('sweep')
 if((osuPt2Pt.length||ibPerf.length)&&!requestedMetrics.includes('pt2pt'))requestedMetrics.push('pt2pt')
 if(osuColl.length&&!requestedMetrics.includes('coll'))requestedMetrics.push('coll')
 if(hslMatrices.length&&!requestedMetrics.includes('hsl'))requestedMetrics.push('hsl')
 if(rocmMatrices.length&&!requestedMetrics.includes('rocm'))requestedMetrics.push('rocm')
 if(deepEpRows.length&&!requestedMetrics.includes('deepep'))requestedMetrics.push('deepep')

 const hasData=Boolean(
  streamCards.length||streamOps.length||hplSingle||gemmRows.length||
  rcclSweep.length||osuPt2Pt.length||osuColl.length||ibPerf.length||
  hslMatrices.length||rocmMatrices.length||deepEpRows.length||otherCases.length,
 )
 const inferredMode:DockBenchProjection['mode']=
  rcclSweep.length?'rccl'
  :(hslMatrices.length||rocmMatrices.length||osuPt2Pt.length||osuColl.length||ibPerf.length)?'network'
  :(deepEpRows.length||otherCases.length)?'runc'
  :(streamCards.length||streamOps.length||hplSingle||gemmRows.length)?'compute'
  :mode

 return {
  mode:inferredMode,
  routingTier,
  requestedMetrics,
  ...(hplSingle?{hplSingle}:{}),
  streamCards,
  streamOps,
  gemmRows,
  rcclSweep,
  osuPt2Pt,
  osuColl,
  ibPerf,
  hslMatrices,
  rocmMatrices,
  deepEpRows,
  otherCases,
  rawLogs,
  hasData,
 }
}
