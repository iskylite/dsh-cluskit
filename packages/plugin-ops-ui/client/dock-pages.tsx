import {useCallback,useId,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,Input,SegmentedTabs,Tag as DshTag,type SegmentedTab,type TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {ConfirmAction,OpsDisclosure,OpsTextArea} from './ops-content-controls.tsx'
import type {
 AssetState,DockAsset,DockCoverage,DockDenominator,DockIncident,DockLog,DockOperation,DockOriginal,DockOverview,DockPoll,DockReceipt,DockReceipts,DockRevision,DockTarget,DockTopology,
} from '../src/dock-contract.ts'
import {emptyPoll,pollProfiles,startDockPoll,type PollReading} from './dock-poll.ts'
import {BenchmarkChartView,ClusterTrendCharts} from './chart-view.tsx'
import type {TrendChartData} from './chart-data.ts'
import type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'
import {taskLabel} from './model.ts'
export type DockKind='cluskit-matter-detail'|'cluskit-asset-topology'|'cluskit-perf-chart'|'cluskit-bench-revise'
export const dockKinds={
 'cluskit-matter-detail':'事项详情','cluskit-asset-topology':'资产台账与拓扑','cluskit-perf-chart':'性能曲线','cluskit-bench-revise':'基准修订预演',
} satisfies Record<DockKind,string>
type UiMethod='dockOverview'|'dockOperations'|'dockPoll'|'dockCoverage'|'dockReceipts'|'dockTopology'|'dockRevision'|'dockChart'|'dockOriginal'|'control'|'offerCard'
type BenchMethod='reconcileUnknown'|'previewRevision'|'reviseAccepted'|'skipStep'
type PodMethod='runNhc'|'activate'|'accept'
type IncidentMethod='detail'|'advanceStep'|'recheck'|'addHypothesis'|'recordReplacement'
type LedgerMethod='assetDetail'|'clusterTrends'|'listDiscoveryPlans'|'scanNow'|'manualRegister'|'previewTopologyEdit'|'commitTopologyEdit'
type Uri=`cluskit.ui/${UiMethod}`|`cluskit.bench/${BenchMethod}`|`cluskit.pod/${PodMethod}`|`cluskit.incident/${IncidentMethod}`|`cluskit.ledger/${LedgerMethod}`
export type DockCall=<T>(route:Uri,request:object,signal?:AbortSignal)=>Promise<T>
type Read<T>={value:T|null;loading:boolean;error:boolean;refresh:()=>void}
type Open=(kind:DockKind)=>void
export interface DockBase {
 target:DockTarget; call:DockCall; visible:boolean; signal:AbortSignal; quarantined:boolean
 open:Open; openFiles:(path?:string)=>void; reference:()=>void; locate:()=>void; refreshScope:(signal:AbortSignal)=>Promise<void>
}
const text=(v:unknown)=>typeof v==='string'?v.slice(0,360):''
const time=(s:number|null|undefined)=>s==null?'无记录':new Date(s).toLocaleString('zh-CN',{hour12:false})
const visibleCell=(a:unknown)=>typeof a==='number'&&Number.isFinite(a)?String(a):'—'
const problem=(error:unknown)=>{
 const s=error instanceof Error?error.message:''
 if(/conflict|stale|revision|changed|drift/u.test(s))return '记录已变化，请重新核对当前信息。'
 if(/quarantine/u.test(s))return '恢复隔离期间不能执行此操作。'
 if(/scope|forbidden|unauthor|owner/u.test(s))return '当前会话没有该事项的操作权限。'
 return '未能完成此操作。请核对依据、权限和连接后再试。'
}
export const assetNames={
 pending_admission:'待纳管',pending_review:'待复核',pending_debug:'待调试',debugging:'调试中',
 pending_delivery:'待交付',in_service:'在役',maintenance:'维护中',retired:'已退役',
} satisfies Record<AssetState,string>
const tone:Record<AssetState,string>={pending_admission:'gray',pending_review:'amber',pending_debug:'blue',debugging:'blue',pending_delivery:'blue',in_service:'green',maintenance:'amber',retired:'gray'}
const tagTone:Record<string,TagTone>={gray:'neutral',blue:'info',green:'success',amber:'warning',red:'danger'}
export function Tag({label,tone='gray'}:{label:string;tone?:string}){return <DshTag className="cluskit-dock-tag" tone={tagTone[tone]??'neutral'}>{label}</DshTag>}
export function AssetTag({state}:{state:string}) {
 return Object.hasOwn(assetNames,state)?<Tag label={assetNames[state as AssetState]} tone={tone[state as AssetState]}/>:<Tag label="待核实"/>
}
function Box({title,aside,children}:{title:string;aside?:ReactNode;children:ReactNode}){
 return <section className="cluskit-dock-box"><header><h3>{title}</h3>{aside}</header>{children}</section>
}
function Fields({rows}:{rows:readonly [string,ReactNode][]}){return <dl className="cluskit-dock-fields">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
function Info({children}:{children:ReactNode}){return <p className="cluskit-dock-info">{children}</p>}
function Wait<T>({read}:{read:Read<T>}){
 return read.error?<div className="cluskit-dock-warn" role="alert">未能读取记录。 <Button variant="outline" size="sm" onClick={read.refresh}>重试</Button></div>
  :<p role="status" className="cluskit-dock-info">正在读取记录…</p>
}
function useRead<T>(base:Pick<DockBase,'target'|'signal'|'visible'|'call'>,route:Uri,query:object):Read<T>{
 const wire=JSON.stringify(query)
 const [rev,bump]=useState(0),[state,set]=useState<{key:string;value:T|null;error:boolean;loading:boolean}>({key:'',value:null,error:false,loading:true})
 const key=JSON.stringify([base.target.sessionId,base.target.taskId,route,wire])
 const request=useMemo(()=>JSON.parse(wire) as object,[wire])
 const refresh=useCallback(()=>bump(x=>x+1),[])
 useLayoutEffect(()=>{
  if(!base.visible||base.signal.aborted)return
  const active=new AbortController(),signal=AbortSignal.any([active.signal,base.signal])
  set(old=>({key,value:old.key===key?old.value:null,loading:true,error:false}))
  void base.call<T>(route,request,signal).then(value=>{
   if(!signal.aborted)set({key,value,loading:false,error:false})
  },()=>{
   if(!signal.aborted)set(old=>({key,value:old.key===key?old.value:null,loading:false,error:true}))
  })
  return ()=>active.abort()
 },[rev,key,base.call,base.signal,base.visible,route,request])
 return {value:base.visible&&state.key===key?state.value:null,loading:state.key!==key||state.loading,error:state.key===key&&state.error,refresh}
}
function useCommand(b:DockBase,refresh:()=>void){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState<string|null>(null)
 const active=useRef<AbortController|null>(null)
 const keys=useRef(new Map<string,string>())
 useLayoutEffect(()=>()=>{active.current?.abort();active.current=null},[b.visible,b.target.sessionId,b.target.taskId,b.signal])
 const run=async <T,>(route:Uri,q:object,{write=true,allowQuarantine=false,withKey=true}={}):Promise<T|null>=>{
  if(active.current||!b.visible||b.signal.aborted||write&&b.quarantined&&!allowQuarantine)return null
  const c=new AbortController(),signal=AbortSignal.any([c.signal,b.signal]),digest=route+'\n'+JSON.stringify(q)
  let request=q
  if(write&&withKey){
   let key=keys.current.get(digest)
   if(key===undefined){
    key=globalThis.crypto.randomUUID();keys.current.set(digest,key)
    if(keys.current.size>16)keys.current.delete(keys.current.keys().next().value!)
   }
   request={...q,requestKey:key}
  }
  active.current=c;setBusy(true);setMessage(null)
  try{
   const result=await b.call<T>(route,request,signal)
   if(signal.aborted)return null
   if(write){
    keys.current.delete(digest)
    // Keep Composer/Todo targets on the same confirmed revision as this
    // panel. Do not advertise refreshed detail while its sibling still has
    // an old control version that would reject a legitimate new followup.
    const caughtUp=await b.refreshScope(signal).then(()=>true,()=>false)
    if(signal.aborted)return null
    setMessage(caughtUp?'已收到最新回执。':'已收到操作回执；会话列表仍在同步。')
    refresh()
   }
   return result
  }catch(e){
   if(!signal.aborted)setMessage(problem(e))
   return null
  }finally{
   if(active.current===c){active.current=null;if(!signal.aborted)setBusy(false)}
  }
 }
 return {busy,message,run}
}
function Feedback({value}:{value:string|null}){return value?<p className="cluskit-dock-info" role="status">{value}</p>:null}
function actionLabel(b:DockOverview){return b.task.controlIntent==='pause'?'恢复推进':'暂停新工作'}
function useTaskControl(b:DockBase,o:DockOverview,refresh:()=>void){
 const c=useCommand(b,refresh)
 return {...c,action:()=>c.run('cluskit.ui/control',{...b.target,intent:o.task.controlIntent==='pause'?'run':'pause',
   expectedControlRevision:o.task.controlRevision,reason:o.task.controlIntent==='pause'?'用户在事项详情继续任务':'用户在事项详情暂停新工作'},{withKey:false}),
  allowed:!b.quarantined&&o.task.controlIntent!=='stop'&&['active','waiting_user','interrupted'].includes(o.task.status)}
}
function useIncidentRead(b:DockBase,incident:DockIncident){
 return useRead<IncidentDetail>(b,'cluskit.incident/detail',{incidentId:incident.id})
}
type IncidentDetail={incidentId:string;taskId:string|null;targetRef:string;stepNo:number;observeOnly:true;status:string;revision:number
 nhcEvidenceId:string|null;readOnly:boolean;partsReplaced:boolean;observationIds:string[];
 hypotheses:{hypothesisId:string;summary:string;supportingObservationIds:string[];counterObservationIds:string[]}[]}
const incidentStages=['只读观测采集','根因调查','物理隔离与现场维护','独立健康检查复检','人工签署修复验收']
const incidentPhases:Record<string,string>={completed:'已完成',in_progress:'当前阶段',failed:'未通过',pending:'尚未开始',blocked:'待核对'}
function Incident({b,o,i,refresh}:{b:DockBase;o:DockOverview;i:DockIncident;refresh:()=>void}){
 const data=useIncidentRead(b,i)
 const c=useCommand(b,()=>{data.refresh();refresh()})
 const [note,setNote]=useState(''),[hypothesis,setHypothesis]=useState(''),[ids,setIds]=useState('')
 const snapshot=data.value
 const evidence=ids.split(/[,，\n]/u).map(s=>s.trim()).filter(Boolean)
 const q=snapshot?{incidentId:i.id,expectedRevision:snapshot.revision,expectedGeneration:o.recoveryGeneration,note:note.trim()}:null
 const buttonsAvailable=q&&snapshot&&snapshot.taskId===b.target.taskId&&!snapshot.readOnly&&snapshot.status!=='closed'&&!b.quarantined
 return <Box title="故障五步规范处置" aside={<Tag label="仅只读观测" tone="amber"/>}>
  <ol className="cluskit-dock-steps">{incidentStages.map((label,n)=>{
   const step=i.steps.find(x=>x.number===n+1);return <li key={label}>
    <strong>{label}</strong><Tag label={incidentPhases[step?.status??'pending']??'待核对'} tone={n+1===i.stage?'blue':'gray'}/>
    {step?.note&&<small>{text(step.note)}</small>}
   </li>
  })}</ol>
  <Info>助手可比对证据，不能代你确认根因、标记修复或变更设备状态。</Info>
  {!snapshot&&!data.error&&<Info>正在核对最新证据…</Info>}
  {data.error&&<Wait read={data}/>}
  {buttonsAvailable&&<div className="cluskit-dock-form">
   <label>人工核实说明<OpsTextArea value={note} maxLength={500} onChange={e=>setNote(e.currentTarget.value)}/></label>
   {snapshot.stepNo===1&&<><label>观测记录编号（逗号分隔）<Input value={ids} onChange={e=>setIds(e.currentTarget.value)}/></label>
    <Button variant="primary" size="sm" disabled={c.busy||!note.trim()||!evidence.length}
     onClick={()=>{void c.run('cluskit.incident/advanceStep',{...q,stepNo:2,observationIds:evidence})}}>确认观测并进入根因调查</Button></>}
   {snapshot.stepNo===2&&<>
    <DshSelect label="人工确认的根因依据" value={hypothesis} onChange={setHypothesis}
     options={[{value:'',label:'选择有证据的候选'},...snapshot.hypotheses.map(h=>({value:h.hypothesisId,label:text(h.summary)}))]}/>
    <Button variant="primary" size="sm" disabled={c.busy||!note.trim()||!hypothesis}
     onClick={()=>{void c.run('cluskit.incident/advanceStep',{...q,stepNo:3,confirmedHypothesisId:hypothesis})}}>确认根因并进入物理隔离</Button></>}
   {[3,4,5].includes(snapshot.stepNo)&&<Button variant="outline" size="sm" disabled={c.busy||!note.trim()} onClick={()=>{void c.run('cluskit.incident/recheck',q)}}>重跑独立健康检查</Button>}
   {snapshot.stepNo===3&&<ConfirmAction variant="outline" size="sm" disabled={c.busy||!note.trim()}
    confirmation={{title:'确认现场换件',description:'确认已完成现场换件。与换件相关的旧验收证据会失效。',confirmLabel:'确认换件',key:JSON.stringify(q)}}
    onConfirm={()=>{void c.run('cluskit.incident/recordReplacement',q)}}>确认已完成现场换件</ConfirmAction>}
   {snapshot.stepNo===5&&<ConfirmAction variant="primary" size="sm" disabled={c.busy||!note.trim()||!snapshot.nhcEvidenceId}
    confirmation={{title:'确认修复验收',description:'按独立复检证据签署修复验收。',confirmLabel:'确认签署',key:JSON.stringify([q,snapshot.nhcEvidenceId])}}
    onConfirm={()=>{void c.run('cluskit.incident/advanceStep',{...q,stepNo:5})}}>签署修复验收</ConfirmAction>}
  </div>}
  <Feedback value={c.message}/>
 </Box>
}
function Overview({b,o,refresh}:{b:DockBase;o:DockOverview;refresh:()=>void}){
 const ctl=useTaskControl(b,o,refresh),label=taskLabel({...o.task,anchorTurnId:null,updatedAt:0,children:[],controlIntent:o.task.controlIntent==='pause'?'pause':o.task.controlIntent==='stop'?'stop':'run'})
 return <>
  <Box title="事项摘要与当前阶段" aside={<Tag label={label.text} tone={label.tone}/>}>
   <Fields rows={[[ '事项编号',<code>{o.task.id}</code>],['控制版本','第 '+o.task.controlRevision+' 版'],
    ...o.asset?[['影响资产',o.asset.name],['当前状态',<AssetTag state={o.asset.state}/>]] as [string,ReactNode][]:[]]}/>
   {o.asset&&<ol className="cluskit-dock-lifecycle" aria-label="资产生命周期">{Object.entries(assetNames).map(([state,label])=>
    <li key={state} aria-current={state===o.asset!.state?'step':undefined}>
     <Tag label={label} tone={state===o.asset!.state?tone[state as AssetState]:'gray'}/>
    </li>)}</ol>}
   <div className="cluskit-dock-actions">{ctl.allowed&&<Button variant="primary" size="sm" disabled={ctl.busy} onClick={ctl.action}>{actionLabel(o)}</Button>}
    <Button variant="outline" size="sm" onClick={b.reference}>在对话中引用续办</Button>
    <Button variant="outline" size="sm" onClick={b.locate}>定位原消息</Button>
    {o.benchmark&&<Button variant="outline" size="sm" onClick={()=>b.open('cluskit-bench-revise')}>修订未派发测项</Button>}</div>
   <Feedback value={ctl.message}/>
  </Box>
  {o.incident&&<Incident key={o.incident.id} b={b} o={o} i={o.incident} refresh={refresh}/>}
 </>
}

const opCopy:Record<DockOperation['state'],[string,string]>={
 prepared:['已登记，尚无执行回执','gray'],dispatched:['已发出，等待回执','blue'],accepted:['远端已受理，尚未确认运行','blue'],queued:['远端排队中','blue'],remote_running:['远端运行中','blue'],
 completed:['远端作业已结算','green'],failed:['远端作业失败','red'],cancelled:['远端作业已取消','gray'],unknown:['状态待核对','amber'],
}
/** Current read availability plus actual upstream proof; absence of progress is never failure. */
function useJob(b:DockBase,id:string|null,phase:DockOperation['phase']){
 const [state,set]=useState<{id:string;poll:PollReading<DockPoll>;logs:DockLog[]}>({id:'',poll:emptyPoll(),logs:[]})
 const worker=useRef<{refresh:()=>void;stop:()=>void}|null>(null)
 const {sessionId,taskId}=b.target
 useLayoutEffect(()=>{
  if(!b.visible||!id||b.signal.aborted)return
  const owner=new AbortController()
  const signal=AbortSignal.any([owner.signal,b.signal])
  const profile=phase==='quick'?'fast':phase
  let cursor:number|undefined,log:DockLog[]=[],seen=new Set<number>()
  set({id,poll:emptyPoll(),logs:[]})
  const source=startDockPoll<DockPoll>({
   profile,signal,
   read:s=>b.call('cluskit.ui/dockPoll',{sessionId,taskId,operationId:id,...cursor===undefined?{}:{sinceSeq:cursor}},s),
   progressAt:page=>page.operation.lastProgressAt,
   onChange:poll=>{
    if(poll.value&&poll.value.operation.id!==id)return
    if(poll.value){
     for(const row of poll.value.logs)if(!seen.has(row.seq)){seen.add(row.seq);log.push(row)}
     if(log.length>150){log=log.slice(-150);seen=new Set(log.map(row=>row.seq))}
     cursor=Math.max(cursor??0,poll.value.nextSeq)
    }
    set({id,poll,logs:log})
   },
  })
  worker.current=source
  return ()=>{owner.abort();source.stop();if(worker.current===source)worker.current=null}
 },[b.visible,b.call,b.signal,sessionId,taskId,id,phase])
 return {...(state.id===id?state:{poll:emptyPoll<DockPoll>(),logs:[]}),refresh:()=>worker.current?.refresh()}
}
function Jobs({b,o,refresh}:{b:DockBase;o:DockOverview;refresh:()=>void}){
 const list=useRead<{operations:DockOperation[]}>(b,'cluskit.ui/dockOperations',b.target)
 const receipts=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target)
 const [selected,select]=useState('')
 const operations=list.value?.operations??[]
 const initial=operations.find(x=>x.id===selected)??operations[0]
 const live=useJob(b,initial?.id??null,initial?.phase??'regular')
 const op=live.poll.value?.operation??initial
 const ctl=useTaskControl(b,o,()=>{refresh();list.refresh();live.refresh()})
 const c=useCommand(b,()=>{refresh();list.refresh();receipts.refresh();live.refresh()})
 if(!list.value)return <Wait read={list}/>
 if(!op)return <Info>该事项没有外部作业；尚无需要核对的记录。</Info>
 const p=pollProfiles[op.phase==='quick'?'fast':op.phase]
 const sourceLost=op.control==='unreachable'&&op.firstControlFailureAt!==null&&Date.now()-op.firstControlFailureAt>p.contact
 const disconnected=live.poll.contactLost||sourceLost
 const [caption,mark]=disconnected?['状态待核对','amber']:opCopy[op.state]
 const holds=receipts.value?.receipts.filter(r=>r.kind==='physical_hold'&&r.status==='held'&&(r.operationId===op.id||r.operationId===undefined))
 const canSettleRestored=!b.quarantined&&op.generation<o.recoveryGeneration
 const request=canSettleRestored?{operationId:op.id,confirmRestoredSettlement:true,expectedRecoveryGeneration:o.recoveryGeneration}:{operationId:op.id}
 return <>
  <DshSelect className="cluskit-dock-choice" label="外部作业" value={op.id} onChange={select}
   options={operations.map(row=>({value:row.id,label:row.remoteJobId??row.id}))}/>
  <Box title="外部作业与核对记录" aside={<Tag label={caption} tone={mark}/>}>
   <Fields rows={[[ '本地作业编号',<code>{op.id}</code>],['原作业请求编号',<code>{op.requestKey}</code>],
    ['远端作业号',op.remoteJobId??'尚无回执'],['最近连接响应',time(op.lastSuccessfulControlAt)],['最近计算进展',time(op.lastProgressAt)],
    ['查证频次',`每 ${p.interval/1000} 秒 · 连续失联超过 ${p.contact/1000} 秒转待核对`]]}/>
   {disconnected?<p className="cluskit-dock-warn" role="status">控制面持续无法确认。保留最后可信记录和当前占用，不会重发新作业。</p>
    :live.poll.fault||op.control==='unreachable'?<Info>暂未取得这次查证回执；保留最后可信状态。</Info>
    :(op.control==='unverified'||op.lastSuccessfulControlAt===null)&&!op.waitClosed?<Info>尚无控制面成功回执，不能据此确认远端运行。</Info>
    :op.state==='remote_running'&&op.control==='available'&&op.lastSuccessfulControlAt!==null?<Info>实时同步正常</Info>:null}
   {live.poll.outputQuiet&&op.state==='remote_running'&&!disconnected&&<Info>计算阶段暂没有新的进展。只要控制面仍能应答，作业继续在远端运行。</Info>}
   <div className="cluskit-dock-actions">{op.kind==='benchmark_run'?<ConfirmAction variant="primary" size="sm" disabled={c.busy||op.waitClosed}
    confirmation={canSettleRestored?{title:'核对恢复前的作业',description:'仅使用原作业请求编号查证。只有匹配到可信的退出记录，才结清原作业。',confirmLabel:'确认查证',key:JSON.stringify(request)}:undefined}
    onConfirm={()=>{void c.run('cluskit.bench/reconcileUnknown',request,{withKey:false,allowQuarantine:true})}}>按原请求键查证</ConfirmAction>:<Button variant="outline" size="sm" onClick={live.refresh}>刷新本地查证记录</Button>}
   {ctl.allowed&&<Button variant="outline" size="sm" disabled={ctl.busy} onClick={ctl.action}>{actionLabel(o)}</Button>}
   <Button variant="outline" size="sm" onClick={b.reference}>在对话中引用续办</Button></div>
   <Feedback value={c.message??ctl.message}/>
  </Box>
  <Box title="物理设备互斥">
   {holds?.length?<ul className="cluskit-dock-rows">{holds.map(row=><li key={row.id}>{row.objectRef??row.label}<Tag label="独占锁定" tone="amber"/></li>)}</ul>
    :receipts.value?<Info>当前作业没有已记录的占用锁。</Info>:<Wait read={receipts}/>}
   <Info>远端退出有可信证明后才能解锁；前端不会因断线或等待超时释放设备。</Info>
  </Box>
  <Box title="查证记录"><ul className="cluskit-dock-log" aria-label="作业查证事件">{live.logs.map(row=>
   <li key={row.seq}><time>{time(row.time)}</time><span>{text(row.text)}</span></li>)}</ul>
   {!live.logs.length&&<Info>没有已留存的查证事件，不等同于未执行或执行失败。</Info>}
   {live.poll.value?.hasMore&&<Button variant="outline" size="sm" onClick={live.refresh}>读取后续记录</Button>}
  </Box>
 </>
}

const coverageCopy:Record<string,[string,string]>={passed:['通过','green'],failed:['不达标','red'],skipped:['已跳过','gray'],
 untested:['未测','gray'],missing:['未取得证据','gray'],unverified:['不能判定','amber'],indeterminate:['不能判定','amber'],
 stale:['待重新核实','amber'],downgraded:['证据已降级','amber'],not_applicable:['不适用','gray'],not_run:['未测','gray']}
function OriginalEvidence({b,resultId}:{b:DockBase;resultId:string}){
 const read=useRead<DockOriginal>(b,'cluskit.ui/dockOriginal',{...b.target,resultId})
 if(!read.value)return <Wait read={read}/>
 const raw=read.value
 return <div className="cluskit-dock-info">
  <Fields rows={[[ '原始记录大小',raw.size+' 字节'],['SHA-256',<code>{raw.sha256}</code>]]}/>
  <pre className="cluskit-dock-original">{raw.text.slice(0,16_384)}</pre>
  {raw.text.length>16_384&&<small>仅显示前 16,384 个字符。</small>}
 </div>
}
function Denominator({b,title,row}:{b:DockBase;title:string;row:DockDenominator}){
 const [expanded,setExpanded]=useState(false),[original,setOriginal]=useState<string|null>(null)
 return <Box title={title} aside={<Tag label={row.state==='available'&&row.total!==null?`${row.passed} / ${row.total}`:'缺少验收范围记录'} tone={row.total&&row.passed===row.total?'green':'gray'}/>}>
  {(expanded?row.cells:row.cells.slice(0,10)).map(c=>{
   const [label,shade]=c.passed?['通过','green']:coverageCopy[c.status]??['未能判定','gray']
   return <div className="cluskit-dock-coverage-row" key={c.stepName+'|'+c.targetRef}>
    <span><strong>{c.stepName}</strong><small>{c.targetRef} · {c.scopeKind==='group'?'整组':'个体'}</small></span><Tag label={label} tone={shade}/>
    {c.historical_observation&&<OpsDisclosure title="实测证据" onOpenChange={open=>{if(!open&&original===c.historical_observation?.resultId)setOriginal(null)}}>
      <Fields rows={[[ '远端作业',c.historical_observation.remoteJobId],['观测时间',time(c.historical_observation.observedAt)],
       ['证据校验值',c.historical_observation.originalSha256?<code>{c.historical_observation.originalSha256}</code>:'无原始文件校验值'],
       ...Object.entries(c.historical_observation.metrics).slice(0,16).map(([k,v]):[string,ReactNode]=>[k,visibleCell(v.value)+' '+v.unit]) ]}/>
      {c.historical_observation.originalSha256&&<Button variant="outline" size="sm" onClick={()=>{
       const id=c.historical_observation!.resultId;setOriginal(active=>active===id?null:id)
      }}>{original===c.historical_observation.resultId?'收起原始记录':'查看原始记录'}</Button>}
      {original===c.historical_observation.resultId&&<OriginalEvidence b={b} resultId={original}/>}
    </OpsDisclosure>}
   </div>
  })}
  {!row.cells.length&&<Info>本口径没有可显示的实测单元；不按 0% 或通过处理。</Info>}
  {row.cells.length>10&&<Button variant="outline" size="sm" onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'展开其余 '+(row.cells.length-10)+' 项'}</Button>}
 </Box>
}
type NhcReply={checkedAt?:number;validUntil?:number;result?:string;status?:string;outcome?:string;healthy?:boolean;evidenceId?:string|null}
function Coverage({b,o,refresh}:{b:DockBase;o:DockOverview;refresh:()=>void}){
 const read=useRead<DockCoverage>(b,'cluskit.ui/dockCoverage',b.target)
 const c=useCommand(b,()=>{refresh();read.refresh()})
 const [nhc,setNhc]=useState<NhcReply|null>(null)
 const report=read.value?.coverage
 const ref=o.delivery?.podRef??o.benchmark?.targetRef
 const fresh=report?.validUntil!=null&&report.validUntil>Date.now()
 if(!read.value)return <Wait read={read}/>
 return <>
  {report?<><Denominator b={b} title="验收范围：原受理计划" row={report.required}/>
   <Denominator b={b} title="验收范围：当前修订计划" row={report.planned}/>
   <Info>换件、拓扑变更或证据过期都会重新核对覆盖。未测和无法判定不计入通过。</Info></>
   :<Info>该事项没有可用于验收的基准覆盖记录。</Info>}
  <Box title="独立健康复检与证据有效期" aside={<Tag label={fresh&&report?.ready?'覆盖证据有效':'待核对证据'} tone={fresh&&report?.ready?'green':'amber'}/>}>
   <Fields rows={[[ '覆盖证据有效至',time(report?.validUntil)],['本次独立复检',nhc?.evidenceId?'已留存复检证据':'当前未取得新复检证据'],
    ...(nhc?.checkedAt?[['复检时间',time(nhc.checkedAt)]] as [string,ReactNode][]:[])]}/>
   <div className="cluskit-dock-actions">
    {ref&&<Button variant="outline" size="sm" disabled={b.quarantined||c.busy}
     onClick={()=>{void c.run<NhcReply>('cluskit.pod/runNhc',{targetRef:ref,expectedGeneration:o.recoveryGeneration}).then(r=>{if(r)setNhc(r)})}}>重跑独立健康复检</Button>}
    <Button variant="outline" size="sm" onClick={()=>b.open('cluskit-perf-chart')}>查看完整性能曲线</Button>
    {ref&&o.asset?.kind==='pod'&&o.delivery?.stage!=='activated'&&o.delivery?.stage!=='accepted'&&
     <ConfirmAction variant="primary" size="sm" disabled={b.quarantined||c.busy||!report?.ready||!fresh}
      confirmation={{title:'签署交付验收',description:'按当前实测证据和两项验收覆盖结果签署交付验收。此操作不会直接上线。',confirmLabel:'确认签署',key:JSON.stringify([b.target,ref,o.delivery?.revision,o.recoveryGeneration,report?.validUntil])}}
      onConfirm={()=>{if(report?.validUntil!=null&&report.validUntil>Date.now())void c.run('cluskit.pod/accept',{podRef:ref,taskId:b.target.taskId,revision:o.delivery?.revision??0,expectedGeneration:o.recoveryGeneration})}}>确认交付验收</ConfirmAction>}
    {o.delivery?.stage==='accepted'&&<ConfirmAction variant="primary" size="sm" disabled={b.quarantined||c.busy||!report?.ready||!fresh}
     confirmation={{title:'确认整组上线',description:'将发起独立复检。只有最新证据仍符合验收条件，整组才会切换为在役。',confirmLabel:'确认复检并上线',key:JSON.stringify([b.target,o.delivery.podRef,o.delivery.revision,o.recoveryGeneration,report?.validUntil])}}
     onConfirm={()=>{if(report?.validUntil!=null&&report.validUntil>Date.now())
      void c.run('cluskit.pod/activate',{podRef:o.delivery!.podRef,taskId:b.target.taskId,revision:o.delivery!.revision,expectedGeneration:o.recoveryGeneration})
     }}>确认上线并切换整组在役</ConfirmAction>}
   </div>
   <Feedback value={c.message}/>
  </Box>
 </>
}
const receiptKinds:Record<DockReceipt['kind'],string>={effect:'远端作业回执',acceptance:'验收记录',publication:'成果发布',measurement:'实测证据',physical_hold:'物理设备占用'}
const receiptStatus:Record<string,string>={accepted:'已验收',activated:'在役',applied:'已发布',confirmed:'已确认',settled:'已结算',unknown:'待核对',
 completed:'已完成',prepared:'已登记',active:'占用中',observed:'已记录',invalidated:'证据已失效',failed:'失败',available:'可查阅',
 published:'已发布',released:'已释放',held:'占用中',rejected:'已驳回',current:'有效',verified:'已核对'}
export const safeOutputPath=(s:unknown):s is string=>typeof s==='string'&&s.length<=500&&s.normalize('NFC')===s&&/^outputs\/[\p{L}\p{M}\p{N}_. -]+(?:\/[\p{L}\p{M}\p{N}_. -]+)*\.(?:md|txt|log|csv|tsv|json|ya?ml)$/iu.test(s)&&!s.split('/').some(p=>p.startsWith('.')||p.trim()!==p)
type TrendRange='24h'|'7d'|'30d'
type Trend=Omit<TrendChartData,'buckets'>&{buckets:(TrendChartData['buckets'][number]&{total_nodes:number;unknown_nodes:number;fault_nodes:number})[]}
function Trends({b}:{b:DockBase}){
 const [range,setRange]=useState<TrendRange>('7d')
 const read=useRead<Trend>(b,'cluskit.ledger/clusterTrends',{range})
 return <Box title="集群健康趋势与记录依据">
  <DshSelect className="cluskit-dock-choice" label="查询范围" value={range} onChange={setRange}
   options={[{value:'24h',label:'近 24 小时'},{value:'7d',label:'近 7 天'},{value:'30d',label:'近 30 天'}]}/>
  {read.value?<><Info>只按台账实际观测计算；无覆盖时显示未知，不填补空缺。</Info><ClusterTrendCharts data={read.value}/>
   <OpsDisclosure title="查看趋势数据"><table className="cluskit-dock-table"><thead><tr><th>时间</th><th>在役率</th><th>故障节点</th></tr></thead>
    <tbody>{read.value.buckets.map(row=><tr key={row.start}><th scope="row">{time(row.start)}</th>
     <td>{row.in_service_percent===null?'未知':row.in_service_percent.toFixed(1)+'%'}</td><td>{row.unknown_nodes===row.total_nodes?'未知':row.fault_nodes}</td></tr>)}</tbody>
   </table></OpsDisclosure></>:<Wait read={read}/>}
 </Box>
}
const kindName:Record<string,string>={cluster:'集群',pod:'POD',rack:'机架',node:'计算节点',accelerator:'加速卡',switch:'交换节点'}
type AssetDetail={asset:Record<string,unknown>;aliases:Record<string,unknown>[];observations:Record<string,unknown>[];history:Record<string,unknown>[]}
const identityLabel:Record<string,string>={serial:'整机序列号',system_uuid:'整机 UUID',permanent_mac:'永久硬件地址',sn:'整机序列号',uuid:'整机 UUID',mac:'永久硬件地址'}
function Identity({b,asset}:{b:DockBase;asset:DockAsset}){
 const read=useRead<AssetDetail>(b,'cluskit.ledger/assetDetail',{objectRef:asset.ref})
 return <div className="cluskit-dock-identity">
  {read.value?<><Fields rows={[
   ['资产编号',asset.ref],['最近观测',time(typeof read.value.asset.health_sampled_at==='number'?read.value.asset.health_sampled_at:null)],
   ...read.value.aliases.filter(a=>Object.hasOwn(identityLabel,String(a.alias_kind))).slice(0,12).map((a,n):[string,ReactNode]=>[
    (identityLabel[String(a.alias_kind)]??'硬件身份')+(n?' · '+(n+1):''),text(a.alias_value)]),
  ]}/>{!read.value.aliases.length&&<Info>未观测到可核对的整机身份。</Info>}</>:<Wait read={read}/>}
 </div>
}
function Receipts({b}:{b:DockBase}){
 const read=useRead<DockReceipts>(b,'cluskit.ui/dockReceipts',b.target)
 const [asset,setAsset]=useState('')
 if(!read.value)return <Wait read={read}/>
 const selected=read.value.assets.find(a=>a.ref===asset)
 const publications=read.value.receipts.filter(r=>r.kind==='publication'&&safeOutputPath(r.path))
 return <>
  <Box title="工作区交付与回执">
   {!read.value.receipts.length&&<Info>暂无已留存回执。未取得证据的成果，不显示为已验真。</Info>}
   <ul className="cluskit-dock-receipts">{read.value.receipts.map(row=><li key={row.id}>
    <header><strong>{receiptKinds[row.kind]}</strong><Tag label={receiptStatus[row.status]??'已记录'}/></header>
    <span>{text(row.label)}</span>{row.path&&<code>{text(row.path)}</code>}
    <small>{time(row.at)}</small>
    {row.sha256&&<OpsDisclosure title="查看已记录的 SHA-256"><code>{row.sha256}</code></OpsDisclosure>}
    {row.kind==='publication'&&safeOutputPath(row.path)&&<Button variant="outline" size="sm" onClick={()=>b.openFiles(row.path)}>在「文件」页签打开报告</Button>}
   </li>)}</ul>
   {!publications.length&&<Button variant="outline" size="sm" onClick={()=>b.openFiles()}>打开助手工作区文件</Button>}
  </Box>
  <Box title="关联物理资产">
   <ul className="cluskit-dock-rows">{read.value.assets.map(a=><li key={a.ref}><span>{a.name}</span><AssetTag state={a.state}/>
    <Button variant="outline" size="sm" aria-expanded={selected?.ref===a.ref} onClick={()=>setAsset(v=>v===a.ref?'':a.ref)}>查看详情</Button>
    {selected?.ref===a.ref&&<Identity b={b} asset={a}/>}</li>)}</ul>
   {!read.value.assets.length&&<Info>该事项没有已关联的资产。</Info>}
   <div className="cluskit-dock-actions"><Button variant="outline" size="sm" onClick={()=>b.open('cluskit-asset-topology')}>打开资产拓扑视图</Button>
    <Button variant="outline" size="sm" onClick={b.reference}>在对话中引用续办</Button></div>
  </Box>
  <Trends b={b}/>
 </>
}

type TopologyData=DockTopology
const edgeTypes={located_in:['所在位置','location'],physical_parent:['归属','membership'],physical_component:['物理组件','membership'],
 depends_on:['运行依赖','dependency'],connected_to:['互联','dependency']} as const
function TopologyGraph({graph}:{graph:TopologyData}){
 const points=new Map(graph.items.slice(0,32).map((x,n)=>[x.objectRef,{x:30+n%4*70,y:25+Math.floor(n/4)*42,name:x.displayName}]))
 const width=281,height=Math.max(60,Math.ceil(points.size/4)*42+18)
 return points.size>0?<svg role="img" aria-label="当前页台账拓扑关系图" viewBox={`0 0 ${width} ${height}`} className="cluskit-dock-topology">
  {graph.links.map(l=>{
   const a=points.get(l.parentRef),b=points.get(l.childRef)
   return a&&b?<path key={l.relationId} stroke="currentColor" opacity=".34" d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`}/>:null
  })}
  {[...points.entries()].map(([id,p])=><g key={id}><title>{p.name}</title><circle cx={p.x} cy={p.y} r="5" fill="currentColor"/>
   <text x={p.x} y={p.y+15} fill="currentColor" textAnchor="middle" fontSize="8">{p.name.slice(0,10)}</text></g>)}
 </svg>:null
}
type TopologyChange={op:'upsert';category:'location'|'membership'|'dependency';type:keyof typeof edgeTypes;parentRef:string;childRef:string}|{op:'remove';relationId:string}
type TopologyPreview={previewDigest:string;conflicts?:unknown[];affectedLeaves?:string[];objects?:string[]}
function EditTopology({b,graph,refresh}:{b:DockBase;graph:TopologyData;refresh:()=>void}){
 const [parent,setParent]=useState(''),[child,setChild]=useState(''),[edge,setEdge]=useState<keyof typeof edgeTypes>('connected_to'),[remove,setRemove]=useState('')
 const [draft,setDraft]=useState<{changes:TopologyChange[];expectedTopologyRevision:number;preview:TopologyPreview}|null>(null)
 const c=useCommand(b,()=>{setDraft(null);refresh()})
 const hasChanges=!!remove||Boolean(parent&&child&&parent!==child)
 const clear=()=>setDraft(null)
 const preview=async()=>{
  if(!hasChanges||b.quarantined)return
  const changes:TopologyChange[]=remove?[{op:'remove',relationId:remove}]:[{op:'upsert',category:edgeTypes[edge][1],type:edge,parentRef:parent,childRef:child}]
  const revision=graph.topologyRevision,q={changes,expectedTopologyRevision:revision}
  const result=await c.run<TopologyPreview>('cluskit.ledger/previewTopologyEdit',q,{write:false})
  if(result)setDraft({...q,preview:result})
 }
 return <OpsDisclosure className="cluskit-dock-form" title="编辑拓扑连接">
  <DshSelect label="关系" value={edge} onChange={value=>{setEdge(value);clear()}}
   options={(Object.keys(edgeTypes) as (keyof typeof edgeTypes)[]).map(value=>({value,label:edgeTypes[value][0]}))}/>
  <DshSelect label="起点" value={parent} onChange={value=>{setParent(value);clear()}}
   options={[{value:'',label:'选择资产'},...graph.items.map(x=>({value:x.objectRef,label:x.displayName}))]}/>
  <DshSelect label="终点" value={child} onChange={value=>{setChild(value);clear()}}
   options={[{value:'',label:'选择资产'},...graph.items.map(x=>({value:x.objectRef,label:x.displayName}))]}/>
  <DshSelect label="或选择一条待移除的已有关系" value={remove} onChange={value=>{setRemove(value);clear()}}
   options={[{value:'',label:'不移除'},...graph.links.map(l=>({value:l.relationId,label:l.parentRef+' → '+l.childRef}))]}/>
  <Button variant="outline" size="sm" disabled={!hasChanges||b.quarantined||c.busy} onClick={()=>{void preview()}}>预演拓扑影响</Button>
  {draft&&<div className="cluskit-dock-info"><p>影响资产 {draft.preview.objects?.length??0} 个；占用冲突 {draft.preview.conflicts?.length??0} 项。</p>
   <Button variant="primary" size="sm" disabled={b.quarantined||c.busy||draft.expectedTopologyRevision!==graph.topologyRevision||!!draft.preview.conflicts?.length}
    onClick={()=>{void c.run('cluskit.ledger/commitTopologyEdit',{changes:draft.changes,expectedTopologyRevision:draft.expectedTopologyRevision,previewDigest:draft.preview.previewDigest},{withKey:false})}}>确认保存拓扑编辑</Button>
  </div>}
  <Feedback value={c.message}/>
 </OpsDisclosure>
}
type DiscoveryPlan={planId:string;name:string;enabled:boolean;revision:number;cronExpr?:string;timezone?:string}
function Discovery({b,refresh}:{b:DockBase;refresh:()=>void}){
 const plans=useRead<DiscoveryPlan[]>(b,'cluskit.ledger/listDiscoveryPlans',{})
 const [plan,setPlan]=useState('')
 const [device,setDevice]=useState<'node'|'switch'>('node'),[name,setName]=useState('')
 const c=useCommand(b,()=>{plans.refresh();refresh()})
 const picked=plans.value?.find(p=>p.planId===plan)
 return <Box title="发现与手工入库">
  {plans.value?<><ul className="cluskit-dock-rows">{plans.value.map(p=><li key={p.planId}><span>{p.name}</span><Tag label={p.enabled?'已开启':'已停用'}/></li>)}</ul>
   {!plans.value.length&&<Info>没有已登记的定时发现计划；连接和授权在「Cluskit 运维」中管理。</Info>}
   {plans.value.length>0&&<><DshSelect className="cluskit-dock-choice" label="按计划发现" value={plan} onChange={setPlan}
    options={[{value:'',label:'选择现有计划'},...plans.value.map(p=>({value:p.planId,label:p.name}))]}/>
    <ConfirmAction variant="outline" size="sm" disabled={!picked||!picked.enabled||c.busy||b.quarantined}
     confirmation={{title:'发起即时发现',description:'仅在选定计划限定的范围内执行只读发现。',confirmLabel:'确认发现',key:JSON.stringify([picked?.planId,picked?.revision])}}
     onConfirm={()=>{if(picked)void c.run('cluskit.ledger/scanNow',{planId:picked.planId,revision:picked.revision})}}>发起一次即时发现</ConfirmAction></>}
  </>:<Wait read={plans}/>}
  <OpsDisclosure className="cluskit-dock-form" title="手工录入离线资产">
   <DshSelect label="设备类型" value={device} onChange={setDevice}
    options={[{value:'node',label:'计算节点'},{value:'switch',label:'交换节点'}]}/>
   <label>显示名称<Input maxLength={120} value={name} onChange={e=>setName(e.currentTarget.value)}/></label>
   <ConfirmAction variant="primary" size="sm" disabled={c.busy||b.quarantined||!name.trim()}
    confirmation={{title:'录入离线资产',description:'尚未核实的资产不会直接变为在役。',confirmLabel:'确认录入',key:JSON.stringify([device,name.trim()])}}
    onConfirm={()=>{void c.run('cluskit.ledger/manualRegister',{asset:{kind:device,displayName:name.trim()},reason:'用户通过资产台账手工录入'}).then(r=>{if(r)setName('')})}}>确认手工录入</ConfirmAction>
  </OpsDisclosure>
  <Feedback value={c.message}/>
 </Box>
}
export function DockTopologyPage({b}:{b:DockBase}){
 const [filter,setFilter]=useState(''),[cursor,setCursor]=useState<string|null>(null),[selected,setSelected]=useState('')
 const read=useRead<TopologyData>(b,'cluskit.ui/dockTopology',{sessionId:b.target.sessionId,limit:40,...filter?{filterState:filter}:{},...cursor?{cursor}:{}})
 const g=read.value
 return <>
  <DshSelect className="cluskit-dock-choice" label="资产状态" value={filter}
   onChange={value=>{setFilter(value);setCursor(null);setSelected('')}}
   options={[{value:'',label:'全部资产'},...Object.entries(assetNames).map(([value,label])=>({value,label:label+(g?.summary.states[value]!==undefined?' · '+g.summary.states[value]:'')}))]}/>
  {!g?<Wait read={read}/>:<>
   <Box title="集群资产台账与物理拓扑">
    <Fields rows={[[ '资产总数',g.summary.total_assets],['计算节点',g.summary.total_nodes],
     ['已证实的健康比例',g.summary.health_percent===null?'未知':g.summary.health_percent.toFixed(1)+'%']]}/>
    <TopologyGraph graph={g}/>
    <ul className="cluskit-dock-rows">{g.items.map(x=><li key={x.objectRef}><span>{x.displayName}<small>{kindName[x.kind]??'设备'}{x.topology_unknown?' · 位置待核对':''}
     {g.activeHolds.some(h=>h.objectRef===x.objectRef)?' · 已占用':''}</small></span><AssetTag state={x.lifecycleState}/>
     <Button variant="outline" size="sm" aria-expanded={selected===x.objectRef} onClick={()=>setSelected(v=>v===x.objectRef?'':x.objectRef)}>查看详情</Button>
     {selected===x.objectRef&&Object.hasOwn(assetNames,x.lifecycleState)&&<Identity b={b} asset={{ref:x.objectRef,name:x.displayName,kind:x.kind,state:x.lifecycleState as AssetState}}/>}
    </li>)}</ul>
    {!g.items.length&&<Info>没有符合当前筛选的资产。</Info>}
    <div className="cluskit-dock-actions">{cursor&&<Button variant="outline" size="sm" onClick={()=>setCursor(null)}>返回第一页</Button>}
     {g.nextCursor&&<Button variant="outline" size="sm" onClick={()=>{setCursor(g.nextCursor);setSelected('')}}>下一页</Button>}
     <Button variant="outline" size="sm" onClick={()=>b.open('cluskit-matter-detail')}>查看关联事项</Button></div>
    <EditTopology b={b} graph={g} refresh={read.refresh}/>
   </Box>
   <Discovery b={b} refresh={read.refresh}/>
  </>}
 </>
}
const reviseFields={iterations:'重复次数',timeout:'超时（秒）',percent:'内存占比（%）',ibperf_runtime:'链路测量时长（秒）'} as const
type ReviseNumbers=keyof typeof reviseFields
interface RevisionPreview {snapshotDigest:string;revision:number;changes:{stepId:string;revision:number;next?:{args?:Record<string,unknown>}}[]}
type Edit={stepId:string;args:Record<string,number>}
export function DockRevisionPage({b}:{b:DockBase}){
 const row=useRead<DockRevision>(b,'cluskit.ui/dockRevision',b.target)
 const [step,setStep]=useState(''),[edit,setEdit]=useState<Partial<Record<ReviseNumbers,string>>>({}),[sync,setSync]=useState(false)
 const [draft,setDraft]=useState<{request:{taskId:string;runId:string;stepEdits:Edit[];syncCurrentValues:boolean};preview:RevisionPreview}|null>(null)
 const [skipReason,setSkipReason]=useState('')
 const c=useCommand(b,()=>{row.refresh();setDraft(null)})
 const d=row.value
 if(!d)return <Wait read={row}/>
 if(!d.runId)return <Info>此事项尚无受理方案，不能进入已受理方案修订。</Info>
 const editable=d.steps.filter(x=>x.status==='queued'&&x.operationId===null)
 const s=editable.find(x=>x.id===step)
 const preview=async()=>{
  if(!s||!d.runId||b.quarantined)return
  const values:Record<string,number>=Object.fromEntries(Object.entries(edit).filter(([,v])=>v.trim()).map(([k,v])=>[k,Number(v)]))
  const request={taskId:b.target.taskId,runId:d.runId,stepEdits:[{stepId:s.id,args:values}],syncCurrentValues:sync}
  const p=await c.run<RevisionPreview>('cluskit.bench/previewRevision',request,{write:false})
  if(p)setDraft({request,preview:p})
 }
 return <>
  <Box title="已受理任务修订预演" aside={<Tag label="保留已派发部分" tone="blue"/>}>
   <Info>仅可修订尚未派发的后续测项。全局模板改版不会改写这次受理基线。</Info>
   <ul className="cluskit-dock-rows">{d.steps.map(s=><li key={s.id}><span>{s.name}</span>
    <Tag label={s.status==='skipped'?'已跳过':s.status==='queued'&&!s.operationId?'可修订':'已锁定原方案'} tone={s.status==='queued'&&!s.operationId?'blue':'gray'}/></li>)}</ul>
   {!!editable.length&&<div className="cluskit-dock-form">
    <DshSelect label="选择未派发的测项" value={step} onChange={value=>{setStep(value);setEdit({});setDraft(null)}}
     options={[{value:'',label:'选择测项'},...editable.map(s=>({value:s.id,label:s.name}))]}/>
    {s&&<>
     {(Object.entries(reviseFields) as [ReviseNumbers,string][]).filter(([field])=>field!=='ibperf_runtime'||s.benchmark?.includes('ib')).map(([field,label])=>
      <label key={field}>{label}<Input type="number" min="0.001" placeholder={s.args[field]===undefined?'保留现有设置':String(s.args[field])}
       value={edit[field]??''} onChange={e=>{const val=e.currentTarget.value;setEdit(x=>({...x,[field]:val}));setDraft(null)}}/></label>)}
     <Checkbox className="cluskit-dock-choice" label="同步核对当前已验证的值" checked={sync} onChange={value=>{setSync(value);setDraft(null)}}/>
     <Button variant="outline" size="sm" disabled={b.quarantined||c.busy||(!sync&&!Object.values(edit).some(v=>v.trim()))} onClick={()=>{void preview()}}>同步核对值并预演</Button>
     <OpsDisclosure title="跳过本测项">
      <label>跳过原因<Input value={skipReason} maxLength={500} onChange={e=>setSkipReason(e.currentTarget.value)}/></label>
      <ConfirmAction variant="outline" size="sm" disabled={b.quarantined||c.busy||!skipReason.trim()||d.revision===null}
       confirmation={{title:'跳过未派发测项',description:'跳过后，原受理计划中要求验收的项目总数不会变化。',confirmLabel:'确认跳过测项',key:JSON.stringify([b.target,d.runId,s.id,d.revision,skipReason.trim()])}}
       onConfirm={()=>{void c.run('cluskit.bench/skipStep',{taskId:b.target.taskId,runId:d.runId,stepId:s.id,expectedRevision:d.revision,reason:skipReason.trim()})}}>确认跳过</ConfirmAction>
     </OpsDisclosure>
    </>}
   </div>}
   {!editable.length&&<Info>当前方案没有可修订的测项。</Info>}
   {draft&&<div className="cluskit-dock-info">
    <p>已生成第 {draft.preview.revision} 版预演，共 {draft.preview.changes.length} 个变更项。尚未写入方案。</p>
    <Fields rows={(Object.entries(reviseFields) as [ReviseNumbers,string][]).filter(([field])=>draft.request.stepEdits[0]?.args[field]!==undefined)
      .map(([field,label])=>[label,(s?.args[field]??'原设置')+' → '+draft.request.stepEdits[0]!.args[field]])}/>
    <div className="cluskit-dock-actions"><Button variant="outline" size="sm" onClick={()=>setDraft(null)}>放弃本次修订</Button>
     <Button variant="primary" size="sm" disabled={b.quarantined||c.busy||d.revision!==draft.preview.revision}
      onClick={()=>{void c.run('cluskit.bench/reviseAccepted',{...draft.request,snapshotDigest:draft.preview.snapshotDigest}).then(r=>{if(r)b.open('cluskit-matter-detail')})}}>确认应用修订</Button>
     <Button variant="outline" size="sm" disabled={b.quarantined||c.busy||d.revision!==draft.preview.revision}
      onClick={()=>{void c.run('cluskit.ui/offerCard',{sessionId:b.target.sessionId,action:'cluskit.benchmark.preview',revision:draft.request},{withKey:false})}}>在会话中确认</Button></div>
   </div>}
   <Feedback value={c.message}/>
  </Box>
  <Box title="确定性控制无需模型"><Info>核对证据、预演和确认修订都直接由工作流执行，不调用模型。</Info></Box>
 </>
}
export function DockChartPage({b}:{b:DockBase}){
 const [operation,setOperation]=useState('')
 const ops=useRead<{operations:DockOperation[]}>(b,'cluskit.ui/dockOperations',b.target)
 const read=useRead<BenchmarkChartSnapshot|null>(b,'cluskit.ui/dockChart',{...b.target,...operation?{operationId:operation}:{}})
 const open=ops.value?.operations.some(o=>(!operation||operation===o.id)&&!o.waitClosed&&['remote_running','queued','accepted','dispatched'].includes(o.state))
 useLayoutEffect(()=>{
  if(!open||read.loading||!b.visible||b.signal.aborted)return
  const timeout=setTimeout(read.refresh,pollProfiles.regular.interval)
  return ()=>clearTimeout(timeout)
 },[open,read.loading,read.refresh,b.visible,b.signal,b.target.sessionId,b.target.taskId,operation])
 return <>
  {(ops.value?.operations.length??0)>1&&<DshSelect className="cluskit-dock-choice" label="已记录作业" value={operation} onChange={setOperation}
   options={[{value:'',label:'按事项查看'},...(ops.value?.operations??[]).map(op=>({value:op.id,label:op.remoteJobId??op.id}))]}/>}
  {read.value?<><BenchmarkChartView snapshot={read.value}/>{read.error&&<Info>暂未取得最新数据。仍显示上次可信记录。</Info>}</>
   :read.loading||read.error?<Wait read={read}/>:<BenchmarkChartView snapshot={null} emptyText="没有可验证的性能数据；未测和缺失数据不补成 0。"/>}
 </>
}
const sectionNames=['概览','作业对账','双覆盖与证据','回执与资产'] as const
type Section=(typeof sectionNames)[number]
export function DockMatterPage({b}:{b:DockBase}){
 const [section,setSection]=useState<Section>('概览')
 const id=useId(),panelId=id+'-panel'
 const tab=(value:Section,n:number):SegmentedTab<Section>=>({label:value,value,id:id+'-tab-'+n,panelId})
 const tabs=[tab(sectionNames[0],0),...sectionNames.slice(1).map((value,n)=>tab(value,n+1))] as const
 const read=useRead<DockOverview>(b,'cluskit.ui/dockOverview',b.target)
 const o=read.value
 return <>
  {o&&<header className="cluskit-dock-heading"><h2>{o.task.title}</h2><small>#{o.task.id}</small></header>}
  <SegmentedTabs size="sm" items={tabs} label="事项详情" className="cluskit-dock-nav" value={section} onChange={setSection}/>
  <div role="tabpanel" id={panelId} aria-labelledby={id+'-tab-'+sectionNames.indexOf(section)}>
   {!o?<Wait read={read}/>:section==='概览'?<Overview b={b} o={o} refresh={read.refresh}/>
    :section==='作业对账'?<Jobs b={b} o={o} refresh={read.refresh}/>
    :section==='双覆盖与证据'?<Coverage b={b} o={o} refresh={read.refresh}/>
    :<Receipts b={b}/>}
  </div>
 </>
}
