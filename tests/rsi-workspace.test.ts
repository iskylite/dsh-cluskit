import {afterEach,beforeEach,expect,it} from 'vitest'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,symlinkSync,realpathSync,renameSync,rmSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {selectContext} from '../packages/plugin-rsi-eval/src/context-selection.ts'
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
const results=()=>db.readTx(t=>t.prepare('SELECT status,updated_at FROM publications ORDER BY rowid').all())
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
it('admits exactly hashed owner material into stable immutable snapshot and uses that same approved source in context',async()=>{
 const path=join(workspace,'materials','note.md'),body='保留本轮原始文件；本地参数仅供参考。\n'
 writeFileSync(path,body,{mode:0o600})
 const q={sessionId,relPath:'materials/note.md',requestKey:'material-1',expectedSha256:sha(body)}
 const material=await io.admitMaterial(q)
 expect(material).toMatchObject({injectable:true,sha256:sha(body),sizeBytes:Buffer.byteLength(body)})
 expect(await io.admitMaterial(q)).toEqual(material)
 writeFileSync(path,'外部后来修改原始文件')
 const chunk=await io.readMaterialChunk({sessionId,materialId:material.materialId})
 expect(Buffer.from(chunk.contentBase64,'base64').toString()).toBe(body)
 const selected=await selectContext(db,{sessionId,materialIds:[material.materialId]},join(workspace,'materials'))
 expect(selected?.blocks.find(b=>b.kind==='附带资料')?.text).toContain('保留本轮原始文件')
 expect(selected?.references.materials[0]?.sha256).toBe(sha(body))
 expect(count('materials')).toBe(1)
})
it('large material stays chunk-only; invalid UTF-8, oversized files, paths and cross-session reads stay out',async()=>{
 const materialPath=join(workspace,'materials'),large=Buffer.from('简'.repeat(20000))
 writeFileSync(join(materialPath,'large.txt'),large)
 const material=await io.admitMaterial({sessionId,relPath:'large.txt',requestKey:'large'})
 const chunk=await io.readMaterialChunk({sessionId,materialId:material.materialId,offset:32767,limit:2907})
 expect(Buffer.from(chunk.contentBase64,'base64')).toEqual(large.subarray(32767,32767+2907))
 expect(material.injectable).toBe(false)
 expect((await selectContext(db,{sessionId,materialIds:[material.materialId]},materialPath))?.references.materials).toEqual([])
 await expect(io.readMaterialChunk({sessionId:'ordinary',materialId:material.materialId})).rejects.toThrow('workspace_owner_session_required')
 writeFileSync(join(materialPath,'bad.txt'),Buffer.from([0xff]));writeFileSync(join(materialPath,'too-big.txt'),Buffer.alloc(10*1024*1024+1,0x61))
 symlinkSync(join(materialPath,'large.txt'),join(materialPath,'link.txt'))
 for(const path of ['bad.txt','too-big.txt','link.txt','../owner.txt','/etc/passwd']){
  await expect(io.admitMaterial({sessionId,relPath:path,requestKey:'not-'+path.replace(/[^a-z]/g,'x')})).rejects.toThrow()
 }
 expect(count('materials')).toBe(1)
})
it('immutable artifact preview does not write; exact confirmation and SHA reread complete one owner output and acceptance',async()=>{
 const p=await preview('原始结果\n')
 expect(p).toMatchObject({state:'pending',expectedOldSha256:null,diff:{kind:'create',after:'原始结果\n'},expiresAt:now+86400000})
 expect(existsSync(output())).toBe(false)
 expect(count('artifacts')).toBe(1)
 expect(await io.confirmPublication(agree(p))).toMatchObject({state:'applied'})
 expect(readFileSync(output(),'utf8')).toBe('原始结果\n')
 expect(await io.confirmPublication(agree(p))).toMatchObject({state:'applied'})
 const a=await io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'accept',note:'查验原件'})
 expect(a.verifiedOutputSha256).toBe(sha('原始结果\n'))
 expect((await io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'accept',note:'查验原件'})).acceptanceId).toBe(a.acceptanceId)
 expect(db.readTx(t=>t.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)?.status)).toBe('completed')
 expect(db.readTx(t=>t.prepare('SELECT effect_state FROM ops_operations WHERE kind=\'publication\'').get()?.effect_state)).toBe('completed')
 expect(count('rsi_acceptance_outputs')).toBe(1)
})
it.each([false,true])('rejects same bytes on a replacement inode, including original-key revalidation (accepted=%s)',async accepted=>{
 const p=await preview('同内容，不同原件');await io.confirmPublication(agree(p))
 const q={...base,publicationIds:[p.publicationId],requestKey:'accept-inode'}
 if(accepted)await io.verifyAcceptance(q)
 // Create while the first inode is still alive to rule out immediate inode reuse.
 writeFileSync(output('replacement.md'),'同内容，不同原件');renameSync(output('replacement.md'),output())
 await expect(io.verifyAcceptance(q)).rejects.toThrow('workspace_acceptance_output_changed')
 expect(count('task_acceptances')).toBe(accepted?1:0)
 expect(count('rsi_acceptance_outputs')).toBe(accepted?1:0)
 expect(count('ops_operations')).toBe(1)
 expect(db.readTx(t=>t.prepare('SELECT status FROM tasks WHERE id=?').get(taskId)?.status)).toBe(accepted?'completed':'active')
})
it('accepts only the latest approved publication after an authorized replacement with identical bytes',async()=>{
 const p=await preview('同一份内容');await io.confirmPublication(agree(p))
 const next=await preview('同一份内容','approved-again')
 expect(next.diff.kind).toBe('unchanged')
 await io.confirmPublication(agree(next))
 await expect(io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'stale-id'})).rejects.toThrow('workspace_acceptance_requires_latest_outputs')
 const a=await io.verifyAcceptance({...base,publicationIds:[next.publicationId],requestKey:'new-id'})
 expect(a.outputs).toEqual([{publicationId:next.publicationId,path:'outputs/result.md',sha256:sha('同一份内容')}])
 expect(count('task_acceptances')).toBe(1)
})
it('accepts the original publication after the exact parked file is restored on failed replacement',async()=>{
 const p=await preview('已批准原件');await io.confirmPublication(agree(p))
 const next=await preview('被拒的新版本','replacement')
 let current=true
 const switching=new WorkspaceIO({
  writeTx:db.writeTx.bind(db),
  readTx(fn){const result=db.readTx(fn);if(!existsSync(output()))current=false;return result},
 },workspace,()=>now,()=>current)
 await expect(switching.confirmPublication(agree(next))).rejects.toThrow('workspace_root_changed')
 expect(results().map(r=>r.status)).toEqual(['applied','rejected'])
 expect((await io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'restored'})).verifiedOutputSha256).toBe(sha('已批准原件'))
})
it('does not infer an output identity from bytes when an applied record lacks its staging witness',async()=>{
 const p=await preview('缺少身份记录')
 // A restored, incomplete ledger can have a final status and bytes but no bound inode.
 writeFileSync(output(),'缺少身份记录')
 db.writeTx(tx=>tx.prepare("UPDATE publications SET status='applied' WHERE id=?").run(p.publicationId))
 await expect(io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'no-witness'})).rejects.toThrow('workspace_acceptance_output_changed')
 expect(count('task_acceptances')).toBe(0);expect(count('ops_operations')).toBe(0)
})
it('stale expected old SHA, expiry, digest tamper, symlink and cross-session confirmations never overwrite bytes',async()=>{
 writeFileSync(output(),'原值')
 const p=await preview('新值')
 expect(p).toMatchObject({state:'pending',expectedOldSha256:sha('原值'),diff:{kind:'replace',before:'原值',after:'新值'}})
 writeFileSync(output(),'第三方修改')
 await expect(io.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_target_changed')
 expect(readFileSync(output(),'utf8')).toBe('第三方修改')
 const p2=await preview('最终值','later')
 await expect(io.confirmPublication({...agree(p2),previewDigest:'e'.repeat(64)})).rejects.toThrow('workspace_preview_binding_changed')
 await expect(io.confirmPublication({...agree(p2),sessionId:'ordinary'})).rejects.toThrow('workspace_owner_session_required')
 now+=86400001;await expect(io.confirmPublication(agree(p2))).rejects.toThrow('workspace_publication_expired')
 now-=86400001
 rmSync(output());const untouched=join(workspace,'materials','separate.txt');writeFileSync(untouched,'隔离')
 symlinkSync(untouched,output())
 await expect(io.confirmPublication(agree(p2))).rejects.toThrow('unsafe_workspace_file')
 expect(readFileSync(untouched,'utf8')).toBe('隔离')
 expect(count('ops_operations')).toBe(0)
})
it('overwrite uses the last exact file, retains original approval receipts and checks the entire latest output set at acceptance',async()=>{
 writeFileSync(output(),'前文\nold\n结尾')
 const p=await preview('前文\nnew\n结尾')
 expect(p.diff).toMatchObject({prefixLines:1,suffixLines:1,before:'old',after:'new'})
 const q=await preview('另一件最终成果','other','outputs/other.md')
 await io.confirmPublication(agree(p));await io.confirmPublication(agree(q))
 await expect(io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'wrong-subset'})).rejects.toThrow('workspace_acceptance_requires_latest_outputs')
 writeFileSync(output('other.md'),'外部篡改')
 await expect(io.verifyAcceptance({...base,publicationIds:[p.publicationId,q.publicationId],requestKey:'tampered'})).rejects.toThrow('workspace_acceptance_output_changed')
 expect(count('task_acceptances')).toBe(0)
 writeFileSync(output('other.md'),'另一件最终成果')
 const final=await io.verifyAcceptance({...base,publicationIds:[q.publicationId,p.publicationId],requestKey:'verified'})
 expect(final.outputs.map(o=>o.path).sort()).toEqual(['outputs/other.md','outputs/result.md'])
 expect(count('rsi_acceptance_outputs')).toBe(2)
})
function secondOutputTask(){
 const other={...base,taskId:'other-task'}
 db.writeTx(t=>t.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES(?,?,'general','另一个任务','active','queued',?,?)").run(other.taskId,sessionId,now,now))
 const a=io.stageArtifact({...other,filename:'result.md',text:'另一个任务的结果',requestKey:'other-task-stage'})
 return {...other,artifactId:a.artifactId,targetRelPath:'outputs/result.md',requestKey:'other-task-preview'}
}
it('another task cannot preview or overwrite an applied same-name output after its transient claim is released',async()=>{
 const p=await preview('第一份成果');await io.confirmPublication(agree(p))
 await io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'first-accept'})
 expect(count('rsi_output_claims')).toBe(0)
 const other=secondOutputTask()
 await expect(io.previewPublication(other)).rejects.toThrow('workspace_publication_target_owned')
 await expect(io.previewPublication({...other,targetRelPath:'RESULT.md'})).rejects.toThrow('workspace_publication_target_owned')
 expect(readFileSync(output(),'utf8')).toBe('第一份成果')
 expect(count('publications')).toBe(1);expect(count('ops_operations')).toBe(1)
 const different=await io.previewPublication({...other,targetRelPath:'other.md'})
 await io.confirmPublication(agree(different))
 const root=join(home,'second-workspace');mkdirSync(root,{mode:0o700})
 const independent=new WorkspaceIO(db,root,()=>now)
 const separate=await independent.previewPublication({...other,requestKey:'independent-workspace'})
 await independent.confirmPublication(agree(separate))
 expect(readFileSync(join(root,'outputs','result.md'),'utf8')).toBe('另一个任务的结果')
 expect(readFileSync(output(),'utf8')).toBe('第一份成果')
})
it('a pending preview must recheck same-name ownership in the claim transaction even after the winning file disappears',async()=>{
 const stale=await io.previewPublication(secondOutputTask())
 const winner=await preview('已抢先完成');await io.confirmPublication(agree(winner))
 renameSync(output(),output('moved.md'))
 await expect(io.confirmPublication(agree(stale))).rejects.toThrow('workspace_publication_target_owned')
 expect(existsSync(output())).toBe(false);expect(readFileSync(output('moved.md'),'utf8')).toBe('已抢先完成')
 expect(results().map(r=>r.status)).toEqual(['pending','applied'])
 expect(count('ops_operations')).toBe(1);expect(count('rsi_output_claims')).toBe(0)
})
it('an unknown output cannot be reissued under a new key; only after original reconciliation can the owner replace it',async()=>{
 const one=await preview('原始版本');let writes=0
 const interrupted=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===3)throw Error('lost finalize');return db.writeTx(fn)}},workspace,()=>now)
 await expect(interrupted.confirmPublication(agree(one))).rejects.toThrow('workspace_publication_outcome_unknown')
 await expect(preview('新版本','revised')).rejects.toThrow('workspace_publication_target_busy')
 expect(count('publications')).toBe(1);expect(count('ops_operations')).toBe(1)
 expect((await io.reconcilePublication(actor,one.check)).state).toBe('applied')
 const next=await preview('新版本','revised')
 expect(next.expectedOldSha256).toBe(sha('原始版本'));await io.confirmPublication(agree(next))
 expect(readFileSync(output(),'utf8')).toBe('新版本')
})
it('unbound historical publications conservatively block their name but not unrelated destinations',async()=>{
 db.writeTx(t=>t.prepare("INSERT INTO publications VALUES(?,?,1,?,?,?,NULL,'applied',1,1,1)").run('legacy',taskId,'old-artifact','outputs/RESULT.md',sha('old')))
 await expect(preview('新内容')).rejects.toThrow('workspace_publication_target_unverified')
 expect((await preview('另一目标','elsewhere','other.md')).state).toBe('pending')
 expect(count('ops_operations')).toBe(0)
})
it('last writer check sees a same-name late legacy receipt beyond the first page without claiming the destination',async()=>{
 const pending=await preview('新内容','late','Équipe.md')
 let inject=true
 const racing=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){
  // The destination was absent at both preview and file inspection. A prior
  // writer commits its late receipt before our BEGIN IMMEDIATE.
  if(inject){
   inject=false
   db.writeTx(tx=>{
    const insert=tx.prepare("INSERT INTO publications VALUES(?,?,1,?,?,?,NULL,'applied',1,1,1)")
    for(let i=0;i<128;i++)insert.run('past-'+i,taskId,'previous','outputs/archive-'+i+'.md',sha('old'))
    insert.run('late-legacy',taskId,'previous','e\u0301quipe.md',sha('old'))
   })
  }
  return db.writeTx(fn)
 }},workspace,()=>now)
 await expect(racing.confirmPublication(agree(pending))).rejects.toThrow('workspace_publication_target_unverified')
 expect(existsSync(output('Équipe.md'))).toBe(false)
 expect(count('ops_operations')).toBe(0);expect(count('rsi_output_claims')).toBe(0)
 expect(results()[0]!.status).toBe('pending')
})
it('simulate lost SQLite finalize after filesystem publication; the original inode validates via lookup only, with no duplicate local write',async()=>{
 const p=await preview('只发布一次')
 let writes=0
 const crashing=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===3)throw Error('fault after fs publish');return db.writeTx(fn)}},workspace,()=>now)
 await expect(crashing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
 expect(results().map(r=>r.status)).toEqual(['unknown']);expect(count('rsi_output_claims')).toBe(1)
 expect(readFileSync(output(),'utf8')).toBe('只发布一次')
 await expect(io.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_not_pending')
 expect(await io.reconcilePublication(actor,p.check)).toMatchObject({state:'applied'})
 expect(count('ops_operations')).toBe(1);expect(count('rsi_output_claims')).toBe(0)
})
it('same bytes on a new inode are not enough to reconcile an uncertain write',async()=>{
 const p=await preview('必须和原写入物理身份一致')
 let writes=0
 const crashing=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===3)throw Error('fault after fs publish');return db.writeTx(fn)}},workspace,()=>now)
 await expect(crashing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
 writeFileSync(output('replacement.md'),'必须和原写入物理身份一致');rmSync(output())
 // A symlink with the same apparent contents must likewise stay unresolved.
 symlinkSync(output('replacement.md'),output())
 expect(await io.reconcilePublication(actor,p.check)).toMatchObject({state:'unknown'})
 await expect(io.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'blocked'})).rejects.toThrow('workspace_external_work_unsettled')
 expect(count('rsi_output_claims')).toBe(1)
})

it('a lost material-admission receipt recovers exactly the original snapshot by request key',async()=>{
 const origin=join(workspace,'materials','note.txt'),original='只保留获准快照'
 writeFileSync(origin,original,{mode:0o600});let writes=0
 const f=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===2)throw Error('material receipt lost');return db.writeTx(fn)}},workspace,()=>now)
 const q={sessionId,relPath:'note.txt',requestKey:'material-retry'}
 await expect(f.admitMaterial(q)).rejects.toThrow('material receipt lost')
 writeFileSync(origin,'不同内容，不能用此新内容重发')
 const receipt=await io.admitMaterial(q)
 expect(receipt.sha256).toBe(sha(original));expect(count('materials')).toBe(1)
})
it('a file arriving after the old version moved aside wins the atomic destination; the app must not clobber it',async()=>{
 writeFileSync(output(),'旧值');const p=await preview('不应覆盖抢先写入')
 let created=false
 const racing=new WorkspaceIO({writeTx:db.writeTx.bind(db),readTx(fn){
  const result=db.readTx(fn)
  if(!created&&!existsSync(output())){
   created=true;writeFileSync(output(),'来自外部的并发写入',{flag:'wx'})
  }
  return result
 }},workspace,()=>now)
 await expect(racing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
 expect(created).toBe(true);expect(readFileSync(output(),'utf8')).toBe('来自外部的并发写入')
 expect(await io.reconcilePublication(actor,p.check)).toMatchObject({state:'unknown'})
 expect(count('rsi_output_claims')).toBe(1)
})

it('the pinned kernel working directory rejects a redirected outputs parent after final DB authorization',async()=>{
 writeFileSync(output(),'原有档案');const p=await preview('无法写进其他位置')
 const outsider=join(home,'outside');mkdirSync(outsider,{mode:0o700})
 writeFileSync(join(outsider,'keep.txt'),'只读原样')
 let redirected=false
 const racing=new WorkspaceIO({writeTx:db.writeTx.bind(db),readTx(fn){
  const result=db.readTx(fn)
  if(!redirected&&!existsSync(output())){
   redirected=true
   renameSync(join(workspace,'outputs'),join(workspace,'old-outputs'))
   symlinkSync(outsider,join(workspace,'outputs'))
  }
  return result
 }},workspace,()=>now)
 await expect(racing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
 expect(redirected).toBe(true)
 expect(existsSync(join(outsider,'result.md'))).toBe(false)
 expect(readFileSync(join(outsider,'keep.txt'),'utf8')).toBe('只读原样')
 expect(count('rsi_output_claims')).toBe(1)
})

it('a root switch at the last pre-link permission check aborts confirmation and restores the exact old entry',async()=>{
 writeFileSync(output(),'旧工作区原件')
 const p=await preview('不应写入任一工作区')
 const other=join(home,'other'),otherOutput=join(other,'outputs','result.md')
 mkdirSync(join(other,'outputs'),{recursive:true,mode:0o700});writeFileSync(otherOutput,'新工作区原件')
 let active=workspace
 const switching=new WorkspaceIO({
  writeTx:db.writeTx.bind(db),
  readTx(fn){
   const result=db.readTx(fn)
   if(!existsSync(output()))active=other
   return result
  },
 },workspace,()=>now,()=>active===workspace)
 await expect(switching.confirmPublication(agree(p))).rejects.toThrow('workspace_root_changed')
 expect(active).toBe(other)
 expect(readFileSync(output(),'utf8')).toBe('旧工作区原件')
 expect(readFileSync(otherOutput,'utf8')).toBe('新工作区原件')
 expect(results().map(r=>r.status)).toEqual(['rejected'])
 expect(count('rsi_output_claims')).toBe(0)
})

it('scope changes block reconciliation and output acceptance before their durable commit',async()=>{
 const p=await preview('已经写入，回执尚未落库')
 let writes=0
 const crashing=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){if(++writes===3)throw Error('lost receipt');return db.writeTx(fn)}},workspace,()=>now)
 await expect(crashing.confirmPublication(agree(p))).rejects.toThrow('workspace_publication_outcome_unknown')
 const other=join(home,'other'),otherOutput=join(other,'outputs','result.md')
 mkdirSync(join(other,'outputs'),{recursive:true,mode:0o700});writeFileSync(otherOutput,'另一个工作区')
 let active=workspace
 const switching=new WorkspaceIO({
  readTx:db.readTx.bind(db),
  writeTx(fn){active=other;return db.writeTx(fn)},
 },workspace,()=>now,()=>active===workspace)
 await expect(switching.reconcilePublication(actor,p.check)).rejects.toThrow('workspace_root_changed')
 expect(results().map(r=>r.status)).toEqual(['unknown']);expect(count('rsi_output_claims')).toBe(1)
 expect(await io.reconcilePublication(actor,p.check)).toMatchObject({state:'applied'})
 active=workspace
 await expect(switching.verifyAcceptance({...base,publicationIds:[p.publicationId],requestKey:'not-accepted'})).rejects.toThrow('workspace_root_changed')
 expect(count('task_acceptances')).toBe(0)
 expect(readFileSync(output(),'utf8')).toBe('已经写入，回执尚未落库')
 expect(readFileSync(otherOutput,'utf8')).toBe('另一个工作区')
})

it('records an already committed effect in the old verified root even if the active root switched before the receipt',async()=>{
 const p=await preview('写入已经生效')
 const other=join(home,'other'),otherOutput=join(other,'outputs','result.md')
 mkdirSync(join(other,'outputs'),{recursive:true,mode:0o700});writeFileSync(otherOutput,'新工作区保留')
 let active=workspace,writes=0
 const switching=new WorkspaceIO({
  readTx:db.readTx.bind(db),
  writeTx(fn){if(++writes===3)active=other;return db.writeTx(fn)},
 },workspace,()=>now,()=>active===workspace)
 expect(await switching.confirmPublication(agree(p))).toMatchObject({state:'applied'})
 expect(active).toBe(other)
 expect(readFileSync(output(),'utf8')).toBe('写入已经生效')
 expect(readFileSync(otherOutput,'utf8')).toBe('新工作区保留')
 expect(count('rsi_output_claims')).toBe(0)
 await expect(switching.confirmPublication(agree(p))).rejects.toThrow('workspace_root_changed')
})
