import {useState} from 'react'
import {Button,IconCheckOutlineRegular,IconCloseOutlineRegular,Input,Tag} from '@deepseek-ai/dsh-client-ui-primitives'

export type StageCardState=
 | 'pending_confirm'
 | 'local_hash'
 | 'uploading'
 | 'remote_verify'
 | 'dedup_hit'
 | 'ready'
 | 'failed_space'
 | 'failed'
 | 'cancelled'

export interface StageArtifactCardProps{
 stageId:string
 sourcePath:string
 sizeBytes:number
 sha256:string
 connectionName:string
 remotePath:string
 stagingDir:string
 state:StageCardState
 percent?:number
 speedBps?:number
 etaSec?:number|null
 freeBytes?:number
 requiredBytes?:number
 errorDetail?:string
 onConfirm:()=>void
 onCancel:()=>void
 onOpenApproval?:()=>void
 onRetryWithDir:(newDir:string)=>void
}

function fmtSize(bytes:number):string{
 if(bytes>=1024*1024*1024)return `${(bytes/(1024*1024*1024)).toFixed(2)} GB`
 if(bytes>=1024*1024)return `${(bytes/(1024*1024)).toFixed(1)} MB`
 if(bytes>=1024)return `${(bytes/1024).toFixed(1)} KB`
 return `${bytes} B`
}

/**
 * Touchpoint B (SVG 30): In-chat A2UI staging card evolving in place:
 * 1) Confirmation gate ("待确认")
 * 2) 3-step live SFTP progress ("SFTP 上传中")
 * 3) Instant dedup hit ("⚡ 远端命中同哈希（秒传）")
 * 4) Insufficient space / failure ("✕ 远端暂存空间不足") with change-dir & retry.
 */
export function StageArtifactCard(p:StageArtifactCardProps){
 const [editingDir,setEditingDir]=useState(false)
 const [dirDraft,setDirDraft]=useState(p.stagingDir)

 if(p.state==='pending_confirm'){
  return <div className="cluskit-a2ui-card" data-testid="stage-confirm-card" style={{padding:12,border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:10}}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
    <strong>本地文件投递确认</strong>
    <Tag>待确认</Tag>
   </div>
   <dl style={{display:'grid',gridTemplateColumns:'100px 1fr',gap:'4px 8px',fontSize:12,margin:0}}>
    <dt>源本机路径</dt><dd style={{margin:0}}><code>{p.sourcePath}</code></dd>
    <dt>大小与校验</dt><dd style={{margin:0}}>{fmtSize(p.sizeBytes)} · <code>{p.sha256.slice(0,16)}…</code></dd>
    <dt>目标连接</dt><dd style={{margin:0}}>{p.connectionName}</dd>
    <dt>远端暂存路径</dt><dd style={{margin:0}}><code>{p.remotePath}</code></dd>
   </dl>
   <div style={{marginTop:8,fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>仅授权本次只读读取并投递，不暴露其他本机路径</div>
   <div style={{marginTop:10,display:'flex',justifyContent:'flex-end',gap:8}}>
    <Button size="sm" variant="outline" onClick={p.onCancel}>取消</Button>
    <Button size="sm" variant="primary" onClick={p.onConfirm}>确认投递到远端</Button>
   </div>
  </div>
 }

 if(p.state==='local_hash'||p.state==='uploading'||p.state==='remote_verify'){
  const pct=Math.min(100,Math.max(0,p.percent??0))
  const transferred=Math.round((p.sizeBytes*pct)/100)
  return <div className="cluskit-a2ui-card" data-testid="stage-progress-card" style={{padding:12,border:'1px solid #bfdbfe',borderRadius:10}}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:8}}>
    <strong>正在投递到远端 MCP · {p.connectionName}</strong>
    <Tag>SFTP 上传中</Tag>
   </div>
   <div style={{display:'flex',gap:12,fontSize:11,marginBottom:8}}>
    <span style={{display:'inline-flex',alignItems:'center',gap:4,color:p.state==='local_hash'?'#2563eb':'#16a34a'}}>1. 本地校验 {p.state!=='local_hash'?<IconCheckOutlineRegular size={12}/>:null}</span>
    <span style={{color:p.state==='uploading'?'#2563eb':p.state==='remote_verify'?'#16a34a':'#6b7280'}}>2. SFTP 流式上传 {pct}%</span>
    <span style={{color:p.state==='remote_verify'?'#2563eb':'#6b7280'}}>3. 远端 SHA256</span>
   </div>
   <div style={{height:6,borderRadius:3,background:'#e5e7eb',overflow:'hidden',marginBottom:6}}>
    <div style={{width:`${pct}%`,height:'100%',background:'#2563eb',transition:'width 180ms linear'}}/>
   </div>
   <div style={{fontSize:12,color:'var(--dsh-text-muted,#4b5563)'}}>
    {fmtSize(transferred)} / {fmtSize(p.sizeBytes)}
    {p.speedBps?` · ${(p.speedBps/(1024*1024)).toFixed(1)} MB/s`:''}
    {p.etaSec!==null&&p.etaSec!==undefined?` · 预计剩余 ${p.etaSec}s`:''}
   </div>
   <div style={{marginTop:10,display:'flex',justifyContent:'flex-end',gap:8}}>
    <Button size="sm" variant="outline" onClick={p.onCancel}>取消传输</Button>
   </div>
  </div>
 }

 if(p.state==='dedup_hit'||p.state==='ready'){
  return <div className="cluskit-a2ui-card" data-testid="stage-done-card" style={{padding:12,border:'1px solid #bbf7d0',borderRadius:10}}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:6}}>
    <strong style={{display:'inline-flex',alignItems:'center',gap:4}}>{p.state==='dedup_hit'?'远端命中同哈希（秒传）':<><IconCheckOutlineRegular size={14}/><span>远端文件已就绪</span></>}</strong>
    <Tag>{p.state==='dedup_hit'?'秒传复用':'已完成'}</Tag>
   </div>
   <div style={{fontSize:12,color:'var(--dsh-text-muted,#4b5563)',marginBottom:6}}>
    {p.state==='dedup_hit'?'远端文件已就绪，校验一致，跳过重复上传':'校验通过并已原子落盘，无半截文件风险'}
   </div>
   <div style={{fontSize:12}}><code>{p.remotePath}</code></div>
   <div style={{marginTop:10,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
    <span style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>已自动填入 packagePath，进入固件审批</span>
    {p.onOpenApproval&&<Button size="sm" variant="primary" onClick={p.onOpenApproval}>查看审批 ›</Button>}
   </div>
  </div>
 }

 if(p.state==='cancelled'){
  return <div className="cluskit-a2ui-card" style={{padding:12,border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:10}}>
   <strong>已取消投递</strong>
   <div style={{fontSize:12,color:'var(--dsh-text-muted,#6b7280)',marginTop:4}}>远端临时 .part 文件已清理。</div>
  </div>
 }

 const isSpace=p.state==='failed_space'
 return <div className="cluskit-a2ui-card" data-testid="stage-failed-card" style={{padding:12,border:'1px solid #fecaca',borderRadius:10}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:6}}>
   <strong style={{display:'inline-flex',alignItems:'center',gap:4}}><IconCloseOutlineRegular size={14}/><span>{isSpace?'远端暂存空间不足':'远端文件投递失败'}</span></strong>
   <Tag>失败</Tag>
  </div>
  <div style={{fontSize:12,color:'#991b1b',marginBottom:6}}>
   {isSpace&&p.requiredBytes!==undefined&&p.freeBytes!==undefined
    ?`需 ${fmtSize(p.requiredBytes)}，${p.stagingDir} 仅剩 ${fmtSize(p.freeBytes)}`
    :(p.errorDetail??'请检查网络、磁盘空间与远端权限。')}
  </div>
  <div style={{fontSize:12,marginBottom:8}}>建议操作：切换至大容量磁盘目录（如 /data/staging）</div>
  {editingDir&&<div style={{marginBottom:8}}>
   <Input value={dirDraft} onChange={e=>setDirDraft(e.target.value)} placeholder="/data/staging"/>
  </div>}
  <div style={{display:'flex',justifyContent:'flex-end',gap:8}}>
   <Button size="sm" variant="outline" onClick={()=>setEditingDir(v=>!v)}>改目录</Button>
   <Button size="sm" variant="primary" onClick={()=>p.onRetryWithDir(dirDraft.trim()||p.stagingDir)}>重试</Button>
  </div>
 </div>
}
