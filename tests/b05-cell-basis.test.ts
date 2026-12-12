import {installAssistantActions} from '../packages/plugin-ops-ui/src/assistant-actions.ts'
import {expect,it} from 'vitest'
import {statSync} from 'node:fs'
import {join} from 'node:path'
import {servingFixture} from './fixtures/serving-domain.ts'
import {markPodAcceptanceStale} from '../packages/plugin-cluskit-ops/src/pod-delivery.ts'
import {coverageReport,type CoverageTx} from '../packages/plugin-cluskit-ops/src/coverage.ts'
import {BenchmarkProfiles,type ProfileStep} from '../packages/plugin-cluskit-ops/src/profiles.ts'
import {BenchmarkEvidence} from '../packages/plugin-cluskit-ops/src/result-evidence.ts'
import {DeliveryService} from '../packages/plugin-cluskit-ops/src/delivery.ts'
import {memberSourceIn} from '../packages/plugin-cluskit-ops/src/pod-cell-basis.ts'
type Fixture=Awaited<ReturnType<typeof servingFixture>>
function scope(f:Fixture){
 const memberRef=f.nodes[0]!,q={sessionId:'owner-session',taskId:f.benchmarkTaskId,memberRef,stepName:'hpl',expectedGeneration:1}
 const read=()=>f.db.readTx(d=>memberSourceIn(d,q,f.clock.now()))
 const mark=()=>f.db.writeTx(d=>markPodAcceptanceStale(d,memberRef,f.clock.now(),'configuration_changed'))
 const changes=()=>[f.db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n),f.calls().length,statSync(join(f.home,'tasks','bench-calls.jsonl')).size]
 return {memberRef,q,read,mark,changes}
}
it('pins the signed original on both axes; rejects other cells, epochs, lost confirmations and stale replay',async()=>{
 const f=await servingFixture('pod')
 try{
  const {q,read,mark,changes}=scope(f)
  expect(read).toThrow()
  mark()
  const before=changes(),review=read()
  expect(review).toMatchObject({targetRef:q.memberRef,approvalRequired:true,parentCredit:false,retest:{taskId:q.taskId,memberStep:'hpl'}})
  expect(read().retest.basisDigest).toEqual(review.retest.basisDigest)
  for(const patch of [{sessionId:'else'},{stepName:'other'},{memberRef:f.nodes[1]!},{expectedGeneration:2},{pin:review.retest.basisDigest}]){
   expect(()=>f.db.readTx(d=>memberSourceIn(d,{...q,...patch},f.clock.now()))).toThrow()
  }
  for(const key of ['action_review_confirmations h','action_review_decisions v','action_reservation_releases rr','ops_effect_receipts e','physical_holds ph']){
   const readMasked=()=>f.db.readTx(d=>{
    const masked:CoverageTx={...d,prepare(sql){return d.prepare(sql.replace('JOIN '+key+' ON','JOIN '+key+' ON 0 AND'))}}
    return memberSourceIn(masked,q,f.clock.now())
   })
   expect(readMasked).toThrow('benchmark_retest_member_unproved')
  }
  expect(()=>f.db.readTx(d=>{
   const corrupt:CoverageTx={...d,prepare(sql){const s=d.prepare(sql)
    return sql.startsWith('SELECT a.original_bytes')?{...s,get(){return {original_bytes:Buffer.from('wrong original')}}}:s}}
   return memberSourceIn(corrupt,q,f.clock.now())
  })).toThrow('benchmark_retest_member_unproved')
  expect(()=>f.db.readTx(d=>{
   const bumped:CoverageTx={...d,prepare(sql){return d.prepare(sql.replace('authorization_epoch=?','authorization_epoch+1=?'))}}
   return memberSourceIn(bumped,q,f.clock.now())
  })).toThrow('benchmark_retest_member_unproved')
  expect(changes()).toEqual(before)
  mark()
  expect(read().retest.basisDigest).not.toBe(review.retest.basisDigest)
  f.store.assistantIdentity!.rebind({sessionId:'owner-session',targetSessionId:'new-binding',expectedRevision:1,requestKey:'change-display',cutoff:1})
  expect(read).toThrow()
  expect(()=>f.db.readTx(d=>memberSourceIn(d,{...q,sessionId:'new-binding'},f.clock.now()))).toThrow()
 }finally{await f.close()}
})

async function owner(f:Fixture){
 const {memberRef,q,mark,changes}=scope(f)
 mark()
 const profiles=new BenchmarkProfiles(f.db)
 const step:ProfileStep={id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:.01},metrics:{Rmax:{unit:'TFLOPS',min:.005}},weight:1,acceptanceEvidenceTtlMs:300000}
 const publish=(id:string,s:ProfileStep)=>{
  const draft=profiles.manageProfileDraft({profileId:id,name:id,spec:{steps:[s]},requestKey:'draft-'+id})
  return profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'publish-'+id})
 }
 const published=publish('qualify-one',step)
 const ops={revisions:f.domain.revisions,profiles,async prepareAdmissionPreview(){}}
 const api=installAssistantActions({get:()=>ops,cluskitOps:ops,cluskitDb:f.store,effect:()=>{}} as unknown as Parameters<typeof installAssistantActions>[0],()=>{})
 const {sessionId,...podCell}=q
 const memberSource=api.benchmarkOptions({sessionId,podCell}).memberSource!
 const request={sessionId,expectedBindingRevision:1,targetRef:memberRef,retest:memberSource.retest,...published,name:'独立单成员重测',requestKey:'child-draft'}
 const input=(taskId:string)=>({taskId,targetRef:memberRef,...published,bindings:[{stepName:'hpl',targets:[{objectRef:memberRef,deviceRefs:[]}]}]})
 return {api,publish,step,request,input,mark,changes,memberRef,q}
}
it.each(['verified','preview','approval','commit','permit','ancestor','superseded'] as const)('binds a separately published and approved one-node plan, drift at %s',async stage=>{
 const f=await servingFixture('pod')
 try{
  const {api,publish,step,request,input,mark,changes,memberRef,q}=await owner(f)
  const rows=(name:string)=>f.db.readTx(d=>d.prepare('SELECT * FROM '+name).all())
  const before=changes(),n=rows('ops_operations').length,mandates=rows('action_mandates').length
  const prepare=()=>api.prepareBenchmarkDraft(request)
  if(stage==='verified'){
   const weak=publish('weaker',{...step,metrics:{Rmax:{unit:'TFLOPS',min:0.001}}})
   for(const alt of [{targetRef:f.nodes[1]!},weak,{profileId:'serving-qualified'},{retest:{...request.retest,memberStep:'other'}},{retest:{...request.retest,basisDigest:'0'.repeat(64)}}])
    await expect(api.prepareBenchmarkDraft({...request,...alt})).rejects.toThrow()
  }
  const draft=await prepare(),task=draft.taskId
  expect(await prepare()).toMatchObject({taskId:task,duplicate:true})
  await expect(api.prepareBenchmarkDraft({...request,requestKey:'other'})).rejects.toThrow('benchmark_retest_already_proposed')
  expect(rows('action_mandates')).toHaveLength(mandates)
  expect(rows('ops_operations')).toHaveLength(n)
  expect(changes().slice(1)).toEqual(before.slice(1))
  if(stage==='preview'||stage==='ancestor'||stage==='superseded'){
   if(stage==='ancestor')f.db.writeTx(d=>markPodAcceptanceStale(d,f.targetRef,f.clock.now(),'configuration_changed'))
   else if(stage==='superseded'){
    const other=f.store.tasks.createTask('owner-session','独立方案','benchmark')
    f.domain.preview(input(other))
   }else mark()
   expect(()=>f.domain.preview(input(task))).toThrow('benchmark_retest_member_unproved')
   expect(rows('benchmark_runs')).toHaveLength(stage==='superseded'?2:1)
   return
  }
  const preview=f.domain.preview(input(task))
  const command=rows('action_owner_commands').find(r=>r.task_id===task)!
  expect(JSON.parse(String(command.body_json)).command.memberRetest).toMatchObject({taskId:q.taskId,memberRef,stepName:'hpl',pin:request.retest.basisDigest,parentCredit:false})
  const approval={...f.domain.cas(task),domainPreviewId:preview.domainPreviewId,domainDigest:preview.domainDigest,actionRefs:preview.actionPreview.actions,decision:'approve' as const}
  const approve=(phase:1|2)=>f.domain.authority.approveBenchmarkWork({...approval,requestKey:'decide-'+phase,confirmationPhase:phase})
  expect(approve(1).decision).toBe('confirm_required')
  expect(rows('action_mandates')).toHaveLength(mandates)
  if(stage==='approval'){
   mark()
   expect(()=>approve(2)).toThrow()
   expect(rows('action_mandates')).toHaveLength(mandates)
   return
  }
  approve(2)
  const stepId=String(f.db.readTx(d=>d.prepare('SELECT step_id FROM benchmark_steps WHERE run_id=?').get(preview.runId)!.step_id))
  if(stage==='commit'){
   mark()
   await expect(f.domain.dispatch(task,stepId)).rejects.toThrow()
   expect(rows('ops_operations')).toHaveLength(n)
   expect(changes().slice(1)).toEqual(before.slice(1))
   return
  }
  if(stage==='permit'){
   let checked=false
   f.domain.hook.beforeStart=()=>{checked=true;mark()}
   const stopped=await f.domain.dispatch(task,stepId)
   expect(stopped.state).toBe('unknown')
   expect(rows('physical_holds').filter(r=>r.released_at===null)).toHaveLength(1)
   expect(await f.domain.dispatch(task,stepId)).toMatchObject({operationId:stopped.operationId,state:'unknown'})
   expect(rows('ops_operations')).toHaveLength(n+1)
   expect(checked).toBe(true)
   expect(changes().slice(1)).toEqual(before.slice(1))
   return
  }
  const op=await f.domain.dispatch(task,stepId)
  expect((await f.domain.effects.reconcile(op.operationId)).state).toBe('completed')
  const single=await new BenchmarkEvidence(f.db,f.pool).collect(task,op.operationId)
  expect(single.ready).toBe(true)
  expect(f.domain.verify(task)).toEqual({released:true})
  const delivery=new DeliveryService(f.db,f.clock.now)
  const child={targetRef:memberRef,scopeKind:'node' as const,taskId:task,revision:0,expectedGeneration:1}
  const standalone=delivery.preview(child)
  expect(standalone.ready).toBe(true)
  delivery.accept({...child,requestKey:'independent-accept',previewDigest:standalone.previewDigest})
  const coverage=f.db.readTx(d=>coverageReport(d,{taskId:q.taskId,targetRef:f.targetRef,now:f.clock.now()}))
  expect(coverage).toMatchObject({ready:false,required:{total:2,passed:1},planned:{total:2,passed:1}})
  expect(rows('ops_operations')).toHaveLength(n+1)
 }finally{await f.close()}
})
