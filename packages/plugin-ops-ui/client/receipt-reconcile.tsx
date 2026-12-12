import {useLayoutEffect,useRef,useState} from 'react'
import type {DockReceipt} from '../src/dock-contract.ts'
import type {DockBase} from './dock-pages.tsx'
import {assistantOnly} from './model.ts'
import {ConfirmAction} from './ops-content-controls.tsx'

type Ref=NonNullable<DockReceipt['reconcileRef']>
type Props={b:DockBase;row:DockReceipt;finish:(message:string)=>void}
const keys=['sessionId','taskId','publicationId','generation','bindingRevision','expectedRevision','expectedControlRevision','contractRevision','previewDigest','sha256'] as const
const positive=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>0
const digest=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v)
const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,249}$/u.test(v)

function scopeOf({b,row}:Props,ref:Ref){
 const snap=b.assistantStore?.snapshot(),data=snap?.data
 if(!b.visible||b.signal.aborted||b.quarantined||b.synchronizing||!data||snap?.phase!=='ready'||!assistantOnly(snap)||
    snap.current!==b.target.sessionId||data.recovery.quarantined!==false||!id(data.assistantId)||
    row.kind!=='publication'||(row.status!=='unknown'&&row.status!=='dispatched')||row.previewRef||row.path||
    Object.keys(ref).length!==keys.length||!keys.every(k=>Object.hasOwn(ref,k))||
    !id(ref.publicationId)||ref.publicationId!==row.id||!id(ref.taskId)||ref.taskId!==b.target.taskId||
    !id(ref.sessionId)||ref.sessionId!==b.target.sessionId||!digest(ref.previewDigest)||!digest(ref.sha256)||ref.sha256!==row.sha256||
    !positive(ref.generation)||data.recovery.generation!==ref.generation||!positive(ref.bindingRevision)||data.bindingRevision!==ref.bindingRevision||
    !positive(ref.expectedRevision)||!positive(ref.expectedControlRevision)||!positive(ref.contractRevision))return null
 const task=data.items?.find(item=>item.id===ref.taskId)
 if(task?.revision!==ref.expectedRevision||task.controlRevision!==ref.expectedControlRevision||
    task.status==='cancelled'||task.controlIntent!=='run')return null
 return JSON.stringify([data.assistantId,task.status,row.status,ref])
}
function response(v:unknown,ref:Ref){
 if(!v||typeof v!=='object'||Object.keys(v).length!==keys.length+1||!Object.hasOwn(v,'state')||
    !keys.every(k=>Object.hasOwn(v,k)&&(v as Ref)[k]===ref[k]))return null
 const state=(v as {state:unknown}).state
 return state==='unknown'||state==='dispatched'||state==='applied'?state:null
}

function Check(props:Props&{binding:Ref;scope:string}){
 const {b,binding,scope,finish}=props
 const [busy,setBusy]=useState(false)
 const active=useRef<AbortController|null>(null)
 useLayoutEffect(()=>{
  const controller=new AbortController()
  active.current=controller
  const off=b.assistantStore?.subscribe(()=>{if(scopeOf(props,binding)!==scope)controller.abort()})
  return ()=>{off?.();controller.abort();active.current=null}
 },[scope,b.signal,b.assistantStore,b.call])
 const submit=async()=>{
  const controller=active.current
  if(!controller||controller.signal.aborted||scopeOf(props,binding)!==scope)return
  // One explicit confirmation, one lookup. Do not generate a new request key,
  // reconstruct the reference from current revisions, or replay on failure.
  active.current=null
  setBusy(true)
  const signal=AbortSignal.any([controller.signal,b.signal])
  const original=Object.freeze({...binding})
  let state=null
  try{state=response(await b.call('cluskit.rsi/reconcilePublication',original,signal),original)}catch{/* Refresh metadata only. */}
  if(signal.aborted||scopeOf(props,binding)!==scope)return
  finish(state==='applied'?'原发布已结算。':state?'证据不足，原发布仍待核对。':'未能确认核对结果，仅刷新原发布记录。')
 }
 return <ConfirmAction size="sm" variant="outline" disabled={busy} onConfirm={()=>void submit()}
  confirmation={{key:scope,title:'核对原发布结果',confirmLabel:'确认核对',
   description:'发布 '+binding.publicationId+' · 任务版本 '+binding.expectedRevision+' · SHA-256 '+binding.sha256.slice(0,12)+'…。只核对原件，不重新发布、不发送；有充分证据会结算该发布。'}}>
  {busy?'正在核对…':'核对原发布结果'}
 </ConfirmAction>
}
export function ReceiptReconcile(props:Props){
 const ref=props.row.reconcileRef,scope=ref&&scopeOf(props,ref)
 return scope&&ref?<Check key={scope} {...props} binding={ref} scope={scope}/>:null
}
