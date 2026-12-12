import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {afterEach,expect,it} from 'vitest'
import {createHash,randomBytes} from 'node:crypto'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {backup,readManifest} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import {archiveFiles} from '../packages/plugin-ops-store/src/archive-files.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
function fixture(){
 const parent=realpathSync(mkdtempSync(join(tmpdir(),'native-material-archive-')));cleanup.push(()=>rmSync(parent,{recursive:true,force:true}))
 const home=join(parent,'home'),archive=join(parent,'archive'),workspace=join(home,'cluskit','workspaces','assistant')
 const env=process.env.DSH_HOME;process.env.DSH_HOME=home;cleanup.push(()=>{if(env===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=env})
 const handle=openStore(home,()=>{});let closed=false;const close=()=>{if(!closed){closed=true;handle.close()}};cleanup.push(close)
 mkdirSync(workspace,{recursive:true,mode:0o700})
 handle.db.writeTx(d=>d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const io=new WorkspaceIO(handle.db,workspace)
 const request=(key='native-material',body=Buffer.from('真实原始材料\n保持完整字节\n'))=>({sessionId:'assistant',filename:'facts.md',bytes:body,requestKey:key,
  source:{kind:'native-file-upload' as const,receiptId:'receipt-'+key,attachmentId:'sha256:'+sha(body),name:'facts.md',sha256:sha(body)}})
 const snapshot=()=>{const h=openStore(home,()=>{});try{return h.db.readTx(d=>({state:d.prepare('SELECT * FROM runtime_state').all(),sources:d.prepare('SELECT * FROM rsi_material_sources').all(),batches:d.prepare('SELECT * FROM rsi_material_batches').all(),requests:d.prepare("SELECT * FROM rsi_workspace_requests WHERE action='material'").all(),materials:d.prepare('SELECT * FROM materials').all()}))}finally{h.close()}}
 return {parent,home,archive,workspace,db:handle.db,io,request,close,snapshot}
}
function rewriteManifest(archive:string){const manifest=readManifest(archive).manifest;manifest.files=archiveFiles(archive).entries;writeFileSync(join(archive,'manifest.json'),JSON.stringify(manifest))}

it('archives exact native snapshot bytes under the real assistant workspace and restores them at another controlled home',async()=>{
 const f=fixture(),request=f.request(),material=await f.io.admitMaterialBytes(request)
 const source=f.db.readTx(d=>d.prepare('SELECT * FROM rsi_material_sources').get())!
 expect(JSON.parse(String(source.source_json)).workspaceRelRoot).toBe('cluskit/workspaces/assistant')
 f.close();backup(f.home,f.archive)
 const relative='cluskit/workspaces/assistant/'+material.relPath
 expect(readManifest(f.archive).manifest.files.some(entry=>entry.path===relative&&entry.sha256===material.sha256)).toBe(true)
 expect(readFileSync(join(f.archive,relative))).toEqual(Buffer.from(request.bytes))
 rmSync(join(f.home,'cluskit','workspaces'),{recursive:true})
 const destination=join(f.parent,'restored')
 expect(restore(destination,f.archive)).toMatchObject({generation:2,quarantined:true})
 expect(readFileSync(join(destination,relative))).toEqual(Buffer.from(request.bytes))
 // A restored host resolves relative material roots from its new DSH_HOME.
 process.env.DSH_HOME=destination
 const h=openStore(destination,()=>{})
 try{
  expect(h.db.readTx(d=>d.prepare('SELECT * FROM rsi_material_sources').get())).toEqual(source)
  const io=new WorkspaceIO(h.db,join(destination,'cluskit','workspaces','assistant'))
  await expect(io.readMaterialChunk({sessionId:'assistant',materialId:material.materialId})).rejects.toThrow('recovery_quarantine')
  expect(()=>releaseReviewed(h.db,destination,2,'已核对目标目录与原始材料闭包')).toThrow('recovery_source_fence_required')
 }finally{h.close()}
 expect(restore(f.home,f.archive)).toMatchObject({generation:2,quarantined:true})
 process.env.DSH_HOME=f.home
 const local=openStore(f.home,()=>{})
 try{
  const io=new WorkspaceIO(local.db,join(f.home,'cluskit','workspaces','assistant'))
  releaseReviewed(local.db,f.home,2,'已核对目标目录与原始材料闭包')
  const chunk=await io.readMaterialChunk({sessionId:'assistant',materialId:material.materialId})
  expect(Buffer.from(chunk.contentBase64,'base64')).toEqual(Buffer.from(request.bytes))
 }finally{local.close()}
})

it('refuses an older archive that would discard an unfinished native byte intake before any Inbox or Task exists',async()=>{
 const f=fixture();f.close();backup(f.home,f.archive)
 const h=openStore(f.home,()=>{});let current=true
 const io=new WorkspaceIO(h.db,f.workspace,Date.now,()=>current)
 const unwatch=h.db.onWriteCommit(()=>{current=false;return undefined})
 try{await expect(io.admitMaterialBytes(f.request('prepared'))).rejects.toThrow('workspace_root_changed')}finally{unwatch();h.close()}
 const before=f.snapshot()
 expect(before.requests).toMatchObject([{state:'prepared'}]);expect(before.sources).toHaveLength(1)
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: rsi_material_sources')
 expect(f.snapshot()).toEqual(before)
})

it('retains a prepared native batch with no imported objects and never substitutes empty migrated tables for it',()=>{
 const f=fixture();f.close();backup(f.home,f.archive)
 const h=openStore(f.home,()=>{})
 // Fault boundary exercised by the actual native helper in assistant-attachments:
 // its batch transaction precedes the first WorkspaceIO byte intake.
 h.db.writeTx(d=>d.prepare("INSERT INTO rsi_material_batches VALUES('pending-batch','assistant',1,?,'[]','prepared',1)").run(sha('pending request')));h.close()
 const before=f.snapshot()
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: rsi_material_batches')
 expect(f.snapshot()).toEqual(before)
})

it('can restore the exact prepared-before-file boundary without inventing a snapshot or an applied receipt',async()=>{
 const f=fixture();let current=true
 const io=new WorkspaceIO(f.db,f.workspace,Date.now,()=>current),unwatch=f.db.onWriteCommit(()=>{current=false;return undefined})
 try{await expect(io.admitMaterialBytes(f.request('same-prepared'))).rejects.toThrow('workspace_root_changed')}finally{unwatch()}
 const row=f.db.readTx(d=>d.prepare('SELECT * FROM materials').get())!
 expect(existsSync(join(f.workspace,String(row.rel_path)))).toBe(false)
 f.close();const before=f.snapshot();backup(f.home,f.archive)
 expect(restore(f.home,f.archive)).toMatchObject({generation:2,quarantined:true})
 const after=f.snapshot()
 expect(after.requests).toEqual(before.requests);expect(after.sources).toEqual(before.sources)
 expect(after.requests).toMatchObject([{state:'prepared'}]);expect(existsSync(join(f.workspace,String(row.rel_path)))).toBe(false)
})

it('rejects newer controlled workspace bytes while a material import batch remains unresolved',async()=>{
 const f=fixture(),material=await f.io.admitMaterialBytes(f.request('known'))
 f.db.writeTx(d=>d.prepare("INSERT INTO rsi_material_batches VALUES('pending','assistant',1,?,'[]','prepared',1)").run(sha('pending')))
 f.close();backup(f.home,f.archive)
 const snapshotPath=join(f.workspace,material.relPath);writeFileSync(snapshotPath,'导入后出现的新证据，不能被旧包覆盖')
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: cluskit/workspaces/assistant/'+material.relPath)
 expect(readFileSync(snapshotPath,'utf8')).toContain('不能被旧包覆盖')
})

it.each(['missing','changed','wrong-workspace'] as const)('rejects a sealed %s native snapshot before install even if its manifest was recomputed',async kind=>{
 const f=fixture(),material=await f.io.admitMaterialBytes(f.request());f.close();backup(f.home,f.archive)
 const path=join(f.archive,'cluskit','workspaces','assistant',material.relPath)
 if(kind==='missing')rmSync(path)
 else if(kind==='changed')writeFileSync(path,'x'.repeat(material.sizeBytes))
 else{
  const wrong=join(f.archive,'cluskit','workspaces','other',material.relPath);mkdirSync(join(f.archive,'cluskit','workspaces','other','materials'),{recursive:true});writeFileSync(wrong,readFileSync(path));rmSync(path)
 }
 rewriteManifest(f.archive)
 const destination=join(f.parent,'new-home')
 expect(()=>restore(destination,f.archive)).toThrow(kind==='changed'?'native material snapshot digest mismatch':'native material snapshot missing')
 expect(existsSync(join(destination,'cluskit','ops.db'))).toBe(false)
})

it('does not traverse symlinks or archive an arbitrary external cwd through controlled workspace entries',()=>{
 const f=fixture(),outside=join(f.parent,'external');mkdirSync(outside);writeFileSync(join(outside,'private.txt'),'outside this backup boundary')
 symlinkSync(outside,join(f.workspace,'escape'));f.close()
 expect(()=>backup(f.home,f.archive)).toThrow('non-regular entry or hardlink')
 expect(existsSync(f.archive)).toBe(false);expect(readFileSync(join(outside,'private.txt'),'utf8')).toBe('outside this backup boundary')
})

it('refuses a schema16 archive at the identity boundary before it can discard an unresolved native batch',()=>{
 const f=fixture(),oldHome=join(f.parent,'schema16'),dir=join(oldHome,'cluskit');mkdirSync(dir,{recursive:true,mode:0o700});writeFileSync(join(dir,'instance.key'),randomBytes(32),{mode:0o600})
 const path=join(dir,'ops.db'),raw=new DatabaseSync(path)
 try{for(const [i,name]of readdirSync(new URL('../packages/plugin-ops-store/migrations',import.meta.url)).filter(name=>/^\d/.test(name)&&Number(name.slice(0,3))<=16).sort().entries()){
  raw.exec(readFileSync(new URL('../packages/plugin-ops-store/migrations/'+name,import.meta.url),'utf8'));raw.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(i+1,name)
 }}finally{raw.close();chmodSync(path,0o600)}
 backup(oldHome,f.archive)
 f.db.writeTx(d=>d.prepare("INSERT INTO rsi_material_batches VALUES('new-batch','assistant',1,?,'[]','prepared',1)").run(sha('new batch')));f.close()
 const before=f.snapshot()
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: identity requires archive schema 20')
 expect(f.snapshot()).toEqual(before)
})
