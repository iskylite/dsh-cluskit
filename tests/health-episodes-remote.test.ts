import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import * as Ops from '../packages/plugin-cluskit-ops/src/index.ts'
import {openStore,AssistantIdentity,TaskControl,releaseQuarantine} from '../packages/plugin-ops-store/src/index.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json'))),base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
it('exposes only exact owner health commands through actual Typert, rejects caller health claims and starts no default reads',async()=>{
 const home=mkdtempSync(join(tmpdir(),'health-remote-')),handle=openStore(home,()=>{}),db=handle.db;new AssistantIdentity(db).bind('owner')
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),gateway=new Gateway(db,home)
 try{
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway'])await ctx.plugin((await load('@deepseek-ai/'+name)).default)
  ctx.provide('cluskitDb',{readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),getRuntimeState:db.getRuntimeState.bind(db),tasks:new TaskControl(db),releaseQuarantine:(g:number,n:string)=>releaseQuarantine(db,g,n)})
  ctx.provide('opsMcp',gateway);await ctx.plugin(Ops)
  const {Peer}=await load('@deepseek-ai/dsh-client-connection'),owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.health',method,args:{request}})
  expect(await send('list',{})).toEqual({rules:[],episodes:[]})
  for(const method of ['list','preview','save','setEnabled','sampleNow','episode'])await expect(send(method,{},guest)).rejects.toThrow(/access denied|benchmark_owner_required/u)
  for(const method of ['save','sampleNow'])await expect(send(method,{healthy:true})).rejects.toThrow('invalid_benchmark_request')
  await expect(send('applySignal',{health:'healthy',evidenceId:'invented'})).rejects.toThrow()
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM nhc_checks').get()!.n)).toBe(0)
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM tasks').get()!.n)).toBe(0)
 }finally{await ctx.fiber.dispose();await gateway.close();handle.close();rmSync(home,{recursive:true,force:true})}
})
