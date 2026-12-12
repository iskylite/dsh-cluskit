import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {RsiEval} from '../packages/plugin-rsi-eval/src/index.ts'
import {ReplayEval} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {selectContext} from '../packages/plugin-rsi-eval/src/context-selection.ts'
import {sessionWorkspaceRoot} from '../packages/plugin-rsi-eval/src/material-source.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const from=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url)),dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json')),
 base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const provider='logical-rsi-fixture',model='bounded',A='logical-display-a',B='logical-display-b'
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-rsi-logical-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const roots=new Map([[A,join(home,'cluskit/workspaces/original')],[B,join(home,'cluskit/workspaces/replacement')]])
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm'),sessions=await load('@deepseek-ai/dsh-session')
 const handles:any[]=[];let replay:ReplayEval|undefined
 cleanup.push(async()=>{replay?.close();for(const handle of handles.reverse())await handle.dispose();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})
 const requests:any[]=[],options:{stream?:(o:any)=>AsyncIterable<any>}={}
 class Adapter extends llm.LlmAdapter{
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:65536},defaultMaxTokens:128}}
  async *stream(o:any){requests.push(o);if(options.stream){yield*options.stream(o);return}
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:'bounded fixture response'}
   yield {type:'block-end',index:0,block:{type:'text',text:'bounded fixture response'}}
   yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Logical assistant private scope acceptance'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'));await ctx.plugin(Ops)
 for(const root of roots.values()){mkdirSync(join(root,'materials'),{recursive:true,mode:0o700});mkdirSync(join(root,'outputs'),{mode:0o700})}
 ctx.llm.registerAdapter([provider],new Adapter())
 const store=ctx.cluskitDb,identity=store.assistantIdentity!,runtime=store.runtime!
 identity.bind(A);store.writeTx((tx:any)=>seedPolicy(tx,{provider,model},Date.now()))
 runtime.configure({sessionId:A,expectedRevision:1,requestKey:'limits',modelSlots:1,maxResident:2,maxCalls:8,maxTokens:131072})
 const rows=(sql:string,...args:any[])=>store.readTx((tx:any)=>tx.prepare(sql).all(...args))
 const manifest=installManifest(ctx,session=>join(roots.get(session.id)??String(session.header.cwd),'materials'),{fixtureRoutes:[provider]})
 const ios=new Map([...roots].map(([sid,root])=>[sid,new WorkspaceIO(store,root)]))
 replay=new ReplayEval(store,async()=>{throw Error('unused_fixture_eval')},join(home,'skills-private'))
 const rsi=new RsiEval(store,replay,async()=>null,manifest,sid=>ios.get(sid)!,async sid=>ios.get(sid)!)
 async function agent(sid:string,claim?:Ops.WorkerClaim,epoch?:Ops.RouterEpochRef){
  const handle=await ctx.agents.create({sessionId:sid,meta:{cwd:roots.get(sid)??roots.get(B)},agentOptions:{provider,model,maxTokens:128},setup:(scope:any,subject:any)=>{
   scope.tools.restrict({allow:[]})
   if(claim)scope.effect(()=>manifest.registerWorker(subject,claim,{beforeWire:async()=>{
    await ctx.sessions.flush(subject.session)
    const events=await subject.session.readEvents()
    for(const d of runtime.deliveries(claim)){const event=events.find((e:any)=>e.type==='user/message'&&e.data.id===d.messageId)
     if(event){runtime.markDelivered(claim,d.messageId,Number(event.seq));runtime.markIncluded(claim,d.messageId,event.data.turn??1)}
    }
   }}))
   if(epoch)scope.effect(()=>manifest.registerRouter(subject,epoch,{beforeWire:async()=>{
    await ctx.sessions.flush(subject.session)
    const context=store.router!.context(epoch),batch=context.batches.find((entry:any)=>entry.batchId===context.currentBatchId)
    if(!batch)return
    const event=(await subject.session.readEvents()).find((row:any)=>row.type==='user/message'&&row.data.id===batch.messageId)
    if(event){const ref={...epoch,...batch};store.router!.markDelivered(ref,Number(event.seq));store.router!.markIncluded(ref,event.data.turn??1)}
   }}))
   return {commit(){if(claim)runtime.assertCurrent(claim);if(epoch)store.router!.assertCurrent(epoch)}}
  }});handles.push(handle);return handle
 }
 const old=await agent(A),target=await agent(B)
 const prompt=async(subject:any,content:string,id=randomUUID())=>{subject.followup({id:llm.MessageId(id),role:'user',source:{kind:'user'},content:[{type:'text',text:content}]});await subject.whenIdle()}
 const rebind=async()=>{await ctx.sessions.flush(old.agent.session);const events=await old.agent.session.readEvents();return identity.rebind({sessionId:A,targetSessionId:B,expectedRevision:1,requestKey:'logical-rebind',cutoff:Number(events.at(-1)?.seq??0)})}
 const task=(materialIds:string[]=[])=>{const admitted=store.assistantInbox!.admit({sessionId:A,clientMessageId:randomUUID(),content:'ORIGINAL_LOGICAL_TASK only its frozen material',materialIds});store.assistantInbox!.commit({sessionId:A,requestKey:randomUUID(),decisions:[{inputId:admitted.inputId,kind:'accept',title:'Frozen logical task'}]});return runtime.claimNext()!}
 const material=async(body='OWNED_A_MATERIAL',name='owned.txt')=>ios.get(A)!.admitMaterialBytes({sessionId:A,filename:name,bytes:Buffer.from(body),requestKey:randomUUID(),
  source:{kind:'native-file-upload',receiptId:randomUUID(),attachmentId:'sha256:'+sha(body),name,sha256:sha(body)}})
 return {ctx,home,roots,ios,store,identity,runtime,rows,manifest,rsi,requests,options,agent,old,target,prompt,rebind,task,material,sessions}
}

it('keeps one real Worker assignment and frozen native material valid across display replacement and a physical retry without refunding unknown budget',async()=>{
 const h=await fixture(),material=await h.material(),claim=h.task([material.materialId]),worker=await h.agent(claim.executionSessionId,claim)
 // Same snapshot leaf in B contains different bytes: source metadata must win.
 writeFileSync(join(h.roots.get(B)!,material.relPath),'WRONG_REPLACEMENT_BYTES',{mode:0o600})
 let rebound=false
 h.options.stream=async function*(){
  if(!rebound){rebound=true;await h.rebind();yield {type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'one scoped local retry'}}};return}
  yield {type:'usage',usage:{inputTokens:20,outputTokens:8}};yield {type:'finish',reason:{kind:'stop'}}
 }
 h.ctx.on('agent/request-error',(frame:any,next:any)=>frame.failure.code==='RATE_LIMIT'?{kind:'retry'}:next())
 const delivery=h.runtime.deliveries(claim)[0]!
 await h.prompt(worker.agent,delivery.content,delivery.messageId)
 expect(h.requests).toHaveLength(2);expect(h.requests.every(row=>row.sessionId===claim.executionSessionId)).toBe(true)
 const charges=h.rows('SELECT * FROM run_model_charges ORDER BY rowid')
 expect(charges.map((row:any)=>row.state)).toEqual(['unknown','known'])
 expect(charges.every((row:any)=>row.assignment_id===claim.assignmentId&&row.run_id===claim.runId&&row.fence===claim.fence)).toBe(true)
 expect(h.runtime.budget(claim)).toMatchObject({calls:2,unknown:1,reservedTokens:charges.reduce((sum:number,row:any)=>sum+row.reserved_tokens,0),callLimit:8})
 const before=h.runtime.budget(claim);h.runtime.recover();expect(h.runtime.budget(claim)).toEqual(before)
 expect(h.rows('SELECT session_id FROM tasks WHERE id=?',claim.taskId)).toEqual([{session_id:A}])
 expect(h.identity.current()).toMatchObject({displaySessionId:B,revision:2})
 // Stop the historical display: native file metadata remains sufficient.
 await h.old.dispose()
 const read=await h.rsi.readWorkerMaterial(claim,{materialId:material.materialId,limit:8192})
 expect(Buffer.from(read.contentBase64,'base64').toString()).toBe('OWNED_A_MATERIAL')
 expect(Buffer.from((await h.rsi.readMaterialChunk({materialId:material.materialId})).contentBase64,'base64').toString()).toBe('OWNED_A_MATERIAL')
 expect(h.manifest.workerContext(claim).refs[0]).toMatchObject({materialId:material.materialId,sourceDigest:expect.any(String)})
 expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:1})
})

it('lets the new display read exact historical material and contract scope but never promotes its ordinary preexisting Task or material',async()=>{
 const h=await fixture(),material=await h.material(),claim=h.task([material.materialId]),privateTask=h.store.tasks.createTask(B,'ORDINARY_B_TASK')
 // Negative historical ordinary material fixture; no execution success is manufactured.
 h.store.writeTx((tx:any)=>tx.prepare('INSERT INTO materials VALUES(?,?,?,?,?,?,?)').run('ordinary-b',B,'materials/private-b.txt','text/plain',10,sha('PRIVATE_B!'),1))
 writeFileSync(join(h.roots.get(B)!,'materials/private-b.txt'),'PRIVATE_B!',{mode:0o600})
 writeFileSync(join(h.roots.get(B)!,material.relPath),'WRONG_B_SAME_NAME',{mode:0o600})
 await h.rebind()
 const selected=await selectContext(h.store,{sessionId:B,taskId:claim.taskId,materialIds:[material.materialId]},join(h.roots.get(B)!,'materials'))
 expect(selected?.blocks.map(row=>row.text).join('\n')).toContain('OWNED_A_MATERIAL')
 expect(selected?.blocks.map(row=>row.text).join('\n')).not.toContain('WRONG_B_SAME_NAME')
 await expect(selectContext(h.store,{sessionId:B,taskId:privateTask},join(h.roots.get(B)!,'materials'))).rejects.toThrow('context_task_not_owned_by_session')
 expect((await selectContext(h.store,{sessionId:B,materialIds:['ordinary-b']},join(h.roots.get(B)!,'materials')))?.references.materials).toEqual([])
 await expect(h.rsi.readMaterialChunk({materialId:'ordinary-b'})).rejects.toThrow('material_scope_denied')
 expect(()=>h.ios.get(A)!.stageArtifact({sessionId:A,taskId:claim.taskId,expectedRevision:1,filename:'bad.txt',text:'old display write',requestKey:randomUUID()})).toThrow('workspace_owner_session_required')
 expect(await selectContext(h.store,{sessionId:A,taskId:claim.taskId})).toBeNull()
 expect(await selectContext(h.store,{sessionId:'unrelated',taskId:claim.taskId})).toBeNull()
})

it('keeps a registered Router epoch and its exact historical source batch sendable after display replacement',async()=>{
 const h=await fixture(),router=h.store.router!,epoch=router.ensureEpoch({sourceSessionId:A,modelRef:provider+'/'+model,policyRevision:1})
 const input=h.store.assistantInbox!.admit({sessionId:A,clientMessageId:randomUUID(),content:'FROZEN_ROUTER_BEFORE_DISPLAY_SWAP'})
 const batch=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content:'FROZEN_ROUTER_BEFORE_DISPLAY_SWAP'}]}})
 const subject=await h.agent(epoch.executionSessionId,undefined,epoch)
 await h.rebind();await h.prompt(subject.agent,batch.content,batch.messageId)
 expect(h.requests).toHaveLength(1)
 expect(JSON.stringify(h.requests[0].messages)).toContain('FROZEN_ROUTER_BEFORE_DISPLAY_SWAP')
 expect(h.requests[0].sessionId).toBe(epoch.executionSessionId)
 expect(h.rows('SELECT source_session_id FROM router_epochs WHERE epoch_id=?',epoch.epochId)).toEqual([{source_session_id:A}])
 expect(h.rows('SELECT epoch_id,batch_id,state FROM router_model_charges')).toEqual([{epoch_id:epoch.epochId,batch_id:batch.batchId,state:'known'}])
 expect(()=>router.assertCurrent(epoch)).not.toThrow()
 expect(h.manifest.modelSlots()).toEqual({active:0,queued:0,limit:1})
})

it('resolves legacy material in a real new-display native request from its historical source workspace, not the caller same-name file',async()=>{
 const h=await fixture(),io=h.ios.get(A)!,body='LEGACY_SOURCE_A_BYTES'
 writeFileSync(join(h.roots.get(A)!,'materials/legacy.txt'),body,{mode:0o600})
 const material=await io.admitMaterial({sessionId:A,relPath:'legacy.txt',requestKey:'legacy-material'})
 const claim=h.task([material.materialId])
 writeFileSync(join(h.roots.get(B)!,material.relPath),'WRONG_B_LEGACY_BYTES',{mode:0o600})
 await h.rebind()
 h.store.writeTx((tx:any)=>{
  tx.prepare("INSERT INTO task_turns(session_id,turn,task_id,control_revision,state) VALUES(?,1,?,1,'bound')").run(B,claim.taskId)
  tx.prepare('INSERT INTO rsi_turn_inputs VALUES(?,?,?,?,?,?)').run(B,1,claim.taskId,'[]',JSON.stringify([material.materialId]),Date.now())
 })
 await h.prompt(h.target.agent,'Read this exact historical contract material')
 expect(h.requests).toHaveLength(1)
 const payload=JSON.stringify(h.requests[0].messages)
 expect(payload).toContain(body);expect(payload).not.toContain('WRONG_B_LEGACY_BYTES')
 expect(h.rows('SELECT session_id FROM tasks WHERE id=?',claim.taskId)).toEqual([{session_id:A}])
})

it('keeps publication IO at the exact original Task directory, requires a fresh binding-scoped preview, and preserves control fences',async()=>{
 const h=await fixture(),taskId=h.store.tasks.createTask(A,'Publication scoped to original directory'),io=h.ios.get(A)!
 writeFileSync(join(h.roots.get(A)!,'outputs/result.txt'),'ORIGINAL_A',{mode:0o600})
 writeFileSync(join(h.roots.get(B)!,'outputs/result.txt'),'UNTOUCHED_B',{mode:0o600})
 const artifact=io.stageArtifact({sessionId:A,taskId,expectedRevision:1,filename:'result.txt',text:'NEW_A',requestKey:'artifact-a'})
 const old=await io.previewPublication({sessionId:A,taskId,expectedRevision:1,artifactId:artifact.artifactId,targetRelPath:'result.txt',requestKey:'preview-a'})
 await h.rebind()
 const originalIO=await h.rsi.workspaceForPublication(old.publicationId)
 expect(originalIO.workingDirectory).toBe(h.roots.get(A))
 await expect(originalIO.confirmPublication({sessionId:B,publicationId:old.publicationId,previewDigest:old.previewDigest,expectedOldSha256:old.expectedOldSha256})).rejects.toThrow('workspace_preview_binding_changed')
 originalIO.rejectPublication({sessionId:B,publicationId:old.publicationId,previewDigest:old.previewDigest})
 const freshIO=await h.rsi.workspaceForTask(taskId)
 const fresh=await freshIO.previewPublication({sessionId:B,taskId,expectedRevision:1,artifactId:artifact.artifactId,targetRelPath:'result.txt',requestKey:'preview-b'})
 await expect(freshIO.confirmPublication({sessionId:B,publicationId:fresh.publicationId,previewDigest:fresh.previewDigest,expectedOldSha256:fresh.expectedOldSha256})).resolves.toMatchObject({state:'applied'})
 expect(readFileSync(join(h.roots.get(A)!,'outputs/result.txt'),'utf8')).toBe('NEW_A')
 expect(readFileSync(join(h.roots.get(B)!,'outputs/result.txt'),'utf8')).toBe('UNTOUCHED_B')
 expect(h.rows('SELECT session_id FROM rsi_publication_bindings WHERE publication_id=?',fresh.publicationId)).toEqual([{session_id:A}])
 const next=freshIO.stageArtifact({sessionId:B,taskId,expectedRevision:1,filename:'result.txt',text:'NEVER_APPLIED',requestKey:'artifact-b'})
 expect(h.rows('SELECT session_id FROM artifacts WHERE artifact_id=?',next.artifactId)).toEqual([{session_id:A}])
 const pending=await freshIO.previewPublication({sessionId:B,taskId,expectedRevision:1,artifactId:next.artifactId,targetRelPath:'result.txt',requestKey:'pending-b'})
 h.store.tasks.control(taskId,'pause',1,'retain the control fence after rebind')
 await expect(freshIO.confirmPublication({sessionId:B,publicationId:pending.publicationId,previewDigest:pending.previewDigest,expectedOldSha256:pending.expectedOldSha256})).rejects.toThrow('workspace_task_revision_conflict')
 expect(readFileSync(join(h.roots.get(A)!,'outputs/result.txt'),'utf8')).toBe('NEW_A')
})

it('keeps retired display ordinary native history and an unrelated Session free of private context after a real bind switch',async()=>{
 const h=await fixture(),marker='PRIVATE_OLD_DISPLAY_HISTORY_'+randomUUID()
 await h.prompt(h.old.agent,marker)
 expect(JSON.stringify(h.requests[0].messages)).toContain(marker)
 await h.rebind()
 await h.prompt(h.old.agent,'PUBLIC_POST_REBIND')
 expect(h.requests).toHaveLength(2)
 expect(JSON.stringify(h.requests[1].messages)).not.toContain(marker)
 const unrelated=await h.agent('ordinary-unrelated')
 await h.prompt(unrelated.agent,'PUBLIC_UNRELATED')
 expect(h.requests).toHaveLength(3)
 const raw=JSON.stringify(h.requests[2].messages)
 for(const secret of [marker,'cluskit-ops-context','cluskit-worker-context','cluskit-router-context'])expect(raw).not.toContain(secret)
})

it('uses the last durable workspace-root/change before a legacy header and refuses a selected remote environment',async()=>{
 const h=await fixture(),event={seq:h.sessions.SessionSeq(1),time:Date.now(),type:'workspace-root/change' as const,data:{cwd:h.roots.get(A)!}}
 const log={session:{...h.old.agent.session.header,cwd:h.roots.get(B)!},events:[event]}
 expect(sessionWorkspaceRoot(log)).toBe(h.roots.get(A))
 expect(()=>sessionWorkspaceRoot({...log,events:[{...event,data:{...event.data,environment:{id:'remote',cwd:'/remote'}}}]})).toThrow('local_session_workspace_unavailable')
})
