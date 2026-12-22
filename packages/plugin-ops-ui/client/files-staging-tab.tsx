import {useCallback,useEffect,useMemo,useState} from 'react'
import {Button,Input,SegmentedTabs,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {subscribeUiInvalidation} from './ui-invalidation.ts'

export interface LocalArtifactRow{
 artifactId:string
 filename:string
 kind:'table'|'document'|'binary'|'text'
 sizeBytes:number
 sha256:string
 taskId?:string|null
 taskCode?:string|null
 status:string
 locked:boolean
 createdAt:number
}

export interface StagedArtifactRow{
 stageId:string
 connectionId:string
 connectionName:string
 transport:string
 stagingRoot:string
 freeBytes?:number|null
 filename:string
 remotePath:string
 sizeBytes:number
 sha256:string
 status:string
 ttlHours?:number|null
 locked:boolean
 updatedAt:number
}

export interface FilesStagingTabProps{
 sessionId:string
 call:<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
 onOpenTask?:(taskId:string)=>void
}

function fmtSize(bytes:number):string{
 if(bytes>=1024*1024*1024)return `${(bytes/(1024*1024*1024)).toFixed(2)} GB`
 if(bytes>=1024*1024)return `${(bytes/(1024*1024)).toFixed(1)} MB`
 if(bytes>=1024)return `${(bytes/1024).toFixed(1)} KB`
 return `${bytes} B`
}

const kindLabels:Record<LocalArtifactRow['kind'],string>={
 table:'表格',
 document:'文档',
 binary:'固件制品',
 text:'文本材料',
}

const statusLabels:Record<string,string>={
 registered:'已登记',
 parsed:'已解析',
 staging:'投递中',
 staged:'已投递',
 output:'已产出',
 archived:'已归档',
 ready:'已就绪',
 dedup_hit:'秒传复用',
 failed:'失败',
 cancelled:'已取消',
 cleaned:'已清理',
}

/**
 * Touchpoint D (SVG 30): Rightbar standalone "文件与暂存" Tab (`cluskit-files`, title "文件").
 * Uses OpsDataTable + natural-width SegmentedTabs.
 */
export function DockFilesStagingPage({sessionId,call,onOpenTask}:FilesStagingTabProps){
 const [tab,setTab]=useState<'local'|'remote'>('local')
 const [category,setCategory]=useState<'all'|'table'|'document'|'binary'|'text'>('all')
 const [query,setQuery]=useState('')
 const [localRows,setLocalRows]=useState<LocalArtifactRow[]>([])
 const [remoteRows,setRemoteRows]=useState<StagedArtifactRow[]>([])
 const [notice,setNotice]=useState<string|null>(null)
 const [busy,setBusy]=useState(false)

 const load=useCallback(async()=>{
  try{
   const [localRes,remoteRes]=await Promise.all([
    call<{items:LocalArtifactRow[]}>('cluskit.ui/listArtifacts',{sessionId}),
    call<{items:StagedArtifactRow[]}>('cluskit.ui/listStagedArtifacts',{sessionId}),
   ])
   setLocalRows(localRes?.items??[])
   setRemoteRows(remoteRes?.items??[])
  }catch{
   setNotice('读取文件与暂存台账失败，请稍后重试。')
  }
 },[call,sessionId])

 useEffect(()=>{void load()},[load])
 useEffect(()=>subscribeUiInvalidation(()=>{void load()},{domains:['all'],sessionId}),[load,sessionId])

 const filteredLocal=useMemo(()=>{
  const q=query.trim().toLowerCase()
  return localRows.filter(r=>{
   if(category!=='all'&&r.kind!==category)return false
   if(!q)return true
   return r.filename.toLowerCase().includes(q)||r.sha256.toLowerCase().includes(q)||(r.taskCode??r.taskId??'').toLowerCase().includes(q)
  })
 },[localRows,category,query])

 const groupedRemote=useMemo(()=>{
  const map=new Map<string,{connectionId:string;connectionName:string;transport:string;stagingRoot:string;freeBytes:number|null;items:StagedArtifactRow[]}>()
  for(const row of remoteRows){
   let g=map.get(row.connectionId)
   if(!g){
    g={connectionId:row.connectionId,connectionName:row.connectionName,transport:row.transport,stagingRoot:row.stagingRoot,freeBytes:row.freeBytes??null,items:[]}
    map.set(row.connectionId,g)
   }
   g.items.push(row)
  }
  return [...map.values()]
 },[remoteRows])

 const totalLocalBytes=useMemo(()=>localRows.reduce((s,r)=>s+r.sizeBytes,0),[localRows])

 const deleteLocal=async(artifactId:string)=>{
  setBusy(true);setNotice(null)
  try{
   await call('cluskit.ui/deleteArtifact',{sessionId,artifactId})
   await load()
  }catch{setNotice('删除失败：文件可能正被活跃任务引用。')}
  finally{setBusy(false)}
 }

 const cleanupUnreferenced=async()=>{
  setBusy(true);setNotice(null)
  try{
   const res=await call<{removed:number}>('cluskit.ui/cleanupUnreferencedArtifacts',{sessionId})
   setNotice(`已清理 ${res?.removed??0} 个未引用文件。`)
   await load()
  }catch{setNotice('清理未引用文件失败。')}
  finally{setBusy(false)}
 }

 const cleanupExpired=async()=>{
  setBusy(true);setNotice(null)
  try{
   const res=await call<{removed:number}>('cluskit.ui/cleanupExpiredStagedArtifacts',{sessionId})
   setNotice(`已清理 ${res?.removed??0} 个过期远端暂存文件。`)
   await load()
  }catch{setNotice('清理过期远端暂存失败。')}
  finally{setBusy(false)}
 }

 const localColumns:readonly OpsTableColumn<LocalArtifactRow>[]=[
  {key:'filename',header:'文件名',render:r=><span title={r.filename} style={{fontWeight:500}}>{r.filename}</span>},
  {key:'kind',header:'分类',render:r=><Tag>{kindLabels[r.kind]}</Tag>},
  {key:'size',header:'大小',render:r=>fmtSize(r.sizeBytes)},
  {key:'sha256',header:'SHA256',render:r=><code>{r.sha256.slice(0,8)}</code>},
  {key:'task',header:'关联任务',render:r=>r.taskId?
   <Button size="sm" variant="ghost" onClick={()=>onOpenTask?.(r.taskId!)}>{r.taskCode??r.taskId.slice(0,8)}</Button>:'—'},
  {key:'status',header:'状态',render:r=><Tag>{statusLabels[r.status]??r.status}</Tag>},
  {key:'actions',header:'操作',render:r=>r.locked?
   <Tag>锁</Tag>:
   <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void deleteLocal(r.artifactId)}>删</Button>},
 ]

 const remoteColumns:readonly OpsTableColumn<StagedArtifactRow>[]=[
  {key:'filename',header:'文件名',render:r=><span title={r.filename}>{r.filename}</span>},
  {key:'remotePath',header:'远端路径',render:r=><code title={r.remotePath}>{r.remotePath}</code>},
  {key:'size',header:'大小',render:r=>fmtSize(r.sizeBytes)},
  {key:'sha256',header:'SHA256',render:r=><code>{r.sha256.slice(0,8)}</code>},
  {key:'ttl',header:'TTL',render:r=>r.ttlHours!=null?`TTL ${r.ttlHours}h`:'—'},
  {key:'actions',header:'操作',render:r=>r.locked?<Tag>引用中 · 锁</Tag>:
   <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void cleanupExpired()}>清理</Button>},
 ]

 return <div data-testid="cluskit-files-staging-tab" style={{display:'flex',flexDirection:'column',gap:12,padding:12}}>
  <SegmentedTabs size="sm" label="文件与暂存视图" value={tab} onChange={v=>setTab(v as 'local'|'remote')} items={[
   {value:'local',id:'files-tab-local',panelId:'files-panel-local',label:`本地附件与制品 (${localRows.length})`},
   {value:'remote',id:'files-tab-remote',panelId:'files-panel-remote',label:`远端 MCP 暂存 (${groupedRemote.length} 连接)`},
  ]}/>
  {notice&&<div style={{fontSize:12,color:'var(--dsh-text-muted,#4b5563)',padding:'6px 8px',background:'var(--dsh-surface-subtle,#f3f4f6)',borderRadius:6}}>{notice}</div>}

  {tab==='local'?<>
   <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
    <span style={{fontSize:12,color:'var(--dsh-text-muted,#6b7280)'}}>本地占用 {fmtSize(totalLocalBytes)} · {localRows.length} 个文件</span>
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>void cleanupUnreferenced()}>清理未引用</Button>
   </div>
   <div style={{display:'flex',gap:6,flexWrap:'wrap',alignItems:'center'}}>
    {(['all','table','document','binary','text'] as const).map(k=><Button key={k} size="sm" variant={category===k?'primary':'outline'} onClick={()=>setCategory(k)}>
     {k==='all'?'全部':k==='text'?'文本':kindLabels[k]}
    </Button>)}
   </div>
   <Input placeholder="搜索文件名 / 任务 / 哈希…" value={query} onChange={e=>setQuery(e.target.value)}/>
   <OpsDataTable
    columns={localColumns}
    rows={filteredLocal}
    getRowKey={r=>r.artifactId}
    pageSize={10}
    freezeFirstColumn="auto"
    emptyText="暂无本地附件或制品"
   />
  </>:<>
   <div style={{display:'flex',justifyContent:'flex-end'}}>
    <Button size="sm" variant="outline" disabled={busy} onClick={()=>void cleanupExpired()}>清理过期</Button>
   </div>
   {groupedRemote.length===0?<div style={{fontSize:12,color:'var(--dsh-text-muted,#6b7280)'}}>暂无远端 MCP 暂存记录</div>:
    groupedRemote.map(g=><details key={g.connectionId} open style={{border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:8,padding:8}}>
     <summary style={{cursor:'pointer',display:'flex',justifyContent:'space-between',fontSize:12,fontWeight:500,marginBottom:8}}>
      <span>{g.connectionName} ({g.transport}) · {g.stagingRoot}</span>
      <span style={{color:'var(--dsh-text-muted,#6b7280)'}}>远端剩余 {g.freeBytes!=null?fmtSize(g.freeBytes):'未知'} · {g.items.length} 个暂存文件</span>
     </summary>
     <OpsDataTable
      columns={remoteColumns}
      rows={g.items}
      getRowKey={r=>r.stageId}
      pageSize={10}
      freezeFirstColumn="auto"
      emptyText="该连接暂无暂存文件"
     />
    </details>)}
  </>}
 </div>
}
