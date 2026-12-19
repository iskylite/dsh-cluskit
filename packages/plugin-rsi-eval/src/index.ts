import {join,isAbsolute,normalize} from 'node:path'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId,SessionLogOffset} from '@deepseek-ai/dsh-session'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-session-query'
import {currentAssistantIn,assertAssistantDisplayIn,assertLogicalSourceIn,assertTaskAssistantIn,assertMaterialAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {Memories,extractMemorySource,type MemorySourceReader} from './memories.ts'
import {receiptText} from './receipt-preview.ts'
import {externalReview} from './external-review.ts'
import {listMessageFeedback,recordMessageFeedback,type RecordFeedbackRequest} from './message-feedback.ts'
export type {FeedbackRating,RsiMessageFeedback} from './message-feedback.ts'
import {readReceiptOriginal} from './accepted-receipt.ts'
import {WorkspaceIO,publicationCheck,reconciliationRefIn} from './workspace-io.ts'
export type {PublicationCheck} from './workspace-io.ts'
import {materialWorkspaceSourceIn,materialWorkspacePath,sessionWorkspaceRoot} from './material-source.ts'
import {SkillImports} from './skill-import.ts'
import {installReplay} from './replay-host.ts'
import {installManifest} from './context-manifest.ts'
import {installLatestTitle} from './latest-title.ts'
import type {WorkerRunRef} from './worker-manifest.ts'
import {assertSignedSkillCurrentIn,type ReplayEval} from './replay-eval.ts'
import {assertSkillBody} from './skill-contract.ts'
import {readWorkerSkillIn,registerSkillActionGuard} from './worker-skills.ts'
export {registerSkillActionGuard} from './worker-skills.ts'
export {bindExperienceOwner,startExperienceConsumer} from './replay-host.ts'
export {resolvePolicyOutputReserve} from './policy-output-reserve.ts'
export {PrivateCompaction,bindPrivateCompaction} from './native-compaction.ts'
export {assembleWorkingContext,type WorkingContextInput,type UModelAssetSummary,type RecentNodeActivityItem,type WorkingContextManifest,type AssembledWorkingContext} from './working-context.ts'
export {
 skillComparisonIn,computeSkillDigest,normalizeMcpOfficialSkill,createLocalSkillOverlay,evaluateSkillOverlayDrift,evaluateMultiFileSkillEnablement,
 type McpOfficialSkillRecord,type LocalSkillOverlayRecord,type SkillOverlayStatus,type SkillBundleFileEntry,type SkillEnableEligibility,
} from './skill-overlay.ts'
export const name='cluskit-rsi-eval'
export const inject=['cluskitDb','sessions','systemPrompt','llm','typert','sessionQuery']
const id=(s:unknown):s is string=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=250&&!/[\x00-\x1f\x7f]/.test(s)
const num=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=1
const ids=(v:unknown,n:number):v is string[]=>Array.isArray(v)&&v.length<=n&&v.every(id)&&new Set(v).size===v.length
function only<T>(v:unknown,...keys:string[]):T{
 if(!v||typeof v!=='object'||Array.isArray(v)||![null,Object.prototype].includes(Object.getPrototypeOf(v))||Object.keys(v).some(k=>!keys.includes(k)))throw Error('invalid_rsi_request')
 return v as T
}
export class RsiEval {
 readonly skills:SkillImports;readonly memories:Memories
 constructor(readonly store:OpsStore,readonly replay:ReplayEval,source:MemorySourceReader,readonly manifest:ReturnType<typeof installManifest>,private readonly workspaceFor:(id:string)=>WorkspaceIO,
  private readonly historicalWorkspaceFor:(id:string)=>Promise<WorkspaceIO>=async id=>workspaceFor(id)){
  this.skills=new SkillImports(store);this.memories=new Memories(store,source)
 }
 readonly reconciliationRefIn=reconciliationRefIn
 // Internal only. Called with the live host context, never a serialized principal.
 receiptOriginal(ctx:Pick<Context,'invocation'>,selection:Parameters<typeof readReceiptOriginal>[2]){
  return readReceiptOriginal(ctx,this.store,selection)
 }
 previewReceipt(ctx:Pick<Context,'invocation'>,target:{sessionId:string;taskId:string},selection:unknown,offset=0,download=false){
  try{
   if(!selection||typeof selection!=='object'||Array.isArray(selection)||
      ![Object.prototype,null].includes(Object.getPrototypeOf(selection))||'taskId' in selection||'sessionId' in selection)throw Error()
   const ref={...selection,...target} as Parameters<typeof readReceiptOriginal>[2]
   return receiptText(this.receiptOriginal(ctx,ref),ref.sha256,ref.kind,offset,download)
  }catch{throw Error('receipt_preview_unavailable')}
 }
 get workspace(){return this.workspaceFor(this.assistant())}
 assistant(){const s=this.store.readTx(currentAssistantIn)?.displaySessionId;if(!s)throw Error('assistant_session_required');return s}
 async workspaceForTask(taskId:string){
  const source=this.store.readTx(tx=>{const sid=this.assistantIn(tx);return String(assertTaskAssistantIn(tx,sid,taskId).session_id)})
  return this.historicalWorkspaceFor(source)
 }
 private assistantIn(tx:Parameters<Parameters<OpsStore['readTx']>[0]>[0]){const sid=currentAssistantIn(tx)?.displaySessionId;if(!sid)throw Error('assistant_session_required');assertAssistantDisplayIn(tx,sid);return sid}
 async workspaceForPublication(publicationId:string){
  const source=this.store.readTx(tx=>{
   const sid=this.assistantIn(tx),p=tx.prepare('SELECT p.task_id,b.session_id FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id WHERE p.id=?').get(publicationId)
   if(!p)throw Error('workspace_publication_unavailable')
   const task=assertTaskAssistantIn(tx,sid,String(p.task_id))
   if(task.session_id!==p.session_id)throw Error('workspace_publication_unavailable')
   return String(task.session_id)
  })
  return this.historicalWorkspaceFor(source)
 }
 async workspaceForMaterial(materialId:string,sourceSessionId=this.assistant()){
  const scope=this.store.readTx(tx=>{assertLogicalSourceIn(tx,sourceSessionId);const material=assertMaterialAssistantIn(tx,sourceSessionId,materialId);return {source:String(material.session_id),root:materialWorkspaceSourceIn(tx,material)}})
  return scope.root?new WorkspaceIO(this.store,materialWorkspacePath(scope.root)):this.historicalWorkspaceFor(scope.source)
 }
 async readMaterialChunk(q:Omit<Parameters<WorkspaceIO['readMaterialChunk']>[0],'sessionId'>){
  const sessionId=this.assistant(),io=await this.workspaceForMaterial(q.materialId,sessionId)
  return io.readMaterialChunk({...q,sessionId})
 }
 async readWorkerMaterial(ref:WorkerRunRef,q:{materialId:string;offset?:number;limit?:number}){
  if(!id(q.materialId)||!Number.isSafeInteger(q.offset??0)||(q.offset??0)<0||!num(q.limit??32768)||(q.limit??32768)>32768)throw Error('invalid_worker_material_chunk')
  const proof=this.manifest.workerContext(ref)
  const allowed=proof.refs.find(row=>row.materialId===q.materialId)
  if(!allowed)throw Error('worker_material_scope_denied')
  const io=await this.workspaceForMaterial(q.materialId,proof.input.sourceSessionId)
  const result=await io.readRedactedMaterialChunk({sessionId:proof.input.sourceSessionId,
   materialId:q.materialId,offset:q.offset??0,limit:q.limit??8192})
  const current=this.manifest.workerContext(ref)
  if(current.digest!==proof.digest||result.sha256!==allowed.sha256||result.sizeBytes!==allowed.sizeBytes)throw Error('worker_material_source_changed')
  return result
 }
 readWorkerSkill(ref:WorkerRunRef,q:{skillId:string;offset?:number;limit?:number}){
  const proof=this.manifest.workerContext(ref)
  return this.store.readTx(tx=>readWorkerSkillIn(tx,ref,proof.input.sourceSessionId,proof.skills,q))
 }
 async bindSkill(q:{skillId:string;version:number;revision:number;enabled:boolean}){
  const s=this.assistant();if(!id(q.skillId)||!num(q.version)||!num(q.revision)||typeof q.enabled!=='boolean')throw Error('invalid_skill_binding')
  if(q.enabled)this.store.readTx(tx=>assertSkillBody(tx.prepare('SELECT instructions FROM skill_bundles WHERE skill_id=? AND version=?').get(q.skillId,q.version)?.instructions))
  if(q.enabled&&this.store.readTx(tx=>tx.prepare('SELECT source_kind FROM skill_bundles WHERE skill_id=? AND version=?').get(q.skillId,q.version)?.source_kind)==='rsi_proposal')await this.replay.repairProjection(q)
  this.store.writeTx(tx=>{
   if(tx.prepare('SELECT recovery_quarantine q FROM runtime_state').get()?.q!==0)throw Error('recovery_quarantine')
   const row=tx.prepare('SELECT * FROM skill_bundles WHERE skill_id=? AND version=?').get(q.skillId,q.version)
   if(row?.revision!==q.revision)throw Error('skill_revision_conflict')
   if(!q.enabled){
    const assistant=assertAssistantDisplayIn(tx,s)
    tx.prepare(`DELETE FROM rsi_session_skills WHERE skill_id=? AND version=? AND session_id IN
     (SELECT session_id FROM assistant_session_members WHERE assistant_id=?)`).run(q.skillId,q.version,assistant.assistantId)
    tx.prepare(`UPDATE rsi_context_selections SET state='rejected',reason='worker_skill_withdrawn' WHERE
     json_extract(refs_json,'$.workerRunId') IS NOT NULL AND EXISTS(SELECT 1 FROM json_each(refs_json,'$.skills') j
      WHERE json_extract(j.value,'$.skillId')=?) AND task_id IN (SELECT task_id FROM assistant_task_owners WHERE assistant_id=?)`)
     .run(q.skillId,assistant.assistantId)
    return
   }
   assertSkillBody(row.instructions)
   if(row.review_state!=='active'||!row.approved_at)throw Error('approved_skill_required')
   // The async projection check is not authority to bind after a withdrawal.
   assertSignedSkillCurrentIn(tx,q.skillId,q.version)
   tx.prepare('INSERT INTO rsi_session_skills VALUES(?,?,?,?,?) ON CONFLICT(session_id,skill_id) DO UPDATE SET version=excluded.version,skill_revision=excluded.skill_revision,bound_at=excluded.bound_at')
   .run(s,q.skillId,q.version,q.revision,Date.now())
  });return {enabled:q.enabled}
 }
 bindTurnInputs(q:{turn:number;taskId?:string;objectRefs?:string[];materialIds?:string[]}){
  const s=this.assistant()
  if(!num(q.turn)||(q.taskId!==undefined&&!id(q.taskId))||!ids(q.objectRefs??[],32)||!ids(q.materialIds??[],4))throw Error('invalid_turn_input')
  return this.store.writeTx(tx=>{
   const state=tx.prepare('SELECT recovery_quarantine q FROM runtime_state').get()
   if(state?.q!==0)throw Error('recovery_quarantine')
   if(tx.prepare('SELECT 1 FROM rsi_context_selections WHERE session_id=? AND turn=?').get(s,q.turn))throw Error('turn_already_selected')
   const bound=tx.prepare('SELECT task_id FROM task_turns WHERE session_id=? AND turn=?').get(s,q.turn)?.task_id
   if((bound??null)!==(q.taskId??null))throw Error('turn_task_mismatch')
   for(const m of q.materialIds??[])assertMaterialAssistantIn(tx,s,m)
   tx.prepare('INSERT INTO rsi_turn_inputs VALUES(?,?,?,?,?,?) ON CONFLICT(session_id,turn) DO UPDATE SET object_refs_json=excluded.object_refs_json,material_ids_json=excluded.material_ids_json').run(s,q.turn,q.taskId??null,JSON.stringify(q.objectRefs??[]),JSON.stringify(q.materialIds??[]),Date.now())
   return {turn:q.turn}
  })
 }
}
declare module '@deepseek-ai/cordis' {interface Context {rsiEval:RsiEval;cluskitRsiRemote:RsiRemote}}
export class RsiRemote extends TypertRemoteService{
 static inject=['rsiEval','typert']
 constructor(ctx:Context){super(ctx,'cluskitRsiRemote',{namespace:'cluskit.rsi'})}
 private owner(){if(this.ctx.invocation?.peer.principal.kind!=='owner')throw Error('rsi_owner_required');return this.ctx.rsiEval}
 previewImport(q:unknown){return this.owner().skills.previewImport(only(q,'bundlePayload','scopes'))}
 commitImportDraft(q:unknown){return this.owner().skills.commitImportDraft(only(q,'bundlePayload','selections','requestKey'))}
 listBundles(q:unknown){const s=this.owner();only(q);return s.skills.listBundles()}
 bundleDetail(q:unknown){return this.owner().skills.bundleDetail(only(q,'skillId','version'))}
 readBundleFile(q:unknown){return this.owner().skills.readBundleFile(only(q,'skillId','version','path'))}
 bindSkill(q:unknown){return this.owner().bindSkill(only(q,'skillId','version','revision','enabled'))}
 bindTurnInputs(q:unknown){return this.owner().bindTurnInputs(only(q,'turn','taskId','objectRefs','materialIds'))}
 listMemories(q:unknown){return this.owner().memories.list(only(q,'limit','cursor'))}
 createMemory(q:unknown){const s=this.owner();return s.memories.create(only(q,'requestKey','sourceConversationId','sourceMessageSeq','activate','title','content','scopeKind','scopeValue','objectRefs','parsers'),s.assistant())}
 editMemory(q:unknown){return this.owner().memories.edit(only(q,'memoryId','expectedRevision','requestKey','title','content','scopeKind','scopeValue','objectRefs','parsers'))}
 pinMemory(q:unknown){return this.owner().memories.pin(only(q,'memoryId','expectedRevision','requestKey','pinned'))}
 revokeMemory(q:unknown){return this.owner().memories.revoke(only(q,'memoryId','expectedRevision','requestKey'))}
 reviewMemory(q:unknown){return this.owner().memories.review(only(q,'memoryId','expectedRevision','requestKey','reason'))}
 memorySource(q:unknown){const s=this.owner();return s.memories.sourceExcerpt(only(q,'memoryId','revision'),s.assistant())}
 getEvalPolicy(q:unknown){const s=this.owner();only(q);return s.replay.getEvalPolicy()}
 bindEvalPolicy(q:unknown){return this.owner().replay.bindEvalPolicy(only(q,'provider','model','reasoningEffort','revision'))}
 freezeSuite(q:unknown){return this.owner().replay.freezeSuite(only(q,'suiteId','cases'))}
 listCorrectionSources(q:unknown){
   const svc=this.owner()
   return svc.replay.listCorrectionSources(only(q,'sessionId','taskId','limit','before'),this.ctx.invocation?.peer.principal.kind)
 }
 markCorrection(q:unknown){
   const svc=this.owner()
   return svc.replay.markCorrection(only(q,'taskId','assistantMessageId','projectionId','correction','counterArtifactId'),this.ctx.invocation?.peer.principal.kind)
 }
 async recordFeedback(q:unknown){
   const svc=this.owner()
   const req=only<RecordFeedbackRequest>(q,'messageId','rating','note','taskId','projectionId','excerpt')
   let candidateId:string|null=null
   if(req.rating==='correction'&&req.taskId&&req.note?.trim()){
    try{
     const res=await svc.replay.markCorrection({taskId:req.taskId,assistantMessageId:req.messageId,...(req.projectionId?{projectionId:req.projectionId}:{}),correction:req.note.trim()},this.ctx.invocation?.peer.principal.kind)
     candidateId=res.candidateId
    }catch{/* Non-task or unprojected replies still record cleanly as local RSI feedback material. */}
   }
   return recordMessageFeedback(svc.store,req,candidateId)
 }
 listFeedback(q:unknown){
   const svc=this.owner()
   const req=only<{limit?:number}>(q,'limit')
   return listMessageFeedback(svc.store,req.limit)
 }
 createImportProposal(q:unknown){return this.owner().replay.createImportProposal(only(q,'skillId','version','revision','sourceSha256','suiteId','expectedPolicyRevision'))}
 createProposal(q:unknown){return this.owner().replay.createProposal(only(q,'candidateId','skillId','draftMarkdown','suiteId','expectedPolicyRevision'))}
 listReplay(q:unknown){const s=this.owner();only(q);return s.replay.listReplay()}
 getReplayReport(q:unknown){return this.owner().replay.getReplayReport(only(q,'proposalId'))}
 runReplay(q:unknown){return this.owner().replay.runReplay(only(q,'proposalId','revision'))}
 signProposal(q:unknown){return this.owner().replay.signProposal(only(q,'proposalId','revision','reviewDigest'))}
 rollbackOrDisable(q:unknown){return this.owner().replay.rollbackOrDisable(only(q,'skillId','version','revision','restoreVersion'))}
 clearStale(q:unknown){return this.owner().replay.clearStale(only(q,'skillId','version','revision','proposalId','proposalRevision','reviewDigest'))}
 admitMaterial(q:unknown){const s=this.owner();return s.workspace.admitMaterial({...only<Omit<Parameters<WorkspaceIO['admitMaterial']>[0],'sessionId'>>(q,'relPath','expectedSha256','requestKey'),sessionId:s.assistant()})}
 readMaterialChunk(q:unknown){return this.owner().readMaterialChunk(only(q,'materialId','offset','limit'))}
 prepareExternalReview(q:unknown){return externalReview(this.ctx,this.owner().store,'preview',q)}
 confirmExternalReview(q:unknown){return externalReview(this.ctx,this.owner().store,'confirm',q)}
 decideExternalReview(q:unknown){return externalReview(this.ctx,this.owner().store,'decide',q)}
 async stageArtifact(q:unknown){
  const s=this.owner(),sessionId=s.assistant()
  const request=only<Omit<Parameters<WorkspaceIO['stageArtifact']>[0],'sessionId'>>(q,'taskId','expectedRevision','filename','text','reportRef','requestKey')
  const workspace=await s.workspaceForTask(request.taskId)
  return workspace.stageArtifact({...request,sessionId} as Parameters<WorkspaceIO['stageArtifact']>[0],this.ctx)
 }
 async previewPublication(q:unknown){const s=this.owner(),request=only<Omit<Parameters<WorkspaceIO['previewPublication']>[0],'sessionId'>>(q,'taskId','expectedRevision','artifactId','targetRelPath','requestKey'),sessionId=s.assistant();return (await s.workspaceForTask(request.taskId)).previewPublication({...request,sessionId})}
 async confirmPublication(q:unknown){const s=this.owner(),request=only<Omit<Parameters<WorkspaceIO['confirmPublication']>[0],'sessionId'>>(q,'publicationId','previewDigest','expectedOldSha256'),sessionId=s.assistant();return (await s.workspaceForPublication(request.publicationId)).confirmPublication({...request,sessionId})}
 async rejectPublication(q:unknown){const s=this.owner(),request=only<Omit<Parameters<WorkspaceIO['rejectPublication']>[0],'sessionId'>>(q,'publicationId','previewDigest'),sessionId=s.assistant();return (await s.workspaceForPublication(request.publicationId)).rejectPublication({...request,sessionId})}
 async reconcilePublication(q:unknown){
  const s=this.owner(),request=publicationCheck(q)
  const workspace=await s.workspaceForPublication(request.publicationId)
  return workspace.reconcilePublication(this.ctx,request)
 }
 async verifyAcceptance(q:unknown){const s=this.owner(),request=only<Omit<Parameters<WorkspaceIO['verifyAcceptance']>[0],'sessionId'>>(q,'taskId','expectedRevision','publicationIds','requestKey','note'),sessionId=s.assistant();return (await s.workspaceForTask(request.taskId)).verifyAcceptance({...request,sessionId})}
 manifest(q:unknown){const s=this.owner(),{turn}=only<{turn:number}>(q,'turn');if(!num(turn))throw Error('invalid_turn');return s.manifest.selectionFor(s.assistant(),turn)}
}
export async function apply(ctx:Context,config:{customTitleProvider?:boolean}={}){
 const home=resolveDshHome()
 const reader:MemorySourceReader=async(session,seq)=>{
  const id=SessionId(session),live=ctx.sessions.get(id)
  if(live)return extractMemorySource(session,seq,await live.readEvents(SessionLogOffset(seq),SessionLogOffset(seq+1)),live.inheritedEventCount)
  const snapshot=await ctx.sessionQuery.readSession(id)
  return extractMemorySource(session,seq,snapshot.events.filter(e=>e.seq===seq),snapshot.inheritedEventCount)
 }
 // Use the same authority as the native Files pane. Never reinterpret a remote
 // environment or a caller-supplied string as a local workspace.
 const rootFor=(sid:string)=>{
  const session=ctx.sessions.get(SessionId(sid)),dirs=ctx.get('workingDirectory')
  if(!session||!dirs||dirs.host(session))throw Error('local_session_workspace_unavailable')
  const root=dirs.get(session)
  if(!isAbsolute(root)||normalize(root)!==root||root==='/')throw Error('invalid_workspace_root')
  return root
 }
 const workspaces=new Map<string,WorkspaceIO>()
 const workspaceFor=(sid:string)=>{
  const dir=rootFor(sid),key=JSON.stringify([sid,dir])
  let io=workspaces.get(key)
  if(!io){io=new WorkspaceIO(ctx.cluskitDb,dir,Date.now,()=>{try{return rootFor(sid)===dir}catch{return false}});workspaces.set(key,io)}
  return io
 }
 const historicalWorkspaceFor=async(sid:string)=>{
  ctx.cluskitDb.readTx(tx=>assertLogicalSourceIn(tx,sid))
  if(ctx.sessions.get(SessionId(sid)))return workspaceFor(sid)
  const saved=await ctx.sessionQuery.readSession(SessionId(sid))
  const dir=sessionWorkspaceRoot(saved,ctx.get('workingDirectory')?.defaultDirectory)
  ctx.cluskitDb.readTx(tx=>assertLogicalSourceIn(tx,sid))
  return new WorkspaceIO(ctx.cluskitDb,dir,Date.now,()=>{
   try{const live=ctx.sessions.get(SessionId(sid));return !live||rootFor(sid)===dir}catch{return false}
  })
 }
 ctx.effect(()=>()=>workspaces.clear())
 const ownSessionTitle=config.customTitleProvider===true
 const manifest=installManifest(ctx,s=>join(rootFor(s.id),'materials'),{ownSessionTitle})
 ctx.effect(()=>registerSkillActionGuard(ctx.cluskitDb))
 if(ownSessionTitle)installLatestTitle(ctx)
 const replay=installReplay(ctx,join(home,'cluskit','skills-private'),manifest.guardPolicyEvaluation,manifest.supportsPolicyRoute)
 ctx.provide('rsiEval',new RsiEval(ctx.cluskitDb,replay,reader,manifest,workspaceFor,historicalWorkspaceFor))
 const pkg='@cluskit/plugin-rsi-eval',codec={mode:'src-json'} as const
 const methods=['previewImport','commitImportDraft','listBundles','bundleDetail','readBundleFile','bindSkill','bindTurnInputs','listMemories','createMemory','editMemory','pinMemory','revokeMemory','reviewMemory','memorySource','getEvalPolicy','bindEvalPolicy','freezeSuite','listCorrectionSources','markCorrection','recordFeedback','listFeedback','createImportProposal','createProposal','listReplay','getReplayReport','runReplay','signProposal','rollbackOrDisable','clearStale','admitMaterial','readMaterialChunk','stageArtifact','prepareExternalReview','confirmExternalReview','decideExternalReview','previewPublication','confirmPublication','rejectPublication','reconcilePublication','verifyAcceptance','manifest']
 ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:methods.map(method=>({id:pkg+'#cluskit.rsi/'+method,service:'cluskitRsiRemote',namespace:'cluskit.rsi',method,invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}))})
 await ctx.plugin(RsiRemote)
}
