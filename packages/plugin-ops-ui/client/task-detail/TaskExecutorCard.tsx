import {Button,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'

export interface ExecutorSubagentRow {
 id:string
 label:string
 status:'running'|'completed'|'failed'|'waiting'|'aborted'
 summary?:string
 onOpenProjection?:()=>void
}

export interface ExecutorWorkerNode {
 id:string
 label:string
 role:'main'|'worker'|'subagent'
 status:'pending'|'running'|'completed'|'failed'|'waiting'|'paused'|'cancelled'
 dependsOn?:readonly string[]
 summary?:string
 subagents?:readonly ExecutorSubagentRow[]
 onOpenProjection?:()=>void
 onRetry?:()=>void
 onDelete?:()=>void
}

const statusMap:Record<ExecutorWorkerNode['status']|ExecutorSubagentRow['status'],{text:string;tone:'neutral'|'info'|'success'|'warning'|'danger'}>={
 pending:{text:'待执行',tone:'neutral'},
 running:{text:'执行中',tone:'info'},
 completed:{text:'已完成',tone:'success'},
 failed:{text:'失败',tone:'danger'},
 waiting:{text:'待处理',tone:'warning'},
 paused:{text:'已暂停',tone:'warning'},
 cancelled:{text:'已取消',tone:'neutral'},
 aborted:{text:'已中止',tone:'warning'},
}

export interface TaskExecutorCardProps {
 mode?:'single'|'dag'
 workers:readonly ExecutorWorkerNode[]
 busy?:boolean
}

/**
 * Single main Worker or multi-Worker DAG card with multi-line Subagent independent projection
 * and bordered retry/delete action buttons (aligned with UI_V2/10).
 */
export function TaskExecutorCard({mode='single',workers,busy=false}:TaskExecutorCardProps){
 if(!workers.length)return null
 const isDag=mode==='dag'||workers.length>1
 return <section className="ck-td-card ck-td-executor" data-testid="task-executor-card" data-mode={isDag?'dag':'single'}>
  <header className="ck-td-card-head">
   <span className="ck-td-card-title" title={isDag?'多 Worker 执行编排（DAG）':'执行 Worker'}>{isDag?`多 Worker 编排 (${workers.length})`:'执行 Worker'}</span>
   <DshTag tone="neutral">{isDag?'DAG':'单主'}</DshTag>
  </header>
  <ul className="ck-td-worker-list">
   {workers.map(w=>{
    const st=statusMap[w.status]
    return <li key={w.id} className="ck-td-worker-item">
     <div className="ck-td-worker-row">
      <div className="ck-td-worker-main">
       <strong className="ck-td-ellipsis" title={w.label}>{w.label}</strong>
       {w.dependsOn&&w.dependsOn.length>0&&<small className="ck-td-muted ck-td-ellipsis" title={`前置依赖：${w.dependsOn.join(', ')}`}>依赖: {w.dependsOn.join(', ')}</small>}
      </div>
      <div className="ck-td-worker-actions">
       <DshTag tone={st.tone}>{st.text}</DshTag>
       {w.onOpenProjection&&<Button size="sm" variant="outline" disabled={busy} onClick={w.onOpenProjection}>投影</Button>}
       {w.onRetry&&<Button size="sm" variant="outline" disabled={busy} onClick={w.onRetry}>重试</Button>}
       {w.onDelete&&<Button size="sm" variant="outline" disabled={busy} onClick={w.onDelete}>删除</Button>}
      </div>
     </div>
     {w.summary&&<p className="ck-td-worker-summary" title={w.summary}>{w.summary}</p>}
     {w.subagents&&w.subagents.length>0&&<ul className="ck-td-subagent-list">
      {w.subagents.map(sa=>{
       const sat=statusMap[sa.status]
       return <li key={sa.id} className="ck-td-subagent-row">
        <span className="ck-td-ellipsis" title={sa.label}>↳ {sa.label}</span>
        <div className="ck-td-worker-actions">
         <DshTag tone={sat.tone}>{sat.text}</DshTag>
         {sa.onOpenProjection&&<Button size="sm" variant="ghost" disabled={busy} onClick={sa.onOpenProjection}>投影</Button>}
        </div>
       </li>
      })}
     </ul>}
    </li>
   })}
  </ul>
 </section>
}
