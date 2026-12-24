import {randomUUID} from 'node:crypto'
import type {OpsDatabase} from '@cluskit/plugin-ops-store'
import {validateTriggerSpec,isTriggerDue,type TriggerSpec} from '@cluskit/plugin-ops-store'

export type ExecutionMode='ai'|'deterministic'
export type ScheduleTemplateKind='nhc'|'discovery'|'daily_report'|'custom'
export type ScheduleAuthStrategy='ledger_or_keyless'|'specific_cred'|'runtime_prompt'
export type ResultMappingStrategy={strategy:'native'|'raw'}|{strategy:'jsonpath';path:string;condition?:string}

export interface DualModeScheduleRecord{
 scheduleId:string
 sourceId:string|null
 name:string
 executionMode:ExecutionMode
 templateKind:ScheduleTemplateKind
 prompt:string|null
 mcpConnectionIds:string[]
 toolConnectionId:string|null
 toolName:string|null
 toolArgs:Record<string,unknown>
 frozenToolDigest:string|null
 triggerSpec:TriggerSpec
 permissionMode:'readonly'|'auto_execute'
 allowedWriteTools:string[]
 authStrategy:ScheduleAuthStrategy
 credId:string|null
 authFailureThreshold:number
 maxConcurrency:number
 resultMapping:ResultMappingStrategy
 enabled:boolean
 pausedReason:string|null
 pausedDetail:string|null
 skipCount:number
 waitingAuthSince:number|null
 lastRunAt:number|null
 lastRunStatus:string|null
 lastDryRunOk:boolean
 createdAt:number
 updatedAt:number
}

export interface SaveDualModeScheduleInput{
 scheduleId?:string
 name:string
 executionMode:ExecutionMode
 templateKind?:ScheduleTemplateKind
 prompt?:string
 mcpConnectionIds?:string[]
 toolConnectionId?:string
 toolName?:string
 toolArgs?:Record<string,unknown>
 frozenToolDigest?:string
 triggerSpec:TriggerSpec
 permissionMode?:'readonly'|'auto_execute'
 allowedWriteTools?:string[]
 authStrategy?:ScheduleAuthStrategy
 credId?:string|null
 authFailureThreshold?:number
 maxConcurrency?:number
 resultMapping?:ResultMappingStrategy
 enabled?:boolean
}

const DEFAULT_TRIGGER:TriggerSpec={kind:'calendar',frequency:'daily',time:'09:00',timezone:'Asia/Shanghai',misfire:'skip'}

function parseJson<T>(raw:unknown,fallback:T):T{
 try{return JSON.parse(String(raw??'')) as T}catch{return fallback}
}

function rowToRecord(r:Record<string,unknown>):DualModeScheduleRecord{
 return {
  scheduleId:String(r.schedule_id),
  sourceId:r.source_id?String(r.source_id):null,
  name:String(r.name),
  executionMode:String(r.execution_mode)==='deterministic'?'deterministic':'ai',
  templateKind:(String(r.template_kind) as ScheduleTemplateKind)||'custom',
  prompt:r.prompt?String(r.prompt):null,
  mcpConnectionIds:parseJson<string[]>(r.mcp_connection_ids_json,[]),
  toolConnectionId:r.tool_connection_id?String(r.tool_connection_id):null,
  toolName:r.tool_name?String(r.tool_name):null,
  toolArgs:parseJson<Record<string,unknown>>(r.tool_args_json,{}),
  frozenToolDigest:r.frozen_tool_digest?String(r.frozen_tool_digest):null,
  triggerSpec:parseJson<TriggerSpec>(r.trigger_spec_json,DEFAULT_TRIGGER),
  permissionMode:String(r.permission_mode)==='auto_execute'?'auto_execute':'readonly',
  allowedWriteTools:parseJson<string[]>(r.allowed_write_tools_json,[]),
  authStrategy:(String(r.auth_strategy) as ScheduleAuthStrategy)||'ledger_or_keyless',
  credId:r.cred_id?String(r.cred_id):null,
  authFailureThreshold:Number(r.auth_failure_threshold??1),
  maxConcurrency:Number(r.max_concurrency??16),
  resultMapping:parseJson<ResultMappingStrategy>(r.result_mapping_json,{strategy:'raw'}),
  enabled:Number(r.enabled)===1,
  pausedReason:r.paused_reason?String(r.paused_reason):null,
  pausedDetail:r.paused_detail?String(r.paused_detail):null,
  skipCount:Number(r.skip_count??0),
  waitingAuthSince:r.waiting_auth_since!==null&&r.waiting_auth_since!==undefined?Number(r.waiting_auth_since):null,
  lastRunAt:r.last_run_at!==null&&r.last_run_at!==undefined?Number(r.last_run_at):null,
  lastRunStatus:r.last_run_status?String(r.last_run_status):null,
  lastDryRunOk:Number(r.last_dry_run_ok)===1,
  createdAt:Number(r.created_at),
  updatedAt:Number(r.updated_at),
 }
}

export class DualModeScheduleStore{
 constructor(
  private readonly db:Pick<OpsDatabase,'readTx'|'writeTx'>,
  private readonly now:()=>number=()=>Date.now(),
 ){}

 list():DualModeScheduleRecord[]{
  return this.db.readTx(tx=>{
   if(!tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scheduled_task_configs'").get())return []
   return (tx.prepare('SELECT * FROM scheduled_task_configs ORDER BY updated_at DESC').all() as Record<string,unknown>[]).map(rowToRecord)
  })
 }

 get(scheduleId:string):DualModeScheduleRecord|undefined{
  return this.db.readTx(tx=>{
   const row=tx.prepare('SELECT * FROM scheduled_task_configs WHERE schedule_id=?').get(scheduleId) as Record<string,unknown>|undefined
   return row?rowToRecord(row):undefined
  })
 }

 save(input:SaveDualModeScheduleInput):DualModeScheduleRecord{
  const triggerCheck=validateTriggerSpec(input.triggerSpec,input.executionMode)
  if(!triggerCheck.ok)throw new Error(triggerCheck.reason)
  const threshold=Math.min(3,Math.max(1,Math.floor(input.authFailureThreshold??1)))
  const concurrency=Math.min(64,Math.max(1,Math.floor(input.maxConcurrency??16)))
  const permissionMode=input.permissionMode??'readonly'
  const allowedWriteTools=permissionMode==='auto_execute'?(input.allowedWriteTools??[]):[]
  const scheduleId=input.scheduleId||'sch_'+randomUUID().replace(/-/g,'').slice(0,12)
  const now=this.now()

  this.db.writeTx(tx=>{
   const existing=tx.prepare('SELECT schedule_id FROM scheduled_task_configs WHERE schedule_id=?').get(scheduleId)
   if(existing){
    tx.prepare(`UPDATE scheduled_task_configs SET
     name=?,execution_mode=?,template_kind=?,prompt=?,mcp_connection_ids_json=?,
     tool_connection_id=?,tool_name=?,tool_args_json=?,frozen_tool_digest=?,
     trigger_spec_json=?,permission_mode=?,allowed_write_tools_json=?,
     auth_strategy=?,cred_id=?,auth_failure_threshold=?,max_concurrency=?,
     result_mapping_json=?,enabled=?,updated_at=?
     WHERE schedule_id=?`).run(
     input.name,input.executionMode,input.templateKind??'custom',input.prompt??null,
     JSON.stringify(input.mcpConnectionIds??[]),input.toolConnectionId??null,input.toolName??null,
     JSON.stringify(input.toolArgs??{}),input.frozenToolDigest??null,JSON.stringify(input.triggerSpec),
     permissionMode,JSON.stringify(allowedWriteTools),input.authStrategy??'ledger_or_keyless',
     input.credId??null,threshold,concurrency,JSON.stringify(input.resultMapping??{strategy:'raw'}),
     input.enabled===false?0:1,now,scheduleId,
    )
   }else{
    tx.prepare(`INSERT INTO scheduled_task_configs
     (schedule_id,source_id,name,execution_mode,template_kind,prompt,mcp_connection_ids_json,
      tool_connection_id,tool_name,tool_args_json,frozen_tool_digest,trigger_spec_json,
      permission_mode,allowed_write_tools_json,auth_strategy,cred_id,auth_failure_threshold,
      max_concurrency,result_mapping_json,enabled,paused_reason,paused_detail,skip_count,
      waiting_auth_since,last_run_at,last_run_status,last_dry_run_ok,created_at,updated_at)
     VALUES(?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,0,NULL,NULL,NULL,0,?,?)`).run(
     scheduleId,input.name,input.executionMode,input.templateKind??'custom',input.prompt??null,
     JSON.stringify(input.mcpConnectionIds??[]),input.toolConnectionId??null,input.toolName??null,
     JSON.stringify(input.toolArgs??{}),input.frozenToolDigest??null,JSON.stringify(input.triggerSpec),
     permissionMode,JSON.stringify(allowedWriteTools),input.authStrategy??'ledger_or_keyless',
     input.credId??null,threshold,concurrency,JSON.stringify(input.resultMapping??{strategy:'raw'}),
     input.enabled===false?0:1,now,now,
    )
   }
  })
  return this.get(scheduleId)!
 }

 setEnabled(scheduleId:string,enabled:boolean):DualModeScheduleRecord|undefined{
  this.db.writeTx(tx=>{
   tx.prepare(`UPDATE scheduled_task_configs SET enabled=?,${enabled?'paused_reason=NULL,paused_detail=NULL,':''}updated_at=? WHERE schedule_id=?`).run(enabled?1:0,this.now(),scheduleId)
  })
  return this.get(scheduleId)
 }

 remove(scheduleId:string):boolean{
  return this.db.writeTx(tx=>{
   const res=tx.prepare('DELETE FROM scheduled_task_configs WHERE schedule_id=?').run(scheduleId)
   return Number(res.changes??0)>0
  })
 }

 markDryRunPassed(scheduleId:string):void{
  this.db.writeTx(tx=>{
   tx.prepare("UPDATE scheduled_task_configs SET last_dry_run_ok=1,last_run_at=?,last_run_status='dry_run_ok',updated_at=? WHERE schedule_id=?").run(this.now(),this.now(),scheduleId)
  })
 }

 /**
  * Solidify (A -> B): convert a tested Mode A schedule into a zero-token deterministic Mode B schedule.
  */
 solidifyToDeterministic(scheduleId:string,spec:{toolConnectionId:string;toolName:string;toolArgs:Record<string,unknown>;frozenToolDigest:string;resultMapping:ResultMappingStrategy}):DualModeScheduleRecord{
  const cur=this.get(scheduleId)
  if(!cur)throw new Error('schedule_not_found')
  this.db.writeTx(tx=>{
   tx.prepare(`UPDATE scheduled_task_configs
    SET execution_mode='deterministic',tool_connection_id=?,tool_name=?,tool_args_json=?,frozen_tool_digest=?,result_mapping_json=?,paused_reason=NULL,paused_detail=NULL,updated_at=?
    WHERE schedule_id=?`).run(
    spec.toolConnectionId,spec.toolName,JSON.stringify(spec.toolArgs),spec.frozenToolDigest,JSON.stringify(spec.resultMapping),this.now(),scheduleId,
   )
  })
  return this.get(scheduleId)!
 }

 /**
  * Check live MCP toolDigest against frozen digest. On drift, immediately auto-pause.
  */
 checkSchemaDrift(scheduleId:string,liveToolDigest:string):{drifted:boolean;paused:boolean}{
  const cur=this.get(scheduleId)
  if(!cur||cur.executionMode!=='deterministic'||!cur.frozenToolDigest)return {drifted:false,paused:false}
  if(cur.frozenToolDigest===liveToolDigest)return {drifted:false,paused:false}
  this.db.writeTx(tx=>{
   tx.prepare(`UPDATE scheduled_task_configs
    SET enabled=0,paused_reason='schema_drift',paused_detail='工具参数已变更，回退 AI 重新适配',updated_at=?
    WHERE schedule_id=?`).run(this.now(),scheduleId)
  })
  return {drifted:true,paused:true}
 }

 /**
  * Fallback (B -> A): switch a drifted Mode B schedule back to Mode A so AI can re-adapt to new MCP schema.
  */
 fallbackToAi(scheduleId:string):DualModeScheduleRecord{
  const cur=this.get(scheduleId)
  if(!cur)throw new Error('schedule_not_found')
  const prompt=cur.prompt||`请使用工具 ${cur.toolName??''} 的最新参数结构重新适配并执行「${cur.name}」`
  this.db.writeTx(tx=>{
   tx.prepare(`UPDATE scheduled_task_configs
    SET execution_mode='ai',prompt=?,paused_reason=NULL,paused_detail=NULL,updated_at=?
    WHERE schedule_id=?`).run(prompt,this.now(),scheduleId)
  })
  return this.get(scheduleId)!
 }

 /**
  * Unattended guard: max 1 active waiting_auth card per schedule/scope;
  * subsequent ticks increment skip_count; >24h unhandled auto-sleeps.
  */
 recordWaitingAuthTick(scheduleId:string):{skipCount:number;autoSlept:boolean}{
  const now=this.now()
  return this.db.writeTx(tx=>{
   const row=tx.prepare('SELECT skip_count,waiting_auth_since FROM scheduled_task_configs WHERE schedule_id=?').get(scheduleId) as {skip_count:number;waiting_auth_since:number|null}|undefined
   if(!row)return {skipCount:0,autoSlept:false}
   const since=row.waiting_auth_since??now
   const nextSkip=Number(row.skip_count??0)+1
   const autoSlept=now-since>24*3600*1000
   tx.prepare(`UPDATE scheduled_task_configs
    SET skip_count=?,waiting_auth_since=?,${autoSlept?"enabled=0,paused_reason='waiting_auth_expired',":''}updated_at=?
    WHERE schedule_id=?`).run(nextSkip,since,now,scheduleId)
   return {skipCount:nextSkip,autoSlept}
  })
 }

 recordRunResult(scheduleId:string,status:string,dryRunOk?:boolean):void{
  const now=this.now()
  this.db.writeTx(tx=>{
   tx.prepare(`UPDATE scheduled_task_configs
    SET last_run_at=?,last_run_status=?,${dryRunOk?'last_dry_run_ok=1,':''}skip_count=0,waiting_auth_since=NULL,updated_at=?
    WHERE schedule_id=?`).run(now,status,now,scheduleId)
  })
 }
}

export interface DualModeScheduleRunResult{
 ok:boolean
 scheduleId:string
 mode:ExecutionMode
 status:string
 summary:string
 skipped?:boolean
}

import {evaluateScheduleTaskPolicy} from './assistant-permission.ts'

export interface DualModeScheduleRunnerDeps{
 db:Pick<OpsDatabase,'readTx'|'writeTx'>
 store:DualModeScheduleStore
 getToolDigest?:(connectionId:string,toolName:string)=>string|undefined
 getToolMeta?:(connectionId:string,toolName:string)=>{isWrite:boolean;isDestructive:boolean}|undefined
 isConnectionHealthy?:(connectionId:string)=>boolean
 invokeTool?:(connectionId:string,toolName:string,args:Record<string,unknown>,opts?:{allowWrite?:boolean})=>Promise<unknown>
 dispatchAiTask?:(schedule:DualModeScheduleRecord,opts:{dryRun:boolean})=>Promise<{ok:boolean;summary?:string;error?:string}>
 isQuarantined?:()=>boolean
 now?:()=>number
}

/**
 * Background execution engine for Patch 3 Dual-Mode Scheduled Tasks (SVG 31).
 * Evaluates interval / calendar / 5-field cron triggers every 5s, skips during
 * maintenance / host_rebooting / benchmark locks (bmc_resetting does not block in-band reads),
 * checks live MCP toolDigest drift on Mode B, and dispatches Mode A AI tasks.
 */
export class DualModeScheduleRunner{
 private timer:ReturnType<typeof setInterval>|undefined
 private running=false
 private readonly now:()=>number

 constructor(private readonly deps:DualModeScheduleRunnerDeps){
  this.now=deps.now??(()=>Date.now())
 }

 /** Check whether any target asset in the schedule is held by maintenance / host_rebooting / benchmark. */
 private lockDeferredReason(schedule:DualModeScheduleRecord):string|null{
  const rawTargets=schedule.toolArgs.targets??schedule.toolArgs.hosts??schedule.toolArgs.nodes
  const refs=Array.isArray(rawTargets)?rawTargets.map(String):typeof rawTargets==='string'?rawTargets.split(/[,\s]+/).filter(Boolean):[]
  if(!refs.length)return null
  return this.deps.db.readTx(tx=>{
   const hasAssets=tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ops_assets'").get()
   if(!hasAssets)return null
   const refsJson=JSON.stringify(refs)
   const maint=tx.prepare("SELECT 1 FROM ops_assets WHERE lifecycle_state='maintenance' AND (object_ref IN (SELECT value FROM json_each(?)) OR display_name IN (SELECT value FROM json_each(?))) LIMIT 1").get(refsJson,refsJson)
   if(maint)return 'maintenance'
   const hasHolds=tx.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='physical_holds'").get()
   if(!hasHolds)return null
   const holds=tx.prepare('SELECT holder_kind,holder_ref FROM physical_holds WHERE released_at IS NULL AND object_ref IN (SELECT value FROM json_each(?))').all(refsJson) as {holder_kind?:unknown;holder_ref?:unknown}[]
   for(const h of holds){
    const text=`${String(h.holder_kind??'')} ${String(h.holder_ref??'')}`.toLowerCase()
    if(/bmc[_\- ]?reset/.test(text))continue
    if(/host[_\- ]?reboot/.test(text))return 'host_rebooting'
    if(/benchmark/.test(text))return 'active_benchmark_hold'
    return String(h.holder_kind||'active_hold')
   }
   return null
  })
 }

 async executeOnce(scheduleId:string,opts:{dryRun?:boolean}={}):Promise<DualModeScheduleRunResult>{
  const dryRun=opts.dryRun===true
  const schedule=this.deps.store.get(scheduleId)
  if(!schedule)return {ok:false,scheduleId,mode:'ai',status:'schedule_not_found',summary:'定时任务不存在。'}

  const locked=this.lockDeferredReason(schedule)
  if(locked&&!dryRun){
   this.deps.store.recordRunResult(scheduleId,`skipped:${locked}`)
   return {ok:true,scheduleId,mode:schedule.executionMode,status:`skipped:${locked}`,summary:`目标处于 ${locked} 状态，已静默跳过。`,skipped:true}
  }

  if(schedule.executionMode==='deterministic'){
   if(!schedule.toolConnectionId||!schedule.toolName){
    const status='missing_tool_binding'
    this.deps.store.recordRunResult(scheduleId,status,false)
    return {ok:false,scheduleId,mode:'deterministic',status,summary:'模式 B 尚未选择 MCP 来源或工具。'}
   }
   if(this.deps.isConnectionHealthy&&!this.deps.isConnectionHealthy(schedule.toolConnectionId)){
    this.deps.store.recordRunResult(scheduleId,'mcp_unhealthy',false)
    return {ok:false,scheduleId,mode:'deterministic',status:'mcp_unhealthy',summary:'所选 MCP 当前不可用或未完成握手。'}
   }
   if(schedule.frozenToolDigest&&this.deps.getToolDigest){
    const liveDigest=this.deps.getToolDigest(schedule.toolConnectionId,schedule.toolName)
    if(liveDigest){
     const drift=this.deps.store.checkSchemaDrift(scheduleId,liveDigest)
     if(drift.drifted){
      return {ok:false,scheduleId,mode:'deterministic',status:'schema_drift',summary:'工具 Schema 已变更，任务已自动暂停，请回退 AI 重新适配。'}
     }
    }
   }
   let allowWrite=false
   if(this.deps.getToolMeta){
    const meta=this.deps.getToolMeta(schedule.toolConnectionId,schedule.toolName)
    if(meta){
     const policy=evaluateScheduleTaskPolicy({
      schedulePermissionMode:schedule.permissionMode,
      allowedWriteTools:schedule.allowedWriteTools,
      toolName:schedule.toolName,
      isWrite:meta.isWrite,
      isDestructive:meta.isDestructive,
     })
     if(policy.decision!=='allow'){
      this.deps.store.recordRunResult(scheduleId,'policy_confirm_required',false)
      return {ok:false,scheduleId,mode:'deterministic',status:'policy_confirm_required',summary:policy.reason}
     }
     allowWrite=meta.isWrite
    }
   }
   if(this.deps.invokeTool){
    try{
     await this.deps.invokeTool(schedule.toolConnectionId,schedule.toolName,schedule.toolArgs,{allowWrite})
    }catch(err){
     const msg=err instanceof Error?err.message:'tool_execution_failed'
     if(/auth|credential|401|permission denied/i.test(msg)){
      this.deps.store.recordWaitingAuthTick(scheduleId)
     }
     this.deps.store.recordRunResult(scheduleId,dryRun?'dry_run_failed':'failed',false)
     return {ok:false,scheduleId,mode:'deterministic',status:dryRun?'dry_run_failed':'failed',summary:msg}
    }
   }
   this.deps.store.recordRunResult(scheduleId,dryRun?'dry_run_ok':'ok',dryRun)
   return {ok:true,scheduleId,mode:'deterministic',status:dryRun?'dry_run_ok':'ok',summary:dryRun?'工具校验与单次试跑通过。':'无 AI 确定性任务执行完成。'}
  }

  // Mode A: AI-driven schedule
  if(schedule.mcpConnectionIds.length>0&&this.deps.isConnectionHealthy){
   const healthy=schedule.mcpConnectionIds.filter(id=>this.deps.isConnectionHealthy!(id))
   if(healthy.length===0){
    this.deps.store.recordRunResult(scheduleId,'mcp_unhealthy',false)
    return {ok:false,scheduleId,mode:'ai',status:'mcp_unhealthy',summary:'所选 MCP 均不可用或未完成握手。'}
   }
  }
  if(!schedule.prompt||!schedule.prompt.trim()){
   this.deps.store.recordRunResult(scheduleId,'missing_prompt',false)
   return {ok:false,scheduleId,mode:'ai',status:'missing_prompt',summary:'模式 A 请填写任务指令（Prompt）。'}
  }
  if(this.deps.dispatchAiTask&&!dryRun){
   const dispatched=await this.deps.dispatchAiTask(schedule,{dryRun:false})
   if(!dispatched.ok){
    this.deps.store.recordRunResult(scheduleId,dispatched.error||'dispatch_failed',false)
    return {ok:false,scheduleId,mode:'ai',status:dispatched.error||'dispatch_failed',summary:dispatched.summary??'AI 任务派发失败。'}
   }
   this.deps.store.recordRunResult(scheduleId,'dispatched',false)
   return {ok:true,scheduleId,mode:'ai',status:'dispatched',summary:dispatched.summary??'已派发 AI 任务执行。'}
  }
  this.deps.store.recordRunResult(scheduleId,dryRun?'dry_run_ok':'dispatched',dryRun)
  return {ok:true,scheduleId,mode:'ai',status:dryRun?'dry_run_ok':'dispatched',summary:dryRun?'模式 A 预检通过（MCP 连通、Prompt 与授权校验完成）。':'已记录触发。'}
 }

 async tick(now=this.now()):Promise<number>{
  if(this.running)return 0
  if(this.deps.isQuarantined?.())return 0
  this.running=true
  let fired=0
  try{
   const schedules=this.deps.store.list()
   for(const s of schedules){
    if(!s.enabled||s.pausedReason)continue
    if(!isTriggerDue(s.triggerSpec,s.lastRunAt,s.createdAt,now))continue
    fired+=1
    try{await this.executeOnce(s.scheduleId,{dryRun:false})}catch{}
   }
  }finally{this.running=false}
  return fired
 }

 start(intervalMs=5000):{close:()=>void}{
  if(this.timer)return {close:()=>this.close()}
  this.timer=setInterval(()=>{void this.tick()},intervalMs)
  this.timer.unref?.()
  return {close:()=>this.close()}
 }

 close():void{
  if(this.timer){clearInterval(this.timer);this.timer=undefined}
 }
}
