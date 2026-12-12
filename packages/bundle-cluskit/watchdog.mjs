#!/usr/bin/env node
// Deterministic diagnostic profile. It never opens the business ops.db,
// creates an Agent, calls a model/tool, starts a job, or takes an owner lock.
import {constants,closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {readRuntimeHealth} from '@cluskit/plugin-ops-store'

const hash=value=>createHash('sha256').update(value).digest('hex')
const contains=(root,path)=>{const rel=relative(root,path);return rel===''||rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel)}
function physicalCandidate(path){
 let parent=path;const tail=[]
 while(!lstatSync(parent,{throwIfNoEntry:false})){tail.unshift(basename(parent));parent=dirname(parent)}
 return join(realpathSync(parent),...tail)
}
// The selected target is not the only possible business namespace. Check
// marker names (never contents) before creating even the first directory.
// Follow the physical parent too, including aliases with a missing suffix.
function rejectBusinessRoot(path){
 for(let dir=path;;dir=dirname(dir)){
  for(const marker of ['cluskit-control-plane.json','cluskit/ops.db','cluskit/cognition.sqlite']){
   if(lstatSync(join(dir,marker),{throwIfNoEntry:false}))throw Error('watchdog_profile_must_be_separate')
  }
  if(dir===dirname(dir))break
 }
}
function privateDirectory(path){
 const stat=lstatSync(path)
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o077))throw Error('unsafe_watchdog_directory')
 return realpathSync(path)
}
function privateText(path){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077)||st.size>32768)throw Error('unsafe_watchdog_file');return readFileSync(fd,'utf8')}
 finally{closeSync(fd)}
}
/** A read transaction tests the kernel's existing exclusion. No lock file is
 * created, replaced, upgraded or removed, including when a heartbeat is old. */
export function cognitionOwnerPresent(home){
 const path=join(home,'cluskit','cognition.sqlite')
 try{
  const st=lstatSync(path)
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o077))throw Error('unsafe_watchdog_owner_file')
 }catch(error){if(error.code==='ENOENT')return false;throw error}
 let db
 try{db=new DatabaseSync(path,{readOnly:true});db.exec('PRAGMA busy_timeout=0; BEGIN; SELECT count(*) FROM sqlite_schema');return false}
 catch(error){if(error.errcode===5||error.errcode===6)return true;throw error}
 finally{db?.close()}
}
export function assessRuntimeHealth(snapshot,ownerPresent,now=Date.now(),staleMs=30000,backlogMs=600000){
 const codes=[]
 if(snapshot.lifecycle==='stopped')codes.push('runtime_stopped')
 else if(!ownerPresent)codes.push('runtime_not_owned')
 if(snapshot.sampledAt>now+5000)codes.push('runtime_clock_skew')
 else if(snapshot.lifecycle==='running'&&now-snapshot.sampledAt>staleMs)codes.push('runtime_health_stale')
 if(snapshot.quarantined)codes.push('recovery_quarantine')
 for(const [name,q] of Object.entries(snapshot.queues))if(q.count>0&&q.oldestAt!==null&&now-q.oldestAt>backlogMs)codes.push(name+'_backlog')
 if(snapshot.repeatedCalls.length)codes.push('repeated_call_observed')
 return codes
}
const eventKeyFor=(target,code,episode)=>hash(JSON.stringify([target,code,episode]))
function stateFile(path,target){
 try{
  const state=JSON.parse(privateText(path))
  if(state.version!==1||typeof state.episodes!=='object'||!state.episodes||typeof state.active!=='object'||!state.active||Object.keys(state.episodes).length>32||Object.keys(state.active).length>32)throw Error('invalid_watchdog_state')
  // A diagnostic directory follows one canonical business home. Legacy v1
  // alerts already commit to it in their keys; never cool down or recover
  // another home's alert when a watchdog is pointed at the wrong directory.
  if(state.target!==undefined&&state.target!==target)throw Error('watchdog_target_mismatch')
  for(const [code,entry] of Object.entries(state.active)){
   if(!Number.isSafeInteger(entry?.episode)||entry.episode<1||state.episodes[code]!==entry.episode)throw Error('invalid_watchdog_state')
   if(entry.eventKey!==eventKeyFor(target,code,entry.episode))throw Error('watchdog_target_mismatch')
  }
  return {...state,target}
 }catch(error){if(error.code==='ENOENT')return {version:1,target,episodes:{},active:{}};throw error}
}
/** Only the separate diagnostic directory is mutable. Event keys survive
 * observer restarts; repeated observations are coalesced until cooldown. */
export function observeRuntime({home,stateDir,now=Date.now(),cooldownMs=300000}){
 if(!isAbsolute(home)||!isAbsolute(stateDir))throw Error('absolute_watchdog_paths_required')
 home=privateDirectory(home)
 const root=join(home,'cluskit'),primary=lstatSync(root,{throwIfNoEntry:false})?privateDirectory(root):root
 const candidate=resolve(stateDir),physical=physicalCandidate(candidate)
 if(contains(home,candidate)||contains(candidate,home)||contains(home,physical)||contains(physical,home))throw Error('watchdog_profile_must_be_separate')
 rejectBusinessRoot(candidate)
 if(physical!==candidate)rejectBusinessRoot(physical)
 mkdirSync(candidate,{recursive:true,mode:0o700});stateDir=privateDirectory(candidate)
 rejectBusinessRoot(stateDir)
 const target=hash(primary),path=join(stateDir,'watchdog-state.json'),state=stateFile(path,target)
 let snapshot=null,codes,ownerPresent=null
 try{snapshot=readRuntimeHealth(home);ownerPresent=cognitionOwnerPresent(home);codes=assessRuntimeHealth(snapshot,ownerPresent,now)}
 catch{codes=['runtime_health_unavailable']}
 // A failed snapshot/owner read cannot establish recovery. Retain prior
 // keys and clocks without repeating unverified symptoms while blind.
 const events=[],next=codes.includes('runtime_health_unavailable')?{...state.active}:{}
 for(const code of codes){
  const prior=state.active[code]
  const episode=prior?.episode??Number(state.episodes[code]??0)+1
  const entry=prior??{episode,eventKey:eventKeyFor(target,code,episode),firstObservedAt:now,lastEmittedAt:null}
  if(entry.lastEmittedAt===null||now-entry.lastEmittedAt>=cooldownMs){
   events.push({eventKey:entry.eventKey,code,phase:'observed',firstObservedAt:entry.firstObservedAt,observedAt:now})
   entry.lastEmittedAt=now
  }
  state.episodes[code]=episode;next[code]=entry
 }
 for(const [code,entry] of Object.entries(state.active))if(!next[code])events.push({eventKey:entry.eventKey+':recovered',code,phase:'recovered',observedAt:now})
 state.active=next
 const temp=path+'.'+randomUUID()+'.tmp'
 try{writeFileSync(temp,JSON.stringify(state)+'\n',{mode:0o600,flag:'wx'});renameSync(temp,path)}finally{try{unlinkSync(temp)}catch{/* no pending state */}}
 return {version:1,profile:'watchdog-deterministic',observedAt:now,target,ownerPresent,events,
  health:snapshot,modelDiagnosis:'not_configured',automaticManagementActions:false}
}
if(import.meta.main){
 const args=process.argv.slice(2),option=name=>{const at=args.indexOf(name);return at<0?undefined:args[at+1]}
 const home=option('--home'),stateDir=option('--state-dir'),interval=Number(option('--interval-ms')??30000)
 const allowed=new Set(['--home','--state-dir','--interval-ms','--once'])
 let valid=true
 for(let i=0;i<args.length;i++){if(!allowed.has(args[i]))valid=false;if(args[i]!=='--once')i++}
 if(!valid||!home||!stateDir||!Number.isSafeInteger(interval)||interval<1000||interval>60000){
  console.error('Usage: node watchdog.mjs --home ABS_BUSINESS_HOME --state-dir ABS_SEPARATE_DIAGNOSTIC_HOME [--once] [--interval-ms 30000]');process.exitCode=2
 }else{
  const stop=new AbortController(),end=()=>stop.abort()
  process.on('SIGTERM',end);process.on('SIGINT',end)
  try{
   do{
    const result=observeRuntime({home,stateDir})
    if(result.events.length||args.includes('--once'))process.stdout.write(JSON.stringify(result)+'\n')
    if(args.includes('--once'))break
    await new Promise(done=>{if(stop.signal.aborted)return done();const timer=setTimeout(finish,interval);function finish(){clearTimeout(timer);stop.signal.removeEventListener('abort',finish);done()}stop.signal.addEventListener('abort',finish,{once:true})})
   }while(!stop.signal.aborted)
  }catch{console.error('Watchdog could not read its diagnostic contract; business state was not changed.');process.exitCode=1}
  finally{process.off('SIGTERM',end);process.off('SIGINT',end)}
 }
}
