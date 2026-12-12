import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {AssistantInbox,currentAssistantIn,openStore} from '../packages/plugin-ops-store/src/index.ts'

function fixture(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-mcp-identity-')),store=openStore(home,()=>{}),gateway=new Gateway(store.db,home)
 const original=gateway.bindAssistant('identity-original'),inbox=new AssistantInbox(store.db)
 return {home,db:store.db,gateway,inbox,original,async close(){await gateway.close();store.close();rmSync(home,{recursive:true,force:true})}}
}

it('rebinds the gateway authority while retaining an active task and its original business records',async()=>{
 const f=fixture()
 try{
  const input=f.inbox.admit({sessionId:'identity-original',clientMessageId:'delegate',content:'整理一份只读报告'})
  const accepted=f.inbox.commit({sessionId:'identity-original',requestKey:'delegate-accept',decisions:[{inputId:input.inputId,kind:'accept',title:'只读报告'}]})
  const taskId=accepted.results[0]!.taskId!
  const before=f.db.readTx(tx=>({task:tx.prepare('SELECT * FROM tasks WHERE id=?').get(taskId),runs:tx.prepare('SELECT * FROM task_runs').all(),owners:tx.prepare('SELECT * FROM assistant_input_ownership').all()}))
  const rebound=f.gateway.rebindAssistant('identity-original','identity-next',17,{expectedRevision:f.original.revision,requestKey:'rebind-active'})
  expect(rebound).toMatchObject({assistantId:f.original.assistantId,displaySessionId:'identity-next',revision:2,duplicate:false})
  expect(f.db.readTx(tx=>({task:tx.prepare('SELECT * FROM tasks WHERE id=?').get(taskId),runs:tx.prepare('SELECT * FROM task_runs').all(),owners:tx.prepare('SELECT * FROM assistant_input_ownership').all()}))).toEqual(before)
  expect(f.db.readTx(currentAssistantIn)).toMatchObject({displaySessionId:'identity-next',revision:2})
  expect(()=>f.inbox.admit({sessionId:'identity-original',clientMessageId:'stale-owner',content:'旧窗口不得继续委托'})).toThrow('assistant_scope_denied')
 }finally{await f.close()}
})

it('replays the exact retirement receipt and rejects changed cutoff, stale CAS and retired-target cycles',async()=>{
 const f=fixture()
 try{
  const options={expectedRevision:1,requestKey:'rebind-receipt'}
  const first=f.gateway.rebindAssistant('identity-original','identity-next',23,options)
  const retired=f.db.readTx(tx=>tx.prepare('SELECT * FROM mcp_retired_assistants').all())
  f.gateway.setBusy('identity-original',true)
  expect(f.gateway.rebindAssistant('identity-original','identity-next',23,options)).toEqual({...first,duplicate:true})
  f.gateway.setBusy('identity-original',false)
  expect(()=>f.gateway.rebindAssistant('identity-original','identity-next',24,options)).toThrow('request_key_conflict')
  expect(()=>f.gateway.rebindAssistant('identity-next','identity-third',23,{expectedRevision:1,requestKey:'stale-cas'})).toThrow('assistant_binding_conflict')
  expect(()=>f.gateway.rebindAssistant('identity-next','identity-original',23,{expectedRevision:2,requestKey:'retired-cycle'})).toThrow()
  expect(f.db.readTx(tx=>tx.prepare('SELECT * FROM mcp_retired_assistants').all())).toEqual(retired)
  expect(f.db.readTx(currentAssistantIn)).toMatchObject({displaySessionId:'identity-next',revision:2})
  expect(f.db.readTx(tx=>tx.prepare("SELECT 1 FROM assistant_session_members WHERE session_id='identity-third'").get())).toBeUndefined()
  f.gateway.rebindAssistant('identity-next','identity-final',31,{expectedRevision:2,requestKey:'second-rebind'})
  expect(f.gateway.rebindAssistant('identity-original','identity-next',23,options)).toEqual({...first,duplicate:true})
  expect(f.db.readTx(currentAssistantIn)).toMatchObject({displaySessionId:'identity-final',revision:3})
  f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1').run())
  expect(f.gateway.rebindAssistant('identity-original','identity-next',23,options)).toEqual({...first,duplicate:true})
  expect(f.db.readTx(currentAssistantIn)).toMatchObject({displaySessionId:'identity-final',revision:3})
 }finally{await f.close()}
})

it('keeps native-session busy and recovery-quarantine fences before a new authority change',async()=>{
 const f=fixture()
 try{
  const change=()=>f.gateway.rebindAssistant('identity-original','identity-next',0,{expectedRevision:1,requestKey:'guarded'})
  f.gateway.setBusy('identity-original',true)
  expect(change).toThrow('assistant_rebind_busy')
  f.gateway.setBusy('identity-original',false)
  f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=1 WHERE singleton=1').run())
  expect(change).toThrow(/quarantine/)
  expect(f.db.readTx(currentAssistantIn)).toEqual(f.original)
  expect(f.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM mcp_retired_assistants').get()?.n)).toBe(0)
 }finally{await f.close()}
})

it('moves assistant-only MCP exposure to the new display using the same real stdio catalog',async()=>{
 const f=fixture()
 try{
  const control=join(f.home,'control.json'),events=join(f.home,'events.txt')
  writeFileSync(control,'{}',{mode:0o600})
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs',import.meta.url)),control,events],env:[]}
  const connection=await f.gateway.save({name:'identity fixture',config,previewDigest:f.gateway.preview(config).digest})
  await f.gateway.handshake(connection);await f.gateway.syncTools(connection)
  const tool=f.gateway.list().find(x=>x.connectionId===connection.connectionId)!.tools.find(t=>t.toolName==='read_sample')!
  const reviewer=installFixtureReadReviewer(f.db,f.gateway)
  reviewer.review({...connection,toolName:'read_sample',digest:tool.digest},'identity-original')
  f.gateway.saveToolScope({...connection,toolName:'read_sample',digest:tool.digest,authorized:true,ordinary:false,mode:'read_only'})
  expect(f.gateway.tools('identity-original').some(t=>t.toolName==='read_sample')).toBe(true)
  expect(f.gateway.tools('identity-next')).toEqual([])
  f.gateway.rebindAssistant('identity-original','identity-next',0,{expectedRevision:1,requestKey:'mcp-exposure'})
  expect(f.gateway.tools('identity-original')).toEqual([])
  expect(f.gateway.tools('identity-next').some(t=>t.toolName==='read_sample')).toBe(true)
  expect(f.gateway.tools('identity-unrelated')).toEqual([])
 }finally{await f.close()}
})
