import {createHash} from 'node:crypto'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {STREAM_OPERATORS} from './dock-contract.ts'
import type {BenchmarkChartSnapshot,ChartAxis,ChartBinding,ChartMatrix,ChartResidual,ChartSeries} from './chart-contract.ts'
import {hplLines,measuredNumber,osuLines,streamLines} from './chart-parsers.ts'
import {extractV2BenchProjection} from './bench-parser.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
const obj=(x:unknown):Record<string,unknown>|null=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null
function json(x:unknown){try{return typeof x==='string'&&x.length<=262144?JSON.parse(x) as unknown:null}catch{return null}}
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)
const integer=(x:unknown):x is number=>finite(x)&&Number.isSafeInteger(x)&&x>=0
const label=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=180&&!/[\x00-\x1f\x7f]/u.test(x)
const units={
 time:new Set(['s','ms','us','µs','μs','ns']),
 bandwidth:new Set(['GB/s','GBytes/s','GB/sec','MB/s','MiB/s','GiB/s','KB/s','KiB/s','B/s']),
 performance:new Set(['GFlops','TFlops','GFLOPS','TFLOPS','MFLOPS','FLOPS','GFLOP/s','TFLOP/s','MFLOP/s','FLOP/s','GOPS','TOPS']),
}
const stream:readonly string[]=STREAM_OPERATORS
const rcc=['AlgBW','BusBW','Latency','Errors'] as const
const id=(...parts:unknown[])=>'chart-'+createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32)
function recipe(raw:string){
 const k=raw.toLowerCase().replace(/^(?:cpu|dcu)_/u,'').replace(/_(?:mp|mmp|card|node_card|node)$/u,'')
 if(k==='hpl_mxp'||k==='hpl-mxp')return 'hplmxp'
 if(k==='rocm_bw'||k==='rocm_bandwidth_test')return 'rocm-bandwidth-test'
 if(k.startsWith('rccl_'))return 'rccl:'+k.slice(5)
 if(k.startsWith('osu_'))return 'osu:'+k.slice(4)
 return k
}
const isOsu=(v:string)=>v.startsWith('osu:')||['bw','bibw','latency','barrier','gather','scatter','alltoall','allgather','allreduce','bcast','reduce','reduce_scatter','mbw_mr'].includes(v)
const headerKeys=['BidirectionalMatrix','UnidirectionalMatrix','InterDeviceAccessMatrix','InterDeviceNumaMatrix'] as const
// Host labels may drop the native transport user/port, not change the
// underlying node. Do not guess ranks or synthesize missing hosts.
const nodeAlias=(x:string)=>{
 const node=x.split('@').at(-1)!
 const ip=/^\[([^\]]+)\](?::\d+)?$/u.exec(node)
 if(ip)return ip[1]!
 return node.indexOf(':')===node.lastIndexOf(':')?node.replace(/:\d+$/u,''):node
}
const stringList=(x:unknown):x is string[]=>Array.isArray(x)&&x.length<=1024&&x.every(label)&&new Set(x).size===x.length
const later=(a:ChartSeries,b:ChartSeries)=>Number(b.axis==='progress_pct')-Number(a.axis==='progress_pct')
const evidenceUri=(v:unknown):v is string=>typeof v==='string'&&/^cluskit:\/\/benchmark-evidence\/bench-evidence-[a-z0-9]{64}(?:-original)?$/u.test(v)
const warn=(s:Set<string>,message:string)=>{if(s.size<20)s.add(message)}

export function chartSnapshot(tx:Tx,{taskId,operationId}:{taskId:string;operationId?:string}):BenchmarkChartSnapshot{
 if(operationId&&!tx.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND operation_id=? AND kind='benchmark_run'").get(taskId,operationId))
   throw Error('assistant_task_scope_denied')
 const rows=tx.prepare(`SELECT r.result_id,r.operation_id,r.object_ref,r.metrics_json,r.evidence_uri,r.parser_version,
  a.native_result_id,a.observed_at,a.rule_binding_json,a.original_sha256,CASE WHEN length(a.original_bytes) BETWEEN 1 AND 262144 THEN a.original_bytes END AS original_bytes,
  c.observation_json,s.params_json
 FROM benchmark_results r JOIN benchmark_result_sources a USING(result_id)
 JOIN ops_operations o ON o.operation_id=r.operation_id AND o.kind='benchmark_run' AND o.step_id=r.step_id
  AND o.provider_id=a.provider_id AND o.request_key=a.request_key AND o.remote_job_id=a.remote_job_id
 JOIN ops_operation_bindings p ON p.operation_id=o.operation_id AND p.provider_revision=a.provider_revision
 JOIN benchmark_steps s ON s.step_id=o.step_id AND s.operation_id=o.operation_id AND s.parser_version=r.parser_version
 JOIN benchmark_runs b ON b.run_id=s.run_id AND b.task_id=o.task_id LEFT JOIN benchmark_chart_receipts c USING(result_id)
 WHERE o.task_id=? AND (? IS NULL OR o.operation_id=?)
 ORDER BY a.observed_at DESC,(a.original_sha256 IS NOT NULL) DESC,r.result_id LIMIT 65`).all(taskId,operationId??null,operationId??null)
 const out:BenchmarkChartSnapshot={version:1,taskId,...operationId?{operationId}:{},series:[],matrices:[],residuals:[],warnings:[]}
 const warnings=new Set<string>(),parts=new Map<string,ChartSeries>(),seen=new Set<string>()
 let budget=16_384,matrixBudget=32_768
 if(rows.length>64)warn(warnings,'只显示最新的 64 条观测记录，请按作业查看更早的数据。')
 for(const row of rows.slice(0,64)){
  const b=obj(json(row.rule_binding_json)),data=obj(json(row.observation_json)),operative=obj(json(row.params_json)),req=obj(operative?.args)
  if(!b||!label(b.benchmark)||!stringList(b.memberRefs)||!b.memberRefs.length||!label(row.operation_id)||!evidenceUri(row.evidence_uri)||
    b.scopeKind!=='node'&&b.scopeKind!=='group'||typeof row.native_result_id!=='string'||!/^[0-9a-f]{32}:[1-9]\d*$/u.test(row.native_result_id))continue
  const evidenceRef=row.evidence_uri,op=row.operation_id,benchmark=recipe(b.benchmark)
  const key=JSON.stringify([op,row.native_result_id,row.object_ref])
  if(seen.has(key))continue
  seen.add(key)
  const round=integer(b.round)&&b.round>0?b.round:undefined
  const isHpl=benchmark==='hpl'||benchmark==='hplmxp'
  const archived=b.measured===true&&typeof row.original_sha256==='string'&&row.original_bytes instanceof Uint8Array&&
   createHash('sha256').update(row.original_bytes).digest('hex')===row.original_sha256
  let original:string|null=null
  if(archived)try{original=new TextDecoder('utf-8',{fatal:true}).decode(row.original_bytes as Uint8Array)}catch{/* Never parse lossy text. */}
  for(const w of Array.isArray(data?.warnings)?data.warnings:[])if(label(w))warn(warnings,w)
  const single=b.scopeKind==='node',card=label(data?.card)||integer(data?.card)?data.card:null
  const labelledDevice=data?.device==='dcu'?'DCU':data?.device==='cpu'?'CPU':null
  const realTargets=card!==null&&single?[b.memberRefs[0]+':'+card]:b.memberRefs
  const base:Omit<ChartBinding,'id'|'metric'|'unit'>={operationId:op,benchmark,scope:single?(card!==null?'device':'node'):
   isOsu(benchmark)&&benchmark!=='barrier'&&b.memberRefs.length===2&&['bw','bibw','latency','mbw_mr'].includes(benchmark.replace(/^osu:/u,''))?'pair':'group',
   targets:realTargets,source:'result_event',evidenceRef,verified:original!==null}
  const basicVariant=[labelledDevice,label(data?.variant)?data.variant:null].filter(Boolean).join(' · ')
  const add=(metric:string,unit:string,axis:ChartAxis,value:number,x:number,opt:{variant?:string;label?:string;raw?:boolean}={})=>{
   if(budget<=0){warn(warnings,'显示已达到图表读取上限，请按作业查看。');return}
   const variant=[basicVariant,opt.variant].filter(Boolean).join(' · '),source=opt.raw?'raw_replay':base.source
   const isolate=axis==='bytes'||axis==='progress_pct'||axis==='none'
   const group=id(op,benchmark,base.scope,realTargets,metric,unit,axis,variant,source,base.verified,isolate?round:null)
   let series=parts.get(group)
   if(!series){
    if(parts.size>=256){warn(warnings,'显示已达到图表读取上限，请按作业查看。');return}
    series={...base,id:group,metric,unit,axis,source,points:[],...(variant?{variant}:{}),...(isolate&&round!==undefined?{round}:{})}
    parts.set(group,series)
   }
   if(series.points.some(p=>p.x===x&&p.label===opt.label&&p.value===value&&p.evidenceRef===evidenceRef))return
   series.points.push({x,value,evidenceRef,...opt.label?{label:opt.label}:{}});budget--
  }
  const scalar=(metric:string,unit:string,value:number,opt:{variant?:string;raw?:boolean}={})=>{
   add(metric,unit,round===undefined?'none':'round',value,round??0,opt)
  }
  let typedStream=false,typedOsu=false,typedRccl=false
  for(const raw of Array.isArray(data?.observations)?data.observations:[]){
   const pt=obj(raw),d=obj(pt?.dimensions),value=measuredNumber(pt?.value),unit=pt?.unit,metric=pt?.metric
   if(value===null||typeof unit!=='string'||typeof metric!=='string')continue
   if(benchmark==='stream'&&typeof d?.function==='string'&&stream.includes(d.function)){
    if(metric==='bandwidth'&&units.bandwidth.has(unit)){scalar(d.function,unit,value);typedStream=true}
    if(metric==='duration'&&unit==='s'&&typeof d.statistic==='string'&&['min','avg','max'].includes(d.statistic)){
     scalar(d.function+' 时长',unit,value,{variant:d.statistic});typedStream=true
    }
   }else if(benchmark.startsWith('rccl')){
    if(!d||!['in-place','out-of-place'].includes(String(d.placement))||typeof d.datatype!=='string'||!/^[\w.-]{1,32}$/u.test(d.datatype)||
      !integer(d.size_bytes)||d.reduction!==undefined&&(typeof d.reduction!=='string'||!/^[\w.-]{1,32}$/u.test(d.reduction))||
      d.root!==undefined&&!(finite(d.root)&&Number.isSafeInteger(d.root)&&d.root>=-1||['-','none','n/a'].includes(String(d.root))))continue
    const k=(metric==='algbw'||metric==='busbw')&&units.bandwidth.has(unit)?(metric==='algbw'?rcc[0]:rcc[1]):
     metric==='time'&&units.time.has(unit)?rcc[2]:metric==='wrong'&&unit==='count'&&integer(value)?rcc[3]:null
    if(k){add(k,unit,'bytes',value,d.size_bytes,{variant:[d.placement,d.datatype,d.reduction,d.root!==undefined?'root='+d.root:null].filter(x=>x!=null).join(' · ')});typedRccl=true}
   }else if(isOsu(benchmark)){
    const name=metric==='latency'&&units.time.has(unit)?'Latency':metric==='bandwidth'&&units.bandwidth.has(unit)?'Bandwidth':null
    if(!name)continue
    const barrier=benchmark==='barrier'||benchmark==='osu:barrier'
    if(barrier&&name==='Latency'&&d?.size_bytes===undefined){scalar(name,unit,value);typedOsu=true}
    else if(!barrier&&integer(d?.size_bytes)){add(name,unit,'bytes',value,d.size_bytes);typedOsu=true}
   }
  }
  if(benchmark==='stream'&&!typedStream&&original)for(const r of streamLines(original))scalar(r.metric,r.unit,r.value,{raw:true,...r.stat?{variant:r.stat}:{}})
  if(isOsu(benchmark)&&!typedOsu&&original){
   const replay=osuLines(original)
   if(replay)for(const p of replay.points)if(p.value!==null)add(replay.metric,replay.unit,'bytes',p.value,p.x,{raw:true})
  }
  if(benchmark.startsWith('rccl')&&!typedRccl)warn(warnings,'没有带实际消息大小、类型和缓冲区模式的 RCCL 采样。')
  if(isHpl){
   const progress=original?hplLines(original):[]
   for(const p of progress)if(p.point.value!==null)add(p.metric,p.unit,'progress_pct',p.point.value,p.point.x,{raw:true,variant:'阶段 '+p.phase,...p.point.label?{label:p.point.label}:{}})
   if(!progress.length)warn(warnings,'未取得可核对的 HPL 正式采样；不从最终性能或作业进度推算曲线。')
   const residual=measuredNumber(data?.residual??obj(obj(json(row.metrics_json))?.Residual)?.value)
   const threshold=measuredNumber(obj(b.actualConfig)?.residual_threshold)
   if(residual!==null&&out.residuals.length<64){
    const actualThreshold=original!==null&&threshold!==null&&threshold>0?threshold:null
    const verdict:ChartResidual['verdict']=data?.reason==='residual_failed'?'failed':actualThreshold===null?'unknown':residual<=actualThreshold?'passed':'failed'
    out.residuals.push({id:id(key,'residual'),targets:realTargets,value:residual,threshold:actualThreshold,verdict,evidenceRef,...round!==undefined?{round}:{}})
   }
  }
  if(benchmark==='hsl'||benchmark==='rocm-bandwidth-test'){
   const m=obj(data?.matrices),headers=json(m?.DeviceHeaders),explicit=data?.explicitScope
   if(!stringList(headers)||!headers.length||headers.length>128||
    benchmark==='hsl'&&(!stringList(explicit)||!headers.every(h=>{const i=h.lastIndexOf(':');return i>0&&/^\d+$/u.test(h.slice(i+1))&&explicit.some(n=>n===h.slice(0,i)||nodeAlias(n).toLowerCase()===nodeAlias(h.slice(0,i)).toLowerCase())})))continue
   for(const k of headerKeys){
    if(benchmark==='hsl'&&k!=='BidirectionalMatrix')continue
    const unit=k==='InterDeviceAccessMatrix'?'access':k==='InterDeviceNumaMatrix'?'distance':data?.unit
    if(typeof unit!=='string'||!['access','distance'].includes(unit)&&!units.bandwidth.has(unit))continue
    const table=json(m?.[k])
    if(!Array.isArray(table)||table.length!==headers.length||table.some(r=>!Array.isArray(r)||r.length!==headers.length)||
      matrixBudget<headers.length*headers.length||out.matrices.length>=32)continue
    const cells=table.map(r=>(r as unknown[]).map(cell=>{
     const val=measuredNumber(cell)
     return val!==null&&(unit!=='access'||val===0||val===1)?val:null
    }))
    if(cells.every(r=>r.every(c=>c===null)))continue
    const matrix:ChartMatrix={...base,id:id(key,k),metric:k,unit,rows:headers,columns:headers,cells,
      ...(basicVariant?{variant:basicVariant}:{}),...round!==undefined?{round}:{}}
    out.matrices.push(matrix);matrixBudget-=headers.length*headers.length
   }
  }
  const metrics=obj(json(row.metrics_json))
  for(const [name,datum] of Object.entries(metrics??{})){
   const v=obj(datum),value=measuredNumber(v?.value),unit=v?.unit
   if(value===null||typeof unit!=='string')continue
   if((isHpl||benchmark==='hpcg'||/gemm/u.test(benchmark))&&['Rmax','Rpeak','GEMM','Performance'].includes(name)&&units.performance.has(unit))scalar(name,unit,value)
   else if((isHpl||benchmark==='hpcg'||/gemm/u.test(benchmark))&&name==='Time'&&units.time.has(unit))scalar(name,unit,value)
   else if(benchmark==='stream'&&!typedStream&&!original&&stream.includes(name)&&units.bandwidth.has(unit))scalar(name,unit,value)
   else if(isOsu(benchmark)&&!typedOsu&&!original&&name==='Latency'&&units.time.has(unit)&&(benchmark==='barrier'||benchmark==='osu:barrier'))scalar(name,unit,value)
  }
  const extras=obj(data?.scalars),scalarsUnit=data?.unit
  if(typeof scalarsUnit==='string'&&extras){
   for(const [name,raw] of Object.entries(extras)){
    const value=measuredNumber(raw)
    if(value===null||Object.hasOwn(metrics??{},name))continue
    const recognizedPerformance=(isHpl||benchmark==='hpcg'||/gemm/u.test(benchmark))&&['Rmax','Rpeak','GEMM','Performance'].includes(name)&&units.performance.has(scalarsUnit)
    const streamFallback=benchmark==='stream'&&!typedStream&&!original&&stream.includes(name)&&units.bandwidth.has(scalarsUnit)
    if(recognizedPerformance||streamFallback){
     // A verified original may have checked other metrics but not this scalar.
     const checked=base.verified;base.verified=false
     scalar(name,scalarsUnit,value)
     base.verified=checked
    }
   }
  }
  if(req?.device&&label(req.device)&&!data&&!original)warn(warnings,'部分旧记录没有逐点原始观测；仅展示当时已保存的测值。')
 }

 // A native chart-only journal retains samples across transport interruption.
 // It cannot fill either coverage denominator, settle operations or confer acceptance.
 const live=tx.prepare(`SELECT q.*,o.effect_state,u.overflow FROM benchmark_chart_samples q
 JOIN ops_operations o USING(operation_id) JOIN ops_operation_bindings p USING(operation_id)
 JOIN benchmark_chart_cursors u USING(operation_id)
 WHERE o.task_id=? AND o.kind='benchmark_run' AND (? IS NULL OR o.operation_id=?)
 ORDER BY q.operation_id,q.source_seq LIMIT 4097`).all(taskId,operationId??null,operationId??null)
 if(live.length>4096||live.some(r=>r.overflow===1))warn(warnings,'运行期采样达到读取上限；请分作业查看，未补齐缺测点。')
 const liveState=new Map<string,{ordinal:number;last:number;phase:number}>()
 const rawSources=new Set([...parts.values()].filter(p=>p.source==='raw_replay'&&p.axis==='progress_pct').map(p=>p.operationId))
 for(const r of live.slice(0,4096)){
  const p=obj(json(r.packet_json)),d=obj(p?.data),observations=d?.observations
  if(!p||!label(r.operation_id)||!label(p.benchmark)||!stringList(p.targets)||p.targets.length<2||
    !integer(p.round)||p.round<1||!integer(p.sampleOrdinal)||!Array.isArray(observations)||observations.length>128)continue
  const benchmark=recipe(p.benchmark),operationId=r.operation_id,round=p.round,targets=p.targets
  const source=r.effect_state==='completed'||r.effect_state==='failed'?'event_replay':'progress_event'
  const ref='cluskit://benchmark-sample/'+id(operationId,r.sample_id,r.source_seq)
  for(const raw of observations){
   const o=obj(raw),dims=obj(o?.dimensions),value=measuredNumber(o?.value),unit=o?.unit
   if(value===null||typeof unit!=='string'||budget<=0)continue
   const variant=[d?.device==='dcu'?'DCU':d?.device==='cpu'?'CPU':null].filter(Boolean)
   let axis:ChartAxis,metric:string,coordinate:number,annotation=''
   if((benchmark==='hpl'||benchmark==='hplmxp')&&o?.metric==='throughput'&&unit==='GFLOPS'&&!rawSources.has(operationId)){
    const x=dims?.fraction_pct
    if(!finite(x)||x<0||x>100||dims?.column!==undefined&&!integer(dims.column)||dims?.iteration_step!==undefined&&!integer(dims.iteration_step))continue
    axis='progress_pct';coordinate=x;metric='Throughput'
    annotation=[dims?.column!==undefined?'列 '+dims.column:null,dims?.iteration_step!==undefined?'步 '+dims.iteration_step:null].filter(Boolean).join(' · ')
   }else if(isOsu(benchmark)){
    const name=o?.metric==='latency'&&units.time.has(unit)?'Latency':o?.metric==='bandwidth'&&units.bandwidth.has(unit)?'Bandwidth':null
    if(!name||!integer(dims?.size_bytes))continue
    axis='bytes';metric=name;coordinate=dims.size_bytes
   }else if(benchmark.startsWith('rccl')){
    if(!dims||!['in-place','out-of-place'].includes(String(dims.placement))||typeof dims.datatype!=='string'||!/^[\w.-]{1,32}$/u.test(dims.datatype)||
       !integer(dims.size_bytes)||dims.reduction!==undefined&&(typeof dims.reduction!=='string'||!/^[\w.-]{1,32}$/u.test(dims.reduction))||
       dims.root!==undefined&&!(finite(dims.root)&&Number.isSafeInteger(dims.root)&&dims.root>=-1||['-','none','n/a'].includes(String(dims.root))))continue
    const name=(o?.metric==='algbw'||o?.metric==='busbw')&&units.bandwidth.has(unit)?(o.metric==='algbw'?'AlgBW':'BusBW'):
      o?.metric==='time'&&units.time.has(unit)?'Latency':o?.metric==='wrong'&&unit==='count'&&integer(value)?'Errors':null
    if(!name)continue
    axis='bytes';metric=name;coordinate=dims.size_bytes
    variant.push([dims.placement,dims.datatype,dims.reduction,dims.root!==undefined?'root='+dims.root:null].filter(x=>x!=null).join(' · '))
   }else continue
   const frame=JSON.stringify([operationId,benchmark,targets,round,axis,metric,unit,variant]),prior=liveState.get(frame)
   // The ordinal is per native observation. Only HPL emits one sample per
   // monotonically increasing coordinate; TCP result envelopes often interleave
   // RCCL metrics, so their ordinal jumps aren't an indication of loss.
   const distance=prior?coordinate-prior.last:0
   const restart=prior&&axis==='progress_pct'&&(distance<0||p.sampleOrdinal<=prior.ordinal)
   const stage=(prior?.phase??1)+(restart?1:0)
   const seriesId=id(frame,stage,source)
   let s=parts.get(seriesId)
   if(!s){
    if(parts.size>=256)continue
    s={id:seriesId,operationId,benchmark,metric,unit,axis,scope:'group',targets,round,source,evidenceRef:ref,verified:false,points:[],
     ...variant.length||axis==='progress_pct'?{variant:[...variant,...axis==='progress_pct'?['阶段 '+stage]:[]].join(' · ')}:{}}
    parts.set(seriesId,s)
   }
   // A known missing HPL ordinal inserts a display-only null break, not a
   // fabricated value. Last/next measured coordinates are retained unchanged.
   if(prior&&axis==='progress_pct'&&!restart&&distance>0&&p.sampleOrdinal>prior.ordinal+1&&budget>1){
    s.points.push({x:prior.last+distance/2,value:null,label:'采样缺失'});budget--
   }
   liveState.set(frame,{ordinal:p.sampleOrdinal,last:coordinate,phase:stage})
   s.points.push({x:coordinate,value,evidenceRef:ref,...annotation?{label:annotation}:{}});budget--
  }
 }
 out.series=[...parts.values()].filter(s=>s.points.length>0).map(s=>({...s,points:s.points.sort((a,b)=>a.x-b.x)})).sort(later)
 if(!operationId&&out.series.length===0&&out.matrices.length===0){
  const taskRow=tx.prepare('SELECT title,requirements,scope_label FROM tasks WHERE id=?').get(taskId)
  const titleStr=`${String(taskRow?.title??'')} ${String(taskRow?.requirements??'')}`
  const v2=extractV2BenchProjection(tx,taskId,titleStr,false)
  if(v2.hasData){
   const opId=`v2-adhoc:${taskId}`
   const evRef=`cluskit://v2-mcp/${id(taskId,opId)}`
   const fallbackTarget=typeof taskRow?.scope_label==='string'&&taskRow.scope_label&&taskRow.scope_label!=='global'?taskRow.scope_label:'node'
   const v2Series:ChartSeries[]=[]
   if(v2.streamCards.length){
    const nodes=[...new Set(v2.streamCards.map(c=>c.node))]
    for(const node of nodes){
     const cards=v2.streamCards.filter(c=>c.node===node)
     const rmaxPts=cards.map((c,idx)=>({x:idx,label:c.device,value:c.rmaxGBs,evidenceRef:evRef}))
     v2Series.push({id:id(opId,'stream-rmax',node),operationId:opId,benchmark:'stream',metric:'Rmax',unit:'GB/s',axis:'category',scope:'node',targets:[node],source:'result_event',evidenceRef:evRef,verified:false,points:rmaxPts})
     const rpeakPts=cards.filter(c=>c.rpeakGBs!==undefined&&c.rpeakGBs>0).map((c,idx)=>({x:idx,label:c.device,value:c.rpeakGBs!,evidenceRef:evRef}))
     if(rpeakPts.length)v2Series.push({id:id(opId,'stream-rpeak',node),operationId:opId,benchmark:'stream',metric:'Rpeak',unit:'GB/s',axis:'category',scope:'node',targets:[node],source:'result_event',evidenceRef:evRef,verified:false,points:rpeakPts})
    }
   }
   if(v2.streamOps.length){
    for(const op of v2.streamOps){
     v2Series.push({id:id(opId,'stream-op',op.operator),operationId:opId,benchmark:'stream',metric:op.operator,unit:'GB/s',axis:'none',scope:'node',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:[{x:0,label:op.operator,value:op.bwGBs,evidenceRef:evRef}]})
    }
   }
   if(v2.gemmRows.length){
    v2Series.push({id:id(opId,'gemm'),operationId:opId,benchmark:'gemm',metric:'GEMM',unit:'TFLOPS',axis:'category',scope:'node',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:v2.gemmRows.map((g,idx)=>({x:idx,label:g.precision,value:g.tflops,evidenceRef:evRef}))})
   }
   if(v2.hplSingle?.rounds.length){
    v2Series.push({id:id(opId,'hpl'),operationId:opId,benchmark:'hpl',metric:'Rmax',unit:v2.hplSingle.unit||'Gflop/s',axis:'round',scope:'node',targets:[...new Set(v2.hplSingle.rounds.map(r=>r.node))],source:'result_event',evidenceRef:evRef,verified:false,points:v2.hplSingle.rounds.map(r=>({x:r.round,label:`${r.node} R${r.round}`,value:r.gflops,evidenceRef:evRef}))})
   }
   if(v2.rcclSweep.length){
    const sizeToBytes=(s:string)=>{const m=s.match(/([\d.]+)\s*(K|M|G|T)?B?/i);if(!m)return NaN;const n=Number(m[1]);const u=(m[2]??'').toUpperCase();return n*(u==='T'?1024**4:u==='G'?1024**3:u==='M'?1024**2:u==='K'?1024:1)}
    const pts=v2.rcclSweep.map((r,idx)=>({x:Number.isFinite(sizeToBytes(r.size))?sizeToBytes(r.size):idx,label:r.size,value:r.busBw,evidenceRef:evRef}))
    v2Series.push({id:id(opId,'rccl-busbw'),operationId:opId,benchmark:'rccl',metric:'BusBW',unit:'GB/s',axis:'bytes',scope:'group',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:pts})
    const algPts=v2.rcclSweep.map((r,idx)=>({x:Number.isFinite(sizeToBytes(r.size))?sizeToBytes(r.size):idx,label:r.size,value:r.algBw,evidenceRef:evRef}))
    v2Series.push({id:id(opId,'rccl-algbw'),operationId:opId,benchmark:'rccl',metric:'AlgBW',unit:'GB/s',axis:'bytes',scope:'group',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:algPts})
   }
   if(v2.osuPt2Pt.length){
    const bwPts=v2.osuPt2Pt.filter(r=>r.bwMBs!==undefined).map((r,idx)=>({x:Number(r.size)||idx,label:r.size,value:r.bwMBs!,evidenceRef:evRef}))
    if(bwPts.length)v2Series.push({id:id(opId,'osu-bw'),operationId:opId,benchmark:'osu',metric:'Bandwidth',unit:'MB/s',axis:'bytes',scope:'pair',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:bwPts})
    const latPts=v2.osuPt2Pt.filter(r=>r.latencyUs!==undefined).map((r,idx)=>({x:Number(r.size)||idx,label:r.size,value:r.latencyUs!,evidenceRef:evRef}))
    if(latPts.length)v2Series.push({id:id(opId,'osu-lat'),operationId:opId,benchmark:'osu',metric:'Latency',unit:'us',axis:'bytes',scope:'pair',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:latPts})
   }
   if(v2.ibPerf.length){
    v2Series.push({id:id(opId,'ibperf'),operationId:opId,benchmark:'ibperf',metric:'Bandwidth',unit:'Gb/s',axis:'category',scope:'pair',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,points:v2.ibPerf.map((r,idx)=>({x:idx,label:r.pair,value:r.bwGb,evidenceRef:evRef}))})
   }
   for(const hm of v2.hslMatrices){
    out.matrices.push({id:hm.id,operationId:opId,benchmark:'hsl',metric:hm.direction==='fwd'?'UnidirectionalMatrix':'BidirectionalMatrix',unit:hm.unit,scope:'group',targets:[fallbackTarget],source:'result_event',evidenceRef:evRef,verified:false,rows:hm.headers,columns:hm.headers,cells:hm.values})
   }
   if(v2Series.length)out.series=v2Series
   if(v2Series.length||out.matrices.length)warn(warnings,'当前图表展示来自 V2 即席 MCP 基准实测回执（非 V1 归档作业）。')
  }
 }
 out.warnings=[...warnings]
 return out
}
