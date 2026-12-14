import {useEffect,useRef,useState} from 'react'
import {Button,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import type {ConnectionHandle} from '@deepseek-ai/dsh-client-connection/client'
import {unverifiedHost,type ConnectionRow} from './settings-mcp-model.ts'

type Source={connectionId:string;connectionRevision:number;toolName:string;toolDigest:string;revision:number}
type Preview={initial:false;source:Source|null}|{initial:true;expectedGeneration:number;previewDigest:string;binding:{bindingId:string;version:number;sha256:string}}

// Deliberately separate from tool grants and from per-target execution. This
// screen has neither a target field nor a sampling/enable action.
export function NhcSourceControl({connection,row,disabled}:{connection:ConnectionHandle;row:ConnectionRow;disabled:boolean}){
 const [busy,setBusy]=useState(false),[note,setNote]=useState(''),[error,setError]=useState('')
 const [draft,setDraft]=useState<Extract<Preview,{initial:true}>>()
 const flight=useRef<AbortController|undefined>(undefined)
 useEffect(()=>()=>{flight.current?.abort();flight.current=undefined},[])
 const tool=row.tools.find(t=>t.toolName==='nhc')
 if(!tool)return null
 const pin=tool.semanticBinding
 if(!pin||tool.semanticEffect!=='read'||tool.readOnlyHint!==true||tool.destructiveHint!==false||tool.schemaError||
  row.lastCheckError||!row.enabled||row.handshakeState!=='healthy')return <p className="ckm-help">独立巡检需要先同步连接，并将 nhc 审核为只读。无需开放给普通会话。</p>
 const review={connectionId:row.connectionId,revision:row.revision,digest:tool.digest}
 const same=(s:Source|null)=>s?.connectionId===row.connectionId&&s.connectionRevision===row.revision&&s.toolName==='nhc'&&s.toolDigest===tool.digest
 async function request(confirm:boolean){
  if(flight.current||disabled||!pin||confirm&&!draft)return
  const c=new AbortController();flight.current=c;setBusy(true);setError('');setNote('')
  async function invoke<T>(method:'nhcSource'|'bindNhc',request:object){
   const r=await connection.rpc.call('/api','cluskit.pod/'+method,{args:{request}},c.signal)
   if(!r.ok||c.signal.aborted)throw Error('nhc_review_unavailable')
   return r.value as T
  }
  try{
   if(!confirm){
    const p=await invoke<Preview>('nhcSource',{review})
    if(!p.initial){
     setNote(same(p.source)?'本连接已有独立巡检源记录。未启动检查。':'已有巡检来源或历史记录，这里不会替换。')
     return
    }
    if(p.binding.bindingId!==pin.bindingId||p.binding.version!==pin.version||p.binding.sha256!==pin.sha256||
       !Number.isSafeInteger(p.expectedGeneration)||!/^[a-f0-9]{64}$/u.test(p.previewDigest))throw Error('stale_preview')
    setDraft(p);return
   }
   const receipt=await invoke<{bindingRevision:number;connectionId:string}>('bindNhc',{...review,expectedGeneration:draft!.expectedGeneration,
    requestKey:crypto.randomUUID(),previewDigest:draft!.previewDigest})
   const source=await invoke<Source|null>('nhcSource',{})
   if(receipt.connectionId!==row.connectionId||!same(source)||source?.revision!==receipt.bindingRevision)throw Error('nhc_receipt_changed')
   setNote('已绑定独立巡检源。未启动检查，也未开放会话调用。')
  }catch{
   if(!c.signal.aborted)setError(confirm?'无法确认绑定结果。请重新查看巡检源，不会自动重试。':'无法核对巡检源。请确认所有者身份，并刷新工具与审核状态。')
  }finally{
   if(flight.current===c){if(confirm)setDraft(undefined);flight.current=undefined;setBusy(false)}
  }
 }
 return <>
  <Button size="sm" variant="outline" disabled={disabled||busy} onClick={()=>void request(false)}>查看独立巡检源</Button>
  {note&&<p className="ckm-note" role="status">{note}</p>}
  {error&&<p className="ckm-alert" role="alert">{error}</p>}
  {draft&&<Modal open title="首次绑定独立巡检源" className="ckm ckm-dialog" shortcutModal="cluskit-mcp" closeLabel="关闭对话框"
   onClose={()=>{if(!busy)setDraft(undefined)}} footer={<div className="ckm-actions">
    <Button variant="outline" disabled={busy} onClick={()=>setDraft(undefined)}>取消</Button>
    <Button variant="primary" disabled={disabled||busy} onClick={()=>void request(true)}>确认绑定巡检源</Button>
   </div>}>
   <p>{row.name} · 连接版本 {row.revision} · nhc（只读）</p>
   {unverifiedHost(row.config)&&<p className="ckm-alert">此连接未校验主机身份。</p>}
   <p className="ckm-help">工具摘要 {review.digest.slice(0,16)}… · 审核版本 {pin.version}</p>
   <p>设为当前运维库的独立巡检源。之后发起检查时，目标取自已纳管节点的带内地址。</p>
   <p>绑定不会检查节点、启用定时规则或授予会话工具权限。</p>
  </Modal>}
 </>
}
