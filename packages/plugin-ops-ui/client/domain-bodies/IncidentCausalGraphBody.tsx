import {Button,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import './domain-bodies.css'

export interface IncidentStepTiming {
 step:string
 label:string
 duration:string
 status:'done'|'active'|'pending'|'failed'
}

export interface CausalNode {
 id:string
 label:string
 kind:'symptom'|'intermediate'|'root'
 detail?:string
 evidenceLabel?:string
 onOpenEvidence?:()=>void
}

export interface IncidentLockInfo {
 id:string
 target:string
 holder:string
 expiresAt?:string
 active:boolean
}

export interface IncidentCausalGraphBodyProps {
 totalDuration:string
 steps:readonly IncidentStepTiming[]
 causalChain:readonly CausalNode[]
 locks?:readonly IncidentLockInfo[]
}

/**
 * IncidentCausalGraphBody (UI_V2/10 & 14):
 * - Total duration + 5-step timing breakdown
 * - Directed root-cause causal chain with clickable evidence deep-links
 * - Maintenance lock card
 */
export function IncidentCausalGraphBody({totalDuration,steps,causalChain,locks}:IncidentCausalGraphBodyProps){
 return <div className="ck-db-stack" data-testid="incident-causal-body">
  <DomainCardFrame title="故障处置耗时" subtitle={`总用时：${totalDuration}`} fullscreenEnabled={false} testId="incident-timing-card">
   <div className="ck-db-steps">
    {steps.map((s,idx)=><div key={s.step} className={`ck-db-step is-${s.status}`}>
     <span className="ck-db-step-idx mono">{idx+1}</span>
     <span className="ck-db-step-label ck-db-ellipsis" title={s.label}>{s.label}</span>
     <span className="mono ck-td-muted">{s.duration}</span>
    </div>)}
   </div>
  </DomainCardFrame>
  <DomainCardFrame title="根因因果链" testId="incident-causal-card">
   {causalChain.length===0?<div className="ck-db-empty">暂无因果分析结论</div>:<ol className="ck-db-causal-list">
    {causalChain.map((n,idx)=><li key={n.id} className="ck-db-causal-item">
     <div className="ck-db-causal-head">
      <DshTag tone={n.kind==='root'?'danger':n.kind==='intermediate'?'warning':'neutral'}>
       {n.kind==='root'?'根因':n.kind==='intermediate'?'传导':'表象'}
      </DshTag>
      <strong className="ck-db-ellipsis" title={n.label}>{n.label}</strong>
      {n.evidenceLabel&&<Button size="sm" variant="ghost" disabled={!n.onOpenEvidence} onClick={n.onOpenEvidence}>{n.evidenceLabel} ›</Button>}
     </div>
     {n.detail&&<p className="ck-db-causal-detail">{n.detail}</p>}
     {idx<causalChain.length-1&&<div className="ck-db-causal-arrow" aria-hidden="true">↓</div>}
    </li>)}
   </ol>}
  </DomainCardFrame>
  {locks&&locks.length>0&&<DomainCardFrame title="维护锁" fullscreenEnabled={false} testId="incident-locks-card">
   {locks.map(l=><div key={l.id} className="ck-db-kv-row">
    <span className="ck-db-ellipsis"><strong className="mono">{l.target}</strong> · {l.holder}</span>
    <DshTag tone={l.active?'warning':'neutral'}>{l.active?(l.expiresAt?`锁定至 ${l.expiresAt}`:'锁定中'):'已释放'}</DshTag>
   </div>)}
  </DomainCardFrame>}
 </div>
}
