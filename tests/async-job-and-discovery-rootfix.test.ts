import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {describe,expect,it} from 'vitest'
import {OpsDatabase,taskSummariesIn,formatTaskSummaries,deriveTaskDisplayState,platformFactsSummaryIn} from '../packages/plugin-ops-store/src/index.ts'
import {latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {discoveryReceipt} from '../packages/plugin-cluster-ledger/src/discovery-receipt.ts'
import {AssetIdentity as LedgerIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {DiscoveryService as LedgerDiscoveryService} from '../packages/plugin-cluster-ledger/src/discovery.ts'
import {discoveryAddressInScope} from '../packages/plugin-ops-mcp/src/discovery.ts'
import {sharedBaseToolNames} from '../packages/plugin-ops-ui/src/assistant-workers.ts'

function seedAssistant(db:OpsDatabase,sessionId='sess-1'){
 db.writeTx(d=>{
  d.exec("INSERT OR IGNORE INTO logical_assistants(assistant_id,created_at) VALUES('ast-1',1)")
  d.prepare("INSERT OR IGNORE INTO assistant_display_bindings(assistant_id,display_session_id,revision,updated_at) VALUES('ast-1',?,1,1)").run(sessionId)
  d.prepare("INSERT OR IGNORE INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,?)").run(sessionId)
  d.prepare("INSERT OR IGNORE INTO assistant_sources(source_id,session_id,kind,actor,enabled,created_at) VALUES(?, ?, 'owner_ui', 'owner', 1, 1)").run('assistant:'+sessionId,sessionId)
  d.prepare("INSERT OR IGNORE INTO assistant_threads(thread_id,source_id,sequence) VALUES('thr-1', ?, 1)").run('assistant:'+sessionId)
  d.prepare("INSERT OR IGNORE INTO assistant_triggers(trigger_id,source_id,event_id,payload_digest,payload_json,thread_id,sequence,received_at) VALUES('trg-1', ?, 'evt-1', 'dig-1', '{}', 'thr-1', 1, 1)").run('assistant:'+sessionId)
  d.prepare("INSERT OR IGNORE INTO assistant_inputs(input_id,admission_id,trigger_id,session_id,state,admission_state,created_at,updated_at) VALUES('in-1','adm-1','trg-1',?,'handled','assigned',1,1)").run(sessionId)
 })
}

function seedTask(db:OpsDatabase,taskId:string,opts:{sessionId?:string;title?:string;kind?:string;status?:string;reason?:string}={}){
 const sessionId=opts.sessionId??'sess-1'
 db.writeTx(d=>{
  d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,acceptance_criteria,scope_label,status,status_reason,control_intent,control_revision,revision,current_contract_revision,priority,created_at,updated_at) VALUES(?,?,?,?, '', '', 'global', ?, ?, 'run', 1, 1, 1, 0, 100, 100)")
   .run(taskId,sessionId,opts.kind??'discovery',opts.title??'测试发现任务',opts.status??'active',opts.reason??'running')
  const contract=JSON.stringify({oneTimeDraft:true,business:{domain:'discovery',intent:'prepare',workMode:'draft'},requirements:'test',acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:[]})
  const digest=createHash('sha256').update(contract).digest('hex')
  d.prepare("INSERT INTO task_revisions(task_id,revision,canonical_version,content_digest,contract_json,created_at) VALUES(?,1,1,?,?,100)").run(taskId,digest,contract)
  d.prepare("INSERT OR IGNORE INTO assistant_input_ownership(input_id,task_id,revision,mode,state,task_revision,control_revision,updated_at) VALUES('in-1',?,1,'own','handled',1,1,100)").run(taskId)
 })
}

describe('Async background job & discovery systemic root fixes',()=>{
 it('enforces migration 59 reason specs in latest schema',()=>{
  const db=new OpsDatabase(':memory:',true)
  try{
   expect(db.schemaVersion()).toBe(latestSchemaVersion)
   const codes=db.readTx(d=>d.prepare("SELECT code FROM task_reason_specs WHERE code IN ('external_operation_running','waiting_time') ORDER BY code").all().map(r=>String(r.code)))
   expect(codes).toEqual(['external_operation_running','waiting_time'])
  }finally{db.close()}
 })

 it('D1: preserves user hostname target over node FQDN and out-of-band BMC name, and uses node hostname for IP targets',()=>{
  const hostEvents=[
   {event:'result',data:{asset_discovery:{
    target:'s01n01',observed_at:'2026-12-23T04:00:00Z',status:'succeeded',
    management_endpoint:'10.20.0.1',
    ssh:{address:'10.10.0.1',hostname:'s01n01.cluster.local',serial:'SN-HOST-01',uuid:'11111111-1111-1111-1111-111111111111',permanent_ethernet_macs:['aa:bb:cc:dd:ee:01']},
    redfish:{address:'10.20.0.1',assets:[{kind:'server',resource:'/redfish/v1/Systems/1',hostname:'s01n01m',serial:'SN-HOST-01',uuid:'11111111-1111-1111-1111-111111111111',permanent_ethernet_macs:['aa:bb:cc:dd:ee:01']}]},
   }}},
   {event:'summary',data:{discovery_outcome:'complete',total:1,succeeded:1}},
  ]
  const hostReceipt=discoveryReceipt(hostEvents,'COMPLETE','conn-1','lease-1')
  expect(hostReceipt.observations).toHaveLength(2)
  const sshSample=hostReceipt.observations.find(o=>o.channel==='inband_ssh')!
  const bmcSample=hostReceipt.observations.find(o=>o.channel==='outband_redfish')!
  expect(sshSample.target).toBe('s01n01')
  expect(sshSample.hostname).toBe('s01n01')
  expect(sshSample.details?.reportedHostname).toBe('s01n01.cluster.local')
  expect(bmcSample.target).toBe('s01n01')
  expect(discoveryAddressInScope({targets:['s01n01']},sshSample.address??'',sshSample.hostname,sshSample.target)).toBe(true)
  expect(discoveryAddressInScope({targets:['s01n01']},bmcSample.address??'',bmcSample.hostname,bmcSample.target)).toBe(true)

  const ipEvents=[
   {event:'result',data:{asset_discovery:{
    target:'10.10.0.2',observed_at:'2026-12-23T04:00:00Z',status:'succeeded',
    ssh:{address:'10.10.0.2',hostname:'real-node-02',serial:'SN-IP-02',uuid:'22222222-2222-2222-2222-222222222222',permanent_ethernet_macs:['aa:bb:cc:dd:ee:02']},
   }}},
   {event:'summary',data:{discovery_outcome:'complete',total:1,succeeded:1}},
  ]
  const ipReceipt=discoveryReceipt(ipEvents,'COMPLETE','conn-1','lease-2')
  const ipSample=ipReceipt.observations[0]!
  expect(ipSample.target).toBe('10.10.0.2')
  expect(ipSample.hostname).toBe('real-node-02')

  const db=new OpsDatabase(':memory:',true)
  try{
   const identity=new LedgerIdentity(db)
   const b1=db.writeTx(d=>identity.ingestIn(d,{batchId:'b-host',observations:hostReceipt.observations,receivedAt:1000}))
   const b2=db.writeTx(d=>identity.ingestIn(d,{batchId:'b-ip',observations:ipReceipt.observations,receivedAt:1000}))
   expect(b1.candidateCount).toBe(1)
   expect(b2.candidateCount).toBe(1)
   const p1=identity.previewBatch('b-host')
   const p2=identity.previewBatch('b-ip')
   identity.admitBatch({batchId:'b-host',previewDigest:p1.previewDigest,requestKey:'admit-host'})
   identity.admitBatch({batchId:'b-ip',previewDigest:p2.previewDigest,requestKey:'admit-ip'})
   const names=db.readTx(d=>d.prepare('SELECT display_name FROM ops_assets ORDER BY display_name').all().map(r=>String(r.display_name)))
   expect(names).toEqual(['real-node-02','s01n01'])
  }finally{db.close()}
 })

 it('G2 & D2: settles deterministic scope mismatch immediately for once-scans and allows retrying settled failed lease',async()=>{
  const db=new OpsDatabase(':memory:',true)
  seedAssistant(db)
  seedTask(db,'task-once-1')
  const review={revision:1,discoverDigest:'a'.repeat(64),statusDigest:'b'.repeat(64),streamDigest:'c'.repeat(64)}
  const scope={targets:['s01n01']}
  const binding={...review,connectionId:'conn-1',kind:'inband_ssh',scope,planRevision:1}
  const mismatchedEvents=[
   {event:'result',data:{asset_discovery:{
    target:'other-host',observed_at:'2026-12-23T04:00:00Z',status:'succeeded',
    ssh:{address:'10.99.99.99',hostname:'other-host',serial:'SN-X'},
   }}},
   {event:'summary',data:{discovery_outcome:'complete',total:1,succeeded:1}},
  ]
  const at=5000
  const service=new LedgerDiscoveryService(db,{
   discoveryCatalog(){return {connectionId:'conn-1',...review}},
   async observeDiscoveryLease(){return {found:true,task_id:'remote-1',state:'COMPLETE',results_complete:true,results:mismatchedEvents}},
   async dispatchDiscoveryLease(){return {task_id:'remote-2',state:'RUNNING'}},
  } as never,new LedgerIdentity(db),()=>at)
  try{
   db.writeTx(d=>{
    d.exec("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('conn-1','mcp-1','stdio','{}','healthy',1,1,1,1)")
    d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,timezone,misfire_policy,enabled,revision,updated_at) VALUES('once:task-once-1','一次性发现','inband_ssh','conn-1',?,'','UTC','skip',0,1,1)").run(JSON.stringify({scope,review,epochs:[0,0,0],bindingRevision:1,session:'sess-1'}))
    d.prepare("INSERT INTO discovery_scan_leases(lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,provider_id,provider_revision,scheduled_at_utc,submitted_at,version,binding_json) VALUES('lease-1','once:task-once-1','once:task-once-1','remote-1',1,1,1000,'conn-1',1,1000,1000,1,?)").run(JSON.stringify(binding))
    d.prepare("INSERT INTO discovery_occurrences(plan_id,scheduled_at_utc,status,reason,started_at,lease_id) VALUES('once:task-once-1',1000,'running','pending_original_scan',1000,'lease-1')").run()
   })
   service.reconcilePending(at)
   await service.drain()
   const leaseAfter=db.readTx(d=>d.prepare('SELECT settled_at,outcome_unknown FROM discovery_scan_leases WHERE lease_id=?').get('lease-1'))
   const occAfter=db.readTx(d=>d.prepare('SELECT status,reason FROM discovery_occurrences WHERE lease_id=?').get('lease-1'))
   expect(leaseAfter).toEqual({settled_at:at,outcome_unknown:0})
   expect(occAfter).toEqual({status:'failed',reason:'discovery_scope_mismatch'})
  }finally{await service.close();db.close()}
 })

 it('G1: formats external_operation_running as background job instead of waiting for user answer',()=>{
  const db=new OpsDatabase(':memory:',true)
  try{
   seedAssistant(db)
   seedTask(db,'task-ext-1',{status:'waiting_user',reason:'external_operation_running',title:'扫描计算节点'})
   const summary=db.readTx(d=>formatTaskSummaries(taskSummariesIn(d,'sess-1')))
   expect(summary).toContain('后台作业执行中')
   expect(summary).not.toContain('等待答复')
  }finally{db.close()}
 })

 it('G7: hides stale alert_only watchdog alerts for ended runs while preserving active alerts',()=>{
  const db=new OpsDatabase(':memory:',true)
  try{
   seedAssistant(db)
   seedTask(db,'task-wd-1',{status:'waiting_user',reason:'input_required'})
   db.writeTx(d=>{
    const hash=String(d.prepare("SELECT content_digest FROM task_revisions WHERE task_id='task-wd-1'").get()!.content_digest)
    d.prepare("INSERT INTO task_runs(run_id,task_id,contract_revision,contract_hash,control_revision,generation,cause_kind,cause_ref,cause_version,stage,purpose,state,model_ref,policy_revision,input_watermark,call_limit,token_limit,created_at,updated_at) VALUES('run-ended','task-wd-1',1,?,1,1,'admission','in-1',1,'initial','readonly_worker','waiting','[]',1,0,8,1000,100,100)").run(hash)
    d.prepare("INSERT INTO watchdog_events(event_id,task_id,run_id,session_id,kind,action_taken,silent_sec,verdict_reason,resolved_at,created_at) VALUES('wd-1','task-wd-1','run-ended','s','stalled','alert_only',99,'stale alert',NULL,100)").run()
   })
   const state=db.readTx(d=>deriveTaskDisplayState(d,'task-wd-1'))
   expect(state?.watchdogAlert).toBeNull()
  }finally{db.close()}
 })

 it('G5: exposes task_status/task_list/task_stream in sharedBaseToolNames and matches domain="task" in platform facts',()=>{
  expect(sharedBaseToolNames).toContain('task_status')
  expect(sharedBaseToolNames).toContain('task_list')
  expect(sharedBaseToolNames).toContain('task_stream')
  const db=new OpsDatabase(':memory:',true)
  try{
   seedAssistant(db)
   db.writeTx(d=>{
    d.exec("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('conn-1','cluskit2-mcp','stdio','{}','healthy',1,1,1,1)")
    d.exec("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,definition_digest,authorized,authorized_mode,authorized_digest,authorized_at_revision,domain_tag,domain_source,shared_base,read_only_hint,destructive_hint) VALUES('conn-1','task_status','query status','{}','d1',1,'read_only','d1',1,'general','builtin',0,1,0)")
   })
   const summary=db.readTx(d=>platformFactsSummaryIn(d,'sess-1',{domain:'task'}))
   expect(summary.connections[0]?.toolNames).toContain('task_status')
  }finally{db.close()}
 })

 it('D3: does not highlight stage 2 pending confirmation before stage 1 completes',()=>{
  const dockSrc=readFileSync('packages/plugin-ops-ui/client/dock-pages.tsx','utf8')
  expect(dockSrc).toContain("discoveryStage2Current=!isCancelled&&!isFailed&&discoveryStage1Done&&(pending?.kind==='admission'||o.discovery?.state==='ready')")
 })
})
