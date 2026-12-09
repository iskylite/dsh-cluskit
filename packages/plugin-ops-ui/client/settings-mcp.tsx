import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,IconCloseOutlineRegular,IconPlusOutlineRegular,Modal,Tag,type TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsInput,SettingsRadio,SettingsTextarea} from './settings-controls.tsx'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {ConnectionConfig} from '@cluskit/plugin-ops-mcp'
import {configSummary,emptyDraft,fromConnection,makeSave,message,publicDraft,scopeCurrent,stamp,toolDraft,toolEligibility,unverifiedHost,
 type ConnectionRow,type Draft,type EndpointDraft,type ScopeDraft,type SecretField,type ToolRow} from './settings-mcp-model.ts'
import './settings-mcp.css'

type Method='list'|'preview'|'save'|'handshake'|'syncTools'|'saveToolScope'|'debug'
type Invoke=<T>(method:Method,request?:object,signal?:AbortSignal)=>Promise<T>
function mcpInvoke(connection:ConnectionHandle):Invoke{
 return async<T,>(method:Method,request?:object,signal?:AbortSignal)=>{
  const r=await connection.rpc.call('/api','cluskit.mcp/'+method,{args:request===undefined?{}:{request}},signal)
  if(!r.ok){const e=r.error as {code?:unknown;message?:unknown};throw Error([e.code,e.message].filter(x=>typeof x==='string').join(' ').slice(0,2400))}
  return r.value as T
 }
}
const labels:Record<Draft['transport'],string>={stdio:'本地 Stdio',ssh_stdio:'远程 Stdio (SSH)',http:'HTTP / SSE'}
const stateLabel:Record<string,string>={pending:'待握手 · 未授权',healthy:'已握手 · 无漂移',drifted:'定义变更 · 待复核',unhealthy:'连接异常',failed:'连接异常',error:'连接异常'}
const scopeKey=(s:{connectionId:string;toolName:string})=>JSON.stringify([s.connectionId,s.toolName])
const authOptions=[{value:'agent',label:'SSH Agent'},{value:'password',label:'密码认证'},{value:'private_key',label:'私钥认证'}] as const
const trustOptions=[{value:'fingerprint',label:'SHA256 指纹校验'},{value:'knownHosts',label:'严格 known_hosts 文件'},{value:'none',label:'跳过主机密钥校验（不安全）'}] as const
const httpOptions=[{value:'streamable_http',label:'Streamable HTTP'},{value:'http_sse',label:'HTTP SSE（兼容旧端）'}] as const
const credentialOptions=[{value:'none',label:'不使用'},{value:'env',label:'读取宿主环境变量'},{value:'stored',label:'加密保存'}] as const
const healthTone=(row:ConnectionRow):TagTone=>!row.enabled?'neutral':row.handshakeState==='healthy'?'success':row.handshakeState==='drifted'?'warning':row.handshakeState==='pending'?'neutral':'danger'
function TextField({label,value,onValue,placeholder,type='text'}:{label:string;value:string;onValue:(v:string)=>void;placeholder?:string;type?:string}){
 return <label className="ckm-field"><span>{label}</span><SettingsInput type={type} value={value} placeholder={placeholder} onChange={e=>onValue(e.currentTarget.value)} spellCheck={false} autoCapitalize="off"/></label>
}
function Area({label,value,onValue,placeholder}:{label:string;value:string;onValue:(v:string)=>void;placeholder?:string}){
 return <label className="ckm-field"><span>{label}</span><SettingsTextarea rows={3} value={value} placeholder={placeholder} onChange={e=>onValue(e.currentTarget.value)} spellCheck={false}/></label>
}
function Dialog({title,onClose,busy,children}:{title:string;onClose:()=>void;busy?:boolean;children:ReactNode}){
 const close=()=>{if(!busy)onClose()}
 return <Modal open headless title={title} className="ckm ckm-dialog" shortcutModal="cluskit-mcp" onClose={close}>
  <div className="ckm-dialog-head"><h3>{title}</h3>
   <Button size="sm" variant="ghost" className="ckm-icon" aria-label="关闭" title="关闭" disabled={busy} onClick={close}><IconCloseOutlineRegular size={14}/></Button></div>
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
 const transportGroup=useId()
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
 return <Dialog title={base?'编辑受控 MCP 服务':'新增受控 MCP 服务'} onClose={onDismiss} busy={busy!==null}>
  <form ref={form} autoComplete="off" noValidate onSubmit={e=>{e.preventDefault();if(checked)void save();else void check()}}>
   <div className="ckm-dialog-body">
    {anchor&&<p className="ckm-help">保存配置后须重新握手，并重新确认现有的逐工具授权。</p>}
    <fieldset disabled={busy!==null||confirmed} className="ckm-reset">
     <TextField label="服务名称（工具命名空间前缀）" value={draft.name} onValue={set('name')}/>
     <fieldset className="ckm-transport"><legend>连接传输协议</legend>{(Object.keys(labels) as Draft['transport'][]).map(k=><SettingsRadio key={k} name={transportGroup} value={k} checked={draft.transport===k} disabled={busy!==null||confirmed} onChange={()=>{clearCredentials();set('transport')(k)}}>{labels[k]}</SettingsRadio>)}</fieldset>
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
   <div className="ckm-actions">
    <Button variant="outline" onClick={onDismiss} disabled={busy!==null}>取消</Button>
    <Button variant="outline" onClick={()=>void check()} disabled={busy!==null||conflict||confirmed}>{busy==='checking'?'预检中…':'离线预检（不连接）'}</Button>
    <Button type="submit" variant="primary" disabled={!checked||busy!==null||conflict||confirmed}>{busy==='saving'?'登记中…':'确认登记（待握手）'}</Button>
   </div>
  </form>
 </Dialog>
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
 return <Dialog title={'只读试调 · '+tool.toolName} onClose={onClose} busy={busy}>
  <div className="ckm-dialog-body">
   <p className="ckm-help">按此时已核验的工具定义调用。结果由网关脱敏，不更改授权。请勿在参数中填写密码或令牌。</p>
   <pre className="ckm-json" aria-label="工具参数定义">{JSON.stringify(tool.inputSchema,null,2)}</pre>
   <Area label="试调参数（JSON 对象）" value={args} onValue={setArgs}/>
   {error&&<p className="ckm-alert" role="alert">{error}</p>}
   {result&&<><pre className="ckm-json" role="status" aria-label="已脱敏试调结果">{result.preview}</pre>{result.truncated&&<p className="ckm-help">结果较长，这里只展示脱敏后的预览。</p>}</>}
  </div>
  <div className="ckm-actions"><Button variant="outline" disabled={busy} onClick={onClose}>关闭</Button><Button variant="primary" disabled={busy} onClick={()=>void run()}>{busy?'调用中…':'运行只读试调'}</Button></div>
 </Dialog>
}

export function McpSettings({connection,connectionId}:{connection:ConnectionHandle;connectionId?:string}){
 const invoke=useCallback<Invoke>((...args)=>mcpInvoke(connection)(...args),[connection])
 const [rows,setRows]=useState<ConnectionRow[]|undefined>(),[error,setError]=useState(''),[note,setNote]=useState('')
 const [edit,setEdit]=useState<{base?:ConnectionRow}>(),[debug,setDebug]=useState<{row:ConnectionRow;tool:ToolRow}>()
 const [busy,setBusy]=useState(''),[scopes,setScopes]=useState<Record<string,ScopeDraft>>({}),[scopeConflicts,setScopeConflicts]=useState<ReadonlySet<string>>(()=>new Set())
 const current=useRef<AbortController|undefined>(undefined),mutation=useRef<AbortController|undefined>(undefined)
 const refresh=useCallback(async()=>{
  current.current?.abort()
  const c=new AbortController();current.current=c
  try{const got=await invoke<ConnectionRow[]>('list',undefined,c.signal);if(!c.signal.aborted)setRows(got);return c.signal.aborted?undefined:got}
  catch(e){if(!c.signal.aborted)setError(message(e));return undefined}
 },[invoke])
 useEffect(()=>{void refresh();return ()=>{current.current?.abort();mutation.current?.abort()}},[refresh])
 async function remote(row:ConnectionRow,method:'handshake'|'syncTools'){
  if(mutation.current)return
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  try{
   await invoke(method,{connectionId:row.connectionId,revision:row.revision},c.signal)
   if(!c.signal.aborted){setNote(method==='handshake'?'连接测试完成。未更改授权。':'工具目录已同步。请逐项核验后授权。');await refresh()}
  }catch(e){if(!c.signal.aborted){setError(message(e));await refresh()}}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted)setBusy('')}}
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
 async function saveScopes(row:ConnectionRow){
  if(mutation.current)return
  const staged=Object.values(scopes).filter(d=>d.connectionId===row.connectionId)
  if(!staged.length)return
  if(scopeConflicts.has(row.connectionId)||staged.some(d=>!scopeCurrent(row,d))){setError('连接或工具定义已变化。未提交授权，请清除此连接的旧策略草稿并重新核验。');return}
  const c=new AbortController();mutation.current=c;setBusy(row.connectionId);setError('');setNote('')
  let saved=0
  try{
   const newest=(await refresh())?.find(r=>r.connectionId===row.connectionId)
   if(c.signal.aborted)return
   if(staged.some(d=>{
    const before=row.tools.find(t=>t.toolName===d.toolName),after=newest?.tools.find(t=>t.toolName===d.toolName)
    return !scopeCurrent(newest,d)||!before||!after||before.authorized!==after.authorized||before.ordinary!==after.ordinary||before.mode!==after.mode
   })){setScopeConflicts(old=>new Set([...old,row.connectionId]));setError('连接、工具定义或其他窗口的授权已变化。草稿未提交，请核对新状态后重新选择。');return}
   for(const d of staged){
    await invoke('saveToolScope',d,c.signal);saved++
    if(c.signal.aborted)return
    setScopes(all=>{const next={...all};delete next[scopeKey(d)];return next})
   }
   if(!c.signal.aborted)setNote('已保存 '+saved+' 项授权。普通会话未勾选的工具仍不可用。')
  }catch(e){if(!c.signal.aborted)setError((saved?'已保存 '+saved+' 项，其余草稿已保留。':'')+message(e))}
  finally{if(mutation.current===c){mutation.current=undefined;if(!c.signal.aborted){await refresh();setBusy('')}}}
 }
 const highlight=useRef<HTMLDivElement>(null)
 useEffect(()=>{if(connectionId&&rows?.some(r=>r.connectionId===connectionId))highlight.current?.scrollIntoView({block:'nearest'})},[connectionId,rows])
 return <div className="ckm ckm-page" data-testid="settings-mcp-page">
  <div className="ckm-title"><div><h3>受控 MCP 管理</h3><p>手动连接、核验工具和设置开放范围。普通会话默认没有 MCP 工具。</p></div>
   <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13}/>} onClick={()=>setEdit({})} disabled={!!busy}>新增 MCP 服务</Button></div>
  {error&&<p className="ckm-alert" role="alert">{error} <Button variant="outline" onClick={()=>{setError('');void refresh()}}>刷新列表</Button></p>}
  {note&&<p className="ckm-note" role="status">{note}</p>}
  {rows===undefined&&!error&&<p role="status">正在读取 MCP 服务…</p>}
  {rows?.length===0&&<p className="ckm-empty">还没有登记 MCP 服务。先离线预检再登记，新服务不会自动连接。</p>}
  {rows?.map(row=>{
   const changed=Object.values(scopes).filter(q=>q.connectionId===row.connectionId),stale=scopeConflicts.has(row.connectionId)||changed.some(q=>!scopeCurrent(row,q))
   const blocked=!!busy
   return <article key={row.connectionId} className="ckm-card" ref={row.connectionId===connectionId?highlight:undefined}>
    <header><div><h4>{row.name}</h4><p>{configSummary(row.config)}{row.hasPassword||row.hasPrivateKey||row.hasBearer?' · 已加密保存凭据':''}</p></div>
    <div className="ckm-tags"><Tag tone={healthTone(row)}>{!row.enabled?'已停用':row.handshakeState==='healthy'&&row.tools.length===0?'已握手 · 无可见工具':stateLabel[row.handshakeState]??'待核对'}</Tag>
     {unverifiedHost(row.config)&&<Tag tone="danger">未校验主机身份</Tag>}</div></header>
    {row.tools.length>0&&<>
     <div className="ckm-scope"><strong>开放范围策略</strong><p>普通会话仅能另行开放只读工具。写入需逐次确认，破坏性操作需确认两次。</p></div>
     <div className="ckm-table-scroll"><table className="ckm-table"><thead><tr><th scope="col">工具名</th><th scope="col">风险等级</th><th scope="col">个人助手</th><th scope="col">普通会话</th><th scope="col">需确认</th><th scope="col">调试</th></tr></thead><tbody>
      {row.tools.map(t=>{
       const trust=toolEligibility(row,t),saved=toolDraft(row,t),draft=scopes[scopeKey(saved)]??saved
       return <tr key={t.toolName}><th scope="row">{t.toolName}</th><td><Tag tone={trust.risk==='destructive'?'danger':trust.risk==='write'||!trust.allowed?'warning':'success'}>{trust.label}</Tag></td>
        <td>{trust.allowed?<Checkbox className="ckm-check-icon" label={t.toolName+' 开放给个人助手'} checked={draft.authorized&&draft.mode!=='manual_debug_only'} disabled={blocked||stale}
         onChange={next=>stage(row,t,{authorized:next,ordinary:next&&draft.ordinary,mode:trust.risk==='read'?'read_only':'confirmed'})}/>:<span aria-label="待核验">—</span>}</td>
        <td>{trust.allowed&&trust.risk==='read'?<Checkbox className="ckm-check-icon" label={t.toolName+' 开放给普通会话'} checked={draft.ordinary} disabled={blocked||stale||!draft.authorized||draft.mode!=='read_only'}
         onChange={next=>stage(row,t,{ordinary:next})}/>:<span aria-label="不允许开放">—</span>}</td>
        <td>{trust.risk==='destructive'?'两次':trust.risk==='write'?'一次':'不需要'}</td>
        <td>{trust.allowed&&trust.risk==='read'?<div className="ckm-debug"><Button variant="ghost" size="sm" disabled={blocked||!t.authorized} onClick={()=>setDebug({row,tool:t})}>试调 ›</Button>
          <span className="ckm-manual"><Checkbox className="ckm-check-icon" label={t.toolName+' 仅允许手动调试'} checked={draft.authorized&&draft.mode==='manual_debug_only'} disabled={blocked||stale}
           onChange={next=>stage(row,t,{authorized:next,ordinary:false,mode:'manual_debug_only'})}/><span aria-hidden="true">仅手动</span></span></div>:<span className="ckm-help">仅只读可试调</span>}</td>
       </tr>
      })}</tbody></table></div>
    </>}
    {stale&&<p className="ckm-alert" role="alert">工具或连接修订已变化，旧草稿不会自动执行。
     <Button variant="outline" onClick={()=>{setScopes(s=>Object.fromEntries(Object.entries(s).filter(([,d])=>d.connectionId!==row.connectionId)));setScopeConflicts(old=>new Set([...old].filter(id=>id!==row.connectionId)))}}>清除此连接的旧策略草稿</Button></p>}
    <footer>
     <span className="ckm-help">{changed.length?changed.length+' 项策略尚未保存。':'会话输出期间不会扩张授权。'}</span>
     <div className="ckm-card-buttons"><Button variant="outline" disabled={blocked} onClick={()=>setEdit({base:row})}>编辑配置</Button>
     <Button variant="outline" disabled={blocked||!row.enabled} onClick={()=>void remote(row,'handshake')}>测试连接</Button>
     <Button variant="outline" disabled={blocked||!row.enabled} onClick={()=>void remote(row,'syncTools')}>{busy===row.connectionId?'正在处理…':row.handshakeState==='pending'?'握手并查能力':'同步能力'}</Button>
     {row.tools.length>0&&<Button variant="primary" disabled={blocked||!changed.length||stale} onClick={()=>void saveScopes(row)}>保存策略</Button>}</div>
    </footer>
   </article>
  })}
  <section className="ckm-note"><strong>凭据与输出安全</strong><p>明文仅在专用凭据框短暂输入；列表仅显示是否已保存。远端身份无法核验、工具定义变化或不能证明只读时，不授予自动调用权限。</p></section>
  {edit&&<Edit {...(edit.base?{base:edit.base}:{})} invoke={invoke} refresh={refresh} onSaved={()=>setNote('已登记 MCP 服务，未建立连接，也未授予任何工具权限。')} onClose={()=>setEdit(undefined)}/>}
  {debug&&<Debug connection={debug.row} tool={debug.tool} invoke={invoke} onClose={()=>setDebug(undefined)}/>}
 </div>
}
