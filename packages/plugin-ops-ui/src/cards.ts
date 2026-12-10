import {AsyncLocalStorage} from 'node:async_hooks'
import {createCipheriv,createDecipheriv,createHmac,createHash,randomBytes,timingSafeEqual} from 'node:crypto'
import {constants,closeSync,fstatSync,openSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import type {ActionCardDecision,ActionCardFields,ActionCardProposal,ActionCardResult} from '@deepseek-ai/dsh-action-cards'
import type {Agent} from '@deepseek-ai/dsh-agent'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {createAssistantMessage,createUserMessage,freezeMessage,MessageId} from '@deepseek-ai/dsh-llm'
import {SessionId} from '@deepseek-ai/dsh-session'
import {z} from 'zod'
import {fields,id} from './contract.ts'
import {actOnCard,cardAuthority,cardSnapshot,kinds,makeProof,proof,type CardAction,type Proof,type CardView} from './cards-domains.ts'

declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap {
 'cluskit-card-offer':{kind:'cluskit-card-offer'}
}}
const details=z.strictObject({receipt:z.string().min(40).max(50_000).regex(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/u)})
const body=z.strictObject({schema:z.literal(1),session:z.string(),turn:z.number().int().positive(),cardId:z.string(),
 generation:z.number().int().nonnegative(),proof})
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
function instanceKey(){
 const fd=openSync(join(resolveDshHome(),'cluskit','instance.key'),constants.O_RDONLY|constants.O_NOFOLLOW)
 try{
  const s=fstatSync(fd)
  if(!s.isFile()||s.size!==32||(s.mode&0o077)!==0||process.getuid&&s.uid!==process.getuid())throw Error('card_key_unavailable')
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
const refuse=(reason:string):ActionCardResult=>({status:'refused',reason})
const openPhases=['refreshed','applied_tool','revising'] as const
const closedDecision=(d:ActionCardDecision|undefined)=>d&&!openPhases.some(s=>s===d.phase)?d:undefined
function rootAgent(agent:Agent){
 if(agent.id!==agent.session.id||agent.session.header.origin||agent.session.header.parentSession||agent.session.header.isSeeded||agent.session.inheritedEventCount!==0)
  throw Error('card_scope_denied')
}
type Offer={generation:number;proof:Proof;settle:(id:string)=>void}
export function installOpsCards(ctx:Context){
 const queued=new Map<string,Offer>()
 const key=()=>instanceKey()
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
  const v=checkCard(key(),session,p)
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
   const v=checkCard(key(),agent.session.id,p)
   cardAuthority(ctx,agent.session.id)
   if(closedDecision(ctx.actionCards.view(agent.session).decisions[p.cardId]))return
   const result=await cardSnapshot(ctx,agent.session.id,v.proof,v.generation,digest)
   if(result.state==='settled'||result.state==='expired')record(agent,p,result.state)
   if(result.state==='unavailable')throw Error('card_unavailable')
  },
  async act(agent,p,verb,payload){
   try{
    requireCard(agent,p)
    const v=checkCard(key(),agent.session.id,p)
    const closed=closedDecision(ctx.actionCards.view(agent.session).decisions[p.cardId])
    if(closed)return {status:'settled',decision:closed}
    const q=await cardSnapshot(ctx,agent.session.id,v.proof,v.generation,digest)
    if(q.state!=='open'||!q.actions.includes(verb))return refuse('unavailable')
    const live=cardAuthority(ctx,agent.session.id)
    if(live.quarantined||live.generation!==v.generation)return refuse('unavailable')
    const result=await actOnCard(ctx,agent.session.id,v.proof,verb,payload,q,'card:'+digest([v.session,v.cardId,verb]),v.generation)
    const phase=v.proof.action==='cluskit.mcp.tool_review'&&result==='applied'?'applied_tool':result
    const d=record(agent,p,phase)
    return {status:'settled',decision:d}
   }catch{return refuse('unavailable')}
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
  if(state.quarantined||state.generation!==q.generation)return {kind:'enter',messages:[]}
  signal.throwIfAborted()
  const seed=createAssistantMessage({content:[],source:{provider:'cluskit-runtime',model:'deterministic-card'}})
  const srcInput=q.proof.action==='cluskit.benchmark.preview'?q.proof.input:null
  const stableId=srcInput&&'draftId'in srcInput?MessageId(srcInput.draftId):seed.id
  const existing=ctx.actionCards.view(agent.session).proposals[stableId]
  if(existing){
   const prior=checkCard(key(),agent.session.id,existing)
   if(prior.generation!==q.generation||digest(prior.proof)!==digest(q.proof))throw Error('card_origin_unverified')
   q.settle(stableId);return {kind:'enter',messages:[]}
  }
  const token=sealCard(key(),{schema:1,cardId:stableId,turn,session:agent.session.id,generation:q.generation,proof:q.proof})
  const kind=kinds[q.proof.action]
  const fields={action:q.proof.action,title:kind.title,brief:kind.brief,details:token}
  const fence=`${kind.brief}\n\n\x60\x60\x60action-card\n${JSON.stringify(fields)}\n\x60\x60\x60\n`
  const message=freezeMessage({...seed,id:stableId,content:[{type:'text',text:fence}]})
  agent.session.append('step/start',{turn,step})
  try{agent.session.append('assistant/message',{message,stream:[],turn,step},{surfaceOp:'append'})}
  finally{agent.session.append('step/end',{turn,step})}
  q.settle(message.id)
  return {kind:'enter',messages:[]}
 },{prepend:true})
 const inFlight=new Set<string>(),retryAt=new Map<string,number>()
 async function offer(input:unknown){
   if(typeof input!=='object'||input===null||Array.isArray(input))throw Error('invalid_ops_card_request')
   const {sessionId:raw,action:a,...request}=input as Record<string,unknown>
   const session=id(raw)
   if(typeof a!=='string'||!Object.hasOwn(kinds,a))throw Error('invalid_ops_card_request')
   const draftId=a==='cluskit.benchmark.preview'&&typeof request.draftId==='string'?request.draftId:undefined
   if(draftId&&inFlight.has(draftId))throw Error('card_offer_busy')
   if(draftId)inFlight.add(draftId)
   const mark=(cardId:string)=>{
    if(draftId){ctx.cluskitDb.writeTx(d=>d.prepare('UPDATE benchmark_plan_previews SET presented_at=? WHERE draft_id=? AND session_id=? AND presented_at IS NULL').run(Date.now(),draftId,session));retryAt.delete(draftId)}
    return {cardId}
   }
   try{
   const {generation,quarantined}=cardAuthority(ctx,session);if(quarantined)throw Error('recovery_quarantine')
   if(draftId){
    const s=ctx.sessions.get(SessionId(session))
    const existing=s&&ctx.actionCards.view(s).proposals[draftId]
    if(existing){const v=checkCard(key(),session,existing)
     if(v.generation!==generation||v.proof.action!=='cluskit.benchmark.preview'||!('draftId'in v.proof.input)||v.proof.input.draftId!==draftId)throw Error('card_origin_unverified')
     return mark(existing.cardId)
    }
   }
   const p=await makeProof(ctx,session,a as CardAction,request,digest)
   const v=await cardSnapshot(ctx,session,p,generation,digest)
   if(v.state!=='open'&&!(draftId&&(v.state==='expired'||v.state==='unavailable')))throw Error('card_subject_unavailable')
   // Native editable navigation and actual issuance require normal writer ownership.
   const loaded=await ctx.sessionController.resolveAgent(SessionId(session))
   if('error'in loaded)throw Error('assistant_session_unavailable')
   const {agent}=loaded
   rootAgent(agent)
   if(agent.status!=='idle'||agent.inbox.nextTurn.length>0||agent.inbox.nextStep.length>0)throw Error('assistant_turn_busy')
   const message=createUserMessage({source:{kind:'cluskit-card-offer'},content:[{type:'text',text:'打开已核对的运维事项'}]})
   let settle:(cardId:string)=>void=()=>{}
   const done=new Promise<string>(resolve=>{settle=resolve})
   queued.set(message.id,{generation,proof:p,settle})
   try{
    agent.followup(message)
    const cardId=await Promise.race([done,agent.whenIdle().then(()=>{throw Error('card_offer_not_admitted')})])
    return mark(cardId)
   }finally{queued.delete(message.id)}
   }finally{if(draftId)inFlight.delete(draftId)}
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
    checkCard(key(),session,p)
    if(q.payload!==undefined){
     if(Buffer.byteLength(JSON.stringify(q.payload),'utf8')>16_384)return refuse('unavailable')
     payload=z.record(z.string(),z.json()).parse(q.payload)
    }
   }catch{return refuse('unavailable')}
   return capability.run({session,cardId},()=>ctx.actionCards.act(agent,p.cardId,verb,payload))
  },
  sources(input:unknown){
   const q=fields(input,'sessionId','taskId'),sessionId=id(q.sessionId),taskId=q.taskId===undefined?undefined:id(q.taskId)
   const {generation,quarantined}=cardAuthority(ctx,sessionId)
   if(quarantined)return []
   return ctx.cluskitDb.readTx(d=>{
    const out:Array<{label:string;request:{sessionId:string;action:CardAction;[name:string]:string}}>=[]
    const add=(label:string,action:CardAction,refs:Record<string,string>)=>out.push({label,request:{sessionId,action,...refs}})
    for(const p of d.prepare(`SELECT p.draft_id,t.title FROM benchmark_plan_previews p JOIN tasks t ON t.id=p.task_id
      WHERE p.session_id=? AND p.generation=? AND (? IS NULL OR p.task_id=?) AND NOT EXISTS(SELECT 1 FROM benchmark_runs r WHERE r.task_id=p.task_id)
      ORDER BY p.created_at DESC LIMIT 32`).all(sessionId,generation,taskId??null,taskId??null))
      add('基准测试预演 · '+String(p.title).slice(0,100),'cluskit.benchmark.preview',{draftId:String(p.draft_id)})
    if(taskId){
     if(!d.prepare('SELECT 1 FROM tasks WHERE session_id=? AND id=?').get(sessionId,taskId))throw Error('card_scope_denied')
     if(d.prepare('SELECT 1 FROM benchmark_runs WHERE task_id=?').get(taskId)||d.prepare('SELECT 1 FROM ops_operations WHERE task_id=? AND generation=?').get(taskId,generation))
      add('运维查询与图表','cluskit.chart.metric_view',{taskId})
     for(const r of d.prepare("SELECT b.target_ref,a.display_name FROM benchmark_runs b JOIN ops_assets a ON a.object_ref=b.target_ref WHERE b.task_id=? AND a.kind='pod' ORDER BY b.run_id LIMIT 1").all(taskId))
      add('POD 交付确认 · '+String(r.display_name).slice(0,100),'cluskit.pod.delivery_gate',{taskId,podRef:String(r.target_ref)})
     for(const r of d.prepare(`SELECT p.id,p.target_rel_path FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id
      WHERE p.task_id=? AND b.session_id=? AND b.generation=? AND p.status='pending' AND p.expires_at>? ORDER BY p.created_at DESC LIMIT 12`).all(taskId,sessionId,generation,Date.now()))
      add('成果发布 · '+String(r.target_rel_path).slice(0,100),'cluskit.workspace.publish',{publicationId:String(r.id)})
    }
    for(const r of d.prepare(`SELECT l.lease_id FROM discovery_scan_leases l WHERE l.generation=? AND l.settled_at IS NOT NULL AND l.outcome_unknown=0
      AND l.remote_scan_id IS NOT NULL AND EXISTS(SELECT 1 FROM discovery_candidates c WHERE c.batch_id=l.lease_id AND c.status IN ('ready','conflict'))
      ORDER BY l.settled_at DESC LIMIT 12`).all(generation))
      add('发现候选复核 · '+String(r.lease_id).slice(0,12),'cluskit.discovery.review',{batchId:String(r.lease_id)})
    for(const r of d.prepare("SELECT id,coalesce(display_name,name) AS name FROM mcp_connections WHERE enabled=1 ORDER BY name,id LIMIT 12").all())
     add('MCP 工具审查 · '+String(r.name).slice(0,100),'cluskit.mcp.tool_review',{connectionId:String(r.id)})
    return out
   })
  },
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
    if(closedDecision(old)&&old)
     return {...view,state:old.phase==='expired'||old.phase==='requires_review'?'expired':'settled',actions:[]}
    return view
   }catch{return null} // malformed/foreign Markdown does not become a business card
  },
  offer,
  async flushPending(agent:Agent){
   if(agent.status!=='idle'||agent.inbox.nextTurn.length||agent.inbox.nextStep.length)return
   const {generation,quarantined}=cardAuthority(ctx,agent.id);if(quarantined)return
   const pending=ctx.cluskitDb.readTx(d=>d.prepare("SELECT draft_id FROM benchmark_plan_previews WHERE session_id=? AND generation=? AND presented_at IS NULL ORDER BY created_at,draft_id LIMIT 16").all(agent.id,generation))
   for(const row of pending){
    const draftId=String(row.draft_id)
    if(inFlight.has(draftId)||(retryAt.get(draftId)??0)>Date.now())continue
    try{await offer({sessionId:agent.id,action:'cluskit.benchmark.preview',draftId})}catch{retryAt.set(draftId,Date.now()+30000)}
    break
   }
  },
 }
}
