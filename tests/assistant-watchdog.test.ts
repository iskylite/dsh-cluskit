import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {spawn,spawnSync,type ChildProcess} from 'node:child_process'
import {createHash} from 'node:crypto'
import {openStore,TaskControl,acquireRuntimeOwner,startRuntimeHealth,readRuntimeHealth} from '../packages/plugin-ops-store/src/index.ts'

const root=fileURLToPath(new URL('../',import.meta.url)),watchdogPath=join(root,'packages/bundle-cluskit/watchdog.mjs')
const watchdog=await import(pathToFileURL(watchdogPath).href)
const cleanup:(()=>void|Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})
function dirs(){
 const base=realpathSync(mkdtempSync(join(tmpdir(),'assistant-watchdog-'))),home=join(base,'business'),stateDir=join(base,'diagnostics')
 mkdirSync(home,{mode:0o700});cleanup.push(()=>rmSync(base,{recursive:true,force:true}));return {base,home,stateDir}
}
function local(){
 const d=dirs(),store=openStore(d.home,()=>{}),owner=acquireRuntimeOwner(d.home,'embedded')
 new TaskControl(store.db).createTask('private-session','PRIVATE_HEALTH_SENTINEL')
 const health=startRuntimeHealth(d.home,store.db,owner)
 cleanup.push(()=>{health.close();owner.close();store.close()});return {...d,store,owner,health}
}
const fingerprint=(home:string)=>['ops.db','ops.db-wal'].map(name=>{try{return createHash('sha256').update(readFileSync(join(home,'cluskit',name))).digest('hex')}catch{return null}})

it('publishes an owner-only metadata snapshot and keeps model-free diagnostics outside the business database',()=>{
 const f=local(),snapshot=readRuntimeHealth(f.home),before=fingerprint(f.home)
 expect(snapshot).toMatchObject({version:1,role:'embedded',lifecycle:'running',generation:1,budget:{reserved:0,unknown:0}})
 expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_HEALTH_SENTINEL')
 const observed=watchdog.observeRuntime({home:f.home,stateDir:f.stateDir})
 expect(observed).toMatchObject({ownerPresent:true,modelDiagnosis:'not_configured',automaticManagementActions:false,events:[]})
 expect(fingerprint(f.home)).toEqual(before)
 expect(()=>watchdog.observeRuntime({home:f.home,stateDir:join(f.home,'..diagnostic')})).toThrow('watchdog_profile_must_be_separate')
 const alias=join(f.base,'alias');symlinkSync(f.home,alias)
 expect(()=>watchdog.observeRuntime({home:f.home,stateDir:join(alias,'diagnostics')})).toThrow('watchdog_profile_must_be_separate')
})

it('never reuses a different business home’s alert or recovery even during cooldown',()=>{
 const a=dirs(),b=local(),at=readRuntimeHealth(b.home).sampledAt
 const first=watchdog.observeRuntime({home:a.home,stateDir:a.stateDir,now:at})
 expect(first.events[0].code).toBe('runtime_health_unavailable')
 const path=join(a.stateDir,'watchdog-state.json'),before=readFileSync(path,'utf8')
 expect(()=>watchdog.observeRuntime({home:b.home,stateDir:a.stateDir,now:at+1})).toThrow('watchdog_target_mismatch')
 expect(readFileSync(path,'utf8')).toBe(before)
 expect(watchdog.observeRuntime({home:a.home,stateDir:a.stateDir,now:at+2}).events).toEqual([])
 expect(watchdog.observeRuntime({home:b.home,stateDir:b.stateDir,now:at+2}).events).toEqual([])
})

it('binds legacy cooldown state only after checking the original event identity',()=>{
 const a=dirs(),b=dirs(),at=Date.now()
 const first=watchdog.observeRuntime({home:a.home,stateDir:a.stateDir,now:at})
 const path=join(a.stateDir,'watchdog-state.json'),legacy=JSON.parse(readFileSync(path,'utf8'))
 delete legacy.target
 writeFileSync(path,JSON.stringify(legacy))
 expect(()=>watchdog.observeRuntime({home:b.home,stateDir:a.stateDir,now:at+1})).toThrow('watchdog_target_mismatch')
 expect(watchdog.observeRuntime({home:a.home,stateDir:a.stateDir,now:at+2}).events).toEqual([])
 expect(JSON.parse(readFileSync(path,'utf8')).target).toBe(first.target)
 expect(watchdog.observeRuntime({home:a.home,stateDir:a.stateDir,now:at+300001}).events[0].eventKey).toBe(first.events[0].eventKey)
})

it('coalesces a stale observation across restarts and reports recovery without management actions',()=>{
 const f=local(),at=readRuntimeHealth(f.home).sampledAt+60000
 const first=watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at})
 expect(first.events.map((e:{code:string})=>e.code)).toEqual(['runtime_health_stale'])
 expect(watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at+1}).events).toEqual([])
 const repeated=watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at+300001})
 expect(repeated.events[0].eventKey).toBe(first.events[0].eventKey)
 f.health.close();f.owner.close()
 const recovered=watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at+300002})
 expect(recovered.events).toEqual(expect.arrayContaining([expect.objectContaining({code:'runtime_health_stale',phase:'recovered',eventKey:first.events[0].eventKey+':recovered'})]))
 expect(watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at+300003}).events).toEqual([])
})

async function stop(child:ChildProcess){
 if(child.exitCode!==null||child.signalCode!==null)return
 child.kill('SIGCONT');child.kill('SIGTERM')
 await new Promise<void>(done=>{const timeout=setTimeout(()=>child.kill('SIGKILL'),2500);child.once('exit',()=>{clearTimeout(timeout);done()})})
}
it('observes a SIGSTOP owner from a separate process without taking over its kernel lock',async()=>{
 const f=dirs(),file=(path:string)=>pathToFileURL(join(root,path)).href
 const code=`import {openStore} from ${JSON.stringify(file('packages/plugin-ops-store/src/inspect.ts'))};
 import {acquireRuntimeOwner} from ${JSON.stringify(file('packages/plugin-ops-store/src/runtime-owner.ts'))};
 import {startRuntimeHealth} from ${JSON.stringify(file('packages/plugin-ops-store/src/runtime-health.ts'))};
 const home=process.argv[1],store=openStore(home,()=>{}),owner=acquireRuntimeOwner(home,'embedded'),health=startRuntimeHealth(home,store.db,owner);
 const keep=setInterval(()=>{},1000);process.on('SIGTERM',()=>{clearInterval(keep);health.close();owner.close();store.close();process.exit(0)});console.log('ready');`
 const child=spawn(process.execPath,['--input-type=module','-e',code,f.home],{env:{},stdio:['ignore','pipe','pipe']})
 cleanup.push(()=>stop(child));let stderr='';child.stderr!.on('data',chunk=>{stderr+=String(chunk)})
 await new Promise<void>((done,reject)=>{let out='';child.stdout!.on('data',chunk=>{out+=String(chunk);if(out.includes('ready'))done()});child.once('exit',()=>reject(Error('fixture owner exited: '+stderr)))})
 child.kill('SIGSTOP')
 const snapshot=readRuntimeHealth(f.home),before=fingerprint(f.home)
 const observed=watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:snapshot.sampledAt+60000})
 expect(observed.ownerPresent).toBe(true);expect(observed.events).toEqual(expect.arrayContaining([expect.objectContaining({code:'runtime_health_stale'})]))
 expect(()=>acquireRuntimeOwner(f.home,'daemon')).toThrow()
 expect(fingerprint(f.home)).toEqual(before)
 await stop(child)
 expect(watchdog.cognitionOwnerPresent(f.home)).toBe(false)
},15000)

it('runs the packaged CLI once without models or a second business owner',async()=>{
 const f=local(),child=spawn(process.execPath,[watchdogPath,'--home',f.home,'--state-dir',f.stateDir,'--once'],{env:{},stdio:['ignore','pipe','pipe']})
 cleanup.push(()=>stop(child));let stdout='',stderr=''
 child.stdout!.on('data',c=>{stdout+=String(c)});child.stderr!.on('data',c=>{stderr+=String(c)})
 const code=await new Promise<number|null>(done=>child.once('exit',done))
 expect(code,stderr).toBe(0)
 expect(JSON.parse(stdout)).toMatchObject({profile:'watchdog-deterministic',ownerPresent:true,modelDiagnosis:'not_configured',automaticManagementActions:false})
 expect(()=>acquireRuntimeOwner(f.home,'daemon')).toThrow()
},15000)

it('rejects a second business namespace and its aliases before creating diagnostic state',()=>{
 const source=local(),other=dirs(),alias=join(other.base,'other-home')
 symlinkSync(other.home,alias)
 const cli=(stateDir:string)=>spawnSync(process.execPath,[watchdogPath,'--home',source.home,'--state-dir',stateDir,'--once'],{env:{},encoding:'utf8'})
 const control='cluskit-control-plane.json'
 writeFileSync(join(other.home,control),'{"version":1}',{mode:0o600})
 for(const stateDir of [other.home,join(other.home,'diagnostics'),alias,join(alias,'new','state')]){
  const result=cli(stateDir)
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(readdirSync(other.home)).toEqual([control])
 }
 const active=local(),before=fingerprint(active.home)
 expect(cli(active.home).status).toBe(1)
 expect(cli(join(active.home,'cluskit','watch')).status).toBe(1)
 expect(fingerprint(active.home)).toEqual(before)
 expect(readdirSync(active.home)).not.toContain('watchdog-state.json')
 expect(readdirSync(join(active.home,'cluskit'))).not.toContain('watch')
 expect(cli(source.stateDir).status).toBe(0)
},15000)

it('does not resolve an active alert or reset its cooldown when a snapshot cannot be read',()=>{
 const f=local(),file=join(f.home,'cluskit','runtime-health.json'),raw=readFileSync(file),before=fingerprint(f.home)
 const at=readRuntimeHealth(f.home).sampledAt+60000
 const poll=(ms:number)=>watchdog.observeRuntime({home:f.home,stateDir:f.stateDir,now:at+ms})
 const first=poll(0).events[0]
 expect(first).toMatchObject({code:'runtime_health_stale',phase:'observed'})
 writeFileSync(file,'{')
 const blind=poll(1)
 expect(blind).toMatchObject({automaticManagementActions:false,health:null,events:[{code:'runtime_health_unavailable',phase:'observed'}]})
 expect(poll(2).events).toEqual([])
 writeFileSync(file,raw)
 expect(poll(3).events).toEqual([expect.objectContaining({eventKey:blind.events[0].eventKey+':recovered',phase:'recovered'})])
 expect(poll(299999).events).toEqual([])
 expect(poll(300000).events).toEqual([{...first,observedAt:at+300000}])
 writeFileSync(file,JSON.stringify({...JSON.parse(raw.toString()),sampledAt:at+300001}))
 expect(poll(300001).events).toEqual([expect.objectContaining({eventKey:first.eventKey+':recovered',phase:'recovered'})])
 expect(poll(360001).events[0]).toMatchObject({code:first.code,phase:'observed',eventKey:expect.not.stringMatching(first.eventKey)})
 expect(fingerprint(f.home)).toEqual(before)
})
