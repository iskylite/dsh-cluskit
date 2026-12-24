import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {privateAccess} from './private-access.ts'
import type {OpsDatabase} from './db.ts'
import {assertRuntimeOwner,type RuntimeOwner} from './runtime-owner.ts'

export interface RuntimeHealth {
 webCognitionReady?:boolean;
 version:1;role:'embedded'|'daemon';pid:number;ownerEpoch:string;generation:number;quarantined:boolean;
 sampledAt:number;lifecycle:'running'|'stopped';lastProgressAt:number|null;
 queues:{routing:{count:number;oldestAt:number|null};workers:{count:number;oldestAt:number|null};projections:{count:number;oldestAt:number|null};effects:{count:number;oldestAt:number|null}};
 responsibility:{openOperations:number;activeHolds:number};budget:{reserved:number;unknown:number;reservedTokens:number};
 repeatedCalls:{digest:string;count:number}[];
}
/** No task text, tool arguments, result bodies, credentials or remote commands
 * leave the business store through this diagnostic projection. */
export function runtimeHealth(db:Pick<OpsDatabase,'readTx'>,owner:RuntimeOwner,now=Date.now()):RuntimeHealth {
 assertRuntimeOwner(owner)
 return db.readTx<RuntimeHealth>(d=>{
  const queue=(table:string,condition:string,column:string)=>{
   const row=d.prepare(`SELECT count(*) n,min(${column}) oldest FROM ${table} WHERE ${condition}`).get()!
   return {count:Number(row.n),oldestAt:typeof row.oldest==='number'?row.oldest:null}
  }
  const state=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
  const charges=d.prepare(`SELECT state,sum(reserved_tokens) tokens,count(*) n FROM
   (SELECT state,reserved_tokens FROM run_model_charges UNION ALL SELECT state,reserved_tokens FROM router_model_charges)
   WHERE state IN ('reserved','unknown') GROUP BY state`).all()
  const progress=d.prepare(`SELECT max(at) at FROM (
   SELECT max(applied_at) at FROM run_results UNION ALL SELECT max(created_at) at FROM ops_operations
   UNION ALL SELECT max(received_at) at FROM ops_effect_receipts WHERE remote_exit_verified=1
   UNION ALL SELECT max(created_at) at FROM action_reservation_releases)`).get()?.at
  const repeats=d.prepare(`SELECT tool_name,args_redacted_json,preview_text,count(*) n FROM
   (SELECT tool_name,args_redacted_json,preview_text,created_at FROM mcp_connection_calls ORDER BY rowid DESC LIMIT 64)
   WHERE created_at>=? GROUP BY tool_name,args_redacted_json,preview_text HAVING count(*)>=3 ORDER BY n DESC LIMIT 8`).all(now-300000)
  return {version:1,role:owner.role,pid:process.pid,ownerEpoch:owner.epoch,generation:Number(state.recovery_generation),quarantined:state.recovery_quarantine!==0,
   sampledAt:now,lifecycle:'running',lastProgressAt:typeof progress==='number'?progress:null,
   queues:{routing:queue('assistant_inputs',"state='pending_route' AND NOT EXISTS(SELECT 1 FROM router_deferred_inputs f WHERE f.input_id=assistant_inputs.input_id AND f.released_at IS NULL)",'created_at'),workers:queue('task_runs',"state='queued'",'created_at'),
    projections:queue('assistant_projection_outbox','projected_at IS NULL','created_at'),effects:queue('ops_outbox','settled_at IS NULL','due_at')},
   responsibility:{openOperations:Number(d.prepare("SELECT count(*) n FROM ops_operations WHERE effect_state NOT IN ('completed','failed','cancelled')").get()!.n),
    activeHolds:Number(d.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)},
   budget:{reserved:Number(charges.find(c=>c.state==='reserved')?.n??0),unknown:Number(charges.find(c=>c.state==='unknown')?.n??0),reservedTokens:charges.reduce((sum,c)=>sum+Number(c.tokens),0)},
   repeatedCalls:repeats.map(r=>({digest:createHash('sha256').update(JSON.stringify([r.tool_name,r.args_redacted_json,r.preview_text])).digest('hex'),count:Number(r.n)}))}
 })
}
function privateFile(path:string){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const st=fstatSync(fd)
  if(!st.isFile()||st.nlink!==1||!privateAccess(path,st)||st.size>32768)throw Error('unsafe_runtime_health')
  return readFileSync(fd,'utf8')
 }finally{closeSync(fd)}
}
export function readRuntimeHealth(home:string):RuntimeHealth {
 const value:unknown=JSON.parse(privateFile(join(home,'cluskit','runtime-health.json')))
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid_runtime_health')
 const v=value as RuntimeHealth
 if(v.webCognitionReady!==undefined&&typeof v.webCognitionReady!=='boolean'||v.version!==1||!['embedded','daemon'].includes(v.role)||!['running','stopped'].includes(v.lifecycle)||
  !Number.isSafeInteger(v.pid)||v.pid<1||typeof v.ownerEpoch!=='string'||v.ownerEpoch.length>80||
  !Number.isSafeInteger(v.generation)||v.generation<1||!Number.isSafeInteger(v.sampledAt)||v.sampledAt<0||
  typeof v.quarantined!=='boolean'||!v.queues||!v.responsibility||!v.budget||!Array.isArray(v.repeatedCalls))throw Error('invalid_runtime_health')
 for(const q of Object.values(v.queues))if(!q||!Number.isSafeInteger(q.count)||q.count<0||q.oldestAt!==null&&(!Number.isSafeInteger(q.oldestAt)||q.oldestAt<0))throw Error('invalid_runtime_health')
 if(Object.keys(v.queues).sort().join()!=='effects,projections,routing,workers'||
  Object.values(v.responsibility).some(n=>!Number.isSafeInteger(n)||n<0)||Object.values(v.budget).some(n=>!Number.isSafeInteger(n)||n<0)||
  v.repeatedCalls.length>8||v.repeatedCalls.some(c=>!c||!/^[a-f0-9]{64}$/u.test(c.digest)||!Number.isSafeInteger(c.count)||c.count<3)||
  v.lastProgressAt!==null&&(!Number.isSafeInteger(v.lastProgressAt)||v.lastProgressAt<0))throw Error('invalid_runtime_health')
 return v
}
/** The actual OS owner publishes; a UI peer or standalone watchdog cannot
 * manufacture this token. A failed diagnostic write never restarts business. */
export function startRuntimeHealth(home:string,db:Pick<OpsDatabase,'readTx'>,owner:RuntimeOwner,onError:()=>void=()=>{},intervalMs=5000,webCognitionReady?:boolean){
 assertRuntimeOwner(owner)
 const path=join(home,'cluskit','runtime-health.json')
 const existing=lstatSync(path,{throwIfNoEntry:false})
 if(existing&&(existing.isSymbolicLink()||!existing.isFile()||existing.nlink!==1||!privateAccess(path,existing)))throw Error('unsafe_runtime_health')
 let closed=false,lastFailure:number|undefined
 const publish=(stopped=false)=>{
  const temp=path+'.'+randomUUID()+'.tmp'
  try{
   const snapshot=runtimeHealth(db,owner)
   if(webCognitionReady!==undefined)snapshot.webCognitionReady=!stopped&&webCognitionReady
   if(stopped)snapshot.lifecycle='stopped'
   writeFileSync(temp,JSON.stringify(snapshot)+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path)
  }catch{const now=Date.now();if(lastFailure===undefined||now-lastFailure>=300000){lastFailure=now;onError()}}finally{try{unlinkSync(temp)}catch{/* no pending projection */}}
 }
 publish()
 const timer=setInterval(()=>publish(),Math.max(1000,intervalMs));timer.unref()
 return {close(){if(!closed){closed=true;clearInterval(timer);publish(true)}}}
}
