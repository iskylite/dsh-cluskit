import {mkdirSync, mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {expect,it,vi} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {inspectDesktopActivity,installDesktopLifecycle} from '../packages/plugin-ops-ui/src/desktop-lifecycle.ts'

it('warns only for unsettled Work and eligible schedules, keeping uncertain evidence even in recovery',()=>{
 const root=mkdtempSync(join(tmpdir(),'desktop-quit-state-'))
 const home=join(root,'home');mkdirSync(home,{mode:0o700})
 const store=openStore(home,()=>{})
 try {
  const plan={planId:'p1',name:'发现',enabled:true,nextScheduledAt:Date.now()+86400_000,connectionId:'trusted',review:{}}
  const drifting={...plan,planId:'p2',connectionId:'drifting'}
  const dormant={...plan,planId:'p3',enabled:false}
  const ctx={
   clusclawDb:store.db,
   clusclawLedger:{discovery:{listPlans:()=>[plan,drifting,dormant]}},
   opsMcp:{discoveryCatalog:({connectionId}:{connectionId:string})=>{if(connectionId==='drifting')throw Error('drift')}},
  } as unknown as Context
  store.db.writeTx(sql=>{
   sql.exec(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES('running','benchmark_run',1,'isolated-test','original-key','x','unknown',1,1);
    INSERT INTO ops_waits VALUES('waiting','running','poll','n1',1,10,NULL,NULL);
    INSERT INTO physical_holds VALUES('hold','physical-n1','n1','benchmark','running',1,1,NULL)`)
  })
  expect(inspectDesktopActivity(ctx)).toEqual({active:true,plans:[{id:'p1',label:'发现'}]})
  store.db.writeTx(sql=>sql.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  expect(inspectDesktopActivity(ctx)).toEqual({active:true,plans:[]})
  expect(store.db.readTx(sql=>sql.prepare('SELECT released_at FROM physical_holds').get())).toEqual({released_at:null})
  store.db.writeTx(sql=>sql.exec(`UPDATE ops_waits SET closed_at=12;
   INSERT INTO discovery_scan_leases(lease_id,generation,request_key,lease_expires_at) VALUES('draft',1,'d',20)`))
  expect(inspectDesktopActivity(ctx)).toEqual({active:false,plans:[]})
  store.db.writeTx(sql=>sql.exec("UPDATE discovery_scan_leases SET submitted_at=3 WHERE lease_id='draft'"))
  expect(inspectDesktopActivity(ctx).active).toBe(true)
  store.db.writeTx(sql=>sql.exec("UPDATE discovery_scan_leases SET settled_at=6 WHERE lease_id='draft'"))
  expect(inspectDesktopActivity(ctx).active).toBe(false)
 } finally { store.close();rmSync(root,{force:true,recursive:true}) }
})

it('does not register native activity on the Web host',()=>{
 vi.stubEnv('CLUSCLAW_DESKTOP_SHELL',undefined)
 try{
  const inject=vi.fn()
  installDesktopLifecycle({inject} as unknown as Context,{openAssistant:vi.fn()})
  expect(inject).not.toHaveBeenCalled()
 } finally{vi.unstubAllEnvs()}
})

it('uses the actual pinned DSH local JobRegistry and hides the watch from ordinary sessions', async()=>{
 const {createRequire}=await import('node:module')
 const {pathToFileURL}=await import('node:url')
 const resolveNative=createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'))
 const {default:Registry}=await import(pathToFileURL(resolveNative.resolve('@deepseek-ai/dsh-jobs-local')).href)
 const root=mkdtempSync(join(tmpdir(),'desktop-job-registry-'))
 const home=join(root,'home');mkdirSync(home,{mode:0o700})
 const store=openStore(home,()=>{})
 const ctx=new Context()
 vi.stubEnv('CLUSCLAW_DESKTOP_SHELL','1')
 try{
  const assistant='session-cluskit-persisted', events:{type:string;awaited?:boolean}[]=[]
  // Only the owner's test Agent is a fixture; JobRegistry, Cordis scopes,
  // job visibility, quiescence, and DB projections are the actual product.
  const agent={id:assistant,ctx,session:{append:vi.fn()}}
  const provide=(key:string,value:unknown)=>(ctx.provide as (k:string,v:unknown)=>void)(key,value)
  provide('agents',{get:(id:string)=>id===assistant?agent:undefined})
  provide('clusclawDb',store.db)
  provide('clusclawLedger',{discovery:{listPlans:()=>[]}})
  await ctx.plugin(Registry)
  const jobs=ctx.get('jobs')
  expect(jobs).toBeDefined()
  jobs.events.subscribe({owners:'all'},(event:{type:string;awaited?:boolean})=>events.push(event))
  const openAssistant=vi.fn()
  const observedCommit=vi.spyOn(store.db,"onWriteCommit")
  installDesktopLifecycle(ctx,{openAssistant})
  await vi.waitFor(()=>expect(observedCommit).toHaveBeenCalledOnce())
  // Do not wait for the 500 ms catch-up timer: a committed live Wait is
  // presented to the actual native registry before writeTx returns.
  store.db.writeTx(sql=>sql.exec(`INSERT INTO mcp_session_authority(singleton,assistant_session_id) VALUES(1,'${assistant}');
    INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
      VALUES('running','benchmark_run',1,'isolated-test','original-key','x','unknown',1,1);
    INSERT INTO ops_waits VALUES('waiting','running','poll','n1',1,10,NULL,NULL)`))
  expect(jobs.list(assistant)).toEqual([expect.objectContaining({kind:'clusclaw-watch',status:'running'})])
  expect(openAssistant).not.toHaveBeenCalled()
  expect(jobs.list('ordinary')).toEqual([])
  store.db.writeTx(sql=>sql.exec('UPDATE ops_waits SET closed_at=10'))
  await vi.waitFor(()=>expect(jobs.list(assistant)).toEqual([]),{timeout:2000})
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({type:'settled',awaited:true})]))
 }finally{
  await ctx.fiber.dispose();store.close();rmSync(root,{force:true,recursive:true});vi.unstubAllEnvs()
 }
})

it('notifies only changed, committed transactions and cannot roll back through an observer',()=>{
 const root=mkdtempSync(join(tmpdir(),'ops-post-commit-')),home=join(root,'home')
 mkdirSync(home,{mode:0o700})
 const store=openStore(home,()=>{}), db=store.db, observed:number[]=[]
 try{
  const first=db.onWriteCommit(()=>{
   observed.push(Number(db.getRuntimeState().recovery_generation))
   expect(()=>db.writeTx(sql=>sql.exec('UPDATE runtime_state SET recovery_generation=99'))).toThrow('write observer must not start a transaction')
   throw Error('projection failure')
  })
  const dispose=db.onWriteCommit(()=>{observed.push(7)})
  db.writeTx(sql=>sql.prepare('SELECT * FROM runtime_state').get())
  db.writeTx(sql=>sql.exec('UPDATE runtime_state SET recovery_generation=10 WHERE singleton=2'))
  expect(observed).toEqual([])
  expect(()=>db.writeTx(sql=>{sql.exec('UPDATE runtime_state SET recovery_generation=3');throw Error('failed write')})).toThrow('failed write')
  expect(observed).toEqual([])
  expect(db.getRuntimeState().recovery_generation).toBe(1)
  expect(db.writeTx(sql=>{sql.exec('UPDATE runtime_state SET recovery_generation=2');return 'durable'})).toEqual('durable')
  expect(observed).toEqual([2,7])
  expect(db.getRuntimeState().recovery_generation).toBe(2)
  first();dispose()
  db.writeTx(sql=>sql.exec('UPDATE runtime_state SET recovery_generation=4'))
  expect(observed).toEqual([2,7])
 }finally{store.close();rmSync(root,{force:true,recursive:true})}
})
