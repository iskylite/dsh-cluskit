import {OpsUiRemote} from '../packages/plugin-ops-ui/src/index.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import * as Rsi from '../packages/plugin-rsi-eval/src/index.ts'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'


const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {writeFileSync,renameSync,lstatSync,chmodSync,linkSync} from 'node:fs'
for(const mode of ['source-missing','source-duplicate','source-prepared','source-digest','source-after-preview','source-after-apply','fresh','bare','rebind','drift','missing-claim','closed-wait','control','wrong-path-key','wrong-operation',
 'wrong-generation','late-claim','late-control','late-wait','extra-wait','bad-scope','dispatched','late-file','late-body','late-dir','late-binding',
 'late-mode','late-dir-mode','late-link','lost-response','no-stage','bad-stage','prepared','quarantine'] as const)
it('original publication reconciliation owner boundary: '+mode,async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-m8-remote-')))
 const nativeWorkspace=join(home,'selected-workspace'),decoy=join(home,'workspace')
 for(const root of [nativeWorkspace,decoy])mkdirSync(join(root,'materials'),{mode:0o700,recursive:true})
 const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',req),ctx=new Context()
 const llm=await load('@deepseek-ai/dsh-llm')
 const [sessionData,sessionTypes]=await Promise.all([load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-session')])
 let detach:(()=>void)|undefined
 try{
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway','dsh-session-store','dsh-session-projection','dsh-system-prompt','dsh-fs-local'])
   await ctx.plugin((await load('@deepseek-ai/'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-working-directory')).default,{defaultDirectory:decoy})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:join(home,'fixture-search.db')})
  await ctx.plugin(llm.default)
  await ctx.plugin(Ops)
  await ctx.plugin(Rsi)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',req)
  const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.rsi',method,args:{request}})
  const sid=sessionTypes.SessionId('rsi-owned-session'),data=new sessionData.ArraySessionData({
   header:sessionTypes.buildSessionHeader(sid,{cwd:nativeWorkspace}),events:[],inheritedEventCount:sessionTypes.SessionLogOffset(0),
  },ctx.sessionData)
  const session=ctx.sessions.prepare(data,{mode:'create'})
  detach=ctx.sessions.enter(session);ctx.sessions.announce(session)
  new Ops.AssistantIdentity(ctx.cluskitDb).bind(sid)

  const taskId=ctx.cluskitDb.tasks.createTask(sid,'收据')
  const common={taskId,expectedRevision:1},text=(mode==='source-after-apply'?'x'.repeat(9015):'')+'中文原件\r\n',sha256=createHash('sha256').update(text).digest('hex')
  const db:Ops.OpsStore=ctx.cluskitDb
  const a=await send('stageArtifact',{...common,filename:'result.md',text,requestKey:'first'})
  if(mode.startsWith('source-')){
   const preview=()=>send('previewPublication',{...common,artifactId:a.artifactId,targetRelPath:'outputs/result.md',requestKey:'fixture-preview'})
   if(mode==='source-after-apply'){
    const p=await preview()
    await send('confirmPublication',{publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null})
    const path=join(nativeWorkspace,'outputs/result.md')
    expect(lstatSync(path).size).toBe(9029)
    db.writeTx(tx=>tx.prepare("UPDATE rsi_workspace_requests SET generation=generation+1 WHERE request_key='first'").run())
    await expect(send('verifyAcceptance',{...common,publicationIds:[p.publicationId],requestKey:'accept'})).rejects.toThrow('workspace_artifact_source_changed')
    expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM task_acceptances').get()!.n)).toBe(0)
    expect(db.readTx(tx=>tx.prepare('SELECT status FROM publications WHERE id=?').get(p.publicationId)!.status)).toBe('applied')
    expect(lstatSync(path).size).toBe(9029)
    return
   }
   const p=mode==='source-after-preview'?await preview():null
   db.writeTx(tx=>{
    if(mode==='source-duplicate')tx.prepare("INSERT INTO rsi_workspace_requests SELECT 'duplicate',action,input_digest,object_id,generation,state,created_at FROM rsi_workspace_requests WHERE request_key='first'").run()
    else if(mode==='source-prepared')tx.prepare("UPDATE rsi_workspace_requests SET state='prepared' WHERE request_key='first'").run()
    else if(mode==='source-digest')tx.prepare("UPDATE rsi_workspace_requests SET input_digest=? WHERE request_key='first'").run('0'.repeat(64))
    else tx.prepare("DELETE FROM rsi_workspace_requests WHERE request_key='first'").run()
   })
   await expect(p?send('confirmPublication',{publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null}):preview()).rejects.toThrow('workspace_artifact_source_changed')
   expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
   expect(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM publications').get()!.n)).toBe(p?1:0)
   expect(()=>lstatSync(join(nativeWorkspace,'outputs/result.md'))).toThrow(/ENOENT/)
   return
  }
  const p=await send('previewPublication',{...common,artifactId:a.artifactId,targetRelPath:'outputs/result.md',requestKey:'fixture-preview'})
  const pid=p.publicationId,request={publicationId:pid},op='publication:'+pid
  const unstaged=mode==='no-stage'||mode==='bad-stage'
  let writes=0
  const interrupted=new WorkspaceIO({readTx:db.readTx.bind(db),writeTx(fn){
    if(++writes===2&&unstaged)throw Error("fixture staging interrupted")
    if(writes===3||mode==='dispatched'&&writes===4)throw Error('synthetic fault after publish')
    return db.writeTx(fn)
  }},nativeWorkspace)
  await expect(interrupted.confirmPublication({...request,sessionId:sid,previewDigest:p.previewDigest,expectedOldSha256:null})).rejects.toThrow(unstaged?'fixture staging interrupted':'workspace_publication_outcome_unknown')
  const state=()=>db.readTx(tx=>tx.prepare(`SELECT p.status,o.effect_state AS effect,(w.closed_at IS NULL) AS waiting,(c.publication_id IS NOT NULL) AS claimed
    FROM publications p JOIN ops_operations o ON o.request_key=p.id JOIN ops_waits w ON w.operation_id=o.operation_id
    LEFT JOIN rsi_output_claims c ON c.publication_id=p.id WHERE p.id=?`).get(pid))
  if(unstaged){
   expect(state()).toEqual({status:'dispatched',effect:'prepared',waiting:1,claimed:1})
   // Missing/corrupt initial binding, without weakening the SQL immutability trigger.
   db.writeTx(tx=>{
    if(mode==='bad-stage')tx.prepare("UPDATE rsi_publication_bindings SET stage_identity='untrusted' WHERE publication_id=?").run(pid)
    tx.prepare("UPDATE ops_operations SET effect_state='dispatched' WHERE operation_id=?").run(op)
   })
  }
  const initial=unstaged||mode==='dispatched'?'dispatched':'unknown',undecided={status:initial,effect:initial,waiting:1,claimed:1}
  expect(state()).toEqual(undecided)
  const row=new DockDataService(db).receipts({sessionId:sid,taskId}).receipts.find(r=>r.id===pid)!
  expect(row.status).toBe(initial);expect(row.previewRef).toBeUndefined()
  const out=join(nativeWorkspace,'outputs','result.md')
  const binding={sessionId:sid,taskId,generation:1,bindingRevision:1,expectedRevision:1,expectedControlRevision:1,contractRevision:1,previewDigest:p.previewDigest,sha256}
  const ref={...request,...binding}
  const pkg='@cluskit/plugin-ops-ui',codec={mode:'src-json'},method='dockReceipts',namespace='cluskit.ui'
  ctx.provide('cluskitUi',{dock:new DockDataService(db)})
  ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:[{
    id:pkg+'#'+namespace+'/'+method,service:'cluskitUiRemote',namespace,method,invocation:{kind:'direct'},
    parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}]})
  await ctx.plugin({name:'fixture-ui',inject:['cluskitUi','cluskitDb','rsiEval','typert'],apply:async (child:any)=>{await child.plugin(OpsUiRemote)}})
  const list=(peer=owner,sessionId=sid)=>ctx.typertGateway.invoke({peer,namespace,method,args:{request:{sessionId,taskId}}})
  const listed=async(sessionId=sid)=>(await list(owner,sessionId)).receipts.find((r:{id:string})=>r.id===pid)
  await expect(list(guest)).rejects.toThrow(/access denied|ops_ui_owner_required/u)
  expect(row).not.toHaveProperty('reconcileRef')
  const item=await listed()
  expect(item).toEqual(unstaged?row:{...row,reconcileRef:ref})
  expect(JSON.stringify(item)).not.toMatch(/outputs|diff_json|中文原件|requestKey|stage_identity/u)
  const call=(q:object)=>send('reconcilePublication',q)
  await expect(send('reconcilePublication',ref,guest)).rejects.toThrow(/access denied|rsi_owner_required/u)
  expect(state()).toEqual(undecided)
  const loseClaim=()=>db.writeTx(tx=>tx.prepare('DELETE FROM rsi_output_claims WHERE publication_id=?').run(pid))
  const changeControl=()=>db.writeTx(tx=>tx.prepare('UPDATE tasks SET control_revision=control_revision+1 WHERE id=?').run(taskId))
  const closeWait=()=>db.writeTx(tx=>tx.prepare("UPDATE ops_waits SET closed_at=1,close_reason='fixture' WHERE operation_id=?").run(op))
  if(mode==='rebind')new Ops.AssistantIdentity(db).rebind({sessionId:sid,targetSessionId:'next-display',expectedRevision:1,requestKey:'rebind-fixture',cutoff:0})
  if(mode==='drift'){renameSync(out,join(nativeWorkspace,'outputs','previous.md'));writeFileSync(out,text,{mode:0o600})}
  if(mode==='missing-claim')loseClaim()
  if(mode==='closed-wait')closeWait()
  if(mode==='control')changeControl()
  if(mode==='wrong-path-key')db.writeTx(tx=>tx.prepare("UPDATE rsi_output_claims SET path_key='unrelated' WHERE publication_id=?").run(pid))
  if(mode==='wrong-operation')db.writeTx(tx=>tx.prepare("UPDATE ops_operations SET effect_state='failed' WHERE operation_id=?").run(op))
  if(mode==='wrong-generation')db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
  if(mode==='extra-wait')db.writeTx(tx=>tx.prepare("INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES('unrelated',?,'test','other',99)").run(op))
  if(mode==='prepared')db.writeTx(tx=>tx.prepare("UPDATE ops_operations SET effect_state='prepared' WHERE operation_id=?").run(op))
  if(mode==='quarantine')db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  let injected=false
  if(mode.startsWith('late-')){
   // Only the reconciliation writer receives a fault, never another Cordis
   // plugin's background commit. Keep the actual session's workspace and guards.
   const service:Rsi.RsiEval=ctx.rsiEval
   const resolve=service.workspaceForPublication.bind(service)
   vi.spyOn(service,'workspaceForPublication').mockImplementationOnce(async id=>{
    const io=await resolve(id)
    return new WorkspaceIO({readTx:io.store.readTx.bind(io.store),writeTx(fn){
     expect(injected).toBe(false);injected=true
     if(mode==='late-file'){renameSync(out,join(nativeWorkspace,'outputs','saved.md'));writeFileSync(out,text,{mode:0o600})}
     else if(mode==='late-body')writeFileSync(out,'edited by fixture')
     else if(mode==='late-mode')chmodSync(out,0o640)
     else if(mode==='late-dir-mode')chmodSync(join(nativeWorkspace,'outputs'),0o777)
     else if(mode==='late-link')linkSync(out,join(nativeWorkspace,'second.md'))
     else if(mode==='late-dir'){
      const old=join(nativeWorkspace,'previous'),orig=join(old,'result.md')
      renameSync(join(nativeWorkspace,'outputs'),old);mkdirSync(join(nativeWorkspace,'outputs'),{mode:0o700})
      renameSync(orig,out)
     }else if(mode==='late-binding')new Ops.AssistantIdentity(db).rebind({sessionId:sid,targetSessionId:'late-display',expectedRevision:1,requestKey:'late-fixture',cutoff:0})
     else if(mode==='late-claim')loseClaim()
     else if(mode==='late-control')changeControl()
     else closeWait()
     return io.store.writeTx(fn)
    }},io.workingDirectory,io.now,io.stillCurrent)
   })
  }
  const before=state(),inode=unstaged?null:lstatSync(out).ino
  const changes=()=>db.readTx(tx=>tx.prepare('SELECT total_changes() AS n').get()!.n)
  const start=changes()
  if(mode==='rebind'){
   await expect(list()).rejects.toThrow()
   expect(await listed('next-display')).not.toHaveProperty('reconcileRef')
  }
  if(['wrong-generation','missing-claim','control','wrong-path-key','wrong-operation','extra-wait','closed-wait','no-stage','bad-stage','prepared','quarantine'].includes(mode))
   expect(await listed()).not.toHaveProperty('reconcileRef')
  expect(changes()).toBe(start)
  if(mode==='lost-response'){
   const transport=async()=>{await call(item.reconcileRef);throw Error('reply dropped')}
   await expect(transport()).rejects.toThrow('reply dropped')
   const done=changes(),seen=await listed()
   expect(seen).toMatchObject({id:pid,sha256,status:'applied'})
   expect(seen).not.toHaveProperty('reconcileRef')
   expect(state()).toEqual({status:'applied',effect:'completed',waiting:0,claimed:0})
   expect(changes()).toBe(done)
  }else if(mode==='no-stage'||mode==='bad-stage'){
   expect(await call(ref)).toEqual({...ref,state:'dispatched'})
   expect(state()).toEqual(undecided)
   expect(changes()).toBe(start)
  }else if(mode==='fresh'||mode==='dispatched'||mode==='drift'){
   const result=await call(item.reconcileRef)
   expect(result).toEqual({...ref,state:mode==='drift'?'unknown':'applied'})
   expect(state()).toEqual(mode==='drift'?undecided:{status:'applied',effect:'completed',waiting:0,claimed:0})
   if(mode==='drift')expect(changes()).toBe(start)
   const at=changes()
   expect(await call(ref)).toEqual(result)
   expect(changes()).toBe(at)
   await expect(call({...ref,sha256:'b'.repeat(64)})).rejects.toThrow()
   expect(changes()).toBe(at)
  }else if(mode==='bad-scope'){
   for(const key of Object.keys(ref)){
    const input:Record<string,unknown>={...ref}
    const v=input[key];delete input[key]
    await expect(call(input)).rejects.toThrow()
    await expect(call({...input,[key]:typeof v==='number'?v+1:'a'.repeat(64)})).rejects.toThrow()
   }
   for(const extra of ['requestKey','recipient','send','owner','path','download','force'])await expect(call({...ref,[extra]:true})).rejects.toThrow()
   expect(changes()).toBe(start)
  }else{
   await expect(call(mode==='bare'?request:ref)).rejects.toThrow()
   if(mode==='rebind')await expect(call({...ref,sessionId:'next-display',bindingRevision:2})).rejects.toThrow()
   if(mode.startsWith('late-')){
    expect(injected).toBe(true)
    expect(state()).toEqual({...undecided,claimed:mode==='late-claim'?0:1,waiting:mode==='late-wait'?0:1})
   }else{
    expect(state()).toEqual(before)
    expect(changes()).toBe(start)
   }
  }
  if(unstaged)expect(()=>lstatSync(out)).toThrow(/ENOENT/);else if(mode==='late-file')expect(lstatSync(out).ino).not.toBe(inode);else expect(lstatSync(out).ino).toBe(inode)
  expect(db.readTx(tx=>tx.prepare('SELECT count(*) AS n FROM ops_operations').get()!.n)).toBe(1)
 }finally{
  vi.restoreAllMocks();detach?.();await ctx.fiber.dispose()
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
  rmSync(home,{recursive:true,force:true})
 }
},15_000)
