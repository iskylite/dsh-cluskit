import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'

export interface TaskFileItem{
 id:string
 filename:string
 role:'input'|'stage'|'output'
 sizeBytes:number
 status:string
 detail?:string
 percent?:number
 speedBps?:number
 etaSec?:number|null
 locked?:boolean
}

export interface TaskFilesCardProps{
 items:readonly TaskFileItem[]
 onManageAll:()=>void
 onOpenItem?:(item:TaskFileItem)=>void
 onCancelStage?:(item:TaskFileItem)=>void
}

function fmtSize(bytes:number):string{
 if(bytes>=1024*1024*1024)return `${(bytes/(1024*1024*1024)).toFixed(2)} GB`
 if(bytes>=1024*1024)return `${(bytes/(1024*1024)).toFixed(1)} MB`
 if(bytes>=1024)return `${(bytes/1024).toFixed(1)} KB`
 return `${bytes} B`
}

const roleLabels:Record<TaskFileItem['role'],string>={
 input:'输入表格',
 stage:'远端投递',
 output:'任务产出',
}

/**
 * Touchpoint C (SVG 30): vertical "任务文件（N）" section inside 420px TaskDetailShell.
 */
export function TaskFilesCard({items,onManageAll,onOpenItem,onCancelStage}:TaskFilesCardProps){
 const hasLocked=items.some(i=>i.locked)
 return <section className="ck-td-card" data-testid="task-files-card" style={{padding:'10px 12px',border:'1px solid var(--dsh-border,#e5e7eb)',borderRadius:8,background:'var(--dsh-surface,#fff)'}}>
  <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
   <strong style={{fontSize:13}}>任务文件（{items.length}）</strong>
   <Button size="sm" variant="ghost" onClick={onManageAll}>管理全部 ›</Button>
  </div>
  {items.length===0?<div style={{fontSize:12,color:'var(--dsh-text-muted,#6b7280)'}}>暂无关联文件或投递包</div>:
   <div style={{display:'flex',flexDirection:'column',gap:8}}>
    {items.map(item=><div key={item.id} style={{display:'flex',flexDirection:'column',gap:4,padding:'6px 8px',borderRadius:6,background:'var(--dsh-surface-subtle,#f9fafb)'}}>
     <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8}}>
      <div style={{minWidth:0,flex:1}}>
       <div style={{fontSize:12,fontWeight:500,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={item.filename}>{item.filename}</div>
       <div style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)',display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}>
        <span>{roleLabels[item.role]}</span>
        <span>·</span>
        <span>{fmtSize(item.sizeBytes)}</span>
        {item.detail&&<Tag>{item.detail}</Tag>}
       </div>
      </div>
      <div style={{display:'flex',gap:4,flexShrink:0}}>
       {item.role==='stage'&&item.status==='staging'&&onCancelStage?
        <Button size="sm" variant="outline" onClick={()=>onCancelStage(item)}>取消</Button>:
        onOpenItem&&<Button size="sm" variant="outline" onClick={()=>onOpenItem(item)}>{item.role==='output'?'预览':'查看'}</Button>}
      </div>
     </div>
     {item.role==='stage'&&item.status==='staging'&&typeof item.percent==='number'&&<div style={{display:'flex',flexDirection:'column',gap:2}}>
      <div style={{height:4,borderRadius:2,background:'#e5e7eb',overflow:'hidden'}}>
       <div style={{width:`${Math.min(100,Math.max(0,item.percent))}%`,height:'100%',background:'#2563eb',transition:'width 180ms linear'}}/>
      </div>
      <div style={{fontSize:11,color:'#2563eb'}}>
       {item.percent}%{item.speedBps?` · ${(item.speedBps/(1024*1024)).toFixed(1)} MB/s`:''}{item.etaSec!==null&&item.etaSec!==undefined?` · 剩 ${item.etaSec}s`:''}
      </div>
     </div>}
    </div>)}
   </div>}
  {hasLocked&&<div style={{marginTop:8,fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>活跃任务引用的输入与产出文件已锁定，任务结束前不可删除</div>}
 </section>
}
