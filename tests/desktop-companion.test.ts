import {createHash} from 'node:crypto'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'

import {AssistantIdentity,RouterState,TaskRuntime,openRuntimeStore,acquireRuntimeOwner} from '../packages/plugin-ops-store/src/index.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const {desktopPolicy}=await import(new URL('../packages/bundle-cluskit/desktop-companion.mjs',import.meta.url).href)
const model={id:'group/mxflash',input:['text'],contextWindow:960000}
const provider={api:'openai-completions',apiKeyEnv:'LOCAL_FIXTURE',baseURL:'http://127.0.0.1:18801/v1',models:[model]}
const profile=(route:object)=>[{id:'llm-pi-ai',config:{providers:{magpie:route}}}]
const digest=(raw:string)=>createHash('sha256').update(raw).digest('hex')
const config={role:'daemon',cognition:{profile:'ops-cognition'}}

it('admits one pinned text route, never a changed profile even for the same model',()=>{
 const rows=profile(provider),source=JSON.stringify(rows),guard=desktopPolicy('fixture',digest(source))
 expect(()=>guard.checkProfile(source,rows)).not.toThrow()
 expect(()=>guard.checkProfile(source+'\n',rows)).toThrow('desktop_companion_profile_digest')
})
it('retains approved explicit token and stream bounds without changing the source model',()=>{
 const rows=profile({...provider,defaultMaxTokens:32768,streamIdleTimeoutMs:300000})
 const source=JSON.stringify(rows)
 expect(()=>desktopPolicy('fixture',digest(source)).checkProfile(source,rows)).not.toThrow()
 expect(JSON.stringify(rows)).toBe(source)
})
it.each([
 ['invalid budget',profile({...provider,defaultMaxTokens:0})],
 ['over context',profile({...provider,defaultMaxTokens:960001})],
 ['invalid timeout',profile({...provider,streamIdleTimeoutMs:2147483648})],
 ['no route',[]],['duplicate providers',[...profile(provider),...profile(provider)]],
 ['unrelated plugin',[...profile(provider),{id:'other'}]],
 ['multiple choices',profile({...provider,models:[model,model]})],
 ['image',profile({...provider,models:[{...model,input:['text','image']}]})],
 ['remote',profile({...provider,baseURL:'https://example.invalid/v1'})],
 ['custom headers',profile({...provider,headers:{}})],
] as const)('refuses unsupported %s even with matching digest',(_,rows)=>{
 const source=JSON.stringify(rows)
 expect(()=>desktopPolicy('fixture',digest(source)).checkProfile(source,rows)).toThrow('desktop_companion_profile')
})
it('declines eligible historical inputs before scheduling and leaves them intact',()=>{
 const home=mkdtempSync(join(tmpdir(),'dsh-companion-test-')),store=openStore(home,()=>{})
 try{
  const guard=desktopPolicy('fixture',digest('x'))
  expect(()=>guard.beforeStart(store.db,config)).not.toThrow()
  expect(()=>guard.beforeStart(store.db,{...config,benchmark:{}})).toThrow('desktop_companion_config')
  store.db.writeTx(d=>{d.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant')")})
  const input=new AssistantInbox(store.db).admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'本机离线样例'})
  expect(()=>guard.beforeStart(store.db,config)).toThrow('desktop_companion_pending_work')
  expect(store.db.readTx(d=>d.prepare('SELECT state FROM assistant_inputs WHERE input_id=?').get(input.inputId)?.state)).toBe('pending_route')
 }finally{store.close();rmSync(home,{recursive:true,force:true})}
})

function restartFixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'companion-restart-')))
 const rows=profile(provider),source=JSON.stringify(rows),payload=digest('fixture')
 const dir=join(home,'profiles','ops-cognition')
 mkdirSync(dir,{mode:0o700,recursive:true})
 writeFileSync(join(dir,'cordis.patch.yml'),source,{mode:0o600})
 writeFileSync(join(home,'cluskit-control-plane.json'),JSON.stringify({version:1,cognition:config.cognition}),{mode:0o600})
 const store=openRuntimeStore(home,'daemon',()=>{}),db=store.db
 new AssistantIdentity(db).bind('assistant')
 db.writeTx(d=>seedPolicy(d,{provider:'magpie',model:model.id},Date.now()))
 let owner=acquireRuntimeOwner(home,'daemon')
 const boot=(packageId=payload,profileId=digest(source))=>{
  owner.close()
  owner=acquireRuntimeOwner(home,'daemon')
  const gate=desktopPolicy('fixture',profileId,{home,payload:packageId})
  gate.beforeStart(db,config,owner)
  gate.checkProfile(source,rows)
  gate.activate()
  const router=new RouterState(db,owner)
  router.recover()
  return {router,inbox:new AssistantInbox(db),runtime:new TaskRuntime(db,owner)}
 }
 return {db,boot,close(){owner.close();store.close();rmSync(home,{recursive:true,force:true})}}
}

it.each([false,true])('parks interrupted original Router attempts without resubmission (RSI initialized=%s)',initialized=>{
 const f=restartFixture()
 try{
  const {router,inbox}=f.boot(),content='offline fixture'
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'first',content})
  const epoch=router.ensureEpoch({sourceSessionId:'assistant',modelRef:'magpie/'+model.id,policyRevision:1})
  const b=router.beginBatch(epoch,{inputIds:[input.inputId],manifest:{inputs:[{inputId:input.inputId,content}]}})
  f.db.writeTx(d=>{
   d.prepare("INSERT INTO rsi_context_selections VALUES('selection',?,1,1,NULL,NULL,NULL,?,'digest','[]','selected',NULL,1)").run(epoch.executionSessionId,epoch.generation)
   d.prepare("INSERT INTO rsi_wire_attempts VALUES('one','selection',1,NULL,'magpie',?,'digest',8,2,16,960000,'admitted',NULL,1)").run(model.id)
   router.reserveWireIn(d,epoch,b.batchId,'one',18)
   if(initialized)d.exec("UPDATE rsi_wire_attempts SET state='indeterminate',reason='process_interrupted_after_admission'")
  })
  expect(()=>f.boot(digest('other'))).toThrow('desktop_companion_pending_work')
  expect(()=>f.boot(undefined,digest('other profile'))).toThrow('desktop_companion_pending_work')
  for(let i=0;i<2;i++){
   const h=f.boot()
   expect(h.inbox.pendingForRouter('assistant')).toEqual([])
   expect(f.db.readTx(d=>d.prepare(`SELECT c.wire_attempt_id,c.state charge,c.usage_json,c.batch_id,
      w.state wire,s.state selection,e.state epoch_batch,b.state route,b.attempt_id FROM router_model_charges c
      JOIN rsi_wire_attempts w ON w.attempt_id=c.wire_attempt_id JOIN rsi_context_selections s ON s.selection_id=w.selection_id
      JOIN router_epoch_batches e ON e.batch_id=c.batch_id JOIN assistant_route_batches b ON b.batch_id=c.batch_id`).all()))
   .toEqual([{wire_attempt_id:'one',charge:'unknown',usage_json:null,batch_id:b.batchId,wire:'indeterminate',selection:'ended',epoch_batch:'unknown',route:'prepared',attempt_id:b.attemptId}])
  }
 }finally{f.close()}
})
it.each(['waiting','ready'] as const)('keeps a passive %s result in place without replay',kind=>{
 const f=restartFixture()
 try{
  const {inbox,runtime}=f.boot()
  const input=inbox.admit({sessionId:'assistant',clientMessageId:'first',content:'offline fixture'})
  inbox.commit({sessionId:'assistant',requestKey:'accept',decisions:[{inputId:input.inputId,kind:'accept',title:'offline fixture'}]})
  const claim=runtime.claimNext()!
  for(const d of runtime.deliveries(claim)){runtime.markDelivered(claim,d.messageId,1);runtime.markIncluded(claim,d.messageId,1)}
  const result=runtime.storeResult(claim,'terminal',kind==='waiting'?{kind,summary:'待答',question:{prompt:'请确认对象'}}:{kind,summary:'待验收'})
  runtime.applyResult(result.resultId)
  runtime.endAssignment(claim)
  const snapshot=()=>f.db.readTx(d=>d.prepare('SELECT t.id,t.status,t.status_reason,q.question_id,q.version,q.state FROM tasks t LEFT JOIN run_questions q ON q.task_id=t.id').all())
  const before=snapshot()
  expect(()=>f.boot(digest('other'))).toThrow('desktop_companion_pending_work')
  for(let i=0;i<2;i++){
   const h=f.boot()
   expect(h.runtime.claimNext()).toBeFalsy()
   expect(snapshot()).toEqual(before)
  }
 }finally{f.close()}
})
