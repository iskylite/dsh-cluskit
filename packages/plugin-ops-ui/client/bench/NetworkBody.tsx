import {useEffect,useId,useMemo,useRef,useState} from 'react'
import {SegmentedTabs,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DomainCardFrame} from '../task-detail/DomainCardFrame.tsx'
import {OpsDataTable,type OpsTableColumn} from '../ops-data-table.tsx'
import {MatrixHeatmapView,type HslSummaryMetrics,type MatrixDataSet} from './MatrixHeatmapView.tsx'
import {RawLogButton,type RawLogSource} from './RawLogViewer.tsx'
import './bench-views.css'

export interface OsuRow {
 test:string
 size:string
 latencyUs?:number
 bwMBs?:number
}

export interface IbPerfRow {
 tool:string
 pair:string
 bwGb:number
 msgRate?:number
 status:'ok'|'warn'
}

export interface NetworkBodyProps {
 osuPt2Pt?:readonly OsuRow[]
 osuColl?:readonly OsuRow[]
 ibPerf?:readonly IbPerfRow[]
 hslMatrices?:readonly MatrixDataSet[]
 hslAnchors?:readonly string[]
 hslSummary?:HslSummaryMetrics
 rocmMatrices?:readonly MatrixDataSet[]
 requestedMetrics?:readonly string[]
 rawLogs?:readonly RawLogSource[]
}

/**
 * NetworkBody (UI_V2/17):
 * Dynamically renders only network metrics that have data or were explicitly requested.
 * Hides SegmentedTabs when only a single metric is visible.
 */
export function NetworkBody({
 osuPt2Pt=[],
 osuColl=[],
 ibPerf=[],
 hslMatrices=[],
 hslAnchors=[],
 hslSummary,
 rocmMatrices=[],
 requestedMetrics=[],
 rawLogs=[],
}:NetworkBodyProps){
 const uid=useId()
 const userPicked=useRef(false)
 const hasPt2Pt=osuPt2Pt.length>0||ibPerf.length>0||requestedMetrics.includes('pt2pt')
 const hasColl=osuColl.length>0||requestedMetrics.includes('coll')
 const hasHsl=hslMatrices.length>0||requestedMetrics.includes('hsl')
 const hasRocm=rocmMatrices.length>0||requestedMetrics.includes('rocm')
 const visibleTabs=useMemo(()=>{
  const list:Array<{key:'pt2pt'|'coll'|'hsl'|'rocm';label:string}>=[]
  if(hasPt2Pt)list.push({key:'pt2pt',label:'OSU/IBPerf'})
  if(hasColl)list.push({key:'coll',label:'OSU 集合'})
  if(hasHsl)list.push({key:'hsl',label:'HSL 8×8'})
  if(hasRocm)list.push({key:'rocm',label:'ROCm 6 矩阵'})
  return list
 },[hasPt2Pt,hasColl,hasHsl,hasRocm])
 const preferredTab:'pt2pt'|'coll'|'hsl'|'rocm'=hslMatrices.length?'hsl':rocmMatrices.length?'rocm':osuPt2Pt.length||ibPerf.length?'pt2pt':osuColl.length?'coll':(visibleTabs[0]?.key??'pt2pt')
 const [tab,setTab]=useState<'pt2pt'|'coll'|'hsl'|'rocm'>(preferredTab)
 const activeTab=visibleTabs.length>0&&!visibleTabs.some(t=>t.key===tab)?visibleTabs[0]!.key:tab
 useEffect(()=>{
  if(userPicked.current)return
  if(visibleTabs.length>0&&!visibleTabs.some(t=>t.key===tab))setTab(preferredTab)
  else if(activeTab!==tab)setTab(activeTab)
 },[tab,activeTab,preferredTab,visibleTabs])
 const [anchor,setAnchor]=useState(hslAnchors[0]??'')
 const effectiveAnchor=anchor&&hslAnchors.includes(anchor)?anchor:(hslAnchors[0]??'')
 const logBtn=<RawLogButton sources={rawLogs} title="网络基准原始日志（run.log）"/>
 const osuCols=useMemo<OpsTableColumn<OsuRow>[]>(()=>[
  {key:'test',header:'测项',mono:true,render:r=>r.test},
  {key:'size',header:'Size',mono:true,render:r=>r.size},
  {key:'latency',header:'延迟 (μs)',mono:true,render:r=>r.latencyUs??'—'},
  {key:'bw',header:'带宽 (MB/s)',mono:true,render:r=>r.bwMBs??'—'},
 ],[])
 const osuCollCols=useMemo<OpsTableColumn<OsuRow>[]>(()=>[
  {key:'test',header:'算子',mono:true,render:r=>r.test},
  {key:'size',header:'Size',mono:true,render:r=>r.size},
  {key:'latency',header:'延迟 (μs)',mono:true,render:r=>r.latencyUs??'—'},
  {key:'bw',header:'带宽 (MB/s)',mono:true,render:r=>r.bwMBs??'—'},
 ],[])
 const ibCols=useMemo<OpsTableColumn<IbPerfRow>[]>(()=>[
  {key:'tool',header:'工具',mono:true,render:r=>r.tool},
  {key:'pair',header:'链路对端',mono:true,render:r=>r.pair},
  {key:'bw',header:'带宽 (Gb/s)',mono:true,render:r=>r.bwGb.toFixed(1)},
  {key:'status',header:'状态',render:r=><DshTag tone={r.status==='ok'?'success':'warning'}>{r.status==='ok'?'达标':'偏低'}</DshTag>},
 ],[])

 if(!visibleTabs.length){
  return <div className="ck-bb-stack" data-testid="network-body">
   <DomainCardFrame title="网络基准" headerActions={logBtn} testId="network-empty-card">
    <div className="ck-db-empty">暂无已采集的网络基准数据</div>
   </DomainCardFrame>
  </div>
 }

 return <div className="ck-bb-stack" data-testid="network-body">
  {visibleTabs.length>1&&<SegmentedTabs size="sm" label="网络测试视图" value={activeTab} onChange={v=>{userPicked.current=true;setTab(v as typeof tab)}} items={
   visibleTabs.map(t=>({id:`${uid}-tab-${t.key}`,value:t.key,label:t.label,panelId:`${uid}-panel-${t.key}`})) as [{id:string;value:'pt2pt'|'coll'|'hsl'|'rocm';label:string;panelId:string},...{id:string;value:'pt2pt'|'coll'|'hsl'|'rocm';label:string;panelId:string}[]]
  }/>}
  {activeTab==='pt2pt'&&<>
   {(osuPt2Pt.length>0||ibPerf.length===0)&&<DomainCardFrame title="OSU 点对点" headerActions={logBtn} testId="net-osu-pt2pt-card">
    <OpsDataTable
     columns={osuCols}
     rows={osuPt2Pt}
     getRowKey={(r,i)=>`${r.test}:${r.size}:${i}`}
     tableClassName="ck-db-table"
     emptyText="暂无 OSU 点对点数据"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="OSU 点对点分页"
    />
   </DomainCardFrame>}
   {(ibPerf.length>0||osuPt2Pt.length===0)&&<DomainCardFrame title="IBPerf 吞吐" headerActions={logBtn} testId="net-ibperf-card">
    <OpsDataTable
     columns={ibCols}
     rows={ibPerf}
     getRowKey={(r,i)=>`${r.tool}:${r.pair}:${i}`}
     tableClassName="ck-db-table"
     emptyText="暂无 IBPerf 数据"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="IBPerf 分页"
    />
   </DomainCardFrame>}
  </>}
  {activeTab==='coll'&&<DomainCardFrame title="OSU 集合通信" headerActions={logBtn} testId="net-osu-coll-card">
   <OpsDataTable
    columns={osuCollCols}
    rows={osuColl}
    getRowKey={(r,i)=>`${r.test}:${r.size}:${i}`}
    tableClassName="ck-db-table"
    emptyText="暂无 OSU 集合通信数据"
    compact
    freezeFirstColumn="auto"
    pageSize={10}
    paginationAriaLabel="OSU 集合分页"
   />
  </DomainCardFrame>}
  {activeTab==='hsl'&&<MatrixHeatmapView mode="hsl" title="HSL 联机卡×卡热力图" matrices={hslMatrices}
   anchorOptions={hslAnchors} selectedAnchor={effectiveAnchor} onAnchorChange={setAnchor} hslSummary={hslSummary} headerActions={logBtn}/>}
  {activeTab==='rocm'&&<MatrixHeatmapView mode="rocm" title="ROCm 单机带宽（全 6 矩阵）" matrices={rocmMatrices} headerActions={logBtn}/>}
 </div>
}
