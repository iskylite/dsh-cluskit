import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it,vi} from 'vitest'
import * as ProviderWire from '../packages/plugin-rsi-eval/src/provider-wire.ts'
import {installManifest,turnBudget,type ManifestInspection} from '../packages/plugin-rsi-eval/src/context-manifest.ts'

type StreamAssistantChat=NonNullable<ManifestInspection['streamAssistantChat']>
type GenerateOptions=Parameters<StreamAssistantChat>[0]
type StreamChunk=ReturnType<StreamAssistantChat> extends AsyncIterable<infer T>?T:never

const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const load=(name:string)=>import(pathToFileURL(req.resolve(name)).href)

type HeadersHandler=(
 request:{provider:string;model:string;sessionId?:string|undefined;purpose?:string|undefined},
 headers:Record<string,string>,
 next:()=>Record<string,string>,
)=>Record<string,string>

async function createChatManifest(options:{
 contextWindow?:number
 defaultMaxTokens?:number
 provider?:string
 model?:string
}){
 const provider=options.provider??'magpie'
 const model=options.model??'scnetx-apan/deepseek-v4.1-flash-1214'
 const {Context}=await load('@deepseek-ai/cordis')
 const ctx=new Context()
 const headersHandlers:HeadersHandler[]=[]
 const origOn=ctx.on.bind(ctx)
 ctx.on=(name:string,listener:unknown,opts?:unknown)=>{
  if(name==='llm-pi-ai/request-headers'){
   headersHandlers.push(listener as HeadersHandler)
   return ()=>{}
  }
  return origOn(name,listener,opts)
 }
 const mockStore={
  controlPlane:{role:'ui'},
  readTx:(fn:(tx:{prepare:(sql:string)=>{all:()=>[];get:()=>undefined}})=>unknown)=>fn({
   prepare:()=>({all:()=>[],get:()=>undefined}),
  }),
  writeTx:()=>{},
 }
 ctx.provide('cluskitDb',mockStore,true)
 ctx.provide('systemPrompt',{context:()=>{}},true)
 ctx.provide('llm',{
  listProviders:()=>[{id:provider}],
  listConfigurableProviders:()=>[{provider,error:undefined}],
  resolveModelInfo:async()=>({
   provider,
   id:model,
   name:model,
   inputModalities:['text'],
   ...options.contextWindow!==undefined?{context:{contextWindow:options.contextWindow}}:{},
   ...options.defaultMaxTokens!==undefined?{defaultMaxTokens:options.defaultMaxTokens}:{},
  }),
 },true)
 const proofs:(number|undefined)[]=[]
 const origInstallWire=ProviderWire.installProviderWire
 const spy=vi.spyOn(ProviderWire,'installProviderWire').mockImplementation((c,opts)=>{
  const wire=origInstallWire(c,opts)
  return {
   ...wire,
   stream:(guard,next)=>{
    proofs.push(guard.envelopeProof?.maxTokens)
    return wire.stream(guard,next)
   },
  }
 })
 let manifest:ReturnType<typeof installManifest>
 try{
  manifest=installManifest(ctx,'/tmp/cluskit-chat-stream-test')
 }finally{
  spy.mockRestore()
 }
 const emitHeaders=(request:{provider:string;model:string;sessionId?:string|undefined;purpose?:string|undefined})=>{
  let next=()=>({})
  for(let i=headersHandlers.length-1;i>=0;i--){
   const handler=headersHandlers[i]!,prev=next
   next=()=>handler(request,{},prev)
  }
  return next()
 }
 const run=async(request:GenerateOptions)=>{
  const chunks:StreamChunk[]=[]
  const seen:{maxTokens:number|undefined}[]=[]
  for await(const chunk of manifest.streamAssistantChat!(request,()=>{},async function*(){
   seen.push({maxTokens:request.maxTokens})
   emitHeaders({provider:request.provider,model:request.model,sessionId:request.sessionId,purpose:request.purpose})
   yield {type:'text-delta',index:0,text:'ok'}
   yield {type:'finish',reason:{kind:'stop'}}
  })){
   chunks.push(chunk)
  }
  return {chunks,seen}
 }
 return {manifest,provider,model,run,proofs}
}

const makeRequest=(provider:string,model:string,text:string,maxTokens?:number):GenerateOptions=>({
 provider,
 model,
 messages:[{role:'user',content:[{type:'text',text}]}],
 tools:[],
 ...maxTokens!==undefined?{maxTokens}:{},
})

it('allows pi-ai chat requests when maxTokens and defaultMaxTokens are both undefined without mutating o.maxTokens',async()=>{
 const {provider,model,run,proofs}=await createChatManifest({contextWindow:1_000_000})
 const reqObj=makeRequest(provider,model,'hello')
 const {chunks,seen}=await run(reqObj)
 expect(seen).toEqual([{maxTokens:undefined}])
 expect(reqObj.maxTokens).toBeUndefined()
 expect(proofs).toEqual([turnBudget('pi-ai',1_000_000,undefined).reserve])
 expect(proofs[0]).toBe(65_536)
 expect(chunks.some(c=>c.type==='text-delta'&&c.text==='ok')).toBe(true)
 expect(chunks.some(c=>c.type==='finish'&&c.reason.kind==='stop')).toBe(true)
})

it.each([0,-1,Number.NaN,1.5])('treats invalid maxTokens=%s like undefined on pi-ai chat requests',async invalid=>{
 const {provider,model,run,proofs}=await createChatManifest({contextWindow:1_000_000})
 const reqObj=makeRequest(provider,model,'hello',invalid)
 const {chunks,seen}=await run(reqObj)
 expect(seen).toEqual([{maxTokens:invalid}])
 expect(proofs).toEqual([65_536])
 expect(chunks.some(c=>c.type==='finish'&&c.reason.kind==='stop')).toBe(true)
})

it('preserves valid explicit maxTokens reserve on pi-ai chat requests',async()=>{
 const {provider,model,run,proofs}=await createChatManifest({contextWindow:1_000_000})
 const reqObj=makeRequest(provider,model,'hello',1800)
 const {chunks,seen}=await run(reqObj)
 expect(seen).toEqual([{maxTokens:1800}])
 expect(proofs).toEqual([1800])
 expect(chunks.some(c=>c.type==='finish'&&c.reason.kind==='stop')).toBe(true)
})

it('still rejects pi-ai chat requests exceeding context window minus reserved tokens',async()=>{
 const {provider,model,run}=await createChatManifest({contextWindow:8192})
 const large='x'.repeat(20_000)
 await expect(run(makeRequest(provider,model,large))).rejects.toThrow('ops_context_budget_exceeded')
})
