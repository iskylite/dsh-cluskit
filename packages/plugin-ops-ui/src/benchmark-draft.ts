import type {Context} from '@deepseek-ai/cordis'
import type {} from '@cluskit/plugin-cluskit-ops'
import {TaskControl,assistantObjectScopeSql,type OpsStore} from '@cluskit/plugin-ops-store'
import {createHash,randomUUID} from 'node:crypto'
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
type SaveBenchmarkDraftArgs={id:string;session:string;generation:number;call:string;title:string;selection:Parameters<Resolver>[1];
 directory?:NonNullable<Parameters<Resolver>[2]>;expected:Bound}
export type BenchmarkDraftPort=Pick<Context['cluskitOps']['revisions'],'resolveProposal'|'previewProposalIn'>
export function saveBenchmarkDraftIn(ctx:{cluskitOps:{revisions:BenchmarkDraftPort}},d:Tx,args:SaveBenchmarkDraftArgs,settle?:(d:Tx)=>void){
 const {id,session,generation,call,title,selection,directory,expected}=args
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

}
export function saveBenchmarkDraft(ctx:Context,args:SaveBenchmarkDraftArgs,settle?:(d:Tx)=>void){
 return ctx.cluskitDb.writeTx(d=>saveBenchmarkDraftIn(ctx,d,args,settle))
}

const inputOrigin='assistant-benchmark-input:'
function exactMention(text:string,label:string){
 // A partial identifier (e.g. POD1 within POD10) must not select another asset.
 const token=/[a-zA-Z0-9_.:-]/u
 const start=text.indexOf(label),end=start+label.length
 if(start<0||token.test(text[start-1]??'')&&token.test(label[0]??'')||
    token.test(text[end]??'')&&token.test(label.at(-1)??''))return
 return {start,end}
}
// Prefer Router-supplied structured targets/benchmarkProfile when present,
// falling back to exact mentions in quote. Every object and profile version is
// still deterministically verified against the ledger and resolved with a digest.
export function acceptBenchmarkDraftIn(revisions:BenchmarkDraftPort,d:Tx,q:{sessionId:string;inputId:string;quote:string;targets?:readonly string[];benchmarkProfile?:string}){
 const structuredTarget=q.targets?.length===1?q.targets[0]?.trim():undefined
 const structuredProfile=q.benchmarkProfile?.trim()||undefined
 let asset:{object_ref:unknown;display_name:unknown}|undefined
 let profile:{profile_id:unknown;version:unknown;name:unknown}|undefined
 if(structuredTarget){
  const matched=d.prepare("SELECT object_ref,display_name FROM ops_assets WHERE kind IN ('node','pod') AND (object_ref=? OR display_name=?) LIMIT 2").all(structuredTarget,structuredTarget)
  if(matched.length!==1)return
  asset=matched[0] as {object_ref:unknown;display_name:unknown}
 }
 if(structuredProfile){
  const matched=d.prepare('SELECT profile_id,version,name FROM benchmark_profiles WHERE profile_id=? OR name=? ORDER BY version DESC LIMIT 2').all(structuredProfile,structuredProfile)
  if(!matched.length)return
  if(matched.length>1&&matched[0]!.profile_id!==matched[1]!.profile_id)return
  profile=matched[0] as {profile_id:unknown;version:unknown;name:unknown}
 }
 if(!asset||!profile){
  const candidates=asset?[]:d.prepare("SELECT object_ref,display_name FROM ops_assets WHERE kind IN ('node','pod') AND length(trim(display_name))>0 AND instr(?,display_name)>0 LIMIT 17").all(q.quote)
  const versions=profile?[]:d.prepare("SELECT profile_id,version,name FROM benchmark_profiles WHERE length(trim(name))>0 AND instr(?,name)>0 LIMIT 17").all(q.quote)
  if(candidates.length>16||versions.length>16)return
  if(!asset){
   const assets=candidates.filter(row=>exactMention(q.quote,String(row.display_name)))
   if(assets.length!==1)return
   asset=assets[0] as {object_ref:unknown;display_name:unknown}
  }
  if(!profile){
   const profiles=versions.filter(row=>exactMention(q.quote,String(row.name)))
   if(profiles.length!==1)return
   profile=profiles[0] as {profile_id:unknown;version:unknown;name:unknown}
  }
  if(!structuredTarget&&!structuredProfile){
   const targetSpan=exactMention(q.quote,String(asset.display_name)),profileSpan=exactMention(q.quote,String(profile.name))
   if(targetSpan&&profileSpan&&targetSpan.start<profileSpan.end&&profileSpan.start<targetSpan.end)return
  }
 }
 const selection={targetRef:String(asset.object_ref),profileId:String(profile.profile_id),version:Number(profile.version)}
 const expected=revisions.resolveProposal(d,selection)
 return saveBenchmarkDraftIn({cluskitOps:{revisions}},d,{id:randomUUID(),session:q.sessionId,
  generation:Number(d.prepare('SELECT recovery_generation FROM runtime_state WHERE singleton=1').get()!.recovery_generation),
  call:inputOrigin+q.inputId,title:String(asset.display_name)+' · '+String(profile.name),selection,expected}).taskId
}

export function loadBenchmarkDraft(d:Tx,session:string,generation:number,draftId:string,requireLive=true){
 pinAuthority(d,session,generation)
 const p=d.prepare(`SELECT p.*,m.state mstate,m.session_id msession,m.generation mgen,m.body_sha256 msha,m.body_json mbody,m.purpose mpurpose,
   m.connection_revision mrev,c.revision live_rev,c.enabled live_enabled FROM benchmark_plan_previews p JOIN tasks t ON t.id=p.task_id AND t.session_id=p.session_id
   LEFT JOIN mcp_business_plan_drafts m ON m.draft_id=p.mcp_draft_id LEFT JOIN mcp_connections c ON c.id=m.connection_id
   WHERE p.draft_id=? AND ${assistantObjectScopeSql('task','p.task_id')} AND p.generation=?`).get(draftId,session,generation)
 if(!p||p.mcp_draft_id!==null&&(p.mstate!=='confirmed'||p.msession!==p.session_id||p.mgen!==generation||p.mpurpose!=='benchmark'||
   p.approved_body_sha256!==p.msha||p.msha!==createHash('sha256').update(String(p.mbody)).digest('hex')))throw Error('benchmark_draft_unavailable')
 const routeCurrent=p.mcp_draft_id===null||(p.mrev===p.live_rev&&p.live_enabled===1)
 if(requireLive&&!routeCurrent)throw Error('benchmark_draft_unavailable')
 const input=JSON.parse(String(p.input_json)) as Input
 if(input.taskId!==p.task_id)throw Error('benchmark_draft_unavailable')
 const origin=String(p.origin_call_id)
 if(origin.startsWith(inputOrigin)){
  const inputId=origin.slice(inputOrigin.length)
  const source=d.prepare("SELECT i.fragment_content FROM assistant_inputs i JOIN assistant_input_ownership o ON i.input_id=o.input_id AND o.task_id=i.task_id WHERE i.input_id=? AND i.task_id=? AND o.mode='own' AND o.state NOT IN ('released','handback')").get(inputId,input.taskId)
  if(typeof source?.fragment_content!=='string'||!source.fragment_content)throw Error('benchmark_draft_unavailable')
  const quote=source.fragment_content
  return {input,digest:String(p.snapshot_digest),routeCurrent,issuer:{kind:'input' as const,inputId,quote,span:{start:0,end:quote.length}}}
 }
 return {input,digest:String(p.snapshot_digest),routeCurrent,issuer:{kind:'typed_command' as const}}
}
