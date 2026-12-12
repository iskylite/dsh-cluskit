import {spawn} from 'node:child_process'
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {afterEach,expect,it} from 'vitest'

const entry=fileURLToPath(new URL('../packages/bundle-cluskit/assistant-headless.mjs',import.meta.url))
const cleanup:(()=>void|Promise<void>)[]=[]
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f()})
function home(){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-headless-proof-')))
 writeFileSync(join(dir,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));return dir
}
function launch(dir:string,...args:string[]){
 const child=spawn(process.execPath,[entry,'--home',dir,'--proof','offline',...args],{stdio:['pipe','pipe','pipe']})
 const lines:any[]=[];let stderr=''
 child.stderr.setEncoding('utf8').on('data',s=>{stderr+=s})
 const input=createInterface({input:child.stdout})
 input.on('line',line=>{try{lines.push(JSON.parse(line))}catch{lines.push({type:'invalid-output',line})}})
 const ended=once(child,'exit')
 cleanup.push(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGCONT');child.kill('SIGKILL');await ended}input.close()})
 const wait=async(predicate:(q:any)=>boolean)=>{
  await expect.poll(()=>lines.find(predicate)??(child.exitCode!==null?{unexpectedExit:child.exitCode,stderr}:undefined),{timeout:5000,interval:20}).toBeDefined()
  const found=lines.find(predicate)
  if(!found)throw Error(JSON.stringify({lines,stderr,exit:child.exitCode}))
  return found
 }
 const send=(op:string)=>child.stdin.write(JSON.stringify({op})+'\n')
 return {child,lines,wait,send,ended,stderr:()=>stderr}
}

it('runs a real DSH headless model/tool/model lifecycle with scoped setup and drains before writer handoff',async()=>{
 const manifest=JSON.parse(readFileSync(new URL('../packages/bundle-cluskit/package.json',import.meta.url),'utf8'))
 expect(manifest.files).toEqual(expect.arrayContaining(['assistant-headless.mjs','assistant-headless.md']))
 const dir=home(),daemon=launch(dir)
 expect(await daemon.wait(q=>q.type==='ready')).toMatchObject({role:'headless-proof',offline:true,pin:'0.2.3-alpha.4'})
 expect(daemon.lines.filter(q=>q.type==='model-entered')).toEqual([])
 daemon.send('run')
 const result=(await daemon.wait(q=>q.type==='result'&&q.op==='run')).result
 expect(result).toMatchObject({requests:2,toolCalls:1})
 expect(result.events.map((q:any)=>q.type)).toEqual(expect.arrayContaining(['tool/call','tool/result','assistant/message','turn/end']))
 expect(result.events.at(-1)).toMatchObject({type:'turn/end',reason:'completed'})
 expect(daemon.lines.filter(q=>q.type==='model-entered').every(q=>JSON.stringify(q.tools)==='["assistant_proof_health"]')).toBe(true)
 const peer=launch(dir,'--peer-read')
 expect(await peer.wait(q=>q.type==='ready')).toMatchObject({role:'ui-read-peer',events:expect.arrayContaining(['assistant/message'])})
 peer.send('try-writer')
 expect((await peer.wait(q=>q.type==='result')).result).toEqual({acquired:false,error:'SessionAlreadyOwnedError'})
 daemon.child.kill('SIGTERM')
 await daemon.ended
 expect(await daemon.wait(q=>q.type==='closed')).toMatchObject({writerReleased:true,requests:2,toolCalls:1})
 expect(daemon.lines.findIndex(q=>q.type==='scope-disposed')).toBeLessThan(daemon.lines.findIndex(q=>q.type==='closed'))
 peer.lines.length=0;peer.send('try-writer')
 expect((await peer.wait(q=>q.type==='result')).result).toEqual({acquired:true})
 peer.send('close');await peer.ended
},15_000)

it('does not steal a SIGSTOP writer or daemon role, and preserves interrupted facts without automatic cognitive redispatch after SIGKILL',async()=>{
 const dir=home(),daemon=launch(dir,'--hold')
 await daemon.wait(q=>q.type==='ready')
 daemon.send('run');await daemon.wait(q=>q.type==='model-entered')
 daemon.child.kill('SIGSTOP')
 const peer=launch(dir,'--peer-read')
 await peer.wait(q=>q.type==='ready')
 peer.send('try-writer')
 expect((await peer.wait(q=>q.type==='result')).result).toEqual({acquired:false,error:'SessionAlreadyOwnedError'})
 const duplicate=launch(dir)
 await duplicate.ended
 expect(duplicate.child.exitCode).toBe(1)
 expect(duplicate.lines.some(q=>q.type==='ready')).toBe(false)
 daemon.child.kill('SIGKILL');await daemon.ended
 peer.lines.length=0;peer.send('try-writer')
 expect((await peer.wait(q=>q.type==='result')).result).toEqual({acquired:true})
 const replacement=launch(dir,'--resume')
 await replacement.wait(q=>q.type==='ready')
 replacement.send('state')
 const state=(await replacement.wait(q=>q.type==='result'&&q.op==='state')).result
 expect(state.requests).toBe(0)
 expect(state.toolCalls).toBe(0)
 expect(state.events.map((e:any)=>e.type)).toEqual(expect.arrayContaining(['turn/start','user/message','request/header','turn/end']))
 expect(state.events.filter((e:any)=>e.type==='turn/end').at(-1)).toMatchObject({reason:'interrupted'})
 expect(replacement.lines.filter(q=>q.type==='model-entered')).toEqual([])
 replacement.send('close');await replacement.ended
 peer.send('close');await peer.ended
},15_000)

it('cancels an in-flight real model stream on SIGTERM and releases its session only after the native terminal event is persisted',async()=>{
 const dir=home(),daemon=launch(dir,'--hold')
 await daemon.wait(q=>q.type==='ready')
 daemon.send('run');await daemon.wait(q=>q.type==='model-entered')
 daemon.child.kill('SIGTERM');await daemon.ended
 const closed=await daemon.wait(q=>q.type==='closed')
 expect(closed.events.filter((e:any)=>e.type==='turn/end').at(-1)).toMatchObject({reason:'aborted'})
 expect(closed).toMatchObject({writerReleased:true,requests:1,toolCalls:0})
 const peer=launch(dir,'--peer-read');await peer.wait(q=>q.type==='ready')
 peer.send('try-writer')
 expect((await peer.wait(q=>q.type==='result')).result).toEqual({acquired:true})
 peer.send('close');await peer.ended
},10_000)
