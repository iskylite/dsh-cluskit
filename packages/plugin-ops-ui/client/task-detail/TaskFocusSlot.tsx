import {useState,type ReactNode} from 'react'
import {Button,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {MultilineField} from '../multiline-field.tsx'

export type FocusSlotState='waiting_answer'|'pending_approval'|'pending_acceptance'|'failed_diagnostic'|'running_watchdog'

export interface FocusEvidenceItem {
 id:string
 label:string
 onOpen?:()=>void
}

export interface TaskFocusSlotProps {
 state:FocusSlotState
 title:string
 summary?:string
 detail?:ReactNode
 evidence?:readonly FocusEvidenceItem[]
 replyPlaceholder?:string
 busy?:boolean
 submitLabel?:string
 cancelLabel?:string
 onSubmitReply?:(text:string)=>void
 onApprove?:()=>void
 onReject?:()=>void
 onViewDiagnostic?:()=>void
 extraFooter?:ReactNode
}

const stateMeta:Record<FocusSlotState,{badge:string;tone:'warning'|'danger'|'info'|'success'}>={
 waiting_answer:{badge:'待补充答复',tone:'warning'},
 pending_approval:{badge:'待审批确认',tone:'warning'},
 pending_acceptance:{badge:'待人工验收',tone:'info'},
 failed_diagnostic:{badge:'异常诊断',tone:'danger'},
 running_watchdog:{badge:'Watchdog 告警',tone:'warning'},
}

/**
 * 5-state TaskFocusSlot (UI_V2/10 & 11):
 * - Capped height with [↕展开全部] toggle
 * - Bottom buttons strictly right-aligned (S1)
 * - Direct multiline textarea for suspended Worker replies
 * - Clickable acceptance evidence items
 */
export function TaskFocusSlot({
 state,
 title,
 summary,
 detail,
 evidence,
 replyPlaceholder='输入答复直接下发至挂起 Worker…',
 busy=false,
 submitLabel,
 cancelLabel,
 onSubmitReply,
 onApprove,
 onReject,
 onViewDiagnostic,
 extraFooter,
}:TaskFocusSlotProps){
 const [expanded,setExpanded]=useState(false)
 const [replyText,setReplyText]=useState('')
 const meta=stateMeta[state]
 const effectiveSubmit=submitLabel??(state==='waiting_answer'?'发送答复':state==='pending_approval'?'确认执行':state==='pending_acceptance'?'验收通过':'确认')
 const effectiveCancel=cancelLabel??(state==='pending_acceptance'?'驳回并补充':state==='pending_approval'?'暂不执行':undefined)

 return <section className={`ck-td-card ck-td-focus is-${state}`} data-testid="task-focus-slot" data-state={state}>
  <header className="ck-td-card-head">
   <strong className="ck-td-card-title ck-td-ellipsis" title={title}>{title}</strong>
   <div className="ck-td-head-right">
    <DshTag tone={meta.tone}>{meta.badge}</DshTag>
    {(detail||summary)&&<Button size="sm" variant="ghost" onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'↕展开全部'}</Button>}
   </div>
  </header>
  {(summary||detail)&&<div className={`ck-td-focus-body${expanded?' is-expanded':''}`}>
   {summary&&<p className="ck-td-focus-summary">{summary}</p>}
   {detail}
  </div>}
  {evidence&&evidence.length>0&&<div className="ck-td-evidence-list" aria-label="验收证据">
   {evidence.map(ev=><Button key={ev.id} size="sm" variant="outline" className="ck-td-evidence-chip" title={`打开证据：${ev.label}`}
    disabled={!ev.onOpen} onClick={ev.onOpen}>
    {ev.label} ›
   </Button>)}
  </div>}
  {state==='waiting_answer'&&onSubmitReply&&<div className="ck-td-reply-box">
   <MultilineField aria-label="答复挂起 Worker" rows={3} maxLength={4000} disabled={busy} value={replyText}
    placeholder={replyPlaceholder} onChange={e=>setReplyText(e.target.value)}/>
  </div>}
  <footer className="ck-td-footer-right">
   {extraFooter}
   {state==='failed_diagnostic'&&onViewDiagnostic&&<Button size="sm" variant="outline" onClick={onViewDiagnostic}>查看报错详情 ›</Button>}
   {effectiveCancel&&onReject&&<Button size="sm" variant="outline" disabled={busy} onClick={onReject}>{effectiveCancel}</Button>}
   {state==='waiting_answer'&&onSubmitReply&&<Button size="sm" variant="primary" disabled={busy||!replyText.trim()}
    onClick={()=>{const text=replyText.trim();if(!text)return;onSubmitReply(text);setReplyText('')}}>
    {effectiveSubmit}
   </Button>}
   {(state==='pending_approval'||state==='pending_acceptance')&&onApprove&&<Button size="sm" variant="primary" disabled={busy} onClick={onApprove}>{effectiveSubmit}</Button>}
  </footer>
 </section>
}
