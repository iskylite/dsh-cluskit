import type {Context} from '@deepseek-ai/cordis'
import {projectRunIn,reconcileGhostWaitingStateIn} from '@cluskit/plugin-ops-store'
import {assertAssistant} from '../policy.ts'
import {resolveUiChangeBus} from '../ui-change-bus.ts'

export interface DiscoveryAdmitOrDeferInput {
 sessionId:string
 batchId:string
 previewDigest:string
 candidateIds:string[]
 mode:'admit'|'defer'
 requestKey:string
 reason:string
 force?:boolean
 taskId?:string
 generation:number
}

export interface DiscoveryAutoConfigCheckReceipt {
 triggered:true
 readOnly:true
 zeroWrite:true
 noReboot:true
 templateName:string
 targetCount:number
 checkedCount:number
 failedCount:number
 matched:number
 different:number
 missing:number
 checkedAt:number
 summary:string
}

export interface DiscoveryCommandResult {
 mode:'admit'|'defer'
 batchId:string
 count:number
 result:unknown
 autoConfigCheck?:DiscoveryAutoConfigCheckReceipt
 affectedTaskIds:string[]
}

/**
 * Single authoritative Domain Command for discovery batch admit/defer.
 * Shared by BOTH left-pane `actCard('cluskit.discovery.review')` AND right-dock `admitDiscoveryBatch`.
 * Guarantees:
 * 1. CAS/previewDigest validation via ledger.identity.admitBatch/deferBatch
 * 2. Automatic read-only config baseline check (gatherLive) + durable receipt on admit
 * 3. Advancement of `once:` parent task + reconcileGhostWaitingStateIn
 * 4. Change bus notification bumping `uiChangeSeq` for cross-panel real-time sync
 */
export async function executeDiscoveryAdmitOrDefer(
 ctx:Context,
 input:DiscoveryAdmitOrDeferInput,
):Promise<DiscoveryCommandResult>{
 const ledger=ctx.cluskitLedger
 if(!ledger)throw Error('discovery_ledger_unavailable')
 const {sessionId,batchId,previewDigest,candidateIds,mode,requestKey,reason,force,taskId,generation}=input
 if(!candidateIds.length)throw Error('discovery_no_candidates')
 const affectedTaskIds=new Set<string>()
 if(taskId)affectedTaskIds.add(taskId)
 let autoConfigCheck:DiscoveryAutoConfigCheckReceipt|undefined
 let batchResult:unknown

 if(mode==='admit'){
  const r={batchId,previewDigest,candidateIds,requestKey,reason}
  const admitted=ledger.identity.admitBatch(force?{...r,force}:r)
  batchResult=admitted
  const admittedRefs=admitted.items
   .filter(item=>item.status==='admitted'&&typeof item.objectRef==='string')
   .map(item=>item.objectRef!)
  const ct=(typeof ctx.get==='function'?ctx.get('cluskitOps'):(ctx as unknown as {cluskitOps?:Context['cluskitOps']}).cluskitOps)?.configTemplates
  if(admittedRefs.length>0&&ct){
   const hasReadSource=ctx.cluskitDb.readTx(d=>!!d.prepare(`SELECT 1 FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
    WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND t.read_only_hint=1 AND (t.destructive_hint IS NOT 1)
     AND t.authorized=1 AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest
     AND (t.authorized_mode IS NULL OR t.authorized_mode IN ('read_only','manual_debug_only'))
     AND (t.tool_name IN ('gather_node','check_node','gather_bmc','gather_fw','gather_snmptrap','gather_ntpservice','gather_esw','gather_shca')
          OR t.tool_name LIKE 'gather_%' OR t.tool_name LIKE 'check_%')
    LIMIT 1`).get())
   const boundItems=admittedRefs.flatMap(ref=>{
    try{
     const basis=ct.bindingBasis(ref)
     if(basis.baseline&&basis.source!==null&&basis.source!=='latest_published')return [{ref,templateName:basis.template?.name??basis.baseline.name}]
    }catch{/* ignore unbound or transient asset errors */}
    return []
   })
   if(hasReadSource&&boundItems.length>0){
    let checked=0,matched=0,different=0,missing=0,failed=0
    for(const item of boundItems.slice(0,32)){
     try{
      await ct.gatherLive(item.ref)
      const view=ct.configView(item.ref)
      checked++
      if(view.summary){
       matched+=view.summary.matched??0
       different+=view.summary.different??0
       missing+=view.summary.missing??0
      }
     }catch{failed++}
    }
    const templateName=boundItems[0]!.templateName
    const autoSummary=checked>0
     ?`已自动启动纯只读配置基线核查（${checked} 台 · 模板：${templateName} · 一致 ${matched} 项 · 差异 ${different} 项${missing?` · 缺测 ${missing} 项`:''}，零写入、不重启）`
     :`已尝试纯只读配置基线核查（通道暂不可用，${failed} 台未采回；零写入、不重启）`
    autoConfigCheck={
     triggered:true,
     readOnly:true,
     zeroWrite:true,
     noReboot:true,
     templateName,
     targetCount:boundItems.length,
     checkedCount:checked,
     failedCount:failed,
     matched,
     different,
     missing,
     checkedAt:Date.now(),
     summary:autoSummary,
    }
    ctx.cluskitDb.writeTx(d=>d.prepare('INSERT OR REPLACE INTO action_owner_receipts(request_key,kind,params_digest,result_json,created_at) VALUES(?,?,?,?,?)')
     .run('auto-config-check:'+batchId+':'+generation,'discovery_auto_config_check_v1',batchId,JSON.stringify(autoConfigCheck),Date.now()))
   }
  }
  // Advance parent once-discovery task and reconcile waiting state when candidates are settled.
  try{
   const after=ledger.identity.previewBatch(batchId)
   const hasRemainingReady=after.items.some(c=>c.status==='ready')
   const hasRemainingConflict=after.items.some(c=>c.status==='conflict')
   const hasAdmitted=after.items.some(c=>c.status==='admitted')
   const now=Date.now()
   ctx.cluskitDb.writeTx(d=>{
    const lease=d.prepare("SELECT plan_id FROM discovery_scan_leases WHERE lease_id=? AND plan_id LIKE 'once:%'").get(batchId)
    const parentTaskId=lease&&typeof lease.plan_id==='string'?lease.plan_id.slice(5):undefined
    if(parentTaskId){
     affectedTaskIds.add(parentTaskId)
     if(!hasRemainingReady&&(!hasRemainingConflict||hasAdmitted)){
      const changed=d.prepare("UPDATE tasks SET status='completed',status_reason='accepted',updated_at=? WHERE id=? AND task_kind='discovery' AND status IN ('waiting_user','active')").run(now,parentTaskId)
      if(changed.changes){
       try{projectRunIn(d,parentTaskId,`已完成发现设备纳管确认（已纳管 ${after.items.filter(c=>c.status==='admitted').length} 台）。`,now)}catch{/* input origin may be absent in standalone fixtures */}
      }
     }
    }
    for(const tid of affectedTaskIds){
     try{assertAssistant(d,sessionId);reconcileGhostWaitingStateIn(d,tid)}catch{/* best-effort */}
    }
   })
  }catch{/* best-effort task progression */}
 }else{
  batchResult=ledger.identity.deferBatch({batchId,previewDigest,candidateIds,requestKey,reason})
  try{
   ctx.cluskitDb.writeTx(d=>{
    const lease=d.prepare("SELECT plan_id FROM discovery_scan_leases WHERE lease_id=? AND plan_id LIKE 'once:%'").get(batchId)
    if(lease&&typeof lease.plan_id==='string')affectedTaskIds.add(lease.plan_id.slice(5))
    for(const tid of affectedTaskIds){
     try{assertAssistant(d,sessionId);reconcileGhostWaitingStateIn(d,tid)}catch{/* best-effort */}
    }
   })
  }catch{/* best-effort */}
 }

 resolveUiChangeBus(ctx).emit({
  domains:['discovery','configuration'],
  taskIds:[...affectedTaskIds],
  sessionIds:[sessionId],
 })

 return {
  mode,
  batchId,
  count:candidateIds.length,
  result:batchResult,
  ...(autoConfigCheck?{autoConfigCheck}:{}),
  affectedTaskIds:[...affectedTaskIds],
 }
}
