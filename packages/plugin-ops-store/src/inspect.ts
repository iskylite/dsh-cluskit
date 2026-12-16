import { closeSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { OpsDatabase } from './db.ts'
import { validateArtifactOrigins } from './artifact-origin.ts'
import { privateAccess, windowsPrivateAccess } from './private-access.ts'
import { verifySchema } from './migrations.ts'
import { consumePendingReset } from './reset.ts'

const stat=(p:string)=>lstatSync(p,{throwIfNoEntry:false})
export function inspectDb(file:string){
  // Even a read-only SQLite WAL connection can create SHM in its directory.
  // Validate a private DB + WAL copy, never alter the inspected installation.
  const tmp=mkdtempSync(join(tmpdir(),'cluskit-inspect-')), target=join(tmp,'ops.db')
  try{
    copyFileSync(file,target); if(stat(file+'-wal'))copyFileSync(file+'-wal',target+'-wal')
    const check=new DatabaseSync(target)
    try{
      if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||check.prepare('PRAGMA foreign_key_check').all().length)throw new Error('SQLite integrity failure')
      return verifySchema(check)
    }finally{check.close()}
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
export function inspectAll(home:string, live=false){
  const dir=join(home,'cluskit'), file=join(dir,'ops.db'), key=join(dir,'instance.key')
  const h=stat(home)
  if(h && !h.isDirectory())throw new Error('invalid DSH home')
  const d=stat(dir)
  if(!d)return {dir,file,key,fresh:true}
  if(stat(join(dir,'restore-installing')))throw new Error('incomplete offline restore: run restore again to roll back before opening')
  if(!d.isDirectory()||process.platform!=='win32'&&!privateAccess(dir,d))throw new Error('unsafe operations directory')
  const entries=readdirSync(dir)
  if(process.platform==='win32'&&!windowsPrivateAccess([dir,...entries.map(name=>join(dir,name))]))throw new Error('unsafe operations ACL')
  for(const f of entries){
    const s=lstatSync(join(dir,f))
    if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory())||s.uid!==d.uid)throw new Error('unsafe operations entry: '+f)
  }
  const files=['ops.db','ops.db-wal','ops.db-shm','instance.key','owner.sqlite']
  for(const f of files){const s=stat(join(dir,f));if(s&&(!s.isFile()||s.nlink!==1||process.platform!=='win32'&&(s.mode&0o077)!==0))throw new Error('unsafe store file: '+f)}
  if(!stat(file)){
    if(readdirSync(dir).some(name=>name!=='owner.sqlite'))throw new Error('orphaned operations data without ops.db')
    return {dir,file,key,fresh:true}
  }
  if(!stat(key)||readFileSync(key).length!==32)throw new Error('instance key missing or invalid')
  if(live){
    // The companion process may commit while we open. Inspect one coherent WAL snapshot.
    const check=new DatabaseSync(file,{readOnly:true})
    try{
      check.exec('PRAGMA busy_timeout=5000; BEGIN')
      if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||check.prepare('PRAGMA foreign_key_check').all().length)throw Error('SQLite integrity failure')
      verifySchema(check)
    }finally{check.close()}
  }else inspectDb(file)
  return {dir,file,key,fresh:false}
}
export function acquireStoreOwner(home:string, mode:'exclusive'|'shared'='exclusive'){
  const dir=join(home,'cluskit')
  if(stat(home)&&!stat(home)!.isDirectory())throw new Error('unsafe DSH home')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const d=lstatSync(dir)
  if(!d.isDirectory()||!privateAccess(dir,d))throw new Error('unsafe operations directory')
  const lockPath=join(dir,'owner.sqlite')
  return sqliteLock(lockPath,mode)
}
/** Locks contain no application data. Keep their inodes permanently; the kernel releases them on process death. */
export function sqliteLock(lockPath:string,mode:'exclusive'|'shared',waitMs=0){
  const s=stat(lockPath);if(s&&(!s.isFile()||s.nlink!==1||!privateAccess(lockPath,s)))throw new Error('unsafe owner lock')
  if(!stat(lockPath)){try{closeSync(openSync(lockPath,'wx',0o600))}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}}
  const owner=new DatabaseSync(lockPath)
  try{
    owner.exec('PRAGMA busy_timeout='+waitMs+'; PRAGMA journal_mode=MEMORY')
    // BEGIN alone is deferred. Touch the schema to actually hold a shared lock.
    owner.exec(mode==='exclusive'?'BEGIN EXCLUSIVE':'BEGIN; SELECT count(*) FROM sqlite_schema')
    return owner
  }catch(e){owner.close();throw e}
}
export function openStore(home:string, start:(db:OpsDatabase)=>void, options:{preserveVersion?:boolean}={}){
  consumePendingReset(home)
  inspectAll(home) // refuse damaged instances without creating or modifying a lock file
  const owner=acquireStoreOwner(home)
  let db:OpsDatabase|undefined
  try{
    const plan=inspectAll(home)
    if(plan.fresh){
      writeFileSync(plan.key,randomBytes(32),{flag:'wx',mode:0o600})
      closeSync(openSync(plan.file,'wx',0o600))
    }
    db=new OpsDatabase(plan.file,plan.fresh,!options.preserveVersion)
    validateArtifactOrigins(db)
    start(db)
    const opened=db
    return {db:opened,close(){try{opened.close()}finally{owner.close()}}}
  }catch(e){try{db?.close()}finally{owner.close()}throw e}
}
