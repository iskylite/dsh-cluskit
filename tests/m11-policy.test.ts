import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {Context} from '@deepseek-ai/cordis'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {installPolicySettings} from '../packages/plugin-ops-ui/src/settings-policy.ts'
import {beginPolicyTurn,policyState,seedPolicy,stagePolicy} from '../packages/plugin-ops-ui/src/policy.ts'

function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'cluskit-m11-model-policy-')),db=new OpsDatabase(join(dir,'ops.db'),true)
 const kinds=new Map<string,'native'|'pi-ai'|'fixture'>([['official','native'],['magpie','pi-ai']])
 const capabilities=new Map<string,Record<string,unknown>>([['magpie/group/mxflash',{defaultMaxTokens:undefined}]])
 const known:Record<string,string[]>={official:['default','router','group/worker','eval'],magpie:['group/mxflash'],foreign:['listed-but-unproven'],broken:[]}
 const attempts:string[]=[]
 const info=(provider:string,id:string)=>({provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:1500,toolUpdate:'in-history',
  reasoning:{efforts:[{id:'high',name:'高'}],defaultEffort:'high'},...capabilities.get(provider+'/'+id)})
 let listHook:()=>void|Promise<void>=()=>{}
 db.writeTx(d=>{
  d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run('assistant')
  seedPolicy(d,{provider:'official',model:'default'},1)
 })
 const svc=installPolicySettings({cluskitDb:db,llm:{
  listProviders:()=>Object.keys(known).map(id=>({id,name:id})),
  listModels:async (provider:string)=>{await listHook();if(provider==='broken')throw Error('test-key-do-not-export');return known[provider]!.map(id=>info(provider,id))},
  resolveModelInfo:async(provider:string,id:string)=>info(provider,id),
 },get:(k:string)=>k==='rsiEval'?{manifest:{policyRouteKind:(p:string)=>kinds.get(p)??null}}:undefined,rsiEval:{manifest:{
  probePolicyRoute:async(r:{model:string},check:()=>void)=>{check();attempts.push(r.model)},
 }}} as unknown as Context)
 return {db,svc,known,kinds,capabilities,attempts,hook:(fn:typeof listHook)=>{listHook=fn},close:()=>{db.close();rmSync(dir,{recursive:true,force:true})}}
}
const base={mode:'staged_routing',router:{provider:'official',model:'router'},worker:{provider:'official',model:'group/worker',reasoningEffort:'high'},
 eval:{provider:'official',model:'eval',reasoningEffort:'high'},expectedRevision:1} as const

it('stages exact three-route selection in SQLite, leaves the active turn unchanged, then promotes Eval and chosen effort atomically',async()=>{
 const f=fixture()
 try{
  const got=await f.svc.get({})
  expect(got.models).toEqual(expect.arrayContaining([expect.objectContaining({model:'group/worker',proven:true,budget:true,efforts:[{id:'high',name:'高'}]}),
   expect.objectContaining({model:'listed-but-unproven',proven:false})]))
  expect(got.unavailable).toBe(1)
  expect(JSON.stringify(got)).not.toContain('test-key-do-not-export')
  expect(await f.svc.save(base)).toMatchObject({revision:2,active:{worker:{model:'default'}},draft:{worker:{model:'group/worker',reasoningEffort:'high'}}})
  expect(f.db.readTx(d=>d.prepare('SELECT provider FROM rsi_eval_policy').get())).toEqual({provider:null})
  expect(f.db.readTx(d=>d.prepare('SELECT revision FROM model_routing_policies WHERE is_active_assistant=1').get())).toEqual({revision:1})
  await expect(f.svc.save({...base,worker:{provider:'official',model:'router'}})).rejects.toThrow('model_policy_revision_conflict')
  expect(await f.svc.save({...base,expectedRevision:2})).toMatchObject({revision:2})
  f.db.writeTx(d=>stagePolicy(d,'assistant','single_model',2,3)) // Composer mode switch preserves explicitly selected routes
  expect(f.db.writeTx(d=>beginPolicyTurn(d,'assistant',1,{provider:'official',model:'default'},4))).toMatchObject({
   revision:3, route:{provider:'official',model:'group/worker',reasoningEffort:'high'}})
  expect(f.db.readTx(d=>d.prepare('SELECT provider,model,reasoning_effort,revision FROM rsi_eval_policy').get()))
   .toEqual({provider:'official',model:'eval',reasoning_effort:'high',revision:2})
 }finally{f.close()}
})

it('rejects forged routes, unknown effort and catalog drift; quarantined settings are read-only; zero-mode does not rely on a network route',async()=>{
 const f=fixture()
 try{
  await expect(f.svc.save({...base,eval:{provider:'foreign',model:'listed-but-unproven'}})).rejects.toThrow('model_policy_unproven_route')
  await expect(f.svc.save({...base,worker:{provider:'official',model:'guessed-model'}})).rejects.toThrow('model_policy_unavailable')
  await expect(f.svc.save({...base,worker:{...base.worker,reasoningEffort:'guessed'}})).rejects.toThrow('model_policy_effort_unavailable')
  await expect(f.svc.save({...base,worker:{...base.worker,apiKey:'NEVER'}})).rejects.toThrow('invalid_ops_ui_request')
  f.hook(()=>{f.kinds.delete('official')})
  await expect(f.svc.save(base)).rejects.toThrow('model_policy_unproven_route')
  expect(f.db.readTx(policyState).revision).toBe(1)
  expect(await f.svc.save({...base,mode:'staged_routing',router:null,worker:null})).toMatchObject({draft:{mode:'deterministic_only',router:{model:'default'},worker:{model:'default'},eval:null}})
  f.db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
  let reads=0
  f.hook(()=>{reads++})
  expect(await f.svc.get({})).toMatchObject({quarantined:true,models:[]})
  expect(reads).toBe(0)
  await expect(f.svc.save({...base,expectedRevision:2,mode:'deterministic_only'})).rejects.toThrow('recovery_quarantine')
  await expect(f.svc.probe({...base,expectedRevision:2})).rejects.toThrow('recovery_quarantine')
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})

it('does not dispatch a stale preflight after another tab saves during native catalogue lookup',async()=>{
 const f=fixture()
 try{
  let invoked!:()=>void,release!:()=>void
  const waiting=new Promise<void>(resolve=>{invoked=resolve}),latch=new Promise<void>(resolve=>{release=resolve})
  f.hook(()=>{invoked();return latch})
  const held=f.svc.probe({...base,router:base.worker,eval:null})
  const rejected=expect(held).rejects.toThrow('model_policy_revision_conflict')
  await waiting
  await f.svc.save({...base,mode:'deterministic_only'})
  release()
  await rejected
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})


const magpie={provider:'magpie',model:'group/mxflash'}
const single=(worker:{provider:string;model:string})=>({mode:'single_model',router:null,worker,eval:null,expectedRevision:1})

it('lists, probes and saves a proven pi-ai route without a declared output limit; all three roles retain the exact gateway model id',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',{context:{contextWindow:4096},inputModalities:['text']}) // explicit output below the admission ceiling
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({model:'group/mxflash',proven:true,budget:true})
  f.capabilities.set('magpie/group/mxflash',{context:{contextWindow:4096},defaultMaxTokens:undefined,inputModalities:['text']})
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({model:'group/mxflash',proven:true,budget:true})
  const q={...base,router:magpie,worker:magpie,eval:magpie}
  expect(await f.svc.probe(q)).toEqual({checked:[{roles:['router','worker','eval'],state:'answered'}]})
  expect(f.attempts).toEqual(['group/mxflash'])
  expect(await f.svc.save(q)).toMatchObject({revision:2,draft:{router:magpie,worker:magpie,eval:magpie}})
 }finally{f.close()}
})

it.each([
 ['small window',{context:{contextWindow:4095}}],
 ['fractional window',{context:{contextWindow:8192.5}}],
 ['non-finite window',{context:{contextWindow:Infinity}}],
 ['zero output',{defaultMaxTokens:0}],
 ['negative output',{defaultMaxTokens:-1}],
 ['fractional output',{defaultMaxTokens:128.5}],
 ['non-finite output',{defaultMaxTokens:NaN}],
 ['null output',{defaultMaxTokens:null}],
 ['output equal to safety ceiling',{context:{contextWindow:10_000},defaultMaxTokens:9_000}],
 ['image only',{inputModalities:['image']}],
 ['empty modalities',{inputModalities:[]}],
] as const)('never saves or invokes a pi-ai route with %s',async(_label,metadata)=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',metadata)
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({proven:true,budget:false})
  await expect(f.svc.save(single(magpie))).rejects.toThrow('model_policy_unproven_capabilities')
  expect(await f.svc.probe(single(magpie))).toEqual({checked:[{roles:['worker'],state:'not_confirmed'}]})
  expect(f.db.readTx(policyState).revision).toBe(1)
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})

it('saves a recognized conversational route with unknown sizing or wire, but never falsely probes or assigns it for Eval',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('official/default',{defaultMaxTokens:undefined})
  const native=single({provider:'official',model:'default'}),foreign=single({provider:'foreign',model:'listed-but-unproven'})
  const {models}=await f.svc.get({})
  expect(models.find(x=>x.provider==='official'&&x.model==='default')).toMatchObject({proven:true,budget:false})
  expect(models.find(x=>x.provider==='foreign')).toMatchObject({proven:false,budget:false})
  for(const q of [native,foreign])expect(await f.svc.probe(q)).toEqual({checked:[{roles:['worker'],state:'not_confirmed'}]})
  expect(f.attempts).toEqual([])
  await expect(f.svc.save({...native,eval:native.worker})).rejects.toThrow('model_policy_unproven_capabilities')
  await expect(f.svc.save({...foreign,eval:foreign.worker})).rejects.toThrow('model_policy_unproven_route')
  expect(await f.svc.save(native)).toMatchObject({revision:2,draft:{worker:native.worker}})
  expect(await f.svc.save({...foreign,expectedRevision:2})).toMatchObject({revision:3,draft:{worker:foreign.worker}})
 }finally{f.close()}
})

it('admits absent context window for a real listed conversation model but still refuses strict Eval and wire probing',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',{context:undefined})
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({proven:true,budget:false,canUseForConversation:true})
  const q=single(magpie)
  await expect(f.svc.save({...q,eval:magpie})).rejects.toThrow('model_policy_unproven_capabilities')
  expect(await f.svc.probe(q)).toEqual({checked:[{roles:['worker'],state:'not_confirmed'}]})
  expect(await f.svc.save(q)).toMatchObject({revision:2,draft:{worker:magpie}})
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})
