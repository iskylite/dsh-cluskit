import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,CodeBlock,JsonTree,type JsonTreeLabels,useClipboardCopy,IconPlusOutlineRegular,Modal,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDisclosure} from './ops-content-controls.tsx'
import type {ActionAuthorityState,ActionBindingDefinition} from '@cluskit/plugin-ops-store'
import {BenchmarkOwnerRequest as OwnerRequest} from './benchmark-draft.tsx'
import {NhcSourceControl} from './settings-nhc.tsx'
import {DshSelect} from './dsh-select.tsx'
import {catalogDiff,groupTools,toolPurpose,toolSummary} from './mcp-catalog.ts'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {ConnectionConfig} from '@cluskit/plugin-ops-mcp'
import {builtinReview,configSummary,connectionHealth,emptyDraft,fromConnection,makeSave,message,publicDraft,scopeCurrent,stamp,toolDraft,toolEligibility,unverifiedHost,
 type ConnectionRow,type Draft,type EndpointDraft,type ScopeDraft,type SecretField,type ToolRow} from './settings-mcp-model.ts'
import './settings-mcp.css'

type Method='list'|'preview'|'save'|'setEnabled'|'setOrdinaryAccess'|'remove'|'handshake'|'syncTools'|'saveToolScope'|'reviewToolSemantics'|'reviewBenchmarkAction'|'debug'
type Invoke=<T>(method:Method,request?:object,signal?:AbortSignal)=>Promise<T>
function mcpInvoke(connection:ConnectionHandle):Invoke{
 return async<T,>(method:Method,request?:object,signal?:AbortSignal)=>{
  const r=await connection.rpc.call('/api','cluskit.mcp/'+method,{args:request===undefined?{}:{request}},signal)
  if(!r.ok){const e=r.error as {code?:unknown;message?:unknown};throw Error([e.code,e.message].filter(x=>typeof x==='string').join(' ').slice(0,2400))}
  return r.value as T
 }
}
const labels:Record<Draft['transport'],string>={stdio:'本地 Stdio',ssh_stdio:'远程 Stdio (SSH)',http:'HTTP / SSE'}
const scopeKey=(s:{connectionId:string;toolName:string})=>JSON.stringify([s.connectionId,s.toolName])
const authOptions=[{value:'agent',label:'SSH Agent'},{value:'password',label:'密码认证'},{value:'private_key',label:'私钥认证'}] as const
const trustOptions=[{value:'fingerprint',label:'SHA256 指纹校验'},{value:'knownHosts',label:'严格 known_hosts 文件'},{value:'none',label:'跳过主机密钥校验（不安全）'}] as const
const httpOptions=[{value:'streamable_http',label:'Streamable HTTP'},{value:'http_sse',label:'HTTP SSE（兼容旧端）'}] as const
const credentialOptions=[{value:'none',label:'不使用'},{value:'env',label:'读取宿主环境变量'},{value:'stored',label:'加密保存'}] as const
function TextField({label,value,onValue,placeholder,type='text'}:{label:string;value:string;onValue:(v:string)=>void;placeholder?:string;type?:string}){
 return <label className="ckm-field"><span>{label}</span><SettingsInput type={type} value={value} placeholder={placeholder} onChange={e=>onValue(e.currentTarget.value)} spellCheck={false} autoCapitalize="off"/></label>
}
function Area({label,value,onValue,placeholder}:{label:string;value:string;onValue:(v:string)=>void;placeholder?:string}){
 return <label className="ckm-field"><span>{label}</span><SettingsTextarea rows={3} value={value} placeholder={placeholder} onChange={e=>onValue(e.currentTarget.value)} spellCheck={false}/></label>
}
function Dialog({title,onClose,busy,children,footer}:{title:string;onClose:()=>void;busy?:boolean;children:ReactNode;footer:ReactNode}){
 return <Modal open title={title} closeLabel="关闭对话框" className="ckm ckm-dialog" shortcutModal="cluskit-mcp"
  footer={footer} onClose={()=>{if(!busy)onClose()}}>
  {children}
 </Modal>
}
function Secret({name,label,area,existing}:{name:SecretField;label:string;area?:boolean;existing?:boolean}){
 const place=existing?'已保存的凭据不会回填；留空仅在配置未变时沿用':'仅在确认登记时送往宿主机加密保存'
 return <label className="ckm-field"><span>{label}</span>{area?
  <SettingsTextarea name={name} rows={3} autoComplete="off" spellCheck={false} placeholder={place} data-secret/>:
  <SettingsInput name={name} type="password" autoComplete="new-password" placeholder={place} data-secret/>}</label>
}
function EndpointFields({prefix,e,onValue,existing,disabled}:{prefix:'target'|'jump';e:EndpointDraft;onValue:(n:EndpointDraft)=>void;existing:boolean;disabled:boolean}){
 const title=prefix==='target'?'SSH 目标主机与可信核验':'SSH 跳板机与可信核验'
 const name=prefix==='target'?'目标主机':'跳板机'
 const set=<K extends keyof EndpointDraft,>(k:K)=>(v:EndpointDraft[K])=>onValue({...e,[k]:v})
 return <fieldset className="ckm-endpoint" data-testid={'mcp-'+prefix+'-fields'}>
  <legend>{title}</legend>
  <div className="ckm-fields ckm-three">
   <TextField label={name} value={e.host} onValue={set('host')} placeholder={prefix==='target'?'node.example':'bastion.example'}/>
   <TextField label={name+'端口'} value={e.port} onValue={set('port')} type="number" placeholder="22"/>
   <TextField label={name+'用户名'} value={e.username} onValue={set('username')}/>
  </div>
  <div className="ckm-fields ckm-two">
   <div className="ckm-field"><span>{name}认证方式</span><DshSelect label={name+'认证方式'} value={e.auth} options={authOptions} disabled={disabled} onChange={set('auth')}/></div>
   <div className="ckm-field"><span>{name}密钥核验</span><DshSelect label={name+'密钥核验'} value={e.trust} options={trustOptions} disabled={disabled} onChange={set('trust')}/></div>
  </div>
  {e.trust==='fingerprint'&&<TextField label={name+' SHA256 指纹'} value={e.fingerprint} onValue={set('fingerprint')} placeholder="SHA256:…（完整指纹）"/>}
  {e.trust==='knownHosts'&&<TextField label={name+' known_hosts 绝对路径'} value={e.knownHosts} onValue={set('knownHosts')} placeholder="/home/you/.ssh/known_hosts"/>}
  {e.trust==='none'&&<div className="ckm-risk" data-testid={'mcp-'+prefix+'-unverified'}>
   <p className="ckm-risk-text">不核验对方身份：无法发现中间人、伪造主机或被替换的密钥，密码、私钥与命令可能被截获。仅限隔离实验网或临时排障；能从可信渠道核对时，请改用 SHA256 指纹或严格 known_hosts。</p>
   <Checkbox className="ckm-risk-ack" checked={e.insecureAck} disabled={disabled} label={name+'跳过主机密钥校验（我已知悉中间人风险）'} onChange={set('insecureAck')}/>
  </div>}
  {e.auth==='password'&&<Secret name={prefix==='target'?'targetPassword':'jumpPassword'} label={name+'密码'} existing={existing}/>}
  {e.auth==='private_key'&&<>
   <Secret name={prefix==='target'?'targetPrivateKey':'jumpPrivateKey'} label={name+'私钥正文'} existing={existing} area/>
   <Secret name={prefix==='target'?'targetPassphrase':'jumpPassphrase'} label={name+'私钥口令（可选）'} existing={existing}/>
  </>}
 </fieldset>
}

function Edit({base,invoke,refresh,onSaved,onClose}:{base?:ConnectionRow;invoke:Invoke;refresh:()=>Promise<ConnectionRow[]|undefined>;onSaved:()=>void;onClose:()=>void}){
 const [anchor,setAnchor]=useState(base),[draft,setDraft]=useState(()=>fromConnection(base)),[checked,setChecked]=useState<{stamp:string;config:ConnectionConfig;digest:string}>()
 const [latest,setLatest]=useState<ConnectionRow>(),[conflict,setConflict]=useState(false)
 const [busy,setBusy]=useState<'checking'|'saving'|null>(null),[feedback,setFeedback]=useState(''),[confirmed,setConfirmed]=useState(false)
 const formId=useId()
 const form=useRef<HTMLFormElement>(null),alive=useRef(true),flight=useRef<AbortController|undefined>(undefined)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false;flight.current?.abort()}},[])
 const set=<K extends keyof Draft,>(k:K)=>(v:Draft[K])=>{setDraft(d=>({...d,[k]:v}));setChecked(undefined);setFeedback('');setConfirmed(false)}
 const clearCredentials=()=>form.current?.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[data-secret]').forEach(el=>{el.value=''})
 async function check(){
  if(flight.current)return
  setFeedback('');setChecked(undefined)
  const controller=new AbortController();flight.current=controller;setBusy('checking')
  try{
   const current=publicDraft(draft),receipt=await invoke<{config:ConnectionConfig;digest:string}>('preview',{config:current.config},controller.signal)
   if(!controller.signal.aborted&&alive.current)setChecked({...receipt,stamp:stamp(current)})
  }catch(e){if(!controller.signal.aborted&&alive.current)setFeedback(message(e))}
  finally{if(flight.current===controller){flight.current=undefined;if(alive.current)setBusy(null)}}
 }
 async function save(){
  if(!checked||flight.current||conflict)return
  const controller=new AbortController();flight.current=controller;setBusy('saving');setFeedback('')
  try{
   const secret=(n:SecretField)=>{
    const field=form.current?.elements.namedItem(n)
    // Read only the selected credential at explicit Save. No React state,
    // preflight record, localStorage or whole-form serialization contains it.
    return field instanceof HTMLInputElement||field instanceof HTMLTextAreaElement?field.value:''
   }
   const request=makeSave(draft,checked,anchor,secret)
   clearCredentials()
   await invoke('save',request,controller.signal)
   if(controller.signal.aborted||!alive.current)return
   setConfirmed(true)
   onSaved()
   await refresh()
   if(alive.current)onClose()
  }catch(e){
   if(controller.signal.aborted||!alive.current)return
   setFeedback(message(e))
   if(e instanceof Error&&/revision_conflict/u.test(e.message)&&anchor){
    setChecked(undefined);setConflict(true)
    const rows=await refresh()
    if(alive.current)setLatest(rows?.find(r=>r.connectionId===anchor.connectionId))
    clearCredentials()
   }
  }finally{if(flight.current===controller){flight.current=undefined;if(alive.current)setBusy(null)}}
 }
 const onDismiss=()=>{clearCredentials();onClose()}
 return <Dialog title={base?'编辑受控 MCP 服务':'新增受控 MCP 服务'} onClose={onDismiss} busy={busy!==null} footer={
  <div className="ckm-actions">
    <Button variant="outline" onClick={onDismiss} disabled={busy!==null}>取消</Button>
    <Button variant="outline" onClick={()=>void check()} disabled={busy!==null||conflict||confirmed}>{busy==='checking'?'预检中…':'离线预检（不连接）'}</Button>
    <Button type="submit" form={formId} variant="primary" disabled={!checked||busy!==null||conflict||confirmed}>{busy==='saving'?'登记中…':'确认登记（待握手）'}</Button>
   </div>
 }>
  <form id={formId} ref={form} autoComplete="off" noValidate onSubmit={e=>{e.preventDefault();if(checked)void save();else void check()}}>
   <div className="ckm-dialog-body">
    {anchor&&<p className="ckm-help">保存配置后须重新握手，并重新确认现有的逐工具授权。</p>}
    <fieldset disabled={busy!==null||confirmed} className="ckm-reset">
     <TextField label="服务名称（工具命名空间前缀）" value={draft.name} onValue={set('name')}/>
     <fieldset className="ckm-transport"><legend>连接传输协议</legend>
      <DshSelect label="连接传输协议" value={draft.transport} disabled={busy!==null||confirmed}
       options={(Object.keys(labels) as Draft['transport'][]).map(value=>({value,label:labels[value]}))}
       onChange={value=>{clearCredentials();set('transport')(value)}}/>
     </fieldset>
     <Checkbox checked={draft.useSystemProxy} disabled={busy!==null||confirmed} onChange={set('useSystemProxy')} label="使用系统代理"/>
     {draft.useSystemProxy&&draft.transport==='stdio'&&<p className="ckm-help">仅向子进程传入代理环境变量，是否使用由程序决定。</p>}
     {draft.useSystemProxy&&draft.transport==='ssh_stdio'&&draft.jumpEnabled&&<p className="ckm-help">仅连接跳板机时使用系统代理。</p>}
     {draft.transport==='ssh_stdio'&&<>
      <EndpointFields prefix="target" e={draft.target} onValue={set('target')} existing={!!anchor} disabled={busy!==null||confirmed}/>
      <Checkbox checked={draft.jumpEnabled} disabled={busy!==null||confirmed} onChange={set('jumpEnabled')} label="启用 SSH 跳板机（可选）"/>
      {draft.jumpEnabled&&<EndpointFields prefix="jump" e={draft.jump} onValue={set('jump')} existing={!!anchor} disabled={busy!==null||confirmed}/>}
      <p className="ckm-help">目标与跳板各自核验：SHA256 指纹、严格 known_hosts，或显式跳过并确认风险。known_hosts 路径位于运行 Cluskit 的主机。远程 Stdio 不转发本地环境变量，请在受控远端服务配置中设置。</p>
     </>}
     {(draft.transport==='stdio'||draft.transport==='ssh_stdio')&&<>
      <TextField label={draft.transport==='stdio'?'本地可执行文件绝对路径':'远端可执行文件绝对路径'} value={draft.command} onValue={set('command')} placeholder={draft.transport==='stdio'?'/path/to/tool':'/opt/cluskit/bin/clusmcp'}/>
      <Area label="参数（每行一个，空行是空参数）" value={draft.args} onValue={set('args')} placeholder="--domains=clusconf"/>
      {draft.transport==='stdio'&&<>
       <TextField label="环境变量白名单（只填名称）" value={draft.env} onValue={set('env')} placeholder="CLUSKIT_TOKEN, CLUSKIT_READONLY_PROFILE"/>
       <p className="ckm-help">本地进程以宿主账户运行，不是进程沙箱。登记时不启动，只在明确测试连接或同步工具时启动。</p>
      </>}
     </>}
     {draft.transport==='http'&&<>
      <div className="ckm-fields ckm-two">
       <div className="ckm-field"><span>HTTP 握手方式</span><DshSelect label="HTTP 握手方式" value={draft.httpMode} options={httpOptions} disabled={busy!==null||confirmed} onChange={set('httpMode')}/></div>
       <div className="ckm-field"><span>Bearer 凭据来源</span><DshSelect label="Bearer 凭据来源" value={draft.bearer} options={credentialOptions} disabled={busy!==null||confirmed}
        onChange={value=>{clearCredentials();set('bearer')(value)}}/></div>
      </div>
      <TextField label="服务端 URL" value={draft.url} onValue={set('url')} placeholder="https://mcp.example/mcp"/>
      {draft.bearer==='env'&&<TextField label="Bearer 环境变量名" value={draft.bearerEnv} onValue={set('bearerEnv')} placeholder="CLUSKIT_TOKEN"/>}
      {draft.bearer==='stored'&&<Secret name="bearer" label="Bearer 凭据" existing={!!anchor}/>}
      <p className="ckm-help">远端只接受 HTTPS。MCP 的 SSE 不会接入浏览器的会话事件通道。</p>
     </>}
    </fieldset>
    {checked&&<p className="ckm-note" role="status">离线预检通过。没有启动程序或连接服务，尚无任何授权。</p>}
    {feedback&&<p className="ckm-alert" role="alert">{feedback}</p>}
    {conflict&&<section className="ckm-conflict" aria-label="连接配置冲突">
     <strong>你的草稿已保留，凭据请重新输入。</strong>
     {latest?<><dl><dt>开始编辑时的修订</dt><dd>{anchor?.revision}</dd><dt>服务最新修订</dt><dd>{latest.revision}</dd><dt>服务端配置</dt><dd>{latest.name} · {configSummary(latest.config)}</dd><dt>你的草稿</dt><dd>{draft.name||'未命名'} · {labels[draft.transport]}</dd></dl>
       <Button variant="outline" disabled={busy!==null} onClick={()=>{setAnchor(latest);setConflict(false);setLatest(undefined);setChecked(undefined);setFeedback('已选用最新修订为基础，草稿未覆盖。请重新预检再确认。')}}>保留草稿，按最新修订重新预检</Button></>:
       <p>无法取回最新修订。请关闭此表单并刷新列表；不会自动提交。</p>}
    </section>}
   </div>
  </form>
 </Dialog>
}
const jsonLabels:JsonTreeLabels={
 copyValue:'复制值',copyJson:'复制 JSON',copyPath:'复制路径',copyPrettyJson:'复制格式化 JSON',copyCompactJson:'复制紧凑 JSON',
 copied:'已复制',copyFailed:'复制失败',collapseNode:'折叠节点',expandNode:'展开节点',copyButtonTitle:action=>action,
}
// Input schemas already arrive as structured data. JsonBlock truncates after 20,000
// characters, so use JsonTree's expandable values and whole-object copy instead.
export function McpSchema({schema}:{schema:unknown}){
 const wrap=useRef(true)
 if(schema===undefined)return null
 return schema!==null&&typeof schema==='object'?
  <JsonTree className="ckm-json" data={schema} label="工具参数定义" labels={jsonLabels} copyable
   stringWrapping={{label:'自动换行',getDefault:()=>wrap.current,setDefault:value=>{wrap.current=value}}}/>:
  <div className="ckm-json" aria-label="工具参数定义"><CodeBlock code={JSON.stringify(schema)} copyLabel="复制" copiedLabel="已复制"/></div>
}
export function McpDebugPreview({result}:{result:{preview:string;truncated:boolean}}){
 // The redacted reply may be partial or contain repeated keys / non-JS integers.
 // Never parse it. CodeBlock trims one display LF; copy the actual wire string.
 const {copied,onCopy}=useClipboardCopy(result.preview)
 return <>
  <div role="status" className="ckm-json" aria-label="已脱敏试调结果">
   <CodeBlock code={result.preview+'\n'} diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
  </div>
  {result.truncated&&<p className="ckm-help">结果较长，这里只展示脱敏后的预览。</p>}
  <Button variant="outline" onClick={onCopy}>{copied?'已复制':'复制已脱敏结果'}</Button>
 </>
}
function Debug({connection,tool,invoke,onClose}:{connection:ConnectionRow;tool:ToolRow;invoke:Invoke;onClose:()=>void}){
 const [args,setArgs]=useState('{}'),[result,setResult]=useState<{preview:string;truncated:boolean}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const flight=useRef<AbortController|undefined>(undefined)
 useEffect(()=>()=>flight.current?.abort(),[])
 async function run(){
  if(flight.current)return
  setError('');setResult(undefined)
  let input:unknown
  try{input=JSON.parse(args);if(!input||typeof input!=='object'||Array.isArray(input)||new TextEncoder().encode(args).length>65536)throw Error()}
  catch{setError('请输入 64 KiB 以内的 JSON 对象。');return}
  const execution=new AbortController();flight.current=execution;setBusy(true)
  try{const r=await invoke<{preview:string;truncated:boolean}>('debug',{connectionId:connection.connectionId,revision:connection.revision,toolName:tool.toolName,digest:tool.digest,args:input},execution.signal)
   if(!execution.signal.aborted)setResult(r)}
  catch(e){if(!execution.signal.aborted)setError(message(e))}
  finally{if(flight.current===execution){flight.current=undefined;if(!execution.signal.aborted)setBusy(false)}}
 }
 return <Dialog title={'只读试调 · '+tool.toolName} onClose={onClose} busy={busy} footer={
  <div className="ckm-actions"><Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button><Button variant="primary" disabled={busy} onClick={()=>void run()}>{busy?'调用中…':'运行只读试调'}</Button></div>
 }>
  <div className="ckm-dialog-body">
   <p className="ckm-help">按此时已核验的工具定义调用。结果由网关脱敏，不更改授权。请勿在参数中填写密码或令牌。</p>
   <McpSchema schema={tool.inputSchema}/>
   <Area label="试调参数（JSON 对象）" value={args} onValue={setArgs}/>
   {error&&<p className="ckm-alert" role="alert">{error}</p>}
   {result&&<McpDebugPreview result={result}/>}
  </div>
 </Dialog>
}

function ToolDetails({row,tool,onClose}:{row:ConnectionRow;tool:ToolRow;onClose:()=>void}){
 return <Dialog title={'工具详情 · '+tool.toolName} onClose={onClose} footer={
  <div className="ckm-actions"><Button variant="outline" onClick={onClose}>关闭</Button></div>
 }>
  <div className="ckm-dialog-body">
   <p>{row.name} · {toolPurpose(tool.toolName)||tool.toolName}</p>
   {tool.description&&<p className="ckm-help">{tool.description}</p>}
   <p className="ckm-help">注解：{tool.destructiveHint?'破坏性':tool.readOnlyHint?'只读':'写入或未声明'} · 摘要 {tool.digest.slice(0,16)}…</p>
   <McpSchema schema={tool.inputSchema}/>
  </div>
 </Dialog>
}

type SyncReport={revision:number;diff:ReturnType<typeof catalogDiff>}
function SyncResult({diff}:{diff:SyncReport['diff']}){
 const changes=[['新增',diff.added],['更新',diff.updated],['移除',diff.removed]] as const
 const total=diff.added.length+diff.updated.length+diff.unchanged.length
 return <div className="ckm-note" aria-live="polite">
  <strong>同步完成，共 {total} 个工具</strong>
  <p>{changes.map(([label,names])=>label+' '+names.length).join(' · ')} · 未变化 {diff.unchanged.length}</p>
  {changes.some(([,names])=>names.length>0)&&<SettingsDisclosure title="查看变更清单">
   {changes.map(([label,names])=>names.length>0&&<p key={label}>{label} · {names.join('、')}</p>)}
  </SettingsDisclosure>}
 </div>
}
function assistantAccess(row:ConnectionRow,t:ToolRow){
 return toolEligibility(row,t).allowed&&t.authorized&&t.mode!=='manual_debug_only'
}
function ordinaryAccess(row:ConnectionRow,t:ToolRow){
 return assistantAccess(row,t)&&row.exposeToNormalSession&&t.ordinary
}
function SemanticReview({row,tool,connection,invoke,onSaved,onClose}:{row:ConnectionRow;tool:ToolRow;connection:ConnectionHandle;invoke:Invoke;onSaved:()=>void;onClose:()=>void}){
 const [effect,setEffect]=useState(''),[action,setAction]=useState(tool.toolName)
 const [identity,setIdentity]=useState<{sessionId:string;revision:number}>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[needsAssistant,setNeedsAssistant]=useState(false),[activating,setActivating]=useState(false)
 const [bindings,setBindings]=useState<ActionAuthorityState['bindings']>([])
 const [servingPreview,setServingPreview]=useState<{definition:ActionBindingDefinition;previewDigest:string}|null>(null),[previewing,setPreviewing]=useState(false)
 const servingRequest=useRef(new OwnerRequest<Record<string,unknown>>())
 const serving=effect==='serving_online'||effect==='serving_offline',servingKind=effect==='serving_online'?'online':'offline',frozen=servingRequest.current.pending
 const life=useRef<AbortController|undefined>(undefined),request=useRef<{body:string;key:string}|undefined>(undefined),formId=useId()
 const loadIdentity=useCallback(async(signal:AbortSignal)=>{
  try{
   const r=await connection.rpc.call('/api','cluskit.ui/state',{args:{request:{}}},signal)
   if(signal.aborted)return
   const state=r.ok?r.value as {assistantSessionId?:string;bindingRevision?:number}:undefined
   if(!state?.assistantSessionId||!state.bindingRevision){
    setNeedsAssistant(true);setError('请先打开或初始化运维助手，再审核工具。');return
   }
   const reviewed=await connection.rpc.call('/api','cluskit.ui/assistantActions',{args:{request:{sessionId:state.assistantSessionId}}},signal)
   if(signal.aborted)return
   if(!reviewed.ok){setError('已有审核记录未能读取，请重新打开审核。');return}
   setNeedsAssistant(false);setError('')
   setBindings((reviewed.value as ActionAuthorityState).bindings)
   setIdentity({sessionId:state.assistantSessionId,revision:state.bindingRevision})
  }catch{if(!signal.aborted)setError('当前助手身份未确认，请重新打开审核。')}
 },[connection])
 useEffect(()=>{const c=new AbortController();life.current=c;void loadIdentity(c.signal);return ()=>c.abort()},[loadIdentity])
 const activateAssistant=async()=>{
  if(activating||busy||!life.current)return
  setActivating(true);setError('')
  try{
   const opened=await connection.rpc.call('/api','cluskit.ui/openAssistant',{args:{request:{}}},life.current.signal)
   if(life.current.signal.aborted)return
   if(!opened.ok){setError('运维助手初始化未完成，请先从侧栏打开「运维助手」后再审核。');return}
   await loadIdentity(life.current.signal)
  }catch(e){if(!life.current?.signal.aborted)setError(message(e))}
  finally{if(!life.current?.signal.aborted)setActivating(false)}
 }
 useEffect(()=>{
  if(frozen)return
  setServingPreview(null)
  if(!serving)return
  const c=new AbortController();setPreviewing(true)
  void connection.rpc.call('/api','cluskit.serving/bindingPreview',{args:{request:{connectionId:row.connectionId,revision:row.revision,kind:servingKind}}},c.signal).then(r=>{
   if(c.signal.aborted)return
   if(!r.ok){setError('服务能力定义未能核对，请检查连接或同步定义。');return}
   setServingPreview(r.value as {definition:ActionBindingDefinition;previewDigest:string})
  },()=>{if(!c.signal.aborted)setError('服务能力预演未确认，尚未发布。')}).finally(()=>{if(!c.signal.aborted)setPreviewing(false)})
  return()=>c.abort()
 },[connection,row.connectionId,row.revision,serving,servingKind,frozen])
 const submit=async()=>{
  if(!identity||busy)return
  if(serving){
   if(!frozen&&!servingPreview){setError('请先取得服务能力预演。');return}
   const definition=servingPreview?.definition,existing=bindings.find(item=>item.definition.action===definition?.action&&item.definition.providerId==='mcp:'+row.connectionId&&item.definition.toolName===definition?.toolName)
   const original=servingRequest.current.capture({sessionId:identity.sessionId,connectionId:row.connectionId,revision:row.revision,kind:servingKind,expectedBindingRevision:identity.revision,expectedRevision:existing?.revision??0,...existing?{bindingId:existing.bindingRef.bindingId}:{},expectedPreviewDigest:servingPreview?.previewDigest})
   setBusy(true);setError('')
   try{
    const response=await connection.rpc.call('/api','cluskit.serving/bindingReview',{args:{request:original}},life.current?.signal)
    if(!response.ok)throw Error([response.error.code,response.error.message].filter(value=>typeof value==='string').join(' '))
    servingRequest.current.clear()
    if(!life.current?.signal.aborted){onSaved();onClose()}
   }catch(e){if(!life.current?.signal.aborted)setError(message(e))}
   finally{if(!life.current?.signal.aborted)setBusy(false)}
   return
  }
  if(!['read','benchmark'].includes(effect)){setError('请选择实际影响。');return}
  const existing=bindings.find(item=>item.definition.action===action&&item.definition.providerId==='mcp:'+row.connectionId&&item.definition.toolName===(effect==='benchmark'?'bench_run':tool.toolName))
  const body=JSON.stringify({connectionId:row.connectionId,revision:row.revision,...effect==='benchmark'?{}:{toolName:tool.toolName,digest:tool.digest},sessionId:identity.sessionId,expectedBindingRevision:identity.revision,
   expectedRevision:existing?.revision??0,...existing?{bindingId:existing.bindingRef.bindingId}:{},...effect==='benchmark'?{}:{effect},action})
  if(request.current?.body!==body)request.current={body,key:crypto.randomUUID()}
  setBusy(true);setError('')
  try{await invoke(effect==='benchmark'?'reviewBenchmarkAction':'reviewToolSemantics',{...JSON.parse(body),requestKey:request.current.key},life.current?.signal)
   if(!life.current?.signal.aborted){onSaved();onClose()}
  }catch(e){if(!life.current?.signal.aborted)setError(message(e))}
  finally{if(!life.current?.signal.aborted)setBusy(false)}
 }
 return <Dialog title="审核工具语义" onClose={onClose} busy={busy||activating} footer={
  <div className="ckm-actions"><Button type="button" variant="outline" disabled={busy||activating} onClick={onClose}>取消</Button><Button type="submit" form={formId} variant="primary" disabled={busy||activating||!identity}>{busy?'正在发布…':'确认审核并发布能力'}</Button></div>
 }>
  <form id={formId} method="post" aria-label="工具语义审核" onSubmit={e=>{e.preventDefault();void submit()}} aria-busy={busy||activating}>
   {needsAssistant&&!identity&&<div className="ckm-alert" role="alert"><p>当前尚未初始化运维助手，因此还不能保存能力审核。初始化助手不会发送模型请求，也不会启用任何工具权限。</p>
    <Button type="button" size="sm" variant="outline" disabled={busy||activating} onClick={()=>void activateAssistant()}>{activating?'正在初始化…':'立即初始化运维助手'}</Button></div>}
   {error&&!needsAssistant&&<p className="ckm-alert" role="status">{error}</p>}
   <p>{row.name} · {tool.toolName}</p>
   {tool.description&&<p className="ckm-help">服务提供的说明 · {tool.description}</p>}
   <p>审核整个工具及全部参数范围。提供方提示仅供参考，发布能力不会启动设备动作。</p>
   <p>提供方提示：{tool.destructiveHint?'破坏性':tool.readOnlyHint?'只读':'写入或未声明'}。</p>
   <div className="ckm-fields"><label className="ckm-field"><span>实际影响</span><DshSelect label="实际影响" value={effect} options={builtinReview(tool)==='read'?[{value:'read',label:'整个工具只读取证'}]:[{value:'benchmark',label:'Cluskit 基准测试，二次确认'},{value:'serving_online',label:'Slurm 节点服务准入，二次确认'},{value:'serving_offline',label:'Slurm 节点摘流量，二次确认'}]} disabled={busy||frozen} onChange={v=>{setEffect(v);setError('')}}/></label>
    <label className="ckm-field"><span>能力名称</span><SettingsInput name="action" value={serving?'serving.'+servingKind:action} maxLength={120} required readOnly={busy||serving||frozen} onChange={e=>setAction(e.currentTarget.value)}/></label>
    {effect==='benchmark'&&<p>将固定基准测试调用与原键查证。取消能力以发布后的审核记录为准；取消回执不代表退出，质量验收与回滚仍须独立核对。</p>}
    {serving&&<p>{previewing?'正在核对原生服务接口定义…':'将固定 Slurm 节点接口、原请求键和独立状态查证。实际动作须经交付计划预演与双确认；业务探针和稳定窗口另行核验。'}</p>}
   </div>
   <OpsDisclosure title="参数与审核依据"><McpSchema schema={serving?servingPreview?.definition.inputSchema:tool.inputSchema}/><p>定义：{serving?servingPreview?.definition.toolDigest??'尚未确认':tool.digest}</p></OpsDisclosure>
   {error&&<p className="ckm-alert" role="status">{error}</p>}
  </form>
 </Dialog>
}

export function McpSettings({connection,connectionId}:{connection:ConnectionHandle;connectionId?:string}){
 const invoke=useCallback<Invoke>((...args)=>mcpInvoke(connection)(...args),[connection])
 const [reports,setReports]=useState<Record<string,SyncReport>>({})
 const [rows,setRows]=useState<ConnectionRow[]|undefined>(),[error,setError]=useState(''),[note,setNote]=useState('')
 const [edit,setEdit]=useState<{base?:ConnectionRow}>(),[debug,setDebug]=useState<{row:ConnectionRow;tool:ToolRow}>(),[review,setReview]=useState<{row:ConnectionRow;tool:ToolRow}>(),[inspect,setInspect]=useState<{row:ConnectionRow;tool:ToolRow}>(),[removeTarget,setRemoveTarget]=useState<ConnectionRow>()
 const [busy,setBusy]=useState(''),[scopes,setScopes]=useState<Record<string,ScopeDraft>>({}),[ordinaryConns,setOrdinaryConns]=useState<Record<string,{revision:number;enabled:boolean}>>({}),[scopeConflicts,setScopeConflicts]=useState<ReadonlySet<string>>(()=>new Set())
 const current=useRef<AbortController|undefined>(undefined),mutation=useRef<AbortController|undefined>(undefined)
 const refresh=useCallback(async()=>{
  current.current?.abort()
  const c=new AbortController();current.current=c
  try{const got=await invoke<ConnectionRow[]>('list',undefined,c.signal);if(!c.signal.aborted)setRows(got);return c.signal.aborted?undefined:got}
  catch(e){if(!c.signal.aborted)setError(message(e));return undefined}
 },[invoke])
 useEffect(()=>{void refresh();return ()=>{current.current?.abort();mutation.current?.abort()}},[refresh])
 const [organizing,setOrganizing]=useState(false)
 async function organize(row:ConnectionRow){
  setOrganizing(true)
  try{
   const response=await connection.rpc.call('/api','cluskit.ui/organizeMcpDisplay',{args:{request:{connectionId:row.connectionId,revision:row.revision}}})
   if(!response.ok||!response.value)return
   const updated=await invoke<ConnectionRow[]>('list')
   const fresh=updated.find(c=>c.connectionId===row.connectionId&&c.revision===row.revision)
   if(!fresh)return
   const displays=new Map(fresh.tools.map(t=>[t.toolName,t.display]))
   setRows(old=>old?.map(c=>c.connectionId!==row.connectionId||c.revision!==row.revision?c:{...c,tools:c.tools.map(t=>{
    const display=displays.get(t.toolName)
    return display?.digest===t.digest?{...t,display}:t
   })}))
  }catch{/* Keep native descriptions if the optional request fails. */}
  finally{setOrganizing(false)}
 }
 async function toggleEnabled(row:ConnectionRow){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   const next=!row.enabled
   await invoke('setEnabled',{connectionId:row.connectionId,revision:row.revision,enabled:next},c.signal)
   if(c.signal.aborted)return
   await refresh()
   if(!c.signal.aborted)setNote(next?'已重新启用 MCP 服务（需重新测试连接并同步工具）。':'已停用 MCP 服务，所有会话暂停调用。')
  }catch(e){if(!c.signal.aborted)setError(message(e))}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setBusy('')}}
 }
 async function confirmRemove(row:ConnectionRow){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   await invoke('remove',{connectionId:row.connectionId,revision:row.revision},c.signal)
   if(c.signal.aborted)return
   setScopes(all=>Object.fromEntries(Object.entries(all).filter(([,d])=>d.connectionId!==row.connectionId)))
   setOrdinaryConns(all=>{const next={...all};delete next[row.connectionId];return next})
   setScopeConflicts(old=>new Set([...old].filter(id=>id!==row.connectionId)))
   setReports(prev=>{const next={...prev};delete next[row.connectionId];return next})
   setRemoveTarget(undefined)
   await refresh()
   if(!c.signal.aborted)setNote(`已删除 MCP 服务「${row.name}」，其凭据、工具目录与授权记录已清除。`)
  }catch(e){if(!c.signal.aborted){setRemoveTarget(undefined);setError(message(e))}}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setBusy('')}}
 }
 async function offlineCheck(row:ConnectionRow){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   const receipt=await invoke<{digest:string}>('preview',{config:row.config},c.signal)
   if(!c.signal.aborted)setNote(`「${row.name}」离线预检通过（摘要 ${receipt.digest.slice(0,10)}…），未启动或连接远端。`)
  }catch(e){if(!c.signal.aborted)setError(message(e))}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setBusy('')}}
 }
 async function remote(row:ConnectionRow,method:'handshake'|'syncTools'){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   setReports(prev=>{const next={...prev};delete next[row.connectionId];return next})
   const result=await invoke<{tools?:ToolRow[]}>(method,{connectionId:row.connectionId,revision:row.revision},c.signal)
   if(c.signal.aborted)return
   const updated=(await refresh())?.find(r=>r.connectionId===row.connectionId&&r.revision===row.revision)
   if(c.signal.aborted||!updated)return
   if(method==='handshake')setNote('连接测试完成。')
   else if(result.tools){
    const diff=catalogDiff(row.tools,result.tools)
    setReports(prev=>({...prev,[row.connectionId]:{revision:row.revision,diff}}))
   }
  }catch(e){
   if(c.signal.aborted)return
   const updated=(await refresh())?.find(r=>r.connectionId===row.connectionId&&r.revision===row.revision)
   if(!c.signal.aborted&&!updated?.lastCheckError)setError(message(e))
  }
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setBusy('')}}
 }
 function stageConnOrdinary(row:ConnectionRow,enabled:boolean){
  setOrdinaryConns(prev=>{
   const next={...prev}
   if(enabled===row.exposeToNormalSession)delete next[row.connectionId]
   else next[row.connectionId]={revision:row.revision,enabled}
   return next
  })
 }
 function stage(row:ConnectionRow,tool:ToolRow,patch:Partial<ScopeDraft>){
  const key=scopeKey({connectionId:row.connectionId,toolName:tool.toolName}),initial=toolDraft(row,tool)
  setScopes(all=>{
   const have=all[key]
   if(have&&!scopeCurrent(row,have))return all
   const next={...initial,...have,...patch}
   const res={...all}
   if(stamp(next)===stamp(initial))delete res[key]
   else res[key]=next
   return res
  })
 }
 function selectReadOnlyForOrdinary(row:ConnectionRow,enabled:boolean){
  for(const t of row.tools){
   const trust=toolEligibility(row,t)
   if(!trust.allowed)continue
   if(!enabled){
    stage(row,t,{ordinary:false})
   }else if(trust.risk==='read'){
    stage(row,t,{authorized:true,mode:'read_only',ordinary:true})
   }
  }
 }
 function discardDraft(row:ConnectionRow){
  setScopes(s=>Object.fromEntries(Object.entries(s).filter(([,d])=>d.connectionId!==row.connectionId)))
  setOrdinaryConns(s=>{const next={...s};delete next[row.connectionId];return next})
  setScopeConflicts(old=>new Set([...old].filter(id=>id!==row.connectionId)))
 }
 async function saveScopes(row:ConnectionRow){
  if(mutation.current)return
  const staged=Object.values(scopes).filter(d=>d.connectionId===row.connectionId)
  const connStaged=ordinaryConns[row.connectionId]
  const connDirty=!!connStaged&&connStaged.enabled!==row.exposeToNormalSession
  if(!staged.length&&!connDirty)return
  if(scopeConflicts.has(row.connectionId)||staged.some(d=>!scopeCurrent(row,d))||(connStaged&&connStaged.revision!==row.revision)){
   setError('连接或工具定义已变化。未提交审批，请清除此连接的旧策略草稿并重新核对。');return
  }
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  let saved=0
  try{
   const newest=(await refresh())?.find(r=>r.connectionId===row.connectionId)
   if(c.signal.aborted)return
   if((connDirty&&(!newest||newest.revision!==row.revision||newest.exposeToNormalSession!==row.exposeToNormalSession))||staged.some(d=>{
    const before=row.tools.find(t=>t.toolName===d.toolName),after=newest?.tools.find(t=>t.toolName===d.toolName)
    return !scopeCurrent(newest,d)||!before||!after||before.authorized!==after.authorized||before.ordinary!==after.ordinary||before.mode!==after.mode
   })){setScopeConflicts(old=>new Set([...old,row.connectionId]));setError('连接、工具定义或其他窗口的策略已变化。草稿未提交，请核对新状态后重新选择。');return}
   if(connDirty&&connStaged){
    await invoke('setOrdinaryAccess',{connectionId:row.connectionId,revision:row.revision,enabled:connStaged.enabled},c.signal)
    saved++
    if(c.signal.aborted)return
    setOrdinaryConns(all=>{const next={...all};delete next[row.connectionId];return next})
   }
   for(const d of staged){
    await invoke('saveToolScope',d,c.signal);saved++
    if(c.signal.aborted)return
    setScopes(all=>{const next={...all};delete next[scopeKey(d)];return next})
   }
   if(!c.signal.aborted)setNote('已保存 '+saved+' 项策略审批。')
  }catch(e){if(!c.signal.aborted)setError((saved?'已保存 '+saved+' 项，其余草稿已保留。':'')+message(e))}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted){await refresh();setBusy('')}}}
 }
 const highlight=useRef<HTMLDivElement>(null)
 useEffect(()=>{if(connectionId&&rows?.some(r=>r.connectionId===connectionId))highlight.current?.scrollIntoView({block:'nearest'})},[connectionId,rows])
 return <div className="ckm ckm-page" data-testid="settings-mcp-page">
  <div className="ckm-title"><div><h3>MCP 服务</h3>
   <p>{rows?.length===0?'暂无服务。登记前需离线预检，登记后不会自动连接。':'同步后默认接入运维助手，普通会话默认隔离，需在此审批开放。'}</p></div>
   <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13}/>} onClick={()=>setEdit({})} disabled={!!busy}>新增 MCP 服务</Button></div>
  {error&&<p className="ckm-alert" role="alert">{error} <Button variant="outline" onClick={()=>{setError('');void refresh()}}>刷新列表</Button></p>}
  {note&&<p className="ckm-note" role="status">{note}</p>}
  {rows===undefined&&!error&&<p role="status">正在读取 MCP 服务…</p>}
  {rows?.map(row=>{
   const changed=Object.values(scopes).filter(q=>q.connectionId===row.connectionId)
   const connStaged=ordinaryConns[row.connectionId]
   const connOrdinary=connStaged&&connStaged.revision===row.revision?connStaged.enabled:row.exposeToNormalSession
   const connDirty=!!connStaged&&connStaged.revision===row.revision&&connStaged.enabled!==row.exposeToNormalSession
   const stale=scopeConflicts.has(row.connectionId)||changed.some(q=>!scopeCurrent(row,q))||(!!connStaged&&connStaged.revision!==row.revision)
   const blocked=!!busy,health=connectionHealth(row),report=reports[row.connectionId]
   const synced=report?.revision===row.revision&&!row.lastCheckError&&row.handshakeState==='healthy'
   const groups=groupTools(row.tools)
   const assistantCount=row.tools.filter(t=>assistantAccess(row,t)).length
   const ordinaryCount=row.tools.filter(t=>ordinaryAccess(row,t)).length
   const pendingCount=changed.length+(connDirty?1:0)
   return <article key={row.connectionId} className="ckm-card" ref={row.connectionId===connectionId?highlight:undefined}>
    <header><div><h4>{row.name}</h4><p>{configSummary(row.config)}{row.hasPassword||row.hasPrivateKey||row.hasBearer?' · 已加密保存凭据':''}</p></div>
    <div className="ckm-tags"><Tag tone={health.tone}>{health.label}</Tag>
     {row.exposeToNormalSession&&<Tag tone="info">普通会话已审批</Tag>}
     {unverifiedHost(row.config)&&<Tag tone="danger">未校验主机身份</Tag>}</div></header>
    {health.detail&&<p className="ckm-alert" role="alert">{health.detail}</p>}
    <div className="ckm-card-buttons"><Button size="sm" variant="outline" disabled={blocked} onClick={()=>setEdit({base:row})}>编辑配置</Button>
     <Button size="sm" variant="outline" disabled={blocked} onClick={()=>void offlineCheck(row)}>离线预检</Button>
     <Button size="sm" variant="outline" disabled={blocked} onClick={()=>void toggleEnabled(row)}>{row.enabled?'停用服务':'启用服务'}</Button>
     <Button size="sm" variant="outline" disabled={blocked||!row.enabled} onClick={()=>void remote(row,'handshake')}>测试连接</Button>
     <Button size="sm" variant="primary" disabled={blocked||!row.enabled} onClick={()=>void remote(row,'syncTools')}>{busy===row.connectionId?'正在处理…':'同步工具列表'}</Button>
     {row.enabled&&row.tools.some(t=>!t.schemaError&&!toolPurpose(t.toolName)&&t.display?.digest!==t.digest)&&<Button size="sm" variant="outline" disabled={organizing} onClick={()=>void organize(row)}>{organizing?'正在整理…':'AI 整理说明与分组'}</Button>}
     <NhcSourceControl key={JSON.stringify([row.revision,row.tools.find(t=>t.toolName==='nhc')?.digest,row.tools.find(t=>t.toolName==='nhc')?.semanticBinding])}
      connection={connection} row={row} disabled={blocked||stale||pendingCount>0}/>
     <Button size="sm" variant="outline" className="ckm-danger-btn" disabled={blocked} onClick={()=>setRemoveTarget(row)}>删除服务</Button>
    </div>
    {synced&&<SyncResult diff={report.diff}/>}
    {!row.tools.length&&row.enabled&&<p className="ckm-help">{synced?'服务未返回工具，请检查服务配置。':'点击「同步工具列表」拉取工具并接入运维助手。'}</p>}
    {row.tools.length>0&&<>
     <div className="ckm-overview">
      <div className="ckm-ordinary-bar">
       <strong>共 {row.tools.length} 个工具 · 运维助手已接入 {assistantCount} 个 · 普通会话已开放 {ordinaryCount} 个</strong>
       <span className="ckm-manual"><Checkbox className="ckm-check-icon" label={row.name+' 允许接入普通会话'} checked={connOrdinary} disabled={blocked||stale||!row.enabled||row.handshakeState!=='healthy'}
        onChange={next=>stageConnOrdinary(row,next)}/><span aria-hidden="true">允许接入普通会话</span></span>
      </div>
      {connOrdinary&&<div className="ckm-quick-actions">
       <Button size="sm" variant="outline" disabled={blocked||stale} onClick={()=>selectReadOnlyForOrdinary(row,true)}>全选只读工具开放</Button>
       <Button size="sm" variant="outline" disabled={blocked||stale} onClick={()=>selectReadOnlyForOrdinary(row,false)}>清空普通会话工具</Button>
      </div>}
     </div>
     <div>{groups.map(group=>{
      const assistantInGroup=group.tools.filter(t=>assistantAccess(row,t)).length
      const ordinaryInGroup=group.tools.filter(t=>{
       const saved=toolDraft(row,t),draft=scopes[scopeKey(saved)]??saved
       return connOrdinary&&draft.authorized&&draft.mode!=='manual_debug_only'&&draft.ordinary
      }).length
      const invalid=group.tools.filter(t=>t.schemaError).length
      const dangerous=group.tools.some(t=>t.destructiveHint===true)
      const summary=[group.title+'（'+group.tools.length+'）',dangerous&&'含高风险','运维助手 '+assistantInGroup,'普通会话 '+ordinaryInGroup,invalid&&invalid+' 个定义异常'].filter(Boolean).join(' · ')
      return <SettingsDisclosure key={group.title} title={summary} className="ckm-group">
       <table className="ckm-table" aria-label={group.title+'工具'}>
       {group.tools.map(t=>{
        const trust=toolEligibility(row,t),saved=toolDraft(row,t),draft=scopes[scopeKey(saved)]??saved
        const assistantOn=draft.authorized&&draft.mode!=='manual_debug_only'
        const status=t.schemaError?'定义异常':!row.enabled||row.handshakeState!=='healthy'?'未连接':!assistantOn?(draft.authorized?'仅手动试调':'已停用'):draft.mode==='confirmed'?(trust.risk==='destructive'?'高风险 · 需确认':'写入 · 需确认'):'只读'
        const tone=t.schemaError||trust.risk==='destructive'?'danger':!assistantOn||trust.risk!=='read'?'warning':'success'
        return <tbody key={t.toolName}><tr><th scope="row">{toolSummary(t)&&<div>{toolSummary(t)}</div>}<span className="ckm-help">{t.toolName}</span></th>
         <td><Tag tone={tone}>{status}</Tag></td>
         <td>{trust.allowed&&trust.risk==='read'&&<Button variant="ghost" size="sm" disabled={blocked||!draft.authorized||draft.mode==='confirmed'} onClick={()=>setDebug({row,tool:t})}>试调 ›</Button>}
          <Button variant="outline" size="sm" onClick={()=>setInspect({row,tool:t})}>参数</Button>
          {builtinReview(t)&&<Button variant="outline" size="sm" disabled={blocked||stale||!trust.allowed} onClick={()=>setReview({row,tool:t})}>{t.semanticEffect?'重新审核':'审核工具'}</Button>}</td>
        </tr>
        {trust.allowed&&<tr><td colSpan={3}><div className="ckm-debug">
         <span className="ckm-manual"><Checkbox className="ckm-check-icon" label={t.toolName+' 接入运维助手'} checked={assistantOn} disabled={blocked||stale}
          onChange={next=>stage(row,t,{authorized:next,ordinary:next?draft.ordinary:false,mode:next?(trust.risk==='read'?'read_only':'confirmed'):'manual_debug_only'})}/><span aria-hidden="true">运维助手</span></span>
         {assistantOn&&<span className="ckm-manual"><Checkbox className="ckm-check-icon" label={t.toolName+' 执行前确认'} checked={draft.mode==='confirmed'} disabled={blocked||stale||trust.risk!=='read'}
          onChange={next=>stage(row,t,{mode:next?'confirmed':'read_only'})}/><span aria-hidden="true">执行前确认</span></span>}
         <span className="ckm-manual"><Checkbox className="ckm-check-icon" label={t.toolName+' 开放给普通会话'} checked={connOrdinary&&draft.ordinary} disabled={blocked||stale||trust.risk!=='read'||!connOrdinary||!assistantOn}
          onChange={next=>stage(row,t,{ordinary:next})}/><span aria-hidden="true">普通会话</span></span>
        </div></td></tr>}
        </tbody>
       })}
       </table>
      </SettingsDisclosure>
     })}</div>
    </>}
    {stale&&<p className="ckm-alert" role="alert">工具或连接修订已变化，旧草稿不会自动执行。
     <Button variant="outline" onClick={()=>discardDraft(row)}>清除旧策略草稿</Button></p>}
    {pendingCount>0&&<footer>
     <span className="ckm-help">{pendingCount} 项策略尚未保存。</span>
     <div className="ckm-actions">
      <Button size="sm" variant="outline" disabled={blocked} onClick={()=>discardDraft(row)}>取消</Button>
      <Button size="sm" variant="primary" disabled={blocked||stale} onClick={()=>void saveScopes(row)}>保存策略</Button>
     </div>
    </footer>}
   </article>
  })}
  {inspect&&<ToolDetails row={inspect.row} tool={inspect.tool} onClose={()=>setInspect(undefined)}/>}
  {edit&&<Edit {...(edit.base?{base:edit.base}:{})} invoke={invoke} refresh={refresh} onSaved={()=>setNote('已登记 MCP 服务，未建立连接。')} onClose={()=>setEdit(undefined)}/>}
  {review&&<SemanticReview row={review.row} tool={review.tool} connection={connection} invoke={invoke} onSaved={()=>{setNote('审核已保存，未启动设备动作。');void refresh()}} onClose={()=>setReview(undefined)}/>}
  {debug&&<Debug connection={debug.row} tool={debug.tool} invoke={invoke} onClose={()=>setDebug(undefined)}/>}
  {removeTarget&&<Dialog title="删除受控 MCP 服务" busy={busy===removeTarget.connectionId} onClose={()=>setRemoveTarget(undefined)} footer={
   <div className="ckm-actions">
    <Button variant="outline" disabled={busy===removeTarget.connectionId} onClick={()=>setRemoveTarget(undefined)}>取消</Button>
    <Button variant="primary" className="ckm-danger-primary" disabled={busy===removeTarget.connectionId} onClick={()=>void confirmRemove(removeTarget)}>{busy===removeTarget.connectionId?'删除中…':'确认删除服务'}</Button>
   </div>
  }>
   <div className="ckm-dialog-body">
    <p><strong>{removeTarget.name}</strong></p>
    <p className="ckm-help">{configSummary(removeTarget.config)}</p>
    <p>将永久移除该 MCP 服务配置、加密保存的凭据、本地缓存工具目录（{removeTarget.tools.length} 个工具）与全部授权设置。</p>
    <p className="ckm-help">若发现计划或 NHC 巡检源绑定到此服务，将同步停用或解除绑定；若存在未结算作业或不可变基准预演记录，将阻止删除。</p>
   </div>
  </Dialog>}
 </div>
}
