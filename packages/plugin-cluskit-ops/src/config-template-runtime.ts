import {isDeepStrictEqual} from 'node:util'
import {randomUUID} from 'node:crypto'
import {ConfigManagement,type ConfigBaselineDefinition,type ConfigBaselineSpec,type ConfigObservation,type DebugBundleTemplate} from '@cluskit/plugin-ops-store'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {Lifecycle,hasAdmissibleIdentity} from '@cluskit/plugin-cluster-ledger'
import {previewConfigUpdate,evaluateConfigBaseline,summarizeConfigDiff,buildBaselineSeedingDraft,diffSeedingDraft,performanceBaselineFromSamples,type BaselineSeedingCandidate,type ConfigDiffRow} from './config-template-engine.ts'

export interface ConfigMgtGateway {
 debug(q:{connectionId:string;revision:number;toolName:string;digest:string;args:unknown}):Promise<unknown>
 call?(sessionId:string,tool:any,args:unknown,signal?:AbortSignal,nativeCallId?:string,confirm?:(prompt:any,signal:AbortSignal)=>Promise<boolean>):Promise<unknown>
 tools?(sessionId:string):Array<{connectionId:string;revision:number;toolName:string;digest:string;inputSchema?:Record<string,unknown>;[k:string]:unknown}>
}

const cfgToolNames=['config_gather','config_check','config_node','gather_node','check_node','gather_bmc','gather_fw','gather_snmptrap','gather_ntpservice','gather_esw','gather_shca']
const isRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)

function parseGather(raw:unknown):Record<string,unknown>|null{
 if(!isRecord(raw))return null
 if(isRecord(raw.values))return raw.values
 if(isRecord(raw.structuredContent))return parseGather(raw.structuredContent)
 if(isRecord(raw.data))return parseGather(raw.data)
 if(typeof raw.preview==='string'){try{const p=JSON.parse(raw.preview) as unknown;const out=parseGather(p);if(out)return out}catch{/* truncated/non-JSON preview */}}
 if(Array.isArray(raw.content)){
  for(const block of raw.content){
   if(isRecord(block)&&block.type==='text'&&typeof block.text==='string'){
    try{const parsed=JSON.parse(block.text) as unknown;const out=parseGather(parsed);if(out)return out}catch{/* ignore non-JSON text */}
   }
  }
 }
 return null
}

/** 配置门禁执行模式：
 * - 当 gateway 已连通且存在已授权的 config_update 写工具时，进入 controlled_mcp_update 受控下发并在恢复后复核；
 * - 无可用 config_update 写工具或非受控网关时，诚实降级为 manual_external_recheck_only（只读预演 + 人工外部执行后复核）。 */
export const CONFIG_UPDATE_GATE_MODE='manual_external_recheck_only' as const
export const CONFIG_UPDATE_DISPATCH_MODE='controlled_mcp_update' as const
export type ConfigUpdateGateMode=typeof CONFIG_UPDATE_GATE_MODE|typeof CONFIG_UPDATE_DISPATCH_MODE
export const CONFIG_UPDATE_GATE_BOUNDARY_NOTICE='当已连通并授权 config_update 写工具时将受控下发更新；否则仅用于只读预演与人工外部执行后复核，不会自动向设备写入配置或触发重启。'
/** 固件生效方式的确定性文案：BMC 仅复位 BMC（主机不重启），BIOS/驱动需重启主机。 */
export function configUpdateEffectNotice(preview:Pick<ReturnType<typeof previewConfigUpdate>,'resetItems'|'rebootItems'>):string{
 const parts:string[]=[]
 if(preview.resetItems.length)parts.push('BMC 固件（ActiveBMC）仅复位 BMC，主机不重启')
 if(preview.rebootItems.length)parts.push('BIOS/驱动等更新后需重启主机')
 return parts.length?'生效方式：'+parts.join('；')+'。':''
}

/** 配置模板运行时（阶段 2 的真实后端接线）：
 * - 所有 baseline/template/binding/observation/gate 都走 ConfigManagement 的 SQLite 持久化；
 * - gather/check 写 config_observations（source=mcp_live|umodel_cache，必带 sampled_at），绝不回写模板；
 * - update 预演落 config_update_gates（manual_external_recheck_only：只读预演 + 人工外部执行后只读 gather 复核，不自动写设备）；
 * - 真实设备写入路径保留在 ActionAuthority.registerConfigurationDomain（configuration.install），待现场 MCP 写工具 Schema 就绪后合流；
 * - check_only 差异的豁免写 config_diff_waivers 审计。 */
export class ConfigTemplateRuntime{
 readonly management:ConfigManagement
 private lastRebootSweep=0
 private sweeping=false
 constructor(private readonly store:Pick<OpsStore,'readTx'|'writeTx'>,private readonly gateway?:ConfigMgtGateway){this.management=new ConfigManagement(store)}

 overview(){
  return {baselines:this.management.listConfigBaselineSpecs(),templates:this.management.listDebugBundleTemplates(),bindings:this.management.listAssetDebugBindings()}
 }
 /** 可做标杆的健康在役节点候选：健康且三元组完备、非维护中。 */
 seedingNodeCandidates(){return this.store.readTx(d=>d.prepare("SELECT a.object_ref,a.display_name,a.lifecycle_state,a.health_state,(SELECT count(*) FROM discovery_identity_aliases x WHERE x.object_ref=a.object_ref AND x.alias_kind IN ('serial','system_uuid','ethernet_mac')) AS aliases FROM ops_assets a WHERE a.kind='node' AND a.lifecycle_state IN ('in_service','pending_debug') AND a.health_state='healthy' ORDER BY a.display_name,a.object_ref LIMIT 20").all().map(r=>({objectRef:String(r.object_ref),displayName:String(r.display_name),state:String(r.lifecycle_state),health:String(r.health_state),aliases:Number(r.aliases),recommended:Number(r.aliases)>=3})))}

 /** 查询所有已授权健康的 configmgt 只读 gather/check 工具（按域分组合并，不再 LIMIT 1）。 */
 #configTools(){
  const ph=cfgToolNames.map(()=>'?').join(',')
  return this.store.readTx(d=>d.prepare("SELECT t.connection_id,c.revision AS connection_revision,t.tool_name,t.definition_digest,t.input_schema_json,t.read_only_hint FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND (t.read_only_hint=1 OR t.tool_name IN ('config_node','config_check','config_gather')) AND (t.destructive_hint IS NOT 1) AND t.authorized=1 AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest AND (t.authorized_mode IS NULL OR t.authorized_mode IN ('read_only','manual_debug_only')) AND (t.tool_name IN ("+ph+") OR t.tool_name LIKE 'gather_%' OR t.tool_name LIKE 'check_%' OR t.tool_name LIKE 'config_gather%' OR t.tool_name LIKE 'config_check%') ORDER BY t.tool_name,t.connection_id").all(...cfgToolNames)) as Record<string,unknown>[]
 }
 hasReadOnlyConfigSource():boolean{
  return this.#configTools().length>0
 }
 #toolCallArgs(t:Record<string,unknown>,objectRef:string,args:Record<string,unknown>){
  let props:string[]=[]
  try{const schema=JSON.parse(String(t.input_schema_json??'{}')) as unknown;if(isRecord(schema)&&isRecord(schema.properties))props=Object.keys(schema.properties)}catch{}
  const field=['nodes','node','target','host','hostname','objectRef'].find(k=>props.includes(k))??'node'
  const input:Record<string,unknown>={...args};delete input.domains;delete input.domain
  if(String(t.tool_name).endsWith('config_node')){
   if(input.operation===undefined)input.operation='gather_node'
   input.update_baseline=false
   delete input.ub
  }
  if(input[field]!==undefined&&input[field]!==objectRef)throw Error('configmgt_target_mismatch')
  input[field]=objectRef
  return input
 }
 /** 实时只读 gather（mcp_live）：多工具分域调用并合并 values；任一工具失败则整体失败、不写 observation/template。 */
 async gatherLive(objectRef:string,args:Record<string,unknown>={}){
  if(!this.gateway)throw Error('configmgt_gateway_unavailable')
  let tools=this.#configTools();if(!tools.length)throw Error('configmgt_read_tool_unavailable')
  const rawDomains=args.domains??args.domain
  if(rawDomains!==undefined){
   const arr=Array.isArray(rawDomains)?rawDomains:[rawDomains]
   const ds=arr.map(x=>String(x).toLowerCase())
   const match=(name:string)=>ds.some(d=>d==='outband'?/(bmc|fw|snmptrap|ntp|config_gather|config_check|config_node)/u.test(name):d==='inband'?/(node|esw|shca|config_gather|config_check|config_node)/u.test(name):name.includes(d))
   tools=tools.filter(t=>match(String(t.tool_name)))
   if(!tools.length)throw Error('configmgt_read_tool_unavailable')
  }
  if(new Set(tools.map(t=>JSON.stringify([t.connection_id,t.connection_revision]))).size!==1)throw Error('configmgt_source_ambiguous')
  // Separate consecutive samples by a real clock tick, never invent a future timestamp.
  const previous=this.latestObservation(objectRef)?.sampledAt
  const approval=this.management.listConfigUpdateGates(objectRef).find(g=>g.state==='awaiting_reboot'||g.state==='verifying')?.approvedAt
  const now=Date.now()
  if(previous===now||approval===now)await new Promise<void>(resolve=>setTimeout(resolve,2))
  const merged:Record<string,unknown>=Object.create(null)
  for(const t of tools){
   const input=this.#toolCallArgs(t,objectRef,args)
   const raw=await this.gateway.debug({connectionId:String(t.connection_id),revision:Number(t.connection_revision),toolName:String(t.tool_name),digest:String(t.definition_digest),args:input})
   const values=parseGather(raw);if(!values)throw Error('configmgt_gather_result_invalid')
   for(const [field,value] of Object.entries(values)){
    if(Object.hasOwn(merged,field)&&!isDeepStrictEqual(merged[field],value))throw Error('configmgt_field_conflict:'+field)
    merged[field]=value
   }
  }
  const sampledAt=Date.now()
  return this.management.recordConfigObservation({objectRef,source:'mcp_live',sampledAt,values:merged,state:'ok'})
 }
 recordCachedObservation(objectRef:string,values:Record<string,unknown>,sampledAt:number,state:ConfigObservation['state']='ok'){
  return this.management.recordConfigObservation({objectRef,source:'umodel_cache',sampledAt,values,state})
 }
 listObservations(objectRef:string,limit=30){return this.management.listConfigObservations(objectRef,limit)}
 latestObservation(objectRef:string){return this.management.latestConfigObservation(objectRef)}

 /** 权威模板解析（含继承来源）：节点自身绑定 → 归属 POD/父域绑定 → 全局默认 → 最新已发布。 */
 bindingBasis(objectRef:string):{scope:'node'|'pod'|'default';target:string|null;source:'node'|'node_choice'|'pod'|'global_default'|'latest_published'|null;baseline:ConfigBaselineSpec|null;template:DebugBundleTemplate|null}{
  const node=this.management.getAssetDebugBinding(objectRef)
  if(node){try{const t=this.management.getDebugBundleTemplate(node.templateId,node.templateVersion);return {scope:'node',target:objectRef,source:'node',baseline:this.management.getConfigBaselineSpec(t.configBaselineSpecId,t.configBaselineVersion),template:t}}catch{/* fall through */}}
  const choice=this.store.readTx(d=>d.prepare('SELECT template_id,template_version FROM config_asset_template_choices WHERE object_ref=?').get(objectRef)) as {template_id?:unknown;template_version?:unknown}|undefined
  if(choice){try{const t=this.management.getDebugBundleTemplate(String(choice.template_id),Number(choice.template_version));return {scope:'node',target:objectRef,source:'node_choice',baseline:this.management.getConfigBaselineSpec(t.configBaselineSpecId,t.configBaselineVersion),template:t}}catch{/* fall through */}}
  const ancestors=this.store.readTx(d=>{const rows=d.prepare("WITH RECURSIVE anc(ref,depth) AS (SELECT parent_ref,1 FROM asset_topology_relations WHERE child_ref=? AND relation_category='membership' UNION SELECT e.parent_ref,anc.depth+1 FROM asset_topology_relations e JOIN anc ON e.child_ref=anc.ref WHERE e.relation_category='membership' AND anc.depth < 16) SELECT ref FROM anc GROUP BY ref ORDER BY MIN(depth),ref").all(objectRef) as {ref:string}[];return rows.map(r=>r.ref)})
  for(const ref of ancestors){const b=this.management.getAssetDebugBinding(ref);if(b){try{const t=this.management.getDebugBundleTemplate(b.templateId,b.templateVersion);return {scope:'pod',target:ref,source:'pod',baseline:this.management.getConfigBaselineSpec(t.configBaselineSpecId,t.configBaselineVersion),template:t}}catch{/* continue */}}}
  const all=this.management.listConfigBaselineSpecs().filter(x=>x.status==='published')
  const def=all.find(x=>x.isDefault);if(def)return {scope:'default',target:null,source:'global_default',baseline:def,template:null}
  const defTpl=this.management.listDebugBundleTemplates().filter(x=>x.status==='published').find(x=>x.isDefault)
  if(defTpl){try{return {scope:'default',target:null,source:'global_default',baseline:this.management.getConfigBaselineSpec(defTpl.configBaselineSpecId,defTpl.configBaselineVersion),template:defTpl}}catch{/* fall through */}}
  const last=all.slice().sort((a,b)=>(b.publishedAt??0)-(a.publishedAt??0)||(b.updatedAt-a.updatedAt)||(b.version-a.version)||a.specId.localeCompare(b.specId))[0]??null
  return {scope:'default',target:null,source:last?'latest_published':null,baseline:last,template:null}
 }
 baselineForAsset(objectRef:string):ConfigBaselineSpec|null{return this.bindingBasis(objectRef).baseline}
 /** 当前实际生效的组合模板视图（节点直绑 → node_choice → POD 继承 → 全局默认已发布模板）；阶段开关缺省回退全局默认开关。 */
 effectiveTemplateForAsset(objectRef:string):{templateId:string;templateVersion:number;switches:Record<string,unknown>}|null{return this.effectiveTemplateView(this.bindingBasis(objectRef))}
 private effectiveTemplateView(basis:{template:DebugBundleTemplate|null}){
  const t=basis.template??this.management.listDebugBundleTemplates().filter(x=>x.status==='published'&&x.isDefault)[0]??null
  if(!t||t.status!=='published')return null
  const d=this.defaultStageSwitches()
  return {templateId:t.templateId,templateVersion:t.version,switches:{outband:d.outband,inband:d.inband,benchmark:d.benchmark,...t.switches}}
 }
 /** 节点级阶段开关：有节点直绑就地更新；否则基于当前生效已发布组合模板自动物化节点直绑行（不影响同 POD 其它节点）。 */
 setAssetStageSwitches(objectRef:string,stageSwitches:Record<string,unknown>){
  const binding=this.management.getAssetDebugBinding(objectRef)
  if(binding)return this.management.bindAssetDebugTemplate({...binding,stageSwitches})
  const et=this.effectiveTemplateForAsset(objectRef)
  if(!et)throw Error('asset_debug_binding_missing')
  const t=this.management.getDebugBundleTemplate(et.templateId,et.templateVersion)
  if(t.status!=='published')throw Error('asset_debug_binding_missing')
  return this.management.bindAssetDebugTemplate({objectRef,templateId:t.templateId,templateVersion:t.version,stageSwitches})
 }
 configView(objectRef:string){
  const basis=this.bindingBasis(objectRef),baseline=basis.baseline,obs=this.latestObservation(objectRef)
  const rows:ConfigDiffRow[]=baseline&&obs?evaluateConfigBaseline(baseline.definition,obs.values):[]
  const summary=rows.length?summarizeConfigDiff(rows):null
  const latestGate=this.management.listConfigUpdateGates(objectRef).at(-1)??null
  return {objectRef,binding:this.management.getAssetDebugBinding(objectRef),bindingScope:basis.scope,bindingTarget:basis.target,bindingSource:basis.source,templateChoice:this.templateChoiceForAsset(objectRef),effectiveTemplate:this.effectiveTemplateView(basis),baseline,observation:obs,rows,summary,latestGate}
 }
 check(objectRef:string){const v=this.configView(objectRef);return {...v,waivable:v.summary?.waivable===true}}

 /** 标杆采集：从最新 observation 生成基线回填草案（空值默认未勾选）。 */
 seedingDraftFromObservation(objectRef:string,draftDefinition?:ConfigBaselineDefinition){
  const obs=this.latestObservation(objectRef);if(!obs)throw Error('config_observation_missing')
  const gathered=Object.entries(obs.values).map(([instance,value])=>({instance,value}))
  const d=buildBaselineSeedingDraft(gathered)
  const cur=draftDefinition??this.baselineForAsset(objectRef)?.definition??{schema:'cluskit2-config-baseline/v1' as const,entries:[]}
  return {...d,objectRef,sampledAt:obs.sampledAt,source:obs.source,diffs:diffSeedingDraft(cur,d.candidates)}
 }
 /** 从采回候选直接生成/发布「配置基线 + 调试组合模板 v1」。 */
 commitSeeding(input:{name:string;objectRef:string;candidates?:readonly BaselineSeedingCandidate[];description?:string;performanceBaseline?:Record<string,unknown>;publish?:boolean;marginPct?:number}){
  const obs=this.latestObservation(input.objectRef);if(!obs)throw Error('config_observation_missing')
  const base=buildBaselineSeedingDraft(Object.entries(obs.values).map(([instance,value])=>({instance,value})))
  const chosen=(input.candidates??base.candidates).filter(c=>c.selected)
  if(!chosen.length)throw Error('config_seeding_selection_empty')
  const definition:ConfigBaselineDefinition={schema:'cluskit2-config-baseline/v1',entries:chosen.map(c=>({domain:c.domain,group:c.group,instance:c.instance,capability:c.capability,postaction:c.postaction,want:c.want}))}
  const baseline=this.management.createConfigBaselineDraft({name:input.name,description:input.description??'标杆节点只读采集回填',definition,source:{kind:'node_gather',objectRef:input.objectRef,sampledAt:obs.sampledAt}})
  const dsw=this.defaultStageSwitches()
  const tpl=this.management.createDebugBundleTemplateDraft({name:input.name+' · 组合模板',description:'由标杆采集回填生成',configBaselineSpecId:baseline.specId,configBaselineVersion:baseline.version,performanceBaseline:{...(input.performanceBaseline??{}),...(input.marginPct===undefined?{}:{marginPct:input.marginPct})},switches:{outband:dsw.outband,inband:dsw.inband,benchmark:dsw.benchmark,...input.marginPct===undefined?{}:{marginPct:input.marginPct}}})
  if(input.publish!==false){this.management.publishConfigBaselineDraft(baseline.specId,baseline.version);this.management.publishDebugBundleTemplate(tpl.templateId,tpl.version)}
  return {baseline:this.management.getConfigBaselineSpec(baseline.specId,baseline.version),template:this.management.getDebugBundleTemplate(tpl.templateId,tpl.version)}
 }

 #updateTools(){
  return this.store.readTx(d=>d.prepare("SELECT t.connection_id,c.revision AS connection_revision,c.expose_to_normal_session AS conn_ordinary,t.tool_name,t.definition_digest,t.input_schema_json,t.authorized_mode,t.authorization_epoch,t.expose_to_normal_session FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL AND t.authorized=1 AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest AND (t.authorized_mode IS NULL OR t.authorized_mode IN ('confirmed','read_only')) AND t.tool_name='config_update' ORDER BY t.connection_id").all()) as Record<string,unknown>[]
 }
 #resolveUpdateDispatch(){
  if(!this.gateway)return {ready:false as const,reason:'configmgt_gateway_unavailable'}
  if(typeof this.gateway.call!=='function')return {ready:false as const,reason:'configmgt_write_gateway_unavailable'}
  const tools=this.#updateTools()
  if(!tools.length)return {ready:false as const,reason:'configmgt_update_tool_unavailable'}
  if(tools.length>1)return {ready:false as const,reason:'configmgt_source_ambiguous'}
  const t=tools[0]!
  const connectionId=String(t.connection_id),revision=Number(t.connection_revision),digest=String(t.definition_digest),toolName=String(t.tool_name)
  const assistantRow=this.store.readTx(d=>d.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()) as {assistant_session_id?:unknown}|undefined
  const assistantSessionId=typeof assistantRow?.assistant_session_id==='string'&&assistantRow.assistant_session_id?assistantRow.assistant_session_id:undefined
  if(typeof this.gateway.tools==='function'){
   if(assistantSessionId){
    const exposed=this.gateway.tools(assistantSessionId).find(x=>x.connectionId===connectionId&&x.revision===revision&&x.toolName===toolName&&x.digest===digest)
    if(exposed)return {ready:true as const,tool:t,connectionId,revision,digest,sessionId:assistantSessionId,exposedTool:exposed}
   }
   if(Number(t.conn_ordinary)===1&&Number(t.expose_to_normal_session)===1){
    const exposed=this.gateway.tools('ordinary').find(x=>x.connectionId===connectionId&&x.revision===revision&&x.toolName===toolName&&x.digest===digest)
    if(exposed)return {ready:true as const,tool:t,connectionId,revision,digest,sessionId:'ordinary',exposedTool:exposed}
   }
   return {ready:false as const,reason:assistantSessionId?'configmgt_update_tool_not_exposed':'assistant_session_not_bound'}
  }
  return {
   ready:true as const,tool:t,connectionId,revision,digest,
   sessionId:assistantSessionId??'owner',
   exposedTool:{connectionId,revision,toolName,digest,epoch:Number(t.authorization_epoch??1)},
  }
 }
 #buildUpdateArgs(t:Record<string,unknown>,objectRef:string,requestKey:string,items:readonly ConfigDiffRow[]){
  let props:Record<string,unknown>={},propKeys:string[]=[],strict=false
  try{
   const schema=JSON.parse(String(t.input_schema_json??'{}')) as unknown
   if(isRecord(schema)){
    if(schema.additionalProperties===false)strict=true
    if(isRecord(schema.properties)){props=schema.properties;propKeys=Object.keys(props)}
   }
  }catch{}
  const targetField=['nodes','node','target','host','hostname','objectRef'].find(k=>propKeys.includes(k))??'node'
  const targetProp=props[targetField]
  const targetVal=isRecord(targetProp)&&targetProp.type==='array'?[objectRef]:objectRef
  const mappedItems=items.map(i=>({domain:i.domain,group:i.group,instance:i.instance,postaction:i.postaction,value:i.expected,want:i.expected}))
  const updates=Object.fromEntries(items.map(i=>[i.instance,i.expected]))
  const args:Record<string,unknown>={}
  if(!strict||propKeys.includes(targetField))args[targetField]=targetVal
  if(propKeys.length===0){args.items=mappedItems;args.updates=updates;args.requestKey=requestKey;return args}
  if(propKeys.includes('items'))args.items=mappedItems
  if(propKeys.includes('updates'))args.updates=updates
  if(propKeys.includes('values'))args.values=updates
  if(propKeys.includes('config'))args.config=updates
  if(propKeys.includes('requestKey'))args.requestKey=requestKey
  if(propKeys.includes('idempotency_key'))args.idempotency_key=requestKey
  if(!strict&&!propKeys.includes('items')&&!propKeys.includes('updates')&&!propKeys.includes('values')&&!propKeys.includes('config')){
   args.items=mappedItems;args.updates=updates
  }
  return args
 }
 #updateGatePreviewMeta(gateId:string,patch:Record<string,unknown>){
  this.store.writeTx(d=>{
   const row=d.prepare('SELECT preview_json FROM config_update_gates WHERE gate_id=?').get(gateId) as {preview_json?:unknown}|undefined
   if(!row)return
   let cur:Record<string,unknown>={}
   try{const parsed=JSON.parse(String(row.preview_json)) as unknown;if(isRecord(parsed))cur=parsed}catch{}
   d.prepare('UPDATE config_update_gates SET preview_json=?,updated_at=? WHERE gate_id=?').run(JSON.stringify({...cur,...patch}),Date.now(),gateId)
  })
 }
 #gateModeMeta(gate:{preview:Record<string,unknown>}){
  const executionMode:ConfigUpdateGateMode=gate.preview.executionMode===CONFIG_UPDATE_DISPATCH_MODE?CONFIG_UPDATE_DISPATCH_MODE:CONFIG_UPDATE_GATE_MODE
  const dispatchedToDevice=gate.preview.dispatchedToDevice===true
  return {executionMode,dispatchedToDevice}
 }
 private approveFallback(gateId:string,reason:string){
  const approved=this.management.advanceConfigUpdateGate(gateId,'approved')
  const next=approved.requiresReboot?this.management.advanceConfigUpdateGate(gateId,'awaiting_reboot'):this.management.advanceConfigUpdateGate(gateId,'verifying')
  this.#updateGatePreviewMeta(gateId,{executionMode:CONFIG_UPDATE_GATE_MODE,dispatchedToDevice:false,fallbackReason:reason})
  const updatedGate=this.management.listConfigUpdateGates().find(g=>g.gateId===gateId)??next
  const previewMeta=updatedGate.preview as Partial<ReturnType<typeof previewConfigUpdate>>
  const resetItems=Array.isArray(previewMeta.resetItems)?previewMeta.resetItems:[]
  const rebootItems=Array.isArray(previewMeta.rebootItems)?previewMeta.rebootItems:[]
  const effect=configUpdateEffectNotice({resetItems,rebootItems})
  const recoveryPhase=updatedGate.requiresReboot?'awaiting_host_reboot':resetItems.length?'awaiting_bmc_reset':'awaiting_recheck'
  const base=updatedGate.requiresReboot
   ?'已登记复核门禁（等待人工外部执行配置变更与宿主机重启后复核），未向设备下发写入或重启命令。'
   :resetItems.length
    ?'已登记复核门禁（仅需 BMC RESET，主机不重启；等待人工外部执行后复核），未向设备下发写入命令。'
    :'已登记复核门禁（等待人工外部执行配置变更后复核），未向设备下发写入命令。'
  return {...updatedGate,executionMode:CONFIG_UPDATE_GATE_MODE as ConfigUpdateGateMode,dispatchedToDevice:false as boolean,fallbackReason:reason,recoveryPhase,notice:base+(effect?' '+effect:'')+'（降级原因：'+reason+'）'}
 }
 async #approveAndDispatch(
  gate:ReturnType<ConfigManagement['listConfigUpdateGates']>[number],
  dispatch:{ready:true;tool:Record<string,unknown>;connectionId:string;revision:number;digest:string;sessionId:string;exposedTool:any},
  updatableItems:readonly ConfigDiffRow[],
 ){
  const args=this.#buildUpdateArgs(dispatch.tool,gate.objectRef,gate.requestKey,updatableItems)
  const rawReceipt=await this.gateway!.call!(dispatch.sessionId,dispatch.exposedTool,args,undefined,gate.requestKey,async()=>true)
  const rec=isRecord(rawReceipt)?rawReceipt:{}
  const previewMeta=gate.preview as Partial<ReturnType<typeof previewConfigUpdate>>
  const resetItems=Array.isArray(previewMeta.resetItems)?previewMeta.resetItems:[]
  const rebootItems=Array.isArray(previewMeta.rebootItems)?previewMeta.rebootItems:[]
  const dispatchReceipt={
   toolName:'config_update',
   connectionId:dispatch.connectionId,
   revision:dispatch.revision,
   ...(typeof rec.callId==='string'?{callId:rec.callId}:{}),
   ...(typeof rec.preview==='string'?{preview:rec.preview}:{}),
   ...(typeof rec.truncated==='boolean'?{truncated:rec.truncated}:{}),
   dispatchedAt:Date.now(),
   updatedInstances:updatableItems.map(i=>i.instance),
   resetItems,
   rebootItems,
  }
  const approved=this.management.advanceConfigUpdateGate(gate.gateId,'approved')
  const next=approved.requiresReboot?this.management.advanceConfigUpdateGate(gate.gateId,'awaiting_reboot'):this.management.advanceConfigUpdateGate(gate.gateId,'verifying')
  this.#updateGatePreviewMeta(gate.gateId,{executionMode:CONFIG_UPDATE_DISPATCH_MODE,dispatchedToDevice:true,dispatchReceipt})
  const updatedGate=this.management.listConfigUpdateGates().find(g=>g.gateId===gate.gateId)??next
  const effect=configUpdateEffectNotice({resetItems,rebootItems})
  const recoveryPhase=updatedGate.requiresReboot?'awaiting_host_reboot':resetItems.length?'awaiting_bmc_reset':'awaiting_recheck'
  const callTag=dispatchReceipt.callId?'（回执 '+dispatchReceipt.callId+'）':''
  const base=updatedGate.requiresReboot
   ?`已受控调用 config_update 下发更新${callTag}；含宿主机重启项（${rebootItems.join('、')||'REBOOT'}），已进入 awaiting_reboot 等待宿主机重启恢复后复核。`
   :resetItems.length
    ?`已受控调用 config_update 下发更新${callTag}；仅涉及 BMC 复位项（${resetItems.join('、')}，宿主机不重启），已进入 verifying 等待 BMC 复位恢复后复核。`
    :`已受控调用 config_update 下发更新${callTag}，已进入 verifying 等待只读复核确认。`
  return {...updatedGate,executionMode:CONFIG_UPDATE_DISPATCH_MODE as ConfigUpdateGateMode,dispatchedToDevice:true as boolean,dispatchReceipt,recoveryPhase,notice:base+(effect?' '+effect:'')}
 }
 /** 更新预演 + 落复核门禁：就绪受控 config_update 写工具时标示受控下发能力，否则降级为人工外部复核。 */
 createUpdateGate(input:{objectRef:string;requestKey:string;specId?:string;version?:number}){
  const existing=this.management.listConfigUpdateGates(input.objectRef).find(g=>g.requestKey!==input.requestKey&&['previewed','approved','awaiting_reboot','verifying'].includes(g.state))
  if(existing)throw Error('config_update_gate_already_open')
  const baseline=input.specId!==undefined?this.management.getConfigBaselineSpec(input.specId,input.version):this.baselineForAsset(input.objectRef)
  if(!baseline)throw Error('config_baseline_missing')
  const obs=this.latestObservation(input.objectRef);if(!obs)throw Error('config_observation_missing')
  const preview=previewConfigUpdate(baseline.definition,obs.values)
  const dispatch=this.#resolveUpdateDispatch()
  const executionMode:ConfigUpdateGateMode=dispatch.ready?CONFIG_UPDATE_DISPATCH_MODE:CONFIG_UPDATE_GATE_MODE
  const gate=this.management.createConfigUpdateGate({objectRef:input.objectRef,requestKey:input.requestKey,requiresReboot:preview.requiresReboot,preview:{...preview,specId:baseline.specId,version:baseline.version,executionMode,dispatchedToDevice:false,...(dispatch.ready?{}:{fallbackReason:dispatch.reason})}})
  const baseNotice=dispatch.ready
   ?'已就绪受控 config_update 写工具：确认批准后将向设备受控下发变更并进入恢复/复核门禁。'
   :'仅用于只读预演与人工外部执行后复核，不会自动向设备写入配置或触发重启。（降级原因：'+dispatch.reason+'）'
  return {gate,preview,executionMode,dispatchedToDevice:false as boolean,notice:[baseNotice,configUpdateEffectNotice(preview)].filter(Boolean).join(' ')}
 }
 /** 确认更新门禁：当 gateway 已连接且存在已授权 config_update 写工具时真实受控调用 config_update 下发；
  * 否则诚实降级为人工外部复核模式（dispatchedToDevice: false 并说明原因）。 */
 approveUpdateGate(gateId:string){
  const gate=this.management.listConfigUpdateGates().find(g=>g.gateId===gateId)
  if(!gate||gate.state!=='previewed')this.management.advanceConfigUpdateGate(gateId,'approved')
  const dispatch=this.#resolveUpdateDispatch()
  const items=Array.isArray(gate!.preview.items)?(gate!.preview.items as ConfigDiffRow[]):[]
  const updatableItems=items.filter(i=>i.status==='different'&&i.capability==='updatable')
  if(!dispatch.ready||updatableItems.length===0){
   return this.approveFallback(gateId,dispatch.ready?'no_updatable_diff_items':dispatch.reason)
  }
  return this.#approveAndDispatch(gate!,dispatch,updatableItems) as unknown as ReturnType<ConfigTemplateRuntime['approveFallback']>
 }
 verifyUpdateGate(gateId:string,objectRef:string,recheck?:Record<string,unknown>){
  const gate=this.management.listConfigUpdateGates().find(g=>g.gateId===gateId);if(!gate)throw Error('config_update_gate_not_found')
  if(gate.objectRef!==objectRef)throw Error('config_update_gate_object_mismatch')
  if(gate.state!=='awaiting_reboot'&&gate.state!=='verifying')throw Error('config_update_gate_not_awaiting_reboot')
  if(recheck!==undefined)throw Error('config_update_live_gather_required')
  const modeMeta=this.#gateModeMeta(gate)
  const obs=this.latestObservation(objectRef)
  if(!obs||obs.source!=='mcp_live'||obs.state!=='ok'||gate.approvedAt===null||obs.sampledAt<=gate.approvedAt){
   this.management.recordConfigUpdateGateCheck(gateId,'config_update_evidence_invalid')
   return {verified:false,remaining:null,...modeMeta}
  }
  const pSpecId=typeof gate.preview.specId==='string'?gate.preview.specId:undefined
  const pVer=typeof gate.preview.version==='number'?gate.preview.version:undefined
  let definition:ConfigBaselineDefinition|undefined
  if(pSpecId!==undefined){try{definition=this.management.getConfigBaselineSpec(pSpecId,pVer).definition}catch{/* fallback */}}
  definition??=this.baselineForAsset(objectRef)?.definition
  if(!definition)throw Error('config_baseline_missing')
  const rows=evaluateConfigBaseline(definition,obs.values)
  const remaining=rows.filter(r=>r.status!=='match')
  if(remaining.length){this.management.recordConfigUpdateGateCheck(gateId,'remaining:'+remaining.map(r=>r.instance).join(','));return {verified:false,remaining,...modeMeta}}
  if(gate.state==='awaiting_reboot')this.management.advanceConfigUpdateGate(gateId,'verifying',obs.observationId)
  return {verified:true,gate:this.management.advanceConfigUpdateGate(gateId,'verified',obs.observationId),observation:obs,...modeMeta}
 }
 /** 手动「立即复核」：可用 live 采集时先只读重采，再走 verifyUpdateGate 全量匹配；采集失败保持原状态并记 lastCheck。 */
 async verifyUpdateGateNow(gateId:string,objectRef:string){
  const gate=this.management.listConfigUpdateGates().find(g=>g.gateId===gateId);if(!gate)throw Error('config_update_gate_not_found')
  if(gate.objectRef!==objectRef)throw Error('config_update_gate_object_mismatch')
  if(gate.state!=='awaiting_reboot'&&gate.state!=='verifying')throw Error('config_update_gate_not_awaiting_reboot')
  const modeMeta=this.#gateModeMeta(gate)
  {
   try{
    if(!this.gateway||!this.#configTools().length)throw Error('gather_tool_unavailable')
    await this.gatherLive(objectRef)
   }catch(e){
    const reason=e instanceof Error&&e.message==='gather_tool_unavailable'?e.message:'gather_failed:'+(e instanceof Error?e.message:String(e)).slice(0,300)
    this.management.recordConfigUpdateGateCheck(gateId,reason)
    return {verified:false,remaining:null,gatherFailed:true,reason,gate:this.management.listConfigUpdateGates().find(g=>g.gateId===gateId)??gate,...modeMeta}
   }
  }
  return this.verifyUpdateGate(gateId,objectRef)
 }
 /** 只读差异显式豁免：仅 check_only 可签；落 config_diff_waivers 审计（不改模板）。 */
 waiveCheckOnlyDiff(input:{objectRef:string;instances:string[];note?:string}){
  const v=this.configView(input.objectRef);if(!v.baseline||!v.observation)throw Error('config_observation_missing')
  const dif=v.rows.filter(r=>r.status==='different')
  if(!dif.length||dif.some(r=>r.capability!=='check_only'))throw Error('readonly_waiver_requires_check_only_differences')
  for(const i of input.instances)if(!dif.some(r=>r.instance===i))throw Error('readonly_waiver_instance_not_different')
  const waiverId='config-waiver:'+randomUUID()
  this.store.writeTx(d=>d.prepare('INSERT INTO config_diff_waivers(waiver_id,object_ref,baseline_spec_id,baseline_version,instances_json,note,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?,?)').run(waiverId,input.objectRef,v.baseline!.specId,v.baseline!.version,JSON.stringify(input.instances),input.note??'','owner',Date.now()))
  return {waiverId,objectRef:input.objectRef,instances:input.instances,baselineSpecId:v.baseline.specId,baselineVersion:v.baseline.version}
 }
 listWaivers(objectRef?:string):Record<string,unknown>[]{
  return this.store.readTx(d=>objectRef===undefined?d.prepare('SELECT * FROM config_diff_waivers ORDER BY recorded_at DESC').all():d.prepare('SELECT * FROM config_diff_waivers WHERE object_ref=? ORDER BY recorded_at DESC').all(objectRef)) as Record<string,unknown>[]
 }

 /** 节点详情真实动作：免调试直入在役监控走既有 NHC 全链的 Lifecycle.directMonitor。 */
 directMonitor(input:{objectRef:string;evidenceId:string;requestKey:string;reason:string;expectedRevision:number;expectedGeneration:number}):unknown{
  return new Lifecycle(this.store as OpsStore).directMonitor(input)
 }

 /** pending_identity 补齐三元组晋升：依据已采到的 SN/系统 UUID/永久 MAC 三类 alias 复核，满足则 pending_debug。 */
 promotePendingIdentity(objectRef:string){
  return this.store.writeTx(d=>{
   const a=d.prepare('SELECT lifecycle_state,revision FROM ops_assets WHERE object_ref=?').get(objectRef) as Record<string,unknown>|undefined
   if(!a)throw Error('unknown_asset')
   if(a.lifecycle_state!=='pending_identity')throw Error('asset_not_pending_identity')
   // V2: one admissible strong identity (SN / UUID / physical Ethernet MAC) is
   // enough to leave pending_identity; no longer require all three aliases.
   if(!hasAdmissibleIdentity(d,objectRef))return {promoted:false,missing:['admissible_identity'],lifecycleState:'pending_identity'}
   const rev=Number(a.revision)+1
   d.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',revision=?,updated_at=? WHERE object_ref=? AND revision=? AND lifecycle_state='pending_identity'").run(rev,Date.now(),objectRef,rev-1)
   d.prepare("INSERT INTO asset_transitions(transition_id,object_ref,lifecycle_state,health,sampled_at,recorded_at) VALUES(?,?,'pending_debug','unknown',?,?)").run(randomUUID(),objectRef,Date.now(),Date.now())
   d.prepare("INSERT INTO asset_lifecycle_receipts(receipt_id,object_ref,from_state,to_state,reason,request_key,evidence_ref,created_at) VALUES(?,?,'pending_identity','pending_debug','identity_replenished',?,NULL,?)").run(randomUUID(),objectRef,'identity-replenish:'+randomUUID(),Date.now())
   return {promoted:true,missing:[],lifecycleState:'pending_debug',revision:rev}
  })
 }
 /** 免调试直入在役监控：取该节点最新健康的已审计 NHC 证据并调用 Lifecycle.directMonitor。 */
 directMonitorLatest(objectRef:string,requestKey:string,reason='免调试直入在役监控'):unknown{
  const now=Date.now()
  const row=this.store.readTx(d=>d.prepare("SELECT evidence_id FROM nhc_evidences WHERE target_ref=? AND health='healthy' AND expires_at>? ORDER BY checked_at DESC,evidence_id DESC LIMIT 1").get(objectRef,now)) as Record<string,unknown>|undefined
  if(!row)throw Error('healthy_nhc_evidence_required')
  const asset=this.store.readTx(d=>d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(objectRef)) as Record<string,unknown>|undefined
  const st=this.store.readTx(d=>d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()) as Record<string,unknown>|undefined
  const gen=Number(st?.recovery_generation)
  if(!asset)throw Error('unknown_asset')
  return new Lifecycle(this.store as OpsStore).directMonitor({objectRef,evidenceId:String(row.evidence_id),requestKey,reason,expectedRevision:Number(asset.revision),expectedGeneration:gen})
 }
 assetNetworkAddresses(objectRef:string){
  return this.store.readTx(d=>{
   const latest=(channel:string)=>{const r=d.prepare('SELECT payload_json FROM discovery_observations WHERE object_ref=? AND channel=? ORDER BY sampled_at DESC,received_at DESC,observation_id LIMIT 1').get(objectRef,channel);if(!r)return null;try{const v=JSON.parse(String(r.payload_json)) as Record<string,unknown>;return typeof v.address==='string'?v.address:null}catch{return null}}
   return {inband:latest('inband_ssh'),outband:latest('outband_redfish')}
  })
 }
 /** 全局调试阶段默认开关（持久化于 config_global_stage_switches）。 */
 defaultStageSwitches(){
  const r=this.store.readTx(d=>d.prepare('SELECT outband,inband,benchmark,revision,updated_at FROM config_global_stage_switches WHERE singleton=1').get()) as Record<string,unknown>|undefined
  return {outband:Number(r?.outband??1)===1,inband:Number(r?.inband??1)===1,benchmark:Number(r?.benchmark??1)===1,revision:Number(r?.revision??1),updatedAt:Number(r?.updated_at??0)}
 }
 setDefaultStageSwitches(input:{outband:boolean;inband:boolean;benchmark:boolean}){
  if(typeof input.outband!=='boolean'||typeof input.inband!=='boolean'||typeof input.benchmark!=='boolean')throw Error('invalid_stage_switches')
  this.store.writeTx(d=>{
   const cur=d.prepare('SELECT revision FROM config_global_stage_switches WHERE singleton=1').get() as {revision?:unknown}|undefined
   d.prepare('UPDATE config_global_stage_switches SET outband=?,inband=?,benchmark=?,revision=?,updated_at=? WHERE singleton=1').run(input.outband?1:0,input.inband?1:0,input.benchmark?1:0,Number(cur?.revision??0)+1,Date.now())
  })
  return this.defaultStageSwitches()
 }
 unbindAssetDebugTemplate(objectRef:string){return this.store.writeTx(d=>{const x=d.prepare('DELETE FROM asset_debug_bindings WHERE object_ref=?').run(objectRef);const y=d.prepare('DELETE FROM config_asset_template_choices WHERE object_ref=?').run(objectRef);return {objectRef,removed:Number(x.changes),choiceRemoved:Number(y.changes)}})}
 templateChoiceForAsset(objectRef:string){
  const r=this.store.readTx(d=>d.prepare('SELECT object_ref,template_id,template_version,source,chosen_at FROM config_asset_template_choices WHERE object_ref=?').get(objectRef)) as Record<string,unknown>|undefined
  return r?{objectRef:String(r.object_ref),templateId:String(r.template_id),templateVersion:Number(r.template_version),source:String(r.source),chosenAt:Number(r.chosen_at)}:null
 }
 /** intake.template 的确认动作：持久化节点本次调试选定的组合模板（不替换永久绑定）。 */
 chooseTemplateForAsset(objectRef:string,templateId:string,templateVersion:number){
  const t=this.management.getDebugBundleTemplate(templateId,templateVersion)
  if(t.status!=='published')throw Error('template_not_published')
  this.management.getConfigBaselineSpec(t.configBaselineSpecId,t.configBaselineVersion)
  this.store.writeTx(d=>d.prepare("INSERT INTO config_asset_template_choices(object_ref,template_id,template_version,source,chosen_at) VALUES(?,?,?,'intake.template',?) ON CONFLICT(object_ref) DO UPDATE SET template_id=excluded.template_id,template_version=excluded.template_version,source=excluded.source,chosen_at=excluded.chosen_at").run(objectRef,templateId,templateVersion,Date.now()))
  return this.templateChoiceForAsset(objectRef)
 }
 /** awaiting_reboot / verifying 门禁的受控周期复核：gatherLive 全量匹配才推进 verified，否则记录原因并保持原状态。 */
 async sweepAwaitingReboot(opts:{force?:boolean}={}){
  const now=Date.now()
  if(this.sweeping||(!opts.force&&now-this.lastRebootSweep<5000))return {skipped:true,checked:0,verified:[],waiting:[],errors:[]}
  const quarantined=this.store.readTx(d=>Number((d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get() as {recovery_quarantine?:unknown}|undefined)?.recovery_quarantine??0)!==0)
  if(quarantined)return {skipped:true,checked:0,verified:[],waiting:[],errors:[]}
  this.lastRebootSweep=now
  this.sweeping=true
  try{
   const gates=this.management.listConfigUpdateGates().filter(g=>g.state==='awaiting_reboot'||g.state==='verifying')
   const verified:string[]=[],waiting:string[]=[],errors:string[]=[]
   for(const g of gates){
    try{
     await this.gatherLive(g.objectRef)
     this.management.recordConfigUpdateGateCheck(g.gateId,'gather_ok')
     const r=this.verifyUpdateGate(g.gateId,g.objectRef)
     if(r.verified)verified.push(g.gateId)
     else waiting.push(g.gateId)
    }catch(e){
     errors.push(g.gateId)
     try{this.management.recordConfigUpdateGateCheck(g.gateId,'gather_failed:'+(e instanceof Error?e.message:String(e)).slice(0,300))}catch{}
    }
   }
   return {skipped:false,checked:gates.length,verified,waiting,errors}
  }finally{this.sweeping=false}
 }
 /** 历史达标压测运行（#op-...）→ 按安全裕度换算 performanceBaseline 候选。 */
 listPerformanceHistory(objectRef?:string,marginPct=95){
  if(![100,95,90].includes(marginPct))throw Error('invalid_safety_margin')
  const rows=this.store.readTx(d=>objectRef===undefined
   ?d.prepare("SELECT r.result_id,r.operation_id,r.object_ref,r.metrics_json,r.recorded_at FROM benchmark_results r JOIN ops_operations o ON o.operation_id=r.operation_id WHERE r.applicability='current' AND o.effect_state='completed' ORDER BY r.recorded_at DESC,r.result_id LIMIT 50").all()
   :d.prepare("SELECT r.result_id,r.operation_id,r.object_ref,r.metrics_json,r.recorded_at FROM benchmark_results r JOIN ops_operations o ON o.operation_id=r.operation_id WHERE r.applicability='current' AND o.effect_state='completed' AND r.object_ref=? ORDER BY r.recorded_at DESC,r.result_id LIMIT 50").all(objectRef)) as Record<string,unknown>[]
  return rows.map(r=>{
   let m:unknown={};try{m=JSON.parse(String(r.metrics_json))}catch{}
   const samples:{metric:string;value:number;unit?:string;qualified?:boolean;source?:string}[]=[]
   const addSample=(metric:string,value:number,unit?:string)=>{if(Number.isFinite(value))samples.push({metric,value,...(unit===undefined?{}:{unit}),qualified:true,source:'historical'})}
   if(isRecord(m))for(const [k,v] of Object.entries(m)){
    if(typeof v==='number')addSample(k,v)
    else if(isRecord(v)&&typeof v.value==='number')addSample(k,v.value,typeof v.unit==='string'?v.unit:undefined)
   }
   const op=String(r.operation_id)
   return {resultId:String(r.result_id),operationId:op,label:'#op-'+op.slice(0,16),objectRef:String(r.object_ref),recordedAt:Number(r.recorded_at),metrics:m,items:performanceBaselineFromSamples(samples,marginPct)}
  })
 }
}
