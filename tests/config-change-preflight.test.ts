import {createRequire} from 'node:module'
import {ConfigurationAuditRemote,registerQualificationRoutes} from '../packages/plugin-cluskit-ops/src/qualification-remote.ts'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import {canonicalMcpJson} from '../packages/plugin-ops-mcp/src/index.ts'
import {assertConfigurationInstallProofIn} from '../packages/plugin-cluskit-ops/src/config-change-install-proof.ts'
import {ConfigurationDrainQueue} from '../packages/plugin-cluskit-ops/src/config-change-drain-queue.ts'
import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,chmodSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {backup} from '../packages/plugin-ops-store/src/backup.ts'
import {restore} from '../packages/plugin-ops-store/src/restore.ts'
import type {ChangePreview} from '../packages/plugin-cluskit-ops/src/config-audit-control.ts'
import {afterEach,expect,it} from 'vitest'
import {ActionAuthority,AssistantIdentity,openStore,type ActionBindingDefinition} from '../packages/plugin-ops-store/src/index.ts'
import {assessConfiguration,draftConfigurationChange} from '../packages/plugin-cluskit-ops/src/config-assessment.ts'
import {changePreflightProfiles,ConfigurationChangePreflight} from '../packages/plugin-cluskit-ops/src/config-change-preflight.ts'
import {verifyConfigurationFile} from '../packages/plugin-cluskit-ops/src/config-change-artifacts.ts'
import {ServingReadSources,type ServingReadGateway} from '../packages/plugin-cluskit-ops/src/serving-probe.ts'

const hash=(s:string)=>createHash('sha256').update(s).digest('hex'),digest='a'.repeat(64)
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn()})
function fixture(until=120){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'b04-evidence-')))
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const h=openStore(home,()=>{});let open=true;const close=()=>{if(open){open=false;h.close()}};cleanup.push(close)
 const identity=new AssistantIdentity(h.db);identity.bind('owner')
 const authority=new ActionAuthority(h.db)
 let current=true,drainSchema=true,wire=0,observed:number|undefined,serving=false
 authority.registerBindingAdapter('manual_sync_mcp',{validateBindingIn:(_d,x)=>{if(!current)throw Error('fixture_binding_revoked');return x},validateArgumentsIn(){throw Error('no argument commit in preflight')}})
 const yes={supported:true,verified:true,evidenceRefs:['fixture:protocol']},no={supported:false,verified:false,evidenceRefs:[]}
 const definition:ActionBindingDefinition={action:'configuration.install',effect:'device_write',transportKind:'manual_sync_mcp',providerId:'fixture',providerRevision:'1',
  toolName:'install',toolDigest:digest,inputSchema:{type:'object'},outputSchema:null,argsTemplate:{},targetMapping:{},effectMapping:{},
  risk:'destructive',verification:'automatic',capabilities:{start:yes,lookup:yes,status:yes,evidence:no,cancel:no,verify:yes,compensate:no},idempotency:'original_key',maxTargets:1,timeoutMs:5000}
 const binding=authority.reviewBinding({sessionId:'owner',expectedRevision:0,expectedBindingRevision:1,requestKey:'review-configuration',definition})
 const makeSource=(ref:string,toolName:string)=>({ref,revision:1,selection:{connectionId:'fixture-read',toolName,toolDigest:digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}})
 const gateway={
  servingReadCatalogIn(_tx:unknown,pin:{toolName:string}){
   const scheduler=pin.toolName==='scheduler',name=scheduler?'cluskit_serving_scheduler_v1':'cluskit_serving_probe_v1'
   const properties={contract:{type:'string',const:name},objectRef:{type:'string'},physicalKey:{type:'string'},observedAt:{type:'integer'},
    ...scheduler?{serving:{type:'boolean'},drained:{type:'boolean'},state:{type:'string'}}:{healthy:{type:'boolean'}}}
   return {credentialIdentity:pin.toolName+'-fixture',outputSchema:scheduler&&!drainSchema?null:{type:'object',additionalProperties:false,properties,required:Object.keys(properties)}}
  },
  async readServingTool(pin:{toolName:string},_revision:number,bindings:{targetsCsv:string},guard:()=>void){
   guard();wire++
   if(observed===undefined||pin.toolName!=='scheduler'||bindings.targetsCsv!=='192.0.2.9')throw Error('unexpected fixture wire')
   return {data:{contract:'cluskit_serving_scheduler_v1',objectRef:'node',physicalKey:'serial',serving,drained:!serving,state:serving?'SERVING':'DRAINED',observedAt:observed}}
  }
 } as unknown as ServingReadGateway
 const target={objectRef:'node',physicalKey:'serial',configurationRevision:'r1'}
 const report=assessConfiguration({targets:[target],topologyRevision:1,baseline:{id:'DTK',version:1,expected:{'dtk.version':'26.10'}},
  observations:[{...target,sourceRef:'config',receiptDigest:digest,observedAt:100,versions:{'dtk.version':'26.04'}}],now:105,maxAgeMs:10})
 const file=(ref:string,text:string)=>{const path=join(home,ref);writeFileSync(path,text,{mode:0o600});return {ref,path,sha256:hash(text),maxBytes:1024}}
 const artifact=file('update','reviewed package'),backup={...file('backup','exact backup bytes'),scopeDigest:digest,generation:1,targetRefs:['node']}
 const draft=draftConfigurationChange({report,artifact,bindingRef:binding.bindingId,probeRef:'business',backupRef:backup.ref,
  window:{notBefore:110,notAfter:until},batches:[['node']],reversibility:{kind:'manual_recovery'}})
 const preview={assessmentKey:'config-1',generation:1,scopeDigest:digest,draft,drainRef:'drain',compensationMode:'manual_only',
  requires:[],executable:false as const}
 const plan={...preview,previewDigest:hash(canonicalMcpJson(preview))}
 const profile={profileId:'first',binding,artifact,backup,drain:makeSource('drain','scheduler'),probe:makeSource('business','business_probe')}
 let sourceTime=116
 const reader=new ServingReadSources(h.db,gateway,()=>sourceTime)
 const service=new ConfigurationChangePreflight(changePreflightProfiles([profile]),authority,reader)
 return {profile,home,service,plan,binding,authority,close,db:h.db,reader,wire:()=>wire,allowDrain(at=115){observed=at;sourceTime=Math.max(sourceTime,at);serving=false},markServing(at:number){observed=at;sourceTime=Math.max(sourceTime,at);serving=true},failDrain(){observed=undefined},revoke(){current=false},removeDrainSchema(){drainSchema=false}}
}
it('checks real owner/action binding plus file bytes and independent catalogs without sending or claiming drain',async()=>{
 const f=fixture(),result=await f.service.inspect('first','owner',()=>f.plan)
 expect(result).toMatchObject({executable:false,artifact:{ref:'update',sha256:f.profile.artifact.sha256},
  backup:{ref:'backup',sha256:f.profile.backup.sha256},binding:{bindingRef:f.binding,activeConsumer:false}})
 expect(result.remaining).toContain('prove_current_drained')
 expect(JSON.stringify(result)).not.toContain(f.home)
 expect(f.wire()).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM ops_operations').get()?.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM physical_holds').get()?.n)).toBe(0)
 await expect(f.service.inspect('first','guest',()=>f.plan)).rejects.toThrow()
 f.revoke()
 await expect(f.service.inspect('first','owner',()=>f.plan)).rejects.toThrow('fixture_binding_revoked')
})
it('rejects unknown evidence identities, absent reviewed drain and same-stream substitutions before any wire',async()=>{
 const f=fixture()
 expect(()=>changePreflightProfiles([{...f.profile,probe:{...f.profile.probe,selection:f.profile.drain.selection}}])).toThrow('configuration_change_sources_not_independent')
 await expect(f.service.inspect('first','owner',()=>({...f.plan,generation:2}))).rejects.toThrow('configuration_change_preflight_scope_changed')
 f.removeDrainSchema()
 await expect(f.service.inspect('first','owner',()=>f.plan)).rejects.toThrow('serving_probe_unavailable')
 expect(f.wire()).toBe(0)
})
it('rejects replacement, unsafe file mode, symlinks, and evidence drift during the preflight',async()=>{
 const f=fixture(),pin=f.profile.artifact
 const link=join(f.home,'link');symlinkSync(pin.path,link)
 await expect(verifyConfigurationFile({...pin,path:link})).rejects.toThrow('configuration_artifact_unsafe_path')
 chmodSync(pin.path,0o620)
 await expect(verifyConfigurationFile(pin)).rejects.toThrow('configuration_artifact_unsafe_file')
 chmodSync(pin.path,0o600)
 let reads=0
 await expect(f.service.inspect('first','owner',()=>({...f.plan,previewDigest:reads++===0?digest:hash('drift')}))).rejects.toThrow('configuration_change_preflight_scope_changed')
 writeFileSync(pin.path,'replacement')
 expect(lstatSync(pin.path).isFile()).toBe(true)
 await expect(f.service.inspect('first','owner',()=>f.plan)).rejects.toThrow('configuration_artifact_digest_mismatch')
 expect(f.wire()).toBe(0)
})

it('retains an inert draft under the original owner key, with replay before file I/O and a final transactional fence',async()=>{
 const f=fixture(),expected=await f.service.inspect('first','owner',()=>f.plan)
 const q={profileId:'first',sessionId:'owner',requestKey:'keep',
  expectedEvidenceDigest:expected.evidenceDigest,draft:{assessmentKey:'config-1'} as ChangePreview}
 let final=f.plan
 const audit={previewChange:()=>f.plan,previewChangeIn:()=>final}
 await expect(f.service.retain('owner',{...q,expectedEvidenceDigest:hash('wrong')},audit)).rejects.toThrow('configuration_change_preflight_scope_changed')
 final={...f.plan,previewDigest:hash('changed in transaction')}
 await expect(f.service.retain('owner',q,audit)).rejects.toThrow('configuration_change_preflight_scope_changed')
 expect(f.service.read('owner','keep')).toBeNull()
 final=f.plan
 const saved=await f.service.retain('owner',q,audit)
 expect(saved).toMatchObject({replayed:false,draft:{executable:false,requestKey:'keep',evidence:{evidenceDigest:expected.evidenceDigest}}})
 writeFileSync(f.profile.artifact.path,'changed after draft')
 expect(await f.service.retain('owner',q,audit)).toEqual({...saved,replayed:true})
 await expect(f.service.retain('owner',{...q,expectedEvidenceDigest:hash('new')},audit)).rejects.toThrow('configuration_request_key_conflict')
 expect(()=>f.service.read('other','keep')).toThrow()
 expect(f.service.read('owner','keep')).toEqual(saved.draft)
 expect(f.wire()).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM work_mandates').get()?.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM ops_operations').get()?.n)).toBe(0)
 expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM physical_holds').get()?.n)).toBe(0)
})

it('refuses to restore a valid older archive that would erase the retained change draft',()=>{
 const f=fixture(),archive=join(dirname(f.home),'config-archive-'+randomUUID())
 cleanup.push(()=>rmSync(archive,{recursive:true,force:true}))
 f.close()
 backup(f.home,archive)
 const opened=openStore(f.home,()=>{})
 try{
  const a=new ActionAuthority(opened.db)
  a.retainConfigurationDraft({sessionId:'owner',requestKey:'new-draft',intentDigest:digest,expectedGeneration:1},()=>({kind:'configuration_change_draft_v1',executable:false as const}))
 }finally{opened.close()}
 expect(()=>restore(f.home,archive)).toThrow('target has unrepresented live evidence: action_owner_receipts')
})

it('accepts a drain read from UI without wire, consumes it once on daemon and stores immutable per-object proof',async()=>{
 const f=fixture(),evidence=await f.service.inspect('first','owner',()=>f.plan)
 const qDraft={profileId:'first',sessionId:'owner',requestKey:'drain-plan',expectedEvidenceDigest:evidence.evidenceDigest,draft:{assessmentKey:'config-1'} as ChangePreview}
 await f.service.retain('owner',qDraft,{previewChange:()=>f.plan,previewChangeIn:()=>f.plan})
 const q={sessionId:'owner',draftKey:'drain-plan',objectRef:'node',requestKey:'sample-1',expectedEvidenceDigest:evidence.evidenceDigest}
 let now=116,revision='r1'
 const targets=()=>({topologyRevision:1,targets:[{objectRef:'node',physicalKey:'serial',revision:1,configurationRevision:revision,snapshot:{address:'192.0.2.9'}}]})
 const audit={assertCurrentAssessmentIn(){}}
 const asRole=(role:'ui'|'daemon')=>({controlPlane:{role},readTx:f.db.readTx.bind(f.db),writeTx:f.db.writeTx.bind(f.db)})
 const ui=new ConfigurationDrainQueue(asRole('ui'),f.service,audit,f.reader,()=>now,targets)
 const daemon=new ConfigurationDrainQueue(asRole('daemon'),f.service,audit,f.reader,()=>now,targets)
 const assertDrain=()=>f.db.readTx(d=>daemon.assertCurrentDrainIn(d,q))
 expect(assertDrain).toThrow('configuration_change_current_drain_required')
 expect(ui.enqueue(q)).toMatchObject({state:'queued'})
 expect(ui.enqueue(q)).toMatchObject({state:'queued'})
 expect(()=>ui.enqueue({...q,objectRef:'other'})).toThrow('configuration_request_key_conflict')
 expect(()=>ui.enqueue({...q,objectRef:'other',requestKey:'different'})).toThrow('configuration_change_scope_changed')
 await ui.tick()
 expect(f.wire()).toBe(0)
 f.allowDrain()
 await Promise.all([daemon.tick(),daemon.tick()])
 expect(f.wire()).toBe(1)
 expect(ui.status(q)).toMatchObject({state:'settled',current:true,drained:true,executable:false,evidence:{observedAt:115}})
 expect(ui.enqueue(q)).toMatchObject({state:'settled',current:true})
 expect(assertDrain()).toMatchObject({observedAt:115})
 expect(()=>f.db.writeTx(d=>d.exec('UPDATE configuration_change_reads SET observed_at=116'))).toThrow('immutable_configuration_evidence')
 expect(()=>f.db.writeTx(d=>d.exec('INSERT OR REPLACE INTO configuration_change_reads SELECT * FROM configuration_change_reads'))).toThrow('immutable_configuration_evidence')
 expect(()=>f.db.writeTx(d=>d.exec("INSERT INTO configuration_change_reads SELECT 'different',draft_receipt_key,'unknown',read_kind,generation,scope_digest,observed_at,recorded_at,evidence_json FROM configuration_change_reads"))).toThrow('configuration_change_read_scope_changed')
 ui.enqueue({...q,requestKey:'drift'})
 revision='r2'
 await daemon.tick()
 expect(ui.status({...q,requestKey:'drift'})).toMatchObject({state:'rejected',reason:'configuration_change_scope_changed'})
 expect(ui.status(q)).toMatchObject({state:'settled',current:false,drained:false})
 revision='r1'
 f.failDrain()
 ui.enqueue({...q,requestKey:'transport-failure'})
 await daemon.tick()
 expect(ui.status({...q,requestKey:'transport-failure'})).toMatchObject({state:'rejected',reason:'configuration_change_drain_unavailable'})
 expect(f.wire()).toBe(2)
 expect(assertDrain).toThrow('configuration_change_current_drain_required')
 expect(ui.status(q)).toMatchObject({state:'settled',current:false,drained:false})
 expect(ui.readiness({sessionId:q.sessionId,draftKey:q.draftKey,objectRef:q.objectRef,expectedEvidenceDigest:q.expectedEvidenceDigest}))
  .toMatchObject({drain:'unverified',executable:false})
 // A later read of a cached observation at the failure timestamp is not a recovery.
 f.allowDrain(116)
 ui.enqueue({...q,requestKey:'cached-after-failure'})
 await daemon.tick()
 expect(assertDrain).toThrow('configuration_change_current_drain_required')
 now=117
 f.allowDrain(now)
 ui.enqueue({...q,requestKey:'fresh-after-failure'})
 await daemon.tick()
 expect(ui.status({...q,requestKey:'fresh-after-failure'})).toMatchObject({state:'settled',current:true,drained:true})
 now=118
 f.markServing(now)
 ui.enqueue({...q,requestKey:'newer-serving'})
 await daemon.tick()
 expect(ui.status({...q,requestKey:'newer-serving'})).toMatchObject({state:'settled',drained:false})
 expect(assertDrain).toThrow('configuration_change_current_drain_required')
 expect(ui.status(q)).toMatchObject({state:'settled',current:false,drained:false})
 now=121
 expect(ui.status(q)).toMatchObject({state:'settled',current:false,drained:false})
 expect(f.wire()).toBe(5)
 for(const table of ['ops_operations','physical_holds','work_mandates'])expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM '+table).get()?.n)).toBe(0)
 await Promise.all([ui.close(),daemon.close()])
})

it('leaves old drain commands untouched before LIMIT and after a fence change during the read',async()=>{
 const f=fixture()
 let now=116
 const make=async(generation:number)=>{
  const profile={...f.profile,backup:{...f.profile.backup,generation}}
  const service=new ConfigurationChangePreflight(changePreflightProfiles([profile]),f.authority,f.reader)
  const {previewDigest,...body}=f.plan
  const plan={...body,generation,previewDigest:hash(canonicalMcpJson({...body,generation}))}
  const {evidenceDigest}=await service.inspect('first','owner',()=>plan)
  const draftKey='plan-'+generation
  await service.retain('owner',{profileId:'first',sessionId:'owner',requestKey:draftKey,
   expectedEvidenceDigest:evidenceDigest,draft:{assessmentKey:'config-1'} as ChangePreview},{previewChange:()=>plan,previewChangeIn:()=>plan})
  const targets=()=>({topologyRevision:1,targets:[{objectRef:'node',physicalKey:'serial',revision:1,configurationRevision:'r1',snapshot:{address:'192.0.2.9'}}]})
  const queue=new ConfigurationDrainQueue(f.db,service,{assertCurrentAssessmentIn(){}},f.reader,()=>now,targets)
  const request=(requestKey:string)=>({sessionId:'owner',draftKey,objectRef:'node',requestKey,expectedEvidenceDigest:evidenceDigest})
  return {queue,request}
 }
 const pending=()=>f.db.readTx(tx=>tx.prepare("SELECT * FROM ops_outbox WHERE id GLOB 'configuration-drain:*' AND settled_at IS NULL ORDER BY id").all())
 const old=await make(1)
 for(let i=0;i<5;i++)old.queue.enqueue(old.request('old-'+i))
 const saved=pending()
 expect(saved).toHaveLength(5)
 f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_generation=2'))
 now=117
 const current=await make(2)
 const live=current.request('live')
 current.queue.enqueue(live)
 f.allowDrain(117)
 await current.queue.tick()
 expect.soft(f.wire()).toBe(1)
 expect.soft(current.queue.status(live)).toMatchObject({state:'settled',drained:true})
 expect.soft(old.queue.status(old.request('old-0'))).toMatchObject({state:'stale'})
 expect.soft(pending()).toEqual(saved)
 const race=current.request('race')
 current.queue.enqueue(race)
 const before=pending(),read=f.reader.read.bind(f.reader)
 f.reader.read=async(...args)=>{
  const sample=await read(...args)
  f.db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  return sample
 }
 await current.queue.tick()
 expect.soft(pending()).toEqual(before)
 expect.soft(current.queue.status(race)).toMatchObject({state:'stale'})
 expect.soft(f.wire()).toBe(2)
 await current.queue.tick()
 expect.soft(pending()).toEqual(before)
 expect.soft(f.wire()).toBe(2)
 for(const table of ['ops_operations','physical_holds','work_mandates'])expect(f.db.readTx(tx=>tx.prepare('SELECT 1 FROM '+table).all())).toEqual([])
 await Promise.all([old.queue.close(),current.queue.close()])
})

it('uses real reviewed MCP stdio and exact target through the drain queue without running an Operation',async()=>{
 const f=fixture(),gateway=new Gateway(f.db,f.home),review=installFixtureReadReviewer(f.db,gateway)
 const control=join(f.home,'source.json'),wire=join(f.home,'source-wire.jsonl'),jobs=join(f.home,'source-jobs.json')
 try{
  gateway.bindAssistant('owner')
  writeFileSync(control,JSON.stringify({now:115,nodes:{'192.0.2.9':{objectRef:'node',physicalKey:'serial'}}}),{mode:0o600})
  const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('./fixtures/serving-domain-native.mjs',import.meta.url)),control,wire,jobs],env:[]}
  const conn=gateway.save({name:'Isolated B04 source',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(conn)
  const tools=gateway.list()[0]!.tools
  const source=(ref:string,toolName:string)=>{
   const tool=tools.find(t=>t.toolName===toolName)!
   review.review({...conn,toolName,digest:tool.digest},'owner')
   return {ref,revision:conn.revision,selection:{connectionId:conn.connectionId,toolName,toolDigest:tool.digest,argsTemplate:{nodes:{$cluskit:'targetsCsv' as const},sync:true},resultMapping:'model' as const}}
  }
  const reader=new ServingReadSources(f.db,gateway,()=>116)
  const service=new ConfigurationChangePreflight(changePreflightProfiles([{...f.profile,drain:source('drain','scheduler_probe'),probe:source('business','business_probe')}]),f.authority,reader)
  const evidence=await service.inspect('first','owner',()=>f.plan)
  await service.retain('owner',{profileId:'first',sessionId:'owner',requestKey:'real-drain-plan',expectedEvidenceDigest:evidence.evidenceDigest,draft:{assessmentKey:'config-1'} as ChangePreview},
   {previewChange:()=>f.plan,previewChangeIn:()=>f.plan})
  const asRole=(role:'ui'|'daemon')=>({controlPlane:{role},readTx:f.db.readTx.bind(f.db),writeTx:f.db.writeTx.bind(f.db)})
  const targets=()=>({topologyRevision:1,targets:[{objectRef:'node',physicalKey:'serial',revision:1,configurationRevision:'r1',snapshot:{address:'192.0.2.9'}}]})
  const audit={assertCurrentAssessmentIn(){}}
  const q={sessionId:'owner',draftKey:'real-drain-plan',objectRef:'node',requestKey:'real-read',expectedEvidenceDigest:evidence.evidenceDigest}
  const ui=new ConfigurationDrainQueue(asRole('ui'),service,audit,reader,()=>116,targets)
  const daemon=new ConfigurationDrainQueue(asRole('daemon'),service,audit,reader,()=>116,targets)
  try{
   expect(ui.enqueue(q)).toMatchObject({state:'queued'})
   await ui.tick()
   await daemon.tick()
   expect(ui.status(q)).toMatchObject({current:true,drained:true,state:'settled',executable:false})
   expect(ui.enqueue(q)).toMatchObject({state:'settled'})
   expect(readFileSync(wire,'utf8').trim().split('\n').map(line=>{const {name,args}=JSON.parse(line);return {name,args}}))
    .toEqual([{name:'scheduler_probe',args:{nodes:'192.0.2.9',sync:true}}])
   expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM ops_operations').get()?.n)).toBe(0)
  }finally{await Promise.all([ui.close(),daemon.close()])}
 }finally{review.close();await gateway.close()}
})

it('requires pinned installation-side bytes and a separate, exact backup restore; cannot issue a write permit',async()=>{
 const f=fixture(),evidence=await f.service.inspect('first','owner',()=>f.plan)
 const draft={kind:'configuration_change_draft_v1' as const,profileId:'first',requestKey:'install-proof',plan:f.plan,evidence,executable:false as const}
 const installerPin={providerId:evidence.binding.providerId,providerRevision:evidence.binding.providerRevision,credentialIdentity:'installer-test-only',catalogDigest:hash('installer-reviewed')}
 const recoveryPin={providerId:'restore-fixture',providerRevision:'2',credentialIdentity:'restore-test-only',catalogDigest:hash('isolated-restore-reviewed')}
 const install={receiptId:'installer-1',kind:'installer_artifact_observed_v1',catalogDigest:installerPin.catalogDigest,bindingSha256:evidence.binding.bindingRef.sha256,
  draftEvidenceDigest:evidence.evidenceDigest,objectRef:'node',physicalKey:'serial',generation:1,oldConfigurationRevision:'r1',
  artifactRef:evidence.artifact.ref,artifactSha256:evidence.artifact.sha256,observedAt:114,expectedVersionsDigest:hash(canonicalMcpJson({'dtk.version':'26.10'}))}
 const recoveryTarget={physicalKey:'test-restore-chassis',isolationEvidenceDigest:hash('verified-isolation')}
 const restored={receiptId:'restore-1',kind:'independent_backup_restore_verified_v1',catalogDigest:recoveryPin.catalogDigest,
  draftEvidenceDigest:evidence.evidenceDigest,objectRef:'node',physicalKey:'serial',generation:1,scopeDigest:f.plan.scopeDigest,configurationRevision:'r1',
  backupRef:evidence.backup.ref,backupSha256:evidence.backup.sha256,isolatedPhysicalKey:recoveryTarget.physicalKey,isolationEvidenceDigest:recoveryTarget.isolationEvidenceDigest,
  restoredValuesDigest:hash(canonicalMcpJson({'dtk.version':'26.04'})),completedAt:109}
 const q={draft,objectRef:'node',target:{objectRef:'node',physicalKey:'serial',configurationRevision:'r1',revision:1,snapshot:{address:'192.0.2.9'}},
  topologyRevision:1,generation:1,binding:{...evidence.binding,activeConsumer:true},installerPin,recoveryPin,recoveryTarget,installReceiptId:'installer-1',
  restoreReceiptId:'restore-1',now:116,maxAgeMs:30}
 const verify=(change:Partial<typeof q>={},installer:unknown=install,backup:unknown=restored,installHead=installerPin)=>f.db.readTx(d=>
  assertConfigurationInstallProofIn(d,{installer:{currentIn:()=>installHead,receiptIn:()=>installer},restore:{currentIn:()=>recoveryPin,receiptIn:()=>backup}},{...q,...change}))
 const valid=verify()
 expect(valid).toMatchObject({artifactSha256:evidence.artifact.sha256,expectedVersionsDigest:install.expectedVersionsDigest,objectRef:'node',generation:1})
 expect(verify()).toEqual(valid)
 for(const bad of [null,{...install,artifactSha256:hash('different-install-bytes')},{...install,physicalKey:'other'},
  {...install,observedAt:117},{...install,expectedVersionsDigest:'r1'},{...install,writeAuthorized:true}])
  expect(()=>verify({},bad)).toThrow('configuration_install_artifact_unproved')
 for(const bad of [null,{...restored,kind:'backup_exists'},{...restored,isolatedPhysicalKey:'serial'},
  {...restored,restoredValuesDigest:hash('wrong-versions')},{...restored,completedAt:85}])
  expect(()=>verify({},install,bad)).toThrow('configuration_install_restore_unproved')
 expect(()=>verify({generation:2})).toThrow('configuration_install_proof_scope_changed')
 expect(()=>verify({binding:evidence.binding})).toThrow('configuration_install_proof_scope_changed')
 expect(()=>verify({},install,restored,{...installerPin,credentialIdentity:'rotated'})).toThrow('configuration_install_proof_source_unavailable')
 expect(f.wire()).toBe(0)
 for(const table of ['ops_operations','physical_holds','work_mandates'])
  expect(f.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM '+table).get()?.n)).toBe(0)
})

async function retainedDrain(){
 const f=fixture(50000),evidence=await f.service.inspect('first','owner',()=>f.plan)
 const q={sessionId:'owner',draftKey:'retained',objectRef:'node',expectedEvidenceDigest:evidence.evidenceDigest}
 await f.service.retain('owner',{profileId:'first',sessionId:q.sessionId,requestKey:q.draftKey,expectedEvidenceDigest:q.expectedEvidenceDigest,draft:{assessmentKey:'config-1'} as ChangePreview},
  {previewChange:()=>f.plan,previewChangeIn:()=>f.plan})
 let now=116
 const targets=()=>({topologyRevision:1,targets:[{objectRef:'node',physicalKey:'serial',revision:1,configurationRevision:'r1',snapshot:{address:'192.0.2.9'}}]})
 const queue=new ConfigurationDrainQueue(f.db,f.service,{assertCurrentAssessmentIn(){}},f.reader,()=>now,targets)
 return {...f,q,queue,at(t:number){now=t},async sample(){f.allowDrain();queue.enqueue({...q,requestKey:'sample'});await queue.tick()}}
}
it('projects B04 readiness over owner Typert without a write domain, caller proofs or implicit reads',async()=>{
 const f=await retainedDrain()
 const reqDsh=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
 const base=createRequire(reqDsh.resolve('@deepseek-ai/dsh-base/package.json'))
 const load=(name:string)=>import(pathToFileURL(base.resolve('@deepseek-ai/'+name)).href)
 const {Context}=await load('cordis'),ctx=new Context()
 try{
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway'])await ctx.plugin((await load(name)).default)
  ctx.provide('cluskitOps',{configurationDrain:f.queue});registerQualificationRoutes(ctx);await ctx.plugin(ConfigurationAuditRemote)
  const {Peer}=await load('dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.configuration',method:'changeReadiness',args:{request}})
  await expect(send(f.q,guest)).rejects.toThrow()
  for(const patch of [{sessionId:'ordinary'},{objectRef:'unknown'},{draftKey:'unknown'},{expectedEvidenceDigest:hash('wrong')},{drained:true},{approval:true},{providerId:'fixture'}])
   await expect(send({...f.q,...patch})).rejects.toThrow()
  const changes=()=>f.db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()?.n)
  const before=changes()
  f.at(109)
  expect(await send(f.q)).toMatchObject({window:'not_started',drain:'missing',executable:false})
  f.at(116)
  expect(await send(f.q)).toMatchObject({stage:'draft_retained',scope:{batch:0,canary:true,predecessorCount:0,memberCount:1,batchCount:1},window:'open',drain:'missing',localDomain:'unregistered',executable:false})
  expect(f.wire()).toBe(0)
  expect(changes()).toBe(before)
  await f.sample()
  const unregister=f.authority.registerConsumer('manual_sync_mcp')
  const settled=changes(),status=await send(f.q)
  unregister()
  expect(status).toMatchObject({drain:'current',localDomain:'unregistered',installerProof:'not_evaluated',restoreProof:'not_evaluated',approval:'not_evaluated',executable:false})
  expect(JSON.stringify(status)).not.toMatch(/fixture|credential|sha256|physicalKey|bindingId|providerId|serial|192\.0\.2/u)
  f.at(30115)
  expect(await send(f.q)).toMatchObject({drain:'current'})
  f.at(30116)
  expect(await send(f.q)).toMatchObject({drain:'expired'})
  f.at(50000)
  expect(await send(f.q)).toMatchObject({window:'closed',executable:false})
  expect(changes()).toBe(settled)
  expect(f.wire()).toBe(1)
  for(const table of ['ops_operations','physical_holds','work_mandates','configuration_plans'])expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM '+table).get()?.n)).toBe(0)
 }finally{await ctx.fiber.dispose();await f.queue.close()}
})
it.each(['artifact','backup','rebind'] as const)('does not reuse an old B04 drain after %s changes',async change=>{
 const f=await retainedDrain()
 await f.sample()
 let q=f.q
 if(change==='rebind'){
  new AssistantIdentity(f.db).rebind({sessionId:'owner',targetSessionId:'next',expectedRevision:1,requestKey:'switch',cutoff:0})
  q={...q,sessionId:'next'}
  expect(f.service.read('next',q.draftKey)).toMatchObject({executable:false})
 }else f.service.profiles[0]![change].sha256=hash('different bytes')
 expect(()=>f.db.readTx(d=>f.queue.assertCurrentDrainIn(d,q))).toThrow()
 expect(()=>f.queue.enqueue({...q,requestKey:'new'})).toThrow()
 expect(f.queue.readiness(q)).toMatchObject({drain:'unverified',executable:false})
 expect(f.wire()).toBe(1)
 await f.queue.close()
})
it('requires fresh review after rebinding even when the operator explicitly reuses identical configuration',async()=>{
 const f=await retainedDrain()
 const definition=f.authority.bindings('owner')[0]!.definition
 new AssistantIdentity(f.db).rebind({sessionId:'owner',targetSessionId:'next',expectedRevision:1,requestKey:'switch',cutoff:0})
 await expect(f.service.inspect('first','next',()=>f.plan)).rejects.toThrow('configuration_action_binding_changed')
 expect(f.service.read('next',f.q.draftKey)).toMatchObject({executable:false})
 const request={sessionId:'next',expectedRevision:1,expectedBindingRevision:2,requestKey:'review-again',definition}
 const fresh=f.authority.reviewBinding(request)
 expect(fresh).toEqual({...f.binding,version:2})
 expect(f.authority.reviewBinding(request)).toEqual(fresh)
 expect(f.authority.reviewConfigurationBinding('next',fresh)).toMatchObject({authorizationEpoch:2})
 expect(()=>f.authority.reviewConfigurationBinding('next',f.binding)).toThrow('configuration_action_binding_changed')
 expect(f.wire()).toBe(0)
 await f.queue.close()
})
it('rechecks the selected backup after enqueue, and never promotes a later contrary observation',async()=>{
 const f=await retainedDrain()
 const pin=f.service.profiles[0]!.backup,previous=pin.sha256
 const first={...f.q,requestKey:'queued'}
 f.queue.enqueue(first)
 pin.sha256=hash('new backup')
 await f.queue.tick()
 expect(f.queue.status(first)).toMatchObject({state:'rejected'})
 expect(f.wire()).toBe(0)
 pin.sha256=previous
 await f.sample()
 expect(f.queue.readiness(f.q)).toMatchObject({drain:'current'})
 f.markServing(116)
 f.queue.enqueue({...f.q,requestKey:'new-sample'})
 await f.queue.tick()
 expect(f.queue.readiness(f.q)).toMatchObject({drain:'unverified',executable:false})
 expect(f.wire()).toBe(2)
 await f.queue.close()
})
