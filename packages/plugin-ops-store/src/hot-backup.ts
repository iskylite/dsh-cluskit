import {execFileSync} from 'node:child_process'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {chmodSync,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {OpsDatabase} from './db.ts'
import {dependencies,readManifest,revoke,type Dependency,type Manifest} from './backup.ts'
import {clearCluskitSessions,clearPendingReset,clearTargetedScopesInPlace,collectCluskitSessionIdsIn,normalizeResetScopes,readResetSummaryIn,rebuildOpsDbWithPreserved,resetPluginData,type ResetDataSummary,type ResetScope} from './reset.ts'
import type {Entry} from './archive-files.ts'

const sha256File=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex')
const safeTarName=(n:string)=>/^[A-Za-z0-9._-]+\.tar\.gz$/.test(n)

export interface HotExportResult {
  path:string
  filename:string
  sizeBytes:number
  sha256:string
  generation:number
  files:number
  createdAt:number
}

export interface ArchiveInspection {
  format:'tar.gz'|'directory'
  generation:number
  fileCount:number
  sizeBytes:number
  sha256:string
  dependencies:Dependency[]
  summary:ResetDataSummary
  verified:boolean
}

export interface SnapshotInfo {
  name:string
  path:string
  sizeBytes:number
  createdAt:number
  sha256:string
}

export interface HotRestoreResult {
  generation:number
  quarantined:true
  rollbackPath:string
  restoredFrom:string
  summary:ResetDataSummary
}

export function backupsDir(home:string):string{
  return join(home,'cluskit','backups')
}

function timestampSlug(d=new Date()):string{
  const p=(n:number)=>String(n).padStart(2,'0')
  return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * Online hot snapshot export using SQLite VACUUM INTO:
 * - Does not require shutting down the app
 * - Strips encrypted credentials and disables authorized tool flags via revoke()
 * - Excludes volatile receipts
 * - Produces a single .tar.gz archive containing manifest.json v3 and SHA-256 checksums
 */
export function exportHotArchive(db:OpsDatabase,home:string,outPath?:string,prefix='cluskit-backup'):HotExportResult{
  const dir=outPath?dirname(resolve(outPath)):backupsDir(home)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const filename=outPath?basename(resolve(outPath)):`${prefix}-${timestampSlug()}.tar.gz`
  const target=outPath?resolve(outPath):join(dir,filename)
  const work=mkdtempSync(join(tmpdir(),'cluskit-hot-export-'))
  try{
    const rawDb=join(work,'raw.db')
    const stage=join(work,'stage')
    const finalDb=join(stage,'cluskit','ops.db')
    mkdirSync(dirname(finalDb),{recursive:true,mode:0o700})
    db.vacuumInto(rawDb)
    chmodSync(rawDb,0o600)
    const snap=new OpsDatabase(rawDb,false)
    let generation=1
    let deps:Dependency[]=[]
    try{
      generation=Number(snap.getRuntimeState().recovery_generation??1)
      deps=dependencies(snap)
      revoke(snap)
      snap.vacuumInto(finalDb)
      chmodSync(finalDb,0o600)
    }finally{snap.close()}

    const dbBytes=readFileSync(finalDb)
    const dbHash=createHash('sha256').update(dbBytes).digest('hex')
    const entries:Entry[]=[
      {path:'cluskit',kind:'dir'},
      {path:'cluskit/ops.db',kind:'file',sha256:dbHash,size:dbBytes.byteLength,executable:false},
    ]
    const cogSrc=join(home,'cluskit','cognition.sqlite')
    if(existsSync(cogSrc)&&statSync(cogSrc).isFile()&&statSync(cogSrc).size>0){
      const cogDst=join(stage,'cluskit','cognition.sqlite')
      copyFileSync(cogSrc,cogDst)
      chmodSync(cogDst,0o600)
      const cb=readFileSync(cogDst)
      entries.push({path:'cluskit/cognition.sqlite',kind:'file',sha256:createHash('sha256').update(cb).digest('hex'),size:cb.byteLength,executable:false})
    }
    const manifest:Manifest={version:3,generation,files:entries,dependencies:deps}
    writeFileSync(join(stage,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600})

    const tmpTar=join(dir,`.${filename}.${randomUUID()}.tmp`)
    execFileSync('tar',['-czf',tmpTar,'-C',stage,'.'],{stdio:['ignore','pipe','pipe']})
    chmodSync(tmpTar,0o600)
    renameSync(tmpTar,target)
    const sizeBytes=statSync(target).size
    const sha256=sha256File(target)
    return {path:target,filename,sizeBytes,sha256,generation,files:entries.filter(e=>e.kind==='file').length,createdAt:Date.now()}
  }finally{
    rmSync(work,{recursive:true,force:true})
  }
}

function extractArchiveToStage(archivePath:string):{format:'tar.gz'|'directory';stage:string;cleanup:()=>void;sizeBytes:number;sha256:string}{
  const p=resolve(archivePath)
  const st=lstatSync(p)
  if(st.isDirectory()){
    const manifestPath=join(p,'manifest.json')
    return {format:'directory',stage:p,cleanup:()=>{},sizeBytes:statSync(join(p,'cluskit','ops.db')).size,sha256:sha256File(manifestPath)}
  }
  if(!st.isFile())throw Error('backup_archive_invalid')
  const stage=mkdtempSync(join(tmpdir(),'cluskit-inspect-'))
  try{
    execFileSync('tar',['-xzf',p,'-C',stage],{stdio:['ignore','pipe','pipe']})
    return {format:'tar.gz',stage,cleanup:()=>rmSync(stage,{recursive:true,force:true}),sizeBytes:st.size,sha256:sha256File(p)}
  }catch(e){
    rmSync(stage,{recursive:true,force:true})
    throw Error('backup_archive_extract_failed: '+(e instanceof Error?e.message:String(e)))
  }
}

/**
 * Read-only verification of a .tar.gz archive (or legacy backup directory).
 * Checks manifest v3, every file SHA-256 checksum, and extracts counts preview.
 */
export function inspectArchive(archivePath:string):ArchiveInspection{
  const ext=extractArchiveToStage(archivePath)
  try{
    const {manifest}=readManifest(ext.stage)
    const fileEntries=manifest.files.filter(e=>e.kind==='file')
    if(!fileEntries.some(e=>e.path==='cluskit/ops.db'))throw Error('backup_missing_ops_db')
    for(const entry of fileEntries){
      const fp=resolve(ext.stage,entry.path)
      if(!fp.startsWith(resolve(ext.stage)+'/'))throw Error('backup_path_escape')
      if(!existsSync(fp))throw Error('backup_missing_file: '+entry.path)
      if(entry.sha256&&sha256File(fp)!==entry.sha256)throw Error('backup_sha256_mismatch: '+entry.path)
    }
    const dbFile=join(ext.stage,'cluskit','ops.db')
    const snap=new OpsDatabase(dbFile,false)
    let summary:ResetDataSummary
    try{summary=snap.readTx(sql=>readResetSummaryIn(sql))}finally{snap.close()}
    return {
      format:ext.format,
      generation:manifest.generation,
      fileCount:fileEntries.length,
      sizeBytes:ext.sizeBytes,
      sha256:ext.sha256,
      dependencies:manifest.dependencies,
      summary,
      verified:true,
    }
  }finally{ext.cleanup()}
}

/**
 * One-click online import & restore:
 * 1. Verifies archive manifest v3 and SHA-256 checksums
 * 2. Saves a pre-restore rollback snapshot to ~/.dsh/cluskit/backups/pre-restore-*.tar.gz
 * 3. Atomically replaces ops.db, cleans WAL/SHM, reopens handle, sets recovery_quarantine=1
 */
export function importAndRestore(db:OpsDatabase,home:string,archivePath:string):HotRestoreResult{
  const ext=extractArchiveToStage(archivePath)
  try{
    const {manifest}=readManifest(ext.stage)
    const fileEntries=manifest.files.filter(e=>e.kind==='file')
    if(!fileEntries.some(e=>e.path==='cluskit/ops.db'))throw Error('backup_missing_ops_db')
    for(const entry of fileEntries){
      const fp=resolve(ext.stage,entry.path)
      if(!fp.startsWith(resolve(ext.stage)+'/'))throw Error('backup_path_escape')
      if(!existsSync(fp))throw Error('backup_missing_file: '+entry.path)
      if(entry.sha256&&sha256File(fp)!==entry.sha256)throw Error('backup_sha256_mismatch: '+entry.path)
    }
    const rollback=exportHotArchive(db,home,undefined,'pre-restore')
    const cluskitDir=join(home,'cluskit')
    mkdirSync(cluskitDir,{recursive:true,mode:0o700})
    const liveDb=join(cluskitDir,'ops.db')
    const tmpLive=join(cluskitDir,`.ops.db.restore-${randomUUID()}`)
    copyFileSync(join(ext.stage,'cluskit','ops.db'),tmpLive)
    chmodSync(tmpLive,0o600)
    const cogSrc=join(ext.stage,'cluskit','cognition.sqlite')
    const cogDst=join(cluskitDir,'cognition.sqlite')
    // Close active SQLite handle before removing WAL/SHM and atomically replacing ops.db.
    db.withClosedHandle(()=>{
      for(const suffix of ['-wal','-shm']){
        const side=liveDb+suffix
        if(existsSync(side))rmSync(side,{force:true})
      }
      renameSync(tmpLive,liveDb)
      if(existsSync(cogSrc)){
        copyFileSync(cogSrc,cogDst)
        chmodSync(cogDst,0o600)
      }
    },true)
    const nextGen=db.writeTx(d=>{
      const row=d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()
      const g=Math.max(Number(row?.recovery_generation??0),manifest.generation)+1
      d.prepare('UPDATE runtime_state SET recovery_generation=?, recovery_quarantine=1 WHERE singleton=1').run(g)
      return g
    })
    const summary=db.readTx(sql=>readResetSummaryIn(sql))
    return {generation:nextGen,quarantined:true,rollbackPath:rollback.path,restoredFrom:resolve(archivePath),summary}
  }finally{ext.cleanup()}
}

export function listSnapshots(home:string):SnapshotInfo[]{
  const dir=backupsDir(home)
  if(!existsSync(dir))return []
  return readdirSync(dir)
    .filter(n=>safeTarName(n))
    .map(name=>{
      const p=join(dir,name)
      const st=statSync(p)
      return {name,path:p,sizeBytes:st.size,createdAt:st.mtimeMs,sha256:sha256File(p)}
    })
    .sort((a,b)=>b.createdAt-a.createdAt)
}

export function deleteSnapshot(home:string,name:string):boolean{
  if(!safeTarName(name))throw Error('invalid_snapshot_name')
  const p=join(backupsDir(home),name)
  if(!existsSync(p))return false
  rmSync(p,{force:true})
  return true
}

export function resolveSnapshotPath(home:string,name:string):string{
  if(!safeTarName(name))throw Error('invalid_snapshot_name')
  const p=join(backupsDir(home),name)
  if(!existsSync(p))throw Error('snapshot_not_found')
  return p
}

/**
 * Online reset helper for Web / single-process mode:
 * Reuses the FK-safe and trigger-safe database rebuild and targeted-scope helpers from reset.ts,
 * temporarily closing the active handle without touching live process lock files or backups/.
 */
export function executeOnlineReset(db:OpsDatabase,home:string,scopes:readonly ResetScope[],force=true):ResetDataSummary{
  const normalized=normalizeResetScopes(scopes)
  if(normalized.includes('templates')&&!normalized.includes('conversations')){
    throw Error('reset_templates_require_conversations')
  }
  const root=existsSync(home)?realpathSync(home):home
  const cluskitDir=join(root,'cluskit')
  const clearConversations=normalized.includes('conversations')
  const clearMcp=normalized.includes('mcp')

  const {summaryBefore,prevGen,sessionIds}=db.readTx(sql=>({
    summaryBefore:readResetSummaryIn(sql),
    prevGen:Number(sql.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation??1),
    sessionIds:new Set(collectCluskitSessionIdsIn(sql)),
  }))
  if(!force&&clearConversations&&summaryBefore.unsettled>0){
    throw Error('reset_unsettled_work')
  }

  exportHotArchive(db,root,undefined,'pre-reset')

  db.withClosedHandle(()=>{
    if(clearConversations){
      rebuildOpsDbWithPreserved(cluskitDir,normalized,force)
      rmSync(join(cluskitDir,'workspaces'),{recursive:true,force:true})
      rmSync(join(cluskitDir,'runtime-health.json'),{force:true})
    }else{
      clearTargetedScopesInPlace(cluskitDir,normalized)
    }
    if(clearMcp){
      const tmpKey=join(cluskitDir,`.instance.key.rotate-${randomUUID()}`)
      writeFileSync(tmpKey,randomBytes(32),{mode:0o600})
      renameSync(tmpKey,join(cluskitDir,'instance.key'))
    }
  })

  if(clearConversations){
    db.writeTx(d=>{
      d.prepare('UPDATE runtime_state SET recovery_generation=?, recovery_quarantine=0 WHERE singleton=1').run(prevGen+1)
    })
    rmSync(join(root,'.cluskit-control-locks'),{recursive:true,force:true})
    rmSync(join(root,'cluskit-control-plane.json'),{force:true})
    clearCluskitSessions(root,sessionIds)
  }

  try{clearPendingReset(root)}catch{/* ignore missing/unreadable marker */}
  return db.readTx(sql=>readResetSummaryIn(sql))
}

export {resetPluginData}
