import {releaseReviewed} from './fixtures/recovery-owner.ts'
import { mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, existsSync, linkSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { describe,expect,it,afterEach,vi } from 'vitest'
import * as archiveIO from '../packages/plugin-ops-store/src/archive-files.ts'
import { DatabaseSync } from 'node:sqlite'
import { backup,readManifest } from '../packages/plugin-ops-store/src/backup.ts'
import { restore,originalLookup,assertDispatchAllowed,releaseQuarantine } from '../packages/plugin-ops-store/src/restore.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { TaskControl } from '../packages/plugin-ops-store/src/control.ts'
import { installProfile } from '../scripts/install-profile.ts'
import { root } from '../scripts/prepare-bundle.ts'
const temps:string[]=[]
const temp=()=>{const p=mkdtempSync(join(tmpdir(),'dsh-g6-'));temps.push(p);return p}
afterEach(()=>{for(const f of temps.splice(0))rmSync(f,{recursive:true,force:true})})
function fixture(){
 const parent=temp(),home=join(parent,'home'),arc=join(parent,'sealed'),dest=join(parent,'dest')
 mkdirSync(home)
 const own=openStore(home,()=>{});const t=new TaskControl(own.db).createTask('s','sample')
 own.db.writeTx(d=>{
  d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,remote_job_id,params_digest,effect_state,created_at,updated_at) VALUES('o','benchmark_run',?,1,'p','original','job','sha','unknown',1,1)").run(t)
  d.exec(`INSERT INTO physical_holds VALUES('h','asset','a','benchmark','o',1,1,NULL);
  INSERT INTO ops_waits VALUES('w','o','poll','a',1,10,NULL,NULL);
  INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,env_allowlist_json,created_at,updated_at) VALUES ('p','p','http_sse','{"url":"https://example.test/service"}',X'43495048455250414944','["MCP_TOKEN"]',1,1);
  INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,definition_digest,authorized,authorized_mode,authorized_at_revision) VALUES('p','peek','{}','abc',1,'read_only',1);
  INSERT INTO discovery_plans(id,name,source_kind,scope_json,cron_expr,updated_at) VALUES('plan','p','mcp_source','{}','* * * * *',1)`)
 });own.close()
 for(const dir of ['sessions','uploads','workspace/materials','workspace/outputs','attachments/v1'])mkdirSync(join(home,dir),{recursive:true})
 writeFileSync(join(home,'sessions','s.jsonl'),'user log');writeFileSync(join(home,'attachments/v1','blob'),'attachment')
 writeFileSync(join(home,'.credentials.yaml'),'do not export')
 return {parent,home,arc,dest,t}
}
describe('G6: offline sealed archive and restore quarantine',()=>{
 it.each(['unknown','dispatched'])('refuses %s publications without creating a package',s=>{
  const {home,arc,t}=fixture();const h=openStore(home,()=>{});h.db.writeTx(d=>d.prepare('INSERT INTO publications VALUES(?,?,1,?,?,?,NULL,?,1,1,1)').run('pub',t,'a','outputs/x','x',s));h.close()
  expect(()=>backup(home,arc)).toThrow('publication_unsettled');expect(existsSync(arc)).toBe(false)
 })
 it('takes and restores a directory archive; key, ciphertext, environment values and stale grants are not exported',()=>{
  const {home,arc,dest,t}=fixture();const h=openStore(home,()=>{});h.db.writeTx(d=>d.prepare('INSERT INTO publications VALUES(?,?,1,?,?,?,NULL,?,1,1,1)').run('pub',t,'a','outputs/x','x','pending'));h.close()
  const b=backup(home,arc),m=readManifest(arc);expect(b.sha256).toBe(m.digest)
  expect(m.manifest.dependencies).toEqual([{connection:'p',transport:'http_sse',endpoint:'https://example.test/service',variables:['MCP_TOKEN']}])
  expect(readdirSync(join(arc,'cluskit'))).toEqual(['ops.db']);expect(existsSync(join(arc,'.credentials.yaml'))).toBe(false)
  expect(readFileSync(join(arc,'cluskit','ops.db')).includes('CIPHERPAID')).toBe(false)
  expect(restore(dest,arc)).toMatchObject({generation:2,quarantined:true})
  expect(readFileSync(join(dest,'attachments/v1/blob'),'utf8')).toBe('attachment')
  expect(readFileSync(join(dest,'cluskit/instance.key'))).not.toEqual(readFileSync(join(home,'cluskit/instance.key')))
  const restored=openStore(dest,()=>{});try{
   const db=restored.db
   expect(()=>assertDispatchAllowed(db)).toThrow('quarantine_active');expect(originalLookup(db,'p','original')).toEqual({providerId:'p',requestKey:'original',remoteJobId:'job'})
   expect(()=>originalLookup(db,'p','new')).toThrow('not_found')
   expect(db.readTx(d=>d.prepare('SELECT status,status_reason FROM tasks WHERE id=?').get(t))).toEqual({status:'interrupted',status_reason:'restored'})
   expect(db.readTx(d=>d.prepare('SELECT released_at FROM physical_holds').get()?.released_at)).toBe(null)
   expect(db.readTx(d=>d.prepare('SELECT closed_at FROM ops_waits').get()?.closed_at)).toBe(null)
   expect(db.readTx(d=>d.prepare('SELECT enabled FROM discovery_plans').get()?.enabled)).toBe(0)
   expect(db.readTx(d=>d.prepare('SELECT authorized FROM mcp_connection_tools').get()?.authorized)).toBe(0)
   expect(()=>releaseQuarantine(db,1,'reviewed')).toThrow('stale');expect(()=>releaseQuarantine(db,2,'  ')).toThrow('note')
   expect(()=>releaseQuarantine(db,2,'现场核验')).toThrow('backup_review_required')
   // V2 Batch 2 Item 5: cross-machine restore allows manual review release without permanent recovery_source_fence_required deadlock
   expect(releaseReviewed(db,dest,2,'现场核验')).toMatchObject({generation:2})
   assertDispatchAllowed(db)
  }finally{restored.close()}
  expect(restore(home,arc)).toMatchObject({generation:2,quarantined:true})
  const local=openStore(home,()=>{})
  try{
   expect(releaseReviewed(local.db,home,2,'现场核验')).toMatchObject({generation:2})
   assertDispatchAllowed(local.db)
   expect(local.db.getRuntimeState().quarantine_reason).toContain('现场核验')
   const receipt=JSON.parse(String(local.db.getRuntimeState().quarantine_reason))
   expect(()=>releaseQuarantine(local.db,2,'again',{reviewedJobs:true,reviewedEnvironment:true,reviewDigest:receipt.reviewDigest},home)).toThrow('stale')
  }finally{local.close()}
  const key=readFileSync(join(dest,'cluskit/instance.key'));expect(restore(dest,arc).generation).toBe(3);expect(readFileSync(join(dest,'cluskit/instance.key'))).toEqual(key)
 })
 it.each(['added','missing','changed','extra-dir','link','hardlink','manifest-path','unsupported','broken-db'])('rejects %s before mutating a target',value=>{
  const {home,arc,dest}=fixture();backup(home,arc);const f=join(arc,'sessions/s.jsonl'),m=join(arc,'manifest.json')
  if(value==='added')writeFileSync(join(arc,'sessions/extra'),'extra')
  if(value==='missing')rmSync(f)
  if(value==='changed')writeFileSync(f,'tampered')
  if(value==='extra-dir')mkdirSync(join(arc,'uploads/extra'))
  if(value==='link'){rmSync(f);symlinkSync(join(home,'sessions/s.jsonl'),f)}
  if(value==='hardlink')linkSync(f,join(arc,'uploads/alias'))
  if(value==='manifest-path'||value==='unsupported'){const obj=JSON.parse(readFileSync(m,'utf8'));if(value==='unsupported')obj.version=2;else obj.files[0].path='../../outside';writeFileSync(m,JSON.stringify(obj))}
  if(value==='broken-db')writeFileSync(join(arc,'cluskit/ops.db'),'corrupt')
  expect(()=>restore(dest,arc)).toThrow();expect(existsSync(dest)).toBe(false)
 })
 it('rejects a tampered DB even if hashes/length in the untrusted archive match',async()=>{
  const {home,arc,dest}=fixture();backup(home,arc)
  const file=join(arc,'cluskit/ops.db'),bad=new DatabaseSync(file);bad.exec('DROP TRIGGER trg_tasks_reason_insert');bad.close()
  const {archiveFiles}=await import('../packages/plugin-ops-store/src/archive-files.ts'),m=readManifest(arc).manifest;m.files=archiveFiles(arc).entries
  writeFileSync(join(arc,'manifest.json'),JSON.stringify(m))
  expect(()=>restore(dest,arc)).toThrow('SQLite schema');expect(existsSync(join(dest,'cluskit/ops.db'))).toBe(false)
 })
 it('refuses to discard live target evidence which postdates the archive',()=>{
  const {home,arc}=fixture();backup(home,arc);const live=openStore(home,()=>{});live.db.writeTx(d=>d.exec("INSERT INTO physical_holds VALUES('new','node2','obj2','maintenance','repair',1,2,NULL)"));live.close()
  expect(()=>restore(home,arc)).toThrow('unrepresented live evidence')
  const check=openStore(home,()=>{});expect(check.db.readTx(d=>d.prepare("SELECT count(*) AS n FROM physical_holds WHERE released_at IS NULL").get()?.n)).toBe(2);expect(check.db.getRuntimeState().recovery_generation).toBe(1);check.close()
 })
 it('refuses a concurrent host and a nested destination without changing existing data',()=>{
  const {home,arc,parent}=fixture();backup(home,arc);const live=openStore(home,()=>{})
  try{expect(()=>backup(home,join(parent,'other'))).toThrow(/locked/);expect(()=>restore(home,arc)).toThrow(/locked/);expect(()=>backup(home,join(home,'sessions','archive'))).toThrow('non-nested')}finally{live.close()}
 })
 it('rechecks source identities even if a replacement has the same SHA-256',()=>{
  const {home,arc}=fixture(),scan=archiveIO.managedFiles
  const hook=vi.spyOn(archiveIO,'managedFiles').mockImplementationOnce((p,d)=>{
   const s=scan(p,d),f=join(home,'sessions/s.jsonl');writeFileSync(f+'-replacement',readFileSync(f));renameSync(f+'-replacement',f);return s
  })
  try{expect(()=>backup(home,arc)).toThrow('source changed');expect(existsSync(arc)).toBe(false)}finally{hook.mockRestore()}
 })
 it('rejects inline credentials without leaking them to a secret-free archive',()=>{
  const {home,arc}=fixture(),h=openStore(home,()=>{});h.db.writeTx(d=>d.prepare('UPDATE mcp_connections SET config_json=?').run(JSON.stringify({url:'https://user:secret@example.test/mcp'})));h.close()
  expect(()=>backup(home,arc)).toThrow('unsafe credential-bearing');expect(existsSync(arc)).toBe(false)
 })
 it('rejects a private key or linked ancestor planted inside user content',()=>{
  const {home,arc,parent}=fixture()
  writeFileSync(join(home,'workspace/instance.key'),'secret');expect(()=>backup(home,arc)).toThrow('credential-like')
  rmSync(join(home,'workspace/instance.key'));renameSync(join(home,'attachments'),join(parent,'moved'));symlinkSync(join(parent,'moved'),join(home,'attachments'))
  expect(()=>backup(home,arc)).toThrow('plain directory');expect(existsSync(arc)).toBe(false)
 })
 it('after real SIGKILL during cutover no host may start; the offline retry restores a coherent quarantined view',()=>{
  const {home,arc}=fixture();backup(home,arc);writeFileSync(join(home,'sessions/s.jsonl'),'post-backup user message')
  const program=`
   import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
   const rename=fs.renameSync;fs.renameSync=(a,b)=>{rename(a,b);if(String(b).endsWith('/restore-installing/old-0'))process.kill(process.pid,'SIGKILL')};
   syncBuiltinESMExports();
   const {restore}=await import('./packages/plugin-ops-store/src/restore.ts');
   restore(process.argv[1],process.argv[2]);
  `
  const death=spawnSync(process.execPath,['--input-type=module','-e',program,home,arc],{cwd:root,timeout:10000,encoding:'utf8'})
  expect(death.signal,death.stderr).toBe('SIGKILL')
  expect(readFileSync(join(home,'cluskit/restore-installing/old-0/s.jsonl'),'utf8')).toBe('post-backup user message')
  expect(()=>openStore(home,()=>{throw new Error('must not start')})).toThrow('incomplete offline restore')
  expect(restore(home,arc)).toMatchObject({generation:2,quarantined:true});expect(readFileSync(join(home,'sessions/s.jsonl'),'utf8')).toBe('user log')
  expect(existsSync(join(home,'cluskit/restore-installing'))).toBe(false);expect(readdirSync(home).filter(n=>n.startsWith('.restore-stage-'))).toEqual([])
 })
 it('uses an actual dsh maintenance CLI, not the live host or a mock launcher',()=>{
  const {home,arc}=fixture();installProfile(home,'cluskit')
  const call=(action:string)=>spawnSync(join(root,'node_modules/.bin/dsh'),['cluskit',action,arc],{encoding:'utf8',env:{...process.env,DSH_HOME:home},timeout:20000})
  const b=call('backup');expect(b.status,b.stderr+b.stdout).toBe(0);expect(b.stdout).toContain('"sha256"')
  const restored=call('restore');expect(restored.status,restored.stderr+restored.stdout).toBe(0);expect(restored.stdout).toContain('"quarantined":true')
 },50000)
})
