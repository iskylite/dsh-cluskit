import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
 import {
  Button,Checkbox,IconChevronLeftOutlineRegular,IconChevronRightOutlineRegular,IconCloseOutlineRegular,IconDatabaseOutlineRegular,IconEditOutlineRegular,IconEyeOutlineRegular,IconFullscreenOutlineRegular,IconPlusOutlineRegular,
  IconRefreshOutlineRegular,IconSearchOutlineRegular,Input,Modal,SegmentedTabs,Tag,
 } from '@deepseek-ai/dsh-client-ui-primitives'
import type {DockCall,DockKind} from './dock-pages.tsx'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction,OpsDisclosure} from './ops-content-controls.tsx'
import {clusbenchRuncCatalog} from '../../plugin-cluskit-ops/src/config-template-catalog.ts'
import {formatShortTime,healthZh,lifecycleZh,servingZh,taskStatusZh} from './plain-labels.ts'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {EntityDetailShell} from './entity-detail/EntityDetailShell.tsx'
import {emitUiInvalidation} from './ui-invalidation.ts'

export interface LedgerNodeRow {
 object_ref:string
 kind?:string
 display_name:string
 lifecycle_state:string
 health_state?:string|null
 cluster_scope?:string|null
 manual_owner?:string|null
 manual_note?:string|null
 health_sampled_at?:number|null
 template_id?:string|null
 template_label?:string|null
 delivery?:string|null
 serving?:string|null
 inband_ip?:string|null
 outband_ip?:string|null
 cpu?:string|null
 memory_kib?:number|null
 serial?:string|null
 uuid?:string|null
 macs?:string[]
 mac?:string|null
 source?:string|null
 sampled_at?:number|null
 revision?:number
 manual_fields?:string[]
 inband_auth_label?:string|null
 outband_auth_label?:string|null
 inband_auth_state?:'resolved'|'auth_failed'|'unconfigured'
 outband_auth_state?:'resolved'|'auth_failed'|'unconfigured'
 field_conflicts?:{field:string;label:string;manual:string;observed:string}[]
 double_slot_conflict?:boolean
 field_conflict?:boolean
 slot_conflict?:boolean
 identity_conflict?:boolean
 conflict_labels?:string[]
 field_slots?:Record<string,{manual:string;observed:string;conflict:boolean}>
 topology_edges?:TopologyEdgeRow[]
 relations?:TopologyEdgeRow[]
 topology?:{
  parent_ref?:string|null;parent_name?:string|null;pod_ref?:string|null;cluster_ref?:string|null
  parents?:TopologyEdgeRow[];components?:TopologyEdgeRow[];children?:TopologyEdgeRow[];edges?:TopologyEdgeRow[]
 }
 observed?:Record<string,string>
 manual?:Record<string,string>
}
export interface TopologyEdgeRow {
 relation_id?:string
 relation_category?:string
 relation_type?:string
 parent_ref?:string
 child_ref?:string
 parent_name?:string|null
 child_name?:string|null
 parent_kind?:string|null
 child_kind?:string|null
 metadata_json?:string
 revision?:number
 updated_at?:number
}
export interface WorkingActivityItem {
 source:string
 id:string
 targetRef:string|null
 summary:string
 status:string|null
 timestamp:number
}

type LedgerViewMode='node'|'pod'|'topology'
type DetailSubTab='overview'|'operations'|'incident_bench'|'tasks'
type TemplateRow={templateId:string;version:number;name:string;description?:string;status:string;configBaselineSpecId:string;configBaselineVersion:number;performanceBaseline?:Record<string,unknown>;switches?:Record<string,unknown>}
type BaselineRow={specId:string;version:number;name:string;description?:string;status:string;definition?:{entries:Record<string,unknown>[]}}
type CatalogRow={domain:string;group:string;instance:string;capability:string;postaction:string;description?:string;fields?:{name:string;type:string;enumValues?:string[]}[]}
type ConfigOverview={templates:TemplateRow[];baselines:BaselineRow[];catalog?:CatalogRow[];defaultStageSwitches?:Record<string,unknown>}
type ConfigDiffRow={instance:string;domain?:string;group?:string;capability?:string;postaction?:string;expected?:unknown;observed?:unknown;status?:string}
type AssetConfigView={binding?:{templateId:string;templateVersion:number}|null;bindingScope?:string;bindingTarget?:string|null;effectiveTemplate?:{templateId:string;templateVersion:number}|null;baseline?:BaselineRow|null;rows?:ConfigDiffRow[];summary?:{total?:number;matched?:number;different?:number;missing?:number}|null;observation?:{sampledAt?:number;source?:string}|null}

const sourceLabel:Record<string,string>={
 config_observations:'配置核查',
 ops_operations:'设备操作',
 asset_transitions:'生命周期变更',
 incidents:'故障事件',
 nhc_observations:'健康复检 (NHC)',
 benchmark_runs:'基准压测',
 physical_holds:'物理锁状态',
 tasks:'关联任务',
}
const edgeTypeLabel:Record<string,string>={
 physical_parent:'结构归属',physical_component:'物理组件',located_in:'所在位置',depends_on:'依赖',connected_to:'连接',
}
const lifecycleTone=(state:string):'success'|'warning'|'danger'|'info'|'neutral'=>
 state==='in_service'?'success':state==='maintenance'?'danger':state==='pending_debug'||state==='pending_review'?'warning':state==='debugging'?'info':'neutral'
const healthTone=(state?:string|null):'success'|'warning'|'danger'|'neutral'=>
 state==='healthy'?'success':state==='degraded'?'warning':state==='unhealthy'?'danger':'neutral'
const fmtMemory=(kib?:number|null)=>kib&&kib>0?`${(kib/1048576).toFixed(1)} GiB`:'—'
const fmtData=(v:unknown):string=>{
 if(v===null||v===undefined||v==='')return '空'
 if(typeof v==='string'||typeof v==='number'||typeof v==='boolean')return String(v)
 try{return JSON.stringify(v)}catch{return String(v)}
}
const effectOf=(postaction?:string)=>postaction==='RESET'?'仅复位 BMC':postaction==='REBOOT'?'需重启主机':postaction==='NONE'?'即时更新':postaction??'—'
const statusZh=(status?:string)=>status==='match'?'一致':status==='different'?'有差异':status==='missing'?'缺测':status??'—'

function primaryHardwareTier(n:LedgerNodeRow){
 if(n.serial)return {tier:'梯队 1 · 主板 SN',value:n.serial}
 if(n.uuid)return {tier:'梯队 2 · 主板 UUID',value:n.uuid.slice(0,18)+'…'}
 if(n.macs?.length)return {tier:'梯队 3 · 首物理 MAC',value:n.macs[0]!}
 return {tier:'缺少有效物理标识',value:'缺 SN / UUID / 物理 MAC'}
}
export type LedgerFocusRequest={objectRef?:string;query?:string;seq:number}
/** 右侧栏「资源台账」（cluskit-resource-ledger · SVG 05）：统一资源台账全生命周期 + 单节点 4 子 Tab。 */
export function DockResourceLedgerPage({b,navigate,focusRequest}:{b:{call:DockCall;signal:AbortSignal;sessionId:string};navigate?:(taskId:string,page:DockKind)=>void;focusRequest?:LedgerFocusRequest|null}){
 const [nodes,setNodes]=useState<LedgerNodeRow[]>([])
 const [topology,setTopology]=useState<TopologyEdgeRow[]>([])
 const [selected,setSelected]=useState<string>('')
 const [selectedIds,setSelectedIds]=useState<string[]>([])
 const [activity,setActivity]=useState<WorkingActivityItem[]>([])
 const [viewMode,setViewMode]=useState<LedgerViewMode>('node')
 const [subTab,setSubTab]=useState<DetailSubTab>('overview')
 const [query,setQuery]=useState('')
 const [statusFilter,setStatusFilter]=useState('all')
 const [missingFilter,setMissingFilter]=useState('all')
 const [owner,setOwner]=useState('')
 const [note,setNote]=useState('')
 const [notice,setNotice]=useState('')
 const [busy,setBusy]=useState(false)
 const [generation,setGeneration]=useState(1)
 const [bindTarget,setBindTarget]=useState<string|null>(null)
 const [configState,setConfigState]=useState<ConfigOverview|null>(null)
 const [assetConfig,setAssetConfig]=useState<AssetConfigView|null>(null)
 const [templateValue,setTemplateValue]=useState('')
 const [manualOpen,setManualOpen]=useState(false)
 const [manualKind,setManualKind]=useState<'node'|'pod'>('node')
 const [ledgerFullscreen,setLedgerFullscreen]=useState(false)
 const [manualName,setManualName]=useState('')
 const [manualAddress,setManualAddress]=useState('')
 const [manualSerial,setManualSerial]=useState('')
 const [manualMac,setManualMac]=useState('')
 const [manualNote,setManualNote]=useState('')
 const [editOpen,setEditOpen]=useState(false)
 const [editName,setEditName]=useState('')
 const [editAddress,setEditAddress]=useState('')
 const [editSerial,setEditSerial]=useState('')
 const [editUuid,setEditUuid]=useState('')
 const [editMac,setEditMac]=useState('')
 const [editScope,setEditScope]=useState('')
 const [csvOpen,setCsvOpen]=useState(false)

 const load=useCallback(async(objectRef?:string)=>{
  try{
   const res=await b.call<{nodes:LedgerNodeRow[];activity:WorkingActivityItem[];topology?:TopologyEdgeRow[];recoveryGeneration?:number}>('cluskit.ui/ledgerNodes',{sessionId:b.sessionId,...(objectRef?{objectRef}:{})},b.signal)
   setNodes(res.nodes)
   setTopology(res.topology??[])
   setActivity(res.activity)
   if(typeof res.recoveryGeneration==='number')setGeneration(res.recoveryGeneration)
  }catch{
   setNodes([]);setTopology([]);setActivity([])
  }
 },[b])

 useEffect(()=>{void load(selected||undefined)},[load,selected])
 const appliedFocusSeq=useRef(0)
 useEffect(()=>{
  if(!focusRequest||focusRequest.seq===appliedFocusSeq.current)return
  const raw=(focusRequest.objectRef??focusRequest.query??'').trim()
  if(!raw){appliedFocusSeq.current=focusRequest.seq;return}
  const clean=raw.replace(/^@/,'')
  const match=nodes.find(n=>n.object_ref===raw||n.object_ref===clean||n.display_name.replace(/^@/,'')===clean)
  if(match){
   appliedFocusSeq.current=focusRequest.seq
   setSelected(match.object_ref)
   setSubTab('overview')
  }else if(nodes.length>0){
   appliedFocusSeq.current=focusRequest.seq
   setSelected('')
   setQuery(clean)
  }
 },[focusRequest,nodes])
 useEffect(()=>{
  const onRefresh=()=>void load(selected||undefined)
  window.addEventListener('cluskit-ui:dock-refresh',onRefresh)
  return ()=>window.removeEventListener('cluskit-ui:dock-refresh',onRefresh)
 },[load,selected])

 const chosen=nodes.find(n=>n.object_ref===selected)
 const [assetAuth,setAssetAuth]=useState<{inband?:{credId:string;name:string;username:string;authType:string;status:string;sourceLevel:string;sourceRef:string}|null;outband?:{credId:string;name:string;username:string;authType:string;status:string;sourceLevel:string;sourceRef:string}|null}>({})
 const [vaultCreds,setVaultCreds]=useState<{credId:string;name:string;channel:string;username:string;status:string}[]>([])
 useEffect(()=>{
  if(!chosen){setAssetAuth({});return}
  let alive=true
  const rawCall=b.call as unknown as <T>(uri:string,req:object,sig?:AbortSignal)=>Promise<T>
  void Promise.allSettled([
   rawCall<typeof assetAuth>('cluskit.ui/resolveAssetAuth',{objectRef:chosen.object_ref},b.signal),
   rawCall<{items:typeof vaultCreds}>('cluskit.ui/listCredentials',{},b.signal),
  ]).then(([auth,creds])=>{
   if(!alive)return
   if(auth.status==='fulfilled')setAssetAuth(auth.value??{})
   if(creds.status==='fulfilled')setVaultCreds(creds.value?.items??[])
  })
  return ()=>{alive=false}
 },[chosen?.object_ref,b])
 const bindChosenCred=async(channel:'inband_ssh'|'outband_bmc',credId:string)=>{
  if(!chosen||!credId)return
  try{
   const rawCall=b.call as unknown as <T>(uri:string,req:object)=>Promise<T>
   await rawCall('cluskit.ui/bindAssetCredential',{objectRef:chosen.object_ref,channel,credId})
   const next=await rawCall<typeof assetAuth>('cluskit.ui/resolveAssetAuth',{objectRef:chosen.object_ref})
   setAssetAuth(next??{})
   setNotice(`已覆盖${channel==='outband_bmc'?'带外':'带内'}认证凭据引用。`)
  }catch{setNotice('凭据绑定失败，请稍后重试。')}
 }
 const [page,setPage]=useState(0)
 const ledgerPageSize=50
 useEffect(()=>{setPage(0)},[query,statusFilter,missingFilter,viewMode])
 useEffect(()=>{
  if(!chosen)return
  setOwner(chosen.manual_owner??'');setNote(chosen.manual_note??'')
  setEditName(chosen.display_name??'');setEditAddress(chosen.outband_ip??'')
  setEditSerial(chosen.serial??'');setEditUuid(chosen.uuid??'');setEditMac((chosen.macs??[]).join(','));setEditScope(chosen.cluster_scope??'')
 },[chosen?.object_ref])

 const loadBinding=useCallback(async(target:string|null,nodeRef:string)=>{
  if(!target)return
  try{
   const state=await b.call<ConfigOverview>('cluskit.ui/configTemplatesState',{},b.signal)
   setConfigState(state)
   if(nodeRef){
    try{setAssetConfig(await b.call<AssetConfigView>('cluskit.ui/configAssetView',{objectRef:nodeRef},b.signal))}
    catch{setAssetConfig(null)}
   }else setAssetConfig(null)
  }catch{
   setConfigState(null);setAssetConfig(null)
  }
 },[b])

 useEffect(()=>{
  if(!bindTarget){setConfigState(null);setAssetConfig(null);return}
  const nodeRef=bindTarget==='__batch__'?'':bindTarget
  void loadBinding(bindTarget,nodeRef)
 },[bindTarget,loadBinding])

 useEffect(()=>{if(chosen)void loadBinding(chosen.object_ref,chosen.object_ref)},[chosen?.object_ref,loadBinding])

 const derivedPods=useMemo<LedgerNodeRow[]>(()=>{
  if(nodes.some(n=>n.kind==='pod'))return []
  const byPod=new Map<string,LedgerNodeRow[]>()
  for(const n of nodes){
   if((n.kind??'node')!=='node')continue
   const rawScope=(n.topology?.parent_name||n.cluster_scope||'').trim()
   const isDefault=!rawScope||rawScope==='global'||rawScope==='default'||rawScope==='默认集群'
   const podMatch=n.display_name.match(/^p(\d+)[cs]\d+/i)
   const scope=isDefault?(podMatch?`POD${podMatch[1]}`:''):rawScope
   if(!scope)continue
   const list=byPod.get(scope)??[]
   list.push(n)
   byPod.set(scope,list)
  }
  return [...byPod.entries()].map(([name,members])=>({
   object_ref:`pod:${name}`,
   display_name:name,
   kind:'pod',
   cluster_scope:name,
   lifecycle_state:members.some(m=>m.lifecycle_state==='in_service')?'in_service':(members[0]?.lifecycle_state??'pending_debug'),
   health_state:members.some(m=>m.health_state==='unhealthy')?'unhealthy':(members[0]?.health_state??'unknown'),
   serving:members.some(m=>m.serving==='serving')?'serving':'not_serving',
   delivery:`含 ${members.length} 台节点`,
   template_label:members.find(m=>m.template_label)?.template_label??null,
  }))
 },[nodes])
 const allLedgerRows=useMemo(()=>derivedPods.length?[...nodes,...derivedPods]:nodes,[nodes,derivedPods])
 const visibleNodes=useMemo(()=>{
  const q=query.trim().toLowerCase()
  const naturalCompare=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'}).compare
  return allLedgerRows.filter(n=>{
   const kind=n.kind??'node'
   if(viewMode==='node'&&kind!=='node')return false
   if(viewMode==='pod'&&kind!=='pod')return false
   if(statusFilter!=='all'&&n.lifecycle_state!==statusFilter)return false
   if(missingFilter==='no_outband'&&n.outband_ip)return false
   if(missingFilter==='no_template'&&n.template_label)return false
   if(missingFilter==='unhealthy'&&n.health_state==='healthy')return false
   if(missingFilter==='missing_id'&&primaryHardwareTier(n).tier!=='缺少有效物理标识')return false
   if(!q)return true
   const hay=[n.display_name,n.object_ref,n.inband_ip,n.outband_ip,n.serial,n.uuid,n.mac,...(n.macs??[]),n.cluster_scope,n.template_label].filter(Boolean).join(' ').toLowerCase()
   return hay.includes(q)
  }).sort((a,b)=>naturalCompare(a.display_name,b.display_name)||a.object_ref.localeCompare(b.object_ref))
 },[allLedgerRows,viewMode,statusFilter,missingFilter,query])

 const save=async(extra?:Partial<Record<'display_name'|'address'|'inband_ip'|'serial'|'uuid'|'mac'|'cluster_scope',string>>)=>{
  if(!chosen)return
  const sessionId=b.sessionId,objectRef=chosen.object_ref
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/saveLedgerNode',{sessionId,objectRef,manual_owner:owner,manual_note:note,display_name:extra?.display_name??editName,address:extra?.address??editAddress,...(extra?.inband_ip!==undefined?{inband_ip:extra.inband_ip}:{}),serial:extra?.serial??editSerial,uuid:extra?.uuid??editUuid,mac:extra?.mac??editMac,cluster_scope:extra?.cluster_scope??editScope},b.signal)
   setNotice('已保存资产台账字段（手工录入已标记并记审计日志）。')
   emitUiInvalidation({domains:['configuration'],sessionId})
   setEditOpen(false)
   await load(objectRef)
  }catch(e){
   const code=e instanceof Error?e.message:''
   setNotice(code==='invalid_ledger_field_value'?'字段格式无效，请检查 MAC/UUID 或长度后重试。':'保存失败，请核对字段后重试。')
  }finally{setBusy(false)}
 }

 const resolveConflict=async(field:string,observed:string)=>{
  const key=field==='address'?'address':field==='inband_ip'?'inband_ip':field==='serial'?'serial':field==='uuid'?'uuid':field==='mac'?'mac':'cluster_scope'
  await save({[key]:observed})
 }

 const manualRegister=async()=>{
  if(!manualName.trim()||busy)return
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ledger/manualRegister',{requestKey:'manual-ledger:'+crypto.randomUUID(),asset:{kind:manualKind,displayName:manualName.trim(),...(manualKind==='node'&&manualAddress.trim()?{address:manualAddress.trim()}:{}),...(manualKind==='node'&&(manualSerial.trim()||manualMac.trim())?{hardware:{...(manualSerial.trim()?{serial:manualSerial.trim()}:{}),...(manualMac.trim()?{permanentMac:manualMac.trim()}:{})}}:{})},reason:manualNote.trim()||'统一资源台账手工录入'},b.signal)
   setManualOpen(false);setManualName('');setManualAddress('');setManualSerial('');setManualMac('');setManualNote('')
   setNotice(manualKind==='pod'?'已新增 POD 并进入资源台账。':'已手工录入资产并进入资源台账。')
   await load(selected||undefined)
  }catch{
   setNotice('手工录入未完成，请检查名称、地址与硬件标识。')
  }finally{setBusy(false)}
 }

 const discoverNew=()=>{
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:'发现新设备并纳入统一资源台账：请发起一次性只读发现。'}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:b.sessionId}))
 }

 const sendToAssistant=()=>{
  const names=selectedIds.map(id=>nodes.find(n=>n.object_ref===id)?.display_name).filter((x):x is string=>!!x)
  if(!names.length)return
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:`请对以下资产发起只读检查：${names.map(n=>'@'+n).join(' ')}`}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:b.sessionId}))
 }

 const bindTemplate=async(tid:string,version:number,targets:string[])=>{
  if(!targets.length)return
  setBusy(true);setNotice('')
  try{
   for(const ref of targets)await b.call('cluskit.ui/configAssetBindTemplate',{objectRef:ref,templateId:tid,templateVersion:version},b.signal)
   setNotice(`已绑定模板 ${tid} v${version} 到 ${targets.length} 个资产。`)
   await load(selected||undefined)
   if(selected&&targets.includes(selected))await loadBinding(selected,selected)
  }catch{
   setNotice('模板绑定未完成，请确认模板已发布且节点存在。')
  }finally{setBusy(false)}
 }
 const chooseTemplate=(value:string)=>{
  setTemplateValue(value)
  const [tid,ver]=value.split('@')
  if(!tid||!ver)return
  const targets=bindTarget==='__batch__'?selectedIds:bindTarget?[bindTarget]:[]
  void bindTemplate(tid,Number(ver),targets)
 }

 const singleGather=async(ref:string)=>{
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/configGatherLive',{objectRef:ref},b.signal)
   setNotice('已完成实时只读检查并刷新配置基线对照。')
   await load(selected||undefined)
   if(selected===ref)await loadBinding(ref,ref)
  }catch{
   setNotice('实时只读检查未完成，请检查只读授权与节点连通性。')
  }finally{setBusy(false)}
 }
 const batchGather=async()=>{
  if(!selectedIds.length)return
  setBusy(true);setNotice('')
  let ok=0
  try{
   for(const ref of selectedIds)try{await b.call('cluskit.ui/configGatherLive',{objectRef:ref},b.signal);ok++}catch{/* continue */}
   setNotice(`批量重采完成：${ok}/${selectedIds.length} 台只读检查成功。`)
   await load(selected||undefined)
  }finally{setBusy(false)}
 }

 const directMonitor=async()=>{
  if(!chosen)return
  setBusy(true);setNotice('')
  try{
   await b.call('cluskit.ui/configAssetDirectMonitor',{objectRef:chosen.object_ref,requestKey:'ledger-direct-monitor:'+crypto.randomUUID(),reason:'免调试直入在役监控'},b.signal)
   emitUiInvalidation({domains:['delivery','configuration'],sessionId:b.sessionId})
   setNotice('已通过免调试流程进入在役监控。')
   await load(chosen.object_ref)
  }catch(e){
   const code=e instanceof Error?e.message:''
   setNotice(code==='healthy_nhc_evidence_required'?'免调试入在役需要有效的健康复检证据（NHC）。':'免调试入在役未完成，请核对节点状态与当前证据。')
  }finally{setBusy(false)}
 }

 const seedBaseline=async()=>{
  if(!chosen)return
  setNotice('')
  try{await b.call('cluskit.ui/configGatherLive',{objectRef:chosen.object_ref},b.signal)}catch{/* read-only seed flow can still open */}
  try{const callAny=b.call as unknown as <T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>;await callAny('cluskit.ui/configIntakeSeedCard',{objectRef:chosen.object_ref},b.signal)}catch{/* no observation yet */}
  window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'templates',seedObjectRef:chosen.object_ref},cancelable:true}))
 }

 const locateTrajectory=()=>{
  if(!chosen)return
  const label='@'+chosen.display_name.replace(/^@/,'')
  const taskItem=activity.find(a=>a.source==='tasks')
  window.dispatchEvent(new CustomEvent('cluskit-ui:trajectory-locate',{detail:{sessionId:b.sessionId,filter:label,query:label,...(taskItem?{taskId:taskItem.id}:{}),openTraceDetail:true}}))
 }

 const batchMaintenance=async()=>{
  if(!selectedIds.length)return
  setBusy(true);setNotice('')
  let ok=0;let lastError=''
  try{
   for(const ref of selectedIds){
    const node=nodes.find(n=>n.object_ref===ref)
    try{
     await b.call('cluskit.ledger/applyLifecycle',{objectRef:ref,targetState:'maintenance',requestKey:'ledger-maintenance:'+crypto.randomUUID(),reason:'统一资源台账切换维护状态',expectedRevision:node?.revision??1,expectedGeneration:generation},b.signal)
     ok++
    }catch(e){lastError=e instanceof Error?e.message:''}
   }
   setNotice(ok? `已切换 ${ok} 个资产为维护中。`:lastError==='active_incident_evidence_required'?'切换维护需要关联未关闭的故障单证据':'未能切换维护状态，请核对资产当前状态。')
   await load(selected||undefined)
  }finally{setBusy(false)}
 }

 const exportCsv=async()=>{
  const rows=visibleNodes.filter(n=>selectedIds.length===0||selectedIds.includes(n.object_ref))
  const header=['节点','作用域','生命周期','健康','带内IP','带外IP','CPU','内存','SN','UUID','MAC','绑定模板']
  const esc=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"'
  const csv=[header.join(','),...rows.map(n=>[n.display_name,n.cluster_scope,lifecycleZh(n.lifecycle_state),healthZh(n.health_state),n.inband_ip??'',n.outband_ip??'',n.cpu??'',fmtMemory(n.memory_kib),n.serial??'',n.uuid??'',(n.macs??[]).join(';'),n.template_label??''].map(esc).join(','))].join('\n')
  let copied=false
  try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(csv);copied=true}}catch{/* clipboard optional */}
  setNotice(`已生成 ${rows.length} 行台账 CSV${copied?'并复制到剪贴板':'，可查看预览'}。`)
  setCsvOpen(true)
 }
 const exportRows=()=>{
  const rows=visibleNodes.filter(n=>selectedIds.length===0||selectedIds.includes(n.object_ref))
  const header=['节点','作用域','生命周期','健康','带内IP','带外IP','CPU','内存','SN','UUID','MAC','绑定模板']
  const esc=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"'
  return [header.join(','),...rows.map(n=>[n.display_name,n.cluster_scope,lifecycleZh(n.lifecycle_state),healthZh(n.health_state),n.inband_ip??'',n.outband_ip??'',n.cpu??'',fmtMemory(n.memory_kib),n.serial??'',n.uuid??'',(n.macs??[]).join(';'),n.template_label??''].map(esc).join(','))].join('\n')
 }

 const isVirtualPod=useCallback((n:LedgerNodeRow)=>n.kind==='pod'&&n.object_ref.startsWith('pod:')&&!nodes.some(x=>x.object_ref===n.object_ref),[nodes])
 const selectableNodes=useMemo(()=>visibleNodes.filter(n=>!isVirtualPod(n)),[visibleNodes,isVirtualPod])
 const nodeCount=nodes.filter(n=>(n.kind??'node')==='node').length
 const podCount=allLedgerRows.filter(n=>n.kind==='pod').length
 const allVisibleSelected=selectableNodes.length>0&&selectableNodes.every(n=>selectedIds.includes(n.object_ref))

 const subActivities=useMemo(()=>{
  if(subTab==='operations')return activity.filter(a=>['config_observations','ops_operations','asset_transitions'].includes(a.source))
  if(subTab==='incident_bench')return activity.filter(a=>['incidents','nhc_observations','benchmark_runs'].includes(a.source))
  if(subTab==='tasks')return activity.filter(a=>['tasks','physical_holds'].includes(a.source))
  return activity
 },[activity,subTab])

 const openTaskOrTrace=(item:WorkingActivityItem)=>{
  if(item.source==='tasks'&&navigate){navigate(item.id,'cluskit-matter-detail');return}
  window.dispatchEvent(new CustomEvent('cluskit-ui:trajectory-locate',{detail:{sessionId:b.sessionId,...(item.source==='tasks'?{taskId:item.id}:{}),openTraceDetail:true}}))
 }

 const bindLabel=bindTarget==='__batch__'?`批量绑定模板（已选 ${selectedIds.length} 台）`:`绑定模板完整内容预览${bindTarget?` · ${nodes.find(n=>n.object_ref===bindTarget)?.display_name??bindTarget}`:''}`
 const currentTemplate=assetConfig?.binding?`${assetConfig.binding.templateId}@${assetConfig.binding.templateVersion}`:assetConfig?.effectiveTemplate?`${assetConfig.effectiveTemplate.templateId}@${assetConfig.effectiveTemplate.templateVersion}`:''
 const templateOptions=[{value:'',label:'选择已发布组合模板'},...(configState?.templates??[]).filter(t=>t.status==='published').map(t=>({value:t.templateId+'@'+t.version,label:`${t.name} · v${t.version}`}))]
 const activeTemplate=configState?.templates.find(t=>`${t.templateId}@${t.version}`===(templateValue||currentTemplate))
 const activeBaseline=assetConfig?.baseline??configState?.baselines.find(b=>activeTemplate&&b.specId===activeTemplate.configBaselineSpecId&&b.version===activeTemplate.configBaselineVersion)??null
 const expectationRows=activeBaseline?.definition?.entries??[]
 const catalogRows=configState?.catalog??[]
 const catalogByInstance=useMemo(()=>new Map(catalogRows.map(c=>[c.instance,c])),[catalogRows])
 const totalPages=Math.max(1,Math.ceil(visibleNodes.length/ledgerPageSize))
 const safePage=Math.min(page,totalPages-1)
 const pagedNodes=useMemo(()=>visibleNodes.slice(safePage*ledgerPageSize,(safePage+1)*ledgerPageSize),[visibleNodes,safePage])
 const perfItems=(()=>{
  const perf=activeTemplate?.performanceBaseline as {items?:unknown[]}|undefined
  if(Array.isArray(perf?.items))return perf.items.map(item=>{
   const r=(item&&typeof item==='object'?item:{}) as Record<string,unknown>
   return {label:String(r.label??r.metric??'压测项'),text:`${fmtData(r.threshold??r.baseline)} ${typeof r.unit==='string'?r.unit:''}`}
  })
  return []
 })()
 const perfRows=useMemo(()=>{
  const base=perfItems.length?perfItems.map(p=>({key:p.label,label:p.label,threshold:p.text,note:'来自模板性能基线'})):[
   {key:'rccl',label:'RCCL all_reduce',threshold:'≥ 185 GB/s',note:'标准 5 项枚举 · RCCL BusBW'},
   {key:'hpl-osu-stream',label:'HPL / OSU / STREAM',threshold:'≥85% · ≤1.9μs',note:'标准 5 项枚举'},
   {key:'nhc',label:'NHC 健康检查',threshold:'0 Critical / Error',note:'标准 5 项枚举'},
  ]
  const runc=clusbenchRuncCatalog.filter(x=>x.tool==='runc_exec').map(c=>({key:`runc:${c.caseId}`,label:`runc：${c.caseId}`,threshold:'dry_run 预检 · 标杆/手填阈值',note:c.description}))
  return [...base,...runc]
 },[perfItems])
 const ledgerBaseCols=useMemo<OpsTableColumn<LedgerNodeRow>[]>(()=>[
  {key:'pod',header:'所属 POD',fit:true,render:n=>n.topology?.parent_name||n.cluster_scope||'默认集群'},
  {key:'lifecycle',header:'生命周期',fit:true,render:n=><Tag tone={lifecycleTone(n.lifecycle_state)}>{lifecycleZh(n.lifecycle_state)}</Tag>},
  {key:'health',header:'健康',fit:true,render:n=><span className="cluskit-ledger-badges"><Tag tone={healthTone(n.health_state)}>{healthZh(n.health_state)}</Tag>{!!(n.field_conflicts?.length||n.identity_conflict||n.slot_conflict)&&<Tag tone="warning">冲突</Tag>}</span>},
  {key:'inband',header:'带内 IP',mono:true,fit:true,render:n=>n.inband_ip||'未采集'},
  {key:'outband',header:'带外 IP',mono:true,fit:true,render:n=>n.outband_ip||'缺带外'},
  {key:'hw',header:'硬件标识',mono:true,maxWidth:220,cellTitle:n=>{const hw=primaryHardwareTier(n);return `${hw.tier}: ${hw.value}`},render:n=>{const hw=primaryHardwareTier(n);return <span title={`${hw.tier}: ${hw.value}`}>{hw.value}</span>}},
  {key:'template',header:'绑定模板',render:n=>isVirtualPod(n)
   ?<span className="cluskit-ledger-cell-note">{n.template_label||'按成员节点管理'}</span>
   :<Button size="sm" variant="outline" className="cluskit-ledger-template-btn" disabled={busy} onClick={()=>setBindTarget(n.object_ref)}>
    {n.template_label?`${n.template_label} ›`:'+ 绑定模板 ›'}
   </Button>},
  {key:'sampledAt',header:'最近采集',mono:true,fit:true,render:n=>n.sampled_at?formatShortTime(n.sampled_at):servingZh(n.serving)},
 ],[busy,isVirtualPod])
 const ledgerMainCols=useMemo<OpsTableColumn<LedgerNodeRow>[]>(()=>[
  {key:'node',header:<span className="cluskit-ledger-sticky-cell">
    <span className="cluskit-ledger-check-only"><Checkbox label="全选" disabled={selectableNodes.length===0} checked={allVisibleSelected} indeterminate={!allVisibleSelected&&selectableNodes.some(n=>selectedIds.includes(n.object_ref))} onChange={on=>setSelectedIds(on?[...new Set([...selectedIds,...selectableNodes.map(n=>n.object_ref)])]:selectedIds.filter(id=>!selectableNodes.some(n=>n.object_ref===id)))}/></span>
    <span>节点</span>
   </span>,
   cellClassName:'cluskit-ledger-name-cell',
   render:n=>{const virtualPod=isVirtualPod(n);return <div className="cluskit-ledger-sticky-cell">
    <span className="cluskit-ledger-check-only"><Checkbox label={'选择 '+n.display_name} disabled={virtualPod} checked={!virtualPod&&selectedIds.includes(n.object_ref)} onChange={on=>setSelectedIds(p=>on?[...new Set([...p,n.object_ref])]:p.filter(id=>id!==n.object_ref))}/></span>
    <strong>{n.display_name}</strong>
    {n.manual_fields?.length?<Tag tone="outline">手工</Tag>:null}
   </div>}},
  ...ledgerBaseCols,
  {key:'actions',header:'操作',align:'center',fit:true,render:n=>{const virtualPod=isVirtualPod(n);return <div className="cluskit-icon-bar">
   {virtualPod
    ?<Button size="sm" variant="outline" onClick={()=>{setViewMode('node');setQuery(n.display_name);setSelected('')}}>查看成员节点</Button>
    :<>
     <Button size="sm" variant="outline" className="cluskit-icon-22" title="查看详情" aria-label={'查看 '+n.display_name} onClick={()=>{setSelected(n.object_ref);setSubTab('overview')}}>
      <IconEyeOutlineRegular size={13}/>
     </Button>
     <Button size="sm" variant="outline" className="cluskit-icon-22" title="编辑字段" aria-label={'编辑 '+n.display_name} disabled={busy} onClick={()=>{setSelected(n.object_ref);setEditOpen(true)}}>
      <IconEditOutlineRegular size={13}/>
     </Button>
     <Button size="sm" variant="outline" className="cluskit-icon-22" title="实时重采" aria-label={'重采 '+n.display_name} disabled={busy} onClick={()=>void singleGather(n.object_ref)}>
      <IconRefreshOutlineRegular size={13}/>
     </Button>
    </>}
  </div>}},
 ],[ledgerBaseCols,selectableNodes,allVisibleSelected,selectedIds,isVirtualPod,busy,selected])
 const ledgerModalCols=useMemo<OpsTableColumn<LedgerNodeRow>[]>(()=>[
  {key:'node',header:'节点',cellClassName:'cluskit-ledger-name-cell',render:n=><strong>{n.display_name}</strong>},
  ...ledgerBaseCols,
  {key:'inbandAuth',header:'带内认证',fit:true,render:n=><Tag tone={n.inband_auth_state==='auth_failed'?'danger':n.inband_auth_state==='resolved'?'success':'warning'}>
   {n.inband_auth_label??'未配置 · 运行时补录'}
  </Tag>},
  {key:'outbandAuth',header:'带外认证',fit:true,render:n=><Tag tone={n.outband_auth_state==='auth_failed'?'danger':n.outband_auth_state==='resolved'?'success':'warning'}>
   {n.outband_auth_label??'未配置 · 运行时补录'}
  </Tag>},
 ],[ledgerBaseCols])
 const edgeCols=useMemo<OpsTableColumn<TopologyEdgeRow>[]>(()=>[
  {key:'type',header:'关系类型',fit:true,render:e=><Tag tone="info">{edgeTypeLabel[e.relation_type??'']??e.relation_type??'关联'}</Tag>},
  {key:'parent',header:'父对象',render:e=>e.parent_name??e.parent_ref??'—'},
  {key:'parentKind',header:'父类型',fit:true,render:e=>e.parent_kind??'—'},
  {key:'child',header:'子对象',render:e=>e.child_name??e.child_ref??'—'},
  {key:'childKind',header:'子类型',fit:true,render:e=>e.child_kind??'—'},
  {key:'category',header:'分类',fit:true,render:e=>e.relation_category??'membership'},
 ],[])
 const expectationCols=useMemo<OpsTableColumn<Record<string,unknown>>[]>(()=>[
  {key:'instance',header:'配置项',mono:true,render:e=><strong>{String(e.instance??'')}</strong>},
  {key:'group',header:'配置域',fit:true,render:e=>{const inst=String(e.instance??'');return String(e.group??catalogByInstance.get(inst)?.group??'—')}},
  {key:'desc',header:'说明',maxWidth:220,render:e=>{const inst=String(e.instance??'');return catalogByInstance.get(inst)?.description??'—'}},
  {key:'want',header:'期望值',mono:true,render:e=>fmtData(e.want)},
  {key:'cap',header:'能力',fit:true,render:e=>{const inst=String(e.instance??'');const c=String(e.capability??catalogByInstance.get(inst)?.capability??'');return c==='check_only'?'仅检查':c==='updatable'?'可更新':(c||'—')}},
  {key:'effect',header:'生效影响',fit:true,render:e=>{const inst=String(e.instance??'');const p=String(e.postaction??catalogByInstance.get(inst)?.postaction??'');return <Tag tone={p==='REBOOT'?'danger':p==='RESET'?'warning':'neutral'}>{effectOf(p)}</Tag>}},
 ],[catalogByInstance])
 const catalogCols=useMemo<OpsTableColumn<typeof catalogRows[number]>[]>(()=>[
  {key:'instance',header:'配置项',mono:true,render:c=><strong>{c.instance}</strong>},
  {key:'group',header:'配置域',fit:true,render:c=>c.group||'—'},
  {key:'desc',header:'说明',maxWidth:240,render:c=>c.description??'—'},
  {key:'cap',header:'能力',fit:true,render:c=>c.capability==='check_only'?'仅检查':'可更新'},
  {key:'effect',header:'生效影响',fit:true,render:c=><Tag tone={c.postaction==='REBOOT'?'danger':c.postaction==='RESET'?'warning':'neutral'}>{effectOf(c.postaction)}</Tag>},
 ],[])
 const perfCols=useMemo<OpsTableColumn<{key:string;label:string;threshold:string;note:string}>[]>(()=>[
  {key:'label',header:'性能基准 / 容器算例',render:p=><strong>{p.label}</strong>},
  {key:'threshold',header:'阈值',mono:true,fit:true,render:p=>p.threshold},
  {key:'note',header:'说明',maxWidth:260,render:p=>p.note},
 ],[])
 const compareCols=useMemo<OpsTableColumn<ConfigDiffRow>[]>(()=>[
  {key:'instance',header:'配置项',mono:true,render:r=>r.instance},
  {key:'group',header:'配置域',fit:true,render:r=>r.group||'—'},
  {key:'cap',header:'能力类型',fit:true,render:r=>r.capability==='check_only'?'仅检查':effectOf(r.postaction)},
  {key:'expected',header:'模板期望值',mono:true,render:r=>fmtData(r.expected)},
  {key:'observed',header:'最近实测值',mono:true,render:r=>fmtData(r.observed)},
  {key:'status',header:'状态',fit:true,render:r=><Tag tone={r.status==='match'?'success':r.status==='different'?'warning':'neutral'}>{statusZh(r.status)}</Tag>},
 ],[])

 const isEmptyLedger=viewMode!=='topology'&&nodes.length===0
 const hasActiveFilters=Boolean(query.trim()||statusFilter!=='all'||missingFilter!=='all')
 const inServiceCount=useMemo(()=>visibleNodes.filter(n=>n.lifecycle_state==='in_service').length,[visibleNodes])
 const pendingCount=useMemo(()=>visibleNodes.filter(n=>n.lifecycle_state==='pending_debug'||n.lifecycle_state==='pending_review'||n.lifecycle_state==='pending_identity').length,[visibleNodes])
 const askListAll=()=>window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:'查全部节点'}}))

 return <div className={`cluskit-resource-ledger${chosen?' has-detail':''}`} data-testid="cluskit-resource-ledger">
  <section className="cluskit-ledger-top">
   <header className="cluskit-ledger-head">
    <SegmentedTabs size="sm" label="台账视图" value={viewMode} onChange={v=>{setViewMode(v);setSelected('')}} items={[
     {value:'node',label:`节点 (${nodeCount})`,id:'ledger-tab-node',panelId:'ledger-panel'},
     {value:'pod',label:`POD (${podCount})`,id:'ledger-tab-pod',panelId:'ledger-panel'},
     {value:'topology',label:'物理拓扑',id:'ledger-tab-topo',panelId:'ledger-panel'},
    ]}/>
    <div className="cluskit-icon-bar cluskit-ledger-head-actions">
     {!isEmptyLedger&&<>
      <Button size="sm" variant="outline" title="新增 POD" disabled={busy} onClick={()=>{setManualKind('pod');setManualOpen(true)}}>+ 新增 POD</Button>
      <Button size="sm" variant="outline" title="手工录入节点" disabled={busy} onClick={()=>{setManualKind('node');setManualOpen(true)}}>手工录入</Button>
      <Button size="sm" variant="outline" className="cluskit-ledger-discover-btn" disabled={busy} onClick={discoverNew}>发现新设备</Button>
     </>}
     <Button size="sm" variant="outline" className="cluskit-icon-btn" title="全屏浮窗查看台账" aria-label="全屏浮窗" onClick={()=>setLedgerFullscreen(true)}>
      <IconFullscreenOutlineRegular size={13}/>
     </Button>
     <Button size="sm" variant="outline" className="cluskit-icon-btn" title="刷新台账" aria-label="刷新台账" onClick={()=>void load(selected||undefined)}>
      <IconRefreshOutlineRegular size={14}/>
     </Button>
    </div>
   </header>

   {!isEmptyLedger&&viewMode!=='topology'&&<div className="cluskit-ledger-filters" role="search">
    <Input className="cluskit-ledger-search-input" icon={<IconSearchOutlineRegular size={13}/>} value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索节点名 / IP / SN / 机柜…" aria-label="搜索资产台账"/>
    <DshSelect label="状态筛选" value={statusFilter} onChange={setStatusFilter} align="start" options={[
     {value:'all',label:'状态：全部'},{value:'pending_debug',label:'待调测'},{value:'pending_review',label:'待复核'},
     {value:'pending_identity',label:'待识别'},{value:'in_service',label:'在役'},{value:'maintenance',label:'维护中'},
    ]}/>
    <DshSelect label="缺信息筛选" value={missingFilter} onChange={setMissingFilter} align="start" options={[
     {value:'all',label:'缺信息：全部'},{value:'no_outband',label:'缺带外 IP'},{value:'no_template',label:'未绑模板'},
     {value:'unhealthy',label:'非健康态'},{value:'missing_id',label:'缺少有效物理标识'},
    ]}/>
    <Button size="sm" variant="outline" onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'mcp'},cancelable:true}))}>加密凭据 ›</Button>
   </div>}
   {notice&&<p className="cluskit-dock-info" role="status">{notice}</p>}
  </section>

  {viewMode==='topology'?(
   <section className="cluskit-dock-box" id="ledger-panel">
    <header><h3>集群与 POD 拓扑分组</h3><Tag tone="neutral">{nodes.length} 项资产</Tag></header>
    {nodes.length===0?<p className="cluskit-dock-info">暂无已纳管节点，可在主对话触发资产发现或查看发现计划。</p>
     :<div className="cluskit-ledger-topo-groups">
      {Array.from(nodes.filter(n=>(n.kind??'node')==='node').reduce((map,n)=>{
       const k=n.topology?.parent_name||n.topology?.pod_ref||n.cluster_scope||'未分组 POD'
       const list=map.get(k)??[]
       list.push(n);map.set(k,list);return map
      },new Map<string,LedgerNodeRow[]>())).map(([scope,group])=><div key={scope} className="cluskit-flow-node-card">
       <div className="cluskit-flow-node-head"><strong>POD / 作用域：{scope}</strong><Tag tone="info">{group.length} 节点</Tag></div>
       <div className="cluskit-topo-chips">
        {group.map(n=><Button key={n.object_ref} size="sm" variant={selected===n.object_ref?'primary':'outline'}
         onClick={()=>{setViewMode('node');setSelected(n.object_ref)}}>{n.display_name} · {lifecycleZh(n.lifecycle_state)}</Button>)}
       </div>
      </div>)}
     </div>}
    <OpsDisclosure title={`物理拓扑边（${topology.length} 条 · 实测边 / 手工申报边 / 冲突边）`}>
     {topology.length===0?<p className="cluskit-dock-info">暂无拓扑连接记录。</p>:<OpsDataTable
      columns={edgeCols}
      rows={topology}
      getRowKey={(e,idx)=>e.relation_id??`edge:${idx}`}
      scrollClassName="cluskit-ledger-table-scroll"
      tableClassName="cluskit-ledger-table"
      compact
      maxHeight={260}
      pageSize={10}
      paginationAriaLabel="拓扑边分页"
     />}
    </OpsDisclosure>
   </section>
  ):(
   <section className="cluskit-ledger-table-box" id="ledger-panel">
    {nodes.length===0?(
     <div className="cluskit-ledger-empty" data-testid="cluskit-ledger-empty">
      <div className="cluskit-ledger-empty-icon" aria-hidden="true">
       <IconDatabaseOutlineRegular size={24}/>
      </div>
      <h4>尚未纳管任何资产</h4>
      <p>发起一次性只读发现自动录入，或手工登记节点</p>
      <div className="cluskit-ledger-empty-actions">
       <Button size="sm" variant="primary" disabled={busy} onClick={discoverNew}>发现新设备</Button>
       <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={13}/>} disabled={busy} onClick={()=>setManualOpen(true)}>手工录入</Button>
      </div>
      <div className="cluskit-ledger-empty-hint">
       <Button size="sm" variant="ghost" className="cluskit-ledger-hint-chip" onClick={askListAll}>或在对话中说「查全部节点」</Button>
      </div>
     </div>
    ):visibleNodes.length===0?(
     <div className="cluskit-ledger-empty is-filtered">
      <p>当前筛选条件下暂无匹配资产。</p>
      {hasActiveFilters&&<Button size="sm" variant="outline" onClick={()=>{setQuery('');setStatusFilter('all');setMissingFilter('all')}}>重置筛选</Button>}
     </div>
    ):<>
     <div className="cluskit-ledger-summary-bar">
      <span>共 <strong className="mono">{visibleNodes.length}</strong> 台 · 在役 <span className="mono">{inServiceCount}</span> · 待调测 <span className="mono">{pendingCount}</span></span>
     </div>
     <div className="cluskit-ledger-wide-wrap" data-testid="cluskit-ledger-table-wrap">
      <OpsDataTable
       columns={ledgerMainCols}
       rows={pagedNodes}
       getRowKey={n=>n.object_ref}
       rowClassName={n=>n.object_ref===selected?'is-selected':undefined}
       tableClassName="cluskit-ledger-table"
       freezeFirstColumn="auto"
       pageSize={ledgerPageSize}
       paginationMode="controlled"
       page={safePage}
       totalItems={visibleNodes.length}
       onPageChange={setPage}
       paginationAriaLabel="资产台账分页"
       paginationSummary={({page:p,totalPages:tp,totalItems:ti})=><>第 {p+1} / {tp} 页 · 共 <span className="mono">{ti}</span> 台</>}
      />
     </div>
    </>}

    {selectedIds.length>0&&<div className="cluskit-ledger-batchbar" role="group" aria-label="批量操作">
     <div className="cluskit-ledger-batchbar-head">
      <div className="cluskit-ledger-batchbar-count">
       <span>已选 <strong className="mono">{selectedIds.length}</strong> 台</span>
       <Button size="sm" variant="ghost" onClick={()=>setSelectedIds([])}>取消</Button>
      </div>
      <Button size="sm" variant="primary" disabled={!selectedIds.length} onClick={sendToAssistant}>发给运维助手 ({selectedIds.length}) ›</Button>
     </div>
     <div className="cluskit-ledger-batchbar-actions">
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>setBindTarget('__batch__')}>批量绑模板</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'mcp'},cancelable:true}))}>批量覆盖凭据</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>void batchGather()}>批量重采</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>void exportCsv()}>导出 CSV</Button>
      <ConfirmAction size="sm" variant="outline" disabled={busy} confirmation={{key:`batch-maintenance:${selectedIds.length}`,title:'批量切换维护状态',description:`将选中的 ${selectedIds.length} 台资产切换为维护中；需要关联未关闭故障单证据。`,confirmLabel:'确认切维护'}} onConfirm={()=>void batchMaintenance()}>切维护</ConfirmAction>
     </div>
    </div>}

    {bindTarget&&<section className="cluskit-ledger-template-drawer" data-testid="cluskit-ledger-template-drawer">
     <header>
      <div>
       <h3>{bindLabel}</h3>
       <small>配置期望项严格对齐 Cluskit2-MCP 固定枚举；点击「更换模板」后直接走模板绑定 RPC。</small>
      </div>
      <div className="cluskit-icon-bar">
       <Button size="sm" variant="ghost" onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'templates'},cancelable:true}))}>在设置中编辑 ›</Button>
       <Button size="sm" variant="outline" onClick={()=>setBindTarget(null)}>收起</Button>
      </div>
     </header>
     <div className="cluskit-ledger-drawer-controls">
      <DshSelect label="更换模板" value={templateValue||currentTemplate} onChange={chooseTemplate} disabled={busy||!templateOptions.length} align="start" options={templateOptions}/>
      {activeTemplate&&<Tag tone={activeTemplate.status==='published'?'success':'warning'}>{activeTemplate.status==='published'?'已发布':'草稿'} · v{activeTemplate.version}</Tag>}
      {activeTemplate&&typeof activeTemplate.description==='string'&&activeTemplate.description&&<span>{activeTemplate.description}</span>}
     </div>
     <h4>配置期望项（Cluskit2-MCP 固定枚举）</h4>
     {expectationRows.length>0?<OpsDataTable
      columns={expectationCols}
      rows={expectationRows as Record<string,unknown>[]}
      getRowKey={(e,idx)=>`${String(e.instance??'')}:${idx}`}
      scrollClassName="cluskit-ledger-table-scroll"
      tableClassName="cluskit-ledger-table"
      compact
      maxHeight={260}
      pageSize={ledgerPageSize}
      paginationAriaLabel="配置期望分页"
     />
      :catalogRows.length>0?<OpsDataTable
       columns={catalogCols}
       rows={catalogRows}
       getRowKey={c=>c.instance}
       scrollClassName="cluskit-ledger-table-scroll"
       tableClassName="cluskit-ledger-table"
       compact
       maxHeight={260}
       pageSize={ledgerPageSize}
       paginationAriaLabel="配置目录分页"
       paginationSummary={({page:p,totalPages:tp,totalItems:ti})=><>第 {p+1} / {tp} 页 · 共 <span className="mono">{ti}</span> 项</>}
      />
      :<p className="cluskit-dock-info">尚未选择已发布模板；可在上方「更换模板」选择，或到设置中编辑基线。</p>}
     <h4>配套基准与 runc 容器算例（标杆 / 手填）</h4>
     <OpsDataTable
      columns={perfCols}
      rows={perfRows}
      getRowKey={p=>p.key}
      scrollClassName="cluskit-ledger-table-scroll"
      tableClassName="cluskit-ledger-table"
      compact
      maxHeight={260}
      pageSize={ledgerPageSize}
      paginationAriaLabel="配套基准分页"
     />
    </section>}
   </section>
  )}

  {chosen&&<div data-testid="cluskit-ledger-detail">
   <EntityDetailShell
    key={chosen.object_ref}
    kind={chosen.kind==='pod'?'pod':chosen.kind==='switch'?'switch':'node'}
    name={chosen.display_name}
    refId={chosen.object_ref}
    statusLabel={lifecycleZh(chosen.lifecycle_state)}
    statusTone={lifecycleTone(chosen.lifecycle_state)}
    subtitle={`健康：${healthZh(chosen.health_state)} · 模板：${chosen.template_label||'未绑定'}`}
    sshCommand={chosen.inband_ip?`ssh root@${chosen.inband_ip}`:`ssh ${chosen.display_name}`}
    activeTab={subTab}
    onTabChange={v=>setSubTab(v as DetailSubTab)}
    onOpenSshTerminal={(ref,cmd)=>{
     const targetCmd=cmd??ref
     const ev=new CustomEvent('cluskit-ui:terminal-open',{detail:{sessionId:b.sessionId,objectRef:ref,command:cmd},cancelable:true})
     const handled=!window.dispatchEvent(ev)
     if(handled){
      setNotice(`已在终端发起 SSH：${targetCmd}`)
     }else{
      if(navigator.clipboard?.writeText)void navigator.clipboard.writeText(targetCmd).catch(()=>{})
      setNotice(`宿主终端未接管 SSH，已复制命令：${targetCmd}`)
     }
    }}
    onBack={()=>setSelected('')}
    onClose={()=>setSelected('')}
    summaryMetrics={[
     {label:'带内 IP',value:chosen.inband_ip||'未采集'},
     {label:'带外 BMC',value:chosen.outband_ip||'缺带外'},
     {label:'POD 归属',value:chosen.topology?.parent_name||chosen.cluster_scope||'默认集群'},
    ]}
    tabs={[
     {id:'overview',label:'概览与基线',content:<>
      {(chosen.conflict_labels?.length||chosen.field_conflicts?.length)?<div className="cluskit-ledger-conflict-box" role="status">
       <Tag tone="warning">冲突提示</Tag>
       <ul>
        {(chosen.conflict_labels??[]).map((label,idx)=><li key={idx}>{label}</li>)}
        {(chosen.field_conflicts??[]).map(c=><li key={c.field}>
         <span>{c.label}：手工值「{c.manual}」 vs 实测值「{c.observed}」</span>
         <Button size="sm" variant="outline" disabled={busy} onClick={()=>void resolveConflict(c.field,c.observed)}>采用实测</Button>
        </li>)}
       </ul>
      </div>:null}
      <dl className="ck-ed-kv">
       <dt>带内管理 IP</dt><dd className="mono">{chosen.inband_ip||'未采集'}</dd>
       <dt>带外 BMC IP</dt><dd className="mono">{chosen.outband_ip||'缺带外'} {chosen.manual_fields?.includes('address')?<Tag tone="outline">手工录入</Tag>:null}</dd>
       <dt>带内认证</dt><dd style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
        <Tag tone={assetAuth.inband?.status==='auth_failed'?'danger':assetAuth.inband?'success':'warning'}>{assetAuth.inband?`${assetAuth.inband.username} · ${assetAuth.inband.sourceLevel==='node'?'节点覆盖':'继承自 '+assetAuth.inband.sourceLevel}`:'未配置 · 运行时补录'}</Tag>
        <select aria-label="覆盖带内凭据" value={assetAuth.inband?.credId??''} onChange={e=>void bindChosenCred('inband_ssh',e.target.value)} style={{height:24,fontSize:11,borderRadius:5,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 4px'}}>
         <option value="">切换/覆盖凭据…</option>
         {vaultCreds.filter(c=>c.channel==='inband_ssh').map(c=><option key={c.credId} value={c.credId}>{c.name}（{c.username}）</option>)}
        </select>
       </dd>
       <dt>带外认证</dt><dd style={{display:'flex',alignItems:'center',gap:6,flexWrap:'wrap'}}>
        <Tag tone={assetAuth.outband?.status==='auth_failed'?'danger':assetAuth.outband?'success':'warning'}>{assetAuth.outband?`${assetAuth.outband.username} · ${assetAuth.outband.sourceLevel==='node'?'节点覆盖':'继承自 '+assetAuth.outband.sourceLevel}`:'未配置 · 运行时补录'}</Tag>
        <select aria-label="覆盖带外凭据" value={assetAuth.outband?.credId??''} onChange={e=>void bindChosenCred('outband_bmc',e.target.value)} style={{height:24,fontSize:11,borderRadius:5,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 4px'}}>
         <option value="">切换/覆盖凭据…</option>
         {vaultCreds.filter(c=>c.channel==='outband_bmc').map(c=><option key={c.credId} value={c.credId}>{c.name}（{c.username}）</option>)}
        </select>
       </dd>
       <dt>CPU / 内存</dt><dd>{chosen.cpu||'未采集'} / {fmtMemory(chosen.memory_kib)}</dd>
       <dt>主板 SN</dt><dd className="mono">{chosen.serial||'缺少有效物理标识'} {chosen.manual_fields?.includes('serial')?<Tag tone="outline">手工录入</Tag>:null}</dd>
       <dt>主板 UUID</dt><dd className="mono">{chosen.uuid||'—'}</dd>
       <dt>物理 MAC</dt><dd className="mono">{chosen.macs?.length?chosen.macs.join('、'):'缺少有效物理标识'} {chosen.manual_fields?.includes('mac')?<Tag tone="outline">手工录入</Tag>:null}</dd>
       <dt>集群 / POD</dt><dd>{chosen.cluster_scope||'默认集群'}{chosen.topology?.parent_name?` · ${chosen.topology.parent_name}`:''}</dd>
       <dt>绑定模板</dt><dd><Button size="sm" variant="outline" onClick={()=>setBindTarget(chosen.object_ref)}>{chosen.template_label||'+ 绑定模板 ›'}</Button></dd>
       <dt>交付 / 服务</dt><dd>{chosen.delivery||'未进入交付'} · {servingZh(chosen.serving)}</dd>
       <dt>数据来源</dt><dd>{chosen.manual_fields?.length?<Tag tone="outline">手工录入</Tag>:<Tag tone="neutral">实测采集</Tag>} {chosen.sampled_at?`最近采集 ${formatShortTime(chosen.sampled_at)}`:''}</dd>
      </dl>
      <div className="cluskit-ledger-edit">
       <label>负责人：<Input value={owner} onChange={e=>setOwner(e.target.value)} placeholder="如：王工"/></label>
       <label>机柜/备注：<Input value={note} onChange={e=>setNote(e.target.value)} placeholder="如：A03 机柜 · U12"/></label>
      </div>
      <div className="ck-ed-footer-actions">
       <Button size="sm" variant="outline" disabled={busy} onClick={()=>void singleGather(chosen.object_ref)}>实时只读检查</Button>
       <Button size="sm" variant="outline" disabled={busy} onClick={()=>void directMonitor()}>免调试入在役</Button>
       <Button size="sm" variant="outline" disabled={busy} onClick={()=>void seedBaseline()}>标杆建基线 ›</Button>
       <Button size="sm" variant="outline" disabled={busy} onClick={()=>{setEditOpen(true)}}>全字段编辑</Button>
       <Button size="sm" variant="primary" disabled={busy} onClick={()=>void save()}>保存台账标注</Button>
      </div>
      {assetConfig?.rows?.length?<OpsDisclosure title={`模板期望 vs 最近实测（${assetConfig.rows.length} 项 · ${assetConfig.summary?.different??0} 项差异）`}>
       <OpsDataTable
        columns={compareCols}
        rows={[...assetConfig.rows].sort((a,b)=>Number(b.status==='different')-Number(a.status==='different'))}
        getRowKey={r=>r.instance}
        scrollClassName="cluskit-ledger-table-scroll"
        tableClassName="cluskit-ledger-table"
        compact
        maxHeight={260}
        pageSize={ledgerPageSize}
        paginationAriaLabel="配置对比分页"
       />
      </OpsDisclosure>:null}
      <OpsDisclosure title="对象物理引用、来源与拓扑边">
       <p>对象引用：{chosen.object_ref} · 数据来源：{chosen.source||'本地资源台账'}</p>
       {(chosen.topology_edges??[]).length===0?<p className="cluskit-dock-info">暂无拓扑连接记录。</p>:<OpsDataTable
        columns={edgeCols}
        rows={chosen.topology_edges??[]}
        getRowKey={(e,idx)=>(e.relation_id??'edge')+idx}
        scrollClassName="cluskit-ledger-table-scroll"
        tableClassName="cluskit-ledger-table"
        compact
        maxHeight={260}
        pageSize={ledgerPageSize}
        paginationAriaLabel="节点拓扑边分页"
       />}
      </OpsDisclosure>
     </>},
     {id:'operations',label:'操作与变更',content:<>{subActivities.length===0?<p className="cluskit-dock-info">暂无关联记录。</p>:<ul className="cluskit-dock-rows">{subActivities.map(a=><li key={a.source+':'+a.id}><div><strong>{a.summary}</strong><small>{sourceLabel[a.source]??a.source} · {formatShortTime(a.timestamp)}</small></div></li>)}</ul>}</>},
     {id:'incident_bench',label:'故障与压测',content:<><div className="ck-ed-footer-actions"><Button size="sm" variant="outline" onClick={locateTrajectory}>在轨迹中筛选 @{chosen.display_name.replace(/^@/,'')} ›</Button></div>{subActivities.length===0?<p className="cluskit-dock-info">暂无关联故障或压测记录。</p>:<ul className="cluskit-dock-rows">{subActivities.map(a=><li key={a.source+':'+a.id}><div><strong>{a.summary}</strong><small>{sourceLabel[a.source]??a.source} · {formatShortTime(a.timestamp)}</small></div></li>)}</ul>}</>},
     {id:'tasks',label:'任务与轨迹',content:<><div className="ck-ed-footer-actions"><Button size="sm" variant="outline" onClick={locateTrajectory}>在轨迹中筛选 @{chosen.display_name.replace(/^@/,'')} ›</Button></div>{subActivities.length===0?<p className="cluskit-dock-info">暂无关联任务。</p>:<ul className="cluskit-dock-rows">{subActivities.map(a=><li key={a.source+':'+a.id}><div><strong>{a.summary}</strong><small>{sourceLabel[a.source]??a.source} · {formatShortTime(a.timestamp)}</small></div>{a.source==='tasks'&&navigate&&<Button size="sm" variant="outline" onClick={()=>openTaskOrTrace(a)}>任务详情 <IconChevronRightOutlineRegular size={12}/></Button>}</li>)}</ul>}</>},
    ]}
   />
  </div>}

  <Modal open={ledgerFullscreen} title={`统一资源台账（共 ${visibleNodes.length} 项）`} closeLabel="关闭" className="cluskit-ledger-wide-modal" onClose={()=>setLedgerFullscreen(false)}
   footer={<Button variant="outline" onClick={()=>setLedgerFullscreen(false)}>关闭</Button>}>
   <div className="cluskit-ledger-wide-wrap">
    <OpsDataTable
     columns={ledgerModalCols}
     rows={visibleNodes}
     getRowKey={n=>n.object_ref}
     tableClassName="cluskit-ledger-table"
     freezeFirstColumn="auto"
     maxHeight="min(62vh, 520px)"
     pageSize={20}
     paginationAriaLabel="全屏资产台账分页"
     paginationSummary={({page:p,totalPages:tp,totalItems:ti})=><>第 {p+1} / {tp} 页 · 共 <span className="mono">{ti}</span> 台</>}
    />
   </div>
  </Modal>

  <Modal open={manualOpen} title={manualKind==='pod'?'新增 POD':'手工录入资产'} closeLabel="关闭" onClose={()=>setManualOpen(false)}
   footer={<><Button variant="outline" onClick={()=>setManualOpen(false)}>取消</Button><Button variant="primary" disabled={busy||!manualName.trim()} onClick={()=>void manualRegister()}>{manualKind==='pod'?'确认新增 POD':'确认手工录入'}</Button></>}>
   <div className="cluskit-ledger-edit">
    <label>{manualKind==='pod'?'POD 名称：':'节点名称：'}<Input value={manualName} onChange={e=>setManualName(e.target.value)} placeholder={manualKind==='pod'?'如：POD8':'如：p1s0'}/></label>
    {manualKind==='node'&&<>
     <label>管理地址 IP：<Input value={manualAddress} onChange={e=>setManualAddress(e.target.value)} placeholder="如：172.20.9.131"/></label>
     <label>序列号 SN：<Input value={manualSerial} onChange={e=>setManualSerial(e.target.value)} placeholder="选填"/></label>
     <label>首物理 MAC：<Input value={manualMac} onChange={e=>setManualMac(e.target.value)} placeholder="如：A4:BF:01:2C:8E:10"/></label>
    </>}
    <label>机柜 / 备注：<Input value={manualNote} onChange={e=>setManualNote(e.target.value)} placeholder="如：A03 机柜 · U12"/></label>
   </div>
  </Modal>

  <Modal open={editOpen} title={`编辑资产台账 · @${chosen?.display_name??''}`} closeLabel="关闭" onClose={()=>setEditOpen(false)}
   footer={<><Button variant="outline" onClick={()=>setEditOpen(false)}>取消</Button><Button variant="primary" disabled={busy||!chosen} onClick={()=>void save()}>保存台账字段</Button></>}>
   <div className="cluskit-ledger-edit">
    <label>节点名称：<Input value={editName} onChange={e=>setEditName(e.target.value)}/></label>
    <label>带外 BMC IP：<Input value={editAddress} onChange={e=>setEditAddress(e.target.value)} placeholder="如：172.20.9.120"/></label>
    <label>主板序列号 SN：<Input value={editSerial} onChange={e=>setEditSerial(e.target.value)}/></label>
    <label>主板 UUID：<Input value={editUuid} onChange={e=>setEditUuid(e.target.value)}/></label>
    <label>物理 MAC：<Input value={editMac} onChange={e=>setEditMac(e.target.value)} placeholder="多个用逗号分隔"/></label>
    <label>集群 / POD 归属：<Input value={editScope} onChange={e=>setEditScope(e.target.value)} placeholder="如：POD1"/></label>
    <label>负责人：<Input value={owner} onChange={e=>setOwner(e.target.value)}/></label>
    <label>机柜 / 备注：<Input value={note} onChange={e=>setNote(e.target.value)}/></label>
   </div>
  </Modal>

  <Modal open={csvOpen} title="导出台账 CSV" closeLabel="关闭" onClose={()=>setCsvOpen(false)}
   footer={<Button variant="primary" onClick={()=>setCsvOpen(false)}>关闭</Button>}>
   <pre className="cluskit-ledger-csv" aria-label="CSV 预览">{exportRows()}</pre>
  </Modal>
 </div>
}
