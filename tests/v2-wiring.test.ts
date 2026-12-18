import {it,expect} from 'vitest'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskFlowStore} from '../packages/plugin-ops-store/src/task-flows.ts'
import {AssistantSettings} from '../packages/plugin-ops-ui/src/assistant-settings.ts'
import {AssistantPermissionService} from '../packages/plugin-ops-ui/src/assistant-permission.ts'
import {ExternalSensingService} from '../packages/plugin-ops-ui/src/external-sensing.ts'
import {workerInvestigation} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
import {parseRouterProposal,routerClusterScope} from '../packages/plugin-ops-ui/src/assistant-router.ts'
import {OpsUiRemote} from '../packages/plugin-ops-ui/src/index.ts'
it('persists settings, ledger annotations and structured quotes and binds routed tasks in one transaction',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'v2-wire-'))
 let handle=openStore(dir,()=>{})
 try{
  const db=handle.db,settings=new AssistantSettings(db)
  new AssistantIdentity(db).bind('A')
  const inbox=new AssistantInbox(db),flows=new TaskFlowStore(db)
  const remote=Object.assign(Object.create(OpsUiRemote.prototype),{ctx:{invocation:{peer:{principal:{kind:'owner'}}},cluskitDb:{readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),taskFlows:flows},cluskitUi:{admission:inbox,permission:new AssistantPermissionService(Date.now,settings),sensing:new ExternalSensingService(Date.now,settings)}}}) as OpsUiRemote
  const client=(file:string)=>readFileSync('packages/plugin-ops-ui/client/'+file+'.tsx','utf8')
  expect(client('settings-discovery')).toContain("'cluskit.ui/setSensingPolicy',{level:next}")
  expect(client('settings-discovery')).toContain('setMode(res.level)')
  expect(client('worker-projection-tab')).toContain("call<TaskFlowView[]>('cluskit.ui/listTaskFlows'")
  expect(client('resource-ledger-tab')).toContain("'cluskit.ui/saveLedgerNode',{sessionId,objectRef,manual_owner:owner")
  expect(remote.setSensingPolicy({level:'off'})).toMatchObject({level:'off'})
  remote.setPermissionMode({sessionId:'A',mode:'read-only'})
  db.writeTx(tx=>tx.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('node:a','node','a','pending_debug',1,1)").run())
  remote.saveLedgerNode({sessionId:'A',objectRef:'node:a',manual_owner:'李',manual_note:'记录'})
  expect(remote.ledgerNodes({sessionId:'A'}).nodes[0]).toMatchObject({manual_owner:'李',manual_note:'记录'})
  expect(remote.skillComparison({sessionId:'A',evaluate:true})).toMatchObject({official:[],local:[],proposals:[]})
  const replyTo={quoteTier:2,quoteMessageId:'m',connectionId:'c',targetRefs:['node:a']}
  const content='巡检节点甲，然后巡检节点乙'
  remote.admitAssistant({sessionId:'A',clientMessageId:'c',content,replyTo})
  const first=inbox.pendingForRouter('A',1)[0]!
  expect(first.replyTo).toEqual(replyTo)
  db.writeTx(tx=>tx.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,created_at,updated_at,handshake_state,cluster_scope) VALUES('c','甲','stdio','{}',1,1,'healthy','east'),('d','乙','stdio','{}',1,1,'healthy','west')").run())
  expect(routerClusterScope(db,first)).toMatchObject({status:'resolved',connectionId:'c',clusterScope:'east'})
  const inputId=first.inputId
  const decisions=parseRouterProposal(JSON.stringify({decisions:[{inputId,intents:content.split('，').map(quote=>({kind:'accept',title:quote,quote}))}]}),[inputId])
  inbox.commit({sessionId:'A',requestKey:'route',decisions})
  const [flow]=remote.listTaskFlows({sessionId:'A'})
  expect(flow!.nodes.every(n=>!!n.taskId)).toBe(true)
  expect(flows.countActiveUserWorks('A').total).toBe(1)
  db.writeTx(tx=>{
   tx.prepare("UPDATE tasks SET status='completed' WHERE id=?").run(flow!.nodes[0]!.taskId)
   TaskFlowStore.inTransaction(tx).syncTasks(tx)
  })
  expect(flows.getFlow(flow!.flowId)?.nodes[1]?.status).toBe('queued')
  db.writeTx(tx=>tx.prepare("INSERT INTO config_observations(observation_id,object_ref,source,sampled_at,recorded_at,state,values_json) VALUES('obs','node:a','umodel_cache',1,1,'ok','{}')").run())
  const investigation=workerInvestigation(db,{taskId:flow!.nodes[0]!.taskId!,sourceSessionId:'A'},'general',['node:a'],()=>{})
  expect(investigation.working.recentNodeActivity[0]?.id).toBe('obs')
  const child=investigation.manager.spawn({objective:'查历史',targetSubset:['node:a'],allowedTools:['history']})
  await investigation.manager.wait([child.subagentId])
  expect(investigation.manager.readResult(child.subagentId).summary).toContain('config_observations')
  handle.close()
  handle=openStore(dir,()=>{})
  const restored=new AssistantSettings(handle.db)
  expect(new AssistantPermissionService(Date.now,restored).mode('A')).toBe('read-only')
  expect(new ExternalSensingService(Date.now,restored).get().level).toBe('off')
  expect(handle.db.readTx(tx=>tx.prepare('SELECT manual_owner FROM ops_assets').get()?.manual_owner)).toBe('李')
 }finally{handle.close();rmSync(dir,{recursive:true,force:true})}
})
