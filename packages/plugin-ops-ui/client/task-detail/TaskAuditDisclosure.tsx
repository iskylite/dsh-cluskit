import type {ReactNode} from 'react'
import {OpsDisclosure} from '../ops-content-controls.tsx'

export interface AuditEntry {
 id:string
 time:string
 actor:string
 message:string
}

export interface TaskAuditDisclosureProps {
 entries?:readonly AuditEntry[]
 title?:string
 children?:ReactNode
 defaultOpen?:boolean
}

export function TaskAuditDisclosure({entries,title='任务进程与审计留痕',children,defaultOpen=false}:TaskAuditDisclosureProps){
 const count=entries?.length??0
 return <section className="ck-td-card ck-td-audit" data-testid="task-audit-disclosure">
  <OpsDisclosure title={count>0?`${title} (${count})`:title} defaultOpen={defaultOpen}>
   {entries&&entries.length>0&&<ul className="ck-td-audit-list">
    {entries.map(e=><li key={e.id} className="ck-td-audit-row">
     <span className="mono ck-td-muted">{e.time}</span>
     <strong>{e.actor}</strong>
     <span className="ck-td-audit-msg">{e.message}</span>
    </li>)}
   </ul>}
   {children}
  </OpsDisclosure>
 </section>
}
