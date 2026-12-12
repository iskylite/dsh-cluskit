import {createHash} from 'node:crypto'
import {z} from 'zod'
import type {Context} from '@deepseek-ai/cordis'
import {assertAssistantDisplayIn,assertTaskAssistantIn,type OpsStore} from '@cluskit/plugin-ops-store'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import {loadBenchmarkDraft} from './benchmark-draft.ts'
import type {Proof} from './cards-domains.ts'

type Tx=Parameters<Parameters<OpsStore['readTx']>[0]>[0]
type Card=Extract<Proof,{action:'cluskit.benchmark.preview'}>
const sha=z.string().regex(/^[a-f0-9]{64}$/u)
export const providerReviewSchema=z.strictObject({providerId:z.string().regex(/^clusbench:[a-f0-9]{64}$/u),
 providerRevision:sha,toolName:z.literal('bench_run'),toolDigest:sha,previewDigest:sha,issuerDigest:sha})
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const action='benchmark.execute'
const stale=():never=>{throw Error('benchmark_provider_card_stale')}
export async function providerReviewPin(ctx:Context,draft:ReturnType<typeof loadBenchmarkDraft>){
 if(draft.issuer.kind!=='input'||!ctx.cluskitOps.revisions.capacity().providerId.startsWith('clusbench:'))return
 const {definition,previewDigest}=await ctx.cluskitOps.previewConfiguredBenchmarkAction(action)
 const {providerId,providerRevision,toolName,toolDigest}=definition
 return providerReviewSchema.parse({providerId,providerRevision,toolName,toolDigest,previewDigest,issuerDigest:hash(draft.issuer)})
}

// Both projection and the final, synchronous owner transaction read the same
// draft and source. A disabled or ambiguous head is NOT a missing capability.
export function providerStateIn(ctx:Context,d:Tx,session:string,p:Card,generation:number){
 const {work,providerReview:pin}=p
 if(!work||!pin||!('draftId'in p.input)||work.owner.sessionId!==session||work.domainRevision||work.domainControlRevision||work.planRevision)return stale()
 const {owner}=work,binding=assertAssistantDisplayIn(d,session),task=assertTaskAssistantIn(d,session,owner.taskId)
 const draft=loadBenchmarkDraft(d,session,generation,p.input.draftId)
 if(owner.expectedBindingRevision!==binding.revision||task.revision!==owner.expectedTaskRevision||task.control_revision!==owner.expectedControlRevision||
   task.task_kind!=='benchmark'||task.status!=='waiting_user'||task.status_reason!=='approval_required'||task.control_intent!=='run'||
   work.requestKey!=='benchmark-card:'+hash([binding.assistantId,binding.revision,owner,0,0,0,p.digest,p.input])||
   draft.input.taskId!==owner.taskId||draft.digest!==p.digest||draft.issuer.kind!=='input'||hash(draft.issuer)!==pin.issuerDigest||
   d.prepare('SELECT 1 FROM action_plans WHERE task_id=?').get(owner.taskId))return stale()
 const input=d.prepare(`SELECT 1 FROM assistant_inputs i JOIN assistant_triggers t ON t.trigger_id=i.trigger_id
   JOIN assistant_sources s ON s.source_id=t.source_id WHERE i.input_id=? AND i.task_id=? AND i.session_id=? AND s.session_id=?
    AND s.kind='owner_ui' AND s.actor='owner' AND s.enabled=1`).get(draft.issuer.inputId,owner.taskId,session,session)
 const cap=ctx.cluskitOps.revisions.capacity()
 if(!input||!cap.available||cap.providerId!==pin.providerId||ctx.cluskitOps.revisions.previewAdmissionIn(d,draft.input).snapshotDigest!==p.digest)return stale()
 const heads=d.prepare(`SELECT h.enabled,b.definition_json FROM action_binding_heads h JOIN action_bindings b ON b.binding_id=h.binding_id AND b.version=h.version
  WHERE json_extract(b.definition_json,'$.transportKind')='cluskit2_benchmark' AND json_extract(b.definition_json,'$.action')=? LIMIT 2`).all(action)
 if(!heads.length)return 'missing'
 if(heads.length!==1||heads[0]!.enabled!==1)return stale()
 const definition=JSON.parse(String(heads[0]!.definition_json))
 if(createHash('sha256').update(canonicalMcpJson(definition)).digest('hex')!==pin.previewDigest)return stale()
 return 'ready'
}

export async function publishProvider(ctx:Context,session:string,p:Card,generation:number,requestKey:string,payload:unknown){
 const {previewDigest}=z.strictObject({previewDigest:sha}).parse(payload)
 const authority=ctx.cluskitDb.actionAuthority
 if(!authority||!p.work||p.providerReview?.previewDigest!==previewDigest)return stale()
 const principal=ctx.cluskitDb.readTx(d=>assertAssistantDisplayIn(d,session))
 const cardId='cluskit-card-'+hash([principal.assistantId,session,principal.revision,p])
 if(requestKey!=='card:'+hash([session,cardId,'publish_benchmark_provider']))return stale()
 const current=await ctx.cluskitOps.previewConfiguredBenchmarkAction(action)
 if(current.previewDigest!==previewDigest)return stale()
 authority.reviewFirstBenchmarkBinding({sessionId:session,expectedBindingRevision:p.work.owner.expectedBindingRevision,expectedRevision:0,
  definition:current.definition,requestKey:'benchmark-first:'+requestKey},d=>{
   if(providerStateIn(ctx,d,session,p,generation)!=='missing')stale()
  })
}
