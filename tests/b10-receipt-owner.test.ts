import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {readFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import * as Rsi from '../packages/plugin-rsi-eval/src/index.ts'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'


const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)

it('internal read uses current owner invocation, one read snapshot, no RPC payload',async()=>{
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
  const common={taskId,expectedRevision:1},text='中文原件\r\n',sha256=createHash('sha256').update(text).digest('hex')
  const stage=async(key:string)=>send('stageArtifact',{...common,filename:'result.md',text,requestKey:key})
  const a=await stage('first'),other=await stage('second')
  const publish=async(artifactId:string,key:string)=>{
   const p=await send('previewPublication',{...common,artifactId,targetRelPath:'outputs/'+key+'.md',requestKey:key})
   await send('confirmPublication',{publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null})
   return p.publicationId
  }
  const publicationId=await publish(a.artifactId,'one'),second=await publish(other.artifactId,'two')
  const {acceptanceId}=await send('verifyAcceptance',{...common,publicationIds:[publicationId,second],requestKey:'private-accept'})
  const ref={kind:'artifact' as const,sessionId:sid,taskId,acceptanceId,bindingRevision:1,generation:1,sha256,publicationId,artifactId:a.artifactId}
  const body=Buffer.from(text)
  const db:Ops.OpsStore=ctx.cluskitDb, inbox=db.assistantInbox!,runtime=db.runtime!
  db.writeTx(d=>d.exec("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)"))
  const input=inbox.admit({sessionId:sid,clientMessageId:crypto.randomUUID(),content:'本地只读原件'})
  const task=inbox.commit({sessionId:sid,requestKey:'intake',decisions:[{inputId:input.inputId,kind:'accept',title:'原件'}]}).results[0]!.taskId!
  db.writeTx(d=>d.prepare("UPDATE tasks SET completion_policy='manual_acceptance' WHERE id=?").run(task))
  const claim=runtime.claimNext()!
  expect(claim.taskId).toBe(task)
  for(const item of runtime.deliveries(claim)){
   if(item.state==='pending')runtime.markDelivered(claim,item.messageId,2)
   if(item.state!=='included')runtime.markIncluded(claim,item.messageId,1)
  }
  const output=runtime.storeResult(claim,crypto.randomUUID(),{kind:'ready',summary:'验'.repeat(3000)})
  runtime.applyResult(output.resultId);runtime.endAssignment(claim)
  runtime.accept({sessionId:sid,taskId:task,expectedRevision:1,expectedControlRevision:1,reportId:output.resultId,requestKey:'private-report'})
  const row=db.readTx(d=>d.prepare('SELECT t.id,z.body_hash,CAST(z.body_json AS BLOB) AS bytes FROM task_acceptances t,run_results z WHERE t.task_id=? AND z.result_id=?').get(task,output.resultId)!)
  const reportRef={kind:'report' as const,sessionId:sid,taskId:task,acceptanceId:String(row.id),bindingRevision:1,generation:1,sha256:String(row.body_hash),runId:claim.runId,reportId:output.resultId}
  const checks:string[]=[]
  const original=Rsi.RsiRemote.prototype.listBundles
  const spy=vi.spyOn(Rsi.RsiRemote.prototype,'listBundles').mockImplementation(function(this:Rsi.RsiRemote,q:unknown){
   const active=this.ctx,service=active.rsiEval
   const total=()=>service.store.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
   function read(change:object={},base:typeof ref|typeof reportRef=ref){
    const before=total(),watch=vi.spyOn(service.store,'readTx')
    try{return service.receiptOriginal(active,{...base,...change})}
    finally{
     const count=watch.mock.calls.length;watch.mockRestore()
     expect(count).toBe(active.invocation?.peer.principal.kind==='owner'?1:0)
     expect(total()).toBe(before)
    }
   }
   expect(active.invocation?.peer.principal.kind).toBe('owner')
   {
    expect(read()).toEqual(body)
    expect(()=>read({taskId:'no'})).toThrow('assistant_task_scope_denied')
    expect(read({},reportRef)).toEqual(Buffer.from(row.bytes as Uint8Array))
    for(const patch of [{reportId:'other'},{runId:'other'},{acceptanceId},{generation:2},{bindingRevision:2}])
     expect(()=>read(patch,reportRef)).toThrow('accepted_original_unavailable')
    expect(read({publicationId:second,artifactId:other.artifactId})).toEqual(body)
    for(const patch of [{artifactId:other.artifactId},{publicationId:second},{acceptanceId:'other'},{generation:2},{bindingRevision:2},{sha256:'0'.repeat(64)}])
     expect(()=>read(patch)).toThrow('accepted_original_unavailable')
    expect(()=>service.receiptOriginal(active,{...ref,requestKey:'forged'} as typeof ref)).toThrow('accepted_original_unavailable')
    checks.push('owner')
   }
   return original.call(this,q)
  })
  try{
   const normal=await send('listBundles',{})
   expect(JSON.stringify(normal)).not.toContain('中文原件')
   await expect(send('listBundles',{},guest)).rejects.toThrow('access denied (no-allow)')
   expect(checks).toEqual(['owner'])
   // The gateway did not enter the method for guests. Independently test the inner guard too.
   const service:Rsi.RsiEval=ctx.rsiEval
   const reads=vi.spyOn(service.store,'readTx')
   try{
    for(const selection of [ref,reportRef]){
     expect(()=>service.receiptOriginal({invocation:{peer:guest} as Parameters<typeof service.receiptOriginal>[0]['invocation']},selection)).toThrow('accepted_original_unavailable')
     expect(()=>service.receiptOriginal(ctx,selection)).toThrow('accepted_original_unavailable')
    }
    expect(reads).not.toHaveBeenCalled()
   }finally{reads.mockRestore()}
   await expect(send('receiptOriginal',ref)).rejects.toThrow()
  }finally{spy.mockRestore()}
  // Independent owner-only review. The byte-identical sibling is a
  // separate subject even if the same task acceptance signed both files.
  const {sessionId:_sid,taskId:_id,...fileSelection}=ref
  const {sessionId:_rsid,taskId:_rid,...reportSelection}=reportRef
  const channelId='channelA',recipientId='recipientB'
  const base={taskId,selection:fileSelection,purpose:'review',requestKey:'external-1',destination:{channelId,recipientId}}
  const counts=()=>db.readTx(d=>['ops_operations','publications','ops_outbox','action_mandates','assistant_projection_outbox','artifacts']
    .map(name=>d.prepare('SELECT count(*) n FROM '+name).get()!.n))
  const initial=counts(),reviewCount=()=>db.readTx(d=>d.prepare("SELECT count(*) n FROM action_owner_receipts WHERE kind GLOB 'external_review_*_v1'").get()!.n)
  const prepare='prepareExternalReview',confirm='confirmExternalReview',decide='decideExternalReview'
  expect(reviewCount()).toBe(0)
  for(const patch of [{sessionId:sid},{purpose:'download'},{destination:{channelId,recipientId:'https://bad'}},
    {selection:ref},{send:true},{selection:{...fileSelection,generation:2}}])
   await expect(send(prepare,{...base,...patch})).rejects.toThrow()
  await expect(send(prepare,base,guest)).rejects.toThrow()
  await expect(send(confirm,{...base,previewDigest:'unknown'})).rejects.toThrow()
  expect(reviewCount()).toBe(0)
  const preview=await send(prepare,base)
  expect(preview).toMatchObject({dispatchable:false,localOnly:true,destinationVerified:false,selection:fileSelection,sizeBytes:body.length})
  expect(JSON.stringify(preview)).not.toMatch(/private-accept|中文原件/)
  const first={...base,previewDigest:preview.previewDigest}
  await expect(send(decide,{...first,confirmationDigest:'unknown',decision:'approve'})).rejects.toThrow()
  await expect(send(confirm,first,guest)).rejects.toThrow()
  const confirmed=await send(confirm,first)
  expect(await send(confirm,first)).toEqual(confirmed)
  const decision={...first,confirmationDigest:confirmed.confirmationDigest,decision:'approve'}
  await expect(send(decide,decision,guest)).rejects.toThrow()
  for(const patch of [{destination:{channelId,recipientId:'recipientC'}},{destination:{channelId:'channelC',recipientId}},
    {purpose:'handoff'},{selection:{...fileSelection,artifactId:other.artifactId,publicationId:second}},
    {selection:{...fileSelection,bindingRevision:2}},{requestKey:'external-2'},{confirmationDigest:preview.previewDigest}])
   await expect(send(decide,{...decision,...patch})).rejects.toThrow()
  expect(reviewCount()).toBe(2)
  const approved=await send(decide,decision)
  expect(approved).toMatchObject({decision:'approve',dispatchable:false})
  expect(await send(decide,decision)).toEqual(approved)
  await expect(send(decide,{...decision,decision:'reject'})).rejects.toThrow()
  expect(reviewCount()).toBe(3)
  const secondReview={...base,taskId:task,selection:reportSelection,requestKey:'external-2'}
  const next=await send(prepare,secondReview)
  expect(next.sizeBytes).toBe(9029)
  const stage2={...secondReview,previewDigest:next.previewDigest}
  const verified2=await send(confirm,stage2)
  const denied={...stage2,confirmationDigest:verified2.confirmationDigest,decision:'reject'}
  expect(await send(decide,denied)).toMatchObject({decision:'reject',dispatchable:false})
  await expect(send(decide,{...denied,decision:'approve'})).rejects.toThrow()
  expect(reviewCount()).toBe(6)
  expect(counts()).toEqual(initial)
  // This is a distinct owner command. Neither acceptance nor download stages anything.
  const {sessionId:_session,taskId:_task,...selection}=reportRef
  const bytes=Buffer.from(row.bytes as Uint8Array)
  const selectionRequest={taskId:task,expectedRevision:1,filename:'report.json',requestKey:'exact',reportRef:selection}
  const count=()=>db.readTx(d=>d.prepare('SELECT count(*) n FROM artifacts WHERE task_id=?').get(task)!.n)
  expect(bytes.length).toBe(9029)
  await expect(send('stageArtifact',selectionRequest,guest)).rejects.toThrow()
  for(const invalid of [{...selectionRequest,text:'injected'},{...selectionRequest,reportRef},{...selectionRequest,filename:'report.md'},
    {...selectionRequest,reportRef:{...selection,reportId:'unknown'}},{...selectionRequest,taskId},{...selectionRequest,reportRef:{...selection,generation:2}},
    {...selectionRequest,reportRef:{...selection,kind:'artifact'}},{...selectionRequest,reportRef:{...selection,requestKey:'private-report'}}])
    await expect(send('stageArtifact',invalid)).rejects.toThrow()
  expect(count()).toBe(0)
  const result=await send('stageArtifact',selectionRequest)
  expect(result).toEqual({artifactId:expect.any(String),filename:'report.json',sha256:selection.sha256,sizeBytes:9029,taskRevision:1})
  expect(await send('stageArtifact',selectionRequest)).toEqual(result)
  expect(count()).toBe(1)
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM publications WHERE task_id=?').get(task)!.n)).toBe(0)
  const path=join(nativeWorkspace,'outputs/report.json')
  expect(()=>readFileSync(path)).toThrow(/ENOENT/)
  const p=await send('previewPublication',{taskId:task,expectedRevision:1,artifactId:result.artifactId,
    targetRelPath:'outputs/report.json',requestKey:'approve-preview'})
  expect(()=>readFileSync(path)).toThrow(/ENOENT/)
  await expect(send(decide,denied)).rejects.toThrow()
  await send('confirmPublication',{publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null})
  expect(readFileSync(path)).toEqual(bytes)
  const signed=await send('verifyAcceptance',{taskId:task,expectedRevision:1,publicationIds:[p.publicationId],requestKey:'file-signature'})
  const verified={...ref,taskId:task,acceptanceId:signed.acceptanceId,sha256:selection.sha256,
    artifactId:result.artifactId,publicationId:p.publicationId}
  const caller={invocation:{peer:owner} as Parameters<Rsi.RsiEval['receiptOriginal']>[0]['invocation']}
  expect(ctx.rsiEval.receiptOriginal(caller,verified)).toEqual(bytes)
  db.writeTx(d=>d.prepare("UPDATE task_acceptances SET note='changed' WHERE id=?").run(selection.acceptanceId))
  expect(()=>ctx.rsiEval.receiptOriginal(caller,verified)).toThrow('accepted_original_unavailable')

 }finally{
  detach?.();await ctx.fiber.dispose()
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
  rmSync(home,{recursive:true,force:true})
 }
},15_000)
