import type {ReactNode} from 'react'
import {OpsDisclosure} from '../ops-content-controls.tsx'

export interface DualPromptCardProps {
 userPrompt:string
 workerPrompt?:string
 defaultOpen?:boolean
 headerRight?:ReactNode
 extraDelegations?:ReactNode
}

/**
 * Displays the original delegation header, optional handback action, user prompt,
 * extra follow-up delegations, and the execution context / dispatch summary.
 */
export function DualPromptCard({userPrompt,workerPrompt,defaultOpen=false,headerRight,extraDelegations}:DualPromptCardProps){
 return <section className="ck-td-card ck-td-delegation" data-testid="dual-prompt-card">
  <header className="ck-td-card-head">
   <strong className="ck-td-card-title">原始委托</strong>
   {headerRight&&<div className="ck-td-head-right">{headerRight}</div>}
  </header>
  <div className="ck-td-dual-prompt">
   <div className="ck-td-prompt-block is-user">
    <strong>用户原始提示词</strong>
    <p className="ck-td-prompt-text">{userPrompt||'（无记录）'}</p>
   </div>
   {extraDelegations}
   {workerPrompt!==undefined&&<div className="ck-td-prompt-block is-worker">
    <OpsDisclosure title="执行上下文 / 下发摘要" defaultOpen={defaultOpen}>
     <pre className="ck-td-pre" data-testid="dispatched-worker-prompt">{workerPrompt||'（无记录）'}</pre>
    </OpsDisclosure>
   </div>}
  </div>
 </section>
}
