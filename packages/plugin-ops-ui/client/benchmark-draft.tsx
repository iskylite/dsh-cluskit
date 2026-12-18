import {useEffect,useId,useRef,useState} from 'react'
import {Button,Input,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import type {Context} from '@deepseek-ai/cordis'
import type {BenchmarkDraftRequest,BenchmarkDraftResult} from '@cluskit/plugin-ops-store'
import type {AssistantActions} from '../src/assistant-actions.ts'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import './biz-cards.css'

export type BenchmarkDraftMethod='benchmarkDraftOptions'|'prepareBenchmarkDraft'|'previewConfiguredBenchmarkAction'|'reviewConfiguredBenchmarkAction'|'offerCard'
export type BenchmarkDraftCall=<T>(method:BenchmarkDraftMethod,request:object,signal?:AbortSignal)=>Promise<T>
export type BenchmarkDraftOptions=ReturnType<AssistantActions['benchmarkOptions']>
type BindingPreview=Awaited<ReturnType<AssistantActions['configuredBenchmarkPreview']>>
type BindingRequest=Parameters<Context['cluskitOps']['reviewConfiguredBenchmarkAction']>[0]

/** An unconfirmed owner write keeps its exact body and key, including an
 * omitted default profile. Reopening the modal does not create a new request. */
export class BenchmarkOwnerRequest<T extends object>{
 private value:(T&{requestKey:string})|undefined
 constructor(private readonly key:()=>string=()=>crypto.randomUUID()){}
 get pending(){return this.value!==undefined}
 get request(){return this.value===undefined?undefined:structuredClone(this.value)}
 capture(body:T){if(!this.value)this.value={...structuredClone(body),requestKey:this.key()};return structuredClone(this.value)}
 clear(){this.value=undefined}
}
export const benchmarkProfileChoice=(profile:{profileId:string;version:number})=>JSON.stringify([profile.profileId,profile.version])
export function benchmarkDraftBody(options:BenchmarkDraftOptions,sessionId:string,name:string,targetRef:string,profileChoice:string):Omit<BenchmarkDraftRequest,'requestKey'>{
 if(!name.trim()||name.length>200||/[\x00-\x1f\x7f]/u.test(name))throw Error('请填写 200 字以内的事项名称。')
 if(!options.targets.some(target=>target.objectRef===targetRef))throw Error('请选择当前可用的目标对象。')
 const body={sessionId,expectedBindingRevision:options.bindingRevision,name,targetRef}
 if(profileChoice===''){
  if(options.profiles.defaultProfileId===null||options.profiles.defaultVersion===null)throw Error('当前没有默认测试方案，请明确选择已发布方案。')
  return body
 }
 const profile=options.profiles.versions.find(profile=>benchmarkProfileChoice(profile)===profileChoice)
 if(!profile)throw Error('请选择当前已发布的测试方案。')
 return {...body,profileId:profile.profileId,version:profile.version}
}
const failure=(error:unknown)=>error instanceof Error&&error.message?error.message.slice(0,600):'操作未确认。原请求已保留，请核对后重试。'
const receiptValid=(receipt:BenchmarkDraftResult)=>typeof receipt?.draftId==='string'&&!!receipt.draftId&&typeof receipt.taskId==='string'&&!!receipt.taskId&&/^[a-f0-9]{64}$/u.test(receipt.snapshotDigest)&&typeof receipt.profileId==='string'&&Number.isSafeInteger(receipt.version)&&receipt.version>0

export function BenchmarkDraft({open,sessionId,call,onClose}:{open:boolean;sessionId:string;call:BenchmarkDraftCall;onClose:()=>void}){
 const id=useId(),[name,setName]=useState(''),[target,setTarget]=useState(''),[profile,setProfile]=useState('')
 const [options,setOptions]=useState<BenchmarkDraftOptions|null>(null),[receipt,setReceipt]=useState<BenchmarkDraftResult|null>(null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[attempt,setAttempt]=useState(0)
 const identity=useRef(new BenchmarkOwnerRequest<Omit<BenchmarkDraftRequest,'requestKey'>>()),locked=useRef(false),alive=useRef(true),status=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 useEffect(()=>{
  if(!open||identity.current.pending)return
  const controller=new AbortController();setLoading(true)
  void call<BenchmarkDraftOptions>('benchmarkDraftOptions',{sessionId},controller.signal).then(value=>{
   if(!controller.signal.aborted){setOptions(value);setMessage('')}
  },error=>{if(!controller.signal.aborted){setOptions(null);setMessage(failure(error))}}).finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return ()=>controller.abort()
 },[open,sessionId,call,attempt])
 const note=(value:string)=>{setMessage(value);queueMicrotask(()=>status.current?.focus())}
 const submit=async()=>{
  if(locked.current||loading)return
  let request=identity.current.request
  if(!request&&!receipt){
   try{if(!options)throw Error('尚未读取可用对象与方案。');request=identity.current.capture(benchmarkDraftBody(options,sessionId,name,target,profile))}
   catch(error){note(failure(error));return}
  }
  locked.current=true;setBusy(true);setMessage('')
  try{
   let saved=receipt
   if(!saved){saved=await call<BenchmarkDraftResult>('prepareBenchmarkDraft',request!);if(!receiptValid(saved)||saved.targetRef!==request!.targetRef)throw Error('benchmark_draft_receipt_invalid');if(alive.current)setReceipt(saved)}
   await call('offerCard',{sessionId,action:'cluskit.benchmark.preview',draftId:saved.draftId})
   if(alive.current){identity.current.clear();setReceipt(null);setName('');setTarget('');setProfile('');setMessage('');onClose()}
  }catch(error){if(alive.current)note(failure(error))}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 const frozen=identity.current.pending||receipt!==null
 const profileOptions=options?[{value:'',label:'当前默认方案',disabled:options.profiles.defaultProfileId===null||options.profiles.defaultVersion===null},...options.profiles.versions.map(profile=>({value:benchmarkProfileChoice(profile),label:profile.name+' · v'+profile.version}))]:[]
 return <Modal open={open} title="新建基准任务" closeLabel="关闭" onClose={()=>{if(!busy)onClose()}}>
  <form className="cluskit-business-card" method="post" aria-label="新建基准任务" aria-busy={busy||loading} onSubmit={event=>{event.preventDefault();void submit()}}>
   <p>仅保存草案；设备动作仍需预演与逐次批准。</p>
   <p><label htmlFor={id+'-name'}>事项名称</label><Input id={id+'-name'} name="name" data-modal-autofocus value={name} required maxLength={200} readOnly={busy||frozen} onChange={event=>setName(event.target.value)}/></p>
   <p><DshSelect label="目标对象" value={target} options={[{value:'',label:'选择目标对象'},...(options?.targets??[]).map(target=>({value:target.objectRef,label:target.name}))]} disabled={busy||loading||frozen} align="start" onChange={setTarget}/></p>
   <p><DshSelect label="测试方案" value={profile} options={profileOptions} disabled={busy||loading||frozen} align="start" onChange={setProfile}/></p>
   {loading&&<p role="status">正在读取可用对象与方案…</p>}
   {receipt&&<p>草案已保存，尚未授权执行。方案：{receipt.profileId} · v{receipt.version}。</p>}
   {message&&<p ref={status} role="status" tabIndex={-1}>{message}</p>}
   <footer><Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
    {!options&&!frozen&&<Button type="button" variant="outline" disabled={busy||loading} onClick={()=>setAttempt(value=>value+1)}>重试读取</Button>}
    <Button type="submit" variant="primary" disabled={busy||loading}>{busy?'正在保存…':receipt?'在会话中查看草案':frozen?'核对并重试原请求':'生成基准草案'}</Button>
   </footer>
  </form>
 </Modal>
}

/** Publishing a reviewed capability is a separate human decision. It is not
 * a Work/Action approval and never starts a provider job. */
export function ConfiguredBenchmarkReview({open,sessionId,call,onClose}:{open:boolean;sessionId:string;call:BenchmarkDraftCall;onClose:()=>void}){
 const [preview,setPreview]=useState<BindingPreview|null>(null),[bindingRevision,setBindingRevision]=useState<number|null>(null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[attempt,setAttempt]=useState(0)
 const [published,setPublished]=useState(false)
 const identity=useRef(new BenchmarkOwnerRequest<Omit<BindingRequest,'requestKey'>>()),locked=useRef(false),alive=useRef(true)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 useEffect(()=>{
  if(!open||identity.current.pending)return
  const controller=new AbortController();setLoading(true);setPublished(false)
  void Promise.all([call<BindingPreview>('previewConfiguredBenchmarkAction',{sessionId,action:'benchmark.execute'},controller.signal),call<BenchmarkDraftOptions>('benchmarkDraftOptions',{sessionId},controller.signal)]).then(([value,options])=>{
   if(!controller.signal.aborted){setPreview(value);setBindingRevision(options.bindingRevision);setMessage('')}
  },error=>{if(!controller.signal.aborted){setPreview(null);setMessage(failure(error))}}).finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return ()=>controller.abort()
 },[open,sessionId,call,attempt])
 const publish=async()=>{
  if(locked.current||loading||!preview||bindingRevision===null)return
  const request=identity.current.capture({sessionId,expectedBindingRevision:bindingRevision,action:'benchmark.execute',expectedRevision:preview.expectedRevision,...preview.bindingId===undefined?{}:{bindingId:preview.bindingId},expectedPreviewDigest:preview.previewDigest})
  locked.current=true;setBusy(true);setMessage('')
  try{
   const receipt=await call<{bindingId:string;version:number;sha256:string}>('reviewConfiguredBenchmarkAction',request)
   if(typeof receipt?.bindingId!=='string'||!receipt.bindingId||!Number.isSafeInteger(receipt.version)||receipt.version<1||!/^[a-f0-9]{64}$/u.test(receipt.sha256))throw Error('benchmark_binding_receipt_invalid')
   if(alive.current){identity.current.clear();setMessage('基准能力已发布。尚未批准或启动任何作业。');setPublished(true);setPreview(null)}
  }catch(error){if(alive.current)setMessage(failure(error))}
  finally{locked.current=false;if(alive.current)setBusy(false)}
 }
 return <Modal open={open} title="审核当前基准执行端" closeLabel="关闭" onClose={()=>{if(!busy)onClose()}}>
  <div className="cluskit-business-card" aria-busy={busy||loading}>
   <p>本次只发布能力绑定。每个作业仍需核对范围、预演并逐次批准。</p>
   {loading&&<p role="status">正在核对执行端与 Schema…</p>}
   {preview&&<><dl className="cluskit-card-facts"><div><dt>动作</dt><dd>{preview.definition.action}</dd></div><div><dt>工具</dt><dd>{preview.definition.toolName}</dd></div><div><dt>风险</dt><dd>{preview.definition.risk==='destructive'?'破坏性动作，每次执行须在确认卡内勾选风险确认后一次批准。':'设备写入，每次执行须明确批准。'}</dd></div></dl>
    <p>现场能力尚未验证；须按原始测量证据核验，作业退出不等于质量通过。</p>
    <OpsDisclosure title="查看执行端与 Schema"><pre>{JSON.stringify(preview.definition,null,2)}</pre></OpsDisclosure>
   </>}
   {message&&<p role="status">{message}</p>}
   <footer><Button type="button" variant="outline" data-modal-autofocus disabled={busy} onClick={onClose}>关闭</Button>
    {!preview&&!published&&<Button type="button" variant="outline" disabled={busy||loading} onClick={()=>setAttempt(value=>value+1)}>重试读取</Button>}
    {preview&&<Button type="button" variant="primary" disabled={busy||loading} onClick={()=>void publish()}>{busy?'正在发布…':identity.current.pending?'核对并重试原发布':'确认发布基准能力'}</Button>}
   </footer>
  </div>
 </Modal>
}
