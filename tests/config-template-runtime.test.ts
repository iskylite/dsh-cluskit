import {createHash} from 'node:crypto'
import {describe,expect,it} from 'vitest'
import {OpsDatabase,bindAssistantIdentityIn} from '../packages/plugin-ops-store/src/index.ts'
import {ConfigTemplateRuntime,type ConfigMgtGateway} from '../packages/plugin-cluskit-ops/src/config-template-runtime.ts'
import {HealthMonitor} from '../packages/plugin-cluskit-ops/src/health-monitor.ts'
import {Incidents} from '../packages/plugin-cluskit-ops/src/incidents.ts'
import {NhcService} from '../packages/plugin-cluskit-ops/src/nhc.ts'
import {Lifecycle} from '../packages/plugin-cluster-ledger/src/lifecycle.ts'

const definition={schema:'cluskit2-config-baseline/v1' as const,entries:[
 {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'5.10.134'},
 {domain:'inband' as const,group:'basic_param',instance:'selinux_status',capability:'updatable' as const,postaction:'REBOOT' as const,want:'disabled'},
]}
function fixture(){
 const db=new OpsDatabase(':memory:',true)
 db.writeTx(d=>{
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:1','node','gpu-01','in_service','healthy','discovered',1,1,1)").run()
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:2','node','gpu-02','pending_identity','unknown','discovered',1,1,1)").run()
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('obs-in','node:1','inband_ssh',100,100,'healthy',?)").run(JSON.stringify({address:'10.99.0.10',hostname:'gpu-01',serial:'S1'}))
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('obs-out','node:1','outband_redfish',100,100,'healthy',?)").run(JSON.stringify({address:'10.99.1.10'}))
 })
 return {db,runtime:new ConfigTemplateRuntime(db)}
}
function seedBaseline(rt:ConfigTemplateRuntime){
 const b=rt.management.createConfigBaselineDraft({specId:'baseline-1',name:'基线1',definition})
 rt.management.publishConfigBaselineDraft('baseline-1',b.version)
 const t=rt.management.createDebugBundleTemplateDraft({templateId:'tpl-1',name:'模板1',configBaselineSpecId:'baseline-1',configBaselineVersion:b.version})
 rt.management.publishDebugBundleTemplate('tpl-1',t.version)
 rt.management.bindAssetDebugTemplate({objectRef:'node:1',templateId:'tpl-1',templateVersion:t.version})
}
describe('ConfigTemplateRuntime 真实后端链路',()=>{
 it('reads/writes config_observations and evaluates a bound baseline',()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.999',selinux_status:'disabled'},500)
  const v=runtime.configView('node:1')
  expect(v.baseline?.specId).toBe('baseline-1')
  expect(v.observation?.sampledAt).toBe(500)
  expect(v.summary).toMatchObject({total:2,different:1,matched:1,waivable:true,requiresReboot:false})
  expect(v.rows.find(r=>r.instance==='os_kernel_version')?.status).toBe('different')
  expect(runtime.latestObservation('node:1')?.source).toBe('umodel_cache')
  db.close()
 })
 it('persists check-only waivers in the audit table and blocks non-check-only waivers',()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.999',selinux_status:'disabled'},500)
  const w=runtime.waiveCheckOnlyDiff({objectRef:'node:1',instances:['os_kernel_version'],note:'临时压测'})
  expect(w.waiverId).toMatch(/^config-waiver:/)
  expect(runtime.listWaivers('node:1')).toHaveLength(1)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'enabled'},600)
  expect(()=>runtime.waiveCheckOnlyDiff({objectRef:'node:1',instances:['selinux_status']})).toThrow('readonly_waiver_requires_check_only_differences')
  db.close()
 })
 it('REBOOT gate: preview -> approve holds awaiting_reboot until a second gather matches',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'enabled'},500)
  const {gate,preview}=runtime.createUpdateGate({objectRef:'node:1',requestKey:'gate-1'})
  expect(preview.requiresReboot).toBe(true);expect(preview.rebootItems).toContain('selinux_status')
  expect(runtime.approveUpdateGate(gate.gateId).state).toBe('awaiting_reboot')
  const miss=runtime.verifyUpdateGate(gate.gateId,'node:1')
  expect(miss.verified).toBe(false)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'disabled'},600,'error')
  expect(await runtime.verifyUpdateGateNow(gate.gateId,'node:1')).toMatchObject({verified:false,reason:'gather_tool_unavailable',gate:{state:'awaiting_reboot',rebootObservedAt:null}})
  expect(runtime.verifyUpdateGate(gate.gateId,'node:1').verified).toBe(false)
  addReadTool(db)
  const live=new ConfigTemplateRuntime(db,{async debug(){return {values:{os_kernel_version:'5.10.134',selinux_status:'disabled'}}}})
  const ok=await live.verifyUpdateGateNow(gate.gateId,'node:1')
  expect(ok).toMatchObject({verified:true})
  expect(runtime.management.listConfigUpdateGates('node:1')[0]?.state).toBe('verified')
  db.close()
 })
 it('seeding from observation produces candidates and commit creates baseline + template',()=>{
  const {db,runtime}=fixture()
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'disabled'},500)
  const draft=runtime.seedingDraftFromObservation('node:1')
  expect(draft.candidates.find(c=>c.instance==='os_kernel_version')?.capability).toBe('check_only')
  const out=runtime.commitSeeding({name:'标杆基线',objectRef:'node:1',candidates:draft.candidates,publish:true})
  expect(out.baseline.status).toBe('published');expect(out.template.status).toBe('published')
  expect(runtime.seedingNodeCandidates()[0]).toMatchObject({objectRef:'node:1',recommended:false})
  db.close()
 })
 it('generic lifecycle rejects missing identity and only promotes after all three aliases exist',()=>{
  const {db}=fixture(),lc=new Lifecycle(db)
  try{
   const apply=()=>lc.apply({objectRef:'node:2',targetState:'pending_debug',expectedRevision:1,expectedGeneration:1,reason:'identity verified',requestKey:'identity-test'})
   for(const kind of ['serial','system_uuid','ethernet_mac']){
    expect(apply).toThrow('identity_triad_incomplete')
    db.writeTx(d=>d.prepare("INSERT INTO discovery_identity_aliases VALUES(?,'node:2',?,?,1,1)").run(kind,kind,'value-'+kind))
   }
   apply()
   expect(db.readTx(d=>d.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref='node:2'").get()?.lifecycle_state)).toBe('pending_debug')
  }finally{db.close()}
 })
 it('promotes pending_identity after the triad is complete and reads real IP addresses',()=>{
  const {db,runtime}=fixture()
  expect(runtime.promotePendingIdentity('node:2')).toMatchObject({promoted:false})
  db.writeTx(d=>{
   for(const [i,k] of ['serial','system_uuid','ethernet_mac'].entries())d.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,?,?)').run('a'+i,'node:2',k,'v'+i,1,1)
  })
  expect(runtime.promotePendingIdentity('node:2')).toMatchObject({promoted:true,lifecycleState:'pending_debug'})
  expect(runtime.assetNetworkAddresses('node:1')).toEqual({inband:'10.99.0.10',outband:'10.99.1.10'})
  db.close()
 })
 it('converts hpc.efficiency text with 95% margin',()=>{
  const {runtime}=fixture()
  const text='Version: 0.2\nSeries:\n  - Product: X\n    Platform: CPU\n    Model: Y\n    Rmax: 5.2\n    Effi: 0.85'
  const r=runtime.importPerformanceBaseline({text,marginPct:95})
  expect(r.items[0]?.threshold).toBe(4.94)
 })
})

it('rejects conflicting sources and duplicate values without recording success or closing the gate',async()=>{
 const {db,runtime}=fixture();seedBaseline(runtime);addReadTool(db)
 try{
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'enabled'},500)
  const {gate}=runtime.createUpdateGate({objectRef:'node:1',requestKey:'ambiguous'})
  runtime.approveUpdateGate(gate.gateId)
  db.writeTx(d=>d.exec(`
INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c2','c2','stdio','{}','healthy',1,1,1,1);
INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c2','gather_node','','{}',1,0,'digest',1,'read_only',1,'digest',NULL);`))
  const calls:string[]=[]
  const rt=new ConfigTemplateRuntime(db,{async debug(q){calls.push(q.connectionId);return {values:{selinux_status:q.connectionId==='c2'||q.toolName==='gather_bmc'?'disabled':'enabled'}}}})
  await expect(rt.verifyUpdateGateNow(gate.gateId,'node:1')).resolves.toMatchObject({verified:false,reason:'gather_failed:configmgt_source_ambiguous'})
  expect(calls).toEqual([])
  db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET connection_id='c1',tool_name='gather_bmc' WHERE connection_id='c2'"))
  await expect(rt.verifyUpdateGateNow(gate.gateId,'node:1')).resolves.toMatchObject({verified:false,reason:'gather_failed:configmgt_field_conflict:selinux_status'})
  expect(rt.listObservations('node:1').map(o=>o.source)).toEqual(['umodel_cache'])
  expect(rt.management.listConfigUpdateGates()[0]?.state).toBe('awaiting_reboot')
 }finally{db.close()}
})
function addReadTool(db:OPS_DB_TYPE){
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','c1','stdio','{}','healthy',1,1,1,1)").run()
  d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1','gather_node','','{}',1,0,?,1,'read_only',1,?,NULL)").run('a'.repeat(64),'a'.repeat(64))
 })
}
type OPS_DB_TYPE=InstanceType<typeof OpsDatabase>
describe('mcp_live Gateway.debug 闭环',()=>{
 it('gatherLive calls Gateway.debug and records config_observations(mcp_live,sampled_at) without touching templates',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime);addReadTool(db)
  const before=JSON.stringify(runtime.management.listConfigBaselineSpecs())
  let seen:any
  const gw:ConfigMgtGateway={async debug(q){seen=q;return {values:{os_kernel_version:'5.10.134',selinux_status:'disabled'}}}}
  const rt=new ConfigTemplateRuntime(db,gw)
  const obs=await rt.gatherLive('node:1')
  expect(obs.source).toBe('mcp_live');expect(obs.sampledAt).toBeGreaterThan(0)
  expect(obs.values).toMatchObject({os_kernel_version:'5.10.134',selinux_status:'disabled'})
  expect(seen).toMatchObject({toolName:'gather_node',args:{node:'node:1'}})
  expect(runtime.management.latestConfigObservation('node:1')?.source).toBe('mcp_live')
  expect(JSON.stringify(runtime.management.listConfigBaselineSpecs())).toBe(before)
  db.close()
 })
 it('ignores unauthorized tools and rejects with configmgt_read_tool_unavailable',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','c1','stdio','{}','healthy',1,1,1,1)").run()
   d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,schema_error) VALUES('c1','gather_node','','{}',1,0,?,0,NULL)").run('a'.repeat(64))
  })
  const rt=new ConfigTemplateRuntime(db,{async debug(){throw Error('must_not_call')}})
  await expect(rt.gatherLive('node:1')).rejects.toThrow('configmgt_read_tool_unavailable')
  db.close()
 })
 it('missing read-only tool rejects and never records observation nor changes baseline',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  const before=JSON.stringify(runtime.management.listConfigBaselineSpecs())
  const rt=new ConfigTemplateRuntime(db,{async debug(){throw Error('must_not_call')}})
  await expect(rt.gatherLive('node:1')).rejects.toThrow('configmgt_read_tool_unavailable')
  expect(runtime.management.listConfigObservations('node:1')).toHaveLength(0)
  expect(JSON.stringify(runtime.management.listConfigBaselineSpecs())).toBe(before)
  db.close()
 })
 it('Gateway.debug failure rejects and leaves observations and baseline unchanged',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime);addReadTool(db)
  const before=JSON.stringify(runtime.management.listConfigBaselineSpecs())
  const rt=new ConfigTemplateRuntime(db,{async debug(){throw Error('gateway_debug_failed')}})
  await expect(rt.gatherLive('node:1')).rejects.toThrow('gateway_debug_failed')
  expect(runtime.management.listConfigObservations('node:1')).toHaveLength(0)
  expect(JSON.stringify(runtime.management.listConfigBaselineSpecs())).toBe(before)
  db.close()
 })
})

describe('模板绑定继承（node → POD/父域 → global default → latest published）',()=>{
 it('node 未直绑但所属 POD 已绑时命中 POD 模板而非全局默认；节点直绑优先于 POD',()=>{
  const {db,runtime}=fixture()
  db.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('pod:1','pod','pod-01','in_service','healthy','discovered',1,1,1)").run()
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:3','node','gpu-03','in_service','healthy','discovered',1,1,1)").run()
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES('rel-pod-node2','membership','physical_parent','pod:1','node:2','{}',1,1)").run()
  })
  const mk=(specId:string,want:string)=>{const b=runtime.management.createConfigBaselineDraft({specId,name:specId,definition:{schema:'cluskit2-config-baseline/v1',entries:[{domain:'inband',group:'os',instance:'os_kernel_version',capability:'check_only',postaction:'NONE',want}]}});runtime.management.publishConfigBaselineDraft(specId,b.version);return b}
  mk('global-base','global-want');runtime.management.setDefaultConfigBaseline('global-base',1)
  mk('pod-base','pod-want');const pt=runtime.management.createDebugBundleTemplateDraft({templateId:'pod-tpl',name:'pod tpl',configBaselineSpecId:'pod-base',configBaselineVersion:1});runtime.management.publishDebugBundleTemplate('pod-tpl',pt.version);runtime.management.bindAssetDebugTemplate({objectRef:'pod:1',templateId:'pod-tpl',templateVersion:1})
  expect(runtime.baselineForAsset('node:2')?.specId).toBe('pod-base')
  const pv=runtime.configView('node:2');expect(pv.bindingScope).toBe('pod');expect(pv.bindingTarget).toBe('pod:1')
  expect(runtime.baselineForAsset('node:3')?.specId).toBe('global-base')
  expect(runtime.configView('node:3')).toMatchObject({bindingScope:'default',bindingTarget:null})
  mk('node-base','node-want');const nt=runtime.management.createDebugBundleTemplateDraft({templateId:'node-tpl',name:'node tpl',configBaselineSpecId:'node-base',configBaselineVersion:1});runtime.management.publishDebugBundleTemplate('node-tpl',nt.version);runtime.management.bindAssetDebugTemplate({objectRef:'node:2',templateId:'node-tpl',templateVersion:1})
  expect(runtime.baselineForAsset('node:2')?.specId).toBe('node-base')
  expect(runtime.configView('node:2')).toMatchObject({bindingScope:'node',bindingTarget:'node:2'})
  db.close()
 })
 it('无任何绑定与默认时回退最新已发布基线并标记 default',()=>{
  const {db,runtime}=fixture()
  const b=runtime.management.createConfigBaselineDraft({specId:'latest',name:'latest',definition})
  runtime.management.publishConfigBaselineDraft('latest',b.version)
  expect(runtime.configView('node:1')).toMatchObject({bindingScope:'default',bindingTarget:null,bindingSource:'latest_published'})
  expect(runtime.baselineForAsset('node:1')?.specId).toBe('latest')
  db.close()
 })
})

describe('gatherLive 多工具分域与 awaiting_reboot 自动复核',()=>{
 it('多工具按 schema 选参并合并 values；domains 过滤只调用匹配域',async()=>{
  const {db,runtime}=fixture();addReadTool(db)
  db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1','gather_bmc','','{\"properties\":{\"host\":{\"type\":\"string\"}}}',1,0,?,1,'read_only',1,?,NULL)").run('b'.repeat(64),'b'.repeat(64))
   d.prepare("UPDATE mcp_connection_tools SET input_schema_json=?,definition_digest=?,authorized_digest=? WHERE connection_id='c1' AND tool_name='gather_node'").run('{"properties":{"target":{"type":"string"}}}','a'.repeat(64),'a'.repeat(64))
  })
  const calls:any[]=[]
  const gw:ConfigMgtGateway={async debug(q){calls.push(q);return q.toolName==='gather_bmc'?{content:[{type:'text',text:JSON.stringify({values:{bmc_snmptrap_notification:'enabled'}})}]}:{values:{os_kernel_version:'5.10.134'}}}}
  const rt=new ConfigTemplateRuntime(db,gw)
  const obs=await rt.gatherLive('node:1')
  expect(calls.map(x=>x.toolName).sort()).toEqual(['gather_bmc','gather_node'])
  expect(calls.find(x=>x.toolName==='gather_bmc').args).toMatchObject({host:'node:1'})
  expect(calls.find(x=>x.toolName==='gather_node').args).toMatchObject({target:'node:1'})
  expect(obs.source).toBe('mcp_live');expect(obs.values).toEqual({os_kernel_version:'5.10.134',bmc_snmptrap_notification:'enabled'})
  calls.length=0
  await rt.gatherLive('node:1',{domains:['outband']})
  expect(calls.map(x=>x.toolName)).toEqual(['gather_bmc'])
 })
 it('多工具部分失败整体拒绝，不写 observation 不改 baseline',async()=>{
  const {db,runtime}=fixture();addReadTool(db)
  db.writeTx(d=>d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1','gather_bmc','','{}',1,0,?,1,'read_only',1,?,NULL)").run('b'.repeat(64),'b'.repeat(64)))
  const before=JSON.stringify(runtime.management.listConfigBaselineSpecs())
  const rt=new ConfigTemplateRuntime(db,{async debug(q){if(q.toolName==='gather_bmc')throw Error('bmc_failed');return {values:{os_kernel_version:'5.10.134'}}}})
  await expect(rt.gatherLive('node:1')).rejects.toThrow('bmc_failed')
  expect(runtime.management.listConfigObservations('node:1')).toHaveLength(0)
  expect(JSON.stringify(runtime.management.listConfigBaselineSpecs())).toBe(before)
 })
 it('awaiting_reboot 自动复核：部分未匹配保持并记 lastCheck；未验证前拦截重入监控，全匹配自动 verifying→verified 后放行',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime);addReadTool(db)
  const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
  const now=Date.now()
  db.writeTx(d=>{
   d.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',physical_key='pk-node1',updated_at=1 WHERE object_ref='node:1'").run()
   d.prepare("UPDATE discovery_observations SET sampled_at=?,received_at=? WHERE object_ref='node:1'").run(now,now)
   d.prepare("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('al-1','node:1','serial','S1',1,1)").run()
   const target={node:'node:1',addr:'10.99.0.10',key:'pk-node1',identity:sha([{alias_kind:'serial',alias_value:'S1'}]),lastDrift:null}
   const scope=sha({ref:'node:1',targets:[target],uncovered:[],members:[]})
   d.prepare("INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_digest,generation,revision,updated_at,tool_name) VALUES(1,'c1',1,?,1,1,1,'gather_node')").run('a'.repeat(64))
   d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,connection_revision,outcome_unknown) VALUES('nhc-chk','c1','gather_node','@independent-nhc','{}','ok',1,?,1,0)").run(now)
   d.prepare("INSERT INTO nhc_checks(check_id,request_key,target_ref,generation,binding_revision,connection_id,connection_revision,tool_digest,scope_digest,addresses_json,requested_at,request_digest,tool_name) VALUES('nhc-chk','nhc-req','node:1',1,1,'c1',1,?,?,?,?,'d','gather_node')").run('a'.repeat(64),scope,JSON.stringify(['10.99.0.10']),now)
   d.prepare("INSERT INTO nhc_evidences(evidence_id,target_ref,health,evidence_call_id,evidence_sha256,details_json,checked_at,expires_at) VALUES('nhc-ev-1','node:1','healthy','nhc-chk',?,'{}',?,?)").run('c'.repeat(64),now,now+3600_000)
   d.prepare("INSERT INTO nhc_evidence_bindings(evidence_id,check_id,generation,scope_digest,wire_digest) VALUES('nhc-ev-1','nhc-chk',1,?,?)").run(scope,'c'.repeat(64))
   d.prepare("UPDATE nhc_checks SET evidence_id='nhc-ev-1' WHERE check_id='nhc-chk'").run()
   bindAssistantIdentityIn(d,'s1',1)
  })
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.999',selinux_status:'enabled'},500)
  const g=runtime.createUpdateGate({objectRef:'node:1',requestKey:'reboot-sweep'}).gate
  runtime.approveUpdateGate(g.gateId)
  let values:Record<string,unknown>={os_kernel_version:'5.10.134',selinux_status:'enabled'}
  const rt=new ConfigTemplateRuntime(db,{async debug(){return {values}}})
  const r1=await rt.sweepAwaitingReboot({force:true})
  expect(r1.waiting).toContain(g.gateId)
  let gate=runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)!
  expect(gate.state).toBe('awaiting_reboot');expect(gate.lastCheckAt).toBeGreaterThan(0);expect(gate.lastCheckReason).toContain('selinux_status')
  const lc=new Lifecycle(db)
  expect(()=>lc.directMonitor({objectRef:'node:1',evidenceId:'nhc-ev-1',requestKey:'dm-1',reason:'test',expectedRevision:1,expectedGeneration:1})).toThrow('config_reboot_verification_pending')
  const nhc=new NhcService(db,{nhcCatalog:()=>[],callNhc:async()=>{throw Error('unused')}})
  const hm=new HealthMonitor(db,nhc,new Incidents(db,{run:nhc.run.bind(nhc),verify:()=>({} as never)}))
  expect(()=>hm.preview({targetRef:'node:1',category:'nhc',onUnhealthy:'observe',intervalMs:60000,freshnessMs:120000,unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1})).toThrow('config_reboot_verification_pending')
  values={os_kernel_version:'5.10.134',selinux_status:'disabled'}
  const r2=await rt.sweepAwaitingReboot({force:true})
  expect(r2.verified).toContain(g.gateId)
  gate=runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)!
  expect(gate.state).toBe('verified');expect(gate.verifiedAt).toBeGreaterThan(0);expect(gate.lastCheckAt).toBeGreaterThan(0)
  expect(lc.directMonitor({objectRef:'node:1',evidenceId:'nhc-ev-1',requestKey:'dm-1',reason:'test',expectedRevision:1,expectedGeneration:1}).changed[0]?.toState).toBe('in_service')
  expect(hm.preview({targetRef:'node:1',category:'nhc',onUnhealthy:'observe',intervalMs:60000,freshnessMs:120000,unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1}).targetRef).toBe('node:1')
  db.close()
 })
})

describe('第五轮设置与选择闭环',()=>{
 it('默认阶段开关持久化并 revision 递增',()=>{
  const {db,runtime}=fixture()
  expect(runtime.defaultStageSwitches()).toMatchObject({outband:true,inband:true,benchmark:true,revision:1})
  const r=runtime.setDefaultStageSwitches({outband:false,inband:true,benchmark:false})
  expect(r).toMatchObject({outband:false,inband:true,benchmark:false,revision:2})
  expect(runtime.defaultStageSwitches().outband).toBe(false)
  db.close()
 })
 it('chooseTemplateForAsset 持久化节点临时选定模板并成为 node scope 继承来源（支持多节点同选一套）',()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  const c=runtime.chooseTemplateForAsset('node:2','tpl-1',1)
  const c1=runtime.chooseTemplateForAsset('node:1','tpl-1',1)
  expect(c).toMatchObject({objectRef:'node:2',templateId:'tpl-1',templateVersion:1})
  expect(c1).toMatchObject({objectRef:'node:1',templateId:'tpl-1',templateVersion:1})
  expect(runtime.templateChoiceForAsset('node:2')).toMatchObject({templateId:'tpl-1',templateVersion:1})
  expect(runtime.configView('node:2')).toMatchObject({bindingScope:'node',bindingTarget:'node:2',bindingSource:'node_choice'})
  expect(runtime.baselineForAsset('node:2')?.specId).toBe('baseline-1')
  expect(runtime.unbindAssetDebugTemplate('node:2')).toMatchObject({choiceRemoved:1})
  expect(runtime.templateChoiceForAsset('node:2')).toBeNull()
  expect(runtime.configView('node:2').bindingSource).toBe('latest_published')
  expect(()=>runtime.chooseTemplateForAsset('node:2','missing',1)).toThrow()
  db.close()
 })
})

describe('向导草稿对比与历史达标压测回填',()=>{
 it('seedingDraftFromObservation 的 diffs 可基于正在编辑的草稿而非线上绑定基线',()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'disabled'},500)
  const same=runtime.seedingDraftFromObservation('node:1')
  expect(same.diffs?.every(d=>d.change==='same')).toBe(true)
  const draft={schema:'cluskit2-config-baseline/v1' as const,entries:[
   {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'999'},
   {domain:'inband' as const,group:'basic_param',instance:'selinux_status',capability:'updatable' as const,postaction:'REBOOT' as const,want:'disabled'},
  ]}
  const diff=runtime.seedingDraftFromObservation('node:1',draft)
  expect(diff.diffs?.find(d=>d.instance==='os_kernel_version')).toMatchObject({change:'changed',current:'999',incoming:'5.10.134'})
  db.close()
 })
 it('listPerformanceHistory 列出达标 benchmark_results 并按 100/95/90 安全裕度换算 performanceBaseline',()=>{
  const {db,runtime}=fixture()
  db.writeTx(d=>{
   d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,scope_label,status,status_reason,control_intent,revision,current_contract_revision,created_at,updated_at) VALUES('t1','s1','benchmark','t','r','global','active','running','run',1,1,1,1)").run()
   d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run1','t1','node:1','p',1,1,1)").run()
   d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,step_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES('op-abc123','benchmark_run','t1','step1',1,'p','k','d','completed',1,1)").run()
   d.prepare("INSERT INTO benchmark_steps(step_id,run_id,step_name,params_json,parser_version,status,operation_id) VALUES('step1','run1','s1','{}','v','completed','op-abc123')").run()
   d.prepare("INSERT INTO benchmark_results(result_id,step_id,operation_id,object_ref,metrics_json,evidence_uri,parser_version,applicability,recorded_at) VALUES('res1','step1','op-abc123','node:1',?,'ev','v','current',1)").run(JSON.stringify({bandwidth:{value:100,unit:'GB/s'},iops:2000}))
  })
  const h=runtime.listPerformanceHistory('node:1',90)
  expect(h).toHaveLength(1);expect(h[0]?.label).toContain('#op-')
  expect(h[0]?.items.map(x=>x.metric).sort()).toEqual(['bandwidth','iops'])
  expect(h[0]?.items.every(x=>x.marginPct===90)).toBe(true)
  expect(runtime.listPerformanceHistory('node:1',95)[0]?.items[0]?.marginPct).toBe(95)
  db.close()
 })
})

describe('非 REBOOT 门禁与越权校验',()=>{
 it('非 REBOOT 门禁 approve 后进入 verifying，复核匹配后 verified；对象不匹配拒绝',async()=>{
  const {db,runtime}=fixture();seedBaseline(runtime)
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.999',selinux_status:'disabled'},500)
  const g=runtime.createUpdateGate({objectRef:'node:1',requestKey:'noreboot-gate'}).gate
  expect(g.requiresReboot).toBe(false)
  expect(runtime.approveUpdateGate(g.gateId).state).toBe('verifying')
  expect(()=>runtime.verifyUpdateGate(g.gateId,'node:2',{os_kernel_version:'5.10.134',selinux_status:'disabled'})).toThrow('config_update_gate_object_mismatch')
  addReadTool(db)
  const live=new ConfigTemplateRuntime(db,{async debug(){return {values:{os_kernel_version:'5.10.134',selinux_status:'disabled'}}}})
  expect(await live.verifyUpdateGateNow(g.gateId,'node:1')).toMatchObject({verified:true})
  expect(runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)?.state).toBe('verified')
  db.close()
 })
})

const noRebootDefinition={schema:'cluskit2-config-baseline/v1' as const,entries:[
 {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'5.10.134'},
 {domain:'inband' as const,group:'basic_param',instance:'selinux_status',capability:'updatable' as const,postaction:'NONE' as const,want:'disabled'},
]}
function seedDirectMonitorEvidence(db:OPS_DB_TYPE){
 const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
 const now=Date.now()
 db.writeTx(d=>{
  d.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',physical_key='pk-node1',updated_at=1 WHERE object_ref='node:1'").run()
  d.prepare("UPDATE discovery_observations SET sampled_at=?,received_at=? WHERE object_ref='node:1'").run(now,now)
  d.prepare("INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES('al-1','node:1','serial','S1',1,1)").run()
  const target={node:'node:1',addr:'10.99.0.10',key:'pk-node1',identity:sha([{alias_kind:'serial',alias_value:'S1'}]),lastDrift:null}
  const scope=sha({ref:'node:1',targets:[target],uncovered:[],members:[]})
  d.prepare("INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_digest,generation,revision,updated_at,tool_name) VALUES(1,'c1',1,?,1,1,1,'gather_node')").run('a'.repeat(64))
  d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,connection_revision,outcome_unknown) VALUES('nhc-chk','c1','gather_node','@independent-nhc','{}','ok',1,?,1,0)").run(now)
  d.prepare("INSERT INTO nhc_checks(check_id,request_key,target_ref,generation,binding_revision,connection_id,connection_revision,tool_digest,scope_digest,addresses_json,requested_at,request_digest,tool_name) VALUES('nhc-chk','nhc-req','node:1',1,1,'c1',1,?,?,?,?,'d','gather_node')").run('a'.repeat(64),scope,JSON.stringify(['10.99.0.10']),now)
  d.prepare("INSERT INTO nhc_evidences(evidence_id,target_ref,health,evidence_call_id,evidence_sha256,details_json,checked_at,expires_at) VALUES('nhc-ev-1','node:1','healthy','nhc-chk',?,'{}',?,?)").run('c'.repeat(64),now,now+3600_000)
  d.prepare("INSERT INTO nhc_evidence_bindings(evidence_id,check_id,generation,scope_digest,wire_digest) VALUES('nhc-ev-1','nhc-chk',1,?,?)").run(scope,'c'.repeat(64))
  d.prepare("UPDATE nhc_checks SET evidence_id='nhc-ev-1' WHERE check_id='nhc-chk'").run()
  bindAssistantIdentityIn(d,'s1',1)
 })
}
describe('第六轮收口：verifying 门禁闭环与继承阶段开关',()=>{
 it('非 REBOOT 门禁 verifying：sweep 未全匹配保持并记 lastCheck，全匹配自动 verified 后放行 directMonitor / HealthMonitor',async()=>{
  const {db,runtime}=fixture();addReadTool(db);seedDirectMonitorEvidence(db)
  const b=runtime.management.createConfigBaselineDraft({specId:'noreboot-baseline',name:'非重启基线',definition:noRebootDefinition})
  runtime.management.publishConfigBaselineDraft('noreboot-baseline',b.version)
  const t=runtime.management.createDebugBundleTemplateDraft({templateId:'noreboot-tpl',name:'非重启模板',configBaselineSpecId:'noreboot-baseline',configBaselineVersion:b.version})
  runtime.management.publishDebugBundleTemplate('noreboot-tpl',t.version)
  runtime.management.bindAssetDebugTemplate({objectRef:'node:1',templateId:'noreboot-tpl',templateVersion:t.version})
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'enabled'},500)
  const g=runtime.createUpdateGate({objectRef:'node:1',requestKey:'verifying-sweep'}).gate
  expect(g.requiresReboot).toBe(false)
  expect(runtime.approveUpdateGate(g.gateId).state).toBe('verifying')
  let values:Record<string,unknown>={os_kernel_version:'5.10.134',selinux_status:'enabled'}
  const rt=new ConfigTemplateRuntime(db,{async debug(){return {values}}})
  const r1=await rt.sweepAwaitingReboot({force:true})
  expect(r1.waiting).toContain(g.gateId)
  let gate=runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)!
  expect(gate.state).toBe('verifying');expect(gate.lastCheckAt).toBeGreaterThan(0);expect(gate.lastCheckReason).toContain('selinux_status')
  const lc=new Lifecycle(db)
  expect(()=>lc.directMonitor({objectRef:'node:1',evidenceId:'nhc-ev-1',requestKey:'dm-v1',reason:'test',expectedRevision:1,expectedGeneration:1})).toThrow('config_reboot_verification_pending')
  const nhc=new NhcService(db,{nhcCatalog:()=>[],callNhc:async()=>{throw Error('unused')}})
  const hm=new HealthMonitor(db,nhc,new Incidents(db,{run:nhc.run.bind(nhc),verify:()=>({} as never)}))
  expect(()=>hm.preview({targetRef:'node:1',category:'nhc',onUnhealthy:'observe',intervalMs:60000,freshnessMs:120000,unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1})).toThrow('config_reboot_verification_pending')
  values={os_kernel_version:'5.10.134',selinux_status:'disabled'}
  const r2=await rt.sweepAwaitingReboot({force:true})
  expect(r2.verified).toContain(g.gateId)
  gate=runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)!
  expect(gate.state).toBe('verified');expect(gate.verifiedAt).toBeGreaterThan(0)
  expect(lc.directMonitor({objectRef:'node:1',evidenceId:'nhc-ev-1',requestKey:'dm-v1',reason:'test',expectedRevision:1,expectedGeneration:1}).changed[0]?.toState).toBe('in_service')
  expect(hm.preview({targetRef:'node:1',category:'nhc',onUnhealthy:'observe',intervalMs:60000,freshnessMs:120000,unhealthyCount:1,recoveryCount:1,recoveryWindowMs:0,expectedRevision:0,expectedGeneration:1}).targetRef).toBe('node:1')
  db.close()
 })
 it('POD 继承下节点级阶段开关写入自动物化节点直绑，不影响同 POD 其他节点',()=>{
  const {db,runtime}=fixture()
  db.writeTx(d=>{
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('pod:1','pod','pod-01','in_service','healthy','discovered',1,1,1)").run()
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:3','node','gpu-03','in_service','healthy','discovered',1,1,1)").run()
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:4','node','gpu-04','in_service','healthy','discovered',1,1,1)").run()
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES('rel-pod-node2','membership','physical_parent','pod:1','node:2','{}',1,1)").run()
   d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES('rel-pod-node3','membership','physical_parent','pod:1','node:3','{}',1,1)").run()
  })
  const b=runtime.management.createConfigBaselineDraft({specId:'pod-base',name:'POD基线',definition:noRebootDefinition})
  runtime.management.publishConfigBaselineDraft('pod-base',b.version)
  const t=runtime.management.createDebugBundleTemplateDraft({templateId:'pod-tpl',name:'POD模板',configBaselineSpecId:'pod-base',configBaselineVersion:b.version,switches:{outband:true,inband:false,benchmark:true}})
  runtime.management.publishDebugBundleTemplate('pod-tpl',t.version)
  runtime.management.bindAssetDebugTemplate({objectRef:'pod:1',templateId:'pod-tpl',templateVersion:t.version})
  runtime.setDefaultStageSwitches({outband:false,inband:false,benchmark:false})
  const before=runtime.configView('node:2')
  expect(before.binding).toBeNull()
  expect(before).toMatchObject({bindingScope:'pod',bindingTarget:'pod:1',bindingSource:'pod'})
  expect(before.effectiveTemplate).toMatchObject({templateId:'pod-tpl',templateVersion:1,switches:{outband:true,inband:false,benchmark:true}})
  expect(()=>runtime.setAssetStageSwitches('node:4',{outband:true,inband:true,benchmark:true})).toThrow('asset_debug_binding_missing')
  const materialized=runtime.setAssetStageSwitches('node:2',{outband:false,inband:true,benchmark:true})
  expect(materialized).toMatchObject({objectRef:'node:2',templateId:'pod-tpl',templateVersion:1,stageSwitches:{outband:false,inband:true,benchmark:true}})
  const after=runtime.configView('node:2')
  expect(after.binding?.stageSwitches).toMatchObject({outband:false,inband:true,benchmark:true})
  expect(after.bindingScope).toBe('node')
  expect(after.effectiveTemplate).toMatchObject({templateId:'pod-tpl',templateVersion:1})
  const sibling=runtime.configView('node:3')
  expect(sibling.binding).toBeNull()
  expect(sibling.bindingScope).toBe('pod')
  expect(sibling.effectiveTemplate).toMatchObject({templateId:'pod-tpl',templateVersion:1,switches:{inband:false}})
  expect(runtime.management.getAssetDebugBinding('node:3')).toBeNull()
  db.close()
 })
 it('node_choice 与全局默认已发布模板可解析 effectiveTemplate 并物化；无有效模板仍拒绝',()=>{
  const {db,runtime}=fixture()
  const b=runtime.management.createConfigBaselineDraft({specId:'choice-baseline',name:'选择基线',definition:noRebootDefinition})
  runtime.management.publishConfigBaselineDraft('choice-baseline',b.version)
  const t=runtime.management.createDebugBundleTemplateDraft({templateId:'choice-tpl',name:'选择模板',configBaselineSpecId:'choice-baseline',configBaselineVersion:b.version,switches:{outband:false,inband:true,benchmark:true}})
  runtime.management.publishDebugBundleTemplate('choice-tpl',t.version)
  expect(()=>runtime.setAssetStageSwitches('node:2',{outband:true,inband:true,benchmark:true})).toThrow('asset_debug_binding_missing')
  runtime.chooseTemplateForAsset('node:2','choice-tpl',t.version)
  expect(runtime.configView('node:2').effectiveTemplate).toMatchObject({templateId:'choice-tpl',templateVersion:1,switches:{outband:false,inband:true,benchmark:true}})
  const materialized=runtime.setAssetStageSwitches('node:2',{outband:true,inband:true,benchmark:true})
  expect(materialized).toMatchObject({templateId:'choice-tpl',templateVersion:1,stageSwitches:{outband:true,inband:true,benchmark:true}})
  expect(runtime.configView('node:2').binding?.stageSwitches).toMatchObject({outband:true})
  db.writeTx(d=>d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:3','node','gpu-03','in_service','healthy','discovered',1,1,1)").run())
  runtime.management.setDefaultDebugBundleTemplate('choice-tpl',t.version)
  expect(runtime.configView('node:3').binding).toBeNull()
  expect(runtime.configView('node:3').effectiveTemplate).toMatchObject({templateId:'choice-tpl',templateVersion:1})
  runtime.setAssetStageSwitches('node:3',{outband:true,inband:false,benchmark:false})
  expect(runtime.management.getAssetDebugBinding('node:3')).toMatchObject({templateId:'choice-tpl',templateVersion:1,stageSwitches:{outband:true,inband:false,benchmark:false}})
  db.close()
 })
 it('mcp_live: controlled Gateway.debug gatherLive records config_observations(mcp_live,sampled_at)',async()=>{
  const db=new OpsDatabase(':memory:',true)
  try{
   db.writeTx(d=>{
    d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('node:live','node','live-node','in_service','healthy','discovered',1,1,1)").run()
    d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','c1','stdio','{}','healthy',1,1,1,1)").run()
    d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1','gather_node','','{}',1,0,?,1,'read_only',1,?,NULL)").run('a'.repeat(64),'a'.repeat(64))
   })
   let seen:any
   const rt=new ConfigTemplateRuntime(db,{async debug(q){seen=q;return {values:{os_kernel_version:'5.10.134'}}}})
   const obs=await rt.gatherLive('node:live')
   expect(obs.source).toBe('mcp_live');expect(obs.sampledAt).toBeGreaterThan(0);expect(obs.values).toMatchObject({os_kernel_version:'5.10.134'})
   expect(seen).toMatchObject({toolName:'gather_node',args:{node:'node:live'}})
   expect(rt.configView('node:live').observation?.source).toBe('mcp_live')
  }finally{db.close()}
 })
})
 it('verifyUpdateGateNow：有已授权只读工具时先 gatherLive 再校验；采集失败保持 verifying 并记录 lastCheck',async()=>{
  const {db,runtime}=fixture();addReadTool(db)
  const b=runtime.management.createConfigBaselineDraft({specId:'verifynow-baseline',name:'立即复核基线',definition:noRebootDefinition})
  runtime.management.publishConfigBaselineDraft('verifynow-baseline',b.version)
  const t=runtime.management.createDebugBundleTemplateDraft({templateId:'verifynow-tpl',name:'立即复核模板',configBaselineSpecId:'verifynow-baseline',configBaselineVersion:b.version})
  runtime.management.publishDebugBundleTemplate('verifynow-tpl',t.version)
  runtime.management.bindAssetDebugTemplate({objectRef:'node:1',templateId:'verifynow-tpl',templateVersion:t.version})
  runtime.recordCachedObservation('node:1',{os_kernel_version:'5.10.134',selinux_status:'enabled'},500)
  const g=runtime.createUpdateGate({objectRef:'node:1',requestKey:'verify-now-live'}).gate
  expect(runtime.approveUpdateGate(g.gateId).state).toBe('verifying')
  let calls=0
  const rt=new ConfigTemplateRuntime(db,{async debug(){calls++;return {values:{os_kernel_version:'5.10.134',selinux_status:'disabled'}}}})
  const ok=await rt.verifyUpdateGateNow(g.gateId,'node:1')
  expect(ok.verified).toBe(true)
  expect(calls).toBe(1)
  expect(rt.latestObservation('node:1')?.source).toBe('mcp_live')
  expect(runtime.management.listConfigUpdateGates('node:1').find(x=>x.gateId===g.gateId)?.state).toBe('verified')
  runtime.recordCachedObservation('node:2',{os_kernel_version:'5.10.134',selinux_status:'enabled'},600)
  const g2=runtime.createUpdateGate({objectRef:'node:2',requestKey:'verify-now-live-fail'}).gate
  expect(runtime.approveUpdateGate(g2.gateId).state).toBe('verifying')
  const rtFail=new ConfigTemplateRuntime(db,{async debug(){throw Error('gateway_boom')}})
  const bad=await rtFail.verifyUpdateGateNow(g2.gateId,'node:2')
  expect(bad).toMatchObject({verified:false,gatherFailed:true})
  expect(String((bad as {reason?:string}).reason)).toContain('gateway_boom')
  const g2after=runtime.management.listConfigUpdateGates('node:2').find(x=>x.gateId===g2.gateId)!
  expect(g2after.state).toBe('verifying');expect(g2after.lastCheckAt).toBeGreaterThan(0);expect(g2after.lastCheckReason).toContain('gather_failed')
  db.close()
 })
 it('effectiveTemplate.switches 对模板未声明的阶段回退全局默认阶段开关',()=>{
  const {db,runtime}=fixture()
  const b=runtime.management.createConfigBaselineDraft({specId:'fallback-baseline',name:'fallback',definition:noRebootDefinition})
  runtime.management.publishConfigBaselineDraft('fallback-baseline',b.version)
  const t=runtime.management.createDebugBundleTemplateDraft({templateId:'fallback-tpl',name:'fallback tpl',configBaselineSpecId:'fallback-baseline',configBaselineVersion:b.version,switches:{inband:false}})
  runtime.management.publishDebugBundleTemplate('fallback-tpl',t.version)
  runtime.management.bindAssetDebugTemplate({objectRef:'node:1',templateId:'fallback-tpl',templateVersion:1})
  runtime.setDefaultStageSwitches({outband:false,inband:true,benchmark:true})
  expect(runtime.configView('node:1').effectiveTemplate?.switches).toMatchObject({outband:false,inband:false,benchmark:true})
  db.close()
 })
