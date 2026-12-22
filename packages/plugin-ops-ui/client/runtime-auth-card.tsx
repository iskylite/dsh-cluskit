import {useRef,useState} from 'react'
import {Button,Checkbox,Input,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {VaultChannel,VaultCredRow} from './settings-credentials.tsx'

export interface RuntimeAuthCardProps{
 cardId:string
 taskId:string
 taskLabel:string
 targetScopeLabel:string
 channel:VaultChannel
 state:'waiting_auth'|'auth_failed'
 reason:string
 skipCount?:number
 credId?:string
 credName?:string
 pausedTaskCount?:number
 /** Reusable credentials — caller MUST pass list; component filters same-channel & status=ok only. */
 existingCreds:readonly VaultCredRow[]
 defaultUsername?:string
 defaultScopeKind?:'node'|'rack'|'pod'|'cluster'
 onSubmit:(payload:{
  cardId:string
  taskId:string
  channel:VaultChannel
  mode:'once'|'bind'|'reuse'|'recover'
  credId?:string
  username?:string
  secret?:string
  scopeKind?:'node'|'rack'|'pod'|'cluster'
  distributeSshKey?:boolean
 })=>Promise<void>
 onCancel:()=>void
}

/**
 * SVG 33: Two-state runtime credential A2UI card:
 * - State 1: `waiting_auth` (missing credential prompt)
 * - State 2: `auth_failed · 已暂停` (circuit-broken recovery)
 *
 * Security redline: password/key inputs are strictly UNCONTROLLED DOM (`data-secret`),
 * NEVER stored in React state, chat messages, or LLM prompts.
 */
export function RuntimeAuthCard(p:RuntimeAuthCardProps){
 const [authChoice,setAuthChoice]=useState<'password'|'private_key'|'reuse'>('password')
 const [saveMode,setSaveMode]=useState<'once'|'bind'>('bind')
 const [scopeKind,setScopeKind]=useState<'node'|'rack'|'pod'|'cluster'>(p.defaultScopeKind??'rack')
 const [username,setUsername]=useState(p.defaultUsername??(p.channel==='outband_bmc'?'admin':'root'))
 const [reuseCredId,setReuseCredId]=useState('')
 const [distributeKey,setDistributeKey]=useState(false)
 const [busy,setBusy]=useState(false)
 const [error,setError]=useState<string|null>(null)
 const formRef=useRef<HTMLFormElement|null>(null)

 // Dropdown 1 rule (Patch 3 §3.6 SVG 33): ONLY same channel AND status === 'ok'.
 const reusableCreds=p.existingCreds.filter(c=>c.channel===p.channel&&c.status==='ok')

 const wipe=()=>{
  formRef.current?.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[data-secret]').forEach(el=>{el.value=''})
 }

 const submit=async(e:React.FormEvent)=>{
  e.preventDefault()
  const secretEl=formRef.current?.elements.namedItem('runtimeSecret') as HTMLInputElement|HTMLTextAreaElement|null
  const secret=secretEl?.value??''
  wipe()
  setBusy(true);setError(null)
  try{
   if(p.state==='auth_failed'){
    if(!secret){setError('请输入更新后的凭据密码。');return}
    await p.onSubmit({
     cardId:p.cardId,
     taskId:p.taskId,
     channel:p.channel,
     mode:'recover',
     ...(p.credId?{credId:p.credId}:{}),
     secret,
    })
    return
   }
   if(authChoice==='reuse'){
    if(!reuseCredId){setError('请选择一条可用的已有凭据。');return}
    await p.onSubmit({
     cardId:p.cardId,
     taskId:p.taskId,
     channel:p.channel,
     mode:'reuse',
     credId:reuseCredId,
    })
    return
   }
   if(!secret){setError('请输入凭据内容。');return}
   await p.onSubmit({
    cardId:p.cardId,
    taskId:p.taskId,
    channel:p.channel,
    mode:saveMode==='once'?'once':'bind',
    username:username.trim(),
    secret,
    ...(saveMode==='bind'?{scopeKind}:{}),
    ...(distributeKey&&p.channel==='inband_ssh'&&authChoice==='password'?{distributeSshKey:true}:{}),
   })
  }catch{
   setError('提交凭据失败，请稍后重试。')
  }finally{setBusy(false)}
 }

 const channelText=p.channel==='outband_bmc'?'带外 BMC':'带内 SSH'

 if(p.state==='auth_failed'){
  return <form ref={formRef} onSubmit={e=>void submit(e)} className="cluskit-a2ui-card" data-testid="runtime-auth-failed-card" style={{padding:12,border:'1px solid #fecaca',borderRadius:10,display:'flex',flexDirection:'column',gap:8}}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
    <strong>定时任务认证失败已熔断</strong>
    <Tag tone="danger">auth_failed · 已暂停</Tag>
   </div>
   <dl style={{display:'grid',gridTemplateColumns:'84px 1fr',gap:'4px 8px',fontSize:12,margin:0}}>
    <dt>关联凭据</dt><dd style={{margin:0}}>{p.credName??p.credId??'—'}</dd>
    <dt>原因</dt><dd style={{margin:0}}>{p.reason}{p.pausedTaskCount?`（已自动暂停 ${p.pausedTaskCount} 个依赖任务，已合并为 1 张卡片）`:''}</dd>
   </dl>
   <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
    <span>输入新密码（加密覆盖原凭据）</span>
    <input name="runtimeSecret" type="password" data-secret autoComplete="new-password" placeholder={`请输入更新后的${channelText}密码…`} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}/>
   </label>
   <div style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>提交后仅单次验证 1 台代表节点；验证成功自动解除熔断并恢复原调度周期。</div>
   {error&&<div role="alert" style={{fontSize:12,color:'#dc2626'}}>{error}</div>}
   <div style={{display:'flex',justifyContent:'flex-end',gap:8}}>
    <Button size="sm" variant="outline" onClick={()=>{wipe();p.onCancel()}}>保持暂停</Button>
    <Button size="sm" variant="primary" type="submit" disabled={busy}>更新凭据并验证恢复</Button>
   </div>
  </form>
 }

 return <form ref={formRef} onSubmit={e=>void submit(e)} className="cluskit-a2ui-card" data-testid="runtime-waiting-auth-card" style={{padding:12,border:'1px solid #fde68a',borderRadius:10,display:'flex',flexDirection:'column',gap:8}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
   <strong>需要节点认证凭据</strong>
   <Tag tone="warning">waiting_auth</Tag>
  </div>
  <dl style={{display:'grid',gridTemplateColumns:'84px 1fr',gap:'4px 8px',fontSize:12,margin:0}}>
   <dt>触发任务</dt><dd style={{margin:0}}>{p.taskLabel}{p.skipCount?`（已跳过 ${p.skipCount} 次）`:''}</dd>
   <dt>目标范围</dt><dd style={{margin:0}}>{p.targetScopeLabel}</dd>
   <dt>所需通道</dt><dd style={{margin:0}}>{channelText}</dd>
   <dt>原因</dt><dd style={{margin:0}}>{p.reason}</dd>
  </dl>
  <div style={{display:'flex',gap:12,fontSize:12,flexWrap:'wrap',alignItems:'center'}}>
   <label style={{display:'flex',gap:4,alignItems:'center',cursor:'pointer'}}>
    <input type="radio" name={`auth-${p.cardId}`} checked={authChoice==='password'} onChange={()=>setAuthChoice('password')}/>账号密码
   </label>
   {p.channel==='inband_ssh'&&<label style={{display:'flex',gap:4,alignItems:'center',cursor:'pointer'}}>
    <input type="radio" name={`auth-${p.cardId}`} checked={authChoice==='private_key'} onChange={()=>setAuthChoice('private_key')}/>SSH 私钥
   </label>}
   <label style={{display:'flex',gap:4,alignItems:'center',cursor:'pointer'}}>
    <input type="radio" name={`auth-${p.cardId}`} checked={authChoice==='reuse'} onChange={()=>setAuthChoice('reuse')}/>复用已有凭据
   </label>
  </div>

  {authChoice==='reuse'?<label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
   <span>选择同通道可用凭据（已隐藏熔断与跨通道项）</span>
   <select value={reuseCredId} onChange={e=>setReuseCredId(e.target.value)} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
    <option value="">请选择凭据…</option>
    {reusableCreds.map(c=><option key={c.credId} value={c.credId}>{c.name} · {c.username}（{c.scope.label||c.scope.refs.join(', ')}）</option>)}
   </select>
   {reuseCredsHint(reusableCreds.length,reuseCredId)}
  </label>:<>
   <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
    <span>用户名</span>
    <Input value={username} onChange={e=>setUsername(e.target.value)} placeholder={p.channel==='outband_bmc'?'admin':'root'}/>
   </label>
   <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
    <span>{authChoice==='private_key'?'SSH 私钥（直走安全通道 · 不进对话/LLM）':'密码（直走安全通道 · 不进对话/LLM）'}</span>
    {authChoice==='private_key'
     ?<textarea name="runtimeSecret" data-secret autoComplete="off" spellCheck={false} rows={3} style={{borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:8,fontFamily:'monospace',fontSize:12}}/>
     :<input name="runtimeSecret" type="password" data-secret autoComplete="new-password" style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}/>}
   </label>
   <div style={{display:'flex',flexDirection:'column',gap:6,fontSize:12}}>
    <strong>凭据保存策略</strong>
    <label style={{display:'flex',gap:4,alignItems:'center'}}>
     <input type="radio" name={`save-${p.cardId}`} checked={saveMode==='once'} onChange={()=>setSaveMode('once')}/>
     仅本次使用（仅驻留宿主内存，本次任务结束后立即擦除）
    </label>
    <div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}>
     <label style={{display:'flex',gap:4,alignItems:'center'}}>
      <input type="radio" name={`save-${p.cardId}`} checked={saveMode==='bind'} onChange={()=>setSaveMode('bind')}/>
      加密保存并绑定至：
     </label>
     <select disabled={saveMode!=='bind'} value={scopeKind} onChange={e=>setScopeKind(e.target.value as typeof scopeKind)} style={{height:28,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 6px'}}>
      <option value="node">仅当前目标节点</option>
      <option value="rack">所属机柜（Rack，推荐）</option>
      <option value="pod">所属 POD</option>
      <option value="cluster">所属集群（Cluster 默认）</option>
     </select>
    </div>
    {p.channel==='inband_ssh'&&authChoice==='password'&&<Checkbox label="顺便分发控制机公钥，后续升级为 SSH 免密（推荐）" checked={distributeKey} onChange={setDistributeKey}/>}
   </div>
  </>}

  <div style={{padding:'6px 8px',borderRadius:6,background:'rgba(22,163,74,0.08)',border:'1px solid rgba(22,163,74,0.25)',fontSize:11,color:'#166534'}}>
   <div>安全承诺：输入的密码不会写入聊天记录、React State 或轨迹日志</div>
   <div>AI 模型全程仅收到不透明句柄（如 cred_8f2a），无法读取或回显明文。</div>
  </div>
  {error&&<div role="alert" style={{fontSize:12,color:'#dc2626'}}>{error}</div>}
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}}>
   <span style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>超过 24h 未处理将自动休眠，防卡片堆积</span>
   <div style={{display:'flex',gap:8}}>
    <Button size="sm" variant="outline" onClick={()=>{wipe();p.onCancel()}}>取消任务</Button>
    <Button size="sm" variant="primary" type="submit" disabled={busy}>提交并继续</Button>
   </div>
  </div>
 </form>
}

function reuseCredsHint(count:number,selected:string){
 if(count===0)return <span style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>当前通道暂无可用凭据，请直接输入。</span>
 if(selected)return <span style={{fontSize:11,color:'#2563eb'}}>提交后将自动扩展该凭据绑定范围以覆盖当前目标。</span>
 return null
}
