import type {ReactNode} from 'react'
import {TaskHeaderBar,type TaskHeaderBarProps} from './TaskHeaderBar.tsx'
import {TaskExecutorCard,type TaskExecutorCardProps} from './TaskExecutorCard.tsx'
import {TaskFocusSlot,type TaskFocusSlotProps} from './TaskFocusSlot.tsx'
import {DualPromptCard,type DualPromptCardProps} from './DualPromptCard.tsx'
import {TaskAuditDisclosure,type TaskAuditDisclosureProps} from './TaskAuditDisclosure.tsx'
import './task-detail.css'

export {TaskHeaderBar,TaskExecutorCard,TaskFocusSlot,DualPromptCard,TaskAuditDisclosure}
export {DomainCardFrame,type DomainCardFrameProps} from './DomainCardFrame.tsx'
export type {TaskHeaderBarProps,TaskExecutorCardProps,TaskFocusSlotProps,DualPromptCardProps,TaskAuditDisclosureProps}

export interface TaskDetailShellProps {
 header:TaskHeaderBarProps
 focus?:TaskFocusSlotProps
 executor?:TaskExecutorCardProps
 dualPrompt?:DualPromptCardProps
 audit?:TaskAuditDisclosureProps
 children?:ReactNode
}

/**
 * Unified 420px rightbar TaskDetailShell (UI_V2/10):
 * 1. TaskHeaderBar (ellipsized title + [pause][cancel][more] + status badge)
 * 2. TaskFocusSlot (optional high-priority focus card, tight beneath header)
 * 3. TaskExecutorCard (single main / multi-Worker DAG)
 * 4. Domain body slot (vertical stack, adaptive height capped at 260px per card)
 * 5. DualPromptCard (user prompt + dispatched Worker prompt)
 * 6. TaskAuditDisclosure (collapsed bottom process & audit trail)
 */
export function TaskDetailShell({header,focus,executor,dualPrompt,audit,children}:TaskDetailShellProps){
 return <div className="ck-td-shell" data-testid="task-detail-shell">
  <TaskHeaderBar {...header}/>
  {focus&&<TaskFocusSlot {...focus}/>}
  {executor&&<TaskExecutorCard {...executor}/>}
  {children&&<div className="ck-td-body-stack">{children}</div>}
  {dualPrompt&&<DualPromptCard {...dualPrompt}/>}
  {audit&&<TaskAuditDisclosure {...audit}/>}
 </div>
}
