import {isDeepStrictEqual} from 'node:util'
import {isIP} from 'node:net'
import type {Context} from '@deepseek-ai/cordis'
import {assertAssistantDisplayIn,type WorkerClaim,type WorkerReport} from '@cluskit/plugin-ops-store'
import {z} from 'zod'

// This is a target verifier, never a message dispatcher. The Router must
export function inventoryInquiry(text:string){
 if(text.length>260||/[\u0000-\u001f\u007f\u2028\u2029]/u.test(text))return
 const trimmed=text.trim()
 // Count literal node tokens first: a composite/templated statement must
 // never be narrowed by a model or regex fragment into one target.
 const nodes=[...trimmed.matchAll(/(?<![A-Za-z0-9_])p[0-7]c[0-9](?![A-Za-z0-9_])/giu)].map(m=>m[0].toLowerCase())
 if(nodes.length!==1)return
 const node=nodes[0]!
 // Whole-sentence anchored grammar: optional polite/query lead, optional
 // named connection, one literal node, a single hardware question, then
 // optional literal connection and read-only constraints. Anything else
 // (negation, conditions, extra clauses, actions, alternatives) fails to
 // parse instead of relying on a word-blacklist regex.
 const whole=/^(?:请(?:帮我)?\s*|帮我\s*)?(?:(?:只查|查询|查看|看看|查一下|看下|查下|查|检查)\s*)?(?:(?:用\s*)?连接\s*(?:「([^「」\r\n]{1,120})」|([A-Za-z0-9._-]{1,120}))\s*的?\s*)?(?:节点\s*)?p[0-7]c[0-9]\s*(?:的\s*)?([^\r\n，,]+?)\s*(?:[，,]\s*(?:用|使用)\s*(?:连接\s*)?(?:「([^「」\r\n]{1,120})」|([A-Za-z0-9._-]{1,120}))\s*)?(?:[，,]\s*(?:只读(?:\s*[，,]\s*不(?:动|修改)配置)?|不动配置|不改配置)\s*)?[。！？?]?\s*$/iu.exec(trimmed)
 if(!whole)return
 const preConnection=whole[1]??whole[2]
 const postConnection=whole[4]??whole[5]
 if(preConnection&&postConnection)return
 const connection=preConnection??postConnection
 const ask=whole[3]!.replaceAll(' ','').replace(/DCU/giu,'DCU')
 const count=/^(?:一共|总共)?有?(?:几|多少)(?:张|块)(?:DCU卡?|卡)(?:[，、,和]?是?(?:什么|啥)型号)?$/u
 const model=/^(?:DCU卡?|加速卡)(?:是|的|用的|用的是)?(?:什么|啥)型号$/u
 const hardware=/^(?:DCU)?(?:型号(?:[和、,及]?卡数)?|卡数(?:[和、,及]?型号)?|硬件(?:信息|清单|拓扑))$/u
 if(!count.test(ask)&&!model.test(ask)&&!hardware.test(ask))return
 return {node,...connection?{connection}:{}}
}
type Tx=Parameters<Parameters<Context['cluskitDb']['readTx']>[0]>[0]
// A named node is enough for a read-only DCU lookup. Resolve the local target
// from the ledger and let the selected MCP connection provide the transport;
// historical admission receipts and separate bench_info action bindings are
// no longer required. The model still cannot choose a tool or arbitrary args.
function inventoryTarget(d:Tx,node:string){
 const [asset,other]=d.prepare("SELECT object_ref,physical_key FROM ops_assets WHERE kind='node' AND lower(display_name)=? LIMIT 2").all(node)
 if(!asset||other)throw Error('inventory_source_ambiguous')
 const obs=d.prepare(`SELECT observation_id,payload_json FROM discovery_observations WHERE object_ref=? AND channel='inband_ssh' AND json_valid(payload_json) AND json_extract(payload_json,'$.address') IS NOT NULL ORDER BY sampled_at DESC,rowid DESC LIMIT 1`).get(asset.object_ref!)
 if(!obs)throw Error('inventory_source_unavailable')
 let payload:Record<string,unknown>={}
 try{payload=JSON.parse(String(obs.payload_json)) as Record<string,unknown>}catch{throw Error('inventory_source_unavailable')}
 const address=typeof payload.address==='string'?payload.address:''
 if(isIP(address)!==4)throw Error('inventory_source_unavailable')
 return {objectRef:String(asset.object_ref),physicalKey:String(asset.physical_key??asset.object_ref),address,observationId:String(obs.observation_id)}
}
function inventoryConnection(d:Tx,connection:string){
 const rows=d.prepare('SELECT coalesce(display_name,name) name FROM mcp_connections WHERE display_name=? OR name=? LIMIT 2').all(connection,connection)
 if(rows.length!==1)throw Error('inventory_connection_unavailable')
 return String(rows[0]!.name)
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
 const db=ctx.cluskitDb,gateway=ctx.get('opsMcp')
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
  return {revision:binding.revision,trigger:String(row.trigger_id)}
 })
 const connectionName=()=>{
  if(inquiry.connection)return db.readTx(d=>inventoryConnection(d,inquiry.connection!))
  if(!gateway?.tools)throw Error('inventory_unavailable')
  const tools=gateway.tools(claim.sourceSessionId).filter(t=>t.toolName==='bench_info')
  const ids=[...new Set(tools.map(t=>t.connectionId))]
  if(!ids.length)throw Error('inventory_connection_unavailable')
  if(ids.length>1)throw Error('inventory_source_ambiguous')
  return db.readTx(d=>{
   const row=d.prepare('SELECT coalesce(display_name,name) name FROM mcp_connections WHERE id=?').get(ids[0]!)
   if(!row)throw Error('inventory_connection_unavailable')
   return String(row.name)
  })
 }
 try{
  const pin=verify(),name=connectionName()
  const resolve=(connectionId:string,revision:number)=>{
   assertCurrent()
   const current=verify();if(current.trigger!==pin.trigger||current.revision!==pin.revision)throw Error('inventory_source_changed')
   const target=db.readTx(d=>inventoryTarget(d,inquiry.node))
   const actual=db.readTx(d=>d.prepare('SELECT coalesce(display_name,name) name FROM mcp_connections WHERE id=? AND revision=?').get(connectionId,revision))
   if(!actual||String(actual.name)!==name)throw Error('inventory_source_changed')
   return {...target,generation:Number(db.getRuntimeState().recovery_generation)}
  }
  const read=gateway?.prepareAssistantDcuInfo?.(claim.sourceSessionId,pin.trigger,name,resolve)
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
  if(e instanceof Error&&e.message==='inventory_source_ambiguous')return async()=>blocked('台账中有多个同名节点，或存在多个可用于 DCU 查询的连接。请明确节点名称或指定连接。未发起硬件查询。')
  if(e instanceof Error&&e.message==='inventory_source_unavailable')return async()=>blocked('台账中没有 '+inquiry.node+' 的带内地址记录，无法确定查询目标。未发起硬件查询。')
  if(e instanceof Error&&e.message==='inventory_connection_unavailable')return async()=>blocked('未找到可用于 DCU 查询的已授权 MCP 连接。请检查连接启用与 bench_info 工具授权。未发起硬件查询。')
  if(e instanceof Error&&e.message==='inventory_schema')return async()=>blocked('当前 bench_info 工具不满足只读查询要求。未发起硬件查询。')
  return async()=>blocked('当前无法发起 DCU 硬件查询，请检查连接与节点台账。未发起硬件查询。')
 }
}
