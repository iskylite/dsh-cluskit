import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'
import {DockDataService} from '../packages/plugin-ops-ui/src/dock-data.ts'
import {OpsUiRemote} from '../packages/plugin-ops-ui/src/index.ts'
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

it.each([false,true])('owner-only dockReceipts, B09 navigation separate from B10 accepted preview (paged=%s)',async paged=>{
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
  const output=runtime.storeResult(claim,crypto.randomUUID(),{kind:'ready',summary:'已审核报告'+(paged?'中'.repeat(3000):'')})
  runtime.applyResult(output.resultId);runtime.endAssignment(claim)
  runtime.accept({sessionId:sid,taskId:task,expectedRevision:1,expectedControlRevision:1,reportId:output.resultId,requestKey:'private-report'})
  const row=db.readTx(d=>d.prepare('SELECT t.id,z.body_hash,CAST(z.body_json AS BLOB) AS bytes FROM task_acceptances t,run_results z WHERE t.task_id=? AND z.result_id=?').get(task,output.resultId)!)
  const reportRef={kind:'report' as const,sessionId:sid,taskId:task,acceptanceId:String(row.id),bindingRevision:1,generation:1,sha256:String(row.body_hash),runId:claim.runId,reportId:output.resultId}
  const pkg='@cluskit/plugin-ops-ui',codec={mode:'src-json'},method='dockReceipts',namespace='cluskit.ui'
  ctx.provide('cluskitUi',{dock:new DockDataService(db)})
  ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:[{
    id:pkg+'#'+namespace+'/'+method,service:'cluskitUiRemote',namespace,method,invocation:{kind:'direct'},
    parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}]})
  await ctx.plugin({name:'fixture-ui',inject:['cluskitUi','cluskitDb','rsiEval','typert'],apply:async (child:any)=>{await child.plugin(OpsUiRemote)}})
  const call=(request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace,method,args:{request}})
  const total=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
  const before=total()
  const target={sessionId:sid,taskId}
  const list=await call(target),reportList=await call({...target,taskId:task})
  const pubs=list.receipts.filter((r:any)=>r.kind==='publication')
  expect(pubs.length).toEqual(2)
  expect(pubs[0].sha256).toBe(pubs[1].sha256)
  expect(pubs[0].id).not.toBe(pubs[1].id)
  expect(list.receipts.find((r:any)=>r.kind==='acceptance').sha256).not.toBe(sha256)
  expect(JSON.stringify([list,reportList])).not.toContain('中文原件')
  expect(JSON.stringify([list,reportList])).not.toContain('已审核报告')
  expect(JSON.stringify([list,reportList])).not.toContain('requestKey')
  await expect(call(target,guest)).rejects.toThrow('access denied')
  expect(total()).toBe(before)
  // Allow async acceptance synchronization to finish before measuring B09.
  await new Promise(resolve=>setImmediate(resolve))
  const settle=total()
  expect((await call({...target,publicationId})).publicationId).toBe(publicationId)
  expect(total()).toBe(settle)
  const view=pubs.find((r:any)=>r.id===publicationId).previewRef
  const report=reportList.receipts.find((r:any)=>r.kind==='acceptance').previewRef
  expect({...view,...target}).toEqual(ref)
  expect({...report,...target,taskId:task}).toEqual(reportRef)
  const local={taskId,selection:view,destination:{channelId:'channelPrivate',recipientId:'recipientPrivate'},
   purpose:'handoff',requestKey:'privateReview'}
  const decisions=async()=>(await call(target)).receipts.filter((r:any)=>r.kind==='external_review')
  const review=await send('prepareExternalReview',local)
  const firstCheck={...local,previewDigest:review.previewDigest}
  const confirmed=await send('confirmExternalReview',firstCheck)
  expect(await decisions()).toHaveLength(0)
  await send('decideExternalReview',{...firstCheck,confirmationDigest:confirmed.confirmationDigest,decision:paged?'reject':'approve'})
  const atReview=total()
  const shown=await decisions()
  expect(shown).toEqual([{id:'review:'+review.previewDigest,kind:'external_review',status:paged?'review_rejected':'review_approved',
   at:expect.any(Number),label:'交接用途 · 未外发',sha256}])
  expect(JSON.stringify(await call(target))).not.toMatch(/channelPrivate|recipientPrivate|privateReview|requestKey/)
  expect((await call({...target,taskId:task})).receipts.some((r:any)=>r.kind==='external_review')).toBe(false)
  await expect(call(target,guest)).rejects.toThrow('access denied')
  expect(total()).toBe(atReview)
  // Two independent local reviews of the same accepted bytes must remain
  // separate after rebind/rejection, without turning either into a send.
  if(paged){
   const next={...local,requestKey:'secondPrivate',purpose:'review',destination:{...local.destination,recipientId:'otherPrivate'}}
   const p=await send('prepareExternalReview',next),checked={...next,previewDigest:p.previewDigest}
   const c=await send('confirmExternalReview',checked)
   await send('decideExternalReview',{...checked,confirmationDigest:c.confirmationDigest,decision:'approve'})
   expect(p.previewDigest).not.toBe(review.previewDigest)
   // Simulate an imported, orphaned decision row while a healthy task and
   // two valid decisions remain visible. It has no matching earlier steps.
   db.writeTx(d=>d.prepare(`INSERT INTO action_owner_receipts SELECT
    'external-review-v1:orphan:decide',kind,params_digest,result_json,created_at
    FROM action_owner_receipts WHERE request_key='external-review-v1:secondPrivate:decide'`).run())
   const initial=total(),history=await decisions()
   expect(history).toHaveLength(2)
   expect(history).toEqual(expect.arrayContaining([...shown,{id:'review:'+p.previewDigest,kind:'external_review',
    status:'review_approved',at:expect.any(Number),label:'审阅用途 · 未外发',sha256}]))
   expect(JSON.stringify(history)).not.toMatch(/channelPrivate|recipientPrivate|otherPrivate|secondPrivate|requestKey/)
   expect(total()).toBe(initial)
  }
  const historical=await decisions()
  const preview=async (selection:object,id=taskId,previewOffset?:number)=>{
   const start=total(),watch=vi.spyOn(db,'readTx')
   try{return await call({...target,taskId:id,preview:selection,...previewOffset===undefined?{}:{previewOffset}})}
   finally{const count=watch.mock.calls.length;watch.mockRestore();expect(count).toBe(1);expect(total()).toBe(start)}
  }
  const blocked='receipt_preview_unavailable'
  const download={...target,preview:view,download:true}
  await expect(call(download,guest)).rejects.toThrow('access denied')
  for(const request of [{...target,download:true},{...target,publicationId,download:true},{...download,publicationId},
   {...download,download:false},{...download,download:1},{...download,download:null},{...download,limit:16384}])
   await expect(call(request)).rejects.toThrow('invalid_ops_ui_request')
  const unchanged=total()
  expect(await call(download)).toEqual({text,sha256,sizeBytes:body.length,previewBytes:body.length,truncated:false})
  expect(total()).toBe(unchanged)
  for(const pub of pubs)expect(await preview(pub.previewRef)).toEqual({text,sha256,sizeBytes:body.length,previewBytes:body.length,truncated:false})
  const bytes=Buffer.from(row.bytes as Uint8Array)
  const first=await preview(report,task),offset=first.previewBytes
  if(!paged)expect(first).toEqual({text:bytes.toString(),sha256:row.body_hash,sizeBytes:bytes.length,previewBytes:bytes.length,truncated:false})
  else{
   expect(first).toEqual({text:bytes.subarray(0,offset).toString(),sha256:row.body_hash,sizeBytes:bytes.length,previewBytes:offset,truncated:true})
   const full={...target,taskId:task,preview:report,download:true}
   expect(await call(full)).toEqual({text:bytes.toString(),sha256:row.body_hash,sizeBytes:bytes.length,previewBytes:bytes.length,truncated:false})
   await expect(call({...full,previewOffset:offset})).rejects.toThrow(blocked)
   const tail=await preview(report,task,offset)
   expect(tail).toEqual({text:bytes.subarray(offset).toString(),sha256:row.body_hash,sizeBytes:bytes.length,previewBytes:bytes.length-offset,truncated:false,offset})
   expect(Buffer.from(first.text+tail.text)).toEqual(bytes)
   await expect(call({...target,taskId:task,preview:report,previewOffset:offset},guest)).rejects.toThrow('access denied')
   for(const value of [offset-3,offset+1,bytes.length,Number.MAX_SAFE_INTEGER])await expect(preview(report,task,value)).rejects.toThrow(blocked)
   await expect(call({...target,previewOffset:offset})).rejects.toThrow('invalid_ops_ui_request')
   await expect(call({...target,publicationId,previewOffset:offset})).rejects.toThrow('invalid_ops_ui_request')
   for(const value of [0,-1,0.5,null,'8192'])await expect(call({...target,preview:view,previewOffset:value})).rejects.toThrow('invalid_ops_ui_request')
   await expect(preview({...report,runId:'other'},task,offset)).rejects.toThrow(blocked)
  }
  await expect(call({...target,preview:view},guest)).rejects.toThrow('access denied')
  await expect(call({...target,publicationId,preview:view})).rejects.toThrow('invalid_ops_ui_request')
  await expect(call({...target,preview:{...view,artifactId:undefined}})).rejects.toThrow("failed boundary validation")
  for(const extra of [{sessionId:sid},{taskId},{owner:true},{requestKey:'bogus'},{path:'any'},{generation:null}])
   await expect(call({...target,preview:{...view,...extra}})).rejects.toThrow(blocked)
  for(const extra of [{artifactId:other.artifactId},{publicationId:second},{bindingRevision:2},{generation:2},
   {acceptanceId:report.acceptanceId},{sha256:list.receipts.find((r:any)=>r.kind==='acceptance').sha256}])
  {
   await expect(preview({...view,...extra})).rejects.toThrow(blocked)
   await expect(call({...download,preview:{...view,...extra}})).rejects.toThrow(blocked)
  }
  await expect(preview(view,task)).rejects.toThrow(blocked)
  await expect(preview(report)).rejects.toThrow(blocked)
  await expect(preview({...report,runId:'other'},task)).rejects.toThrow(blocked)
  const mutate=(sql:string)=>db.writeTx(d=>d.exec(sql))
  mutate("UPDATE publications SET status='unknown'")
  await expect(call(download)).rejects.toThrow(blocked)
  await expect(preview(view)).rejects.toThrow(blocked)
  mutate("UPDATE publications SET status='pending'")
  await expect(call(download)).rejects.toThrow(blocked)
  await expect(preview(view)).rejects.toThrow(blocked)
  mutate("UPDATE publications SET status='applied'; UPDATE runtime_state SET recovery_quarantine=1")
  await expect(call(download)).rejects.toThrow(blocked)
  await expect(preview(view)).rejects.toThrow(blocked)
  mutate('UPDATE runtime_state SET recovery_quarantine=0,recovery_generation=2')
  await expect(call(download)).rejects.toThrow(blocked)
  await expect(preview(view)).rejects.toThrow(blocked)
  await expect(preview({...view,generation:2})).rejects.toThrow(blocked)
  await expect(preview({...report,generation:2},task)).rejects.toThrow(blocked)
  if(paged)await expect(preview(report,task,offset)).rejects.toThrow(blocked)
  mutate('UPDATE runtime_state SET recovery_generation=1; UPDATE assistant_display_bindings SET revision=2')
  await expect(call(download)).rejects.toThrow(blocked)
  await expect(preview(view)).rejects.toThrow(blocked)
  await expect(preview(report,task)).rejects.toThrow(blocked)
  if(paged)await expect(preview(report,task,offset)).rejects.toThrow(blocked)
  const fresh=(await call(target)).receipts.find((r:any)=>r.id===publicationId).previewRef
  expect(fresh.bindingRevision).toBe(2)
  expect((await preview(fresh)).sha256).toBe(sha256)
  mutate("UPDATE task_acceptances SET decision='rejected'")
  await expect(preview(fresh)).rejects.toThrow(blocked)
  await expect(preview({...report,bindingRevision:2},task)).rejects.toThrow(blocked)
  expect((await call(target)).receipts.every((r:any)=>!r.previewRef)).toBe(true)
  expect(await decisions()).toEqual(historical)
 }finally{
  detach?.();await ctx.fiber.dispose()
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
  rmSync(home,{recursive:true,force:true})
 }
},15_000)

it('cuts only between UTF-8 scalars, refuses unsafe original before clipping',()=>{
 const source='a'.repeat(8191)+'中文',bytes=Buffer.from(source),sha=createHash('sha256').update(bytes).digest('hex')
 expect(receiptText(bytes,sha,'artifact')).toEqual({text:'a'.repeat(8191),sha256:sha,sizeBytes:8197,previewBytes:8191,truncated:true})
 for(const suffix of [' password=fixture',' <svg/>',' /tmp/example',' request_key','\0'])
  expect(()=>receiptText(Buffer.from(source+suffix),sha,'artifact')).toThrow()
 expect(()=>receiptText(Buffer.from(JSON.stringify({kind:'ready',summary:'fixture',evidenceRefs:['hidden']})),sha,'report')).toThrow()
 expect(()=>receiptText(Buffer.from([255]),sha,'artifact')).toThrow()
})
