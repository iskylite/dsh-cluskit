import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {Context} from '@deepseek-ai/cordis'
import type {ActionCardProposal} from '@deepseek-ai/dsh-action-cards'
import {expect,it} from 'vitest'
import {checkCard,sealCard} from '../packages/plugin-ops-ui/src/cards.ts'
import {cardSnapshot,kinds,makeProof} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {privateProfile,startHost} from './e2e/m9-support.ts'

it('binds each exact native proposal to instance, session, turn, action, and message id; alteration/reflection never gains authority',()=>{
 const key=randomBytes(32),cardId='actual-message' as ActionCardProposal['cardId'],action='cluskit.chart.metric_view'
 const proof={action,taskId:'real-task',operationId:'real-op'} as const
 const made:ActionCardProposal={cardId,turn:2,action,title:'only host projection is authoritative',brief:'not authority',
  details:sealCard(key,{schema:1,session:'assistant',turn:2,cardId,generation:1,proof})}
 expect(checkCard(key,'assistant',made)).toMatchObject({session:'assistant',generation:1,proof})
 expect(()=>checkCard(randomBytes(32),'assistant',made)).toThrow('card_origin_unverified')
 expect(()=>checkCard(key,'ordinary',made)).toThrow('card_origin_unverified')
 expect(()=>checkCard(key,'assistant',{...made,turn:3})).toThrow('card_origin_unverified')
 expect(()=>checkCard(key,'assistant',{...made,cardId:'reflected-path' as typeof cardId})).toThrow('card_origin_unverified')
 expect(()=>checkCard(key,'assistant',{...made,action:'cluskit.workspace.publish'})).toThrow('card_origin_unverified')
 expect(()=>checkCard(key,'assistant',{...made,details:{...made.details,assetId:'forged'}})).toThrow()
 const receipt=String(made.details.receipt)
 const payload=Buffer.from(receipt.split('.')[0]!,'base64url').toString('utf8')
 expect(payload).not.toContain('real-task') // model transcript cannot read stored instruction/asset params
 const forged=((receipt[0]==='A'?'B':'A')+receipt.slice(1))
 expect(()=>checkCard(key,'assistant',{...made,details:{receipt:forged}})).toThrow('card_origin_unverified')
 expect(Object.keys(kinds).sort()).toEqual(['cluskit.action.review','cluskit.benchmark.preview','cluskit.chart.metric_view','cluskit.delivery.gate','cluskit.discovery.once','cluskit.discovery.review','cluskit.mcp.tool_review','cluskit.pod.delivery_gate','cluskit.workspace.publish','intake.batch_precheck','intake.diff_actions','intake.dual_sync','intake.gaps','intake.seed_confirm','intake.seed_review','intake.template'])
})

it('fails closed on unproven discovery lease, foreign operations, stale generations, and quarantine, using real SQLite triggers',async()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-card-snapshot-'))),db=new OpsDatabase(join(dir,'ops.db'),true)
 try{
  new AssistantIdentity(db).bind('assistant')
  const tasks=new TaskControl(db),mine=tasks.createTask('assistant','Own task'),other=tasks.createTask('normal','Foreign task')
  db.writeTx(d=>{
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES('foreign-live','benchmark_run',?,1,'known','foreign-original','digest','dispatched',1,1)`).run(other)
   // Legacy/invalid reverse attachment cannot change immutable tasks.session_id ownership.
   d.prepare("INSERT INTO task_turns VALUES('assistant',1,?,1,'bound',NULL)").run(other)
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES('early-local','benchmark_run',?,1,'known','early-original','digest','prepared',1,1)`).run(mine)
  })
  const ctx={cluskitDb:db} as unknown as Context
  const hash=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
  const chart={action:'cluskit.chart.metric_view',taskId:mine} as const
  await expect(cardSnapshot(ctx,'normal',chart,1,hash)).rejects.toThrow('assistant_scope_denied')
  await expect(cardSnapshot(ctx,'assistant',{...chart,taskId:other},1,hash)).rejects.toThrow('card_scope_denied')
  await expect(cardSnapshot(ctx,'assistant',{...chart,operationId:'foreign-live'},1,hash)).rejects.toThrow('card_scope_denied')
  await expect(makeProof(ctx,'assistant','cluskit.discovery.review',{batchId:'unproven'},hash)).rejects.toThrow('card_discovery_receipt_required')
  await expect(cardSnapshot(ctx,'assistant',chart,0,hash)).resolves.toMatchObject({state:'expired',actions:[]})
  await expect(cardSnapshot(ctx,'assistant',chart,1,hash)).resolves.toMatchObject({state:'open',actions:['refresh_snapshot'],subject:{taskId:mine,operationId:'early-local'}})
  db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
  await expect(cardSnapshot(ctx,'assistant',chart,1,hash)).resolves.toMatchObject({state:'unavailable',actions:[]})
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

it('publishes a real native card through the owner RPC, without provider I/O or advancing a staged policy',async()=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 async function auth(){
  const exchange=await fetch(host!.signIn,{redirect:'manual',signal:AbortSignal.timeout(10000)})
  expect(exchange.status).toBe(303)
  const cookie=exchange.headers.getSetCookie()[0]?.split(';')[0]
  if(!cookie)throw Error('native owner login missing')
  return async (name:string,request:unknown,authorized=true)=>{
   const endpoint=name.includes('/')?name:'cluskit.ui/'+name
   const response=await fetch(host!.origin+'/api/'+endpoint,{method:'POST',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json',Origin:host!.origin,...(authorized?{Cookie:cookie}:{})},body:JSON.stringify({type:'client-request',rpcId:'m10-card-test',method:endpoint,payload:{args:name.includes('/')?request:{request}}})})
   if(!authorized){expect(response.status).toBe(401);return undefined}
   const envelope=await response.json() as {result?:{ok:boolean;value?:any;error?:{code:string;message:string}}}
   return envelope.result
  }
 }
 try{
  host=await startHost(profile)
  let invoke=await auth()
  const opened=await invoke('openAssistant',{})
  expect(opened?.ok,JSON.stringify(opened?.error)).toBe(true)
  expect(opened).toMatchObject({ok:true,value:{sessionId:expect.any(String)}})
  const sid=opened!.value.sessionId
  await host.close();host=undefined
  const db=new OpsDatabase(join(profile.home,'cluskit','ops.db'),false)
  let taskId:string
  const batchId='card-discovery-native-test',at=Date.now()
  try{
   taskId=new TaskControl(db).createTask(sid,'可靠原生卡片','benchmark')
   const identity=new AssetIdentity(db)
   db.writeTx(tx=>{
    tx.prepare(`INSERT INTO discovery_scan_leases(lease_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at)
     VALUES(?,?,?,1,0,?,?)`).run(batchId,'local-fixture-request','isolated-read-capture',at,at)
    identity.ingestIn(tx,{batchId,receivedAt:at,observations:[
     {channel:'inband_ssh',sampledAt:at,hostname:'card-test-node-a',serial:'CLUSKIT-NATIVE-001',sourceKey:'loopback-fixture'},
     {channel:'inband_ssh',sampledAt:at,hostname:'card-test-node-b',serial:'CLUSKIT-NATIVE-002',sourceKey:'loopback-fixture'},
    ]})
   })
  }finally{db.close()}
  host=await startHost(profile);invoke=await auth()
  const policy=await invoke('stagePolicy',{sessionId:sid,mode:'deterministic_only',expectedRevision:1})
  expect(policy?.ok,JSON.stringify(policy?.error)).toBe(true)
  expect(policy).toMatchObject({ok:true,value:{effectiveNext:{mode:'deterministic_only'},active:{mode:'staged_routing'}}})
  const request={sessionId:sid,action:'cluskit.chart.metric_view',taskId}
  expect((await invoke('offerCard',request,false))?.ok).not.toBe(true)
  const offered=await invoke('offerCard',request)
  expect(offered?.ok,JSON.stringify(offered?.error)).toBe(true)
  expect(offered).toMatchObject({ok:true,value:{cardId:expect.any(String)}})
  const cardId=offered!.value.cardId
  expect(await invoke('cardView',{sessionId:sid,cardId})).toMatchObject({ok:true,value:{action:'cluskit.chart.metric_view',state:'open',subject:{taskId}}})
  expect(await invoke('cardView',{sessionId:'other',cardId})).toMatchObject({ok:true,value:null})
  expect(await invoke('state',{sessionId:sid})).toMatchObject({ok:true,value:{policy:{effectiveNext:{mode:'deterministic_only'},active:{mode:'staged_routing'}}}})
  const direct=await invoke('actionCards/act',{agentId:sid,cardId,verb:'refresh_snapshot'})
  expect(direct,'native bypass '+JSON.stringify(direct)).toMatchObject({ok:true,value:{status:'refused'}})
  const refresh=await invoke('actCard',{sessionId:sid,cardId,verb:'refresh_snapshot'})
  expect(refresh,'owner native refresh '+JSON.stringify(refresh)).toMatchObject({ok:true,value:{status:'settled',decision:{phase:'refreshed',cardId}}})
  const sources=await invoke('cardSources',{sessionId:sid})
  expect(sources).toMatchObject({ok:true,value:expect.arrayContaining([{label:expect.any(String),request:{sessionId:sid,action:'cluskit.discovery.review',batchId}}])})
  const review=await invoke('offerCard',{sessionId:sid,action:'cluskit.discovery.review',batchId})
  expect(review?.ok,JSON.stringify(review?.error)).toBe(true)
  const reviewId=review!.value.cardId
  const openedReview=await invoke('cardView',{sessionId:sid,cardId:reviewId})
  const candidates=openedReview!.value.facts.candidates as Array<{id:string;serial:string}>
  expect(candidates.map(r=>r.serial).sort()).toEqual(['CLUSKIT-NATIVE-001','CLUSKIT-NATIVE-002'])
  await expect(invoke('actCard',{sessionId:sid,cardId:reviewId,verb:'admit_selected',payload:{candidateIds:['not-in-this-scan']}})).resolves.toMatchObject({ok:true,value:{status:'refused'}})
  const admitted=await invoke('actCard',{sessionId:sid,cardId:reviewId,verb:'admit_selected',payload:{candidateIds:[candidates[0]!.id]}})
  expect(admitted,'native admission '+JSON.stringify(admitted)).toMatchObject({ok:true,value:{status:'settled',decision:{phase:'applied'}}})
  expect(openedReview!.value.brief).not.toContain('首次纳管')
  await expect(invoke('cardView',{sessionId:sid,cardId:reviewId})).resolves.toMatchObject({ok:true,value:{
   facts:{receipt:{defer:false,count:1,selected:1},candidates:[{receiptState:'admitted'},{receiptState:'unselected',state:'ready'}]},
   state:'settled',actions:[],brief:expect.stringContaining('首次纳管未自动发起配置核对。当前没有配置只读版本来源。请先接入并审核来源。')
  }})
  // Delayed duplicate proposes the other candidate, but a settled card never reopens or admits it.
  await expect(invoke('actCard',{sessionId:sid,cardId:reviewId,verb:'admit_selected',payload:{candidateIds:[candidates[1]!.id]}})).resolves.toMatchObject({ok:true,value:{status:'settled',decision:{phase:'applied'}}})
  const verify=new OpsDatabase(join(profile.home,'cluskit','ops.db'),false)
  try{expect(verify.readTx(d=>d.prepare("SELECT status FROM discovery_candidates WHERE batch_id=? ORDER BY status").all(batchId))).toMatchObject([{status:'admitted'},{status:'ready'}])}finally{verify.close()}
 }catch(error){
  // startHost redacts login tokens before exposing process logs to failing tests.
  throw Error((error instanceof Error?error.stack:String(error))+'\n'+(host?.logs().slice(-1800)??''),{cause:error})
 }finally{await host?.close();await profile.close()}
},60000)
