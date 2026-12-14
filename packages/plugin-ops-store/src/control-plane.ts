import {constants,closeSync,fstatSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {isAbsolute,join} from 'node:path'
import type {DatabaseSync} from 'node:sqlite'
import {OpsDatabase} from './db.ts'
import {latestSchemaVersion} from './migrations.ts'
import {acquireStoreOwner,inspectAll,openStore,sqliteLock} from './inspect.ts'

/** Persistent opt-in, relative to the real DSH home (also works for GUI launches with no shell environment). */
export type ControlRole='embedded'|'ui'|'daemon'
export interface ControlPlane {role:ControlRole;benchmark?:unknown;serving?:unknown;configurationAudit?:unknown;configurationChange?:unknown;cognition?:{profile:string}}
function settings(home:string){
  const path=join(home,'cluskit-control-plane.json')
  let fd:number
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)}catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return null
    throw error
  }
  try{
    const st=fstatSync(fd)
    if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o077)||st.size>1048576)throw Error('unsafe_control_plane_config')
    const cfg:unknown=JSON.parse(readFileSync(fd,'utf8'))
    if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)||!('version' in cfg)||cfg.version!==1||
      Object.keys(cfg).some(k=>k!=='version'&&k!=='benchmark'&&k!=='cognition'&&k!=='serving'&&k!=='configurationAudit'&&k!=='configurationChange'))throw Error('invalid_control_plane_config')
    if('cognition' in cfg){
      const c=cfg.cognition
      if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).join(',')!=='profile'||!('profile' in c)||typeof c.profile!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(c.profile))throw Error('invalid_cognition_config')
    }
    return {...'benchmark' in cfg?{benchmark:cfg.benchmark}:{},...'serving' in cfg?{serving:cfg.serving}:{},...'configurationChange' in cfg?{configurationChange:cfg.configurationChange}:{},...'configurationAudit' in cfg?{configurationAudit:cfg.configurationAudit}:{},...'cognition' in cfg?{cognition:cfg.cognition as {profile:string}}:{}}
  }finally{closeSync(fd)}
}
export function openRuntimeStore(home:string,kind:'ui'|'daemon',start:(db:OpsDatabase,role:ControlRole)=>void,hasLaunchOverlay=false){
  if(!isAbsolute(home))throw Error('absolute_control_plane_home_required')
  const cfg=settings(home)
  if(!cfg){
    if(kind==='daemon')throw Error('missing_control_plane_config')
    return {...openStore(home,db=>start(db,'embedded')),controlPlane:{role:'embedded'} as ControlPlane}
  }
  if(kind==='ui'&&cfg.cognition&&hasLaunchOverlay)
    throw Error('split_cognition_overlay_unsupported: 请移除 --patch，将存储设置保存在同一静态配置中并重启两端。')
  // This file is shared only by split-role participants. Embedded, backup and restore use EXCLUSIVE.
  const presence=acquireStoreOwner(home,'shared')
  let role:DatabaseSync|undefined, db:OpsDatabase|undefined, bootstrap:DatabaseSync|undefined
  try{
    const root=join(home,'.cluskit-control-locks')
    mkdirSync(root,{mode:0o700,recursive:true})
    const st=lstatSync(root)
    if(!st.isDirectory()||st.uid!==process.getuid?.()||(st.mode&0o077))throw Error('unsafe_control_plane_lock_directory')
    bootstrap=sqliteLock(join(root,'startup.sqlite'),'exclusive',10000)
    role=sqliteLock(join(root,kind+'.sqlite'),'exclusive')
    const peer=kind==='ui'?'daemon':'ui', digest=createHash('sha256').update(JSON.stringify({schema:latestSchemaVersion,cfg})).digest('hex')
    let peerLive=false
    try{sqliteLock(join(root,peer+'.sqlite'),'exclusive').close()}catch(error){
      if((error as {errcode?:number}).errcode!==5)throw error
      peerLive=true
    }
    // Reject a live pre-upgrade peer before inspection or writable open/migrate.
    // Fail closed on uncoordinated deployment edits. No secrets or business state in the lock directory.
    if(peerLive&&readFileSync(join(root,peer+'.sha256'),'utf8')!==digest)throw Error('control_plane_provider_config_mismatch')
    const tmp=join(root,randomUUID()+'.tmp')
    writeFileSync(tmp,digest,{mode:0o600,flag:'wx'});renameSync(tmp,join(root,kind+'.sha256'))
    const plan=inspectAll(home,true)
    if(plan.fresh){
      writeFileSync(plan.key,randomBytes(32),{flag:'wx',mode:0o600})
      closeSync(openSync(plan.file,'wx',0o600))
    }
    db=new OpsDatabase(plan.file,plan.fresh,true)
    if(kind==='ui')db.watchPeerCommits()
    start(db,kind)
    const opened=db, ownership=role
    return {db:opened,controlPlane:{role:kind,...cfg} as ControlPlane,
      close(){try{opened.close()}finally{try{ownership.close()}finally{presence.close()}}}}
  }catch(error){
    try{db?.close()}finally{try{role?.close()}finally{presence.close()}}
    throw error
  }finally{bootstrap?.close()}
}
