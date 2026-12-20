import {riskTier} from '@cluskit/plugin-ops-store'
import {createHash} from 'node:crypto'
import {constants} from 'node:fs'
import {lstat,open,realpath} from 'node:fs/promises'
import {basename,extname,isAbsolute,join,normalize} from 'node:path'
import {currentAssistantIn,assertTaskAssistantIn,assertMaterialAssistantIn,publicToolName,type OpsStore} from '@cluskit/plugin-ops-store'
import {materialWorkspaceSourceIn,materialWorkspacePath,type MaterialWorkspaceSource} from './material-source.ts'
import {matchedMemories} from './memories.ts'
import {enabledSkillsIn} from './worker-skills.ts'
import {SessionLogOffset,type Session} from '@deepseek-ai/dsh-session'

export type ContextReadTx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Store=Pick<OpsStore,'readTx'>
export interface ContextInput {
 sessionId:string
 taskId?:string
 /** These IDs are resolved by the host from the user's authoritative Turn, not from an LLM or raw tool text. */
 objectRefs?:readonly string[]
 materialIds?:readonly string[]
 receiptPairs?:readonly StoredMcpPair[]
}
export interface ContextReferences {
 objects:{objectRef:string;revision:number}[]
 materials:{materialId:string;sha256:string;sizeBytes:number}[]
 memories:{memoryId:string;revision:number;title:string}[]
 skills:{skillId:string;version:number;revision:number;bodySha256:string}[]
 receipts:{callId:string;connectionId:string;connectionRevision:number;authorizationEpoch:number;sha256:string}[]
}
export interface ContextBlock {kind:'委托与资产'|'已复审记忆'|'已启用技能'|'附带资料'|'工具调用回执';text:string}
interface MaterialPlan {materialId:string;sourceSessionId:string;sha256:string;sizeBytes:number;relPath:string;mimeType:string;workspaceSource?:MaterialWorkspaceSource}
export type MaterialRootResolver=string|((material:Readonly<MaterialPlan>)=>string|Promise<string>)
export interface ContextSelection {
 sessionId:string;taskId:string|null;taskRevision:number|null;taskControlRevision:number|null;recoveryGeneration:number
 references:ContextReferences
 objectSubgraphDigest:string;sourcesDigest:string;blocks:ContextBlock[];truncated:boolean
}
export interface SelectionPlan extends ContextSelection {materialPlan:MaterialPlan[]}
const fail=(s:string):never=>{throw Error(s)}
const digest=(v:string|Uint8Array)=>createHash('sha256').update(v).digest('hex')
const sha=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/u.test(x)
const safe=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=250&&v.trim()===v&&!/[\x00-\x1f\x7f]/u.test(v)
const validInt=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0
const sorted=(vals:Iterable<string>)=>[...vals].sort(cmp)
function strings(v:unknown,limit:number){
 if(v===undefined)return []
 if(!Array.isArray(v)||v.length>limit||!v.every(safe))return fail('invalid_context_references')
 return [...new Set(v as string[])]
}
const json=(v:unknown):Record<string,unknown>|null=>{
 if(typeof v!=='string')return null
 try{const o=JSON.parse(v);return o&&typeof o==='object'&&!Array.isArray(o)?o:null}catch{return null}
}
const maxGroup=64,materialLimit=32*1024,receiptLimit=16*1024
/** Credential filters are a defense in depth, not an authorization substitute:
 * only claimed sources reach this renderer. Text is serialized as source data,
 * never advertised as a new system/tool instruction. */
export function redactContextText(v:string){
 return v.replace(/-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/g,'[已隐藏凭据]')
 .replace(/("?(?:authorization|proxy-authorization)"?\s*[:=]\s*)(?:"[^"\r\n]*"|[^,}\r\n]+)/gi,'$1[已隐藏凭据]')
 .replace(/("?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|secret|token|password|passphrase)"?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;}]+)/gi,'$1[已隐藏凭据]')
 .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [已隐藏凭据]')
 .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[A-Z0-9]{16})\b/gu,'[已隐藏凭据]')
}
const redact=redactContextText
const clean=(v:unknown,max:number):string=>typeof v==='string'&&Buffer.byteLength(v)<=max?redact(v):''
function mandatory(v:unknown,max:number){
 if(typeof v!=='string'||Buffer.byteLength(v)>max)throw Error('mandatory_context_source_too_large')
 return redact(v)
}
const block=(kind:ContextBlock['kind'],data:unknown):ContextBlock=>({kind,text:JSON.stringify(data)})
const cnLifecycle:Record<string,string>={
 pending_admission:'待纳管',pending_review:'待复核',pending_identity:'待补齐身份',pending_debug:'待调试',debugging:'调试中',
 pending_delivery:'待交付',in_service:'在役',maintenance:'维护中',retired:'已退役',
}
const cnHealth:Record<string,string>={healthy:'健康',degraded:'降级',unhealthy:'异常',unknown:'未知'}
const cnKind:Record<string,string>={node:'计算节点',switch:'交换节点',accelerator:'加速卡',cluster:'集群',pod:'POD',rack:'机架',datacenter:'数据中心'}
const benchRefs=(tx:ContextReadTx,task:string)=>{
 const rows=tx.prepare(`SELECT target_ref FROM benchmark_runs WHERE task_id=? UNION SELECT target_ref FROM incidents WHERE task_id=?
   UNION SELECT pod_ref AS target_ref FROM pod_deliveries WHERE task_id=? ORDER BY target_ref LIMIT 65`).all(task,task,task)
 if(rows.length>64)return fail('context_task_scope_too_large')
 return rows.map(r=>String(r.target_ref))
}
function graphSnapshot(tx:ContextReadTx,roots:readonly string[]){
 const result=new Map<string,{depth:number}>(roots.map(r=>[r,{depth:0}]))
 const edges=new Map<string,{id:string;from:string;to:string;kind:string;type:string;revision:number;at:number}>()
 let truncated=false
 for(let depth=0;depth<2;depth++){
  const frontier=sorted([...result].filter(([,v])=>v.depth===depth).map(([r])=>r))
  if(!frontier.length)break
  const frontierJson=JSON.stringify(frontier)
  const rows=tx.prepare(`SELECT relation_id,parent_ref,child_ref,relation_category,relation_type,revision,updated_at FROM asset_topology_relations
    WHERE parent_ref IN (SELECT value FROM json_each(?)) OR child_ref IN (SELECT value FROM json_each(?)) ORDER BY relation_id LIMIT 513`).all(frontierJson,frontierJson)
  if(rows.length>512)truncated=true
  for(const row of rows.slice(0,512)){
   const from=String(row.parent_ref),to=String(row.child_ref),unknown=[from,to].filter(r=>!result.has(r))
   if(result.size+unknown.length>maxGroup){truncated=true;continue}
   for(const ref of unknown)result.set(ref,{depth:depth+1})
   const id=String(row.relation_id)
   edges.set(id,{id,from,to,kind:String(row.relation_category),type:String(row.relation_type),revision:Number(row.revision),at:Number(row.updated_at)})
  }
 }
 const resultRefs=sorted(result.keys())
 const resultJson=JSON.stringify(resultRefs)
 const assetMap=new Map(resultRefs.length?tx.prepare(`SELECT object_ref,kind,display_name,lifecycle_state,health_state,health_sampled_at,revision FROM ops_assets WHERE object_ref IN (SELECT value FROM json_each(?))`).all(resultJson).map(r=>[String(r.object_ref),r]):[])
 const relevantObs=tx.prepare(`SELECT observation_id,channel,sampled_at,received_at,health,
  json_extract(CASE WHEN json_valid(payload_json) THEN payload_json END,'$.details.model') AS model
 FROM discovery_observations WHERE object_ref=? AND channel IN ('inband_ssh','outband_redfish','nhc')
 ORDER BY sampled_at DESC,received_at DESC,observation_id LIMIT 8`)
 const entities=resultRefs.flatMap(ref=>{
  const row=assetMap.get(ref)
  if(!row)return []
  const latest=relevantObs.all(ref),health=latest.find(o=>o.health!==null)
  const model=latest.find(o=>typeof o.model==='string'&&o.model.trim()&&Buffer.byteLength(o.model)<=200)
  return [{ref,kind:String(row.kind),title:clean(row.display_name,512),state:String(row.lifecycle_state),revision:Number(row.revision),
   healthState:String(row.health_state),healthSampledAt:row.health_sampled_at,
   observations:latest.map(o=>({ref:String(o.observation_id),sampledAt:o.sampled_at,channel:o.channel,health:o.health})),
   latestHealth:health?{ref:String(health.observation_id),sampledAt:health.sampled_at,health:cnHealth[String(health.health)]??'未知'}:null,
   hardwareProfile:model?String(model.model):null}]
 })
 const included=entities.map(e=>e.ref),includedJson=JSON.stringify(included)
 const holds=included.length?tx.prepare(`SELECT hold_id,object_ref,holder_kind,acquired_at,generation
  FROM physical_holds WHERE released_at IS NULL AND object_ref IN (SELECT value FROM json_each(?)) ORDER BY acquired_at,hold_id LIMIT 129`).all(includedJson):[]
 const incidents=included.length?tx.prepare(`SELECT incident_id,target_ref,current_step,status,revision FROM incidents
  WHERE status<>'closed' AND target_ref IN (SELECT value FROM json_each(?)) ORDER BY incident_id LIMIT 129`).all(includedJson):[]
 const relevant=[...edges.values()].sort((a,b)=>cmp(a.id,b.id))
 const scope={roots:[...roots],entities,edges:relevant,holds:holds.slice(0,128),incidents:incidents.slice(0,128),truncated:truncated||holds.length>128||incidents.length>128}
 const visible={
  '当前对象':roots,'资产':entities.map(({ref,kind,title,state,healthState,healthSampledAt,latestHealth})=>({ref,kind:cnKind[kind]??'资产',title,'台账状态':cnLifecycle[state]??'未知','台账健康':cnHealth[healthState]??'未知','台账健康时间':healthSampledAt,'最近现场观测':latestHealth})),
  '拓扑':relevant.map(({from,to,type})=>({from,to,'关系':({located_in:'位于',physical_parent:'结构归属',physical_component:'物理部件',depends_on:'依赖',connected_to:'连接'})[type]??'关联'})),
  '在用占用':holds.slice(0,128).map(h=>({ref:h.object_ref,'持有时间':h.acquired_at})),
  '未闭环故障':incidents.slice(0,128).map(i=>({id:i.incident_id,ref:i.target_ref,'步骤':i.current_step})),
  '范围是否截断':scope.truncated,
 }
 return {scope,visible,entities,edgeTypes:new Set(relevant.map(e=>e.type)),included:new Set(included)}
}
function validRelPath(v:unknown){
 if(typeof v!=='string'||v.length>512||/^[\/]|[\\\x00-\x1f\x7f]/u.test(v))return false
 const parts=v.split('/')
 return parts.length<=8&&parts.every(p=>p&&p!=='.'&&p!=='..'&&!p.startsWith('.'))&&['.md','.txt','.log','.csv','.tsv','.json','.yaml','.yml'].includes(extname(v).toLowerCase())
}
export function contextSelectionPlan(tx:ContextReadTx,input:ContextInput):SelectionPlan|null{
 if(!safe(input.sessionId))return fail('invalid_context_session')
 if(currentAssistantIn(tx)?.displaySessionId!==input.sessionId)return null
 const state=tx.prepare('SELECT recovery_generation,recovery_quarantine,topology_revision FROM runtime_state WHERE singleton=1').get()
 if(!state||!validInt(state.recovery_generation))return fail('invalid_context_runtime')
 if(state.recovery_quarantine!==0)return fail('recovery_quarantine')
 if(input.taskId!==undefined&&!safe(input.taskId))return fail('invalid_context_task')
 let task:ReturnType<typeof assertTaskAssistantIn>|null=null
 if(input.taskId!==undefined)try{task=assertTaskAssistantIn(tx,input.sessionId,input.taskId)}catch{return fail('context_task_not_owned_by_session')}
 if(input.taskId&&!task)return fail('context_task_not_owned_by_session')
 if(task&&(!validInt(task.revision)||!validInt(task.control_revision)||task.control_intent!=='run'||task.status!=='active'))return fail('context_task_not_running')
 const revision=task?tx.prepare('SELECT contract_json,content_digest FROM task_revisions WHERE task_id=? AND revision=?').get(task.id!,task.current_contract_revision!):undefined
 if(revision&&(!sha(revision.content_digest)||typeof revision.contract_json!=='string'||Buffer.byteLength(revision.contract_json)>64*1024||
    digest(revision.contract_json)!==revision.content_digest))return fail('invalid_context_task_contract')
 const contract=json(revision?.contract_json)
 const claimed=strings(input.objectRefs,32),scope=sorted(new Set([...claimed,...strings(contract?.objectRefs??contract?.object_refs,64),...(task?benchRefs(tx,String(task.id)):[])]))
 if(scope.length>maxGroup)return fail('context_task_scope_too_large')
 const graph=graphSnapshot(tx,scope)
 if(claimed.some(r=>!graph.included.has(r))||scope.some(r=>!graph.included.has(r)))return fail('context_object_unavailable')
 const objectSubgraphDigest=digest(JSON.stringify(graph.scope))
 const reference:ContextReferences={objects:graph.entities.map(e=>({objectRef:e.ref,revision:e.revision})),materials:[],memories:[],skills:[],receipts:[]}
 const blocks:ContextBlock[]=[]
 const description=task?{id:task.id,'名称':mandatory(task.title,2048),'要求':mandatory(task.requirements,16*1024),'验收标准':mandatory(task.acceptance_criteria,16*1024),'范围':mandatory(task.scope_label,1024)}:null
 blocks.push(block('委托与资产',{'委托':description,...graph.visible}))
 const membershipParents=new Set(scope)
 for(let round=0;round<2;round++)for(const e of graph.scope.edges)if(e.kind==='membership'&&membershipParents.has(e.to))membershipParents.add(e.from)
 const clusterRefs=graph.entities.filter(e=>e.kind==='cluster'&&membershipParents.has(e.ref)).map(e=>e.ref)
 const scopedEntities=graph.entities.filter(e=>e.state!=='retired')
 const hardware=[...new Set(scopedEntities.flatMap(e=>e.hardwareProfile?[e.hardwareProfile]:[]))]
 const memories=matchedMemories(tx,{cluster:clusterRefs,hardwareProfiles:hardware,topologyPatterns:[...graph.edgeTypes],
  objectRefs:scopedEntities.map(e=>e.ref),...task?{taskType:String(task.task_kind)}:{}})
 let truncated=graph.scope.truncated||memories.length>24
 const memoryData=[]
 for(const m of memories){
  if(!safe(m.memoryId)||!validInt(m.revision))continue
  const content=clean(m.content,8192),title=clean(m.title,512)
  if(!title||!content)continue
  if(memoryData.length>=24){truncated=true;break}
  reference.memories.push({memoryId:m.memoryId,revision:m.revision,title})
  memoryData.push({id:m.memoryId,title,content})
 }
 if(memoryData.length)blocks.push(block('已复审记忆',memoryData))
 const skills=enabledSkillsIn(tx,input.sessionId,task?String(task.scope_label):undefined)
 const skillData=[]
 for(const s of skills){
  const body=tx.prepare('SELECT instructions FROM skill_bundles WHERE skill_id=? AND version=?').get(s.skillId,s.version)!
  reference.skills.push({skillId:s.skillId,version:s.version,revision:s.revision,bodySha256:s.bodySha256})
  skillData.push({id:s.skillId,version:s.version,'补充参考':redact(String(body.instructions))})
 }
 if(skillData.length)blocks.push(block('已启用技能',skillData))
 const ids=[...new Set([...strings(input.materialIds,32),...strings(contract?.materials,32)])],materialPlan:MaterialPlan[]=[]
 for(const id of ids){
  let row:ReturnType<typeof assertMaterialAssistantIn>|undefined
  try{row=assertMaterialAssistantIn(tx,input.sessionId,id)}catch{/* Ordinary pre-membership material never enters the assistant context. */}
  if(!row||!validRelPath(row.rel_path)||!sha(row.sha256)||!validInt(row.size_bytes)||row.size_bytes<1||row.size_bytes>materialLimit||
   typeof row.mime_type!=='string'||!/^(?:text\/(?:plain|markdown|csv|tab-separated-values|yaml|x-log)|application\/(?:json|yaml|x-yaml))(?:;\s*charset\s*=\s*utf-8)?$/i.test(row.mime_type)){
   truncated=true;continue
  }
  if(materialPlan.length>=4){truncated=true;break}
  const workspaceSource=materialWorkspaceSourceIn(tx,row)
  const entry={materialId:id,sourceSessionId:String(row.session_id),sha256:row.sha256,sizeBytes:row.size_bytes,relPath:String(row.rel_path),mimeType:row.mime_type,...workspaceSource?{workspaceSource}:{}}
  materialPlan.push(entry);reference.materials.push({materialId:id,sha256:row.sha256,sizeBytes:row.size_bytes})
 }
 const receipts=tx.prepare(`SELECT q.call_id,q.connection_id,q.connection_revision,q.tool_name,q.public_name,q.args_redacted_json,q.preview_text,q.truncated,
   t.authorization_epoch,t.definition_digest FROM mcp_connection_calls q JOIN mcp_connections c ON c.id=q.connection_id AND c.revision=q.connection_revision
   JOIN mcp_connection_tools t ON t.connection_id=c.id AND t.tool_name=q.tool_name
   WHERE q.session_id=? AND q.call_id=? AND q.status='ok' AND q.outcome_unknown=0 AND c.enabled=1 AND c.handshake_state='healthy'
    AND t.authorized=1 AND t.authorized_mode='read_only' AND t.authorized_at_revision=c.revision AND t.authorized_digest=t.definition_digest
    AND t.schema_error IS NULL AND t.read_only_hint=1 AND t.destructive_hint IS NOT 1`)
 const receiptData=[]
 const pairs=input.receiptPairs??[]
 if(!Array.isArray(pairs)||pairs.length>32)return fail('invalid_context_receipt_pairs')
 const pairNames=new Map(pairs.map(p=>[p.receiptId,p]))
 for(const id of strings([...pairNames.keys()],32)){
  const r=receipts.get(input.sessionId,id)
  if(!r||!safe(r.tool_name)||!safe(r.connection_id)||!validInt(r.connection_revision)||!validInt(r.authorization_epoch)||
     riskTier({toolName:r.tool_name,readOnlyHint:true})!=='read'||
     typeof r.preview_text!=='string'||typeof r.args_redacted_json!=='string')continue
  const publicName=r.public_name??publicToolName(tx,r.connection_id,r.tool_name)
  const pair=pairNames.get(id)
  if(!pair||pair.publicToolName!==publicName||pair.connectionRevision!==r.connection_revision||
     pair.authorizationEpoch!==r.authorization_epoch||pair.definitionDigest!==r.definition_digest)continue
  if(r.truncated!==0){truncated=true;continue}
  const data={id,tool:r.tool_name,'参数':redact(r.args_redacted_json),'回执':redact(r.preview_text)}
  if(Buffer.byteLength(JSON.stringify([...receiptData,data]))>receiptLimit){truncated=true;continue}
  receiptData.push(data)
  reference.receipts.push({callId:id,connectionId:r.connection_id,connectionRevision:r.connection_revision,
   authorizationEpoch:r.authorization_epoch,sha256:digest(JSON.stringify([r.definition_digest,r.args_redacted_json,r.preview_text]))})
 }
 if(receiptData.length)blocks.push(block('工具调用回执',receiptData))
 const core={
  sessionId:input.sessionId,taskId:input.taskId??null,taskRevision:task?Number(task.revision):null,taskControlRevision:task?Number(task.control_revision):null,
  recoveryGeneration:state.recovery_generation,references:reference,objectSubgraphDigest,blocks,truncated,materialPlan
 }
 return {...core,sourcesDigest:digest(JSON.stringify([state.topology_revision,revision?.content_digest??null,core]))}
}

async function materialFile(root:string,p:MaterialPlan){
 if(p.workspaceSource)root=join(materialWorkspacePath(p.workspaceSource),'materials')
 if(!isAbsolute(root)||normalize(root)!==root)return fail('invalid_materials_root')
 const path=p.relPath.startsWith('materials/')?p.relPath.slice(10):p.relPath
 if(!validRelPath(path))return fail('invalid_material_path')
 const canonical=await realpath(root),rootStat=await lstat(root)
 // No workspace/material symlink redirection, even when the target has the same bytes.
 const darwinAlias=process.platform==='darwin'&&/^\/(var|tmp|etc)\//u.test(root)?'/private'+root:root
 if(!rootStat.isDirectory()||rootStat.uid!==process.geteuid?.()||(rootStat.mode&0o022)||canonical!==root&&canonical!==darwinAlias)return fail('untrusted_materials_root')
 const parts=path.split('/');let dir=canonical
 for(const part of parts.slice(0,-1)){
  dir=join(dir,part);const s=await lstat(dir)
  if(!s.isDirectory()||s.uid!==process.geteuid?.()||(s.mode&0o022)||await realpath(dir)!==dir)return fail('untrusted_material_directory')
 }
 const f=await open(join(dir,parts.at(-1)!),constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW)
 try{
  const before=await f.stat()
  if(!before.isFile()||before.nlink!==1||before.uid!==process.geteuid?.()||before.size!==p.sizeBytes||(before.mode&0o022))return fail('untrusted_material_snapshot')
  const bytes=Buffer.alloc(p.sizeBytes);let n=0
  while(n<bytes.length){const x=await f.read(bytes,n,bytes.length-n,n);if(!x.bytesRead)return fail('material_snapshot_changed');n+=x.bytesRead}
  const after=await f.stat()
  if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||digest(bytes)!==p.sha256)return fail('material_snapshot_changed')
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  if(content.includes('\x00')||/<\s*\/?\s*(?:script|svg|iframe|object|embed)\b/iu.test(content))return fail('invalid_material_content')
  return {id:p.materialId,name:redact(basename(path)),content:redact(content)}
 }finally{await f.close()}
}

/** Material reads and SHA verification happen outside SQLite transactions. If an
 * already granted, selected file changed, block instead of erasing its reference
 * and silently sending a materially weaker request. */
export async function selectContext(store:Store,input:ContextInput,materialsRoot?:MaterialRootResolver):Promise<ContextSelection|null>{
 const plan=store.readTx(tx=>contextSelectionPlan(tx,input))
 if(!plan)return null
 if(plan.materialPlan.some(p=>!p.workspaceSource)&&!materialsRoot)return fail('materials_working_directory_required')
 const payload=await Promise.all(plan.materialPlan.map(async p=>materialFile(p.workspaceSource?'':typeof materialsRoot==='function'?await materialsRoot(p):materialsRoot!,p)))
 const rechecked=store.readTx(tx=>contextSelectionPlan(tx,input))
 if(!rechecked||rechecked.sourcesDigest!==plan.sourcesDigest)return fail('context_sources_changed')
 const {materialPlan:_plan,...selected}=plan
 return payload.length?{...selected,blocks:[...selected.blocks,block('附带资料',payload)]}:selected
}

export interface StoredMcpPair {receiptId:string;publicToolName:string;callSeq:number;resultSeq:number;messageId:string;
 connectionRevision:number;authorizationEpoch:number;definitionDigest:string}
function dataObject(v:unknown):Record<string,unknown>|null{
 return v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null
}
/** Consume only events read by the host from this very session/Turn. Content
 * and model/tool-supplied arguments are never interpreted as receipt pointers.
 * SessionEvent.sourceEventSeqs is the actual native pair relation. */
export function pairedContextReceipts(
 events:readonly unknown[],turn:number,beforeStep:number,liveFromSeq:number,visibleMessageIds?:ReadonlySet<string>,
):StoredMcpPair[]{
 if(!validInt(turn)||!validInt(beforeStep)||!validInt(liveFromSeq))return fail('invalid_receipt_boundary')
 const calls=new Map<number,{step:number;callId:string;name:string}>(),result=new Map<string,StoredMcpPair>(),conflicts=new Set<string>()
 for(const opaque of events.slice(-512)){
  const e=dataObject(opaque),d=dataObject(e?.data)
  if(!e||!d||!validInt(e.seq)||e.seq<liveFromSeq||d.turn!==turn||!validInt(d.step)||d.step>=beforeStep)continue
  if(e.type==='tool/call'){
   if(!safe(d.callId)||typeof d.name!=='string'||!d.name.startsWith('mcp__'))continue
   if(calls.has(e.seq)){calls.delete(e.seq);continue}
   calls.set(e.seq,{step:d.step,callId:d.callId,name:d.name});continue
  }
  if(e.type!=='tool/result'||e.surfaceOp!=='append'||!Array.isArray(e.sourceEventSeqs)||e.sourceEventSeqs.length!==1)continue
  const callSeq=e.sourceEventSeqs[0],msg=dataObject(d.message),source=dataObject(msg?.source),meta=dataObject(d.meta)
  if(!validInt(callSeq)||callSeq>=e.seq||!msg||msg.role!=='tool'||msg.isError===true||d.error!==undefined||
   !safe(msg.id)||visibleMessageIds&&!visibleMessageIds.has(msg.id)||!source||source.kind!=='tool'||
   !meta||meta.kind!=='cluskit-mcp-receipt'||typeof meta.callId!=='string'||!validInt(meta.connectionRevision)||
   !validInt(meta.authorizationEpoch)||!sha(meta.definitionDigest)||
   !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(meta.callId))continue
  const call=calls.get(callSeq)
  if(!call||call.step!==d.step||call.callId!==msg.toolCallId||call.callId!==source.callId)continue
  const ptr={receiptId:meta.callId,publicToolName:call.name,callSeq,resultSeq:e.seq,messageId:msg.id,
   connectionRevision:meta.connectionRevision,authorizationEpoch:meta.authorizationEpoch,definitionDigest:meta.definitionDigest}
  if(result.has(meta.callId)||[...result.values()].some(x=>x.callSeq===callSeq)){
   conflicts.add(meta.callId)
   for(const previous of result.values())if(previous.callSeq===callSeq)conflicts.add(previous.receiptId)
   continue
  }
  result.set(meta.callId,ptr)
 }
 return [...result.values()].filter(r=>!conflicts.has(r.receiptId)).sort((a,b)=>a.resultSeq-b.resultSeq).slice(-32)
}

export async function contextReceiptPairs(
 session:Pick<Session,'seq'|'inheritedEventCount'|'readEvents'>,turn:number,beforeStep:number,visibleMessageIds?:ReadonlySet<string>,
):Promise<StoredMcpPair[]>{
 const end=session.seq,cut=session.inheritedEventCount
 if(end<=cut)return []
 const from=SessionLogOffset(Math.max(cut,end-512))
 return pairedContextReceipts(await session.readEvents(from,end),turn,beforeStep,from,visibleMessageIds)
}
export async function contextReceiptCallIds(
 session:Pick<Session,'seq'|'inheritedEventCount'|'readEvents'>,turn:number,beforeStep=Number.MAX_SAFE_INTEGER,
 visibleMessageIds?:ReadonlySet<string>,
):Promise<string[]>{
 return (await contextReceiptPairs(session,turn,beforeStep,visibleMessageIds)).map(r=>r.receiptId)
}
