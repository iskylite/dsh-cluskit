import type {ActionOriginalKey} from '../packages/plugin-ops-store/src/index.ts'
import type {ConfigurationAudit} from '../packages/plugin-cluskit-ops/src/config-audit.ts'
import {collectConfigurationPostcheck} from '../packages/plugin-cluskit-ops/src/config-change-postcheck.ts'
import {expect,it} from 'vitest'
import {assessConfiguration,draftConfigurationChange} from '../packages/plugin-cluskit-ops/src/config-assessment.ts'
import {collectConfigurationDrain,collectConfigurationProbe,evaluateConfigurationProgress,evaluateConfigurationCompensation,type ChangeFacts,type ChangeDrain,type ChangeOperation,type ChangeExit,type ChangeProbe} from '../packages/plugin-cluskit-ops/src/config-change-progress.ts'
import {ServingReadSources,type ServingReadGateway,type ServingReadPin} from '../packages/plugin-cluskit-ops/src/serving-probe.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'

const sha='a'.repeat(64),tokens={drainCatalog:sha,probeCatalog:'b'.repeat(64)},generation=7,previewDigest='c'.repeat(64)
const targets=['canary','next','peer'].map(objectRef=>({objectRef,physicalKey:'physical-'+objectRef,configurationRevision:'r1'}))
const report=assessConfiguration({targets,topologyRevision:1,baseline:{id:'dtk',version:1,expected:{'dtk.version':'26.10'}},
 observations:targets.map(t=>({...t,sourceRef:'audit',receiptDigest:sha,observedAt:75,versions:{'dtk.version':'26.04'}})),now:100,maxAgeMs:50})
const draft=draftConfigurationChange({report,artifact:{ref:'approved',sha256:sha},backupRef:'backup',bindingRef:'binding',probeRef:'probe',
 window:{notBefore:110,notAfter:180},batches:[['canary'],['peer','next']],reversibility:{kind:'manual_recovery'}})
const plan={assessmentKey:'report-key',generation,scopeDigest:sha,draft,drainRef:'drain',compensationMode:'manual_only',requires:[],executable:false as const,previewDigest}
const scope={...targets[0]!,generation,previewDigest}
const drain:ChangeDrain={...scope,sourceCatalog:tokens.drainCatalog,observedAt:115,receiptDigest:sha,serving:false,drained:true}
const original={operationId:'operation-1',providerId:'provider',providerRevision:'r1',requestKey:'original-key',remoteJobId:'original-job'}
const operation:ChangeOperation={...original,startedAt:120,state:'completed'}
const exit:ChangeExit={...original,receiptRef:'original-receipt',recordedAt:125,remoteExitVerified:true,outcome:'completed'}
const probe:ChangeProbe={...scope,sourceCatalog:tokens.probeCatalog,observedAt:126,receiptDigest:sha,operationId:original.operationId,exitReceiptRef:exit.receiptRef,healthy:true}
type Facts=Parameters<typeof evaluateConfigurationProgress>[0]['facts']
const evaluate=(facts:Facts,now=130)=>evaluateConfigurationProgress({plan,sources:tokens,facts,now,maxAgeMs:30,currentGeneration:generation,currentScopeDigest:plan.scopeDigest})
const nextRevision='d'.repeat(64)
const transition={state:'recorded' as const,objectRef:scope.objectRef,physicalKey:scope.physicalKey,generation,
  operationId:operation.operationId,originalExitReceipt:exit.receiptRef,recordedAt:126,priorConfigurationRevision:scope.configurationRevision,
  configurationRevision:nextRevision,artifactSha256:sha,invalidationId:'configuration-action:'+sha}
const nextProbe={...probe,configurationRevision:nextRevision,observedAt:127}
it('advances the second batch only on the verified new revision, keeping the original drain on the old revision',()=>{
 const read=(patch:Record<string,unknown>)=>evaluate(new Map([['canary',{drain,operation,exit,probe:nextProbe,transition,...patch}]])).map(row=>row.state)
 expect(read({})).toEqual(['verified','awaiting_drain','awaiting_drain'])
 for(const patch of [{probe},{transition:undefined},{transition:{...transition,operationId:'other'}},{transition:{...transition,generation:2}},
                     {transition:{...transition,recordedAt:128}},{transition:{...transition,priorConfigurationRevision:'another'}}])
  expect(read(patch).slice(1)).toEqual(['waiting_batch','waiting_batch'])
})
it('keeps the next batch waiting when only one predecessor verified and its peer failed or is unknown',()=>{
 const peer=targets[2]!,next=targets[1]!
 const batches=[...draft.batches.slice(0,1),draft.batches[1]!,
  {batch:2,canary:false,dependsOn:[1],targets:[{...draft.batches[1]!.targets[0]!,objectRef:'last',physicalKey:'last-id'}]}]
 const first={drain,operation,exit,probe:nextProbe,transition}
 const second={drain:{...drain,...next},operation:{...operation,operationId:'op2',requestKey:'key2',remoteJobId:'job2'},
  exit:{...exit,operationId:'op2',requestKey:'key2',remoteJobId:'job2',receiptRef:'exit2'},
  probe:{...nextProbe,objectRef:next.objectRef,physicalKey:next.physicalKey,operationId:'op2',exitReceiptRef:'exit2'},
  transition:{...transition,objectRef:next.objectRef,physicalKey:next.physicalKey,operationId:'op2',originalExitReceipt:'exit2'}}
 const third={operationId:'op3',requestKey:'key3',remoteJobId:'job3'}
 for(const state of ['failed','unknown'] as const){
  const partial={drain:{...drain,...peer},operation:{...operation,...third,state},
   ...state==='failed'?{exit:{...exit,...third,outcome:'failed' as const}}:{}}
  const facts=new Map<string,ChangeFacts>(
   [['canary',first],['next',second],['peer',partial]])
  const rows=evaluateConfigurationProgress({plan:{...plan,draft:{...draft,batches}},sources:tokens,facts,
   now:130,maxAgeMs:30,currentGeneration:generation,currentScopeDigest:plan.scopeDigest})
  expect(rows.map(r=>r.state)).toEqual(['verified','verified',state==='failed'?'failed':'reconcile_original','waiting_batch'])
 }
})
it('requires reviewed, fresh, same-identity drain and blocks both members in the next batch until canary completes',()=>{
 const get=(d:ChangeDrain|undefined,now=130)=>evaluate(d?new Map([['canary',{drain:d}]]) :new Map(),now).map(r=>r.state)
 expect(get(undefined)).toEqual(['awaiting_drain','waiting_batch','waiting_batch'])
 expect(get(drain)).toEqual(['ready_for_existing_action_gate','waiting_batch','waiting_batch'])
 expect(get(drain,109)[0]).toBe('waiting_window')
 expect(get(drain,180)[0]).toBe('waiting_window')
 for(const patch of [{observedAt:109},{observedAt:131},{generation:6},{physicalKey:'replacement'},{configurationRevision:'changed'},
                     {previewDigest:sha},{sourceCatalog:tokens.probeCatalog},{serving:true},{drained:false}])
  expect(get({...drain,...patch})[0],JSON.stringify(patch)).toBe('awaiting_drain')
 expect(get(drain,146)[0]).toBe('awaiting_drain')
})
it('never consumes an unknown, unverified, wrong job/key or pre-exit probe as a green canary',()=>{
 const read=(f:Record<string,unknown>,now=130)=>evaluate(new Map([['canary',{drain,operation,exit,probe:nextProbe,transition,...f}]]),now)
 for(const patch of [{providerId:'other'},{providerRevision:'r2'},{requestKey:'new-key'},{remoteJobId:'other-job'},{remoteExitVerified:false}])
  expect(read({exit:{...exit,...patch}})[0]!.state,JSON.stringify(patch)).toBe('reconcile_original')
 expect(read({operation:{...operation,state:'unknown'}})[0]!.state).toBe('reconcile_original')
 expect(read({exit:undefined},200)[0]!.state).toBe('reconcile_original')
 for(const patch of [{observedAt:124},{observedAt:131},{sourceCatalog:tokens.drainCatalog},{physicalKey:'new'},{exitReceiptRef:'old'}])
  expect(read({probe:{...nextProbe,...patch}})[0]!.state,JSON.stringify(patch)).toBe('awaiting_probe')
 expect(read({probe:{...nextProbe,healthy:false}}).map(r=>r.state)).toEqual(['failed','waiting_batch','waiting_batch'])
 expect(read({exit:{...exit,outcome:'failed'},operation:{...operation,state:'failed'}})[0]!.state).toBe('failed')
 expect(read({}).map(r=>r.state)).toEqual(['verified','awaiting_drain','awaiting_drain'])
 expect(read({drain:{...drain,observedAt:123}})[0]!.state).toBe('evidence_conflict')
 const restored=evaluateConfigurationProgress({plan,sources:tokens,facts:new Map([['canary',{drain,operation,exit,probe}]]),
  now:130,maxAgeMs:30,currentGeneration:generation+1,currentScopeDigest:plan.scopeDigest})
 expect(restored.map(r=>r.state)).toEqual(['reconcile_original','stale_plan','stale_plan'])
})
it('reuses B06 audited protocols for drain and post-exit probe, rejecting stale and contradictory signals before returning a fact',async()=>{
 const db=new OpsDatabase(':memory:',true)
 try{
  let toolCalls=0,scheduler={serving:false,drained:true,state:'DRAINED',observedAt:115},healthy=true
  const schedulerContract='cluskit_serving_scheduler_v1',probeContract='cluskit_serving_probe_v1'
  const schema=(parser:string)=>{const properties={contract:{type:'string',const:parser},objectRef:{type:'string'},
   physicalKey:{type:'string'},observedAt:{type:'integer'},...parser===schedulerContract?{serving:{type:'boolean'},drained:{type:'boolean'},state:{type:'string'}}:{healthy:{type:'boolean'}}}
   return {type:'object',additionalProperties:false,required:Object.keys(properties),properties}}
  const gateway={
   servingReadCatalogIn(_t:unknown,selection:{toolName:string}){return {credentialIdentity:selection.toolName,outputSchema:schema(selection.toolName==='scheduler'?schedulerContract:probeContract)}},
   async readServingTool(selection:{toolName:string},_revision:number,_args:object,guard:()=>void){
    guard();toolCalls++
    const result=selection.toolName==='scheduler'?{contract:schedulerContract,...scheduler}:{contract:probeContract,healthy,observedAt:126}
    return {data:{...result,objectRef:scope.objectRef,physicalKey:scope.physicalKey}}
   }
  } as unknown as ServingReadGateway
  const svc=new ServingReadSources(db,gateway,()=>130)
  const pin=(toolName:string,parser:ServingReadPin['parser'])=>svc.preview({parser,revision:1,selection:{connectionId:'fixture',toolName,
   toolDigest:sha,argsTemplate:{nodes:{$cluskit:'targetsCsv'},sync:true},resultMapping:'model'}})
  const ds=pin('scheduler',schedulerContract),ps=pin('business',probeContract)
  const read={objectRef:scope.objectRef,physicalKey:scope.physicalKey,address:'192.0.2.1',requestKey:'original-read',notBefore:110,maxAgeMs:30}
  const makeDrain=()=>collectConfigurationDrain(svc,{scope,read,pin:ds,catalog:ds.catalogDigest},()=>{})
  expect(await makeDrain()).toMatchObject({drained:true,serving:false,observedAt:115})
  scheduler={...scheduler,state:'DRAINING'}
  await expect(makeDrain()).rejects.toThrow('serving_probe_result_unavailable')
  scheduler={...scheduler,state:'DRAINED',observedAt:109}
  await expect(makeDrain()).rejects.toThrow('serving_probe_result_unavailable')
  const args={scope,read:{...read,notBefore:125},pin:ps,catalog:ps.catalogDigest,operation,exit}
  await expect(collectConfigurationProbe(svc,{...args,exit:{...exit,requestKey:'changed'}},()=>{})).rejects.toThrow('configuration_change_original_exit_unproved')
  expect(toolCalls).toBe(3)
  expect(await collectConfigurationProbe(svc,args,()=>{})).toMatchObject({healthy:true,observedAt:126,operationId:original.operationId,exitReceiptRef:exit.receiptRef})
  healthy=false
  expect(await collectConfigurationProbe(svc,args,()=>{})).toMatchObject({healthy:false})
 }finally{db.close()}
})

it('never treats unknown as rollback authorization, and retains a separate unknown compensation for original lookup',()=>{
 const reversible={...plan,draft:{...plan.draft,reversibility:{kind:'restore_artifact' as const,artifactRef:'known-old',sha256:sha}}}
 const rollback={...operation,operationId:'rollback-op',requestKey:'rollback-key',remoteJobId:'rollback-job',startedAt:130}
 const rollbackExit={...exit,...rollback,receiptRef:'rollback-receipt',recordedAt:138}
 const base={plan:reversible,original:operation,originalExit:exit,now:140}
 expect(evaluateConfigurationCompensation({plan:reversible,original:operation,now:140}).state).toBe('reconcile_original')
 expect(evaluateConfigurationCompensation({...base,plan}).state).toBe('manual_recovery_required')
 expect(evaluateConfigurationCompensation(base).state).toBe('new_owner_action_required')
 expect(evaluateConfigurationCompensation({...base,compensation:{...rollback,requestKey:original.requestKey}}).state).toBe('compensation_identity_conflict')
 expect(evaluateConfigurationCompensation({...base,compensation:{...rollback,state:'unknown'}}).state).toBe('reconcile_compensation')
 expect(evaluateConfigurationCompensation({...base,compensation:rollback,compensationExit:exit}).state).toBe('reconcile_compensation')
 expect(evaluateConfigurationCompensation({...base,compensation:{...rollback,state:'failed'},compensationExit:{...rollbackExit,outcome:'failed'}}).state).toBe('manual_recovery_required')
 expect(evaluateConfigurationCompensation({...base,compensation:rollback,compensationExit:rollbackExit})).toEqual({state:'compensation_exited_verification_required',startsAnother:false})
})

it('requires the authorized new revision, post-exit exact version and independent business probe before emitting an inert postcheck',async()=>{
 const db=new OpsDatabase(':memory:',true)
 try{
  const nextRevision='d'.repeat(64),versionCatalog='e'.repeat(64),member=draft.batches[0]!.targets[0]!
  let now=137,currentRevision=nextRevision,latest='26.10',versionObserved=129,businessObserved=135,healthy=true,moveDuringVersion=false,calls=0,reads=0
  const parser='cluskit_serving_probe_v1'
  const properties={contract:{type:'string',const:parser},objectRef:{type:'string'},physicalKey:{type:'string'},
   observedAt:{type:'integer'},healthy:{type:'boolean'}}
  const catalog={credentialIdentity:'probe',outputSchema:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}}
  const gateway={servingReadCatalogIn:()=>catalog,async readServingTool(_plan:unknown,_r:number,_args:object,fence:()=>void){
   fence();calls++
   return {data:{contract:parser,objectRef:'canary',physicalKey:'physical-canary',observedAt:businessObserved,healthy}}
  }} as unknown as ServingReadGateway
  const serving=new ServingReadSources(db,gateway,()=>now)
  const selection={connectionId:'reviewed',toolName:'probe',toolDigest:sha,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}
  const business=serving.preview({parser,revision:1,selection})
  const binding={bindingId:'binding',version:1,sha256:sha}
  const retained:Parameters<typeof collectConfigurationPostcheck>[1]['draft']={kind:'configuration_change_draft_v1',requestKey:'draft',profileId:'fixture',plan,executable:false,
   evidence:{probeCatalog:business.catalogDigest,drainCatalog:tokens.drainCatalog,artifact:{ref:draft.artifact.ref,sha256:draft.artifact.sha256,sizeBytes:1},
    backup:{ref:draft.backupRef,sha256:sha,sizeBytes:1},recovery:null,previewDigest,generation,scopeDigest:plan.scopeDigest,
    binding:{bindingRef:binding,authorizationEpoch:1,activeConsumer:false,providerId:operation.providerId,providerRevision:operation.providerRevision},
    remaining:[],executable:false,evidenceDigest:sha}}
  // An explicit frozen B04 fixture; there is no configuration device start here.
  const frozen={binding:{action:'configuration.install'},bindingDigest:sha,actionRef:{binding},targetSnapshot:{targets:[member]},
   domainPreflight:{previewDigest,artifactSha256:draft.artifact.sha256,installProofDigest:sha,expectedConfigurationRevision:nextRevision,versionCatalogDigest:versionCatalog}}
  const op={...original,taskId:'fixture',generation,state:'completed',frozen} as unknown as ActionOriginalKey
  const q={draft:retained,member,original:op,operation,exit,binding,maxAgeMs:50,requestKey:'post-1',
   transition:{recordedAt:128,newConfigurationRevision:nextRevision,originalExitReceipt:exit.receiptRef,operationId:operation.operationId,
    artifactSha256:draft.artifact.sha256,versionCatalogDigest:versionCatalog},
   versions:{revision:1,catalogDigest:versionCatalog,selection:{...selection,toolName:'version'}},business}
  const newTarget={objectRef:member.objectRef,physicalKey:member.physicalKey,configurationRevision:nextRevision}
  const audit:Pick<ConfigurationAudit,'run'>={async run(input){
   reads++
   if(moveDuringVersion)currentRevision='f'.repeat(64)
   return {generation,scopeDigest:sha,evaluatedAt:now,failures:[],report:assessConfiguration({...input,targets:[newTarget],topologyRevision:1,now,
    observations:[{...newTarget,sourceRef:versionCatalog,receiptDigest:sha,observedAt:versionObserved,versions:{'dtk.version':latest}}]})}
  }}
  const ports={audit,serving,current:()=>({objectRef:member.objectRef,physicalKey:member.physicalKey,configurationRevision:currentRevision,
   address:'192.0.2.1',generation,topologyRevision:1}),now:()=>now}
  await expect(collectConfigurationPostcheck(ports,{...q,exit:{...exit,remoteJobId:'different'}})).rejects.toThrow('configuration_postcheck_original_unproved')
  currentRevision='c'.repeat(64)
  await expect(collectConfigurationPostcheck(ports,{...q,transition:{...q.transition,newConfigurationRevision:currentRevision}})).rejects.toThrow('configuration_postcheck_revision_unproved')
  await expect(collectConfigurationPostcheck(ports,{...q,transition:{...q.transition,versionCatalogDigest:'d'.repeat(64)}})).rejects.toThrow('configuration_postcheck_original_unproved')
  currentRevision=member.configurationRevision
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('configuration_postcheck_revision_unproved')
  expect(reads).toBe(0);expect(calls).toBe(0)
  currentRevision=nextRevision;versionObserved=127
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('configuration_postcheck_versions_unproved')
  versionObserved=129;latest='26.09'
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('configuration_postcheck_versions_unproved')
  latest='26.10';moveDuringVersion=true
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('configuration_postcheck_scope_changed')
  expect(calls).toBe(0)
  moveDuringVersion=false;currentRevision=nextRevision;businessObserved=127
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('serving_probe_result_unavailable')
  businessObserved=135;healthy=false
  await expect(collectConfigurationPostcheck(ports,q)).rejects.toThrow('configuration_postcheck_business_unhealthy')
  healthy=true
  expect(await collectConfigurationPostcheck(ports,q)).toMatchObject({objectRef:'canary',configurationRevision:nextRevision,
   fromConfigurationRevision:member.configurationRevision,operationId:operation.operationId,exitReceiptRef:exit.receiptRef,deviceActionAuthorized:false})
 }finally{db.close()}
})
