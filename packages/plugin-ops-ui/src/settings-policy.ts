import type {Context} from '@deepseek-ai/cordis'
import type {ModelSelection} from '@deepseek-ai/dsh-agent'
import {ReasoningEffortId,type LlmResolvedModelInfo} from '@deepseek-ai/dsh-llm'
import {resolvePolicyOutputReserve} from '@cluskit/plugin-rsi-eval'
import {fields,revision} from './contract.ts'
import {assertNotQuarantined,decodeRoute,encodeRoute,getPolicyRevisionIn,listPolicyHistoryIn,modes,policyState,stageDetailedPolicy,type PolicyMode,type WatchdogAction} from './policy.ts'

export type Role='router'|'worker'|'eval'|'watchdog'|'errorAnalyst'
export const roles=['router','worker','eval','watchdog','errorAnalyst'] as const
export interface SettingsRoute {provider:string;model:string;reasoningEffort?:string}
export interface PolicyDraft {
 mode:PolicyMode
 router:SettingsRoute|null
 worker:SettingsRoute|null
 eval:SettingsRoute|null
 watchdogEnabled?:boolean
 watchdog?:SettingsRoute|null
 watchdogSilentSec?:number
 watchdogAction?:WatchdogAction
 errorAnalystEnabled?:boolean
 errorAnalyst?:SettingsRoute|null
}
export interface PolicyRevisionEntry {revision:number;draft:PolicyDraft;note:string;createdAt:number}
export interface ModelChoice {
 provider:string;providerName:string;model:string;modelName:string;proven:boolean;budget:boolean;canUseForConversation:boolean;canUseForRouter:boolean;blockedReason?:string;routerBlockedReason?:string;routeReason?:string;nativeToolUpdates:boolean;
 efforts:readonly {id:string;name:string}[];defaultEffort?:string
}
export function supportsRouterReasoningOff(efforts:readonly {id:string}[]):boolean{
 return efforts.length===0||efforts.some(e=>e.id==='off')
}
export interface PolicySettingsSnapshot {
 /** The UI process probes its own route, not the separate daemon's route. */
 localProbeOnly?:true
 revision:number;active:PolicyDraft;draft:PolicyDraft;history:PolicyRevisionEntry[];models:ModelChoice[];unavailable:number;quarantined:boolean;
}
function routerAllowed(efforts:readonly {id:string}[]){
 return supportsRouterReasoningOff(efforts)||efforts.some(e=>e.id==='minimal'||e.id==='low')
}
export function normalizeRouterEffort(efforts:readonly {id:string}[]){
 const id=(['off','minimal','low'] as const).find(x=>efforts.some(e=>e.id===x))
 return id?ReasoningEffortId(id):undefined
}
function withRouterEffort(selected:ModelSelection,normalizedEffort:ReturnType<typeof normalizeRouterEffort>):ModelSelection{
 return {provider:selected.provider,model:selected.model,...(normalizedEffort===undefined?{}:{reasoningEffort:normalizedEffort})}
}
export interface PolicyProbeResult {checked:{roles:Role[];state:'answered'|'not_confirmed';notSent?:'route'|'capabilities'|'catalog';detail?:string;reasoning?:'observed'|'not_observed';finishReason?:string;elapsedMs?:number;outputTokens?:number;reasoningTokens?:number}[]}
const token=(s:unknown,max:number)=>typeof s==='string'&&s.length>0&&s.length<=max&&!/[\x00-\x20\x7f]/u.test(s)
const display=(s:string)=>s.replace(/[\x00-\x1f\x7f]/gu,'').slice(0,150)
function route(raw:unknown):ModelSelection|null{
 if(raw===null)return null
 const q=fields(raw,'provider','model','reasoningEffort')
 if(!token(q.provider,200)||!token(q.model,480)||String(q.provider).includes('/')||q.reasoningEffort!==undefined&&!token(q.reasoningEffort,100))throw Error('invalid_assistant_policy_route')
 return {provider:String(q.provider),model:String(q.model),...typeof q.reasoningEffort==='string'?{reasoningEffort:ReasoningEffortId(q.reasoningEffort)}:{}}
}
function draftOf(raw:ReturnType<typeof policyState>['active']):PolicyDraft{
 return {
  mode:raw.mode,
  router:decodeRoute(raw.router),
  worker:decodeRoute(raw.worker),
  eval:decodeRoute(raw.eval),
  watchdogEnabled:raw.watchdogEnabled??true,
  watchdog:decodeRoute(raw.watchdog??null),
  watchdogSilentSec:raw.watchdogSilentSec??90,
  watchdogAction:raw.watchdogAction??'alert_only',
  errorAnalystEnabled:raw.errorAnalystEnabled??true,
  errorAnalyst:decodeRoute(raw.errorAnalyst??null),
 }
}
function request(input:unknown){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('invalid_assistant_policy')
 const obj=input as Record<string,unknown>
 const allowedKeys=new Set(['mode','router','worker','eval','expectedRevision','watchdogEnabled','watchdog','watchdogSilentSec','watchdogAction','errorAnalystEnabled','errorAnalyst'])
 for(const k of Object.keys(obj))if(!allowedKeys.has(k))throw Error('invalid_assistant_policy')
 for(const req of ['mode','router','worker','eval','expectedRevision'])if(!(req in obj))throw Error('invalid_assistant_policy')
 const mode=obj.mode as PolicyMode
 if(!modes.includes(mode))throw Error('invalid_assistant_policy')
 const r={
  mode,
  router:route(obj.router),
  worker:route(obj.worker),
  eval:route(obj.eval),
  watchdogEnabled:obj.watchdogEnabled===undefined?true:Boolean(obj.watchdogEnabled),
  watchdog:obj.watchdog===undefined?null:route(obj.watchdog),
  watchdogSilentSec:obj.watchdogSilentSec===undefined?90:Number(obj.watchdogSilentSec),
  watchdogAction:obj.watchdogAction===undefined?'alert_only':obj.watchdogAction,
  errorAnalystEnabled:obj.errorAnalystEnabled===undefined?true:Boolean(obj.errorAnalystEnabled),
  errorAnalyst:obj.errorAnalyst===undefined?null:route(obj.errorAnalyst),
 }
 if(!Number.isSafeInteger(r.watchdogSilentSec)||r.watchdogSilentSec<15||r.watchdogSilentSec>3600)throw Error('invalid_assistant_policy')
 if(r.watchdogAction!=='alert_only'&&r.watchdogAction!=='alert_and_abort')throw Error('invalid_assistant_policy')
 if((mode==='staged_routing'&&(!r.router||!r.worker))||(mode==='single_model'&&!r.worker))throw Error('invalid_assistant_policy')
 return {...r,watchdogAction:r.watchdogAction as WatchdogAction,expectedRevision:revision(obj.expectedRevision,0)}
}
const bounded=(signal?:AbortSignal)=>AbortSignal.any([AbortSignal.timeout(12_000),...signal?[signal]:[]])
async function abortable<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
 signal.throwIfAborted()
 let off=()=>{}
 try{return await Promise.race([work(),new Promise<never>((_,reject)=>{
  const abort=()=>reject(signal.reason)
  off=()=>signal.removeEventListener('abort',abort)
  if(signal.aborted)abort()
  else signal.addEventListener('abort',abort,{once:true})
 })])}finally{off()}
}
type RouteKind=Parameters<typeof resolvePolicyOutputReserve>[0]
function selectable(kind:RouteKind,info:LlmResolvedModelInfo):boolean{
 return resolvePolicyOutputReserve(kind,info.context?.contextWindow,info.defaultMaxTokens)!==null
  &&(info.inputModalities===undefined||Array.isArray(info.inputModalities)&&info.inputModalities.includes('text'))
}
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0
function probeFailureDetail(error:unknown):string|undefined{
 const msg=error instanceof Error?error.message:''
 if(!msg)return undefined
 if(/model_policy_probe_reasoning_truncated/u.test(msg))return '推理输出耗尽了测试请求的输出额度，未收到有效文本回复'
 if(/model_policy_probe_invalid_reply/u.test(msg))return '模型返回了工具调用而非纯文本回复'
 if(/model_policy_route_changed/u.test(msg))return '发送期间模型配置发生变化，请刷新后再试'
 if(/model_policy_probe_budget/u.test(msg))return '测试请求超出长度限制'
 if(/model_policy_probe_incomplete/u.test(msg))return '模型返回空内容或中途结束，未收到有效文本回复'
 if(/TimeoutError|AbortError|timed?\s*out|ETIMEDOUT/iu.test(msg))return '等待模型回复超时（18 秒内未完成）'
 if(/ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|fetch failed/iu.test(msg))return '无法连接到模型接口地址，请检查网络或提供方 URL'
 if(/\b(?:401|403)\b|unauthorized|invalid.?api.?key|authentication/iu.test(msg))return '接口鉴权失败（401/403），请检查 API 密钥是否正确'
 if(/\b404\b|not.?found/iu.test(msg))return '接口地址或模型 ID 不存在（404），请检查配置'
 if(/\b429\b|rate.?limit|quota/iu.test(msg))return '请求频率或配额超限（429），请稍后再试'
 if(/\b50[0234]\b/u.test(msg))return '模型服务端暂时返回 5xx 错误，请稍后再试'
 return undefined
}
function modelBlockReason(kind:RouteKind,info:LlmResolvedModelInfo){
 const window=info.context?.contextWindow,output=info.defaultMaxTokens
 if(info.inputModalities!==undefined&&(!Array.isArray(info.inputModalities)||!info.inputModalities.includes('text')))return '不支持文本输入'
 // Missing limits allow estimates. Reject explicitly invalid limits.
 if(window!==undefined&&!positive(window))return '上下文窗口配置无效'
 if(kind==='pi-ai'&&window!==undefined&&window<4096)return '上下文窗口不足 4096 Token'
 if(output!==undefined&&!positive(output))return '输出上限配置无效'
 if(output!==undefined&&window!==undefined&&output>=window*.9)return '输出上限须低于上下文窗口的 90%'
}
export function installPolicySettings(ctx:Context){
 const store=ctx.cluskitDb,llm=ctx.llm
 const routeKind=(provider:string):RouteKind=>ctx.get('rsiEval')?.manifest.policyRouteKind(provider)??null
 const routeDiagnostic=(provider:string):string|undefined=>ctx.get('rsiEval')?.manifest.policyRouteDiagnostic?.(provider)
 const assertSameKind=(provider:string,expected:RouteKind)=>{
  if(routeKind(provider)!==expected)throw Error('model_policy_unproven_route')
 }
 function state(){
  return store.readTx(tx=>{
   const p=policyState(tx),isolation=tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine
   const history=listPolicyHistoryIn(tx).map(h=>({revision:h.revision,draft:draftOf(h.profile),note:h.note,createdAt:h.createdAt}))
   return {...store.controlPlane?.role==='ui'?{localProbeOnly:true as const}:{},active:draftOf(p.active),draft:draftOf(p.effectiveNext),revision:p.revision,history,quarantined:isolation!==0}
  })
 }
 const fence=(expected:number)=>store.readTx(tx=>{
  assertNotQuarantined(tx)
  if(policyState(tx).revision!==expected)throw Error('model_policy_revision_conflict')
 })
 const verify=async(selected:ModelSelection,signal:AbortSignal,strict:boolean,forRouter=false,checkSelectedEffort=!forRouter)=>{
  const kind=routeKind(selected.provider)
  if(strict&&!kind)throw Error('model_policy_unproven_route')
  try{
   const listed=await abortable(signal,()=>llm.listModels(selected.provider))
   if(!listed.some(m=>m.id===selected.model))throw Error('model_policy_unavailable')
   const info=await abortable(signal,()=>llm.resolveModelInfo(selected.provider,selected.model,signal))
   assertSameKind(selected.provider,kind)
   if(modelBlockReason(kind,info))throw Error('model_policy_unproven_capabilities')
   const efforts=info.reasoning?.efforts??[]
   const routerSupported=routerAllowed(efforts)
   if(forRouter&&!routerSupported)throw Error('model_policy_router_reasoning_unsupported')
   const normalizedEffort=routerSupported?normalizeRouterEffort(efforts):undefined
   if(checkSelectedEffort&&selected.reasoningEffort!==undefined&&!efforts.some(e=>e.id===selected.reasoningEffort))throw Error('model_policy_effort_unavailable')
   return {kind,routerSupported,normalizedEffort}
  }catch(error){
   signal.throwIfAborted()
   if(error instanceof Error&&/^model_policy_[a-z_]+$/u.test(error.message))throw error
   throw Error('model_policy_unavailable')
  }
 }
 function distinct(q:Pick<ReturnType<typeof request>,'mode'|'router'|'worker'|'eval'|'watchdog'|'errorAnalyst'>){
  const byRef=new Map<string,{route:ModelSelection;roles:Role[]}>()
  for(const role of roles){
   const selected=q[role]
   if(!selected)continue
   const key=encodeRoute(selected),found=byRef.get(key)
   if(found)found.roles.push(role)
   else byRef.set(key,{route:selected,roles:[role]})
  }
  return [...byRef.values()]
 }
 return {
  async get(input:unknown,parent?:AbortSignal):Promise<PolicySettingsSnapshot>{
   fields(input)
   parent?.throwIfAborted()
   const current=state()
   if(current.quarantined)return {...current,models:[],unavailable:0}
   const signal=bounded(parent)
   // The native catalog itself is a view over listProviders/listModels/resolveModelInfo.
   // Read those same live services, but expose no provider failures' raw messages or credentials.
   const groups=await Promise.all(llm.listProviders().map(async p=>{
    try{
     const rows=(await abortable(signal,()=>llm.listModels(p.id))).slice(0,240)
     const choices:ModelChoice[]=[]
     // A single unusable model must not blank every other model of its provider.
     for(const row of rows){
      try{
       const m=await abortable(signal,()=>llm.resolveModelInfo(p.id,row.id,signal))
       const kind=routeKind(p.id),blockedReason=modelBlockReason(kind,m),routeReason=kind===null?routeDiagnostic(p.id):undefined
       const efforts=m.reasoning?.efforts.map(e=>({id:e.id,name:display(e.name)}))??[]
       const canUseForRouter=!blockedReason&&routerAllowed(efforts)
       const routerBlockedReason=blockedReason??(canUseForRouter?undefined:'缺少 off、minimal 或 low 档位，不能用于路由模型')
       choices.push({provider:p.id,providerName:display(p.name),model:m.id,modelName:display(m.name),proven:kind!==null,budget:selectable(kind,m),canUseForConversation:!blockedReason,canUseForRouter,...(blockedReason?{blockedReason}:{}),...(routerBlockedReason?{routerBlockedReason}:{}),...(routeReason?{routeReason}:{}),nativeToolUpdates:m.toolUpdate!==undefined,
        efforts,...(m.reasoning?.defaultEffort?{defaultEffort:m.reasoning.defaultEffort}:{})})
      }catch{if(signal.aborted)break}
     }
     return {choices,failed:rows.length>choices.length}
    }catch{return {choices:[],failed:true}}
   }))
   parent?.throwIfAborted()
   const latest=state()
   return {...latest,models:latest.quarantined?[]:groups.flatMap(g=>g.choices),unavailable:groups.filter(g=>g.failed).length}
  },
  async save(input:unknown,parent?:AbortSignal){
   const q=request(input),signal=bounded(parent)
   fence(q.expectedRevision)
   const selected=distinct({...q,router:q.mode==='single_model'?null:q.router})
   const verified=await Promise.all(selected.map(async({route,roles})=>{
    const hasRouter=roles.includes('router'),hasOther=roles.some(r=>r!=='router')
    const res=await verify(route,signal,false,hasRouter,hasOther)
    return {provider:route.provider,kind:res.kind,hasRouter,normalizedEffort:res.normalizedEffort}
   }))
   const routerVerified=verified.find(v=>v.hasRouter)
   const normalizedRouter=q.mode==='staged_routing'&&q.router&&routerVerified?withRouterEffort(q.router,routerVerified.normalizedEffort):q.router
   signal.throwIfAborted()
   // Do not hold the write lock while a provider discovers live route metadata.
   return store.writeTx(tx=>{
    for(const {provider,kind} of verified)assertSameKind(provider,kind)
    const previous=policyState(tx).effectiveNext
    // A mode switch does not wipe dormant bindings; disabled inputs cannot
    // supply a previously unknown route, even in a hand-made RPC request.
    const next={
     mode:q.mode,router:q.mode==='single_model'?previous.router:normalizedRouter&&encodeRoute(normalizedRouter),
     worker:q.worker&&encodeRoute(q.worker),eval:q.eval&&encodeRoute(q.eval),
     watchdogEnabled:q.watchdogEnabled,
     watchdog:q.watchdog?encodeRoute(q.watchdog):null,
     watchdogSilentSec:q.watchdogSilentSec,
     watchdogAction:q.watchdogAction,
     errorAnalystEnabled:q.errorAnalystEnabled,
     errorAnalyst:q.errorAnalyst?encodeRoute(q.errorAnalyst):null,
    }
    const saved=stageDetailedPolicy(tx,next,q.expectedRevision,Date.now())
    const history=listPolicyHistoryIn(tx).map(h=>({revision:h.revision,draft:draftOf(h.profile),note:h.note,createdAt:h.createdAt}))
    return {revision:saved.revision,active:draftOf(saved.active),draft:draftOf(saved.effectiveNext),history,quarantined:false}
   })
  },
  async rollback(input:unknown,parent?:AbortSignal){
   const q=fields(input,'targetRevision','expectedRevision')
   const targetRev=revision(q.targetRevision,1),expectedRev=revision(q.expectedRevision,0)
   const signal=bounded(parent)
   const row=store.readTx(tx=>{
    assertNotQuarantined(tx)
    if(policyState(tx).revision!==expectedRev)throw Error('model_policy_revision_conflict')
    const found=getPolicyRevisionIn(tx,targetRev)
    if(!found)throw Error('model_policy_revision_not_found')
    return found
   })
   const target={
    mode:row.profile.mode,
    router:decodeRoute(row.profile.router),
    worker:decodeRoute(row.profile.worker),
    eval:decodeRoute(row.profile.eval),
    watchdog:decodeRoute(row.profile.watchdog??null),
    errorAnalyst:decodeRoute(row.profile.errorAnalyst??null),
   }
   const selected=distinct({...target,router:target.mode==='single_model'?null:target.router})
   const verified=await Promise.all(selected.map(async({route,roles})=>{
    const hasRouter=roles.includes('router'),hasOther=roles.some(r=>r!=='router')
    const res=await verify(route,signal,false,hasRouter,hasOther)
    return {provider:route.provider,kind:res.kind,hasRouter,normalizedEffort:res.normalizedEffort}
   }))
   const routerVerified=verified.find(v=>v.hasRouter)
   const normalizedRouter=target.mode==='staged_routing'&&target.router&&routerVerified?withRouterEffort(target.router,routerVerified.normalizedEffort):target.router
   signal.throwIfAborted()
   return store.writeTx(tx=>{
    for(const {provider,kind} of verified)assertSameKind(provider,kind)
    const nextProfile=target.mode==='staged_routing'?{...row.profile,router:normalizedRouter?encodeRoute(normalizedRouter):null}:row.profile
    const saved=stageDetailedPolicy(tx,nextProfile,expectedRev,Date.now(),`回滚至版本 v${targetRev}`)
    const history=listPolicyHistoryIn(tx).map(h=>({revision:h.revision,draft:draftOf(h.profile),note:h.note,createdAt:h.createdAt}))
    return {revision:saved.revision,active:draftOf(saved.active),draft:draftOf(saved.effectiveNext),history,quarantined:false}
   })
  },
  async probe(input:unknown,parent?:AbortSignal):Promise<PolicyProbeResult>{
   const q=request(input)
   fence(q.expectedRevision)
   const selected=distinct({...q,router:q.mode==='single_model'?null:q.router})
   if(!selected.length)throw Error('model_policy_probe_disabled')
   const check=()=>{parent?.throwIfAborted();fence(q.expectedRevision)}
   const checked:PolicyProbeResult['checked']=[]
   for(const row of selected){
    check()
    const hasRouter=row.roles.includes('router'),hasOther=row.roles.some(r=>r!=='router')
    let kind:RouteKind,routerSupported=true,normalizedEffort:ReturnType<typeof normalizeRouterEffort>
    try{({kind,routerSupported,normalizedEffort}=await verify(row.route,bounded(parent),true,false,hasOther))}
    catch(error){
     check()
     // Only a preflight rejection proves the fixed probe could not have left.
     // Never infer non-delivery from an error after entering the send path.
     const code=error instanceof Error?error.message:''
     const detail=code==='model_policy_unproven_route'?routeDiagnostic(row.route.provider):undefined
     checked.push({roles:row.roles,state:'not_confirmed',notSent:code==='model_policy_unproven_route'?'route':
      code==='model_policy_unproven_capabilities'?'capabilities':'catalog',...(detail?{detail}:{})})
     continue
    }
    const probeRoles=hasRouter&&!routerSupported?row.roles.filter(r=>r!=='router'):row.roles
    if(hasRouter&&!routerSupported){
     checked.push({roles:['router'],state:'not_confirmed',notSent:'capabilities',detail:'路由模型声明推理档位时须支持 off、minimal 或 low'})
     if(!probeRoles.length)continue
    }
    const routerRoute=hasRouter&&routerSupported?withRouterEffort(row.route,normalizedEffort):row.route
    const groups=hasRouter&&routerSupported&&probeRoles.length>1&&encodeRoute(routerRoute)!==encodeRoute(row.route)
     ?[{roles:['router' as Role],route:routerRoute},{roles:probeRoles.filter(r=>r!=='router'),route:row.route}]
     :[{roles:probeRoles,route:hasRouter&&routerSupported?routerRoute:row.route}]
    for(const grp of groups){
     try{
      const guard=()=>{check();assertSameKind(grp.route.provider,kind)}
      guard()
      const {reasoning,finishReason,elapsedMs,outputTokens,reasoningTokens}=await ctx.rsiEval.manifest.probePolicyRoute(grp.route,guard,parent)
      const warn=grp.roles.includes('router')&&(!grp.route.reasoningEffort||grp.route.reasoningEffort==='off')&&reasoning==='observed'
      checked.push({roles:grp.roles,state:'answered',reasoning,finishReason,elapsedMs,
       ...(outputTokens===undefined?{}:{outputTokens}),...(reasoningTokens===undefined?{}:{reasoningTokens}),
       ...(warn?{detail:'上游仍输出推理，路由延迟可能偏高'}:{})})
     }catch(error){
      check()
      const code=error instanceof Error?error.message:''
      if(code==='ops_physical_wire_unavailable'||code==='model_policy_route_changed'){
       const detail=code==='ops_physical_wire_unavailable'?routeDiagnostic(grp.route.provider):'测试发送前模型配置发生变化'
       checked.push({roles:grp.roles,state:'not_confirmed',notSent:'route',...(detail?{detail}:{})})
      }else{
       const detail=probeFailureDetail(error)
       checked.push({roles:grp.roles,state:'not_confirmed',...(detail?{detail}:{})})
      }
     }
    }
   }
   return {checked}
  },
 }
}
