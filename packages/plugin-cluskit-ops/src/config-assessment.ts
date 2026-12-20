import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'

// The first wired check can compare version facts only. Do not turn arbitrary
// tool fields (which can include credentials) into report or model inputs.
export const versionFields=['os.version','kernel.version','dcu.driver.version','dtk.version','mpi.version','bmc.firmware.version'] as const
export type VersionField=typeof versionFields[number]
export type ConfigurationTarget={objectRef:string;physicalKey:string;configurationRevision:string}
export type ConfigurationBaseline={id:string;version:number;expected:Partial<Record<VersionField,string>>}
export type ConfigurationObservation=ConfigurationTarget&{
 sourceRef:string;receiptDigest:string;observedAt:number
 versions:Partial<Record<VersionField,string>>
}
type State='matches'|'different'|'unknown'|'no_baseline'
export type ConfigurationCell={
 field:VersionField;state:State;expected?:string;observed?:string
 reason?:'not_observed'|'stale'|'identity_changed'|'configuration_changed'|'field_missing'
 evidence?:Pick<ConfigurationObservation,'sourceRef'|'receiptDigest'|'observedAt'>
}
const digest=(value:unknown)=>createHash('sha256').update(canonicalMcpJson(value)).digest('hex')
const id=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(value)
const version=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9 ._+()~-]{0,95}$/u.test(value)
const hash=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value)
const finite=(value:unknown):value is number=>Number.isSafeInteger(value)
const own=(o:object,k:PropertyKey)=>Object.hasOwn(o,k)
function validateVersions(v:Partial<Record<VersionField,string>>){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.entries(v).some(([k,value])=>!versionFields.includes(k as VersionField)||!version(value)))throw Error('invalid_configuration_version_facts')
}
function validateTarget(t:ConfigurationTarget){
 if(!t||!id(t.objectRef)||!id(t.physicalKey)||!id(t.configurationRevision))throw Error('invalid_configuration_target')
}

/** Deterministic report projection for data from an already-reviewed read
 * adapter. Not an admission API: never reads a node or creates Operations. */
export function assessConfiguration(q:{
 targets:readonly ConfigurationTarget[];topologyRevision:number;observations:readonly ConfigurationObservation[]
 baseline?:ConfigurationBaseline;now:number;maxAgeMs:number
}){
 const {baseline}=q
 if(!finite(q.now)||q.now<1||!finite(q.maxAgeMs)||q.maxAgeMs<1||q.maxAgeMs>86400000||!finite(q.topologyRevision)||q.topologyRevision<1||!Array.isArray(q.targets)||q.targets.length<1||q.targets.length>16_384||!Array.isArray(q.observations)||q.observations.length>q.targets.length)throw Error('invalid_configuration_scope')
 if(baseline){
  if(!id(baseline.id)||!finite(baseline.version)||baseline.version<1)throw Error('invalid_configuration_baseline')
  validateVersions(baseline.expected)
  if(!Object.keys(baseline.expected).length)throw Error('invalid_configuration_baseline')
 }
 const targetByRef=new Map<string,ConfigurationTarget>(),physical=new Set<string>()
 for(const target of q.targets){
  validateTarget(target)
  if(targetByRef.has(target.objectRef)||physical.has(target.physicalKey))throw Error('ambiguous_configuration_target')
  targetByRef.set(target.objectRef,target)
  physical.add(target.physicalKey)
 }
 const byRef=new Map<string,ConfigurationObservation>()
 for(const observation of q.observations){
  validateTarget(observation)
  if(!targetByRef.has(observation.objectRef)||byRef.has(observation.objectRef)||!id(observation.sourceRef)||!hash(observation.receiptDigest)||!finite(observation.observedAt)||observation.observedAt<1||observation.observedAt>q.now)throw Error('invalid_configuration_observation')
  validateVersions(observation.versions)
  byRef.set(observation.objectRef,observation)
 }
 const coverage={required:0,checked:0,matched:0,different:0,unknown:0,informational:0}
 const rows=[...targetByRef.values()].sort((a,b)=>a.objectRef<b.objectRef?-1:a.objectRef>b.objectRef?1:0).map(t=>{
  const {objectRef,physicalKey,configurationRevision}=t
  const observed=byRef.get(objectRef)
  const unavailable=!observed?'not_observed':observed.physicalKey!==physicalKey?'identity_changed':observed.configurationRevision!==configurationRevision?'configuration_changed':q.now-observed.observedAt>q.maxAgeMs?'stale':null
  const cells:ConfigurationCell[]=[]
  for(const field of versionFields){
   if(baseline&&!own(baseline.expected,field))continue
   if(!baseline&&(!observed||!own(observed.versions,field)))continue
   const expected=baseline?.expected[field],value=observed&&!unavailable&&own(observed.versions,field)?observed.versions[field]:undefined
   if(baseline)coverage.required++
   if(value===undefined){
    cells.push({field,state:'unknown',...expected!==undefined?{expected}:{},reason:unavailable??'field_missing'})
    if(baseline)coverage.unknown++
    continue
   }
   const {sourceRef,receiptDigest,observedAt}=observed!
   const evidence={sourceRef,receiptDigest,observedAt}
   if(expected===undefined){coverage.informational++;cells.push({field,state:'no_baseline',observed:value,evidence});continue}
   const match=expected===value
   coverage.checked++
   if(match)coverage.matched++
   else coverage.different++
   cells.push({field,state:match?'matches':'different',expected,observed:value,evidence})
  }
  // Keep only a veto clock when the identity-checked sample produced no
  // usable cell. Never turn a stale or absent value into positive evidence.
  const veto=(!unavailable||unavailable==='stale')&&cells.length&&cells.every(c=>c.state==='unknown')
  return {objectRef,physicalKey,configurationRevision,...unavailable?{unavailable}:{},...observed&&veto?{vetoObservedAt:observed.observedAt}:{},cells}
 })
 const body={topologyRevision:q.topologyRevision,baseline:baseline?{id:baseline.id,version:baseline.version,digest:digest(baseline.expected)}:null,coverage,rows,compliant:baseline&&coverage.unknown===0?coverage.different===0:null}
 return {...body,reportDigest:digest(body)}
}

type ConfigurationReport=ReturnType<typeof assessConfiguration>
export type ConfigurationChangeDraftInput={
 report:ConfigurationReport
 artifact:{ref:string;sha256:string}
 bindingRef:string
 probeRef:string
 backupRef:string
 window:{notBefore:number;notAfter:number}
 batches:readonly (readonly string[])[]
 reversibility:{kind:'manual_recovery'}|{kind:'restore_artifact';artifactRef:string;sha256:string}
}
/** Local draft only. This does not publish a binding, approve a plan, reserve
 * hardware or issue an Operation. Admission still needs trusted lookups. */
export function draftConfigurationChange(q:ConfigurationChangeDraftInput){
 const {reportDigest,...facts}=q.report
 if(!hash(reportDigest)||digest(facts)!==reportDigest||!facts.baseline||facts.coverage.unknown!==0||facts.coverage.different===0)throw Error('configuration_change_basis_unavailable')
 if(!id(q.artifact?.ref)||!hash(q.artifact?.sha256)||!id(q.bindingRef)||!id(q.probeRef)||!id(q.backupRef))throw Error('configuration_change_evidence_required')
 if(!finite(q.window?.notBefore)||!finite(q.window?.notAfter)||q.window.notBefore<1||q.window.notAfter<=q.window.notBefore)throw Error('invalid_configuration_change_window')
 if(!Array.isArray(q.batches)||!q.batches.length||q.batches.length>facts.rows.length||q.batches[0]?.length!==1)throw Error('configuration_canary_required')
 if(q.reversibility?.kind!=='manual_recovery'&&(q.reversibility?.kind!=='restore_artifact'||!id(q.reversibility.artifactRef)||!hash(q.reversibility.sha256)))throw Error('configuration_recovery_evidence_required')
 const expected=new Map(facts.rows.filter(o=>o.cells.some(c=>c.state==='different')).map(row=>[row.objectRef,row]))
 const used=new Set<string>()
 const batches=q.batches.map((members,i)=>{
  if(!Array.isArray(members)||!members.length||members.length>expected.size)throw Error('invalid_configuration_change_batch')
  const targets=[...members].sort().map(ref=>{
   const row=expected.get(ref)
   if(!row||used.has(ref))throw Error('configuration_change_scope_mismatch')
   used.add(ref)
   const {objectRef,physicalKey,configurationRevision}=row
   return {objectRef,physicalKey,configurationRevision,changes:row.cells.filter(c=>c.state==='different').map(c=>({field:c.field,from:c.observed!,to:c.expected!,evidence:c.evidence!}))}
  })
  return {batch:i,canary:i===0,dependsOn:i===0?[]:[i-1],targets}
 })
 if(used.size!==expected.size)throw Error('configuration_change_scope_mismatch')
 const body={kind:'configuration_change_draft_v1' as const,reportDigest,baseline:facts.baseline,topologyRevision:facts.topologyRevision,
  artifact:{ref:q.artifact.ref,sha256:q.artifact.sha256},bindingRef:q.bindingRef,probeRef:q.probeRef,backupRef:q.backupRef,
  window:{notBefore:q.window.notBefore,notAfter:q.window.notAfter},batches,reversibility:q.reversibility.kind==='manual_recovery'?{kind:'manual_recovery' as const}:{kind:'restore_artifact' as const,artifactRef:q.reversibility.artifactRef,sha256:q.reversibility.sha256}}
 return {...body,planDigest:digest(body)}
}
