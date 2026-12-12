import type {ActionBindingRef,ActionTargetSnapshot,ConfigurationActionSnapshot} from './action-authority.ts'

type Target={objectRef:string;physicalKey:string;configurationRevision:string}
type Batch={batch:number;canary:boolean;dependsOn:number[];targets:Target[]}
export type ConfigurationScopeReceipt={
 kind:'configuration_change_draft_v1';requestKey:string;executable:false
 plan:{generation:number;executable:false;draft:{bindingRef:string;topologyRevision:number;batches:Batch[]}}
 evidence:{generation:number;evidenceDigest:string;executable:false;binding:{bindingRef:ActionBindingRef;authorizationEpoch:number}}
}
function mismatch():never{throw Error('configuration_change_scope_mismatch')}

/** The retained draft, not a domain's proposed steps, determines the complete
 * denominator. Every member of the prior batch is a direct prerequisite. */
export function configurationBatchMembers(batches:Batch[]){
 if(!Array.isArray(batches)||!batches.length||batches.length>16)mismatch()
 const physical=new Set<string>(),members=new Map<string,Target&{batch:number;predecessors:string[]}>()
 for(const [i,b] of batches.entries()){
  if(b.batch!==i||b.canary!==(i===0)||!Array.isArray(b.targets)||!b.targets.length||b.targets.length>16||
     !Array.isArray(b.dependsOn)||b.dependsOn.length!==(i?1:0)||(i&&b.dependsOn[0]!==i-1)||
     (i===0&&b.targets.length!==1))mismatch()
  const predecessors=i?batches[i-1]!.targets.map(t=>t.objectRef):[]
  for(const {objectRef,physicalKey,configurationRevision} of b.targets){
   if(!objectRef||!physicalKey||!configurationRevision||members.has(objectRef)||physical.has(physicalKey)||members.size>=16)mismatch()
   physical.add(physicalKey)
   members.set(objectRef,{objectRef,physicalKey,configurationRevision,batch:i,predecessors})
  }
 }
 return members
}

/** Structural gate before any mandate. This does not assert that an installer
 * exists, that any batch is drained or that any operation may be sent. */
export function assertConfigurationPreviewScope(saved:ConfigurationScopeReceipt,snapshot:ConfigurationActionSnapshot,live:ActionTargetSnapshot){
 const {draft}=saved.plan,ref=saved.evidence.binding.bindingRef
 const members=configurationBatchMembers(draft.batches)
 if(saved.kind!=='configuration_change_draft_v1'||saved.executable!==false||saved.plan.executable!==false||saved.evidence.executable!==false||
    draft.bindingRef!==ref.bindingId||draft.topologyRevision!==live.topologyRevision||snapshot.unsupportedSteps.some(s=>s.mandatory)||
    snapshot.steps.length!==members.size||live.targets.length!==members.size||snapshot.scopeObjectRefs.length!==members.size||
    new Set(snapshot.scopeObjectRefs).size!==members.size||snapshot.scopeObjectRefs.some(id=>!members.has(id)))mismatch()
 const steps=new Map(snapshot.steps.map(s=>[s.targets[0],s]))
 const targets=new Map(live.targets.map(t=>[t.objectRef,t]))
 if([...members.keys()].some(id=>!steps.has(id)))mismatch()
 for(const member of members.values()){
  const s=steps.get(member.objectRef),target=targets.get(member.objectRef)
  if(!s||s.action!=='configuration.install'||s.targets.length!==1||!target||member.physicalKey!==target.physicalKey||
     member.configurationRevision!==target.configurationRevision||s.binding.bindingId!==ref.bindingId||
     s.binding.version!==ref.version||s.binding.sha256!==ref.sha256||s.dependsOn.length!==member.predecessors.length||
     member.predecessors.some(id=>!s.dependsOn.includes(steps.get(id)!.stepId)))mismatch()
 }
 return members
}
