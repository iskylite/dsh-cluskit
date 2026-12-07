import { randomBytes } from 'node:crypto'
import { lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { OpsDatabase } from './db.ts'
import { acquireStoreOwner, inspectAll, inspectDb } from './inspect.ts'
import { archiveFiles, disjoint, fail, mkdir, plainAncestors, roots, same, stat, syncDir } from './archive-files.ts'
import { dependencies, readManifest, rejectUnsettled, revoke, type OfflineStoreGuard } from './backup.ts'

export function assertDispatchAllowed(db:OpsDatabase){
 if(db.getRuntimeState().recovery_quarantine!==0)fail('quarantine_active')
}
export function originalLookup(db:OpsDatabase,provider:string,key:string){
 const r=db.readTx(d=>d.prepare("SELECT provider_id,request_key,remote_job_id FROM ops_operations WHERE provider_id=? AND request_key=? AND effect_state IN ('prepared','dispatched','unknown')").get(provider,key))
 if(!r)throw new Error('original_operation_not_found')
 return {providerId:String(r.provider_id),requestKey:String(r.request_key),remoteJobId:r.remote_job_id===null?null:String(r.remote_job_id)}
}
export function releaseQuarantine(db:OpsDatabase,expectedGeneration:number,note:string){
 if(!note.trim())fail('review note required')
 return db.writeTx(d=>{
  const state=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()!
  if(state.recovery_generation!==expectedGeneration||state.recovery_quarantine!==1)fail('stale_recovery_generation')
  const record={generation:expectedGeneration,releasedAt:Date.now(),review:note.trim()}
  d.prepare('UPDATE runtime_state SET recovery_quarantine=0,quarantine_reason=?,updated_at=? WHERE singleton=1').run(JSON.stringify(record),record.releasedAt)
  return record
 })
}
function protectLiveEvidence(target:OpsDatabase,candidate:OpsDatabase){
 rejectUnsettled(target)
 const live="SELECT operation_id FROM ops_operations WHERE effect_state IN ('prepared','dispatched','unknown') OR operation_id IN (SELECT holder_ref FROM physical_holds WHERE released_at IS NULL) OR operation_id IN (SELECT operation_id FROM ops_waits WHERE closed_at IS NULL)"
 const records:[string,string,string][]=[
  ['ops_operations','operation_id',"operation_id IN ("+live+")"],
  ['physical_holds','hold_id','released_at IS NULL'],['ops_waits','wait_id','closed_at IS NULL'],
  ['discovery_scan_leases','lease_id','settled_at IS NULL']
 ]
 if(target.schemaVersion()>=4)records.push(
  ['ops_operation_bindings','operation_id','operation_id IN ('+live+')'],
  ['ops_hold_members','hold_id','operation_id IN ('+live+')'],
  ['ops_recovery_lookups','attempt_id','operation_id IN ('+live+')'],
  ['ops_effect_receipts','receipt_id','operation_id IN ('+live+')'],
  ['ops_outbox','id','settled_at IS NULL']
 )
 for(const [table,key,where] of records){
  const rows=target.readTx(d=>d.prepare('SELECT * FROM '+table+' WHERE '+where).all())
  candidate.readTx(d=>{const find=d.prepare('SELECT * FROM '+table+' WHERE '+key+'=?')
   for(const row of rows){
    const restored=find.get(row[key]!)
    // Old stores do not have the additive lease metadata. Compare every field
    // the live instance actually knows without rejecting a legitimate upgrade.
    const unchanged=restored&&Object.fromEntries(Object.keys(row).map(k=>[k,restored[k]]))
    same(row,unchanged,'target has unrepresented live evidence: '+table)
   }
  })
 }
}
const files=[...roots,'clusclaw/ops.db','clusclaw/instance.key'] as const
interface Intent {name:string;existed:boolean;install:boolean}
const journalName='restore-installing'
// Installation is multi-root. The durable intent and retained originals, not multiple
// renames pretending to be atomic, make the transition recoverable under the owner lock.
function rollback(home:string){
 const marker=join(home,'clusclaw',journalName)
 if(!stat(marker))return
 if(!lstatSync(marker).isDirectory())fail('unsafe restore marker')
 const recipe=join(marker,'intent.json')
 // No destination changes precede the durable recipe.
 if(!stat(recipe)){if(readdirSync(marker).length)fail('corrupt restore marker');rmSync(marker,{recursive:true});return}
 const journal=JSON.parse(readFileSync(recipe,'utf8')) as {intents:Intent[];stageName:string;dev:string;ino:string}
 const {intents,stageName,dev,ino}=journal
 if(typeof stageName!=='string'||!/^\.restore-stage-[a-zA-Z0-9]{6}$/.test(stageName))fail('unsafe restore journal stage')
 const abandoned=join(home,stageName),s=lstatSync(abandoned,{bigint:true,throwIfNoEntry:false})
 if(s&&(!s.isDirectory()||String(s.dev)!==dev||String(s.ino)!==ino||s.uid!==BigInt(process.getuid!())||(s.mode&0o077n)!==0n))fail('restore stage identity changed')
 if(!Array.isArray(intents)||intents.length!==files.length||intents.some((i,n)=>i?.name!==files[n]||typeof i.existed!=='boolean'||typeof i.install!=='boolean'))fail('corrupt restore journal')
 for(let n=intents.length-1;n>=0;n--){
  const i=intents[n]!,p=join(home,i.name),old=join(marker,'old-'+n)
  plainAncestors(home,i.name)
  if(stat(old)){if(stat(p))rmSync(p,{recursive:true});renameSync(old,p);syncDir(dirname(p))}
  else if(!i.existed&&i.install&&stat(p)){rmSync(p,{recursive:true});syncDir(dirname(p))}
 }
 if(s)rmSync(abandoned,{recursive:true});rmSync(marker,{recursive:true});syncDir(dirname(marker))
}
function install(home:string,stage:string,fresh:boolean){
 const marker=join(home,'clusclaw',journalName);mkdirSync(marker,{mode:0o700})
 try{
  const intents=files.map(name=>{
   plainAncestors(home,name)
   const present=stat(join(home,name))
   if(present&&present.isSymbolicLink())fail('refusing to replace linked target')
   return {name,existed:Boolean(present),install:name==='clusclaw/instance.key'?fresh:Boolean(stat(join(stage,name)))}
  })
  // Commit the intent atomically; an interrupted write cannot become a half-parsed journal.
  const tempRecipe=join(stage,'install-intent.json')
  const st=lstatSync(stage,{bigint:true})
  writeFileSync(tempRecipe,JSON.stringify({intents,stageName:basename(stage),dev:String(st.dev),ino:String(st.ino)}),{flag:'wx',mode:0o600,flush:true})
  renameSync(tempRecipe,join(marker,'intent.json'));syncDir(marker);syncDir(dirname(marker))
  for(const [n,i] of intents.entries()){
   if(i.name==='clusclaw/instance.key'&&!fresh)continue
   const p=join(home,i.name)
   if(!i.existed&&!i.install)continue
   mkdir(dirname(p))
   if(i.existed){renameSync(p,join(marker,'old-'+n));syncDir(marker);syncDir(dirname(p))}
   if(i.install){renameSync(join(stage,i.name),p);syncDir(dirname(p))}
  }
  const done=join(stage,'committed-previous');renameSync(marker,done);syncDir(dirname(marker))
 }catch(e){try{rollback(home)}catch(undo){throw new AggregateError([e,undo],'restore failed; offline recovery required')}throw e}
}
/** Offline only; no plugin worker or network client starts while replacing the wrapped roots. */
export function restore(homePath:string,from:string,scheduled?:{guard:OfflineStoreGuard;manifestDigest:string}){
 const home=resolve(homePath), path=resolve(from)
 // A scheduled restore belongs only to the exact previously reviewed instance.
 // Hold the SAME owner lock from the guard through install; no lock release/reacquire.
 const locked=scheduled?acquireStoreOwner(home):undefined
 try {
  if(scheduled){
   const current=inspectAll(home)
   if(current.fresh)fail('backup_instance_changed')
   const db=new OpsDatabase(current.file,false)
   try{rejectUnsettled(db);scheduled.guard(db)}finally{db.close()}
  }
  return restoreArchive(home,path,locked,scheduled?.manifestDigest)
 }finally{locked?.close()}
}
function restoreArchive(home:string,path:string,locked?:ReturnType<typeof acquireStoreOwner>,manifestDigest?:string){
 // Validate the entire archive before creating a target or acquiring a state-changing handle.
 const {manifest,digest}=readManifest(path)
 if(manifestDigest!==undefined&&manifestDigest!==digest)fail('backup_archive_changed')
 const initial=archiveFiles(path)
 same(manifest.files,initial.entries,'manifest closure/hash mismatch')
 disjoint(home,path,true)
 if(!stat(home))mkdir(home)
 const stage=mkdtempSync(join(home,'.restore-stage-'))
 try{
  const copied=archiveFiles(path,stage);same(initial,copied,'archive changed during restore')
  same(manifest.files,archiveFiles(stage).entries,'copied archive differs')
  same(digest,readManifest(path).digest,'manifest changed during restore')
  const file=join(stage,'clusclaw','ops.db');inspectDb(file)
  const candidate=new OpsDatabase(file,false,true)
  let owner:ReturnType<typeof acquireStoreOwner>|undefined
  let closed=false
  try{
   rejectUnsettled(candidate)
   const oldGen=Number(candidate.getRuntimeState().recovery_generation)
   same(oldGen,manifest.generation,'generation mismatch');same(dependencies(candidate),manifest.dependencies,'dependency baseline mismatch')
   if(!locked)owner=acquireStoreOwner(home)
   rollback(home)
   const target=inspectAll(home);let targetGen=0
   if(!target.fresh){
    const current=new OpsDatabase(target.file,false)
    try{protectLiveEvidence(current,candidate);targetGen=Number(current.getRuntimeState().recovery_generation)}finally{current.close()}
    if(stat(target.file+'-wal')||stat(target.file+'-shm'))fail('target database still open')
   }else writeFileSync(join(stage,'clusclaw','instance.key'),randomBytes(32),{flag:'wx',mode:0o600,flush:true})
   const gen=Math.max(targetGen,oldGen)+1
   if(!Number.isSafeInteger(gen))fail('recovery generation exhausted')
   revoke(candidate)
   candidate.writeTx(d=>{
    const now=Date.now()
    d.prepare("UPDATE runtime_state SET recovery_generation=?,recovery_quarantine=1,quarantine_reason='restored',last_backup_sha256=?,updated_at=? WHERE singleton=1").run(gen,digest,now)
    d.prepare("UPDATE tasks SET status='interrupted',status_reason='restored',updated_at=? WHERE status='active' AND control_intent='run'").run(now)
    d.exec("UPDATE task_turns SET state='interrupted',outcome='restored' WHERE state IN ('bound','running'); UPDATE discovery_plans SET enabled=0; UPDATE benchmark_runs SET dispatch_paused=1; UPDATE discovery_occurrences SET status='skipped',reason='restored' WHERE status='queued'; UPDATE benchmark_steps SET status='skipped',revision=revision+1 WHERE status='queued' AND operation_id IS NULL")
   })
   candidate.close();closed=true;inspectDb(file)
   install(home,stage,target.fresh)
   return {generation:gen,quarantined:true,sha256:digest}
  }finally{try{if(!closed)candidate.close()}finally{owner?.close()}}
 }finally{rmSync(stage,{recursive:true,force:true})}
}
