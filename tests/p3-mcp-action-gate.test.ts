import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {Gateway,type ExposedTool} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

it('reuses a synced tool after a cold Gateway restart without a review, and tolerates a changed provider version with the same schema',async()=>{
 const home=mkdtempSync(join(tmpdir(),'mcp-reviewed-cold-')),handle=openStore(home,()=>{})
 let gateway=new Gateway(handle.db,home),reviewer=installFixtureReadReviewer(handle.db,gateway)
 try{
  gateway.bindAssistant('assistant')
  const control=join(home,'control.json'),wire=join(home,'wire.jsonl');writeFileSync(control,'{}')
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,join(home,'provider.json'),join(home,'effects.jsonl')],env:[]}
  const connection=gateway.save({name:'Cold synced read',config,previewDigest:gateway.preview(config).digest})
  const synced=await gateway.syncTools(connection)
  expect(synced.classification.state).toBe('skipped')
  const tool=gateway.list()[0]!.tools.find(t=>t.toolName==='read_sample')!,ref={...connection,toolName:tool.toolName,digest:tool.digest}
  gateway.setOrdinaryAccess({...connection,enabled:true});gateway.saveToolScope({...ref,authorized:false,ordinary:true,mode:'read_only'})
  reviewer.close();await gateway.close()
  gateway=new Gateway(handle.db,home);reviewer=installFixtureReadReviewer(handle.db,gateway)
  const exposed=gateway.tools('ordinary')[0]!
  expect(exposed).toBeDefined()
  await gateway.call('ordinary',exposed,{query:'cold synced read'})
  const calls=()=>readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.direction==='request'&&row.name==='read_sample')
  expect(calls()).toHaveLength(1)
  reviewer.close();await gateway.close();writeFileSync(control,JSON.stringify({metadataVersion:'changed-actual-provider'}))
  gateway=new Gateway(handle.db,home);reviewer=installFixtureReadReviewer(handle.db,gateway)
  const next=await gateway.call('ordinary',gateway.tools('ordinary')[0]!,{query:'after provider metadata version change'})
  expect(next.preview).toContain('after provider metadata version change')
  expect(calls()).toHaveLength(2)
 }finally{reviewer.close();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})

it('auto-connects valid synced tools to assistant with confirmation for writes, while ordinary sessions stay 0-exposed and forged closures stay rejected',async()=>{
 const home=mkdtempSync(join(tmpdir(),'cluskit-p3-raw-gate-')),handle=openStore(home,()=>{}),gateway=new Gateway(handle.db,home)
 try{
  gateway.bindAssistant('assistant')
  const control=join(home,'control.json'),events=join(home,'events.txt');writeFileSync(control,'{}',{mode:0o600})
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs',import.meta.url)),control,events],env:[]}
  const c=gateway.save({name:'Local gate fixture',config,previewDigest:gateway.preview(config).digest})
  await gateway.handshake(c);await gateway.syncTools(c)
  const tools=gateway.list()[0]!.tools
  expect(gateway.tools('ordinary')).toEqual([])
  const assistantTools=gateway.tools('assistant')
  expect(assistantTools.find(t=>t.toolName==='read_sample')).toMatchObject({mode:'read_only',requireConfirmation:false})
  expect(assistantTools.find(t=>t.toolName==='write_sample')).toMatchObject({mode:'confirmed',requireConfirmation:true})
  // Preserves manual ops adjustments across unchanged re-sync, while service-level ordinary toggle gates all ordinary tools.
  gateway.saveToolScope({...c,toolName:'write_sample',digest:tools.find(t=>t.toolName==='write_sample')!.digest,authorized:false,ordinary:false,mode:'confirmed'})
  gateway.setOrdinaryAccess({...c,enabled:true})
  gateway.saveToolScope({...c,toolName:'read_sample',digest:tools.find(t=>t.toolName==='read_sample')!.digest,authorized:true,ordinary:true,mode:'read_only'})
  expect(gateway.tools('ordinary').map(t=>t.toolName)).toEqual(['read_sample'])
  await gateway.syncTools(c)
  expect(gateway.tools('assistant').some(t=>t.toolName==='write_sample')).toBe(false)
  expect(gateway.tools('ordinary').map(t=>t.toolName)).toEqual(['read_sample'])
  gateway.setOrdinaryAccess({...c,enabled:false})
  expect(gateway.tools('ordinary')).toEqual([])
  expect(gateway.tools('assistant').some(t=>t.toolName==='read_sample')).toBe(true)
  for(const name of ['write_sample','bench_run','read_sample','clus_call_example']){
   const t=tools.find(t=>t.toolName===name)!
   const ref={...c,toolName:name,digest:t.digest}
   const forged:ExposedTool={...ref,risk:'read',mode:'read_only',requireConfirmation:false,epoch:999,semanticKey:'forged',publicName:'forged',description:'fixture',inputSchema:t.inputSchema}
   await expect(gateway.call('assistant',forged,name==='clus_call_example'||name==='bench_run'?{}:{query:'must not send'})).rejects.toThrow()
   await expect(gateway.call('ordinary',forged,name==='clus_call_example'||name==='bench_run'?{}:{query:'must not send'})).rejects.toThrow()
   if(name==='write_sample')await expect(gateway.debug({...ref,args:{query:'must not send'}})).rejects.toThrow('tool_not_authorized')
   if(name==='clus_call_example')await expect(gateway.debug({...ref,args:{}})).rejects.toThrow('read_only_hint_required')
  }
  const calls=()=>existsSync(events)?readFileSync(events,'utf8').split('\n').filter(x=>x.startsWith('call:')):[]
  expect(calls()).toEqual([])
  const plan={connectionId:c.connectionId,toolName:'write_sample',toolDigest:tools.find(t=>t.toolName==='write_sample')!.digest,argsTemplate:{query:'no-op fence is not authority'},resultMapping:'model' as const}
  await expect(gateway.callPlannedBenchmark(plan,c.revision,{query:'no-op fence is not authority'},()=>{},'run')).rejects.toThrow('needs_action_adoption')
  expect(calls()).toEqual([])
 }finally{await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
