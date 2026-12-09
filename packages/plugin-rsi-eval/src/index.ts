import {join,isAbsolute,normalize} from 'node:path'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {Context} from '@deepseek-ai/cordis'
import {SessionId,SessionLogOffset} from '@deepseek-ai/dsh-session'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-session-query'
import type {OpsStore} from '@cluskit/plugin-ops-store'
import {Memories,extractMemorySource,type MemorySourceReader} from './memories.ts'
import {WorkspaceIO} from './workspace-io.ts'
import {SkillImports} from './skill-import.ts'
import {installReplay} from './replay-host.ts'
import {installManifest} from './context-manifest.ts'
import {installLatestTitle} from './latest-title.ts'
import type {ReplayEval} from './replay-eval.ts'
export {resolvePolicyOutputReserve} from './policy-output-reserve.ts'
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
 constructor(readonly store:OpsStore,readonly replay:ReplayEval,source:MemorySourceReader,readonly manifest:ReturnType<typeof installManifest>,private readonly workspaceFor:(id:string)=>WorkspaceIO){
  this.skills=new SkillImports(store);this.memories=new Memories(store,source)
 }
 get workspace(){return this.workspaceFor(this.assistant())}
 assistant(){const s=this.store.readTx(tx=>tx.prepare('SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1').get()?.assistant_session_id);if(typeof s!=='string')throw Error('assistant_session_required');return s}
 async bindSkill(q:{skillId:string;version:number;revision:number;enabled:boolean}){
  const s=this.assistant();if(!id(q.skillId)||!num(q.version)||!num(q.revision)||typeof q.enabled!=='boolean')throw Error('invalid_skill_binding')
  if(q.enabled&&this.store.readTx(tx=>tx.prepare('SELECT source_kind FROM skill_bundles WHERE skill_id=? AND version=?').get(q.skillId,q.version)?.source_kind)==='rsi_proposal')await this.replay.repairProjection(q)
  this.store.writeTx(tx=>{
   if(tx.prepare('SELECT recovery_quarantine q FROM runtime_state').get()?.q!==0)throw Error('recovery_quarantine')
   const row=tx.prepare('SELECT * FROM skill_bundles WHERE skill_id=? AND version=?').get(q.skillId,q.version)
   if(row?.revision!==q.revision)throw Error('skill_revision_conflict')
   if(!q.enabled){tx.prepare('DELETE FROM rsi_session_skills WHERE session_id=? AND skill_id=? AND version=?').run(s,q.skillId,q.version);return}
   if(row.review_state!=='active'||!row.approved_at)throw Error('approved_skill_required')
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
   for(const m of q.materialIds??[])if(!tx.prepare('SELECT 1 FROM materials WHERE session_id=? AND material_id=?').get(s,m))throw Error('material_scope_denied')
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
 markCorrection(q:unknown){return this.owner().replay.markCorrection(only(q,'taskId','assistantMessageId','correction','counterArtifactId'))}
 createProposal(q:unknown){return this.owner().replay.createProposal(only(q,'candidateId','skillId','draftMarkdown','suiteId','expectedPolicyRevision'))}
 listReplay(q:unknown){const s=this.owner();only(q);return s.replay.listReplay()}
 getReplayReport(q:unknown){return this.owner().replay.getReplayReport(only(q,'proposalId'))}
 runReplay(q:unknown){return this.owner().replay.runReplay(only(q,'proposalId','revision'))}
 signProposal(q:unknown){return this.owner().replay.signProposal(only(q,'proposalId','revision'))}
 rollbackOrDisable(q:unknown){return this.owner().replay.rollbackOrDisable(only(q,'skillId','version','revision','restoreVersion'))}
 clearStale(q:unknown){return this.owner().replay.clearStale(only(q,'skillId','version','revision','proposalId','proposalRevision'))}
 admitMaterial(q:unknown){const s=this.owner();return s.workspace.admitMaterial({...only<Omit<Parameters<WorkspaceIO['admitMaterial']>[0],'sessionId'>>(q,'relPath','expectedSha256','requestKey'),sessionId:s.assistant()})}
 readMaterialChunk(q:unknown){const s=this.owner();return s.workspace.readMaterialChunk({...only<Omit<Parameters<WorkspaceIO['readMaterialChunk']>[0],'sessionId'>>(q,'materialId','offset','limit'),sessionId:s.assistant()})}
 stageArtifact(q:unknown){const s=this.owner();return s.workspace.stageArtifact({...only<Omit<Parameters<WorkspaceIO['stageArtifact']>[0],'sessionId'>>(q,'taskId','expectedRevision','filename','text','requestKey'),sessionId:s.assistant()})}
 previewPublication(q:unknown){const s=this.owner();return s.workspace.previewPublication({...only<Omit<Parameters<WorkspaceIO['previewPublication']>[0],'sessionId'>>(q,'taskId','expectedRevision','artifactId','targetRelPath','requestKey'),sessionId:s.assistant()})}
 confirmPublication(q:unknown){const s=this.owner();return s.workspace.confirmPublication({...only<Omit<Parameters<WorkspaceIO['confirmPublication']>[0],'sessionId'>>(q,'publicationId','previewDigest','expectedOldSha256'),sessionId:s.assistant()})}
 rejectPublication(q:unknown){const s=this.owner();return s.workspace.rejectPublication({...only<Omit<Parameters<WorkspaceIO['rejectPublication']>[0],'sessionId'>>(q,'publicationId','previewDigest'),sessionId:s.assistant()})}
 reconcilePublication(q:unknown){const s=this.owner();return s.workspace.reconcilePublication({...only<Omit<Parameters<WorkspaceIO['reconcilePublication']>[0],'sessionId'>>(q,'publicationId'),sessionId:s.assistant()})}
 verifyAcceptance(q:unknown){const s=this.owner();return s.workspace.verifyAcceptance({...only<Omit<Parameters<WorkspaceIO['verifyAcceptance']>[0],'sessionId'>>(q,'taskId','expectedRevision','publicationIds','requestKey','note'),sessionId:s.assistant()})}
 manifest(q:unknown){const s=this.owner(),{turn}=only<{turn:number}>(q,'turn');if(!num(turn))throw Error('invalid_turn');return s.manifest.selectionFor(s.assistant(),turn)}
}
export async function apply(ctx:Context){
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
  if(!session||!dirs||dirs.environment(session))throw Error('local_session_workspace_unavailable')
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
 ctx.effect(()=>()=>workspaces.clear())
 const manifest=installManifest(ctx,s=>join(rootFor(s.id),'materials'))
 installLatestTitle(ctx)
 const replay=installReplay(ctx,join(home,'cluskit','skills-private'),manifest.guardPolicyEvaluation)
 ctx.provide('rsiEval',new RsiEval(ctx.cluskitDb,replay,reader,manifest,workspaceFor))
 const pkg='@cluskit/plugin-rsi-eval',codec={mode:'src-json'} as const
 const methods=['previewImport','commitImportDraft','listBundles','bundleDetail','readBundleFile','bindSkill','bindTurnInputs','listMemories','createMemory','editMemory','pinMemory','revokeMemory','reviewMemory','memorySource','getEvalPolicy','bindEvalPolicy','freezeSuite','markCorrection','createProposal','listReplay','getReplayReport','runReplay','signProposal','rollbackOrDisable','clearStale','admitMaterial','readMaterialChunk','stageArtifact','previewPublication','confirmPublication','rejectPublication','reconcilePublication','verifyAcceptance','manifest']
 ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:methods.map(method=>({id:pkg+'#cluskit.rsi/'+method,service:'cluskitRsiRemote',namespace:'cluskit.rsi',method,invocation:{kind:'direct'},parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec}))})
 await ctx.plugin(RsiRemote)
}
