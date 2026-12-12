import {afterEach,beforeEach,expect,it} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,realpathSync,renameSync,rmSync,readFileSync,writeFileSync,linkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'

const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex')
const sessionId='ops-owner',taskId='task-outputs',base={sessionId,taskId,expectedRevision:1}
let home:string,workspace:string,db:OpsDatabase,io:WorkspaceIO,now:number
beforeEach(()=>{
 home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-workspace-')));workspace=join(home,'workspace')
 mkdirSync(workspace,{mode:0o700});mkdirSync(join(workspace,'materials'),{mode:0o700});mkdirSync(join(workspace,'outputs'),{mode:0o700})
 db=new OpsDatabase(join(home,'ops.db'),true)
 now=1_795_900_000_000;io=new WorkspaceIO(db,workspace,()=>now)
 db.writeTx(t=>{
  t.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(sessionId)
  t.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES(?,?,'general','验收工作区','active','queued',?,?)").run(taskId,sessionId,now,now)
 })
})
afterEach(()=>{db.close();rmSync(home,{recursive:true,force:true})})
const count=(table:string)=>db.readTx(t=>t.prepare('SELECT count(*) AS n FROM '+table).get()!.n)
const output=(name='result.md')=>join(workspace,'outputs',name)
function stage(text:string,key='stage'){return io.stageArtifact({...base,filename:'result.md',text,requestKey:key})}
async function preview(text:string,key='run',targetRelPath='outputs/result.md'){
 const a=stage(text,key+'-stage')
 const p=await io.previewPublication({...base,artifactId:a.artifactId,requestKey:key+'-preview',targetRelPath})
 const frozen=db.readTx(tx=>tx.prepare(`SELECT b.revision AS bindingRevision,r.recovery_generation AS generation,
   t.control_revision AS expectedControlRevision,t.current_contract_revision AS contractRevision
   FROM assistant_display_bindings b,runtime_state r,tasks t WHERE b.display_session_id=? AND t.id=?`).get(sessionId,taskId)!)
 const check={...base,publicationId:p.publicationId,sha256:p.targetSha256,previewDigest:p.previewDigest,
  generation:Number(frozen.generation),bindingRevision:Number(frozen.bindingRevision),
  expectedControlRevision:Number(frozen.expectedControlRevision),contractRevision:Number(frozen.contractRevision)}
 return {...p,check}
}
// Direct store fixture; the real owner and guest RPCs are covered in publication-reconciliation.
const actor={invocation:{peer:{principal:{kind:'owner'}}}} as Parameters<WorkspaceIO['reconcilePublication']>[0]
const agree=(p:{publicationId:string;previewDigest:string;expectedOldSha256:string|null})=>({sessionId,publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:p.expectedOldSha256})
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
function row(id:string){return new DockDataService(db).receipts(base).receipts.find(r=>r.kind==='publication'&&r.id===id)!}
it.each(['pending','rejected','unknown'])('does not open a same-name file via a %s receipt',async status=>{
 writeFileSync(output(),'OLD')
 const p=await preview('PROPOSED')
 if(status==='rejected')io.rejectPublication(agree(p))
 if(status==='unknown'){
  let writes=0
  const crashing=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===3)throw Error('fault after fs publish');return db.writeTx(fn)}},workspace,()=>now)
  await expect(crashing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
  renameSync(output(),output('uncertain.md'))
  writeFileSync(output(),'OLD')
  expect((await io.reconcilePublication(actor,p.check)).state).toBe('unknown')
  expect(count('ops_operations')).toBe(1)
 }
 expect(readFileSync(output(),'utf8')).toBe('OLD')
 expect(row(p.publicationId)).toMatchObject({status,sha256:sha('PROPOSED')})
 expect(row(p.publicationId).path).toBeUndefined()
 const before=count('ops_operations')
 await expect(io.verifiedPublicationPath({...base,publicationId:p.publicationId})).rejects.toThrow('workspace_publication_unavailable')
 expect(count('ops_operations')).toBe(before)
})
it('retains a verified current original',async()=>{
 const p=await preview('ORIGINAL')
 await io.confirmPublication(agree(p))
 await io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'accept'})
 expect(row(p.publicationId).path).toBe('outputs/result.md')
 const q={...base,publicationId:p.publicationId}
 await expect(io.verifiedPublicationPath(q)).resolves.toEqual({publicationId:p.publicationId,path:'outputs/result.md',sha256:sha('ORIGINAL')})
 await expect(io.verifiedPublicationPath({...q,taskId:'different'})).rejects.toThrow()
 await expect(io.verifiedPublicationPath({...q,sessionId:'ordinary'})).rejects.toThrow()
 expect(count('ops_operations')).toBe(1)
 expect(count('rsi_acceptance_outputs')).toBe(1)
 db.writeTx(t=>t.prepare("UPDATE task_acceptances SET decision='rejected' WHERE task_id=?").run(taskId))
 await expect(io.verifiedPublicationPath(q)).rejects.toThrow('workspace_acceptance_output_changed')
})
it('checks prior receipt again on click, not just list time, including identical byte substitution',async()=>{
 const p=await preview('ORIGINAL')
 await io.confirmPublication(agree(p))
 const q={sessionId,taskId,publicationId:p.publicationId}
 expect(row(p.publicationId).path).toBe('outputs/result.md')
 await expect(io.verifiedPublicationPath(q)).resolves.toMatchObject({sha256:sha('ORIGINAL')})
 writeFileSync(output(),'MUTATED')
 await expect(io.verifiedPublicationPath(q)).rejects.toThrow('workspace_publication_target_changed')
 writeFileSync(output(),'ORIGINAL')
 renameSync(output(),output('saved.md'));writeFileSync(output(),'ORIGINAL')
 await expect(io.verifiedPublicationPath(q)).rejects.toThrow('workspace_publication_target_changed')
 renameSync(output('saved.md'),output())
 await expect(io.verifiedPublicationPath(q)).resolves.toMatchObject({sha256:sha('ORIGINAL')})
 renameSync(join(workspace,'outputs'),join(workspace,'previous'))
 mkdirSync(join(workspace,'outputs'),{mode:0o700});linkSync(join(workspace,'previous','result.md'),output())
 await expect(io.verifiedPublicationPath(q)).rejects.toThrow('workspace_publication_target_changed')
 expect(count('task_acceptances')).toBe(0)
 expect(count('ops_operations')).toBe(1)
})
it('does not project a prior session onto a newly bound display',async()=>{
 const p=await preview('SOURCE')
 await io.confirmPublication(agree(p))
 new AssistantIdentity(db).rebind({sessionId,targetSessionId:'new-session',expectedRevision:1,requestKey:'change-display',cutoff:0})
 const q={taskId,sessionId:'new-session',publicationId:p.publicationId}
 expect(new DockDataService(db).receipts(q).receipts.find(r=>r.id===p.publicationId)?.path).toBeUndefined()
 await expect(io.verifiedPublicationPath(q)).rejects.toThrow()
 await expect(io.verifiedPublicationPath({...q,sessionId})).rejects.toThrow()
})
it('does not inherit an applied original across a restore generation',async()=>{
 const p=await preview('ORIGINAL')
 await io.confirmPublication(agree(p))
 db.writeTx(t=>t.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1 WHERE singleton=1').run())
 expect(row(p.publicationId).path).toBeUndefined()
 await expect(io.verifiedPublicationPath({...base,publicationId:p.publicationId})).rejects.toThrow()
})
