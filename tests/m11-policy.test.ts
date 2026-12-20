import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {Context} from '@deepseek-ai/cordis'
import {expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {probeOutcome,probePreview} from '../packages/plugin-ops-ui/client/settings-probe.ts'
import {selectedRoute} from '../packages/plugin-ops-ui/client/settings-policy.tsx'
import {installPolicySettings,supportsRouterReasoningOff} from '../packages/plugin-ops-ui/src/settings-policy.ts'
import {beginPolicyTurn,policyState,seedPolicy,stagePolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const metrics={reasoning:'not_observed',finishReason:'stop',elapsedMs:42,outputTokens:1,reasoningTokens:0}
const answered='收到实际回复；未观察到推理输出；耗时 42 ms；结束原因：stop；输出 1 tokens；推理 0 tokens'
function fixture(loseReply:boolean|string=false,result=metrics){
 const dir=mkdtempSync(join(tmpdir(),'cluskit-m11-model-policy-')),db=new OpsDatabase(join(dir,'ops.db'),true)
 const kinds=new Map<string,'native'|'pi-ai'|'fixture'>([['official','native'],['magpie','pi-ai']])
 const capabilities=new Map<string,Record<string,unknown>>([['magpie/group/mxflash',{defaultMaxTokens:undefined}]])
 const known:Record<string,string[]>={official:['default','router','group/worker','eval'],magpie:['group/mxflash'],foreign:['listed-but-unproven'],broken:[]}
 const attempts:string[]=[]
 const info=(provider:string,id:string)=>({provider,id,name:id,context:{contextWindow:32768},defaultMaxTokens:1500,toolUpdate:'in-history',
  reasoning:{efforts:[{id:'off',name:'Off'},{id:'high',name:'高'}],defaultEffort:'high'},...capabilities.get(provider+'/'+id)})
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
  probePolicyRoute:async(r:{model:string},check:()=>void)=>{check();attempts.push(r.model);if(typeof loseReply==='string')throw Error(loseReply);if(loseReply)throw Error('fixture-private-detail');return result},
 }}} as unknown as Context)
 return {db,svc,known,kinds,capabilities,attempts,hook:(fn:typeof listHook)=>{listHook=fn},close:()=>{db.close();rmSync(dir,{recursive:true,force:true})}}
}
const base={mode:'staged_routing',router:{provider:'official',model:'router'},worker:{provider:'official',model:'group/worker',reasoningEffort:'high'},
 eval:{provider:'official',model:'eval',reasoningEffort:'high'},expectedRevision:1} as const

it('stages exact three-route selection in SQLite, leaves the active turn unchanged, then promotes Eval and chosen effort atomically',async()=>{
 const f=fixture()
 try{
  const got=await f.svc.get({})
  expect(got.models).toEqual(expect.arrayContaining([expect.objectContaining({model:'group/worker',proven:true,budget:true,canUseForRouter:true,efforts:[{id:'off',name:'Off'},{id:'high',name:'高'}]}),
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
  await expect(f.svc.save({...base,eval:{provider:'foreign',model:'guessed'}})).rejects.toThrow('model_policy_unavailable')
  await expect(f.svc.save({...base,worker:{provider:'official',model:'guessed-model'}})).rejects.toThrow('model_policy_unavailable')
  await expect(f.svc.save({...base,worker:{...base.worker,reasoningEffort:'guessed'}})).rejects.toThrow('model_policy_effort_unavailable')
  await expect(f.svc.save({...base,worker:{...base.worker,apiKey:'NEVER'}})).rejects.toThrow('invalid_ops_ui_request')
  f.hook(()=>{f.kinds.delete('official')})
  await expect(f.svc.save(base)).rejects.toThrow('model_policy_unproven_route')
  expect(f.db.readTx(policyState).revision).toBe(1)
  await expect(f.svc.save({...base,mode:'staged_routing',router:null,worker:null})).rejects.toThrow('invalid_assistant_policy')
  await expect(f.svc.save({...base,mode:'deterministic_only'})).rejects.toThrow('invalid_assistant_policy')
  f.db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
  let reads=0
  f.hook(()=>{reads++})
  expect(await f.svc.get({})).toMatchObject({quarantined:true,models:[]})
  expect(reads).toBe(0)
  await expect(f.svc.save({...base,expectedRevision:1,mode:'single_model',router:null})).rejects.toThrow('recovery_quarantine')
  await expect(f.svc.probe({...base,expectedRevision:1})).rejects.toThrow('recovery_quarantine')
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})

it('does not dispatch a stale preflight after another tab saves during native catalogue lookup',async()=>{
 const f=fixture()
 try{
  let invoked!:()=>void,release!:()=>void
  const waiting=new Promise<void>(resolve=>{invoked=resolve}),latch=new Promise<void>(resolve=>{release=resolve})
  let paused=false
  f.hook(()=>{if(paused)return;paused=true;invoked();return latch})
  const held=f.svc.probe({...base,router:base.worker,eval:null})
  const rejected=expect(held).rejects.toThrow('model_policy_revision_conflict')
  await waiting
  await f.svc.save({...base,mode:'single_model',router:null})
  release()
  await rejected
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})


const magpie={provider:'magpie',model:'group/mxflash'}
const single=(worker:{provider:string;model:string})=>({mode:'single_model',router:null,worker,eval:null,expectedRevision:1})

it.each([undefined,'off'])('warns without rejecting router replies for effort %s',async reasoningEffort=>{
 const f=fixture(false,{...metrics,reasoning:'observed',reasoningTokens:12})
 try{
  const {checked}=await f.svc.probe({...base,router:{...base.router,reasoningEffort}})
  expect(checked[0]).toMatchObject({state:'answered',reasoning:'observed',reasoningTokens:12})
  expect(probeOutcome(checked[0]!)).toContain('上游仍输出推理，路由延迟可能偏高')
  expect(probeOutcome(checked[1]!)).not.toContain('上游')
 }finally{f.close()}
})

it('explains truncated reasoning without claiming non-delivery',async()=>{
 const f=fixture('model_policy_probe_reasoning_truncated')
 try{
  const {checked}=await f.svc.probe(base)
  expect(checked[0]?.notSent).toBeUndefined()
  expect(probeOutcome(checked[0]!)).toContain('未确认连通（推理输出耗尽')
 }finally{f.close()}
})

it('lists, probes and saves a proven pi-ai route without a declared output limit; all three roles retain the exact gateway model id',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',{context:{contextWindow:4096},inputModalities:['text']}) // explicit output below the admission ceiling
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({model:'group/mxflash',proven:true,budget:true})
  f.capabilities.set('magpie/group/mxflash',{context:{contextWindow:4096},defaultMaxTokens:undefined,inputModalities:['text']})
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({model:'group/mxflash',proven:true,budget:true})
  const q={...base,router:magpie,worker:magpie,eval:magpie}
  expect(await f.svc.probe(q)).toEqual({checked:[
   {roles:['router'],state:'answered',...metrics},
   {roles:['worker','eval'],state:'answered',...metrics},
  ]})
  expect(f.attempts).toEqual(['group/mxflash','group/mxflash'])
  expect(await f.svc.save(q)).toMatchObject({revision:2,draft:{router:{...magpie,reasoningEffort:'off'},worker:magpie,eval:magpie}})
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
  const model=(await f.svc.get({})).models.find(x=>x.provider==='magpie')
  expect(model).toMatchObject({proven:true,budget:false,canUseForConversation:false,blockedReason:expect.any(String)})
  if('inputModalities' in metadata)expect(model?.blockedReason).toBe('不支持文本输入')
  else if('defaultMaxTokens' in metadata)expect(model?.blockedReason).toContain('输出上限')
  else expect(model?.blockedReason).toContain('上下文窗口')
  await expect(f.svc.save({...base,eval:magpie})).rejects.toThrow('model_policy_unproven_capabilities')
  await expect(f.svc.save(single(magpie))).rejects.toThrow('model_policy_unproven_capabilities')
  expect(await f.svc.probe(single(magpie))).toEqual({checked:[{roles:['worker'],state:'not_confirmed',notSent:'capabilities'}]})
  expect(f.db.readTx(policyState).revision).toBe(1)
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})

it('allows unknown sizing for conversation, Eval, and connectivity probing while keeping unproven routes blocked',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('official/default',{defaultMaxTokens:undefined})
  const native=single({provider:'official',model:'default'}),foreign=single({provider:'foreign',model:'listed-but-unproven'})
  const {models}=await f.svc.get({})
  expect(models.find(x=>x.provider==='official'&&x.model==='default')).toMatchObject({proven:true,budget:false,canUseForConversation:true})
  expect(models.find(x=>x.provider==='foreign')).toMatchObject({proven:false,budget:false})
  expect(await f.svc.probe({...native,eval:native.worker})).toEqual({checked:[{roles:['worker','eval'],state:'answered',...metrics}]})
  expect(await f.svc.probe({...foreign,eval:foreign.worker})).toEqual({checked:[{roles:['worker','eval'],state:'not_confirmed',notSent:'route'}]})
  expect(f.attempts).toEqual(['default'])
  expect(await f.svc.save({...native,eval:native.worker})).toMatchObject({revision:2,draft:{worker:native.worker,eval:native.worker}})
  expect(await f.svc.save({...foreign,eval:foreign.worker,expectedRevision:2})).toMatchObject({revision:3,draft:{worker:foreign.worker,eval:foreign.worker}})
 }finally{f.close()}
})

it('admits absent context window for conversation, Eval, and connectivity probing',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',{context:undefined})
  expect((await f.svc.get({})).models.find(x=>x.provider==='magpie')).toMatchObject({proven:true,budget:false,canUseForConversation:true})
  const q={...single(magpie),eval:magpie}
  expect(await f.svc.probe(q)).toEqual({checked:[{roles:['worker','eval'],state:'answered',...metrics}]})
  expect(await f.svc.save(q)).toMatchObject({revision:2,draft:{worker:magpie,eval:magpie}})
  expect(f.attempts).toEqual(['group/mxflash'])
 }finally{f.close()}
})

it('labels a split UI probe as local only without probing or altering the daemon model policy',async()=>{
 const f=fixture()
 try{
  expect((await f.svc.get({})).localProbeOnly).toBeUndefined()
  Object.defineProperty(f.db,'controlPlane',{value:{role:'ui'}})
  const local=await f.svc.get({})
  expect(local.localProbeOnly).toBe(true)
  expect(local.models.find(m=>m.provider==='foreign')).toMatchObject({proven:false,canUseForConversation:true})
  expect(f.attempts).toEqual([])
  expect(f.db.readTx(policyState).revision).toBe(1)
 }finally{f.close()}
})

it('previews only active roles and deduplicates exact provider/model/effort without disabling valid co-selected targets',async()=>{
 const f=fixture()
 try{
  Object.defineProperty(f.db,'controlPlane',{value:{role:'ui'}})
  const {models}=await f.svc.get({})
  const unproven={provider:'foreign',model:'listed-but-unproven'}
  expect(probePreview({...base,worker:null},models)).toEqual({total:0,eligible:0})
  expect(probePreview({...base,router:null},models)).toEqual({total:0,eligible:0})
  expect(probePreview({...base,mode:'single_model',worker:unproven,eval:unproven},models)).toEqual({total:1,eligible:0})
  expect(probePreview({...base,router:magpie,worker:magpie,eval:magpie},models)).toEqual({total:1,eligible:1})
  const draft={...base,router:magpie,worker:{...magpie,reasoningEffort:'high'},eval:unproven}
  expect(probePreview(draft,models)).toEqual({total:3,eligible:2})
  expect(f.attempts).toHaveLength(0)
  const result=await f.svc.probe(draft)
  expect(result.checked.map(probeOutcome)).toEqual([answered,answered,'模型提供方未就绪，未发送测试请求'])
  expect(f.attempts).toEqual(['group/mxflash','group/mxflash'])
  expect(f.db.readTx(policyState).revision).toBe(1)
 }finally{f.close()}
})

it('does not claim a failed attempt was never sent or automatically retry it',async()=>{
 const f=fixture(true)
 try{
  const q={...single(magpie),eval:magpie}
  const result=await f.svc.probe(q)
  expect(result.checked).toEqual([{roles:['worker','eval'],state:'not_confirmed'}])
  expect(result.checked.map(probeOutcome)).toEqual(['未能收到测试回复，连接异常或可能已产生费用'])
  expect(f.attempts).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain('fixture-private-detail')
 }finally{f.close()}
})

it('distinguishes an unavailable effort or changed client route at preflight from a lost reply',async()=>{
 const f=fixture()
 try{
  const {models}=await f.svc.get({})
  const q={...base,mode:'single_model' as const,worker:{...magpie,reasoningEffort:'missing'},eval:null}
  expect(probePreview(q,models)).toEqual({total:1,eligible:0})
  expect((await f.svc.probe(q)).checked.map(probeOutcome)).toEqual(['在当前模型目录中找不到该模型或推理强度选项，未发送测试请求'])
  f.hook(()=>{f.kinds.delete('magpie')})
  expect((await f.svc.probe(single(magpie))).checked.map(probeOutcome)).toEqual(['模型提供方未就绪，未发送测试请求'])
  expect(f.attempts).toEqual([])
 }finally{f.close()}
})

it('lists saved policy revisions and rolls back to a prior revision with CAS and note',async()=>{
 const f=fixture()
 try{
  const initial=await f.svc.get({})
  expect(initial.history?.length).toBeGreaterThanOrEqual(1)
  const v2=await f.svc.save({...single(magpie),expectedRevision:initial.revision})
  expect(v2.revision).toBe(initial.revision+1)
  const v3=await f.svc.save({mode:'staged_routing',router:magpie,worker:magpie,eval:null,expectedRevision:v2.revision})
  expect(v3.revision).toBe(v2.revision+1)
  expect(v3.draft.mode).toBe('staged_routing')
  await expect(f.svc.rollback({targetRevision:v2.revision,expectedRevision:v2.revision})).rejects.toThrow('model_policy_revision_conflict')
  const rolled=await f.svc.rollback({targetRevision:v2.revision,expectedRevision:v3.revision})
  expect(rolled.revision).toBe(v3.revision+1)
  expect(rolled.draft.mode).toBe('single_model')
  expect(rolled.draft.worker).toEqual(magpie)
  expect(rolled.history[0]).toMatchObject({revision:v3.revision+1,note:`回滚至版本 v${v2.revision}`})
 }finally{f.close()}
})

it.each([['low'],['minimal']])('admits fallback router %s',async effort=>{
 const f=fixture()
 try{
  const efforts=(effort==='low'?['low']:['low','minimal']).map(id=>({id,name:id}))
  f.capabilities.set('magpie/group/mxflash',{reasoning:{efforts}})
  const {models}=await f.svc.get({})
  const m=models.find(x=>x.provider==='magpie')!
  expect(m.canUseForRouter).toBe(true)
  expect(selectedRoute('router',m).reasoningEffort).toBe(effort)
 }finally{f.close()}
})
it('rejects high-only routers and prefers off on hybrid models',async()=>{
 const f=fixture()
 try{
  f.capabilities.set('magpie/group/mxflash',{reasoning:{efforts:[{id:'high',name:'高'}],defaultEffort:'high'}})
  f.capabilities.set('official/router',{reasoning:undefined})
  const {models}=await f.svc.get({})
  const thinkingOnly=models.find(m=>m.provider==='magpie'&&m.model==='group/mxflash')!
  const nonReasoning=models.find(m=>m.provider==='official'&&m.model==='router')!
  const hybrid=models.find(m=>m.provider==='official'&&m.model==='group/worker')!

  expect(supportsRouterReasoningOff(thinkingOnly.efforts)).toBe(false)
  expect(supportsRouterReasoningOff(nonReasoning.efforts)).toBe(true)
  expect(supportsRouterReasoningOff(hybrid.efforts)).toBe(true)
  expect(thinkingOnly).toMatchObject({canUseForConversation:true,canUseForRouter:false,routerBlockedReason:'缺少 off、minimal 或 low 档位，不能用于路由模型'})
  expect(nonReasoning.canUseForRouter).toBe(true)
  expect(nonReasoning.routerBlockedReason).toBeUndefined()
  expect(hybrid.canUseForRouter).toBe(true)

  // Option 1: default to 'off' for router when supported, while keeping worker/eval at provider default.
  expect(selectedRoute('router',hybrid)).toEqual({provider:'official',model:'group/worker',reasoningEffort:'off'})
  expect(selectedRoute('router',nonReasoning)).toEqual({provider:'official',model:'router'})
  expect(selectedRoute('worker',hybrid)).toEqual({provider:'official',model:'group/worker'})

  // Reject thinking-only model for router, while forcing router effort to off/minimal/low on hybrid model.
  await expect(f.svc.save({...base,router:magpie,worker:magpie,eval:magpie})).rejects.toThrow('model_policy_router_reasoning_unsupported')
  const hybridDraft={...base,router:{provider:'official',model:'group/worker',reasoningEffort:'high'},worker:magpie,eval:magpie}
  expect(await f.svc.save(hybridDraft)).toMatchObject({revision:2,draft:{router:{model:'group/worker',reasoningEffort:'off'},worker:magpie,eval:magpie}})

  // Probe splits out blocked router role while still probing eligible worker/eval roles.
  const mixedProbe={...base,expectedRevision:2,router:magpie,worker:magpie,eval:null}
  expect(probePreview(mixedProbe,models)).toEqual({total:2,eligible:1})
  const checked=(await f.svc.probe(mixedProbe)).checked
  expect(checked).toEqual([
   {roles:['router'],state:'not_confirmed',notSent:'capabilities',detail:'路由模型声明推理档位时须支持 off、minimal 或 low'},
   {roles:['worker'],state:'answered',...metrics},
  ])
  expect(checked.map(probeOutcome)).toEqual(['路由模型声明推理档位时须支持 off、minimal 或 low，未发送测试请求',answered])
 }finally{f.close()}
})
