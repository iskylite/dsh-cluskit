import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
import {Gateway,type ExposedTool} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {installFixtureReadReviewer} from './helpers/reviewed-mcp.ts'

it('reuses a reviewed read after a cold Gateway restart, but rejects a changed actual provider before sending',async()=>{
 const home=mkdtempSync(join(tmpdir(),'mcp-reviewed-cold-')),handle=openStore(home,()=>{})
 let gateway=new Gateway(handle.db,home),reviewer=installFixtureReadReviewer(handle.db,gateway)
 try{
  gateway.bindAssistant('assistant')
  const control=join(home,'control.json'),wire=join(home,'wire.jsonl');writeFileSync(control,'{}')
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/assistant-actions-lazy-stdio.mjs',import.meta.url)),control,wire,join(home,'provider.json'),join(home,'effects.jsonl')],env:[]}
  const connection=gateway.save({name:'Cold reviewed read',config,previewDigest:gateway.preview(config).digest})
  await gateway.syncTools(connection)
  const tool=gateway.list()[0]!.tools.find(t=>t.toolName==='read_sample')!,ref={...connection,toolName:tool.toolName,digest:tool.digest}
  reviewer.review(ref,'assistant');gateway.saveToolScope({...ref,authorized:true,ordinary:true,mode:'read_only'})
  reviewer.close();await gateway.close()
  gateway=new Gateway(handle.db,home);reviewer=installFixtureReadReviewer(handle.db,gateway)
  const exposed=gateway.tools('ordinary')[0]!
  expect(exposed).toBeDefined()
  await gateway.call('ordinary',exposed,{query:'cold reviewed read'})
  const calls=()=>readFileSync(wire,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.direction==='request'&&row.name==='read_sample')
  expect(calls()).toHaveLength(1)
  reviewer.close();await gateway.close();writeFileSync(control,JSON.stringify({metadataVersion:'changed-actual-provider'}))
  gateway=new Gateway(handle.db,home);reviewer=installFixtureReadReviewer(handle.db,gateway)
  await expect(gateway.call('ordinary',gateway.tools('ordinary')[0]!,{query:'must not send to changed identity'})).rejects.toThrow()
  expect(calls()).toHaveLength(1)
 }finally{reviewer.close();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})

it('keeps legacy confirmed and hint-only read grants inert at every generic/debug entry, including a forged cached closure',async()=>{
 const home=mkdtempSync(join(tmpdir(),'cluskit-p3-raw-gate-')),handle=openStore(home,()=>{}),gateway=new Gateway(handle.db,home)
 try{
  gateway.bindAssistant('assistant')
  const control=join(home,'control.json'),events=join(home,'events.txt');writeFileSync(control,'{}',{mode:0o600})
  const config={transport:'stdio' as const,command:process.execPath,args:[fileURLToPath(new URL('./fixtures/m4-gateway-stdio.mjs',import.meta.url)),control,events],env:[]}
  const c=gateway.save({name:'Local gate fixture',config,previewDigest:gateway.preview(config).digest})
  await gateway.handshake(c);await gateway.syncTools(c)
  const tools=gateway.list()[0]!.tools
  for(const name of ['write_sample','bench_run','read_sample','clus_call_example']){
   const t=tools.find(t=>t.toolName===name)!
   // A historical grant is deliberately seeded as historical data; no Action
   // review or mandate is manufactured by migration or this fixture.
   handle.db.writeTx(d=>d.prepare('UPDATE mcp_connection_tools SET authorized=1,authorized_digest=definition_digest,authorized_at_revision=?,authorized_mode=?,expose_to_normal_session=0 WHERE connection_id=? AND tool_name=?').run(c.revision,name==='write_sample'?'confirmed':'read_only',c.connectionId,name))
   expect(gateway.tools('assistant')).toEqual([])
   const ref={...c,toolName:name,digest:t.digest}
   const forged:ExposedTool={...ref,risk:'read',epoch:1,semanticKey:'model-supplied-review',publicName:'forged',description:'fixture',inputSchema:t.inputSchema}
   await expect(gateway.call('assistant',forged,name==='clus_call_example'||name==='bench_run'?{}:{query:'must not send'})).rejects.toThrow()
   await expect(gateway.debug({...ref,args:{query:'must not send'}})).rejects.toThrow()
   expect(()=>gateway.saveToolScope({...ref,authorized:true,ordinary:false,mode:'confirmed'})).toThrow('mcp_action_required')
   expect(()=>gateway.saveToolScope({...ref,authorized:true,ordinary:true,mode:'read_only'})).toThrow('mcp_semantics_review_required')
  }
  const calls=()=>existsSync(events)?readFileSync(events,'utf8').split('\n').filter(x=>x.startsWith('call:')):[]
  expect(calls()).toEqual([])
  const plan={connectionId:c.connectionId,toolName:'write_sample',toolDigest:tools.find(t=>t.toolName==='write_sample')!.digest,argsTemplate:{query:'no-op fence is not authority'},resultMapping:'model' as const}
  await expect(gateway.callPlannedBenchmark(plan,c.revision,{query:'no-op fence is not authority'},()=>{},'run')).rejects.toThrow('needs_action_adoption')
  expect(calls()).toEqual([])
 }finally{await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
