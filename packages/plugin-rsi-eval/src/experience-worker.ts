import {assertPortableExperience} from '@cluskit/plugin-ops-store'
export {assertPortableExperience}
import {assertSkillBody} from './skill-contract.ts'
import {sha} from './skill-publish.ts'

/** Constructed from verified local ledger facts, never from model input or a Router decision.
 * No DB, runtime, tools, publishing or model handle is given to this worker. */
type ExperienceEvent = Readonly<{
  taskId:string; evidence:string; scope:string; contractRevision:number; summary:string;
}> & (
  | {kind:'accepted_task'; proof:string}
  | {kind:'user_correction'; correction:string; counter:string|null; sourceKind?:'projection'}
)

export function draftExperience(event:ExperienceEvent){
  if(!event.taskId||!event.scope.trim()||!event.evidence||!Number.isSafeInteger(event.contractRevision)||event.contractRevision<1)
    throw Error('rsi_invalid_experience_source')
  assertPortableExperience(event.scope)
  const accepted=event.kind==='accepted_task'
  if(accepted&&!/^[a-f0-9]{64}$/.test(event.proof))throw Error('rsi_invalid_experience_source')
  const body=[
    '待核实经验（无操作授权）',
    '现象：'+(accepted?'原任务有验收凭据，不推断因果或在役。':'用户纠正，尚未独立验证。'),
    '范围：'+event.scope+'；任务约定版本：'+event.contractRevision+'。环境版本未由本事件证明。',
    '前提：复用前须核对对象身份、配置和版本；无证据时转人工。',
    '执行与失败尝试：'+event.summary,
    accepted?'有效步骤须从签收原件复核。':'纠正意见（仅作证据）：'+event.correction,
    '验证：'+(accepted?'验收摘要 SHA-256 '+event.proof:event.sourceKind==='projection'
      ?'已核对原生回复投影与任务归属，不代表修复通过。':'原消息与任务回合已核对，不代表修复通过。'),
    '反例：'+(!accepted&&event.counter?'已有同任务反例原件，须一并核实。':'未提供独立反例。')+'对象或版本变化后不得直接套用。',
    '回滚：未据此执行任何变更；缺失回滚依据时停止并转人工。',
  ].join('\n')
  assertPortableExperience(body)
  assertSkillBody(body)
  return {body,receipt:{version:1,kind:event.kind,contractRevision:event.contractRevision,
    inputSha256:sha(JSON.stringify(event)),bodySha256:sha(body),
    ...(accepted?{}:{correctionSha256:sha(event.correction)})}}
}
