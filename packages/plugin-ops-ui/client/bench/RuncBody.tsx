import {useMemo,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import {RawLogButton,type RawLogSource} from './RawLogViewer.tsx'
import './bench-views.css'

export interface DeepEpRow {
 mode:'ALL'|'HT'|'LL'
 nodes:number
 dispatchGBs:number
 combineGBs:number
 latencyUs?:number
 status:'ok'|'warn'|'fail'
}

export interface RuncCaseRow {
 id:string
 category:'inference'|'pd'|'train'|'smoke_rdma'
 name:string
 metric:string
 value:string
 status:'ok'|'warn'|'fail'
}

export interface RuncBodyProps {
 deepEpRows?:readonly DeepEpRow[]
 otherCases?:readonly RuncCaseRow[]
 requestedMetrics?:readonly string[]
 rawLogs?:readonly RawLogSource[]
}

/**
 * RuncBody (UI_V2/18):
 * Dynamically renders only runc case categories that have data or were explicitly requested.
 * Hides SegmentedTabs when only a single category is visible.
 */
export function RuncBody({deepEpRows=[],otherCases=[],requestedMetrics=[],rawLogs=[]}:RuncBodyProps){
 const hasDeepEp=deepEpRows.length>0||requestedMetrics.includes('deepep')
 const hasInference=otherCases.some(c=>c.category==='inference')||requestedMetrics.includes('inference')
 const hasPd=otherCases.some(c=>c.category==='pd')||requestedMetrics.includes('pd')
 const hasTrain=otherCases.some(c=>c.category==='train')||requestedMetrics.includes('train')
 const hasSmoke=otherCases.some(c=>c.category==='smoke_rdma')||requestedMetrics.includes('smoke_rdma')
 const visibleTabs=useMemo(()=>{
  const list:Array<{key:'deepep'|'inference'|'pd'|'train'|'smoke_rdma';label:string}>=[]
  if(hasDeepEp)list.push({key:'deepep',label:'DeepEP'})
  if(hasInference)list.push({key:'inference',label:'单机推理'})
  if(hasPd)list.push({key:'pd',label:'PD 分离'})
  if(hasTrain)list.push({key:'train',label:'训练'})
  if(hasSmoke)list.push({key:'smoke_rdma',label:'Smoke/RDMA'})
  return list
 },[hasDeepEp,hasInference,hasPd,hasTrain,hasSmoke])
 const [tab,setTab]=useState<'deepep'|'inference'|'pd'|'train'|'smoke_rdma'>(visibleTabs[0]?.key??'deepep')
 const activeTab=visibleTabs.length>0&&!visibleTabs.some(t=>t.key===tab)?visibleTabs[0]!.key:tab
 const [epMode,setEpMode]=useState<'all'|'ALL'|'HT'|'LL'>('all')
 const logBtn=<RawLogButton sources={rawLogs} title="runc 容器算例原始日志（run.log）"/>

 const visibleEp=epMode==='all'?deepEpRows:deepEpRows.filter(r=>r.mode===epMode)
 const catCases=otherCases.filter(c=>c.category===activeTab)
 const epCols=useMemo<OpsTableColumn<DeepEpRow>[]>(()=>[
  {key:'mode',header:'模式',mono:true,render:r=>r.mode},
  {key:'nodes',header:'节点',mono:true,render:r=>`${r.nodes}N`},
  {key:'dispatch',header:'Dispatch',mono:true,render:r=>`${r.dispatchGBs.toFixed(1)} GB/s`},
  {key:'combine',header:'Combine',mono:true,render:r=>`${r.combineGBs.toFixed(1)} GB/s`},
  {key:'status',header:'状态',render:r=><DshTag tone={r.status==='ok'?'success':r.status==='warn'?'warning':'danger'}>{r.status==='ok'?'达标':r.status==='warn'?'偏低':'异常'}</DshTag>},
 ],[])
 const caseCols=useMemo<OpsTableColumn<RuncCaseRow>[]>(()=>[
  {key:'name',header:'算例',mono:true,render:c=>c.name},
  {key:'metric',header:'指标',render:c=>c.metric},
  {key:'value',header:'实测值',mono:true,render:c=><strong>{c.value}</strong>},
  {key:'status',header:'状态',render:c=><DshTag tone={c.status==='ok'?'success':c.status==='warn'?'warning':'danger'}>{c.status==='ok'?'通过':c.status==='warn'?'偏低':'失败'}</DshTag>},
 ],[])

 if(!visibleTabs.length){
  return <div className="ck-bb-stack" data-testid="runc-body">
   <DomainCardFrame title="runc 容器算例" headerActions={logBtn} testId="runc-empty-card">
    <div className="ck-db-empty">暂无已采集的 runc 算例数据</div>
   </DomainCardFrame>
  </div>
 }

 return <div className="ck-bb-stack" data-testid="runc-body">
  {visibleTabs.length>1&&<SegmentedTabs size="sm" label="runc 算例分类" value={activeTab} onChange={v=>setTab(v as typeof tab)} items={
   visibleTabs.map(t=>({id:'ck-tab-'+String(t.key),value:t.key,label:t.label,panelId:'ck-panel-'+String(t.key)})) as [{id:string;value:'deepep'|'inference'|'pd'|'train'|'smoke_rdma';label:string;panelId:string},...{id:string;value:'deepep'|'inference'|'pd'|'train'|'smoke_rdma';label:string;panelId:string}[]]
  }/>}
  {activeTab==='deepep'&&<DomainCardFrame
   title="DeepEP (ALL/HT/LL · 1→10 节点)"
   headerActions={<>
    <SegmentedTabs size="sm" label="DeepEP 模式" value={epMode} onChange={v=>setEpMode(v as typeof epMode)} items={[
     {id:'ck-tab-'+String('all'),value:'all',label:'全部',panelId:'ck-panel-'+String('all')},{id:'ck-tab-'+String('ALL'),value:'ALL',label:'ALL',panelId:'ck-panel-'+String('ALL')},{id:'ck-tab-'+String('HT'),value:'HT',label:'HT',panelId:'ck-panel-'+String('HT')},{id:'ck-tab-'+String('LL'),value:'LL',label:'LL',panelId:'ck-panel-'+String('LL')},
    ]}/>
    {logBtn}
   </>}
   testId="runc-deepep-card">
   <OpsDataTable
    columns={epCols}
    rows={visibleEp}
    getRowKey={(r,i)=>`${r.mode}:${r.nodes}:${i}`}
    tableClassName="ck-db-table"
    emptyText="暂无 DeepEP 数据"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="DeepEP 分页"
   />
  </DomainCardFrame>}
  {activeTab!=='deepep'&&<DomainCardFrame title={`runc 算例 · ${activeTab==='inference'?'单机推理':activeTab==='pd'?'PD 分离':activeTab==='train'?'训练':'Smoke/RDMA'}`} headerActions={logBtn} testId={`runc-${activeTab}-card`}>
   <OpsDataTable
    columns={caseCols}
    rows={catCases}
    getRowKey={c=>c.id}
    tableClassName="ck-db-table"
    emptyText="暂无此类算例数据"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="runc 算例分页"
   />
  </DomainCardFrame>}
 </div>
}
