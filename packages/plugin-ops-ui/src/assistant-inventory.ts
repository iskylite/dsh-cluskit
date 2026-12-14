import {isDeepStrictEqual} from 'node:util'
import type {Context} from '@deepseek-ai/cordis'
import {assertAssistantDisplayIn,type WorkerClaim,type WorkerReport} from '@cluskit/plugin-ops-store'
import {inventoryNodeIn} from '@cluskit/plugin-cluster-ledger'
import {z} from 'zod'

// This is a target verifier, never a message dispatcher. The Router must
// accept the whole utterance and the Worker must propose this one read.
// An explicit name is literal, never an alias. There is no last-task default.
export function inventoryInquiry(text:string){
 if(text.length>220||/[\u0000-\u001f\u007f\u2028\u2029]/u.test(text))return
 // An explicit trailing connection is a literal display name, never an
 // address suffix. Match the entire owner sentence, including its read-only
 // constraint. No inference from prior turns or a model-selected fragment.
 const direct=/^(?:请 *)?(?:帮我 *)?(?:只查|查询|查看|看看|查一下|看下) *(?:节点 *)?(p[0-7]c[0-9]) *(?:的 *)?[Dd][Cc][Uu] *(?:型号 *(?:和|、) *卡数|卡数 *(?:和|、) *型号) *[，,] *(?:用|使用) *(?:连接 *(?:「([A-Za-z0-9._-]{1,120})」|([A-Za-z0-9._-]{1,120}))|([0-9]{1,12})) *[，,] *只读(?: *[，,] *不(?:动|修改)配置)?[。！？?]?$/u.exec(text.trim())
 if(direct)return {node:direct[1]!,connection:(direct[2]??direct[3]??direct[4])!}
 const m=/^(?:请|请帮我|帮我)? *(查询|查看|看下|看一下|看看|查一下|查下|查查|获取)? *(?:连接「([^「」]{1,120})」 *(?:的 *)?)?(?:节点 *)?(p[0-7]c[0-9]) *(?:的 *)?(.+?)[。！？?]?$/u.exec(text.trim())
 if(!m||m[2]!==m[2]?.trim())return
 const ask=m[4]!.replaceAll(' ','').replace(/DCU/giu,'DCU')
 const count=/^(?:一共|总共)?有?(?:几|多少)(?:张|块)(?:DCU卡?|卡)(?:[，、,和]?是?(?:什么|啥)型号)?$/u
 const model=/^(?:DCU卡?|加速卡)(?:是|的|用的|用的是)?(?:什么|啥)型号$/u
 if(!count.test(ask)&&!model.test(ask)&&!(m[1]&&/^DCU(?:硬件信息|硬件清单|硬件拓扑)$/u.test(ask)))return
 return {connection:m[2],node:m[3]!}
}

type Tx=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]
// Resolve only from ONE admitted object and ONE observation source. Never
// choose the first configured server or filter ambiguity by authorization.
// The full ledger and MCP gates subsequently verify the physical target,
// native discovery evidence, selected connection, tools, owner and epochs.
function singleSource(d:Tx,node:string,receivedAt:number){
 const deny=():never=>{throw Error('inventory_source_ambiguous')}
 const [asset,other]=d.prepare("SELECT object_ref,updated_at FROM ops_assets WHERE kind='node' AND lower(display_name)=? LIMIT 2").all(node)
 if(!asset||other||Number(asset.updated_at)>=receivedAt)return deny()
 const [source,extra]=d.prepare(`SELECT DISTINCT l.provider_id,l.provider_revision,m.display_name
  FROM discovery_observations o JOIN discovery_candidates c ON c.status='admitted' AND c.admitted_asset_ref=o.object_ref
    AND json_extract(c.payload_json,'$.observationIds[0]')=o.observation_id
  JOIN discovery_scan_leases l ON l.lease_id=c.batch_id
  LEFT JOIN mcp_connections m ON m.id=l.provider_id AND m.revision=l.provider_revision
  WHERE o.object_ref=? AND o.channel='inband_ssh' LIMIT 2`).all(asset.object_ref!)
 if(!source||extra||typeof source.display_name!=='string'||!source.display_name.trim()||
    d.prepare('SELECT 1 FROM mcp_connections WHERE display_name=? AND id<>?').get(source.display_name,source.provider_id!))return deny()
 const original=d.prepare(`SELECT o.observation_id FROM discovery_observations o
   JOIN discovery_candidates c ON c.admitted_asset_ref=o.object_ref AND c.status='admitted'
    AND json_extract(c.payload_json,'$.observationIds[0]')=o.observation_id
   WHERE o.object_ref=? AND o.channel='inband_ssh' AND o.received_at<? AND EXISTS(
    SELECT 1 FROM asset_identity_commands x,json_each(x.result_json,'$.items') i
    WHERE x.command_kind='admit_batch' AND x.created_at<? AND json_extract(x.result_json,'$.batchId')=c.batch_id
      AND json_extract(i.value,'$.status')='admitted' AND json_extract(i.value,'$.candidateId')=c.candidate_id
      AND json_extract(i.value,'$.objectRef')=o.object_ref)
   ORDER BY o.sampled_at DESC LIMIT 1`).get(asset.object_ref!,receivedAt,receivedAt)
 if(!original)return deny()
 return {connection:source.display_name,connectionId:String(source.provider_id),revision:Number(source.provider_revision),
   objectRef:String(asset.object_ref),observationId:String(original.observation_id)}
}
const zero=z.literal(0).optional()
const envelope=z.object({
 task_id:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,200}$/u),mode:z.literal('sync'),state:z.literal('COMPLETE'),terminal:z.literal(true),
 // #48 schedules a single main subtask. The snapshot, when supplied,
 // must agree with the terminal result, not just its outer status.
 total:z.literal(1).optional(),succeeded:z.literal(1).optional(),error:z.never().optional(),
 failed:zero,skipped:zero,canceled:zero,running:zero,pending:zero,unknown:zero,exit_code:zero,
 partial_results:z.literal(false).optional(),summary_omitted:z.literal(false).optional(),
 command_results:z.array(z.object({node:z.string(),state:z.string(),code:z.number(),data:z.record(z.string(),z.unknown())})).min(1).max(2)
})
const info=z.object({device:z.literal('dcu'),model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$/u),
 sockets:z.number().int().positive().max(256)})
export function inventorySummary(preview:string,address:string,node:string){
 const r=JSON.parse(preview)
 if(!r||r.isError!==undefined&&r.isError!==false||r.resultType!==undefined&&r.resultType!=='complete')throw Error('inventory_error')
 const result=envelope.parse(r.structuredContent)
 const rows=result.command_results.filter(row=>row.node!==''||row.data.cli_summary!==true)
 const item=rows[0]
 if(result.command_results.some(row=>row.code!==0||row.data.error!==undefined||row.data.partial_results===true||
    row.data.cli_task_id!==undefined&&row.data.cli_task_id!==result.task_id||row.node===''&&
     (!['succeeded','COMPLETE','complete'].includes(row.state)||row.data.failed||row.data.canceled||row.data.skipped||row.data.exit_code))||
    rows.length!==1||!item||item.node!==address||item.state!=='succeeded'||item.data.cli_summary!==undefined||
    !isDeepStrictEqual(item.data.device_info,item.data.topology))throw Error('inventory_result_unverified')
 const d=info.parse(item.data.device_info)
 return node+'：DCU 型号 '+d.model+'，共 '+d.sockets+' 张。仅查询硬件信息，未检查作业占用或运行基准测试。'
}
// Explain a rejected, bounded preview only. The success path above must
// still verify every field; no remote text is interpolated into a reply.
function partialReceipt(preview:string){
 try{
  const data=JSON.parse(preview)?.structuredContent
  return data?.partial_results===true||data?.summary_omitted===true||
   Array.isArray(data?.command_results)&&data.command_results.some((row:{data?:{partial_results?:unknown}}|null)=>row?.data?.partial_results===true)
 }catch{return false}
}
function blocked(summary:string,ref?:string):WorkerReport{
 return {kind:'blocked',summary,...ref?{evidenceRefs:['mcp_call:'+ref]}:{}}
}
export function prepareInventoryInquiry(ctx:Context,claim:WorkerClaim,assertCurrent:()=>void){
 const input=claim.frozenInputs[0]
 if(!input||claim.frozenInputs.length!==1||input.inputMode!=='own'||input.materialIds.length||input.contextRefs.length)return
 const inquiry=inventoryInquiry(input.content)
 if(!inquiry)return
 const db=ctx.cluskitDb
 const verify=()=>db.readTx(d=>{
  const binding=assertAssistantDisplayIn(d,claim.sourceSessionId)
  const row=d.prepare(`SELECT t.trigger_id,t.received_at,t.payload_json FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id)
   JOIN assistant_sources s USING(source_id) JOIN task_runs r ON r.cause_ref=i.input_id
   WHERE i.input_id=? AND i.session_id=? AND r.run_id=? AND r.cause_kind='admission' AND r.task_id=?
   AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1 AND s.source_id=?`)
   .get(input.inputId,claim.sourceSessionId,claim.runId,claim.taskId,'assistant:'+claim.sourceSessionId)
  if(!row)throw Error('inventory_source_changed')
  const original=JSON.parse(String(row.payload_json))
  if(original.content!==input.content||original.taskId||original.referenceTaskId||original.materialIds?.length)throw Error('inventory_source_changed')
  return {revision:binding.revision,trigger:String(row.trigger_id),source:inquiry.connection?undefined:singleSource(d,inquiry.node,Number(row.received_at))}
 })
 try{
  const pin=verify()
  const resolve=(connectionId:string,revision:number)=>{
   assertCurrent()
   if(!isDeepStrictEqual(pin,verify()))throw Error('inventory_source_changed')
   const asset=db.readTx(d=>inventoryNodeIn(d,db.actionAuthority,inquiry.node,connectionId,revision,Date.now()))
   if(!asset||pin.source&&(pin.source.connectionId!==connectionId||pin.source.revision!==revision||pin.source.objectRef!==asset.objectRef||pin.source.observationId!==asset.observationId))throw Error('inventory_asset_unverified')
   return asset
  }
  const read=ctx.get('opsMcp')?.prepareAssistantDcuInfo?.(claim.sourceSessionId,pin.trigger,inquiry.connection??pin.source!.connection,resolve)
  if(!read)throw Error('inventory_unavailable')
  return async(signal:AbortSignal):Promise<WorkerReport>=>{
   let id:string|undefined,preview:string|undefined
   try{
    const receipt=await read(signal)
    id=receipt.callId
    assertCurrent()
    if(receipt.truncated)throw Error('inventory_incomplete')
    preview=receipt.preview
    return {kind:'ready',summary:inventorySummary(receipt.preview,receipt.address,inquiry.node),evidenceRefs:['mcp_call:'+id]}
   }catch(e){
    const ref=e instanceof Error&&'callId' in e&&typeof e.callId==='string'?e.callId:id
    if(preview&&partialReceipt(preview))return blocked('只收到部分 DCU 查询结果，无法核实型号和卡数。请核对原调用记录，不会自动重发。',ref)
    if(ref&&e instanceof Error&&'code' in e&&e.code==='outcome_unknown')
     return blocked('未收到 DCU 查询的完整响应，远端是否执行尚不确定。请核对原调用记录，不会自动重发。',ref)
    return blocked('未取得可核验的单节点 DCU 硬件回执，请核对原调用记录。不会自动重发。',ref)
   }
  }
 }catch(e){
  if(e instanceof Error&&e.message==='inventory_source_ambiguous')return async()=>blocked('未能唯一核准 '+inquiry.node+' 的带内来源。请确认连接名称及节点的纳管记录。未发起硬件查询。')
  return async()=>blocked(e instanceof Error&&e.message==='inventory_asset_unverified'?
   '未能核准 '+inquiry.node+' 的物理身份。请检查同一连接的带内发现记录、节点名称与纳管状态。未发起硬件查询。':
   '未能核准指定连接的 bench_info。请检查直连工具版本、只读审核和个人助手授权。未发起硬件查询。')
 }
}
