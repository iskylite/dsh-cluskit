import {lstatSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {RemoteError} from '@deepseek-ai/dsh-typert-protocol'
import {privateAccess,readRuntimeHealth,type ControlPlane} from '@cluskit/plugin-ops-store'
import type {unconfiguredRouterRevision} from './policy.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
 interface RemoteErrorDetailsMap {'cluskit/companion-not-ready':{};'cluskit/web-companion-version':{}}
}

// Observe the existing exclusive cognition lock exactly as the Watchdog does.
// No creation, takeover, release, or change of the physical owner is permitted.
function ownerPresent(home:string){
 const path=join(home,'cluskit','cognition.sqlite'),st=lstatSync(path)
 if(!st.isFile()||st.nlink!==1||!privateAccess(path,st))return false
 const db=new DatabaseSync(path,{readOnly:true})
 try{db.exec('PRAGMA busy_timeout=0; BEGIN; SELECT count(*) FROM sqlite_schema');return false}
 catch(error){const code=(error as {errcode?:number}).errcode;return code===5||code===6}
 finally{db.close()}
}

// Heartbeats are published every 5s. Allow one skipped sample and a little
// scheduling jitter. This is only a refusal to admit NEW work, never a lease.
export function splitAdmissionGuard(plane:ControlPlane|undefined,home:()=>string){
 const web=plane?.cognition?.profile==='cluskit-web'
 if(plane?.role!=='ui'||(!web&&plane.cognition?.profile!=='ops-cognition'))return
 const root=home()
 return (tx:Parameters<typeof unconfiguredRouterRevision>[0])=>{
  let missingWebStatus=false
  try{
   const state=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
   const health=readRuntimeHealth(root),age=Date.now()-health.sampledAt
   // A Web daemon can own the scheduler lock even when its cognition startup failed.
   if(health.role==='daemon'&&health.lifecycle==='running'&&!health.quarantined&&health.ownerEpoch.trim()&&
      health.pid!==process.pid&&age>=0&&age<=12000&&state?.recovery_quarantine===0&&state.recovery_generation===health.generation&&
      !tx.prepare("SELECT 1 FROM router_epochs WHERE state='active' AND (owner_epoch<>? OR generation<>?) LIMIT 1").get(health.ownerEpoch,health.generation)&&
      ownerPresent(root)){
    process.kill(health.pid,0)
    if(!web||health.webCognitionReady===true)return
    missingWebStatus=health.webCognitionReady===undefined
   }
  }catch{/* No host paths, PIDs, credentials or SQL in the public reply. */}
  if(missingWebStatus)throw new RemoteError('cluskit/web-companion-version','无法核对 Web 后台版本。',{})
  throw new RemoteError('cluskit/companion-not-ready','运维助手后台未就绪。',{})
 }
}
