import type {OpsStore} from '@clusclaw/plugin-ops-store'
import type {ModelSelection} from '@deepseek-ai/dsh-agent'
export const modes=['staged_routing','single_model','deterministic_only'] as const
export type PolicyMode=(typeof modes)[number]
export interface PolicyView {mode:PolicyMode;router:string|null;worker:string|null;eval:string|null}
export interface PolicyState {active:PolicyView;effectiveNext:PolicyView;revision:number}
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
const activeId='clusclaw-assistant-policy',nextId='clusclaw-assistant-pending'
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
export const assistantId=(tx:Tx)=>{const sid=tx.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id;return typeof sid==='string'?sid:null}
export function assertAssistant(tx:Tx,id:string){if(assistantId(tx)!==id)throw Error('assistant_scope_denied')}
export function assertNotQuarantined(tx:Tx){if(tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)throw Error('recovery_quarantine')}
export function policyState(tx:Tx):PolicyState{
 const active=current(tx),pending=staged(tx)
 return {active:view(active),effectiveNext:view(pending??active),revision:Number(pending?.revision??active?.revision??0)}
}
export function seedPolicy(tx:Tx,model:ModelSelection|undefined,now:number){
 if(current(tx))return
 const route=model?model.provider+'/'+model.model:null
 tx.prepare('INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at) VALUES(?,?,?,?,?,?,1,1,?)')
 .run(activeId,'个人运维助手','staged_routing',route,route,null,now)
}
export function stagePolicy(tx:Tx,session:string,mode:PolicyMode,expectedRevision:number,now:number):PolicyState{
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(!modes.includes(mode)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw Error('invalid_assistant_policy')
 const p=policyState(tx)
 if(p.revision!==expectedRevision)throw Error('model_policy_revision_conflict')
 if(p.effectiveNext.mode===mode)return p
 const {router,worker,eval:ev}=p.effectiveNext
 tx.prepare(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at)
 VALUES(?,?,?,?,?,?,0,?,?) ON CONFLICT(policy_id) DO UPDATE SET mode=excluded.mode,router_model_ref=excluded.router_model_ref,
 worker_model_ref=excluded.worker_model_ref,eval_model_ref=excluded.eval_model_ref,revision=excluded.revision,updated_at=excluded.updated_at WHERE is_active_assistant=0`)
 .run(nextId,'下回合模型策略',mode,router,worker,ev,Math.max(1,p.revision)+1,now)
 return policyState(tx)
}
export function beginPolicyTurn(tx:Tx,session:string,turn:number,defaultRoute:ModelSelection|undefined,now:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 seedPolicy(tx,defaultRoute,now)
 const active=current(tx)!,pending=staged(tx)
 if(pending){
  if(Number(pending.revision)<=Number(active.revision))throw Error('model_policy_revision_conflict')
  tx.prepare('UPDATE model_routing_policies SET mode=?,router_model_ref=?,worker_model_ref=?,eval_model_ref=?,revision=?,updated_at=? WHERE policy_id=? AND is_active_assistant=1')
   .run(pending.mode!,pending.router_model_ref!,pending.worker_model_ref!,pending.eval_model_ref!,pending.revision!,now,active.policy_id!)
  tx.prepare('DELETE FROM model_routing_policies WHERE policy_id=? AND is_active_assistant=0').run(nextId)
 }
 const p=policyState(tx),bound=tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(session,turn)
 const model=p.active.mode==='deterministic_only'?null:p.active.mode==='single_model'||bound?p.active.worker:p.active.router
 return {profile:p.active,revision:p.revision,route:decodeRoute(model)}
}
export function decodeRoute(ref:string|null):ModelSelection|null{
 if(!ref)return null
 const at=ref.indexOf('/'),provider=ref.slice(0,at),model=ref.slice(at+1)
 if(at<=0||!model||ref.length>512||/[\x00-\x20\x7f]/.test(ref))throw Error('invalid_assistant_policy_route')
 return {provider,model}
}
