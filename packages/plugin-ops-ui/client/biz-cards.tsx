import {useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore,type ComponentType,type ReactNode} from 'react'
import {Button,Checkbox} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {OpsDisclosure} from './ops-content-controls.tsx'
import type {Context} from '@deepseek-ai/cordis'
import type {SessionId} from '@deepseek-ai/dsh-session/types'
import type {ActionCardBodyProps,ActionCardRegistry} from '@deepseek-ai/dsh-client-ui-action-cards/client'
import type {ActionCardFields} from '@deepseek-ai/dsh-action-cards/types'
import type {PropsRuntime,InjectFace,PropsLocale,HostObservable,Translate} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {CardView,CardAction} from '../src/cards-domains.ts'
import type {BenchmarkChartSnapshot} from '../src/chart-contract.ts'
import {BenchmarkChartView} from './chart-view.tsx'
import {AssetTag,Tag} from './dock-pages.tsx'
import {assistantOnly,type AssistantStore} from './model.ts'
import './biz-cards.css'
type Call=<T>(method:'cardView'|'offerCard'|'cardSources'|'dockChart'|'actCard',request:object,signal?:AbortSignal)=>Promise<T>
type Body=ActionCardBodyProps<'actionCards'>
type Json=ActionCardFields[string]
const labels={
 'cluskit.discovery.review':'发现候选复核','cluskit.benchmark.preview':'基准测试预演','cluskit.pod.delivery_gate':'POD 交付确认',
 'cluskit.mcp.tool_review':'MCP 工具审查','cluskit.workspace.publish':'工作区成果发布','cluskit.chart.metric_view':'运维查询与图表',
} satisfies Record<CardAction,string>
const verbs:Record<string,string>={
 admit_selected:'确认纳管选中设备',defer:'暂缓处理',lock_and_start:'锁定并启动',request_revise:'调整测试方案',
 accept_only:'签署验收',activate_in_service:'确认上线',rehandshake:'重新握手校验',save_authorized_tools:'保存授权',
 confirm_publish:'确认发布成果',reject:'拒绝写入',refresh_snapshot:'刷新快照',dismiss:'关闭卡片',
}
const primaryVerbs = new Set(['admit_selected','lock_and_start','accept_only','activate_in_service','rehandshake','confirm_publish','refresh_snapshot'])
const stati:Record<CardView['state'],string>={open:'可操作',settled:'已处理',expired:'已失效',unavailable:'暂不可用'}
const arr=(v:Json|undefined):Record<string,Json>[]=>Array.isArray(v)?v.filter((r):r is Record<string,Json>=>r!==null&&typeof r==='object'&&!Array.isArray(r)):[]
const obj=(v:Json|undefined):Record<string,Json>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v:{}
const val=(v:Json|undefined,alt='未记录')=>typeof v==='number'||typeof v==='string'?String(v):alt
const candidates:Record<string,string>={ready:'可纳管',conflict:'需复核',admitted:'已纳管',deferred:'已暂缓',unreachable:'不可达'}
const taskStates:Record<string,string>={active:'运行中',waiting_user:'待确认',completed:'已完成',cancelled:'已取消',interrupted:'已中断'}
function Facts({entries}:{entries:[string,ReactNode][]}){return <dl className="cluskit-card-facts">{entries.map(([name,content])=><div key={name}><dt>{name}</dt><dd>{content}</dd></div>)}</dl>}
function Denom({title,row}:{title:string;row:Record<string,Json>}){
 const n=row.total,a=row.passed
 return <div className="cluskit-card-rate"><span>{title}</span>{typeof n==='number'&&n>0&&typeof a==='number'?<><meter min={0} max={n} value={a}/><strong>{a}/{n}（{+(a/n*100).toFixed(1)}%）</strong></>:<span>暂无可核对基线</span>}</div>
}
function Chart({target,call,revision}:{target:Record<string,string>;call:Call;revision:number}){
 const [data,set]=useState<BenchmarkChartSnapshot|null>(null),[err,error]=useState(false)
 useEffect(()=>{const c=new AbortController();set(null);error(false)
  void call<BenchmarkChartSnapshot>('dockChart',target,c.signal).then(v=>{if(!c.signal.aborted)set(v)},()=>{if(!c.signal.aborted)error(true)})
  return ()=>c.abort()
 },[target.sessionId,target.taskId,target.operationId,revision,call])
 return data?<BenchmarkChartView snapshot={data}/>:<p role="status">{err?'图表证据暂时无法读取。':'正在读取测量证据…'}</p>
}
function openDock(sessionId:string,taskId:string,kind:string){return !window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{cancelable:true,detail:{sessionId,taskId,kind}}))}
function BusinessBody({wire,sessionId,decision,act,call}:{wire:Body['proposal'];sessionId:SessionId;decision:Body['decision'];act:Body['act'];call:Call}){
 const [view,set]=useState<CardView|null|undefined>(undefined),[rev,refresh]=useState(0),[inFlight,wait]=useState(false),[message,feedback]=useState('')
 const [checked,choose]=useState<string[]>([]),[detail,show]=useState(false)
 const mounted=useRef(false),locked=useRef(false)
 useLayoutEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
 useEffect(()=>{const c=new AbortController()
  void call<CardView|null>('cardView',{sessionId,cardId:wire.cardId},c.signal).then(v=>{if(!c.signal.aborted)set(v?.action===wire.action?v:null)},()=>{if(!c.signal.aborted)set(null)})
  return ()=>c.abort()
 },[wire.cardId,wire.action,sessionId,decision,rev,call])
 const run=async(verb:string,payload?:ActionCardFields)=>{
  if(locked.current)return
  locked.current=true;wait(true);feedback('')
  try{const ack=await act(verb,payload)
   if(!mounted.current)return
   if(ack?.status==='refused')feedback('请求未获批准。请核对当前状态和授权。')
   else if(!ack||ack.status==='unconfirmed')feedback('没有收到确认。请先核对已有记录，不要重复派发。')
   else if(verb==='request_revise'&&view?.subject.taskId)openDock(sessionId,view.subject.taskId,'cluskit-bench-revise')
   else feedback('已收到回执。')
  }catch{if(mounted.current)feedback('操作未确认，请先核对原回执。')}
  finally{locked.current=false;if(mounted.current){wait(false);refresh(n=>n+1)}}
 }
 if(view===undefined)return <p role="status">正在核验卡片来源…</p>
 if(!view)return <div className="cluskit-card-untrusted" role="status">这条卡片无法核验，未提供可执行操作。</div>
 const {action,facts:f,state,subject}=view
 const pick=(id:string)=>choose(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id])
 const rows=arr(f.candidates),tools=arr(f.tools)
 const allow=state==='open'&&!decision?.phase.match(/^(?:dismissed|expired|settled|rejected)$/)
 const describe=()=>{if(!subject.taskId||!openDock(sessionId,subject.taskId,action==='cluskit.chart.metric_view'?'cluskit-perf-chart':'cluskit-matter-detail'))show(v=>!v)}
 return <div className="cluskit-business-card" data-testid="cluskit-business-card" data-cluskit-session-ui>
  <header><h3>{view.title}</h3><Tag label={stati[state]} tone={state==='open'?'blue':state==='settled'?'green':'amber'}/></header>
  <p>{view.brief}</p>
  {action==='cluskit.discovery.review'&&<ul className="cluskit-card-items">{rows.map(r=>{const id=val(r.id);return <li key={id}><Checkbox label={val(r.label)} checked={checked.includes(id)} disabled={!allow||inFlight||r.state==='admitted'||r.state==='deferred'} onChange={()=>pick(id)}/>
   <Tag label={candidates[val(r.state)]??'待核对'} tone={r.state==='conflict'?'amber':'gray'}/><small>SN {val(r.serial??r.sn,'—')} · UUID {val(r.uuid,'—')} · MAC {val(r.mac,'—')}</small>
   {detail&&<small>位置：{val(r.location??r.assetRef,'未配置')}</small>}</li>})}</ul>}
  {action==='cluskit.benchmark.preview'&&<><Facts entries={[['预演校验值',val(f.digest,'当前预演不可用')],['已发布方案',typeof f.profile==='string'?f.profile+' · v'+String(f.version):'见关联事项'],['目标范围节点',val(f.scopeNodes,'—')],['本方案选用节点',val(f.nodes,'—')],['选用设备',val(f.devices,'—')],['测项数量',Array.isArray(f.steps)?String(f.steps.length):'—'],['必测验收项',val(f.required,'—')]]}/>
   {arr(f.steps).map(x=><p key={val(x.name)}>{val(x.name)}{typeof x.targets==='number'?' · '+x.targets+' 个目标':''}</p>)}{typeof f.reason==='string'&&<p>{f.reason}</p>}</>}
  {action==='cluskit.pod.delivery_gate'&&<><Facts entries={[['交付对象',val(f.name)],['资产状态',<AssetTag state={val(f.assetState)}/>],['独立健康复检',val(f.nhc)]]}/><Denom title="受理基线" row={obj(f.required)}/><Denom title="修订计划" row={obj(f.planned)}/></>}
  {action==='cluskit.mcp.tool_review'&&<><strong>{val(f.name)}</strong><ul className="cluskit-card-items">{tools.map(t=><li key={val(t.name)}>
   <strong>{val(t.name)}</strong> <small>{!t.allowed?'待复核':t.risk==='destructive'?'破坏性 · 逐次二次确认':t.risk==='write'?'写入 · 逐次确认':'只读'} · {t.authorized?'已授权':'未授权'}</small>
   {allow&&t.allowed&&view.actions.includes('save_authorized_tools')&&<Button variant="outline" size="sm" disabled={inFlight} onClick={()=>void run('save_authorized_tools',{toolName:val(t.name),digest:val(t.digest),authorized:!t.authorized})}>{t.authorized?'撤销授权':'授权此工具'}</Button>}
  </li>)}</ul></>}
  {action==='cluskit.workspace.publish'&&<><Facts entries={[['目标文件',val(f.path)],['原 SHA-256',val(f.oldSha256,'新文件')],['新 SHA-256',val(f.digest)],['有效期至',typeof f.expiresAt==='number'?new Date(f.expiresAt).toLocaleString():'未知']]}/>
   {f.diff!=null&&<pre aria-label="文件改动预览">{diffText(f.diff)}</pre>}</>}
  {action==='cluskit.chart.metric_view'&&<><p>{val(f.title)} · {taskStates[val(f.status)]??'待核对'}</p><Chart target={{sessionId,...subject}} revision={rev} call={call}/></>}
  {detail&&<Facts entries={Object.entries(subject).map(([k,v])=>[({taskId:'任务',batchId:'发现批次',assetRef:'资产',podRef:'POD',connectionId:'连接',publicationId:'发布回执',operationId:'作业'} as Record<string,string>)[k]??'关联记录',v])}/>}
  {state==='expired'&&<p role="status">原依据已变化，这张卡片已失效。请重新预演或复核。</p>}
  <footer aria-busy={inFlight}><Button variant="outline" size="sm" onClick={describe}>查看详情</Button>
   {allow&&view.actions.filter(v=>Object.hasOwn(verbs,v)&&v!=='save_authorized_tools').map(v=><Button key={v} variant={primaryVerbs.has(v)?'primary':'outline'} size="sm" disabled={inFlight||(['admit_selected','defer'].includes(v)&&(!checked.length||(v==='admit_selected'&&rows.some(r=>checked.includes(val(r.id))&&r.state!=='ready'))))} onClick={()=>void run(v,['admit_selected','defer'].includes(v)?{candidateIds:checked}:undefined)}>{verbs[v]}</Button>)}
   {allow&&<Button variant="ghost" size="sm" disabled={inFlight} onClick={()=>void run('dismiss')}>关闭卡片</Button>}
  </footer>
  {message&&<p role="status">{message}</p>}
 </div>
}
function diffText(v:Json):string {
 if(typeof v==='string')return v.slice(0,8000)
 if(Array.isArray(v))return v.map(diffText).filter(Boolean).join('\n').slice(0,8000)
 if(v&&typeof v==='object'){
  if(typeof v.text==='string')return (v.kind==='remove'?'- ':v.kind==='add'?'+ ':'  ')+v.text
  const lines=v.lines??v.preview
  if(lines)return diffText(lines)
  return ['before','after','removed','added'].flatMap(k=>v[k]===undefined?[]:[(k==='before'||k==='removed'?'- ':'+ ')+diffText(v[k]!)]).join('\n').slice(0,8000)||'未提供可显示的文本差异，请核对摘要。'
 }
 return ''
}

type Tail=PropsRuntime<'conversation.chat.turnTail'>
const seat='conversation.chat.turnTail' as const,nativeId='@deepseek-ai/dsh-client-ui-action-cards'
type StdInjected={sessionId:SessionId;hooks:{bodies:HostObservable<ReadonlyMap<string,{locale:string;render:(p:Omit<Body,'t'>,t:Translate)=>ReactNode}>>};bind:(s:string)=>Translate;act:(cardId:Body['proposal']['cardId'],verb:string,payload?:ActionCardFields)=>ReturnType<Body['act']>}
type NativeProps=Tail&PropsLocale<'actionCards'>&InjectFace<StdInjected>
/** The pinned slot is a LIST. Decorate just the native card entry; unrelated
 * tags, native cards and other turn-tail contributions keep their original reader. */
export function installBusinessCards(ctx:Context,store:AssistantStore,call:Call){
 const registry=ctx.get('actionCards') as unknown as ActionCardRegistry
 for(const action of Object.keys(labels)){
  // The provider outlives this plugin on HMR. Its returned disposer must be owned here.
  ctx.effect(()=>registry.register({action,locale:'actionCards',Body:(p:Body)=><BusinessBody key={p.proposal.cardId} sessionId={p.sessionId} wire={p.proposal} decision={p.decision} act={(verb,payload)=>call('actCard',{sessionId:p.sessionId,cardId:p.proposal.cardId,verb,...payload?{payload}:{}})} call={call}/>}), `Cluskit: native card body ${action}`)
 }
 ctx.effect(()=>ctx.slots.inject(seat,()=>{
  let remove:(()=>void)|undefined,previous:unknown,active=true
  const sync=()=>{
   if(!active)return
   const native=ctx.slots.entries(seat).find(e=>e.options.id===nativeId&&e.module===nativeId)
   if(!native||native===previous)return
   previous=native
   remove?.()
   const Original=native.component as ComponentType<NativeProps>
   const nativeInject=native.inject as unknown as (id:SessionId)=>StdInjected
   remove=ctx.slots.register({name:seat,id:nativeId,order:native.options.order??0,priority:-15,locale:'actionCards',inject:nativeInject},(p:NativeProps)=>{
    const snap=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
    const projection=p.useProjection('actionCards')
    const proposal=Object.values(projection?.proposals??{}).filter(c=>c.turn===p.turn.turn).sort((a,b)=>a.cardId.localeCompare(b.cardId))[0]
    if(!proposal||!proposal.action.startsWith('cluskit.'))return <Original {...p}/>
    if(!assistantOnly(snap)||snap.current!==p.sessionId||!Object.hasOwn(labels,proposal.action)||p.turn.end===undefined||p.turn.data.get('turn-tail')?.closing==null)return null
    return <ReservedCard {...p} proposal={proposal} decision={projection?.decisions[proposal.cardId]}/>
   })
  }
  sync()
  const unsub=ctx.slots.subscribe(seat,()=>queueMicrotask(sync))
  return ()=>{active=false;unsub();remove?.()}
 }), 'Cluskit: reserved action-card reader')
}
function ReservedCard(p:NativeProps&{proposal:Body['proposal'];decision:Body['decision']}){
 const body=p.useBodies(map=>map.get(p.proposal.action))
 if(!body)return null
 // Never display untrusted Markdown's title, brief, URLs or verb labels.
 const title=labels[p.proposal.action as CardAction]
 return <section className="cluskit-card-frame" data-action-card={p.proposal.cardId} data-action={p.proposal.action} aria-label={title}>{body.render({
   sessionId:p.sessionId,proposal:p.proposal,decision:p.decision,summary:null,fallback:null,Folded:({text})=><p>{text}</p>,
   act:(verb,payload)=>p.act(p.proposal.cardId,verb,payload)},p.bind(body.locale))}</section>
}
type Source={label:string;request:{sessionId:string;action:CardAction;[key:string]:string}}
export function CardSources({call,sessionId,tasks}:{call:Call;sessionId:string;tasks:readonly {id:string;title:string}[]}){
 const [selected,change]=useState(''),taskId=tasks.find(t=>t.id===selected)?.id
 const [open,toggle]=useState(false),[sources,set]=useState<Source[]|null>(null),[busy,wait]=useState(false),[notice,feedback]=useState('')
 useEffect(()=>{if(!open)return
  const c=new AbortController();set(null);feedback('')
  void call<Source[]>('cardSources',{sessionId,...taskId?{taskId}:{}},c.signal).then(r=>{if(!c.signal.aborted)set(r)},()=>{if(!c.signal.aborted)feedback('未能读取可用事项。')})
  return ()=>c.abort()
 },[open,sessionId,taskId,call])
 return <OpsDisclosure className="cluskit-card-sources" onOpenChange={toggle} title="在会话中查看">
  {open&&tasks.length>0&&<DshSelect label="关联事项" value={taskId??''} onChange={change} options={[{value:'',label:'发现与连接'},...tasks.map(t=>({value:t.id,label:t.title+' · #'+t.id}))]}/>}
  {open&&!sources&&!notice&&<p>正在读取可用事项…</p>}{sources?.length===0&&<p>当前没有需要展示的卡片。</p>}
  {sources?.map(r=><Button key={JSON.stringify(r.request)} variant="outline" size="sm" disabled={busy} onClick={async()=>{wait(true);feedback('')
    try{await call('offerCard',r.request);feedback('卡片已加入会话。')}catch{feedback('未能出示卡片，请检查原事项。')}finally{wait(false)}
  }}>{r.label}</Button>)}{notice&&<p role="status">{notice}</p>}</OpsDisclosure>
}
