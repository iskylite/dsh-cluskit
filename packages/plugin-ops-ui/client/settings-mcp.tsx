import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,CodeBlock,IconChevronDownOutlineRegular,IconChevronUpOutlineRegular,IconEditOutlineRegular,IconPauseOutlineRegular,IconPlayOutlineRegular,IconPlusOutlineRegular,IconTrashOutlineRegular,JsonTree,type JsonTreeLabels,useClipboardCopy,Menu,Modal,SegmentedControl,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDisclosure} from './ops-content-controls.tsx'
import type {ActionAuthorityState,ActionBindingDefinition} from '@cluskit/plugin-ops-store'
import {BenchmarkOwnerRequest as OwnerRequest} from './benchmark-draft.tsx'
import {NhcSourceControl} from './settings-nhc.tsx'
import {DshSelect} from './dsh-select.tsx'
import {catalogDiff,toolPurpose,toolSummary} from './mcp-catalog.ts'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {ConnectionConfig} from '@cluskit/plugin-ops-mcp'
import {emitUiInvalidation,subscribeUiInvalidation} from './ui-invalidation.ts'
import {builtinReview,configSummary,connectionHealth,emptyDraft,fromConnection,internalLedgerToolDefs,makeSave,message,publicDraft,scopeCurrent,stamp,toolDraft,toolDomainLabel,toolDomainSourceLabel,toolDomainTags,toolEligibility,unverifiedHost,
 type ConnectionRow,type Draft,type EndpointDraft,type InternalLedgerToolView,type ScopeDraft,type SecretField,type ToolDomainTag,type ToolRow} from './settings-mcp-model.ts'
import './settings-mcp.css'

type Method='list'|'preview'|'save'|'setEnabled'|'setOrdinaryAccess'|'remove'|'handshake'|'syncTools'|'saveToolScope'|'saveToolDomain'|'reviewToolSemantics'|'reviewBenchmarkAction'|'debug'|'internalTools'|'saveInternalTools'
type ClassifyMode='rules_and_ai'|'rules_only'|'ai_unclassified_only'
type Invoke=<T>(method:Method,request?:object,signal?:AbortSignal)=>Promise<T>
function mcpInvoke(connection:ConnectionHandle):Invoke{
 return async<T,>(method:Method,request?:object,signal?:AbortSignal)=>{
  const r=await connection.rpc.call('/api','cluskit.mcp/'+method,{args:request===undefined?{}:{request}},signal)
  if(!r.ok){const e=r.error as {code?:unknown;message?:unknown};throw Error([e.code,e.message].filter(x=>typeof x==='string').join(' ').slice(0,2400))}
  return r.value as T
 }
}
const labels:Record<Draft['transport'],string>={stdio:'本地 Stdio',ssh_stdio:'远程 Stdio (SSH)',http:'HTTP / SSE'}
const transportOptions=Object.entries(labels).map(([value,label])=>({value:value as Draft['transport'],label}))
const scopeKey=(s:{connectionId:string;toolName:string})=>JSON.stringify([s.connectionId,s.toolName])
const authOptions=[{value:'password',label:'密码认证'},{value:'private_key',label:'私钥文件'},{value:'agent',label:'SSH Agent（高级）'}] as const
const domainOptions=toolDomainTags.map(value=>({value,label:toolDomainLabel(value)}))
const syncModeLabels:Record<ClassifyMode,string>={rules_and_ai:'同步并 AI 识别域',rules_only:'仅同步（不调 AI）',ai_unclassified_only:'仅补跑未分类'}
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
function PrivateKeyPicker({name,label,disabled}:{name:SecretField;label:string;disabled:boolean}){
 const id=useId()
 return <label className="ckm-field" htmlFor={id}><span>{label}</span>
  <SettingsInput id={id} type="file" accept=".pem,.key,.ppk,text/plain" disabled={disabled}
   onChange={async event=>{
    const file=event.currentTarget.files?.[0]
    const target=event.currentTarget.form?.elements.namedItem(name)
    if(file&&(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement))target.value=await file.text()
   }}/>
  <span className="ckm-help">选择本机私钥文件后自动填入下方加密存储，绝不进入模型上下文；也可直接粘贴私钥正文。</span>
 </label>
}
function EndpointFields({prefix,e,onValue,existing,disabled}:{prefix:'target'|'jump';e:EndpointDraft;onValue:(n:EndpointDraft)=>void;existing:boolean;disabled:boolean}){
 const title=prefix==='target'?'SSH 目标主机与可信核验':'SSH 跳板机与可信核验'
 const name=prefix==='target'?'目标主机':'跳板机'
 const authId=useId()
 const set=<K extends keyof EndpointDraft,>(k:K)=>(v:EndpointDraft[K])=>onValue({...e,[k]:v})
 const keyField:SecretField=prefix==='target'?'targetPrivateKey':'jumpPrivateKey'
 return <fieldset className="ckm-endpoint" data-testid={'mcp-'+prefix+'-fields'}>
  <legend>{title}</legend>
  <div className="ckm-fields ckm-three">
   <TextField label={name} value={e.host} onValue={set('host')} placeholder={prefix==='target'?'node.example':'bastion.example'}/>
   <TextField label={name+'端口'} value={e.port} onValue={set('port')} type="number" placeholder="22"/>
   <TextField label={name+'用户名'} value={e.username} onValue={set('username')}/>
  </div>
  <div className="ckm-fields ckm-two">
   <div className="ckm-field"><span>{name}认证方式</span><SegmentedControl id={authId} label={name+'认证方式'} value={e.auth} options={authOptions} disabled={disabled} onChange={set('auth')}/></div>
   <div className="ckm-field"><span>{name}密钥核验</span><DshSelect label={name+'密钥核验'} value={e.trust} options={trustOptions} disabled={disabled} onChange={set('trust')}/></div>
  </div>
  <p className="ckm-help">默认使用密码认证或私钥文件直连，不依赖外部 SSH Agent 进程状态。</p>
  {e.trust==='fingerprint'&&<TextField label={name+' SHA256 指纹'} value={e.fingerprint} onValue={set('fingerprint')} placeholder="SHA256:…（完整指纹）"/>}
  {e.trust==='knownHosts'&&<TextField label={name+' known_hosts 绝对路径'} value={e.knownHosts} onValue={set('knownHosts')} placeholder="/home/you/.ssh/known_hosts"/>}
  {e.trust==='none'&&<div className="ckm-risk" data-testid={'mcp-'+prefix+'-unverified'}>
   <p className="ckm-risk-text">不核验对方身份：无法发现中间人、伪造主机或被替换的密钥，密码、私钥与命令可能被截获。仅限隔离实验网或临时排障；能从可信渠道核对时，请改用 SHA256 指纹或严格 known_hosts。</p>
   <Checkbox className="ckm-risk-ack" checked={e.insecureAck} disabled={disabled} label={name+'跳过主机密钥校验（我已知悉中间人风险）'} onChange={set('insecureAck')}/>
  </div>}
  {e.auth==='password'&&<Secret name={prefix==='target'?'targetPassword':'jumpPassword'} label={name+'密码'} existing={existing}/>}
  {e.auth==='private_key'&&<>
   <PrivateKeyPicker name={keyField} label={name+'私钥文件选择'} disabled={disabled}/>
   <Secret name={keyField} label={name+'私钥正文'} existing={existing} area/>
   <Secret name={prefix==='target'?'targetPassphrase':'jumpPassphrase'} label={name+'私钥口令（可选）'} existing={existing}/>
  </>}
 </fieldset>
}

function Edit({base,invoke,refresh,onSaved,onClose}:{base?:ConnectionRow;invoke:Invoke;refresh:()=>Promise<ConnectionRow[]|undefined>;onSaved:(message?:string)=>void;onClose:()=>void}){
 const [anchor,setAnchor]=useState(base),[draft,setDraft]=useState(()=>fromConnection(base)),[checked,setChecked]=useState<{stamp:string;config:ConnectionConfig;digest:string}>()
 const [latest,setLatest]=useState<ConnectionRow>(),[conflict,setConflict]=useState(false)
 const [busy,setBusy]=useState<'checking'|'saving'|null>(null),[feedback,setFeedback]=useState(''),[confirmed,setConfirmed]=useState(false)
 const [autoHandshake,setAutoHandshake]=useState(true),[exposeNormal,setExposeNormal]=useState(base?.exposeToNormalSession??false)
 const [saveMode,setSaveMode]=useState<'sync_ai'|'sync_rules'|'save_only'>('sync_ai'),[saveMenu,setSaveMenu]=useState(false)
 const transportId=useId()
 const classifyModeId=useId()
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
  if(flight.current||conflict)return
  const controller=new AbortController();flight.current=controller;setBusy('saving');setFeedback('')
  try{
   const current=publicDraft(draft)
   const receipt=checked&&checked.stamp===stamp(current)?checked:await invoke<{config:ConnectionConfig;digest:string}>('preview',{config:current.config},controller.signal)
   if(controller.signal.aborted||!alive.current)return
   const confirmedPreview={config:receipt.config,digest:receipt.digest,stamp:stamp(current)}
   const secret=(n:SecretField)=>{
    const field=form.current?.elements.namedItem(n)
    // Read only the selected credential at explicit Save. No React state,
    // preflight record, localStorage or whole-form serialization contains it.
    return field instanceof HTMLInputElement||field instanceof HTMLTextAreaElement?field.value:''
   }
   const request=makeSave(draft,confirmedPreview,anchor,secret)
   clearCredentials()
   const saved=await invoke<{connectionId:string;revision:number}>('save',request,controller.signal)
   if(controller.signal.aborted||!alive.current)return
   setChecked(confirmedPreview)
   let postNote=''
   const shouldSync=autoHandshake&&saveMode!=='save_only'
   if(shouldSync||exposeNormal){
    try{
     if(shouldSync){
      await invoke('handshake',{connectionId:saved.connectionId,revision:saved.revision},controller.signal)
      await invoke('syncTools',{connectionId:saved.connectionId,revision:saved.revision,classifyMode:saveMode==='sync_rules'?'rules_only':'rules_and_ai'},controller.signal)
     }
     if(exposeNormal)await invoke('setOrdinaryAccess',{connectionId:saved.connectionId,revision:saved.revision,enabled:true},controller.signal)
    }catch(e){
     if(!controller.signal.aborted)postNote='服务已保存，但自动握手/同步未完成：'+message(e)
    }
   }
   if(controller.signal.aborted||!alive.current)return
   setConfirmed(true)
   onSaved(postNote||(shouldSync?'已保存 MCP 服务并完成自动握手同步。':'已保存 MCP 服务。'))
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
 return <Dialog title="新增 / 编辑 MCP 服务" onClose={onDismiss} busy={busy!==null} footer={
  <div className="ckm-modal-footer">
   <Button variant="outline" onClick={()=>void check()} disabled={busy!==null||conflict||confirmed}>{busy==='checking'?'预检中…':'离线预检（不连接）'}</Button>
   <div className="ckm-actions">
    <Button variant="outline" onClick={onDismiss} disabled={busy!==null}>取消</Button>
    <div className="ckm-split">
     <Button type="submit" form={formId} variant="primary" disabled={busy!==null||conflict||confirmed}>{busy==='saving'?'保存中…':'保存并同步'}</Button>
     <Menu open={saveMenu} align="end" side="top" portal
      className="ckm-split-menu"
      anchor={<Button type="button" variant="primary" className="ckm-split-toggle" disabled={busy!==null||conflict||confirmed} aria-label="更多保存与同步方式" onClick={()=>setSaveMenu(v=>!v)}><IconChevronDownOutlineRegular size={12} aria-hidden/></Button>}
      items={[
       {id:'sync_ai',label:'保存并同步并 AI 识别域'},
       {id:'sync_rules',label:'仅同步（不调 AI）'},
       {id:'save_only',label:'仅保存（不握手）'},
      ]}
      selectedId={saveMode}
      onSelect={id=>{setSaveMenu(false);const next=id as typeof saveMode;setSaveMode(next);setAutoHandshake(next!=='save_only')}}
      onClose={()=>setSaveMenu(false)}/>
    </div>
   </div>
  </div>
 }>
  <form id={formId} ref={form} autoComplete="off" noValidate onSubmit={e=>{e.preventDefault();void save()}}>
   <div className="ckm-dialog-body">
    {anchor&&<p className="ckm-help">保存配置后须重新握手，并重新确认现有的逐工具授权。</p>}
    <fieldset disabled={busy!==null||confirmed} className="ckm-reset">
     <fieldset className="ckm-transport"><legend>连接协议</legend>
      <SegmentedControl id={transportId} label="连接传输协议" value={draft.transport} options={transportOptions} disabled={busy!==null||confirmed}
       onChange={value=>{clearCredentials();setDraft(d=>({...d,transport:value,command:value==='ssh_stdio'&&!d.command?'/opt/cluskit/bin/clusmcp':d.command}));setChecked(undefined);setFeedback('');setConfirmed(false)}}/>
     </fieldset>
     <TextField label="服务名称" value={draft.name} onValue={set('name')} placeholder="cluskit2-mcp"/>
     {draft.transport==='ssh_stdio'&&<>
      <EndpointFields prefix="target" e={draft.target} onValue={set('target')} existing={!!anchor} disabled={busy!==null||confirmed}/>
      <Checkbox checked={draft.jumpEnabled} disabled={busy!==null||confirmed} onChange={set('jumpEnabled')} label="启用 SSH 跳板机（可选）"/>
      {draft.jumpEnabled&&<EndpointFields prefix="jump" e={draft.jump} onValue={set('jump')} existing={!!anchor} disabled={busy!==null||confirmed}/>}
      <p className="ckm-help">目标与跳板各自核验：SHA256 指纹、严格 known_hosts，或显式跳过并确认风险。known_hosts 路径位于运行 Cluskit 的主机。远程 Stdio 不转发本地环境变量，请在受控远端服务配置中设置。</p>
     </>}
     {(draft.transport==='stdio'||draft.transport==='ssh_stdio')&&<>
      <TextField label={draft.transport==='stdio'?'本地可执行文件绝对路径':'远端启动命令'} value={draft.command} onValue={set('command')} placeholder={draft.transport==='stdio'?'/path/to/tool':'/opt/cluskit/bin/clusmcp'}/>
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
     <fieldset className="ckm-transport"><legend>工具同步与域归属识别（可按需关闭 AI）</legend>
      <SegmentedControl id={classifyModeId} label="工具同步与域归属识别"
       value={saveMode==='sync_rules'?'sync_rules':'sync_ai'}
       options={[{value:'sync_ai',label:'同步并 AI 识别域（已配模型推荐）'},{value:'sync_rules',label:'仅同步工具（不调 AI · 通用域）'}]}
       disabled={busy!==null||confirmed}
       onChange={value=>{setSaveMode(value);setAutoHandshake(true)}}/>
      <p className="ckm-help">握手自动识别 Cluskit2-MCP（零 AI 分域+同步官方 Skill）；第三方仅读元数据单次分类。</p>
     </fieldset>
     <div className="ckm-checkbox-stack">
      <Checkbox checked={autoHandshake} disabled={busy!==null||confirmed} onChange={v=>{setAutoHandshake(v);if(!v)setSaveMode('save_only');else if(saveMode==='save_only')setSaveMode('sync_ai')}} label="保存后自动握手、同步工具并启用给运维助手"/>
      <Checkbox checked={exposeNormal} disabled={busy!==null||confirmed} onChange={setExposeNormal} label="允许接入普通会话（读写工具均可按需勾选，走原生审批管控）"/>
      <Checkbox checked={draft.useSystemProxy} disabled={busy!==null||confirmed} onChange={set('useSystemProxy')} label="使用系统代理（仅 HTTP / SSE 协议生效）"/>
     </div>
     {draft.useSystemProxy&&draft.transport==='stdio'&&<p className="ckm-help">仅向子进程传入代理环境变量，是否使用由程序决定。</p>}
     {draft.useSystemProxy&&draft.transport==='ssh_stdio'&&draft.jumpEnabled&&<p className="ckm-help">仅连接跳板机时使用系统代理。</p>}
    </fieldset>
    {checked&&<p className="ckm-note" role="status">配置校验通过，保存时将自动握手并同步工具；不会在预检阶段启动程序或连接服务。</p>}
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
function SyncClassifyError({row,blocked,onRetry}:{row:ConnectionRow;blocked:boolean;onRetry:()=>void}){
 const [ignored,setIgnored]=useState(false)
 const error=row.classifyErrors?.find(e=>e.resolvedAt===null)
 const p=error?.payload
 const summary=!error?'':p?.category==='rate_limit'?'AI 域识别未完成：HTTP 429 请求限流':p?.category==='auth'?'AI 域识别未完成：模型鉴权失败':p?.category==='timeout'?'AI 域识别未完成：模型响应超时':p?.category==='schema'?'AI 域识别未完成：模型返回结构不符合要求':p?.category==='model_unavailable'?'AI 域识别未完成：尚未配置协调模型':'AI 域识别未完成'
 const count=p?.toolCount??0
 const diag=JSON.stringify({category:p?.category,statusCode:p?.statusCode,model:p?.model,provider:p?.provider,endpoint:p?.endpoint,durationMs:p?.durationMs,requestId:p?.requestId,toolCount:p?.toolCount,rawError:p?.rawError,rawOutput:p?.rawOutput,schemaPath:p?.schemaPath},null,2)
 const {copied,onCopy}=useClipboardCopy(diag)
 if(!error||ignored)return null
 const openModelConfig=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'policy'},cancelable:true}))
 const openTrajectory=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-trace-detail'},cancelable:true}))
 return <SettingsDisclosure className="ckm-classify-error" title={summary+(count?`（${count} 个工具已安全入库，暂归通用域）`:'')}>
  <div className="ckm-classify-error-body">
   <p className="ckm-help">工具已同步入库；AI 仅做元数据分类，失败不会回滚目录，也不会自动改动你手动指定的域。</p>
   <dl><dt>错误类别：</dt><dd>{p?.category??'未知'}{p?.statusCode?` / HTTP ${p.statusCode}`:''}</dd>
    <dt>请求接口：</dt><dd>{p?.provider??'—'} / {p?.model??'—'} · {p?.endpoint??'—'}</dd>
    <dt>耗时 / Request ID</dt><dd>{p?.durationMs??'—'} ms · {p?.requestId??'—'}</dd>
    <dt>送检范围 / 时间</dt><dd>{count} 个工具 · {new Date(error.createdAt).toLocaleString()}</dd></dl>
   {p?.rawError&&<pre className="ckm-classify-raw">{p.rawError}</pre>}
   {p?.rawOutput&&<pre className="ckm-classify-raw">{p.rawOutput}</pre>}
   {p?.schemaPath&&<p className="ckm-help">结构校验失败字段：{p.schemaPath}</p>}
   {p?.suggestion&&<p className="ckm-help">{p.suggestion}</p>}
   <div className="ckm-actions">
    <Button size="sm" variant="outline" onClick={onCopy}>{copied?'已复制':'复制诊断信息'}</Button>
    <Button size="sm" variant="outline" disabled={blocked} onClick={onRetry}>重试 AI 识别</Button>
    <Button size="sm" variant="outline" onClick={openModelConfig}>模型配置 ›</Button>
    <Button size="sm" variant="ghost" onClick={()=>setIgnored(true)}>忽略</Button>
    <Button size="sm" variant="ghost" onClick={openTrajectory}>已在「轨迹」留痕 ›</Button>
   </div>
  </div>
 </SettingsDisclosure>
}

function assistantAccess(row:ConnectionRow,t:ToolRow){
 return toolEligibility(row,t).allowed&&t.authorized&&t.mode!=='manual_debug_only'
}
function ordinaryAccess(row:ConnectionRow,t:ToolRow){
 return row.exposeToNormalSession&&t.ordinary&&!t.schemaError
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
    setNeedsAssistant(true);setError('请先打开或初始化运维助手，再绑定工具能力。');return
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
 return <Dialog title="工具能力绑定" onClose={onClose} busy={busy||activating} footer={
  <div className="ckm-actions"><Button type="button" variant="outline" disabled={busy||activating} onClick={onClose}>取消</Button><Button type="submit" form={formId} variant="primary" disabled={busy||activating||!identity}>{busy?'正在发布…':'确认能力绑定并发布'}</Button></div>
 }>
  <form id={formId} method="post" aria-label="工具能力绑定" onSubmit={e=>{e.preventDefault();void submit()}} aria-busy={busy||activating}>
   {needsAssistant&&!identity&&<div className="ckm-alert" role="alert"><p>当前尚未初始化运维助手，因此还不能保存能力审核。初始化助手不会发送模型请求，也不会启用任何工具权限。</p>
    <Button type="button" size="sm" variant="outline" disabled={busy||activating} onClick={()=>void activateAssistant()}>{activating?'正在初始化…':'立即初始化运维助手'}</Button></div>}
   {error&&!needsAssistant&&<p className="ckm-alert" role="status">{error}</p>}
   <p>{row.name} · {tool.toolName}</p>
   {tool.description&&<p className="ckm-help">服务提供的说明 · {tool.description}</p>}
   <p>审核整个工具及全部参数范围。提供方提示仅供参考，发布能力不会启动设备动作。</p>
   <p>提供方提示：{tool.destructiveHint?'破坏性':tool.readOnlyHint?'只读':'写入或未声明'}。</p>
   <div className="ckm-fields"><label className="ckm-field"><span>实际影响</span><DshSelect label="实际影响" value={effect} options={builtinReview(tool)==='read'?[{value:'read',label:'整个工具只读取证'}]:[{value:'benchmark',label:'Cluskit 基准测试，单卡确认'},{value:'serving_online',label:'Slurm 节点服务准入，单卡确认'},{value:'serving_offline',label:'Slurm 节点摘流量，单卡确认'}]} disabled={busy||frozen} onChange={v=>{setEffect(v);setError('')}}/></label>
    <label className="ckm-field"><span>能力名称</span><SettingsInput name="action" value={serving?'serving.'+servingKind:action} maxLength={120} required readOnly={busy||serving||frozen} onChange={e=>setAction(e.currentTarget.value)}/></label>
    {effect==='benchmark'&&<p>将固定基准测试调用与状态查询方式。取消能力以审核记录为准；收到取消响应不代表远端已退出，验收与回滚须单独核对。</p>}
    {serving&&<p>{previewing?'正在核对原生服务接口定义…':'将固定 Slurm 节点接口与状态查询方式。实际动作须经交付计划预演与运行时审批卡；业务探针和稳定窗口另行核验。'}</p>}
   </div>
   <OpsDisclosure title="参数与绑定依据"><McpSchema schema={serving?servingPreview?.definition.inputSchema:tool.inputSchema}/><p>定义：{serving?servingPreview?.definition.toolDigest??'尚未确认':tool.digest}</p></OpsDisclosure>
   {error&&<p className="ckm-alert" role="status">{error}</p>}
  </form>
 </Dialog>
}

function SyncSplitButton({row,mode,onMode,onRun,blocked,busy}:{row:ConnectionRow;mode:ClassifyMode;onMode:(mode:ClassifyMode)=>void;onRun:(mode:ClassifyMode)=>void;blocked:boolean;busy:boolean}){
 const [open,setOpen]=useState(false)
 const disabled=blocked||!row.enabled
 const runnable=!disabled&&!(mode==='ai_unclassified_only'&&row.handshakeState!=='healthy')
 return <div className="ckm-split" data-sync-split="true">
  <Button size="sm" variant="primary" disabled={!runnable} onClick={()=>onRun(mode)}>{busy?'正在处理…':syncModeLabels[mode]}</Button>
  <Menu open={open} align="end" portal
   className="ckm-split-menu"
   anchor={<Button size="sm" variant="primary" className="ckm-split-toggle" disabled={disabled} aria-label={row.name+' 切换同步方式'} title="同步并 AI 识别域 / 仅同步（不调 AI）/ 仅补跑未分类" onClick={()=>setOpen(v=>!v)}><IconChevronDownOutlineRegular size={12} aria-hidden/></Button>}
   items={[
    {id:'rules_and_ai',label:'同步并 AI 识别域'},
    {id:'rules_only',label:'仅同步（不调 AI）'},
    {id:'ai_unclassified_only',label:'仅补跑未分类'},
   ]}
   selectedId={mode}
   onSelect={id=>{setOpen(false);onMode(id as ClassifyMode)}}
   onClose={()=>setOpen(false)}/>
 </div>
}

export function McpSettings({connection,connectionId}:{connection:ConnectionHandle;connectionId?:string}){
 const invoke=useCallback<Invoke>((...args)=>mcpInvoke(connection)(...args),[connection])
 const [reports,setReports]=useState<Record<string,SyncReport>>({})
 const [syncModes,setSyncModes]=useState<Record<string,ClassifyMode>>({})
 const [rows,setRows]=useState<ConnectionRow[]|undefined>(),[error,setError]=useState(''),[note,setNote]=useState('')
 const [edit,setEdit]=useState<{base?:ConnectionRow}>(),[debug,setDebug]=useState<{row:ConnectionRow;tool:ToolRow}>(),[review,setReview]=useState<{row:ConnectionRow;tool:ToolRow}>(),[inspect,setInspect]=useState<{row:ConnectionRow;tool:ToolRow}>(),[removeTarget,setRemoveTarget]=useState<ConnectionRow>()
 const [busy,setBusy]=useState(''),[domainSaving,setDomainSaving]=useState(''),[scopes,setScopes]=useState<Record<string,ScopeDraft>>({}),[ordinaryConns,setOrdinaryConns]=useState<Record<string,{revision:number;enabled:boolean}>>({}),[scopeConflicts,setScopeConflicts]=useState<ReadonlySet<string>>(()=>new Set())
 const [internalTools,setInternalTools]=useState<InternalLedgerToolView[]>(()=>internalLedgerToolDefs.map(item=>({...item,enabled:false,readOnly:true})))
 const [internalBusy,setInternalBusy]=useState(false)
 const [expandedConns,setExpandedConns]=useState<Record<string,boolean>>({})
 const current=useRef<AbortController|undefined>(undefined),mutation=useRef<AbortController|undefined>(undefined)
 const refresh=useCallback(async()=>{
  current.current?.abort()
  const c=new AbortController();current.current=c
  try{const got=await invoke<ConnectionRow[]>('list',undefined,c.signal);if(!c.signal.aborted)setRows(got);return c.signal.aborted?undefined:got}
  catch(e){if(!c.signal.aborted)setError(message(e));return undefined}
 },[invoke])
 useEffect(()=>{void refresh();return ()=>{current.current?.abort();mutation.current?.abort()}},[refresh])
 useEffect(()=>subscribeUiInvalidation(()=>void refresh(),{domains:['general','configuration','all']}),[refresh])
 useEffect(()=>{
  const c=new AbortController()
  void invoke<{tools:InternalLedgerToolView[]}>('internalTools',{},c.signal).then(result=>{
   if(!c.signal.aborted&&Array.isArray(result?.tools))setInternalTools(result.tools)
  },()=>{})
  return ()=>c.abort()
 },[invoke])
 async function saveToolDomain(row:ConnectionRow,tool:ToolRow,domainTag:ToolDomainTag){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setDomainSaving(tool.toolName);setError('');setNote('')
  try{
   await invoke('saveToolDomain',{connectionId:row.connectionId,revision:row.revision,toolName:tool.toolName,digest:tool.digest,domainTag},c.signal)
   emitUiInvalidation({domains:['general','configuration']})
   if(c.signal.aborted)return
   await refresh()
   if(!c.signal.aborted)setNote(`已将「${tool.toolName}」归属设为「${toolDomainLabel(domainTag)}」；之后自动同步永不覆盖人工指定。`)
  }catch(e){if(!c.signal.aborted)setError(message(e))}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setDomainSaving('')}}
 }
 async function saveInternalTools(nextList:InternalLedgerToolView[]){
  if(internalBusy)return
  setInternalBusy(true);setError('');setNote('')
  try{
   const tools=Object.fromEntries(nextList.map(t=>[t.name,t.enabled]))
   const result=await invoke<{tools:InternalLedgerToolView[]}>('saveInternalTools',{tools})
   if(Array.isArray(result?.tools))setInternalTools(result.tools)
   setNote('内部台账查询工具配置已保存。')
  }catch(e){setError(message(e))}
  finally{setInternalBusy(false)}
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
 async function remote(row:ConnectionRow,method:'handshake'|'syncTools',classifyMode?:ClassifyMode){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   setReports(prev=>{const next={...prev};delete next[row.connectionId];return next})
   const request:Record<string,unknown>={connectionId:row.connectionId,revision:row.revision}
   if(method==='syncTools'&&classifyMode)request.classifyMode=classifyMode
   const result=await invoke<{tools?:ToolRow[];classification?:{state:string;reason?:string;classified:number;failed:number;toolCount:number}}>(method,request,c.signal)
   if(c.signal.aborted)return
   const updated=(await refresh())?.find(r=>r.connectionId===row.connectionId&&r.revision===row.revision)
   if(c.signal.aborted||!updated)return
   if(method==='handshake')setNote('连接测试完成。')
   else {
    if(result.tools){const diff=catalogDiff(row.tools,result.tools);setReports(prev=>({...prev,[row.connectionId]:{revision:row.revision,diff}}))}
    const classification=result.classification
    if(classification?.state==='failed')setNote(`工具已同步，AI 域识别未完成${classification.reason?`（${classification.reason}）`:''}；可在下方展开诊断并重试。`)
    else if(classification?.state==='completed'||classification?.state==='partial')setNote(`工具同步完成，AI 已识别 ${classification.classified} 个工具。`)
    else if(classifyMode==='rules_only')setNote('工具已同步（未调用 AI 识别域）。')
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
 function selectForOrdinary(row:ConnectionRow,which:'all'|'read'|'none'){
  for(const t of row.tools){
   const trust=toolEligibility(row,t)
   if(!trust.allowed)continue
   if(which==='none')stage(row,t,{ordinary:false})
   else if(which==='read'&&trust.risk==='read')stage(row,t,{ordinary:true})
   else if(which==='all'){if(trust.risk==='read')stage(row,t,{ordinary:true});else stage(row,t,{ordinary:true,mode:'confirmed'})}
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
    const includeAllTools=connStaged.enabled&&!row.tools.some(t=>t.ordinary)&&!staged.some(d=>d.ordinary)
    await invoke('setOrdinaryAccess',{connectionId:row.connectionId,revision:row.revision,enabled:connStaged.enabled,...includeAllTools?{includeAllTools:true}:{}},c.signal)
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
  <div className="ckm-title">
   <div className="ckm-title-row">
    <h3>MCP 服务</h3>
    <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13}/>} onClick={()=>setEdit({})} disabled={!!busy}>新增 MCP 服务</Button>
   </div>
   <p>{rows?.length===0?'暂无服务。登记后自动握手同步；普通会话与运维助手均直接接入所勾选工具（含读写）。':'普通会话与运维助手均直接接入所勾选工具（含读写），写入执行由各自会话权限模式与审批卡管控。'}</p>
  </div>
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
   const pendingCount=changed.length+(connDirty?1:0)
   const syncMode=syncModes[row.connectionId]??'rules_and_ai'
   const isCluskit2=row.adapterProfile==='cluskit2'
   const isExpanded=expandedConns[row.connectionId]??(!isCluskit2)
   const toggleExpand=()=>setExpandedConns(prev=>({...prev,[row.connectionId]:!isExpanded}))
   if(!isExpanded){
    return <article key={row.connectionId} className={`ckm-card ckm-card-collapsed${isCluskit2?' is-native':''}`} ref={row.connectionId===connectionId?highlight:undefined}>
     <div className="ckm-collapsed-head">
      <h4>{row.name}</h4>
      {isCluskit2&&<Tag tone="info">已识别 Cluskit2 · 原生适配</Tag>}
      {isCluskit2?<Tag tone="success">{row.tools.length} 工具 · 5 官方 Skill</Tag>:<Tag tone={health.tone}>{health.label}</Tag>}
      {row.classifyErrors?.some(e=>e.resolvedAt===null)&&<Tag tone="danger">AI 识别待重试</Tag>}
      {unverifiedHost(row.config)&&<Tag tone="danger">未校验主机身份</Tag>}
     </div>
     <div className="ckm-collapsed-row">
      <p className="ckm-help">{isCluskit2?'握手自动完成：7 子域零 AI 映射 · 绑定异步进度查询 / runc 算例 / NHC 源 / BMC 复位规则 · 只读同步官方 skill://':configSummary(row.config)}</p>
      <Button size="sm" variant="outline" onClick={toggleExpand}>展开工具 <IconChevronDownOutlineRegular size={12} aria-hidden/></Button>
     </div>
    </article>
   }
   return <article key={row.connectionId} className={`ckm-card${isCluskit2?' is-native-open':''}`} ref={row.connectionId===connectionId?highlight:undefined}>
    <header>
     <div>
      <div className="ckm-card-title-row">
       <h4>{row.name}</h4>
       {isCluskit2?<Tag tone="info">已识别 Cluskit2 · 原生适配</Tag>:<Tag tone="neutral">通用第三方 MCP</Tag>}
       <Tag tone={health.tone}>{health.label}{row.tools.length>0?` · ${row.tools.length} 工具`:''}</Tag>
       {row.clusterScope&&row.clusterScope!=='default'&&<Tag tone="neutral">集群 {row.clusterScope}</Tag>}
       {row.exposeToNormalSession&&<Tag tone="info">已接入普通会话</Tag>}
       {row.classifyErrors?.some(e=>e.resolvedAt===null)&&<Tag tone="danger">AI 识别待重试</Tag>}
       {unverifiedHost(row.config)&&<Tag tone="danger">未校验主机身份</Tag>}
      </div>
      <p>{configSummary(row.config)}{row.hasPassword||row.hasPrivateKey||row.hasBearer?' · 已加密保存凭据':''}</p>
     </div>
     <Button size="sm" variant="ghost" onClick={toggleExpand}>收起 <IconChevronUpOutlineRegular size={12} aria-hidden/></Button>
    </header>
    {health.detail&&<p className="ckm-alert" role="alert">{health.detail}</p>}
    {isCluskit2&&<p className="ckm-help">握手自动完成：7 子域零 AI 映射 · 绑定异步进度查询 / runc 算例 / NHC 源 / BMC 复位规则 · 只读同步官方 skill://</p>}
    <div className="ckm-action-bar">
     <div className="ckm-card-buttons">
      <SyncSplitButton row={row} mode={syncMode} busy={busy===row.connectionId} blocked={blocked} onMode={value=>setSyncModes(prev=>({...prev,[row.connectionId]:value}))} onRun={value=>void remote(row,'syncTools',value)}/>
      <Button size="sm" variant="outline" disabled={blocked||!row.enabled} onClick={()=>void remote(row,'handshake')}>测试连接</Button>
      <NhcSourceControl key={JSON.stringify([row.revision,row.tools.find(t=>t.toolName==='nhc')?.digest,row.tools.find(t=>t.toolName==='nhc')?.semanticBinding])}
       connection={connection} row={row} disabled={blocked||stale||pendingCount>0}/>
      <span className="ckm-icon-actions">
       <Button size="sm" variant="outline" className="ckm-icon" disabled={blocked} aria-label={row.name+' 编辑配置'} title="编辑配置" onClick={()=>setEdit({base:row})}><IconEditOutlineRegular size={13} aria-hidden/></Button>
       <Button size="sm" variant="outline" className="ckm-icon" disabled={blocked} aria-label={row.name+(row.enabled?' 停用服务':' 启用服务')} title={row.enabled?'停用服务':'启用服务'} onClick={()=>void toggleEnabled(row)}>{row.enabled?<IconPauseOutlineRegular size={13} aria-hidden/>:<IconPlayOutlineRegular size={13} aria-hidden/>}</Button>
       <Button size="sm" variant="outline" className="ckm-icon ckm-danger-btn" disabled={blocked} aria-label={row.name+' 删除服务'} title="删除服务" onClick={()=>setRemoveTarget(row)}><IconTrashOutlineRegular size={13} aria-hidden/></Button>
      </span>
     </div>
     {row.tools.length>0&&<Checkbox className="ckm-ordinary-check" label="允许接入普通会话" checked={connOrdinary} disabled={blocked||stale||!row.enabled||row.handshakeState!=='healthy'}
      onChange={next=>stageConnOrdinary(row,next)}/>}
    </div>
    <SyncClassifyError row={row} blocked={blocked} onRetry={()=>void remote(row,'syncTools','ai_unclassified_only')}/>
    {synced&&<SyncResult diff={report.diff}/>}
    {!row.tools.length&&row.enabled&&<p className="ckm-help">{synced?'服务未返回工具，请检查服务配置。':'点击「同步并 AI 识别域」拉取工具并接入运维助手。'}</p>}
    {row.tools.length>0&&<>
     <OpsDataTable maxHeight="fit"
      columns={[
       {key:'name',header:'工具名称',mono:true,render:t=>{
        const domainUpdated=t.schemaChangedSinceManual===true||(t.domainSource==='manual'&&!!t.classifiedDigest&&t.classifiedDigest!==t.digest)
        return <div className="ckm-tool-name-row"><strong>{t.toolName}</strong>{domainUpdated&&<Tag tone="warning">定义已更新</Tag>}</div>
       }},
       {key:'summary',header:'中文摘要',maxWidth:240,cellTitle:t=>toolSummary(t)||t.aiSummaryZh||t.description||undefined,render:t=><span className="ckm-help">{toolSummary(t)||t.aiSummaryZh||t.description||'—'}</span>},
       {key:'risk',header:'性质',fit:true,render:t=>{
        const trust=toolEligibility(row,t)
        const status=t.schemaError?'异常':!row.enabled||row.handshakeState!=='healthy'?'未连':trust.risk==='destructive'?'高风险':trust.risk==='read'?'只读':'写入'
        const tone=t.schemaError||trust.risk==='destructive'||trust.risk!=='read'?'danger':'success'
        return <Tag tone={tone}>{status}</Tag>
       }},
       {key:'domain',header:'归属 Domain',cellClassName:'ckm-domain-cell',render:t=>{
        const sourceLabel=toolDomainSourceLabel(t)
        return <DshSelect label={t.toolName+' 归属 Domain'} value={(t.domainTag??'general') as ToolDomainTag}
         options={domainOptions.map(o=>o.value===(t.domainTag??'general')?{...o,label:`${o.label} · ${sourceLabel}`}:o)}
         disabled={blocked||stale||domainSaving===t.toolName} onChange={tag=>void saveToolDomain(row,t,tag as ToolDomainTag)}/>
       }},
       {key:'assistant',header:'运维助手',align:'center',fit:true,render:t=>{
        const trust=toolEligibility(row,t),saved=toolDraft(row,t),draft=scopes[scopeKey(saved)]??saved
        const assistantOn=draft.authorized&&draft.mode!=='manual_debug_only'
        return <Checkbox className="ckm-check-icon" label={t.toolName+' 接入运维助手'} checked={assistantOn} disabled={blocked||stale||!trust.allowed}
         onChange={next=>stage(row,t,{authorized:next,ordinary:draft.ordinary,mode:next?(trust.risk==='read'?'read_only':'confirmed'):'manual_debug_only'})}/>
       }},
       {key:'ordinary',header:'普通会话',align:'center',fit:true,render:t=>{
        const trust=toolEligibility(row,t),saved=toolDraft(row,t),draft=scopes[scopeKey(saved)]??saved
        return <Checkbox className="ckm-check-icon" label={t.toolName+' 开放给普通会话'} checked={connOrdinary&&draft.ordinary} disabled={blocked||stale||!trust.allowed||!connOrdinary}
         onChange={next=>stage(row,t,{ordinary:next})}/>
       }},
      ] satisfies OpsTableColumn<ToolRow>[]}
      rows={row.tools}
      getRowKey={t=>t.toolName}
      scrollClassName="ckm-table-scroll ckm-matrix-wrap"
      tableClassName="ckm-table ckm-matrix-table"
      ariaLabel={row.name+' 工具矩阵'}
      freezeFirstColumn="auto"
      pageSize={15}
      paginationAriaLabel={row.name+' 工具矩阵分页'}
     />
     {stale&&<p className="ckm-alert" role="alert">工具或连接修订已变化，旧草稿不会自动执行。
      <Button variant="outline" onClick={()=>discardDraft(row)}>清除旧策略草稿</Button></p>}
     <footer className="ckm-card-foot">
      <div className="ckm-quick-actions">
       <Button size="sm" variant="outline" disabled={blocked||stale||!connOrdinary} onClick={()=>selectForOrdinary(row,'all')}>全选给普通会话</Button>
       <Button size="sm" variant="outline" disabled={blocked||stale||!connOrdinary} onClick={()=>selectForOrdinary(row,'read')}>仅选只读</Button>
       <Button size="sm" variant="outline" disabled={blocked||stale||!connOrdinary} onClick={()=>selectForOrdinary(row,'none')}>清空</Button>
       <span className="ckm-help ckm-foot-hint">下拉支持：同步并 AI 识别 / 仅同步（不调 AI）/ 仅补跑未分类</span>
      </div>
      <div className="ckm-actions">
       {pendingCount>0&&<Button size="sm" variant="ghost" disabled={blocked} onClick={()=>discardDraft(row)}>取消</Button>}
       <Button size="sm" variant="primary" disabled={blocked||stale||pendingCount===0} onClick={()=>void saveScopes(row)}>保存配置</Button>
      </div>
     </footer>
    </>}
   </article>
  })}
  <section className="ckm-card ckm-internal-tools" aria-label="内部台账查询工具（向普通会话开放）">
   <header className="ckm-internal-head">
    <div>
     <h4>内部台账查询工具（向普通会话开放）</h4>
     <p>开启后，在 DSH 普通会话中可直接读取本地统一资源台账、配置实测缓存与历史任务报告。</p>
    </div>
   </header>
   <div className="ckm-internal-grid">
    {internalTools.map(tool=>{
     const def=internalLedgerToolDefs.find(item=>item.name===tool.name)
     return <label key={tool.name} className="ckm-internal-item">
      <Checkbox className="ckm-check-icon" label={def?.title??tool.name} checked={tool.enabled} disabled={internalBusy}
       onChange={next=>{
        const updated=internalTools.map(item=>item.name===tool.name?{...item,enabled:next}:item)
        setInternalTools(updated)
        void saveInternalTools(updated)
       }}/>
      <span className="ckm-internal-copy">
       <strong>{def?.title??tool.name}</strong>
       <span className="ckm-help ckm-mono">{tool.name}</span>
      </span>
     </label>
    })}
   </div>
  </section>
  {inspect&&<ToolDetails row={inspect.row} tool={inspect.tool} onClose={()=>setInspect(undefined)}/>}
  {edit&&<Edit {...(edit.base?{base:edit.base}:{})} invoke={invoke} refresh={refresh} onSaved={msg=>setNote(msg??'已保存 MCP 服务。')} onClose={()=>setEdit(undefined)}/>}
  {review&&<SemanticReview row={review.row} tool={review.tool} connection={connection} invoke={invoke} onSaved={()=>{setNote('能力绑定已保存，未启动设备动作。');void refresh()}} onClose={()=>setReview(undefined)}/>}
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
