import {expect,it} from 'vitest'
import {describeNextPolicy} from '../packages/plugin-ops-ui/client/policy-picker-model.ts'
import type {PolicyView} from '../packages/plugin-ops-ui/src/policy.ts'

const baseline:PolicyView={mode:'staged_routing',router:'provider/router',worker:'["provider","worker","high"]',eval:'evaluation/held-out'}
const describe=(next:PolicyView,active:PolicyView=baseline)=>describeNextPolicy({active,effectiveNext:next,revision:2})

it('shows the native stages and actual effective models without a pending notice for the current policy',()=>{
 expect(describe(baseline)).toEqual({
  router:'provider/router',worker:'provider/worker · high',evaluation:'evaluation/held-out',stagingNotice:null,missingDialogueModel:false,
 })
})

it('shows that one-model mode uses the same worker for routing and execution while a turn is in progress',()=>{
 expect(describe({...baseline,mode:'single_model'})).toMatchObject({
  router:'provider/worker · high',worker:'provider/worker · high',evaluation:'evaluation/held-out',stagingNotice:'当前：智能路由，下回合生效',
 })
})

it('does not show unused router or worker refs in rule-only mode, and preserves the separate eval view',()=>{
 expect(describe({...baseline,mode:'deterministic_only'})).toMatchObject({
  router:'不调用模型',worker:'不调用模型',evaluation:'evaluation/held-out',missingDialogueModel:false,
 })
})

it('does not imply dialogue can call the configured model when another required stage is missing',()=>{
 expect(describe({...baseline,router:null})).toMatchObject({router:'未配置',worker:'provider/worker · high',missingDialogueModel:true})
 expect(describe({...baseline,mode:'single_model',worker:null})).toMatchObject({router:'未配置',worker:'未配置',missingDialogueModel:true})
})

it('preserves long model names and shows a staged notice for changing only the evaluation',()=>{
 const model='provider/'+('long-model-'.repeat(12))
 expect(describe({...baseline,eval:model})).toMatchObject({evaluation:model,stagingNotice:'当前：智能路由，下回合生效'})
})
