import {createHash,randomUUID} from 'node:crypto'
import type {OpsDatabase,Sql,Row} from './db.ts'
type Store=Pick<OpsDatabase,'readTx'|'writeTx'>
export interface AssistantBinding {assistantId:string;displaySessionId:string;revision:number}
export interface AssistantRebind {sessionId:string;targetSessionId:string;expectedRevision:number;requestKey:string;cutoff:number}
const key=(v:unknown)=>{if(typeof v!=='string'||!v.length||v.length>256||/[\x00-\x1f\x7f]/u.test(v))throw Error('invalid_assistant_identity');return v}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const view=(r:Row):AssistantBinding=>({assistantId:String(r.assistant_id),displaySessionId:String(r.display_session_id),revision:Number(r.revision)})
export function currentAssistantIn(d:Sql):AssistantBinding|undefined {const r=d.prepare('SELECT b.* FROM assistant_display_bindings b JOIN mcp_session_authority a ON a.assistant_session_id=b.display_session_id WHERE a.singleton=1').get();return r?view(r):undefined}
export function assistantIdForSessionIn(d:Sql,sid:string):string|undefined {const r=d.prepare('SELECT assistant_id FROM assistant_session_members WHERE session_id=?').get(sid);return r?String(r.assistant_id):undefined}
export const logicalAssistantOfIn=assistantIdForSessionIn
export function sameAssistantIn(d:Sql,a:string,b:string){const id=assistantIdForSessionIn(d,a);return id!==undefined&&id===assistantIdForSessionIn(d,b)}
export const sameAssistantMemberIn=sameAssistantIn
export function assertAssistantDisplayIn(d:Sql,sid:string){key(sid);const current=currentAssistantIn(d);if(!current||current.displaySessionId!==sid)throw Error('assistant_scope_denied');return current}
export function assertLogicalSourceIn(d:Sql,sid:string){key(sid);const current=currentAssistantIn(d);if(!current||assistantIdForSessionIn(d,sid)!==current.assistantId)throw Error('assistant_scope_denied');return current}
export function sourceSessionsIn(d:Sql,displaySid:string){const current=assertAssistantDisplayIn(d,displaySid);return d.prepare('SELECT session_id FROM assistant_session_members WHERE assistant_id=? ORDER BY session_id').all(current.assistantId).map(r=>String(r.session_id))}
export function displaySessionIn(d:Sql,sourceSid:string){return assertLogicalSourceIn(d,sourceSid).displaySessionId}
export function assistantObjectScopeSql(kind:'task'|'material'|'input'|'source'|'projection'|'router',idColumn:string){if(!/^[a-z_][a-z0-9_.]*$/u.test(idColumn))throw Error('invalid_assistant_scope_column');return idColumn+' IN (SELECT '+kind+'_id FROM assistant_'+kind+'_owners WHERE assistant_id=(SELECT assistant_id FROM assistant_session_members WHERE session_id=?))'}
export function assertTaskAssistantIn(d:Sql,sid:string,taskId:string){assertLogicalSourceIn(d,sid);const row=d.prepare('SELECT * FROM tasks WHERE id=? AND '+assistantObjectScopeSql('task','id')).get(taskId,sid);if(!row)throw Error('assistant_task_scope_denied');return row}
export function assertMaterialAssistantIn(d:Sql,sid:string,materialId:string){assertLogicalSourceIn(d,sid);const row=d.prepare('SELECT * FROM materials WHERE material_id=? AND '+assistantObjectScopeSql('material','material_id')).get(materialId,sid);if(!row)throw Error('material_scope_denied');return row}
export function stampAssistantObjectIn(d:Sql,kind:'task'|'material'|'input'|'source'|'projection'|'router',id:string,assistantId:string){
 const current=currentAssistantIn(d);if(!current||current.assistantId!==assistantId)throw Error('assistant_scope_denied')
 const old=d.prepare('SELECT assistant_id FROM assistant_'+kind+'_owners WHERE '+kind+'_id=?').get(id)
 if(old){if(old.assistant_id!==assistantId)throw Error('assistant_target_scope_denied');return}
 d.prepare('INSERT INTO assistant_'+kind+'_owners VALUES(?,?)').run(id,assistantId)
}
export function bindMaterialAssistantIn(d:Sql,q:{materialId:string;taskId:string}){const task=d.prepare('SELECT t.*,o.assistant_id FROM tasks t JOIN assistant_task_owners o ON o.task_id=t.id WHERE t.id=?').get(q.taskId),material=d.prepare('SELECT * FROM materials WHERE material_id=?').get(q.materialId);if(!task||!material||material.session_id!==task.session_id)throw Error('material_scope_denied');assertLogicalSourceIn(d,String(task.session_id));stampAssistantObjectIn(d,'material',q.materialId,String(task.assistant_id))}
export function bindAssistantIdentityIn(d:Sql,sid:string,now=Date.now()):AssistantBinding {
 key(sid);const current=currentAssistantIn(d);if(current){if(current.displaySessionId!==sid)throw Error('assistant_rebind_required');return current}
 const prior=d.prepare('SELECT * FROM assistant_display_bindings LIMIT 1').get();if(prior)throw Error('assistant_identity_inconsistent')
 const id='assistant-'+randomUUID();d.prepare('INSERT INTO logical_assistants VALUES(?,?)').run(id,now);d.prepare('INSERT INTO assistant_display_bindings VALUES(?,?,1,?)').run(id,sid,now);d.prepare('INSERT INTO assistant_session_members VALUES(?,?,?)').run(sid,id,now);d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sid);return {assistantId:id,displaySessionId:sid,revision:1}
}
export function rebindAssistantIdentityIn(d:Sql,q:AssistantRebind,now=Date.now()):AssistantBinding&{duplicate:boolean}{
 key(q.sessionId);key(q.targetSessionId);key(q.requestKey);if(!Number.isSafeInteger(q.expectedRevision)||q.expectedRevision<1||!Number.isSafeInteger(q.cutoff)||q.cutoff<0||q.sessionId===q.targetSessionId)throw Error('invalid_assistant_identity')
 const digest=hash(JSON.stringify({sessionId:q.sessionId,targetSessionId:q.targetSessionId,expectedRevision:q.expectedRevision,cutoff:q.cutoff})),old=d.prepare('SELECT * FROM assistant_binding_receipts WHERE request_key=?').get(q.requestKey)
 if(old){if(old.params_digest!==digest)throw Error('request_key_conflict');return {...(JSON.parse(String(old.receipt_json)) as {binding:AssistantBinding}).binding,duplicate:true}}
 const current=assertAssistantDisplayIn(d,q.sessionId),state=d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
 if(state.recovery_quarantine!==0)throw Error('recovery_quarantine');if(current.revision!==q.expectedRevision)throw Error('assistant_binding_conflict')
 const target=assistantIdForSessionIn(d,q.targetSessionId);if(target!==undefined||d.prepare('SELECT 1 FROM mcp_retired_assistants WHERE session_id=?').get(q.targetSessionId))throw Error('assistant_target_scope_denied')
 if(!target)d.prepare('INSERT INTO assistant_session_members VALUES(?,?,?)').run(q.targetSessionId,current.assistantId,now)
 d.prepare('UPDATE assistant_display_bindings SET display_session_id=?,revision=revision+1,updated_at=? WHERE assistant_id=?').run(q.targetSessionId,now,current.assistantId)
 d.prepare('INSERT INTO mcp_retired_assistants VALUES(?,?,?,?)').run(q.sessionId,q.cutoff,q.targetSessionId,now)
 d.prepare('UPDATE mcp_session_authority SET assistant_session_id=? WHERE singleton=1').run(q.targetSessionId)
 const result={assistantId:current.assistantId,displaySessionId:q.targetSessionId,revision:current.revision+1};d.prepare('INSERT INTO assistant_binding_receipts VALUES(?,?,?,?,?)').run(q.requestKey,current.assistantId,digest,JSON.stringify({binding:result,request:{sessionId:q.sessionId,targetSessionId:q.targetSessionId,expectedRevision:q.expectedRevision,cutoff:q.cutoff}}),now)
 return {...result,duplicate:false}
}
export function assistantRebindReceiptIn(d:Sql,q:{sessionId:string;expectedRevision:number;requestKey:string;targetSessionId?:string;cutoff?:number}){key(q.sessionId);key(q.requestKey);const row=d.prepare('SELECT receipt_json FROM assistant_binding_receipts WHERE request_key=?').get(q.requestKey);if(!row)return;const receipt=JSON.parse(String(row.receipt_json)) as {binding:AssistantBinding;request:Omit<AssistantRebind,'requestKey'>};if(receipt.request.sessionId!==q.sessionId||receipt.request.expectedRevision!==q.expectedRevision||q.targetSessionId!==undefined&&receipt.request.targetSessionId!==q.targetSessionId||q.cutoff!==undefined&&receipt.request.cutoff!==q.cutoff)throw Error('request_key_conflict');return {binding:receipt.binding,previousSessionId:receipt.request.sessionId,targetSessionId:receipt.request.targetSessionId,cutoff:receipt.request.cutoff,duplicate:true as const}}
export class AssistantIdentity {private readonly db:Store;private readonly now:()=>number;constructor(db:Store,now=Date.now){this.db=db;this.now=now}current(){return this.db.readTx(currentAssistantIn)}rebindReceipt(q:{sessionId:string;expectedRevision:number;requestKey:string}){return this.db.readTx(d=>assistantRebindReceiptIn(d,q))}bind(sid:string){return this.db.writeTx(d=>bindAssistantIdentityIn(d,sid,this.now()))}rebind(q:AssistantRebind){return this.db.writeTx(d=>rebindAssistantIdentityIn(d,q,this.now()))}}
