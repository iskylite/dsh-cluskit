import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,existsSync,renameSync,symlinkSync} from 'node:fs'
import {CluskitPool,type BenchProviderConfig} from '../packages/plugin-cluskit-ops/src/cluskit-pool.ts'

describe('G4 native benchmark connection is dedicated and original-key pinned',()=>{
 const canary='DSH_BENCH_UNTRUSTED_SENTINEL'
 let priorCanary:string|undefined
 let dir:string,cfg:Extract<BenchProviderConfig,{type:'stdio'}>,pool:CluskitPool
 const set=(c:Record<string,unknown>)=>writeFileSync(join(cfg.env.CLUSKIT_LOG_DIR,'peer-control.json'),JSON.stringify(c))
 const logs=():Array<{name?:string;args?:Record<string,unknown>;method?:string;argv?:string[];env?:Record<string,string>}>=>{
  const f=join(cfg.env.CLUSKIT_LOG_DIR,'calls.jsonl')
  return existsSync(f)?readFileSync(f,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]
 }
 // Pre-existing remote fixture jobs are authority initialization for lookup
 // regressions. No current application Start or ActionMandate is manufactured.
 const historicalJob=(key:string)=>{const tid='bench-m6-'+createHash('sha256').update(key).digest('hex').slice(0,16);writeFileSync(join(cfg.env.CLUS_TASK_DIR,tid+'.json'),JSON.stringify({key,tid}),{mode:0o600});return tid}
 beforeEach(()=>{
  priorCanary=process.env[canary];process.env[canary]='private-parent-only'
  dir=mkdtempSync(join(tmpdir(),'dsh-m6-'));const command=join(dir,'bin','clusbench')
  for(const p of ['bin','tasks','logs'])mkdirSync(join(dir,p))
  writeFileSync(command,'#!'+process.execPath+'\n'+readFileSync(new URL('./fixtures/m6-pool.mjs',import.meta.url),'utf8'),{mode:0o700})
  cfg={type:'stdio',command,env:{CLUS_ROOT:dir,CLUS_TASK_DIR:join(dir,'tasks'),CLUSKIT_LOG_DIR:join(dir,'logs'),CLUS_CONFIG_FILE:join(dir,'cluskit.json')}}
  writeFileSync(cfg.env.CLUS_CONFIG_FILE,'{}');set({});pool=new CluskitPool(cfg)
 })
 afterEach(async()=>{if(priorCanary===undefined)delete process.env[canary];else process.env[canary]=priorCanary;await pool.close();rmSync(dir,{recursive:true,force:true})})
 const args={nodes:'test-node-1',benchmark:'hpl',percent:0.01}
 it('offline construction; explicit handshake starts clusbench mcp with fixed paths and no inherited credentials, never launches a job',async()=>{
  expect(logs()).toHaveLength(0)
  const [a,b]=await Promise.all([pool.start(),pool.start()])
  expect(a).toEqual(b);expect(a.canDispatch).toBe(true);expect(a.catalogDigest).toMatch(/^[a-f0-9]{64}$/)
  expect(logs()).toHaveLength(1);expect(logs()[0]).toMatchObject({method:'spawn',argv:['mcp'],env:{...cfg.env,CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING:'no'}})
  const env={...logs()[0]!.env!}
  if(process.platform==='darwin'&&env.__CF_USER_TEXT_ENCODING!==undefined){
   // macOS CoreFoundation sets this process-local marker even in an empty environment.
   expect(env.__CF_USER_TEXT_ENCODING).toMatch(/^0x[0-9A-F]+:0x[0-9A-F]+:0x[0-9A-F]+$/i);delete env.__CF_USER_TEXT_ENCODING
  }
  expect(env).not.toHaveProperty(canary)
  expect(Object.keys(env).sort()).toEqual([...Object.keys(cfg.env),'PATH','CLUSKIT_MCP_SSH_STRICT_HOST_KEY_CHECKING'].sort())
 })
 it('absent submit tool or missing readonly hint never permits wire execution',async()=>{
  for(const v of [{noSubmit:true},{noRead:true}]){
   set(v);await pool.close();pool=new CluskitPool(cfg);const p=await pool.start()
   expect(p.canDispatch).toBe(false);await expect(pool.dispatch(p.providerId,'k',args,p.catalogDigest)).rejects.toThrow('needs_action_adoption')
  }
  expect(logs().filter(l=>l.name)).toHaveLength(0)
 })
 it('gates legacy Start; a historical known remote ID cannot bypass the original key and exit requires status',async()=>{
  const p=await pool.start();set({spoofDispatch:true})
  await expect(pool.dispatch(p.providerId,'first',args,p.catalogDigest)).rejects.toThrow('needs_action_adoption')
  historicalJob('first')
  const r=await pool.lookup(p.providerId,'first',undefined,p.catalogDigest)
  expect(r).toMatchObject({state:'running',exitProven:false,requestKey:'first',providerId:p.providerId})
  set({proof:true,state:'COMPLETE'})
  const result=await pool.lookup(p.providerId,'first',r.jobId!,p.catalogDigest)
  expect(result).toMatchObject({state:'completed',exitProven:true,remoteExitGeneration:'6fa39fd5c64aa0d1632349aee803bb0f',jobId:r.jobId})
  expect(logs().filter(x=>x.name)).toEqual(Array.from({length:2},()=>({name:'task_status',args:{idempotency_key:'first',tool:'bench_run',include_results:true}})))
  await expect(pool.lookup(p.providerId,'first','other',p.catalogDigest)).rejects.toThrow('invalid_benchmark_receipt')
  for(const invalid of ['a.b','a:b','x'.repeat(129)]){
   set({extra:{task_id:invalid}});await expect(pool.lookup(p.providerId,'first',undefined,p.catalogDigest)).rejects.toThrow('invalid_benchmark_receipt')
  }
 })
 it('a historical lost-ack job is found by a fresh pool without granting a new legacy submission',async()=>{
  const p=await pool.start();historicalJob('original')
  await expect(pool.dispatch(p.providerId,'original',args,p.catalogDigest)).rejects.toThrow('needs_action_adoption')
  await pool.close();pool=new CluskitPool(cfg);await pool.start();set({})
  expect(await pool.lookup(p.providerId,'original',undefined,p.catalogDigest)).toMatchObject({state:'running',exitProven:false})
  expect(logs().filter(l=>l.name==='bench_run')).toHaveLength(0)
 })
 it('missing job, unsealed WAL, partial exit markers and canceled tracking never prove exit',async()=>{
  const p=await pool.start();historicalJob('k');const r=await pool.lookup(p.providerId,'k',undefined,p.catalogDigest)
  for(const [control,expected] of [[{unseen:true},'not_found'],[{state:'INCOMPLETE'},'unknown'],[{proof:true,state:'RUNNING'},'running'],[{state:'CANCELED',extra:{remote_exit_verified:true,remote_execution_state:'EXITED'}},'cancelled'],[{proof:true,state:'COMPLETE',extra:{remote_exit_generation:' '}},'completed'],[{proof:true,state:'COMPLETE',extra:{remote_exit_generation:'deadbeef'}},'completed']] as const){
   set(control);expect(await pool.lookup(p.providerId,'k',r.jobId!,p.catalogDigest)).toMatchObject({state:expected,exitProven:false})
  }
 })
 it('rejects unadopted direct calls and still fences historical lookup on wrong provider, stale pin or unannounced schema drift',async()=>{
  const p=await pool.start()
  for(const extra of [{idempotency_key:'new'},{task_id:'mine'},{sync:true},{prepare_only:true},{nodes:1}]){
   await expect(pool.dispatch(p.providerId,'k',{...args,...extra},p.catalogDigest)).rejects.toThrow()
  }
  await expect(pool.lookup('other','k',undefined,p.catalogDigest)).rejects.toThrow('binding_mismatch')
  await expect(pool.lookup(p.providerId,'k',undefined,'wrong')).rejects.toThrow('binding_mismatch')
  let callback=false
  await expect(pool.dispatch(p.providerId,'k',args,p.catalogDigest,()=>{callback=true})).rejects.toThrow('needs_action_adoption');expect(callback).toBe(false)
  set({drift:true});await expect(pool.lookup(p.providerId,'k',undefined,p.catalogDigest)).rejects.toThrow('catalog_changed')
  expect(logs().filter(l=>l.name)).toHaveLength(0)
 })
 it('launcher symlinks and re-bound task storage cannot silently bootstrap a different provider',async()=>{
  renameSync(cfg.command,cfg.command+'-other');symlinkSync(cfg.command+'-other',cfg.command)
  await expect(pool.start()).rejects.toThrow('installation_path');expect(logs()).toHaveLength(0)
  rmSync(cfg.command);renameSync(cfg.command+'-other',cfg.command)
  const p=await pool.start();renameSync(cfg.env.CLUS_TASK_DIR,cfg.env.CLUS_TASK_DIR+'-old');mkdirSync(cfg.env.CLUS_TASK_DIR)
  await expect(pool.lookup(p.providerId,'frozen',undefined,p.catalogDigest)).rejects.toThrow('installation_changed')
  expect(logs().filter(l=>l.name)).toHaveLength(0)
 })
 it('changed provider configuration and a new process cannot resume using an old digest',async()=>{
  const p=await pool.start();writeFileSync(cfg.env.CLUS_CONFIG_FILE,'{"different":true}')
  await expect(pool.lookup(p.providerId,'original',undefined,p.catalogDigest)).rejects.toThrow('installation_changed')
  await pool.close();pool=new CluskitPool(cfg);const now=await pool.start();expect(now.catalogDigest).not.toBe(p.catalogDigest)
  await expect(pool.lookup(p.providerId,'original',undefined,p.catalogDigest)).rejects.toThrow('binding_mismatch')
  expect(logs().filter(l=>l.name)).toHaveLength(0)
 })
 it('rejects shell commands, path substitution, injected environment and nonlocal plaintext HTTP; alternative endpoint is a distinct provider',()=>{
  for(const bad of [{...cfg,command:'/usr/bin/sudo'},{...cfg,env:{...cfg.env,CLUS_ROOT:'relative'}},{...cfg,env:{...cfg.env,NODE_OPTIONS:'untrusted'}},{type:'http',url:'http://untrusted.example/'},{...cfg,url:'http://localhost'}])
   expect(()=>new CluskitPool(bad as BenchProviderConfig)).toThrow()
  expect(new CluskitPool({type:'http',url:'http://localhost:18080/mcp'}).providerId).not.toBe(pool.providerId)
 })
})

it('a fixed HTTP endpoint uses the same native tools with same-origin bearer; rotating the credential cannot resume another principal’s operation',async()=>{
 const env='DSH_BENCH_POOL_HTTP_TEST_ONLY',prior=process.env[env],calls:Array<{name:string;args:Record<string,unknown>;auth:string|undefined}>=[]
 const schema=(fields:Record<string,string>)=>({type:'object',additionalProperties:false,properties:Object.fromEntries(Object.entries(fields).map(([key,type])=>[key,{type}]))})
 const server=createServer(async(req,res)=>{
  if(req.url!=='/mcp'||req.method!=='POST'){res.writeHead(405).end();return}
  let body='';for await(const chunk of req)body+=chunk
  const q=JSON.parse(body)
  if(q.id===undefined){res.writeHead(202).end();return}
  const send=(result:unknown)=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))
  if(q.method==='initialize')return void send({protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'clusbench-loopback',version:'1'}})
  if(q.method==='tools/list')return void send({tools:[{name:'bench_run',inputSchema:schema({benchmark:'string',nodes:'string',idempotency_key:'string',sync:'boolean'})},{name:'task_status',inputSchema:schema({idempotency_key:'string',tool:'string',include_results:'boolean'}),annotations:{readOnlyHint:true}}]})
  if(q.method==='tools/call'){calls.push({name:q.params.name,args:q.params.arguments,auth:req.headers.authorization});send({content:[{type:'text',text:'historical status'}],structuredContent:{found:true,tool:'bench_run',idempotency_key:q.params.arguments.idempotency_key,task_id:'http-job',state:'RUNNING'}});return}
  res.writeHead(400).end()
 })
 await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
 const addr=server.address();if(!addr||typeof addr==='string')throw Error('no_loopback_port')
 const c={type:'http' as const,url:'http://127.0.0.1:'+addr.port+'/mcp',bearerEnv:env}
 process.env[env]='loopback-test';const peer=new CluskitPool(c)
 try{
  const pin=await peer.start();expect(pin.canDispatch).toBe(true)
  await expect(peer.dispatch(pin.providerId,'http-key',{nodes:'test-1',benchmark:'hpl'},pin.catalogDigest)).rejects.toThrow('needs_action_adoption')
  expect(calls).toEqual([])
  expect(await peer.lookup(pin.providerId,'http-key',undefined,pin.catalogDigest)).toMatchObject({jobId:'http-job',state:'running'})
  expect(calls).toEqual([{name:'task_status',args:{idempotency_key:'http-key',tool:'bench_run',include_results:true},auth:'Bearer loopback-test'}])
  process.env[env]='rotated-test';expect(new CluskitPool(c).providerId).not.toBe(peer.providerId)
 }finally{if(prior===undefined)delete process.env[env];else process.env[env]=prior;await peer.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()))}
})
