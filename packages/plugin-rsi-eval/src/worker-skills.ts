import {assertLogicalSourceIn,assertTaskAssistantIn,type OpsStore,type RunRef} from '@cluskit/plugin-ops-store'
import {sha} from './skill-publish.ts'
import {assertSkillBody} from './skill-contract.ts'
import {assertSignedSkillCurrentIn} from './replay-eval.ts'
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
export interface WorkerSkillRef{skillId:string;version:number;revision:number;bodySha256:string;sizeBytes:number;summary:string;read:'assistant_worker_skill'}
function bindings(tx:Tx,source:string){
 const assistant=assertLogicalSourceIn(tx,source)
 return tx.prepare(`SELECT s.*,b.review_state,b.stale_reason,b.revision AS current_revision FROM rsi_session_skills s
  JOIN assistant_session_members m ON m.session_id=s.session_id JOIN skill_bundles b ON b.skill_id=s.skill_id AND b.version=s.version
  LEFT JOIN mcp_retired_assistants r ON r.session_id=s.session_id
  WHERE m.assistant_id=? AND s.bound_at>=m.created_at AND (r.changed_at IS NULL OR s.bound_at<=r.changed_at)
  ORDER BY s.bound_at DESC,b.version DESC,s.session_id`).all(assistant.assistantId)
}
export function enabledSkillsIn(tx:Tx,source:string,scope?:string):WorkerSkillRef[]{
 const result:WorkerSkillRef[]=[],seen=new Set<string>();let bytes=0
 for(const b of bindings(tx,source)){
  const id=String(b.skill_id);if(seen.has(id)||b.review_state!=='active'||b.skill_revision!==b.current_revision)continue
  const row=tx.prepare('SELECT instructions,body_sha256,scope_label,approved_at FROM skill_bundles WHERE skill_id=? AND version=?').get(id,b.version!)!
  if(scope!==undefined&&row.scope_label!=='global'&&row.scope_label!==scope)continue
  if(!row.approved_at)throw Error('approved_skill_required')
  assertSkillBody(row.instructions);if(sha(row.instructions)!==row.body_sha256)throw Error('worker_skill_source_changed')
  assertSignedSkillCurrentIn(tx,id,Number(b.version))
  const sizeBytes=Buffer.byteLength(row.instructions);bytes+=sizeBytes
  if(bytes>64*1024||result.length>=16)throw Error('skill_context_budget_exceeded')
  seen.add(id);result.push({skillId:id,version:Number(b.version),revision:Number(b.skill_revision),bodySha256:String(row.body_sha256),sizeBytes,
   summary:row.instructions.slice(0,96),read:'assistant_worker_skill'})
 }
 return result.sort((a,b)=>a.skillId.localeCompare(b.skillId))
}
export function assertWorkerSkillIn(tx:Tx,source:string,ref:WorkerSkillRef):string{
 const enabled=bindings(tx,source).some(b=>b.skill_id===ref.skillId&&(
  b.review_state==='active'&&b.skill_revision===b.current_revision||b.review_state==='revoked'&&b.stale_reason==='superseded'&&Number(b.skill_revision)+1===b.current_revision))
 if(!enabled)throw Error('worker_skill_withdrawn')
 const row=tx.prepare('SELECT * FROM skill_bundles WHERE skill_id=? AND version=?').get(ref.skillId,ref.version)
 const exact=row?.review_state==='active'&&row.revision===ref.revision,
  superseded=row?.review_state==='revoked'&&row.stale_reason==='superseded'&&row.revision===ref.revision+1
 if(!row||!row.approved_at||!exact&&!superseded)throw Error('worker_skill_withdrawn')
 assertSkillBody(row.instructions)
 if(row.body_sha256!==ref.bodySha256||sha(row.instructions)!==ref.bodySha256||Buffer.byteLength(row.instructions)!==ref.sizeBytes)throw Error('worker_skill_source_changed')
 assertSignedSkillCurrentIn(tx,ref.skillId,ref.version)
 return row.instructions
}
export function workerSkillsIn(tx:Tx,run:RunRef,source:string):WorkerSkillRef[]{
 const task=assertTaskAssistantIn(tx,source,run.taskId)
 const first=tx.prepare(`SELECT refs_json,state,reason FROM rsi_context_selections WHERE session_id=? AND task_id=?
  AND json_extract(refs_json,'$.workerRunId')=? AND json_type(refs_json,'$.skills')='array' ORDER BY rowid LIMIT 1`)
  .get(run.executionSessionId,run.taskId,run.runId)
 if(!first)return enabledSkillsIn(tx,source,String(task.scope_label))
 if(first.reason==='worker_skill_withdrawn')throw Error('worker_skill_withdrawn')
 const refs=(JSON.parse(String(first.refs_json)) as {skills:WorkerSkillRef[]}).skills
 for(const ref of refs)assertWorkerSkillIn(tx,source,ref)
 return refs
}
export function readWorkerSkillIn(tx:Tx,run:RunRef,source:string,refs:WorkerSkillRef[],q:{skillId:string;offset?:number;limit?:number}){
 const offset=q.offset??0,limit=q.limit??8192
 if(!q||Object.keys(q).some(k=>!['skillId','offset','limit'].includes(k))||!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>8192)throw Error('invalid_worker_skill_chunk')
 assertTaskAssistantIn(tx,source,run.taskId)
 const ref=refs.find(r=>r.skillId===q.skillId);if(!ref)throw Error('worker_skill_scope_denied')
 const body=Buffer.from(assertWorkerSkillIn(tx,source,ref),'utf8')
 if(offset>body.length||offset<body.length&&(body[offset]!&0xc0)===0x80)throw Error('invalid_worker_skill_offset')
 let end=Math.min(body.length,offset+limit);while(end<body.length&&(body[end]!&0xc0)===0x80)end--
 if(end===offset&&offset<body.length)throw Error('worker_skill_limit_too_small')
 return {skillId:ref.skillId,version:ref.version,revision:ref.revision,sha256:ref.bodySha256,totalBytes:body.length,offset,nextOffset:end,
  text:body.subarray(offset,end).toString('utf8'),complete:end===body.length,runId:run.runId}
}
/** A daemon can install this synchronous guard without mounting RSI, Agents
 * or model services. Only the Store's immutable proposal origin selects refs. */
export function registerSkillActionGuard(store:Pick<OpsStore,'actionAuthority'>):()=>void{
 const authority=store.actionAuthority
 if(!authority)return ()=>{}
 return authority.registerContextValidator('rsi.skills.v1',(tx,frozen,origin)=>{
  const first=tx.prepare(`SELECT refs_json,reason FROM rsi_context_selections WHERE session_id=? AND task_id=?
   AND json_extract(refs_json,'$.workerRunId')=? AND json_type(refs_json,'$.skills')='array' ORDER BY rowid LIMIT 1`)
   .get(origin.executionSessionId,frozen.taskId,origin.runId)
  if(!first||first.reason==='worker_skill_withdrawn')throw Error('worker_skill_withdrawn')
  const refs=JSON.parse(String(first.refs_json)) as {skills:WorkerSkillRef[];requiredValidators?:string[]}
  if(!refs.skills.length||!refs.requiredValidators?.includes('rsi.skills.v1'))throw Error('worker_skill_source_changed')
  assertTaskAssistantIn(tx,frozen.sourceSessionId,frozen.taskId)
  for(const ref of refs.skills)assertWorkerSkillIn(tx,frozen.sourceSessionId,ref)
 })
}
