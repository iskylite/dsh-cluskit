import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AssistantIdentity } from '../packages/plugin-ops-store/src/assistant-identity.ts'
import { TaskControl } from '../packages/plugin-ops-store/src/control.ts'
import { backup, readManifest } from '../packages/plugin-ops-store/src/backup.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { releaseQuarantine, restore } from '../packages/plugin-ops-store/src/restore.ts'
import { SettingsBackup } from '../packages/plugin-ops-ui/src/settings-backup.ts'
import { WorkspaceIO } from '../packages/plugin-rsi-eval/src/workspace-io.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{force:true,recursive:true})})
const sessionId='owner',filename='report.md',text='已验收的任务原件'
function sandbox(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'dsh-workspace-restore-')))
 roots.push(root)
 const home=join(root,'home'),workspace=join(home,'workspace'),archive=join(root,'sealed')
 mkdirSync(workspace,{recursive:true,mode:0o700})
 const owner=openStore(home,()=>{})
 try{new AssistantIdentity(owner.db).bind(sessionId)}finally{owner.close()}
 return {root,home,workspace,archive,path:join(workspace,'outputs',filename)}
}
type Fixture=ReturnType<typeof sandbox>
function open(f:Fixture){
 const handle=openStore(f.home,()=>{}),{db}=handle,tasks=new TaskControl(db)
 const io=new WorkspaceIO(db,f.workspace)
 const review=new SettingsBackup({readTx:db.readTx.bind(db),releaseQuarantine:(g,n,a)=>releaseQuarantine(db,g,n,a,f.home,{})},()=>f.home,{},true,null)
 function request(title:string){
  const q={sessionId,taskId:tasks.createTask(sessionId,title),expectedRevision:1}
  const {artifactId}=io.stageArtifact({...q,filename,text:title,requestKey:q.taskId+'-stage'})
  return {...q,artifactId,targetRelPath:filename,requestKey:q.taskId+'-preview'}
 }
 function release(){
  const s=review.status()
  expect(s.quarantined).toBe(true)
  review.release({expectedGeneration:s.generation,reviewDigest:s.review!.digest,reviewedJobs:true,reviewedEnvironment:true,releaseNote:'隔离测试，原实例已关闭'})
 }
 return {io,db,request,release,close:()=>handle.close()}
}
async function publish(f:Fixture){
 const a=open(f)
 try{
  const r=a.request(text),p=await a.io.previewPublication(r)
  const {publicationId,previewDigest,expectedOldSha256}=p
  await a.io.confirmPublication({sessionId,publicationId,previewDigest,expectedOldSha256})
  const acceptance={sessionId,taskId:r.taskId,expectedRevision:1,publicationIds:[publicationId],requestKey:'owner-accept'}
  const receipt=await a.io.verifyAcceptance(acceptance)
  expect(readFileSync(f.path,'utf8')).toBe(text)
  return {acceptance,receipt}
 }finally{a.close()}
}
async function roundTrip(){
 const f=sandbox(),proof=await publish(f),original=statSync(f.path,{bigint:true})
 const sealed=backup(f.home,f.archive)
 expect(readManifest(f.archive).manifest.files).toContainEqual(expect.objectContaining({path:'workspace/outputs/report.md',sha256:proof.receipt.verifiedOutputSha256}))
 // Restore to the identical logical home; no assumption that archived absolute
 // paths can be redirected, no fake inode updates and no manual SQL changes.
 expect(restore(f.home,f.archive)).toMatchObject({generation:2,quarantined:true,sha256:sealed.sha256})
 expect(readFileSync(f.path,'utf8')).toBe(text)
 expect(statSync(f.path,{bigint:true}).ino).not.toBe(original.ino)
 return {f,...proof}
}
it('requires a new owner stage after restore, even for identical source bytes and a fresh preview key',async()=>{
 const f=sandbox(),before=open(f)
 const original=before.request(text)
 before.close()
 backup(f.home,f.archive)
 expect(restore(f.home,f.archive)).toMatchObject({generation:2,quarantined:true})
 const a=open(f)
 try{
  a.release()
  await expect(a.io.previewPublication(original)).rejects.toThrow('workspace_artifact_source_changed')
  expect(a.db.readTx(t=>t.prepare('SELECT count(*) n FROM publications').get()!.n)).toBe(0)
  const {artifactId}=a.io.stageArtifact({...original,filename,text,requestKey:'fresh-stage'})
  expect(artifactId).not.toBe(original.artifactId)
  expect((await a.io.previewPublication({...original,artifactId})).state).toBe('pending')
  expect(a.db.readTx(t=>t.prepare("SELECT generation FROM rsi_workspace_requests WHERE action='artifact' ORDER BY generation").all())).toEqual([{generation:1},{generation:2}])
 }finally{a.close()}
})

it('keeps the old receipt as history but never reuses it to sign copied bytes in a restored generation',async()=>{
 const {f,acceptance,receipt}=await roundTrip(),a=open(f)
 try{
  await expect(a.io.verifyAcceptance(acceptance)).rejects.toThrow('recovery_quarantine')
  a.release()
  await expect(a.io.verifyAcceptance(acceptance)).rejects.toThrow('workspace_request_key_conflict')
  await expect(a.io.verifyAcceptance({...acceptance,requestKey:'new-accept'})).rejects.toThrow('workspace_acceptance_requires_latest_outputs')
  expect(a.db.readTx(t=>t.prepare('SELECT id FROM task_acceptances').all())).toEqual([{id:receipt.acceptanceId}])
 }finally{a.close()}
})
it('prevents another task from taking a restored same-name output after legitimate quarantine release',async()=>{
 const {f}=await roundTrip(),a=open(f)
 try{
  a.release()
  const q=a.request('另一任务')
  await expect(a.io.previewPublication(q)).rejects.toThrow(/workspace_publication_target_(owned|unverified)/)
  expect((await a.io.previewPublication({...q,targetRelPath:'new.md',requestKey:'fresh-preview'})).state).toBe('pending')
  expect(readFileSync(f.path,'utf8')).toBe(text)
 }finally{a.close()}
})
it('refuses rollback to a sealed archive that lacks a newer published and accepted original',async()=>{
 const f=sandbox()
 backup(f.home,f.archive)
 await publish(f)
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence')
 expect(readFileSync(f.path,'utf8')).toBe(text)
})
it('retains a later owner signature even when the earlier archive has identical published bytes',async()=>{
 const f=sandbox(),a=open(f)
 const q=a.request(text)
 const p=await (async()=>{
  try{
   const approved=await a.io.previewPublication(q)
   const {publicationId,previewDigest,expectedOldSha256}=approved
   await a.io.confirmPublication({sessionId,publicationId,previewDigest,expectedOldSha256})
   return approved
  }finally{a.close()}
 })()
 backup(f.home,f.archive)
 const owner=open(f)
 try{
  await owner.io.verifyAcceptance({sessionId,taskId:q.taskId,expectedRevision:1,publicationIds:[p.publicationId],requestKey:'late-accept'})
 }finally{owner.close()}
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: rsi_acceptance_outputs')
 const unchanged=open(f)
 try{
  expect(unchanged.db.getRuntimeState().recovery_generation).toBe(1)
  expect(unchanged.db.readTx(t=>t.prepare('SELECT count(*) AS n FROM task_acceptances').get()?.n)).toBe(1)
 }finally{unchanged.close()}
})
it('never discards a manual edit to a published output when replacing the same logical home',async()=>{
 const f=sandbox()
 await publish(f);backup(f.home,f.archive)
 writeFileSync(f.path,'人工更新')
 expect(()=>restore(f.home,f.archive)).toThrow('target has unrepresented live evidence: workspace/outputs/report.md')
 expect(readFileSync(f.path,'utf8')).toBe('人工更新')
})
it('admits a newer archive into an older instance without published output obligations',async()=>{
 const f=sandbox(),prior=join(f.root,'prior')
 backup(f.home,prior)
 const dest=join(f.root,'restored')
 expect(restore(dest,prior).generation).toBe(2)
 await publish(f);backup(f.home,f.archive)
 expect(restore(dest,f.archive)).toMatchObject({generation:3,quarantined:true})
 expect(readFileSync(join(dest,'workspace','outputs',filename),'utf8')).toBe(text)
})
