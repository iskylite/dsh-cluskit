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

function extractEvidenceClauses(text:string):string[]{
  return text.split(/[。；;\r\n]+/u).map(s=>s.trim()).filter(Boolean)
}

export function draftExperience(event:ExperienceEvent){
  if(!event.taskId||!event.scope.trim()||!event.evidence||!Number.isSafeInteger(event.contractRevision)||event.contractRevision<1)
    throw Error('rsi_invalid_experience_source')
  assertPortableExperience(event.scope)
  const accepted=event.kind==='accepted_task'
  if(accepted&&!/^[a-f0-9]{64}$/.test(event.proof))throw Error('rsi_invalid_experience_source')
  const summaryClauses=extractEvidenceClauses(event.summary)
  const correctionClauses=accepted?[]:extractEvidenceClauses(event.correction)
  const body=[
    `# 经验提炼：${event.scope}（约定 v${event.contractRevision}）`,
    `范围：${event.scope}；证据索引：${event.evidence}；任务约定版本：${event.contractRevision}。`,
    `前提：${summaryClauses[0]??event.summary}；复用前须核对对象身份、配置与版本号，缺失依据时转人工。`,
    `执行与失败尝试：${event.summary}`,
    accepted
      ? `有效依据：以签收原件（SHA-256 ${event.proof}）为准，迁移至其他范围前须先只读核验。`
      : `纠正约束（源自本次纠偏）：${correctionClauses.length?correctionClauses.join('；'):event.correction}`,
    `验证：${accepted
      ? `已核对验收摘要 SHA-256 ${event.proof}。`
      : event.sourceKind==='projection'
        ? `已核对原生回复投影与任务归属（${event.evidence}），待沙箱或人工复核。`
        : `已核对原消息归属（${event.evidence}），待沙箱或人工复核。`}`,
    `反例：${!accepted&&event.counter
      ? `关联反例产物 ${event.counter}，须对照核实避免复现同一偏差。`
      : '未附带独立反例产物；对象或版本变化后不得直接套用。'}`,
    '回滚：未据此直接改写生产配置；若规则不适用可一键回退上一版本或停用。',
  ].join('\n')
  assertPortableExperience(body)
  assertSkillBody(body)
  return {body,receipt:{version:1,kind:event.kind,contractRevision:event.contractRevision,
    inputSha256:sha(JSON.stringify(event)),bodySha256:sha(body),
    ...(accepted?{}:{correctionSha256:sha(event.correction)})}}
}
