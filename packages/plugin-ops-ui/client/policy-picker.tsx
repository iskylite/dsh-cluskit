import {
 IconBranchOutlineMedium,IconBranchOutlineRegular,IconLayersOutlineMedium,IconLayersOutlineRegular,
 IconSettingsOutlineRegular,IconSlidersTwoOutlineMedium,IconSlidersTwoOutlineRegular,IconWarningOutlineRegular,Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {PolicyMode,PolicyState} from '../src/policy.ts'
import {DshSelect,type DshSelectOption} from './dsh-select.tsx'
import {policyLabels} from './model.ts'
import {describeNextPolicy} from './policy-picker-model.ts'
import './policy-picker.css'

const options:readonly DshSelectOption<PolicyMode>[]=[
 {value:'staged_routing',label:policyLabels.staged_routing,icon:<IconBranchOutlineRegular/>,triggerIcon:<IconBranchOutlineMedium/>},
 {value:'single_model',label:policyLabels.single_model,icon:<IconLayersOutlineRegular/>,triggerIcon:<IconLayersOutlineMedium/>},
 {value:'deterministic_only',label:policyLabels.deterministic_only,icon:<IconSlidersTwoOutlineRegular/>,triggerIcon:<IconSlidersTwoOutlineMedium/>},
]

type Props={
 state:PolicyState
 disabled:boolean
 pending:boolean
 error:string|null
 onDismissError?:()=>void
 onSelect:(mode:PolicyMode)=>void
 onConfigure:()=>void
}

export function PolicyPicker({state,disabled,pending,error,onDismissError,onSelect,onConfigure}:Props){
 const detail=describeNextPolicy(state)
 return <div className="cluskit-policy" data-testid="cluskit-policy" data-cluskit-session-ui>
  <DshSelect value={state.effectiveNext.mode} label="路由策略" options={options} onChange={onSelect} disabled={disabled} pending={pending} variant="composer"
   menuBody={<div className="cluskit-policy-summary" data-testid="cluskit-policy-summary" data-cluskit-session-ui>
    <dl aria-label="此策略的模型分工">
     <div><dt>路由</dt><dd>{detail.router}</dd></div>
     <div><dt>执行</dt><dd>{detail.worker}</dd></div>
     <div><dt>评测</dt><dd>{detail.evaluation}</dd></div>
    </dl>
    {detail.missingDialogueModel&&<p>此策略缺少所需模型，运维对话不调用模型。</p>}
    {detail.stagingNotice&&<p role="status">{detail.stagingNotice}</p>}
   </div>}
   footer={{label:'配置 ›',icon:<IconSettingsOutlineRegular/>,run:onConfigure}}/>
  {error&&<Toast text={error} icon={<IconWarningOutlineRegular/>} onDone={onDismissError??(()=>{})}/>}
 </div>
}
