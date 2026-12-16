import {expect,test} from '@playwright/test'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {physicalLeaves} from '../../packages/plugin-cluster-ledger/src/topology.ts'
import {newNativeSession,nativeComposer,openWithAuth,privateProfile,seedAssistantPreboot,startHost} from './m9-support.ts'
import {fixtureCredential,offlineProvider,prepareOfflineAdapter,routerModel,workerModel} from './m9-support-provider.ts'
import {openSettingsPage,policyProposal as ignoredProposal} from './m11-support.ts'
function intakeProposal(messages:unknown,msg:string,reply:string){
 const proposal=ignoredProposal(messages,msg,reply)
 return {decisions:proposal.decisions.map(d=>({...d,intents:d.intents.map(i=>({...i,kind:'clarify'}))}))}
}
import {invoke,openAssistant} from './m10-support.ts'


import {fileURLToPath} from 'node:url'
async function connectGather(page:import('@playwright/test').Page,status:'enabled'|'disabled'){
 const config={transport:'stdio',command:process.execPath,args:[fileURLToPath(new URL('../fixtures/config-seed-stdio.mjs',import.meta.url)),status],env:[]}
 const checked=await invoke<any>(page,'cluskit.mcp/preview',{config})
 const conn=await invoke<any>(page,'cluskit.mcp/save',{name:'标杆采集服务',config:checked.config,previewDigest:checked.digest})
 await invoke(page,'cluskit.mcp/syncTools',conn)
}
const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function seedNhcEvidence(home:string,nodeRef:string){
 const now=Date.now(),d=db(home)
 try{
  const gen=Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation)
  const alias=d.prepare("SELECT alias_kind,alias_value FROM discovery_identity_aliases WHERE object_ref=? AND (alias_kind='serial' OR (alias_kind IN ('system_uuid','ethernet_mac') AND paired=1)) ORDER BY alias_kind,alias_value").all(nodeRef)
  const leaves=physicalLeaves(d as never,nodeRef),uncovered=leaves.filter((x:string)=>x!==nodeRef)
  const members=d.prepare("SELECT relation_id,parent_ref,child_ref,revision FROM asset_topology_relations WHERE relation_category='membership' ORDER BY relation_id").all().filter((m:any)=>m.parent_ref===nodeRef||leaves.includes(m.parent_ref)||leaves.includes(m.child_ref))
  const identity=sha(alias)
  const target={node:nodeRef,addr:'10.99.0.50',key:'e2e-pk-1',identity,lastDrift:null}
  const scope=sha({ref:nodeRef,targets:[target],uncovered,members})
  const conn='e2e-nhc-conn',digest='a'.repeat(64),check='e2e-nhc-check',call='e2e-nhc-check',ev='e2e-nhc-ev',wire='b'.repeat(64)
  d.exec("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('"+conn+"','e2e', 'stdio','{}','healthy',1,1,"+now+","+now+")")
  d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES(?,?,?,?,1,0,?,1,'read_only',1,?,NULL)").run(conn,'nhc','e2e',JSON.stringify({type:'object'}),digest,digest)
  d.prepare("INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at,connection_revision,outcome_unknown) VALUES(?,?,?,?,?, 'ok',1,?,1,0)").run(call,conn,'nhc','@independent-nhc','{}',now)
  d.prepare("INSERT INTO nhc_source_binding(singleton,connection_id,connection_revision,tool_digest,generation,revision,updated_at,tool_name) VALUES(1,?,1,?,?,1,?,'nhc')").run(conn,digest,gen,now)
  d.prepare("INSERT INTO nhc_checks(check_id,request_key,target_ref,generation,binding_revision,connection_id,connection_revision,tool_digest,scope_digest,addresses_json,requested_at,request_digest,tool_name) VALUES(?,?,?,?,1,?,1,?,?,?,?,?,'nhc')").run(check,'e2e-nhc-req',nodeRef,gen,conn,digest,scope,JSON.stringify(['10.99.0.50']),now,'e2e-digest')
  d.prepare("INSERT INTO nhc_evidences(evidence_id,target_ref,health,evidence_call_id,evidence_sha256,details_json,checked_at,expires_at) VALUES(?,?,'healthy',?,?,'{}',?,?)").run(ev,nodeRef,call,wire,now,now+3600_000)
  d.prepare("INSERT INTO nhc_evidence_bindings(evidence_id,check_id,generation,scope_digest,wire_digest) VALUES(?,?,?,?,?)").run(ev,check,gen,scope,wire)
  d.prepare("UPDATE nhc_checks SET evidence_id=? WHERE check_id=?").run(ev,check)
  return ev
 }finally{d.close()}
}

const def={schema:'cluskit2-config-baseline/v1',entries:[
 {domain:'inband',group:'os',instance:'os_kernel_version',capability:'check_only',postaction:'NONE',want:'5.10.134'},
 {domain:'inband',group:'basic_param',instance:'selinux_status',capability:'updatable',postaction:'REBOOT',want:'disabled'},
]}
function db(home:string){return new DatabaseSync(join(home,'cluskit','ops.db'))}
function seedNode(home:string,now:number){
 const d=db(home)
 try{
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,physical_key,created_at,updated_at) VALUES('node:e2e-seed','node','e2e-gpu-01','in_service','healthy','discovered',1,'e2e-pk-1',?,?)").run(now,now)
  for(const [i,k] of ['serial','system_uuid','ethernet_mac'].entries())d.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,1,?)').run('e2e-alias-'+i,'node:e2e-seed',k,'e2e-'+k,now)
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('e2e-in','node:e2e-seed','inband_ssh',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'10.99.0.50',hostname:'e2e-gpu-01',serial:'e2e-serial'}))
  d.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('e2e-out','node:e2e-seed','outband_redfish',?,?,'healthy',?)").run(now,now,JSON.stringify({address:'10.99.1.50'}))
  d.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES('e2e-obs','node:e2e-seed','umodel_cache',?,?,'ok',?)").run(now,now,JSON.stringify({os_kernel_version:'5.10.999',selinux_status:'enabled'}))
 }finally{d.close()}
}
function seedNamedNode(home:string,ref:string,name:string,state='in_service',pk='pk:'+ref){const d=db(home);try{d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,physical_key,created_at,updated_at) VALUES(?, 'node', ?, ?, 'healthy','discovered',1,?,?,?)").run(ref,name,state,pk,Date.now(),Date.now())}finally{d.close()}}
function seedTask(home:string,sid:string,taskId:string,kind:string,ref:string|null,now:number){
 const d=db(home)
 try{
  d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,requirements,scope_label,status,status_reason,control_intent,revision,current_contract_revision,created_at,updated_at) VALUES(?,?,?,?,?,?, 'active','running','run',1,1,?,?)").run(taskId,sid,kind,kind==='general'?'通用分析任务':'配置检查与性能调试','x',kind==='general'?'general':'global',now,now)
  if(ref)d.prepare("INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES(?,?,?,'e2e-profile',1,?,?)").run('run-'+taskId,taskId,ref,now,now)
 }finally{d.close()}
}

test('settings 基线与组合模板: real RPC CRUD, publish, default and seeding wizard persist across reload',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true)
  await newNativeSession(page).click();await expect(nativeComposer(page)).toBeVisible()
  const settings=await openSettingsPage(page,'templates')
  const pane=settings.getByTestId('cluskit-settings-templates')
  await expect(pane).toBeVisible()
  await expect(pane.getByText('全局默认阶段开关')).toBeVisible()
  const benchSwitch=pane.getByRole('checkbox',{name:'性能压测',exact:true})
  await expect(benchSwitch).toBeChecked()
  await benchSwitch.click()
  await expect.poll(async()=>(await invoke<any>(page,'cluskit.ui/configTemplatesState',{})).defaultStageSwitches.benchmark).toBe(false)
  await expect(benchSwitch).not.toBeChecked()
  // 新建 → 编辑 → 保存草稿 → 发布 → 设默认，全走 Typert RPC + ops.db.
  await pane.getByRole('button',{name:'+ 新建配置基线'}).click()
  const dlg=page.getByRole('dialog',{name:'新建配置基线',exact:true})
  await expect(dlg.getByRole('tab',{name:'JSON 源码',exact:true})).toBeVisible()
  await expect(dlg.getByText('结构化配置条目（0）')).toBeVisible()
  await dlg.getByRole('button',{name:'+ 添加基线条目',exact:true}).click()
  await expect(dlg.getByText('结构化配置条目（1）')).toBeVisible()
  await dlg.getByRole('button',{name:'删除条目',exact:true}).click()
  await dlg.getByLabel('名称',{exact:true}).fill('E2E基线')
  await dlg.getByLabel('说明',{exact:true}).fill('e2e draft')
  await dlg.getByRole('tab',{name:'JSON 源码',exact:true}).click()
  await dlg.getByLabel('定义 JSON',{exact:true}).fill(JSON.stringify(def))
  await dlg.getByRole('button',{name:'保存草稿',exact:true}).click()
  const savedDlg=page.getByRole('dialog',{name:/编辑配置基线 · E2E基线/})
  await expect(savedDlg.getByRole('status')).toContainText('草稿已保存',{timeout:10000})
  await savedDlg.getByRole('button',{name:'取消',exact:true}).click()
  await expect(pane.getByText(/E2E基线 · v1/)).toBeVisible({timeout:10000})
  const row=pane.locator('li').filter({hasText:'E2E基线 · v1'}).first()
  await row.getByRole('button',{name:'编辑',exact:true}).click()
  const editDlg=page.getByRole('dialog',{name:/编辑配置基线 · E2E基线/})
  await editDlg.getByRole('button',{name:'发布基线新版本',exact:true}).click()
  await expect(editDlg.getByRole('status')).toContainText('已发布基线新版本',{timeout:10000})
  await editDlg.getByRole('button',{name:'取消',exact:true}).click()
  await expect(row).toContainText('已发布',{timeout:10000})
  await row.getByRole('button',{name:'设默认',exact:true}).click()
  await expect(row).toContainText('全局默认',{timeout:10000})
  // reload persists (same ops.db; not React memory)
  await page.reload();await expect(nativeComposer(page)).toBeVisible()
  const again=await openSettingsPage(page,'templates')
  await expect(again.getByTestId('cluskit-settings-templates').getByText(/E2E基线 · v1/)).toBeVisible()
  // seeding wizard step 1 -> 2 -> 3 -> commit
  seedNode(profile.home,Date.now())
  await page.reload();await expect(nativeComposer(page)).toBeVisible()
  const s2=await openSettingsPage(page,'templates');const p2=s2.getByTestId('cluskit-settings-templates')
  await p2.getByRole('button',{name:'从节点采集…'}).click()
  const wiz=page.getByRole('dialog',{name:'从节点采集回填向导',exact:true})
  await expect(wiz.getByText('向导 Step 1 · 选择采集源、采集域与性能基准数据源')).toBeVisible()
  await wiz.getByRole('button',{name:'开始只读采集',exact:true}).click()
  await expect(wiz.getByText('向导 Step 2 · 采回数据与当前草稿差异对比（人工勾选需要覆盖/填入的项）')).toBeVisible({timeout:15000})
  await expect(wiz.getByText('当前草稿原值 → 本次采回/提取值')).toBeVisible()
  for(const f of ['全部','有变化','未采到','仅勾选空白与新增项'])await expect(wiz.getByRole('button',{name:f,exact:true})).toBeVisible()
  await wiz.getByRole('button',{name:'仅勾选空白与新增项',exact:true}).click()
  await wiz.getByRole('button',{name:'全部',exact:true}).click()
  await wiz.getByRole('checkbox',{name:'覆盖 os_kernel_version',exact:true}).check()
  await wiz.getByRole('checkbox',{name:'覆盖 selinux_status',exact:true}).check()
  await wiz.getByRole('button',{name:'下一步：填入草稿',exact:true}).click()
  await wiz.getByRole('button',{name:'确认生成基线与组合模板 v1',exact:true}).click()
  await expect(wiz.getByText(/已生成基线与组合模板 v1/)).toBeVisible({timeout:15000})
  await wiz.getByRole('button',{name:'取消',exact:true}).click()
  await expect(p2.getByText(/标杆采集基线 · v1/)).toBeVisible()
  const st=await invoke<any>(page,'cluskit.ui/configTemplatesState',{})
  const seeded=st.templates.find((x:any)=>String(x.name).includes('标杆采集基线'))
  expect(seeded?.performanceBaseline?.marginPct).toBe(95)
  await p2.getByRole('button',{name:'导入实测/预设…',exact:true}).click()
  const imp=page.getByRole('dialog',{name:'导入历史实测 / hpc.efficiency.yaml 性能基准',exact:true})
  await imp.getByLabel('hpc.efficiency 文本',{exact:true}).fill(['Version: 0.2','Series:','  - Product: R6250H0','    Platform: CPU','    Model: Test CPU','    Rmax: 5.2','    Effi: 0.85'].join('\n'))
  await imp.getByRole('button',{name:'提取性能基准',exact:true}).click()
  await expect(imp.getByText(/已提取 1 项/)).toBeVisible({timeout:10000})
  await imp.getByRole('button',{name:'关闭',exact:true}).nth(1).click().catch(()=>imp.getByRole('button',{name:'关闭',exact:true}).first().click())
  await page.reload();await expect(nativeComposer(page)).toBeVisible()
  const s3=await openSettingsPage(page,'templates')
  await expect(s3.getByTestId('cluskit-settings-templates').getByText(/标杆采集基线 · v1/)).toBeVisible()
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('DockKit: specialist ConfigFirmware reads real config_observations; general task routes to 3-tab view',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true)
  await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session')
  if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedTask(profile.home,sid,'task-e2e-special','benchmark','node:e2e-seed',now);seedTask(profile.home,sid,'task-e2e-general','general',null,now)
  // through the real RPC: baseline + template + bind + observation
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'e2e-dock-baseline',name:'E2E Dock基线',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'e2e-dock-tpl',name:'E2E Dock模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  const av=await invoke<any>(page,'cluskit.ui/configAssetView',{objectRef:'node:e2e-seed'})
  expect(av.summary.different).toBeGreaterThan(0)
  expect(av.observation.sampledAt).toBeTruthy()
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-e2e-special'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]')
  await expect(tab).toBeVisible({timeout:15000})
  await expect(tab.getByRole('tab').filter({hasText:'配置与固件'})).toBeVisible()
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await expect(tab).toContainText('最近采样')
  await expect(tab).toContainText('selinux_status')
  await expect(tab).toContainText('E2E Dock基线')
  // nodes details shows real IPs and action buttons; use asset topology detail via assetDetail? go open asset ledger.
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-e2e-general'})
  await expect(page.locator('.cluskit-dock-general')).toBeVisible({timeout:15000})
  await expect(page.locator('.cluskit-dock-general').getByRole('tab')).toHaveCount(3)
  await expect(page.locator('.cluskit-dock-general')).toContainText('通用任务')
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('DockKit topology Identity: real inband/outband IP and node actions are wired',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true)
  await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session')
  if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedTask(profile.home,sid,'task-e2e-topo','general',null,now)
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-asset-topology'},cancelable:true})),{sid,taskId:'task-e2e-topo'})
  const body=page.locator('[data-cluskit-dock-tab="cluskit-asset-topology"]')
  await expect(body).toBeVisible({timeout:15000})
  const row=body.locator('li').filter({hasText:'e2e-gpu-01'}).first()
  await expect(row).toBeVisible({timeout:15000})
  await row.getByRole('button',{name:'查看详情'}).click()
  await expect(body).toContainText('带内管理 IP (SSH)：10.99.0.50')
  await expect(body).toContainText('带外管理 IP (BMC/Redfish)：10.99.1.50')
  for(const name of ['作为标杆采集生成基线 ›','显式发起配置/调试','免调试直入在役监控 ›'])await expect(body.getByRole('button',{name,exact:true})).toBeVisible()
  await body.getByRole('button',{name:'作为标杆采集生成基线 ›',exact:true}).click()
  await page.getByTestId('cluskit-settings-templates').waitFor({state:'visible',timeout:2000}).catch(()=>openSettingsPage(page,'templates'))
  await expect(page.getByTestId('cluskit-settings-templates')).toBeVisible({timeout:10000})
  await expect(page.getByRole('dialog',{name:'从节点采集回填向导',exact:true}).getByText('向导 Step 1 · 选择采集源、采集域与性能基准数据源')).toBeVisible({timeout:10000})
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('消息区 intake 闭环 RPC: 缺漏预检卡、D-17 预检、标杆草案卡、只读豁免、REBOOT 门禁、双同步',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true)
  await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session')
  if(!sid)throw Error('no session')
  // 1) 缺 MCP/只读授权 + 未绑模板 → 缺漏卡
  const pre=await invoke<any>(page,'cluskit.ui/configIntakePrecheck',{targets:[{objectRef:'node:a',label:'A'},{objectRef:'node:b',label:'B',locked:true},{objectRef:'node:c',label:'C'}]})
  expect(pre.gaps.map((g:any)=>g.kind)).toContain('mcp_missing');expect(pre.gaps.map((g:any)=>g.kind)).toContain('template_missing')
  expect(pre.rows.find((x:any)=>x.objectRef==='node:b').usable).toBe(false);expect(pre.selected).toEqual(['node:a','node:c'])
  const now=Date.now();seedNode(profile.home,now)
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'intake-baseline',name:'intake baseline',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'intake-tpl',name:'intake tpl',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  const tm=await invoke<any>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'intake.template',templates:[t],objectRef:'node:e2e-seed'})
  const tmc=page.locator('[data-cluskit-surface="'+tm.cardId+'"]');await expect(tmc).toBeVisible({timeout:10000})
  await tmc.getByRole('checkbox',{name:'选择模板 '+t.name,exact:true}).check()
  await tmc.getByRole('button',{name:'选择模板',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return String(x.prepare("SELECT template_id FROM config_asset_template_choices WHERE object_ref='node:e2e-seed'").get()?.template_id??'')}finally{x.close()}},{timeout:10000}).toBe(t.templateId)
  const pre2=await invoke<any>(page,'cluskit.ui/configIntakePrecheck',{targets:[]})
  expect(pre2.gaps.map((g:any)=>g.kind)).not.toContain('template_missing')
  // 2) 标杆 seed review card uses real observation draft
  const sc=await invoke<any>(page,'cluskit.ui/configIntakeSeedCard',{objectRef:'node:e2e-seed'})
  expect(sc.card.kind).toBe('intake.seed_review');expect(sc.card.actions.map((a:any)=>a.label)).toContain('确认生成基线与组合模板 v1')
  expect(sc.draft.candidates.length).toBeGreaterThan(0)
  // 3) check_only 差异 → 豁免；可更+REBOOT 差异 → 预演更新(含重启) + gate
  const setObs=async(values:any)=>{const d=db(profile.home);try{d.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES(?,?, 'umodel_cache',?,?,'ok',?)").run('obs-'+Math.random(),'node:e2e-seed',Date.now(),Date.now(),JSON.stringify(values))}finally{d.close()}}
  await setObs({os_kernel_version:'5.10.999',selinux_status:'disabled'})
  const dc1=await invoke<any>(page,'cluskit.ui/configIntakeDiffCard',{objectRef:'node:e2e-seed'})
  expect(dc1.card.actions.map((a:any)=>a.label)).toContain('豁免只读差异并跑基准');expect(dc1.requiresReboot).toBe(false)
  const w=await invoke<any>(page,'cluskit.ui/configDiffWaive',{objectRef:'node:e2e-seed',instances:['os_kernel_version'],note:'e2e waiver'})
  expect(w.waiverId).toMatch(/^config-waiver:/)
  await setObs({os_kernel_version:'5.10.134',selinux_status:'enabled'})
  const dc2=await invoke<any>(page,'cluskit.ui/configIntakeDiffCard',{objectRef:'node:e2e-seed'})
  expect(dc2.requiresReboot).toBe(true);expect(dc2.card.actions.map((a:any)=>a.label)).toContain('预演更新(含重启)')
  const pv=await invoke<any>(page,'cluskit.ui/configUpdatePreview',{objectRef:'node:e2e-seed',requestKey:'e2e-gate'})
  expect(pv.preview.requiresReboot).toBe(true);expect(pv.gate.state).toBe('previewed')
  const ap=await invoke<any>(page,'cluskit.ui/configUpdateApprove',{gateId:pv.gate.gateId})
  expect(ap.state).toBe('awaiting_reboot')
  await connectGather(page,'disabled')
  const vv=await invoke<any>(page,'cluskit.ui/configUpdateVerify',{gateId:pv.gate.gateId,objectRef:'node:e2e-seed',verifyNow:true})
  expect(vv.verified).toBe(true)
  // 4) dual sync: bottom conclusion appended + historical card locked, no re-dispatch
  const ds1=await invoke<any>(page,'cluskit.ui/configIntakeDualSync',{historyCardId:'card-1',conclusion:'已完成',sessionId:sid})
  expect(ds1).toMatchObject({historyCardLocked:true,bottomConclusionAppended:true,redispatched:false})
  const ds2=await invoke<any>(page,'cluskit.ui/configIntakeDualSync',{historyCardId:'card-1',conclusion:'已完成',sessionId:sid})
  expect(ds2.bottomConclusionAppended).toBe(false);expect(ds2.redispatched).toBe(false)
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('DockKit UI 点击：Identity 显式发起配置/免调试直入/补齐身份，ConfigFirmware 转故障单均真实落库',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true)
  await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now)
  const d0=db(profile.home);d0.prepare("UPDATE ops_assets SET lifecycle_state='pending_debug',updated_at=? WHERE object_ref='node:e2e-seed'").run(now-5);d0.close()
  seedTask(profile.home,sid,'task-ui-special','benchmark','node:e2e-seed',now)
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'ui-baseline',name:'UI基线',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'ui-tpl',name:'UI模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-asset-topology'},cancelable:true})),{sid,taskId:'task-ui-special'})
  const body=page.locator('[data-cluskit-dock-tab="cluskit-asset-topology"]');await expect(body).toBeVisible({timeout:15000})
  const row=body.locator('li').filter({hasText:'e2e-gpu-01'}).first();await expect(row).toBeVisible({timeout:15000})
  await row.getByRole('button',{name:'查看详情'}).click()
  await expect(body).toContainText('带内管理 IP (SSH)：10.99.0.50')
  // 显式发起配置/调试: explicit requestKey + feedback top level + gate persisted
  await body.getByRole('button',{name:'显式发起配置/调试',exact:true}).click()
  await expect(body.getByRole('status').filter({hasText:/回执/}).first()).toBeVisible({timeout:10000})
  const cnt=()=>{const x=db(profile.home);try{return Number(x.prepare('SELECT count(*) n FROM config_update_gates').get()!.n)}finally{x.close()}}
  expect(cnt()).toBe(1)
  // 免调试直入在役监控: valid NHC evidence -> directMonitor -> in_service
  seedNhcEvidence(profile.home,'node:e2e-seed')
  await body.getByRole('button',{name:'免调试直入在役监控 ›',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return String(x.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref='node:e2e-seed'").get()!.lifecycle_state)}finally{x.close()}},{timeout:10000}).toBe('in_service')
  // 补齐身份并重采三元组: pending_identity -> pending_debug
  const d1=db(profile.home)
  d1.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,physical_key,created_at,updated_at) VALUES('node:e2e-ident','node','e2e-id-02','pending_identity','unknown','discovered',1,'e2e-pk-2',?,?)").run(now,now)
  for(const [i,k] of ['serial','system_uuid','ethernet_mac'].entries())d1.prepare('INSERT INTO discovery_identity_aliases(alias_id,object_ref,alias_kind,alias_value,paired,created_at) VALUES(?,?,?,?,1,?)').run('e2e-ident-'+i,'node:e2e-ident',k,'e2e-id-'+k,now)
  d1.close()
  await page.reload();await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  await expect.poll(()=>page.evaluate(({sid,taskId})=>!window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-asset-topology'},cancelable:true})),{sid,taskId:'task-ui-special'}),{timeout:10000}).toBe(true)
  const body2=page.locator('[data-cluskit-dock-tab="cluskit-asset-topology"]');await expect(body2).toBeVisible({timeout:15000})
  const row2=body2.locator('li').filter({hasText:'e2e-id-02'}).first();await expect(row2).toBeVisible({timeout:15000})
  await row2.getByRole('button',{name:'查看详情'}).click()
  await body2.getByRole('button',{name:'补齐身份并重采三元组 ›',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return String(x.prepare("SELECT lifecycle_state FROM ops_assets WHERE object_ref='node:e2e-ident'").get()!.lifecycle_state)}finally{x.close()}},{timeout:10000}).toBe('pending_debug')
  // ConfigFirmware 问题转故障单处理 -> real incident.create
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-ui-special'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab).toBeVisible({timeout:15000})
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await tab.getByRole('button',{name:'问题转故障单处理',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return Number(x.prepare('SELECT count(*) n FROM incidents').get()!.n)}finally{x.close()}},{timeout:10000}).toBe(1)
  await expect(tab.getByRole('status').filter({hasText:/回执/}).first()).toBeVisible()
  // 恢复隔离：写 RPC 必须拒绝（docks 的写按钮同时以 b.quarantined 禁用，见组件源）
  const qd=db(profile.home);qd.exec('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1');qd.close()
  let rejected=''
  try{await invoke(page,'cluskit.ui/configUpdatePreview',{objectRef:'node:e2e-seed',requestKey:'quarantine-probe'})}catch(e){rejected=String(e)}
  expect(rejected).toContain('recovery_quarantine')
  let rejected2=''
  try{await invoke(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:'ui-tpl',templateVersion:1})}catch(e){rejected2=String(e)}
  expect(rejected2).toContain('recovery_quarantine')
  const src=readFileSync(new URL('../../packages/plugin-ops-ui/client/dock-pages.tsx',import.meta.url),'utf8')
  expect(src).toContain('disabled={c.busy||b.quarantined} onClick={explicitConfig}')
  expect(src).toContain('disabled={c.busy||b.quarantined} onClick={directMonitor}')
  expect(src).toContain('disabled={c.busy||b.quarantined} onClick={promoteIdentity}')
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('消息区真实发消息触发 intake.diff_actions A2UI 卡片并点击豁免只读差异',async({page,context})=>{
 const profile=await privateProfile();const msg='请帮我对 e2e-gpu-01 做配置调试';let peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>intakeProposal(messages,msg,'收到配置调试请求')});let host:any
 try{
  seedAssistantPreboot(profile.home,{router:offlineProvider+'/'+routerModel,worker:offlineProvider+'/'+workerModel})
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const now=Date.now();seedNode(profile.home,now);seedNhcEvidence(profile.home,'node:e2e-seed')
  // only check_only difference: selinux disabled => only os_kernel diff
  const d=db(profile.home);d.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES('msg-obs-1','node:e2e-seed','umodel_cache',?,?,'ok',?)").run(now+1,now+1,JSON.stringify({os_kernel_version:'5.10.999',selinux_status:'disabled'}));d.close()
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'msg-baseline',name:'消息基线',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'msg-tpl',name:'消息模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  await nativeComposer(page).fill(msg)
  await nativeComposer(page).press('Enter')
  ;(peer as any).release?.()
  const card=page.getByTestId('cluskit-intake-card')
  await expect(card).toBeVisible({timeout:30000})
  await expect(card).toContainText('配置检查差异与下一步')
  await expect(card).toContainText('os_kernel_version')
  await card.getByRole('button',{name:'豁免只读差异并跑基准',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return Number(x.prepare('SELECT count(*) n FROM config_diff_waivers').get()!.n)}finally{x.close()}},{timeout:10000}).toBe(1)
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('消息区标杆采集卡：确认采集→seed_review 点击发布→预演更新 REBOOT 门禁→双同步持久化',async({page,context})=>{
 const profile=await privateProfile();const msg='请对 node:e2e-seed 做标杆采集'
 let peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>intakeProposal(messages,msg,'收到标杆采集请求')});let host:any
 try{
  seedAssistantPreboot(profile.home,{router:offlineProvider+'/'+routerModel,worker:offlineProvider+'/'+workerModel})
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedNhcEvidence(profile.home,'node:e2e-seed')
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'seed-ui-baseline',name:'seed-ui',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'seed-ui-tpl',name:'seed-ui',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  await connectGather(page,'enabled')
  const cnt=(sql:string)=>{const x=db(profile.home);try{return Number((x.prepare(sql).get() as any).n)}finally{x.close()}}
  const before=cnt('SELECT count(*) n FROM config_baseline_specs')
  await nativeComposer(page).fill(msg);await nativeComposer(page).press('Enter');(peer as any).release?.()
  const card=page.getByTestId('cluskit-intake-card');await expect(card).toBeVisible({timeout:30000})
  await expect(card).toContainText('标杆采集确认')
  await card.getByRole('button',{name:'确认开始只读采集',exact:true}).click()
  const sc=page.getByTestId('cluskit-intake-card').filter({hasText:'回填草案审校与发布'})
  await expect.poll(()=>cnt("SELECT count(*) n FROM config_observations WHERE source='mcp_live' AND state='ok' AND object_ref='node:e2e-seed' AND json_extract(values_json,'$.os_kernel_version')='5.10.134'"),{timeout:15000}).toBe(1)
  expect(cnt('SELECT count(*) n FROM config_baseline_specs')).toBe(before)
  await expect(sc).toBeVisible({timeout:10000})
  await expect(sc).toContainText('回填草案审校与发布')
  expect(cnt('SELECT count(*) n FROM config_baseline_specs')).toBe(before)
  await expect(sc.getByRole('checkbox',{name:'选择 os_kernel_version'})).toBeChecked()
  await expect(sc.getByRole('checkbox',{name:'选择 selinux_status'})).toBeChecked()
  await sc.getByRole('checkbox',{name:'选择 selinux_status'}).uncheck()
  await page.evaluate(()=>{;(window as any).__intakeSettingsEvent=null;window.addEventListener('cluskit-ui:settings',(e:any)=>{;(window as any).__intakeSettingsEvent=e.detail},{once:true})})
  await sc.getByRole('button',{name:'存草稿并去设置精修 ›',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>((window as any).__intakeSettingsEvent??{})?.section)).toBe('templates')
  const ev=await page.evaluate(()=>(window as any).__intakeSettingsEvent??{})
  expect(typeof ev.draftSpecId).toBe('string');expect(typeof ev.draftVersion).toBe('number')
  if(await page.getByTestId('cluskit-settings-templates').count()===0)await openSettingsPage(page,'templates')
  await expect(page.getByTestId('cluskit-settings-templates')).toBeVisible({timeout:10000})
  const st=await invoke<any>(page,'cluskit.ui/configTemplatesState',{})
  const draft=st.baselines.filter((x:any)=>x.name==='标杆采集基线'&&x.status==='draft').at(-1)
  expect(draft.definition.entries.map((e:any)=>e.instance)).toEqual(['os_kernel_version'])
  expect(ev.draftSpecId).toBe(draft.specId);expect(ev.draftVersion).toBe(draft.version)
  await expect(page.getByRole('dialog',{name:/编辑配置基线/})).toBeVisible({timeout:10000})
  await page.reload();await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const dc=await invoke<any>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'intake.diff_actions',objectRef:'node:e2e-seed'})
  const dcw=page.locator('[data-cluskit-surface="'+dc.cardId+'"]');await expect(dcw).toBeVisible({timeout:10000})
  await dcw.getByRole('button',{name:'预演更新(含重启)',exact:true}).click()

  await expect.poll(()=>cnt('SELECT count(*) n FROM config_update_gates'),{timeout:10000}).toBeGreaterThan(0)
  const gate=(()=>{const x=db(profile.home);try{return x.prepare('SELECT gate_id,state,requires_reboot FROM config_update_gates ORDER BY created_at DESC LIMIT 1').get() as any}finally{x.close()}})()
  expect(gate.requires_reboot).toBe(1);expect(gate.state).toBe('previewed')
  const approved=await invoke<any>(page,'cluskit.ui/configUpdateApprove',{gateId:gate.gate_id});expect(approved.state).toBe('awaiting_reboot')
  const ds=await invoke<any>(page,'cluskit.ui/configIntakeDualSync',{historyCardId:'hist-card-1',conclusion:'长时任务完成的新结论',sessionId:sid})
  expect(ds).toMatchObject({historyCardLocked:true,bottomConclusionAppended:true,redispatched:false})
  const ds2=await invoke<any>(page,'cluskit.ui/configIntakeDualSync',{historyCardId:'hist-card-1',conclusion:'长时任务完成的新结论',sessionId:sid})
  expect(ds2.bottomConclusionAppended).toBe(false);expect(ds2.redispatched).toBe(false)
  expect(cnt("SELECT count(*) n FROM config_intake_dual_sync WHERE history_card_id='hist-card-1'")).toBe(1)
  const next=await invoke<any>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'intake.seed_confirm',objectRef:'node:e2e-seed',requestKey:'second-gather'})
  const second=page.locator('[data-cluskit-surface="'+next.cardId+'"]')
  await second.getByRole('button',{name:'确认开始只读采集',exact:true}).click()
  await expect(page.locator('[data-intake-kind="intake.seed_review"]')).toHaveCount(2)
  expect(cnt("SELECT count(*) n FROM config_observations WHERE source='mcp_live'")).toBe(2)
  const nextDiff=await invoke<any>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'intake.diff_actions',objectRef:'node:e2e-seed'})
  expect(nextDiff.cardId).not.toBe(dc.cardId)
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('ConfigFirmware 实时重采集检查：缺只读工具只报错，绝不污染 config_baseline_specs',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedTask(profile.home,sid,'task-mcp-fail','benchmark','node:e2e-seed',now)
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'mcp-fail-baseline',name:'mcp-fail',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'mcp-fail-tpl',name:'mcp-fail',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  const before=(()=>{const x=db(profile.home);try{return JSON.stringify(x.prepare('SELECT spec_id,version,definition_json FROM config_baseline_specs ORDER BY spec_id,version').all())+'|'+Number(x.prepare('SELECT count(*) n FROM config_observations').get()!.n)}finally{x.close()}})()
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-mcp-fail'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab).toBeVisible({timeout:15000})
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click();await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await tab.getByRole('button',{name:'实时重采集检查',exact:true}).click()
  await expect(tab.getByText(/未能完成此操作/).first()).toBeVisible({timeout:10000})
  const after=(()=>{const x=db(profile.home);try{return JSON.stringify(x.prepare('SELECT spec_id,version,definition_json FROM config_baseline_specs ORDER BY spec_id,version').all())+'|'+Number(x.prepare('SELECT count(*) n FROM config_observations').get()!.n)}finally{x.close()}})()
  expect(after).toBe(before)
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('消息区 D-17：物理锁目标自动 batch_precheck 并禁用勾选；仅某目标缺模板准确预检',async({page,context})=>{
 const profile=await privateProfile();const msg='请对 node:e2e-seed, node:e2e-ok2, node:e2e-lock1 做配置检查'
 let peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>intakeProposal(messages,msg,'收到配置检查请求')});let host:any
 try{
  seedAssistantPreboot(profile.home,{router:offlineProvider+'/'+routerModel,worker:offlineProvider+'/'+workerModel})
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const now=Date.now();seedNode(profile.home,now);seedNhcEvidence(profile.home,'node:e2e-seed')
  seedNamedNode(profile.home,'node:e2e-ok2','e2e-gpu-02','in_service','e2e-pk-ok2')
  seedNamedNode(profile.home,'node:e2e-lock1','e2e-gpu-lock1','in_service','e2e-pk-lock1')
  seedNamedNode(profile.home,'node:e2e-notpl','e2e-gpu-notpl','in_service','e2e-pk-notpl')
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'d17-baseline',name:'D17',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'d17-tpl',name:'D17模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-ok2',templateId:t.templateId,templateVersion:t.version})
  const pm=await invoke<any>(page,'cluskit.ui/configIntakePrecheck',{targets:[{objectRef:'node:e2e-seed'},{objectRef:'node:e2e-ok2'},{objectRef:'node:e2e-notpl'}]})
  expect(pm.templateBound).toBe(false);expect(pm.gaps.map((g:any)=>g.kind)).toContain('template_missing')
  expect(pm.selected).toEqual(['node:e2e-seed','node:e2e-ok2'])
  expect(pm.rows.find((r:any)=>r.objectRef==='node:e2e-notpl')).toMatchObject({usable:false,selected:false,templateBound:false})
  await invoke<any>(page,'cluskit.ui/configBaselineSetDefault',{specId:b.specId,version:b.version})
  const d=db(profile.home);d.prepare("INSERT INTO physical_holds(hold_id,physical_key,object_ref,holder_kind,holder_ref,generation,acquired_at,released_at) VALUES('hold-e2e','e2e-pk-lock1','node:e2e-lock1','benchmark','task-d17',1,?,NULL)").run(now);d.close()
  await nativeComposer(page).fill(msg);await nativeComposer(page).press('Enter');(peer as any).release?.()
  const card=page.locator('[data-testid="cluskit-intake-card"][data-intake-kind="intake.batch_precheck"]');await expect(card).toBeVisible({timeout:30000})
  await expect(card.getByRole('checkbox',{name:'选择 node:e2e-seed'})).toBeChecked()
  await expect(card.getByRole('checkbox',{name:'选择 node:e2e-ok2'})).toBeChecked()
  await expect(card.getByRole('checkbox',{name:'选择 node:e2e-lock1'})).toBeDisabled()
  await expect(card.getByRole('checkbox',{name:'选择 node:e2e-lock1'})).not.toBeChecked()
  await expect(card).toContainText('存在未释放物理锁')
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('ConfigFirmware 闭环：节点模板切换入口/阶段开关/豁免只读差异/预演更新 REBOOT 门禁',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedTask(profile.home,sid,'task-dock-actions','benchmark','node:e2e-seed',now)
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'dock-actions-baseline',name:'DockActions',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'dock-actions-tpl',name:'DockActions模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  let seq=0
  const setObs=(vals:any)=>{const d=db(profile.home);try{const ts=Date.now()+ ++seq*1000;d.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES(?,?, 'umodel_cache',?,?,'ok',?)").run('dock-act-obs-'+seq,'node:e2e-seed',ts,ts,JSON.stringify(vals))}finally{d.close()}}
  setObs({os_kernel_version:'5.10.999',selinux_status:'disabled'})
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-dock-actions'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab).toBeVisible({timeout:15000})
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await expect(tab.getByRole('button',{name:'切换节点组合模板',exact:false})).toBeVisible()
  await expect(tab.getByRole('button',{name:'豁免只读差异',exact:true})).toBeEnabled()
  await tab.getByRole('button',{name:'豁免只读差异',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return Number(x.prepare('SELECT count(*) n FROM config_diff_waivers').get()!.n)}finally{x.close()}},{timeout:10000}).toBe(1)
  const inner=tab.getByRole('checkbox',{name:'带内配置',exact:true})
  await expect(inner).toBeChecked()
  await expect(inner).toBeEnabled({timeout:10000})
  await inner.click()
  await expect.poll(()=>{const x=db(profile.home);try{return JSON.parse(String(x.prepare("SELECT stage_switches_json FROM asset_debug_bindings WHERE object_ref='node:e2e-seed'").get()!.stage_switches_json)).inband}finally{x.close()}},{timeout:10000}).toBe(false)
  setObs({os_kernel_version:'5.10.134',selinux_status:'enabled'})
  await page.reload();await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  await expect.poll(()=>page.evaluate(({sid,taskId})=>!window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-dock-actions'}),{timeout:10000}).toBe(true)
  const tab2=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab2).toBeVisible({timeout:15000})
  await tab2.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab2.getByRole('button',{name:'预演更新',exact:true})).toBeEnabled()
  await tab2.getByRole('button',{name:'预演更新',exact:true}).click()
  await expect(tab2).toContainText('预演更新影响')
  await expect(tab2).toContainText('含 REBOOT 重启')
  await expect.poll(()=>{const x=db(profile.home);try{return String(x.prepare('SELECT state FROM config_update_gates ORDER BY created_at DESC LIMIT 1').get()!.state)}finally{x.close()}},{timeout:10000}).toBe('previewed')
  await tab2.getByRole('button',{name:'确认并推进门禁',exact:true}).click()
  await expect.poll(()=>{const x=db(profile.home);try{return String(x.prepare('SELECT state FROM config_update_gates ORDER BY created_at DESC LIMIT 1').get()!.state)}finally{x.close()}},{timeout:10000}).toBe('awaiting_reboot')
  await page.evaluate(()=>{;(window as any).__lastSettingsDetail=null;window.addEventListener('cluskit-ui:settings',(e:any)=>{(window as any).__lastSettingsDetail=e.detail},{once:true})})
  await tab2.getByRole('button',{name:'调整基准模板 ›',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>JSON.stringify((window as any).__lastSettingsDetail))).toBe('{"section":"templates"}')
  await page.getByTestId('cluskit-settings-templates').waitFor({state:'visible',timeout:2000}).catch(()=>openSettingsPage(page,'templates'))
  await expect(page.getByTestId('cluskit-settings-templates')).toBeVisible({timeout:10000})
  await expect(page.getByText('向导 Step 1 · 选择采集源、采集域与性能基准数据源')).toHaveCount(0)
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('非 REBOOT 门禁闭环：预演→确认进入 verifying→ConfigFirmware 立即复核确认（未匹配有回执，匹配后 verified 解除阻塞）',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedTask(profile.home,sid,'task-noreboot-gate','benchmark','node:e2e-seed',now)
  const noRebootDef={schema:'cluskit2-config-baseline/v1',entries:[
   {domain:'inband',group:'os',instance:'os_kernel_version',capability:'check_only',postaction:'NONE',want:'5.10.134'},
   {domain:'inband',group:'basic_param',instance:'selinux_status',capability:'updatable',postaction:'NONE',want:'disabled'},
  ]}
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'noreboot-e2e-baseline',name:'非重启基线',definition:noRebootDef})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'noreboot-e2e-tpl',name:'非重启模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'node:e2e-seed',templateId:t.templateId,templateVersion:t.version})
  let obsSeq=0
  const setObs=(vals:any)=>{const d=db(profile.home);try{const ts=Date.now()+ ++obsSeq*1000;d.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES(?,?, 'umodel_cache',?,?,'ok',?)").run('noreboot-obs-'+obsSeq,'node:e2e-seed',ts,ts,JSON.stringify(vals))}finally{d.close()}}
  setObs({os_kernel_version:'5.10.134',selinux_status:'enabled'})
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-noreboot-gate'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab).toBeVisible({timeout:15000})
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await tab.getByRole('button',{name:'预演更新',exact:true}).click()
  await expect(tab).toContainText('预演更新影响')
  await expect(tab).toContainText('无需重启')
  const gateState=()=>{const x=db(profile.home);try{return String(x.prepare('SELECT state FROM config_update_gates ORDER BY created_at DESC LIMIT 1').get()!.state)}finally{x.close()}}
  await expect.poll(gateState,{timeout:10000}).toBe('previewed')
  await tab.getByRole('button',{name:'确认并推进门禁',exact:true}).click()
  await expect.poll(gateState,{timeout:10000}).toBe('verifying')
  await expect(tab.getByText('门禁未核销：监控重入保持阻塞，请完成复核。',{exact:true})).toBeVisible({timeout:10000})
  const verifyBtn=tab.getByRole('button',{name:'立即复核确认',exact:true})
  await expect(verifyBtn).toBeVisible({timeout:10000})
  await expect(verifyBtn).toBeEnabled()
  await verifyBtn.click()
  await expect(tab.getByText('复核未全量匹配：仍差 selinux_status；门禁保持 verifying。',{exact:true})).toBeVisible({timeout:10000})
  expect(await gateState()).toBe('verifying')
  setObs({os_kernel_version:'5.10.134',selinux_status:'disabled'})
  await tab.getByRole('button',{name:'立即复核确认',exact:true}).click()
  await expect.poll(gateState,{timeout:10000}).toBe('verified')
  await expect(tab.getByText('复核全量匹配：门禁已核销为 verified，阻塞已解除。',{exact:true})).toBeVisible({timeout:10000})
  await expect(tab.getByRole('button',{name:'立即复核确认',exact:true})).toHaveCount(0)
  await expect(tab.getByText('门禁未核销：监控重入保持阻塞，请完成复核。',{exact:true})).toHaveCount(0)
  await expect(tab).toContainText('门禁状态：verified')
 }finally{await host?.close();await peer?.close();await profile.close()}
})

test('POD 绑定节点在 ConfigFirmware 直接查看继承阶段开关并切换持久化（自动物化节点直绑，不影响同 POD 其他节点）',async({page,context})=>{
 const profile=await privateProfile();let peer=await prepareOfflineAdapter(profile.home);let host:any
 try{
  host=await startHost(profile,fixtureCredential);await openWithAuth(page,context,host,true);await openAssistant(page);await expect(nativeComposer(page)).toBeVisible()
  const sid=await page.locator('[data-conversation-session]').getAttribute('data-conversation-session');if(!sid)throw Error('no session')
  const now=Date.now();seedNode(profile.home,now);seedNamedNode(profile.home,'node:e2e-sibling','e2e-gpu-sibling','in_service','e2e-pk-sibling')
  seedTask(profile.home,sid,'task-pod-inherit','benchmark','node:e2e-seed',now)
  const d0=db(profile.home)
  try{
   d0.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES('pod:e2e-pod','pod','e2e-pod','in_service','healthy','discovered',1,?,?)").run(now,now)
   for(const [rid,child] of [['e2e-rel-pod-seed','node:e2e-seed'],['e2e-rel-pod-sibling','node:e2e-sibling']] as const){
    d0.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES(?,'membership','physical_parent','pod:e2e-pod',?,'{}',1,?)").run(rid,child,now)
   }
  }finally{d0.close()}
  const b=await invoke<any>(page,'cluskit.ui/configBaselineSaveDraft',{specId:'pod-inherit-baseline',name:'POD继承基线',definition:def})
  await invoke<any>(page,'cluskit.ui/configBaselinePublish',{specId:b.specId,version:b.version})
  const t=await invoke<any>(page,'cluskit.ui/configTemplateSaveDraft',{templateId:'pod-inherit-tpl',name:'POD继承模板',configBaselineSpecId:b.specId,configBaselineVersion:b.version,switches:{outband:true,inband:false,benchmark:true}})
  await invoke<any>(page,'cluskit.ui/configTemplatePublish',{templateId:t.templateId,version:t.version})
  await invoke<any>(page,'cluskit.ui/configAssetBindTemplate',{objectRef:'pod:e2e-pod',templateId:t.templateId,templateVersion:t.version})
  const view0=await invoke<any>(page,'cluskit.ui/configAssetView',{objectRef:'node:e2e-seed'})
  expect(view0.binding).toBeNull()
  expect(view0.bindingScope).toBe('pod')
  expect(view0.bindingTarget).toBe('pod:e2e-pod')
  expect(view0.effectiveTemplate).toMatchObject({templateId:'pod-inherit-tpl',templateVersion:1,switches:{outband:true,inband:false,benchmark:true}})
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-pod-inherit'})
  const tab=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab).toBeVisible({timeout:15000})
  await tab.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab).toContainText('模板期望 vs 最近实测对照',{timeout:15000})
  await expect(tab.getByText('节点级三阶段子开关',{exact:true})).toBeVisible({timeout:10000})
  await expect(tab.getByText(/继承自 POD\/模板默认值/)).toBeVisible()
  const inband=tab.getByRole('checkbox',{name:'带内配置',exact:true})
  await expect(inband).not.toBeChecked()
  await expect(tab.getByRole('checkbox',{name:'带外固件 / SNMPTrap / NTP',exact:true})).toBeChecked()
  await inband.click()
  await expect.poll(()=>{const x=db(profile.home);try{const r=x.prepare("SELECT template_id,stage_switches_json FROM asset_debug_bindings WHERE object_ref='node:e2e-seed'").get() as any;return r?JSON.parse(String(r.stage_switches_json)).inband:null}finally{x.close()}},{timeout:10000}).toBe(true)
  await expect(tab.getByText(/节点独立覆写/)).toBeVisible({timeout:10000})
  await expect(inband).toBeChecked()
  const mat=(()=>{const x=db(profile.home);try{return x.prepare("SELECT template_id,stage_switches_json FROM asset_debug_bindings WHERE object_ref='node:e2e-seed'").get() as any}finally{x.close()}})()
  expect(mat.template_id).toBe('pod-inherit-tpl')
  const sib=await invoke<any>(page,'cluskit.ui/configAssetView',{objectRef:'node:e2e-sibling'})
  expect(sib.binding).toBeNull();expect(sib.bindingScope).toBe('pod')
  const sibCount=(()=>{const x=db(profile.home);try{return Number(x.prepare("SELECT count(*) n FROM asset_debug_bindings WHERE object_ref='node:e2e-sibling'").get()!.n)}finally{x.close()}})()
  expect(sibCount).toBe(0)
  await page.reload();await openAssistant(page);await expect(nativeComposer(page)).toBeVisible();await page.waitForTimeout(500)
  await page.evaluate(({sid,taskId})=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId:sid,taskId,kind:'cluskit-matter-detail'},cancelable:true})),{sid,taskId:'task-pod-inherit'})
  const tab2=page.locator('[data-cluskit-dock-tab="cluskit-matter-detail"]');await expect(tab2).toBeVisible({timeout:15000})
  await tab2.getByRole('tab',{name:'配置与固件',exact:true}).click()
  await expect(tab2.getByRole('checkbox',{name:'带内配置',exact:true})).toBeChecked({timeout:15000})
  await expect(tab2.getByText(/节点独立覆写/)).toBeVisible()
 }finally{await host?.close();await peer?.close();await profile.close()}
})
