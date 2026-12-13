import {createHash} from "node:crypto"
import {chartWire} from './chart-wire.ts'

import type {ActionOriginalKey,FrozenAction,OpsStore} from '@cluskit/plugin-ops-store'
import type {CluskitPool} from './cluskit-pool.ts'
import {coverageReport,digestEvidence,asRule,record,decode,type CoverageTx,type CoverageRule,type Metric,type MeasurementBinding} from './coverage.ts'
import {sameParts,sameEndpoint,type OriginalSelector} from './coverage-originals.ts'
import {validateBenchmarkBusinessArguments,type FrozenBenchmarkPreflight} from './preflight.ts'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
export interface BenchmarkEvidenceProvider extends Pick<CluskitPool,'evidenceEvents'|'originalLogs'> {
 chartEvents?:CluskitPool['chartEvents']
 actionEvidenceEvents?(original:ActionOriginalKey):Promise<unknown[]>
 actionOriginalLogs?(original:ActionOriginalKey,selectors:readonly OriginalSelector[]):Promise<Map<string,Buffer>>
}
type Provider=BenchmarkEvidenceProvider
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)
const number=(n:unknown):number|null=>finite(n)?n:typeof n==='string'&&/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(n)&&Number.isFinite(Number(n))?Number(n):null
const int=(n:unknown):n is number=>finite(n)&&Number.isSafeInteger(n)
const same=(x:number|null,y:number)=>x!==null&&Math.abs(x-y)<=Math.max(Math.abs(y),1e-20)*1e-10
const stable=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{64}$/u.test(x)
const goodGen=/^[0-9a-f]{32}:[1-9][0-9]*$/u
export const autoVerifiableEvidence=(benchmark:string,parserVersion:string)=>{
 switch(parserVersion){
  case 'cluskit-hpl-v1':return benchmark==='hpl'
  case 'cluskit-hpcg-v1':return benchmark==='hpcg'
  case 'cluskit-stream-v1':return benchmark==='stream'
  case 'cluskit-dgemm-v1':return benchmark==='dgemm'
  case 'cluskit-osu-v1':return /^(?:osu:)?(?:allreduce|alltoall|allgather|bcast|reduce|reduce_scatter|gather|scatter|bw|bibw|latency|mbw_mr)$/u.test(benchmark)
  default:return false
 }
}

function originalMetrics(rule:CoverageRule,metric:Record<string,unknown>,bytes:Buffer,device:unknown){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
 const dimensions:Record<string,string|number|boolean>={},metrics:Record<string,Metric>=Object.create(null)
 if(!autoVerifiableEvidence(rule.benchmark,rule.parserVersion)||/\b(?:nan|inf(?:inity)?)\b/i.test(text))return null
 function add(name:string,parsed:number,unit:string){
  if(!same(number(metric[name]),parsed))throw Error('benchmark_original_disagrees_with_data')
  metrics[name]={value:parsed,unit}
 }
 if(rule.parserVersion==='cluskit-hpl-v1'&&device==='cpu'){
  const found=[...text.matchAll(/^[ \t]*(W[RC]\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)[ \t]*\r?$/gm)]
  const row=found.at(-1),res=[...text.matchAll(/^[ \t]*\|\|Ax-b\|\|_oo[^\r\n]*?=\s*([0-9.eE+-]+)[ \t.]+(PASSED|FAILED)[ \t]*\r?$/gmi)]
  if(!row||!res.length||res.some(r=>r[2]?.toUpperCase()!=='PASSED')||/^[ \t]*[1-9][0-9]*[ \t]+tests?[ \t]+completed and failed residual checks/mi.test(text)||metric.Unit!=='TFLOPS')return null
  const [n,nb,p,q,t,g]=row.slice(2).map(Number)
  if(!n||!nb||!p||!q||!t||!g||![n,nb,p,q,t,g].every(x=>finite(x)&&x>0)||!Number.isSafeInteger(p*q))return null
  dimensions.N=n;dimensions.NB=nb;dimensions.P=p;dimensions.Q=q;dimensions.ranks=p*q
  for(const [name,v,u] of [['N',n,'count'],['NB',nb,'count'],['P',p,'count'],['Q',q,'count'],['Time',t,'s'],['Rmax',g/1000,'TFLOPS']] as const)add(name,v,u)
  if(rule.metrics.Residual){const residual=number(res.at(-1)?.[1]);if(residual===null)return null;add('Residual',residual,'ratio')}
 }else if(rule.parserVersion==='cluskit-hpcg-v1'){
  const r=/HPCG result is VALID with a GFLOP\/s rating of\s*=\s*([0-9.eE+-]+)/i.exec(text),n=number(r?.[1])
  if(n===null||n<0||!['GFLOPS','GFLOP/s'].includes(String(metric.Unit)))return null
  add('Rmax',n,String(metric.Unit))
  for(const [k,m] of [['nx',/Global Problem Dimensions::Global nx=(\d+)/i],['ny',/Global Problem Dimensions::Global ny=(\d+)/i],['nz',/Global Problem Dimensions::Global nz=(\d+)/i]] as const){const n=number(m.exec(text)?.[1]);if(n!==null)dimensions[k]=n}
 }else if(rule.parserVersion==='cluskit-dgemm-v1'&&device==='cpu'){
  const r=/^DGEMM:.*?\s([0-9.eE+-]+)\s+G(?:FLOP(?:S|\/s)?|flops)\s*$/im.exec(text),g=number(r?.[1])
  if(g===null||g<0||!['GFLOPS','GFLOP/s','TFLOPS'].includes(String(metric.Unit)))return null
  add('Rmax',metric.Unit==='TFLOPS'?g/1000:g,String(metric.Unit))
 }else if(rule.parserVersion==='cluskit-stream-v1'&&device==='cpu'){
  const map:Record<string,number>=Object.create(null)
  for(const x of text.matchAll(/^[ \t]*(Copy|Scale|Add|Triad):[ \t]+([0-9.eE+-]+)[ \t]+[0-9.eE+-]+[ \t]+[0-9.eE+-]+[ \t]+[0-9.eE+-]+[ \t]*\r?$/gmi)){
   const n=number(x[2]);if(n!==null)map[x[1]!.toLowerCase()]=n
  }
  if(!Object.hasOwn(map,'triad')||!['GB/s','MB/s'].includes(String(metric.Unit)))return null
  for(const [key,v] of Object.entries(map)){const name=key[0]!.toUpperCase()+key.slice(1);if(Object.hasOwn(metric,name))add(name,metric.Unit==='GB/s'?v/1000:v,String(metric.Unit))}
 }else if(rule.parserVersion==='cluskit-osu-v1'&&device==='cpu'){
  const lines=text.split(/\r?\n/),header=lines.findIndex((l,i)=>/^\s*#\s*Size\b/i.test(l)&&lines.slice(0,i).some(t=>/^\s*#\s*OSU\s/i.test(t)))
  if(header<0)return null
  const title=lines[header]!,latency=/Latency\s*\(us\)|Overall\s*\(us\)/i.test(title),bandwidth=/Bandwidth\s*\(MB\/s\)|\bMB\/s\b/i.test(title)
  if(latency===bandwidth)return null
  const unit=latency?'us':'MB/s'
  if(metric.Unit!==unit&&!(latency&&metric.Unit==='μs'))return null
  const points:{n:number;v:number}[]=[]
  for(const line of lines.slice(header+1)){
   if(!line.trim()&&!points.length)continue
   const row=/^\s*(\d+)\s+([0-9.eE+-]+)(?:\s+[0-9.eE+-]+)*\s*$/u.exec(line)
   if(!row)break
   const n=Number(row[1]),v=number(row[2])
   if(!Number.isSafeInteger(n)||v===null||v<0||points.length&&n<=points.at(-1)!.n)return null
   points.push({n,v})
  }
  const last=points.at(-1)
  if(!last)return null
  add('Size',last.n,'bytes');add(latency?'Latency':'Bandwidth',last.v,String(metric.Unit))
  if(latency&&Object.hasOwn(metric,'Gmean_result')){
   const mean=points.some(p=>p.v===0)?0:Math.exp(points.reduce((sum,p)=>sum+Math.log(p.v),0)/points.length)
   add('Gmean_result',mean,String(metric.Unit))
  }
  if(bandwidth&&Object.hasOwn(metric,'Rpeak_bw'))add('Rpeak_bw',Math.max(...points.map(p=>p.v)),String(metric.Unit))
  dimensions.minMessageBytes=points[0]!.n;dimensions.maxMessageBytes=last.n;dimensions.messageSizes=points.length
 }else return null
 return Object.keys(metrics).length?{metrics,dimensions}:null
}
function observedMetrics(rule:CoverageRule,m:Record<string,unknown>){
 const out:Record<string,Metric>=Object.create(null)
 for(const k of Object.keys(rule.metrics)){
  const v=Object.hasOwn(m,k)?number(m[k]):null
  const u=['N','NB','P','Q'].includes(k)?'count':k==='Time'?'s':k==='Residual'?'ratio':m.Unit
  if(v!==null&&typeof u==='string'&&/^[^\r\n]{1,32}$/u.test(u))out[k]={value:v,unit:u}
 }
 return out
}

function load(tx:CoverageTx,taskId:string,operationId:string){
 const row=tx.prepare(`SELECT o.*,b.provider_revision,b.target_snapshot_json,s.step_name,s.parser_version,s.params_json,r.run_id AS benchmark_run_id,r.target_ref AS root_ref,g.recovery_quarantine,g.recovery_generation
  FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id) JOIN benchmark_steps s ON s.step_id=o.step_id AND s.operation_id=o.operation_id
  JOIN benchmark_runs r ON r.run_id=s.run_id AND r.task_id=o.task_id JOIN runtime_state g ON g.singleton=1
  WHERE o.task_id=? AND o.operation_id=? AND o.kind IN ('benchmark_run','action')`).get(taskId,operationId)
 if(!row||row.recovery_quarantine!==0||row.generation!==row.recovery_generation||!row.remote_job_id||
    typeof row.provider_id!=='string'||typeof row.request_key!=='string'||typeof row.remote_job_id!=='string'||typeof row.provider_revision!=='string'||!row.provider_revision.trim()||row.kind==='benchmark_run'&&!stable(row.provider_revision))throw Error('benchmark_evidence_binding_unavailable')
 let frozen=decode(row.target_snapshot_json),original:ActionOriginalKey|undefined
 if(row.kind==='action'){
  const linked=tx.prepare(`SELECT s.preflight_json,s.preflight_hash,s.run_id,a.frozen_json,w.wait_id,w.version AS wait_version
   FROM benchmark_action_steps s JOIN action_operation_links a USING(step_execution_id)
   JOIN ops_waits w ON w.operation_id=a.operation_id WHERE s.step_id=? AND a.operation_id=?`).get(row.step_id!,operationId)
  if(!linked)throw Error('benchmark_action_binding_missing')
  const action=decode(linked.frozen_json) as unknown as FrozenAction,preflight=record(action?.domainPreflight)??decode(linked.preflight_json)
  if(!action?.domain||action.domain.kind!=='benchmark'||action.domain.stepId!==row.step_id||action.domain.runId!==linked.run_id||linked.run_id!==row.benchmark_run_id||
   action.operationId!==operationId||action.taskId!==taskId||action.providerId!==row.provider_id||action.providerRevision!==row.provider_revision||
   action.requestKey!==row.request_key||digestEvidence(preflight)!==action.domain.preflightHash)throw Error('benchmark_action_binding_changed')
  frozen=preflight
  original={operationId,taskId,providerId:row.provider_id,providerRevision:row.provider_revision,requestKey:row.request_key,remoteJobId:row.remote_job_id,
   generation:Number(row.generation),state:String(row.effect_state),waitId:String(linked.wait_id),waitVersion:Number(linked.wait_version),frozen:action}
 }
 if(!frozen||!Array.isArray(frozen.targets)||!frozen.targets.length)throw Error('benchmark_evidence_scope_unavailable')
 const targetNodes=new Map<string,{address:string,key:string,hasDevices:boolean}>()
 for(const value of frozen.targets){
  const r=record(value)
  if(!r||typeof r.address!=='string'||typeof r.objectRef!=='string'||typeof r.physicalKey!=='string'||!Array.isArray(r.devices))throw Error('benchmark_evidence_scope_unavailable')
  // An incomplete device entry is not an empty CPU-only selection.
  targetNodes.set(r.objectRef,{address:r.address,key:r.physicalKey,hasDevices:r.devices.length>0})
 }
 const cells=tx.prepare('SELECT cell_id,target_ref,required_rule_json FROM benchmark_plan_cells WHERE step_id=? AND active=1 ORDER BY cell_id').all(row.step_id!)
 let argumentDigest=String(row.params_digest)
 if(original){
  const {idempotency_key:ignoredKey,sync:ignoredSync,...business}=original.frozen.args as Record<string,unknown>
  if(ignoredKey!==original.requestKey||ignoredSync!==false||digestEvidence(original.frozen.wireArgs??original.frozen.args)!==row.params_digest)throw Error('benchmark_action_binding_changed')
  argumentDigest=digestEvidence(validateBenchmarkBusinessArguments(frozen as unknown as FrozenBenchmarkPreflight,record(decode(row.params_json)?.args)??{},business))
 }
 return {row,frozen,original,argumentDigest,targetNodes,cells,args:record(decode(row.params_json)?.args),providerId:row.provider_id,requestKey:row.request_key,remoteJobId:row.remote_job_id,providerRevision:row.provider_revision}
}
function build(status:ReturnType<typeof load>,events:unknown[],now:number){
 const output:{id:string;targetRef:string;observedAt:number;nativeId:string;metrics:Record<string,Metric>;binding:MeasurementBinding;rule:CoverageRule;nativeMetrics:Record<string,unknown>;device:unknown;success:boolean;selector:OriginalSelector;chart:string|null}[]=[]
 for(const event of events){
  const ev=record(event),d=record(ev?.data),r=record(d?.row),m=record(d?.metrics)
  if(!ev||ev.event!=='result'||ev.task_id!==status.remoteJobId||ev.main_id!==status.remoteJobId||ev.stage!=='benchmark'||!int(ev.seq)||
   !d||d.cli_summary!==undefined||d.cli_task_id!==undefined&&d.cli_task_id!==status.remoteJobId||!r||!m||!int(d.item_index)||d.item_index!==0||r.item_index!==undefined&&r.item_index!==d.item_index||
   !int(d.step)||d.step<1||r.step!==d.step||d.benchmark!==r.benchmark||typeof r.benchmark!=='string'||
   typeof d.result_id!=='string'||!goodGen.test(d.result_id))continue
  const end=String(r.end_time),measured=Date.parse(end),start=Date.parse(String(r.start_time??r.end_time)),created=Number(status.row.created_at)
  // Native RFC3339 often omits fractional seconds. The same operation can
  // finish in its starting second, while SQLite's admission retains ms.
  const precision=/T\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/u.test(end)?999:0,at=Math.max(created,measured)
  if(!int(at)||!int(start)||start>measured||measured+precision<created||at>now||!['succeeded','failed','canceled','skipped'].includes(String(r.status)))continue
  // ResultEventData projects the row's fields into data.metrics and per-point
  // dimensions. Check presence: DCU=0 is a card, whereas NUMA=0 is a CPU scope.
  const native=record(r.metrics),fields=record(native?.fields)
  const card=[m,fields].some(v=>v&&(Object.hasOwn(v,'DCU')||Object.hasOwn(v,'Card')))||
   Array.isArray(d.observations)&&d.observations.some(p=>record(record(p)?.dimensions)?.device_index!==undefined)
  // Older projections omit the nested metrics. If supplied, the business
  // verdict and any reported process exit must agree with the event.
  const success=r.status==='succeeded'&&(ev.state===undefined||ev.state===r.status)&&(ev.code===undefined||ev.code===0)&&
   (r.metrics===undefined||native?.state==='PASSED'&&(native.code===undefined||native.code===0)&&(native.raw_exit===undefined||native.raw_exit===0))
  for(const c of status.cells){
   const rule=asRule(decode(c.required_rule_json)),targetRef=String(c.target_ref)
   if(!rule||rule.benchmark!==r.benchmark||rule.parserVersion!==status.row.parser_version||rule.argumentDigest!==status.argumentDigest)continue
   const members=rule.memberRefs.map(ref=>status.targetNodes.get(ref))
   if(members.some((n,i)=>!n||n.key!==rule.memberKeys[i]))continue
   const nodes=members.map(x=>x!.address)
   const group=Number(d.group_id??(/^group-([0-9]+)$/.exec(String(d.group??''))?.[1]??NaN)),pair=record(d.ibperf)
   if(rule.scopeKind==='node'){
    if(targetRef!==rule.memberRefs[0]||!sameEndpoint(ev.node,nodes[0]!)||!sameEndpoint(r.node,nodes[0]!)||d.group||d.group_id!==undefined||d.nodes!==undefined&&!sameParts(d.nodes,nodes)||pair||r.osu_pair_group||r.group)continue
   }else if(!sameParts(d.nodes,nodes)||(!pair&&!Number.isSafeInteger(group))||pair&&(!sameEndpoint(pair.server_node,nodes[0]!)||!sameEndpoint(pair.client_node,nodes[1]!)||nodes.length!==2))continue
   // A requested accelerator selection alone is not observed physical card identity.
   // This verifier currently attests CPU logs; accelerator rows are historical until
   // a native archive carries a complete matching independent physical inventory.
   const deviceIds:string[]=[],device=r.device
   if(device!=='cpu'||d.device!==undefined&&d.device!==device||card||r.card_level!==undefined&&r.card_level!==false||
      rule.deviceIds?.length||members.some(n=>n!.hasDevices))deviceIds.push('unverified-device-scope')
   const binding:MeasurementBinding={benchmark:r.benchmark,scopeKind:rule.scopeKind,memberRefs:rule.memberRefs,memberKeys:rule.memberKeys,
    argumentDigest:status.argumentDigest,parserVersion:rule.parserVersion,sampleScale:nodes.length,deviceIds,actualConfig:{},
    measured:false,round:d.step,expectedRounds:int(status.args?.iterations)?status.args.iterations:1,executionStart:Number(status.row.created_at)}
   const id='bench-evidence-'+digestEvidence([status.providerId,status.requestKey,status.remoteJobId,d.result_id,c.cell_id])
   const [generation,seq]=d.result_id.split(':'),sequence=Number(seq)
   if(!Number.isSafeInteger(sequence))continue
   const selector:OriginalSelector={id,generation:generation!,sequence,benchmark:r.benchmark,item:d.item_index,step:d.step-1,nodes,
      ...(pair?{pair:nodes}:{}),...(Number.isSafeInteger(group)?{group}:{})}
   output.push({id,targetRef,observedAt:at,nativeId:d.result_id,metrics:observedMetrics(rule,m),binding,rule,nativeMetrics:m,device,success,selector,chart:chartWire(d,r)})
  }
 }
 return output
}

/** Owner/engine service, with no public path for passing in a result, file name or hash. */
export class BenchmarkEvidence {
 constructor(readonly store:Store,readonly provider:Provider,readonly now:()=>number=Date.now){}
 readonly #charts=new Map<string,Promise<void>>()
 chartProgress(taskId:string,operationId:string,signal?:AbortSignal){
  if(!('chartEvents' in this.provider)||typeof this.provider.chartEvents!=='function')return Promise.resolve()
  const key=JSON.stringify([taskId,operationId]),existing=this.#charts.get(key)
  if(existing)return existing
  const provider=this.provider as Provider&Pick<CluskitPool,'chartEvents'>
  const request=this.#chartProgress(provider,taskId,operationId,signal).finally(()=>{this.#charts.delete(key)})
  this.#charts.set(key,request);return request
 }
 async #chartProgress(provider:Provider&Pick<CluskitPool,'chartEvents'>,taskId:string,operationId:string,signal?:AbortSignal){
  signal?.throwIfAborted()
  const ready=this.store.readTx(tx=>({head:load(tx,taskId,operationId),cursor:tx.prepare('SELECT * FROM benchmark_chart_cursors WHERE operation_id=?').get(operationId)}))
  const {head,cursor}=ready
  if(cursor?.terminal===1||cursor&&this.now()-Number(cursor.sampled_at)<4000)return
  const from=Number(cursor?.next_seq??1)
  const page=await provider.chartEvents(head.providerId,head.requestKey,head.remoteJobId,head.providerRevision,from,...signal?[signal]:[])
  signal?.throwIfAborted()
  const samples:{sampleId:string;sourceSeq:number;targetRef:string;packet:string}[]=[]
  for(const value of page.events){
   const e=record(value),d=record(e?.data),sample=d?.sample_id,step=d?.step,seq=e?.seq,benchmark=d?.benchmark,
    maxStep=int(head.args?.iterations)?head.args.iterations:1
   if(!e||!d||e.stage!=='benchmark'||e.state!=='running'||d.event!=='BENCH_MEASUREMENT'||!int(seq)||
      !int(step)||step<1||step>maxStep||typeof benchmark!=='string'||benchmark!==head.args?.benchmark||typeof sample!=='string'||
      !Array.isArray(d.observations)||d.observations.length>128)continue
   const sampleKey=/^[A-Za-z0-9._-]{1,80}:(hpl|osu|rccl):0:(0|[1-9][0-9]*):([1-9][0-9]*):([1-9][0-9]*)$/u.exec(sample)
   if(!sampleKey||d.group!=='group-'+sampleKey[2]||Number(sampleKey[3])!==step)continue
   const owners=head.cells.flatMap(c=>{
    const r=asRule(decode(c.required_rule_json));if(!r||r.benchmark!==benchmark||r.scopeKind!=='group')return []
    const members=r.memberRefs.map(ref=>head.targetNodes.get(ref))
    if(members.some((m,i)=>!m||m.key!==r.memberKeys[i])||!sameParts(d.nodes,members.map(m=>m!.address)))return []
    return [{refs:r.memberRefs,target:String(c.target_ref)}]
   })
   if(owners.length!==1)continue
   const packet=chartWire(d,{status:'succeeded',device:d.device})
   if(packet===null)continue
   samples.push({sampleId:sample,sourceSeq:seq,targetRef:owners[0]!.target,
    packet:JSON.stringify({benchmark,round:step,targets:owners[0]!.refs,data:JSON.parse(packet),sampleOrdinal:Number(sampleKey[4])})})
  }
  this.store.writeTx(tx=>{
   const current=load(tx,taskId,operationId)
   if(current.providerId!==head.providerId||current.requestKey!==head.requestKey||current.remoteJobId!==head.remoteJobId||current.providerRevision!==head.providerRevision||
      current.row.generation!==head.row.generation||digestEvidence(current.cells)!==digestEvidence(head.cells))throw Error('benchmark_chart_binding_changed')
   const row=tx.prepare('SELECT next_seq,terminal FROM benchmark_chart_cursors WHERE operation_id=?').get(operationId)
   if((row?.next_seq??1)!==from||row?.terminal===1)return
   const count=Number(tx.prepare('SELECT count(*) AS total FROM benchmark_chart_samples WHERE operation_id=?').get(operationId)?.total??0)
   let n=count
   for(const p of samples){
    const known=tx.prepare('SELECT packet_json FROM benchmark_chart_samples WHERE operation_id=? AND sample_id=?').get(operationId,p.sampleId)
    if(known){if(known.packet_json!==p.packet)throw Error('conflicting_chart_progress_replay');continue}
    if(n>=4096)break
    tx.prepare('INSERT INTO benchmark_chart_samples(operation_id,sample_id,source_seq,target_ref,packet_json) VALUES(?,?,?,?,?)')
     .run(operationId,p.sampleId,p.sourceSeq,p.targetRef,p.packet)
    n++
   }
   tx.prepare(`INSERT INTO benchmark_chart_cursors(operation_id,next_seq,terminal,sampled_at,overflow)
    VALUES(?,?,?,?,?) ON CONFLICT(operation_id) DO UPDATE SET next_seq=excluded.next_seq,terminal=excluded.terminal,
      sampled_at=excluded.sampled_at,overflow=excluded.overflow`)
    .run(operationId,page.next,page.terminal||n>=4096?1:0,this.now(),n>=4096?1:0)
  })
 }
 async collect(taskId:string,operationId:string){
  const head=this.store.readTx(tx=>load(tx,taskId,operationId))
  const events=head.original?await (this.provider.actionEvidenceEvents?.(head.original)??Promise.reject(Error('benchmark_action_evidence_unavailable'))):
   await this.provider.evidenceEvents(head.providerId,head.requestKey,head.remoteJobId,head.providerRevision)
  const rows=build(head,events,this.now())
  const selectors=rows.filter(r=>r.success&&r.binding.deviceIds.length===0).map(r=>r.selector)
  const originals=head.original?await (this.provider.actionOriginalLogs?.(head.original,selectors)??Promise.resolve(new Map<string,Buffer>())):
   await this.provider.originalLogs(head.remoteJobId,head.providerRevision,selectors)
  const observed=rows.map(r=>{
   const bytes=originals.get(r.id)
   let verified:ReturnType<typeof originalMetrics>=null
   if(bytes&&r.success&&r.binding.deviceIds.length===0)try{verified=originalMetrics(r.rule,r.nativeMetrics,bytes,r.device)}catch{/* disagreeing bytes cannot score */}
   const metrics=verified?.metrics??r.metrics,binding={...r.binding,actualConfig:verified?.dimensions??{},measured:!!verified},
         original=verified?bytes!:null
   // Preserve successful fingerprints (including late original delivery),
   // but never let the same result ID turn a failed observation into a pass.
   return {...r,metrics,binding,original,fingerprint:digestEvidence([r.nativeId,r.targetRef,r.observedAt,r.nativeMetrics,r.binding,...(r.success?[]:['unsuccessful'])]),
      originalSha:original?createHash('sha256').update(original).digest('hex'):null}
  })
  return this.store.writeTx(tx=>{
   const current=load(tx,taskId,operationId)
   if(current.providerId!==head.providerId||current.requestKey!==head.requestKey||current.remoteJobId!==head.remoteJobId||current.providerRevision!==head.providerRevision||
     digestEvidence(current.cells)!==digestEvidence(head.cells))throw Error('benchmark_evidence_binding_changed')
   for(const r of observed){
    const evidenceId=r.originalSha?r.id+'-original':r.id,when=this.now()
    const found=tx.prepare('SELECT remote_fingerprint,original_sha256 FROM benchmark_result_sources WHERE result_id=? OR result_id=?').all(r.id,r.id+'-original')
    if(found.some(v=>v.remote_fingerprint!==r.fingerprint||v.original_sha256!==null&&r.originalSha!==null&&v.original_sha256!==r.originalSha))throw Error('conflicting_benchmark_replay')
    if(found.length&&(!r.originalSha||found.some(v=>v.original_sha256!==null))){
     const stored=tx.prepare('SELECT result_id FROM benchmark_result_sources WHERE result_id=? OR result_id=? ORDER BY original_sha256 DESC LIMIT 1').get(r.id,r.id+'-original')
     if(stored?.result_id)saveChartObservation(tx,String(stored.result_id),r.chart,when)
     continue
    }
    const uri='cluskit://benchmark-evidence/'+evidenceId
    tx.prepare(`INSERT INTO benchmark_results(result_id,step_id,operation_id,object_ref,metrics_json,evidence_uri,parser_version,applicability,recorded_at)
      VALUES(?,?,?,?,?,?,?, ?,?)`).run(evidenceId,current.row.step_id!,operationId,r.targetRef,JSON.stringify(r.metrics),uri,r.rule.parserVersion,r.binding.measured?'current':'review_required',when)
    tx.prepare(`INSERT INTO benchmark_result_sources(result_id,provider_id,request_key,provider_revision,remote_job_id,native_result_id,remote_fingerprint,
      original_sha256,original_bytes,rule_binding_json,observed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(evidenceId,head.providerId,head.requestKey,head.providerRevision,
      head.remoteJobId,r.nativeId,r.fingerprint,r.originalSha,r.original,JSON.stringify(r.binding),r.observedAt)
    saveChartObservation(tx,evidenceId,r.chart,when)
   }
   return coverageReport(tx,{taskId,targetRef:String(current.row.root_ref),now:this.now()})
  })
 }
}

function saveChartObservation(tx:CoverageTx,resultId:string,proof:string|null,when:number){
 if(proof===null)return
 const prior=tx.prepare('SELECT observation_json FROM benchmark_chart_receipts WHERE result_id=?').get(resultId)
 if(prior){
  if(prior.observation_json!==proof)throw Error('conflicting_chart_observation_replay')
  return
 }
 tx.prepare('INSERT INTO benchmark_chart_receipts(result_id,observation_json,recorded_at) VALUES(?,?,?)').run(resultId,proof,when)
}
