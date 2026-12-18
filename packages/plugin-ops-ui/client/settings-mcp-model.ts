import type {TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
import {riskTier,type McpToolMode} from '../../plugin-ops-store/src/mcp-risk.ts'
import {opsFailureMessage} from './ops-error-view.tsx'
import type {ConnectionConfig} from '@cluskit/plugin-ops-mcp'

type Ssh=Extract<ConnectionConfig,{transport:'ssh_stdio'}>['target']
export type Transport='stdio'|'ssh_stdio'|'http'
export interface EndpointDraft {host:string;port:string;username:string;auth:Ssh['auth'];trust:'fingerprint'|'knownHosts'|'none';fingerprint:string;knownHosts:string;
 /** Owner acknowledgement for "none"; UI-only, never part of the stored public config. */
 insecureAck:boolean}
export interface Draft {name:string;transport:Transport;useSystemProxy:boolean;command:string;args:string;env:string;target:EndpointDraft;jumpEnabled:boolean;jump:EndpointDraft;
 httpMode:'streamable_http'|'http_sse';url:string;bearer:'none'|'stored'|'env';bearerEnv:string}
export interface ToolRow {toolName:string;digest:string;description:string;inputSchema:unknown;readOnlyHint:boolean|null;destructiveHint:boolean|null;
 display?:{digest:string;summary:string;group:string};
 schemaError:string|null;authorized:boolean;mode:string|null;ordinary:boolean;semanticEffect?:'read'|'device_write'|'local_write'|null;semanticBinding?:{bindingId:string;version:number;sha256:string}|null;
 domainTag?:'discovery'|'configuration'|'benchmark'|'incident'|'delivery'|'general';domainSource?:'builtin'|'heuristic'|'ai_sync'|'manual'|'unclassified';
 aiSummaryZh?:string|null;aiConfidence?:number|null;classifiedDigest?:string|null;schemaChangedSinceManual?:boolean;sharedBase?:boolean;sharedBaseSource?:string|null}
export interface ClassifyErrorView {errorId:string;mode:string;payload:null|{category?:string;statusCode?:number|null;model?:string|null;provider?:string|null;endpoint?:string|null;durationMs?:number;requestId?:string;toolCount?:number;rawError?:string;rawOutput?:string;schemaPath?:string;suggestion?:string;createdAt?:number;connectionName?:string;toolNames?:string[]};createdAt:number;resolvedAt:number|null}
export interface ConnectionRow {connectionId:string;revision:number;name:string;config:ConnectionConfig;enabled:boolean;exposeToNormalSession:boolean;handshakeState:string;lastCheckError?:string;
 hasPassword:boolean;hasPrivateKey:boolean;hasPassphrase:boolean;hasBearer:boolean;tools:ToolRow[];
 adapterProfile?:'cluskit2'|'generic';clusterScope?:string;adapterEvidence?:unknown;classifyErrors?:ClassifyErrorView[]}
export type SecretField='bearer'|'targetPassword'|'targetPrivateKey'|'targetPassphrase'|'jumpPassword'|'jumpPrivateKey'|'jumpPassphrase'
export type ScopeDraft={connectionId:string;revision:number;toolName:string;digest:string;authorized:boolean;ordinary:boolean;mode:McpToolMode}
export const emptyEndpoint=():EndpointDraft=>({host:'',port:'22',username:'',auth:'password',trust:'fingerprint',fingerprint:'',knownHosts:'',insecureAck:false})
export const emptyDraft=():Draft=>({name:'',transport:'stdio',useSystemProxy:false,command:'',args:'',env:'',target:emptyEndpoint(),jumpEnabled:false,jump:emptyEndpoint(),
 httpMode:'streamable_http',url:'',bearer:'none',bearerEnv:''})
export function fromConnection(c:ConnectionRow|undefined):Draft{
 const d=emptyDraft()
 if(!c)return d
 d.name=c.name
 const cfg=c.config
 d.useSystemProxy=cfg.useSystemProxy===true
 const host=(e:Ssh):EndpointDraft=>{const trust=e.hostKeyCheck===false?'none':e.fingerprint?'fingerprint':'knownHosts'
  return {host:e.host,port:String(e.port),username:e.username,auth:e.auth,trust,fingerprint:e.fingerprint??'',knownHosts:e.knownHosts??'',insecureAck:trust==='none'}}
 if(cfg.transport==='stdio'||cfg.transport==='ssh_stdio'){
  d.transport=cfg.transport;d.command=cfg.command;d.args=cfg.args.join('\n')
  if(cfg.transport==='stdio')d.env=cfg.env.join(', ')
  if(cfg.transport==='ssh_stdio'){d.target=host(cfg.target);d.jumpEnabled=!!cfg.jump;if(cfg.jump)d.jump=host(cfg.jump)}
 }else{
  d.transport='http';d.httpMode=cfg.transport;d.url=cfg.url;d.bearer=cfg.bearerRef==='stored'?'stored':cfg.bearerRef?.startsWith('env:')?'env':'none'
  d.bearerEnv=d.bearer==='env'?cfg.bearerRef?.slice(4)??'':''
 }
 return d
}
export function fingerprintValid(s:string){
 if(!/^SHA256:[A-Za-z0-9+/]{43}$/u.test(s))return false
 try{return btoa(atob(s.slice(7))).replace(/=+$/u,'')===s.slice(7)}catch{return false}
}
const envName=(v:string)=>/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(v)&&!['__proto__','constructor','prototype'].includes(v)
const fail=(code:string):never=>{throw Error(code)}
function absolute(value:string,remote:boolean){
 const s=value.trim()
 if(!s||s.length>4096||/[\0\r\n]/u.test(s)||!(s.startsWith('/')||!remote&&/^(?:[a-z]:[\\/]|\\\\[^\\])/iu.test(s)))return fail('absolute_path_required')
 return s
}
function endpoint(d:EndpointDraft,who:'target'|'jump'):Ssh{
 const host=d.host.trim().toLowerCase(),username=d.username.trim(),port=Number(d.port||22)
 if(!host||host.length>253||/[\s/\\@]/u.test(host)||!/^[-A-Za-z0-9_.@]{1,128}$/u.test(username)||
   !/^\d+$/u.test(d.port||'22')||!Number.isInteger(port)||port<1||port>65535)return fail('invalid_'+who+'_ssh_endpoint')
 if(d.trust==='none'){
  // Skipping verification is allowed only after an explicit per-endpoint risk
  // acknowledgement; the checkbox is never pre-checked for a new endpoint.
  if(!d.insecureAck)return fail(who+'_host_key_check_ack_required')
  return {host,username,port,auth:d.auth,hostKeyCheck:false}
 }
 if(d.trust==='fingerprint'){
  const fingerprint=d.fingerprint.trim()
  if(!fingerprintValid(fingerprint))return fail(who+'_fingerprint_invalid')
  return {host,username,port,auth:d.auth,fingerprint}
 }
 if(!d.knownHosts.trim())return fail(who+'_known_hosts_required')
 return {host,username,port,auth:d.auth,knownHosts:absolute(d.knownHosts,false)}
}
function lines(s:string){return s===''?[]:s.replace(/\r\n/gu,'\n').split('\n')}
function args(s:string){
 const a=lines(s)
 if(a.length>128||a.some(x=>x.length>4096||/[\0\r]/u.test(x)))return fail('invalid_args')
 if(a.some(x=>/^--?(?:password|passphrase|token|api[-_]key|authorization|bearer|secret)(?:[=\s]|$)/iu.test(x)||x.includes('PRIVATE KEY-----')))
  return fail('credentials_must_use_secret_slot')
 return a
}
export function publicDraft(d:Draft):{name:string;config:ConnectionConfig}{
 const name=d.name.trim()
 const proxy=d.useSystemProxy?{useSystemProxy:true}:{}
 if(!name||name.length>120||/[\x00-\x1f\x7f]/u.test(name))return fail('invalid_name')
 if(d.transport==='stdio'){
  const env=[...new Set(d.env.split(/[\s,，]+/u).filter(Boolean))].sort()
  if(env.length>128||!env.every(envName))return fail('invalid_env_name')
  return {name,config:{transport:'stdio',command:absolute(d.command,false),args:args(d.args),env,...proxy}}
 }
 if(d.transport==='ssh_stdio'){
  const target=endpoint(d.target,'target'),jump=d.jumpEnabled?endpoint(d.jump,'jump'):undefined
  return {name,config:{transport:'ssh_stdio',command:absolute(d.command,true),args:args(d.args),target,...(jump?{jump}:{}),...proxy}}
 }
 let u:URL
 try{u=new URL(d.url.trim())}catch{return fail('untrusted_http_endpoint')}
 if((u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))||u.username||u.password||u.href.includes('?')||u.href.includes('#'))
  return fail('untrusted_http_endpoint')
 const env=d.bearerEnv.trim()
 if(d.bearer==='env'&&!envName(env))return fail('invalid_env_name')
 const bearerRef=d.bearer==='stored'?'stored':d.bearer==='env'?'env:'+env:undefined
 return {name,config:{url:u.href,transport:d.httpMode,...(bearerRef?{bearerRef}:{}),...proxy}}
}
export const stamp=(v:unknown):string=>JSON.stringify(v,(_,x:unknown)=>x!==null&&typeof x==='object'&&!Array.isArray(x)?
 Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0)):x)
export function credentialFields(c:ConnectionConfig):{name:SecretField;required:boolean}[]{
 if(c.transport==='ssh_stdio'){
  return (['target','jump'] as const).flatMap<{name:SecretField;required:boolean}>(scope=>{
   const e=c[scope]
   if(e?.auth==='password')return [{name:scope==='target'?'targetPassword':'jumpPassword',required:true}]
   if(e?.auth==='private_key')return [{name:scope==='target'?'targetPrivateKey':'jumpPrivateKey',required:true},
    {name:scope==='target'?'targetPassphrase':'jumpPassphrase',required:false}]
   return []
  })
 }
 return 'bearerRef'in c&&c.bearerRef==='stored'?[{name:'bearer',required:true}]:[]
}
/** Credentials never participate in public draft, diff or offline preview. The caller reads them only at confirmation. */
export function makeSave(d:Draft,checked:{stamp:string;config:ConnectionConfig;digest:string},row:ConnectionRow|undefined,read:(name:SecretField)=>string){
 const p=publicDraft(d)
 if(checked.stamp!==stamp(p))throw Error('preview_digest_mismatch')
 const unchanged=row&&stamp(row.config)===stamp(checked.config)
 const secrets:Partial<Record<SecretField,string>>={}
 for(const {name,required} of credentialFields(checked.config)){
  const value=read(name)
  if(!value){
   const stored= name==='bearer'?row?.hasBearer:name.endsWith('Password')?row?.hasPassword:row?.hasPrivateKey
   if(required&&!(unchanged&&stored))throw Error('credential_unavailable')
  }else if(new TextEncoder().encode(value).length>1048576||value.includes('\0')||name==='bearer'&&/[\s\x00-\x1f\x7f]/u.test(value))
   throw Error('invalid_secret_value')
  else secrets[name]=value
 }
 return {...p,config:checked.config,previewDigest:checked.digest,...(row?{connectionId:row.connectionId,revision:row.revision}:{}),
  ...(Object.keys(secrets).length?{secrets}:{})}
}
export function toolEligibility(c:ConnectionRow,t:ToolRow){
 const risk=riskTier(t)
 if(t.schemaError||c.handshakeState==='drifted')return {allowed:false,label:'定义异常 · 待同步',risk}
 if(!c.enabled||c.handshakeState!=='healthy')return {allowed:false,label:'未完成连接验证',risk}
 return {allowed:true,label:risk==='read'?'只读':risk==='destructive'?'高风险':'写入',risk}
}
export function builtinReview(t:ToolRow){
 if(['discover','task_status','task_stream','nhc'].includes(t.toolName))return riskTier(t)==='read'?'read':null
 return ['bench_run','serving','clus_tool_schema'].includes(t.toolName)?'action':null
}
export function toolDraft(c:ConnectionRow,t:ToolRow):ScopeDraft{
 const risk=riskTier(t)
 const mode:ScopeDraft['mode']=t.mode==='manual_debug_only'?'manual_debug_only':risk==='read'&&t.mode==='read_only'?'read_only':t.mode==='confirmed'?'confirmed':(risk==='read'?'read_only':'confirmed')
 return {connectionId:c.connectionId,revision:c.revision,toolName:t.toolName,digest:t.digest,authorized:t.authorized,ordinary:t.ordinary,mode}
}
export function scopeCurrent(c:ConnectionRow|undefined,d:ScopeDraft){
 const t=c?.tools.find(x=>x.toolName===d.toolName)
 return !!c&&!!t&&c.revision===d.revision&&t.digest===d.digest&&(!d.authorized||toolEligibility(c,t).allowed)
}
/** True when either SSH hop is stored without any host-identity check, so the risk stays visible. */
export function unverifiedHost(c:ConnectionConfig){
 return c.transport==='ssh_stdio'&&(c.target.hostKeyCheck===false||c.jump?.hostKeyCheck===false)
}
export function connectionHealth(row:ConnectionRow):{tone:TagTone;label:string;detail?:string|undefined}{
 if(!row.enabled)return {tone:'neutral',label:'已停用'}
 if(row.handshakeState==='drifted')return {tone:'warning',label:'定义变更 · 待复核',detail:row.lastCheckError}
 if(row.lastCheckError)return {tone:'danger',label:row.handshakeState==='healthy'?'曾握手成功 · 最近检查失败':'最近检查失败',detail:row.lastCheckError}
 if(row.handshakeState==='healthy')return {tone:'success',label:row.tools.length?'已握手 · 无漂移':'已握手 · 无可见工具'}
 if(row.handshakeState==='pending')return {tone:'neutral',label:'待握手 · 未授权'}
 return {tone:'danger',label:'连接异常',detail:'未记录上次失败原因，请点击「测试连接」重新检查。'}
}
export function configSummary(c:ConnectionConfig){
 const proxy=c.useSystemProxy?' · 系统代理':''
 if(c.transport==='stdio')return c.command+(c.args.length?' · '+c.args.length+' 个参数':'')+proxy
 if(c.transport==='ssh_stdio')return `${c.target.username}@${c.target.host}:${c.target.port} · ${c.command}`+proxy+(unverifiedHost(c)?' · 未校验主机身份':'')
 return c.url+proxy
}
export function message(error:unknown){
 const s=error instanceof Error?error.message:''
 const known=opsFailureMessage(s);if(known)return known
 if(/revision_conflict|session_busy|stale/u.test(s))return /session_busy/u.test(s)?'会话正在输出，扩大授权请等本轮结束后重试。':'服务配置已被修改。已保留草稿，请核对最新修订后再预检。'
 if(/preview_digest_mismatch/u.test(s))return '表单已更改，请重新离线预检。'
 if(/target_fingerprint/u.test(s))return '目标主机的 SHA256 指纹无效。请从可信渠道核对完整指纹。'
 if(/jump_fingerprint/u.test(s))return '跳板机的 SHA256 指纹无效。跳板机和目标主机须独立核验。'
 if(/known_hosts_required/u.test(s))return '请选择目标端各自可信的 known_hosts 绝对路径。'
 if(/jump_host_key_check_ack_required/u.test(s))return '跳板机：跳过主机密钥校验前必须勾选风险确认。不核验对方身份时，中间人、伪造主机或被替换的密钥都无法被发现。'
 if(/target_host_key_check_ack_required/u.test(s))return '目标主机：跳过主机密钥校验前必须勾选风险确认。不核验对方身份时，中间人、伪造主机或被替换的密钥都无法被发现。'
 if(/host_key|fingerprint|known_hosts/u.test(s))return '主机密钥不可信或不匹配。未连接，请核对目标与跳板机的信任依据，或显式选择跳过校验并确认风险。'
 if(/invalid_.*ssh_endpoint/u.test(s))return '主机名、SSH 用户名或端口填写不完整。'
 if(/absolute_path_required/u.test(s))return '请选择可执行文件或 known_hosts 的绝对路径。'
 if(/invalid_env_name/u.test(s))return '仅可填写环境变量名称，不能填写变量值。'
 if(/untrusted_http_endpoint/u.test(s))return '远端只接受 HTTPS 地址；仅本机回环允许 HTTP，且 URL 不得含凭据、查询或片段。'
 if(/credential|invalid_secret_value/u.test(s))return '认证凭据缺失或格式不对。请在专用凭据栏重新输入。'
 if(/invalid_name/u.test(s))return '请输入服务名称。'
 if(/schema|read_only_hint/u.test(s))return '工具定义或开放范围不符，未授权。请同步目录后重新核验。'
 if(/quarantine/u.test(s))return '正在恢复隔离，暂不能更改连接或授权。'
 if(/connection_referenced_by_benchmark_preview/u.test(s))return '该 MCP 服务已关联不可变的基准测试历史记录，暂不可直接删除；可先停用服务或通过重置全部数据清理。'
 if(/connection_has_pending_drafts/u.test(s))return '该 MCP 服务仍有待确认的计划草案，请先确认或取消后再删除。'
 if(/connection_in_use/u.test(s))return '该 MCP 服务仍有未结作业或设备发现扫描，暂不能删除。'
 if(/timeout|abort|transport/u.test(s))return '未得到连接确认，请先核对服务状态，再决定是否重试。'
 return '此操作暂未完成，请核对配置、连接状态和授权后重试。'
}
export const toolDomainTags=['discovery','configuration','benchmark','incident','delivery','general'] as const
export type ToolDomainTag=typeof toolDomainTags[number]
export const toolDomainLabels:Record<ToolDomainTag,string>={
 discovery:'发现域',configuration:'配置域',benchmark:'压测域',incident:'故障排查域',delivery:'交付域',general:'通用域',
}
export function toolDomainLabel(tag?:string|null){return toolDomainLabels[(tag??'general') as ToolDomainTag]??'通用域'}
export type ToolDomainSourceLabel='人工指定'|'AI建议'|'规则识别'|'待分类'
export function toolDomainSourceLabel(row:Pick<ToolRow,'domainSource'|'domainTag'|'classifiedDigest'|'digest'>):ToolDomainSourceLabel{
 if(row.domainSource==='manual')return '人工指定'
 if(row.domainSource==='ai_sync')return 'AI建议'
 if(row.domainSource==='builtin'||row.domainSource==='heuristic')return '规则识别'
 return '待分类'
}
export function toolDomainChanged(row:Pick<ToolRow,'schemaChangedSinceManual'|'domainSource'|'classifiedDigest'|'digest'>){
 return row.schemaChangedSinceManual===true||(row.domainSource==='manual'&&!!row.classifiedDigest&&row.classifiedDigest!==row.digest)
}
export const internalLedgerToolDefs=[
 {name:'cluskit_ledger_query_assets',title:'查询统一资源台账',description:'查询统一资源台账（节点、POD、机柜等资产事实与手工备注）'},
 {name:'cluskit_ledger_query_config',title:'查询配置实测缓存与差异',description:'查询本地配置实测缓存与模板差异'},
 {name:'cluskit_ledger_query_topology',title:'查询集群物理与逻辑拓扑',description:'查询集群物理与逻辑拓扑关系'},
 {name:'cluskit_ops_list_recent_tasks',title:'查看最近运维任务结论与报告',description:'查看最近运维任务结论与报告'},
] as const
export interface InternalLedgerToolView{name:string;description:string;enabled:boolean;readOnly:true;title?:string}
