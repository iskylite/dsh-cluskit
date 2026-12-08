import type {PolicyState} from '../src/policy.ts'
import {policyLabels} from './model.ts'

function displayPolicyRef(ref:string|null):string{
 if(ref===null)return '未配置'
 if(!ref.startsWith('['))return ref
 try{
  const [provider,model,effort]=JSON.parse(ref)
  if(typeof provider==='string'&&typeof model==='string'&&typeof effort==='string')return provider+'/'+model+' · '+effort
 }catch{/* A historical reference may not match the current serialized shape. */}
 return '无法识别'
}

export function describeNextPolicy({active,effectiveNext:next}:PolicyState){
 const pending=active.mode!==next.mode||active.router!==next.router||active.worker!==next.worker||active.eval!==next.eval
 // Match beginPolicyTurn: single-model uses the worker binding for both
 // conversation stages; rule-only uses neither. Skill eval is separate.
 return {
  router:next.mode==='deterministic_only'?'不调用模型':displayPolicyRef(next.mode==='single_model'?next.worker:next.router),
  worker:next.mode==='deterministic_only'?'不调用模型':displayPolicyRef(next.worker),
  evaluation:displayPolicyRef(next.eval),
  stagingNotice:pending?'当前：'+policyLabels[active.mode]+'，下回合生效':null,
  missingDialogueModel:next.mode==='staged_routing'&&(!next.router||!next.worker)||next.mode==='single_model'&&!next.worker,
 }
}
