import {AsyncLocalStorage} from 'node:async_hooks'
import {createCipheriv,createDecipheriv,createHmac,createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {constants,closeSync,fstatSync,openSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard} from './assistant-intake-cards.ts'
export {gapsCard,batchPrecheckCard,templateMenuCard,diffActionCard,seedReviewCard,dualSyncCard}
import type {ActionCardDecision,ActionCardFields,ActionCardProposal,ActionCardResult} from '@deepseek-ai/dsh-action-cards'
import type {Agent} from '@deepseek-ai/dsh-agent'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {createAssistantMessage,createUserMessage,freezeMessage,MessageId} from '@deepseek-ai/dsh-llm'
import {loadBenchmarkDraft} from './benchmark-draft.ts'
import {SessionId} from '@deepseek-ai/dsh-session'
import {z} from 'zod'
import {fields,id} from './contract.ts'
import {actOnCard,cardAuthority,cardSnapshot,kinds,makeProof,proof,type CardAction,type Proof,type CardView} from './cards-domains.ts'
import {privateAccess,assertAssistantDisplayIn,assertTaskAssistantIn,assistantObjectScopeSql,discoveryPreviewIn,DISCOVERY_MAX_TARGETS} from '@cluskit/plugin-ops-store'

declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap {
 'cluskit-card-offer':{kind:'cluskit-card-offer'}
}}
const details=z.strictObject({receipt:z.string().min(40).max(50_000).regex(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/u)})
const body=z.strictObject({schema:z.literal(1),session:z.string(),turn:z.number().int().positive(),cardId:z.string(),
 generation:z.number().int().nonnegative(),bindingRevision:z.number().int().positive().optional(),proof})
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function instanceKey(){
 const path=join(resolveDshHome(),'cluskit','instance.key')
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
 try{
  const s=fstatSync(fd)
  if(!s.isFile()||s.size!==32||s.nlink!==1||!privateAccess(path,s))throw Error('card_key_unavailable')
  const key=readFileSync(fd);if(key.length!==32)throw Error('card_key_unavailable')
  return key
 }finally{closeSync(fd)}
}
const mac=(key:Buffer,encoded:string)=>createHmac('sha256',key).update('cluskit-native-card:v1\0').update(encoded).digest()
const receiptKey=(key:Buffer)=>createHmac('sha256',key).update('cluskit-native-card:v1:private-body').digest()
export function sealCard(key:Buffer,input:z.input<typeof body>){
 const plain=Buffer.from(JSON.stringify(body.parse(input)))
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',receiptKey(key),nonce)
 const packed=Buffer.concat([nonce,cipher.update(plain),cipher.final(),cipher.getAuthTag()]).toString('base64url')
 const token=packed+'.'+mac(key,packed).toString('hex')
 return details.parse({receipt:token})
}
export function checkCard(key:Buffer,session:string,p:ActionCardProposal){
 const parts=details.parse(p.details).receipt.split('.'),data=parts[0]!,signature=parts[1]!
 if(!timingSafeEqual(Buffer.from(signature,'hex'),mac(key,data)))throw Error('card_origin_unverified')
 const packed=Buffer.from(data,'base64url')
 if(packed.length<29||packed.toString('base64url')!==data)throw Error('card_origin_unverified')
 const cipher=createDecipheriv('aes-256-gcm',receiptKey(key),packed.subarray(0,12))
 cipher.setAuthTag(packed.subarray(-16))
 const decoded=body.parse(JSON.parse(Buffer.concat([cipher.update(packed.subarray(12,-16)),cipher.final()]).toString('utf8')))
 if(decoded.session!==session||decoded.turn!==p.turn||decoded.cardId!==p.cardId||decoded.proof.action!==p.action)throw Error('card_origin_unverified')
 return decoded
}
const actionKey=(session:string,cardId:string,verb:string)=>'card:'+digest([session,cardId,verb])
// Resolve a closed card against its own durable command, not the mutable batch:
// another review can admit the remaining candidates after this one.
function discoveryReceipt(ctx:Context,session:string,cardId:string,view:CardView){
 const results=ctx.cluskitDb.readTx(d=>d.prepare(`SELECT command_kind,result_json FROM asset_identity_commands
  WHERE (request_key=? AND command_kind='admit_batch') OR (request_key=? AND command_kind='defer_batch')`)
  .all(actionKey(session,cardId,'admit_selected'),actionKey(session,cardId,'defer')))
 if(results.length!==1)return
 const row=results[0]!,defer=row.command_kind==='defer_batch'
 const receipt=z.object({batchId:z.string(),items:z.array(z.object({candidateId:z.string(),status:z.enum(['admitted','conflict','deferred'])})).min(1).max(DISCOVERY_MAX_TARGETS)})
  .safeParse(JSON.parse(String(row.result_json)))
 if(!receipt.success||receipt.data.batchId!==view.subject.batchId)return
 const items=receipt.data.items,byId=new Map(items.map(i=>[i.candidateId,i.status]))
 const candidates=z.array(z.object({id:z.string()}).catchall(z.json())).parse(view.facts.candidates)
 if(items.length!==byId.size||items.some(i=>!candidates.some(c=>c.id===i.candidateId)||
   (defer?i.status!=='deferred':i.status==='deferred')))return
 const count=items.filter(i=>i.status===(defer?'deferred':'admitted')).length
 view.facts={...view.facts,receipt:{defer,count,selected:items.length},
  candidates:candidates.map(c=>({...c,receiptState:byId.get(c.id)??'unselected'}))}
}
const refuse=(reason:string):ActionCardResult=>({status:'refused',reason})
const openPhases=['refreshed','applied_tool','revising','confirm_required','benchmark_previewed'] as const
const closedDecision=(d:ActionCardDecision|undefined)=>d&&!openPhases.some(s=>s===d.phase)?d:undefined
function rootAgent(agent:Agent){
 if(agent.id!==agent.session.id||agent.session.header.origin||agent.session.header.parentSession||agent.session.header.isSeeded||agent.session.inheritedEventCount!==0)
  throw Error('card_scope_denied')
}
function cardText<T extends {brief:string}>(fields:T){
 return `${fields.brief}\n\n\x60\x60\x60action-card\n${JSON.stringify(fields)}\n\x60\x60\x60\n`
}
type Offer={generation:number;bindingRevision:number;messageId:ReturnType<typeof MessageId>;proof:Proof;settle:(id:string)=>void}
export function installOpsCards(ctx:Context){
 const queued=new Map<string,Offer>()
 const key=()=>instanceKey()
 const binding=(session:string)=>ctx.cluskitDb.readTx(d=>assertAssistantDisplayIn(d,session))
 const boundCard=(session:string,p:ActionCardProposal)=>{
  const value=checkCard(key(),session,p)
  if((value.bindingRevision??1)!==binding(session).revision)throw Error('card_binding_changed')
  return value
 }
 // Typert carries the owner only on its call receiver Context. The owner-only
 // UI service enters this internal scope when forwarding a native action.
 // A model, non-owner, or native context call cannot manufacture this object.
 const capability=new AsyncLocalStorage<{session:string;cardId:string}>()
 const requireCard=(agent:Agent,p:ActionCardProposal)=>{
  rootAgent(agent)
  const grant=capability.getStore()
  if(!grant||grant.session!==agent.session.id||grant.cardId!==p.cardId)throw Error('card_owner_required')
 }
 const current=async(session:string,p:ActionCardProposal):Promise<CardView>=>{
  const v=boundCard(session,p)
  return cardSnapshot(ctx,session,v.proof,v.generation,digest)
 }
 const record=(agent:Agent,p:ActionCardProposal,phase:string,data?:ActionCardFields)=>{
  const decision:ActionCardDecision={cardId:p.cardId,action:p.action,phase,...(data===undefined?{}:{data})}
  ctx.actionCards.record(agent,decision)
  return decision
 }
 const disposers=Object.entries(kinds).map(([action,k])=>ctx.actionCards.register({
  action,details,verbs:k.verbs,openPhases,
  // A model sees a status code at the next turn, never a credential, pathname, manifest or hardware identity.
  statusFields:[],
  async reconcile(agent,p){
   requireCard(agent,p)
   const v=boundCard(agent.session.id,p)
   cardAuthority(ctx,agent.session.id)
   if(closedDecision(ctx.actionCards.view(agent.session).decisions[p.cardId]))return
   const result=await cardSnapshot(ctx,agent.session.id,v.proof,v.generation,digest)
   if(result.state==='settled'||result.state==='expired')record(agent,p,result.state)
   if(result.state==='unavailable')throw Error('card_unavailable')
  },
  async act(agent,p,verb,payload){
   try{
    requireCard(agent,p)
    const v=boundCard(agent.session.id,p)
    const closed=closedDecision(ctx.actionCards.view(agent.session).decisions[p.cardId])
    if(closed)return {status:'settled',decision:closed}
    const q=await cardSnapshot(ctx,agent.session.id,v.proof,v.generation,digest)
    if(q.state!=='open'||!q.actions.includes(verb))return refuse('unavailable')
    const live=cardAuthority(ctx,agent.session.id)
    if(live.quarantined||live.generation!==v.generation)return refuse('unavailable')
    const result=await actOnCard(ctx,agent.session.id,v.proof,verb,payload,q,actionKey(v.session,v.cardId,verb),v.generation)
    const receipt=(typeof result==='string'?undefined:result) as {phase:string;taskId?:string;draftSpecId?:string;draftVersion?:number}|undefined
    const phase0:string=receipt?receipt.phase:(result as string)
    const phase=v.proof.action==='cluskit.mcp.tool_review'&&phase0==='applied'?'applied_tool':phase0
    const draftData=receipt?.taskId?{taskId:receipt.taskId}:receipt?.draftSpecId!==undefined&&receipt.draftVersion!==undefined?{draftSpecId:receipt.draftSpecId,draftVersion:receipt.draftVersion}:undefined
    const d=record(agent,p,phase,draftData)
    return draftData===undefined?{status:'settled',decision:d}:{status:'settled',decision:d,...draftData} as ActionCardResult
   }catch(err){return refuse(err instanceof Error&&/^[a-z0-9_]{2,80}$/u.test(err.message)?err.message:'unavailable')}
  },
 }))
 ctx.effect(()=>()=>{for(const dispose of disposers)dispose();queued.clear()},'cluskit: retire deterministic native card handlers')
 // A product-issued card is a typed local receipt, not a model prompt. It uses
 // the native turn driver and never mutates AgentLoop's private turn counter.
 ctx.on('agent/pre-step',async({agent,messages,turn,step,signal},next)=>{
  const offers=messages.filter(m=>m.source.kind==='cluskit-card-offer')
  if(offers.length===0)return next()
  // This lane owns only the otherwise-empty, first step of its genuine followup turn.
  if(offers.length!==messages.length||offers.length!==1||step!==1)return {kind:'reject'}
  const src=offers[0]!,q=queued.get(src.id)
  queued.delete(src.id)
  if(!q)return {kind:'enter',messages:[]} // old process did not admit this offer; never replay it
  rootAgent(agent);const state=cardAuthority(ctx,agent.session.id)
  if(state.quarantined||state.generation!==q.generation||binding(agent.id).revision!==q.bindingRevision)return {kind:'enter',messages:[]}
  signal.throwIfAborted()
  const seed=createAssistantMessage({content:[],source:{provider:'cluskit-runtime',model:'deterministic-card'}})
  const stableId=q.messageId
  const existing=ctx.actionCards.view(agent.session).proposals[stableId]
  if(existing){
   const prior=boundCard(agent.session.id,existing)
   if(prior.generation!==q.generation||digest(prior.proof)!==digest(q.proof))throw Error('card_origin_unverified')
   q.settle(stableId);return {kind:'enter',messages:[]}
  }
  const token=sealCard(key(),{schema:1,cardId:stableId,turn,session:agent.session.id,generation:q.generation,bindingRevision:q.bindingRevision,proof:q.proof})
  const kind=kinds[q.proof.action]
  const fields={action:q.proof.action,title:kind.title,brief:kind.brief,details:token}
  const fence=cardText(fields)
  const message=freezeMessage({...seed,id:stableId,content:[{type:'text',text:fence}]})
  agent.session.append('step/start',{turn,step})
  try{agent.session.append('assistant/message',{message,stream:[],turn,step},{surfaceOp:'append'})}
  finally{agent.session.append('step/end',{turn,step})}
  q.settle(message.id)
  return {kind:'enter',messages:[]}
 },{prepend:true})
 const inFlight=new Set<string>(),retryAt=new Map<string,number>()
 // A native view is keyed by cardId, so it cannot itself prove uniqueness.
 // Index only deterministic card ids and their offsets in the append-only log.
 type Writer=Agent['session']
 const offsets=new WeakMap<Writer,{end:Writer['seq'];ids:Map<string,number|null>}>()
 async function cardOffset(writer:Writer,cardId:string){
  const prior=offsets.get(writer),end=writer.seq
  if(prior?.end===end)return {offset:prior.ids.get(cardId),end}
  const events=await writer.readEvents(prior?.end,end)
  const ids=new Map(prior?.ids)
  for(const e of events)if(e.type==='assistant/message'&&e.data.message.id.startsWith('cluskit-card-')){
   const id=e.data.message.id
   ids.set(id,ids.has(id)?null:e.seq)
  }
  offsets.set(writer,{end,ids})
  return {offset:ids.get(cardId),end}
 }
 const scanning=new WeakSet<Agent>()
 const cursors=new WeakMap<Agent,{generation:number;createdAt:number;draftId:string}>()
 type Recovery={stop:boolean;held?:boolean;owner?:Agent}
 async function offer(input:unknown,recovery?:Recovery){
   if(typeof input!=='object'||input===null||Array.isArray(input))throw Error('invalid_ops_card_request')
   const {sessionId:raw,action:a,...request}=input as Record<string,unknown>
   const session=id(raw)
   if(typeof a!=='string'||!Object.hasOwn(kinds,a))throw Error('invalid_ops_card_request')
   const draftId=a==='cluskit.benchmark.preview'&&typeof request.draftId==='string'?request.draftId:undefined
   if(draftId&&inFlight.has(draftId))throw Error('card_offer_busy')
   if(draftId)inFlight.add(draftId)
   try{
   const {generation,quarantined}=cardAuthority(ctx,session);if(quarantined)throw Error('recovery_quarantine')
   const currentBinding=binding(session)
   if(a==='intake.seed_confirm'&&request.requestKey===undefined)request.requestKey=randomBytes(16).toString('hex')
   const p=await makeProof(ctx,session,a as CardAction,request,digest)
   const messageId=MessageId('cluskit-card-'+digest([currentBinding.assistantId,session,currentBinding.revision,p]))
   // Settle in pre-step is not a durability acknowledgement. Both the initial
   // and recovered offer must observe this exact signed receipt on disk.
   const mark=async(cardId:string,writer:Writer)=>{
    if(!draftId)return {cardId}
    if(cardId!==messageId||p.action!=='cluskit.benchmark.preview'||!p.work)throw Error('card_origin_unverified')
    const work=p.work,proposal=ctx.actionCards.view(writer).proposals[cardId]
    if(!proposal||proposal.cardId!==cardId)throw Error('card_origin_unverified')
    const {action,title,brief,details}=proposal
    const expected=cardText({action,title,brief,details})
    if(!await ctx.sessions.flush(writer))throw Error('card_not_persisted')
    const {offset}=await cardOffset(writer,cardId)
    if(offset==null)throw Error('card_origin_unverified')
    const read=await ctx.sessionPersistence.open(SessionId(session),'read')
    try{
     const row=(await read.read(offset,1)).events[0]
     if(read.id!==session||read.inheritedEventCount||read.header.origin||read.header.parentSession||read.header.isSeeded||
      row?.type!=='assistant/message'||row.seq!==offset||row.data.interrupted||row.data.turn!==proposal.turn||
      row.data.message.id!==cardId||row.data.message.source.provider!=='cluskit-runtime'||row.data.message.source.model!=='deterministic-card'||
      row.data.message.content.length!==1||row.data.message.content[0]?.type!=='text'||row.data.message.content[0].text!==expected)throw Error('card_not_persisted')
    }finally{await read.close()}
    const last=await cardOffset(writer,cardId)
    ctx.cluskitDb.writeTx(d=>{
     if(ctx.sessions.get(SessionId(session))!==writer||last.offset!==offset||writer.seq!==last.end)throw Error('card_origin_unverified')
     const live=ctx.actionCards.view(writer).proposals[cardId]
     if(!live||digest(live)!==digest(proposal))throw Error('card_origin_unverified')
     const v=checkCard(key(),session,live),display=assertAssistantDisplayIn(d,session)
     const draft=loadBenchmarkDraft(d,session,generation,draftId,false),owner=work.owner
     const task=assertTaskAssistantIn(d,session,owner.taskId)
     const runs=d.prepare('SELECT revision,control_revision FROM benchmark_runs WHERE task_id=?').all(owner.taskId)
     const plan=d.prepare('SELECT head_revision FROM action_plans WHERE task_id=?').get(owner.taskId)
     if(display.assistantId!==currentBinding.assistantId||display.revision!==currentBinding.revision||
      (v.bindingRevision??1)!==display.revision||v.generation!==generation||digest(v.proof)!==digest(p)||
      owner.sessionId!==session||owner.expectedBindingRevision!==display.revision||owner.taskId!==draft.input.taskId||
      runs.length>1||Number(runs[0]?.revision??0)!==work.domainRevision||Number(runs[0]?.control_revision??0)!==work.domainControlRevision||
      Number(plan?.head_revision??0)!==work.planRevision||owner.expectedTaskRevision!==task.revision||owner.expectedControlRevision!==task.control_revision||draft.digest!==p.digest)
       throw Error('card_origin_unverified')
     d.prepare('UPDATE benchmark_plan_previews SET presented_at=? WHERE draft_id=? AND presented_at IS NULL').run(Date.now(),draftId)
    })
    retryAt.delete(draftId)
    return {cardId}
   }
   const existingSession=ctx.sessions.get(SessionId(session)),existing=existingSession&&ctx.actionCards.view(existingSession).proposals[messageId]
   if(existing){const prior=boundCard(session,existing);if(prior.generation!==generation||digest(prior.proof)!==digest(p))throw Error('card_origin_unverified');return await mark(existing.cardId,existingSession!)}
   const v=await cardSnapshot(ctx,session,p,generation,digest)
   if(v.state!=='open'&&!(draftId&&(v.state==='expired'||v.state==='unavailable')))throw Error('card_subject_unavailable')
   // Native editable navigation and actual issuance require normal writer ownership.
   if(recovery?.owner&&ctx.agents.get(SessionId(session))!==recovery.owner)throw Error('assistant_session_unavailable')
   const loaded=await ctx.sessionController.resolveAgent(SessionId(session))
   if('error'in loaded){
    if(recovery&&loaded.error.code==='session/writer-held')recovery.held=true
    throw Error('assistant_session_unavailable')
   }
   if(recovery?.owner&&loaded.agent!==recovery.owner)throw Error('assistant_session_unavailable')
   const {agent}=loaded
   rootAgent(agent)
   if(draftId){
    // resolveAgent may have just resumed the writer and rebuilt its projection.
    const match=await cardOffset(agent.session,messageId)
    if(match.offset!==undefined){
     if(match.offset===null||!ctx.actionCards.view(agent.session).proposals[messageId])throw Error('card_origin_unverified')
     return await mark(messageId,agent.session)
    }
    if(match.end!==agent.session.seq)throw Error('assistant_turn_busy')
   }
   if(agent.status!=='idle'||agent.inbox.nextTurn.length>0||agent.inbox.nextStep.length>0){
    if(recovery)recovery.stop=true
    throw Error('assistant_turn_busy')
   }
   const message=createUserMessage({source:{kind:'cluskit-card-offer'},content:[{type:'text',text:'打开已核对的运维事项'}]})
   let settle:(cardId:string)=>void=()=>{}
   const done=new Promise<string>(resolve=>{settle=resolve})
   queued.set(message.id,{generation,bindingRevision:currentBinding.revision,messageId,proof:p,settle})
   // A receipt is appended in pre-step, before the native driver is free.
   // During recovery observe just this wake's first idle boundary: whenIdle()
   // also follows subsequent user turns, which must not hold up the batch.
   const cleanup:Array<()=>void>=[]
   const boundary=recovery?new Promise<void>(resolve=>{
    recovery.stop=true
    let ownTurn:number|undefined,completed=false,interrupted=false
    cleanup.push(ctx.on('agent/inbox/claimed',event=>{
     if(event.agent===agent&&event.message.id===message.id)ownTurn=event.turn
    }),ctx.on('agent/inbox/inserted',event=>{
     if(event.agent===agent&&event.message.id!==message.id)interrupted=true
    }),ctx.on('session/event',(s,e)=>{
     if(s===agent.session&&e.type==='turn/end'&&e.data.turn===ownTurn)completed=e.data.reason.kind==='completed'
    }),ctx.on('agent/status',event=>{
     if(event.agent===agent&&event.status==='idle'){
      recovery.stop=!completed||interrupted
      resolve()
     }
    }))
   }):undefined
   try{
    agent.followup(message)
    const cardId=await Promise.race([done,(boundary??agent.whenIdle()).then(()=>{throw Error('card_offer_not_admitted')})])
    if(boundary)await boundary
    return await mark(cardId,agent.session)
   }finally{for(const dispose of cleanup)dispose();queued.delete(message.id)}
   }finally{if(draftId)inFlight.delete(draftId)}
 }
 function sources(input:unknown){
   const q=fields(input,'sessionId','taskId'),sessionId=id(q.sessionId),taskId=q.taskId===undefined?undefined:id(q.taskId)
   const {generation,quarantined}=cardAuthority(ctx,sessionId)
   if(quarantined)return []
   return ctx.cluskitDb.readTx(d=>{
    const out:Array<{label:string;request:{sessionId:string;action:CardAction;[name:string]:unknown}}>=[]
    const add=(label:string,action:CardAction,refs:Record<string,unknown>)=>out.push({label,request:{sessionId,action,...refs}})
    for(const p of d.prepare(`SELECT p.draft_id,t.title FROM benchmark_plan_previews p JOIN tasks t ON t.id=p.task_id
      WHERE ${assistantObjectScopeSql('task','p.task_id')} AND p.generation=? AND (? IS NULL OR p.task_id=?) AND NOT EXISTS(SELECT 1 FROM benchmark_runs r WHERE r.task_id=p.task_id)
      ORDER BY p.created_at DESC LIMIT 32`).all(sessionId,generation,taskId??null,taskId??null))
      add('基准测试预演 · '+String(p.title).slice(0,100),'cluskit.benchmark.preview',{draftId:String(p.draft_id)})
    if(taskId){
     assertTaskAssistantIn(d,sessionId,taskId)
     for(const run of d.prepare("SELECT r.run_id FROM benchmark_runs r WHERE r.task_id=? AND EXISTS(SELECT 1 FROM benchmark_steps s WHERE s.run_id=r.run_id AND s.status='queued' AND s.operation_id IS NULL) ORDER BY r.run_id LIMIT 1").all(taskId))
      out.push({label:'基准执行重新授权',request:{sessionId,action:'cluskit.benchmark.preview',existing:{taskId,runId:String(run.run_id)}}})
     for(const review of d.prepare(`SELECT r.review_id FROM action_reviews r JOIN action_previews p ON p.review_id=r.review_id
       WHERE r.task_id=? AND p.expires_at>? AND NOT EXISTS(SELECT 1 FROM action_review_decisions x WHERE x.review_id=r.review_id AND x.preview_digest=p.preview_digest)
       AND NOT EXISTS(SELECT 1 FROM action_approval_withdrawals w WHERE w.review_id=r.review_id)
       AND p.rowid=(SELECT max(q.rowid) FROM action_previews q WHERE q.review_id=r.review_id) ORDER BY p.created_at DESC LIMIT 16`).all(taskId,Date.now()))
      add('动作预演与批准','cluskit.action.review',{taskId,reviewId:String(review.review_id)})
     if(d.prepare('SELECT 1 FROM benchmark_runs WHERE task_id=?').get(taskId)||d.prepare('SELECT 1 FROM ops_operations WHERE task_id=? AND generation=?').get(taskId,generation))
      add('运维查询与图表','cluskit.chart.metric_view',{taskId})
     for(const r of d.prepare("SELECT b.target_ref,a.display_name FROM benchmark_runs b JOIN ops_assets a ON a.object_ref=b.target_ref WHERE b.task_id=? AND a.kind='pod' ORDER BY b.run_id LIMIT 1").all(taskId))
      add('POD 交付确认 · '+String(r.display_name).slice(0,100),'cluskit.pod.delivery_gate',{taskId,podRef:String(r.target_ref)})
     for(const r of d.prepare("SELECT b.target_ref,a.display_name FROM benchmark_runs b JOIN ops_assets a ON a.object_ref=b.target_ref WHERE b.task_id=? AND a.kind='node' ORDER BY b.run_id LIMIT 1").all(taskId))
      add('单节点交付确认 · '+String(r.display_name).slice(0,100),'cluskit.delivery.gate',{taskId,targetRef:String(r.target_ref),scopeKind:'node'})
     for(const r of d.prepare(`SELECT p.id,p.target_rel_path FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id
      WHERE p.task_id=? AND b.generation=? AND p.status='pending' AND p.expires_at>? ORDER BY p.created_at DESC LIMIT 12`).all(taskId,generation,Date.now()))
      add('成果发布 · '+String(r.target_rel_path).slice(0,100),'cluskit.workspace.publish',{publicationId:String(r.id)})
     // V2 Patch 2 (AC91): cluskit.discovery.once for un-scanned discovery drafts
     const draftTask=d.prepare(`SELECT t.id,t.title FROM tasks t JOIN task_revisions c ON c.task_id=t.id AND c.revision=t.current_contract_revision
      WHERE t.id=? AND t.task_kind='discovery' AND t.status='waiting_user' AND t.status_reason='input_required'
       AND json_extract(c.contract_json,'$.oneTimeDraft') IN (1,true)
       AND NOT EXISTS(SELECT 1 FROM discovery_scan_leases l WHERE l.plan_id='once:'||t.id AND l.settled_at IS NOT NULL)`).get(taskId)
     if(draftTask){
      try{discoveryPreviewIn(d,sessionId,taskId);add('一次性资产发现确认 · '+String(draftTask.title).slice(0,80),'cluskit.discovery.once',{taskId})}catch{/* missing scope or source */}
     }
     // V2 Patch 2 (AC93): cluskit.task.acceptance for tasks waiting on acceptance_required
     const accRow=d.prepare(`SELECT t.id,t.title,z.result_id,z.body_json FROM tasks t
      JOIN run_assignments a ON a.task_id=t.id JOIN run_results z ON z.assignment_id=a.assignment_id
      WHERE t.id=? AND t.status='waiting_user' AND t.status_reason='acceptance_required'
       AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL
      ORDER BY z.rowid DESC LIMIT 1`).get(taskId)
     if(accRow){
      let sum=''
      try{sum=String((JSON.parse(String(accRow.body_json)) as {summary?:unknown}).summary??'')}catch{}
      add('任务结论验收 · '+String(accRow.title).slice(0,80),'cluskit.task.acceptance',{taskId:String(accRow.id),reportId:String(accRow.result_id),...(sum?{summary:sum.slice(0,16000)}:{})})
     }
     // V2 Patch 2 (AC93): cluskit.task.proposal for pending worker proposals on this task
     const propRow=d.prepare('SELECT value FROM assistant_settings WHERE key=?').get('worker_task_proposals:'+taskId)
     if(typeof propRow?.value==='string'){
      try{
       const list=JSON.parse(propRow.value)
       if(Array.isArray(list))for(const item of list){
        if(!item||typeof item!=='object'||item.state!=='proposed'||typeof item.proposalId!=='string'||typeof item.title!=='string')continue
        const dom=typeof item.domain==='string'&&item.domain?[item.domain]:undefined
        const sum=typeof item.objective==='string'&&item.objective?item.objective:typeof item.reason==='string'?item.reason:undefined
        add('联动任务提案 · '+item.title.slice(0,80),'cluskit.task.proposal',{proposalId:item.proposalId,taskId,title:item.title,...(sum?{summary:sum.slice(0,16000)}:{}),...(dom?{domains:dom}:{})})
       }
      }catch{/* ignore malformed setting */}
     }
    }
    if(!taskId){
     // Global session-wide scan for acceptance & proposals when taskId is omitted
     for(const accRow of d.prepare(`SELECT t.id,t.title,z.result_id,z.body_json FROM tasks t
      JOIN run_assignments a ON a.task_id=t.id JOIN run_results z ON z.assignment_id=a.assignment_id
      WHERE ${assistantObjectScopeSql('task','t.id')} AND t.status='waiting_user' AND t.status_reason='acceptance_required'
       AND z.kind='ready' AND z.applied_at IS NOT NULL AND z.stale_reason IS NULL
       AND z.rowid=(SELECT z2.rowid FROM run_results z2 JOIN run_assignments a2 ON a2.assignment_id=z2.assignment_id
        WHERE a2.task_id=t.id AND z2.kind='ready' AND z2.applied_at IS NOT NULL AND z2.stale_reason IS NULL ORDER BY z2.rowid DESC LIMIT 1)
      ORDER BY t.updated_at DESC LIMIT 16`).all(sessionId)){
      let sum=''
      try{sum=String((JSON.parse(String(accRow.body_json)) as {summary?:unknown}).summary??'')}catch{}
      add('任务结论验收 · '+String(accRow.title).slice(0,80),'cluskit.task.acceptance',{taskId:String(accRow.id),reportId:String(accRow.result_id),...(sum?{summary:sum.slice(0,16000)}:{})})
     }
     for(const pRow of d.prepare(`SELECT s.key,s.value FROM assistant_settings s
      JOIN tasks t ON s.key='worker_task_proposals:'||t.id
      WHERE ${assistantObjectScopeSql('task','t.id')} LIMIT 32`).all(sessionId)){
      if(typeof pRow.value!=='string')continue
      const pTaskId=String(pRow.key).slice('worker_task_proposals:'.length)
      try{
       const list=JSON.parse(pRow.value)
       if(Array.isArray(list))for(const item of list){
        if(!item||typeof item!=='object'||item.state!=='proposed'||typeof item.proposalId!=='string'||typeof item.title!=='string')continue
        const dom=typeof item.domain==='string'&&item.domain?[item.domain]:undefined
        const sum=typeof item.objective==='string'&&item.objective?item.objective:typeof item.reason==='string'?item.reason:undefined
        add('联动任务提案 · '+item.title.slice(0,80),'cluskit.task.proposal',{proposalId:item.proposalId,taskId:pTaskId,title:item.title,...(sum?{summary:sum.slice(0,16000)}:{}),...(dom?{domains:dom}:{})})
       }
      }catch{/* ignore malformed setting */}
     }
    }
    for(const r of d.prepare(`SELECT l.lease_id FROM discovery_scan_leases l WHERE l.generation=? AND l.settled_at IS NOT NULL AND l.outcome_unknown=0
      AND l.remote_scan_id IS NOT NULL AND EXISTS(SELECT 1 FROM discovery_candidates c WHERE c.batch_id=l.lease_id AND c.status IN ('ready','conflict','deferred'))
      ORDER BY l.settled_at DESC LIMIT 12`).all(generation))
      add('发现设备纳管确认 · '+String(r.lease_id).slice(0,12),'cluskit.discovery.review',{batchId:String(r.lease_id)})
    for(const r of d.prepare("SELECT id,coalesce(display_name,name) AS name FROM mcp_connections WHERE enabled=1 ORDER BY name,id LIMIT 12").all())
     add('MCP 工具审查 · '+String(r.name).slice(0,100),'cluskit.mcp.tool_review',{connectionId:String(r.id)})
    return out
   })
 }
 type Batch={sessionId:string;key:string;ids:Set<string>}
 const resumed=new WeakSet<Agent>()
 let pending:Batch|undefined
 function handoff(owner:Agent){
  const batch=pending
  if(!batch||batch.sessionId!==owner.id)return
  // Never hold up agent/created or wait through a subsequent user turn.
  setImmediate(()=>{
   if(batch!==pending||ctx.agents.get(owner.id)!==owner||owner.status!=='idle'||owner.inbox.nextTurn.length||owner.inbox.nextStep.length)return
   // The event runs during native initialization. Leave its dispatch before
   // joining maintenance; any intervening input invalidates this handoff.
   void owner.whenIdle().then(()=>{
    if(batch===pending&&ctx.agents.get(owner.id)===owner)return rebuild(owner.id,{batch,owner})
   }).catch(()=>ctx.logger.warn('Cluskit display projection remains pending'))
  })
 }
 ctx.on('agent/created',({agent,source})=>{
  if(source==='resume'){resumed.add(agent);handoff(agent)}
 })
 ctx.on('agent/inbox/inserted',({agent})=>{if(pending?.sessionId===agent.id)pending=undefined})
 ctx.effect(()=>()=>{pending=undefined},'Cluskit: retire cold display handoff')
 async function rebuild(sessionId:string,resume?:{batch:Batch;owner:Agent}){
   const fence=()=>digest([binding(sessionId),cardAuthority(ctx,sessionId)])
   const key=fence()
   if(resume&&(resume.batch!==pending||resume.batch.key!==key))return
   pending=undefined
   const tasks=ctx.cluskitDb.readTx(d=>d.prepare("SELECT id FROM tasks WHERE "+assistantObjectScopeSql('task','id')+" AND status IN ('active','waiting_user','interrupted') ORDER BY priority DESC,updated_at DESC,id LIMIT 80").all(sessionId))
   const requests=new Map<string,{sessionId:string;action:CardAction;[name:string]:unknown}>()
   for(const task of tasks)for(const item of sources({sessionId,taskId:String(task.id)})){
    // Rebuild business cards tied to original ids; unrelated global review
    // offers remain available through the existing explicit sources menu.
    if(!item.request.taskId&&!item.request.draftId&&!item.request.publicationId&&!item.request.existing&&!item.request.proposalId)continue
    requests.set(digest(item.request),item.request)
   }
   for(const [id,request] of requests){
    if(resume&&!resume.batch.ids.has(id))continue
    if(fence()!==key)return
    const recovery:Recovery={stop:false,...(resume?{owner:resume.owner}:{})}
    try{await offer(request,recovery)}catch{ctx.logger.warn('Cluskit business card remains available for a fresh owner review')}
    if(recovery.held&&!resume){
     // Native blank-session reuse owns the writer before the Agent is published.
     // Do not reacquire it. Only an actual local resume can finish this display.
     const ids=new Set<string>()
     for(const [id,r] of requests){
      if(r.action==='cluskit.chart.metric_view'||r.action==='cluskit.delivery.gate'||r.action==='cluskit.pod.delivery_gate')ids.add(id)
     }
     if(!ids.size||fence()!==key)return
     pending={sessionId,key,ids}
     const live=ctx.agents.get(SessionId(sessionId))
     if(live&&resumed.has(live))handoff(live)
     return
    }
    if(recovery.stop||recovery.held)return
   }
  }
 return {
  async act(input:unknown):Promise<ActionCardResult>{
   const q=fields(input,'sessionId','cardId','verb','payload'),session=id(q.sessionId),cardId=id(q.cardId),verb=id(q.verb)
   const allowed=cardAuthority(ctx,session)
   if(allowed.quarantined)return refuse('unavailable')
   const got=await ctx.sessionController.resolveAgent(SessionId(session))
   if('error'in got)return refuse('unavailable')
   const {agent}=got;rootAgent(agent)
   const items=ctx.actionCards.view(agent.session).proposals,p=Object.hasOwn(items,cardId)?items[cardId]:undefined
   if(!p)return refuse('unavailable')
   let payload:Record<string,z.infer<ReturnType<typeof z.json>>>|undefined
   try{
    boundCard(session,p)
    if(q.payload!==undefined){
     if(Buffer.byteLength(JSON.stringify(q.payload),'utf8')>16_384)return refuse('unavailable')
     payload=z.record(z.string(),z.json()).parse(q.payload)
    }
   }catch{return refuse('unavailable')}
   return capability.run({session,cardId},()=>ctx.actionCards.act(agent,p.cardId,verb,payload))
  },
  sources,
  rebuild:(sessionId:string)=>rebuild(sessionId),
  async view(input:unknown):Promise<CardView|null>{
   const q=fields(input,'sessionId','cardId'),session=id(q.sessionId),cardId=id(q.cardId)
   try{
    cardAuthority(ctx,session)
    const s=ctx.sessions.get(SessionId(session))
    if(!s||s.header.origin||s.header.parentSession||s.header.isSeeded||s.inheritedEventCount!==0)return null
    const projection=ctx.actionCards.view(s)
    const p=Object.hasOwn(projection.proposals,cardId)?projection.proposals[cardId]:undefined
    if(!p)return null
    const view=await current(session,p)
    const old=projection.decisions[cardId]
    if(old?.phase==='applied'&&view.action==='cluskit.discovery.review')discoveryReceipt(ctx,session,cardId,view)
    if(closedDecision(old)&&old)
     return {...view,state:old.phase==='expired'||old.phase==='requires_review'?'expired':'settled',actions:[]}
    return view
   }catch{return null} // malformed/foreign Markdown does not become a business card
  },
  offer,
  async flushPending(agent:Agent){
   if(agent.status!=='idle'||agent.inbox.nextTurn.length||agent.inbox.nextStep.length)return
   const {generation,quarantined}=cardAuthority(ctx,agent.id);if(quarantined)return
   // One bounded page per existing idle/timer wake. Advance by the immutable
   // pair, not OFFSET: successes disappear; conflicting originals stay pending.
   if(scanning.has(agent))return
   scanning.add(agent)
   try{
    const last=cursors.get(agent),after=last?.generation===generation?last:undefined
    const pending=ctx.cluskitDb.readTx(d=>{
     const sql="SELECT draft_id,created_at FROM benchmark_plan_previews WHERE "+assistantObjectScopeSql('task','task_id')+" AND generation=? AND presented_at IS NULL"
     const order=" ORDER BY created_at,draft_id LIMIT 16"
     const page=after?d.prepare(sql+" AND (created_at,draft_id)>(?,?)"+order).all(agent.id,generation,after.createdAt,after.draftId):[]
     return page.length?page:d.prepare(sql+order).all(agent.id,generation)
    })
    for(const row of pending){
     const draftId=String(row.draft_id)
     cursors.set(agent,{generation,createdAt:Number(row.created_at),draftId})
     if(inFlight.has(draftId)||(retryAt.get(draftId)??0)>Date.now())continue
     try{await offer({sessionId:agent.id,action:'cluskit.benchmark.preview',draftId});return}
     catch(error){
      retryAt.set(draftId,Date.now()+30000)
      if(!(error instanceof Error)||!['card_origin_unverified','benchmark_draft_unavailable'].includes(error.message)||
       agent.status!=='idle'||agent.inbox.nextTurn.length||agent.inbox.nextStep.length)return
     }
    }
   }finally{scanning.delete(agent)}
  },
 }
}
