import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ledger from '../packages/plugin-cluster-ledger/src/index.ts'
import {openStore,TaskControl,releaseQuarantine} from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/index.ts'
const dsh=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,resolve=base)=>import(pathToFileURL(resolve.resolve(name)).href)
it('real DSH owner RPC reaches the same SQLite ledger; guest, spoofed owner, model and internal worker methods have no RPC authority',async()=>{
 const home=mkdtempSync(join(tmpdir(),'cluskit-ledger-host-'))
 const handle=openStore(home,db=>new TaskControl(db).recoverAfterRestart()),d=handle.db,store={readTx:d.readTx.bind(d),writeTx:d.writeTx.bind(d),getRuntimeState:d.getRuntimeState.bind(d),tasks:new TaskControl(d),releaseQuarantine:(g:number,n:string)=>releaseQuarantine(d,g,n)}
 const provider=new Gateway(store,home)
 const {Context}=await load('@deepseek-ai/cordis',dsh),ctx=new Context()
 try{
  await ctx.plugin((await load('@deepseek-ai/dsh-typert-registry')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-remote-access')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-api-gateway')).default)
  ctx.provide('clusclawDb',store);ctx.provide('opsMcp',provider)
  await ctx.plugin(Ledger)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',dsh),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const invoke=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.ledger',method,args:{request}})
  await expect(invoke('manualRegister',{requestKey:'spoof',asset:{kind:'node',displayName:'name'},isOwner:true})).rejects.toThrow('invalid_ledger_request')
  await expect(invoke('manualRegister',{requestKey:'guest',asset:{kind:'node',displayName:'name'}},guest)).rejects.toThrow()
  for(const method of ['recordBatch','ingestIn','dispatchDiscoveryLease','reconcilePending','owner','drain'])await expect(invoke(method,{})).rejects.toThrow()
  const original=await invoke('topologySnapshot',{})
  expect(original).toMatchObject({items:[],summary:{health_percent:null},setupStatus:{status:'source_unavailable'},recoveryGeneration:1})
  const manual={requestKey:'manual-test',asset:{kind:'node',displayName:'Offline node'}}
  const created=await invoke('manualRegister',manual)
  expect(await invoke('manualRegister',manual)).toEqual(created)
  store.writeTx(s=>s.prepare("INSERT INTO discovery_observations(observation_id,object_ref,channel,sampled_at,received_at,health,payload_json) VALUES('os',?,'inband_ssh',7000,7100,'healthy',?)")
    .run(created.objectRef,JSON.stringify({address:'192.0.2.1',details:{os:'Fixture Linux',cpu:'Zen',memoryKiB:8192},privateOpaque:'never-render'})))
  const {asset,history,observations}=await invoke('assetDetail',{objectRef:created.objectRef})
  expect(asset).toMatchObject({kind:'node',lifecycle_state:'pending_review',health_state:'unknown'})
  expect(history).toHaveLength(1)
  expect(observations.find((o:{observation_id:string})=>o.observation_id==='os').facts).toEqual({address:'192.0.2.1',os:'Fixture Linux',cpu:'Zen',memoryKiB:8192})
  expect(JSON.stringify(observations)).not.toContain('never-render')
  const res=await invoke('applyLifecycle',{objectRef:created.objectRef,requestKey:'mark',expectedGeneration:1,expectedRevision:1,targetState:'pending_debug',reason:'安排本机调试'})
  expect(res).toMatchObject({revision:2,changed:[{toState:'pending_debug'}]})
  expect(await invoke('clusterTrends',{range:'7d'})).toMatchObject({range:'7d'})
  expect(store.readTx(s=>s.prepare('SELECT (SELECT count(*) FROM ops_operations) jobs,(SELECT count(*) FROM mcp_connection_calls) calls').get())).toEqual({jobs:0,calls:0})
  expect(()=>ctx.clusclawLedgerRemote.assetDetail({objectRef:created.objectRef})).toThrow('ledger_owner_required')
 }finally{await ctx.fiber.dispose();await provider.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
