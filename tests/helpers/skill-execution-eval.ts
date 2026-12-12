import {createHash} from 'node:crypto'
import type {SkillImports,SkillRef} from '../../packages/plugin-rsi-eval/src/skill-import.ts'

// Test-only witness, not a production sandbox. No parser for commands, RPC, user-supplied runner,
// model tool, signing path or production target. The trusted host must supply
// its own exact review pin and a disposable lab implementing this contract.
type Pin=SkillRef&{scopeLabel:string;revision:number;sourceSha256:string;scriptSha256:string}
type Command='apply'|'fail'|'rollback'
type Observation={state:string;writes:number}
export interface SkillEvaluationLab {
 observe():Observation
 execute(command:Command):number
 dispose():void
}
export interface SkillEvaluationHost {
 readonly pin:Readonly<Pin>
 readonly expected:{readonly initialState:string;readonly appliedState:string;readonly failureCode:number}
 openIsolated(script:Uint8Array):SkillEvaluationLab
}

const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
function checkedDraft(skills:SkillImports,pin:Pin){
 const ref={skillId:pin.skillId,version:pin.version}
 const current=skills.bundleDetail(ref)
 const [main,script]=current.files
 if(current.reviewState!=='draft'||current.staleReason!==null||current.sourceKind!=='skill_bundle'||
    current.revision!==pin.revision||current.scopeLabel!==pin.scopeLabel||current.sourceSha256!==pin.sourceSha256||
    current.files.length!==2||main?.path!=='SKILL.md'||main.role!=='main'||script?.role!=='script'||!script.path.startsWith('scripts/')||script.sha256!==pin.scriptSha256)
  throw Error('skill_eval_draft_mismatch')
 const files=[main,script].map(file=>{
  const read=skills.readBundleFile({...ref,path:file.path})
  const bytes=Buffer.from(read.content,read.encoding)
  if(read.role!==file.role||bytes.length!==file.sizeBytes||sha(bytes)!==file.sha256)throw Error('skill_eval_file_mismatch')
  return {path:file.path,dataBase64:bytes.toString('base64')}
 })
 // Reuse the importer's canonical hash rather than trusting stored metadata.
 const candidate=skills.previewImport({bundlePayload:{kind:'directory',name:'evaluation',files},
  scopes:[{candidatePath:'evaluation',scopeLabel:pin.scopeLabel}]}).candidates[0]
 if(!candidate||'error' in candidate||candidate.sourceSha256!==pin.sourceSha256)
  throw Error('skill_eval_source_mismatch')
 if(candidate.expectedVersion!==pin.version||candidate.expectedRevision!==pin.revision)throw Error('skill_eval_superseded')
 return Buffer.from(files[1]!.dataBase64,'base64')
}

// These observations can evidence a local exercise, never an approval. Only a
// host implementation with a real resettable test target can produce them.
export function evaluateSkillDraft(skills:SkillImports,ref:SkillRef,host?:SkillEvaluationHost){
 if(!host||ref.skillId!==host.pin.skillId||ref.version!==host.pin.version)throw Error('skill_eval_unapproved')
 const pin={...host.pin},expected={...host.expected}
 const lab=host.openIsolated(checkedDraft(skills,pin))
 try{
  const observe=()=>{
   const {state,writes}=lab.observe()
   if(!state||!Number.isSafeInteger(writes)||writes<0)throw Error('skill_eval_bad_observation')
   return {state,writes}
  }
  const before=observe()
  if(before.state!==expected.initialState)throw Error('skill_eval_wrong_baseline')
  let rollbackAttempted=false
  try{
   const apply=lab.execute('apply'),after=observe()
   if(apply!==0||after.state!==expected.appliedState||after.state===before.state||after.writes<=before.writes)throw Error('skill_eval_apply_failed')
   const repeat=lab.execute('apply'),again=observe()
   if(repeat!==0||again.state!==after.state||again.writes!==after.writes)throw Error('skill_eval_not_idempotent')
   const failure=lab.execute('fail'),failed=observe()
   if(!Number.isSafeInteger(failure)||failure<=0||failure!==expected.failureCode||failed.state!==after.state||failed.writes!==after.writes)
    throw Error('skill_eval_wrong_failure')
   // Never retry a rollback whose effect is unknown. Discard the lab instead.
   rollbackAttempted=true
   const rollback=lab.execute('rollback'),end=observe()
   if(rollback!==0||end.state!==before.state)throw Error('skill_eval_rollback_failed')
   checkedDraft(skills,pin)
   return {pin,before,after,again,failed,end,exitCodes:{apply,repeat,failure,rollback}}
  }finally{
   if(!rollbackAttempted&&(lab.execute('rollback')!==0||observe().state!==before.state))throw Error('skill_eval_rollback_failed')
  }
 }finally{lab.dispose()}
}
