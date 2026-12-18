import {expect,it} from 'vitest'
import {nativeCardPhaseFeedback,nativePlanStepRows} from '../packages/plugin-ops-ui/client/biz-cards.tsx'

it('keeps every original benchmark cell and its unsupported reason, targets, order and full arguments',()=>{
 const longArgs=JSON.stringify({nodes:'node-A',benchmark:'fio',note:'精确参数'.repeat(3000)})
 const facts=[
  {name:'原必测项 A',targets:['调试节点 A'],mandatory:true,supported:true,args:longArgs,dependsOn:[],risk:'destructive'},
  {name:'原必测项 B',targets:['调试节点 B'],mandatory:true,supported:false,reason:'当前适配器尚未接入该测项',args:'{"benchmark":"unsupported"}',dependsOn:[1],risk:'write'},
  {name:'原必测项 C',targets:['调试节点 A'],supported:true,args:'{"benchmark":"stream"}',dependsOn:[1,2],risk:'write'},
 ]
 const before=structuredClone(facts),rows=nativePlanStepRows(facts)
 expect(facts).toEqual(before)
 expect(rows.map(row=>[row.number,row.name,row.supported])).toEqual([[1,'原必测项 A',true],[2,'原必测项 B',false],[3,'原必测项 C',true]])
 expect(rows[1]).toMatchObject({mandatory:true,targets:['调试节点 B'],reason:'当前适配器尚未接入该测项',after:['1']})
 expect(rows[2]!.after).toEqual(['1','2']);expect(rows[0]!.args).toBe(longArgs)
 expect(rows[0]!.risk).toContain('同卡勾选风险确认')
})

it('keeps readable action facts separate from exact audit targets and effect JSON',()=>{
 const rawEffect='{"kind":"execution_completed"}',rows=nativePlanStepRows([{action:'运行受审基准',targets:['节点 A（已核验身份）'],auditTargets:['object:opaque-A'],after:[1],risk:'destructive',
  expectedEffect:'按已核对的参数完成这次基准作业。',auditExpectedEffect:rawEffect,arguments:'{"nodes":"192.0.2.25"}',verification:'作业退出不表示性能达标。',rollback:'如有未明效果，保留资源并人工核对。'}])
 expect(rows[0]).toMatchObject({name:'运行受审基准',targets:['节点 A（已核验身份）'],auditTargets:['object:opaque-A'],after:['1'],
  expectedEffect:'按已核对的参数完成这次基准作业。',auditExpectedEffect:rawEffect,verification:'作业退出不表示性能达标。',rollback:'如有未明效果，保留资源并人工核对。'})
 expect(rows[0]!.targets.join()).not.toContain('object:opaque')
 expect(rows[0]!.expectedEffect).not.toContain(rawEffect)
})

it('does not turn a preview or first confirmation receipt into a launch or completion message',()=>{
 expect(nativeCardPhaseFeedback('benchmark_previewed')).toContain('核对整组动作后再决定')
 expect(nativeCardPhaseFeedback('confirm_required')).toContain('确认已记录')
 expect(nativeCardPhaseFeedback('confirm_required')).not.toContain('最终确认')
 for(const phase of ['benchmark_previewed','confirm_required','approved','unknown']){
  expect(nativeCardPhaseFeedback(phase)).not.toMatch(/已启动|已完成|已退出|验收成功/u)
 }
})
