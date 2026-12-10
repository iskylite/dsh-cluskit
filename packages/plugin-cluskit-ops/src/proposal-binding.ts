import {unlockedPhysicalLeaves} from '@cluskit/plugin-cluster-ledger'
import {defaultProfile,die,identifier,loadProfile,nonempty,token,type ProfileTx} from './profiles.ts'
import type {StepBinding} from './revisions.ts'

export interface ProposalSelection {targetRef:string;profileId?:string;version?:number}

/** Resolve names only by exact unique match. The model never supplies target
 * addresses, device masks, step bindings, argument templates or concurrency. */
export function resolveProposalBinding(d:ProfileTx,selection:ProposalSelection){
 const {targetRef,profileId,version}=selection
 if(!nonempty(targetRef,250)||(profileId===undefined)!==(version===undefined)||
   profileId!==undefined&&!identifier(profileId)||version!==undefined&&!token(version))return die('invalid_benchmark_proposal')
 const exact=d.prepare("SELECT object_ref,kind FROM ops_assets WHERE object_ref=? AND kind IN ('pod','node')").get(targetRef)
 const matches=exact?[exact]:d.prepare("SELECT object_ref,kind FROM ops_assets WHERE display_name=? AND kind IN ('pod','node') ORDER BY object_ref LIMIT 2").all(targetRef)
 if(matches.length!==1)return die(matches.length?'ambiguous_benchmark_target':'mcp_plan_target_unavailable')
 const root=String(matches[0]!.object_ref)
 const head=defaultProfile(d),pid=profileId??head.profileId,ver=version??head.version
 if(!pid||!ver)return die('published_benchmark_profile_required')
 const profile=loadProfile(d,pid,ver)
 const nodes=unlockedPhysicalLeaves(d,[root]).filter(ref=>d.prepare("SELECT 1 FROM ops_assets WHERE object_ref=? AND kind='node'").get(ref)).sort()
 const bindings:StepBinding[]=profile.spec.steps.map(step=>{
  if(nodes.length<step.nodeCount||step.mandatory&&step.scopeKind==='node'&&nodes.length!==step.nodeCount||
    step.deviceCount%step.nodeCount!==0)return die('benchmark_exact_scope_required')
  const selected=nodes.slice(0,step.nodeCount),perNode=step.deviceCount/step.nodeCount
  if(perNode===0)return {stepName:step.id,targets:selected.map(objectRef=>({objectRef,deviceRefs:[]}))}
  const inventories=selected.map(n=>{
   const m=new Map<number,string>()
   for(const r of d.prepare(`SELECT a.object_ref,json_extract(r.metadata_json,'$.deviceIndex') idx FROM asset_topology_relations r
     JOIN ops_assets a ON a.object_ref=r.child_ref WHERE r.parent_ref=? AND r.relation_category='membership'
      AND r.relation_type='physical_component' AND a.kind='accelerator' ORDER BY idx,a.object_ref`).all(n)){
    if(typeof r.idx!=='number'||!Number.isSafeInteger(r.idx)||r.idx<0||r.idx>4095||m.has(r.idx))return die('benchmark_device_unverified')
    m.set(r.idx,String(r.object_ref))
   }
   return m
  })
  // Native bench_run accepts a single selector common to all nodes.
  const shared=[...inventories[0]!.keys()].filter(i=>inventories.every(m=>m.has(i))).sort((a,b)=>a-b).slice(0,perNode)
  if(shared.length!==perNode)return die('benchmark_device_mask_not_representable')
  return {stepName:step.id,targets:selected.map((objectRef,i)=>({objectRef,deviceRefs:shared.map(k=>inventories[i]!.get(k)!)}))}
 })
 return {targetRef:root,profileId:pid,version:ver,bindings}
}
