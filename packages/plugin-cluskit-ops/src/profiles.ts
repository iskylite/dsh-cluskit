import type {SQLOutputValue} from 'node:sqlite'
import {createHash,randomUUID} from 'node:crypto'
import type {OpsStore} from '@clusclaw/plugin-ops-store'
import {expandBenchmarkPlan,type BenchmarkPlanItem} from './preflight.ts'

export type ProfileStore=Pick<OpsStore,'readTx'|'writeTx'>
export type ProfileTx=Parameters<Parameters<ProfileStore['readTx']>[0]>[0]
export interface MetricRule {unit:string;min?:number;max?:number}
export interface ProfileStep extends BenchmarkPlanItem {
 scopeKind:'node'|'group'; nodeCount:number; deviceCount:number; concurrency:number
 args:Record<string,unknown>; metrics:Record<string,MetricRule>; weight:number
 acceptanceEvidenceTtlMs:number; sampleScale?:number; actualConfig?:Record<string,string|number|boolean>
}
export interface ProfileSpec {steps:ProfileStep[]}
export type VerifyEvidence=(benchmark:string,parserVersion:string,deviceCount:number)=>boolean
export interface SaveProfileDraft {draftId?:string;profileId:string;baseVersion?:number;name?:string;spec?:ProfileSpec;expectedRevision?:number;requestKey:string}
export interface PublishProfile {draftId:string;expectedRevision:number;requestKey:string}
export interface SetDefaultProfile {profileId:string;version:number;expectedEpoch:number;requestKey:string}
export const die=(s:string):never=>{throw Error(s)}
export const record=(x:unknown):x is Record<string,unknown>=>Boolean(x)&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x))
export const keys=(x:unknown,allowed:readonly string[])=>record(x)&&Object.keys(x).every(k=>allowed.includes(k))
export const identifier=(x:unknown):x is string=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_:.@+/-]{0,249}$/u.test(x)
export const bounded=(x:unknown,min:number,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max
export const token=(x:unknown):x is number=>bounded(x,1,Number.MAX_SAFE_INTEGER)
function canonical(x:unknown):unknown{
 if(x===null||typeof x==='boolean'||typeof x==='string'||typeof x==='number'&&Number.isFinite(x))return x
 if(Array.isArray(x))return x.map(canonical)
 if(!record(x))return die('invalid_benchmark_payload')
 return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]))
}
export function benchmarkDigest(x:unknown){return createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex')}
export function nonempty(x:unknown,max=4000):x is string{return typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\x00-\x1f\x7f]/u.test(x)}
export function metricRules(x:unknown):Record<string,MetricRule>{
 if(!record(x)||!Object.keys(x).length||Object.keys(x).length>64)return die('invalid_benchmark_metrics')
 return Object.fromEntries(Object.entries(x).map(([k,v])=>{
  if(!identifier(k)||!keys(v,['unit','min','max'])||!record(v)||(!nonempty(v.unit,64)||v.unit.trim()!==v.unit)||
     v.min!==undefined&&(typeof v.min!=='number'||!Number.isFinite(v.min))||v.max!==undefined&&(typeof v.max!=='number'||!Number.isFinite(v.max))||
     v.min!==undefined&&v.max!==undefined&&Number(v.min)>Number(v.max)||v.min===undefined&&v.max===undefined)return die('invalid_benchmark_metric_rule')
  return [k,{unit:v.unit,...(v.min===undefined?{}:{min:Number(v.min)}),...(v.max===undefined?{}:{max:Number(v.max)})}]
 }))
}
export function benchmarkArgs(x:unknown):Record<string,unknown>{
 if(!keys(x,['benchmark','device','mode','protocol','timeout','iterations','group_size','percent','trace','numa','alg','ibperf_hcas','ibperf_runtime'])||!record(x)||
  !identifier(x.benchmark)||String(x.benchmark).length>96||
  x.percent!==undefined&&!(typeof x.percent==='number'&&Number.isFinite(x.percent)&&x.percent>0&&x.percent<=100)||
  x.mode!==undefined&&!['single','mp','separate','osu'].includes(String(x.mode))||
  x.protocol!==undefined&&!['ssh','tree'].includes(String(x.protocol))||
  x.device!==undefined&&!['cpu','dcu'].includes(String(x.device))||
  x.timeout!==undefined&&!(token(x.timeout)||typeof x.timeout==='string'&&/^\d{1,8}(ms|s|m|h)$/u.test(x.timeout))||
  x.trace!==undefined&&typeof x.trace!=='boolean'||x.numa!==undefined&&!(typeof x.numa==='string'&&/^\d+(-\d+)?(,\d+(-\d+)?)*$/u.test(x.numa))||
  ['iterations','group_size','ibperf_runtime'].some(k=>x[k]!==undefined&&!token(x[k]))||
  x.alg!==undefined&&!identifier(x.alg)||x.ibperf_hcas!==undefined&&!(Array.isArray(x.ibperf_hcas)&&x.ibperf_hcas.length>0&&x.ibperf_hcas.length<=256&&x.ibperf_hcas.every(h=>identifier(h)&&!/[:,]/u.test(h))))return die('unsupported_benchmark_parameters')
 if((x.ibperf_hcas!==undefined||x.ibperf_runtime!==undefined)&&String(x.benchmark).toLowerCase()!=='ibperf')return die('unsupported_benchmark_parameters')
 return canonical(x) as Record<string,unknown>
}
export function profileSpec(value:unknown,parsers?:ReadonlySet<string>,canVerify?:VerifyEvidence):ProfileSpec{
 if(!keys(value,['steps'])||!record(value)||!Array.isArray(value.steps)||!value.steps.length||value.steps.length>256)return die('invalid_benchmark_profile')
 const steps=value.steps.map((s:ProfileStep)=>{
  if(!keys(s,['id','dependsOn','mandatory','verification','parserVersion','scopeKind','nodeCount','deviceCount','concurrency','args','metrics','weight','acceptanceEvidenceTtlMs','sampleScale','actualConfig'])||
   !['node','group'].includes(s.scopeKind)||!bounded(s.nodeCount,s.scopeKind==='group'?2:1,4096)||!bounded(s.deviceCount,0,65536)||
   !bounded(s.concurrency,1,s.nodeCount)||!bounded(s.acceptanceEvidenceTtlMs,1,365*86400000)||
   (s.sampleScale!==undefined&&!bounded(s.sampleScale,1,65536))||
   (s.actualConfig!==undefined&&(!record(s.actualConfig)||Object.keys(s.actualConfig).length>48||Object.entries(s.actualConfig).some(([k,v])=>!identifier(k)||
     !(typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)||nonempty(v,250)&&v===v.trim()))))||
   typeof s.weight!=='number'||!Number.isFinite(s.weight)||s.weight<=0||s.weight>1000)return die('invalid_benchmark_profile_step')
  const args=benchmarkArgs(s.args)
  if((s.scopeKind==='node'&&(args.mode==='mp'||args.mode==='osu'))||
   s.scopeKind==='group'&&args.mode!=='mp'&&args.mode!=='osu')return die('benchmark_group_mode_mismatch')
  if(s.verification==='auto_verifiable'&&canVerify&&!canVerify(String(args.benchmark).toLowerCase(),s.parserVersion,s.deviceCount))return die('parser_unavailable')
  return {...s,args,metrics:metricRules(s.metrics)}
 })
 return {steps:expandBenchmarkPlan(steps,parsers)}
}
export function allowed(d:ProfileTx){
 const rt=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(!rt||rt.recovery_quarantine!==0)return die('recovery_quarantine')
 return Number(rt.recovery_generation)
}
export function command<T>(d:ProfileTx,key:string,kind:string,input:unknown,now:number,apply:()=>T):T{
 if(!identifier(key))return die('invalid_request_key')
 allowed(d)
 const sig=benchmarkDigest(input),prior=d.prepare('SELECT * FROM benchmark_commands WHERE request_key=?').get(key)
 if(prior){if(prior.command_kind!==kind||prior.request_digest!==sig)return die('request_key_conflict');return JSON.parse(String(prior.result_json)) as T}
 const output=apply()
 d.prepare('INSERT INTO benchmark_commands VALUES(?,?,?,?,?)').run(key,kind,sig,JSON.stringify(output),now)
 return output
}
export function defaultProfile(d:ProfileTx){
 const r=d.prepare('SELECT * FROM benchmark_profile_default WHERE singleton=1').get()
 if(!r)return die('benchmark_default_missing')
 return {profileId:r.profile_id===null?null:String(r.profile_id),version:r.version===null?null:Number(r.version),epoch:Number(r.epoch)}
}
export function loadProfile(d:ProfileTx,profileId:string,version:number,parsers?:ReadonlySet<string>,canVerify?:VerifyEvidence){
 const r=d.prepare('SELECT * FROM benchmark_profiles WHERE profile_id=? AND version=?').get(profileId,version)
 if(!r)return die('benchmark_profile_not_found')
 return {profileId,version,name:String(r.name),spec:profileSpec(JSON.parse(String(r.spec_json)),parsers,canVerify),publishedAt:Number(r.published_at)}
}
export class BenchmarkProfiles {
 constructor(readonly store:ProfileStore,readonly parsers?:ReadonlySet<string>,readonly now=Date.now,readonly canVerify?:VerifyEvidence){}
 listProfiles():{default:ReturnType<typeof defaultProfile>;versions:Record<string,SQLOutputValue>[];drafts:Record<string,SQLOutputValue>[]} {
  return this.store.readTx(d=>({default:defaultProfile(d),versions:d.prepare('SELECT profile_id,version,name,published_at FROM benchmark_profiles ORDER BY profile_id,version DESC').all(),drafts:d.prepare('SELECT draft_id,base_profile_id,base_version,name,revision,updated_at FROM benchmark_profile_drafts ORDER BY updated_at DESC').all()}))
 }
 profileDetail(q:{profileId:string;version:number}|{draftId:string}){
  return this.store.readTx(d=>{
   if('draftId' in q){
    if(!keys(q,['draftId'])||!identifier(q.draftId))return die('invalid_benchmark_draft')
    const b=d.prepare('SELECT * FROM benchmark_profile_drafts WHERE draft_id=?').get(q.draftId)
    if(!b)return die('benchmark_draft_not_found')
    return {kind:'draft' as const,draftId:q.draftId,profileId:b.base_profile_id,baseVersion:b.base_version,name:String(b.name),
     revision:Number(b.revision),spec:profileSpec(JSON.parse(String(b.spec_json)),this.parsers,this.canVerify)}
   }
   if(!keys(q,['profileId','version'])||!identifier(q.profileId)||!token(q.version))return die('invalid_benchmark_profile')
   return {kind:'published' as const,...loadProfile(d,q.profileId,q.version,this.parsers,this.canVerify)}
  })
 }
 manageProfileDraft(q:SaveProfileDraft){
  if(!keys(q,['draftId','profileId','baseVersion','name','spec','expectedRevision','requestKey'])||!identifier(q.profileId)||(q.name!==undefined&&!nonempty(q.name,200))||
    q.draftId!==undefined&&!identifier(q.draftId)||q.baseVersion!==undefined&&!token(q.baseVersion)||
    q.expectedRevision!==undefined&&!token(q.expectedRevision))return die('invalid_benchmark_draft')
  const spec=q.spec===undefined?undefined:profileSpec(q.spec,this.parsers,this.canVerify),now=this.now()
  return this.store.writeTx(d=>command(d,q.requestKey,'profile_draft',q,now,()=>{
   if(q.draftId){
    const old=d.prepare('SELECT * FROM benchmark_profile_drafts WHERE draft_id=?').get(q.draftId)
    if(!old||old.revision!==q.expectedRevision||old.base_profile_id!==q.profileId||old.base_version!==(q.baseVersion??null))return die('stale_benchmark_draft')
    const name=q.name??String(old.name)
    const merged=spec??profileSpec(JSON.parse(String(old.spec_json)),this.parsers,this.canVerify)
    if(name===old.name&&benchmarkDigest(merged)===benchmarkDigest(JSON.parse(String(old.spec_json))))return {draftId:q.draftId,revision:Number(old.revision)}
    const revision=Number(old.revision)+1
    d.prepare('UPDATE benchmark_profile_drafts SET name=?,spec_json=?,revision=?,updated_at=? WHERE draft_id=?').run(name,JSON.stringify(merged),revision,now,q.draftId)
    return {draftId:q.draftId,revision}
   }
   if(q.expectedRevision!==undefined)return die('invalid_benchmark_draft')
   const base=q.baseVersion===undefined?null:loadProfile(d,q.profileId,q.baseVersion,this.parsers,this.canVerify)
   if(!base&&d.prepare('SELECT 1 FROM benchmark_profiles WHERE profile_id=?').get(q.profileId))return die('benchmark_profile_base_required')
   const name=q.name??base?.name, initial=spec??base?.spec
   if(!name||!initial)return die('profile_name_and_spec_required')
   const draftId=randomUUID()
   d.prepare('INSERT INTO benchmark_profile_drafts(draft_id,base_profile_id,base_version,name,spec_json,updated_at) VALUES(?,?,?,?,?,?)').run(draftId,q.profileId,q.baseVersion??null,name,JSON.stringify(initial),now)
   return {draftId,revision:1}
  }))
 }
 publishProfile(q:PublishProfile){
  if(!keys(q,['draftId','expectedRevision','requestKey'])||!identifier(q.draftId)||!token(q.expectedRevision))return die('invalid_benchmark_draft')
  const now=this.now()
  return this.store.writeTx(d=>command(d,q.requestKey,'profile_publish',q,now,()=>{
   const draft=d.prepare('SELECT * FROM benchmark_profile_drafts WHERE draft_id=?').get(q.draftId)
   if(!draft||draft.revision!==q.expectedRevision||typeof draft.base_profile_id!=='string')return die('stale_benchmark_draft')
   const profileId=draft.base_profile_id
   const latest=Number(d.prepare('SELECT MAX(version) AS version FROM benchmark_profiles WHERE profile_id=?').get(profileId)?.version??0)
   if(latest!==Number(draft.base_version??0))return die('stale_benchmark_profile_base')
   const spec=profileSpec(JSON.parse(String(draft.spec_json)),this.parsers,this.canVerify),version=latest+1
   d.prepare('INSERT INTO benchmark_profiles(profile_id,version,name,spec_json,parser_version,published_at) VALUES(?,?,?,?,?,?)')
    .run(profileId,version,draft.name!,JSON.stringify(spec),JSON.stringify([...new Set(spec.steps.map(s=>s.parserVersion))].sort()),now)
   d.prepare('DELETE FROM benchmark_profile_drafts WHERE draft_id=?').run(q.draftId)
   return {profileId,version}
  }))
 }
 setDefault(q:SetDefaultProfile){
  if(!keys(q,['profileId','version','expectedEpoch','requestKey'])||!identifier(q.profileId)||!token(q.version)||!token(q.expectedEpoch))return die('invalid_benchmark_default')
  const now=this.now()
  return this.store.writeTx(d=>command(d,q.requestKey,'profile_default',q,now,()=>{
   const old=defaultProfile(d)
   if(old.epoch!==q.expectedEpoch)return die('stale_benchmark_default')
   loadProfile(d,q.profileId,q.version,this.parsers,this.canVerify)
   if(old.profileId===q.profileId&&old.version===q.version)return old
   d.prepare('UPDATE benchmark_profile_default SET profile_id=?,version=?,epoch=epoch+1 WHERE singleton=1').run(q.profileId,q.version)
   return defaultProfile(d)
  }))
 }
}
