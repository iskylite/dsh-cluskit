import { closeSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { initSql, OpsDatabase } from './db.ts'

const stat=(p:string)=>lstatSync(p,{throwIfNoEntry:false})
const objects=(d:DatabaseSync)=>d.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all()
const reasons=(d:DatabaseSync)=>d.prepare('SELECT code,migration_only FROM task_reason_specs ORDER BY code').all()
function schemaContract(){
  const scratch=new DatabaseSync(':memory:')
  try{scratch.exec(initSql);return {ddl:JSON.stringify(objects(scratch)), reasons:JSON.stringify(reasons(scratch))}}finally{scratch.close()}
}
const contract=schemaContract()
export function inspectDb(file:string){
  // Even a read-only SQLite WAL connection can create SHM in its directory.
  // Validate a private DB + WAL copy, never alter the inspected installation.
  const tmp=mkdtempSync(join(tmpdir(),'clusclaw-inspect-')), target=join(tmp,'ops.db')
  try{
    copyFileSync(file,target); if(stat(file+'-wal'))copyFileSync(file+'-wal',target+'-wal')
    const check=new DatabaseSync(target)
    try{
      if(check.prepare('PRAGMA quick_check').get()?.quick_check!=='ok'||check.prepare('PRAGMA foreign_key_check').all().length)throw new Error('SQLite integrity failure')
      if(JSON.stringify(objects(check))!==contract.ddl)throw new Error('unexpected SQLite schema (table/index/trigger drift)')
      const versions=check.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
      if(versions.length!==1||versions[0]?.version!==1)throw new Error('unsupported ops.db migration version')
      if(JSON.stringify(reasons(check))!==contract.reasons||!check.prepare('SELECT 1 FROM runtime_state WHERE singleton=1').get())throw new Error('incomplete ops.db metadata')
    }finally{check.close()}
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
export function inspectAll(home:string){
  const dir=join(home,'clusclaw'), file=join(dir,'ops.db'), key=join(dir,'instance.key')
  const h=stat(home)
  if(h && !h.isDirectory())throw new Error('invalid DSH home')
  const d=stat(dir)
  if(!d)return {dir,file,key,fresh:true}
  if(stat(join(dir,'restore-installing')))throw new Error('incomplete offline restore: run restore again to roll back before opening')
  if(!d.isDirectory()||(d.mode&0o077)!==0||d.uid!==process.getuid?.())throw new Error('unsafe operations directory')
  for(const f of readdirSync(dir)){
    const s=lstatSync(join(dir,f))
    if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory())||s.uid!==d.uid)throw new Error('unsafe operations entry: '+f)
  }
  const files=['ops.db','ops.db-wal','ops.db-shm','instance.key','owner.sqlite']
  for(const f of files){const s=stat(join(dir,f));if(s&&(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0))throw new Error('unsafe store file: '+f)}
  if(!stat(file)){
    if(readdirSync(dir).some(name=>name!=='owner.sqlite'))throw new Error('orphaned operations data without ops.db')
    return {dir,file,key,fresh:true}
  }
  if(!stat(key)||readFileSync(key).length!==32)throw new Error('instance key missing or invalid')
  inspectDb(file);return {dir,file,key,fresh:false}
}
export function acquireStoreOwner(home:string){
  const dir=join(home,'clusclaw')
  if(stat(home)&&!stat(home)!.isDirectory())throw new Error('unsafe DSH home')
  if(stat(dir)&&(!stat(dir)!.isDirectory()||(stat(dir)!.mode&0o077)!==0||stat(dir)!.uid!==process.getuid?.()))throw new Error('unsafe operations directory')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const lockPath=join(dir,'owner.sqlite')
  const s=stat(lockPath);if(s&&(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.getuid?.()))throw new Error('unsafe owner lock')
  if(!stat(lockPath)){try{closeSync(openSync(lockPath,'wx',0o600))}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}}
  const owner=new DatabaseSync(lockPath)
  try{owner.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');return owner}catch(e){owner.close();throw e}
}
export function openStore(home:string, start:(db:OpsDatabase)=>void){
  inspectAll(home) // refuse damaged instances without creating or modifying a lock file
  const owner=acquireStoreOwner(home)
  let db:OpsDatabase|undefined
  try{
    const plan=inspectAll(home)
    if(plan.fresh){
      writeFileSync(plan.key,randomBytes(32),{flag:'wx',mode:0o600})
      closeSync(openSync(plan.file,'wx',0o600))
    }
    db=new OpsDatabase(plan.file,plan.fresh)
    start(db)
    const opened=db
    return {db:opened,close(){try{opened.close()}finally{owner.close()}}}
  }catch(e){try{db?.close()}finally{owner.close()}throw e}
}
