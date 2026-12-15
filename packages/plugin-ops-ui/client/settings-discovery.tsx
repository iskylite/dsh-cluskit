import {useCallback,useEffect,useRef,useState} from 'react'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {DiscoveryBinding,DiscoveryKind,DiscoveryScope,McpPlan} from '@cluskit/plugin-ops-mcp'
import {unverifiedHost,type ConnectionRow} from './settings-mcp-model.ts'
import {Button,Checkbox,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import './settings-discovery.css'

const sources={inband_ssh:'带内 SSH',outband_redfish:'带外 Redfish',mcp_source:'联合发现（SSH 与 Redfish）'} satisfies Record<DiscoveryKind,string>
const sourceOptions=(Object.keys(sources) as DiscoveryKind[]).map(value=>({value,label:sources[value]}))
const rangeOptions=[{value:'targets',label:'指定目标'},{value:'ipRange',label:'IPv4 范围'}] as const
const misfireOptions=[{value:'skip',label:'跳过'},{value:'catch_up_once',label:'仅补跑一次'}] as const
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
const digest=/^[0-9a-f]{64}$/u
export function reviewedDiscoverySource(c:ConnectionRow|undefined):DiscoveryBinding|null{
 if(!c?.enabled||c.handshakeState!=='healthy')return null
 const entries=tools.map(([name])=>c.tools.find(t=>t.toolName===name))
 if(!entries.every(r=>r?.semanticEffect==='read'&&r.readOnlyHint===true&&r.destructiveHint!==true&&r.schemaError===null&&digest.test(r.digest)))return null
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
 if(/conflict/u.test(v))return '配置已变化，当前草稿已保留。请重新核对最新设置。'
 if(/mcp_semantics_review_required/u.test(v))return '发现工具的只读语义尚未审核或已失效。请重新审核三项工具，再刷新发现来源。'
 if(/source_unavailable|policy_unverified|stale_definition/u.test(v))return '发现来源不可用。先核对连接、握手状态和只读能力，再重新复核。'
 if(/discovery_name/u.test(v))return '请输入 1 到 120 字的计划名称。'
 if(/timezone|time.zone/u.test(v))return '请输入有效 IANA 时区，例如 UTC 或 Asia/Shanghai。'
 if(/cron|schedul/u.test(v))return '计划时间无效，请使用五段 Cron，例如 0 3 * * *。'
 if(/overlapping|duplicate/u.test(v))return '目标或地址范围有重复或重叠，请缩小范围。'
 if(/too_large|discovery_targets|discovery_range|discovery_scope/u.test(v))return '请填写明确的服务器名、IPv4 地址或有界的 IPv4 范围，总数不超过 256。'
 if(/bmc_map|bmc_range/u.test(v))return '带外地址映射不正确；请使用 节点名=带外地址（可含端口）。'
 return '未能核对发现计划。没有执行发现，请检查连接和配置后重试。'
}
type ListedPlan=Plan|(Omit<Plan,'review'>&{selection:McpPlan;reviewState:string;reviewReason:string|null})
function Rows({plans,connections,onEdit}:{plans:ListedPlan[];connections:ConnectionRow[];onEdit:(p:Plan)=>void}){
 return <ul className="ckd-plans">{plans.map(p=>{
  const c=connections.find(x=>x.connectionId===p.connectionId),r=reviewedDiscoverySource(c)
  const current='review' in p?('reviewState' in p?p.reviewState!=='needs_review':true)&&!!r&&r.revision===p.review.revision&&r.discoverDigest===p.review.discoverDigest&&r.statusDigest===p.review.statusDigest&&r.streamDigest===p.review.streamDigest:
    p.reviewState==='ready'&&!!c?.tools.some(t=>t.toolName===p.selection.toolName&&t.digest===p.selection.toolDigest&&!t.schemaError)
  return <li key={p.planId}>
   <span><strong>{p.name}</strong><small>{sources[p.sourceKind]} · {c?.name??'未找到来源'} · 版本 {p.revision}</small></span>
   {c&&unverifiedHost(c.config)&&<Tag tone="danger">未校验主机身份</Tag>}
   <Tag tone={!current?'warning':p.enabled?'success':'neutral'}>{!current?'来源待复核':p.enabled?'已启用':'已停用'}</Tag>
   {'review' in p?<Button variant="outline" onClick={()=>onEdit(p)}>编辑发现计划</Button>:<small>{p.selection.toolName} · 从助手复核计划</small>}
   <small className="ckd-schedule">{p.cronExpr} · {p.timezone}{p.enabled&&current&&p.nextScheduledAt? ' · 下次 '+new Intl.DateTimeFormat('zh-CN',{timeZone:p.timezone,dateStyle:'short',timeStyle:'short'}).format(p.nextScheduledAt):''}</small>
  </li>
 })}</ul>
}

export function DiscoverySettings({connection}:{connection:ConnectionHandle}){
 const [open,toggle]=useState(false),[data,setData]=useState<{plans:ListedPlan[];connections:ConnectionRow[]}|null>(null)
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
  const [plans,connections]=await Promise.all([call<ListedPlan[]>('cluskit.ledger/listDiscoveryPlans',signal,{}),call<ConnectionRow[]>('cluskit.mcp/list',signal)])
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
   if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent('cluskit:discovery-plans-changed'))
   try{const v=await read(c.signal);if(!c.signal.aborted)setData(v)}catch{if(!c.signal.aborted)setError('已保存，但未能刷新列表。')}
  }catch(e){
   if(c.signal.aborted)return
   reset();setError(safeError(e))
   try{
    const v=await read(c.signal)
    if(!c.signal.aborted){setData(v);const latest=v.plans.find(x=>x.planId===review.planId);if(latest&&'review' in latest&&latest.revision!==review.revision)setConflict(latest)}
   }catch{/* keep the draft and original revision if refresh could not certify a replacement */}
  }finally{if(!c.signal.aborted)working(false);editing.current=false}
 }
 const selected=data?.connections.find(c=>c.connectionId===draft?.connectionId)
 return <SettingsDisclosure className="ckd" testId="cluskit-discovery-settings" title="发现计划" open={open} onOpenChange={toggle}>
  {open&&<div className="ckd-body">
   <p>定时发现仅使用已复核的 Cluskit2 连接，只读运行。保存不会立即扫描。即时发现和手工录入请前往资产台账。</p>
   <div className="ckd-actions">
    <Button size="sm" variant="ghost" onClick={()=>void load()} disabled={busy}>刷新发现来源</Button>
    <Button size="sm" variant="outline" onClick={()=>begin()} disabled={busy||!data}>新增发现计划</Button>
   </div>
   {data?<>{data.plans.length?<Rows {...data} onEdit={begin}/>:<p>没有已登记的发现计划。</p>}
    {!data.connections.some(c=>reviewedDiscoverySource(c))&&<p>没有可用的 Cluskit2 发现来源。请先同步工具列表，逐项审核 discover、task_status 和 task_stream 的只读语义，再刷新发现来源。</p>}</>:busy&&<p role="status">正在读取发现计划和连接…</p>}
   {draft&&<fieldset disabled={busy}>
    <legend>{draft.planId?'编辑发现计划':'新增发现计划'}</legend>
    <div className="ckd-fields">
    <label>计划名称<SettingsInput maxLength={120} value={draft.name} onChange={e=>update({name:e.currentTarget.value})}/></label>
    <div className="ckd-field"><span>发现来源</span><DshSelect label="发现来源" value={draft.connectionId} disabled={busy}
     options={[{value:'',label:'请选择已核对的连接'},...(draft.connectionId&&!selected?[{value:draft.connectionId,label:'原连接已移除',disabled:true}]:[]),
      ...(data?.connections.map(c=>{const ready=!!reviewedDiscoverySource(c);return {value:c.connectionId,label:c.name+(ready?'':'（来源不可用）'),disabled:!ready}})??[])]}
     onChange={value=>update({connectionId:value})}/></div>
    <div className="ckd-field"><span>发现方式</span><DshSelect label="发现方式" value={draft.sourceKind} options={sourceOptions}
     disabled={busy} onChange={value=>update({sourceKind:value,bmcRange:'',bmcMap:''})}/></div>
    <div className="ckd-field"><span>范围类型</span><DshSelect label="范围类型" value={draft.rangeMode} options={rangeOptions}
     disabled={busy} onChange={value=>update({rangeMode:value,range:'',bmcRange:'',bmcMap:''})}/></div>
    <label className="ckd-wide">{draft.rangeMode==='targets'?'目标主机名或 IPv4':'IPv4 范围（CIDR 或起止地址）'}
     <SettingsTextarea rows={2} maxLength={65536} value={draft.range} onChange={e=>update({range:e.currentTarget.value})}
      placeholder={draft.rangeMode==='targets'?'例如 node-a, node-b':'例如 192.0.2.10-192.0.2.12 或 192.0.2.32/29'}/></label>
    {draft.sourceKind==='mcp_source'&&draft.rangeMode==='ipRange'&&<label className="ckd-wide">独立带外 IPv4 范围（可选）
     <SettingsTextarea rows={2} maxLength={2048} value={draft.bmcRange} onChange={e=>update({bmcRange:e.currentTarget.value,bmcMap:''})}/></label>}
    {draft.sourceKind==='mcp_source'&&!draft.bmcRange.trim()&&<label className="ckd-wide">节点到带外地址映射（可选）
     <SettingsTextarea rows={2} maxLength={65536} value={draft.bmcMap} onChange={e=>update({bmcMap:e.currentTarget.value})} placeholder="例如 node-a=198.51.100.8"/></label>}
    <label>Cron（五段）<SettingsInput maxLength={160} value={draft.cronExpr} onChange={e=>update({cronExpr:e.currentTarget.value})} placeholder="例如 0 3 * * *"/></label>
    <label>IANA 时区<SettingsInput maxLength={80} value={draft.timezone} onChange={e=>update({timezone:e.currentTarget.value})} placeholder="UTC 或 Asia/Shanghai"/></label>
    <div className="ckd-field"><span>错过计划时间时</span><DshSelect label="错过计划时间时" value={draft.misfirePolicy} options={misfireOptions}
     disabled={busy} onChange={value=>update({misfirePolicy:value})}/></div>
    <Checkbox className="ckd-check" checked={draft.enabled} disabled={busy} onChange={enabled=>update({enabled})} label="保存后启用定时发现"/>
    </div>
    {conflict&&<div className="ckd-review" aria-label="发现计划配置冲突" role="region"><p>其他窗口已保存「{conflict.name}」版本 {conflict.revision}。当前草稿仍保留。</p>
     <Button variant="outline" onClick={()=>{setDraft({...draft,revision:conflict.revision});setConflict(null);reset();setError('')}}>保留草稿并重新复核</Button>{' '}
     <Button variant="outline" onClick={()=>begin(conflict)}>使用最新版本</Button>
    </div>}
    <div className="ckd-actions"><Button variant="outline" onClick={()=>{setDraft(null);setConflict(null);reset();setError('')}}>取消编辑</Button>
     <Button variant="outline" onClick={createReview} disabled={!reviewedDiscoverySource(selected)||!!conflict}>复核发现计划</Button></div>
    {review&&<div className="ckd-review" role="region" aria-label="复核范围与发现来源">
     <strong>{review.name} · {sources[review.sourceKind]} · {selected?.name}（已核对的连接）</strong>
     <dl><dt>目标范围</dt><dd>{(review.scope.targets??review.scope.ipRange??[]).join('、')}</dd>
      {review.scope.bmcRange&&<><dt>带外范围</dt><dd>{review.scope.bmcRange.join('、')}</dd></>}
      {!!review.scope.bmcMap&&<><dt>带外映射</dt><dd>{Object.entries(review.scope.bmcMap).map(([k,v])=>k+'='+v).join('、')}</dd></>}
      <dt>时间</dt><dd>{review.cronExpr} · {review.timezone} · {review.misfirePolicy==='skip'?'错过后跳过':'仅补跑一次'} · {review.enabled?'启用':'保存为停用'}</dd>
      {tools.map(([,name])=><div key={name}><dt>{name}</dt><dd>已核对只读能力</dd></div>)}
     </dl>
     <Checkbox className="ckd-check" checked={agree} disabled={busy} onChange={setAgree} label="已核对连接、工具、只读范围和计划时间"/>
     <Button variant="primary" onClick={()=>void save()} disabled={!agree||busy}>确认保存发现计划</Button>
    </div>}
   </fieldset>}
   {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  </div>}
 </SettingsDisclosure>
}
