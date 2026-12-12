import {useEffect,useRef,useState} from 'react'
import {Button,Checkbox,Input,Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import type {HealthEpisodeView,HealthRuleConfig,HealthRuleInput,HealthRulePreview,HealthRuleView,HealthSampleReceipt} from '@cluskit/plugin-cluskit-ops'
import {BenchmarkOwnerRequest as OwnerRequest} from './benchmark-draft.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'

export type HealthUri=`cluskit.health/${'list'|'preview'|'save'|'setEnabled'|'sampleNow'|'episode'}`
type Call=<T>(uri:HealthUri,request:object,signal?:AbortSignal)=>Promise<T>
type Form={interval:string;failures:string;recoveries:string;window:string;openIncident:boolean}
const defaults:Form={interval:'60',failures:'3',recoveries:'2',window:'300',openIncident:false}
const formOf=(r:HealthRuleConfig):Form=>({interval:String(r.intervalMs/1000),failures:String(r.unhealthyCount),recoveries:String(r.recoveryCount),window:String(r.recoveryWindowMs/1000),openIncident:r.onUnhealthy==='open_incident'})
const explanation=(error:unknown)=>{
 const text=error instanceof Error?error.message:''
 if(/source|nhc.*bound|nhc.*unavailable/u.test(text))return '请先配置并审核独立健康检查来源；来源变化后需要重新预演。'
 if(/stale|revision|conflict|generation/u.test(text))return '规则或恢复代际已变化，请重新读取后核对。原请求未改成新请求。'
 if(/scope|owner|eligible|identity/u.test(text))return '当前对象身份或操作权限不满足健康观察条件。'
 if(/disabled/u.test(text))return '规则尚未启用，不会提交新的检查。'
 return '操作尚未确认。请重试原请求，或重新读取规则核对实际状态。'
}
function configOf(f:Form):HealthRuleConfig{
 if([f.interval,f.failures,f.recoveries,f.window].some(value=>!/^\d+$/u.test(value)))throw Error('invalid_health_form')
 const interval=Number(f.interval),failures=Number(f.failures),recoveries=Number(f.recoveries),window=Number(f.window)
 if(!Number.isInteger(interval)||interval<30||interval>300||!Number.isInteger(failures)||failures<1||failures>10||!Number.isInteger(recoveries)||recoveries<1||recoveries>10||!Number.isInteger(window)||window<0||window>86400)throw Error('invalid_health_form')
 return {category:'nhc',intervalMs:interval*1000,freshnessMs:300000,unhealthyCount:failures,recoveryCount:recoveries,recoveryWindowMs:window*1000,onUnhealthy:f.openIncident?'open_incident':'observe'}
}
export function HealthMonitor({open,targetRef,targetName,generation,sessionId,call,onClose,onChanged}:{open:boolean;targetRef:string;targetName:string;generation:number;sessionId:string;call:Call;onClose:()=>void;onChanged:()=>void}){
 const [rule,setRule]=useState<HealthRuleView|null>(null),[episodes,setEpisodes]=useState<HealthEpisodeView[]>([]),[form,setForm]=useState<Form>(defaults),[preview,setPreview]=useState<HealthRulePreview|null>(null)
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[message,setMessage]=useState(''),[attempt,setAttempt]=useState(0)
 const pending=useRef(new OwnerRequest<{uri:HealthUri;body:Record<string,unknown>}>()),alive=useRef(true),lock=useRef(false),status=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{alive.current=true;return ()=>{alive.current=false}},[])
 const hydrate=(value:{rules:HealthRuleView[];episodes:HealthEpisodeView[]})=>{
  const found=value.rules.find(r=>r.targetRef===targetRef)??null
  setRule(found);setForm(found?formOf(found):defaults);setEpisodes(value.episodes.filter(e=>e.targetRef===targetRef));setPreview(null)
 }
 useEffect(()=>{
  if(!open)return
  const controller=new AbortController();setLoading(true)
  void call<{rules:HealthRuleView[];episodes:HealthEpisodeView[]}>('cluskit.health/list',{},controller.signal).then(value=>{
   if(!controller.signal.aborted){if(!pending.current.pending)hydrate(value);else{setRule(value.rules.find(r=>r.targetRef===targetRef)??null);setEpisodes(value.episodes.filter(e=>e.targetRef===targetRef))}}
  },error=>{if(!controller.signal.aborted)setMessage(explanation(error))}).finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return ()=>controller.abort()
 },[open,targetRef,call,attempt])
 const dirty=rule?JSON.stringify(form)!==JSON.stringify(formOf(rule)):true
 const frozen=pending.current.pending
 const edit=<K extends keyof Form>(key:K,value:Form[K])=>{setForm(old=>({...old,[key]:value}));setPreview(null)}
 const input=():HealthRuleInput=>({...configOf(form),targetRef,...rule?{ruleId:rule.ruleId}:{},expectedRevision:rule?.revision??0,expectedGeneration:generation})
 const note=(text:string)=>{if(alive.current){setMessage(text);queueMicrotask(()=>status.current?.focus())}}
 const run=async(action:'save'|'review'|'enable'|'disable'|'sample')=>{
  if(lock.current||loading)return
  lock.current=true;setBusy(true);setMessage('')
  try{
   let request=pending.current.request
   if(!request){
    if(action==='save'){
     const body=input(),checked=await call<HealthRulePreview>('cluskit.health/preview',body)
     request=pending.current.capture({uri:'cluskit.health/save',body:{...body,previewDigest:checked.previewDigest}})
    }else if(action==='review'){
     if(!rule||dirty)throw Error('stale_health_form')
     const checked=await call<HealthRulePreview>('cluskit.health/preview',input())
     if(alive.current){setPreview(checked);note('预演已核对。确认启用后才会开始定时只读检查。')}
     return
    }else{
     if(!rule||dirty)throw Error('stale_health_form')
     if(action==='enable'&&!preview)throw Error('stale_health_preview')
     const body={ruleId:rule.ruleId,expectedRevision:rule.revision,expectedGeneration:generation}
     request=pending.current.capture(action==='sample'?{uri:'cluskit.health/sampleNow',body}:{uri:'cluskit.health/setEnabled',body:{...body,enabled:action==='enable',...action==='enable'?{previewDigest:preview!.previewDigest}:{}}})
    }
   }
   const result=await call<HealthRuleView|HealthSampleReceipt>(request.uri,{...request.body,requestKey:request.requestKey})
   if(!result||typeof result!=='object')throw Error('health_receipt_unconfirmed')
   pending.current.clear()
   if(alive.current){
    const current=await call<{rules:HealthRuleView[];episodes:HealthEpisodeView[]}>('cluskit.health/list',{})
    if(alive.current){hydrate(current);onChanged();note(request.uri==='cluskit.health/sampleNow'?'检查请求已登记，请刷新查看观察结果。':'已收到操作回执，当前规则状态已重新读取。')}
   }
  }catch(error){
   if(error instanceof Error&&/\b(?:health_preview_stale|health_request_key_conflict|health_rule_changed|health_rule_limit|health_rule_not_found|health_rule_scope_denied|health_source_changed|health_target_changed|health_target_not_eligible|immutable_health_rule_identity|invalid_health_request|invalid_health_rule|nhc_source_unavailable|stale_health_rule_revision|stale_recovery_generation|recovery_quarantine)\b/u.test(error.message)){
    pending.current.clear();if(alive.current)setPreview(null)
   }
   note(error instanceof Error&&error.message==='invalid_health_form'?'检查间隔为30–300秒，连续次数为1–10，稳定窗口为0–86400秒。':explanation(error))
  }
  finally{lock.current=false;if(alive.current)setBusy(false)}
 }
 return <Modal open={open} title="健康观察规则" closeLabel="关闭" className="cluskit-business-modal" contentClassName="cluskit-business-modal-content" onClose={()=>{if(!busy)onClose()}}>
  <div className="cluskit-business-card" aria-busy={busy||loading}>
   <p>{targetName} · {rule?.enabled?'定时观察已启用':'定时观察未启用'}</p>
   <p>只读取已审核的独立健康检查结果。保存草案会停用旧规则，启用前须重新核对。</p>
   <div className="cluskit-dock-form" role="group" aria-label="健康观察参数">
    <label>检查间隔（秒）<Input disabled={busy||loading||frozen} type="number" min={30} max={300} value={form.interval} onChange={e=>edit('interval',e.target.value)}/></label>
    <label>连续异常次数<Input disabled={busy||loading||frozen} type="number" min={1} max={10} value={form.failures} onChange={e=>edit('failures',e.target.value)}/></label>
    <label>连续健康次数<Input disabled={busy||loading||frozen} type="number" min={1} max={10} value={form.recoveries} onChange={e=>edit('recoveries',e.target.value)}/></label>
    <label>恢复稳定窗口（秒）<Input disabled={busy||loading||frozen} type="number" min={0} max={86400} value={form.window} onChange={e=>edit('window',e.target.value)}/></label>
   </div>
   <Checkbox disabled={busy||loading||frozen} checked={form.openIncident} onChange={value=>edit('openIncident',value)} label="持续异常时建立调查事项，不执行设备修复"/>
   {preview&&<><p>确认后每 {preview.config.intervalMs/1000} 秒检查一次；连续 {preview.config.unhealthyCount} 次异常{preview.config.onUnhealthy==='open_incident'?'建立或关联调查事项':'仅记录观察'}。恢复须连续 {preview.config.recoveryCount} 次健康并满足 {preview.config.recoveryWindowMs/1000} 秒稳定窗口。</p>
    <OpsDisclosure title="来源与版本"><pre>{JSON.stringify(preview.sourcePin,null,2)}</pre></OpsDisclosure></>}
   <p role="status" ref={status} tabIndex={-1}>{message|| (loading?'正在读取规则…':'关闭规则不取消工单，也不表示设备已恢复。')}</p>
   <footer>
    <Button type="button" variant="outline" data-modal-autofocus disabled={busy} onClick={onClose}>关闭</Button>
    <Button type="button" variant="outline" disabled={busy||frozen} onClick={()=>{setAttempt(n=>n+1);setMessage('')}}>刷新现状</Button>
    {frozen?<Button type="button" variant="primary" disabled={busy} onClick={()=>void run('save')}>重试原请求</Button>:<>
     <Button type="button" variant="outline" disabled={busy||loading} onClick={()=>void run('save')}>保存观察草案</Button>
     {rule?.enabled?<><Button type="button" variant="outline" disabled={busy||dirty} onClick={()=>void run('sample')}>检查一次</Button><Button type="button" variant="outline" disabled={busy||dirty} onClick={()=>void run('disable')}>停用定时观察</Button></>:
      preview?<Button type="button" variant="primary" disabled={busy||dirty} onClick={()=>void run('enable')}>确认启用定时观察</Button>:<Button type="button" variant="primary" disabled={busy||dirty||!rule} onClick={()=>void run('review')}>核对启用预演</Button>}
    </>}
   </footer>
   {episodes.length>0&&<OpsDisclosure title="异常与恢复记录">{episodes.slice(0,16).map(episode=><article key={episode.episodeId}>
    <p>{episode.state==='active'?episode.taskId&&episode.incidentId?'异常调查中':'异常观察中':'健康已稳定恢复'} · {new Date(episode.firstSampleAt).toLocaleString('zh-CN')}</p>
    <p>健康恢复不自动关闭工单或恢复实际服务。</p>
    {episode.taskId&&<Button type="button" variant="outline" size="sm" onClick={()=>{
     const accepted=!window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{cancelable:true,detail:{sessionId,taskId:episode.taskId,kind:'cluskit-matter-detail'}}))
     if(accepted)onClose();else note('调查事项已建立，请从任务列表查看。')
    }}>查看调查事项</Button>}
   </article>)}</OpsDisclosure>}
  </div>
 </Modal>
}
