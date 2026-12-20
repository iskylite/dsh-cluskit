import {useMemo,useState} from 'react'
import {Button,Input,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import './domain-bodies.css'

export interface DeliveryNodeRow {
 id:string
 node:string
 pod:string
 status:'passed'|'pending'|'blocked'
 configCoverage:string
 benchCoverage:string
}

export interface DeliveryArtifactItem {
 id:string
 name:string
 path:string
 size?:string
 onOpen?:()=>void
}

export interface DeliveryToolCallRow {
 id:string
 tool:string
 target:string
 status:'ok'|'error'
 duration:string
}

export interface DeliveryBodyProps {
 nodes:readonly DeliveryNodeRow[]
 artifacts:readonly DeliveryArtifactItem[]
 toolCalls:readonly DeliveryToolCallRow[]
}

/**
 * DeliveryBody (UI_V2/10):
 * - Multi-node status / POD / search filter table
 * - Deliverables artifact list
 * - Tool call detail table
 */
export function DeliveryBody({nodes,artifacts,toolCalls}:DeliveryBodyProps){
 const [query,setQuery]=useState('')
 const [status,setStatus]=useState<'all'|DeliveryNodeRow['status']>('all')
 const [page,setPage]=useState(1)
 const pageSize=10

 const filtered=useMemo(()=>{
  const q=query.trim().toLowerCase()
  return nodes.filter(n=>{
   if(status!=='all'&&n.status!==status)return false
   if(!q)return true
   return n.node.toLowerCase().includes(q)||n.pod.toLowerCase().includes(q)
  })
 },[nodes,query,status])

 const totalPages=Math.max(1,Math.ceil(filtered.length/pageSize))
 const safePage=Math.min(page,totalPages)

 return <div className="ck-db-stack" data-testid="delivery-body">
  <DomainCardFrame
   title="交付节点清单"
   subtitle={`${filtered.length} / ${nodes.length} 台`}
   pagination={{page:safePage,totalPages,totalItems:filtered.length,pageSize,onPageChange:setPage}}
   testId="delivery-nodes-card">
   <div className="ck-db-filter-bar">
    <Input value={query} placeholder="搜索节点或 POD…" aria-label="搜索交付节点" onChange={e=>{setQuery(e.target.value);setPage(1)}}/>
    <div className="ck-db-chip-group">
     {(['all','passed','pending','blocked'] as const).map(s=><Button key={s} size="sm" variant={status===s?'primary':'outline'}
      onClick={()=>{setStatus(s);setPage(1)}}>
      {s==='all'?'全部':s==='passed'?'通过':s==='pending'?'待检':'阻塞'}
     </Button>)}
    </div>
   </div>
   <table className="ck-db-table">
    <thead><tr><th>节点 / POD</th><th>配置/压测</th><th>状态</th></tr></thead>
    <tbody>{filtered.length===0?<tr><td colSpan={3} className="ck-db-empty">无匹配节点</td></tr>:filtered.slice((safePage-1)*pageSize,safePage*pageSize).map(n=><tr key={n.id}>
     <td><strong className="mono">{n.node}</strong><div className="ck-td-muted">{n.pod}</div></td>
     <td className="mono ck-db-small">{n.configCoverage} · {n.benchCoverage}</td>
     <td><DshTag tone={n.status==='passed'?'success':n.status==='blocked'?'danger':'warning'}>{n.status==='passed'?'通过':n.status==='blocked'?'阻塞':'待检'}</DshTag></td>
    </tr>)}</tbody>
   </table>
  </DomainCardFrame>
  <DomainCardFrame title="交付产物清单" fullscreenEnabled={false} testId="delivery-artifacts-card">
   {artifacts.length===0?<div className="ck-db-empty">暂无交付产物</div>:artifacts.map(a=><div key={a.id} className="ck-db-kv-row">
    <div className="ck-db-cell-main">
     <strong className="ck-db-ellipsis" title={a.name}>{a.name}</strong>
     <small className="mono ck-td-muted ck-db-ellipsis" title={a.path}>{a.path}{a.size?` · ${a.size}`:''}</small>
    </div>
    {a.onOpen&&<Button size="sm" variant="outline" onClick={a.onOpen}>打开</Button>}
   </div>)}
  </DomainCardFrame>
  <DomainCardFrame title="工具调用明细" fullscreenEnabled={false} testId="delivery-tools-card">
   <table className="ck-db-table">
    <thead><tr><th>工具</th><th>目标</th><th>耗时/结果</th></tr></thead>
    <tbody>{toolCalls.length===0?<tr><td colSpan={3} className="ck-db-empty">暂无工具调用</td></tr>:toolCalls.map(t=><tr key={t.id}>
     <td className="mono ck-db-small">{t.tool}</td>
     <td className="mono ck-db-small">{t.target}</td>
     <td><DshTag tone={t.status==='ok'?'success':'danger'}>{t.duration}</DshTag></td>
    </tr>)}</tbody>
   </table>
  </DomainCardFrame>
 </div>
}
