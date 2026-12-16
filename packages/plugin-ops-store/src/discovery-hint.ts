import {isIPv4} from 'node:net'
import {isDeepStrictEqual} from 'node:util'
import {createHash} from 'node:crypto'
import {assertAssistantDisplayIn,currentAssistantIn,assistantObjectScopeSql} from './assistant-identity.ts'
import type {Sql as Tx} from './db.ts'
import type {RouterQuerySnapshot} from './router-context.ts'

type DockTarget={sessionId:string;taskId:string}
export type DockDiscoveryCounts={total:number;ready:number;conflict:number;admitted:number;deferred:number;macOnly:number;multipleMac:number
 batchReceipt?:{status:'complete'|'partial';targets:number;succeeded:number}|{status:'unsuccessful'|'unverified'}}
export type DockDiscovery={state:'blocked';reason?:'format'|'scope'|'version'}|({planId:string;name:string;revision:number;target:string;targets?:string[];source:string;
 connectionId:string;connectionRevision:number;requestKey:string;manualOnly?:true}&({state:'review'|'waiting';scopeMismatch?:true}|{state:'settled';counts:DockDiscoveryCounts}|{state:'ready';batchId:string;counts:DockDiscoveryCounts}))
// This hint is neither a model tool nor an execution grant. Only a whole,
// persisted owner request can nominate ONE existing plan version and its exact set of targets.
// Never use a task title, a reply or a provider's list of suggested targets.
export function discoveryReference(text:string){
 if(text.length>320||/[\r\n]/u.test(text))return
 // A complete, restrictive restatement of the same two-host in-band check
 // can nominate the very same review, never an action. No free-form tail,
 // negated request, partial clause or additional instruction is discarded.
 const match=/^(?:请)?按发现计划「([\p{L}\p{N} ._-]{1,120})」第 *([1-9][0-9]{0,8}) *版(单次)?(?:核对|复核)资产 +([a-zA-Z0-9][a-zA-Z0-9.-]{0,126}(?:、[0-9.]{7,15}){0,9})([，,；;。] *(?:只|仅)核对这(?:两|2)台的带内资产[，,] *不查(?:询)?带外[，,] *不纳管[，,] *不(?:修)?改配置)?[。]?$/u.exec(text.trim())
 if(!match||match[1]!==match[1]?.trim())return
 const target=match[4]!,targets=target.split('、')
 if(match[5]&&targets.length!==2)return
 // Literal batches are an explicit one-shot only. No range expansion, host
 // resolution, sorting, inferred plan members or implicit scheduled execution.
 if(targets.length>1&&(!match[3]||!targets.every(isIPv4)||new Set(targets).size!==targets.length))return
 if(/^[0-9.]+-[0-9.]+$/u.test(target))return
 return {name:match[1]!,revision:Number(match[2]),target,...targets.length>1?{targets}:{},...match[3]?{manualOnly:true as const}:{}}
}
// The caller has already established task ownership. Re-read the original
// attempt and check the display, actor, generation and stop fence here.
export function discoveryHint(tx:Tx,q:DockTarget):DockDiscovery|undefined{
 const rows=tx.prepare(`SELECT tr.trigger_id,tr.received_at,tr.payload_json,j.quote,r.generation
  FROM task_runs r JOIN tasks t ON r.task_id=t.id
  JOIN assistant_inputs i ON i.input_id=r.cause_ref
  JOIN assistant_triggers tr ON tr.trigger_id=i.trigger_id
  JOIN assistant_sources s ON s.source_id=tr.source_id
  JOIN assistant_input_ownership o ON o.task_id=r.task_id AND o.input_id=i.input_id
  JOIN assistant_intents j ON j.derived_input_id=i.input_id
  JOIN runtime_state k ON k.singleton=1 AND k.recovery_generation=r.generation
  WHERE r.task_id=? AND t.status='waiting_user' AND t.control_intent='run' AND r.control_revision=t.control_revision
   AND r.cause_kind='admission' AND r.state='waiting' AND r.contract_revision=t.current_contract_revision
   AND j.state='committed' AND j.kind='accept' AND json_extract(j.result_json,'$.taskId')=r.task_id
   AND i.session_id=? AND s.source_id=? AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1
   AND o.mode='own' AND o.state='handled' AND k.recovery_quarantine=0
   AND NOT EXISTS(SELECT 1 FROM assistant_intents x WHERE x.parent_input_id=j.parent_input_id AND x.intent_id<>j.intent_id)
  LIMIT 2`).all(q.taskId,q.sessionId,'assistant:'+q.sessionId)
 const r=rows[0]
 if(rows.length!==1||!r||typeof r.quote!=='string')return
 const asked=discoveryReference(r.quote)
 const original=JSON.parse(String(r.payload_json))
 if(original.content!==r.quote||original.sessionId!==q.sessionId||original.taskId||original.referenceTaskId||original.materialIds?.length)return
 if(!asked)return /^(?:请)?按发现计划「/u.test(r.quote.trim())?{state:'blocked',reason:'format'}:undefined
 const a=assertAssistantDisplayIn(tx,q.sessionId)
 const plans=tx.prepare(`SELECT p.*,coalesce(c.display_name,c.name) AS source,c.revision AS connection_revision
  FROM discovery_plans p LEFT JOIN mcp_connections c ON c.id=p.connection_id AND c.enabled=1 AND c.handshake_state='healthy'
  WHERE p.name=? LIMIT 2`).all(asked.name)
 const plan=plans[0],blocked={state:'blocked'} as const
 // enabled controls the timer. Only a separate explicit one-shot request
 // can nominate a timer-off plan. Neither branch changes that saved setting.
 if(plans.length===1&&plan&&plan.revision!==asked.revision)return {state:'blocked',reason:'version'}
 if(plans.length!==1||!plan||plan.enabled!==(asked.manualOnly?0:1)||plan.source_kind!=='inband_ssh'||
    Number(plan.updated_at)>Number(r.received_at)||typeof plan.source!=='string'||
    tx.prepare('SELECT 1 FROM discovery_mcp_plans WHERE plan_id=?').get(plan.id!))return blocked
 const {scope,review}=JSON.parse(String(plan.scope_json))
 if(!scope||!review||Object.keys(scope).join()!=='targets'||!Array.isArray(scope.targets)||review.revision!==plan.connection_revision)return blocked
 // Conversational order does not grant a new scope. Both lists must
 // contain exactly the same unique members. Only the reviewed plan supplies
 // the display and wire order; the owner's original quote is never rewritten.
 const targets:string[]=scope.targets,members=new Set(asked.targets??[asked.target])
 if(targets.length!==members.size||new Set(targets).size!==targets.length||!targets.every(t=>members.has(t)))
  return {state:'blocked',reason:'scope'}
 // The existing ledger deduplicates this key across lost acknowledgments and UI reloads.
 const requestKey='reviewed-plan:'+createHash('sha256').update(JSON.stringify([a.assistantId,a.revision,q.taskId,r.trigger_id])).digest('hex')
 const pin={...asked,...asked.targets?{target:targets.join('、'),targets}:{},planId:String(plan.id),source:plan.source,connectionId:String(plan.connection_id),connectionRevision:Number(plan.connection_revision),requestKey}
 const l=tx.prepare('SELECT * FROM discovery_scan_leases WHERE request_key=?').get(requestKey)
 if(!l)return {...pin,state:'review'}
 if(l.plan_id!==plan.id||l.generation!==r.generation||l.provider_id!==plan.connection_id||l.provider_revision!==plan.connection_revision||
   JSON.parse(String(l.binding_json)).planRevision!==asked.revision)return blocked
 if(!l.settled_at||l.outcome_unknown!==0){
  const mismatch=asked.targets&&tx.prepare("SELECT 1 FROM discovery_occurrences WHERE lease_id=? AND reason='discovery_scope_mismatch'").get(l.lease_id!)
  return {...pin,state:'waiting',...mismatch?{scopeMismatch:true as const}:{}}
 }
 const counts=discoveryCounts(tx,String(l.lease_id))
 if(asked.targets){
  // A verified native batch contributes exactly one observation per successful
  // target. Never substitute candidate counts, infer failures by subtraction,
  // or assign a failed address from the order of the returned observations.
  const o=tx.prepare('SELECT status,reason,observation_count FROM discovery_occurrences WHERE lease_id=?').get(l.lease_id!)
  const succeeded=o?.observation_count,n=targets.length
  if(o?.status==='completed'&&typeof succeeded==='number'&&Number.isSafeInteger(succeeded)&&succeeded>=0&&succeeded<=n&&
     l.coverage===succeeded/n*100&&o.reason===(succeeded===n?null:'partial_results')){
   counts.batchReceipt={status:succeeded===n?'complete':'partial',targets:n,succeeded}
  }else counts.batchReceipt={status:o?.status==='failed'&&o.reason==='remote_discovery_failed'?'unsuccessful':'unverified'}
 }
 if(l.remote_scan_id&&(counts.ready||counts.conflict))return {...pin,state:'ready',batchId:String(l.lease_id),counts}
 return {...pin,state:'settled',counts}
}

// Project only counts, never identifiers or operator-entered reasons. An empty
// normalized serial list cannot distinguish a missing field from a placeholder.
export function discoveryCounts(tx:Tx,batchId:string):DockDiscoveryCounts{
 const r=tx.prepare(`WITH items AS (
  SELECT status,CASE WHEN status='deferred' AND primary_identity_kind='ethernet_mac'
   AND json_type(payload_json,'$.deferredReason') IS NULL
   AND json_extract(payload_json,'$.reason')='mac_review_required'
   AND json_type(payload_json,'$.observedSerial')='array' AND json_array_length(payload_json,'$.observedSerial')=0
   AND json_type(payload_json,'$.observedMac')='array'
   THEN json_array_length(payload_json,'$.observedMac') ELSE 0 END AS n
  FROM discovery_candidates WHERE batch_id=?)
  SELECT count(*) total, count(*) FILTER(WHERE status='ready') ready,
   count(*) FILTER(WHERE status='conflict') conflict, count(*) FILTER(WHERE status='admitted') admitted,
   count(*) FILTER(WHERE status='deferred') deferred, count(*) FILTER(WHERE n>0) macOnly,
   count(*) FILTER(WHERE n>1) multipleMac FROM items`).get(batchId)!
 return {total:Number(r.total),ready:Number(r.ready),conflict:Number(r.conflict),admitted:Number(r.admitted),
  deferred:Number(r.deferred),macOnly:Number(r.macOnly),multipleMac:Number(r.multipleMac)}
}

// Presentation only, after a single validated local query. A model's quote,
// task title or count-only question cannot opt an owner into an address list.
function requestedMembers(tx:Tx,session:string,task:string,snapshot:RouterQuerySnapshot){
 const rows=tx.prepare(`SELECT t.payload_json,t.payload_digest FROM router_query_snapshots r
  JOIN assistant_route_batch_inputs b ON b.batch_id=r.batch_id
  JOIN assistant_inputs i ON i.input_id=b.input_id
  JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
  JOIN assistant_sources s ON s.source_id=t.source_id
  WHERE r.snapshot_id=? AND r.session_id=? AND r.generation=? AND r.kind=?
   AND i.session_id=r.session_id AND i.parent_input_id IS NULL AND s.source_id=?
   AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1
   AND NOT EXISTS(SELECT 1 FROM assistant_route_batch_inputs other WHERE other.batch_id=b.batch_id AND other.ordinal<>b.ordinal) LIMIT 2`)
  .all(snapshot.snapshotId,session,snapshot.generation,snapshot.kind,'assistant:'+session)
 const row=rows[0]
 if(rows.length!==1||!row||typeof row.payload_json!=='string'||sha(row.payload_json)!==row.payload_digest)return false
 const r=JSON.parse(row.payload_json)
 if(r.sessionId!==session||r.referenceTaskId!==task||r.taskId||r.materialIds?.length!==0||
    typeof r.content!=='string'||r.content.length>240)return false
 // Select a detail level, not a command. A restriction on rescans or cards is
 // not a restriction on member detail. Do not treat a count as a list.
 const text=r.content.replace(/\s+/gu,'').replace(
  /(?:不要|别|不需(?:要)?|无需)(?:(?:显示|出|发|用|生成)?卡片|(?:再|重新|再次|重)?扫(?:描)?|(?:检查|核对|查|验证|对比)(?:配置)?基线)/gu,'')
 if(/不|无需|省略|别|隐藏|脱敏|匿名|避免|禁止|仅报|只(?:要|报|看|给|说|显示)(?:个|总)?(?:数量|数字|台数|数目)|纳管|入库|序列号|凭据|密码|地址以外/u.test(text))return false
 const list=/哪(?:几台|一台|些(?:节点|主机|目标|设备|机器|IP|地址))|(?:列出|列一下|给我|显示)(?:具体)?(?:节点|主机|目标|设备|机器)(?:名单|清单|列表|地址)/iu
 return text.split(/[。？！；!?;]/u).some((part:string)=>/发现|查到|查了|查过|扫描|核对过|核对了|成功回执|拿到结果/u.test(part)&&list.test(part))
}
const sha=(text:string)=>createHash('sha256').update(text).digest('hex')

// Successful observations are retained even for targets with no candidate.
// The observation table has no batch column: the timestamp only narrows
// lookup; the lease-bound observation IDs and full input digest prove scope.
function memberSummary(tx:Tx,hint:Extract<DockDiscovery,{state:'ready'|'settled'}>,generation:number,succeeded:number){
 const targets=hint.targets
 if(!targets||!hint.manualOnly)return
 const row=tx.prepare(`SELECT l.lease_id,l.binding_json,b.input_digest,b.received_at FROM discovery_scan_leases l
  JOIN discovery_identity_batches b ON b.batch_id=l.lease_id AND b.received_at=l.settled_at
  WHERE l.request_key=? AND l.generation=? AND l.outcome_unknown=0 AND length(l.remote_scan_id)>0`).get(hint.requestKey,generation)
 if(!row)return
 const binding=JSON.parse(String(row.binding_json))
 if(binding.kind!=='inband_ssh'||binding.connectionId!==hint.connectionId||binding.revision!==hint.connectionRevision||
   JSON.stringify(binding.scope)!==JSON.stringify({targets})||binding.selection)return
 const found=new Set<string>(),samples:string[]=[]
 const rows=tx.prepare(`SELECT observation_id,sampled_at,payload_json FROM discovery_observations
  WHERE received_at=? AND channel='inband_ssh' LIMIT 513`).all(row.received_at!)
 if(rows.length>512)return
 for(const o of rows){
  const raw=String(o.payload_json)
  if('obs:'+sha('['+JSON.stringify(row.lease_id)+','+raw+']')!==o.observation_id)continue
  const s=JSON.parse(raw)
  if(s.channel!=='inband_ssh'||s.sourceKey!=='mcp:'+hint.connectionId||s.sampledAt!==o.sampled_at||
     !targets.includes(s.address)||found.has(s.address))return
  found.add(s.address);samples.push(raw)
 }
 if(samples.length!==succeeded||sha('['+samples.sort().join(',')+']')!==row.input_digest)return
 const good=targets.filter(ip=>found.has(ip)),unknown=targets.filter(ip=>!found.has(ip))
 return (good.length?'已查到结果：'+good.join('、')+'。':'')+
  (unknown.length?'未见成功回执：'+unknown.join('、')+'。不能据此判断这些节点是否实际完成了检查。':'')
}

// An explicit owner reference plus a single request for the certified
// receipt is equivalent to opening its local summary. Never infer a target,
// classify ordinary messages, consume another instruction or answer a Wait.
export function receiptOnly(content:string){
 const clauses=content.trim().split(/[。？！；，、,.?!;\n]+/u).map(s=>s.trim()).filter(Boolean)
 const lookup=/^(?:请)?(?:只|仅)(?:用文字)?(?:查看?|读(?:取)?|根据|看)(?:一下)?(?:刚才|这次|本次|原来|原)?的?(?:发现)?回执$/u
 const counts=/^(?:(?:这批|本次|这次)?(?:发现|扫描)?(?:成功|查到)了?(?:几台|多少台|多少个目标)|哪些(?:节点)?已(?:经)?纳管|已(?:经)?纳管了?(?:几台|多少台))$/u
 return clauses.some(s=>lookup.test(s))&&clauses.some(s=>counts.test(s))&&
  clauses.every(s=>lookup.test(s)||counts.test(s)||/^(?:不要|不用|无需|不)(?:再|重新|重复|重)扫(?:描)?$/u.test(s))
}

// Use the same proof before capturing the snapshot and again inside commit,
// including replay after a restart. A new source, lease or owner cannot inherit
// an old local request. This key is not a model call or a hardware action.
export function localReceiptKey(tx:Tx,q:DockTarget&{batchId:string;inputId:string;content:string;generation:number}){
 if(!q.taskId||q.content.length>240||!receiptOnly(q.content))return
 const rows=tx.prepare(`SELECT t.payload_json,t.payload_digest,t.event_id FROM assistant_route_batch_inputs b
  JOIN assistant_inputs i ON i.input_id=b.input_id
  JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
  JOIN assistant_sources s ON s.source_id=t.source_id
  WHERE b.batch_id=? AND i.input_id=? AND i.session_id=? AND i.parent_input_id IS NULL AND i.task_id IS NULL
   AND i.state='pending_route' AND i.fragment_content IS NULL AND s.source_id=? AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1
   AND ${assistantObjectScopeSql('input','i.input_id')}
   AND NOT EXISTS(SELECT 1 FROM assistant_route_batch_inputs x WHERE x.batch_id=b.batch_id AND x.input_id<>i.input_id)
   AND NOT EXISTS(SELECT 1 FROM assistant_input_ownership o WHERE o.input_id=i.input_id)
   AND NOT EXISTS(SELECT 1 FROM router_model_charges m WHERE m.batch_id=b.batch_id)
  LIMIT 2`).all(q.batchId,q.inputId,q.sessionId,'assistant:'+q.sessionId,q.sessionId)
 const r=rows[0]
 if(rows.length!==1||!r||typeof r.payload_json!=='string'||sha(r.payload_json)!==r.payload_digest)return
 const raw=JSON.parse(r.payload_json)
 if(raw.sessionId!==q.sessionId||raw.clientMessageId!==r.event_id||raw.content!==q.content||raw.referenceTaskId!==q.taskId||
    raw.taskId!==undefined||raw.materialIds?.length!==0)return
 const hint=discoveryHint(tx,q)
 if(hint?.state!=='ready'||!hint.manualOnly||hint.targets?.length!==2)return
 // A same-version plan can be parked for review independently of the
 // connection's health. Recheck all three tool digests on the sealed lease.
 const plan=tx.prepare(`SELECT p.scope_json,l.binding_json FROM discovery_plans p
  JOIN discovery_native_review n ON n.plan_id=p.id AND n.review_state='ready'
  JOIN discovery_scan_leases l ON l.plan_id=p.id AND l.lease_id=?
  WHERE p.id=? AND p.revision=? AND l.generation=? AND l.outcome_unknown=0`)
  .get(hint.batchId,hint.planId,hint.revision,q.generation)
 if(!plan)return
 const {scope,review}=JSON.parse(String(plan.scope_json))
 if(!isDeepStrictEqual(JSON.parse(String(plan.binding_json)),{...review,connectionId:hint.connectionId,
    kind:'inband_ssh',scope,planRevision:hint.revision}))return
 const c=hint.counts,b=c.batchReceipt
 if(!b||b.status!=='complete'&&b.status!=='partial'||b.targets!==2||b.succeeded!==(b.status==='complete'?2:1)||
    c.total!==b.succeeded||c.ready!==b.succeeded||c.admitted!==0||!memberSummary(tx,hint,q.generation,b.succeeded))return
 const key=[q.batchId,r.payload_digest,hint.requestKey,hint.batchId,q.generation]
 if(b.status==='partial'){
  // Only one sealed positive observation, not an unknown lease. Bind the
  // one candidate to that original; do not infer why the other is absent.
  const proof=tx.prepare(`SELECT o.observation_id,o.payload_json,c.payload_json AS candidate
   FROM discovery_scan_leases l
   JOIN discovery_occurrences e ON e.lease_id=l.lease_id AND e.plan_id=l.plan_id
    AND e.scheduled_at_utc=l.scheduled_at_utc AND e.finished_at=l.settled_at
    AND e.status='completed' AND e.reason='partial_results' AND e.observation_count=1
   JOIN discovery_candidates c ON c.batch_id=l.lease_id AND c.status='ready'
    AND c.admitted_asset_ref IS NULL AND c.conflict_asset_ref IS NULL
   JOIN discovery_observations o ON o.observation_id=json_extract(c.payload_json,'$.observationIds[0]')
    AND o.channel='inband_ssh' AND o.received_at=l.settled_at
   WHERE l.lease_id=?`).get(hint.batchId)
  if(!proof||typeof proof.payload_json!=='string'||typeof proof.candidate!=='string')return
  const candidate=JSON.parse(proof.candidate)
  if(proof.observation_id!=='obs:'+sha('['+JSON.stringify(hint.batchId)+','+proof.payload_json+']')||
     !isDeepStrictEqual(candidate.observationIds,[proof.observation_id])||
     !isDeepStrictEqual(candidate.samples,[JSON.parse(proof.payload_json)]))return
  key.push('partial',proof.observation_id)
 }
 return 'local-receipt:'+sha(JSON.stringify(key))
}

// Enrich only an explicit, already validated owner task lookup, in the same
// transaction as the query receipt. Never send the plan, targets or lease to
// the model, broaden search results, answer a Wait or initiate a scan.
export function discoveryQueryReply(tx:Tx,q:{sessionId:string;referenceTaskId?:string},snapshot:RouterQuerySnapshot){
 const id=q.referenceTaskId,ref=snapshot.refs[0]
 if(!id||ref?.kind!=='task'||ref.id!==id||snapshot.refs.some(r=>r.taskId!==id)||
   currentAssistantIn(tx)?.displaySessionId!==q.sessionId)return
 if(snapshot.kind==='search'){
  if(snapshot.refs.length!==1||snapshot.result.continuation||snapshot.result.nextCursor)return
 }else if(snapshot.kind!=='read'||snapshot.result.offset!==0||snapshot.result.complete!==true)return
 const task=tx.prepare("SELECT title FROM tasks WHERE task_kind='general' AND status='waiting_user' AND id=? AND "+assistantObjectScopeSql('task','id')).get(id,q.sessionId)
 if(!task)return
 const hint=discoveryHint(tx,{sessionId:q.sessionId,taskId:id})
 if(hint?.state!=='ready'&&hint?.state!=='settled')return
 const c=hint.counts,b=c.batchReceipt
 if(!b||b.status!=='partial'&&b.status!=='complete')return
 const coverage='已收到 '+b.succeeded+'/'+b.targets+' 个目标的成功回执。'
 let members:string|undefined
 try{
  if(requestedMembers(tx,q.sessionId,id,snapshot))
   members=memberSummary(tx,hint,snapshot.generation,b.succeeded)??'原始记录不足以逐台确认。'
 }catch{members='原始记录不足以逐台确认。'}
 const why=members??(b.status==='partial'?'其余目标的结果仍待核实，现有记录无法确定具体原因。':'')
 return '「'+Array.from(String(task.title)).slice(0,200).join('')+'」'+coverage+why+
  '发现候选 '+c.total+' 项，已纳管 '+c.admitted+' 项。此次仅查看原回执，未重新扫描。'
}
