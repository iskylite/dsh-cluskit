import {describe,expect,it} from 'vitest'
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
 it('自然表达与 display_name/object_ref 匹配，纯问答和健康巡检不误触发',async()=>{
  const {db,rt}=fixture();const offers:any[]=[]
  const ctx:any={cluskitDb:db,cluskitOps:{configTemplates:rt},cluskitUi:{cards:{offer:async(q:any)=>{offers.push(q);return {cardId:'c'+offers.length}}}}}
  await expect(offerIntakeCards(ctx,'s','请帮我对 e2e-gpu-01 做配置检查')).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.diff_actions',objectRef:'node:ok1'})
  await expect(offerIntakeCards(ctx,'s','帮我做固件检查 pod-b03')).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.diff_actions',objectRef:'pod:1'})
  await expect(offerIntakeCards(ctx,'s','重采标杆 e2e-gpu-02')).resolves.toBe(true)
  expect(offers.at(-1)).toMatchObject({action:'intake.seed_confirm',objectRef:'node:ok2'})
  const before=offers.length
  await expect(offerIntakeCards(ctx,'s','配置模板是什么？')).resolves.toBe(false)
  await expect(offerIntakeCards(ctx,'s','配置检查怎么做？')).resolves.toBe(false)
  await expect(offerIntakeCards(ctx,'s','帮我做健康巡检')).resolves.toBe(false)
  expect(offers.length).toBe(before)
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
