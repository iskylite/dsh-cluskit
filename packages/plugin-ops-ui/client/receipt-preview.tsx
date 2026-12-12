import {useLayoutEffect,useRef,useState} from 'react'
import {Button,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import type {DockReceipt,ReceiptPreviewRef} from '../src/dock-contract.ts'
import type {DockBase} from './dock-pages.tsx'
import {assistantOnly} from './model.ts'
import {OpsDisclosure} from './ops-content-controls.tsx'

type Props={b:DockBase;row:DockReceipt}
type Preview={text:string;sha256:string;sizeBytes:number;previewBytes:number;truncated:boolean;offset?:number}
const id=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=250&&v.trim()===v
const exact=(v:object,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))

// This owner projection only selects a receipt. The RPC verifies its original
// bytes and the current principal independently. Never fall back to a path.
export function previewScope({b,row}:Props){
 const snap=b.assistantStore?.snapshot(),ref=row.previewRef
 if(!id(b.target.taskId)||!b.visible||b.quarantined||b.synchronizing||b.signal.aborted||!ref||!snap||snap.phase!=='ready'||
  !assistantOnly(snap)||snap.current!==b.target.sessionId||!snap.data)return null
 const data=snap.data,task=data.items?.find(item=>item.id===b.target.taskId)
 if(task?.accepted!==true||task.status!=='completed'||task.controlIntent!=='run'||!id(data.assistantId)||
    data.recovery.quarantined!==false||data.recovery.generation!==ref.generation||data.bindingRevision!==ref.bindingRevision||
    !Number.isSafeInteger(ref.bindingRevision)||ref.bindingRevision<1||!Number.isSafeInteger(ref.generation)||ref.generation<1||
    !id(ref.acceptanceId)||!row.sha256||row.sha256!==ref.sha256||!/^[0-9a-f]{64}$/u.test(ref.sha256))return null
 const common=['kind','bindingRevision','generation','acceptanceId','sha256']
 if(ref.kind==='artifact'){
  if(row.kind!=='publication'||row.status!=='applied'||row.id!==ref.publicationId||!id(ref.publicationId)||!id(ref.artifactId)||
     !exact(ref,[...common,'publicationId','artifactId']))return null
 }else if(ref.kind!=='report'||row.kind!=='acceptance'||row.status!=='accepted'||row.id!==ref.acceptanceId||
    !id(ref.reportId)||!id(ref.runId)||!exact(ref,[...common,'reportId','runId']))return null
 return JSON.stringify([snap.current,data.assistantId,task.id,task.revision,task.controlRevision,ref])
}

export function checkedPreview(v:unknown,ref:ReceiptPreviewRef,offset=0,download=false):Preview|null{
 const limit=download===true?256*1024:8192
 const keys=['text','sha256','sizeBytes','previewBytes','truncated']
 if(offset)keys.push('offset')
 if(!v||typeof v!=='object'||!exact(v,keys)||!Number.isSafeInteger(offset)||offset<0)return null
 const p=v as Preview
 if(p.sha256!==ref.sha256||typeof p.text!=='string'||p.text.length>limit||/[\ud800-\udfff]/u.test(p.text)||
    !Number.isSafeInteger(p.sizeBytes)||p.sizeBytes>10*1024*1024||offset>=p.sizeBytes||offset>0&&p.offset!==offset||
    p.previewBytes!==new TextEncoder().encode(p.text).length||p.previewBytes<1||p.previewBytes>limit||
    p.previewBytes>p.sizeBytes-offset||p.truncated!==(p.sizeBytes>offset+p.previewBytes)||
    p.truncated&&(p.sizeBytes-offset<=limit||p.previewBytes<limit-3))return null
 return p
}

// Narrow, optional α4 fileActions surface. Never derive a URL from the task,
// open another picker, or let a caller substitute a workspace path.
export type ReceiptFileActions={
 readonly canSaveAs:boolean
 save(source:{url:string;name:string;mediaType:string;read:(signal:AbortSignal)=>Promise<Blob>},
      mode:'download'|'saveAs'):Promise<{status:'saved';path:string}|{status:'requested'|'cancelled'}>
}

function SaveOriginal({b,row,scope,size}:Props&{scope:string;size:number}){
 const active=useRef<AbortController|null>(null)
 const [status,show]=useState('')
 const service=b.fileActions,store=b.assistantStore
 useLayoutEffect(()=>{
  const stop=()=>{active.current?.abort();active.current=null}
  const off=store?.subscribe(()=>{if(previewScope({b,row})!==scope)stop()})
  return ()=>{off?.();stop()}
 },[scope,size,b.signal,store,service])
 if(!service||typeof service.save!=='function'||typeof service.canSaveAs!=='boolean')return null
 const saveAs=service.canSaveAs
 const save=async()=>{
  const ref=row.previewRef
  if(active.current||!ref||previewScope({b,row})!==scope)return
  const controller=new AbortController()
  active.current=controller
  show('正在核对完整原件…')
  const current=()=>active.current===controller&&previewScope({b,row})===scope
  const {sessionId,taskId}=b.target,report=ref.kind==='report'
  const name='original-'+ref.sha256.slice(0,16)+(report?'.json':'.txt')
  const mediaType=report?'application/json':'text/plain'
  let started=false,verified=false
  try{
   const result=await service.save({url:'',name,mediaType,read:async lifetime=>{
    const signal=AbortSignal.any([lifetime,b.signal,controller.signal])
    const check=()=>{if(signal.aborted||!current())throw Error('original_unavailable')}
    check()
    if(started)throw Error('original_already_read')
    started=true
    // The visible page is not a capability or a download cache. Read again
    // from byte zero via the owner, including when the last page is visible.
    const bytes=new Uint8Array(size),encoder=new TextEncoder()
    for(let offset=0;offset<size;){
     const value=await b.call<unknown>('cluskit.ui/dockReceipts',{sessionId,taskId,preview:ref,download:true,...offset?{previewOffset:offset}:{}},signal)
     check()
     const page=checkedPreview(value,ref,offset,true)
     if(!page||page.sizeBytes!==size)throw Error('original_unavailable')
     bytes.set(encoder.encode(page.text),offset)
     offset+=page.previewBytes
    }
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
    check()
    if(Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('')!==ref.sha256)throw Error('original_unavailable')
    // The final page and the async digest can straddle a revision or
    // acceptance change. Recheck this exact selection with the owner before
    // handing the Blob to α4. Never open a path from the native save receipt.
    const proof=await b.call<unknown>('cluskit.ui/dockReceipts',{sessionId,taskId,preview:ref},signal)
    check()
    const original=checkedPreview(proof,ref)
    if(!original||original.sizeBytes!==size||!encoder.encode(original.text).every((v,i)=>v===bytes[i]))
     throw Error('original_unavailable')
    verified=true
    return new Blob([bytes],{type:mediaType})
   }},saveAs?'saveAs':'download')
   if(!current())return
   if(result.status==='cancelled'&&exact(result,['status']))show('已取消。')
   else if(verified&&!saveAs&&result.status==='requested'&&exact(result,['status']))show('已请求下载，请在浏览器中确认。')
   else if(verified&&saveAs&&result.status==='saved'&&exact(result,['status','path'])&&
    typeof result.path==='string'&&/^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\)[^\0]+$/iu.test(result.path))show('已保存原件。')
   else show('未能确认保存，请重新查看回执。')
  }catch{if(current())show('未能确认保存，请重新查看回执。')}
  finally{controller.abort();if(active.current===controller)active.current=null}
 }
 return <div className="cluskit-dock-actions">
  <Button type="button" variant="outline" size="sm" disabled={!!active.current} onClick={()=>void save()}>{saveAs?'原件另存为…':'下载原件'}</Button>
  {status&&<span role="status">{status}</span>}
 </div>
}

function Original({b,row,scope}:Props&{scope:string}){
 const [original,set]=useState<Preview|null>()
 // Keep only the byte positions. Even going back requires a fresh owner read.
 const [page,turn]=useState({offsets:[0],size:0})
 const offset=page.offsets.at(-1)!
 const store=b.assistantStore,ref=row.previewRef
 useLayoutEffect(()=>{
  if(!store||!ref)return
  set(undefined)
  const control=new AbortController(),signal=control.signal
  const clear=()=>{control.abort();set(null)}
  const current=()=>!signal.aborted&&previewScope({b,row})===scope
  const off=store.subscribe(()=>{if(!current())clear()})
  b.signal.addEventListener('abort',clear,{once:true})
  // DisclosureRow mounts its children only while open. Skip a stale mount
  // (including a StrictMode rehearsal), and never cache text across openings.
  queueMicrotask(async()=>{
   if(!current())return
   try{
    const {sessionId,taskId}=b.target
    const v=await b.call<unknown>('cluskit.ui/dockReceipts',{sessionId,taskId,preview:ref,...offset?{previewOffset:offset}:{}},signal)
    const slice=checkedPreview(v,ref,offset)
    if(current())set(page.size&&page.size!==slice?.sizeBytes?null:slice)
   }catch{if(current())set(null)}
  })
  return ()=>{off();b.signal.removeEventListener('abort',clear);control.abort()}
 },[scope,b.call,b.signal,store,page])
 if(original===undefined)return <p role="status">正在核对原件…</p>
 if(!original)return <p role="status">无法核对原件，请重新查看回执。</p>
 return <>
  {offset||original.truncated?<nav className="cluskit-dock-actions" aria-label="已验收原件分页">
   <Button type="button" variant="outline" size="sm" disabled={!offset}
    onClick={()=>turn({offsets:page.offsets.slice(0,-1),size:original.sizeBytes})}>上一页</Button>
   <Tag tone="neutral">{offset+1}–{offset+original.previewBytes} / {original.sizeBytes} 字节</Tag>
   <Button type="button" variant="outline" size="sm" disabled={!original.truncated}
    onClick={()=>turn({offsets:[...page.offsets,offset+original.previewBytes],size:original.sizeBytes})}>下一页</Button>
  </nav>:<Tag tone="neutral">全文 · {original.previewBytes} / {original.sizeBytes} 字节</Tag>}
  <p>完整原件 SHA-256：<code>{original.sha256}</code></p>
  <SaveOriginal b={b} row={row} scope={scope} size={original.sizeBytes}/>
  <pre className="cluskit-dock-original">{original.text}</pre>
 </>
}

export function ReceiptPreview(props:Props){
 const scope=previewScope(props)
 return scope?<OpsDisclosure key={scope} title="预览已验收原件"><Original {...props} scope={scope}/></OpsDisclosure>:null
}
