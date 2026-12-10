import type {OpsStore} from '@cluskit/plugin-ops-store'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Db=Parameters<Parameters<Store['readTx']>[0]>[0]
export const pollDelay=5000
export function enqueueLookup(d:Db,id:string,due:number){
 d.prepare("INSERT INTO ops_outbox(id,kind,payload_json,due_at) VALUES(?,'wait_recheck',?,?) ON CONFLICT(id) DO NOTHING").run('bench-lookup:'+id,JSON.stringify({operationId:id}),due)
}
// A deadline escalates the local wait, never decides that the remote process exited.
export function scheduleNext(d:Db,id:string,now:number,unknown:boolean,overdue:boolean){
 const row=d.prepare('SELECT attempts FROM ops_outbox WHERE id=?').get('bench-lookup:'+id)
 const attempts=Number(row?.attempts??0)+1
 const next=now+(unknown?Math.min(300000,pollDelay*2**Math.min(6,attempts-1)):pollDelay)
 d.prepare("UPDATE ops_outbox SET kind=?,attempts=?,due_at=?,next_retry_at=? WHERE id=? AND settled_at IS NULL")
  .run(overdue?'wait_timeout_reconcile':'wait_recheck',unknown?attempts:0,next,next,'bench-lookup:'+id)
}
export function settleLookup(d:Db,id:string,now:number){
 d.prepare('UPDATE ops_outbox SET settled_at=?,next_retry_at=NULL WHERE id=? AND settled_at IS NULL').run(now,'bench-lookup:'+id)
}
export class OperationOutbox{
 #timer:ReturnType<typeof setInterval>|undefined
 #active:Promise<void>|undefined
 #closed=false
 constructor(readonly store:Store,readonly reconcile:(taskId:string,id:string)=>Promise<unknown>,readonly now=Date.now,readonly ownerRequests?:(()=>Promise<void>)|undefined){}
 /** Reconstruct read-only work from the durable operation, never from a serialized network command. */
 recover(){
  this.store.writeTx(d=>{
   if(d.prepare('SELECT recovery_quarantine FROM runtime_state').get()?.recovery_quarantine)return
   const rows=d.prepare(`SELECT o.operation_id FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id)
    WHERE o.kind='benchmark_run' AND o.generation=(SELECT recovery_generation FROM runtime_state WHERE singleton=1)
    AND o.effect_state IN ('prepared','dispatched','unknown')`).all()
   for(const r of rows)enqueueLookup(d,String(r.operation_id),this.now())
  })
 }
 tick():Promise<void>{
  if(this.#closed)return Promise.resolve()
  if(this.#active)return this.#active
  // Defer execution until the single-flight handle is installed.
  this.#active=Promise.resolve().then(async()=>{
   if(this.#closed)return
   await this.ownerRequests?.()
   if(this.#closed)return
   const due=this.store.readTx(d=>d.prepare(`SELECT o.operation_id,o.task_id FROM ops_operations o JOIN ops_operation_bindings b USING(operation_id)
    JOIN ops_outbox x ON x.id='bench-lookup:'||o.operation_id JOIN runtime_state r ON r.singleton=1
    WHERE o.kind='benchmark_run' AND o.generation=r.recovery_generation AND r.recovery_quarantine=0
    AND o.effect_state IN ('prepared','dispatched','unknown') AND x.settled_at IS NULL AND x.due_at<=?
    ORDER BY x.due_at,o.operation_id LIMIT 32`).all(this.now()))
   // Bounded on purpose: one slow provider never opens an unbounded number of sessions.
   let cursor=0;const errors:unknown[]=[]
   const consume=async()=>{while(!this.#closed&&cursor<due.length){
    const r=due[cursor++]!
    try{await this.reconcile(String(r.task_id),String(r.operation_id))}catch(error){errors.push(error)}
   }}
   await Promise.all(Array.from({length:Math.min(4,due.length)},consume))
   if(errors.length)throw new AggregateError(errors,'benchmark_lookup_round_failed')
  }).finally(()=>{this.#active=undefined})
  return this.#active
 }
 start(onError:(e:unknown)=>void){
  if(this.#timer||this.#closed)return
  this.recover();const tick=()=>{void this.tick().catch(onError)}
  this.#timer=setInterval(tick,1000);this.#timer.unref();tick()
 }
 async close(){this.#closed=true;clearInterval(this.#timer);this.#timer=undefined;await this.#active}
}
