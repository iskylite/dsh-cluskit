import {describe,expect,it,vi} from 'vitest'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore,importAndRestore,exportHotArchive,listSnapshots,TaskControl,enqueueRunIn,bindAssistantIdentityIn,stampAssistantObjectIn} from '../packages/plugin-ops-store/src/index.ts'
import {AssetIdentity} from '../packages/plugin-cluster-ledger/src/identity.ts'
import {CredentialVault} from '../packages/plugin-ops-mcp/src/credential-vault.ts'
import {computeLocalFileSha256,type SftpStageAdapter} from '../packages/plugin-ops-mcp/src/staging.ts'
import {consumeAnsweredQuestionApproval} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {executeStageArtifact} from '../packages/plugin-ops-ui/src/stage-artifact-runner.ts'
import {DualModeScheduleStore,DualModeScheduleRunner} from '../packages/plugin-ops-ui/src/dual-mode-schedules.ts'
import {runAutoBackupTick} from '../packages/plugin-ops-ui/src/settings-backup.ts'
import {UiChangeBus} from '../packages/plugin-ops-ui/src/ui-change-bus.ts'

function makeTestStore(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-p3-wire-'))
 const store=openStore(home,()=>{})
 return {home,store,cleanup:()=>{store.close();rmSync(home,{recursive:true,force:true})}}
}

function seedTaskAndQuestion(store:ReturnType<typeof openStore>,opts:{questionId:string;prompt:string;answer:string;contractRevision?:number}):string{
 const now=Date.now()
 return store.db.writeTx(d=>{
  if(!d.prepare("SELECT 1 FROM mcp_session_authority WHERE singleton=1 AND assistant_session_id='sess-1'").get()){
   bindAssistantIdentityIn(d,'sess-1')
  }
  const binding=d.prepare("SELECT assistant_id FROM assistant_display_bindings WHERE display_session_id='sess-1' ORDER BY revision DESC LIMIT 1").get() as {assistant_id:string}
  const taskId=TaskControl.createTaskIn(d,'sess-1','测试任务','general')
  stampAssistantObjectIn(d,'task',taskId,binding.assistant_id)
  const task=d.prepare('SELECT current_contract_revision,control_revision FROM tasks WHERE id=?').get(taskId) as {current_contract_revision:number;control_revision:number}
  const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation??1)
  const rev=opts.contractRevision??Number(task.current_contract_revision)
  const runId=enqueueRunIn(d,{taskId,causeKind:'admission',causeRef:'seed-'+opts.questionId,causeVersion:1,stage:'initial',inputIds:[]},now)
  const groupId='grp-'+opts.questionId
  const waitId='wait-'+opts.questionId
  d.prepare("INSERT INTO run_wait_groups (group_id,origin_run_id,version,join_mode,success_stage,failure_stage,timeout_stage,closed_at,successor_run_id) VALUES (?,?,1,'all','after','fail','timeout',?,NULL)")
   .run(groupId,runId,now)
  d.prepare("INSERT INTO run_wait_members (wait_id,group_id,kind,target_ref,target_version,deadline_at,state,satisfied_at) VALUES (?,?,'user_input',?,1,NULL,'satisfied',?)")
   .run(waitId,groupId,opts.questionId,now)
  d.prepare(`INSERT INTO run_questions (question_id,run_id,wait_id,task_id,version,contract_revision,control_revision,generation,prompt,options_json,state,answer,answer_request_key,answer_digest,answered_at)
   VALUES (?,?,?,?,1,?,?,?,?,'[]','answered',?,?,NULL,?)`).run(
   opts.questionId,runId,waitId,taskId,rev,Number(task.control_revision),gen,opts.prompt,opts.answer,'ak-'+opts.questionId,now,
  )
  return taskId
 })
}

describe('Patch 3 production wiring & security fixes',()=>{
 it('Sec-1: consumeAnsweredQuestionApproval blocks unrelated, replayed, and unwarned destructive approvals',()=>{
  const {store,cleanup}=makeTestStore()
  try{
   // 1. Unrelated affirmative answer (confirming log path) MUST NOT approve write_tool on node-01
   const tA=seedTaskAndQuestion(store,{
    questionId:'q-log',
    prompt:'请确认日志导出路径是否为 /tmp/logs？',
    answer:'确认',
   })
   const consumedA=new Set<string>()
   expect(consumeAnsweredQuestionApproval(store.db,tA,1,{
    toolName:'config_update',
    targetHints:['node-01'],
    consumedIds:consumedA,
   })).toBe(false)

   // 2. Scoped affirmative answer approves AT MOST ONCE (even across fresh in-memory Set)
   const tB=seedTaskAndQuestion(store,{
    questionId:'q-upd',
    prompt:'是否允许在 node-01 上执行 config_update？',
    answer:'同意',
   })
   const consumedB=new Set<string>()
   expect(consumeAnsweredQuestionApproval(store.db,tB,1,{
    toolName:'config_update',
    targetHints:['node-01'],
    consumedIds:consumedB,
   })).toBe(true)
   // Replay attempt in same process
   expect(consumeAnsweredQuestionApproval(store.db,tB,1,{
    toolName:'config_update',
    targetHints:['node-01'],
    consumedIds:consumedB,
   })).toBe(false)
   // Replay attempt after simulated restart (fresh Set, reads persisted consumed list)
   expect(consumeAnsweredQuestionApproval(store.db,tB,1,{
    toolName:'config_update',
    targetHints:['node-01'],
    consumedIds:new Set<string>(),
   })).toBe(false)

   // 3. Destructive / risk-checkbox action requires explicit risk wording in prompt
   const tC=seedTaskAndQuestion(store,{
    questionId:'q-destr-nowarn',
    prompt:'请在 node-02 上执行 wipe_disk',
    answer:'同意',
   })
   expect(consumeAnsweredQuestionApproval(store.db,tC,1,{
    toolName:'wipe_disk',
    targetHints:['node-02'],
    requiresRiskCheckbox:true,
   })).toBe(false)

   const tD=seedTaskAndQuestion(store,{
    questionId:'q-destr-warn',
    prompt:'高风险不可逆操作：确认销毁 node-02 上 wipe_disk 对应数据？',
    answer:'确认',
   })
   expect(consumeAnsweredQuestionApproval(store.db,tD,1,{
    toolName:'wipe_disk',
    targetHints:['node-02'],
    requiresRiskCheckbox:true,
   })).toBe(true)
  }finally{cleanup()}
 })

 it('Sec-2: importAndRestore uses closed handle safely & CredentialVault.clearOnceSecrets drops ephemeral slots',()=>{
  const {home,store,cleanup}=makeTestStore()
  try{
   const vault=new CredentialVault(store.db,home)
   const slotId=vault.storeOnceSecret({taskId:'t-1',channel:'inband_ssh',username:'root',secret:'SuperSecret!1',targetRefs:['node-1']})
   expect(vault.hasOnceSecret(slotId)).toBe(true)
   vault.clearOnceSecrets()
   expect(vault.hasOnceSecret(slotId)).toBe(false)

   const exp=exportHotArchive(store.db,home)
   const res=importAndRestore(store.db,home,exp.path)
   expect(res.quarantined).toBe(true)
   expect(store.db.getRuntimeState().recovery_quarantine).toBe(1)
  }finally{cleanup()}
 })

 it('P0-1: executeStageArtifact delegates to opsMcp.stageArtifact and persists ready status & milestone',async()=>{
  const {home,store,cleanup}=makeTestStore()
  try{
   const file=join(home,'fw.bin')
   writeFileSync(file,Buffer.alloc(1024,0x42))
   const {sha256,sizeBytes}=await computeLocalFileSha256(file)
   const now=Date.now()
   store.db.writeTx(d=>{
    const taskId=TaskControl.createTaskIn(d,'sess-1','固件升级','general')
    d.prepare("INSERT INTO mcp_connections (id,name,transport,config_json,env_allowlist_json,enabled,handshake_state,expose_to_normal_session,created_at,updated_at) VALUES ('conn-1','ssh-1','ssh_stdio','{}','[]',1,'healthy',0,?,?)").run(now,now)
    d.prepare(`INSERT INTO mcp_staged_artifacts
     (stage_id,artifact_id,connection_id,task_id,local_path,filename,size_bytes,sha256,remote_path,staging_root,status,error_code,error_detail,ttl_expires_at,created_at,updated_at)
     VALUES ('stg-1',NULL,'conn-1',?,?,'fw.bin',?,?,NULL,'/var/tmp/cluskit-staging','pending_confirm',NULL,NULL,?,?,?)`).run(
     taskId,file,sizeBytes,sha256,now+3600_000,now,now,
    )
   })
   const bus=new UiChangeBus()
   const stageArtifact=vi.fn(async()=>{
    return {
     ok:true,
     status:'ready' as const,
     remotePath:`/var/tmp/cluskit-staging/${sha256}/fw.bin`,
     stagingRoot:'/var/tmp/cluskit-staging',
     sha256,
     sizeBytes,
     dedupHit:false,
     durationMs:12,
    }
   })
   const fakeCtx={
    cluskitDb:store.db,
    get:(key:string)=>key==='opsMcp'?{stageArtifact}:key==='cluskitUi'?{changeBus:bus}:undefined,
   } as unknown as Parameters<typeof executeStageArtifact>[0]
   const out=await executeStageArtifact(fakeCtx,'stg-1',{adapterOverride:{} as SftpStageAdapter})
   expect(out.ok).toBe(true)
   expect(out.status).toBe('ready')
   expect(stageArtifact).toHaveBeenCalledTimes(1)
   const dbRow=store.db.readTx(d=>d.prepare('SELECT status,remote_path FROM mcp_staged_artifacts WHERE stage_id=?').get('stg-1')) as {status:string;remote_path:string}
   expect(dbRow.status).toBe('ready')
   expect(dbRow.remote_path).toContain(sha256)
   const ms=store.db.readTx(d=>d.prepare("SELECT kind FROM assistant_file_milestones WHERE stage_id='stg-1'").get()) as {kind:string}|undefined
   expect(ms?.kind).toBe('staged')
  }finally{cleanup()}
 })

 it('P0-2: DualModeScheduleRunner enforces evaluateScheduleTaskPolicy and invokes invokeTool / dispatchAiTask',async()=>{
  const {store,cleanup}=makeTestStore()
  try{
   const sStore=new DualModeScheduleStore(store.db)
   const trigger={kind:'interval' as const,every:5,unit:'minutes' as const,timezone:'Asia/Shanghai',misfire:'skip' as const}
   const sReadonlyWrite=sStore.save({
    name:'只读定时误绑写工具',
    executionMode:'deterministic',
    toolConnectionId:'conn-1',
    toolName:'svc_restart',
    toolArgs:{},
    triggerSpec:trigger,
    permissionMode:'readonly',
   })
   const sAutoWrite=sStore.save({
    name:'白名单自动执行写工具',
    executionMode:'deterministic',
    toolConnectionId:'conn-1',
    toolName:'svc_restart',
    toolArgs:{nodes:['n1']},
    triggerSpec:trigger,
    permissionMode:'auto_execute',
    allowedWriteTools:['svc_restart'],
   })
   const sAi=sStore.save({
    name:'AI 巡检',
    executionMode:'ai',
    prompt:'检查所有节点健康状态',
    triggerSpec:trigger,
   })
   const invokeTool=vi.fn(async()=>({ok:true}))
   const dispatchAiTask=vi.fn(async()=>({ok:true,summary:'dispatched'}))
   const runner=new DualModeScheduleRunner({
    db:store.db,
    store:sStore,
    getToolMeta:()=>({isWrite:true,isDestructive:false}),
    invokeTool,
    dispatchAiTask,
   })

   const r1=await runner.executeOnce(sReadonlyWrite.scheduleId)
   expect(r1.ok).toBe(false)
   expect(r1.status).toBe('policy_confirm_required')
   expect(invokeTool).not.toHaveBeenCalled()

   const r2=await runner.executeOnce(sAutoWrite.scheduleId)
   expect(r2.ok).toBe(true)
   expect(invokeTool).toHaveBeenCalledWith('conn-1','svc_restart',{nodes:['n1']},{allowWrite:true})

   const r3=await runner.executeOnce(sAi.scheduleId)
   expect(r3.ok).toBe(true)
   expect(r3.status).toBe('dispatched')
   expect(dispatchAiTask).toHaveBeenCalledTimes(1)
  }finally{cleanup()}
 })

 it('P1-2: parsed table rows ingested with settled discovery_scan_leases pass AssetIdentity.previewBatch',()=>{
  const {store,cleanup}=makeTestStore()
  try{
   const identity=new AssetIdentity(store.db)
   const now=Date.now()
   const batchId='table:art-1:'+now
   store.db.writeTx(d=>{
    d.prepare(`INSERT INTO discovery_scan_leases
     (lease_id,plan_id,request_key,remote_scan_id,generation,outcome_unknown,lease_expires_at,settled_at,provider_id,provider_revision,scheduled_at_utc,binding_json,version)
     VALUES (?,NULL,?,?,1,0,?,?,NULL,NULL,?,?,1)`).run(
     batchId,'table-import:t1:art-1:'+now,'table-import:art-1',now+3600_000,now,now,
     JSON.stringify({kind:'asset_table',artifactId:'art-1',admitMode:'direct'}),
    )
    identity.ingestIn(d,{
     batchId,
     receivedAt:now,
     allowEnrichment:false,
     observations:[
      {channel:'inband_ssh',sampledAt:now,kind:'node',hostname:'n1',address:'10.0.0.10',serial:'SN-TBL-001',sourceKey:'table:art-1',health:'unknown'},
     ],
    })
   })
   const preview=identity.previewBatch(batchId)
   expect(preview.items.length).toBe(1)
   expect(preview.items[0]?.status).toBe('ready')
  }finally{cleanup()}
 })

 it('P1-3: runAutoBackupTick runs once per day at/after dailyAt and prunes older auto snapshots',()=>{
  const {home,store,cleanup}=makeTestStore()
  try{
   store.db.writeTx(d=>{
    d.prepare("INSERT OR REPLACE INTO assistant_settings VALUES('backup_schedule',?)").run(
     JSON.stringify({enabled:true,dailyAt:'03:00',retention:1,updatedAt:1}),
    )
   })
   const before=new Date(2026,11,23,2,59,0).getTime()
   expect(runAutoBackupTick(store.db,home,before)).toMatchObject({triggered:false,reason:'before_schedule_time'})

   // Pre-seed two old auto snapshots
   exportHotArchive(store.db,home,join(home,'cluskit','backups','auto-20260101-030000.tar.gz'),'auto')
   exportHotArchive(store.db,home,join(home,'cluskit','backups','auto-20260102-030000.tar.gz'),'auto')
   const atTime=new Date(2026,11,23,3,5,0).getTime()
   const r1=runAutoBackupTick(store.db,home,atTime)
   expect(r1.triggered).toBe(true)
   expect(r1.pruned).toBeGreaterThanOrEqual(2)
   expect(listSnapshots(home).filter(s=>s.name.startsWith('auto-')).length).toBe(1)

   const r2=runAutoBackupTick(store.db,home,atTime+60_000)
   expect(r2).toMatchObject({triggered:false,reason:'already_ran_today'})
  }finally{cleanup()}
 })
})
