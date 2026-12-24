import {useEffect,useId,useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react'
import {Button,CodeBlock,StateDot,Tag,Tooltip,IconChevronRightOutlineRegular,IconChevronUpOutlineRegular,IconFlatListOutlineRegular,IconSearchOutlineRegular,type TagTone} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
 AssistantActivityEvent as Entry,AssistantActivityFilter as Filter,AssistantActivityOptions as Choices,
 AssistantActivityPage as Page,AssistantActivityQuery as Query,ActivityStatus,
} from '../src/trajectory-contract.ts'
import {assistantOnly,UiCallError,type AssistantStore} from './model.ts'
import {AssistantTrajectoryFilters,activityModuleRowLabels,activityScopeLabel,activitySourceLabels,activityStatusLabels,
 activityTimeLabel,activityZone} from './assistant-trajectory-filters.tsx'
import {activityClock,activityDayLabel,activityStamp} from './assistant-trajectory-time.ts'
import {consumeActivityLocate,readActivityLocate,subscribeActivityLocate,type ActivityFocus} from './assistant-locate.ts'
import './assistant-trajectory.css'

export type ActivityCall=<T>(method:'assistantActivity',request:object,signal:AbortSignal)=>Promise<T>
export type ActivityDock={show:(sessionId:string,item:Entry)=>boolean;clear:(sessionId:string,id:string)=>void}
type Props={sessionId:string;call:ActivityCall;dock:ActivityDock}
const dateTime=(at:number)=>new Date(at).toLocaleString('zh-CN',{hour12:false})
const tone:Partial<Record<ActivityStatus,TagTone>>={
 failed:'danger',unknown:'warning',waiting:'warning',partial:'warning',verified:'success',completed:'success',
 running:'info',dispatched:'info',proposed:'info',
}
export function EventSummary({item,hideHeader=false}:{item:Entry;hideHeader?:boolean}){
 // V2 Patch 2 (AC94): Disposition copy reflects real taskId and event type accurately.
 const disposition=item.status==='observed'?'仅记录，未下发操作':
  item.taskId?(item.module==='worker'?'已归属任务执行':'已关联任务记录'):
  item.module==='user'||item.module==='assistant'?'未创建任务':'仅登记，未下发操作'
 const object=item.module==='user'||item.module==='assistant'?'对话消息':item.taskTitle?'关联任务':'未记录'
 const isCodeLike=(v:string)=>{const t=v.trim();return t.includes('\n')||t.length>80||((t.startsWith('{')&&t.endsWith('}'))||(t.startsWith('[')&&t.endsWith(']')))}
 const shortDetails=item.details?.filter(r=>!isCodeLike(r.value))??[]
 const blockDetails=item.details?.filter(r=>isCodeLike(r.value))??[]
 return <div className="cluskit-dock-event">
  {!hideHeader&&<header className="cluskit-dock-heading cluskit-dock-heading-split">
   <div className="cluskit-dock-heading-main">
    <h2>{item.title}</h2>
    <small>{activitySourceLabels[item.source]} · {activityStamp(item.at)} · {activityZone()}</small>
   </div>
   <Tag tone={tone[item.status]??'neutral'}>{activityStatusLabels[item.status]}</Tag>
  </header>}
  <section className="cluskit-dock-box">
   <header><h3>事件详情</h3></header>
   <dl className="cluskit-dock-fields">
    <div><dt>来源</dt><dd>{activitySourceLabels[item.source]}</dd></div>
    <div><dt>对象</dt><dd>{object}</dd></div>
    <div><dt>处置</dt><dd>{disposition}</dd></div>
    <div><dt>关联任务</dt><dd className="mono">{item.taskCode?`${item.taskCode} · `:''}{item.taskTitle??item.taskId??'未关联任务'}</dd></div>
    {item.occurredAt!==undefined&&item.occurredAt!==item.at&&<div><dt>发生时间</dt><dd className="mono">{dateTime(item.occurredAt)}</dd></div>}
   </dl>
  </section>
  {(shortDetails.length>0||blockDetails.length>0)?<section className="cluskit-dock-box">
   <header><h3>结论与数据</h3></header>
   {shortDetails.length>0&&<dl className="cluskit-dock-fields">
    {shortDetails.map((row,index)=><div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
   </dl>}
   {blockDetails.map((row,index)=><div key={`blk-${row.label}-${index}`} className="cluskit-trace-evidence-block">
    <h4>{row.label}</h4>
    <CodeBlock className="cluskit-trace-input" code={row.value+'\n'} lang={row.value.trim().startsWith('{')||row.value.trim().startsWith('[')?'json':'text'} diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
   </div>)}
  </section>:null}
  <section className="cluskit-dock-box">
   <header><h3>接收记录</h3></header>
   <ul className="cluskit-dock-log"><li>
    <time dateTime={new Date(item.at).toISOString()} className="mono">{activityClock(item.at)}</time>
    <span>{item.summary||item.title}</span>
   </li></ul>
  </section>
 </div>
}

// Preserve the provider's stable order even when timestamps tie. Only the same
// immutable ID may replace a row. A later receipt with its own ID stays separate.
export function combineActivity(rows:Entry[],page:Entry[],older:boolean){
 const seen=new Map<string,Entry>()
 for(const item of older?[...page,...rows]:[...rows,...page])seen.set(item.id,item)
 return Array.from(seen.values()).sort((a,b)=>a.at-b.at||(a.id<b.id?-1:a.id>b.id?1:0))
}

export function AssistantTrajectory({sessionId,call,store,dock}:Props&{store:AssistantStore}){
 const state=useSyncExternalStore(store.subscribe,store.snapshot,store.snapshot)
 const locate=useSyncExternalStore(subscribeActivityLocate,()=>readActivityLocate(sessionId),()=>readActivityLocate(sessionId))
 const data=state.data
 if(!assistantOnly(state)||state.current!==sessionId||!data?.assistantId||state.phase!=='ready')
  return <p role="status">正在核对当前助手…</p>
 const key=JSON.stringify([sessionId,data.assistantId,data.bindingRevision,data.recovery.generation,data.recovery.quarantined])
 return <ActivityView key={key} sessionId={sessionId} call={call} dock={dock}
  focus={locate?.focus} focusSerial={locate?.serial} consumed={()=>{if(locate)consumeActivityLocate(sessionId,locate.serial)}}/>
}

type ViewProps=Props&{focus?:ActivityFocus|undefined;focusSerial?:number|undefined;consumed:()=>void}

function ActivityView({sessionId,call,dock,focus,focusSerial,consumed}:ViewProps){
 const panelId=useId()
 const [version,reopen]=useState(0)
 const [filter,setFilter]=useState<Filter>({hideModelUsage:true})
 const [options,setOptions]=useState<Choices>()
 const [current,select]=useState<string>()
 const [locate,setLocate]=useState<{eventId?:string;inputId?:string;openTraceDetail?:boolean;serial:number}>()
 const [problem,showProblem]=useState(false)
 const selected=useRef<string|undefined>(undefined)
 useEffect(()=>{
  if(!focus||focusSerial===undefined)return
  // An explicit locate wins over the previous filter: show the task's records,
  // then scroll to the exact record when the request carried one.
  setFilter(focus.taskId?{taskId:focus.taskId,hideModelUsage:true}:{hideModelUsage:true})
  setLocate({
   ...(focus.eventId?{eventId:focus.eventId}:{}),
   ...(focus.inputId?{inputId:focus.inputId}:{}),
   ...(focus.openTraceDetail?{openTraceDetail:true}:{}),
   serial:focusSerial,
  })
  consumed()
 },[focus,focusSerial])
 function choose(item:Entry){
  const ok=dock.show(sessionId,item)
  showProblem(!ok)
  if(ok){selected.current=item.id;select(item.id)}
 }
 return <section data-testid="cluskit-trajectory" className="cluskit-trajectory" aria-label="助手轨迹" data-cluskit-session-ui>
  <header className="cluskit-trajectory-toolbar">
   <AssistantTrajectoryFilters assistantId={sessionId} value={filter} options={options} onChange={next=>{
    setFilter(old=>JSON.stringify(old)===JSON.stringify(next)?old:next)
    setLocate(undefined)
   }} panelId={panelId}/>
   {problem&&<p role="status">当前无法打开详情，请稍后重试。</p>}
  </header>
  <ActivityStream key={JSON.stringify([version,filter])} reset={()=>reopen(n=>n+1)} sessionId={sessionId} panelId={panelId} call={call} filter={filter}
   choices={options} locate={locate} selected={current} choose={choose} options={setOptions}
   onResetFilter={()=>{setFilter({hideModelUsage:true});setLocate(undefined)}}
   onShowUsage={()=>{setFilter(old=>({...old,hideModelUsage:false}));setLocate(undefined)}}
   onOpenChat={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:open-chat',{detail:{sessionId}}))}
   stale={id=>{
    if(selected.current===id){dock.clear(sessionId,id);selected.current=undefined;select(undefined)}
   }}/>
 </section>
}

function TrajectoryTitleText({text}:{text:string}){
 const ref=useRef<HTMLSpanElement>(null)
 const [truncated,setTruncated]=useState(false)
 useLayoutEffect(()=>{
  const el=ref.current
  if(!el)return
  const check=()=>setTruncated(el.scrollHeight>el.clientHeight+1||el.scrollWidth>el.clientWidth+1)
  check()
  if(typeof ResizeObserver==='undefined')return
  const ro=new ResizeObserver(check)
  ro.observe(el)
  return ()=>ro.disconnect()
 },[text])
 return <Tooltip label={text} side="top" delayMs={200} maxWidth={420} portal disabled={!truncated}>
  <span ref={ref} className="cluskit-trajectory-title-text">{text}</span>
 </Tooltip>
}
type StreamProps=Omit<Props,'dock'>&{
 reset:()=>void;filter:Filter;panelId:string;selected:string|undefined;choices:Choices|undefined
 locate:{eventId?:string;inputId?:string;openTraceDetail?:boolean;serial:number}|undefined
 choose:(item:Entry)=>void;options:(value:Choices)=>void;stale:(id:string)=>void
 onResetFilter:()=>void;onShowUsage:()=>void;onOpenChat:()=>void
}
type Reading={id:string;offset:number}
type Direction='initial'|'before'|'after'
function ActivityStream(props:StreamProps){
 const {filter,panelId,sessionId,call,choose,selected,choices,locate}=props
 const [rows,replace]=useState<Entry[]>([])
 const [total,setTotal]=useState<number>()
 const [earlier,setEarlier]=useState(false)
 const [loading,setLoading]=useState(true)
 const [failed,setFailed]=useState<Direction>()
 const [expired,markExpired]=useState(false)
 const [pending,prompt]=useState(0)
 const [reading,setReading]=useState(false)
 const [located,setLocated]=useState(false)
 const [synced,setSynced]=useState(false)
 const [visible,setVisible]=useState(0)
 const root=useRef<HTMLDivElement>(null),list=useRef<HTMLOListElement>(null)
 const follow=useRef(true),anchor=useRef<Reading|null>(null)
 const actions=useRef<{load:(type:Direction)=>void;latest:()=>void;adjust:()=>void;focus:(eventId?:string)=>boolean}|null>(null)
 const current=useRef(props)
 useLayoutEffect(()=>{current.current=props})

 // Use DSH's existing scrollport. Its sticky composer and our filters bound
 // the readable interval; neither the window nor a second scroller is moved.
 useLayoutEffect(()=>{
  const element=root.current!,rail=list.current!
  const found=element.closest<HTMLElement>('[data-conversation-scroll]')
  if(!found)return
  const host=found
  const toolbar=element.previousElementSibling as HTMLElement
  const meta=element.querySelector<HTMLElement>('.cluskit-trajectory-meta')!
  const composer=host.querySelector<HTMLElement>('[data-composer-seat]')
  let last=host.scrollTop,oldCursor:string|undefined,newCursor:string|undefined
  let disposed=false,request:AbortController|undefined,timer:number|undefined
  let invalid=false,backlog=false,count=0,failedPage:Direction|undefined
  const top=()=>Math.max(host.getBoundingClientRect().top,meta.getBoundingClientRect().bottom)
  const composerBottom=()=>{
   const rect=composer?.getBoundingClientRect()
   return rect&&rect.height>0?rect.top:host.getBoundingClientRect().bottom
  }
  function measure(){
   if(disposed)return
   const limit=top(),bottom=composerBottom()
   let shown=0
   for(const node of rail.querySelectorAll<HTMLElement>('[data-activity-id]')){
    const rect=node.getBoundingClientRect()
    if(rect.bottom>limit&&rect.top<bottom)shown++
   }
   setVisible(current=>current===shown?current:shown)
  }
  function remember(){
   const y=top()
   const nodes=rail.children
   let lo=0,hi=nodes.length
   while(lo<hi){
    const i=(lo+hi)>>>1
    if(nodes[i]!.getBoundingClientRect().bottom>y)hi=i
    else lo=i+1
   }
   const node=nodes[lo],id=node?.getAttribute('data-activity-id')
   if(id&&node)anchor.current={id,offset:node.getBoundingClientRect().top-y}
  }
  function adjust(){
   if(!host||disposed)return
   if(follow.current)host.scrollTop=host.scrollHeight
   else if(anchor.current){
    const node=rail.querySelector<HTMLElement>('[data-activity-id="'+CSS.escape(anchor.current.id)+'"]')
    if(node)host.scrollTop+=node.getBoundingClientRect().top-top()-anchor.current.offset
   }
   last=host.scrollTop
   measure()
  }
  function latest(){
   follow.current=true;anchor.current=null;setReading(false);setLocated(false);prompt(0);adjust()
   if(backlog||count>0)load('after')
  }
  // Explicit locate: prefer the exact record; a missing record falls back to
  // the task's latest row rather than guessing a position.
  function focus(eventId?:string){
   if(!host)return false
   const node=eventId?rail.querySelector<HTMLElement>('[data-activity-id="'+CSS.escape(eventId)+'"]'):null
   if(node){
    follow.current=false;anchor.current={id:eventId!,offset:0}
    host.scrollTop+=node.getBoundingClientRect().top-top()
    setReading(true);setLocated(true);last=host.scrollTop;measure()
    return true
   }
   follow.current=true;anchor.current=null;setReading(false);setLocated(false);prompt(0)
   host.scrollTop=host.scrollHeight;last=host.scrollTop;measure()
   return true
  }
  function onScroll(){
   if(!host||Math.abs(host.scrollTop-last)<0.5)return
   const up=host.scrollTop<last
   last=host.scrollTop
   if(host.scrollHeight-host.clientHeight-last<=3){if(!follow.current)latest();else measure();return}
   follow.current=false;setReading(true);setLocated(false);remember();measure()
   if(up&&last<90&&oldCursor&&failedPage!=='before')load('before')
  }
  function schedule(){
   window.clearTimeout(timer)
   if(!disposed&&!invalid&&failedPage!=='initial'&&newCursor!==undefined&&filter.to===undefined)
    timer=window.setTimeout(()=>{if(document.hidden)schedule();else load('after')},backlog&&follow.current?30:2500)
  }
  function load(type:Direction){
   if(disposed||invalid||request&&type==='after')return
   const cursor=type==='before'?oldCursor:type==='after'?newCursor:undefined
   if(type!=='initial'&&cursor===undefined)return
   window.clearTimeout(timer)
   request?.abort()
   const ctrl=request=new AbortController()
   const selectedId=current.current.selected
   const query:Query={sessionId,filter,...selectedId?{selectedId}:{},...cursor!==undefined?{[type]:cursor}:{}}
   if(type!=='after')setLoading(true)
   void call<Page>('assistantActivity',query,ctrl.signal).then(page=>{
    if(disposed||ctrl!==request)return
    if(selectedId&&page.selected?.id!==selectedId)current.current.stale(selectedId)
    if(failedPage===type||type==='initial'){failedPage=undefined;setFailed(undefined)}
    if(type!=='before'){current.current.options(page.options);setTotal(page.total);setSynced(true)}
    if(type==='after'&&!follow.current){
     count=page.newCount;prompt(count);return
    }
    if(type!=='after'){oldCursor=page.before;setEarlier(oldCursor!==undefined)}
    if(type!=='before'){newCursor=page.after;count=0;backlog=page.hasMoreNew;prompt(0)}
    if(type==='initial'||page.items.length)replace(previous=>combineActivity(previous,page.items,type==='before'))
   }).catch((error:unknown)=>{
    if(disposed||ctrl!==request)return
    if(error instanceof UiCallError&&error.code==='assistant_activity_cursor_expired'){
     invalid=true;markExpired(true);setSynced(false);return
    }
    if(type!=='after'||failedPage!=='before'){failedPage=type;setFailed(type)}
    if(type==='after'){setSynced(false);backlog=false}
   }).finally(()=>{
    if(ctrl!==request||disposed)return
    request=undefined;setLoading(false);schedule()
   })
  }
  const focusRow=(event:FocusEvent)=>{
   if(!host)return
   if(!(event.target instanceof Element)||!event.target.matches(":focus-visible"))return
   const row=event.target.closest('li')
   if(!row)return
   const {top:y,bottom}=row.getBoundingClientRect()
   const limit=composerBottom()-44
   if(y<top())host.scrollTop+=y-top()
   else if(bottom>limit)host.scrollTop+=bottom-limit
  }
  rail.addEventListener('focusin',focusRow)
  const resize=new ResizeObserver(()=>{
   element.style.setProperty('--activity-toolbar-height',Math.floor(toolbar.getBoundingClientRect().height)+'px')
   if(meta)element.style.setProperty('--activity-meta-height',Math.ceil(meta.getBoundingClientRect().height)+'px')
   adjust()
  })
  for(const node of [rail,host,toolbar,meta,composer])if(node)resize.observe(node)
  host.addEventListener('scroll',onScroll,{passive:true})
  actions.current={load,latest,adjust,focus}
  load('initial')
  return ()=>{disposed=true;request?.abort();resize.disconnect();rail.removeEventListener('focusin',focusRow);host.removeEventListener('scroll',onScroll);window.clearTimeout(timer);actions.current=null}
 },[call,sessionId,filter])
 useLayoutEffect(()=>{actions.current?.adjust()},[rows,loading,failed,reading])
 const focused=useRef(0)
 useLayoutEffect(()=>{
  if(!locate||focused.current===locate.serial)return
  // Wait for the first page: an empty rail would otherwise look like
  // "record missing" and the fallback would consume the serial before rows land.
  if(!rows.length&&loading)return
  const match=(locate.eventId?rows.find(r=>r.id===locate.eventId):undefined)
   ??(locate.inputId?[...rows].reverse().find(r=>r.inputId===locate.inputId&&['failed','unknown','partial'].includes(r.status)):undefined)
   ??(locate.inputId?[...rows].reverse().find(r=>r.inputId===locate.inputId):undefined)
   ??(locate.openTraceDetail?[...rows].reverse().find(r=>['failed','unknown','partial'].includes(r.status)):undefined)
  const targetId=match?.id??locate.eventId
  if(actions.current?.focus(targetId)){
   focused.current=locate.serial
   if(locate.openTraceDetail&&match)choose(match)
  }
 },[locate,rows,loading,choose])
 const scope=activityScopeLabel(filter,choices)
 const last=rows.at(-1)
 const batches=filter.scheduleId?new Set(rows.map(item=>item.batchId).filter(Boolean)).size:0
 const hasActiveFilters=Object.keys(filter).some(k=>k!=='hideModelUsage')
 const filtered=hasActiveFilters||filter.hideModelUsage===false
 const empty=total===0&&!failed
 const loadedAll=total!==undefined&&rows.length>=total
 const summary=[
  !filtered&&last?activityDayLabel(last.at):undefined,
  `已加载 ${rows.length} 条`,
  `本屏 ${visible} 条`,
  `共匹配 ${total??rows.length} 条`,
  filter.taskId?'含引用本任务的追问':undefined,
  batches?`同一计划的 ${batches} 次执行`:undefined,
  filtered&&loadedAll&&total>0?'已全部显示':undefined,
 ].filter(Boolean).join(' · ')
 const events:ReactNode[]=[]
 let group=''
 for(const item of rows){
  if(filter.scheduleId!==undefined){
   const key=activityDayLabel(item.at)+'|'+(item.batchId??item.taskId??'')
   if(key!==group){
    group=key
    events.push(<li className="cluskit-trajectory-group" key={'group:'+key}>
     <h3>{activityDayLabel(item.at)} · {item.taskCode??item.taskId??'未建任务'}{item.taskTitle&&item.taskTitle!==item.taskId?' · '+item.taskTitle:''}</h3>
    </li>)
   }
  }
  const headline=(item.module==='user'||item.module==='assistant')&&item.summary?item.summary:item.title
  events.push(<li key={item.id} data-activity-id={item.id}>
   <Button variant="ghost" className="cluskit-trajectory-row" aria-pressed={selected===item.id} onClick={()=>choose(item)}>
    <time dateTime={new Date(item.at).toISOString()} title={dateTime(item.at)}>{new Date(item.at).toLocaleTimeString('zh-CN',{hour12:false})}</time>
    <span className="cluskit-trajectory-marker"><StateDot appearance="step" size={10}
     state={item.status==='failed'?'error':tone[item.status]==='warning'?'warning':tone[item.status]==='success'?'done':'idle'}/></span>
    <span title={item.module}><Tag tone={item.module==='user'||item.module==='assistant'?'info':item.module==='watchdog'?'warning':item.module==='analyst'?'danger':'neutral'}>{activityModuleRowLabels[item.module]}</Tag></span>
    <span className="cluskit-trajectory-title">
     <TrajectoryTitleText text={headline}/>
     {item.occurredAt!==undefined&&item.occurredAt!==item.at&&<small>发生于 {dateTime(item.occurredAt)}</small>}
    </span>
    <span className="cluskit-trajectory-task" title={item.taskId}>{item.taskCode?`${item.taskCode}${item.taskTitle&&item.taskTitle!==item.taskId?' · '+item.taskTitle:''}`:(item.taskTitle??item.taskId??'未建任务')}</span>
    <Tag tone={tone[item.status]??'neutral'}>{activityStatusLabels[item.status]}</Tag>
    <IconChevronRightOutlineRegular size={14}/>
   </Button>
  </li>)
 }
 return <div ref={root} className="cluskit-trajectory-result" id={panelId} data-testid="cluskit-trajectory-scroll" role="region" aria-label="轨迹记录">
   <div className="cluskit-trajectory-meta">
   <span>当前助手 · {scope?scope+' · ':''}{activityTimeLabel(filter)}</span>
   {expired?<Button size="sm" onClick={props.reset}>记录已更新，重新加载</Button>:
    failed?<Button size="sm" onClick={()=>actions.current?.load(failed)}>读取失败，重试</Button>:
    loading&&!earlier?<span role="status">读取中…</span>:
    earlier?<Button size="sm" aria-busy={loading} onClick={()=>{if(!loading)actions.current?.load('before')}}><IconChevronUpOutlineRegular size={14}/>加载更早 50 条</Button>:
    empty?<span aria-hidden="true"/>:<span>已到最早</span>}
   <span>{filter.to!==undefined?'固定时间范围':synced?'实时更新':'未同步'} · {activityZone()}</span>
  </div>
  <ol ref={list} className="cluskit-trajectory-events">{events}</ol>
  {empty&&(!hasActiveFilters?(
   <div className="cluskit-trajectory-empty" role="status" data-testid="cluskit-trajectory-empty">
    <div className="cluskit-trajectory-empty-icon" aria-hidden="true">
     <IconFlatListOutlineRegular size={22}/>
    </div>
    <h4>暂无轨迹记录</h4>
    <p>向运维助手发起对话、触发巡检计划或接收外部告警后，关键执行步骤与诊断留痕将实时记录于此。</p>
    <div className="cluskit-trajectory-empty-chips">
     <span>对话与任务派发</span>
     <span>工具 / MCP 调用</span>
     <span>监控与报错诊断</span>
    </div>
    <div className="cluskit-trajectory-empty-actions">
     <Button size="sm" variant="outline" onClick={props.onOpenChat}>前往对话</Button>
    </div>
   </div>
  ):(
   <div className="cluskit-trajectory-empty is-filtered" role="status" data-testid="cluskit-trajectory-empty">
    <div className="cluskit-trajectory-empty-icon" aria-hidden="true">
     <IconSearchOutlineRegular size={22}/>
    </div>
    <h4>当前条件下暂无轨迹记录</h4>
    <p>未找到符合当前筛选条件或关键词的记录，可调整范围或一键重置条件。</p>
    <div className="cluskit-trajectory-empty-actions">
     <Button size="sm" variant="primary" onClick={props.onResetFilter}>重置筛选条件</Button>
     {filter.hideModelUsage!==false&&<Button size="sm" variant="outline" onClick={props.onShowUsage}>显示用量流水</Button>}
    </div>
   </div>
  ))}
  {!empty&&<footer className="cluskit-trajectory-foot" aria-live="polite">
   {total!==undefined&&<span>{summary}</span>}
   {reading&&<Button size="sm" variant="primary" className="cluskit-trajectory-latest" onClick={()=>actions.current?.latest()}>{pending>0?'新增 '+pending+' 条 · ':''}回到最新</Button>}
   {last&&<span>{reading?(located?'已定位到所选记录':pending>0?'已上翻 · 新增 '+pending+' 条':'已上翻 · 未跟随最新'):(filtered?'匹配结果最新':'已显示最新记录')+' · '+activityClock(last.at)}</span>}
  </footer>}
 </div>
}
