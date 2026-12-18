/** 阶段 4 的消息区立项前核对与差异豁免纯函数（docs/SPEC/10 §五、docs/UI/27/31）。 */
import {randomUUID} from 'node:crypto'
import {configInstanceDef,clusbenchRuncCatalog} from '@cluskit/plugin-cluskit-ops'

export type IntakeGapKind='mcp_missing'|'read_auth_missing'|'template_missing'|'template_baseline_missing'
export interface IntakeGap{kind:IntakeGapKind;blocking:boolean;label:string;action:{label:string;target:'settings.mcp'|'settings.templates'|'seed_flow'}} 
/** 立项前缺漏检查：① 缺 Cluskit2-MCP/只读授权 → 设置 MCP 管理；② 未绑模板 → 模板选单 + 从节点采集建模板。 */
export function intakeGaps(input:{mcpReady:boolean;readAuth:boolean;templateBound:boolean}):IntakeGap[]{
 const out:IntakeGap[]=[]
 if(!input.mcpReady||!input.readAuth)out.push({kind:!input.mcpReady?'mcp_missing':'read_auth_missing',blocking:true,
  label:'缺 Cluskit2-MCP 或只读授权，请先到设置「受控 MCP 管理」登记并审核只读工具。',
  action:{label:'若缺只读授权点此去设置 ›',target:'settings.mcp'}})
 if(!input.templateBound)out.push({kind:'template_missing',blocking:true,
  label:'部分节点尚未绑定模板，请选用已有模板或从标杆节点采集创建。',
  action:{label:'+ 从节点采集建模板',target:'seed_flow'}})
 return out
}

export interface BatchTargetRow{objectRef:string;label:string;locked:boolean;usable:boolean;selected:boolean;reason:string|null}
/** D-17 批量混合目标预检：逐台列清可用 vs 被物理锁占用，允许勾选剔除占用机后再立项。 */
export function precheckBatchTargets(rows:readonly {objectRef:string;label?:string;locked?:boolean;state?:string}[]):BatchTargetRow[]{
 return rows.map(r=>{
  const locked=r.locked===true||r.state==='locked'||r.state==='maintenance'
  return {objectRef:r.objectRef,label:r.label??r.objectRef,locked,usable:!locked&&r.state!=='ineligible',selected:!locked&&r.state!=='ineligible',
   reason:locked?'存在未释放物理锁，已自动排除待勾选':r.state==='ineligible'?'不可入调':'可入调'}
 })
}
export function selectedTargets(rows:readonly BatchTargetRow[]):string[]{return rows.filter(r=>r.selected&&r.usable).map(r=>r.objectRef)}

export interface ConfigDiffCardRow{instance:string;capability:'check_only'|'updatable';postaction:'NONE'|'RESET'|'REBOOT';status:'match'|'different';label?:string}
/** 只读差异只允许显式豁免（写入审计记录），不许当作可更新项。 */
export function canWaiveCheckOnlyDiff(rows:readonly ConfigDiffCardRow[]):boolean{
 const dif=rows.filter(r=>r.status==='different')
 return dif.length>0&&dif.every(r=>r.capability==='check_only')
}
export interface WaiverRecord{kind:'readonly_diff_waiver';rows:string[];recordedAt:number;operator:'owner'}
export function recordReadonlyWaiver(rows:readonly ConfigDiffCardRow[],now:number):WaiverRecord{
 if(!canWaiveCheckOnlyDiff(rows))throw Error('readonly_waiver_requires_check_only_differences')
 return {kind:'readonly_diff_waiver',rows:rows.filter(r=>r.status==='different').map(r=>r.instance),recordedAt:now,operator:'owner'}
}
/** 是否必须走 REBOOT 门禁（受支持更新项中 postaction: REBOOT 的条目）。 */
export function requiresRebootGate(rows:readonly ConfigDiffCardRow[]):boolean{
 return rows.some(r=>r.status==='different'&&r.capability==='updatable'&&r.postaction==='REBOOT')
}
/** BMC 固件（ActiveBMC/bmc）更新后只复位 BMC 控制器，主机不重启。 */
export function requiresResetGate(rows:readonly ConfigDiffCardRow[]):boolean{
 return rows.some(r=>r.status==='different'&&r.capability==='updatable'&&r.postaction==='RESET')
}
export function configEffectLabel(postaction:ConfigDiffCardRow['postaction']):string{
 return postaction==='REBOOT'?'需重启主机':postaction==='RESET'?'仅复位 BMC，主机不重启':'无需重启'
}
export type RebootGatePhase='previewed'|'approved'|'awaiting_reboot'|'verifying'|'verified'|'failed'|'cancelled'
export interface RebootGateView{phase:RebootGatePhase;d09LockHeld:boolean;canDispatchAgain:boolean;nextAction:string}
export function rebootGateView(phase:RebootGatePhase):RebootGateView{
 const lock=phase==='approved'||phase==='awaiting_reboot'||phase==='verifying'
 return {phase,d09LockHeld:lock,canDispatchAgain:!lock&&phase!=='verified'&&phase!=='cancelled',
  nextAction:phase==='previewed'?'等待对话审批（本批次含 REBOOT 项：需重启主机；BMC 固件仅复位 BMC，主机不重启）':phase==='approved'?'已批准，等待重启并保持 D-09 锁（BMC 固件只等 BMC 复位，主机不重启）':phase==='awaiting_reboot'?'等待节点重启恢复并自动只读 gather 复核':'等待复核'}
}
/** 双同步：长时任务结束时消息区底端追加新结论，同时原地锁定历史卡状态（不重复派发）。 */
export interface DualSyncResult{historyCardLocked:boolean;bottomConclusionAppended:boolean;redispatched:boolean}
export function dualSync(historyCardId:string,conclusionText:string,alreadyRecorded:Set<string>):DualSyncResult{
 const key=historyCardId+'|'+conclusionText
 if(alreadyRecorded.has(key))return {historyCardLocked:true,bottomConclusionAppended:false,redispatched:false}
 alreadyRecorded.add(key)
 return {historyCardLocked:true,bottomConclusionAppended:true,redispatched:false}
}


/* ------------------------------------------------------------------------- *
 * V2 对话内模板差异确认卡（强校验 Cluskit2-MCP 固定枚举）与台账字段变更卡
 * ------------------------------------------------------------------------- */

const isPlainRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const valueText=(v:unknown,max=500):string=>{
 if(v===null||v===undefined)return ''
 if(typeof v==='string')return v.trim().slice(0,max)
 if(typeof v==='number'||typeof v==='boolean')return String(v)
 try{const s=JSON.stringify(v);return s.length>max?s.slice(0,max)+'…':s}catch{return String(v).slice(0,max)}
}
const rawOf=(raw:Record<string,unknown>,keys:string[]):unknown=>{
 for(const k of keys)if(Object.hasOwn(raw,k)&&raw[k]!==undefined)return raw[k]
 return undefined
}
const safeObjectRef=(v:unknown):string|undefined=>{
 if(typeof v!=='string')return undefined
 const s=v.trim()
 return s&&s.length<=250&&!/[\x00-\x20\x7f]/u.test(s)?s:undefined
}

export const TEMPLATE_STANDARD_PERF_ENUMS=['HPL','RCCL','OSU','STREAM','NHC'] as const
export type TemplateStandardPerfEnum=typeof TEMPLATE_STANDARD_PERF_ENUMS[number]
export type TemplateDiffRowKind='config'|'perf'
export interface TemplateDiffValidatedRow{
 kind:TemplateDiffRowKind
 instance:string
 field?:string
 label:string
 oldValue:string
 newValue:string
 impact:string
 capability?:string
 postaction?:string
 domain?:string
 group?:string
 want?:unknown
}
export interface TemplateDiffPlan{
 templateId?:string
 baseVersion?:number
 name:string
 description?:string
 objectRef?:string
 changes:TemplateDiffValidatedRow[]
 performanceBaseline?:Record<string,unknown>
}
export function templateEffectLabel(postaction:string):string{
 return postaction==='RESET'?'仅复位 BMC':postaction==='REBOOT'?'更新需重启主机':'无需重启'
}
function resolveConfigInstance(candidate:unknown):{instance:string;field?:string}|undefined{
 if(typeof candidate!=='string')return undefined
 const s=candidate.trim()
 if(!s)return undefined
 if(configInstanceDef(s))return {instance:s}
 if(s.includes('.')){
  const parts=s.split('.')
  for(const part of parts){
   const def=configInstanceDef(part)
   if(def){
    const rest=parts.slice(parts.indexOf(part)+1).join('.')
    const field=rest?rest.split('.').at(-1):undefined
    return {instance:def.instance,...field?{field}:{}}
   }
  }
 }
 return undefined
}
function normalizePerfName(candidate:unknown):{instance:string;label?:string}|undefined{
 if(typeof candidate!=='string')return undefined
 const s=candidate.trim()
 if(!s)return undefined
 const upper=s.toUpperCase()
 for(const name of TEMPLATE_STANDARD_PERF_ENUMS){
  if(upper===name||upper.includes(name))return {instance:name}
 }
 const runc=clusbenchRuncCatalog.find(x=>x.caseId.toLowerCase()===s.toLowerCase()||x.tool===s.toLowerCase())
 if(runc)return {instance:runc.caseId}
 if(/^runc[.:_-][A-Za-z0-9_.:-]+$/iu.test(s))return {instance:s}
 return undefined
}
function validateFieldValue(fieldDef:{name:string;type:'bool'|'string'|'int'|'enum'|'list'|'hash';enumValues?:readonly string[]},raw:unknown):unknown{
 if(raw===undefined||raw===null)throw Error('template_diff_invalid_enum')
 if(fieldDef.type==='enum'){
  const v=valueText(raw)
  if(!v||!fieldDef.enumValues?.includes(v))throw Error('template_diff_invalid_enum')
  return v
 }
 if(fieldDef.type==='bool'){
  if(typeof raw==='boolean')return raw
  if(raw==='true'||raw==='enabled'||raw===1)return true
  if(raw==='false'||raw==='disabled'||raw===0)return false
  throw Error('template_diff_invalid_enum')
 }
 if(fieldDef.type==='int'){
  const n=typeof raw==='number'?raw:Number(raw)
  if(!Number.isSafeInteger(n))throw Error('template_diff_invalid_enum')
  return n
 }
 if(fieldDef.type==='list'){
  if(Array.isArray(raw))return raw.map(x=>valueText(x,200)).filter(Boolean)
  if(typeof raw==='string')return raw.split(',').map(x=>x.trim()).filter(Boolean)
  throw Error('template_diff_invalid_enum')
 }
 if(fieldDef.type==='hash'){
  if(isPlainRecord(raw))return raw
  throw Error('template_diff_invalid_enum')
 }
 const v=valueText(raw)
 if(!v)throw Error('template_diff_invalid_enum')
 return v
}
function configRowFrom(raw:Record<string,unknown>,resolved:{instance:string;field?:string}):TemplateDiffValidatedRow{
 const def=configInstanceDef(resolved.instance)!
 const oldRaw=rawOf(raw,['oldValue','from','current','previous','old','before','currentValue','oldLabelValue'])
 const newRaw=rawOf(raw,['newValue','to','want','value','next','after','incoming','expected','nextValue','new','proposed','expectedValue'])
 if(newRaw===undefined)throw Error('template_diff_new_value_required')
 const explicitField=rawOf(raw,['fieldName','subfield'])
 let fieldName=resolved.field??(typeof explicitField==='string'&&explicitField?explicitField:undefined)
 let label=typeof raw.label==='string'&&raw.label.trim()?raw.label.trim():undefined
 let want:unknown,newValue:string
 if(fieldName){
  const fdef=def.fields.find(f=>f.name===fieldName)
  if(!fdef)throw Error('template_diff_invalid_enum')
  const value=validateFieldValue(fdef,newRaw)
  want=def.fields.length===1?value:{[fieldName]:value}
  newValue=typeof raw.newLabel==='string'&&raw.newLabel?raw.newLabel:valueText(value)
  label=label??`${def.group}.${def.instance}.${fieldName}`
 }else if(isPlainRecord(newRaw)&&def.fields.length>1){
  const out:Record<string,unknown>={}
  for(const [k,v] of Object.entries(newRaw)){
   const fdef=def.fields.find(f=>f.name===k)
   if(!fdef)throw Error('template_diff_invalid_enum')
   out[k]=validateFieldValue(fdef,v)
  }
  if(!Object.keys(out).length)throw Error('template_diff_invalid_enum')
  want=out
  newValue=typeof raw.newLabel==='string'&&raw.newLabel?raw.newLabel:valueText(out)
  label=label??`${def.group}.${def.instance}`
 }else{
  if(def.fields.length!==1){
   const first=def.fields[0]!
   const value=validateFieldValue(first,newRaw)
   want={[first.name]:value}
   newValue=typeof raw.newLabel==='string'&&raw.newLabel?raw.newLabel:valueText(value)
  }else{
   const value=validateFieldValue(def.fields[0]!,newRaw)
   want=value
   newValue=typeof raw.newLabel==='string'&&raw.newLabel?raw.newLabel:valueText(value)
  }
  label=label??`${def.group}.${def.instance}`
 }
 return {kind:'config',instance:def.instance,...fieldName?{field:fieldName}:{},label,oldValue:typeof raw.oldLabel==='string'&&raw.oldLabel?raw.oldLabel:valueText(oldRaw),newValue,
  impact:templateEffectLabel(def.postaction),capability:def.capability,postaction:def.postaction,domain:def.domain,group:def.group,want}
}
function perfRowFrom(raw:Record<string,unknown>,resolved:{instance:string;label?:string}):TemplateDiffValidatedRow{
 const oldRaw=rawOf(raw,['oldValue','from','current','previous','old','before','currentValue'])
 const newRaw=rawOf(raw,['newValue','to','want','value','next','after','incoming','expected','threshold','nextValue','new','proposed','expectedValue'])
 if(newRaw===undefined||newRaw==='')throw Error('template_diff_new_value_required')
 const unit=typeof raw.unit==='string'?raw.unit.trim():''
 const rawLabel=rawOf(raw,['label','metricLabel','name','title','field'])
 const label=typeof rawLabel==='string'&&rawLabel.trim()?rawLabel.trim():(resolved.label??resolved.instance)
 const value=typeof newRaw==='string'||typeof newRaw==='number'?newRaw:valueText(newRaw)
 const newValue=unit&&typeof value==='string'&&!value.includes(unit)?`${value} ${unit}`:(typeof raw.newLabel==='string'&&raw.newLabel?raw.newLabel:valueText(value))
 return {kind:'perf',instance:resolved.instance,label,oldValue:typeof raw.oldLabel==='string'&&raw.oldLabel?raw.oldLabel:valueText(oldRaw),newValue,
  impact:'标准 5 项枚举',capability:'benchmark',postaction:'BENCHMARK',domain:'benchmark',group:'clusbench',want:{metric:resolved.instance,threshold:value,...unit?{unit}:{}}}
}
export function validateTemplateDiffRows(rawRows:readonly unknown[]):TemplateDiffValidatedRow[]{
 if(!Array.isArray(rawRows)||!rawRows.length||rawRows.length>200)throw Error('template_diff_invalid_rows')
 const out:TemplateDiffValidatedRow[]=[]
 for(const raw of rawRows){
  if(!isPlainRecord(raw))throw Error('template_diff_invalid_rows')
  const candidate=rawOf(raw,['instance','configInstance','key','metric','field','fieldPath'])
  const resolvedConfig=resolveConfigInstance(candidate)
  if(resolvedConfig){out.push(configRowFrom(raw,resolvedConfig));continue}
  const perfCandidate=rawOf(raw,['metric','name','label','field','instance','key'])
  const resolvedPerf=normalizePerfName(perfCandidate)
  if(resolvedPerf){out.push(perfRowFrom(raw,resolvedPerf));continue}
  throw Error('template_diff_invalid_enum')
 }
 return out
}
export function normalizeTemplateDiffRequest(request:unknown):TemplateDiffPlan{
 if(!isPlainRecord(request))throw Error('invalid_ops_card_request')
 const templateObj=isPlainRecord(request.template)?request.template:undefined
 const templateId=rawOf(request,['templateId','template_id','baseTemplateId'])??templateObj?.templateId??templateObj?.template_id
 const baseVersion=rawOf(request,['baseVersion','version','templateVersion','template_version','baseTemplateVersion'])??templateObj?.version
 const rawChanges=rawOf(request,['changes','diffs','rows','entries','items','fields','updates','patch'])
 const perfRaw=rawOf(request,['performanceChanges','perfChanges','performance','performanceBaseline'])
 const rawList:unknown[]=[]
 if(Array.isArray(rawChanges))rawList.push(...rawChanges)
 else if(isPlainRecord(rawChanges))rawList.push(...Object.entries(rawChanges).map(([instance,v])=>isPlainRecord(v)?{instance,...v}:{instance,newValue:v}))
 if(Array.isArray(perfRaw))rawList.push(...perfRaw)
 else if(isPlainRecord(perfRaw)){
  if(Array.isArray(perfRaw.items))rawList.push(...perfRaw.items)
  else for(const [metric,v] of Object.entries(perfRaw)){
   if(metric==='marginPct'||metric==='source'||metric==='switches')continue
   rawList.push(isPlainRecord(v)?{metric,...v}:{metric,newValue:v})
  }
 }
 if(!rawList.length)throw Error('template_diff_invalid_rows')
 const changes=validateTemplateDiffRows(rawList)
 const rawName=rawOf(request,['name','templateName','title'])??templateObj?.name
 const rawDesc=rawOf(request,['description','desc'])??templateObj?.description
 const objectRef=safeObjectRef(rawOf(request,['objectRef','bindObjectRef','bindTo','targetRef','assetRef']))
 const performanceBaseline=isPlainRecord(perfRaw)?perfRaw:undefined
 if(templateId!==undefined&&(typeof templateId!=='string'||!safeObjectRef(templateId)))throw Error('invalid_template_diff_request')
 if(baseVersion!==undefined&&(typeof baseVersion!=='number'||!Number.isSafeInteger(baseVersion)||baseVersion<1))throw Error('invalid_template_diff_request')
 return {name:typeof rawName==='string'&&rawName.trim()?rawName.trim().slice(0,240):'运维组合模板',...(typeof rawDesc==='string'?{description:rawDesc.slice(0,2000)}:{}),
  ...(typeof templateId==='string'?{templateId:templateId.trim()}:{}),...(typeof baseVersion==='number'?{baseVersion}:{}),...(objectRef?{objectRef}:{}),
  changes,...(performanceBaseline?{performanceBaseline}:{})}
}

/* ------------------------------- 台账字段 ------------------------------- */

export type LedgerFieldKey='display_name'|'address'|'inband_ip'|'serial'|'uuid'|'mac'|'cluster_scope'|'manual_owner'|'manual_note'
export const LEDGER_FIELD_LABELS:LedgerFieldKey[]=['display_name','address','inband_ip','serial','uuid','mac','cluster_scope','manual_owner','manual_note']
export const ledgerFieldLabel=(field:string):string=>({
 display_name:'节点名称',address:'带外 BMC IP',inband_ip:'带内管理 IP',serial:'主板序列号 SN',uuid:'主板 UUID',mac:'物理 MAC',cluster_scope:'集群 / POD 归属',manual_owner:'负责人',manual_note:'机柜位置 / 备注',
} as Record<string,string>)[field]??field
const ledgerAlias:Record<string,LedgerFieldKey>={
 display_name:'display_name',displayName:'display_name',name:'display_name',
 address:'address',outband_ip:'address',outbandIp:'address',outband:'address',bmc_ip:'address',bmcIp:'address',outbandAddress:'address',
 inband_ip:'inband_ip',inbandIp:'inband_ip',inband:'inband_ip',inbandAddress:'inband_ip',
 serial:'serial',sn:'serial',serial_number:'serial',serialNumber:'serial',
 uuid:'uuid',system_uuid:'uuid',systemUuid:'uuid',mainboard_uuid:'uuid',
 mac:'mac',macs:'mac',permanent_mac:'mac',permanentMac:'mac',primary_mac:'mac',macAddress:'mac',
 cluster_scope:'cluster_scope',clusterScope:'cluster_scope',pod:'cluster_scope',scope:'cluster_scope',
 manual_owner:'manual_owner',manualOwner:'manual_owner',owner:'manual_owner',
 manual_note:'manual_note',manualNote:'manual_note',note:'manual_note',location:'manual_note',rack:'manual_note',rack_location:'manual_note',cabinet:'manual_note',
}
export const ledgerFieldKeyOf=(k:string):LedgerFieldKey|undefined=>ledgerAlias[k]
export function normalizeLedgerFieldValue(field:LedgerFieldKey,value:unknown):string{
 if(value===null||value===undefined)return ''
 if(typeof value==='number'||typeof value==='boolean')value=String(value)
 if(typeof value!=='string'&&!(Array.isArray(value)&&value.every(v=>typeof v==='string')))throw Error('invalid_ledger_field_value')
 if(field==='mac'){
  const parts=(Array.isArray(value)?value:[String(value)]).flatMap(part=>part.split(/[\s,;]+/u)).map(x=>x.trim()).filter(Boolean)
  const macs=parts.map(raw=>{
   const hex=raw.replace(/[:.\-]/gu,'').toLowerCase()
   if(!/^[0-9a-f]{12}$/u.test(hex))throw Error('invalid_ledger_field_value')
   return hex.match(/../gu)!.join(':')
  })
  return [...new Set(macs)].join(',')
 }
 const clean=String(value).replace(/[\u0000-\u001f\u007f]+/gu,' ').trim()
 if(field==='display_name'&&(!clean||clean.length>253))throw Error('invalid_ledger_field_value')
 if(clean.length>(field==='manual_note'?2048:field==='uuid'?64:128))throw Error('invalid_ledger_field_value')
 if(field==='uuid'&&clean&&!/^[0-9a-fA-F-]{8,64}$/u.test(clean))throw Error('invalid_ledger_field_value')
 return clean
}
export interface LedgerFieldDiffRow{field:LedgerFieldKey;label:string;oldValue:string;newValue:string}
export function normalizeLedgerFieldDiffRequest(request:unknown):{objectRef:string;patch:Partial<Record<LedgerFieldKey,string>>;reason?:string}{
 if(!isPlainRecord(request))throw Error('invalid_ops_card_request')
 const objectRef=safeObjectRef(rawOf(request,['objectRef','assetRef','ref','object_ref']))
 if(!objectRef)throw Error('invalid_ledger_object_ref')
 const patch:Partial<Record<LedgerFieldKey,string>>={}
 const apply=(key:string,value:unknown)=>{
  const field=ledgerFieldKeyOf(key)
  if(!field)throw Error('invalid_ledger_field')
  patch[field]=normalizeLedgerFieldValue(field,value)
 }
 const fieldsRaw=rawOf(request,['fields','patch','updates','values'])
 if(isPlainRecord(fieldsRaw))for(const [k,v] of Object.entries(fieldsRaw))apply(k,v)
 const changesRaw=rawOf(request,['changes','rows','diffs','updates'])
 const changeList=Array.isArray(changesRaw)?changesRaw:Array.isArray(fieldsRaw)?fieldsRaw:[]
 for(const item of changeList){
  if(!isPlainRecord(item))throw Error('invalid_ledger_field')
  const key=rawOf(item,['field','key','name'])
  if(typeof key!=='string')throw Error('invalid_ledger_field')
  apply(key,rawOf(item,['newValue','value','to','want','next','new']))
 }
 for(const [k,v] of Object.entries(request)){
  if(!ledgerFieldKeyOf(k))continue
  if(['fields','patch','updates','values','changes','rows','diffs'].includes(k))continue
  apply(k,v)
 }
 if(!Object.keys(patch).length)throw Error('card_selection_required')
 const reasonRaw=request.reason
 return {objectRef,patch,...(typeof reasonRaw==='string'&&reasonRaw.trim()?{reason:reasonRaw.trim().slice(0,500)}:{})}
}

interface SqlLike{prepare(sql:string):{get(...args:unknown[]):unknown;all(...args:unknown[]):unknown[];run(...args:unknown[]):unknown}}
const parsePayload=(raw:unknown):Record<string,unknown>=>{
 if(typeof raw!=='string')return {}
 try{const v=JSON.parse(raw);return isPlainRecord(v)?v:{} }catch{return {}}
}
const pickText=(source:Record<string,unknown>|null,keys:string[]):string=>{
 if(!source)return ''
 for(const k of keys){const v=source[k];if(typeof v==='string'&&v.trim())return v.trim().slice(0,500)}
 return ''
}
const macList=(source:Record<string,unknown>|null):string[]=>{
 if(!source)return []
 const out:string[]=[]
 const push=(v:unknown)=>{
  if(typeof v==='string'){
   for(const part of v.split(/[\s,;]+/u)){
    const hex=part.trim().replace(/[:.\-]/gu,'').toLowerCase()
    if(/^[0-9a-f]{12}$/u.test(hex))out.push(hex.match(/../gu)!.join(':'))
   }
  }
 }
 for(const sourceKey of ['macs','permanentMacs']){
  const v=source[sourceKey]
  if(Array.isArray(v))for(const item of v){
   if(isPlainRecord(item)){push(item.value);push(item.mac)}else push(item)
  }
 }
 for(const k of ['mac','annotatedMac','permanentMac','primary_mac','primaryMac','mac_address','macAddress','address_mac'])push(source[k])
 return [...new Set(out)]
}
function extractObservationFields(payload:Record<string,unknown>){
 const details=isPlainRecord(payload.details)?payload.details:null
 const values=isPlainRecord(payload.values)?payload.values:null
 const sources=[payload,details,values].filter(Boolean) as Record<string,unknown>[]
 const pick=(keys:string[])=>{for(const s of sources){const v=pickText(s,keys);if(v)return v}return ''}
 const macs=[...new Set(sources.flatMap(s=>macList(s)))]
 const memoryRaw=(()=>{for(const s of sources){
  for(const k of ['memoryKiB','memory_kib','memory']){const v=s[k];if(typeof v==='number'&&Number.isFinite(v)&&v>0)return v}
  for(const k of ['memory_bytes','memoryBytes']){const v=s[k];if(typeof v==='number'&&Number.isFinite(v)&&v>0)return Math.floor(v/1024)}
  for(const k of ['memory_gib','memoryGiB']){const v=s[k];if(typeof v==='number'&&Number.isFinite(v)&&v>0)return Math.round(v*1024*1024)}
 }return 0})()
 return {
  address:pick(['address','ip','inband_ip','inbandIp','management_address','managementAddress']),
  serial:pick(['serial','serial_number','serialNumber','mainboard_sn','mainboardSn','sn','system_serial']),
  uuid:pick(['uuid','system_uuid','systemUuid','mainboard_uuid','mainboardUuid','redfish_uuid','redfishUuid']),
  macs,
  cpu:pick(['cpu','cpu_model','cpuModel','processor_model','processorModel']),
  memory_kib:memoryRaw,
 }
}
function deriveClusterScopeIn(tx:SqlLike,objectRef:string):string{
 try{
  let current=objectRef
  for(let i=0;i<16;i++){
   const parent=tx.prepare("SELECT r.parent_ref,a.kind,a.display_name FROM asset_topology_relations r JOIN ops_assets a ON a.object_ref=r.parent_ref WHERE r.child_ref=? AND r.relation_category='membership' ORDER BY r.relation_id LIMIT 1").get(current) as Record<string,unknown>|undefined
   if(!parent)break
   if(parent.kind==='cluster')return String(parent.display_name||parent.parent_ref||'')
   current=String(parent.parent_ref)
  }
 }catch{/* topology optional */}
 return ''
}
export interface LedgerFieldState{
 exists:boolean
 kind?:string
 lifecycle?:string
 revision?:number
 current:Record<LedgerFieldKey,string>
 observed:Record<string,string>
 manual:Record<string,string>
 conflicts:{field:LedgerFieldKey;label:string;manual:string;observed:string}[]
 manualRaw?:Record<string,unknown>
 observationId?:string
}
const emptyLedgerCurrent=():Record<LedgerFieldKey,string>=>({display_name:'',address:'',inband_ip:'',serial:'',uuid:'',mac:'',cluster_scope:'',manual_owner:'',manual_note:''})
export function readLedgerFieldStateIn(tx:SqlLike,objectRef:string):LedgerFieldState{
 const asset=tx.prepare('SELECT object_ref,kind,display_name,lifecycle_state,manual_owner,manual_note,revision FROM ops_assets WHERE object_ref=?').get(objectRef) as Record<string,unknown>|undefined
 if(!asset)return {exists:false,current:emptyLedgerCurrent(),observed:{},manual:{},conflicts:[]}
 const observations=tx.prepare('SELECT observation_id,channel,sampled_at,received_at,payload_json FROM discovery_observations WHERE object_ref=? AND json_valid(payload_json) ORDER BY sampled_at DESC,received_at DESC,rowid DESC LIMIT 80').all(objectRef) as Record<string,unknown>[]
 let manualRaw:Record<string,unknown>|undefined,manualObsId:string|undefined
 const observed:{inband_ip:string;outband_ip:string;serial:string;uuid:string;mac:string;cluster_scope:string;cpu:string;memory_kib:string}={inband_ip:'',outband_ip:'',serial:'',uuid:'',mac:'',cluster_scope:'',cpu:'',memory_kib:''}
 for(const obs of observations){
  const payload=parsePayload(obs.payload_json),channel=String(obs.channel)
  if(channel==='manual'){
   if(!manualRaw){manualRaw=payload;manualObsId=typeof obs.observation_id==='string'?obs.observation_id:undefined}
   continue
  }
  const f=extractObservationFields(payload)
  if(channel==='inband_ssh'){
   if(!observed.inband_ip&&f.address)observed.inband_ip=f.address
  }else if(channel==='outband_redfish'){
   if(!observed.outband_ip&&f.address)observed.outband_ip=f.address
  }
  if(!observed.serial&&f.serial)observed.serial=f.serial
  if(!observed.uuid&&f.uuid)observed.uuid=f.uuid
  if(!observed.mac&&f.macs.length)observed.mac=f.macs.join(',')
  if(!observed.cluster_scope&&typeof (payload.cluster_scope??payload.clusterScope)==='string')observed.cluster_scope=String(payload.cluster_scope??payload.clusterScope)
  if(!observed.cpu&&f.cpu)observed.cpu=f.cpu
  if(!observed.memory_kib&&f.memory_kib)observed.memory_kib=String(f.memory_kib)
 }
 const aliases=tx.prepare("SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=? AND alias_kind IN ('serial','system_uuid','ethernet_mac') ORDER BY paired DESC,created_at,alias_id").all(objectRef) as Record<string,unknown>[]
 for(const alias of aliases){
  const value=typeof alias.alias_value==='string'?alias.alias_value.trim():''
  if(!value)continue
  if(alias.alias_kind==='serial'&&!observed.serial)observed.serial=value
  if(alias.alias_kind==='system_uuid'&&!observed.uuid)observed.uuid=value
  if(alias.alias_kind==='ethernet_mac'&&!observed.mac)observed.mac=value.toLowerCase()
 }
 const manual:Record<string,string>={}
 if(manualRaw){
  const direct={
   address:pickText(manualRaw,['address','outband_ip','outbandIp','bmc_ip','bmcIp']),
   inband_ip:pickText(manualRaw,['inband_ip','inbandIp']),
   serial:pickText(manualRaw,['serial','sn']),
   uuid:pickText(manualRaw,['uuid','systemUuid','system_uuid']),
   cluster_scope:pickText(manualRaw,['cluster_scope','clusterScope']),
  }
  for(const [k,v] of Object.entries(direct))if(v)manual[k]=v
  const macs=macList(manualRaw)
  if(macs.length)manual.mac=macs.join(',')
 }
 if(manualRaw){const mf=extractObservationFields(manualRaw);if(!observed.cpu&&mf.cpu)observed.cpu=mf.cpu;if(!observed.memory_kib&&mf.memory_kib)observed.memory_kib=String(mf.memory_kib)}
 if(!observed.cluster_scope){const derived=deriveClusterScopeIn(tx,objectRef);if(derived)observed.cluster_scope=derived}
 const current:Record<LedgerFieldKey,string>={
  display_name:String(asset.display_name??''),
  address:manual.address||observed.outband_ip,
  inband_ip:manual.inband_ip||observed.inband_ip,
  serial:manual.serial||observed.serial,
  uuid:manual.uuid||observed.uuid,
  mac:manual.mac||observed.mac,
  cluster_scope:manual.cluster_scope||observed.cluster_scope,
  manual_owner:typeof asset.manual_owner==='string'?asset.manual_owner:'',
  manual_note:typeof asset.manual_note==='string'?asset.manual_note:'',
 }
 const conflicts:{field:LedgerFieldKey;label:string;manual:string;observed:string}[]=[]
 const compare:[LedgerFieldKey,string,string][]=[
  ['address',manual.address||'',observed.outband_ip||''],['inband_ip',manual.inband_ip||'',observed.inband_ip||''],
  ['serial',manual.serial||'',observed.serial||''],['uuid',manual.uuid||'',observed.uuid||''],['mac',manual.mac||'',observed.mac||''],
  ['cluster_scope',manual.cluster_scope||'',observed.cluster_scope||''],
 ]
 for(const [field,m,o] of compare){
  if(!m||!o)continue
  const same=field==='mac'
   ?m.split(',').map(x=>x.trim().toLowerCase()).sort().join('|')===o.split(',').map(x=>x.trim().toLowerCase()).sort().join('|')
   :m.trim().toLowerCase()===o.trim().toLowerCase()
  if(!same)conflicts.push({field,label:ledgerFieldLabel(field),manual:m,observed:o})
 }
 return {exists:true,kind:String(asset.kind??''),lifecycle:String(asset.lifecycle_state??''),revision:Number(asset.revision??0),current,observed,manual,conflicts,...(manualRaw?{manualRaw}:{}),...(manualObsId?{observationId:manualObsId}:{})}
}
export function buildLedgerFieldDiffRows(tx:SqlLike,objectRef:string,patch:Partial<Record<LedgerFieldKey,string>>):{exists:boolean;rows:LedgerFieldDiffRow[];displayName:string;state:LedgerFieldState}{
 const state=readLedgerFieldStateIn(tx,objectRef)
 const rows:LedgerFieldDiffRow[]=Object.entries(patch).map(([field,newValue])=>({
  field:field as LedgerFieldKey,label:ledgerFieldLabel(field),oldValue:state.current[field as LedgerFieldKey]??'',newValue:String(newValue??''),
 }))
 return {exists:state.exists,rows,displayName:state.current.display_name||objectRef,state}
}
export function applyLedgerFieldPatchIn(tx:SqlLike,objectRef:string,patch:Partial<Record<LedgerFieldKey,string>>,options:{reason?:string;source?:string}={}):{saved:true;updatedFields:LedgerFieldKey[];conflicts:{field:string;manual:string;observed:string}[];observationId:string}{
 const state=readLedgerFieldStateIn(tx,objectRef)
 if(!state.exists||state.kind!=='node')throw Error('node_not_found')
 const updated:LedgerFieldKey[]=[]
 for(const field of ['display_name','manual_owner','manual_note'] as const){
  if(!Object.hasOwn(patch,field))continue
  const value=patch[field]??''
  if(field==='display_name'&&value.trim()){
   tx.prepare('UPDATE ops_assets SET display_name=? WHERE object_ref=?').run(value.trim(),objectRef)
   updated.push(field)
  }else if(field!=='display_name'){
   tx.prepare(`UPDATE ops_assets SET ${field==='manual_owner'?'manual_owner':'manual_note'}=? WHERE object_ref=?`).run(value,objectRef)
   updated.push(field)
  }
 }
 const manualKeys:LedgerFieldKey[]=(['address','inband_ip','serial','uuid','mac','cluster_scope'] as const).filter(k=>Object.hasOwn(patch,k))
 const now=Date.now()
 if(manualKeys.length){
  for(const key of manualKeys)if(!updated.includes(key))updated.push(key)
 }
 const prevAudit=isPlainRecord(state.manualRaw)&&isPlainRecord(state.manualRaw.audit)?state.manualRaw.audit:undefined
 const manualPayload:Record<string,unknown>={...(isPlainRecord(state.manualRaw)?state.manualRaw:{})}
 for(const key of manualKeys){
  const value=patch[key]??''
  if(key==='mac'){
   const macs=value.split(',').map(x=>x.trim()).filter(Boolean)
   manualPayload.macs=macs;manualPayload.mac=macs[0]??''
  }else manualPayload[key]=value
 }
 const payload={
  ...manualPayload,
  source:'manual_owner',
  manual_fields:[...new Set([...(Array.isArray(state.manualRaw?.manual_fields)?state.manualRaw!.manual_fields as string[]:[]),...manualKeys])],
  audit:{reason:options.reason??'手工维护资产台账',source:options.source??'manual_owner',fields:Object.keys(patch),updatedAt:now,previous:prevAudit},
 }
 const observationId='manual:'+randomUUID()
 tx.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,payload_json) VALUES(?,?,'manual',?,?,?)")
  .run(observationId,objectRef,now,now,JSON.stringify(payload))
 const conflicts:{field:string;manual:string;observed:string}[]=[]
 const aliasUpdates:{kind:string;value:string;field:LedgerFieldKey}[]=[]
 if(typeof patch.serial==='string'&&patch.serial)aliasUpdates.push({kind:'serial',value:patch.serial,field:'serial'})
 if(typeof patch.uuid==='string'&&patch.uuid)aliasUpdates.push({kind:'system_uuid',value:patch.uuid.toLowerCase(),field:'uuid'})
 if(typeof patch.mac==='string'&&patch.mac){const first=patch.mac.split(',')[0]?.trim();if(first)aliasUpdates.push({kind:'ethernet_mac',value:first.toLowerCase(),field:'mac'})}
 for(const alias of aliasUpdates){
  const owner=tx.prepare('SELECT object_ref FROM discovery_identity_aliases WHERE alias_kind=? AND alias_value=? AND object_ref<>? LIMIT 1').get(alias.kind,alias.value,objectRef) as Record<string,unknown>|undefined
  if(owner){conflicts.push({field:alias.field,manual:alias.value,observed:`身份已被 ${String(owner.object_ref)} 占用`});continue}
  tx.prepare('DELETE FROM discovery_identity_aliases WHERE object_ref=? AND alias_kind=?').run(objectRef,alias.kind)
  tx.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,0,?)')
   .run('manual-alias:'+randomUUID(),objectRef,alias.kind,alias.value,now)
 }
 tx.prepare("UPDATE ops_assets SET revision=revision+1,updated_at=?,source_mode=CASE WHEN ? THEN 'manual' ELSE source_mode END WHERE object_ref=?")
  .run(now,manualKeys.length||Object.hasOwn(patch,'display_name')?1:0,objectRef)
 return {saved:true,updatedFields:[...new Set(updated)],conflicts,observationId}
}
