import {currentAssistantIn,assertAssistantDisplayIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {ReasoningEffortId} from '@deepseek-ai/dsh-llm'
import type {ModelSelection} from '@deepseek-ai/dsh-agent'
export const modes=['staged_routing','single_model','deterministic_only'] as const
export type PolicyMode=(typeof modes)[number]
export interface PolicyView {mode:PolicyMode;router:string|null;worker:string|null;eval:string|null}
export interface PolicyState {active:PolicyView;effectiveNext:PolicyView;revision:number}
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
const detailedPolicy='下回合详细模型策略'
const activeId='cluskit-assistant-policy',nextId='cluskit-assistant-pending'
const missing:PolicyView={mode:'staged_routing',router:null,worker:null,eval:null}
function view(row:ReturnType<ReturnType<Tx['prepare']>['get']>):PolicyView{
 if(!row)return {...missing}
 if(!modes.includes(row.mode as PolicyMode))throw Error('invalid_assistant_policy')
 const ref=(s:unknown)=>typeof s==='string'?s:null
 return {mode:row.mode as PolicyMode,router:ref(row.router_model_ref),worker:ref(row.worker_model_ref),eval:ref(row.eval_model_ref)}
}
const current=(tx:Tx)=>{
 const rows=tx.prepare('SELECT * FROM model_routing_policies WHERE is_active_assistant=1 ORDER BY policy_id LIMIT 2').all()
 if(rows.length>1)throw Error('ambiguous_assistant_policy')
 return rows[0]
}
const staged=(tx:Tx)=>tx.prepare('SELECT * FROM model_routing_policies WHERE policy_id=? AND is_active_assistant=0').get(nextId)
/** Legacy export name: this is the current presentation Session, never the logical id. */
export const assistantId=(tx:Tx)=>currentAssistantIn(tx)?.displaySessionId??null
export function assertAssistant(tx:Tx,id:string){assertAssistantDisplayIn(tx,id)}
export function assertNotQuarantined(tx:Tx){if(tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)throw Error('recovery_quarantine')}
export function policyState(tx:Tx):PolicyState{
 const active=current(tx),pending=staged(tx)
 return {active:view(active),effectiveNext:view(pending??active),revision:Number(pending?.revision??active?.revision??0)}
}
export function unconfiguredRouterRevision(tx:Tx){
 const {effectiveNext:p,revision}=policyState(tx)
 return p.mode==='deterministic_only'||!(p.mode==='single_model'?p.worker:p.router)?revision:undefined
}
export function seedPolicy(tx:Tx,model:ModelSelection|undefined,now:number){
 if(current(tx))return
 const route=model?encodeRoute(model):null
 tx.prepare('INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at) VALUES(?,?,?,?,?,?,1,1,?)')
 .run(activeId,'运维助手','staged_routing',route,route,null,now)
 recordPolicyRevisionIn(tx,1,{mode:'staged_routing',router:route,worker:route,eval:null},'初始化默认策略',now)
}
export function recordPolicyRevisionIn(tx:Tx,revision:number,p:PolicyView,note:string,now:number){
 tx.prepare(`INSERT OR IGNORE INTO model_routing_policy_revisions(revision,mode,router_model_ref,worker_model_ref,eval_model_ref,note,created_at)
  VALUES(?,?,?,?,?,?,?)`).run(revision,p.mode,p.router,p.worker,p.eval,note,now)
}
export interface PolicyRevisionRow {revision:number;profile:PolicyView;note:string;createdAt:number}
export function listPolicyHistoryIn(tx:Tx,limit=20):PolicyRevisionRow[]{
 const n=Math.max(1,Math.min(50,limit))
 return tx.prepare('SELECT revision,mode,router_model_ref,worker_model_ref,eval_model_ref,note,created_at FROM model_routing_policy_revisions ORDER BY revision DESC LIMIT ?').all(n).map(r=>({
  revision:Number(r.revision),profile:view(r),note:String(r.note??''),createdAt:Number(r.created_at??0),
 }))
}
export function getPolicyRevisionIn(tx:Tx,rev:number):PolicyRevisionRow|null{
 const r=tx.prepare('SELECT revision,mode,router_model_ref,worker_model_ref,eval_model_ref,note,created_at FROM model_routing_policy_revisions WHERE revision=?').get(rev)
 return r?{revision:Number(r.revision),profile:view(r),note:String(r.note??''),createdAt:Number(r.created_at??0)}:null
}
export function stagePolicy(tx:Tx,session:string,mode:PolicyMode,expectedRevision:number,now:number):PolicyState{
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(!modes.includes(mode)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw Error('invalid_assistant_policy')
 const p=policyState(tx)
 if(p.revision!==expectedRevision)throw Error('model_policy_revision_conflict')
 if(p.effectiveNext.mode===mode)return p
 const {router,worker,eval:ev}=p.effectiveNext
 const nextRevision=Math.max(1,p.revision)+1
 tx.prepare(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at)
 VALUES(?,?,?,?,?,?,0,?,?) ON CONFLICT(policy_id) DO UPDATE SET mode=excluded.mode,router_model_ref=excluded.router_model_ref,
 worker_model_ref=excluded.worker_model_ref,eval_model_ref=excluded.eval_model_ref,revision=excluded.revision,updated_at=excluded.updated_at WHERE is_active_assistant=0`)
 .run(nextId,'下回合模型策略',mode,router,worker,ev,nextRevision,now)
 recordPolicyRevisionIn(tx,nextRevision,{mode,router,worker,eval:ev},'快捷切换策略模式',now)
 return policyState(tx)
}
/** Full settings save stages one atomically fenced profile. It never rewrites an active turn. */
export function stageDetailedPolicy(tx:Tx,requested:PolicyView,expectedRevision:number,now:number,note='设置保存模型策略'):PolicyState{
 assertNotQuarantined(tx)
 const p=policyState(tx)
 if(p.revision!==expectedRevision)throw Error('model_policy_revision_conflict')
 if(!modes.includes(requested.mode))throw Error('invalid_assistant_policy')
 const {mode,router,worker,eval:ev}=requested
 for(const ref of [router,worker,ev])decodeRoute(ref)
 const pending=staged(tx)
 const evalRow=tx.prepare('SELECT provider,model,reasoning_effort FROM rsi_eval_policy WHERE singleton=1').get()
 const selection=decodeRoute(ev)
 const evalChanged=(evalRow?.provider??null)!==(selection?.provider??null)||
  (evalRow?.model??null)!==(selection?.model??null)||(evalRow?.reasoning_effort??null)!==(selection?.reasoningEffort??null)
 if(p.effectiveNext.mode===mode&&p.effectiveNext.router===router&&p.effectiveNext.worker===worker&&p.effectiveNext.eval===ev&&
    (!evalChanged||pending?.display_name===detailedPolicy))return p
 const nextRevision=Math.max(1,p.revision)+1
 tx.prepare(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at)
 VALUES(?,?,?,?,?,?,0,?,?) ON CONFLICT(policy_id) DO UPDATE SET display_name=excluded.display_name,mode=excluded.mode,router_model_ref=excluded.router_model_ref,
 worker_model_ref=excluded.worker_model_ref,eval_model_ref=excluded.eval_model_ref,revision=excluded.revision,updated_at=excluded.updated_at WHERE is_active_assistant=0`)
 .run(nextId,detailedPolicy,mode,router,worker,ev,nextRevision,now)
 recordPolicyRevisionIn(tx,nextRevision,{mode,router,worker,eval:ev},note,now)
 return policyState(tx)
}
export function beginPolicyTurn(tx:Tx,session:string,turn:number,defaultRoute:ModelSelection|undefined,now:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 seedPolicy(tx,defaultRoute,now)
 promotePendingIn(tx,now)
 const p=policyState(tx),bound=tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(session,turn)
 const model=p.active.mode==='deterministic_only'||p.active.mode==='staged_routing'&&(!p.active.router||!p.active.worker)?null:p.active.mode==='single_model'||bound?p.active.worker:p.active.router
 return {profile:p.active,revision:p.revision,route:decodeRoute(model)}
}
/** A private Router claim does not emit inbox/claimed on the display Agent.
 * Activate precisely its pinned revision in the batch admission transaction. */
export function beginRouterPolicyIn(tx:Tx,session:string,revision:number,now:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(policyState(tx).revision!==revision)throw Error('model_policy_revision_conflict')
 if(!current(tx))seedPolicy(tx,undefined,now)
 promotePendingIn(tx,now)
}
function promotePendingIn(tx:Tx,now:number){
 const active=current(tx)!,pending=staged(tx)
 if(pending){
  if(Number(pending.revision)<=Number(active.revision))throw Error('model_policy_revision_conflict')
  tx.prepare('UPDATE model_routing_policies SET mode=?,router_model_ref=?,worker_model_ref=?,eval_model_ref=?,revision=?,updated_at=? WHERE policy_id=? AND is_active_assistant=1')
   .run(pending.mode!,pending.router_model_ref!,pending.worker_model_ref!,pending.eval_model_ref!,pending.revision!,now,active.policy_id!)
  if(pending.display_name===detailedPolicy){
   const selected=decodeRoute(typeof pending.eval_model_ref==='string'?pending.eval_model_ref:null)
   const values=[selected?.provider??null,selected?.model??null,selected?.reasoningEffort??null]
   tx.prepare(`UPDATE rsi_eval_policy SET provider=?, model=?,reasoning_effort=?,revision=revision+1
    WHERE singleton=1 AND (provider IS NOT ? OR model IS NOT ? OR reasoning_effort IS NOT ?)`).run(...values,...values)
  }
  tx.prepare('DELETE FROM model_routing_policies WHERE policy_id=? AND is_active_assistant=0').run(nextId)
 }
}
export function encodeRoute(selection:ModelSelection):string{
 const {provider,model,reasoningEffort}=selection
 return reasoningEffort===undefined?provider+'/'+model:JSON.stringify([provider,model,reasoningEffort])
}
export function decodeRoute(ref:string|null):ModelSelection|null{
 if(ref===null)return null
 let provider:unknown,model:unknown,effort:unknown
 if(ref.startsWith('[')){
  let v:unknown
  try{v=JSON.parse(ref)}catch{throw Error('invalid_assistant_policy_route')}
  if(!Array.isArray(v)||v.length!==3)throw Error('invalid_assistant_policy_route')
  ;[provider,model,effort]=v
  if(typeof effort!=='string'||!/^[^\x00-\x20\x7f]{1,100}$/u.test(effort))throw Error('invalid_assistant_policy_route')
 }else{
  const at=ref.indexOf('/')
  provider=ref.slice(0,at);model=ref.slice(at+1)
  if(at<=0)throw Error('invalid_assistant_policy_route')
 }
 if(ref.length>900||typeof provider!=='string'||typeof model!=='string'||!provider||!model||/[\x00-\x20\x7f]/u.test(provider+'/'+model)||provider.includes('/'))
  throw Error('invalid_assistant_policy_route')
 return {provider,model,...typeof effort==='string'?{reasoningEffort:ReasoningEffortId(effort)}:{}}
}
