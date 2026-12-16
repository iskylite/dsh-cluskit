import {describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {ConfigManagement,validateConfigBaselineDefinition} from '../packages/plugin-ops-store/src/config-management.ts'

const def={schema:'cluskit2-config-baseline/v1' as const,entries:[
 {domain:'outband' as const,group:'BMCConfig',instance:'bmc_snmptrap_notification',capability:'updatable' as const,postaction:'NONE' as const,want:{ServiceEnabled:true,TrapVersion:'V2'}},
 {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'5.10.134'},
]}
function fixture(){
 const db=new OpsDatabase(':memory:',true)
 db.writeTx(d=>d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('node:1','node','gpu-01','pending_debug',1,1)").run())
 db.writeTx(d=>d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('node:2','node','gpu-02','pending_identity',1,1)").run())
 return {db,cm:new ConfigManagement(db,()=>1000)}
}
describe('config management store: versioned baseline, bundle, bindings, observations',()=>{
 it('versions drafts, publishes immutably and sets a single default',()=>{
  const {db,cm}=fixture()
  const v1=cm.createConfigBaselineDraft({specId:'dcu-prod-baseline',name:'dcu-prod-baseline',description:'v1',definition:def})
  expect(v1).toMatchObject({specId:'dcu-prod-baseline',version:1,status:'draft',isDefault:false,publishedAt:null})
  const edited=cm.updateConfigBaselineDraft('dcu-prod-baseline',1,{description:'v1 edited'})
  expect(edited.description).toBe('v1 edited')
  const pub=cm.publishConfigBaselineDraft('dcu-prod-baseline',1)
  expect(pub.status).toBe('published');expect(pub.publishedAt).toBe(1000)
  expect(()=>cm.updateConfigBaselineDraft('dcu-prod-baseline',1,{description:'no'})).toThrow('config_baseline_published_immutable')
  expect(cm.setDefaultConfigBaseline('dcu-prod-baseline',1).isDefault).toBe(true)
  const v2=cm.createConfigBaselineDraft({specId:'dcu-prod-baseline',name:'dcu-prod-baseline',definition:{...def,entries:[...def.entries,{domain:'inband',group:'basic_param',instance:'time_zone',capability:'updatable',postaction:'NONE',want:'Asia/Shanghai'}]},baseVersion:1})
  expect(v2.version).toBe(2)
  cm.publishConfigBaselineDraft('dcu-prod-baseline',2);cm.setDefaultConfigBaseline('dcu-prod-baseline',2)
  expect(cm.listConfigBaselineSpecs().filter(x=>x.isDefault).map(x=>x.version)).toEqual([2])
  expect(cm.getConfigBaselineSpec('dcu-prod-baseline').version).toBe(2)
  db.close()
 })
 it('rejects definitions that are not the Cluskit2-MCP enum shape',()=>{
  expect(()=>validateConfigBaselineDefinition({schema:'x',entries:[]})).toThrow('invalid_config_baseline_definition')
  expect(()=>validateConfigBaselineDefinition({schema:'cluskit2-config-baseline/v1',entries:[{domain:'inband',group:'basic_param',instance:'selinux_status',capability:'check_only',postaction:'REBOOT',want:'disabled'}]})).toThrow('check_only_cannot_require_reboot')
 })
 it('creates and publishes debug bundle templates and binds them to assets',()=>{
  const {cm}=fixture()
  cm.createConfigBaselineDraft({specId:'b',name:'基线',definition:def});cm.publishConfigBaselineDraft('b',1)
  const t=cm.createDebugBundleTemplateDraft({templateId:'bundle',name:'DCU 训练标准组合模板',configBaselineSpecId:'b',configBaselineVersion:1,switches:{outband:true,inband:true},performanceBaseline:{items:['HPL']}})
  expect(t).toMatchObject({templateId:'bundle',version:1,status:'draft',isDefault:false})
  cm.publishDebugBundleTemplate('bundle',1);cm.setDefaultDebugBundleTemplate('bundle',1)
  expect(cm.getDebugBundleTemplate('bundle').isDefault).toBe(true)
  const binding=cm.bindAssetDebugTemplate({objectRef:'node:1',templateId:'bundle',templateVersion:1,stageSwitches:{inband:true}})
  expect(binding).toMatchObject({objectRef:'node:1',templateId:'bundle',templateVersion:1})
  expect(cm.listAssetDebugBindings()).toHaveLength(1)
  expect(()=>cm.bindAssetDebugTemplate({objectRef:'node:1',templateId:'bundle',templateVersion:99})).toThrow('debug_bundle_template_not_found')
 })
 it('appends observations with sampled_at and never mutates the desired template',()=>{
  const {db,cm}=fixture()
  cm.createConfigBaselineDraft({specId:'b',name:'基线',definition:def});cm.publishConfigBaselineDraft('b',1)
  const before=JSON.stringify(cm.getConfigBaselineSpec('b',1))
  const obs=cm.recordConfigObservation({objectRef:'node:1',source:'umodel_cache',sampledAt:500,values:{os_kernel_version:'5.10.134'},requestKey:'k1'})
  expect(obs.sampledAt).toBe(500);expect(obs.source).toBe('umodel_cache')
  cm.recordConfigObservation({objectRef:'node:1',source:'mcp_live',sampledAt:600,values:{os_kernel_version:'5.10.133'}})
  expect(cm.latestConfigObservation('node:1')?.sampledAt).toBe(600)
  expect(cm.listConfigObservations('node:1').map(o=>o.sampledAt)).toEqual([600,500])
  expect(JSON.stringify(cm.getConfigBaselineSpec('b',1))).toBe(before)
  expect(cm.recordConfigObservation({objectRef:'node:1',source:'mcp_live',sampledAt:600,values:{},requestKey:'k1'}).observationId).toBe(obs.observationId)
  expect(()=>cm.recordConfigObservation({objectRef:'node:1',sampledAt:0,values:{}})).toThrow('invalid_config_observation_time')
  db.close()
 })
 it('enforces the reboot gate state machine and accepts pending_identity assets',()=>{
  const {db,cm}=fixture()
  expect(db.readTx(d=>d.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref='node:2'").get()!.lifecycle_state)).toBe('pending_identity')
  const g=cm.createConfigUpdateGate({objectRef:'node:1',requestKey:'gate-1',requiresReboot:true,preview:{changes:1}})
  expect(g.state).toBe('previewed')
  expect(()=>cm.advanceConfigUpdateGate(g.gateId,'verified')).toThrow('invalid_config_update_gate_transition')
  cm.advanceConfigUpdateGate(g.gateId,'approved');cm.advanceConfigUpdateGate(g.gateId,'awaiting_reboot')
  expect(cm.listConfigUpdateGates('node:1')[0]?.state).toBe('awaiting_reboot')
  const waiting=cm.listConfigUpdateGates()[0]!
  expect(waiting.rebootObservedAt).toBeNull()
  for(const [source,state,delta] of [['umodel_cache','ok',1],['mcp_live','error',2],['mcp_live','ok',0]] as const){
   const obs=cm.recordConfigObservation({objectRef:'node:1',source,state,sampledAt:waiting.approvedAt!+delta,values:{}})
   expect(()=>cm.advanceConfigUpdateGate(g.gateId,'verifying',obs.observationId)).toThrow('config_update_evidence_invalid')
  }
  const live=cm.recordConfigObservation({objectRef:'node:1',source:'mcp_live',sampledAt:waiting.approvedAt!+3,values:{ok:true}})
  expect(cm.advanceConfigUpdateGate(g.gateId,'verifying',live.observationId).rebootObservedAt).not.toBeNull()
  cm.advanceConfigUpdateGate(g.gateId,'verified',live.observationId)
  expect(cm.listConfigUpdateGates('node:1')[0]).toMatchObject({state:'verified',requiresReboot:true})
  db.close()
 })
})
