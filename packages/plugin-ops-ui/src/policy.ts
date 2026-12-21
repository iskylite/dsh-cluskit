import {currentAssistantIn,assertAssistantDisplayIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {ReasoningEffortId} from '@deepseek-ai/dsh-llm'
import type {ModelSelection} from '@deepseek-ai/dsh-agent'
import type {Context} from '@deepseek-ai/cordis'
export const modes=['staged_routing','single_model'] as const
export type PolicyMode=(typeof modes)[number]
export type WatchdogAction='alert_only'|'alert_and_abort'
export interface PolicyView {
 mode:PolicyMode
 router:string|null
 worker:string|null
 eval:string|null
 watchdogEnabled?:boolean
 watchdog?:string|null
 watchdogSilentSec?:number
 watchdogAction?:WatchdogAction
 errorAnalystEnabled?:boolean
 errorAnalyst?:string|null
}
export type PolicyUpdateInput = Pick<PolicyView,'mode'|'router'|'worker'|'eval'> & Partial<Omit<PolicyView,'mode'|'router'|'worker'|'eval'>>
export interface PolicyState {active:PolicyView;effectiveNext:PolicyView;revision:number}
type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
const detailedPolicy='下回合详细模型策略'
const activeId='cluskit-assistant-policy',nextId='cluskit-assistant-pending'
const missing:PolicyView={
 mode:'staged_routing',router:null,worker:null,eval:null,
 watchdogEnabled:true,watchdog:null,watchdogSilentSec:90,watchdogAction:'alert_only',
 errorAnalystEnabled:true,errorAnalyst:null,
}
function view(row:ReturnType<ReturnType<Tx['prepare']>['get']>):PolicyView{
 if(!row)return {...missing}
 if(!modes.includes(row.mode as PolicyMode))throw Error('invalid_assistant_policy')
 const ref=(s:unknown)=>typeof s==='string'?s:null
 const silent=Number(row.watchdog_silent_sec)
 const action=row.watchdog_action==='alert_only'||row.watchdog_action==='alert_and_abort'?row.watchdog_action:'alert_only'
 return {
  mode:row.mode as PolicyMode,
  router:ref(row.router_model_ref),
  worker:ref(row.worker_model_ref),
  eval:ref(row.eval_model_ref),
  watchdogEnabled:row.watchdog_enabled===undefined?true:Number(row.watchdog_enabled)!==0,
  watchdog:ref(row.watchdog_model_ref),
  watchdogSilentSec:Number.isSafeInteger(silent)&&silent>=15&&silent<=3600?silent:90,
  watchdogAction:action,
  errorAnalystEnabled:row.error_analyst_enabled===undefined?true:Number(row.error_analyst_enabled)!==0,
  errorAnalyst:ref(row.error_analyst_model_ref),
 }
}
const current=(tx:Tx)=>{
 const rows=tx.prepare('SELECT * FROM model_routing_policies WHERE is_active_assistant=1 ORDER BY policy_id LIMIT 2').all()
 if(rows.length>1)throw Error('ambiguous_assistant_policy')
 return rows[0]
}
const staged=(tx:Tx)=>tx.prepare('SELECT * FROM model_routing_policies WHERE policy_id=? AND is_active_assistant=0').get(nextId)
/** Legacy export name: this is the current presentation Session, never the logical id. */
export const assistantId=(tx:Tx)=>currentAssistantIn(tx)?.displaySessionId??null
export function assertAssistant(tx:Tx,id:string){assertAssistantDisplayIn(tx,id)}
export function assertNotQuarantined(tx:Tx){if(tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine!==0)throw Error('recovery_quarantine')}
export function policyState(tx:Tx):PolicyState{
 const active=current(tx),pending=staged(tx)
 return {active:view(active),effectiveNext:view(pending??active),revision:Number(pending?.revision??active?.revision??0)}
}
export function unconfiguredRouterRevision(tx:Tx){
 const {effectiveNext:p,revision}=policyState(tx)
 return !(p.mode==='single_model'?p.worker:p.router)?revision:undefined
}
export function seedPolicy(tx:Tx,model:ModelSelection|undefined,now:number){
 if(current(tx))return
 const route=model?encodeRoute(model):null
 const initial:PolicyView={...missing,router:route,worker:route}
 tx.prepare('INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,is_active_assistant,revision,updated_at) VALUES(?,?,?,?,?,?,1,1,?)')
 .run(activeId,'运维助手','staged_routing',route,route,null,now)
 recordPolicyRevisionIn(tx,1,initial,'初始化默认策略',now)
}
function normalizePolicy(p:PolicyUpdateInput,base:PolicyView=missing){
 return {
  mode:p.mode,
  router:p.router,
  worker:p.worker,
  eval:p.eval,
  watchdogEnabled:p.watchdogEnabled??base.watchdogEnabled??true,
  watchdog:p.watchdog!==undefined?p.watchdog:(base.watchdog??null),
  watchdogSilentSec:p.watchdogSilentSec??base.watchdogSilentSec??90,
  watchdogAction:p.watchdogAction??base.watchdogAction??'alert_only',
  errorAnalystEnabled:p.errorAnalystEnabled??base.errorAnalystEnabled??true,
  errorAnalyst:p.errorAnalyst!==undefined?p.errorAnalyst:(base.errorAnalyst??null),
 }
}
export function recordPolicyRevisionIn(tx:Tx,revision:number,p:PolicyUpdateInput,note:string,now:number){
 const full=normalizePolicy(p)
 tx.prepare(`INSERT OR IGNORE INTO model_routing_policy_revisions(
  revision,mode,router_model_ref,worker_model_ref,eval_model_ref,
  watchdog_enabled,watchdog_model_ref,watchdog_silent_sec,watchdog_action,
  error_analyst_enabled,error_analyst_model_ref,note,created_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
  revision,full.mode,full.router,full.worker,full.eval,
  full.watchdogEnabled?1:0,full.watchdog,full.watchdogSilentSec,full.watchdogAction,
  full.errorAnalystEnabled?1:0,full.errorAnalyst,note,now,
 )
}
export interface PolicyRevisionRow {revision:number;profile:PolicyView;note:string;createdAt:number}
export function listPolicyHistoryIn(tx:Tx,limit=20):PolicyRevisionRow[]{
 const n=Math.max(1,Math.min(50,limit))
 return tx.prepare(`SELECT revision,mode,router_model_ref,worker_model_ref,eval_model_ref,
  watchdog_enabled,watchdog_model_ref,watchdog_silent_sec,watchdog_action,
  error_analyst_enabled,error_analyst_model_ref,note,created_at FROM model_routing_policy_revisions ORDER BY revision DESC LIMIT ?`).all(n).map(r=>({
  revision:Number(r.revision),profile:view(r),note:String(r.note??''),createdAt:Number(r.created_at??0),
 }))
}
export function getPolicyRevisionIn(tx:Tx,rev:number):PolicyRevisionRow|null{
 const r=tx.prepare(`SELECT revision,mode,router_model_ref,worker_model_ref,eval_model_ref,
  watchdog_enabled,watchdog_model_ref,watchdog_silent_sec,watchdog_action,
  error_analyst_enabled,error_analyst_model_ref,note,created_at FROM model_routing_policy_revisions WHERE revision=?`).get(rev)
 return r?{revision:Number(r.revision),profile:view(r),note:String(r.note??''),createdAt:Number(r.created_at??0)}:null
}
export function stagePolicy(tx:Tx,session:string,mode:PolicyMode,expectedRevision:number,now:number):PolicyState{
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(!modes.includes(mode)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw Error('invalid_assistant_policy')
 const p=policyState(tx)
 if(p.revision!==expectedRevision)throw Error('model_policy_revision_conflict')
 if(p.effectiveNext.mode===mode)return p
 const next=normalizePolicy({...p.effectiveNext,mode})
 const nextRevision=Math.max(1,p.revision)+1
 tx.prepare(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,
  watchdog_enabled,watchdog_model_ref,watchdog_silent_sec,watchdog_action,error_analyst_enabled,error_analyst_model_ref,
  is_active_assistant,revision,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(policy_id) DO UPDATE SET mode=excluded.mode,router_model_ref=excluded.router_model_ref,
 worker_model_ref=excluded.worker_model_ref,eval_model_ref=excluded.eval_model_ref,
 watchdog_enabled=excluded.watchdog_enabled,watchdog_model_ref=excluded.watchdog_model_ref,watchdog_silent_sec=excluded.watchdog_silent_sec,
 watchdog_action=excluded.watchdog_action,error_analyst_enabled=excluded.error_analyst_enabled,error_analyst_model_ref=excluded.error_analyst_model_ref,
 revision=excluded.revision,updated_at=excluded.updated_at WHERE is_active_assistant=0`)
 .run(nextId,'下回合模型策略',next.mode,next.router,next.worker,next.eval,
  next.watchdogEnabled?1:0,next.watchdog,next.watchdogSilentSec,next.watchdogAction,next.errorAnalystEnabled?1:0,next.errorAnalyst,nextRevision,now)
 recordPolicyRevisionIn(tx,nextRevision,next,'快捷切换策略模式',now)
 return policyState(tx)
}
/** Full settings save stages one atomically fenced profile. It never rewrites an active turn. */
export function stageDetailedPolicy(tx:Tx,requested:PolicyUpdateInput,expectedRevision:number,now:number,note='设置保存模型策略'):PolicyState{
 assertNotQuarantined(tx)
 const p=policyState(tx)
 if(p.revision!==expectedRevision)throw Error('model_policy_revision_conflict')
 if(!modes.includes(requested.mode))throw Error('invalid_assistant_policy')
 const next=normalizePolicy(requested,p.effectiveNext)
 const prev=normalizePolicy(p.effectiveNext)
 if(!Number.isSafeInteger(next.watchdogSilentSec)||next.watchdogSilentSec<15||next.watchdogSilentSec>3600)throw Error('invalid_assistant_policy')
 if(next.watchdogAction!=='alert_only'&&next.watchdogAction!=='alert_and_abort')throw Error('invalid_assistant_policy')
 for(const ref of [next.router,next.worker,next.eval,next.watchdog,next.errorAnalyst])decodeRoute(ref)
 const pending=staged(tx)
 const evalRow=tx.prepare('SELECT provider,model,reasoning_effort FROM rsi_eval_policy WHERE singleton=1').get()
 const selection=decodeRoute(next.eval)
 const evalChanged=(evalRow?.provider??null)!==(selection?.provider??null)||
  (evalRow?.model??null)!==(selection?.model??null)||(evalRow?.reasoning_effort??null)!==(selection?.reasoningEffort??null)
 const sameProfile=
  prev.mode===next.mode&&prev.router===next.router&&prev.worker===next.worker&&prev.eval===next.eval&&
  prev.watchdogEnabled===next.watchdogEnabled&&prev.watchdog===next.watchdog&&
  prev.watchdogSilentSec===next.watchdogSilentSec&&prev.watchdogAction===next.watchdogAction&&
  prev.errorAnalystEnabled===next.errorAnalystEnabled&&prev.errorAnalyst===next.errorAnalyst
 if(sameProfile&&(!evalChanged||pending?.display_name===detailedPolicy))return p
 const nextRevision=Math.max(1,p.revision)+1
 tx.prepare(`INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,eval_model_ref,
  watchdog_enabled,watchdog_model_ref,watchdog_silent_sec,watchdog_action,error_analyst_enabled,error_analyst_model_ref,
  is_active_assistant,revision,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(policy_id) DO UPDATE SET display_name=excluded.display_name,mode=excluded.mode,router_model_ref=excluded.router_model_ref,
 worker_model_ref=excluded.worker_model_ref,eval_model_ref=excluded.eval_model_ref,
 watchdog_enabled=excluded.watchdog_enabled,watchdog_model_ref=excluded.watchdog_model_ref,watchdog_silent_sec=excluded.watchdog_silent_sec,
 watchdog_action=excluded.watchdog_action,error_analyst_enabled=excluded.error_analyst_enabled,error_analyst_model_ref=excluded.error_analyst_model_ref,
 revision=excluded.revision,updated_at=excluded.updated_at WHERE is_active_assistant=0`)
 .run(nextId,detailedPolicy,next.mode,next.router,next.worker,next.eval,
  next.watchdogEnabled?1:0,next.watchdog,next.watchdogSilentSec,next.watchdogAction,next.errorAnalystEnabled?1:0,next.errorAnalyst,
  nextRevision,now)
 recordPolicyRevisionIn(tx,nextRevision,next,note,now)
 return policyState(tx)
}
export function beginPolicyTurn(tx:Tx,session:string,turn:number,defaultRoute:ModelSelection|undefined,now:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 seedPolicy(tx,defaultRoute,now)
 promotePendingIn(tx,now)
 const p=policyState(tx),bound=tx.prepare('SELECT 1 FROM task_turns WHERE session_id=? AND turn=?').get(session,turn)
 const model=p.active.mode==='staged_routing'&&(!p.active.router||!p.active.worker)?null:p.active.mode==='single_model'||bound?p.active.worker:p.active.router
 return {profile:p.active,revision:p.revision,route:decodeRoute(model)}
}
/** A private Router claim does not emit inbox/claimed on the display Agent.
 * Activate precisely its pinned revision in the batch admission transaction. */
export function beginRouterPolicyIn(tx:Tx,session:string,revision:number,now:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(policyState(tx).revision!==revision)throw Error('model_policy_revision_conflict')
 if(!current(tx))seedPolicy(tx,undefined,now)
 promotePendingIn(tx,now)
}
function promotePendingIn(tx:Tx,now:number){
 const active=current(tx)!,pending=staged(tx)
 if(pending){
  if(Number(pending.revision)<=Number(active.revision))throw Error('model_policy_revision_conflict')
  tx.prepare(`UPDATE model_routing_policies SET mode=?,router_model_ref=?,worker_model_ref=?,eval_model_ref=?,
   watchdog_enabled=?,watchdog_model_ref=?,watchdog_silent_sec=?,watchdog_action=?,
   error_analyst_enabled=?,error_analyst_model_ref=?,revision=?,updated_at=? WHERE policy_id=? AND is_active_assistant=1`)
   .run(pending.mode!,pending.router_model_ref!,pending.worker_model_ref!,pending.eval_model_ref!,
    pending.watchdog_enabled??1,pending.watchdog_model_ref??null,pending.watchdog_silent_sec??90,pending.watchdog_action??'alert_only',
    pending.error_analyst_enabled??1,pending.error_analyst_model_ref??null,pending.revision!,now,active.policy_id!)
  if(pending.display_name===detailedPolicy){
   const selected=decodeRoute(typeof pending.eval_model_ref==='string'?pending.eval_model_ref:null)
   const values=[selected?.provider??null,selected?.model??null,selected?.reasoningEffort??null]
   tx.prepare(`UPDATE rsi_eval_policy SET provider=?, model=?,reasoning_effort=?,revision=revision+1
    WHERE singleton=1 AND (provider IS NOT ? OR model IS NOT ? OR reasoning_effort IS NOT ?)`).run(...values,...values)
  }
  tx.prepare('DELETE FROM model_routing_policies WHERE policy_id=? AND is_active_assistant=0').run(nextId)
 }
}
export function encodeRoute(selection:ModelSelection):string{
 const {provider,model,reasoningEffort}=selection
 return reasoningEffort===undefined?provider+'/'+model:JSON.stringify([provider,model,reasoningEffort])
}
export function decodeRoute(ref:string|null):ModelSelection|null{
 if(ref===null)return null
 let provider:unknown,model:unknown,effort:unknown
 if(ref.startsWith('[')){
  let v:unknown
  try{v=JSON.parse(ref)}catch{throw Error('invalid_assistant_policy_route')}
  if(!Array.isArray(v)||v.length!==3)throw Error('invalid_assistant_policy_route')
  ;[provider,model,effort]=v
  if(typeof effort!=='string'||!/^[^\x00-\x20\x7f]{1,100}$/u.test(effort))throw Error('invalid_assistant_policy_route')
 }else{
  const at=ref.indexOf('/')
  provider=ref.slice(0,at);model=ref.slice(at+1)
  if(at<=0)throw Error('invalid_assistant_policy_route')
 }
 if(ref.length>900||typeof provider!=='string'||typeof model!=='string'||!provider||!model||/[\x00-\x20\x7f]/u.test(provider+'/'+model)||provider.includes('/'))
  throw Error('invalid_assistant_policy_route')
 return {provider,model,...typeof effort==='string'?{reasoningEffort:ReasoningEffortId(effort)}:{}}
}

/** V2 §5.5 运维助手独立 4 档权限模式（与 DSH 原生普通会话权限完全隔离）。 */
export const permissionModes=['read-only','workspace-write','auto-review','full-access'] as const
export type PermissionMode=(typeof permissionModes)[number]
export const defaultPermissionMode:PermissionMode='auto-review'
export const isPermissionMode=(value:unknown):value is PermissionMode=>typeof value==='string'&&(permissionModes as readonly string[]).includes(value)

/** Stage 2 的 Composer PermissionSelect 通过 `assistantPermission.mode(sessionId)` 提供当前档位；
 * Stage 1 尚未挂载选择器时按设计默认 `自动审查` 执行。 */
export function permissionModeFor(ctx:Pick<Context,'get'>,sessionId:string):PermissionMode{
 const service=(ctx as unknown as {get(name:string):unknown}).get('assistantPermission') as {mode?:(sessionId:string)=>unknown}|((sessionId:string)=>unknown)|undefined
 const value=typeof service==='function'?service(sessionId):service?.mode?.(sessionId)
 return isPermissionMode(value)?value:defaultPermissionMode
}

export type CommandRisk='read'|'write'|'destructive'|'restart'
export interface CommandAssessment {risk:CommandRisk;reason:string}
export type CommandDecision='allow'|'confirm'|'deny'
export interface CommandPolicyResult extends CommandAssessment {decision:CommandDecision}
const riskRank:Record<CommandRisk,number>={read:0,write:1,restart:2,destructive:3}
const shellBase=(word:string)=>word.replace(/^.*\//u,'')

function shellWords(text:string):string[]{
 const words:string[]=[];let word='',quote:''|'"'|"'"='',escaped=false,started=false
 for(let i=0;i<text.length;i++){
  const ch=text[i]!
  if(escaped){word+=ch;escaped=false;started=true;continue}
  if(quote){if(ch===quote){quote='';started=true;continue}if(ch==='\\'&&quote==='"'){escaped=true;continue}word+=ch;started=true;continue}
  if(ch==='\\'){escaped=true;continue}
  if(ch==="'"||ch==='"'){quote=ch;started=true;continue}
  if(/\s/u.test(ch)){if(started){words.push(word);word='';started=false}continue}
  word+=ch;started=true
 }
 if(started)words.push(word)
 return words
}

function shellSegments(text:string):string[]{
 const out:string[]=[];let current='',quote:''|'"'|"'"='',escaped=false
 const push=()=>{const t=current.trim();if(t)out.push(t);current=''}
 for(let i=0;i<text.length;i++){
  const ch=text[i]!
  if(escaped){current+=ch;escaped=false;continue}
  if(quote){current+=ch;if(ch===quote)quote='';else if(ch==='\\'&&quote==='"')escaped=true;continue}
  if(ch==='\\'){current+=ch;escaped=true;continue}
  if(ch==="'"||ch==='"'){current+=ch;quote=ch;continue}
  if(ch===';'||ch==='\n'){push();continue}
  if(ch==='&'&&text[i+1]==='&'){push();i++;continue}
  if(ch==='|'&&text[i+1]==='|'){push();i++;continue}
  if(ch==='|'){push();continue}
  current+=ch
 }
 push();return out
}

/** Commands nested in `$(...)` or backticks are still commands; classify them too. */
function shellSubstitutions(text:string):string[]{
 const out:string[]=[];let quote:''|'"'|"'"='',escaped=false
 for(let i=0;i<text.length;i++){
  const ch=text[i]!
  if(escaped){escaped=false;continue}
  if(quote){if(ch===quote)quote='';else if(ch==='\\'&&quote==='"')escaped=true;continue}
  if(ch==='\\'){escaped=true;continue}
  if(ch==="'"||ch==='"'){quote=ch;continue}
  if(ch==='$'&&text[i+1]==='('){
   let depth=1,j=i+2,q:''|'"'|"'"='',e=false
   for(;j<text.length;j++){const c=text[j]!;if(e){e=false;continue}if(q){if(c===q)q='';else if(c==='\\'&&q==='"')e=true;continue}if(c==='\\'){e=true;continue}if(c==="'"||c==='"'){q=c;continue}if(c==='(')depth++;else if(c===')'){depth--;if(depth===0)break}}
   if(depth===0){out.push(text.slice(i+2,j));i=j}else i=text.length
   continue
  }
  if(ch==='`'){let j=i+1,b='';for(;j<text.length;j++){const c=text[j]!;if(c==='\\'&&j+1<text.length){b+=text[j+1];j++;continue}if(c==='`')break;b+=c}if(j<text.length){out.push(b);i=j}else i=text.length}
 }
 return out
}

function redirectionAssessment(text:string):CommandAssessment|undefined{
 let quote:''|'"'|"'"='',escaped=false
 for(let i=0;i<text.length;i++){
  const ch=text[i]!
  if(escaped){escaped=false;continue}
  if(quote){if(ch===quote)quote='';else if(ch==='\\'&&quote==='"')escaped=true;continue}
  if(ch==='\\'){escaped=true;continue}
  if(ch==="'"||ch==='"'){quote=ch;continue}
  let start=-1
  if(ch==='>'&&text[i-1]!=='&')start=i+1
  else if(ch==='&'&&text[i+1]==='>')start=i+2
  if(start<0)continue
  if(text[start]==='>')start++
  if(text[start]==='&')continue
  let j=start;while(j<text.length&&/\s/u.test(text[j]!))j++
  let target='';while(j<text.length&&!/[\s;&|<>]/u.test(text[j]!)){target+=text[j]!;j++}
  target=target.replace(/^['"]|['"]$/gu,'')
  if(!target||target.startsWith('/dev/null'))continue
  if(target.startsWith('/dev/fd/')||target.startsWith('/proc/self/fd/')||target==='/dev/stdout'||target==='/dev/stderr'||target==='/dev/tty')continue
  if(/^\/dev\/(?:sd|nvme|hd|vd|xvd|mmcblk|md|dm-|loop|mapper|disk|nbd|rbd|zram)/u.test(target))return {risk:'destructive',reason:'重定向写入块设备 '+target}
  return {risk:'write',reason:'输出重定向写入 '+target}
 }
 return undefined
}

const wrappers=new Set(['sudo','env','command','builtin','nohup','time','nice','ionice','timeout','stdbuf','exec','xargs'])
const optionValues=new Set(['-u','-g','-p','-C','-h','-U','-r','-t','-T'])
function stripWrappers(words:string[]):string[]{
 let i=0
 while(i<words.length){
  const word=words[i]!,name=shellBase(word)
  if(/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)){i++;continue}
  if(['then','do','else','elif','if','while','until','!','{','('].includes(name)){i++;continue}
  if(!wrappers.has(name))break
  i++
  if(name==='sudo'){while(i<words.length){const o=words[i]!;if(o==='--'){i++;break}if(o.startsWith('-')){if(optionValues.has(o)&&i+1<words.length)i+=2;else i++;continue}break}continue}
  if(name==='env'){while(i<words.length){const o=words[i]!;if(o.startsWith('-')||/^[A-Za-z_][A-Za-z0-9_]*=/u.test(o)){i++;continue}break}continue}
  if(name==='timeout'){while(i<words.length&&words[i]!.startsWith('-'))i++;if(i<words.length)i++;continue}
  if(name==='nice'||name==='ionice'){while(i<words.length){const o=words[i]!;if(o==='-n'&&i+1<words.length){i+=2;continue}if(o.startsWith('-')){i++;continue}break}continue}
  if(name==='xargs'){while(i<words.length&&words[i]!.startsWith('-')){const o=words[i]!;if(['-n','-P','-I','-L','-s','-d'].includes(o)&&i+1<words.length)i+=2;else i++}continue}
  while(i<words.length&&words[i]!.startsWith('-'))i++
 }
 return words.slice(i)
}

function sshRemoteCommand(args:string[]):string|undefined{
 let i=0
 while(i<args.length){const a=args[i]!;if(a==='--'){i++;break}if(a.startsWith('-')){if(['-p','-i','-o','-l','-J','-F','-L','-R','-D','-b','-c','-E','-e','-m','-O','-Q','-S','-W','-w','-B','-I','-Y'].includes(a)&&i+1<args.length)i+=2;else i++;continue}break}
 i++ // host
 return i<args.length?args.slice(i).join(' '):undefined
}

const packageManagers=new Set(['yum','dnf','apt','apt-get','zypper','conda','mamba','npm','pnpm','yarn'])
const packageMutations=new Set(['install','remove','erase','update','upgrade','dist-upgrade','full-upgrade','purge','autoremove','reinstall','downgrade','add','delete','uninstall','ci','create'])
const serviceWrites=new Set(['restart','stop','start','enable','disable','mask','unmask','reload','daemon-reload','isolate','kill','link','revert','edit','set-property'])
const ipWrites=new Set(['add','del','delete','set','change','replace','flush','append'])
const schedulerWrites=new Set(['update','reconfigure','restart','resume','suspend','requeue','cancel'])
const containerWrites=new Set(['run','start','stop','restart','kill','rm','rmi','exec','cp','pull','push','build','tag','login','create','update','scale','apply','delete','patch','edit','rollout','set','annotate','label','taint','drain','cordon','uncordon','replace'])
const containerReads=new Set(['ps','images','logs','inspect','stats','info','version','get','describe','top','explain','api-resources','cluster-info','list','events','show'])

function classifyWords(words:string[],depth:number):CommandAssessment{
 const read:CommandAssessment={risk:'read',reason:''}
 if(depth>5)return read
 const rawWords=stripWrappers(words)
 if(!rawWords.length)return read
 const first=rawWords[0]!.replace(/^[({]+/u,'')
 if(!first)return classifyWords(rawWords.slice(1),depth)
 const w=[first,...rawWords.slice(1)]
 const cmd=shellBase(first),args=w.slice(1),lower=args.join(' ').toLowerCase()
 const write=(reason:string):CommandAssessment=>({risk:'write',reason})
 if(cmd==='sh'||cmd==='bash'||cmd==='zsh'||cmd==='dash'||cmd==='ksh'){
  const at=args.findIndex(a=>/^-[A-Za-z]*c[A-Za-z]*$/u.test(a))
  if(at>=0&&at+1<args.length)return classifyText(args[at+1]!,depth+1)
  return read
 }
 if(cmd==='eval')return args.length?classifyText(args.join(' '),depth+1):read
 if(cmd==='ssh'){const remote=sshRemoteCommand(args);return remote?classifyText(remote,depth+1):read}
 if(cmd==='scp'||cmd==='rsync'||cmd==='sftp')return write('文件传输/同步会写入目标路径')
 if(cmd==='ipmitool'){
  if(/\bpower\s+(?:on|off|reset|cycle|soft)\b/u.test(lower))return {risk:'restart',reason:'BMC 电源复位/开关'}
  if(/\b(?:raw|set|write)\b/u.test(lower))return write('BMC 原始命令或配置写入')
  return read
 }
 if(cmd==='reboot'||cmd==='shutdown'||cmd==='poweroff'||cmd==='halt'||cmd==='kexec')return {risk:'restart',reason:'主机重启/关机'}
 if(cmd==='init'||cmd==='telinit'){if(args.some(a=>a==='0'||a==='6'))return {risk:'restart',reason:'切换运行级别重启/关机'};return read}
 if(cmd==='systemctl'){const sub=args.find(a=>!a.startsWith('-'))??'';if(['reboot','poweroff','halt','kexec'].includes(sub))return {risk:'restart',reason:'systemctl '+sub};if(serviceWrites.has(sub))return write('systemctl '+sub);return read}
 if(cmd==='service'){const action=args[1]??'';if(['restart','stop','start','reload'].includes(action))return write('service '+action);return read}
 if(cmd==='ip'){return args.some(a=>ipWrites.has(a))?write('ip 地址/链路/路由写变更'):read}
 if(cmd==='scontrol'){const sub=args.find(a=>!a.startsWith('-'))??'';return schedulerWrites.has(sub)?write('scontrol '+sub):read}
 if(cmd==='sed'){return args.some(a=>a==='--in-place'||a.startsWith('--in-place=')||/^-[A-Za-z]*i[A-Za-z]*$/u.test(a))?write('sed 原地写入'):read}
 if(cmd==='perl'){return args.some(a=>/^-[A-Za-z]*i[A-Za-z]*$/u.test(a))?write('perl 原地写入'):read}
 if(cmd==='awk'||cmd==='gawk'){return args.some(a=>a==='inplace'||a==='-iinplace')?write('awk 原地写入'):read}
 if(cmd==='find'){return args.includes('-delete')||args.some(a=>a==='-exec'||a==='-execdir')?write('find 删除/执行写动作'):read}
 if(cmd==='tee')return write('tee 写入文件')
 if(cmd==='rm'){let recursive=false,force=false;for(const a of args){if(a==='--')break;if(a==='--recursive')recursive=true;else if(a==='--force')force=true;else if(a.startsWith('-')&&!a.startsWith('--')){if(a.includes('r')||a.includes('R'))recursive=true;if(a.includes('f'))force=true}}const targets=args.filter(a=>!a.startsWith('-'));return (recursive&&force)||args.includes('--no-preserve-root')||targets.some(t=>t==='/'||t==='/*'||t==='~')?{risk:'destructive',reason:'递归强制删除 rm -rf'}:write('rm 删除文件')}
 if(cmd==='dd'){return args.some(a=>a.startsWith('of=/dev/'))?{risk:'destructive',reason:'dd 写入块设备'}:write('dd 写入数据')}
 if(cmd==='mkfs'||cmd.startsWith('mkfs.')||cmd==='wipefs'||cmd==='shred'||cmd==='blkdiscard')return {risk:'destructive',reason:'磁盘格式化/擦除'}
 if(cmd==='fdisk'||cmd==='sfdisk'||cmd==='gdisk'||cmd==='parted'){return args.some(a=>a==='-l'||a==='--list'||a==='-s'||a==='--show-size')?read:{risk:'destructive',reason:'分区表/磁盘结构写操作'}}
 if(cmd==='mount'||cmd==='umount'||cmd==='swapon'||cmd==='swapoff')return write(cmd+' 挂载/交换区变更')
 if(['chmod','chown','chgrp','chattr','chcon'].includes(cmd))return write(cmd+' 权限/属主变更')
 if(['mv','cp','mkdir','rmdir','touch','truncate','ln','install','unlink','useradd','usermod','userdel','groupadd','groupdel','passwd','crontab'].includes(cmd))return write(cmd+' 文件/账户写变更')
 if(cmd==='sysctl'){return args.some(a=>a==='-w'||a.startsWith('-w')||a.includes('='))?write('sysctl 内核参数写变更'):read}
 if(cmd==='hostnamectl'||cmd==='timedatectl'||cmd==='localectl'){return args.some(a=>a.startsWith('set-'))?write(cmd+' 设置写变更'):read}
 if(cmd==='iptables'||cmd==='ip6tables'||cmd==='nft'){return args.some(a=>['-A','-I','-D','-F','-P','-X','-N','add','delete','flush','insert','replace'].includes(a))?write(cmd+' 防火墙规则写变更'):read}
 if(cmd==='firewall-cmd'){return args.some(a=>/^(?:--add-|--remove-|--reload|--permanent|--set-|--change-)/u.test(a))?write('firewall-cmd 规则写变更'):read}
 if(cmd==='kubectl'||cmd==='oc'||cmd==='docker'||cmd==='podman'||cmd==='nerdctl'){const sub=args.find(a=>!a.startsWith('-'))??'';if(containerReads.has(sub))return read;if(containerWrites.has(sub))return write(cmd+' '+sub);return read}
 if(packageManagers.has(cmd)){const sub=args.find(a=>!a.startsWith('-'))??'';return packageMutations.has(sub)?write(cmd+' '+sub+' 包管理写变更'):read}
 if(cmd==='rpm'||cmd==='dpkg'){return args.some(a=>/^-[A-Za-z]*[iueF]/u.test(a)||['--install','--upgrade','--erase','--remove','--purge','--configure','--freshen'].includes(a))?write(cmd+' 包管理写变更'):read}
 if(cmd==='pip'||cmd==='pip3'||cmd==='pipx'){const sub=args.find(a=>!a.startsWith('-'))??'';return ['install','uninstall','download'].includes(sub)?write(cmd+' '+sub+' 包管理写变更'):read}
 if(cmd==='wget'){return args.some(a=>a==='--spider'||a==='-O'||a.startsWith('--output'))?read:write('wget 下载写入文件')}
 if(cmd==='curl'){return args.some(a=>a==='-o'||a==='-O'||a==='--remote-name'||a.startsWith('--output'))?write('curl 下载写入文件'):read}
 if(cmd==='git'){const sub=args.find(a=>!a.startsWith('-'))??'';return ['pull','fetch','checkout','reset','clean','commit','push','apply','merge','rebase','stash','add','rm','mv'].includes(sub)?write('git '+sub):read}
 if(cmd==='tar'){
  if(args.some(a=>a==='--list'||a==='-t'))return read
  if(args.some(a=>a==='--create'||a==='--append'||a==='--update'))return write('tar 解包/打包写入')
  let shortFlags=''
  for(let i=0;i<args.length;i++){
   const a=args[i]!
   if(a==='--')break
   if(a.startsWith('--')){if(a==='--file'||a==='--directory')i++;continue}
   const token=a.startsWith('-')?a.slice(1):i===0?a:''
   if(!token)continue
   for(let j=0;j<token.length;j++){
    const ch=token[j]!
    shortFlags+=ch
    if(ch==='f'||ch==='C'){if(j===token.length-1)i++;break}
   }
  }
  if(/[cru]/u.test(shortFlags)&&!/t/u.test(shortFlags))return write('tar 解包/打包写入')
  if(args.some(a=>a==='--extract')||/x/u.test(shortFlags)){
   if(args.some(a=>a==='--to-stdout')||/O/u.test(shortFlags))return read
   return write('tar 解包/打包写入')
  }
  return read
 }
 if(cmd==='dmesg'){return args.some(a=>a==='-c'||a==='-C'||a==='--clear'||a==='--read-clear')?write('dmesg 清空日志'):read}
 if(cmd==='journalctl'){return args.some(a=>a.startsWith('--vacuum')||a==='--rotate'||a==='--flush')?write('journalctl 日志清理写变更'):read}
 if(cmd==='modprobe'||cmd==='insmod'||cmd==='rmmod')return write(cmd+' 内核模块写变更')
 if(cmd==='smartctl'){return args.some(a=>a==='-t'||a.startsWith('--test')||a==='-s'||a==='--smart'||a==='-o'||a==='--offlineauto'||a==='-S')?write('smartctl 启动测试/修改设置'):read}
 if(cmd==='ethtool'){return args.some(a=>['-s','-K','-G','-L','-A','-C','-E','-P','-r','-f','-m','-N'].includes(a))?write('ethtool 修改网卡设置'):read}
 if(cmd==='clusbench'||cmd==='clusops'){
  const roMeta=new Set(['--help','-h','--version','-v','-V'])
  const roFlags=new Set(['--list','-l','--status','--help','-h','--version','-v','-V','--info','--dry-run'])
  const roSubs=new Set(['list','status','help','version','info'])
  if(!args.length||args.some(a=>roMeta.has(a)))return read
  const positional=args.filter(a=>!a.startsWith('-'))
  const hasRoFlag=args.some(a=>roFlags.has(a))
  const hasOnlyRoFlags=args.every(a=>!a.startsWith('-')||roFlags.has(a))
  const hasOnlyRoPos=positional.every(a=>roSubs.has(a.toLowerCase()))
  if((hasRoFlag&&hasOnlyRoFlags&&hasOnlyRoPos)||(positional.length>0&&hasOnlyRoPos&&hasOnlyRoFlags))return read
  return write(cmd+' 集群压测/变更执行')
 }
 return read
}

function classifyText(text:string,depth=0):CommandAssessment{
 let best:CommandAssessment={risk:'read',reason:''}
 const consider=(next:CommandAssessment)=>{if(riskRank[next.risk]>riskRank[best.risk]||(riskRank[next.risk]===riskRank[best.risk]&&next.reason&&!best.reason))best=next}
 for(const sub of shellSubstitutions(text))consider(classifyText(sub,depth+1))
 const redirect=redirectionAssessment(text);if(redirect)consider(redirect)
 for(const segment of shellSegments(text))consider(classifyWords(shellWords(segment),depth))
 return best
}

/** 轻量危险/写变更命令识别：不构造 Shell AST 白名单，常规诊断（2>/dev/null、$()、只读 sudo）默认放行。 */
export function classifyShellCommand(command:string):CommandAssessment{return classifyText(command)}

export function commandPolicy(command:string,options:{mode?:PermissionMode;inService?:boolean}={}):CommandPolicyResult{
 const mode=options.mode??defaultPermissionMode,{risk,reason}=classifyShellCommand(command)
 if(mode==='read-only')return risk==='read'?{risk,reason,decision:'allow'}:{risk,reason:'仅可查看模式禁止写变更或危险命令：'+(reason||'写操作'),decision:'deny'}
 if(mode==='full-access'){
  if(risk==='destructive')return {risk,reason:'不可逆破坏命令需要风险确认：'+reason,decision:'confirm'}
  if(risk==='restart'&&(options.inService??true))return {risk,reason:'在役生产节点重启/关机需要风险确认：'+reason,decision:'confirm'}
  return {risk,reason,decision:'allow'}
 }
 // 自动审查（默认）与工作区内修改：只读诊断直放，明确写变更/危险命令单卡确认。
 return risk==='read'?{risk,reason,decision:'allow'}:{risk,reason:'写变更/危险命令需要确认：'+reason,decision:'confirm'}
}

/** 直接使用本机 ssh/scp/ipmitool 连集群节点（含 sudo 包装与 $() 内嵌）的轻量识别。 */
export function usesClusterCli(command:string):boolean{
 const scan=(text:string,depth:number):boolean=>{
  if(depth>4)return false
  for(const sub of shellSubstitutions(text))if(scan(sub,depth+1))return true
  for(const segment of shellSegments(text)){
   const w=stripWrappers(shellWords(segment))
   if(!w.length)continue
   const first=w[0]!.replace(/^[({]+/u,'')
   if(!first)continue
   const cmd=shellBase(first)
   if(cmd==='ssh'||cmd==='scp'||cmd==='ipmitool')return true
   if(['sh','bash','zsh','dash','ksh'].includes(cmd)){
    const at=w.findIndex(a=>/^-[A-Za-z]*c[A-Za-z]*$/u.test(a))
    if(at>=0&&w[at+1]&&scan(w[at+1]!,depth+1))return true
   }
  }
  return false
 }
 return scan(command,0)
}

/** 非命令型 MCP 工具（基于 annotations / 连接类型）的保守兜底：未知注解按写变更处理。 */
export function mutationPolicy(risk:'read'|'write'|'destructive',options:{mode?:PermissionMode}={}):CommandPolicyResult{
 const mode=options.mode??defaultPermissionMode
 if(risk==='read')return {risk,reason:'只读查询',decision:'allow'}
 if(mode==='read-only')return {risk,reason:'仅可查看模式禁止写变更',decision:'deny'}
 if(mode==='full-access')return risk==='destructive'?{risk,reason:'不可逆销毁需风险确认',decision:'confirm'}:{risk,reason:'完全权限放行写操作',decision:'allow'}
 return {risk,reason:'写变更需确认',decision:'confirm'}
}

/** 工作区文件工具：仅 write/edit 受权限模式约束（只读模式禁止，其余模式自动放行）。 */
export function workspaceFilePolicy(tool:string,mode:PermissionMode=defaultPermissionMode):CommandDecision{
 if(tool==='write'||tool==='edit')return mode==='read-only'?'deny':'allow'
 return 'allow'
}
