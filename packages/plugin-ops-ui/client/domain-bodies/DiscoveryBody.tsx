import {useId,useMemo,useState} from 'react'
import {Button,SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import './domain-bodies.css'

export interface DiscoveryCandidateRow {
 id:string
 name:string
 ip:string
 sn?:string
 mac?:string
 bmcIp?:string
 pod?:string
 status:'ready'|'manual'|'conflict'|'existing'
}

export interface DiscoveryBodyProps {
 candidates:readonly DiscoveryCandidateRow[]
 completed?:boolean
 onOpenNode?:(id:string)=>void
}

const PAGE_SIZE=10
const statusMeta:Record<DiscoveryCandidateRow['status'],{label:string;tone:'success'|'warning'|'danger'|'neutral'}>={
 ready:{label:'可直接纳管',tone:'success'},
 manual:{label:'待人工核验',tone:'warning'},
 conflict:{label:'身份冲突',tone:'danger'},
 existing:{label:'已在台账',tone:'neutral'},
}

/**
 * DiscoveryBody (UI_V2/10):
 * - 4 clickable KPI blocks linked to status filter
 * - Detail / Summary toggle (defaults to summary when completed)
 * - Optional POD distribution (collapses to 0px when no POD data)
 */
export function DiscoveryBody({candidates,completed=false,onOpenNode}:DiscoveryBodyProps){
 const uid=useId()
 const [filter,setFilter]=useState<'all'|DiscoveryCandidateRow['status']>('all')
 const [viewMode,setViewMode]=useState<'detail'|'summary'>(completed?'summary':'detail')
 const [page,setPage]=useState(1)

 const counts=useMemo(()=>{
  const c={all:candidates.length,ready:0,manual:0,conflict:0,existing:0}
  for(const row of candidates)c[row.status]++
  return c
 },[candidates])

 const podDist=useMemo(()=>{
  const map=new Map<string,number>()
  for(const row of candidates){
   if(!row.pod)continue
   map.set(row.pod,(map.get(row.pod)??0)+1)
  }
  return [...map.entries()].sort((a,b)=>b[1]-a[1])
 },[candidates])

 const filtered=useMemo(()=>filter==='all'?candidates:candidates.filter(r=>r.status===filter),[candidates,filter])
 const totalPages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE))
 const safePage=Math.min(page,totalPages)
 const pageRows=filtered.slice((safePage-1)*PAGE_SIZE,safePage*PAGE_SIZE)

 const kpis:{key:DiscoveryCandidateRow['status'];label:string;count:number;cls:string}[]=[
  {key:'ready',label:'可直接纳管',count:counts.ready,cls:'is-ok'},
  {key:'manual',label:'待人工核验',count:counts.manual,cls:'is-warn'},
  {key:'conflict',label:'身份冲突',count:counts.conflict,cls:'is-danger'},
  {key:'existing',label:'已在台账',count:counts.existing,cls:'is-neutral'},
 ]

 const columns=useMemo<OpsTableColumn<DiscoveryCandidateRow>[]>(()=>[
  {key:'name',header:'节点',render:r=>onOpenNode
   ?<Button size="sm" variant="ghost" className="ck-db-link" onClick={()=>onOpenNode(r.id)}>{r.name}</Button>
   :<strong>{r.name}</strong>},
  {key:'ip',header:'管理地址',mono:true,render:r=>r.ip},
  {key:'pod',header:'POD',render:r=>r.pod||'—'},
  {key:'sn',header:'SN',mono:true,render:r=>r.sn||'—'},
  {key:'mac',header:'MAC',mono:true,render:r=>r.mac||'—'},
  {key:'bmcIp',header:'BMC',mono:true,render:r=>r.bmcIp||'—'},
  {key:'status',header:'分类',render:r=><DshTag tone={statusMeta[r.status].tone}>{statusMeta[r.status].label}</DshTag>},
 ],[onOpenNode])

 const wideTable=<OpsDataTable
  columns={columns}
  rows={pageRows}
  getRowKey={r=>r.id}
  tableClassName="ck-db-table ck-db-table-wide"
  emptyText="暂无匹配设备"
  freezeFirstColumn="auto"
  paginationMode="none"
 />

 return <div className="ck-db-stack" data-testid="discovery-body">
  <div className="ck-db-kpi-grid" role="group" aria-label="发现分类统计">
   {kpis.map(k=><Button key={k.key} size="sm" variant={filter===k.key?'primary':'outline'}
    className={`ck-db-kpi-btn ${k.cls}`} onClick={()=>{setFilter(f=>f===k.key?'all':k.key);setPage(1)}}>
    <span className="ck-db-kpi-num mono">{k.count}</span>
    <span className="ck-db-kpi-label">{k.label}</span>
   </Button>)}
  </div>
  {podDist.length>0&&<DomainCardFrame title="POD 分布" testId="discovery-pod-dist" fullscreenEnabled={false}>
   <div className="ck-db-pod-bars">
    {podDist.map(([pod,cnt])=><div key={pod} className="ck-db-pod-row">
     <span className="ck-db-ellipsis" title={pod}>{pod}</span>
     <div className="ck-db-bar-track"><div className="ck-db-bar-fill" style={{width:`${Math.max(4,Math.round(cnt/Math.max(1,candidates.length)*100))}%`}}/></div>
     <span className="mono">{cnt}</span>
    </div>)}
   </div>
  </DomainCardFrame>}
  <DomainCardFrame
   title="发现候选清单"
   subtitle={filter==='all'?`共 ${filtered.length} 台`:`筛选：${statusMeta[filter].label} · ${filtered.length} 台`}
   headerActions={<SegmentedTabs size="sm" label="展示模式" value={viewMode} onChange={v=>setViewMode(v as 'detail'|'summary')}
    items={[{id:`${uid}-tab-summary`,value:'summary',label:'摘要',panelId:`${uid}-panel-summary`},{id:`${uid}-tab-detail`,value:'detail',label:'详情',panelId:`${uid}-panel-detail`}]}/>}
   {...(viewMode==='detail'?{pagination:{page:safePage,totalPages,totalItems:filtered.length,pageSize:PAGE_SIZE,onPageChange:setPage}}:{})}
   fullscreenChildren={viewMode==='detail'?wideTable:undefined}
   testId="discovery-candidates-card">
   {viewMode==='summary'
    ?<div className="ck-db-summary-text">
     扫描共识别 <strong>{counts.all}</strong> 台设备：可直接纳管 <strong>{counts.ready}</strong>、待人工核验 <strong>{counts.manual}</strong>、身份冲突 <strong>{counts.conflict}</strong>、已在台账 <strong>{counts.existing}</strong>。
     {filter!=='all'&&<Button size="sm" variant="ghost" onClick={()=>setFilter('all')}>清除筛选</Button>}
    </div>
    :<OpsDataTable
     columns={columns}
     rows={pageRows}
     getRowKey={r=>r.id}
     tableClassName="ck-db-table"
     emptyText="暂无匹配设备"
     compact
     freezeFirstColumn="auto"
     paginationMode="none"
    />}
  </DomainCardFrame>
 </div>
}
