import {useCallback,useEffect,useRef,useState} from 'react'
import {Button,Checkbox,Input,Modal,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'

export type VaultChannel='inband_ssh'|'outband_bmc'
export type VaultAuthType='password'|'private_key'|'keyless'
export interface VaultCredRow{
 credId:string
 name:string
 channel:VaultChannel
 authType:VaultAuthType
 username:string
 scope:{kind:'cluster'|'pod'|'rack'|'nodeset';refs:string[];label?:string}
 status:'ok'|'auth_failed'
 failureCount:number
 lastErrorCode:string|null
 hasSecret:boolean
 updatedAt:number
}

export interface LocalCredentialVaultProps{
 call:<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
}

const channelLabels:Record<VaultChannel,string>={
 inband_ssh:'带内 SSH',
 outband_bmc:'带外 BMC',
}

const authTypeLabels:Record<VaultAuthType,string>={
 password:'账号密码',
 private_key:'SSH 私钥',
 keyless:'SSH 免密',
}

/**
 * SVG 32: Local Encrypted Credential Vault inside Settings Tab 1 ("MCP 与能力开放").
 * Uses uncontrolled DOM inputs (`data-secret`) so plaintext passwords NEVER enter React state.
 */
export function LocalCredentialVault({call}:LocalCredentialVaultProps){
 const [rows,setRows]=useState<VaultCredRow[]>([])
 const [open,setOpen]=useState(false)
 const [editing,setEditing]=useState<VaultCredRow|null>(null)
 const [name,setName]=useState('')
 const [channel,setChannel]=useState<VaultChannel>('inband_ssh')
 const [authType,setAuthType]=useState<VaultAuthType>('password')
 const [username,setUsername]=useState('root')
 const [scopeKind,setScopeKind]=useState<'cluster'|'pod'|'rack'|'nodeset'>('cluster')
 const [scopeRefs,setScopeRefs]=useState('Cluster-A')
 const [distributeKey,setDistributeKey]=useState(false)
 const [notice,setNotice]=useState<string|null>(null)
 const [busy,setBusy]=useState(false)
 const formRef=useRef<HTMLFormElement|null>(null)

 const load=useCallback(async()=>{
  try{
   const res=await call<{items:VaultCredRow[]}>('cluskit.ui/listCredentials',{})
   setRows(res?.items??[])
  }catch{
   setNotice('读取本地加密凭据库失败。')
  }
 },[call])

 useEffect(()=>{void load()},[load])

 const clearSecrets=()=>{
  formRef.current?.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('[data-secret]').forEach(el=>{el.value=''})
 }

 const openCreate=()=>{
  setEditing(null);setName('');setChannel('inband_ssh');setAuthType('password')
  setUsername('root');setScopeKind('cluster');setScopeRefs('Cluster-A');setDistributeKey(false)
  setNotice(null);setOpen(true)
 }

 const openEdit=(r:VaultCredRow)=>{
  setEditing(r);setName(r.name);setChannel(r.channel);setAuthType(r.authType)
  setUsername(r.username);setScopeKind(r.scope.kind);setScopeRefs(r.scope.refs.join(','));setDistributeKey(false)
  setNotice(null);setOpen(true)
 }

 const closeModal=()=>{
  clearSecrets()
  setOpen(false)
 }

 const handleChannelChange=(next:VaultChannel)=>{
  setChannel(next)
  if(next==='outband_bmc'&&authType!=='password')setAuthType('password')
 }

 const save=async(recover=false)=>{
  const secretEl=formRef.current?.elements.namedItem('vaultSecret') as HTMLInputElement|HTMLTextAreaElement|null
  const passEl=formRef.current?.elements.namedItem('vaultPassphrase') as HTMLInputElement|null
  const secret=secretEl?.value??''
  const passphrase=passEl?.value??''
  clearSecrets()
  setBusy(true);setNotice(null)
  try{
   const refs=scopeRefs.split(/[,\s]+/).map(s=>s.trim()).filter(Boolean)
   await call(recover&&editing?'cluskit.ui/recoverCredential':'cluskit.ui/saveCredential',{
    ...(editing?{credId:editing.credId}:{}),
    name:name.trim()||`${channelLabels[channel]} 凭据`,
    channel,
    authType,
    username:username.trim(),
    ...(secret?{secret}:{}),
    ...(passphrase?{passphrase}:{}),
    scope:{kind:scopeKind,refs,label:refs.join(', ')},
    ...(distributeKey&&channel==='inband_ssh'&&authType==='password'?{distributeSshKey:true}:{}),
   })
   setOpen(false)
   await load()
   setNotice(recover?'已更新凭据并触发验证恢复。':'凭据已使用 AES-256-GCM 加密保存。')
  }catch{
   setNotice('保存凭据失败，请核对必填字段后重试。')
  }finally{setBusy(false)}
 }

 const remove=async(credId:string)=>{
  setBusy(true);setNotice(null)
  try{
   await call('cluskit.ui/deleteCredential',{credId})
   await load()
  }catch{setNotice('删除凭据失败。')}
  finally{setBusy(false)}
 }

 const columns:readonly OpsTableColumn<VaultCredRow>[]=[
  {key:'name',header:'凭据名',render:r=><strong>{r.name}</strong>},
  {key:'channel',header:'通道',render:r=><Tag tone={r.channel==='inband_ssh'?'info':'warning'}>{channelLabels[r.channel]}</Tag>},
  {key:'authType',header:'认证方式',render:r=>authTypeLabels[r.authType]},
  {key:'username',header:'用户名',render:r=><code>{r.username}</code>},
  {key:'status',header:'状态',render:r=><Tag tone={r.status==='ok'?'success':'danger'}>{r.status==='ok'?'正常':'认证失败已熔断'}</Tag>},
  {key:'scope',header:'绑定范围',render:r=><span>{r.scope.label||r.scope.refs.join(', ')||'未绑定'}</span>},
  {key:'actions',header:'操作',render:r=><div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
   <Button size="sm" variant="ghost" onClick={()=>openEdit(r)}>{r.status==='auth_failed'?'更新密码并恢复':'改密'}</Button>
   <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void remove(r.credId)}>删除</Button>
  </div>},
 ]

 return <section className="cluskit-settings-card" data-testid="cluskit-credential-vault" style={{marginTop:16,padding:14,border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:10}}>
  <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,marginBottom:8,flexWrap:'wrap'}}>
   <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
    <h3 style={{margin:0,fontSize:14}}>本地加密凭据库</h3>
    <Tag>{'<DSH_HOME>/cluskit/ · AES-256-GCM'}</Tag>
   </div>
   <Button size="sm" variant="primary" onClick={openCreate}>+ 新建凭据</Button>
  </div>
  <p style={{margin:'0 0 10px',fontSize:12,color:'var(--dsh-text-muted,#6b7280)'}}>
   热备份导出自动剔除密文；严禁将密码或密文写入台账主表、对话消息、LLM Prompt 或归档回执。
  </p>
  {notice&&<div style={{marginBottom:8,fontSize:12,color:'var(--dsh-text-muted,#4b5563)'}} role="status">{notice}</div>}
  <OpsDataTable maxHeight="fit"
   columns={columns}
   rows={rows}
   getRowKey={r=>r.credId}
   pageSize={10}
   freezeFirstColumn="auto"
   emptyText="暂未保存目标节点加密凭据"
  />
  {open&&<Modal open title={editing?'编辑加密凭据':'新建加密凭据'} closeLabel="关闭" onClose={closeModal}>
   <form ref={formRef} onSubmit={e=>{e.preventDefault();void save(editing?.status==='auth_failed')}} style={{display:'flex',flexDirection:'column',gap:10,minWidth:420}}>
    <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
     <span>凭据名称</span>
     <Input value={name} onChange={e=>setName(e.target.value)} placeholder="例如：Cluster-A 默认 BMC"/>
    </label>
    <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8}}>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>通道</span>
      <select value={channel} onChange={e=>handleChannelChange(e.target.value as VaultChannel)} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
       <option value="inband_ssh">带内 SSH</option>
       <option value="outband_bmc">带外 BMC（Redfish / IPMI）</option>
      </select>
     </label>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>认证方式</span>
      <select value={authType} onChange={e=>setAuthType(e.target.value as VaultAuthType)} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
       <option value="password">账号密码</option>
       {channel==='inband_ssh'&&<option value="private_key">SSH 私钥</option>}
       {channel==='inband_ssh'&&<option value="keyless">SSH 免密</option>}
      </select>
     </label>
    </div>
    <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
     <span>用户名</span>
     <Input value={username} onChange={e=>setUsername(e.target.value)} placeholder="root / admin"/>
    </label>
    {authType!=='keyless'&&<label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
     <span>{authType==='private_key'?'SSH 私钥（非受控 DOM · 提交即加密）':'密码（非受控 DOM · 提交即加密 · 不进 React State）'}</span>
     {authType==='private_key'
      ?<textarea name="vaultSecret" data-secret autoComplete="off" spellCheck={false} rows={4} style={{borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:8,fontFamily:'monospace',fontSize:12}} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"/>
      :<input name="vaultSecret" type="password" data-secret autoComplete="new-password" style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}} placeholder={editing?'留空保留原加密凭据':'输入目标账号密码'}/>}
    </label>}
    {authType==='private_key'&&<label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
     <span>私钥口令（Passphrase，可选）</span>
     <input name="vaultPassphrase" type="password" data-secret autoComplete="new-password" style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}/>
    </label>}
    <div style={{display:'grid',gridTemplateColumns:'140px 1fr',gap:8}}>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>绑定作用域</span>
      <select value={scopeKind} onChange={e=>setScopeKind(e.target.value as typeof scopeKind)} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
       <option value="cluster">Cluster 默认根</option>
       <option value="pod">POD</option>
       <option value="rack">Rack</option>
       <option value="nodeset">指定节点集</option>
      </select>
     </label>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>作用域对象引用（防跨主机误发）</span>
      <Input value={scopeRefs} onChange={e=>setScopeRefs(e.target.value)} placeholder="Cluster-A / pod-01 / rack-b03"/>
     </label>
    </div>
    {channel==='inband_ssh'&&authType==='password'&&<Checkbox label="测试连通后分发控制机公钥转为 SSH 免密" checked={distributeKey} onChange={setDistributeKey}/>}
    <div style={{display:'flex',justifyContent:'flex-end',gap:8,marginTop:8}}>
     {channel==='inband_ssh'&&authType==='password'&&distributeKey&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void save(false)}>测试并分发</Button>}
     <Button size="sm" variant="outline" onClick={closeModal}>取消</Button>
     <Button size="sm" variant="primary" type="submit" disabled={busy}>{editing?.status==='auth_failed'?'更新密码并恢复':'加密保存'}</Button>
    </div>
   </form>
  </Modal>}
 </section>
}
