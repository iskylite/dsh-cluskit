import {useId,useState,type ReactNode} from 'react'
import {Button,SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import './entity-detail.css'

export type EntityKind='node'|'pod'|'switch'

export interface EntityDetailTab {
 id:string
 label:string
 content:ReactNode
}

export interface EntityDetailShellProps {
 kind:EntityKind
 name:string
 refId:string
 statusLabel:string
 statusTone?:'success'|'warning'|'danger'|'info'|'neutral'
 subtitle?:string
 sshCommand?:string
 onOpenSshTerminal?:(nodeRef:string,sshCommand?:string)=>void
 onBack?:()=>void
 onClose?:()=>void
 headerActions?:ReactNode
 tabs:readonly EntityDetailTab[]
 activeTab?:string
 onTabChange?:(tabId:string)=>void
 summaryMetrics?:readonly {label:string;value:string;tone?:string}[]
}

const kindLabel:Record<EntityKind,string>={
 node:'节点',
 pod:'POD',
 switch:'交换机（前瞻）',
}

/**
 * Unified EntityDetailShell (UI_V2/19):
 * Supports node, POD, and switch (preview) entities.
 * Node view exposes a DSH native terminal SSH entry.
 */
export function EntityDetailShell({
 kind,
 name,
 refId,
 statusLabel,
 statusTone='neutral',
 subtitle,
 sshCommand,
 onOpenSshTerminal,
 onBack,
 onClose,
 headerActions,
 tabs,
 activeTab,
 onTabChange,
 summaryMetrics,
}:EntityDetailShellProps){
 const uid=useId()
 const [innerTab,setInnerTab]=useState(tabs[0]?.id??'')
 const selectedTabId=activeTab??innerTab
 const current=tabs.find(t=>t.id===selectedTabId)??tabs[0]
 const handleTabChange=(next:string)=>{if(onTabChange)onTabChange(next);else setInnerTab(next)}

 return <section className="ck-ed-shell" data-testid="entity-detail-shell" data-kind={kind}>
  <header className="ck-ed-header">
   <div className="ck-ed-header-top">
    <div className="ck-ed-title-group">
     {onBack&&<Button size="sm" variant="ghost" onClick={onBack}>‹ 返回</Button>}
     <h3 className="ck-ed-title" title={name}>@{name.replace(/^@/,'')}</h3>
     <DshTag tone="neutral">{kindLabel[kind]}</DshTag>
    </div>
    <div className="ck-ed-head-actions">
     <DshTag tone={statusTone}>{statusLabel}</DshTag>
     {onClose&&<Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>}
    </div>
   </div>
   <div className="ck-ed-sub-row">
    <span className="mono ck-td-muted ck-ed-ellipsis" title={subtitle?`${refId} · ${subtitle}`:refId}>{refId}{subtitle?` · ${subtitle}`:''}</span>
    <div className="ck-ed-head-actions">
     {kind==='node'&&onOpenSshTerminal&&<Button size="sm" variant="outline" data-testid="entity-open-ssh"
      title={sshCommand?`在 DSH 原生终端打开: ${sshCommand}`:'在 DSH 原生终端打开 SSH'}
      onClick={()=>onOpenSshTerminal(refId,sshCommand)}>
      SSH 终端
     </Button>}
     {headerActions}
    </div>
   </div>
  </header>
  {summaryMetrics&&summaryMetrics.length>0&&<div className="ck-ed-metrics">
   {summaryMetrics.map(m=><div key={m.label} className="ck-ed-metric">
    <span className="ck-td-muted">{m.label}</span>
    <strong className="mono">{m.value}</strong>
   </div>)}
  </div>}
  {tabs.length>0&&<div className="ck-ed-tabs">
   <SegmentedTabs size="sm" label={`${kindLabel[kind]}详情标签`} value={current?.id??''} onChange={handleTabChange}
    items={tabs.map(t=>({id:`${uid}-tab-${String(t.id)}`,value:t.id,label:t.label,panelId:`${uid}-panel-${t.id}`})) as [{id:string;value:string;label:string;panelId:string},...{id:string;value:string;label:string;panelId:string}[]]}/>
  </div>}
  <DomainCardFrame title={current?.label??'详情'} fullscreenEnabled={false} testId="entity-detail-body">
   {current?.content??<div className="ck-db-empty">暂无数据</div>}
  </DomainCardFrame>
 </section>
}
