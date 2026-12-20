import {describe,expect,it} from 'vitest'
import {actOnCard} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {bindAssistantIdentityIn} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {ConfigTemplateRuntime} from '../packages/plugin-cluskit-ops/src/config-template-runtime.ts'
import {routerIntakePrecheck,offerIntakeCards} from '../packages/plugin-ops-ui/src/assistant-router.ts'

function fixture(){
 const db=new OpsDatabase(':memory:',true),rt=new ConfigTemplateRuntime(db)
 const asset=(ref:string,name:string,kind='node',state='in_service',pk:string|null=null)=>db.writeTx(d=>d.prepare('INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,physical_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(ref,kind,name,state,'healthy','discovered',1,pk,1,1))
 for(const [r,n] of [['node:ok1','e2e-gpu-01'],['node:ok2','e2e-gpu-02'],['node:notpl','e2e-gpu-03'],['node:locked','e2e-gpu-04']] as const)asset(r,n)
 asset('pod:1','pod-b03','pod','in_service','pk-pod')
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('c1','c1','stdio','{}','healthy',1,1,1,1)").run()
  d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('c1','gather_node','','{}',1,0,?,1,'read_only',1,?,NULL)").run('a'.repeat(64),'a'.repeat(64))
  d.prepare("INSERT INTO physical_holds(hold_id,physical_key,object_ref,holder_kind,holder_ref,generation,acquired_at,released_at) VALUES('hold-1','e2e-gpu-04','node:locked','benchmark','task-1',1,1,NULL)").run()
 })
 const b=rt.management.createConfigBaselineDraft({specId:'b1',name:'基线1',definition:{schema:'cluskit2-config-baseline/v1',entries:[{domain:'inband',group:'os',instance:'os_kernel_version',capability:'check_only',postaction:'NONE',want:'x'}]}})
 rt.management.publishConfigBaselineDraft('b1',b.version)
 const t=rt.management.createDebugBundleTemplateDraft({templateId:'t1',name:'模板1',configBaselineSpecId:'b1',configBaselineVersion:1})
 rt.management.publishDebugBundleTemplate('t1',t.version)
 for(const ref of ['node:ok1','node:ok2','pod:1'])rt.management.bindAssetDebugTemplate({objectRef:ref,templateId:'t1',templateVersion:1})
 return {db,rt}
}
describe('Router 目标级预检与自然表达',()=>{
 it.each(['publish_seed','save_seed_draft'])('collects live then waits for explicit review: %s',async verb=>{
  const {db}=fixture(),offers:any[]=[]
  try{
   const rt=new ConfigTemplateRuntime(db,{async debug(){return {values:{selinux_status:'disabled',os_kernel_version:'5.10.134'}}}})
   const ctx={cluskitDb:db,cluskitOps:{configTemplates:rt},cluskitUi:{cards:{offer:async(q:unknown)=>offers.push(q)}}} as never
   const objectRef='node:ok1'
   rt.recordCachedObservation(objectRef,{selinux_status:'enabled'},500)
   const count=()=>rt.overview().templates.length, before=count()
   await actOnCard(ctx,'s',{action:'intake.seed_confirm',objectRef,requestKey:'round-1'},'confirm_seed',{}, {state:'open',action:'intake.seed_confirm',actions:['confirm_seed']} as never,'seed',1)
   expect(count()).toBe(before)
   const obs=rt.latestObservation(objectRef)!
   expect(obs).toMatchObject({source:'mcp_live',values:{selinux_status:'disabled'}})
   expect(offers).toEqual([{sessionId:'s',action:'intake.seed_review',objectRef,observationId:obs.observationId}])
   await actOnCard(ctx,'s',offers[0],verb,{selectedInstances:['selinux_status']},{state:'open',action:'intake.seed_review',actions:[verb]} as never,'review',1)
   expect(count()).toBe(before+1)
   expect(rt.overview().templates.find(t=>t.templateId!=='t1')?.status).toBe(verb==='publish_seed'?'published':'draft')
  }finally{db.close()}
 })
 it('rechecks live holds and lifecycle then persists one owned batch task with a replayable receipt',async()=>{
  const {db}=fixture()
  try{
   const refs=['node:ok1','node:ok2'],targets=refs.map(objectRef=>({objectRef,usable:true}))
   const submit=()=>actOnCard({cluskitDb:db} as never,'s',{action:'intake.batch_precheck',targets},'confirm_selection',{objectRefs:refs},{action:'intake.batch_precheck',state:'open',actions:['confirm_selection'],facts:{targets}} as never,'card-key',1)
   db.writeTx(d=>{bindAssistantIdentityIn(d,'s');d.exec("INSERT INTO physical_holds VALUES('new','pk','node:ok2','benchmark','job',1,1,NULL)")})
   await expect(submit()).rejects.toThrow('intake_target_unavailable')
   db.writeTx(d=>d.exec("UPDATE physical_holds SET released_at=2 WHERE hold_id='new';UPDATE ops_assets SET lifecycle_state='maintenance' WHERE object_ref='node:ok2'"))
   await expect(submit()).rejects.toThrow('intake_target_unavailable')
   db.writeTx(d=>d.exec("UPDATE ops_assets SET lifecycle_state='in_service' WHERE object_ref='node:ok2'"))
   const result=await submit()
   expect(await submit()).toEqual(result)
   const tasks=db.readTx(d=>d.prepare('SELECT id,title FROM tasks JOIN assistant_task_owners ON task_id=id').all())
   expect(tasks).toHaveLength(1)
   expect(tasks[0]?.title).toContain(refs.join('、'))
   expect(result).toEqual({phase:'applied',taskId:tasks[0]?.id})
  }finally{db.close()}
 })
 it('allows batch precheck confirmation for POD-inherited template targets',async()=>{
  const {db,rt}=fixture()
  try{
   db.writeTx(d=>{
    bindAssistantIdentityIn(d,'s')
    d.prepare("INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at) VALUES('pod1-notpl','membership','physical_parent','pod:1','node:notpl',1)").run()
   })
   const pre=routerIntakePrecheck({cluskitDb:db,cluskitOps:{configTemplates:rt}} as never,[{objectRef:'node:notpl'}])
   expect(pre.templateBound).toBe(true)
   expect(pre.rows[0]).toMatchObject({objectRef:'node:notpl',usable:true,templateBound:true})
   const result=await actOnCard({cluskitDb:db} as never,'s',{action:'intake.batch_precheck',targets:pre.rows as never},'confirm_selection',{objectRefs:['node:notpl']},{action:'intake.batch_precheck',state:'open',actions:['confirm_selection'],facts:{targets:pre.rows}} as never,'card-pod-inherit',1)
   expect(result).toMatchObject({phase:'applied',taskId:expect.any(String)})
  }finally{db.close()}
 })
 it('逐目标判断 templateBound / physical lock / lifecycle，并剔除不可入调项',()=>{
  const {db,rt}=fixture()
  const pre=routerIntakePrecheck({cluskitDb:db,cluskitOps:{configTemplates:rt}} as never,[{objectRef:'node:ok1'},{objectRef:'node:ok2'},{objectRef:'node:notpl'},{objectRef:'node:locked'}])
  expect(pre.templateBound).toBe(false)
  expect(pre.gaps.map(g=>g.kind)).toContain('template_missing')
  expect(pre.rows.find(r=>r.objectRef==='node:ok1')).toMatchObject({usable:true,selected:true,locked:false})
  expect(pre.rows.find(r=>r.objectRef==='node:notpl')).toMatchObject({usable:false,selected:false})
  expect(pre.rows.find(r=>r.objectRef==='node:locked')).toMatchObject({locked:true,usable:false,selected:false})
  expect(pre.selected).toEqual(['node:ok1','node:ok2'])
  db.close()
 })
 it('matches gpu-10 without gpu-1 and offers selection for multiple targets',async()=>{
  const {db,rt}=fixture(),offers:any[]=[]
  try{
   db.writeTx(d=>d.exec("UPDATE ops_assets SET display_name=CASE object_ref WHEN 'node:ok1' THEN 'gpu-1' ELSE 'gpu-10' END WHERE object_ref IN ('node:ok1','node:ok2')"))
   const ctx={cluskitDb:db,cluskitOps:{configTemplates:rt},cluskitUi:{cards:{offer:async(q:unknown)=>offers.push(q)}}} as never
   await offerIntakeCards(ctx,'s',{intakeKind:'config_check',targets:['gpu-10']})
   expect(offers.pop()).toMatchObject({action:'intake.diff_actions',objectRef:'node:ok2'})
   await offerIntakeCards(ctx,'s',{intakeKind:'config_check',targets:['gpu-1','gpu-10']})
   expect(offers.pop()).toMatchObject({action:'intake.batch_precheck',targets:[{objectRef:'node:ok1'},{objectRef:'node:ok2'}]})
  }finally{db.close()}
 })
 it('结构化 intakeKind 与 display_name/object_ref 精确匹配，不依赖自然语言正则猜测',async()=>{
  const {db,rt}=fixture();const offers:any[]=[]
  const ctx:any={cluskitDb:db,cluskitOps:{configTemplates:rt},cluskitUi:{cards:{offer:async(q:any)=>{offers.push(q);return {cardId:'c'+offers.length}}}}}
  await expect(offerIntakeCards(ctx,'s',{intakeKind:'config_check',targets:['e2e-gpu-01']})).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.diff_actions',objectRef:'node:ok1'})
  await expect(offerIntakeCards(ctx,'s',{intakeKind:'config_check',targets:['pod-b03']})).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.diff_actions',objectRef:'pod:1'})
  await expect(offerIntakeCards(ctx,'s',{intakeKind:'seed_capture',targets:['e2e-gpu-02']})).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.seed_confirm',objectRef:'node:ok2'})
  await expect(offerIntakeCards(ctx,'s',{intakeKind:'template_bind',targets:['e2e-gpu-01']})).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.template',objectRef:'node:ok1'})
  db.close()
 })
 it('未授权只读工具时 routerIntakePrecheck 返回 readAuth=false 与 read_auth_missing',()=>{
  const {db,rt}=fixture()
  db.writeTx(d=>d.prepare('UPDATE mcp_connection_tools SET authorized=0').run())
  const pre=routerIntakePrecheck({cluskitDb:db,cluskitOps:{configTemplates:rt}} as never,[{objectRef:'node:ok1'}])
  expect(pre.readAuth).toBe(false)
  expect(pre.gaps.map(g=>g.kind)).toContain('read_auth_missing')
  db.close()
 })
})
