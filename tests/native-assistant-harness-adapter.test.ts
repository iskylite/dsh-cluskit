import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import ts from 'typescript'
import {describe,expect,it,vi} from 'vitest'
import {nativeFlavor,nativeRoot} from './native-input-pin.ts'
import {supportsNativeSubmission} from '../packages/plugin-ops-ui/client/native-assistant-composer.tsx'

type Binding={sessionId:string;session:{sessionId:string};ctx:ReturnType<typeof scope>}
type Adapter={submit:(...args:unknown[])=>Promise<unknown>}
interface Hub {
 registerSubmissionAdapter(binding:Binding,adapter:Adapter):()=>void
 sink(session:Binding['session'],text:string,ids:string[],mode:string,signal:AbortSignal,accept:()=>void):Promise<unknown>
}
function scope(){
 const effects=new Set<()=>unknown>()
 return {effect:(start:()=>()=>unknown)=>{const stop=start();effects.add(stop);return ()=>{effects.delete(stop);return stop()}},
  unload:()=>{for(const stop of [...effects])stop();effects.clear()}}
}

/** Evaluate the actual pinned class, not a rewritten mock implementation. No UI rendering is claimed here. */
function nativeHubClass(kind:'source'|'published'){
 const file=join(nativeRoot,kind==='source'?'src/client/input/hub.ts':'lib/client.js')
 const text=readFileSync(file,'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true)
 let declaration:string|undefined
 const visit=(node:ts.Node)=>{
  if(kind==='source'&&ts.isClassDeclaration(node)&&node.name?.text==='InputHub')declaration=node.getText(ast).replace(/^export\s+/u,'')
  if(kind==='published'&&ts.isVariableDeclaration(node)&&node.name.getText(ast)==='InputHub'&&node.initializer&&ts.isClassExpression(node.initializer))declaration='const InputHub='+node.initializer.getText(ast)
  ts.forEachChild(node,visit)
 }
 visit(ast)
 if(!declaration)throw Error('Pinned native InputHub class not found')
 const compiled=ts.transpileModule(declaration,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText
 return new Function('window',compiled+'\nreturn InputHub')({addEventListener:()=>{},removeEventListener:()=>{}}) as new(ctx:unknown,t:unknown)=>Hub
}

for(const kind of ['source','published'] as const)describe('actual Harness InputHub '+kind,()=>{
 function setup(){
  let binding:Binding={sessionId:'owner',session:{sessionId:'owner'},ctx:scope()}
  const send=vi.fn(async()=>({kind:'native-default'})),blocks={reason:'existing unavailable'}
  const services={sessions:{binding:(id:string)=>id===binding.sessionId?binding:undefined,sessionOf:(ctx:unknown)=>ctx===binding.ctx?binding.session:undefined},
   conversation:{sendSession:send,blocks:{storeFor:()=>({getSnapshot:()=>blocks})}}}
  const context={effect:(start:()=>()=>void)=>start(),get:(name:keyof typeof services)=>services[name]}
  const hub=new (nativeHubClass(kind))(context,()=> '')
  return {hub,send,blocks,current:()=>binding,replace:()=>{binding={sessionId:'owner',session:{sessionId:'owner'},ctx:scope()};return binding}}
 }
 if(nativeFlavor!=='legacy-bridge'){
  it('has no assistant capability and leaves ordinary inputs with the native sink',async()=>{
   const {hub,send,current}=setup(),signal=new AbortController().signal,accept=vi.fn()
   expect(supportsNativeSubmission(hub)).toBe(false)
   expect('registerSubmissionAdapter' in hub).toBe(false)
   for(const mode of ['queue','steer']){
    await expect(hub.sink(current().session,'原始正文',['native-draft'],mode,signal,accept)).resolves.toEqual({kind:'native-default'})
    expect(send).toHaveBeenLastCalledWith(current().session,'原始正文',['native-draft'],mode,signal,accept)
   }
   expect(send).toHaveBeenCalledTimes(2)
  })
  return
 }
 it('dispatches the legacy adapter on its exact binding and keeps native fallback after disposal',async()=>{
  const {hub,send,current}=setup(),accept=vi.fn(),submit=vi.fn(async()=>({kind:'success'})),binding=current(),signal=new AbortController().signal
  const off=hub.registerSubmissionAdapter(binding,{submit})
  await expect(hub.sink(binding.session,'原始正文',['native-draft'],'queue',signal,accept)).resolves.toEqual({kind:'success'})
  expect(submit).toHaveBeenCalledWith('原始正文',['native-draft'],'queue',signal,accept);expect(send).not.toHaveBeenCalled()
  off();await hub.sink(binding.session,'ordinary',[],'queue',signal,accept)
  expect(send).toHaveBeenCalledOnce()
 })
 it('rejects forged or stale bindings and does not inherit an adapter across same-id generations',async()=>{
  const {hub,current,replace,send}=setup(),old=current(),submit=vi.fn(async()=>({kind:'success'}))
  expect(()=>hub.registerSubmissionAdapter({...old},{submit})).toThrow('current retained Session binding')
  expect(()=>hub.registerSubmissionAdapter({...old,ctx:scope()},{submit})).toThrow('current retained Session binding')
  hub.registerSubmissionAdapter(old,{submit})
  const next=replace()
  expect(()=>hub.registerSubmissionAdapter(old,{submit})).toThrow('current retained Session binding')
  await hub.sink(next.session,'new generation',[],'queue',new AbortController().signal,()=>{})
  expect(submit).not.toHaveBeenCalled();expect(send).toHaveBeenCalledOnce()
 })
 it('allows one writer, removes it on scope unload, and makes repeated old cleanup harmless',async()=>{
  const {hub,current,send}=setup(),binding=current(),first={submit:vi.fn(async()=>({kind:'first'}))}
  const off=hub.registerSubmissionAdapter(binding,first)
  expect(()=>hub.registerSubmissionAdapter(binding,first)).toThrow('already registered')
  binding.ctx.unload()
  const second={submit:vi.fn(async()=>({kind:'second'}))}
  hub.registerSubmissionAdapter(binding,second);off()
  await expect(hub.sink(binding.session,'keep new writer',[],'queue',new AbortController().signal,()=>{})).resolves.toEqual({kind:'second'})
  expect(second.submit).toHaveBeenCalledOnce();expect(send).not.toHaveBeenCalled()
 })
 it('propagates admission failure without silently falling through to Session.prompt or changing existing blocks',async()=>{
  const {hub,current,send,blocks}=setup(),failure=Error('durable admission unavailable')
  hub.registerSubmissionAdapter(current(),{submit:async()=>{throw failure}})
  await expect(hub.sink(current().session,'keep native draft',['image'],'queue',new AbortController().signal,()=>{})).rejects.toBe(failure)
  expect(send).not.toHaveBeenCalled();expect(blocks).toEqual({reason:'existing unavailable'})
 })
})
