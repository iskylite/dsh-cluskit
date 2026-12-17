import type {Context} from '@deepseek-ai/cordis'
import type {WorkerClaim,WorkerReport} from '@cluskit/plugin-ops-store'
import {platformFactsIn,platformAnswer,assertAssistantDisplayIn} from '@cluskit/plugin-ops-store'
import {z} from 'zod'

// A whole owner utterance, never a model's paraphrase, quoted fragment,
// uploaded document, scheduled trigger, cross-task context or previous turn.
export function domainInquiry(text:string){
 if(text.length>320||/[\r\n]/u.test(text))return
 const m=/^(?:请|请帮我|帮我)?\s*(?:查询|查一下|查看|列出|看下|获取|检查|看看|调用)\s*(?:连接\s*[「“]([^「」“”\r\n]{1,120})[」”]\s*的?\s*)?(?:(?:Cluskit2?(?:\s*-?\s*MCP)?|MCP)\s*的?\s*(?:目前|当前)?(?:有哪些)?(?:可用的?|已启用的?|支持的)?(?:能力域|工具域|服务域|功能域|域)(?:列表|清单)?|clus_domains(?:\(\s*\))?)\s*[。！？?]?$/iu.exec(text.trim())
 return m?{name:m[1]}:undefined
}

const domain=z.object({
 id:z.enum(['clusconf.exec','clusconf.config','clusconf.oob','clusbench.core','clusbench.runc','clusops','clussoft']),
 available:z.boolean(),enabled:z.boolean(),tool_count:z.number().int().min(0).max(100000),
 readonly_count:z.number().int().min(0).max(100000)
}).refine(t=>t.readonly_count<=t.tool_count)
const body=z.object({domains:z.array(domain).min(1).max(7)}).refine(t=>new Set(t.domains.map(d=>d.id)).size===t.domains.length)
const failure=(summary:string,callId?:string):WorkerReport=>({kind:'blocked',summary,...callId?{evidenceRefs:['mcp_call:'+callId]}:{}})

export function prepareDomainInquiry(ctx:Context,claim:WorkerClaim,assertCurrent:()=>void){
 const input=claim.frozenInputs[0]
 if(!input||claim.frozenInputs.length!==1||input.inputMode!=='own'||input.materialIds.length||input.contextRefs.length)return
 const inquiry=domainInquiry(input.content)
 const local=claim.business?.domain==='platform'&&claim.business.workMode==='investigation'&&['investigate','query','summarize'].includes(claim.business.intent)
 if(!inquiry&&!local)return
 const db=ctx.cluskitDb
 const source=()=>db.readTx(d=>{
  const binding=assertAssistantDisplayIn(d,claim.sourceSessionId)
  const row=d.prepare("SELECT t.trigger_id,t.payload_json FROM assistant_inputs i JOIN assistant_triggers t USING(trigger_id) JOIN assistant_sources s USING(source_id) JOIN task_runs r ON r.cause_ref=i.input_id WHERE i.input_id=? AND i.session_id=? AND r.run_id=? AND r.cause_kind='admission' AND r.task_id=? AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1 AND s.source_id=?").get(input.inputId,claim.sourceSessionId,claim.runId,claim.taskId,'assistant:'+claim.sourceSessionId)
  if(!row)throw Error('assistant_domains_source_changed')
  const original=JSON.parse(String(row.payload_json))
  if(original.content!==input.content||original.taskId||original.referenceTaskId||original.materialIds?.length)throw Error('assistant_domains_source_changed')
  return {revision:binding.revision,trigger:String(row.trigger_id)}
 })
 try{
  const pin=source()
  const fence=()=>{
   assertCurrent()
   const current=source()
   if(current.trigger!==pin.trigger||current.revision!==pin.revision)throw Error('assistant_domains_source_changed')
  }
  if(!inquiry)return async():Promise<WorkerReport>=>{
   try{
    fence()
    const facts=db.readTx(d=>platformFactsIn(d,claim.sourceSessionId))
    const groups=facts.connections.flatMap(c=>c.domains)
    return {kind:'ready',summary:platformAnswer(facts)+'\n本地授权目录：'+([...new Set(groups)].join('、')||'暂无可归类工具')+'。未调用远端。'}
   }catch{return failure('平台目录读取受阻，请核对当前连接和授权。')}
  }
  const read=ctx.get('opsMcp')?.prepareAssistantDomains?.(claim.sourceSessionId,pin.trigger,inquiry.name,fence)
  if(!read)throw Error('assistant_domains_unavailable')
  return async(signal:AbortSignal):Promise<WorkerReport>=>{
   let callId:string|undefined
   try{
    const receipt=await read(signal)
    if('local' in receipt){
     fence()
     return {kind:'ready',summary:'本地已授权工具概览（按工具名归类，未调用远端）：\n'+receipt.local.map(([group,c])=>group+'：工具 '+c.total+' 个（只读 '+c.readonly+' 个）').join('\n')}
    }
    callId=receipt.callId
    fence()
    if(receipt.truncated)throw Error('assistant_domains_incomplete')
    // Never forward tool prose, instructions, arbitrary IDs or the wire envelope.
    const result=JSON.parse(receipt.preview)
    const {domains}=body.parse(result.structuredContent??(result.content?.length===1&&result.content[0].type==='text'?JSON.parse(result.content[0].text):null))
    return {kind:'ready',summary:'Cluskit 返回 '+domains.length+' 个能力域：\n'+domains.map(t=>t.id+'：'+(t.available?'可用':'不可用')+'，'+(t.enabled?'已启用':'未启用')+'，工具 '+t.tool_count+' 个（只读 '+t.readonly_count+' 个）').join('\n'),evidenceRefs:['mcp_call:'+callId]}
   }catch(error){
    const ref=error instanceof Error&&'callId' in error&&typeof error.callId==='string'?error.callId:callId
    return failure('未取得可核验的 Cluskit 能力域清单。请核对连接、授权和原始回执；不会自动重发。',ref)
   }
  }
 }catch(error){
  return async()=>failure(error instanceof Error&&error.message==='assistant_domains_ambiguous'
   ?'多个连接可查询能力域。请指定名称，例如：查询连接「集群 A」的 Cluskit 能力域。'
   :'无法读取能力域。请检查连接名称，确认已同步工具目录并授权给个人助手。')
 }
}
