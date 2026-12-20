import {OpsDisclosure} from '../ops-content-controls.tsx'

export interface DualPromptCardProps {
 userPrompt:string
 workerPrompt?:string
 defaultOpen?:boolean
}

/**
 * Displays both the user's original prompt and the actual prompt dispatched to the Worker.
 */
export function DualPromptCard({userPrompt,workerPrompt,defaultOpen=false}:DualPromptCardProps){
 return <section className="ck-td-card" data-testid="dual-prompt-card">
  <OpsDisclosure title="原始提示词与下发指令" defaultOpen={defaultOpen}>
   <div className="ck-td-dual-prompt">
    <div className="ck-td-prompt-block">
     <strong>用户原始提示词</strong>
     <pre className="ck-td-pre">{userPrompt||'（无记录）'}</pre>
    </div>
    {workerPrompt!==undefined&&<div className="ck-td-prompt-block">
     <strong>实际下发 Worker 提示词</strong>
     <pre className="ck-td-pre">{workerPrompt||'（无记录）'}</pre>
    </div>}
   </div>
  </OpsDisclosure>
 </section>
}
