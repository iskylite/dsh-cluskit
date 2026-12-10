import type {Context} from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-cluskit-ops'
import {TaskControl,type OpsStore} from '@cluskit/plugin-ops-store'
import {createHash} from 'node:crypto'
import {assertAssistant,assertNotQuarantined} from './policy.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Resolver=Context['cluskitOps']['revisions']['resolveProposal']
type Bound=ReturnType<Resolver>
type Admission=Parameters<Context['cluskitOps']['admit']>[0]
type Input=Omit<Admission,'snapshotDigest'|'requestKey'>
export function pinAuthority(tx:Tx,session:string,generation:number){
 assertAssistant(tx,session);assertNotQuarantined(tx)
 if(tx.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()?.recovery_generation!==generation)throw Error('mcp_confirmation_stale')
}
export function saveBenchmarkDraft(ctx:Context,args:{id:string;session:string;generation:number;call:string;title:string;selection:Parameters<Resolver>[1];
 directory?:NonNullable<Parameters<Resolver>[2]>;expected:Bound},settle?:(d:Tx)=>void){
 const {id,session,generation,call,title,selection,directory,expected}=args
 return ctx.cluskitDb.writeTx(d=>{
  pinAuthority(d,session,generation)
  const resolved=ctx.cluskitOps.revisions.resolveProposal(d,selection,directory)
  if(JSON.stringify(expected)!==JSON.stringify(resolved))throw Error('mcp_confirmation_stale')
  const taskId=TaskControl.createTaskIn(d,session,title,'benchmark'),input={...resolved,taskId}
  const snapshotDigest=ctx.cluskitOps.revisions.previewProposalIn(d,input)
  settle?.(d)
  const approved=directory?d.prepare("SELECT body_sha256 FROM mcp_business_plan_drafts WHERE draft_id=? AND session_id=? AND origin_call_id=? AND generation=? AND purpose='benchmark' AND state='confirmed' AND connection_id=? AND connection_revision=?")
   .get(id,session,call,generation,directory.selection.connectionId,directory.revision)?.body_sha256:null
  if(directory&&typeof approved!=='string')throw Error('mcp_confirmation_stale')
  d.prepare(`INSERT INTO benchmark_plan_previews(draft_id,session_id,origin_call_id,generation,task_id,mcp_draft_id,approved_body_sha256,input_json,snapshot_digest,created_at)
   VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id,session,call,generation,taskId,directory?id:null,approved??null,JSON.stringify(input),snapshotDigest,Date.now())
  d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(taskId)
  return {taskId,snapshotDigest}
 })
}
export function loadBenchmarkDraft(d:Tx,session:string,generation:number,draftId:string,requireLive=true){
 pinAuthority(d,session,generation)
 const p=d.prepare(`SELECT p.*,m.state mstate,m.session_id msession,m.generation mgen,m.body_sha256 msha,m.body_json mbody,m.purpose mpurpose,
   m.connection_revision mrev,c.revision live_rev,c.enabled live_enabled FROM benchmark_plan_previews p JOIN tasks t ON t.id=p.task_id AND t.session_id=p.session_id
   LEFT JOIN mcp_business_plan_drafts m ON m.draft_id=p.mcp_draft_id LEFT JOIN mcp_connections c ON c.id=m.connection_id
   WHERE p.draft_id=? AND p.session_id=? AND p.generation=?`).get(draftId,session,generation)
 if(!p||p.mcp_draft_id!==null&&(p.mstate!=='confirmed'||p.msession!==session||p.mgen!==generation||p.mpurpose!=='benchmark'||
   p.approved_body_sha256!==p.msha||p.msha!==createHash('sha256').update(String(p.mbody)).digest('hex')))throw Error('benchmark_draft_unavailable')
 const routeCurrent=p.mcp_draft_id===null||(p.mrev===p.live_rev&&p.live_enabled===1)
 if(requireLive&&!routeCurrent)throw Error('benchmark_draft_unavailable')
 const input=JSON.parse(String(p.input_json)) as Input
 if(input.taskId!==p.task_id)throw Error('benchmark_draft_unavailable')
 return {input,digest:String(p.snapshot_digest),routeCurrent}
}
