import {useRef,useSyncExternalStore} from 'react'
import {Button,InlineEditor,Input} from '@deepseek-ai/dsh-client-ui-primitives'
import type {FollowupInput,TaskItem} from '../src/contract.ts'
import type {DockTarget} from '../src/dock-contract.ts'
import {assistantOnly,type AssistantStore,type Snapshot} from './model.ts'
import {OpsDisclosure} from './ops-content-controls.tsx'

type Material={materialId:string;path:string}
type Draft={text:string;material:string;files:Material[];busy:boolean;notice:string;retry:FollowupInput|null;open:boolean}
const empty:Draft={text:'',material:'',files:[],busy:false,notice:'',retry:null,open:false}
export type FollowupCall=<T>(method:'admitMaterial'|'submitFollowup',input:object)=>Promise<T>
export function followupKey(s:Snapshot,target:DockTarget){
 return JSON.stringify([target.sessionId,target.taskId,s.data?.assistantId,s.data?.bindingRevision,s.data?.recovery.generation])
}
export function canFollow(s:Snapshot,task:TaskItem|undefined){
 return !!task&&assistantOnly(s)&&s.phase==='ready'&&!s.data?.recovery.quarantined&&!['completed','cancelled'].includes(task.status)
}

// DockKit unmounts hidden tabs. Keep only local drafts in this plugin instance;
// no persistent Session record is created until the user submits the exact task.
export function createFollowups(store:AssistantStore,call:FollowupCall){
 const entries=new Map<string,Draft>(),listeners=new Set<()=>void>()
 const subscribe=(listener:()=>void)=>{listeners.add(listener);return ()=>{listeners.delete(listener)}}
 function set(key:string,draft:Draft){
  if(draft===empty)entries.delete(key);else entries.set(key,draft)
  for(const listener of listeners)listener()
 }
 function open(key:string){
  const draft=entries.get(key)??empty
  if(!draft.busy)set(key,{...draft,open:true,notice:''})
 }
 function Editor({target,scope,task,valid}:{target:DockTarget;scope:string;task:TaskItem;valid:()=>boolean}){
  const d=useSyncExternalStore(subscribe,()=>entries.get(scope)??empty)
  const submitButton=useRef<HTMLButtonElement>(null)
  if(!d.open)return d.notice?<p className="cluskit-dock-info" role="status">{d.notice}</p>:null
  const available=()=>{
   const s=store.snapshot(),current=s.data?.items?.find(item=>item.id===target.taskId)
   return valid()&&followupKey(s,target)===scope&&canFollow(s,current)&&task.revision===current?.revision&&task.controlRevision===current.controlRevision
  }
  const edit=(patch:Partial<Draft>)=>{
   if(!d.busy&&entries.get(scope)===d)set(scope,{...d,...patch})
  }
  const cancel=()=>{if(!d.busy&&entries.get(scope)===d)set(scope,empty)}
  const attach=async()=>{
   const path=d.material.trim()
   if(!available()||!path||d.busy||entries.get(scope)!==d||d.files.length>=4)return
   set(scope,{...d,busy:true,notice:''})
   try{
    const {materialId}=await call<Material>('admitMaterial',{relPath:path,requestKey:crypto.randomUUID()})
    const files=d.files.some(item=>item.materialId===materialId)?d.files:[...d.files,{materialId,path}]
    set(scope,{...d,files,material:'',notice:''})
   }catch{set(scope,{...d,notice:'无法添加材料，请检查工作区路径和连接。'})}
  }
  const submit=async()=>{
   const content=d.text.trim()
   if(!available()||!content||d.busy||entries.get(scope)!==d||d.text.length>10000)return
   const materialIds=d.files.map(m=>m.materialId)
   // A lost reply is retried with the original request key AND revisions,
   // not silently rebound to whatever version the next poll returns.
   const request=d.retry&&d.retry.content===content&&JSON.stringify(d.retry.materialIds)===JSON.stringify(materialIds)
    ?d.retry:{...target,content,materialIds,requestKey:crypto.randomUUID(),expectedRevision:task.revision,expectedControlRevision:task.controlRevision}
   set(scope,{...d,busy:true,retry:request,notice:''})
   try{
    await call('submitFollowup',request)
    set(scope,{...empty,notice:'补充说明已提交。'})
   }catch(e){
    const stale=e instanceof Error&&/conflict|stale|revision/.test(e.message)
    set(scope,{...d,retry:stale?null:request,notice:stale?'任务已更新，请重新核对后提交。':'未确认提交结果，可按原请求重试。'})
   }finally{store.refresh()}
  }
  return <section className="cluskit-dock-box" aria-label="补充任务">
   <h3 title={task.title}>补充至 @{target.taskId}</h3>
   <div className="cluskit-dock-form">
    <InlineEditor label="补充要求" value={d.text} onChange={text=>edit({text})}
     onSave={()=>submitButton.current?.focus()} onCancel={cancel}/>
    {d.text.length>10000&&<p role="alert">补充要求不能超过 10000 字。</p>}
    <OpsDisclosure title={`添加工作区材料${d.files.length?`（${d.files.length}）`:''}`}>
     <Input aria-label="材料文件路径" value={d.material} onChange={e=>edit({material:e.currentTarget.value})}
      placeholder="materials/记录.md" disabled={d.busy||d.files.length>=4}/>
     <Button size="sm" disabled={d.busy||!d.material.trim()||d.files.length>=4} onClick={()=>void attach()}>添加</Button>
     {d.files.map(item=><div key={item.materialId} className="cluskit-dock-actions"><span>{item.path}</span>
      <Button size="sm" disabled={d.busy} aria-label={`移除 ${item.path}`} onClick={()=>edit({files:d.files.filter(x=>x!==item)})}>移除</Button></div>)}
    </OpsDisclosure>
   </div>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" disabled={d.busy} onClick={cancel}>取消补充</Button>
    <Button size="sm" variant="primary" ref={submitButton} disabled={d.busy||!d.text.trim()||d.text.length>10000} onClick={()=>void submit()}>提交补充</Button>
   </div>
   {d.notice&&<p role="status" className="cluskit-dock-info">{d.notice}</p>}
  </section>
 }
 return {open,Editor}
}
