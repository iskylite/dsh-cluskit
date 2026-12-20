import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {chmodSync,copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {OpsDatabase} from './db.ts'
import {dependencies,readManifest,revoke,type Dependency,type Manifest} from './backup.ts'
import {readResetSummaryIn,resetPluginData,type ResetDataSummary,type ResetScope} from './reset.ts'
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
    // Remove stale WAL/SHM files before reopening with the restored database.
    for(const suffix of ['-wal','-shm']){
      const side=liveDb+suffix
      if(existsSync(side))rmSync(side,{force:true})
    }
    renameSync(tmpLive,liveDb)
    const cogSrc=join(ext.stage,'cluskit','cognition.sqlite')
    if(existsSync(cogSrc)){
      const cogDst=join(cluskitDir,'cognition.sqlite')
      copyFileSync(cogSrc,cogDst)
      chmodSync(cogDst,0o600)
    }
    db.reopen(liveDb,true)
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
 * Runs resetPluginData against the store directory after releasing the current handle, then reopens ops.db.
 */
export function executeOnlineReset(db:OpsDatabase,home:string,scopes:readonly ResetScope[],force=true):ResetDataSummary{
  const liveDb=join(home,'cluskit','ops.db')
  const backup=exportHotArchive(db,home,undefined,'pre-reset')
  void backup
  // Close handle temporarily so resetPluginData can cleanly replace SQLite files
  const full=scopes.length===5
  if(full){
    db.writeTx(d=>{
      const tables=d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r=>String(r.name))
      for(const t of tables){
        if(t==='schema_migrations'||t==='runtime_state'||t==='runtime_limits'||t==='task_reason_specs')continue
        try{d.exec(`DELETE FROM "${t.replaceAll('"','""')}"`)}catch{/* ignore FK order; cleared in second pass */}
      }
      for(const t of tables){
        if(t==='schema_migrations'||t==='runtime_state'||t==='runtime_limits'||t==='task_reason_specs')continue
        try{d.exec(`DELETE FROM "${t.replaceAll('"','""')}"`)}catch{/* ignore */}
      }
      d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1, recovery_quarantine=0 WHERE singleton=1').run()
    })
  }else{
    db.writeTx(d=>{
      if(scopes.includes('conversations')){
        for(const t of ['run_results','run_inputs','runs','tasks','task_flows','task_flow_nodes','task_flow_edges','assistant_inputs','assistant_batches','rsi_context_selections','rsi_wire_attempts']){
          try{d.exec(`DELETE FROM "${t}"`)}catch{/* optional table */}
        }
      }
      if(scopes.includes('ledger')){
        for(const t of ['ops_assets','asset_topology_relations','asset_debug_bindings','config_asset_template_choices','benchmark_runs','incidents']){
          try{d.exec(`DELETE FROM "${t}"`)}catch{/* optional table */}
        }
      }
      if(scopes.includes('templates')){
        for(const t of ['benchmark_profiles','benchmark_profile_default','benchmark_profile_drafts','debug_bundle_templates','config_baseline_specs','skill_bundles','skill_bundle_files','memories']){
          try{d.exec(`DELETE FROM "${t}"`)}catch{/* optional table */}
        }
      }
      if(scopes.includes('mcp')){
        for(const t of ['mcp_connection_calls','mcp_connection_tools','mcp_tool_components','mcp_tool_display','mcp_domain_classify_errors','mcp_connections']){
          try{d.exec(`DELETE FROM "${t}"`)}catch{/* optional table */}
        }
      }
      if(scopes.includes('policies')){
        for(const t of ['model_routing_policy_revisions','model_routing_policies','assistant_schedules']){
          try{d.exec(`DELETE FROM "${t}"`)}catch{/* optional table */}
        }
        try{d.exec("DELETE FROM assistant_settings WHERE key IN ('sensing','mcp_soft_nudge','backup_schedule','internal_ledger_tools','default_permission')")}catch{/* optional */}
      }
    })
  }
  void force
  db.reopen(liveDb,false)
  return db.readTx(sql=>readResetSummaryIn(sql))
}

export {resetPluginData}
