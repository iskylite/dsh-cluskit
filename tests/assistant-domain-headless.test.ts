import {spawn} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {expect,it} from 'vitest'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'

it('installs the real daemon action consumer under one kernel owner and releases it after draining shutdown',async()=>{
 const home=mkdtempSync(join(tmpdir(),'cluskit-action-daemon-'))
 writeFileSync(join(home,'cluskit-control-plane.json'),JSON.stringify({version:1}),{mode:0o600})
 const child=spawn(process.execPath,[fileURLToPath(new URL('../packages/bundle-cluskit/control-plane.mjs',import.meta.url)),'--home',home],{
  env:{HOME:home,DSH_HOME:home,PATH:process.env.PATH},stdio:['ignore','pipe','pipe'],
 })
 let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output+=String(chunk)})
 const ended=new Promise<void>((resolve,reject)=>{child.once('close',()=>resolve());child.once('error',reject)})
 try{
  let ready:Record<string,unknown>|undefined
  const deadline=Date.now()+15000
  while(Date.now()<deadline){
   if(child.exitCode!==null||child.signalCode!==null)throw Error('daemon exited: '+output)
   ready=output.split('\n').flatMap(line=>{try{const value=JSON.parse(line);return value.state==='ready'?[value]:[]}catch{return []}})[0]
   if(ready)break
   await delay(25)
  }
  expect(ready,output).toMatchObject({state:'ready',role:'daemon',benchmarkConfigured:false,actionConsumerInstalled:true})
  expect(()=>{const unexpected=acquireRuntimeOwner(home,'embedded');unexpected.close()}).toThrow()
  // No provider, UI or model is configured by this ownership test.
  expect(JSON.parse(readFileSync(join(home,'cluskit-control-plane.json'),'utf8'))).toEqual({version:1})
  child.kill('SIGTERM');await ended
  expect(child.exitCode,output).toBe(0)
  const replacement=acquireRuntimeOwner(home,'daemon');replacement.close()
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
  await ended
  rmSync(home,{recursive:true,force:true})
 }
},20000)
