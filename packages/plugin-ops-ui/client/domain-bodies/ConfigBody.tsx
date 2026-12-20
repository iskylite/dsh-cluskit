import {useId,useMemo,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import './domain-bodies.css'

export interface ConfigCheckItem {
 id:string
 node:string
 item:string
 channel:'inband'|'outband'
 group:'bios'|'bmc'|'driver'|'os'|'network'|'other'
 actual:string
 target:string
 status:'match'|'drift'|'error'
 resetAction?:'bmc_reset'|'host_reboot'|'none'
}

export interface ConfigBodyProps {
 items:readonly ConfigCheckItem[]
}

const groupLabel:Record<ConfigCheckItem['group'],string>={
 bios:'BIOS',bmc:'BMC',driver:'驱动',os:'OS 内核',network:'网络',other:'其他',
}

/**
 * ConfigBody (UI_V2/10):
 * - In-band / out-of-band channel badge attached directly to each config item
 * - Actual -> Target comparison
 * - 4-way view switch: anomalies / all / firmware groups / by node
 */
export function ConfigBody({items}:ConfigBodyProps){
 const uid=useId()
 const [tab,setTab]=useState<'anomalies'|'all'|'firmware'|'byNode'>('anomalies')
 const [page,setPage]=useState(1)
 const pageSize=10

 const anomalies=useMemo(()=>items.filter(i=>i.status!=='match'),[items])
 const activeList=tab==='anomalies'?anomalies:items
 const totalPages=Math.max(1,Math.ceil(activeList.length/pageSize))
 const safePage=Math.min(page,totalPages)

 const firmwareGroups=useMemo(()=>{
  const m=new Map<string,ConfigCheckItem[]>()
  for(const i of items){
   if(i.group!=='bios'&&i.group!=='bmc'&&i.group!=='driver')continue
   const arr=m.get(i.group)??[]
   arr.push(i)
   m.set(i.group,arr)
  }
  return [...m.entries()]
 },[items])

 const byNode=useMemo(()=>{
  const m=new Map<string,ConfigCheckItem[]>()
  for(const i of items){
   const arr=m.get(i.node)??[]
   arr.push(i)
   m.set(i.node,arr)
  }
  return [...m.entries()]
 },[items])

 const configCols=useMemo<OpsTableColumn<ConfigCheckItem>[]>(()=>[
  {key:'item',header:'配置项',maxWidth:200,render:i=>i.item},
  {key:'node',header:'节点',mono:true,render:i=>i.node},
  {key:'channel',header:'通道',render:i=><DshTag tone={i.channel==='outband'?'info':'neutral'}>{i.channel==='outband'?'带外':'带内'}</DshTag>},
  {key:'actual',header:'实测值',mono:true,render:i=>i.actual},
  {key:'target',header:'目标值',mono:true,render:i=>i.target},
  {key:'effect',header:'生效影响',render:i=>i.resetAction==='bmc_reset'?<DshTag tone="warning">仅复位 BMC</DshTag>:i.resetAction==='host_reboot'?<DshTag tone="danger">需重启主机</DshTag>:'—'},
  {key:'status',header:'状态',render:i=><DshTag tone={i.status==='match'?'success':i.status==='drift'?'warning':'danger'}>{i.status==='match'?'一致':i.status==='drift'?'偏差':'失败'}</DshTag>},
 ],[])

 return <div className="ck-db-stack" data-testid="config-body">
  <SegmentedTabs size="sm" label="配置视图" value={tab} onChange={v=>{setTab(v as typeof tab);setPage(1)}} items={[
   {id:`${uid}-tab-anomalies`,value:'anomalies',label:`异常 (${anomalies.length})`,panelId:`${uid}-panel-anomalies`},
   {id:`${uid}-tab-all`,value:'all',label:`全表 (${items.length})`,panelId:`${uid}-panel-all`},
   {id:`${uid}-tab-firmware`,value:'firmware',label:'固件分组',panelId:`${uid}-panel-firmware`},
   {id:`${uid}-tab-byNode`,value:'byNode',label:'按节点',panelId:`${uid}-panel-byNode`},
  ]}/>
  {(tab==='anomalies'||tab==='all')&&<DomainCardFrame
   title={tab==='anomalies'?'配置异常清单':'完整配置核对表'}
   pagination={{page:safePage,totalPages,totalItems:activeList.length,pageSize,onPageChange:setPage}}
   testId="config-items-card">
   <OpsDataTable
    columns={configCols}
    rows={activeList.slice((safePage-1)*pageSize,safePage*pageSize)}
    getRowKey={i=>i.id}
    tableClassName="ck-db-table"
    emptyText="全部配置项已达标"
    compact
    freezeFirstColumn="auto"
    paginationMode="none"
   />
  </DomainCardFrame>}
  {tab==='firmware'&&<DomainCardFrame title="固件与驱动分组" testId="config-firmware-card">
   {firmwareGroups.length===0?<div className="ck-db-empty">无固件/驱动核对项</div>:firmwareGroups.map(([g,list])=>{
    const drift=list.filter(x=>x.status!=='match').length
    return <div key={g} className="ck-db-group-block">
     <div className="ck-db-group-head">
      <strong>{groupLabel[g as ConfigCheckItem['group']]??g}</strong>
      <DshTag tone={drift>0?'warning':'success'}>{drift>0?`偏差 ${drift}/${list.length}`:`全部一致 (${list.length})`}</DshTag>
     </div>
     <div className="ck-db-group-items">{list.slice(0,8).map(x=><div key={x.id} className="ck-db-kv-row">
      <span className="ck-db-ellipsis">{x.node} · {x.item}</span>
      <span className="mono ck-db-small">{x.actual} → {x.target}</span>
     </div>)}</div>
    </div>
   })}
  </DomainCardFrame>}
  {tab==='byNode'&&<DomainCardFrame title="按节点汇总" testId="config-node-card">
   {byNode.length===0?<div className="ck-db-empty">无节点数据</div>:byNode.map(([node,list])=>{
    const drift=list.filter(x=>x.status!=='match').length
    return <div key={node} className="ck-db-kv-row">
     <strong className="mono">{node}</strong>
     <DshTag tone={drift>0?'warning':'success'}>{drift>0?`异常 ${drift} / 共 ${list.length}`:`达标 (${list.length})`}</DshTag>
    </div>
   })}
  </DomainCardFrame>}
 </div>
}
