import {useCallback,useEffect,useRef,useState} from 'react'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import type {DiscoveryBinding,DiscoveryKind,DiscoveryScope,McpPlan} from '@cluskit/plugin-ops-mcp'
import {unverifiedHost,type ConnectionRow} from './settings-mcp-model.ts'
import {Button,Checkbox,IconChevronDownOutlineRegular,IconChevronRightOutlineRegular,IconChevronUpOutlineRegular,IconEditOutlineRegular,IconPlayOutlineRegular,IconTrashOutlineRegular,Modal,Switch,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {DualModeSchedulePanel} from './dual-mode-schedule-panel.tsx'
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
   <div className="ckd-actions">
    <Button size="sm" variant="ghost" onClick={()=>void load()} disabled={busy}>刷新发现来源</Button>
    <Button size="sm" variant="outline" onClick={()=>begin()} disabled={busy||!data}>新增发现计划</Button>
   </div>
   {data?<>{data.plans.length?<Rows {...data} onEdit={begin}/>:<p>没有已登记的发现计划。</p>}</>:busy&&<p role="status">正在读取发现计划和连接…</p>}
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

type SensingMode='off'|'observe'|'auto_readonly'
const sensingOptions:[SensingMode,string,string][]=[
 ['off','关闭主动响应','外部告警仅写轨迹不弹窗，不影响定时巡检与在途回执。'],
 ['observe','观察提醒（推荐 · 默认）','对话内温和提醒并附「立即排查」按钮，不打断当前对话。'],
 ['auto_readonly','仅自动只读排查','自动派只读 Worker 采样定位，进入自愈须人工确认。'],
]
const sensingShort:Record<SensingMode,string>={off:'关闭主动响应',observe:'观察提醒模式',auto_readonly:'仅自动只读排查'}
type DefaultPermission='read-only'|'workspace-write'|'auto-review'|'full-access'
const permissionOptions:[DefaultPermission,string,string][]=[
 ['read-only','仅可查看','仅允许只读 MCP 与查询本地台账，全面阻断集群与工作区写操作。'],
 ['workspace-write','工作区内修改','允许修改本地工作区报告与草稿文件，写入远端集群仍须弹审批卡。'],
 ['auto-review','自动审查（推荐）','只读工具零阻塞直放，写集群 / 重启 / 压测由运行时自动弹单卡审批。'],
 ['full-access','完全权限','放行常规写入与待调试新机重启；仍坚守物理锁、销毁、在役隔离重启与交付签收。'],
]
const permissionShort:Record<DefaultPermission,string>={'read-only':'仅可查看','workspace-write':'工作区内修改','auto-review':'自动审查 · 推荐','full-access':'完全权限'}

type HealthRuleItem={
 ruleId:string;targetRef:string;targetName:string;category:'nhc';onUnhealthy:'observe'|'open_incident'
 intervalMs:number;freshnessMs:number;unhealthyCount:number;recoveryCount:number;recoveryWindowMs:number
 revision:number;generation:number;enabled:boolean;nextDueAt:number|null;previewDigest:string
}
type UnifiedScheduleRow={
 kind:'discovery'|'nhc'
 id:string
 name:string
 scopeText:string
 cycleText:string
 policyAndRecent:string
 enabled:boolean
 discovery?:ListedPlan
 nhc?:HealthRuleItem
}

function formatScopeText(scope:DiscoveryScope):string{
 if(scope.targets?.length)return scope.targets.join('、')
 if(scope.ipRange?.length)return scope.ipRange.join('、')
 return '全网段'
}

/**
 * V2 §5.3/§5.5 设置 Tab 1「MCP 与能力开放」底部两个可展开折叠行（严格对齐 SVG 08 & SVG 23）：
 * 1. 外部感知与定时巡检策略（合并发现计划 cronExpr 与 NHC 巡检计划、5 列表格、Switch 与 22×22 图标按钮）
 * 2. 运维助手新会话默认权限模式与 MCP 优先软纠偏策略（Switch）
 */
export function ExternalSensingAndDefaults({call,connection,quarantined}:{
 call:<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
 connection:ConnectionHandle
 quarantined:boolean
}){
 const [openSensing,setOpenSensing]=useState(false)
 const [openDefaults,setOpenDefaults]=useState(false)
 const [mode,setMode]=useState<SensingMode>('observe')
 const [defaultPerm,setDefaultPerm]=useState<DefaultPermission>('auto-review')
 const [softNudge,setSoftNudge]=useState(true)
 const [plans,setPlans]=useState<ListedPlan[]>([])
 const [nhcRules,setNhcRules]=useState<HealthRuleItem[]>([])
 const [connections,setConnections]=useState<ConnectionRow[]>([])
 const [saving,setSaving]=useState(false)
 const [msg,setMsg]=useState('')
 const [err,setErr]=useState('')
 const [modalOpen,setModalOpen]=useState(false)
 const [draft,setDraft]=useState<DiscoveryDraft>(initial)

 const mcpCall=useCallback(async<T,>(method:string,signal:AbortSignal,request?:object)=>{
  const result=await connection.rpc.call('/api',method,{args:request===undefined?{}:{request}},signal)
  if(!result.ok){const e=result.error;throw Error([e.code,e.message].filter(x=>typeof x==='string').join(' ').slice(0,512))}
  return result.value as T
 },[connection])

 const loadAll=useCallback(async(signal?:AbortSignal)=>{
  const ctrl=signal?undefined:new AbortController()
  const sig=signal??ctrl!.signal
  const [sRes,pRes,dRes,hRes,cRes]=await Promise.allSettled([
   call<{level:SensingMode;updatedAt:number}>('cluskit.ui/getSensingPolicy',{},sig),
   call<{defaultPermissionMode:DefaultPermission;mcpSoftNudge:boolean}>('cluskit.ui/getAssistantPreferences',{},sig),
   mcpCall<ListedPlan[]>('cluskit.ledger/listDiscoveryPlans',sig,{}),
   call<{rules:HealthRuleItem[]}>('cluskit.health/list',{},sig),
   mcpCall<ConnectionRow[]>('cluskit.mcp/list',sig),
  ])
  if(sig.aborted)return
  if(sRes.status==='fulfilled'&&sRes.value?.level)setMode(sRes.value.level)
  if(pRes.status==='fulfilled'&&pRes.value){
   if(pRes.value.defaultPermissionMode)setDefaultPerm(pRes.value.defaultPermissionMode)
   setSoftNudge(pRes.value.mcpSoftNudge!==false)
  }
  if(dRes.status==='fulfilled'&&Array.isArray(dRes.value))setPlans(dRes.value)
  if(hRes.status==='fulfilled'&&Array.isArray(hRes.value?.rules))setNhcRules(hRes.value.rules)
  if(cRes.status==='fulfilled'&&Array.isArray(cRes.value))setConnections(cRes.value)
 },[call,mcpCall])

 useEffect(()=>{
  const c=new AbortController()
  void loadAll(c.signal)
  return ()=>c.abort()
 },[loadAll])

 const changeSensing=async(next:SensingMode)=>{
  setSaving(true);setMsg('');setErr('')
  try{
   const res=await call<{level:SensingMode;updatedAt:number}>('cluskit.ui/setSensingPolicy',{level:next})
   setMode(res.level)
   setMsg('外部感知策略已更新（永久只读红线始终生效）。')
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const savePrefs=async(patch:{defaultPermissionMode?:DefaultPermission;mcpSoftNudge?:boolean})=>{
  setSaving(true);setMsg('');setErr('')
  try{
   const res=await call<{defaultPermissionMode:DefaultPermission;mcpSoftNudge:boolean}>('cluskit.ui/setAssistantPreferences',patch)
   setDefaultPerm(res.defaultPermissionMode)
   setSoftNudge(res.mcpSoftNudge)
   setMsg('默认权限与工具优先策略已保存。')
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const toggleRowEnabled=async(row:UnifiedScheduleRow,next:boolean)=>{
  setSaving(true);setMsg('');setErr('')
  try{
   if(row.kind==='discovery'&&row.discovery){
    const p=row.discovery
    if('review' in p){
     await call('cluskit.ledger/saveDiscoveryPlan',{planId:p.planId,revision:p.revision,name:p.name,connectionId:p.connectionId,sourceKind:p.sourceKind,scope:p.scope,cronExpr:p.cronExpr,timezone:p.timezone,misfirePolicy:p.misfirePolicy,enabled:next,review:p.review})
    }else{
     await call('cluskit.ledger/saveDiscoveryToolPlan',{planId:p.planId,revision:p.revision,name:p.name,sourceKind:p.sourceKind,scope:p.scope,cronExpr:p.cronExpr,timezone:p.timezone,misfirePolicy:p.misfirePolicy,enabled:next,selection:p.selection})
    }
   }else if(row.kind==='nhc'&&row.nhc){
    const r=row.nhc
    let previewDigest=r.previewDigest
    if(next){
     const prev=await call<{previewDigest:string}>('cluskit.health/preview',{ruleId:r.ruleId,targetRef:r.targetRef,category:r.category,onUnhealthy:r.onUnhealthy,intervalMs:r.intervalMs,freshnessMs:r.freshnessMs,unhealthyCount:r.unhealthyCount,recoveryCount:r.recoveryCount,recoveryWindowMs:r.recoveryWindowMs,expectedRevision:r.revision,expectedGeneration:r.generation})
     previewDigest=prev.previewDigest
    }
    await call('cluskit.health/setEnabled',{ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:r.generation,requestKey:crypto.randomUUID(),enabled:next,...(next?{previewDigest}:{})})
   }
   await loadAll()
   setMsg(next?'已启用计划。':'已暂停计划。')
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const runOnce=async(row:UnifiedScheduleRow)=>{
  setSaving(true);setMsg('');setErr('')
  try{
   if(row.kind==='discovery'&&row.discovery){
    await call('cluskit.ledger/scanNow',{planId:row.discovery.planId,revision:row.discovery.revision,requestKey:crypto.randomUUID()})
    setMsg(`已触发「${row.name}」立即只读执行一次。`)
   }else if(row.kind==='nhc'&&row.nhc){
    const r=row.nhc
    await call('cluskit.health/sampleNow',{ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:r.generation,requestKey:crypto.randomUUID()})
    setMsg(`已登记「${row.name}」立即巡检采样。`)
   }
   await loadAll()
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const deleteRow=async(row:UnifiedScheduleRow)=>{
  setSaving(true);setMsg('');setErr('')
  try{
   if(row.kind==='discovery'&&row.discovery){
    await call('cluskit.ledger/deleteDiscoveryPlan',{planId:row.discovery.planId,revision:row.discovery.revision})
    setMsg(`已删除计划「${row.name}」。`)
   }else if(row.kind==='nhc'&&row.nhc){
    const r=row.nhc
    await call('cluskit.health/setEnabled',{ruleId:r.ruleId,expectedRevision:r.revision,expectedGeneration:r.generation,requestKey:crypto.randomUUID(),enabled:false})
    setMsg(`已停用 NHC 巡检规则「${row.name}」（保留审计取证）。`)
   }
   await loadAll()
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const openEditor=(plan?:Plan)=>{
  setErr('');setMsg('')
  if(plan)setDraft(draftOf(plan))
  else{
   const conn=connections.find(c=>c.enabled&&c.handshakeState==='healthy')??connections[0]
   setDraft({...initial(),connectionId:conn?.connectionId??'',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai',cronExpr:'0 9 * * 1',enabled:false})
  }
  setModalOpen(true)
 }

 const saveModal=async()=>{
  setSaving(true);setErr('');setMsg('')
  try{
   const conn=connections.find(c=>c.connectionId===draft.connectionId)
   if(!conn)throw Error('source_unavailable')
   const reviewed=reviewedDiscoverySource(conn)
   if(reviewed){
    const req=discoveryPlanRequest(draft,conn)
    await call('cluskit.ledger/saveDiscoveryPlan',req)
   }else{
    const list=tokens(draft.range)
    if(!draft.name.trim()||!list.length)throw Error('invalid_discovery_scope')
    const scope:DiscoveryScope=draft.rangeMode==='targets'?{targets:list}:{ipRange:list}
    const discoverTool=conn.tools.find(t=>/^(?:discover|clusconf_discover)$/u.test(t.toolName))??conn.tools.find(t=>t.readOnlyHint&&t.toolName.includes('discover'))??conn.tools[0]
    if(!discoverTool)throw Error('source_unavailable')
    await call('cluskit.ledger/saveDiscoveryToolPlan',{
     ...(draft.planId?{planId:draft.planId,revision:draft.revision}:{}),
     name:draft.name.trim(),
     sourceKind:draft.sourceKind,
     scope,
     cronExpr:draft.cronExpr.trim()||'0 9 * * 1',
     timezone:draft.timezone.trim()||'Asia/Shanghai',
     misfirePolicy:draft.misfirePolicy,
     enabled:draft.enabled,
     selection:{
      connectionId:conn.connectionId,
      toolName:discoverTool.toolName,
      toolDigest:discoverTool.digest,
      argsTemplate:draft.rangeMode==='targets'?{targets:{$cluskit:'targets'}}:{ip_range:{$cluskit:'ipRange'}},
      resultMapping:discoverTool.toolName==='discover'?'cluskit2':'model',
     },
    })
   }
   setModalOpen(false)
   await loadAll()
   setMsg('定时发现与巡检计划已保存。')
  }catch(e){setErr(safeError(e))}
  finally{setSaving(false)}
 }

 const rows:UnifiedScheduleRow[]=[
  ...plans.map(p=>({
   kind:'discovery' as const,
   id:'disc:'+p.planId,
   name:p.name,
   scopeText:formatScopeText(p.scope),
   cycleText:p.cronExpr,
   policyAndRecent:`发现挂纳管卡 · ${p.enabled?(p.nextScheduledAt?'下次 '+new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'}).format(p.nextScheduledAt):'已启用'):'已暂停'}`,
   enabled:p.enabled,
   discovery:p,
  })),
  ...nhcRules.map(r=>({
   kind:'nhc' as const,
   id:'nhc:'+r.ruleId,
   name:`${r.targetName} NHC 巡检`,
   scopeText:r.targetRef,
   cycleText:`每 ${Math.round(r.intervalMs/1000)}s`,
   policyAndRecent:`${r.onUnhealthy==='open_incident'?'异常转故障观察':'只读观察'} · ${r.enabled?(r.nextDueAt?'下次 '+new Intl.DateTimeFormat('zh-CN',{timeStyle:'short'}).format(r.nextDueAt):'已启用'):'已暂停'}`,
   enabled:r.enabled,
   nhc:r,
  })),
 ]

 const disabled=quarantined||saving
 return <div className="cluskit-v2-sensing-stack" data-testid="cluskit-external-sensing-picker">
  <div className="ckd-card-disclosure" data-testid="cluskit-disclosure-sensing">
   <Button variant="ghost" className="ckd-disclosure-bar" aria-expanded={openSensing} onClick={()=>setOpenSensing(v=>!v)}>
    <span className="ckd-disclosure-title">{openSensing?<IconChevronDownOutlineRegular size={13} aria-hidden/>:<IconChevronRightOutlineRegular size={13} aria-hidden/>} 外部感知与定时巡检策略（当前：{sensingShort[mode]} · {rows.length} 个定时计划）</span>
    <span className="ckd-disclosure-action">{openSensing?<>收起配置 <IconChevronUpOutlineRegular size={12} aria-hidden/></>:<>展开配置 <IconChevronRightOutlineRegular size={12} aria-hidden/></>}</span>
   </Button>
   {openSensing&&<div className="ckd-disclosure-panel">
    <div className="cluskit-policy-section">
     <div className="cluskit-policy-head">
      <div>
       <h3>外部感知响应策略（MCP 告警 / 硬件异动推送）</h3>
       <p>控制收到外部 MCP 推送事件时的助手响应方式；任何模式下均绝不自动执行集群写操作或隔离自愈。</p>
      </div>
      {msg&&<span role="status" className="cluskit-policy-status">{msg}</span>}
     </div>
     <div className="cluskit-v2-card-grid" role="group" aria-label="外部感知响应策略">
      {sensingOptions.map(([value,label,desc])=><Button key={value} size="sm" variant="outline"
       disabled={disabled} className={`cluskit-v2-choice-card ${mode===value?'is-active':''}`}
       onClick={()=>void changeSensing(value)}>
       <strong className="ckd-radio-heading">
        <span className={`ckd-radio-dot${mode===value?' is-checked':''}`} aria-hidden="true"/>
        {label}
       </strong>
       <span>{desc}</span>
      </Button>)}
     </div>
    </div>

    <div className="cluskit-policy-section">
     <div className="cluskit-policy-head">
      <div>
       <h3>定时发现与定时巡检计划（严格只读 · 压测/重启期间自动静默顺延）</h3>
       <p>集中管理定时资产发现与 NHC 健康巡检；节点处于重启或压测独占锁期间自动静默顺延，杜绝假故障单。</p>
      </div>
      <Button size="sm" variant="primary" disabled={disabled} onClick={()=>openEditor()}>+ 新建计划</Button>
     </div>
     {err&&<p role="alert">{err}</p>}
     {rows.length===0?<p className="cluskit-dock-info">暂未配置定时发现或巡检计划，点击右上角「+ 新建计划」添加。</p>
      :<OpsDataTable
       columns={[
        {key:'name',header:'计划名称',render:row=><strong>{row.name}</strong>},
        {key:'scope',header:'作用范围',maxWidth:220,cellTitle:row=>row.scopeText,render:row=><span className="cluskit-sched-sub">{row.scopeText}</span>},
        {key:'cycle',header:'执行周期',mono:true,fit:true,render:row=>row.cycleText},
        {key:'policy',header:'策略与最近结果',maxWidth:240,render:row=>row.policyAndRecent},
        {key:'enabled',header:'启用',align:'center',fit:true,render:row=><Switch checked={row.enabled} disabled={disabled} label={`启用 ${row.name}`} onChange={v=>void toggleRowEnabled(row,v)}/>},
        {key:'actions',header:'操作',align:'center',fit:true,render:row=><div className="cluskit-sched-actions">
         <Button size="sm" variant="ghost" className="cluskit-sched-icon-btn" title="立即运行一次" aria-label={`立即运行 ${row.name}`} disabled={disabled} onClick={()=>void runOnce(row)}><IconPlayOutlineRegular size={12} aria-hidden/></Button>
         <Button size="sm" variant="ghost" className="cluskit-sched-icon-btn" title={row.kind==='discovery'?'编辑计划':'请在节点详情调整 NHC 参数'} aria-label={`编辑 ${row.name}`} disabled={disabled||row.kind!=='discovery'||!row.discovery||!('review' in row.discovery)} onClick={()=>{if(row.discovery&&'review' in row.discovery)openEditor(row.discovery)}}><IconEditOutlineRegular size={12}/></Button>
         <Button size="sm" variant="ghost" className="cluskit-sched-icon-btn" title={row.kind==='discovery'?'删除计划':'停用规则'} aria-label={`删除 ${row.name}`} disabled={disabled} onClick={()=>void deleteRow(row)}><IconTrashOutlineRegular size={12}/></Button>
        </div>},
       ] satisfies OpsTableColumn<typeof rows[number]>[]}
       rows={rows}
       getRowKey={row=>row.id}
       scrollClassName="cluskit-policy-table-scroll"
       tableClassName="cluskit-policy-table"
       tableTestId="cluskit-schedule-table"
       freezeFirstColumn="auto"
       pageSize={10}
       paginationAriaLabel="定时计划分页"
      />}
     <DualModeSchedulePanel call={call as never} connections={connections} disabled={disabled}/>
    </div>
   </div>}
  </div>

  <div className="ckd-card-disclosure" data-testid="cluskit-disclosure-defaults">
   <Button variant="ghost" className="ckd-disclosure-bar" aria-expanded={openDefaults} onClick={()=>setOpenDefaults(v=>!v)}>
    <span className="ckd-disclosure-title">{openDefaults?<IconChevronDownOutlineRegular size={13} aria-hidden/>:<IconChevronRightOutlineRegular size={13} aria-hidden/>} 运维助手新会话默认权限模式与 MCP 优先策略（当前：{permissionShort[defaultPerm]}）</span>
    <span className="ckd-disclosure-action">{openDefaults?<>收起配置 <IconChevronUpOutlineRegular size={12} aria-hidden/></>:<>展开配置 <IconChevronRightOutlineRegular size={12} aria-hidden/></>}</span>
   </Button>
   {openDefaults&&<div className="ckd-disclosure-panel">
    <div className="cluskit-policy-section">
     <div className="cluskit-policy-head">
      <div>
       <h3>运维助手新会话默认权限模式（1:1 对齐 DSH 原生 4 档预设）</h3>
       <p>仅决定新建运维助手会话时的默认权限档位；进行中的会话可随时在对话框底部 PermissionSelect 即时切换。</p>
      </div>
     </div>
     <div className="cluskit-v2-card-grid is-four" role="group" aria-label="运维助手默认权限模式">
      {permissionOptions.map(([value,label,desc])=><Button key={value} size="sm" variant="outline"
       disabled={disabled} className={`cluskit-v2-choice-card ${defaultPerm===value?'is-active':''}`}
       onClick={()=>void savePrefs({defaultPermissionMode:value})}>
       <strong>{label}</strong>
       <span>{desc}</span>
       {defaultPerm===value&&<span className="ckd-default-pill">当前默认</span>}
      </Button>)}
     </div>
    </div>

    <div className="cluskit-v2-switch-row">
     <div>
      <h3>MCP 优先软纠偏策略（通用域 / 故障排查域）</h3>
      <p>已接入集群 MCP 时，首次误用 bash ssh 远程探查将温和引导改调 MCP；若 MCP 未覆盖或未接入，降级走 bash 单卡确认而不锁死。</p>
     </div>
     <Switch checked={softNudge} disabled={disabled} label="启用 MCP 优先软纠偏策略" onChange={v=>void savePrefs({mcpSoftNudge:v})}/>
    </div>
   </div>}
  </div>

  {modalOpen&&<Modal open title={draft.planId?'编辑定时发现/巡检计划':'新建定时发现/巡检计划'} closeLabel="关闭" onClose={()=>{if(!saving)setModalOpen(false)}} footer={
   <div className="ckd-actions">
    <Button variant="outline" disabled={saving} onClick={()=>setModalOpen(false)}>取消</Button>
    <Button variant="primary" disabled={saving||!draft.name.trim()||!draft.connectionId||!draft.range.trim()} onClick={()=>void saveModal()}>保存计划</Button>
   </div>
  }>
   <div className="ckd-fields">
    <label>计划名称<SettingsInput maxLength={120} value={draft.name} onChange={e=>setDraft({...draft,name:e.currentTarget.value})} placeholder="例如 新机柜网段每周资产发现"/></label>
    <div className="ckd-field"><span>MCP 来源</span><DshSelect label="MCP 来源" value={draft.connectionId} disabled={saving}
     options={[{value:'',label:'请选择已接入的 MCP 连接'},...connections.map(c=>{const ready=c.enabled&&c.handshakeState==='healthy';return {value:c.connectionId,label:c.name+(ready?'':'（未就绪）'),disabled:!ready}})]}
     onChange={connectionId=>setDraft({...draft,connectionId})}/></div>
    <div className="ckd-field"><span>发现方式</span><DshSelect label="发现方式" value={draft.sourceKind} options={sourceOptions} disabled={saving} onChange={sourceKind=>setDraft({...draft,sourceKind})}/></div>
    <div className="ckd-field"><span>范围类型</span><DshSelect label="范围类型" value={draft.rangeMode} options={rangeOptions} disabled={saving} onChange={rangeMode=>setDraft({...draft,rangeMode})}/></div>
    <label className="ckd-wide">{draft.rangeMode==='targets'?'目标主机名或 IPv4':'IPv4 范围（CIDR 或起止地址）'}
     <SettingsTextarea rows={2} maxLength={65536} value={draft.range} onChange={e=>setDraft({...draft,range:e.currentTarget.value})} placeholder={draft.rangeMode==='targets'?'例如 node-a, node-b':'例如 172.20.3.0/24'}/></label>
    <label>Cron（五段）<SettingsInput maxLength={160} value={draft.cronExpr} onChange={e=>setDraft({...draft,cronExpr:e.currentTarget.value})} placeholder="例如 0 9 * * 1"/></label>
    <label>IANA 时区<SettingsInput maxLength={80} value={draft.timezone} onChange={e=>setDraft({...draft,timezone:e.currentTarget.value})} placeholder="Asia/Shanghai"/></label>
    <Checkbox className="ckd-check" checked={draft.enabled} disabled={saving} onChange={enabled=>setDraft({...draft,enabled})} label="保存后立即启用"/>
   </div>
   {err&&<p role="alert">{err}</p>}
  </Modal>}
 </div>
}
