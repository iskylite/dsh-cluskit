import {useMemo,useState} from 'react'
import {Button,Checkbox,IconCloseOutlineRegular,Input,Modal,Tag as DshTag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from '../dsh-select.tsx'
import './bench-views.css'

export interface RawLogSource {
 id:string
 label:string
 node?:string
 round?:string
 peer?:string
 caseName?:string
 path?:string
 content:string
}

export interface RawLogViewerProps {
 open:boolean
 title?:string|undefined
 sources:readonly RawLogSource[]
 onClose:()=>void
}

const ERROR_LINE_RE=/\b(error|err|fail|failed|fatal|exception|timeout|oom|nccl.*warn|segfault)\b|失败|报错|异常/i

/**
 * Shared RawLogViewer (UI_V2/15–18):
 * Reads run.log content with node/round/peer/case selector, keyword search,
 * word wrap toggle, errors-only filter, copy, and download.
 */
export function RawLogViewer({open,title='原始日志（run.log）',sources,onClose}:RawLogViewerProps){
 const [selectedId,setSelectedId]=useState(sources[0]?.id??'')
 const [search,setSearch]=useState('')
 const [wrap,setWrap]=useState(true)
 const [errorsOnly,setErrorsOnly]=useState(false)
 const [copied,setCopied]=useState(false)

 const active=sources.find(s=>s.id===selectedId)??sources[0]
 const lines=useMemo(()=>{
  if(!active)return []
  const q=search.trim().toLowerCase()
  return active.content.split(/\r?\n/).map((text,idx)=>({num:idx+1,text,isError:ERROR_LINE_RE.test(text)})).filter(l=>{
   if(errorsOnly&&!l.isError)return false
   if(q&&!l.text.toLowerCase().includes(q))return false
   return true
  })
 },[active,search,errorsOnly])

 const errorCount=useMemo(()=>{
  if(!active)return 0
  return active.content.split(/\r?\n/).filter(t=>ERROR_LINE_RE.test(t)).length
 },[active])

 async function copyLog(){
  if(!active)return
  try{
   await navigator.clipboard.writeText(lines.map(l=>l.text).join('\n'))
   setCopied(true)
   setTimeout(()=>setCopied(false),1500)
  }catch{/* clipboard may be unavailable in headless mode */}
 }

 function downloadLog(){
  if(!active)return
  const blob=new Blob([active.content],{type:'text/plain;charset=utf-8'})
  const url=URL.createObjectURL(blob)
  const a=document.createElement('a')
  a.href=url
  a.download=(active.label.replace(/[^a-zA-Z0-9._-]+/g,'_')||'run')+'.log'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
 }

 return <Modal open={open} title={title} closeLabel="关闭" onClose={onClose}>
  <div className="ck-rlv-root" data-testid="raw-log-viewer">
   <div className="ck-rlv-toolbar">
    {sources.length>0&&<DshSelect label="日志来源" value={active?.id??''}
     options={sources.map(s=>({value:s.id,label:s.label}))}
     onChange={v=>{if(v)setSelectedId(v)}}/>}
    <Input value={search} placeholder="搜索关键词…" aria-label="搜索日志" onChange={e=>setSearch(e.target.value)}/>
    <Checkbox label="自动换行" checked={wrap} onChange={setWrap}/>
    <Checkbox label={`仅看错 (${errorCount})`} checked={errorsOnly} onChange={setErrorsOnly}/>
    <DshTag tone="neutral">{lines.length} 行</DshTag>
   </div>
   {active?.path&&<div className="ck-rlv-path mono" title={active.path}>{active.path}</div>}
   <pre className={`ck-rlv-pre mono${wrap?' is-wrap':' is-nowrap'}`}>
    {lines.length===0?'（无匹配日志行）':lines.map(l=><div key={l.num} className={`ck-rlv-line${l.isError?' is-error':''}`}>
     <span className="ck-rlv-lnum">{l.num}</span>
     <span className="ck-rlv-ltxt">{l.text}</span>
    </div>)}
   </pre>
   <footer className="ck-td-footer-right">
    <Button size="sm" variant="outline" disabled={!active} onClick={()=>void copyLog()}>{copied?'已复制':'复制'}</Button>
    <Button size="sm" variant="outline" disabled={!active} onClick={downloadLog}>下载</Button>
    <Button size="sm" variant="primary" icon={<IconCloseOutlineRegular size={12} aria-hidden/>} onClick={onClose}>关闭</Button>
   </footer>
  </div>
 </Modal>
}

export function RawLogButton({sources,label='原始日志',title}:{sources:readonly RawLogSource[];label?:string;title?:string|undefined}){
 const [open,setOpen]=useState(false)
 return <>
  <Button size="sm" variant="outline" disabled={sources.length===0} onClick={()=>setOpen(true)}>{label}</Button>
  <RawLogViewer open={open} title={title} sources={sources} onClose={()=>setOpen(false)}/>
 </>
}
