import {describe,expect,it} from 'vitest'
import {ActionAuthority,OpsDatabase,type OpsStore} from '../packages/plugin-ops-store/src/index.ts'
import {CluskitOps,CONFIG_UPDATE_GATE_MODE,ConfigTemplateRuntime,type ConfigMgtGateway} from '../packages/plugin-cluskit-ops/src/index.ts'

const baselineDef={
 schema:'cluskit2-config-baseline/v1' as const,
 entries:[
  {domain:'inband' as const,group:'os',instance:'os_kernel_version',capability:'check_only' as const,postaction:'NONE' as const,want:'5.10.134'},
  {domain:'inband' as const,group:'basic_param',instance:'selinux_status',capability:'updatable' as const,postaction:'REBOOT' as const,want:'disabled'},
 ],
}

function makeStore(){
 const store=new OpsDatabase(':memory:',true)
 const now=Date.now()
 store.writeTx(d=>{
  d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,health_state,source_mode,revision,physical_key,created_at,updated_at) VALUES('node:b04','node','b04-gpu-01','pending_debug','healthy','discovered',1,'pk-b04',?,?)").run(now,now)
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,enabled,revision,created_at,updated_at) VALUES('cfg-conn','configmgt','stdio','{}','healthy',1,1,?,?)").run(now,now)
  d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,description,input_schema_json,read_only_hint,destructive_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,authorized_digest,schema_error) VALUES('cfg-conn','gather_node','readonly','{}',1,0,?,1,'read_only',1,?,NULL)").run('d'.repeat(64),'d'.repeat(64))
 })
 return {store,close(){store.close()}}
}

describe('Phase 3: B04 config_update_gates 只读预演 + 人工外部执行后复核门禁边界',()=>{
 it('createUpdateGate / approveUpdateGate 不下发设备写入、不伪造 ActionMandate/ops_operations/physical_holds，并显式返回 manual_external_recheck_only',async()=>{
  const env=makeStore()
  try{
   const calls:string[]=[]
   const gateway:ConfigMgtGateway={
    async debug(q){
     calls.push(q.toolName)
     return {values:{os_kernel_version:'5.10.134',selinux_status:'disabled'}}
    },
   }
   const rt=new ConfigTemplateRuntime(env.store,gateway)
   const spec=rt.management.createConfigBaselineDraft({specId:'b04-spec',name:'B04基线',definition:baselineDef})
   rt.management.publishConfigBaselineDraft(spec.specId,spec.version)
   const tpl=rt.management.createDebugBundleTemplateDraft({templateId:'b04-tpl',name:'B04模板',configBaselineSpecId:spec.specId,configBaselineVersion:spec.version})
   rt.management.publishDebugBundleTemplate(tpl.templateId,tpl.version)
   rt.management.bindAssetDebugTemplate({objectRef:'node:b04',templateId:tpl.templateId,templateVersion:tpl.version})
   rt.recordCachedObservation('node:b04',{os_kernel_version:'5.10.134',selinux_status:'enabled'},Date.now())

   // 1. 预演与推进门禁绝不触发任何 MCP 写工具调用，也不创建 ops_operations / action_mandates / physical_holds
   const previewRes=rt.createUpdateGate({objectRef:'node:b04',requestKey:'b04-gate-1'})
   expect(previewRes.executionMode).toBe(CONFIG_UPDATE_GATE_MODE)
   expect(previewRes.dispatchedToDevice).toBe(false)
   expect(previewRes.gate.preview.executionMode).toBe(CONFIG_UPDATE_GATE_MODE)
   expect(previewRes.gate.preview.dispatchedToDevice).toBe(false)
   expect(calls).toHaveLength(0)

   const approveRes=rt.approveUpdateGate(previewRes.gate.gateId)
   expect(approveRes.state).toBe('awaiting_reboot')
   expect(approveRes.executionMode).toBe(CONFIG_UPDATE_GATE_MODE)
   expect(approveRes.dispatchedToDevice).toBe(false)
   expect(approveRes.notice).toContain('未向设备下发')
   expect(calls).toHaveLength(0)

   const counts=env.store.readTx(d=>({
    ops:Number(d.prepare('SELECT count(*) n FROM ops_operations').get()!.n),
    mandates:Number(d.prepare('SELECT count(*) n FROM action_mandates').get()!.n),
    holds:Number(d.prepare('SELECT count(*) n FROM physical_holds').get()!.n),
   }))
   expect(counts).toEqual({ops:0,mandates:0,holds:0})

   // 2. ActionAuthority 的真实配置写入域在接入 MCP 写工具 Schema 前保持未注册关闭态
   const authority=new ActionAuthority(env.store)
   const storeWithAuthority=Object.assign(env.store,{actionAuthority:authority}) as unknown as OpsStore
   const ops=new CluskitOps(storeWithAuthority,{})
   try{
    expect(authority.hasLocalConfigurationDomain()).toBe(false)
   }finally{await ops.close()}

   // 3. 人工外部执行后，verifyUpdateGateNow 仅调用只读 gather_node 复核并核销门禁
   const verifyRes=await rt.verifyUpdateGateNow(previewRes.gate.gateId,'node:b04')
   expect(verifyRes.verified).toBe(true)
   expect(verifyRes.executionMode).toBe(CONFIG_UPDATE_GATE_MODE)
   expect(verifyRes.dispatchedToDevice).toBe(false)
   expect(calls).toEqual(['gather_node'])
  }finally{env.close()}
 })
})
