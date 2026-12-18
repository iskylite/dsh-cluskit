import {useEffect,useState} from 'react'
import {Button,CodeBlock,Tag,useClipboardCopy} from '@deepseek-ai/dsh-client-ui-primitives'
import type {AssistantActivityEvent,AssistantActivityPage} from '../src/trajectory-contract.ts'
import {EventSummary} from './assistant-trajectory.tsx'
import type {DockCall,DockKind} from './dock-pages.tsx'
import './trace-detail-tab.css'

export interface TraceDetailTabProps {
 event:AssistantActivityEvent|null
 sessionId:string
 taskId?:string|undefined
 call?:DockCall|undefined
 signal?:AbortSignal|undefined
 onOpenTab:(kind:DockKind,taskId?:string)=>void
 onLocateTrajectory?:(taskId:string,eventId?:string)=>void
}

function isErrorEvent(event:AssistantActivityEvent):boolean {
 const raw=event as unknown as Record<string,unknown>
 const status=String(raw.status??raw.outcome??raw.level??'').toLowerCase()
 if(status==='failed'||status==='error'||status==='blocked'||status==='rejected'||status==='unknown'||status==='partial')return true
 const text=String(raw.summary??raw.title??raw.detail??raw.message??'').toLowerCase()
 return /\b(error|failed|timeout|denied|refused|unreachable)\b/u.test(text)||/失败|报错|超时|异常|拒绝|未能处理/u.test(text)
}

function buildDiagnosticText(event:AssistantActivityEvent):string {
 const raw=event as unknown as Record<string,unknown>
 return JSON.stringify({
  eventId:event.id,
  taskId:event.taskId??null,
  kind:raw.kind??null,
  time:raw.time??raw.at??null,
  summary:raw.summary??raw.title??null,
  detail:raw.detail??raw.payload??raw.error??null,
 },null,2)
}

type DetailRow={label:string;value:string}
function detailRows(event:AssistantActivityEvent):DetailRow[]{
 return (event.details??[]).filter(row=>row&&typeof row.label==='string'&&typeof row.value==='string')
  .map(row=>({label:row.label.trim(),value:row.value.trim()})).filter(row=>row.label&&row.value)
}
function findDetail(rows:DetailRow[],needles:string[]):string|undefined{
 for(const needle of needles){
  const target=needle.toLowerCase()
  for(const row of rows){
   if(row.label.toLowerCase().includes(target))return row.value
  }
 }
 return undefined
}
function rawText(raw:Record<string,unknown>,keys:string[]):string|undefined{
 for(const key of keys){
  const value=raw[key]
  if(typeof value==='string'&&value.trim())return value.trim()
  if(typeof value==='number'&&Number.isFinite(value))return String(value)
  if(value&&typeof value==='object'&&!Array.isArray(value)){
   try{return JSON.stringify(value)}catch{/* ignore unreadable nested payload */}
  }
 }
 return undefined
}
function extractNodes(rows:DetailRow[],nodeText:string|undefined,other:string[]):string[]{
 const found:string[]=[]
 const add=(token:string)=>{
  const name=token.replace(/^@/u,'').replace(/[.,;，；、:：)）\]}>›]+$/u,'')
  if(!name||!/^[\p{Letter}\p{Number}][\p{Letter}\p{Number}_.:-]*$/u.test(name))return
  if(/^\d+(?:\.\d+){3}$/u.test(name))return
  if(!found.includes(name))found.push(name)
 }
 for(const text of other)for(const match of text.matchAll(/@([\p{Letter}\p{Number}][\p{Letter}\p{Number}_.:-]*)/gu))add(match[1]!)
 for(const row of rows){
  if(/节点|实体|目标|actor|target/iu.test(row.label))for(const token of row.value.split(/[\s,，;；、/|›>]+/u))add(token)
 }
 if(nodeText)for(const token of nodeText.split(/[\s,，;；、/|›>]+/u))add(token)
 return found.slice(0,8)
}

/** 独立右侧栏「步骤详情」Tab（cluskit-trace-detail）：不覆盖事项详情，支持从任务失败节点自动解析报错步骤，置顶红框错误诊断卡并支持一键复制。 */
export function DockTraceDetailPage({event,sessionId,taskId,call,signal,onOpenTab,onLocateTrajectory}:TraceDetailTabProps){
 const [resolved,setResolved]=useState<AssistantActivityEvent|null>(null)
 const [loading,setLoading]=useState(false)
 const [actionNote,setActionNote]=useState('')

 useEffect(()=>{
  if(event||!taskId||!call){setResolved(null);setLoading(false);return}
  let cancelled=false
  const ctrl=new AbortController()
  const merged=signal?AbortSignal.any([ctrl.signal,signal]):ctrl.signal
  setLoading(true)
  void call<AssistantActivityPage>('cluskit.ui/assistantActivity',{sessionId,filter:{taskId}},merged)
   .then(page=>{
    if(cancelled)return
    const items=page?.items??[]
    const best=[...items].reverse().find(isErrorEvent)??items.at(-1)??null
    setResolved(best)
   })
   .catch(()=>{if(!cancelled)setResolved(null)})
   .finally(()=>{if(!cancelled)setLoading(false)})
  return ()=>{cancelled=true;ctrl.abort()}
 },[event,taskId,sessionId,call,signal])

 useEffect(()=>{setActionNote('')},[event?.id,resolved?.id])

 const selectedEvent=event??resolved
 const diagText=selectedEvent?buildDiagnosticText(selectedEvent):''
 const {copied,onCopy}=useClipboardCopy(diagText)

 if(!selectedEvent){
  return <div className="cluskit-dock-info" role="status" data-testid="cluskit-trace-detail-empty">
   <p>{loading?'正在检索该任务的步骤与报错记录…':taskId?'该任务暂无对应的步骤异常记录，可在「轨迹」中筛选查看。':'请在「轨迹」列表中选择一条执行记录以查看详情。'}</p>
  </div>
 }

 const active:AssistantActivityEvent=selectedEvent
 const failed=isErrorEvent(active)
 const raw=active as unknown as Record<string,unknown>
 const rows=detailRows(active)
 const summary=String(raw.summary??raw.title??'轨迹事件')
 const human=findDetail(rows,['人话结论','失败原因','原因','结论'])??summary
 const nextStep=findDetail(rows,['建议下一步','下一步','建议'])
 const errorCode=findDetail(rows,['错误码','错误编号','error code'])??rawText(raw,['errorCode','error_code','code'])
 const exitCode=findDetail(rows,['退出码','exit code','exit'])??rawText(raw,['exitCode','exit_code','remoteExitCode'])
 const exitLabel=exitCode?(/^exit\b/iu.test(exitCode)?exitCode:'exit '+exitCode):null
 const codeLabel=[errorCode,exitLabel].filter(Boolean).join(' ')||'未记录'
 const tool=findDetail(rows,['失败环节','工具','环节','stage','tool'])??rawText(raw,['toolName','tool','stage','module'])
 const nodeText=findDetail(rows,['涉及实体节点','实体节点','节点','target','object'])??rawText(raw,['node','nodeRef','objectRef','targetRef','target'])
 const lockText=findDetail(rows,['物理锁','隔离锁','锁状态','锁'])??rawText(raw,['lock','physicalLock','physical_lock','holdState','holdStatus'])
 const inputText=findDetail(rows,['脱敏入参','入参摘要','入参','参数摘要','input'])??rawText(raw,['sanitizedInput','input','args','params'])
 const stderrText=findDetail(rows,['stderr','原始报错','错误原文','报错原文','远端错误','rawError','errorBody'])
  ??rawText(raw,['stderr','rawError','errorBody','error','detail'])
 const nodes=extractNodes(rows,nodeText,[human,summary,...rows.map(row=>row.value)])
 const primaryNode=nodes[0]

 function openNode(node:string){
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{
   detail:{sessionId,kind:'cluskit-resource-ledger',objectRef:node},
   cancelable:true,
  }))
 }
 function retryStep(){
  window.dispatchEvent(new CustomEvent('cluskit-ui:retry-step',{
   detail:{sessionId,eventId:active.id,...(active.taskId?{taskId:active.taskId}:{}),...(primaryNode?{node:primaryNode}:{})},
   cancelable:true,
  }))
  setActionNote('已登记重试此步骤的请求；历史失败记录保持只读，不会被新状态覆盖。')
 }
 function openSol(){
  window.dispatchEvent(new CustomEvent('cluskit-ui:open-terminal',{
   detail:{sessionId,node:primaryNode??null,mode:'SOL',label:'右侧终端开 SOL'},
   cancelable:true,
  }))
  setActionNote(primaryNode?'已请求在右侧终端打开 '+primaryNode+' 的 SOL 会话；终端未就绪时请检查 MCP 连接。'
   :'已请求在右侧终端打开 SOL 会话；当前记录未包含节点名，请先核对带外地址。')
 }
 function checkConnection(){
  window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'mcp'},cancelable:true}))
 }

 return <div className="cluskit-trace-detail" data-testid="cluskit-trace-detail" data-session-id={sessionId}>
  {failed&&<section className="cluskit-dock-box cluskit-trace-error-card" role="alert" data-testid="cluskit-trace-error-card"
   style={{borderColor:'var(--dsh-color-danger, #dc2626)',background:'color-mix(in srgb, var(--dsh-color-danger, #dc2626) 6%, transparent)'}}>
   <header>
    <h3>异常与报错详情</h3>
    <Tag tone="danger">未能处理</Tag>
   </header>
   <p className="cluskit-dock-summary"><strong>人话结论：</strong>{human}</p>
   {nextStep&&<p className="cluskit-dock-summary"><strong>建议下一步：</strong>{nextStep}</p>}
   <dl className="cluskit-dock-fields cluskit-trace-diagnosis">
    <div><dt>错误码 / 退出码</dt><dd>{codeLabel}</dd></div>
    <div><dt>失败环节 / 工具</dt><dd>{tool||activityLabel(active)}</dd></div>
    <div><dt>涉及实体节点</dt><dd>{nodes.length
     ?<span className="cluskit-trace-node-chips">{nodes.map(node=><Button key={node} size="sm" variant="outline"
       className="cluskit-trace-node-chip" title={'打开 '+node+' 的资源台账'}
       onClick={()=>openNode(node)}>@{node}</Button>)}</span>
     :'未记录'}</dd></div>
   </dl>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" onClick={onCopy} data-testid="cluskit-trace-copy-diag">
     {copied?'已复制排障信息':'复制排障信息'}
    </Button>
    {active.taskId&&<Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-worker-projection',active.taskId!)}>
     打开 Worker 实时投影
    </Button>}
   </div>
  </section>}

  <section className="cluskit-dock-box cluskit-trace-evidence">
   <header><h3>脱敏入参摘要与完整报错原文（stderr / MCP 错误体）</h3></header>
   <div className="cluskit-trace-evidence-block">
    <h4>脱敏入参摘要</h4>
    <CodeBlock className="cluskit-trace-input" code={(inputText||'// 未记录可展示的脱敏入参')+'\n'}
     lang="json" diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
   </div>
   <div className="cluskit-trace-evidence-block">
    <h4>stderr / 远端错误原文</h4>
    <pre className="cluskit-trace-stderr" aria-label="stderr 错误输出">{stderrText||'（未记录 stderr 输出）'}</pre>
   </div>
  </section>

  {(active.taskId||!['router','user','assistant'].includes(active.module))&&<section className="cluskit-dock-box cluskit-trace-lock">
   <header><h3>物理锁状态与恢复</h3></header>
   <dl className="cluskit-dock-fields">
    <div><dt>物理锁状态</dt><dd>{lockText||'保持隔离锁，未自动解锁；请先核对在途作业与节点状态。'}</dd></div>
   </dl>
   <div className="cluskit-dock-actions cluskit-trace-recovery-actions">
    <Button size="sm" variant="primary" onClick={retryStep}>重试此步骤</Button>
    <Button size="sm" variant="outline" onClick={openSol}>右侧终端开 SOL ›</Button>
    <Button size="sm" variant="outline" onClick={checkConnection}>检查连接设置 ›</Button>
   </div>
   {actionNote&&<p className="cluskit-trace-action-note" role="status">{actionNote}</p>}
  </section>}

  <section className="cluskit-dock-box">
   <header>
    <h3>步骤详情（单步取证与报错诊断）</h3>
    <div className="cluskit-dock-actions">
     <Button size="sm" variant="ghost" onClick={onCopy}>{copied?'已复制':'复制 JSON'}</Button>
    </div>
   </header>
   <EventSummary item={active}/>
  </section>

  {active.taskId&&<section className="cluskit-dock-box">
   <header><h3>上下游关联跳转</h3></header>
   <div className="cluskit-dock-actions">
    <Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-matter-detail',active.taskId!)}>打开所属「任务详情」Tab ›</Button>
    <Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-worker-projection',active.taskId!)}>打开 Worker 实时投影 ›</Button>
    {onLocateTrajectory&&<Button size="sm" variant="ghost" onClick={()=>onLocateTrajectory(active.taskId!,active.id)}>在轨迹中定位</Button>}
   </div>
  </section>}
 </div>
}

function activityLabel(event:AssistantActivityEvent):string{
 return (event.module||'step')+' / '+(event.source||'unknown')
}
