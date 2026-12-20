import type {ReactNode} from 'react'
import {Button,IconCloseOutlineRegular,IconEllipsisOutlineRegular,IconPauseOutlineRegular,IconPlayOutlineRegular,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'

export interface TaskHeaderBarProps {
 title:string
 domainLabel:string
 statusLabel:string
 statusTone?:'neutral'|'info'|'success'|'warning'|'danger'
 taskId?:string
 paused?:boolean
 busy?:boolean
 canPause?:boolean
 canCancel?:boolean
 onTogglePause?:()=>void
 onCancel?:()=>void
 onMore?:()=>void
 extraActions?:ReactNode
}

/**
 * S2 & S6 compliant TaskDetailShell header bar (420px rightbar).
 * Row 1: single-line ellipsized title (full text in Hover title) + right-aligned [pause][cancel][more].
 * Row 2: domain chip on the left, unified status badge on the right.
 */
export function TaskHeaderBar({
 title,
 domainLabel,
 statusLabel,
 statusTone='neutral',
 taskId,
 paused=false,
 busy=false,
 canPause=true,
 canCancel=true,
 onTogglePause,
 onCancel,
 onMore,
 extraActions,
}:TaskHeaderBarProps){
 return <header className="ck-td-header" data-testid="task-header-bar">
  <div className="ck-td-header-row1">
   <h3 className="ck-td-title" title={title}>{title}</h3>
   <div className="ck-td-header-actions">
    {extraActions}
    {onTogglePause&&<Button size="sm" variant="ghost" className="cluskit-icon-22" disabled={busy||!canPause}
     title={paused?'恢复推进':'暂停任务'} aria-label={paused?'恢复推进':'暂停任务'} onClick={onTogglePause}>
     {paused?<IconPlayOutlineRegular size={13} aria-hidden/>:<IconPauseOutlineRegular size={13} aria-hidden/>}
    </Button>}
    {onCancel&&<Button size="sm" variant="ghost" className="cluskit-icon-22" disabled={busy||!canCancel}
     title="终止任务" aria-label="终止任务" onClick={onCancel}>
     <IconCloseOutlineRegular size={13} aria-hidden/>
    </Button>}
    {onMore&&<Button size="sm" variant="ghost" className="cluskit-icon-22" disabled={busy}
     title="更多操作" aria-label="更多操作" onClick={onMore}>
     <IconEllipsisOutlineRegular size={13} aria-hidden/>
    </Button>}
   </div>
  </div>
  <div className="ck-td-header-row2">
   <span className="ck-td-meta" title={taskId?`${domainLabel} · ${taskId}`:domainLabel}>
    <DshTag tone="neutral">{domainLabel}</DshTag>
    {taskId&&<span className="ck-td-id mono">{taskId}</span>}
   </span>
   <DshTag tone={statusTone}>{statusLabel}</DshTag>
  </div>
 </header>
}
