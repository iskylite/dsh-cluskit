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
 rawLogs?:readonly RawLogSource[]
}

/**
 * NetworkBody (UI_V2/17):
 * - OSU Pt2Pt + IBPerf
 * - OSU Collectives
 * - HSL inter-node matrix heatmap (via MatrixHeatmapView)
 * - ROCm intra-node all 6 matrix heatmaps (via MatrixHeatmapView)
 */
export function NetworkBody({
 osuPt2Pt=[],
 osuColl=[],
 ibPerf=[],
 hslMatrices=[],
 hslAnchors=[],
 hslSummary,
 rocmMatrices=[],
 rawLogs=[],
}:NetworkBodyProps){
 const uid=useId()
 const userPicked=useRef(false)
 const preferredTab:'pt2pt'|'coll'|'hsl'|'rocm'=hslMatrices.length?'hsl':rocmMatrices.length?'rocm':osuPt2Pt.length||ibPerf.length?'pt2pt':osuColl.length?'coll':'pt2pt'
 const [tab,setTab]=useState<'pt2pt'|'coll'|'hsl'|'rocm'>(preferredTab)
 useEffect(()=>{
  if(userPicked.current)return
  const hasCurrent=(tab==='hsl'&&hslMatrices.length>0)||(tab==='rocm'&&rocmMatrices.length>0)||(tab==='pt2pt'&&(osuPt2Pt.length>0||ibPerf.length>0))||(tab==='coll'&&osuColl.length>0)
  if(!hasCurrent&&preferredTab!==tab)setTab(preferredTab)
 },[tab,preferredTab,hslMatrices.length,rocmMatrices.length,osuPt2Pt.length,ibPerf.length,osuColl.length])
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

 return <div className="ck-bb-stack" data-testid="network-body">
  <SegmentedTabs size="sm" label="网络测试视图" value={tab} onChange={v=>{userPicked.current=true;setTab(v as typeof tab)}} items={[
   {id:`${uid}-tab-pt2pt`,value:'pt2pt',label:'OSU/IBPerf',panelId:`${uid}-panel-pt2pt`},
   {id:`${uid}-tab-coll`,value:'coll',label:'OSU 集合',panelId:`${uid}-panel-coll`},
   {id:`${uid}-tab-hsl`,value:'hsl',label:'HSL 8×8',panelId:`${uid}-panel-hsl`},
   {id:`${uid}-tab-rocm`,value:'rocm',label:'ROCm 6 矩阵',panelId:`${uid}-panel-rocm`},
  ]}/>
  {tab==='pt2pt'&&<>
   <DomainCardFrame title="OSU 点对点" headerActions={logBtn} testId="net-osu-pt2pt-card">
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
   </DomainCardFrame>
   <DomainCardFrame title="IBPerf 吞吐" headerActions={logBtn} testId="net-ibperf-card">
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
   </DomainCardFrame>
  </>}
  {tab==='coll'&&<DomainCardFrame title="OSU 集合通信" headerActions={logBtn} testId="net-osu-coll-card">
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
  {tab==='hsl'&&<MatrixHeatmapView mode="hsl" title="HSL 联机卡×卡热力图" matrices={hslMatrices}
   anchorOptions={hslAnchors} selectedAnchor={effectiveAnchor} onAnchorChange={setAnchor} hslSummary={hslSummary} headerActions={logBtn}/>}
  {tab==='rocm'&&<MatrixHeatmapView mode="rocm" title="ROCm 单机带宽（全 6 矩阵）" matrices={rocmMatrices} headerActions={logBtn}/>}
 </div>
}
