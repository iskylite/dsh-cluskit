import {reviewedDiscoveryHistoryIn} from './discovery-review-wait.ts'
import type {Sql} from './db.ts'
import {assistantObjectScopeSql,currentAssistantIn} from './assistant-identity.ts'
import {discoveryHint,discoveryQueryReply} from './discovery-hint.ts'
import type {RouterQuerySnapshot} from './router-context.ts'

type Verdict={version:number;required:number;matched:number;different:number}
export type ConfigurationVerdictReader=(tx:Sql,q:{sessionId:string;batchId:string;objectRef:string})=>Verdict|'source_unconfigured'|undefined
const unsupported='本次只查了任务记录，未重新核对配置。没有可用于判断当前配置是否与基线一致的报告。'
const path='请先核实目标身份，再用已审核的只读版本来源和已发布的基线逐项核对。'
const select='请先从任务清单引用原来的单节点发现任务。'
// A presentation selector after a validated local query, never a command
// parser or an authority to open a profile, start a read or change the task.
export function configurationQueryReply(tx:Sql,q:{sessionId:string;referenceTaskId?:string},snapshot:RouterQuerySnapshot,
 inputId:unknown,quote:unknown,reader?:ConfigurationVerdictReader){
 if(typeof quote!=='string'||typeof inputId!=='string'||quote.length>64)return
 // A member list and a baseline caveat can share one already validated
 // owner lookup. Match whole clauses, never trim an action into a query.
 const clauses=quote.trim().split(/[。？?，,；;]/u).map(part=>part.trim()).filter(Boolean)
 const coverage=clauses.find(part=>/^(?:这次|本次|这批)?(?:发现)?(?:实际)?(?:查过|查了|查到|发现了)(?:哪几台|哪些节点)(?:节点|机器)?$/u.test(part))
 const details=clauses.filter(part=>part!==coverage&&!/^(?:只用文字|不要重扫|不要重新扫描)$/u.test(part))
 if(details.length!==1)return
 const question=/^(?:请|帮我|请帮我)? *(?:查|查下|查一下|查询|看看|核对|核对一下|检查|检查一下)? *(?:这个任务的|这台机器的|这台节点的|该节点的|当前|((?:这批|这些|所有)(?:节点|机器)的?))?配置 *(?:是否|是不是)? *(?:都 *)?(?:(?:与|和|跟) *(?:已发布的|配置)?基线 *一致|符合 *(?:已发布的|配置)?基线)(?:吗|么)?[？?。]?$/u.exec(details[0]!)
 if(!question)return
 const {sessionId,referenceTaskId:id}=q
 if(currentAssistantIn(tx)?.displaySessionId!==sessionId)return
 const origin=tx.prepare(`SELECT 1 FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id)
  JOIN assistant_sources s USING(source_id) JOIN assistant_route_batch_inputs b ON b.input_id=i.input_id
  JOIN router_query_snapshots r ON r.batch_id=b.batch_id
  WHERE i.input_id=? AND i.parent_input_id IS NULL AND i.session_id=? AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1
    AND s.source_id=? AND r.snapshot_id=? AND r.session_id=i.session_id
    AND json_extract(t.payload_json,'$.content')=? AND json_extract(t.payload_json,'$.referenceTaskId') IS ?
    AND json_array_length(t.payload_json,'$.materialIds')=0`).get(inputId,sessionId,'assistant:'+sessionId,snapshot.snapshotId,quote,id??null)
 if(!origin)return
 if(!id)return unsupported+select
 if(snapshot.refs[0]?.kind!=='task'||snapshot.refs[0].id!==id||snapshot.refs.some(r=>r.taskId!==id))return unsupported+select
 if(snapshot.kind==='search'){
  if(snapshot.refs.length!==1||snapshot.result.continuation||snapshot.result.nextCursor)return unsupported+select
 }else if(snapshot.kind!=='read'||snapshot.result.offset!==0||snapshot.result.complete!==true)return unsupported+select
 const task=tx.prepare('SELECT task_kind FROM tasks WHERE id=? AND '+assistantObjectScopeSql('task','id')).get(id,sessionId)
 if(!task)return
 // Do not use a valid single-node verdict to answer a question about a group.
 if(question[1]||coverage){
  const summary=coverage&&discoveryQueryReply(tx,q,snapshot)
  return (summary?summary+'\n':'')+unsupported+'批量发现结果不能代替逐节点的配置核对。'+path
 }
 if(task.task_kind!=='general')return unsupported+path
 const hint=discoveryHint(tx,{sessionId,taskId:id})
 let asset
 if(!hint){
  try{asset=reviewedDiscoveryHistoryIn(tx,sessionId,id,snapshot.generation)}catch{return unsupported+path}
 }else{
  if(hint.state!=='settled'&&hint.state!=='ready')return unsupported+path
  if(hint.targets)return unsupported+'批量发现结果不能代替逐节点的配置核对。'+path
  if(!hint.manualOnly||hint.counts.total!==1||hint.counts.admitted!==1)return unsupported+path
  asset=tx.prepare(`SELECT l.lease_id,c.admitted_asset_ref FROM discovery_scan_leases l
   JOIN discovery_candidates c ON c.batch_id=l.lease_id WHERE l.request_key=? AND l.generation=? AND length(l.remote_scan_id)>0
   AND c.status='admitted'`).get(hint.requestKey,snapshot.generation)
 }
 if(!reader||!asset||typeof asset.admitted_asset_ref!=='string')return unsupported+path
 try{
  const v=reader(tx,{sessionId,batchId:String(asset.lease_id),objectRef:asset.admitted_asset_ref})
  if(v==='source_unconfigured')return unsupported+'当前没有配置只读版本来源。请先接入并审核来源；本次未向节点发起请求。'
  if(v&&[v.version,v.required,v.matched,v.different].every(n=>Number.isSafeInteger(n)&&n>=0)&&v.version>0&&
    v.required>0&&v.required<=6&&v.matched+v.different===v.required)
   return '按该节点仍有效的核对报告，基线第 '+v.version+' 版要求的 '+v.required+' 个版本字段中，'+
    (v.different?v.matched+' 项一致，'+v.different+' 项不一致。':'全部一致。')+'本次只读原报告，未重新采集或修改配置。'
 }catch{/* Stale approval, target, provider or version is not a verdict. */}
 return unsupported+path
}
