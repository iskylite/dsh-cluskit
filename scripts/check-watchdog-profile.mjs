#!/usr/bin/env node
// Local regression only. After node scripts/build-plugins.ts run:
//   node scripts/check-watchdog-profile.mjs
// No caller-provided homes, profiles, providers or daemon addresses. The test
// owns its private daemon; only the diagnostic profile is under observation.
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createInterface} from 'node:readline'

const root=dirname(import.meta.dirname),dsh=join(root,'node_modules','@deepseek-ai','dsh')
const version='0.2.3-alpha.4',profile='cluskit-watchdog'
const env=home=>({HOME:home,DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',TMPDIR:home,PATH:'/usr/bin:/bin'})
const write=(path,value)=>writeFileSync(path,value,{mode:0o600,flag:'wx'})
function scratch(){
 // Do not even create the scratch parent in a business namespace (including
 // TMPDIR supplied via a symlink). Never load .env or patches from that home.
 const base=realpathSync(tmpdir())
 for(let dir=base;;dir=dirname(dir)){
  for(const marker of ['cluskit-control-plane.json','cluskit/ops.db','cluskit/cognition.sqlite']){
   if(lstatSync(join(dir,marker),{throwIfNoEntry:false}))throw Error('business_tmpdir')
  }
  if(dir===dirname(dir))break
 }
 return mkdtempSync(join(base,'dsh-watchdog-check-'))
}

function inspect(base,fixture,pid,running){
 const home=mkdtempSync(join(base,'observer-')),dir=join(home,'profiles',profile)
 const plugin='@cluskit/watchdog-observer',pkg=join(dir,'node_modules',plugin)
 mkdirSync(pkg,{recursive:true,mode:0o700})
 write(join(dir,'package.json'),JSON.stringify({name:'@cluskit/watchdog-check',private:true,dsh:{profile:{bundles:[]}}}))
 write(join(dir,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'diagnostics',name:plugin}]}]))
 write(join(pkg,'package.json'),JSON.stringify({name:plugin,type:'module',version:'0.0.1',exports:'./index.mjs'}))
 write(join(pkg,'index.mjs'),'export * from '+JSON.stringify(new URL('./watchdog-profile-observer.mjs',import.meta.url).href))
 // α4 probes installation-scope dependencies via Node's ancestor package
 // paths. Its stock Cordis loader needs the pinned native addon. Node's
 // permission checks are regression guards, not an OS sandbox for untrusted code.
 const reads=new Set([home,join(root,'packages'),join(import.meta.dirname,'watchdog-profile-observer.mjs'),
  join(dirname(process.execPath),'..','lib','node','*'),join(fixture,'cluskit','runtime-health.json'),join(fixture,'cluskit','cognition.sqlite')])
 for(const start of [root,home]){
  for(let at=start;;at=dirname(at)){
   reads.add(join(at,'package.json')).add(join(at,'node_modules')).add(join(at,'node_modules','*'))
   if(dirname(at)===at)break
  }
 }
 // CLI prepareProfile always writes cordis.yml. No other writes are granted.
 const args=['--permission','--allow-addons',...Array.from(reads,p=>'--allow-fs-read='+p),
  '--allow-fs-write='+join(dir,'cordis.yml'),join(dsh,'lib','bin.js'),'--profile',profile]
 const files=['ops.db','ops.db-wal','cognition.sqlite','../cluskit-control-plane.json']
 const fingerprint=()=>files.map(f=>{
  const path=join(fixture,'cluskit',f)
  return lstatSync(path,{throwIfNoEntry:false})?createHash('sha256').update(readFileSync(path)).digest('hex'):null
 })
 const before=fingerprint()
 assert(before[0]&&before[2]&&before[3])
 const result=spawnSync(process.execPath,args,{env:env(home),cwd:home,encoding:'utf8'})
 assert.deepEqual(fingerprint(),before,'fixture changed during observation')
 assert.equal(result.status,0,'stock CLI launch failed')
 // DSH may disable an incompatible plugin row but exit zero. Require the
 // exact observer receipt for this daemon rather than just a process status.
 const receipt=JSON.parse(result.stdout)
 assert.deepEqual(receipt,{profile,role:'daemon',pid,lifecycle:running?'running':'stopped',owner:running,codes:running?[]:['runtime_stopped']})
 return receipt
}

async function check(){
 const installed=JSON.parse(readFileSync(join(dsh,'package.json'),'utf8'))
 assert.equal(installed.name,'@deepseek-ai/dsh')
 assert.equal(installed.version,version)
 const base=scratch(),fixture=join(base,'fixture')
 try{
  mkdirSync(fixture,{mode:0o700})
  write(join(fixture,'cluskit-control-plane.json'),'{"version":1}')
  const daemon=join(root,'packages/bundle-cluskit/control-plane.mjs')
  const child=spawn(process.execPath,[daemon,'--home',fixture],{env:env(fixture),cwd:fixture,stdio:['ignore','pipe','ignore']})
  const closed=once(child,'close'),lines=createInterface({input:child.stdout})
  const stop=()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')}
  process.once('SIGINT',stop);process.once('SIGTERM',stop)
  let active
  try{
   const first=await Promise.race([once(lines,'line'),closed.then(()=>{throw Error('private daemon exited before ready')})])
   const ready=JSON.parse(first[0])
   assert(ready.state==='ready'&&ready.pid===child.pid&&ready.role==='daemon'&&ready.home===fixture&&
    ready.cognitionEnabled===false&&ready.benchmarkConfigured===false)
   active=inspect(base,fixture,child.pid,true)
  }finally{
   stop();lines.close()
   process.off('SIGINT',stop);process.off('SIGTERM',stop)
   assert.deepEqual(await closed,[0,null])
  }
  return {scope:'isolated-cli-fixture',version,active,stopped:inspect(base,fixture,child.pid,false)}
 }finally{rmSync(base,{recursive:true,force:true})}
}

if(import.meta.main){
 if(process.argv.length!==2){console.error('Usage: node scripts/check-watchdog-profile.mjs');process.exitCode=2}
 else console.log(JSON.stringify(await check()))
}
