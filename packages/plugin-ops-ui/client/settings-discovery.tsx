import {useCallback,useEffect,useRef,useState} from 'react'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {DiscoveryBinding,DiscoveryKind,DiscoveryScope} from '@clusclaw/plugin-ops-mcp'
import type {ConnectionRow} from './settings-mcp-model.ts'
import './settings-discovery.css'

const sources={inband_ssh:'带内 SSH',outband_redfish:'带外 Redfish',mcp_source:'联合发现（SSH 与 Redfish）'} satisfies Record<DiscoveryKind,string>
const tools=[['discover','读取资产信息'],['task_status','核对原发现作业'],['task_stream','读取查证事件']] as const
type Plan={planId:string;revision:number;connectionId:string;name:string;sourceKind:DiscoveryKind;scope:DiscoveryScope;cronExpr:string;timezone:string;
 misfirePolicy:'skip'|'catch_up_once';enabled:boolean;review:DiscoveryBinding;nextScheduledAt:number|null}
export type DiscoveryDraft={planId?:string;revision?:number;name:string;connectionId:string;sourceKind:DiscoveryKind;'rangeMode':'targets'|'ipRange';
 range:string;bmcRange:string;bmcMap:string;cronExpr:string;timezone:string;misfirePolicy:Plan['misfirePolicy'];enabled:boolean}
type PlanRequest=Omit<Plan,'planId'|'revision'|'nextScheduledAt'>&Partial<Pick<Plan,'planId'|'revision'>>
const initial=():DiscoveryDraft=>({name:'',connectionId:'',sourceKind:'inband_ssh',rangeMode:'targets',range:'',bmcRange:'',bmcMap:'',
 cronExpr:'',timezone:'UTC',misfirePolicy:'skip',enabled:false})
const draftOf=(p:Plan):DiscoveryDraft=>({...initial(),planId:p.planId,revision:p.revision,name:p.name,connectionId:p.connectionId,sourceKind:p.sourceKind,
 rangeMode:p.scope.targets?'targets':'ipRange',range:(p.scope.targets??p.scope.ipRange??[]).join('\n'),bmcRange:p.scope.bmcRange?.join('\n')??'',
 bmcMap:Object.entries(p.scope.bmcMap??{}).map(([k,v])=>k+'='+v).join('\n'),cronExpr:p.cronExpr,timezone:p.timezone,misfirePolicy:p.misfirePolicy,enabled:p.enabled})
const strict='CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING=yes'
const clusconf=(s:string)=>s.startsWith('/')&&s.split('/').at(-1)==='clusconf'
const digest=/^[0-9a-f]{64}$/u
export function reviewedDiscoverySource(c:ConnectionRow|undefined):DiscoveryBinding|null{
 if(!c?.enabled||c.handshakeState!=='healthy')return null
 const x=c.config,local=x.transport==='stdio'&&clusconf(x.command)&&x.args.length===1&&x.args[0]==='mcp',
    ssh=x.transport==='ssh_stdio'&&x.command==='/usr/bin/env'&&x.args.length===3&&x.args[0]===strict&&clusconf(x.args[1]!)&&x.args[2]==='mcp'&&
      !!(x.target.fingerprint||x.target.knownHosts)&&(!x.jump||!!(x.jump.fingerprint||x.jump.knownHosts))
 if(!local&&!ssh)return null
 const entries=tools.map(([name])=>c.tools.find(t=>t.toolName===name))
 if(!entries.every(r=>r?.readOnlyHint===true&&r.destructiveHint!==true&&r.schemaError===null&&digest.test(r.digest)))return null
 // These three methods are reserved for the deterministic lease, not granted to a general agent.
 return {revision:c.revision,discoverDigest:entries[0]!.digest,statusDigest:entries[1]!.digest,streamDigest:entries[2]!.digest}
}
const fail=(code:string):never=>{throw Error(code)}
const tokens=(s:string)=>s.trim().split(/[\s,，]+/u).filter(Boolean)
function ip(s:string){
 const a=s.split('.')
 return a.length===4&&a.every(o=>/^(?:[1-9]\d{0,2}|0)$/u.test(o)&&Number(o)<256)?a.reduce((n,v)=>n*256+Number(v),0):undefined
}
const host=(s:string)=>s.length<=253&&s.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(v))
function bounds(value:string):[number,number]{
 const c=value.match(/^(.+)\/(\d{1,2})$/u)
 if(c){
  const first=ip(c[1]!),bits=Number(c[2])
  if(first!==undefined&&bits<=32){const n=2**(32-bits),start=Math.floor(first/n)*n;return [start+(n>2?1:0),start+n-(n>2?2:1)]}
 }
 const m=value.match(/^([^\-]+)-([^\-]+)$/u)
 if(m){
  const a=ip(m[1]!),b=ip(m[2]!)
  if(a!==undefined&&b!==undefined&&b>=a)return [a,b]
 }
 return fail('invalid_discovery_range')
}
export function discoveryPlanRequest(d:DiscoveryDraft,connection:ConnectionRow|undefined):PlanRequest{
 const review=reviewedDiscoverySource(connection)
 if(!review||connection?.connectionId!==d.connectionId)return fail('source_unavailable')
 const name=d.name.trim(),cronExpr=d.cronExpr.trim().replace(/\s+/gu,' '),timezone=d.timezone.trim()
 if(!name||name.length>120||/[\u0000-\u001f\u007f]/u.test(name))return fail('invalid_discovery_name')
 if(cronExpr.length>160||cronExpr.split(' ').length!==5)return fail('invalid_discovery_cron')
 if(!timezone||timezone.length>80||!/[A-Za-z]/u.test(timezone))return fail('invalid_discovery_timezone')
 try{new Intl.DateTimeFormat('zh-CN',{timeZone:timezone})}catch{return fail('invalid_discovery_timezone')}
 const list=tokens(d.range)
 if(!list.length)return fail('invalid_discovery_scope')
 if(new Set(list).size!==list.length)return fail('duplicate_discovery_scope')
 const scope:DiscoveryScope={}
 if(d.rangeMode==='targets'){
  if(list.length>256||!list.every(host))return fail('invalid_discovery_targets')
  scope.targets=list
 }else{
  if(list.length>32)return fail('invalid_discovery_range')
  scope.ipRange=list
 }
 const bmcRange=d.sourceKind==='mcp_source'&&d.rangeMode==='ipRange'?tokens(d.bmcRange):[]
 const map=d.sourceKind==='mcp_source'&&bmcRange.length===0?tokens(d.bmcMap):[]
 if(bmcRange.length>32)return fail('invalid_bmc_range')
 if(bmcRange.length)scope.bmcRange=bmcRange
 const all=[...(scope.ipRange??[]),...bmcRange].map(bounds).sort(([a],[b])=>a-b)
 if(all.some(([a],i)=>i>0&&all[i-1]![1]>=a))return fail('overlapping_discovery_range')
 if(all.reduce((n,[a,b])=>n+b-a+1,0)>256)return fail('discovery_scope_too_large')
 if(map.length){
  const pairs=new Map<string,string>()
  if(map.length>256)return fail('invalid_bmc_map')
  for(const entry of map){
   const [key,value,...rest]=entry.split('=')
   if(!key||!value||rest.length||!host(key)||scope.targets&&!scope.targets.includes(key)||pairs.has(key))return fail('invalid_bmc_map')
   const [address,port,...extra]=value.split(':')
   if(!address||!host(address)||extra.length||port!==undefined&&(!/^\d{1,5}$/u.test(port)||Number(port)<1||Number(port)>65535))return fail('invalid_bmc_map')
   pairs.set(key,value)
  }
  scope.bmcMap=Object.fromEntries(pairs)
 }
 return {name,connectionId:d.connectionId,sourceKind:d.sourceKind,scope,cronExpr,timezone,enabled:d.enabled,misfirePolicy:d.misfirePolicy,review,
  ...d.planId?{planId:d.planId,revision:d.revision!}:{}}
}
function safeError(e:unknown){
 const v=e instanceof Error?e.message.toLowerCase():''
 if(/quarantine/u.test(v))return '恢复隔离中暂不能保存发现计划。'
 if(/conflict/u.test(v))return '配置已变化，保留当前草稿。请重新核对修订。'
 if(/source_unavailable|policy_unverified|stale_definition/u.test(v))return '发现来源不可用。先核对连接、握手状态和只读能力，再重新复核。'
 if(/discovery_name/u.test(v))return '请输入 1 到 120 字的计划名称。'
 if(/timezone|time.zone/u.test(v))return '请输入有效 IANA 时区，例如 UTC 或 Asia/Shanghai。'
 if(/cron|schedul/u.test(v))return '计划时间无效，请使用五段 Cron，例如 0 3 * * *。'
 if(/overlapping|duplicate/u.test(v))return '目标或地址范围有重复或重叠，请缩小范围。'
 if(/too_large|discovery_targets|discovery_range|discovery_scope/u.test(v))return '请填写明确的服务器名、IPv4 地址或有界的 IPv4 范围，总数不超过 256。'
 if(/bmc_map|bmc_range/u.test(v))return '带外地址映射不正确；请使用 节点名=带外地址（可含端口）。'
 return '未能核对发现计划。没有执行发现，请检查连接和配置后重试。'
}
function Rows({plans,connections,onEdit}:{plans:Plan[];connections:ConnectionRow[];onEdit:(p:Plan)=>void}){
 return <ul className="ckd-plans">{plans.map(p=>{
  const c=connections.find(x=>x.connectionId===p.connectionId),r=reviewedDiscoverySource(c)
  const current=!!r&&r.revision===p.review.revision&&r.discoverDigest===p.review.discoverDigest&&r.statusDigest===p.review.statusDigest&&r.streamDigest===p.review.streamDigest
  return <li key={p.planId}>
   <span><strong>{p.name}</strong><small>{sources[p.sourceKind]} · {c?.name??'未找到来源'} · 版本 #{p.revision}</small></span>
   <span className="ckd-tag" data-tone={!current?'unavailable':p.enabled?'enabled':'disabled'}>{!current?'来源待复核':p.enabled?'已启用':'已停用'}</span>
   <button type="button" onClick={()=>onEdit(p)}>编辑发现计划</button>
   <small className="ckd-schedule">{p.cronExpr} · {p.timezone}{p.enabled&&current&&p.nextScheduledAt? ' · 下次 '+new Intl.DateTimeFormat('zh-CN',{timeZone:p.timezone,dateStyle:'short',timeStyle:'short'}).format(p.nextScheduledAt):''}</small>
  </li>
 })}</ul>
}

export function DiscoverySettings({connection}:{connection:ConnectionHandle}){
 const [open,toggle]=useState(false),[data,setData]=useState<{plans:Plan[];connections:ConnectionRow[]}|null>(null)
 const [draft,setDraft]=useState<DiscoveryDraft|null>(null),[review,setReview]=useState<PlanRequest|null>(null),[agree,setAgree]=useState(false)
 const [conflict,setConflict]=useState<Plan|null>(null),[busy,working]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('')
 const core=useRef<AbortController|null>(null)
 const editing=useRef(false)
 const call=useCallback(async<T,>(method:string,signal:AbortSignal,request?:object)=>{
  const result=await connection.rpc.call('/api',method,{args:request===undefined?{}:{request}},signal)
  if(!result.ok){const e=result.error;throw Error([e.code,e.message].filter(x=>typeof x==='string').join(' ').slice(0,512))}
  return result.value as T
 },[connection])
 const read=useCallback(async(signal:AbortSignal)=>{
  const [plans,connections]=await Promise.all([call<Plan[]>('cluskit.ledger/listDiscoveryPlans',signal,{}),call<ConnectionRow[]>('cluskit.mcp/list',signal)])
  return {plans,connections}
 },[call])
 const reset=()=>{setReview(null);setAgree(false)}
 const load=useCallback(async()=>{
  if(editing.current)return
  core.current?.abort()
  const c=new AbortController();core.current=c;working(true);setError('')
  try{const v=await read(c.signal);if(!c.signal.aborted){setData(v);setReview(null);setAgree(false)}}catch(e){if(!c.signal.aborted)setError(safeError(e))}
  finally{if(!c.signal.aborted)working(false)}
 },[read])
 useEffect(()=>{if(open)void load();return ()=>{core.current?.abort();editing.current=false}},[open,load])
 const update=(v:Partial<DiscoveryDraft>)=>{if(draft)setDraft({...draft,...v});reset();setNote('');setError('')}
 const begin=(p?:Plan)=>{setDraft(p?draftOf(p):initial());reset();setConflict(null);setNote('');setError('')}
 const createReview=()=>{
  if(!draft||busy||conflict)return
  setError('');setNote('');reset()
  try{setReview(discoveryPlanRequest(draft,data?.connections.find(c=>c.connectionId===draft.connectionId)))}catch(e){setError(safeError(e))}
 }
 const save=async()=>{
  if(!review||!agree||busy||editing.current||conflict)return
  const c=new AbortController();core.current?.abort();core.current=c;editing.current=true;working(true);setError('')
  try{
   await call<{planId:string;revision:number}>('cluskit.ledger/saveDiscoveryPlan',c.signal,review)
   if(c.signal.aborted)return
   setDraft(null);setConflict(null);reset();setNote(review.enabled?'计划已保存，按所选时区和时间运行。此次保存未发起即时发现。':'计划已保存为停用。未发起发现。')
   try{const v=await read(c.signal);if(!c.signal.aborted)setData(v)}catch{if(!c.signal.aborted)setError('已保存，但未能刷新列表。')}
  }catch(e){
   if(c.signal.aborted)return
   reset();setError(safeError(e))
   try{
    const v=await read(c.signal)
    if(!c.signal.aborted){setData(v);const latest=v.plans.find(x=>x.planId===review.planId);if(latest&&latest.revision!==review.revision)setConflict(latest)}
   }catch{/* keep the draft and original revision if refresh could not certify a replacement */}
  }finally{if(!c.signal.aborted)working(false);editing.current=false}
 }
 const selected=data?.connections.find(c=>c.connectionId===draft?.connectionId)
 return <details className="ckd" data-testid="cluskit-discovery-settings" onToggle={e=>toggle(e.currentTarget.open)}>
  <summary>发现计划</summary>
  {open&&<div className="ckd-body">
   <p>管理使用已复核 Cluskit2 连接的定时只读发现。登记与修改不会立即扫描。即时发现和手工录入仍在资产台账。</p>
   <div className="ckd-actions"><button type="button" onClick={()=>begin()} disabled={busy||!data}>新增发现计划</button>
    <button type="button" onClick={()=>void load()} disabled={busy}>刷新发现来源</button></div>
   {data?<>{data.plans.length?<Rows {...data} onEdit={begin}/>:<p>没有已登记的发现计划。</p>}
    {!data.connections.some(c=>reviewedDiscoverySource(c))&&<p>没有可用的 Cluskit2 发现来源。请先在上方登记并握手。</p>}</>:busy&&<p role="status">正在读取发现计划和连接…</p>}
   {draft&&<fieldset disabled={busy}>
    <legend>{draft.planId?'编辑发现计划':'新增发现计划'}</legend>
    <div className="ckd-fields">
    <label>计划名称<input maxLength={120} value={draft.name} onChange={e=>update({name:e.currentTarget.value})}/></label>
    <label>发现来源<select value={draft.connectionId} onChange={e=>update({connectionId:e.currentTarget.value})}>
     <option value="">请选择已核对的连接</option>
     {!!draft.connectionId&&!selected&&<option value={draft.connectionId} disabled>原连接已移除</option>}
     {data?.connections.map(c=><option key={c.connectionId} value={c.connectionId} disabled={!reviewedDiscoverySource(c)}>
      {c.name}{reviewedDiscoverySource(c)?'':'（来源不可用）'}</option>)}
    </select></label>
    <label>发现方式<select value={draft.sourceKind} onChange={e=>update({sourceKind:e.currentTarget.value as DiscoveryKind,bmcRange:'',bmcMap:''})}>
     {Object.entries(sources).map(([s,t])=><option key={s} value={s}>{t}</option>)}</select></label>
    <label>范围类型<select value={draft.rangeMode} onChange={e=>update({rangeMode:e.currentTarget.value as DiscoveryDraft['rangeMode'],range:'',bmcRange:'',bmcMap:''})}>
     <option value="targets">指定目标</option><option value="ipRange">IPv4 范围</option></select></label>
    <label className="ckd-wide">{draft.rangeMode==='targets'?'目标主机名或 IPv4':'IPv4 范围（CIDR 或起止地址）'}
     <textarea rows={2} maxLength={65536} value={draft.range} onChange={e=>update({range:e.currentTarget.value})}
      placeholder={draft.rangeMode==='targets'?'例如 node-a, node-b':'例如 192.0.2.10-192.0.2.12 或 192.0.2.32/29'}/></label>
    {draft.sourceKind==='mcp_source'&&draft.rangeMode==='ipRange'&&<label className="ckd-wide">独立带外 IPv4 范围（可选）
     <textarea rows={2} maxLength={2048} value={draft.bmcRange} onChange={e=>update({bmcRange:e.currentTarget.value,bmcMap:''})}/></label>}
    {draft.sourceKind==='mcp_source'&&!draft.bmcRange.trim()&&<label className="ckd-wide">节点到带外地址映射（可选）
     <textarea rows={2} maxLength={65536} value={draft.bmcMap} onChange={e=>update({bmcMap:e.currentTarget.value})} placeholder="例如 node-a=198.51.100.8"/></label>}
    <label>Cron（五段）<input maxLength={160} value={draft.cronExpr} onChange={e=>update({cronExpr:e.currentTarget.value})} placeholder="例如 0 3 * * *"/></label>
    <label>IANA 时区<input maxLength={80} value={draft.timezone} onChange={e=>update({timezone:e.currentTarget.value})} placeholder="UTC 或 Asia/Shanghai"/></label>
    <label>错过计划时间时<select value={draft.misfirePolicy} onChange={e=>update({misfirePolicy:e.currentTarget.value as Plan['misfirePolicy']})}>
     <option value="skip">跳过</option><option value="catch_up_once">仅补跑一次</option></select></label>
    <label className="ckd-check"><input type="checkbox" checked={draft.enabled} onChange={e=>update({enabled:e.currentTarget.checked})}/>保存后启用定时发现</label>
    </div>
    {conflict&&<div className="ckd-review" aria-label="发现计划配置冲突" role="region"><p>其他窗口已保存「{conflict.name}」版本 #{conflict.revision}。当前草稿仍保留。</p>
     <button type="button" onClick={()=>{setDraft({...draft,revision:conflict.revision});setConflict(null);reset();setError('')}}>保留草稿并重新复核</button>{' '}
     <button type="button" onClick={()=>begin(conflict)}>使用最新版本</button>
    </div>}
    <div className="ckd-actions"><button type="button" onClick={()=>{setDraft(null);setConflict(null);reset();setError('')}}>取消编辑</button>
     <button type="button" onClick={createReview} disabled={!reviewedDiscoverySource(selected)||!!conflict}>复核发现计划</button></div>
    {review&&<div className="ckd-review" role="region" aria-label="复核范围与发现来源">
     <strong>{review.name} · {sources[review.sourceKind]} · {selected?.name}（连接版本 #{review.review.revision}）</strong>
     <dl><dt>目标范围</dt><dd>{(review.scope.targets??review.scope.ipRange??[]).join('、')}</dd>
      {review.scope.bmcRange&&<><dt>带外范围</dt><dd>{review.scope.bmcRange.join('、')}</dd></>}
      {!!review.scope.bmcMap&&<><dt>带外映射</dt><dd>{Object.entries(review.scope.bmcMap).map(([k,v])=>k+'='+v).join('、')}</dd></>}
      <dt>时间</dt><dd>{review.cronExpr} · {review.timezone} · {review.misfirePolicy==='skip'?'错过后跳过':'仅补跑一次'} · {review.enabled?'启用':'保存为停用'}</dd>
      {tools.map(([,name],i)=><div key={name}><dt>{name}</dt><dd><code>{[review.review.discoverDigest,review.review.statusDigest,review.review.streamDigest][i]}</code></dd></div>)}
     </dl>
     <label className="ckd-check"><input type="checkbox" checked={agree} onChange={e=>setAgree(e.currentTarget.checked)}/>已核对连接、工具、只读范围和计划时间</label>
     <button type="button" className="ckd-primary" onClick={()=>void save()} disabled={!agree||busy}>确认保存发现计划</button>
    </div>}
   </fieldset>}
   {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  </div>}
 </details>
}
