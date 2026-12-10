// Human confirmation remains a durable request for a lookup. No dispatch arguments or provider override are accepted.
import type {OpsStore} from '@cluskit/plugin-ops-store'
type Store=Pick<OpsStore,'writeTx'|'readTx'>
export function queueOwnerLookup(store:Store,operationId:string,generation:number,restored:boolean,now=Date.now()){
 return store.writeTx(d=>{
  const state=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
  if(state.recovery_generation!==generation||restored&&state.recovery_quarantine!==0)throw Error('stale_recovery_generation')
  const id='bench-owner-lookup:'+JSON.stringify([operationId,generation,restored])
  d.prepare(`INSERT INTO ops_outbox(id,kind,payload_json,due_at) VALUES(?,'wait_recheck',?,?)
   ON CONFLICT(id) DO UPDATE SET settled_at=NULL,due_at=excluded.due_at`).run(id,JSON.stringify({operationId,generation,restored}),now)
 })
}
export async function runOwnerLookups(store:Store,lookup:(op:string,restoredGeneration?:number)=>Promise<unknown>,now=Date.now()){
 const requests=store.readTx(d=>d.prepare("SELECT id,payload_json FROM ops_outbox WHERE id GLOB 'bench-owner-lookup:*' AND settled_at IS NULL AND due_at<=? ORDER BY due_at LIMIT 8").all(now))
 for(const r of requests){
  const {operationId,generation,restored}=JSON.parse(String(r.payload_json)) as {operationId:string;generation:number;restored:boolean}
  const state=store.readTx(d=>d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!)
  // Offline restore invalidates prior authorization; it never grants a new-generation settlement.
  if(state.recovery_generation===generation&&(!restored||state.recovery_quarantine===0)){
   try{await lookup(operationId,restored?generation:undefined)}catch{
    store.writeTx(d=>d.prepare("UPDATE ops_outbox SET due_at=?,attempts=attempts+1 WHERE id=? AND settled_at IS NULL").run(now+30000,r.id!))
    continue
   }
  }
  store.writeTx(d=>d.prepare('UPDATE ops_outbox SET settled_at=? WHERE id=? AND settled_at IS NULL').run(now,r.id!))
 }
}
