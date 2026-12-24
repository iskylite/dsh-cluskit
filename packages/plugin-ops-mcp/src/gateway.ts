import {createHash,randomUUID} from 'node:crypto'
import {isIP} from 'node:net'
import {ProtocolError,type Client} from '@modelcontextprotocol/client'
import {assistantRebindReceiptIn,bindAssistantIdentityIn,rebindAssistantIdentityIn,ensureToolComponent,formatOpsError,lookupOpsError,publicToolName,riskTier,saveConnectionIdentity,type McpRisk,type McpToolMode,type OpsStore,type ActionAuthority,type ActionBindingAdapter,type ActionBindingDefinition,type ActionOriginalKey,type ActionPreparedValidator,type ActionObservation,type ActionStartPermit,type FrozenAction,type ActionTargetSnapshot,type ActionCancelPermit,type ActionCancelValidator} from '@cluskit/plugin-ops-store'
import {previewConfig,resolveSecrets,validateStoredSecrets,type ConnectionConfig} from './config.ts'
import {isRetryableTransportFailure,lastTransportFailure,openClient,type CheckProgress} from './transport.ts'
import {CLUSTER_MAX_TARGETS,LEDGER_QUERY_DEFAULT_LIMIT,LEDGER_QUERY_MAX_LIMIT,MCP_BUSINESS_TIMEOUT_MS,MCP_CLASSIFY_TIMEOUT_MS,MCP_CONTROL_TIMEOUT_MS,MCP_PLAN_READ_MAX_BYTES,MCP_PREVIEW_MAX_BYTES,MCP_RECEIPT_READ_DEFAULT_LIMIT,MCP_RECEIPT_READ_MAX_LIMIT} from '@cluskit/plugin-ops-store'
import {archive,canonical,cap,compile,credentialIdentity,fail,gcArchivedReceipts,hash,object,readArchivedReceipt,scrub,seal,unseal} from './security.ts'
import { mcpPlan,renderPlanArgs,type McpPlan,type PlanPurpose,type PlanJson,type PlanArgs } from './plan.ts'
import {discoveryArgs,discoveryTools,type DiscoveryAuthority,type DiscoveryKind,type DiscoveryTool} from './discovery.ts'
import {CredentialVault} from './credential-vault.ts'
import {injectSecretsForWire,notifyAuthFailureIfMatched} from './secret-bypass.ts'
import {McpJobTracker,type BackgroundJob,type DeclareJob} from './async-jobs.ts'
import {MCP_JOB_TRACKER_SESSION,listAsyncContractsIn,normalizeContract as normalizeAsyncContract,saveAsyncContractIn,type AsyncContractState} from '@cluskit/plugin-ops-store'
import {stageLocalFile,type SftpStageAdapter,type StageLocalFileMeta,type StageLocalFileResult,type StageProgressFrame} from './staging.ts'
export type {DiscoveryAuthority,DiscoveryBinding,DiscoveryKind,DiscoveryScope} from './discovery.ts'
export {discoveryArgs} from './discovery.ts'
type Store=Pick<OpsStore,'readTx'|'writeTx'|'getRuntimeState'>&Pick<OpsStore,'actionAuthority'>
export interface ConnectionRef{connectionId:string;revision:number}
export interface ToolRef extends ConnectionRef{toolName:string;digest:string}
export type AdapterProfile='cluskit2'|'generic'
export type McpDomain='discovery'|'configuration'|'benchmark'|'incident'|'delivery'|'general'
export type DomainSource='builtin'|'heuristic'|'ai_sync'|'manual'|'unclassified'
export type ClassifyMode='rules_and_ai'|'rules_only'|'ai_unclassified_only'
export interface AdapterEvidence {version:1;detectedAt:number;matchedBy:string[];serverName:string|null;serverVersion:string|null;toolSignals:string[];resourceTemplateSignals:string[];progressiveDomains?:{tool:'clus_domains';count:number;fetchedAt:number}}
export interface DomainClassifyTool {toolName:string;description:string;inputSchemaKeys:string[];annotations:{readOnlyHint:boolean|null;destructiveHint:boolean|null}}
export interface DomainClassifyRequest {connectionId:string;connectionName:string;mode:ClassifyMode;tools:DomainClassifyTool[]}
export interface DomainClassifySuggestion {toolName:string;suggestedDomain:McpDomain;summaryZh:string;confidence:number|null;riskGuess:'read'|'write'|'destructive'|null}
export type DomainClassifier=(request:DomainClassifyRequest,signal:AbortSignal)=>Promise<unknown>
export interface SyncToolsOptions {classifyMode?:ClassifyMode;classifier?:DomainClassifier;signal?:AbortSignal}
export interface DomainClassifyErrorPayload {category:string;statusCode:number|null;model:string|null;provider:string|null;endpoint:string|null;durationMs:number;requestId:string;toolCount:number;rawError:string;suggestion:string;mode:ClassifyMode;connectionId:string;connectionName:string;toolNames:string[];errorId:string;createdAt:number;rawOutput?:string;schemaPath?:string}
export interface DomainClassifyOutcome {mode:ClassifyMode;state:'completed'|'partial'|'failed'|'skipped';reason?:string;classified:number;failed:number;toolCount:number;errors:DomainClassifyErrorPayload[]}
export interface ExposedTool extends ToolRef{risk:McpRisk;mode:'read_only'|'confirmed';requireConfirmation:boolean;epoch:number;semanticKey:string;publicName:string;description:string;inputSchema:Record<string,unknown>;readOnlyHint?:boolean|null;destructiveHint?:boolean|null;domainTag?:McpDomain;domainSource?:DomainSource;aiSummaryZh?:string|null;sharedBase?:boolean}
export interface PreparedBenchmarkMcpAction {readonly validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>}
export interface PreparedCancelMcpAction {readonly original:ActionOriginalKey;readonly validateIn:ActionCancelValidator;start(permit:ActionCancelPermit):Promise<{data:Record<string,unknown>;isError?:boolean}>;close?():Promise<void>}
export interface PreparedMcpAction {readonly frozen:FrozenAction;readonly validateIn:ActionPreparedValidator;start(permit:ActionStartPermit):Promise<ActionObservation>}
export interface McpActionAdapter extends ActionBindingAdapter {readonly kind:'manual_sync_mcp';validateArgumentsIn(tx:Parameters<ActionBindingAdapter['validateBindingIn']>[0],definition:ActionBindingDefinition,args:FrozenAction['args'],snapshot:ActionTargetSnapshot):void;prepare(frozen:FrozenAction,signal?:AbortSignal):Promise<PreparedMcpAction>;lookup(original:ActionOriginalKey,signal?:AbortSignal):Promise<ActionObservation>}
export interface SaveConnection{connectionId?:string;revision?:number;name:string;config:unknown;previewDigest:string;secrets?:Record<string,string>;clusterScope?:string}
export interface SemanticReview extends ToolRef {sessionId:string;expectedBindingRevision:number;requestKey:string;bindingId?:string;expectedRevision:number;effect:'read'|'device_write';action:string;targetField?:string;risk?:'write'|'destructive'}
export interface ToolScope extends ToolRef{authorized:boolean;ordinary:boolean;mode?:McpToolMode;domainTag?:McpDomain;sharedBase?:boolean;summaryZh?:string}
export interface ConfirmationPrompt {risk:McpRisk; connectionName:string; toolName:string; endpoint:string; argumentsJson:string; phase:1|2}
export type ConfirmCall=(prompt:Readonly<ConfirmationPrompt>,signal:AbortSignal)=>Promise<boolean>
export interface Receipt{callId:string;preview:string;truncated:boolean;backgroundJob?:BackgroundJob}
type CatalogTool=Awaited<ReturnType<Client['listTools']>>['tools'][number]
type OriginalLogSelector={id:string;generation:string;sequence:number;benchmark:string;item:number;step:number;nodes:string[];group?:number;pair?:string[];deviceIndex?:string}
interface Pool {progress:CheckProgress;identity?:{name:string;version:string};revision:number;stop:AbortController;values:Record<string,string>;client:Promise<Client>;catalogVersion:number;refreshing:boolean;adapterTemplates?:string[];adapterTemplatesProbed?:boolean}
const resetGrant='authorized=0,authorized_digest=NULL,authorized_mode=NULL,authorized_at_revision=NULL,expose_to_normal_session=0,authorization_epoch=authorization_epoch+1'
const noSession='@owner-debug'
const rowRisk=(name:string,row:{read_only_hint?:unknown;destructive_hint?:unknown})=>
 riskTier({toolName:name,readOnlyHint:row.read_only_hint===1,destructiveHint:row.destructive_hint===1})
const hasDisplayControl=(text:string)=>/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(text)
const error=(e:unknown)=>e instanceof Error?e.message:String(e)
function extractMcpErrorText(scrubbed:unknown):string|undefined{
 if(!object(scrubbed))return undefined
 let raw=''
 if(Array.isArray(scrubbed.content)){
  raw=scrubbed.content
   .filter((item):item is {type:string;text:string}=>object(item)&&item.type==='text'&&typeof item.text==='string')
   .map(item=>item.text)
   .join('\n')
 }
 if(!raw.trim()&&scrubbed.structuredContent!==undefined){
  try{raw=JSON.stringify(scrubbed.structuredContent)}catch{raw=''}
 }
 const normalized=raw.replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
 if(!normalized)return undefined
 return cap(normalized,512).text
}
function diagnostic(e:unknown,values:Record<string,string>){
 const safe=(text:string)=>cap(String(scrub(text,values))
   .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[REDACTED]')
   .replace(/(\bbearer\s+|\b(?:password|token|api[_-]?key|secret|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[REDACTED]')
   .replace(/[\x00-\x1f\x7f]/g,' '),600).text
 const raw=object(e)&&typeof e.code==='string'?e.code:error(e)
 const code=/^[a-zA-Z][a-zA-Z0-9_]{1,100}(?::[a-zA-Z0-9_-]{1,50})?$/.test(raw)?safe(raw):
   e instanceof ProtocolError?'MCP_PROTOCOL_ERROR':e instanceof Error&&e.name==='TimeoutError'?'transport_timeout':'mcp_call_failed'
 const detail=object(e)&&typeof e.detail==='string'?safe(e.detail):e instanceof ProtocolError?'JSON-RPC '+e.code:undefined
 return {code,detail}
}
function checkFailure(e:unknown,progress:CheckProgress,listing:boolean,timedOut:boolean){
 const stage=listing?'同步工具目录':progress.stage
 if(progress.systemCode){
  const code=progress.systemCode
  const hint=code==='ENOENT'?'找不到可执行文件，请检查绝对路径。':code==='EACCES'?'没有执行权限，请检查文件权限。':
   code==='ENOTFOUND'?'无法解析主机名，请检查域名和 DNS。':code==='ECONNREFUSED'?'连接被拒绝，请检查服务是否在指定端口运行。':
   code.includes('CERT')?'证书验证失败，请检查证书有效期和信任链。':'网络连接失败，请核对地址、端口和网络连接。'
  return stage+'失败。'+hint+' ['+code+']'
 }
 const status=progress.httpStatus
 if(status){
  const hint=status===401||status===403?'请核对访问令牌及服务权限。':status===404?'请核对 MCP 服务路径。':'请检查服务地址及服务端日志。'
  return stage+'失败，服务返回 HTTP '+status+'。'+hint
 }
 if(progress.exitCode!==undefined){
  const code=progress.exitCode
  const hint=code===127?'未找到命令，请核对可执行文件路径。':code===126?'命令无法执行，请检查权限。':'请核对启动参数和服务日志。'
  return stage+'失败，MCP 程序已退出（退出码 '+code+'）。'+hint
 }
 const raw=timedOut?'transport_timeout':diagnostic(e,{}).code
 // Never echo arbitrary codes from an SSH library or a remote endpoint.
 const sshReason=/^ssh_transport_failed:(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_AGAIN|AUTHENTICATION|client-socket|client-ssh|protocol|handshake|SSH_ERROR)$/
 const code=raw.startsWith('ssh_transport_failed:')?(sshReason.test(raw)?raw:'ssh_transport_failed'):
  lookupOpsError(raw)?raw:'mcp_check_failed'
 const {cause,action}=lookupOpsError(code)!
 return stage+'失败。'+cause+' '+action+' ['+code+']'
}
const flag=(v:unknown)=>v===true?1:v===false?0:null
const live=(s:AbortSignal)=>{if(s.aborted)throw s.reason??new Error('cancelled')}
async function bounded<T>(p:Promise<T>,s:AbortSignal){
 live(s);let off:()=>void=()=>{}
 const stop=new Promise<never>((_,reject)=>{const abort=()=>reject(s.reason??new Error('cancelled'));s.addEventListener('abort',abort,{once:true});off=()=>s.removeEventListener('abort',abort)})
 try{return await Promise.race([p,stop])}finally{off()}
}
function validId(id:string){if(typeof id!=='string'||!id.trim()||id.length>250||/[\x00-\x1f]/.test(id))fail('invalid_id')}
// A connection has a single mutable row. The frozen revision remains the
// only route for original-key status (including serving compensation). Check
// in the same writer transaction as the CAS. Never infer exit from a deadline,
// control/hold state, cancellation ACK, a changed head or a recovery epoch.
function guardNativeRevision(d:Parameters<ActionPreparedValidator>[0],id:string,revision:number){
 const active=d.prepare(`SELECT o.rowid AS cursor,o.operation_id,o.provider_id,o.request_key,l.frozen_json,b.input_digest,b.provider_revision
  FROM ops_operations o LEFT JOIN action_operation_links l USING(operation_id)
  LEFT JOIN ops_operation_bindings b USING(operation_id)
  WHERE o.kind='action' AND o.effect_state IN ('prepared','dispatched','unknown') AND o.rowid>?
  ORDER BY o.rowid LIMIT 32`)
 let cursor=Number.MIN_SAFE_INTEGER
 for(;;){
  const rows=active.all(cursor)
  for(const r of rows){
   const raw=r.frozen_json
   if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.input_digest)return fail('action_original_binding_unverified')
   let f:unknown
   try{f=JSON.parse(raw)}catch{return fail('action_original_binding_unverified')}
   if(!object(f)||!object(f.binding)||f.operationId!==r.operation_id||f.requestKey!==r.request_key||
     f.providerId!==r.provider_id||f.providerRevision!==r.provider_revision||
     f.binding.providerId!==f.providerId||f.binding.providerRevision!==f.providerRevision)return fail('action_original_binding_unverified')
   const b=f.binding
   if(b.transportKind==='manual_sync_mcp')continue // This transport has no original lookup.
   if(b.transportKind!=='cluskit2_benchmark'&&b.transportKind!=='cluskit2_serving')return fail('action_original_binding_unverified')
   if(b.connectionId===undefined&&b.connectionRevision===undefined&&b.transportKind==='cluskit2_benchmark'&&
     typeof b.providerId==='string'&&b.providerId.startsWith('clusbench:'))continue // Direct pool.
   if(typeof b.connectionId!=='string'||!b.connectionId||typeof b.connectionRevision!=='number'||
     !Number.isSafeInteger(b.connectionRevision)||b.connectionRevision<1)return fail('action_original_binding_unverified')
   if(b.connectionId===id&&b.connectionRevision===revision)return fail('connection_revision_in_use')
  }
  if(rows.length<32)return
  cursor=Number(rows.at(-1)!.cursor)
 }
}
function guardConnectionDelete(d:Parameters<ActionPreparedValidator>[0],id:string){
 const inFlight=d.prepare(`SELECT o.rowid AS cursor,o.kind,o.provider_id,l.frozen_json
  FROM ops_operations o LEFT JOIN action_operation_links l USING(operation_id)
  WHERE o.effect_state IN ('prepared','dispatched','unknown') AND o.rowid>?
  ORDER BY o.rowid LIMIT 32`)
 let cursor=Number.MIN_SAFE_INTEGER
 for(;;){
  const rows=inFlight.all(cursor)
  for(const r of rows){
   if(r.provider_id==='mcp:'+id)return fail('connection_in_use')
   if(typeof r.frozen_json==='string'){
    try{
     const f=JSON.parse(r.frozen_json) as {binding?:{connectionId?:unknown;providerId?:unknown}}
     if(f.binding?.connectionId===id||f.binding?.providerId==='mcp:'+id)return fail('connection_in_use')
    }catch{/* Corrupt links are left to action validation. */}
   }
  }
  if(rows.length<32)break
  cursor=Number(rows.at(-1)!.cursor)
 }
 if(d.prepare('SELECT 1 FROM discovery_scan_leases l JOIN discovery_plans p ON p.id=l.plan_id WHERE p.connection_id=? AND l.settled_at IS NULL').get(id))return fail('connection_in_use')
 if(d.prepare("SELECT 1 FROM mcp_business_plan_drafts WHERE connection_id=? AND state='awaiting_review'").get(id))return fail('connection_has_pending_drafts')
 if(d.prepare('SELECT 1 FROM benchmark_plan_previews p JOIN mcp_business_plan_drafts m ON m.draft_id=p.mcp_draft_id WHERE m.connection_id=?').get(id))return fail('connection_referenced_by_benchmark_preview')
}

function manualTargetMapping(raw:unknown):{kind:'object_refs'|'node_addresses';field:string}{
 if(!object(raw)||canonical(Object.keys(raw).sort())!==canonical(['field','kind'])||
   (raw.kind!=='object_refs'&&raw.kind!=='node_addresses')||typeof raw.field!=='string'||!raw.field)return fail('invalid_manual_mcp_target_mapping')
 return raw as {kind:'object_refs'|'node_addresses';field:string}
}
function assertManualTargetArgs(mapping:{kind:'object_refs'|'node_addresses';field:string},args:unknown,targets:readonly ActionTargetSnapshot['targets'][number][]){
 if(!object(args))return fail('action_target_arguments_mismatch')
 if(mapping.kind==='node_addresses'){
  if('target'in args||'hostfile'in args||'exclude'in args)return fail('action_target_arguments_mismatch')
  const expected=targets.map(t=>object(t.snapshot)&&typeof t.snapshot.address==='string'&&t.snapshot.address.trim()?t.snapshot.address:fail('action_target_address_required')).join(',')
  if(args[mapping.field]!==expected)return fail('action_target_arguments_mismatch')
  return
 }
 const actual=args[mapping.field]
 if(!Array.isArray(actual)||actual.some(x=>typeof x!=='string')||canonical([...actual].sort())!==canonical(targets.map(t=>t.objectRef).sort()))return fail('action_target_arguments_mismatch')
}
function retryableCheckError(e:unknown,progress:CheckProgress|undefined,aborted:boolean){
  if(aborted||progress?.exitCode!==undefined||progress?.httpStatus)return false
  if(progress?.systemCode&&progress.systemCode!=='ECONNRESET')return false
  const code=diagnostic(e,{}).code
  return code==='transport_closed'||code==='ssh_transport_closed'||/^ssh_transport_failed:(?:ECONNRESET|EPIPE|client-socket|protocol|handshake)$/.test(code)
}

export const INTERNAL_LEDGER_TOOLS=[
 {name:'cluskit_ledger_query_assets',description:'查询统一资源台账（只读）：按关键词、资产类型或生命周期筛选节点、POD、机柜等资产事实。'},
 {name:'cluskit_ledger_query_config',description:'查询本地配置实测缓存与差异（只读）：读取节点最近一次配置观测缓存。'},
 {name:'cluskit_ledger_query_topology',description:'查询集群物理与逻辑拓扑（只读）：返回资产之间的位置、归属与依赖关系。'},
 {name:'cluskit_ops_list_recent_tasks',description:'查看最近运维任务结论与报告（只读）：返回最近任务的状态、原因与更新时间。'},
] as const
export type InternalLedgerToolName=typeof INTERNAL_LEDGER_TOOLS[number]['name']
export interface InternalLedgerToolStatus{name:InternalLedgerToolName;description:string;enabled:boolean;readOnly:true}
const internalLedgerToolNames=new Set<string>(INTERNAL_LEDGER_TOOLS.map(item=>item.name))
function parseToolResultValue(raw:unknown):unknown{
 if(!object(raw))return raw
 if(raw.structuredContent!==undefined)return raw.structuredContent
 if(Array.isArray(raw.content)){
  for(const part of raw.content){
   if(object(part)&&typeof part.text==='string'){
    try{return JSON.parse(part.text)}catch{return part.text}
   }
  }
 }
 return raw
}
function normalizeRuncCases(raw:unknown){
 const value=parseToolResultValue(raw)
 const items=Array.isArray(value)?value:object(value)&&Array.isArray(value.cases)?value.cases:object(value)&&Array.isArray(value.items)?value.items:[]
 return items.slice(0,200).flatMap((item,index)=>{
  if(!object(item))return []
  const caseId=String(item.caseId??item.case_id??item.case_name??item.caseName??item.name??item.id??('case-'+(index+1)))
  const name=String(item.name??item.title??item.caseName??caseId)
  const kind=typeof item.kind==='string'?item.kind:typeof item.type==='string'?item.type:/train|megatron|llama/i.test(caseId)?'training':'inference'
  return [{caseId,name,description:String(item.description??item.summary??''),kind,
   image:typeof item.image==='string'?item.image:typeof item.image_ref==='string'?item.image_ref:null,
   modelPath:typeof item.modelPath==='string'?item.modelPath:typeof item.model_path==='string'?item.model_path:null,
   cards:typeof item.cards==='number'?item.cards:typeof item.card_count==='number'?item.card_count:null,
   dryRunSupported:item.dryRunSupported!==false}]
 })
}
const domainTagList:readonly McpDomain[]=['discovery','configuration','benchmark','incident','delivery','general']
const domainTagSet=new Set<string>(domainTagList)
const sharedBaseNames=new Set(['cluset','ping','pping','check','nhc','run','copy'])
const builtinPurposes=new Map<string,string>([
 ['cluset','展开、折叠或统计节点集合'],['bench_list','列出基准测试方案'],['bench_save','保存基准测试配置'],
 ['clusops_ac','控制设备交流电源'],['clusops_query','查询调度状态、作业与故障'],['clusops_recovery','更新节点状态或恢复故障节点'],
 ['clussoft_channels','添加或移除软件通道'],['clussoft_packages','安装或卸载软件包及通道内容'],['clussoft_query','查询软件包、通道和分组'],
 ['clussoft_sync_ledger','同步软件安装台账'],['cluster_deploy','安装或迁移集群管理程序'],
 ['config_node','采集或检查节点配置，可写回基线'],['copy','分发或取回文件'],['exec_control','取消执行或发布任务文件'],
 ['exec_query','查询执行状态和输出'],['local_probe','运行本机探测'],['oob_control','控制带外电源或启动设备'],
 ['ping','检查网络和 SSH 连通性'],['run','通过指定通道执行命令'],['runc_asset_manage','导入、登记或同步镜像和模型'],
 ['runc_asset_remove','删除或清理镜像和模型'],['runc_case_register','登记容器测试用例'],['runc_control','取消或清理容器任务'],
 ['runc_exec','运行容器任务或容器内命令'],['runc_image_query','查询容器镜像'],['runc_model_query','查询模型信息'],
 ['runc_query','查询容器任务、日志、结果和用例'],['save','保存带外管理或数据服务连接配置'],
 ['setpwd','更改系统或带外账户密码'],['setssh','配置 SSH 密钥访问'],['show_topo','查看集群拓扑'],
 ['config_gather','采集配置数据'],['config_check','检查配置基线'],['config_update','更新设备配置'],
 ['system_setup','设置系统服务'],['show_baseline','查看配置基线'],['bench_run','启动基准测试'],
 ['bench_info','查询基准测试信息'],['clusops_online','节点上线'],['clusops_offline','节点下线'],
 ['nhc','检查节点健康状态'],['discover','发现设备并读取资产信息'],['task_status','查询任务状态'],
 ['task_stream','查看任务实时输出'],['task_list','列出任务'],['task_artifacts','读取任务产物'],
 ['task_recover','回放任务事件'],['task_topo','查看任务拓扑'],['task_cancel','取消任务'],
 ['skill_list','列出技能'],['skill_get','查看技能详情'],['skill_read_file','读取技能文件'],
 ['clus_domains','列出工具域'],['clus_search_tools','搜索工具'],['clus_tool_schema','查看工具参数定义'],
 ['clus_enable_domain','启用工具域'],['clus_call_readonly','调用只读工具'],['clus_call_action','执行工具操作'],
])
function isSharedBaseTool(name:string){
 if(name==='setssh'||name==='setpwd')return false
 return sharedBaseNames.has(name)||name.startsWith('star_')||name.startsWith('tree_')
}
function builtinDomainTag(name:string):McpDomain{
 if(/^discover/.test(name))return 'discovery'
 if(/^(?:nhc|health)(?:_|$)/.test(name))return 'incident'
 if(/^(?:bench_|runc_)/.test(name))return 'benchmark'
 if(/^serving_/.test(name)||name==='clusops_online'||name==='clusops_offline')return 'delivery'
 if(name==='setssh'||name==='setpwd')return 'configuration'
 if(isSharedBaseTool(name))return 'configuration'
 if(/^(?:config_|gather_|check_|update_|system_setup$|show_baseline$|oob_|cluster_deploy$|show_topo$|exec_control$|exec_query$|local_probe$|save$)/.test(name))return 'configuration'
 return 'general'
}
function heuristicDomainTag(name:string):McpDomain|null{
 if(/^discover/.test(name))return 'discovery'
 if(/^config/.test(name))return 'configuration'
 if(/^bench/.test(name))return 'benchmark'
 if(/^(?:nhc|health)/.test(name))return 'incident'
 if(/^serving_/.test(name))return 'delivery'
 return null
}
function builtinSummaryZh(name:string){return builtinPurposes.get(name)??('Cluskit2 内置工具 '+name)}
function detectAdapterProfile(serverName:string|undefined,serverVersion:string|undefined,toolNames:readonly string[],templates:readonly string[]){
 const name=typeof serverName==='string'?serverName:''
 const matchedBy:string[]=[],toolSignals:string[]=[]
 if(name&&/^(?:clusmcp|cluskit)/i.test(name))matchedBy.push('serverInfo.name')
 const hasMeta=toolNames.includes('clus_domains')||toolNames.includes('task_status')
 const ops=['discover','config_update','bench_run'].filter(n=>toolNames.includes(n))
 if(hasMeta&&ops.length){toolSignals.push(...ops);matchedBy.push('tools')}
 const templateSignals=templates.filter(t=>t.includes('cluskit://tasks/'))
 if(templateSignals.length)matchedBy.push('resourceTemplates')
 const profile:AdapterProfile=matchedBy.length?'cluskit2':'generic'
 const evidence:AdapterEvidence={version:1,detectedAt:Date.now(),matchedBy,serverName:name||null,serverVersion:serverVersion??null,toolSignals,resourceTemplateSignals:templateSignals}
 return {profile,evidence}
}
function clusterScopeValue(raw:unknown){
 if(typeof raw!=='string')return fail('invalid_cluster_scope')
 const value=raw.trim()
 if(!value||value.length>64||/[\x00-\x1f\x7f]/u.test(value))fail('invalid_cluster_scope')
 return value
}
function safeDiagText(text:string,values:Record<string,string>,max=16000){
 let s=String(text)
 try{s=String(scrub(s,values))}catch{}
 s=s.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[REDACTED]')
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/gi,'$1[REDACTED]@')
  .replace(/\b(authorization)\s*[:=]\s*(?:bearer\s+)?[^\s,;]+/gi,'$1: [REDACTED]')
  .replace(/\b(bearer)\s+[A-Za-z0-9._~+\/-]{6,}=*/gi,'$1 [REDACTED]')
  .replace(/(\b(?:pass(?:word|wd)|token|api[_-]?key|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[REDACTED]')
  .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g,'[REDACTED]')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,' ')
 return cap(s,max).text
}
function safeEndpointText(raw:unknown,values:Record<string,string>){
 if(typeof raw!=='string'||!raw)return null
 const stripped=raw.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i,'$1').replace(/[?#].*$/,'')
 return safeDiagText(stripped,values,300)
}
function classifyFailureCategory(statusCode:number|null,provided:unknown,code:unknown){
 if(typeof provided==='string'&&provided)return safeDiagText(provided,{},60)
 if(statusCode===429)return 'rate_limit'
 if(statusCode===401||statusCode===403)return 'auth'
 if(statusCode===404)return 'not_found'
 if(statusCode===408||statusCode===504)return 'timeout'
 if(statusCode&&statusCode>=500)return 'server'
 const c=typeof code==='string'?code:''
 if(c==='schema')return 'schema'
 if(/timeout|abort/i.test(c))return 'timeout'
 if(/model.*(?:unavailable|not.?configured)|no.?model|model_unavailable/i.test(c))return 'model_unavailable'
 return 'classify_failed'
}
function classifySuggestion(category:string,statusCode:number|null){
 switch(category){
  case 'rate_limit':return '模型请求被限流（HTTP 429），请稍后重试或检查 Provider 配额。'
  case 'auth':return '模型鉴权失败，请检查 Provider 的 API Key 与权限配置。'
  case 'timeout':return '模型响应超时（单批 60 秒），可稍后重试或切换更快的协调模型。'
  case 'schema':return '模型输出未通过 JSON 结构校验，可重试或更换模型。'
  case 'model_unavailable':return '请先在 设置 → 模型与并发策略 配置主助手协调模型。'
  case 'not_found':return '模型或接口地址不存在，请核对 Provider / Model / Endpoint 配置。'
  case 'server':return '模型服务端错误，请稍后重试并查看 Provider 状态。'
  default:return statusCode?'请查看原始报错与状态码，检查模型配置后重试。':'请查看原始报错，检查模型配置后重试。'
 }
}
function classifySchemaError(message:string,rawOutput?:string,schemaPath?:string){
 return Object.assign(new Error(message),{category:'schema',...(rawOutput===undefined?{}:{rawOutput}),...(schemaPath===undefined?{}:{schemaPath})})
}

export class Gateway {
 private pools=new Map<string,Pool>()
 private drops=new Map<string,Promise<void>>()
 private checkErrors=new Map<string,string>()
 private owners=new WeakMap<Client,Pool>()
 private catalogs=new WeakMap<Client,Promise<{tainted:Set<string>;version:number}>>()
 private providerIdentities=new Map<string,{revision:number;name:string;version:string}>()
 private observers=new Set<()=>void>()
 private busy=new Set<string>()
 private managedScopes=new Map<string,Set<string>>()
 private syncLocks=new Set<string>()
 private domainClassifier:DomainClassifier|undefined
 private stopped=false
 private gcTimer:ReturnType<typeof setInterval>|undefined
 readonly credentialVault:CredentialVault
 /** V2 Patch 3 §7.3: runtime-owned asynchronous MCP jobs. */
 readonly jobs:McpJobTracker
 constructor(private db:Store,private home:string){
   this.credentialVault=new CredentialVault(db,home)
   this.backfillLegacyCluskit2()
   this.runReceiptGc()
   this.gcTimer=setInterval(()=>this.runReceiptGc(),6*60*60*1000)
   this.gcTimer.unref()
   this.jobs=new McpJobTracker(db,{timeoutMs:MCP_BUSINESS_TIMEOUT_MS,
     poll:async(connectionId,toolName,args,signal)=>{
       const c=this.db.readTx(d=>d.prepare('SELECT revision,enabled FROM mcp_connections WHERE id=?').get(connectionId))??fail('unknown_connection')
       if(c.enabled!==1)fail('connection_disabled')
       const r=this.db.readTx(d=>d.prepare('SELECT definition_digest FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(connectionId,toolName))??fail('unknown_tool')
       let captured:unknown
       const receipt=await this.execute(MCP_JOB_TRACKER_SESSION,{connectionId,revision:Number(c.revision),toolName,digest:String(r.definition_digest)},undefined,args,true,signal,undefined,undefined,undefined,false,v=>{captured=v})
       return {callId:receipt.callId,value:captured}
     },
     nativeGet:async(connectionId,taskId,signal)=>{
       const c=this.db.readTx(d=>d.prepare('SELECT revision,enabled FROM mcp_connections WHERE id=?').get(connectionId))??fail('unknown_connection')
       if(c.enabled!==1)fail('connection_disabled')
       const wire=this.client({connectionId,revision:Number(c.revision)},signal)
       const client=await bounded(wire.client,wire.signal)
       const request=client.request as unknown as (req:unknown,opts:unknown)=>Promise<unknown>
       return scrub(await bounded(request.call(client,{method:'tasks/get',params:{taskId}},{signal:wire.signal,timeout:MCP_CONTROL_TIMEOUT_MS}),wire.signal),wire.values)
     }})
   this.jobs.start()
 }
 /** Deny in-turn blocking/repeated queries of a job already taken over by the runtime. */
 jobGuard(sessionId:string,q:ToolRef,args:unknown){return this.jobs.guard(sessionId,q.connectionId,args)}
 /** L2: Worker-declared async job; the runtime verifies the receipt and poll tool. */
 declareJob(sessionId:string,q:DeclareJob){
   return this.jobs.declare(sessionId,q,callId=>{
     try{
       const r=this.readReceipt(callId,{limit:MCP_RECEIPT_READ_MAX_LIMIT})
       let value:unknown;try{value=JSON.parse(r.content)}catch{value=r.content}
       return {value,text:r.content}
     }catch{
       const row=this.db.readTx(d=>d.prepare('SELECT preview_text FROM mcp_connection_calls WHERE call_id=?').get(callId))
       if(!row||typeof row.preview_text!=='string')return undefined
       let value:unknown;try{value=JSON.parse(row.preview_text)}catch{value=row.preview_text}
       return {value,text:row.preview_text}
     }
   })
 }
 listAsyncContracts(q:ConnectionRef){this.conn(q.connectionId,q.revision);return this.db.readTx(d=>listAsyncContractsIn(d,q.connectionId))}
 saveAsyncContract(q:ToolRef&{state:AsyncContractState;contract?:unknown}){
   this.conn(q.connectionId,q.revision);const r=this.row(q)
   if(r.definition_digest!==q.digest)fail('schema_drift_revoked')
   const contract=q.contract===undefined||q.contract===null?null:normalizeAsyncContract(q.contract)
   return this.db.writeTx(d=>{
     const existing=d.prepare('SELECT contract_json FROM mcp_tool_async_contracts WHERE connection_id=? AND tool_name=?').get(q.connectionId,q.toolName)
     const kept=contract??(existing&&typeof existing.contract_json==='string'?normalizeAsyncContract(JSON.parse(existing.contract_json)):null)
     if(kept){
       const poll=d.prepare('SELECT read_only_hint,destructive_hint FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND schema_error IS NULL').get(q.connectionId,kept.poll.tool)
       if(!poll||rowRisk(kept.poll.tool,poll)!=='read')fail('mcp_job_poll_tool_not_read_only')
     }
     saveAsyncContractIn(d,{connectionId:q.connectionId,toolName:q.toolName,digest:q.digest,contract:kept,source:'manual',state:q.state},Date.now())
     return {saved:true}
   })
 }
 runReceiptGc(){
   try{return gcArchivedReceipts(this.db,this.home)}catch{return undefined}
 }
 /** 升级自 V1 的存量 Cluskit2-MCP 连接，即使当时远端暂未重连，也依据已同步工具清单离线补齐识别与 shared_base 标记。 */
 private backfillLegacyCluskit2(){
   try{
     this.db.writeTx(d=>{
       const rows=d.prepare("SELECT id,name,display_name FROM mcp_connections WHERE adapter_profile='generic' AND adapter_evidence_json IS NULL").all()
       for(const row of rows){
         const id=String(row.id)
         const tools=d.prepare("SELECT tool_name FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NOT 'tool_removed'").all(id).map(r=>String(r.tool_name))
         if(!tools.length)continue
         const detection=detectAdapterProfile(undefined,undefined,tools,[])
         if(detection.profile!=='cluskit2')continue
         d.prepare("UPDATE mcp_connections SET adapter_profile='cluskit2',adapter_evidence_json=? WHERE id=? AND adapter_profile='generic'").run(JSON.stringify(detection.evidence),id)
         this.applyRuleClassificationIn(d,id,'cluskit2')
       }
     })
   }catch{/* Best-effort backfill: ignore on read-only or unmigrated handles. */}
 }
 onChanged(cb:()=>void){this.observers.add(cb);return ()=>{this.observers.delete(cb)}}
 private changed(){for(const f of this.observers)f()}
 private usable(){if(this.stopped)fail('gateway_closed');if(this.db.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')}
 private conn(id:string,revision?:number){
   const row=this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections WHERE id=?').get(id))??fail('unknown_connection')
   if(revision!==undefined&&row.revision!==revision)fail('revision_conflict')
   return row
 }
 readonly toolDiagnostics=new Map<string,string>()
 private reviewedRiskIn(_d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],_q:ToolRef,hint:McpRisk):McpRisk{
   // V2: action_bindings are an optional action-adoption layer, never a second
   // gate for ordinary MCP tool use. Risk comes from the synced tool's own
   // annotations (riskTier); an absent readOnlyHint stays a conservative write.
   return hint
 }
 private row(q:ToolRef){
   const c=this.conn(q.connectionId,q.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('connection_requires_sync')
   const r=this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,q.toolName))??fail('unknown_tool')
   if(r.definition_digest!==q.digest)fail('schema_drift_revoked')
   return r
 }
 private drop(id:string,expected?:Pool,reason='connection_invalidated'){
   const e=this.pools.get(id);if(!e||expected&&e!==expected)return this.drops.get(id)??Promise.resolve()
   this.pools.delete(id);e.stop.abort(new Error(reason))
   const prev=this.drops.get(id)??Promise.resolve()
   const task=prev.catch(()=>{}).then(async()=>{try{await (await e.client).close()}catch{/* An already closed/failed transport has no reusable client. */}})
    .finally(()=>{if(this.drops.get(id)===task)this.drops.delete(id)})
   this.drops.set(id,task)
   return task
 }
 async close(){this.stopped=true;clearInterval(this.gcTimer);this.jobs.stop();this.gcTimer=undefined;this.observers.clear();await Promise.all([...[...this.pools.keys()].map(id=>this.drop(id)),...this.drops.values()])}
  /** Drop all pooled transports and in-memory ephemeral secrets (e.g. after online DB restore). */
  async resetRuntimePools(reason='restore_invalidated'){await Promise.all([...[...this.pools.keys()].map(id=>this.drop(id,undefined,reason)),...this.drops.values()]);this.credentialVault.clearOnceSecrets()}
  /** Stage a local file onto a remote MCP connection via staging.ts (SSH SFTP + jump host + SHA256). */
  async stageArtifact(input:{connectionId:string;localFilePath:string;meta:StageLocalFileMeta;signal?:AbortSignal;onProgress?:(frame:StageProgressFrame)=>void;adapterOverride?:SftpStageAdapter}):Promise<StageLocalFileResult>{
    this.usable()
    const c=this.db.readTx(d=>d.prepare('SELECT id,revision,enabled FROM mcp_connections WHERE id=?').get(input.connectionId))??fail('unknown_connection')
    if(c.enabled!==1)fail('connection_disabled')
    const {cfg,values}=this.values({connectionId:input.connectionId,revision:Number(c.revision)})
    return stageLocalFile({config:cfg,secrets:values,localFilePath:input.localFilePath,meta:input.meta,...(input.signal?{signal:input.signal}:{}),...(input.onProgress?{onProgress:input.onProgress}:{}),...(input.adapterOverride?{adapterOverride:input.adapterOverride}:{})})
  }
  /** Execute a scheduled Mode B tool call through the gateway with secret injection and receipt archiving. */
  async invokeScheduledTool(connectionId:string,toolName:string,args:Record<string,unknown>,signal?:AbortSignal,opts:{allowWrite?:boolean}={}){
    this.usable()
    const c=this.db.readTx(d=>d.prepare('SELECT id,revision,enabled,handshake_state FROM mcp_connections WHERE id=?').get(connectionId))??fail('unknown_connection')
    if(c.enabled!==1||c.handshake_state!=='healthy')fail('connection_requires_sync')
    const r=this.db.readTx(d=>d.prepare('SELECT definition_digest FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(connectionId,toolName))??fail('unknown_tool')
    return this.execute('schedule',{connectionId,revision:Number(c.revision),toolName,digest:String(r.definition_digest)},undefined,args,true,signal,undefined,undefined,undefined,opts.allowWrite===true)
  }
 private valuesIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],q:ConnectionRef){
   const c=d.prepare('SELECT * FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision)??fail('revision_conflict')
   const cfg=previewConfig(JSON.parse(String(c.config_json))).config,stored=unseal(this.home,q.connectionId,c.secrets_ciphertext)
   return {cfg,values:resolveSecrets(cfg,stored)}
 }
 actionConnectionIdentityIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],q:ConnectionRef){const resolved=this.valuesIn(d,q);return credentialIdentity(this.home,q.connectionId,q.revision,resolved.cfg,resolved.values)}
 actionProviderRevision(q:ConnectionRef){const identity=this.providerIdentities.get(q.connectionId);if(!identity||identity.revision!==q.revision)return fail('action_provider_identity_unavailable');return String(q.revision)+':'+hash({name:identity.name,version:identity.version})}
 actionConnectionIdentity(q:ConnectionRef){return this.db.readTx(d=>this.actionConnectionIdentityIn(d,q))}
 private values(q:ConnectionRef){return this.db.readTx(d=>this.valuesIn(d,q))}
 private client(q:ConnectionRef,signal:AbortSignal){
   this.usable();const c=this.conn(q.connectionId,q.revision);if(c.enabled!==1)fail('connection_disabled')
   const {cfg,values}=this.values(q)
   let pool=this.pools.get(q.connectionId)
   if(pool&&(pool.revision!==q.revision||canonical(pool.values)!==canonical(values))){void this.drop(q.connectionId);pool=undefined}
   if(!pool){
     const stop=new AbortController()
     // Pool establishment belongs to the pool, not to whichever caller first acquired it.
     const progress:CheckProgress={stage:'检查配置'}
     const p=openClient(cfg,values,AbortSignal.any([AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS),stop.signal]),()=>{
       const entry=this.pools.get(q.connectionId)
       if(entry?.stop!==stop)return
       // A notification is not schema evidence. Invalidate in-flight snapshots;
       // calls always read a full fresh directory before crossing the tool boundary.
       entry.catalogVersion++
       if(!entry.refreshing){
         entry.refreshing=true
         void entry.client.then(client=>this.checkedCatalog(q,client,entry.stop.signal,entry.values))
           .catch(()=>{/* A failed refresh is not proof of drift. Each invocation verifies again. */})
           .finally(()=>{entry.refreshing=false})
       }
     },progress)
     const entry:Pool={progress,revision:q.revision,stop,values,client:p,catalogVersion:0,refreshing:false}
     pool=entry;this.pools.set(q.connectionId,entry)
     void p.then(client=>{
       const info=client.getServerVersion();if(info){entry.identity={name:info.name,version:info.version};this.providerIdentities.set(q.connectionId,{revision:q.revision,...entry.identity})}
       this.owners.set(client,entry)
       const prior=client.onclose
       client.onclose=()=>{
         try{prior?.()}finally{
           if(this.pools.get(q.connectionId)===entry){
             this.pools.delete(q.connectionId);stop.abort(new Error('transport_closed'))
           }
         }
       }
     },()=>{if(this.pools.get(q.connectionId)===entry){this.pools.delete(q.connectionId);stop.abort(new Error('transport_open_failed'))}})

   }
   return {pool,client:pool.client,values:pool.values,signal:AbortSignal.any([signal,pool.stop.signal])}
 }
 preview(config:unknown){return previewConfig(config)}
 save(input:SaveConnection){
   this.usable()
   const {config,digest}=previewConfig(input.config)
   if(digest!==input.previewDigest)fail('preview_digest_mismatch')
   if(typeof input.name!=='string'||!input.name.trim()||input.name.length>120)fail('invalid_name')
   const id=input.connectionId??randomUUID(),now=Date.now();validId(id)
   const old=input.connectionId?this.conn(id,input.revision):undefined
   if(old&&!Number.isSafeInteger(input.revision))fail('revision_conflict')
   const clusterScope=input.clusterScope===undefined?(old?String(old.cluster_scope??'default'):'default'):clusterScopeValue(input.clusterScope)
   // Preserve local credential values only when editing that exact endpoint/config. Never carry a password to a newly targeted host.
   const same=old&&canonical(JSON.parse(String(old.config_json)))===canonical(config)
   const secret=validateStoredSecrets(config,{...(same?unseal(this.home,id,old.secrets_ciphertext):{}),...input.secrets})
   const blob=seal(this.home,id,secret),revision=old?Number(old.revision)+1:1
   const cfg=config as ConnectionConfig&{env?:string[];bearerRef?:string}
   const env=[...cfg.env??[],...(cfg.bearerRef?.startsWith('env:')?[cfg.bearerRef.slice(4)]:[])]
   if(Object.values(secret).some(s=>s&&canonical([input.name,config]).includes(s)))fail('credential_in_public_config')
   this.db.writeTx(d=>{
     if(old){
       if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(id,revision-1))return fail('revision_conflict')
       guardNativeRevision(d,id,revision-1)
     }
     const label=saveConnectionIdentity(d,id,input.name)
     if(!old)d.prepare('INSERT INTO mcp_connections(id,name,display_name,public_slug,transport,config_json,secrets_ciphertext,env_allowlist_json,created_at,updated_at,cluster_scope) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,label.name,label.displayName,label.slug,config.transport,canonical(config),blob,JSON.stringify(env),now,now,clusterScope)
     else{
       const hasNewSecrets=!!input.secrets&&Object.values(input.secrets).some(v=>v!==undefined&&v!=='')
       const recheckNeeded=!same||hasNewSecrets
       const ch=recheckNeeded
         ?d.prepare("UPDATE mcp_connections SET name=?,display_name=?,public_slug=?,transport=?,config_json=?,secrets_ciphertext=?,env_allowlist_json=?,enabled=1,handshake_state='pending',last_handshake_at=NULL,expose_to_normal_session=0,cluster_scope=?,revision=?,updated_at=? WHERE id=? AND revision=?").run(label.name,label.displayName,label.slug,config.transport,canonical(config),blob,JSON.stringify(env),clusterScope,revision,now,id,Number(old.revision))
         :d.prepare("UPDATE mcp_connections SET name=?,display_name=?,public_slug=?,transport=?,config_json=?,secrets_ciphertext=?,env_allowlist_json=?,cluster_scope=?,revision=?,updated_at=? WHERE id=? AND revision=?").run(label.name,label.displayName,label.slug,config.transport,canonical(config),blob,JSON.stringify(env),clusterScope,revision,now,id,Number(old.revision))
        if(!ch.changes)fail('revision_conflict')
        if(!same)d.prepare("UPDATE mcp_connections SET adapter_profile='generic',adapter_evidence_json=NULL WHERE id=?").run(id)
        if(recheckNeeded)d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=?').run(id)
        else d.prepare('UPDATE mcp_connection_tools SET authorized_at_revision=? WHERE connection_id=? AND authorized=1 AND authorized_at_revision=?').run(revision,id,Number(old.revision))
     }
   })
   if(old&&same&&!(!!input.secrets&&Object.values(input.secrets).some(v=>v!==undefined&&v!==''))){
     const pid=this.providerIdentities.get(id)
     if(pid&&pid.revision===Number(old.revision))this.providerIdentities.set(id,{...pid,revision})
   }else{
     this.providerIdentities.delete(id)
   }
   this.checkErrors.delete(id);void this.drop(id);this.changed();return {connectionId:id,revision}
 }
 setEnabled(q:ConnectionRef&{enabled:boolean}){
   this.usable()
   const row=this.conn(q.connectionId,q.revision)
   const want=q.enabled?1:0
   if(Number(row.enabled)===want)return {connectionId:q.connectionId,revision:q.revision,enabled:q.enabled}
   const nextRevision=q.revision+1,now=Date.now()
   this.db.writeTx(d=>{
     if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision))return fail('revision_conflict')
     guardNativeRevision(d,q.connectionId,q.revision)
     const ch=d.prepare(`UPDATE mcp_connections SET enabled=?,handshake_state=CASE WHEN ?=1 THEN 'pending' ELSE 'disabled' END,
       expose_to_normal_session=CASE WHEN ?=1 THEN expose_to_normal_session ELSE 0 END,revision=?,updated_at=? WHERE id=? AND revision=?`)
       .run(want,want,want,nextRevision,now,q.connectionId,q.revision)
     if(!ch.changes)fail('revision_conflict')
   })
   this.checkErrors.delete(q.connectionId);void this.drop(q.connectionId);this.changed()
   return {connectionId:q.connectionId,revision:nextRevision,enabled:q.enabled}
 }
 remove(q:ConnectionRef){
   this.usable()
   this.conn(q.connectionId,q.revision)
   this.db.writeTx(d=>{
     if(!d.prepare('SELECT 1 FROM mcp_connections WHERE id=? AND revision=?').get(q.connectionId,q.revision))return fail('revision_conflict')
     guardConnectionDelete(d,q.connectionId)
     const now=Date.now()
     d.prepare('UPDATE discovery_plans SET enabled=0,connection_id=NULL,revision=revision+1,updated_at=? WHERE connection_id=?').run(now,q.connectionId)
     d.prepare('DELETE FROM mcp_business_plan_drafts WHERE connection_id=?').run(q.connectionId)
     const ch=d.prepare('DELETE FROM mcp_connections WHERE id=? AND revision=?').run(q.connectionId,q.revision)
     if(!ch.changes)fail('revision_conflict')
   })
   this.checkErrors.delete(q.connectionId)
   this.providerIdentities.delete(q.connectionId)
   void this.drop(q.connectionId)
   this.changed()
   return {connectionId:q.connectionId,deleted:true as const}
 }
 list(){
   return this.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections ORDER BY coalesce(display_name,name),id').all().map(c=>{
     const slots=Object.keys(unseal(this.home,String(c.id),c.secrets_ciphertext))
     const lastCheckError=this.checkErrors.get(String(c.id))
     let adapterEvidence:unknown=null
     if(typeof c.adapter_evidence_json==='string'){try{adapterEvidence=JSON.parse(c.adapter_evidence_json)}catch{/* corrupt legacy evidence stays visible as absent */}}
     const classifyErrors=d.prepare('SELECT error_id,classify_mode,payload_json,created_at,resolved_at FROM mcp_domain_classify_errors WHERE connection_id=? ORDER BY created_at DESC,error_id DESC LIMIT 8').all(c.id!).map(r=>{
       let payload:unknown=null
       try{payload=JSON.parse(String(r.payload_json))}catch{/* stored payload is validated JSON; tolerate legacy corruption */}
       return {errorId:String(r.error_id),mode:String(r.classify_mode),payload,createdAt:Number(r.created_at),resolvedAt:r.resolved_at===null?null:Number(r.resolved_at)}
     })
     return {...(lastCheckError?{lastCheckError}:{}),connectionId:String(c.id),name:String(c.display_name??c.name),revision:Number(c.revision),config:JSON.parse(String(c.config_json)) as ConnectionConfig,enabled:c.enabled===1,exposeToNormalSession:c.expose_to_normal_session===1,handshakeState:String(c.handshake_state),
       adapterProfile:(c.adapter_profile==='cluskit2'?'cluskit2':'generic') as AdapterProfile,clusterScope:String(c.cluster_scope??'default'),adapterEvidence,classifyErrors,
       hasPassword:slots.some(k=>k.endsWith('Password')),hasPrivateKey:slots.some(k=>k.endsWith('PrivateKey')),hasPassphrase:slots.some(k=>k.endsWith('Passphrase')),hasBearer:slots.includes('bearer'),
       tools:d.prepare("SELECT t.*,p.display_summary,p.display_group FROM mcp_connection_tools t LEFT JOIN mcp_tool_display p USING(connection_id,tool_name,definition_digest) WHERE connection_id=? AND schema_error IS NOT 'tool_removed' ORDER BY tool_name").all(c.id!).map(r=>{let semantic:ReturnType<ActionAuthority['semanticForToolIn']>;try{semantic=this.db.actionAuthority?.semanticForToolIn(d,{connectionId:String(c.id),revision:Number(c.revision),toolName:String(r.tool_name),digest:String(r.definition_digest)})}catch{/* Unreviewed legacy definitions remain visible for owner review only. */}return {...(r.display_summary?{display:{digest:String(r.definition_digest),summary:String(r.display_summary),group:String(r.display_group)}}:{}),semanticEffect:semantic?.effect??null,semanticBinding:semantic?.bindingRef??null,toolName:String(r.tool_name),digest:String(r.definition_digest),description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json)),readOnlyHint:r.read_only_hint===null?null:r.read_only_hint===1,destructiveHint:r.destructive_hint===null?null:r.destructive_hint===1,schemaError:r.schema_error,authorized:r.authorized===1,mode:r.authorized_mode,ordinary:r.expose_to_normal_session===1,domainTag:String(r.domain_tag??'general'),domainSource:String(r.domain_source??'unclassified'),aiSummaryZh:r.ai_summary_zh===null||r.ai_summary_zh===undefined?null:String(r.ai_summary_zh),aiConfidence:r.ai_confidence===null||r.ai_confidence===undefined?null:Number(r.ai_confidence),classifiedDigest:r.classified_digest===null||r.classified_digest===undefined?null:String(r.classified_digest),schemaChangedSinceManual:r.schema_changed_since_manual===1,sharedBase:r.shared_base===1,sharedBaseSource:r.shared_base_source===null||r.shared_base_source===undefined?null:String(r.shared_base_source)}})}
   }))
 }
 /** An owner reviews the whole tool contract; no caller supplies Schemas or verified capabilities. */
 reviewToolSemantics(q:SemanticReview){
  this.usable();const row=this.row(q),authority=this.db.actionAuthority??fail('action_authority_unavailable')
  if(row.schema_error||!q.action||q.action.length>120||!['read','device_write'].includes(q.effect))fail('invalid_mcp_semantic_review')
  const inputSchema=JSON.parse(String(row.input_schema_json))
  const fieldProp=object(inputSchema)&&object(inputSchema.properties)&&q.targetField?inputSchema.properties[q.targetField]:undefined
  const targetMapping=q.effect==='read'?{kind:'none'}:{kind:object(fieldProp)&&fieldProp.type==='string'?'node_addresses':'object_refs',field:q.targetField??''}
  const capabilities=Object.fromEntries(['start','lookup','status','evidence','cancel','verify','compensate'].map(k=>[k,{supported:k==='start',verified:false,evidenceRefs:[]}])) as unknown as ActionBindingDefinition['capabilities']
  const definition:ActionBindingDefinition={credentialIdentity:this.actionConnectionIdentity(q),action:q.action,effect:q.effect,transportKind:'manual_sync_mcp',providerId:'mcp:'+q.connectionId,providerRevision:this.actionProviderRevision(q),connectionId:q.connectionId,connectionRevision:q.revision,
   toolName:q.toolName,toolDigest:q.digest,inputSchema,outputSchema:row.output_schema_json===null?null:JSON.parse(String(row.output_schema_json)),
   argsTemplate:{kind:'identity'},targetMapping,effectMapping:{kind:'manual_sync'},
   risk:q.effect==='read'?'read':this.providerIdentities.get(q.connectionId)?.name==='clusmcp'&&row.destructive_hint===1?'destructive':q.risk??'write',verification:'manual',capabilities,idempotency:'single_send',maxTargets:CLUSTER_MAX_TARGETS,timeoutMs:MCP_BUSINESS_TIMEOUT_MS}
  const result=authority.reviewBinding({sessionId:q.sessionId,...q.bindingId===undefined?{}:{bindingId:q.bindingId},expectedRevision:q.expectedRevision,expectedBindingRevision:q.expectedBindingRevision,requestKey:q.requestKey,definition})
  this.changed();return result
 }
 /** Builds the reviewed native binding from the live lazy catalogue. No
  * client-provided child Schema, raw key, proxy method or verification flag. */
 async previewBenchmarkAction(q:ConnectionRef&{action:string},signal?:AbortSignal){return this.previewNativeTaskAction(q,'bench_run','cluskit2_benchmark',signal)}
 async previewServingAction(q:ConnectionRef&{action:string;toolName:'clusops_online'|'clusops_offline'},signal?:AbortSignal){
  if(!['clusops_online','clusops_offline'].includes(q.toolName))return fail('serving_tool_unavailable')
  return this.previewNativeTaskAction(q,q.toolName,'cluskit2_serving',signal)
 }
 private async previewNativeTaskAction(q:ConnectionRef&{action:string},toolName:'bench_run'|'clusops_online'|'clusops_offline',kind:'cluskit2_benchmark'|'cluskit2_serving',signal?:AbortSignal){
  const directory=this.list().find(c=>c.connectionId===q.connectionId)
  if(!directory||directory.revision!==q.revision)return fail('revision_conflict')
  const schema=directory.tools.find(t=>t.toolName==='clus_tool_schema'),lookup=directory.tools.find(t=>t.toolName==='task_status')
  const direct=directory.tools.find(t=>t.toolName===toolName),wrapper=directory.tools.find(t=>t.toolName==='clus_call_action')
  if(!lookup||lookup.schemaError||lookup.readOnlyHint!==true||lookup.destructiveHint===true||(!direct&&(!schema||!wrapper)))return fail('action_native_metadata_unavailable')
  const inspected=direct?await this.inspectDirect(q,toolName,direct.digest,signal):await this.inspectActionMetadata({...q,schemaToolDigest:schema!.digest,names:[toolName]},signal),child=inspected.tools[0]!
  if(inspected.serverName!=='clusmcp'||!object(child.annotations)||child.annotations.destructiveHint!==true||!object(child.inputSchema))return fail('action_native_child_unverified')
  const route=child.recommended_proxy==='clus_call_action'?'clusmcp_proxy':child.recommended_proxy==='direct'?'direct':fail('action_native_route_unavailable'),childDigest=hash(child)
  const rows=this.db.readTx(d=>({status:d.prepare("SELECT input_schema_json FROM mcp_connection_tools WHERE connection_id=? AND tool_name='task_status' AND definition_digest=?").get(q.connectionId,lookup.digest)}))
  if(!rows.status)return fail('action_native_lookup_unavailable')
  const cancel=kind==='cluskit2_benchmark'?directory.tools.find(t=>t.toolName==='task_cancel'&&!t.schemaError&&t.destructiveHint===true&&compile(t.inputSchema)({task_id:'original-job',all:false,no_launch:false})):undefined
  const evidence=directory.tools.find(t=>t.toolName==='task_stream'&&!t.schemaError&&t.readOnlyHint===true&&t.destructiveHint!==true&&compile(t.inputSchema)({task_id:'original-job',from_seq:1,limit:200,wait_ms:0,event_filter:'result|summary'}))
  const original=kind==='cluskit2_benchmark'?directory.tools.find(t=>t.toolName==='task_artifacts'&&!t.schemaError&&t.readOnlyHint===true&&t.destructiveHint!==true&&compile(t.inputSchema)({task_id:'original-job',kind:'benchmark_original',result_id:'0123456789abcdef0123456789abcdef:1',idempotency_key:'original-key'})):undefined
  if(direct&&kind==='cluskit2_benchmark'&&(!cancel||!evidence||!original))return fail('action_native_lookup_unavailable')
  const base={metadataServerVersion:inspected.serverVersion,schemaToolDigest:direct?hash({method:'tools/list'}):schema!.digest,childSchemaDigest:childDigest,lookupToolName:'task_status',lookupToolDigest:lookup.digest,lookupInputSchema:JSON.parse(String(rows.status.input_schema_json)),
   ...cancel?{cancelToolName:'task_cancel',cancelToolDigest:cancel.digest,cancelInputSchema:cancel.inputSchema}:{},
   ...original?{originalToolDigest:original.digest,originalInputSchema:original.inputSchema}:{},
   ...evidence?{evidenceToolName:'task_stream',evidenceToolDigest:evidence.digest,evidenceInputSchema:evidence.inputSchema}:{}}
  if(!direct&&route!=='clusmcp_proxy')return fail('action_native_route_unavailable')
  const nativeRoute:NonNullable<ActionBindingDefinition['nativeRoute']>=route==='clusmcp_proxy'?{
   kind:'clusmcp_proxy',...base,wrapperToolName:'clus_call_action',wrapperDigest:wrapper?.digest??fail('action_native_wrapper_unavailable'),wrapperInputSchema:wrapper!.inputSchema,
   childToolName:toolName,childInputSchema:child.inputSchema as ActionBindingDefinition['inputSchema'],childSchemaDigest:childDigest}:{kind:'direct',...base}
  const supported=(start:boolean)=>({supported:start,verified:false,evidenceRefs:[]})
  const definition:ActionBindingDefinition={action:q.action,effect:'device_write',transportKind:kind,providerId:'mcp:'+q.connectionId,providerRevision:String(q.revision),
   credentialIdentity:inspected.credentialIdentity,connectionId:q.connectionId,connectionRevision:q.revision,toolName:toolName,toolDigest:route==='clusmcp_proxy'?childDigest:direct?.digest??fail('action_native_route_unavailable'),
   inputSchema:child.inputSchema as ActionBindingDefinition['inputSchema'],outputSchema:null,argsTemplate:{kind:'identity'},targetMapping:{kind:kind+'_v1'},effectMapping:{kind:kind+'_v1'},
   risk:'destructive',verification:'manual',capabilities:{start:supported(true),lookup:supported(true),status:supported(true),evidence:supported(false),cancel:supported(!!cancel),verify:supported(false),compensate:supported(false)},
   idempotency:'original_key',maxTargets:kind==='cluskit2_serving'?1:CLUSTER_MAX_TARGETS,timeoutMs:MCP_BUSINESS_TIMEOUT_MS,nativeRoute}
  return {definition,previewDigest:hash(definition)}
 }
 async reviewBenchmarkAction(q:ConnectionRef&{sessionId:string;expectedBindingRevision:number;requestKey:string;bindingId?:string;expectedRevision:number;action:string},signal?:AbortSignal){
  const authority=this.db.actionAuthority??fail('action_authority_unavailable'),preview=await this.previewBenchmarkAction(q,signal)
  const result=authority.reviewBinding({sessionId:q.sessionId,expectedBindingRevision:q.expectedBindingRevision,requestKey:q.requestKey,expectedRevision:q.expectedRevision,...q.bindingId===undefined?{}:{bindingId:q.bindingId},definition:preview.definition})
  this.changed();return result
 }
  private async probeAdapterTemplates(client:Client,pool:Pool,signal:AbortSignal){
   if(pool.adapterTemplatesProbed)return pool.adapterTemplates??[]
   pool.adapterTemplatesProbed=true
   let out:string[]=[]
   try{
    if(client.getServerCapabilities()?.resources){
     const response=await bounded(client.request({method:'resources/templates/list',params:{}},{signal,timeout:4000}),signal)
     if(object(response)&&Array.isArray(response.resourceTemplates))out=response.resourceTemplates.slice(0,128).flatMap((entry:unknown)=>object(entry)&&typeof entry.uriTemplate==='string'?[cap(entry.uriTemplate,300).text]:[])
    }
   }catch{out=[]}
   pool.adapterTemplates=out
   return out
  }
  private async adapterDetection(client:Client,pool:Pool,signal:AbortSignal,toolNames?:readonly string[]){
   const templates=await this.probeAdapterTemplates(client,pool,signal),info=client.getServerVersion()
   const detection=detectAdapterProfile(info?.name,info?.version,toolNames??[],templates)
   return { ...detection, serverName:info?.name??null, serverVersion:info?.version??null }
  }
  private applyRuleClassificationIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],connectionId:string,profile:AdapterProfile){
   const rows=d.prepare(`SELECT tool_name,definition_digest,domain_source,classified_digest,shared_base_source FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NULL`).all(connectionId) as Array<Record<string,unknown>>
   let changed=false
   for(const r of rows){
    if(r.domain_source==='manual')continue
    const name=String(r.tool_name),digest=String(r.definition_digest)
    if(profile==='generic'&&r.shared_base_source==='builtin'){
     d.prepare('UPDATE mcp_connection_tools SET shared_base=0,shared_base_source=NULL WHERE connection_id=? AND tool_name=? AND definition_digest=?').run(connectionId,name,digest)
     changed=true
    }
    if(r.classified_digest===digest&&r.domain_source!=='unclassified')continue
    if(profile==='cluskit2'){
     const domain=builtinDomainTag(name),summary=builtinSummaryZh(name),shared=isSharedBaseTool(name)?1:0
     const u=d.prepare(`UPDATE mcp_connection_tools SET domain_tag=?,domain_source='builtin',ai_summary_zh=?,ai_confidence=NULL,classified_digest=?,schema_changed_since_manual=0,shared_base=CASE WHEN shared_base_source='manual' THEN shared_base ELSE ? END,shared_base_source=CASE WHEN shared_base_source='manual' THEN shared_base_source WHEN ?=1 THEN 'builtin' ELSE NULL END WHERE connection_id=? AND tool_name=? AND definition_digest=?`).run(domain,summary,digest,shared,shared,connectionId,name,digest)
     if(u.changes)changed=true
    }else{
     const domain=heuristicDomainTag(name)
     if(domain){
      const summary=builtinPurposes.get(name)??null
      const u=d.prepare(`UPDATE mcp_connection_tools SET domain_tag=?,domain_source='heuristic',ai_summary_zh=?,ai_confidence=NULL,classified_digest=?,schema_changed_since_manual=0 WHERE connection_id=? AND tool_name=? AND definition_digest=?`).run(domain,summary,digest,connectionId,name,digest)
      if(u.changes)changed=true
     }else if(r.domain_source==='unclassified'||r.classified_digest!==digest){
      const u=d.prepare(`UPDATE mcp_connection_tools SET domain_tag='general',domain_source='unclassified',ai_summary_zh=NULL,ai_confidence=NULL,classified_digest=NULL,schema_changed_since_manual=0 WHERE connection_id=? AND tool_name=? AND definition_digest=?`).run(connectionId,name,digest)
      if(u.changes)changed=true
     }
    }
   }
   return changed
  }
  private classifyRowsIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],connectionId:string,mode:ClassifyMode){
   const columns='tool_name,description,input_schema_json,definition_digest,read_only_hint,destructive_hint'
   if(mode==='ai_unclassified_only')return d.prepare(`SELECT ${columns} FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NULL AND domain_source IS NOT 'manual' AND (domain_source='unclassified' OR (domain_source='ai_sync' AND ai_confidence IS NOT NULL AND ai_confidence < 0.65)) ORDER BY tool_name`).all(connectionId) as Array<Record<string,unknown>>
   return d.prepare(`SELECT ${columns} FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NULL AND domain_source IS NOT 'manual' AND (domain_source='unclassified' OR classified_digest IS NOT definition_digest OR (domain_source='heuristic' AND ai_confidence IS NULL)) ORDER BY tool_name`).all(connectionId) as Array<Record<string,unknown>>
  }
  private classifyToolsFromRows(rows:Array<Record<string,unknown>>):DomainClassifyTool[]{
   return rows.map(r=>{
    let keys:string[]=[]
    try{const schema=JSON.parse(String(r.input_schema_json));if(object(schema)&&object(schema.properties))keys=Object.keys(schema.properties).slice(0,64)}catch{/* invalid schemas are never classified */}
    return {toolName:String(r.tool_name),description:cap(String(r.description??''),512).text,inputSchemaKeys:keys,
     annotations:{readOnlyHint:r.read_only_hint===null?null:r.read_only_hint===1,destructiveHint:r.destructive_hint===null?null:r.destructive_hint===1}}
   })
  }
  private normalizeClassifyOutput(raw:unknown,batch:DomainClassifyTool[]):DomainClassifySuggestion[]{
   let value=raw
   if(typeof value==='string'){
    const rawText=value
    try{value=JSON.parse(rawText)}catch{throw classifySchemaError('模型返回不是合法 JSON',cap(rawText,8000).text,'$')}
   }
   if(object(value)){
    if(Array.isArray(value.suggestions))value=value.suggestions
    else if(Array.isArray(value.results))value=value.results
    else if(Array.isArray(value.tools))value=value.tools
   }
   if(!Array.isArray(value)){
    let dump:string
    try{dump=typeof raw==='string'?raw:(JSON.stringify(raw)??String(raw))}catch{dump=String(raw)}
    throw classifySchemaError('模型返回结构不是数组',cap(dump,8000).text,'$')
   }
   const names=new Set(batch.map(t=>t.toolName)),out:DomainClassifySuggestion[]=[]
   for(let i=0;i<value.length;i++){
    const item:unknown=value[i]
    if(!object(item))throw classifySchemaError('模型返回项不是对象',undefined,'$['+i+']')
    const toolName=typeof item.toolName==='string'?item.toolName:typeof item.name==='string'?item.name:typeof item.id==='string'?item.id:undefined
    if(!toolName||!names.has(toolName))throw classifySchemaError('模型返回工具名不在本批范围内',undefined,'$['+i+'].toolName')
    const domainRaw=item.suggestedDomain??item.domainTag??item.domain
    if(typeof domainRaw!=='string'||!domainTagSet.has(domainRaw))throw classifySchemaError('模型返回的 suggestedDomain 非法',undefined,'$['+i+'].suggestedDomain')
    const summaryRaw=item.summaryZh??item.summary??item.summary_zh
    if(typeof summaryRaw!=='string'||!summaryRaw.trim())throw classifySchemaError('模型返回的 summaryZh 缺失',undefined,'$['+i+'].summaryZh')
    let confidence:number|null=null
    if(item.confidence!==undefined&&item.confidence!==null){
     if(typeof item.confidence!=='number'||!Number.isFinite(item.confidence)||item.confidence<0||item.confidence>1)throw classifySchemaError('模型返回的 confidence 非法',undefined,'$['+i+'].confidence')
     confidence=item.confidence
    }
    const riskGuess=item.riskGuess==='read'||item.riskGuess==='write'||item.riskGuess==='destructive'?item.riskGuess:null
    out.push({toolName,suggestedDomain:domainRaw as McpDomain,summaryZh:cap(summaryRaw.trim(),240).text,confidence,riskGuess})
   }
   return out
  }
  private applyAiSuggestions(q:ConnectionRef,sent:Array<{toolName:string;digest:string}>,suggestions:DomainClassifySuggestion[]){
   if(!suggestions.length)return 0
   const byName=new Map(suggestions.map(item=>[item.toolName,item]))
   return this.db.writeTx(d=>{
    let count=0
    for(const item of sent){
     const suggestion=byName.get(item.toolName);if(!suggestion)continue
     const row=d.prepare('SELECT definition_digest,domain_source FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,item.toolName)
     if(!row||String(row.domain_source)==='manual'||String(row.definition_digest)!==item.digest)continue
     const domain=suggestion.confidence!==null&&suggestion.confidence<0.65?'general':suggestion.suggestedDomain
     const u=d.prepare(`UPDATE mcp_connection_tools SET domain_tag=?,domain_source='ai_sync',ai_summary_zh=?,ai_confidence=?,classified_digest=?,schema_changed_since_manual=0 WHERE connection_id=? AND tool_name=? AND definition_digest=? AND domain_source IS NOT 'manual' AND EXISTS(SELECT 1 FROM mcp_connections c WHERE c.id=? AND c.revision=?)`).run(domain,suggestion.summaryZh,suggestion.confidence,item.digest,q.connectionId,item.toolName,item.digest,q.connectionId,q.revision)
     count+=Number(u.changes)
    }
    return count
   })
  }
  private resolveClassifyErrors(connectionId:string){
   try{this.db.writeTx(d=>d.prepare('UPDATE mcp_domain_classify_errors SET resolved_at=? WHERE connection_id=? AND resolved_at IS NULL').run(Date.now(),connectionId))}catch{/* classification is best effort; sync stays committed */}
  }
  private recordClassifyFailure(q:ConnectionRef,connectionName:string,mode:ClassifyMode,toolCount:number,forcedCategory:string,e:unknown,values:Record<string,string>,started:number|undefined,toolNames:string[]):DomainClassifyErrorPayload{
   const eo=object(e)?e:{}
   const response=object(eo.response)?eo.response:{}
   const statusRaw=[eo.statusCode,eo.status,eo.httpStatus,response.status].find(v=>typeof v==='number'&&Number.isFinite(v))
   const statusCode=typeof statusRaw==='number'?statusRaw:null
   const code=typeof eo.code==='string'||typeof eo.code==='number'?String(eo.code):null
   const category=forcedCategory||classifyFailureCategory(statusCode,eo.category??eo.kind,code)
   const rawErrorSource=e instanceof Error?e.message:typeof e==='string'?e:(()=>{try{return JSON.stringify(e)}catch{return String(e)}})()
   const rawOutput=typeof eo.rawOutput==='string'?safeDiagText(eo.rawOutput,values,8000):undefined
   const rawError=safeDiagText(rawOutput&&!rawErrorSource.includes(rawOutput)?rawErrorSource+'\n模型原始输出：'+rawOutput:rawErrorSource||'classification_failed',values,16000)
   const duration=typeof eo.durationMs==='number'&&Number.isFinite(eo.durationMs)?eo.durationMs:Date.now()-(started??Date.now())
   const errorId=randomUUID()
   const requestIdRaw=typeof eo.requestId==='string'?eo.requestId:typeof eo.request_id==='string'?eo.request_id:undefined
   const requestId=requestIdRaw?safeDiagText(requestIdRaw,values,200):errorId
   const endpointRaw=eo.endpoint??eo.baseURL??eo.baseUrl??eo.url??response.url
   const payload:DomainClassifyErrorPayload={category,statusCode,
    model:typeof eo.model==='string'?safeDiagText(eo.model,values,200):null,
    provider:typeof eo.provider==='string'?safeDiagText(eo.provider,values,200):null,
    endpoint:safeEndpointText(endpointRaw,values),
    durationMs:Math.max(0,Math.round(duration)),requestId,toolCount,rawError,
    suggestion:classifySuggestion(category,statusCode),mode,connectionId:q.connectionId,
    connectionName:safeDiagText(connectionName,values,200),toolNames,errorId,createdAt:Date.now(),
    ...(rawOutput!==undefined?{rawOutput}:{}),
    ...(typeof eo.schemaPath==='string'?{schemaPath:safeDiagText(eo.schemaPath,values,300)}:{})}
   try{this.db.writeTx(d=>d.prepare('INSERT INTO mcp_domain_classify_errors(error_id,connection_id,connection_revision,classify_mode,payload_json,created_at,resolved_at) VALUES(?,?,?,?,?,?,NULL)').run(errorId,q.connectionId,q.revision,mode,canonical(payload),payload.createdAt))}catch{/* connection may have been removed while the model was pending */}
   return payload
  }
  setDomainClassifier(classifier:DomainClassifier|undefined){this.domainClassifier=classifier}
  setManagedToolScope(sessionId:string,allowed:readonly string[]|null){
   validId(sessionId)
   if(allowed===null){if(this.managedScopes.delete(sessionId))this.changed();return}
   if(!Array.isArray(allowed)||allowed.length>4096||allowed.some(name=>typeof name!=='string'||!name||name.length>300))fail('invalid_tool_scope')
   this.managedScopes.set(sessionId,new Set(allowed));this.changed()
  }
  getManagedToolScope(sessionId:string){const value=this.managedScopes.get(sessionId);return value?[...value]:null}
  saveToolDomain(q:ToolRef&{domainTag:McpDomain;summaryZh?:string;sharedBase?:boolean}){
   this.usable();const r=this.row(q)
   if(r.schema_error)fail('invalid_schema')
   if(!domainTagSet.has(q.domainTag))fail('invalid_domain_tag')
   if(q.summaryZh!==undefined&&(typeof q.summaryZh!=='string'||q.summaryZh.length>120||/[\x00-\x1f\x7f]/u.test(q.summaryZh)))fail('invalid_summary_zh')
   this.db.writeTx(d=>{
    const u=d.prepare(`UPDATE mcp_connection_tools SET domain_tag=?,domain_source='manual',ai_summary_zh=COALESCE(?,ai_summary_zh),ai_confidence=NULL,classified_digest=definition_digest,schema_changed_since_manual=0,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=?`).run(q.domainTag,q.summaryZh??null,q.connectionId,q.toolName,q.digest)
    if(!u.changes)fail('revision_conflict')
    if(q.sharedBase!==undefined)d.prepare('UPDATE mcp_connection_tools SET shared_base=?,shared_base_source=?,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=?').run(q.sharedBase?1:0,q.sharedBase?'manual':null,q.connectionId,q.toolName,q.digest)
   })
   this.changed();return {domainTag:q.domainTag,domainSource:'manual' as const,...(q.summaryZh!==undefined?{summaryZh:q.summaryZh}:{}),...(q.sharedBase!==undefined?{sharedBase:q.sharedBase}:{})}
  }
  private internalLedgerStateIn(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0]){
   try{
    const row=d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('internal_ledger_tools')
    if(row&&typeof row.value==='string'){
     const parsed=JSON.parse(row.value)
     if(object(parsed)&&!Array.isArray(parsed))return parsed as Record<string,unknown>
    }
   }catch{/* Table or JSON may be unavailable on legacy stores. */}
   return {} as Record<string,unknown>
  }
  internalTools():{tools:InternalLedgerToolStatus[]}{
   return this.db.readTx(d=>{
    const state=this.internalLedgerStateIn(d)
    return {tools:INTERNAL_LEDGER_TOOLS.map(item=>({...item,enabled:state[item.name]===true,readOnly:true as const}))}
   })
  }
  saveInternalTools(input:unknown){
   this.usable()
   if(!object(input)||Array.isArray(input))fail('invalid_internal_tool_selection')
   const raw=input as Record<string,unknown>
   if(Object.keys(raw).some(key=>!internalLedgerToolNames.has(key))||Object.values(raw).some(value=>typeof value!=='boolean'))fail('invalid_internal_tool_selection')
   this.db.writeTx(d=>{
    const previous=this.internalLedgerStateIn(d),next:Record<string,boolean>={}
    for(const item of INTERNAL_LEDGER_TOOLS)next[item.name]=typeof raw[item.name]==='boolean'?raw[item.name]===true:previous[item.name]===true
    d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run('internal_ledger_tools',JSON.stringify(next))
   })
   this.changed()
   return this.internalTools()
  }
  internalToolEnabled(name:string){return this.db.readTx(d=>this.internalLedgerStateIn(d)[name]===true)}
  queryInternalLedgerTool(name:string,raw:unknown){
   if(!internalLedgerToolNames.has(name))fail('unknown_internal_tool')
   this.usable()
   if(raw!==undefined&&(!object(raw)||Array.isArray(raw)))fail('invalid_internal_tool_arguments')
   const q=(raw??{}) as Record<string,unknown>
   const allow=(keys:string[])=>{if(Object.keys(q).some(key=>!keys.includes(key)))fail('invalid_internal_tool_arguments')}
   const textValue=(value:unknown,fallback='',max=120):string=>{if(value===undefined)return fallback;if(typeof value!=='string'||value.length>max||/[\x00-\x1f\x7f]/u.test(value))return fail('invalid_internal_tool_arguments');return value}
   const limitValue=():number=>{if(q.limit===undefined)return LEDGER_QUERY_DEFAULT_LIMIT;if(typeof q.limit!=='number'||!Number.isSafeInteger(q.limit)||q.limit<1||q.limit>LEDGER_QUERY_MAX_LIMIT)return fail('invalid_internal_tool_arguments');return q.limit}
   const offsetValue=():number=>{if(q.offset===undefined)return 0;if(typeof q.offset!=='number'||!Number.isSafeInteger(q.offset)||q.offset<0)return fail('invalid_internal_tool_arguments');return q.offset}
   const pageMeta=(total:number,offset:number,limit:number,count:number)=>({total,offset,limit,hasMore:offset+count<total,nextOffset:offset+count<total?offset+count:null})
   if(name==='cluskit_ledger_query_assets'){
    allow(['query','kind','lifecycleState','assetRole','healthState','filter','offset','limit'])
    const filterObj=object(q.filter)?q.filter:{}
    const query=textValue(q.query??filterObj.query,'',120),kind=textValue(q.kind??filterObj.kind,'',32),lifecycle=textValue(q.lifecycleState??filterObj.lifecycleState,'',32),health=textValue(q.healthState??filterObj.healthState,'',32),limit=limitValue(),offset=offsetValue()
    return this.db.readTx(d=>{
     const total=Number((d.prepare(`SELECT COUNT(*) AS n FROM ops_assets
      WHERE (?='' OR instr(lower(object_ref),lower(?))>0 OR instr(lower(display_name),lower(?))>0)
        AND (?='' OR kind=?) AND (?='' OR lifecycle_state=?) AND (?='' OR health_state=?)`).get(query,query,query,kind,kind,lifecycle,lifecycle,health,health) as {n:number}).n)
     const items=(d.prepare(`SELECT object_ref,kind,display_name,lifecycle_state,health_state,manual_owner,manual_note,source_mode,updated_at FROM ops_assets
      WHERE (?='' OR instr(lower(object_ref),lower(?))>0 OR instr(lower(display_name),lower(?))>0)
        AND (?='' OR kind=?) AND (?='' OR lifecycle_state=?) AND (?='' OR health_state=?)
      ORDER BY CASE kind WHEN 'node' THEN 0 WHEN 'pod' THEN 1 ELSE 2 END,display_name,object_ref LIMIT ? OFFSET ?`).all(query,query,query,kind,kind,lifecycle,lifecycle,health,health,limit,offset) as Array<Record<string,unknown>>).map(row=>({
       objectRef:String(row.object_ref),kind:String(row.kind),displayName:String(row.display_name),lifecycleState:String(row.lifecycle_state),healthState:String(row.health_state),
       manualOwner:row.manual_owner===null||row.manual_owner===undefined?null:String(row.manual_owner),manualNote:row.manual_note===null||row.manual_note===undefined?null:String(row.manual_note),
       sourceMode:String(row.source_mode),updatedAt:Number(row.updated_at)}))
     return {tool:name,...pageMeta(total,offset,limit,items.length),items}
    })
   }
   if(name==='cluskit_ledger_query_config'){
    allow(['objectRef','source','filter','offset','limit'])
    const filterObj=object(q.filter)?q.filter:{}
    const objectRef=textValue(q.objectRef??filterObj.objectRef,'',250),source=textValue(q.source??filterObj.source,'',32),limit=limitValue(),offset=offsetValue()
    return this.db.readTx(d=>{
     const total=Number((d.prepare(`SELECT COUNT(*) AS n FROM config_observations WHERE (?='' OR object_ref=?) AND (?='' OR source=?)`).get(objectRef,objectRef,source,source) as {n:number}).n)
     const items=(d.prepare(`SELECT observation_id,object_ref,source,sampled_at,recorded_at,state,values_json FROM config_observations
      WHERE (?='' OR object_ref=?) AND (?='' OR source=?)
      ORDER BY sampled_at DESC,observation_id DESC LIMIT ? OFFSET ?`).all(objectRef,objectRef,source,source,limit,offset) as Array<Record<string,unknown>>).map(row=>{
       let values:unknown={}
       try{values=JSON.parse(String(row.values_json))}catch{values={}}
       return {observationId:String(row.observation_id),objectRef:String(row.object_ref),source:String(row.source),sampledAt:Number(row.sampled_at),recordedAt:Number(row.recorded_at),state:String(row.state),values}
     })
     return {tool:name,...pageMeta(total,offset,limit,items.length),items}
    })
   }
   if(name==='cluskit_ledger_query_topology'){
    allow(['relationCategory','objectRef','filter','offset','limit'])
    const filterObj=object(q.filter)?q.filter:{}
    const category=textValue(q.relationCategory??filterObj.relationCategory,'',32),objectRef=textValue(q.objectRef??filterObj.objectRef,'',250),limit=limitValue(),offset=offsetValue()
    return this.db.readTx(d=>{
     const total=Number((d.prepare(`SELECT COUNT(*) AS n FROM asset_topology_relations r WHERE (?='' OR r.relation_category=?) AND (?='' OR r.parent_ref=? OR r.child_ref=?)`).get(category,category,objectRef,objectRef,objectRef) as {n:number}).n)
     const items=(d.prepare(`SELECT r.relation_id,r.relation_category,r.relation_type,r.parent_ref,r.child_ref,r.metadata_json,r.updated_at,
       p.display_name AS parent_name,c.display_name AS child_name
       FROM asset_topology_relations r
       LEFT JOIN ops_assets p ON p.object_ref=r.parent_ref
       LEFT JOIN ops_assets c ON c.object_ref=r.child_ref
       WHERE (?='' OR r.relation_category=?) AND (?='' OR r.parent_ref=? OR r.child_ref=?)
       ORDER BY r.relation_category,r.parent_ref,r.child_ref LIMIT ? OFFSET ?`).all(category,category,objectRef,objectRef,objectRef,limit,offset) as Array<Record<string,unknown>>).map(row=>{
       let metadata:unknown={}
       try{metadata=JSON.parse(String(row.metadata_json))}catch{metadata={}}
       return {relationId:String(row.relation_id),relationCategory:String(row.relation_category),relationType:String(row.relation_type),
        parentRef:String(row.parent_ref),parentName:row.parent_name===null||row.parent_name===undefined?null:String(row.parent_name),
        childRef:String(row.child_ref),childName:row.child_name===null||row.child_name===undefined?null:String(row.child_name),metadata,updatedAt:Number(row.updated_at)}
     })
     return {tool:name,...pageMeta(total,offset,limit,items.length),items}
    })
   }
   if(name==='cluskit_ops_list_recent_tasks'){
    allow(['status','filter','offset','limit'])
    const filterObj=object(q.filter)?q.filter:{}
    const status=textValue(q.status??filterObj.status,'',32),limit=limitValue(),offset=offsetValue()
    return this.db.readTx(d=>{
     const total=Number((d.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE (?='' OR status=?)`).get(status,status) as {n:number}).n)
     const items=(d.prepare(`SELECT id,session_id,task_kind,title,status,status_reason,control_intent,updated_at,created_at FROM tasks
      WHERE (?='' OR status=?) ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?`).all(status,status,limit,offset) as Array<Record<string,unknown>>).map(row=>({
       taskId:String(row.id),sessionId:String(row.session_id),taskKind:String(row.task_kind),title:String(row.title),status:String(row.status),
       statusReason:String(row.status_reason),controlIntent:String(row.control_intent),updatedAt:Number(row.updated_at),createdAt:Number(row.created_at)}))
     return {tool:name,...pageMeta(total,offset,limit,items.length),items}
    })
   }
   return fail('unknown_internal_tool')
  }
  readReceipt(callId:string,options:{offset?:number;limit?:number;jsonPath?:string}={}){if(!callId||typeof callId!=='string'||callId.length>128)fail('invalid_mcp_request');const row=this.db.readTx(d=>d.prepare('SELECT archive_rel_path,tool_name,status FROM mcp_connection_calls WHERE call_id=?').get(callId));if(!row||typeof row.archive_rel_path!=='string'||!row.archive_rel_path)return fail('receipt_archive_unavailable');const offset=typeof options.offset==='number'&&Number.isSafeInteger(options.offset)&&options.offset>=0?options.offset:0;const limit=typeof options.limit==='number'&&Number.isSafeInteger(options.limit)&&options.limit>=1?Math.min(options.limit,MCP_RECEIPT_READ_MAX_LIMIT):MCP_RECEIPT_READ_DEFAULT_LIMIT;const res=readArchivedReceipt(this.home,row.archive_rel_path,offset,limit,options.jsonPath);return {callId,toolName:String(row.tool_name),status:String(row.status),...res}}
  private runcConnection(q:Record<string,unknown>){
   const requested=typeof q.connectionId==='string'&&q.connectionId.length>0&&q.connectionId.length<=250?q.connectionId:null
   if(q.connectionId!==undefined&&!requested)return fail('invalid_mcp_request')
   const id=requested??this.db.readTx(d=>(d.prepare("SELECT c.id FROM mcp_connections c JOIN mcp_connection_tools t ON t.connection_id=c.id WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.tool_name IN ('runc_case_list','runc_exec') AND t.schema_error IS NULL ORDER BY CASE c.adapter_profile WHEN 'cluskit2' THEN 0 ELSE 1 END,c.updated_at DESC,c.id LIMIT 1").get() as {id?:unknown}|undefined)?.id)
   if(typeof id!=='string')return fail('runc_case_list_unavailable')
   const revision=q.revision===undefined?undefined:(typeof q.revision==='number'&&Number.isSafeInteger(q.revision)&&q.revision>0?q.revision:fail('invalid_mcp_request'))
   const row=this.conn(id,revision)
   if(row.enabled!==1||row.handshake_state!=='healthy')fail('connection_requires_sync')
   return {connectionId:String(row.id),revision:Number(row.revision)}
  }
  private async callAdminReadTool(q:ConnectionRef,toolName:'runc_case_list'|'runc_exec',args:Record<string,unknown>,external?:AbortSignal){
   this.usable()
   const row=this.db.readTx(d=>d.prepare('SELECT input_schema_json,schema_error FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,toolName))
   if(!row||row.schema_error)return fail(toolName==='runc_exec'?'runc_exec_unavailable':'runc_case_list_unavailable')
   const signal=external??new AbortController().signal
   const wire=this.client(q,signal),client=await bounded(wire.client,AbortSignal.any([wire.signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)]))
   await this.checkedCatalog(q,client,AbortSignal.any([wire.signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)]),wire.values,toolName)
   const result=await bounded(client.request({method:'tools/call',params:{name:toolName,arguments:args}},{signal:wire.signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),wire.signal)
   if(result.isError===true)fail('MCP_TOOL_ERROR')
   return scrub(result,wire.values)
  }
  async listRuncCases(q:{connectionId?:string;revision?:number}={},external?:AbortSignal){
   if(!object(q))fail('invalid_mcp_request')
   const raw=object(q)?q as Record<string,unknown>:{}
   const keys=Object.keys(raw)
   if(keys.some(key=>!['connectionId','revision'].includes(key)))fail('invalid_mcp_request')
   const ref=this.runcConnection(raw)
   const result=await this.callAdminReadTool(ref,'runc_case_list',{},external)
   return {connectionId:ref.connectionId,revision:ref.revision,cases:normalizeRuncCases(result),raw:parseToolResultValue(result)}
  }
  async preflightRuncCase(q:{connectionId?:string;revision?:number;caseName?:string;args?:Record<string,unknown>}={},external?:AbortSignal){
   if(!object(q))fail('invalid_mcp_request')
   const raw=q as Record<string,unknown>,keys=Object.keys(raw)
   if(keys.some(key=>!['connectionId','revision','caseName','args'].includes(key)))fail('invalid_mcp_request')
   const ref=this.runcConnection(raw)
   if(q.args!==undefined&&(!object(q.args)||Array.isArray(q.args)))fail('invalid_mcp_request')
   if(q.caseName!==undefined&&(typeof q.caseName!=='string'||!q.caseName||q.caseName.length>160||/[ -]/u.test(q.caseName)))fail('invalid_mcp_request')
   const args:Record<string,unknown>={...(q.args??{}),dry_run:true}
   if(typeof q.caseName==='string'&&q.caseName)args.case_name=q.caseName
   const result=await this.callAdminReadTool(ref,'runc_exec',args,external)
   return {connectionId:ref.connectionId,revision:ref.revision,dryRun:true as const,caseName:typeof args.case_name==='string'?args.case_name:null,result:parseToolResultValue(result)}
  }
  private async probeProgressiveDomains(client:Client,q:ConnectionRef,values:Record<string,string>,signal:AbortSignal){
   try{
    const result=await bounded(client.request({method:'tools/call',params:{name:'clus_domains',arguments:{}}},{signal,timeout:4000}),signal)
    const parsed=parseToolResultValue(scrub(result,values))
    const count=Array.isArray(parsed)?parsed.length:object(parsed)&&Array.isArray(parsed.domains)?parsed.domains.length:0
    return {tool:'clus_domains' as const,count,fetchedAt:Date.now()}
   }catch{return null}
  }
  private async runDomainClassification(q:ConnectionRef,mode:ClassifyMode,options:SyncToolsOptions):Promise<DomainClassifyOutcome>{
   try{
    this.usable()
    const connection=this.conn(q.connectionId,q.revision),name=String(connection.display_name??connection.name),profile=String(connection.adapter_profile??'generic')
    const rows=this.db.readTx(d=>this.classifyRowsIn(d,q.connectionId,mode))
    if(mode==='rules_and_ai'&&profile==='cluskit2'){
     this.resolveClassifyErrors(q.connectionId)
     return {mode,state:'skipped',reason:'builtin_profile',classified:0,failed:0,toolCount:rows.length,errors:[]}
    }
    if(!rows.length)return {mode,state:'skipped',reason:'no_candidates',classified:0,failed:0,toolCount:0,errors:[]}
    let values:Record<string,string>={};try{values=this.values(q).values}catch{/* scrubbing still uses syntactically redacted output */}
    const classifier=options.classifier??this.domainClassifier
    if(!classifier){
     const payload=this.recordClassifyFailure(q,name,mode,rows.length,'model_unavailable',Object.assign(new Error('model_unavailable'),{category:'model_unavailable',code:'model_unavailable'}),values,undefined,rows.map(r=>String(r.tool_name)))
     return {mode,state:'failed',reason:'model_unavailable',classified:0,failed:rows.length,toolCount:rows.length,errors:[payload]}
    }
    let classified=0,failedTools=0
    const errors:DomainClassifyErrorPayload[]=[]
    for(let offset=0;offset<rows.length;offset+=40){
     const batch=rows.slice(offset,offset+40)
     const metadata=this.classifyToolsFromRows(batch),started=Date.now()
     const timeout=AbortSignal.timeout(MCP_CLASSIFY_TIMEOUT_MS),signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout
     try{
      const raw=await bounded(Promise.resolve().then(()=>classifier({connectionId:q.connectionId,connectionName:name,mode,tools:metadata},signal)),signal)
      const suggestions=this.normalizeClassifyOutput(raw,metadata)
      classified+=this.applyAiSuggestions(q,batch.map(r=>({toolName:String(r.tool_name),digest:String(r.definition_digest)})),suggestions)
     }catch(e){
      errors.push(this.recordClassifyFailure(q,name,mode,batch.length,'',e,values,started,metadata.map(t=>t.toolName)))
      failedTools+=batch.length
     }
    }
    if(!errors.length)this.resolveClassifyErrors(q.connectionId)
    return {mode,state:errors.length?(classified>0?'partial':'failed'):'completed',classified,failed:failedTools,toolCount:rows.length,errors}
   }catch(e){
    return {mode,state:'failed',reason:'classification_internal_error',classified:0,failed:0,toolCount:0,errors:[]}
   }
  }
  private async openCheck(q:ConnectionRef,sync:boolean){
   const signal=AbortSignal.timeout(15000)
   for(let attempt=0;;attempt++){
     let attempted:Pool|undefined,listing=false
     try{
       const pendingDrop=this.drops.get(q.connectionId)
       if(pendingDrop)await bounded(pendingDrop,signal)
       const wire=this.client(q,signal);attempted=wire.pool;const client=await bounded(wire.client,wire.signal);live(wire.signal)
       listing=sync
        if(sync)await this.checkedCatalog(q,client,wire.signal,wire.values)
        else{
          let detected=await this.adapterDetection(client,wire.pool,wire.signal)
          if(detected.profile!=='cluskit2'&&client.getServerCapabilities()?.tools){
           try{
            const {all}=await this.readWireCatalog(client,wire.signal)
            const withTools=await this.adapterDetection(client,wire.pool,wire.signal,all.map(t=>t.name))
            if(withTools.profile==='cluskit2')detected=withTools
           }catch{/* A failed list probe is not proof of a generic server; keep initialize evidence. */}
          }
          const detectedName=detected.serverName??detected.evidence.serverName??''
          const probeProgressive=detected.profile==='cluskit2'&&(detected.evidence.matchedBy.includes('tools')||/^(?:clusmcp|cluskit2)(?:$|[-_.])/iu.test(detectedName))
          const progressive=probeProgressive?await this.probeProgressiveDomains(client,q,wire.values,wire.signal):null
          this.db.writeTx(d=>{
            if(detected.profile==='cluskit2'){
              const evidence=canonical(scrub({...detected.evidence,...(progressive?{progressiveDomains:progressive}:{})},wire.values))
              d.prepare("UPDATE mcp_connections SET adapter_profile='cluskit2',adapter_evidence_json=?,last_handshake_at=?,handshake_state=CASE WHEN handshake_state='drifted' THEN 'drifted' ELSE 'healthy' END WHERE id=? AND revision=? AND enabled=1").run(evidence,Date.now(),q.connectionId,q.revision)
            }else d.prepare("UPDATE mcp_connections SET last_handshake_at=?,handshake_state=CASE WHEN handshake_state='drifted' THEN 'drifted' ELSE 'healthy' END WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision)
          })
        }
       this.checkErrors.delete(q.connectionId)
       return {connectionId:q.connectionId,revision:q.revision,tools:sync?this.list().find(i=>i.connectionId===q.connectionId)!.tools:undefined}
     }catch(e){
       if(attempt===0&&retryableCheckError(e,attempted?.progress,signal.aborted)){
         const current=this.conn(q.connectionId),active=this.pools.get(q.connectionId)
         if(current.revision===q.revision&&(!active||active===attempted)){
           if(attempted)await bounded(this.drop(q.connectionId,attempted),signal).catch(()=>{})
           await bounded(new Promise<void>(r=>setTimeout(r,150)),signal).catch(()=>{})
           if(!signal.aborted)continue
         }
       }
       const reason=checkFailure(e,attempted?.progress??{stage:'检查配置和凭据'},listing,signal.aborted)
       const current=this.conn(q.connectionId)
       const active=this.pools.get(q.connectionId)
       if(current.revision===q.revision&&(!active||active===attempted)){
         if(attempted)void this.drop(q.connectionId,attempted)
         this.checkErrors.set(q.connectionId,reason)
         // A failed probe cannot invalidate a previously verified catalog or its grants.
         this.db.writeTx(d=>d.prepare("UPDATE mcp_connections SET handshake_state='error' WHERE id=? AND revision=? AND handshake_state='pending'").run(q.connectionId,q.revision));this.changed()
       }
       throw new Error(reason)
     }
   }
 }
  handshake(q:ConnectionRef){return this.openCheck(q,false)}
  async syncTools(q:ConnectionRef,options:SyncToolsOptions={}){
   const mode=options.classifyMode??'rules_and_ai'
   if(this.syncLocks.has(q.connectionId))fail('sync_in_flight')
   this.syncLocks.add(q.connectionId)
   try{
    if(mode==='ai_unclassified_only'){
     const connection=this.conn(q.connectionId,q.revision)
     if(connection.enabled!==1||connection.handshake_state!=='healthy')fail('connection_requires_sync')
     const classification=await this.runDomainClassification(q,mode,options)
     const tools=this.list().find(item=>item.connectionId===q.connectionId&&item.revision===q.revision)?.tools??[]
     return {connectionId:q.connectionId,revision:q.revision,tools,classification}
    }
    const base=await this.openCheck(q,true)
    if(mode==='rules_only'){
     const classification:DomainClassifyOutcome={mode,state:'skipped',reason:'rules_only',classified:0,failed:0,toolCount:0,errors:[]}
     return {...base,classification}
    }
    const classification=await this.runDomainClassification(q,mode,options)
    const tools=this.list().find(item=>item.connectionId===q.connectionId&&item.revision===q.revision)?.tools??base.tools
    return {...base,tools,classification}
   }finally{this.syncLocks.delete(q.connectionId)}
  }
 /** Presentation only: the model receives neither schemas nor authority fields. */
 async organizeDisplay(q:ConnectionRef,known:(name:string)=>boolean,generate:(input:string,signal:AbortSignal)=>Promise<string>){
  const signal=AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)
  try{
   this.usable()
   const connection=this.list().find(c=>c.connectionId===q.connectionId&&c.revision===q.revision&&c.enabled)
   if(!connection)return 0
   const {values}=this.values(q)
   const safe=(s:string)=>scrub(s,values)===s&&!/(?:password|passwd|secret|token|bearer|authorization|api[ _-]?key|private[ _-]?key|密钥|密码|口令|凭据|[a-z][a-z0-9+.-]*:\/\/|[a-z0-9+/_=-]{28,}|\p{Cf})/iu.test(s)
   const pending=connection.tools.filter(t=>!t.display&&!t.schemaError&&t.digest&&!known(t.toolName)&&safe(t.toolName)&&safe(t.description)).slice(0,16)
   if(!pending.length)return 0
   const input=JSON.stringify(pending.map((t,id)=>({id,name:t.toolName,description:t.description.slice(0,240)})))
   if(scrub(input,values)!==input)return 0
   const raw=await bounded(generate(input,signal),signal)
   if(raw.length>8192)return 0
   const result:unknown=JSON.parse(raw)
   if(!Array.isArray(result)||result.length>pending.length)return 0
   this.usable();live(signal);this.conn(q.connectionId,q.revision)
   return this.db.writeTx(d=>{
    const insert=d.prepare(`INSERT OR IGNORE INTO mcp_tool_display(connection_id,tool_name,definition_digest,display_summary,display_group,updated_at)
     SELECT connection_id,tool_name,definition_digest,?,?,? FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL`)
    let count=0
    for(const row of result){
     if(!object(row)||Object.keys(row).length!==3||typeof row.id!=='number'||!Number.isInteger(row.id))continue
     const t=pending[row.id],{summary,group}=row
     if(!t||typeof summary!=='string'||typeof group!=='string'||summary.length>100||group.length>24)continue
     if(![summary,group].every(s=>safe(s)&&/\p{Script=Han}/u.test(s)&&!/[\p{C}<>]/u.test(s)))continue
     count+=Number(insert.run(summary.trim(),group.trim(),Date.now(),q.connectionId,t.toolName,t.digest).changes)
    }
    return count
   })
  }catch{return 0} // Optional model failure must not affect catalog sync.
 }
 private async checkedCatalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>,tool?:string){
   const owner=this.owners.get(client)??fail('transport_closed')
   if(owner!==this.pools.get(q.connectionId))fail('transport_closed')
   let inspecting=this.catalogs.get(client)
   if(!inspecting){
     // A caller may cancel its wait, but it must not cancel other callers' catalog inspection.
     const timeout=AbortSignal.any([owner.stop.signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)])
     inspecting=this.catalog(q,client,timeout,values,owner);this.catalogs.set(client,inspecting)
     const ended=()=>{if(this.catalogs.get(client)===inspecting)this.catalogs.delete(client)}
     void inspecting.then(ended,ended)
   }
   const {tainted,version}=await bounded(inspecting,signal)
   if(tool===undefined?tainted.size:tainted.has(tool))fail('secret_in_tool_catalog')
   if(version!==owner.catalogVersion)fail('catalog_changed_during_inspection')
   return version
 }
 private async readWireCatalog(client:Client,signal:AbortSignal){
   // Request explicit pages. listTools() may return a cached catalogue; callTool() may itself retry. Neither is authoritative for these gates.
   const all:CatalogTool[]=[],seen=new Set<string>(),names=new Set<string>();let cursor:string|undefined
   do{
     const page=await bounded(client.request({method:'tools/list',params:cursor?{cursor}:{}},{signal,timeout:MCP_CONTROL_TIMEOUT_MS}),signal)
     for(const t of page.tools){
       if(names.has(t.name)||names.size>=4096||!t.name||t.name.length>128)fail('invalid_tool_catalog')
       names.add(t.name);all.push(t)
     }
     cursor=page.nextCursor
     if(cursor!==undefined){if(!cursor||seen.has(cursor)||seen.size>=256)fail('invalid_catalog_pagination');seen.add(cursor)}
   }while(cursor!==undefined)
   return {all,names}
 }
 private async catalog(q:ConnectionRef,client:Client,signal:AbortSignal,values:Record<string,string>,owner:Pool){
   const version=owner.catalogVersion
   const {all,names}=await this.readWireCatalog(client,signal)
   if(owner.catalogVersion!==version)fail('catalog_changed_during_inspection')
   const rows=all.map(t=>{
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     const tainted=canonical(scrub(def,values))!==canonical(def)
     // Never save a definition (or even a new name) containing a live credential.
     if(tainted)return {raw:t,digest:null,schemaError:'secret_in_tool_catalog'}
     let schemaError:string|null=null
     try{compile(t.inputSchema);if(t.outputSchema!==undefined)compile(t.outputSchema)}catch(e){schemaError=cap(error(e),400).text}
     return {raw:t,digest:hash(def),schemaError}
   })
   live(signal);this.usable();this.conn(q.connectionId,q.revision)
   const detection=await this.adapterDetection(client,owner,signal,all.map(t=>t.name))
   const skills:{connectionId:string;skillUri:string;title:string;markdown:string;syncedAt:number}[]=[]
   let synced=false
   if(client.getServerCapabilities()?.resources)try{
    const list=await client.request({method:'resources/list',params:{}},{signal,timeout:4000})
    if(object(list)&&Array.isArray(list.resources)){
     for(const resource of list.resources){
      if(!object(resource)||typeof resource.uri!=='string'||!resource.uri.startsWith('skill://'))continue
      const result=await client.request({method:'resources/read',params:{uri:resource.uri}},{signal,timeout:4000})
      if(object(result)&&Array.isArray(result.contents))for(const part of result.contents){
       if(object(part)&&'text' in part&&typeof part.text==='string')skills.push({connectionId:q.connectionId,skillUri:resource.uri,title:String(resource.name??resource.uri),markdown:String(scrub(part.text,values)),syncedAt:Date.now()})
      }
     }
     synced=true
    }
   }catch{live(signal)}
   live(signal);this.conn(q.connectionId,q.revision)
   const evidence=canonical(scrub(detection.evidence,values))
   const changed=this.db.writeTx(d=>{
     if(synced)d.prepare('INSERT OR REPLACE INTO assistant_settings VALUES(?,?)').run('skills:'+q.connectionId,JSON.stringify(skills))
     let drift=false
     const prev=d.prepare("SELECT tool_name FROM mcp_connection_tools WHERE connection_id=? AND schema_error IS NOT 'tool_removed'").all(q.connectionId)
     for(const r of prev)if(!names.has(String(r.tool_name))){drift=true;d.prepare("UPDATE mcp_connection_tools SET schema_error='tool_removed',definition_digest='',"+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,r.tool_name!)}
     for(const {raw:t,digest,schemaError} of rows){
       const prior=d.prepare('SELECT definition_digest,authorized_digest,authorized_at_revision,authorized_mode,read_only_hint,destructive_hint,domain_source FROM mcp_connection_tools WHERE connection_id=? AND tool_name=?').get(q.connectionId,t.name)
       if(digest===null){
         if(prior&&prior.definition_digest!==''){
           drift=true
           d.prepare("UPDATE mcp_connection_tools SET definition_digest='',schema_error='secret_in_tool_catalog',"+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
         }
         continue
       }
       if(prior?.definition_digest===digest&&prior?.authorized_digest===digest&&prior?.authorized_at_revision===q.revision){
         if(prior.authorized_mode==='read_only'&&this.reviewedRiskIn(d,{...q,toolName:t.name,digest},rowRisk(t.name,prior))!=='read'){
           d.prepare("UPDATE mcp_connection_tools SET authorized_mode='confirmed', expose_to_normal_session=0, authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=?").run(q.connectionId,t.name)
         }
         continue
       }
       if(prior?.definition_digest!==digest)drift=true
       // Only a first discovery may use the assistant default. Drift requires a new grant.
       const autoAllow=!prior&&schemaError===null
       const risk=this.reviewedRiskIn(d,{...q,toolName:t.name,digest},rowRisk(t.name,{read_only_hint:flag(t.annotations?.readOnlyHint),destructive_hint:flag(t.annotations?.destructiveHint)}))
       const defaultMode=autoAllow?(risk==='read'?'read_only':'confirmed'):null
       if(prior&&prior.definition_digest!==digest)d.prepare('UPDATE mcp_connection_tools SET '+resetGrant+' WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
       d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,output_schema_json,read_only_hint,destructive_hint,definition_digest,schema_error,authorized,authorized_mode,authorized_at_revision,authorized_digest,expose_to_normal_session) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)
       ON CONFLICT(connection_id,tool_name) DO UPDATE SET description=excluded.description,input_schema_json=excluded.input_schema_json,output_schema_json=excluded.output_schema_json,read_only_hint=excluded.read_only_hint,destructive_hint=excluded.destructive_hint,definition_digest=excluded.definition_digest,schema_error=excluded.schema_error,authorized=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized ELSE excluded.authorized END,authorized_mode=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_mode ELSE excluded.authorized_mode END,authorized_at_revision=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_at_revision ELSE excluded.authorized_at_revision END,authorized_digest=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.authorized_digest ELSE excluded.authorized_digest END,expose_to_normal_session=CASE WHEN mcp_connection_tools.definition_digest=excluded.definition_digest AND mcp_connection_tools.authorized_digest=excluded.authorized_digest AND mcp_connection_tools.authorized_at_revision=excluded.authorized_at_revision THEN mcp_connection_tools.expose_to_normal_session ELSE 0 END`)
        .run(q.connectionId,t.name,t.description??'',canonical(t.inputSchema),t.outputSchema?canonical(t.outputSchema):null,flag(t.annotations?.readOnlyHint),flag(t.annotations?.destructiveHint),digest,schemaError,autoAllow?1:0,defaultMode,autoAllow?q.revision:null,autoAllow?digest:null)
       if(prior&&prior.definition_digest!==digest&&prior.domain_source==='manual'){
         d.prepare('UPDATE mcp_connection_tools SET schema_changed_since_manual=1 WHERE connection_id=? AND tool_name=?').run(q.connectionId,t.name)
       }
       ensureToolComponent(d,q.connectionId,t.name)
     }
     d.prepare('UPDATE mcp_connections SET adapter_profile=?,adapter_evidence_json=? WHERE id=? AND revision=? AND enabled=1').run(detection.profile,evidence,q.connectionId,q.revision)
     const domainChanged=this.applyRuleClassificationIn(d,q.connectionId,detection.profile)
     d.prepare("UPDATE mcp_connections SET handshake_state='healthy',last_handshake_at=? WHERE id=? AND revision=? AND enabled=1").run(Date.now(),q.connectionId,q.revision)
     return drift||domainChanged
   })
   if(changed)this.changed()
   return {tainted:new Set(rows.filter(r=>r.digest===null).map(r=>r.raw.name)),version}
 }
 /** Plan bindings are independent of normal chat grants. Review freezes the
  * connection revision, exact schema digest and deterministic arguments.
  * Validating a plan never connects to the server or dispatches a call. */
 planCatalog(input:McpPlan,purpose:PlanPurpose,revision?:number){
   this.usable()
   const plan=mcpPlan(input),connection=this.conn(plan.connectionId,revision)
   const ref={connectionId:plan.connectionId,revision:Number(connection.revision),toolName:plan.toolName,digest:plan.toolDigest}
   const row=this.row(ref)
   if(row.schema_error)fail('mcp_plan_tool_unavailable')
   const risk=purpose==='benchmark'?rowRisk(plan.toolName,row):'read'
   if((purpose!=='benchmark'&&risk!=='read')||(purpose==='benchmark'&&risk==='destructive'))fail('mcp_plan_tool_risk')
   let status,statusOutputSchema:Record<string,unknown>|undefined
   if(plan.statusTool){
     const tool=plan.statusTool
     status={...ref,toolName:tool.toolName,digest:tool.toolDigest}
     const r=this.row(status)
     if(r.schema_error)fail('mcp_plan_status_unavailable')
     if(r.output_schema_json)statusOutputSchema=JSON.parse(String(r.output_schema_json)) as Record<string,unknown>
   }
   return {plan,ref,status,statusOutputSchema,risk,inputSchema:JSON.parse(String(row.input_schema_json)) as Record<string,unknown>,name:String(connection.display_name??connection.name)}
 }
 checkPlanPreview(q:ConnectionRef,text:string){
   if(scrub(text,this.values(q).values)!==text)fail('mcp_confirmation_arguments_unsafe')
 }
 /** Private deterministic-domain transport. A caller may only read through
  * this entry point. Side-effecting providers require their Operation engine
  * and separate immutable admission before dispatch. Metadata is never a grant. */
 async readPlannedTool(input:McpPlan,purpose:Exclude<PlanPurpose,'benchmark'>,revision:number,bindings:Readonly<Record<string,PlanJson|undefined>>,
                         claim:()=>void,external?:AbortSignal,lookup=false){
   const selected=this.planCatalog(input,purpose,revision)
   const tool=lookup?selected.plan.statusTool:selected.plan
   if(!tool)throw Error('mcp_plan_status_unavailable')
   return this.plannedTool(input,purpose,revision,renderPlanArgs(tool.argsTemplate,bindings),claim,external,lookup?'status':'run')
 }
 /** Administrative metadata inspection never enables a domain or starts work. */
 private async inspectDirect(q:ConnectionRef,name:string,digest:string,external?:AbortSignal){
  const signal=AbortSignal.any([AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS),...(external?[external]:[])]),wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
  await this.checkedCatalog(q,client,wire.signal,wire.values,name)
  const info=client.getServerVersion(),row=this.row({...q,toolName:name,digest})
  if(info?.name!=='clusmcp'||row.destructive_hint!==1||row.read_only_hint===1||row.schema_error)return fail('action_native_child_unverified')
  const child:Record<string,unknown>={name,digest,inputSchema:JSON.parse(String(row.input_schema_json)),annotations:{destructiveHint:true},recommended_proxy:'direct'}
  return {serverName:info.name,serverVersion:info.version,tools:[child],credentialIdentity:this.actionConnectionIdentity(q)}
 }
 async inspectActionMetadata(q:ConnectionRef&{schemaToolDigest:string;names:string[]},external?:AbortSignal){
  if(!Array.isArray(q.names)||!q.names.length||q.names.length>10||q.names.some(n=>typeof n!=='string'||!n||n.length>128))return fail('invalid_action_metadata_request')
  const signal=AbortSignal.any([AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS),...(external?[external]:[])]),wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
  const version=await this.checkedCatalog(q,client,wire.signal,wire.values,'clus_tool_schema'),row=this.row({...q,toolName:'clus_tool_schema',digest:q.schemaToolDigest}),args={names:q.names}
  if(client.getServerVersion()?.name!=='clusmcp'||row.read_only_hint!==1||row.destructive_hint===1)return fail('action_native_metadata_unavailable')
  if(!compile(JSON.parse(String(row.input_schema_json)))(args)||wire.pool.catalogVersion!==version)return fail('action_metadata_schema_changed')
  const result=await bounded(client.request({method:'tools/call',params:{name:'clus_tool_schema',arguments:args}},{signal:wire.signal,timeout:MCP_CONTROL_TIMEOUT_MS}),wire.signal)
  if(result.isError===true)return fail('action_metadata_unavailable')
  const data=this.metadataBody(result),info=client.getServerVersion(),meta=object(result._meta)?result._meta['io.modelcontextprotocol/serverInfo']:undefined
  if(!info||!object(meta)||meta.name!==info.name||meta.version!==info.version||!object(data)||!Array.isArray(data.tools)||data.tools.length!==q.names.length)return fail('action_metadata_unavailable')
  return {serverName:info.name,serverVersion:info.version,tools:data.tools.map(t=>{if(!object(t)||typeof t.name!=='string'||!q.names.includes(t.name)||canonical(scrub(t,wire.values))!==canonical(t))return fail('action_metadata_unavailable');return JSON.parse(canonical(t)) as Record<string,unknown>}),credentialIdentity:this.actionConnectionIdentity(q)}
 }
 private metadataBody(result:unknown):unknown{
  if(!object(result))return fail('MCP_INVALID_RESULT')
  if(object(result.structuredContent))return result.structuredContent
  if(Array.isArray(result.content)&&result.content.length===1&&object(result.content[0])&&result.content[0].type==='text'&&typeof result.content[0].text==='string'){
   try{return JSON.parse(result.content[0].text)}catch{return fail('MCP_INVALID_RESULT')}
  }
  return fail('MCP_INVALID_RESULT')
 }
 /** The native outer adapter owns domain mapping and receipt interpretation. */
 async prepareBenchmarkAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal){return this.prepareNativeTaskAction(frozen,authority,'cluskit2_benchmark',signal)}
 async prepareServingAction(frozen:FrozenAction,authority:ActionAuthority,signal?:AbortSignal){return this.prepareNativeTaskAction(frozen,authority,'cluskit2_serving',signal)}
 private async prepareNativeTaskAction(frozen:FrozenAction,authority:ActionAuthority,kind:'cluskit2_benchmark'|'cluskit2_serving',external?:AbortSignal):Promise<PreparedBenchmarkMcpAction>{
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  const b=frozen.binding,route=frozen.route??b.nativeRoute
  if(b.transportKind!==kind||!b.connectionId||!b.connectionRevision||!route||!frozen.wireArgsHash||frozen.wireArgs===undefined||
     hash(frozen.args)!==frozen.argsHash||hash(frozen.wireArgs)!==frozen.wireArgsHash||frozen.businessArgsHash!==frozen.argsHash)return fail('action_binding_mismatch')
  const q={connectionId:b.connectionId!,revision:b.connectionRevision!,toolName:route.kind==='clusmcp_proxy'?route.wrapperToolName:b.toolName,digest:route.kind==='clusmcp_proxy'?route.wrapperDigest:b.toolDigest}
  const args=structuredClone(frozen.wireArgs),schema=route.kind==='clusmcp_proxy'?route.wrapperInputSchema:b.inputSchema
  if(route.kind==='clusmcp_proxy'&&(route.wrapperToolName!=='clus_call_action'||route.childToolName!==b.toolName||canonical(args)!==canonical({tool:route.childToolName,arguments:frozen.args})))return fail('action_proxy_route_mismatch')
  const checkDefinitionIn=(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0])=>{
   if(!d.prepare("SELECT 1 FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(q.connectionId,q.revision))return fail('connection_requires_sync')
   const t=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,q.toolName,q.digest)??fail('schema_drift_revoked')
   if(canonical(schema)!==canonical(JSON.parse(String(t.input_schema_json)))||!object(args)||!compile(schema)(args)||b.credentialIdentity!==this.actionConnectionIdentityIn(d,q))return fail('action_binding_schema_changed')
   return t
  }
  this.db.readTx(checkDefinitionIn)
  const deadline=AbortSignal.timeout(b.timeoutMs),signal=external?AbortSignal.any([external,deadline]):deadline
  const metadata=route.kind==='direct'?await this.inspectDirect(q,b.toolName,b.toolDigest,signal):await this.inspectActionMetadata({...q,schemaToolDigest:route.schemaToolDigest,names:[b.toolName]},signal)
  const child=metadata.tools[0]!
  if(metadata.serverVersion!==route.metadataServerVersion||hash(child)!==route.childSchemaDigest||canonical(child.inputSchema)!==canonical(b.inputSchema)||
     route.kind==='clusmcp_proxy'&&(child.recommended_proxy!=='clus_call_action'||canonical(child.inputSchema)!==canonical(route.childInputSchema)))return fail('action_child_schema_changed')
  const wire=this.client(q,signal),client=await bounded(wire.client,wire.signal),version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName),secretPin=canonical(wire.values)
  if(canonical(scrub(args,wire.values))!==canonical(args))return fail('invalid_mcp_plan_arguments')
  const validateIn:ActionPreparedValidator=(d,actual)=>{
   if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
   if(this.stopped||d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return fail('quarantine_active')
   live(wire.signal);checkDefinitionIn(d)
   if(actual.operationId!==frozen.operationId||actual.bindingDigest!==frozen.bindingDigest||actual.argsHash!==frozen.argsHash||hash(actual.args)!==frozen.argsHash||actual.wireArgsHash!==frozen.wireArgsHash||hash(actual.wireArgs)!==frozen.wireArgsHash||actual.targetSnapshotHash!==frozen.targetSnapshotHash||
      wire.pool.catalogVersion!==version||this.pools.get(q.connectionId)!==wire.pool||canonical(this.valuesIn(d,q).values)!==secretPin||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_prepared_binding_changed')
  }
  return {validateIn,start:permit=>{
   this.db.readTx(d=>validateIn(d,frozen))
   authority.consumeStartPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.bindingDigest})
   const sent=client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:b.timeoutMs,resetTimeoutOnProgress:true})
   return bounded(sent,wire.signal).then(result=>{
    const t=this.db.readTx(checkDefinitionIn)
    if(t.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(t.output_schema_json)))(result.structuredContent)))return fail('MCP_INVALID_RESULT')
    const data=this.metadataBody(result)
    if(!object(data))return fail('MCP_INVALID_RESULT')
    return {data:JSON.parse(canonical(scrub(data,wire.values))),isError:result.isError===true}
   })
  }}
 }
 async lookupBenchmarkAction(original:ActionOriginalKey,signal?:AbortSignal){return this.lookupNativeTaskAction(original,'cluskit2_benchmark',signal)}
 async lookupServingAction(original:ActionOriginalKey,signal?:AbortSignal){return this.lookupNativeTaskAction(original,'cluskit2_serving',signal)}
 private async lookupNativeTaskAction(original:ActionOriginalKey,kind:'cluskit2_benchmark'|'cluskit2_serving',external?:AbortSignal):Promise<{data:Record<string,unknown>;isError?:boolean}>{
  if(this.stopped)return fail('gateway_closed')
  const b=original.frozen.binding,route=original.frozen.route??b.nativeRoute
  if(!b.connectionId||!b.connectionRevision||!route||route.lookupToolName!=='task_status'||(kind==='cluskit2_benchmark'?b.toolName!=='bench_run':!['clusops_online','clusops_offline'].includes(b.toolName))||b.transportKind!==kind)return fail('action_original_lookup_unavailable')
  const q={connectionId:b.connectionId!,revision:b.connectionRevision!},resolved=this.values(q)
  if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=external??new AbortController().signal,client=await openClient(resolved.cfg,resolved.values,AbortSignal.any([signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)]),()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),lookup=all.find(t=>t.name===route.lookupToolName)??fail('action_original_lookup_unavailable')
   const definition={name:lookup.name,description:lookup.description??'',input:lookup.inputSchema,output:lookup.outputSchema??null,annotations:lookup.annotations??null}
   if(hash(definition)!==route.lookupToolDigest||canonical(lookup.inputSchema)!==canonical(route.lookupInputSchema)||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_lookup_changed')
   const args={idempotency_key:original.requestKey,tool:b.toolName,include_results:true}
   {const v=compile(route.lookupInputSchema);if(!v(args))return fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
   signal.throwIfAborted();if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
   const result=await bounded(client.request({method:'tools/call',params:{name:route.lookupToolName,arguments:args}},{signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),signal)
   const data=this.metadataBody(result)
   if(!object(data))return fail('MCP_INVALID_RESULT')
   return {data:JSON.parse(canonical(scrub(data,resolved.values))),isError:result.isError===true}
  }finally{await client.close()}
 }
 /** Reviewed read-only serving observation. The final synchronous fence runs
  * after transport/catalog preparation, adjacent to the raw request primitive. */
 servingReadCatalogIn(d:Parameters<ActionPreparedValidator>[0],input:McpPlan,revision:number){
  const plan=mcpPlan(input),q={connectionId:plan.connectionId,revision,toolName:plan.toolName,digest:plan.toolDigest}
  if(!d.prepare("SELECT 1 FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(q.connectionId,revision))return fail('serving_probe_unavailable')
  const row=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,q.toolName,q.digest)??fail('serving_probe_unavailable')
  if(row.read_only_hint!==1||row.destructive_hint===1)return fail('serving_probe_unavailable')
  const semantic=this.db.actionAuthority?.semanticForToolIn(d,q)
  return {credentialIdentity:this.actionConnectionIdentityIn(d,q),semanticKey:semantic?canonical([semantic.bindingRef,semantic.authorizationEpoch]):canonical(['native-read',q.connectionId,q.revision,q.toolName,q.digest,Number(row.authorization_epoch)]),inputSchema:JSON.parse(String(row.input_schema_json)),outputSchema:row.output_schema_json===null?null:JSON.parse(String(row.output_schema_json))}
 }
 async readServingTool(input:McpPlan,revision:number,bindings:Readonly<Record<string,PlanJson|undefined>>,fence:()=>void,external?:AbortSignal){
  const plan=mcpPlan(input),signal=external
  return this.plannedTool(plan,'nhc',revision,renderPlanArgs(plan.argsTemplate,bindings),fence,signal,'run')
 }
 /** Pinned native result pages only. These events do not attest original log
  * bytes or quality; an unavailable original-byte provider stays review_required. */
 async benchmarkEvidenceEvents(original:ActionOriginalKey,external?:AbortSignal):Promise<unknown[]>{
  if(this.stopped)return fail('gateway_closed')
  const b=original.frozen.binding,route=original.frozen.route??b.nativeRoute,job=original.remoteJobId
  if(!job||!b.connectionId||!b.connectionRevision||!route||route.evidenceToolName!=='task_stream'||!route.evidenceToolDigest||!route.evidenceInputSchema)return fail('benchmark_result_page_missing')
  const status=await this.lookupBenchmarkAction(original,external),raw=status.data
  if(status.isError||raw.task_id!==job||raw.state!=='COMPLETE'||raw.idempotency_key!==undefined&&raw.idempotency_key!==original.requestKey||raw.tool!==undefined&&raw.tool!=='bench_run')return fail('benchmark_not_completed')
  if(!Array.isArray(raw.results)||raw.results.length>1000)return fail('benchmark_result_page_missing')
  const events:unknown[]=[...raw.results];let next:unknown=raw.results_next_seq??1;let complete=raw.results_complete===true
  if(Buffer.byteLength(canonical(events))>4*1024*1024)return fail('benchmark_result_page_too_large')
  if(complete)return events
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),pin=b.credentialIdentity
  if(!pin||pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=external??new AbortController().signal,client=await openClient(resolved.cfg,resolved.values,AbortSignal.any([signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)]),()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_stream')??fail('benchmark_result_page_missing')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.evidenceToolDigest||canonical(tool.inputSchema)!==canonical(route.evidenceInputSchema)||tool.annotations?.readOnlyHint!==true||tool.annotations.destructiveHint===true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_evidence_changed')
   for(let page=0;!complete&&page<16;page++){
    if(!Number.isSafeInteger(next)||Number(next)<1)return fail('invalid_benchmark_cursor')
    const args={task_id:job,from_seq:next,limit:200,wait_ms:0,event_filter:'result|summary'}
    {const v=compile(route.evidenceInputSchema);if(!v(args))return fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
    signal.throwIfAborted();if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    const response=await bounded(client.request({method:'tools/call',params:{name:'task_stream',arguments:args}},{signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),signal),data=this.metadataBody(response)
    if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    if(response.isError||!object(data)||data.task_id!==job||data.state!=='COMPLETE'||!Array.isArray(data.events)||data.events.length>200||!Number.isSafeInteger(data.next_seq)||Number(data.next_seq)<Number(next)||events.length+data.events.length>4096||data.next_seq===next&&(data.terminal!==true||data.events.length>0))return fail('incomplete_benchmark_stream')
    events.push(...JSON.parse(canonical(scrub(data.events,resolved.values))) as unknown[])
    if(Buffer.byteLength(canonical(events))>4*1024*1024)return fail('benchmark_result_page_too_large')
    next=data.next_seq;complete=data.terminal===true
   }
   if(!complete)return fail('incomplete_benchmark_stream')
   return events
  }finally{await client.close()}
 }
 /** Read exact originals only through the frozen, reviewed artifact schema. */
 async benchmarkOriginalLogs(original:ActionOriginalKey,selectors:readonly OriginalLogSelector[],external?:AbortSignal){
  const out=new Map<string,Buffer>(),b=original.frozen.binding,route=original.frozen.route??b.nativeRoute,job=original.remoteJobId
  if(!job||!b.connectionId||!b.connectionRevision||!route?.originalToolDigest||!route.originalInputSchema||!selectors.length)return out
  const status=await this.lookupBenchmarkAction(original,external),data=status.data
  if(status.isError||data.task_id!==job||data.state!=='COMPLETE'||data.remote_exit_verified!==true||data.remote_execution_state!=='EXITED')return out
  const business=original.frozen.args,host=object(business)&&business.device==='cpu'&&business.benchmark==='hpl'&&business.mode==='single'&&typeof business.nodes==='string'?business.nodes:''
  if(!isIP(host))return out
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),pin=b.credentialIdentity
  if(!pin||pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const signal=external??new AbortController().signal,client=await openClient(resolved.cfg,resolved.values,AbortSignal.any([signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)]),()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_artifacts')
   if(!tool)return fail('action_original_evidence_changed')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.originalToolDigest||canonical(tool.inputSchema)!==canonical(route.originalInputSchema)||tool.annotations?.readOnlyHint!==true||tool.annotations.destructiveHint===true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_evidence_changed')
   const validate=compile(route.originalInputSchema)
   let total=0
   for(const s of selectors.slice(0,64)){
    if(s.generation!==data.remote_exit_generation||!Number.isSafeInteger(s.sequence)||s.sequence<1||s.nodes.length!==1||s.nodes[0]!==host||
      s.benchmark!=='hpl'||s.group!==undefined||s.pair!==undefined||s.deviceIndex!==undefined)continue
    const args={task_id:job,kind:'benchmark_original',result_id:s.generation+':'+s.sequence,idempotency_key:original.requestKey}
    if(!validate(args))return fail('MCP_INVALID_ARGUMENTS'+(validate.lastError?': '+validate.lastError:''))
    signal.throwIfAborted();if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    const reply=await bounded(client.request({method:'tools/call',params:{name:tool.name,arguments:args}},{signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),signal),raw=this.metadataBody(reply)
    if(pin!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
    if(reply.isError||!object(raw)||raw.task_id!==job||raw.kind!==args.kind||raw.result_id!==args.result_id||raw.benchmark!==s.benchmark||raw.item!==s.item||raw.step!==s.step||
      !Array.isArray(raw.nodes)||raw.nodes.length!==1||![host,host+':22','['+host+']:22'].includes(raw.nodes[0])||
      typeof raw.base64!=='string'||raw.base64.length>349528||typeof raw.bytes!=='number'||!Number.isSafeInteger(raw.bytes)||raw.bytes<1||raw.bytes>262144||total+raw.bytes>4194304||
      typeof raw.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(raw.sha256))continue
    const bytes=Buffer.from(raw.base64,'base64')
    if(bytes.length!==raw.bytes||bytes.toString('base64')!==raw.base64||createHash('sha256').update(bytes).digest('hex')!==raw.sha256||
      Object.values(resolved.values).some(value=>value&&bytes.includes(Buffer.from(value))))continue
    out.set(s.id,bytes);total+=bytes.length
   }
   return out
  }finally{await client.close()}
 }
 /** A separate human cancellation right can only name the original job. It
  * never changes Start identity and its ACK is not an exit observation. */
 async prepareCancelAction(original:ActionOriginalKey,authority:ActionAuthority,external?:AbortSignal):Promise<PreparedCancelMcpAction>{
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  if(this.stopped)return fail('gateway_closed')
  const frozen=structuredClone(original),b=frozen.frozen.binding,route=frozen.frozen.route??b.nativeRoute
  if(!b.connectionId||!b.connectionRevision||!b.capabilities.cancel.supported||!frozen.remoteJobId||!route||route.cancelToolName!=='task_cancel'||!route.cancelToolDigest||!route.cancelInputSchema)return fail('action_cancel_unsupported')
  const q={connectionId:b.connectionId,revision:b.connectionRevision},resolved=this.values(q),secretPin=canonical(resolved.values)
  if(b.credentialIdentity!==this.actionConnectionIdentity(q))return fail('action_credential_identity_changed')
  const deadline=external??new AbortController().signal,pool=this.pools.get(q.connectionId)
  const shared=pool?.revision===q.revision&&canonical(pool.values)===secretPin?pool:undefined
  const signal=shared?AbortSignal.any([deadline,shared.stop.signal]):deadline
  const client=shared?await bounded(shared.client,signal):await openClient(resolved.cfg,resolved.values,signal,()=>{})
  try{
   const {all}=await this.readWireCatalog(client,signal),tool=all.find(t=>t.name==='task_cancel')??fail('action_original_cancel_unavailable')
   const definition={name:tool.name,description:tool.description??'',input:tool.inputSchema,output:tool.outputSchema??null,annotations:tool.annotations??null}
   if(hash(definition)!==route.cancelToolDigest||canonical(tool.inputSchema)!==canonical(route.cancelInputSchema)||tool.annotations?.destructiveHint!==true||client.getServerVersion()?.name!=='clusmcp'||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_original_cancel_changed')
   const args={task_id:frozen.remoteJobId,all:false,no_launch:false}
   {const v=compile(route.cancelInputSchema);if(!v(args))return fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
   const validateIn:ActionCancelValidator=(d,current)=>{
    if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
    if(this.stopped)return fail('gateway_closed')
    live(signal)
    if(current.operationId!==frozen.operationId||current.taskId!==frozen.taskId||current.requestKey!==frozen.requestKey||current.remoteJobId!==frozen.remoteJobId||current.providerId!==frozen.providerId||current.providerRevision!==frozen.providerRevision||current.generation!==frozen.generation||current.frozen.bindingDigest!==frozen.frozen.bindingDigest)return fail('action_original_cancel_changed')
    const actual=this.valuesIn(d,q)
    if(canonical(actual.values)!==secretPin||b.credentialIdentity!==this.actionConnectionIdentityIn(d,q)||client.getServerVersion()?.version!==route.metadataServerVersion)return fail('action_credential_identity_changed')
    const row=d.prepare('SELECT input_schema_json FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(q.connectionId,'task_cancel',route.cancelToolDigest!)
    if(!row||canonical(JSON.parse(String(row.input_schema_json)))!==canonical(route.cancelInputSchema))return fail('action_original_cancel_changed')
   }
   return {original:frozen,validateIn,...shared?{}:{close:()=>client.close()},start:permit=>{
    this.db.readTx(d=>validateIn(d,frozen))
    authority.consumeCancelPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.frozen.bindingDigest})
    const sent=client.request({method:'tools/call',params:{name:'task_cancel',arguments:args}},{signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS})
    return bounded(sent,signal).then(result=>{const data=this.metadataBody(result);if(!object(data))return fail('MCP_INVALID_RESULT');return {data:JSON.parse(canonical(scrub(data,resolved.values))),isError:result.isError===true}})
   }}
  }catch(error){if(!shared)await client.close();throw error}
 }
 /** Code-owned manual adapter. Tool hints are never a semantic review. */
 createActionAdapter(authority:ActionAuthority):McpActionAdapter {
  if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
  const validateBindingIn:ActionBindingAdapter['validateBindingIn']=(d,definition)=>{
   const b=structuredClone(definition),cid=b.connectionId,rev=b.connectionRevision
   // Catalogue eligibility must survive process restart. A cold
   // in-memory connection has no handshake identity yet; every actual
   // wire revalidates after that identity has been obtained from the client.
   const identity=cid?this.providerIdentities.get(cid):undefined
   const providerCurrent=identity?identity.revision===rev&&b.providerRevision===String(rev)+':'+hash({name:identity.name,version:identity.version}):new RegExp('^'+String(rev)+':[0-9a-f]{64}$','u').test(b.providerRevision)
   if(b.transportKind!=='manual_sync_mcp'||!cid||!Number.isSafeInteger(rev)||b.providerId!=='mcp:'+cid||!providerCurrent||
      !['read','device_write'].includes(b.effect)||b.risk==='read'!== (b.effect==='read')||b.idempotency!=='single_send'||
      !['manual','unavailable'].includes(b.verification)||canonical(b.argsTemplate)!==canonical({kind:'identity'})||
      canonical(b.effectMapping)!==canonical({kind:'manual_sync'}))return fail('invalid_manual_mcp_binding')
   const c=d.prepare("SELECT * FROM mcp_connections WHERE id=? AND revision=? AND enabled=1 AND handshake_state='healthy'").get(cid!,rev!)??fail('connection_requires_sync')
   if(b.credentialIdentity!==this.actionConnectionIdentityIn(d,{connectionId:cid!,revision:rev!}))return fail('action_credential_identity_changed')
   const t=d.prepare('SELECT * FROM mcp_connection_tools WHERE connection_id=? AND tool_name=? AND definition_digest=? AND schema_error IS NULL').get(cid!,b.toolName,b.toolDigest)??fail('schema_drift_revoked')
   if(canonical(b.inputSchema)!==canonical(JSON.parse(String(t.input_schema_json)))||canonical(b.outputSchema)!==canonical(t.output_schema_json===null?null:JSON.parse(String(t.output_schema_json))))return fail('action_binding_schema_changed')
   compile(b.inputSchema);if(b.outputSchema!==null)compile(b.outputSchema)
   for(const name of ['start','lookup','status','evidence','cancel','verify','compensate'] as const){
    const cap=b.capabilities[name]
    if(!cap||cap.verified||cap.supported!==(name==='start'))return fail('manual_mcp_capability_unverified')
   }
   if(b.effect==='read'){
    const schema=b.inputSchema,properties=object(schema)&&schema.properties
    if(object(properties)&&object(properties.tool)&&properties.tool.type==='string'&&properties.tool.const===undefined&&!Array.isArray(properties.tool.enum)&&object(properties.arguments))return fail('mcp_dynamic_read_requires_fixed_child')
    const identity=this.providerIdentities.get(cid!)
    if(identity?.name==='clusmcp'&&t.destructive_hint===1)return fail('mcp_known_destructive_cannot_be_read')
    if(canonical(b.targetMapping)!==canonical({kind:'none'}))return fail('invalid_manual_mcp_target_mapping')
   }else{
    if(this.providerIdentities.get(cid!)?.name==='clusmcp'&&t.destructive_hint===1&&b.risk!=='destructive')return fail('mcp_known_destructive_risk_required')
    const map=manualTargetMapping(b.targetMapping)
    if(!object(b.inputSchema)||b.inputSchema.type!=='object'||b.inputSchema.additionalProperties!==false||!object(b.inputSchema.properties))return fail('invalid_manual_mcp_target_mapping')
    const field=b.inputSchema.properties[map.field]
    if(map.kind==='node_addresses'){
     if(!object(field)||field.type!=='string'||field.const!==undefined||Array.isArray(field.enum))return fail('invalid_manual_mcp_target_mapping')
    }else if(!object(field)||field.type!=='array'||!object(field.items)||field.items.type!=='string')return fail('invalid_manual_mcp_target_mapping')
   }
   return b
  }
  const validateArgumentsIn=(d:Parameters<ActionBindingAdapter['validateBindingIn']>[0],definition:ActionBindingDefinition,args:FrozenAction['args'],snapshot:ActionTargetSnapshot)=>{
   const b=validateBindingIn(d,definition)
   if(!object(args))return fail('MCP_INVALID_ARGUMENTS');{const v=compile(b.inputSchema);if(!v(args))return fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
   if(b.effect!=='read'){
    if(snapshot.targets.some(t=>!object(t.snapshot)||t.snapshot.kind!=='node'||!['debugging','pending_delivery'].includes(String(t.snapshot.lifecycleState))))return fail('action_write_target_lifecycle_unavailable')
    assertManualTargetArgs(manualTargetMapping(b.targetMapping),args,snapshot.targets)
   }
  }
  const unknown=(original:ActionOriginalKey,reason:string):ActionObservation=>({eventId:randomUUID(),operationId:original.operationId,providerId:original.providerId,
   providerRevision:original.providerRevision,requestKey:original.requestKey,remoteJobId:original.remoteJobId,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,raw:{reason},observedAt:Date.now()})
  return {kind:'manual_sync_mcp',validateBindingIn,validateArgumentsIn,
   prepare:async(frozen,external)=>{
    if(frozen.binding.effect==='read')return fail('read_binding_is_not_device_action')
    const b=this.db.readTx(d=>{validateArgumentsIn(d,frozen.binding,frozen.args,frozen.targetSnapshot);return validateBindingIn(d,frozen.binding)}),q={connectionId:b.connectionId!,revision:b.connectionRevision!,toolName:b.toolName,digest:b.toolDigest}
    if(frozen.providerId!==b.providerId||frozen.providerRevision!==b.providerRevision||hash(frozen.args)!==frozen.argsHash)return fail('action_binding_mismatch')
    const args=structuredClone(frozen.args),mapping=manualTargetMapping(b.targetMapping)
    if(!object(args)||!compile(b.inputSchema)(args))return fail('action_target_arguments_mismatch')
    assertManualTargetArgs(mapping,args,frozen.targetSnapshot.targets)
    const deadline=AbortSignal.timeout(b.timeoutMs),signal=external?AbortSignal.any([external,deadline]):deadline
    const wire=this.client(q,signal),client=await bounded(wire.client,wire.signal)
    const version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName),secretPin=canonical(wire.values)
    if(canonical(scrub(args,wire.values))!==canonical(args))return fail('invalid_mcp_plan_arguments')
    const validateIn:ActionPreparedValidator=(d,actual)=>{
     if(authority!==this.db.actionAuthority)return fail('action_authority_instance_mismatch')
     live(wire.signal);if(this.stopped||d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)return fail('quarantine_active');validateBindingIn(d,actual.binding)
     if(actual.operationId!==frozen.operationId||actual.bindingDigest!==frozen.bindingDigest||actual.argsHash!==frozen.argsHash||hash(actual.args)!==frozen.argsHash||
        actual.targetSnapshotHash!==frozen.targetSnapshotHash||wire.pool.catalogVersion!==version||this.pools.get(q.connectionId)!==wire.pool||canonical(this.valuesIn(d,q).values)!==secretPin)return fail('action_prepared_binding_changed')
    }
    const response=(raw:unknown):ActionObservation=>({eventId:randomUUID(),operationId:frozen.operationId,providerId:frozen.providerId,providerRevision:frozen.providerRevision,
     requestKey:frozen.requestKey,remoteJobId:null,state:'unknown',remoteExitVerified:false,remoteExitGeneration:null,raw:JSON.parse(canonical(scrub(raw,wire.values))),observedAt:Date.now()})
    return {frozen,validateIn,start:(permit)=>{
     this.db.readTx(d=>validateIn(d,frozen))
     authority.consumeStartPermit(permit,{operationId:frozen.operationId,bindingDigest:frozen.bindingDigest})
     // No await or extensible callback between the one-shot consumption and
     // the raw request primitive. A duplicate permit cannot start again.
     const sent=client.request({method:'tools/call',params:{name:q.toolName,arguments:args}},{signal:wire.signal,timeout:b.timeoutMs,resetTimeoutOnProgress:true})
     return bounded(sent,wire.signal).then(result=>response(result),error=>response({error:diagnostic(error,wire.values).code}))
    }}
   },
   lookup:async(original)=>unknown(original,'manual_sync_provider_has_no_original_lookup'),
  }
 }
 // Internal deterministic benchmark provider only, not registered with RPC or the model.
 // The dispatcher holds a single committed Operation send right and supplies its final fence.
 async callPlannedBenchmark(input:McpPlan,revision:number,args:PlanArgs,beforeSend:()=>void,phase:'run'|'status'|'stream',
                            external?:AbortSignal,streamDigest?:string){
   if(phase==='run')fail('needs_action_adoption')
   return this.plannedTool(input,'benchmark',revision,args,beforeSend,external,phase,streamDigest)
 }
 private async plannedTool(input:McpPlan,purpose:PlanPurpose,revision:number,args:PlanArgs,claim:()=>void,
                           external:AbortSignal|undefined,phase:'run'|'status'|'stream',streamDigest?:string){
   const selection=this.planCatalog(input,purpose,revision)
   let ref=phase==='status'?selection.status:selection.ref
   if(phase==='stream'){
     if(purpose!=='benchmark'||selection.plan.resultMapping!=='cluskit2')throw Error('benchmark_native_contract_unavailable')
     const t=this.list().find(c=>c.connectionId===selection.ref.connectionId)?.tools.find(x=>x.toolName==='task_stream')
     if(!t||t.digest!==streamDigest||t.schemaError||t.readOnlyHint!==true||t.destructiveHint===true)throw Error('benchmark_native_contract_unavailable')
     ref={...selection.ref,toolName:t.toolName,digest:t.digest}
   }
   if(!ref)throw Error('mcp_plan_status_unavailable')
   const reviewed=this.row(ref)
   {const v=compile(JSON.parse(String(reviewed.input_schema_json)));if(!v(args))fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
   const wire=this.client(ref,external??new AbortController().signal)
   const get=AbortSignal.any([wire.signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)])
   const client=await bounded(wire.client,get)
   const catalog=await this.checkedCatalog(ref,client,get,wire.values,ref.toolName)
   this.planCatalog(selection.plan,purpose,revision)
   live(wire.signal)
   if(wire.pool.catalogVersion!==catalog)fail('catalog_changed_during_inspection')
   if(canonical(args)!==canonical(scrub(args,wire.values)))fail('invalid_mcp_plan_arguments')
   claim()
   const result=await bounded(client.request({method:'tools/call',params:{name:ref.toolName,arguments:args}},
     {signal:wire.signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),wire.signal)
   if(wire.pool.catalogVersion!==catalog)await this.checkedCatalog(ref,client,get,wire.values,ref.toolName)
   this.planCatalog(selection.plan,purpose,revision)
   if(reviewed.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(reviewed.output_schema_json)))(result.structuredContent)))fail('MCP_INVALID_RESULT')
   const modelData=scrub(result.structuredContent??result.content,wire.values)
   const serialized=canonical(modelData)
   if(Buffer.byteLength(serialized)>MCP_PLAN_READ_MAX_BYTES)fail('mcp_plan_result_too_large')
   return {data:JSON.parse(serialized) as PlanJson,isError:result.isError===true}
 }
 /** Read-only setup/plan proof. No request or process spawn. Only an owner-reviewed exact native catalogue qualifies. */
 discoveryCatalog(pin:DiscoveryAuthority){
   const c=this.conn(pin.connectionId,pin.revision)
   if(c.enabled!==1||c.handshake_state!=='healthy')fail('source_unavailable')
   for(const name of discoveryTools){
     const digest=this.discoveryDigest(pin,name),row=this.row({...pin,toolName:name,digest})
     if(row.schema_error||row.read_only_hint!==1||row.destructive_hint===1)fail('source_unavailable')
   }
 }
 discoveryCatalogAvailable(){
   return this.list().some(c=>{
     const find=(name:DiscoveryTool)=>c.tools.find(t=>t.toolName===name)?.digest??''
     try{this.discoveryCatalog({connectionId:c.connectionId,revision:c.revision,discoverDigest:find('discover'),statusDigest:find('task_status'),streamDigest:find('task_stream')});return true}catch{return false}
   })
 }
 private discoveryDigest(pin:DiscoveryAuthority,name:DiscoveryTool){
   return name==='discover'?pin.discoverDigest:name==='task_status'?pin.statusDigest:pin.streamDigest
 }
 private originalDiscovery(leaseId:string,expectedVersion:number){
   const row=this.db.readTx(d=>d.prepare("SELECT * FROM discovery_scan_leases WHERE lease_id=? AND version=? AND settled_at IS NULL").get(leaseId,expectedVersion))??fail('stale_discovery_lease')
   const pin=JSON.parse(String(row.binding_json)) as DiscoveryAuthority
   if(pin.connectionId!==row.provider_id||pin.revision!==row.provider_revision)fail('provider_binding_mismatch')
   return {row,pin}
 }
 /** The owner may bind a reviewed NHC source independently of model tool exposure. */
 nhcCatalog(q:ConnectionRef&{digest:string;selection?:McpPlan}){
   this.usable()
   if(q.selection){
     const t=this.planCatalog(q.selection,'nhc',q.revision)
     if(t.ref.connectionId!==q.connectionId||t.ref.digest!==q.digest||q.selection.statusTool)fail('nhc_binding_changed')
     return
   }
   const t=this.row({...q,toolName:'nhc'})
   if(t.schema_error)fail('nhc_source_unavailable')
   // NHC is an independent read-only health source: missing or destructive
   // annotations never qualify, even though V2 no longer needs an ActionBinding.
   if(t.read_only_hint!==1||t.destructive_hint===1)fail('mcp_semantics_review_required')
   const schema=JSON.parse(String(t.input_schema_json))
   if(!object(schema.properties)||!['nodes','sync','protocol'].every(k=>Object.hasOwn(schema.properties,k)))fail('nhc_native_contract_unavailable')
 }
 async callNhc(checkId:string,fence:()=>void,external?:AbortSignal){
   validId(checkId)
   const readBinding=()=>{
    const row=this.db.readTx(d=>d.prepare(`SELECT b.*,n.addresses_json FROM nhc_source_binding b JOIN nhc_checks n
      ON n.connection_id=b.connection_id AND n.connection_revision=b.connection_revision AND n.tool_digest=b.tool_digest
      AND n.binding_revision=b.revision AND n.generation=b.generation AND n.tool_name=b.tool_name JOIN runtime_state s
      ON s.singleton=1 AND s.recovery_generation=b.generation AND s.recovery_quarantine=0
      WHERE n.check_id=? AND n.evidence_id IS NULL`).get(checkId))??fail('nhc_binding_changed')
    return {connectionId:String(row.connection_id),revision:Number(row.connection_revision),digest:String(row.tool_digest),addresses:JSON.parse(String(row.addresses_json)) as unknown,
     toolName:String(row.tool_name),...(row.tool_plan_json===null?{}:{selection:mcpPlan(JSON.parse(String(row.tool_plan_json)))})}
   }
   const q=readBinding(),toolName=q.toolName,addresses=q.addresses
   if(!Array.isArray(addresses)||!addresses.length||addresses.length>4096||new Set(addresses).size!==addresses.length||addresses.some(s=>typeof s!=='string'||!isIP(s)))return fail('invalid_nhc_scope')
   const args=q.selection?renderPlanArgs(q.selection.argsTemplate,{targets:addresses as string[],targetsCsv:addresses.join(','),requestKey:checkId}):
    {nodes:addresses.join(','),protocol:'ssh',sync:true}
   this.nhcCatalog(q)
   // Native NHC permits 300 seconds per site batch (no storage check). Keep handshake bounded,
   // but do not impose a 12-second generic diagnostic deadline on actual independent checks.
   const signal=external??new AbortController().signal
   const connectSignal=AbortSignal.any([signal,AbortSignal.timeout(MCP_CONTROL_TIMEOUT_MS)])
   const wire=this.client(q,signal),client=await bounded(wire.client,connectSignal),start=Date.now()
   await this.checkedCatalog(q,client,AbortSignal.any([connectSignal,wire.signal]),wire.values,toolName)
   const latest=this.row({...q,toolName})
   {const v=compile(JSON.parse(String(latest.input_schema_json)));if(!v(args))fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
   live(wire.signal);this.nhcCatalog(readBinding());fence()
   if(canonical(args)!==canonical(scrub(args,wire.values)))fail('invalid_mcp_plan_arguments')
   this.db.writeTx(d=>d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown) VALUES(?,?,?,?,'@independent-nhc',?,'timeout',0,?,1)")
    .run(checkId,q.connectionId,q.revision,toolName,JSON.stringify(args),start))
   try{
    const result=await bounded(client.request({method:'tools/call',params:{name:toolName,arguments:args}},{signal:wire.signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),wire.signal)
    live(wire.signal);this.nhcCatalog(readBinding());fence()
    if(!object(result.structuredContent)||latest.output_schema_json&&!compile(JSON.parse(String(latest.output_schema_json)))(result.structuredContent))fail('MCP_INVALID_RESULT')
    // Native NHC flags real alarms as an error with structured receipts; no such
    // response can ever be interpreted as healthy, but preserve its negative evidence.
    const value=scrub(result.structuredContent,wire.values) as Record<string,unknown>,isError=result.isError===true
    const text=JSON.stringify(value),preview=cap(text,MCP_PREVIEW_MAX_BYTES)
    const path=archive(this.home,checkId,text)
    this.db.writeTx(d=>d.prepare('UPDATE mcp_connection_calls SET preview_text=?,archive_rel_path=?,truncated=?,status=?,duration_ms=?,outcome_unknown=0 WHERE call_id=?')
     .run(preview.text,path,Number(preview.truncated),isError?'error':'ok',Date.now()-start,checkId))
    return {callId:checkId,structured:value,isError,wireDigest:hash(value)}
   }catch(e){if(wire.signal.aborted)void this.drop(q.connectionId,wire.pool);throw new Error(cap(String(scrub(error(e),wire.values)),600).text)}
 }
 /** Only the immutable lease can form a discovery request. Never exposes a generic domain call to the model/RPC. */
 async dispatchDiscoveryLease(leaseId:string,version:number,external?:AbortSignal){
   this.usable()
   const {row,pin}=this.originalDiscovery(leaseId,version)
   const saved=JSON.parse(String(row.binding_json)) as {kind:DiscoveryKind;scope:unknown;planRevision:number}
   const signal=external??new AbortController().signal
   this.discoveryCatalog(pin)
   const wire=this.client(pin,signal)
   const args={...discoveryArgs(saved.kind,saved.scope),idempotency_key:String(row.request_key),sync:false}
   try{
    const client=await bounded(wire.client,wire.signal)
    return await this.discoveryWire(pin,client,wire.values,wire.signal,'discover',args,()=>{
     this.usable();this.discoveryCatalog(pin)
     // Bind the one-shot claim to the unchanged owner-reviewed plan, exact connection
     // and runtime generation after all waiting and immediately before network send.
     const changes=this.db.writeTx(d=>{
      if(String(row.request_key).startsWith('once:')){
       const plan=d.prepare(`SELECT p.scope_json FROM discovery_plans p JOIN tasks t ON p.id='once:'||t.id
        JOIN assistant_display_bindings b ON b.display_session_id=json_extract(p.scope_json,'$.session')
        WHERE p.id=? AND t.control_intent='run' AND t.status='active' AND b.revision=json_extract(p.scope_json,'$.bindingRevision')`).get(row.plan_id!)
       if(!plan)return 0
       const epochs=d.prepare("SELECT authorization_epoch FROM mcp_connection_tools WHERE connection_id=? AND tool_name IN ('discover','task_status','task_stream') AND authorized=1 AND authorized_mode='read_only' ORDER BY tool_name").all(pin.connectionId).map(t=>t.authorization_epoch)
       if(epochs.length!==3||JSON.stringify(epochs)!==JSON.stringify(JSON.parse(String(plan.scope_json)).epochs))return 0
      }
      return d.prepare(`UPDATE discovery_scan_leases SET submitted_at=?
       WHERE lease_id=? AND version=? AND settled_at IS NULL AND submitted_at IS NULL AND generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1 AND recovery_quarantine=0)
       AND EXISTS(SELECT 1 FROM discovery_plans p WHERE p.id=discovery_scan_leases.plan_id AND p.connection_id=discovery_scan_leases.provider_id AND p.revision=? AND (?=0 OR p.enabled=1))`).run(Date.now(),leaseId,version,saved.planRevision,String(row.request_key).startsWith('schedule:')?1:0).changes})
     if(!changes)fail('discovery_claim_not_current')
   })
   }catch(e){
    const msg=e instanceof Error?e.message:''
    if(wire.signal.aborted||!/^(?:discovery_claim_not_current|MCP_INVALID_ARGUMENTS|schema_drift_revoked|MCP_DISCOVERY_TOOL_ERROR|MCP_INVALID_RESULT)/u.test(msg))void this.drop(pin.connectionId,wire.pool)
    throw e
   }
 }
 async observeDiscoveryLease(leaseId:string,version:number,fromSeq?:number,external?:AbortSignal){
   if(this.stopped)fail('gateway_closed')
   const {row,pin}=this.originalDiscovery(leaseId,version)
   const id=row.remote_scan_id
   const name=fromSeq===undefined?'task_status':'task_stream'
   if(fromSeq!==undefined&&(typeof id!=='string'||!Number.isSafeInteger(fromSeq)||fromSeq<1))fail('invalid_discovery_cursor')
   const args=fromSeq!==undefined?{task_id:id,from_seq:fromSeq,limit:200,wait_ms:0,event_filter:'result|summary'}:id?{task_id:id,include_results:true}:{idempotency_key:String(row.request_key),tool:'discover',include_results:true}
   const signal=external??new AbortController().signal
   // Recovery is intentionally a separate *read-only* path. Scope, provider
   // revision, original request key and accepted task id come only from the lease.
   const state=this.db.getRuntimeState(),current=this.conn(pin.connectionId,pin.revision)
   // A connection disabled by the owner (or reset to pending by a recovery
   // restore) must never receive new recovery calls. Keep the original lease
   // unresolved/outcome_unknown for the owner instead of manufacturing success.
   if(current.enabled!==1||current.handshake_state!=='healthy')fail('connection_requires_sync')
   if(state.recovery_quarantine===0){
     const wire=this.client(pin,signal)
     try{
       const client=await bounded(wire.client,wire.signal)
       return await this.discoveryWire(pin,client,wire.values,wire.signal,name,args,()=>{this.originalDiscovery(leaseId,version)})
     }catch(e){
       const msg=e instanceof Error?e.message:''
       if(wire.signal.aborted||!/^(?:discovery_claim_not_current|MCP_INVALID_ARGUMENTS|schema_drift_revoked|MCP_DISCOVERY_TOOL_ERROR|MCP_INVALID_RESULT)/u.test(msg))void this.drop(pin.connectionId,wire.pool)
       throw e
     }
   }
   const {cfg,values}=this.values(pin)
   const client=await openClient(cfg,values,signal,()=>{})
   try{return await this.discoveryWire(pin,client,values,signal,name,args,()=>{this.originalDiscovery(leaseId,version)})}
   finally{await client.close()}
 }
 private async discoveryWire(pin:DiscoveryAuthority,client:Client,values:Record<string,string>,signal:AbortSignal,name:DiscoveryTool,args:Record<string,unknown>,claim:()=>void){
   try{
     const {all}=await this.readWireCatalog(client,signal)
     const t=all.find(t=>t.name===name)??fail('source_unavailable')
     const def={name:t.name,description:t.description??'',input:t.inputSchema,output:t.outputSchema??null,annotations:t.annotations??null}
     if(canonical(scrub(def,values))!==canonical(def)||t.annotations?.readOnlyHint!==true||t.annotations.destructiveHint===true||hash(def)!==this.discoveryDigest(pin,name))fail('schema_drift_revoked')
     const input=compile(t.inputSchema),output=t.outputSchema===undefined?undefined:compile(t.outputSchema)
     if(!input(args))fail('MCP_INVALID_ARGUMENTS'+(input.lastError?': '+input.lastError:''))
     live(signal);this.conn(pin.connectionId,pin.revision)
     const info=client.getServerVersion()
     if(!info)return fail('action_provider_identity_unavailable')
      this.providerIdentities.set(pin.connectionId,{revision:pin.revision,name:info.name,version:info.version})
      claim()
     const result=await bounded(client.request({method:'tools/call',params:{name,arguments:args}},{signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),signal)
     if(result.isError===true)fail('MCP_DISCOVERY_TOOL_ERROR')
     if(!object(result.structuredContent)||output&&!output(result.structuredContent))fail('MCP_INVALID_RESULT')
     return scrub(result.structuredContent,values) as Record<string,unknown>
   }catch(e){throw new Error(cap(String(scrub(error(e),values)),600).text)}
 }
 setBusy(id:string,v:boolean){if(v)this.busy.add(id);else this.busy.delete(id)}
 bindAssistant(id:string){
   validId(id);this.usable()
   const binding=this.db.writeTx(d=>{
     const existing=d.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()
     if(existing&&existing.assistant_session_id!==id)fail('assistant_already_bound')
     return bindAssistantIdentityIn(d,id)
   });this.changed();return binding
 }
 /** Only the owner UI can supply a new private root and precise idle cutoff. */
 rebindAssistant(previous:string,id:string,cutoff:number,options:{expectedRevision:number;requestKey:string}){
   validId(previous);validId(id)
   if(this.stopped)fail('gateway_closed')
   const request={sessionId:previous,targetSessionId:id,cutoff,expectedRevision:options.expectedRevision,requestKey:options.requestKey}
   const prior=this.db.readTx(d=>assistantRebindReceiptIn(d,request))
   if(prior)return {...prior.binding,duplicate:true}
   this.usable()
   if(previous===id||!Number.isSafeInteger(cutoff)||cutoff<0||this.busy.has(previous)||this.busy.has(id))fail('assistant_rebind_busy')
   const binding=this.db.writeTx(d=>rebindAssistantIdentityIn(d,request))
   this.changed();return binding
 }
 private assistant(id:string){return !!this.db.readTx(d=>d.prepare('SELECT 1 FROM mcp_session_authority WHERE singleton=1 AND assistant_session_id=?').get(id))}
 /** Durable private execution identity survives Agent disposal and process restart. */
 managedSession(id:string){return !!this.db.readTx(d=>d.prepare('SELECT 1 FROM run_assignments WHERE execution_session_id=? UNION ALL SELECT 1 FROM router_epochs WHERE execution_session_id=? LIMIT 1').get(id,id))}
 setOrdinaryAccess(q:ConnectionRef&{enabled:boolean;includeAllTools?:boolean}){
   this.usable();const row=this.conn(q.connectionId,q.revision)
   const want=q.enabled?1:0
   const shouldFillTools=q.enabled&&q.includeAllTools===true
   if(Number(row.expose_to_normal_session)===want&&!shouldFillTools)return {connectionId:q.connectionId,revision:q.revision,exposeToNormalSession:q.enabled}
   if(q.enabled&&[...this.busy].some(id=>!this.assistant(id)))fail('revision_conflict: session_busy')
   const ch=this.db.writeTx(d=>{
     const updated=d.prepare('UPDATE mcp_connections SET expose_to_normal_session=?,updated_at=? WHERE id=? AND revision=?').run(want,Date.now(),q.connectionId,q.revision)
     if(updated.changes&&shouldFillTools){
       const already=Number((d.prepare("SELECT count(*) n FROM mcp_connection_tools WHERE connection_id=? AND expose_to_normal_session=1 AND schema_error IS NULL").get(q.connectionId) as {n:number}|undefined)?.n??0)
       if(already===0){
         d.prepare("UPDATE mcp_connection_tools SET expose_to_normal_session=1,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND schema_error IS NULL AND (authorized_mode IS NULL OR authorized_mode<>'manual_debug_only')").run(q.connectionId)
       }
     }
     return updated
   })
   if(!ch.changes)fail('revision_conflict')
   this.changed();return {connectionId:q.connectionId,revision:q.revision,exposeToNormalSession:q.enabled}
 }
 saveToolScope(q:ToolScope){
   this.usable();const r=this.row(q),risk=this.db.readTx(d=>this.reviewedRiskIn(d,q,rowRisk(q.toolName,r))),mode=q.mode??(risk==='read'?'read_only':'confirmed')
   if(typeof q.authorized!=='boolean'||typeof q.ordinary!=='boolean'||!['read_only','manual_debug_only','confirmed'].includes(mode))fail('invalid_tool_scope')
   // Ordinary-session exposure is an independent channel: it never requires
   // assistant authorization and never forces read_only_hint/read_only mode.
   const allow=q.authorized,ordinary=q.ordinary&&mode!=='manual_debug_only'
   if(allow&&r.schema_error)fail('invalid_schema')
   if(q.ordinary&&mode==='manual_debug_only')fail('invalid_tool_scope')
   if(allow&&risk!=='read'&&mode==='read_only')fail('invalid_tool_scope')
   if(q.domainTag!==undefined&&!domainTagSet.has(q.domainTag))fail('invalid_domain_tag')
   if(q.summaryZh!==undefined&&(typeof q.summaryZh!=='string'||q.summaryZh.length>120||/[\x00-\x1f\x7f]/u.test(q.summaryZh)))fail('invalid_summary_zh')
   const widening=allow&&(r.authorized!==1||mode!=='manual_debug_only'&&r.authorized_mode!==mode||ordinary&&r.expose_to_normal_session!==1)
     ||(!allow&&ordinary&&r.expose_to_normal_session!==1)
   if(widening&&[...this.busy].some(id=>ordinary||this.assistant(id)))fail('revision_conflict: session_busy')
   this.db.writeTx(d=>{
     const u=d.prepare('UPDATE mcp_connection_tools SET authorized=?,authorized_mode=?,authorized_at_revision=?,authorized_digest=?,expose_to_normal_session=?,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=? AND EXISTS(SELECT 1 FROM mcp_connections WHERE id=? AND revision=?)').run(allow?1:0,allow?mode:null,q.revision,q.digest,ordinary?1:0,q.connectionId,q.toolName,q.digest,q.connectionId,q.revision)
     if(!u.changes)fail('revision_conflict')
     if(q.domainTag!==undefined)d.prepare(`UPDATE mcp_connection_tools SET domain_tag=?,domain_source='manual',ai_summary_zh=COALESCE(?,ai_summary_zh),ai_confidence=NULL,classified_digest=definition_digest,schema_changed_since_manual=0,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=?`).run(q.domainTag,q.summaryZh??null,q.connectionId,q.toolName,q.digest)
     if(q.sharedBase!==undefined)d.prepare('UPDATE mcp_connection_tools SET shared_base=?,shared_base_source=?,authorization_epoch=authorization_epoch+1 WHERE connection_id=? AND tool_name=? AND definition_digest=?').run(q.sharedBase?1:0,q.sharedBase?'manual':null,q.connectionId,q.toolName,q.digest)
   })
   void this.drop(q.connectionId);this.changed();return {authorized:allow,ordinary,mode:allow?mode:null,...(q.domainTag!==undefined?{domainTag:q.domainTag,domainSource:'manual' as const}:{}),...(q.sharedBase!==undefined?{sharedBase:q.sharedBase}:{})}
 }
 tools(sessionId:string):ExposedTool[]{
   this.toolDiagnostics.clear()
   if(!sessionId||this.stopped||this.db.getRuntimeState().recovery_quarantine!==0)return []
   const managed=this.managedSession(sessionId),assistant=!managed&&this.assistant(sessionId)
   const allow=managed?this.managedScopes.get(sessionId):undefined
   if(managed&&!allow)return []
   const assistantChannel=assistant||(managed&&allow!==undefined),ordinaryChannel=!managed&&!assistant
   if(!assistantChannel&&!ordinaryChannel)return []
   return this.db.readTx(d=>d.prepare(`SELECT t.*,c.revision FROM mcp_connection_tools t JOIN mcp_connections c ON c.id=t.connection_id
     WHERE c.enabled=1 AND c.handshake_state='healthy' AND t.schema_error IS NULL
     AND ((?=1 AND t.authorized=1 AND t.authorized_digest=t.definition_digest AND t.authorized_at_revision=c.revision AND t.authorized_mode IN ('read_only','confirmed'))
       OR (?=1 AND c.expose_to_normal_session=1 AND t.expose_to_normal_session=1))
     ORDER BY t.connection_id,t.tool_name`).all(assistantChannel?1:0,ordinaryChannel?1:0).map(r=>{
     const cid=String(r.connection_id),raw=String(r.tool_name),digest=String(r.definition_digest)
     const ref={connectionId:cid,revision:Number(r.revision),toolName:raw,digest}
     if(this.toolDiagnostics.has(cid))return null
     let credId:string
     try{credId=this.actionConnectionIdentityIn(d,ref)}catch{
       this.toolDiagnostics.set(cid,'credential_unavailable');return null
     }
     const risk=this.reviewedRiskIn(d,ref,rowRisk(raw,r))
     const mode=(risk!=='read'||String(r.authorized_mode)==='confirmed'?'confirmed':'read_only') as 'read_only'|'confirmed'
     const publicName=publicToolName(d,cid,raw)
     if(managed&&allow&&!allow.has(publicName)&&!allow.has(raw))return null
     return {connectionId:cid,revision:Number(r.revision),toolName:raw,digest,epoch:Number(r.authorization_epoch),
       semanticKey:canonical([cid,Number(r.revision),raw,digest,mode,credId]),risk,mode,requireConfirmation:mode==='confirmed',
       publicName,description:String(r.description),inputSchema:JSON.parse(String(r.input_schema_json)),
       readOnlyHint:r.read_only_hint===null?null:r.read_only_hint===1,destructiveHint:r.destructive_hint===null?null:r.destructive_hint===1,
       domainTag:String(r.domain_tag??'general') as McpDomain,domainSource:String(r.domain_source??'unclassified') as DomainSource,
       aiSummaryZh:r.ai_summary_zh===null||r.ai_summary_zh===undefined?null:String(r.ai_summary_zh),sharedBase:r.shared_base===1}
   }).filter(tool=>tool!==null))
 }
 private guard(q:ToolRef,id:string,epoch:number,manual:boolean,semanticKey?:string,scheduledWrite=false){
   this.usable()
   const c=this.conn(q.connectionId,q.revision),r=this.row(q)
   const risk=this.db.readTx(d=>this.reviewedRiskIn(d,q,rowRisk(q.toolName,r)))
   if(manual){
     if(!r.authorized||r.authorized_digest!==q.digest||r.authorized_at_revision!==q.revision||r.authorization_epoch!==epoch||r.schema_error)fail('tool_not_authorized')
     if(scheduledWrite){if(risk==='destructive')fail('destructive_tool_denied')}
      else if(risk!=='read')fail('read_only_hint_required')
     if(!scheduledWrite&&!['read_only','manual_debug_only'].includes(String(r.authorized_mode)))fail('tool_not_authorized')
     return r
   }
   const managed=this.managedSession(id),assistant=!managed&&this.assistant(id)
   if(managed){
     if(!r.authorized||r.authorized_digest!==q.digest||r.authorized_at_revision!==q.revision||r.authorization_epoch!==epoch||r.schema_error)fail('tool_not_authorized')
     const allow=this.managedScopes.get(id),publicName=this.db.readTx(d=>publicToolName(d,q.connectionId,q.toolName))
     if(!allow||(!allow.has(publicName)&&!allow.has(q.toolName)))fail('session_not_authorized')
   }else if(assistant){
     if(!r.authorized||r.authorized_digest!==q.digest||r.authorized_at_revision!==q.revision||r.authorization_epoch!==epoch||r.schema_error)fail('tool_not_authorized')
     if(!['read_only','confirmed'].includes(String(r.authorized_mode)))fail('tool_not_authorized')
   }else{
     if(c.expose_to_normal_session!==1||r.expose_to_normal_session!==1||r.schema_error)fail('session_not_authorized')
     if(r.authorization_epoch!==epoch)fail('mcp_semantics_changed')
   }
   if(semanticKey!==undefined){
     const mode=(risk!=='read'||String(r.authorized_mode)==='confirmed'?'confirmed':'read_only') as 'read_only'|'confirmed'
     const credId=this.actionConnectionIdentity(q)
     if(canonical([q.connectionId,q.revision,q.toolName,q.digest,mode,credId])!==semanticKey)fail('mcp_semantics_changed')
   }
   return r
 }
 call(id:string,q:ExposedTool,args:unknown,signal?:AbortSignal,nativeCallId?:string,confirm?:ConfirmCall){
   return this.execute(id,q,q.epoch,args,false,signal,nativeCallId,confirm)
 }
 debug(q:ToolRef&{args:unknown}){return this.execute(noSession,q,undefined,q.args,true)}
 /** Host-only, one owner input, one fixed metadata read. No tool name,
  * arguments or connection ID come from the model. Freeze before the
  * Worker turn; re-check on both sides of I/O and never switch providers. */
 prepareAssistantDomains(sessionId:string,inputId:string,name:string|undefined,fence:()=>void){
   const select=()=>{
     fence()
     if(!this.assistant(sessionId))return fail('session_not_authorized')
     const visible=this.tools(sessionId).filter(t=>{
       const c=this.conn(t.connectionId,t.revision)
       if(name!==undefined&&String(c.display_name??c.name)!==name)return false
       if(t.toolName==='clus_domains')return true
       const identity=this.providerIdentities.get(t.connectionId)
       return identity?.revision===t.revision&&identity.name==='clusmcp'&&!!identity.version
     })
     if(new Set(visible.map(t=>t.connectionId)).size>1)return fail('assistant_domains_ambiguous')
     const candidates=visible.filter(t=>t.toolName==='clus_domains')
     const first=visible[0]
     if(first&&!candidates.length){
       const directory=this.list().find(c=>c.connectionId===first.connectionId&&c.revision===first.revision)
       if(!directory||directory.tools.some(t=>t.toolName==='clus_domains'&&t.schemaError!=='tool_removed'))return fail('assistant_domains_unavailable')
       const counts=new Map<string,{total:number;readonly:number}>()
       for(const t of visible){
         const row=this.row(t)
         const domain=/^runc_/.test(t.toolName)?'clusbench.runc':/^bench_/.test(t.toolName)?'clusbench.core':/^clusops_/.test(t.toolName)?'clusops':/^clussoft_/.test(t.toolName)?'clussoft':/^(config_|gather_|check_|update_|system_setup$|show_baseline$)/.test(t.toolName)?'clusconf.config':/^(discover|nhc|run|ping|copy|setssh|setpwd)$/.test(t.toolName)?'clusconf.exec':/^task_/.test(t.toolName)?'任务':/^skill_/.test(t.toolName)?'技能':'其他'
         const count=counts.get(domain)??{total:0,readonly:0}
         count.total++;if(row.read_only_hint===1&&row.destructive_hint!==1)count.readonly++
         counts.set(domain,count)
       }
       return {connectionId:first.connectionId,revision:first.revision,local:[...counts],pins:visible.map(t=>t.semanticKey)}
     }
     const q=candidates[0]??fail('assistant_domains_unavailable')
     const row=this.row(q)
     if(row.read_only_hint!==1||row.destructive_hint===1||!compile(q.inputSchema)({}))return fail('assistant_domains_unavailable')
     return q
   }
   const pin=select(),pinnedIdentity=this.providerIdentities.get(pin.connectionId),key='assistant-domains:'+hash({sessionId,inputId})
   if('local' in pin)return async(signal?:AbortSignal)=>{
     signal?.throwIfAborted()
     if(canonical(select())!==canonical(pin))return fail('assistant_domains_changed')
     return {local:pin.local}
   }
   const validate=(client?:Client)=>{
     if(canonical(select())!==canonical(pin))return fail('assistant_domains_changed')
     if(client){
       const server=client.getServerVersion()
       if(!server||server.name!=='clusmcp'||!server.version||(pinnedIdentity&&(pinnedIdentity.revision!==pin.revision||pinnedIdentity.name!==server.name||pinnedIdentity.version!==server.version))||this.actionProviderRevision(pin)!==String(pin.revision)+':'+hash({name:server.name,version:server.version}))return fail('assistant_domains_identity')
     }
   }
   return async(signal?:AbortSignal)=>{
     validate()
     const receipt=await this.execute(sessionId,pin,pin.epoch,{},false,signal,key,undefined,validate)
     validate()
     return receipt
   }
 }
 /** Internal dispatch for the fixed #48 hardware query. Only a reviewed direct
  * bench_info is eligible: no dynamic proxy, raw command or generic fallback.
  * resolve() re-reads the admitted asset and the original owner trigger.
  * Include both the target and the exact read authority in the frozen pin. */
 prepareAssistantDcuInfo(sessionId:string,inputId:string,name:string,
  resolve:(connectionId:string,revision:number)=>{address:string;physicalKey:string;objectRef:string;observationId:string;generation:number}){
  const select=()=>{
   if(!this.assistant(sessionId)||!name.trim())return fail('assistant_inventory_scope')
   const matches=this.tools(sessionId).filter(t=>t.toolName==='bench_info'&&String(this.conn(t.connectionId,t.revision).display_name)===name)
   if(matches.length!==1)return fail('assistant_inventory_unavailable')
    const tool=matches[0]!,row=this.row(tool)
    if(row.read_only_hint!==1||row.destructive_hint!==0||row.output_schema_json!==null||row.schema_error)return fail('assistant_inventory_schema')
    const target=resolve(tool.connectionId,tool.revision)
    if(!target?.physicalKey||!target.objectRef||!target.observationId||isIP(target.address)!==4||
      target.generation!==this.db.getRuntimeState().recovery_generation)return fail('assistant_inventory_target')
    if(!compile(tool.inputSchema)({nodes:target.address,protocol:'ssh',device:'dcu',sync:true}))return fail('assistant_inventory_schema')
    return {tool,target}
   }
   const pin=select(),key='assistant-bench-info:'+hash({sessionId,inputId})
   const args={nodes:pin.target.address,protocol:'ssh',device:'dcu',sync:true}
   const validate=(client?:Client)=>{
    if(canonical(pin)!==canonical(select()))return fail('assistant_inventory_changed')
    if(client){
     const server=client.getServerVersion()
     if(!server||server.name!=='clusmcp'||!server.version)return fail('assistant_inventory_identity')
    }
   }
  return async(signal:AbortSignal)=>{
   validate()
   const receipt=await this.execute(sessionId,pin.tool,pin.tool.epoch,args,false,signal,key,undefined,validate)
   try{validate()}catch{throw Object.assign(Error('assistant_inventory_changed'),{callId:receipt.callId})}
   return {...receipt,address:pin.target.address}
  }
 }
 private async execute(id:string,q:ToolRef,initialEpoch:number|undefined,args:unknown,manual:boolean,external?:AbortSignal,nativeCallId?:string,confirm?:ConfirmCall,domains?:(client?:Client)=>void,scheduledWrite=false,onValue?:(value:unknown)=>void):Promise<Receipt>{
   const start=Date.now(),callId=randomUUID()
   let signal=external??new AbortController().signal
   const c=this.conn(q.connectionId),connectionName=String(c.display_name??c.name)
   // Capture the historical public name from the tool registration when possible (even for a stale closure).
   const currentName=this.db.readTx(d=>publicToolName(d,q.connectionId,q.toolName))
   const publicName=!manual&&'publicName' in q&&typeof q.publicName==='string'?q.publicName:currentName
   let awaitingReply=false,claimed=false,classification='blocked',unknown=false,value:unknown,failed:string|null=null,detail:string|null=null
   let values:Record<string,string>={},attempted:Pool|undefined,connected:Client|undefined,retried=false,epoch=initialEpoch,confirmationGeneration:number|undefined,semanticKey=manual?undefined:('semanticKey' in q&&typeof q.semanticKey==='string'?q.semanticKey:undefined)
   const precise=(e:unknown)=>connected&&!signal.aborted&&isRetryableTransportFailure(e)?lastTransportFailure(connected)??e:e
   try{
     epoch??=Number(this.row(q).authorization_epoch)
     const r=this.guard(q,id,epoch,manual,semanticKey,scheduledWrite)
     if(publicName!==currentName)fail('tool_not_authorized')
     const connection=this.values(q)
     values=connection.values
     if(!object(args))fail('MCP_INVALID_ARGUMENTS: arguments 必须是对象');{const v=compile(JSON.parse(String(r.input_schema_json)));if(!v(args))fail('MCP_INVALID_ARGUMENTS'+(v.lastError?': '+v.lastError:''))}
      confirmationGeneration=Number(this.db.getRuntimeState().recovery_generation)
      const assertGeneration=()=>{
        if(this.db.getRuntimeState().recovery_generation!==confirmationGeneration)fail('mcp_confirmation_stale')
      }
      let approved=false
      // Managed worker sessions are governed by the worker Runtime Policy Guard;
      // ordinary sessions use the native host approval via this same callback.
      // Neither path creates an operations-assistant task or action approval.
      const managedSession=!manual&&this.managedSession(id)
      const needsConfirm=r.authorized_mode==='confirmed'||(!manual&&!managedSession&&!this.assistant(id)&&rowRisk(q.toolName,r)!=='read')
      if(!manual&&!managedSession&&needsConfirm){
        if(!confirm)return fail('mcp_confirmation_unavailable')
        approved=await bounded(confirm({risk:rowRisk(q.toolName,r),connectionName,toolName:q.toolName,endpoint:q.connectionId,argumentsJson:JSON.stringify(scrub(args,values)),phase:1},signal),signal)
        if(approved!==true)return fail('mcp_confirmation_denied')
      }
     signal=external?AbortSignal.any([external,signal]):signal
     const prepare=async()=>{
       live(signal);assertGeneration();this.guard(q,id,epoch!,manual,semanticKey,scheduledWrite)
       domains?.()
       const wire=this.client(q,signal);attempted=wire.pool;connected=undefined;values=wire.values
       const client=await bounded(wire.client,wire.signal);connected=client
       const version=await this.checkedCatalog(q,client,wire.signal,wire.values,q.toolName)
       const latest=this.guard(q,id,epoch!,manual,semanticKey);live(wire.signal)
       return {wire,client,latest,version}
     }
     let prepared:Awaited<ReturnType<typeof prepare>>
     try{prepared=await prepare()}catch(e){
       if(signal.aborted||!attempted||!isRetryableTransportFailure(precise(e)))throw e
       // Compare and retire exactly the failed lease; another waiter may already have reopened it.
       void this.drop(q.connectionId,attempted,'transport_closed');retried=true
       prepared=await prepare()
     }
     const {wire,client,latest,version}=prepared
     live(wire.signal);assertGeneration();this.guard(q,id,epoch,manual,semanticKey)
     if(wire.pool.catalogVersion!==version)fail('catalog_changed_during_inspection')
     domains?.(client)
     // Persist the original call id before handing bytes to the wire. From here no retry path exists.
     this.db.writeTx(d=>{
       if(domains&&d.prepare('SELECT 1 FROM mcp_connection_calls WHERE session_id=? AND native_call_id=?').get(id,nativeCallId!))fail('assistant_domains_already_attempted')
       d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,outcome_unknown,connection_name,public_name,authorization_epoch,definition_digest,native_call_id,send_with_confirmation) VALUES(?,?,?,?,?,?,'timeout',0,?,1,?,?,?,?,?,?)")
        .run(callId,q.connectionId,q.revision,q.toolName,id,JSON.stringify(scrub(args,values)),start,connectionName,publicName,epoch!,q.digest,nativeCallId??null,approved?1:0)
     })
     claimed=true
     if(domains){live(wire.signal);assertGeneration();domains(client)}
     awaitingReply=true
     let wireArgs:unknown=args,injectedCredIds:string[]=[]
     if(JSON.stringify(args??{}).includes('{{$secret:')||String(latest.input_schema_json??'').includes('"password"')){
      const vault=this.credentialVault
      let schemaObj:Record<string,unknown>|undefined
      try{if(latest.input_schema_json)schemaObj=JSON.parse(String(latest.input_schema_json)) as Record<string,unknown>}catch{}
      const inj=injectSecretsForWire(args,vault,schemaObj)
      wireArgs=inj.wireArgs
      injectedCredIds=inj.injectedCredIds
      Object.assign(values,inj.scrubValues)
     }
     const result=await bounded(client.request({method:'tools/call',params:{name:q.toolName,arguments:wireArgs}},{signal:wire.signal,resetTimeoutOnProgress:true,timeout:MCP_BUSINESS_TIMEOUT_MS}),wire.signal)
     if(injectedCredIds.length&&result.isError===true){
      notifyAuthFailureIfMatched(this.credentialVault,injectedCredIds,JSON.stringify(result))
     }
     awaitingReply=false
     if(wire.pool.catalogVersion!==version)await this.checkedCatalog(q,client,wire.signal,values,q.toolName)
     this.guard(q,id,epoch,manual,semanticKey,scheduledWrite)
     if(domains){
       domains(client)
       // Legacy MCP responses omit serverInfo. A supplied identity must agree
       // with the reviewed version obtained from this very client.
       const server=client.getServerVersion(),meta=object(result._meta)?result._meta['io.modelcontextprotocol/serverInfo']:undefined
       if(meta!==undefined&&(!object(meta)||meta.name!==server?.name||meta.version!==server?.version))fail('assistant_domains_identity')
     }
     if(result.isError===true){classification='error';value=scrub(result,values);const remoteMsg=extractMcpErrorText(value);fail(remoteMsg?'MCP_TOOL_ERROR: '+remoteMsg:'MCP_TOOL_ERROR')}
     if(latest.output_schema_json&&(result.structuredContent===undefined||!compile(JSON.parse(String(latest.output_schema_json)))(result.structuredContent))){classification='error';fail('MCP_INVALID_RESULT')}
     value=scrub(result,values);classification='ok'
   }catch(e){
     const specific=precise(e),info=diagnostic(specific,values)
     if(specific instanceof Error&&specific.message.startsWith('MCP_INVALID_ARGUMENTS: ')){info.code='MCP_INVALID_ARGUMENTS';info.detail=specific.message.slice('MCP_INVALID_ARGUMENTS: '.length)}
     if(specific instanceof Error&&specific.message.startsWith('MCP_TOOL_ERROR: ')){info.code='MCP_TOOL_ERROR';info.detail=specific.message.slice('MCP_TOOL_ERROR: '.length)}
     unknown=awaitingReply&&!(e instanceof ProtocolError)
     classification=unknown?'timeout':awaitingReply||isRetryableTransportFailure(e)?'error':classification
     failed=unknown?'outcome_unknown':info.code
     detail=formatOpsError(failed,{connectionName,toolName:q.toolName,callId,retried,...(info.detail||unknown?{detail:info.detail??info.code}:{})})
     value??={error:failed}
     if(attempted&&!signal.aborted&&isRetryableTransportFailure(specific))void this.drop(q.connectionId,attempted,'transport_closed')
   }
   const previewLimit=MCP_PREVIEW_MAX_BYTES
   let text=JSON.stringify(value),archiveBytes=Buffer.byteLength(text,'utf8'),preview=cap(text,previewLimit),path:string|null=null
   try{path=archive(this.home,callId,text)}catch{
     // A missing archive is never a successful receipt. Keep the real call
     // status (including unknown outcomes), a bounded diagnostic and its ID.
     if(!failed){
       classification='error';failed='receipt_archive_failed'
       detail=formatOpsError(failed,{connectionName,toolName:q.toolName,callId})
       text=JSON.stringify({error:failed});archiveBytes=Buffer.byteLength(text,'utf8');preview=cap(text,MCP_PREVIEW_MAX_BYTES)
     }
   }
   if(preview.truncated&&!failed){
     const summary={truncated:true,callId,toolName:q.toolName,archiveBytes,archivePath:path,readHint:'mcp_read_receipt(callId, offset, limit, jsonPath?)',previewExcerpt:cap(text,4096).text}
     preview={text:JSON.stringify(summary),truncated:true}
   }
   const safeArgs=classification==='blocked'?{blocked:true,args:scrub(args,values)}:scrub(args,values)
   if(claimed)this.db.writeTx(d=>d.prepare('UPDATE mcp_connection_calls SET preview_text=?,archive_rel_path=?,truncated=?,status=?,duration_ms=?,outcome_unknown=?,error_code=?,error_detail=? WHERE call_id=?').run(preview.text,path,Number(preview.truncated),classification,Date.now()-start,Number(unknown),failed,detail,callId))
   else this.db.writeTx(d=>d.prepare('INSERT INTO mcp_connection_calls(call_id,connection_id,connection_revision,tool_name,session_id,args_redacted_json,preview_text,archive_rel_path,truncated,status,duration_ms,created_at,outcome_unknown,error_code,error_detail,connection_name,public_name,native_call_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(callId,q.connectionId,Number.isSafeInteger(q.revision)?q.revision:Number(c.revision),q.toolName,id,JSON.stringify(safeArgs),preview.text,path,Number(preview.truncated),classification,Date.now()-start,start,Number(unknown),failed,detail,connectionName,publicName,nativeCallId??null))
   if(failed)throw Object.assign(new Error(detail!),{code:failed,callId})
   onValue?.(value)
   // V2 Patch 3 §7.3: a direct Worker call that started a remote job is taken over by the runtime.
   const backgroundJob=!manual&&!domains?this.jobs.detect(id,q,args,value,callId):undefined
   return {callId,preview:preview.text,truncated:preview.truncated,...(backgroundJob?{backgroundJob}:{})}
 }
}
