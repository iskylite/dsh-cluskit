import {useEffect,useState} from 'react'
import {Button,CodeBlock,Tag,useClipboardCopy} from '@deepseek-ai/dsh-client-ui-primitives'
import type {AssistantActivityEvent,AssistantActivityPage} from '../src/trajectory-contract.ts'
import {EventSummary} from './assistant-trajectory.tsx'
import type {DockCall,DockKind} from './dock-pages.tsx'
import type {DockOverview} from '../src/dock-contract.ts'
import './trace-detail-tab.css'

export interface TraceDetailTabProps {
 event:AssistantActivityEvent|null
 sessionId:string
 taskId?:string|undefined
 callId?:string|undefined
 call?:DockCall|undefined
 signal?:AbortSignal|undefined
 onOpenTab:(kind:DockKind,taskId?:string)=>void
 onLocateTrajectory?:(taskId:string,eventId?:string)=>void
}

function isErrorEvent(event:AssistantActivityEvent):boolean {
 const raw=event as unknown as Record<string,unknown>
 const status=String(raw.status??raw.outcome??raw.level??'').toLowerCase()
 if(status==='failed'||status==='error'||status==='blocked'||status==='rejected'||status==='unknown')return true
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

type StepErrorAnalysis={
 diagnosticId:string
 exitReason:string
 summary:string
 likelyCause:string
 evidenceItems:string[]
 suggestedAction:string
 generatedBy:'host_native'|'error_analyst'|'watchdog'
 modelRef:string|null
 createdAt:number
}

/** 独立右侧栏「步骤详情」Tab（cluskit-trace-detail）：不覆盖事项详情，支持从任务失败节点自动解析报错步骤，置顶红框错误诊断卡并支持一键复制与 AI 分析。 */
export function DockTraceDetailPage({event,sessionId,taskId,callId,call,signal,onOpenTab,onLocateTrajectory}:TraceDetailTabProps){
 const [resolved,setResolved]=useState<AssistantActivityEvent|null>(null)
 const [loading,setLoading]=useState(false)
 const [actionNote,setActionNote]=useState('')
 const [retrying,setRetrying]=useState(false)
 const [aiDiag,setAiDiag]=useState<StepErrorAnalysis|null>(null)
 const [analyzing,setAnalyzing]=useState(false)
 const [analyzeError,setAnalyzeError]=useState('')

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
    const matchesCall=(item:AssistantActivityEvent)=>{
     if(!callId)return false
     const itemRaw=item as unknown as Record<string,unknown>
     if(itemRaw.callId===callId||itemRaw.call_id===callId)return true
     return (item.details??[]).some(d=>d&&typeof d.value==='string'&&d.value.includes(callId))
    }
    const best=(callId?items.find(matchesCall):undefined)??[...items].reverse().find(isErrorEvent)??items.at(-1)??null
    setResolved(best)
   })
   .catch(()=>{if(!cancelled)setResolved(null)})
   .finally(()=>{if(!cancelled)setLoading(false)})
  return ()=>{cancelled=true;ctrl.abort()}
 },[event,taskId,callId,sessionId,call,signal])

 useEffect(()=>{setActionNote('');setAiDiag(null);setAnalyzing(false);setAnalyzeError('');setArchiveBody(null);setArchiveBusy(false)},[event?.id,resolved?.id])

 const [archiveBody,setArchiveBody]=useState<string|null>(null)
 const [archiveUrl,setArchiveUrl]=useState<string|null>(null)
 const [archiveBusy,setArchiveBusy]=useState(false)
 useEffect(()=>{
  if(!archiveBody){setArchiveUrl(null);return}
  const blob=new Blob([archiveBody],{type:'application/json'})
  const url=URL.createObjectURL(blob)
  setArchiveUrl(url)
  return ()=>{URL.revokeObjectURL(url)}
 },[archiveBody])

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
 const human=findDetail(rows,['人话结论','失败原因','可能根因','判定结论','原因','结论'])??summary
 const nextStep=findDetail(rows,['建议下一步','建议操作','下一步','建议'])
 const errorCode=findDetail(rows,['错误码','错误编号','退出码 / 原因','error code'])??rawText(raw,['errorCode','error_code','code'])
 const exitCode=findDetail(rows,['退出码','exit code','exit'])??rawText(raw,['exitCode','exit_code','remoteExitCode'])
 const exitLabel=exitCode?(/^exit\b/iu.test(exitCode)?exitCode:'exit '+exitCode):null
 const codeLabel=[errorCode,exitLabel].filter(Boolean).join(' ')||'未记录'
 const tool=findDetail(rows,['失败环节','工具名称','工具','环节','stage','tool'])??rawText(raw,['toolName','tool','stage','module'])
 const nodeText=findDetail(rows,['涉及实体节点','实体节点','节点','target','object'])??rawText(raw,['node','nodeRef','objectRef','targetRef','target'])
 const lockText=findDetail(rows,['物理锁','隔离锁','锁状态','锁'])??rawText(raw,['lock','physicalLock','physical_lock','holdState','holdStatus'])
 const inputText=findDetail(rows,['脱敏入参','入参摘要','入参','参数摘要','input'])??rawText(raw,['sanitizedInput','input','args','params'])
 const stderrText=findDetail(rows,['stderr','错误详情','原始报错','脱敏原始报错','错误原文','报错原文','远端错误','表面证据','rawError','errorBody'])
  ??rawText(raw,['stderr','rawError','errorBody','error','detail'])
 const nodes=extractNodes(rows,nodeText,[human,summary,...rows.map(row=>row.value)])
 const primaryNode=nodes[0]
 const isToolOrMcp=active.module==='tool'||active.module==='mcp'||Boolean(raw.toolName)
 const callIdVal=findDetail(rows,['callId','call_id','调用编号'])??rawText(raw,['callId','call_id'])??callId
 const archivedFlag=Boolean(raw.truncated)||raw.status==='partial'||rows.some(r=>/已归档|truncated/i.test(r.label+r.value))
 const hasRealLock=Boolean(lockText)
 const showEvidence=failed||isToolOrMcp||Boolean(inputText)||Boolean(stderrText)
 async function loadArchive(){
  if(archiveBusy||!callIdVal||!call)return
  setArchiveBusy(true)
  try{
   const res=await call<{content?:string}>('cluskit.mcp/readReceipt',{callId:callIdVal,offset:0,limit:262144},signal)
   setArchiveBody(typeof res?.content==='string'?res.content:'（归档内容为空）')
  }catch{
   setArchiveBody('无法读取完整归档，请确认归档文件未被 GC 清理。')
  }finally{setArchiveBusy(false)}
 }

 function openNode(node:string){
  window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{
   detail:{sessionId,kind:'cluskit-resource-ledger',objectRef:node},
   cancelable:true,
  }))
 }
 async function retryStep(){
  if(retrying)return
  if(active.taskId&&call){
   setRetrying(true)
   try{
    const ov=await call<DockOverview>('cluskit.ui/dockOverview',{sessionId,taskId:active.taskId},signal)
    let expectedControlRevision=ov.task.controlRevision
    if(ov.task.status==='interrupted'){
     const resumed=await call<{controlRevision?:number}>('cluskit.ui/control',{
      sessionId,
      taskId:active.taskId,
      intent:'run',
      expectedControlRevision:ov.task.controlRevision,
      reason:'重试异常步骤',
     },signal)
     expectedControlRevision=resumed?.controlRevision??(ov.task.controlRevision+1)
    }
    await call('cluskit.ui/submitFollowup',{
     sessionId,
     taskId:active.taskId,
     requestKey:`trace-retry:${active.taskId}:${active.id}:${Date.now()}`,
     expectedRevision:ov.task.revision,
     expectedControlRevision,
     content:`请基于原参数重试步骤（${tool||activityLabel(active)}）：${human}`,
     materialIds:[],
    },signal)
    setActionNote('已唤醒原任务并入队重试；历史失败记录保持只读。')
    return
   }catch{/* fall back cleanly to composer draft */}finally{setRetrying(false)}
  }
  const text=active.taskId?`请重试任务 ${active.taskId} 的异常步骤（${tool||activityLabel(active)}）：${human}`:`请重新核查步骤（${tool||activityLabel(active)}）：${human}`
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
  setActionNote('已在主对话填入重试指令，发送即可重新执行。')
 }
 function continueInChat(){
  const text=`继续排查报错 [${codeLabel}]（${tool||activityLabel(active)}）：${human}${primaryNode?` · 相关节点 @${primaryNode}`:''}`
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
  setActionNote('已携带当前步骤报错锚点切回主对话。')
 }
 function openSol(){
  const text=primaryNode?`请开启 @${primaryNode} 的带外 SOL 控制台或只读检查其带外连通性（${codeLabel}）`:`请核对当前异常步骤的带外地址并检查 MCP 连接（${codeLabel}）`
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text}}))
  window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:sessionId}))
  setActionNote(primaryNode?'已在主对话填入 @'+primaryNode+' 的 SOL 排查指令；也可点击「检查连接设置」核对带外凭据。'
   :'当前记录未包含节点名；已在主对话填入检查指令，请先核对带外地址。')
 }
 async function analyzeStep(){
  if(analyzing||!call)return
  setAnalyzing(true);setAnalyzeError('')
  try{
   const result=await call<StepErrorAnalysis>('cluskit.ui/analyzeActivityStep',{sessionId,eventId:active.id},signal)
   setAiDiag(result)
  }catch{
   setAnalyzeError('暂时无法完成 AI 分析，请检查「设置 → 模型策略」中的报错分析模型后重试。')
  }finally{
   setAnalyzing(false)
  }
 }
 function checkConnection(){
  window.dispatchEvent(new CustomEvent('cluskit-ui:settings',{detail:{section:'mcp'},cancelable:true}))
 }

 return <div className="cluskit-trace-detail" data-testid="cluskit-trace-detail" data-session-id={sessionId}>
  <header className="cluskit-dock-heading" style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,minWidth:0,marginBottom:8}}>
   <div style={{minWidth:0,flex:'1 1 auto'}}>
    <h2 title={summary} style={{margin:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{tool?`${tool} · ${summary}`:summary}</h2>
    <small>{activityLabel(active)}{callIdVal?` · ${callIdVal.slice(0,24)}`:''}</small>
   </div>
   <Tag tone={failed?'danger':active.status==='waiting'||active.status==='unknown'?'warning':active.status==='running'?'info':active.status==='cancelled'?'neutral':'success'}>
    {failed?'未能处理':active.status==='waiting'?'等待处理':active.status==='running'?'运行中':active.status==='cancelled'?'已取消':active.status==='unknown'?'结果未知':'执行正常'}
   </Tag>
  </header>
  {failed&&<section className="cluskit-dock-box cluskit-trace-error-card" role="alert" data-testid="cluskit-trace-error-card"
   style={{borderColor:'var(--dsw-alias-state-error-primary, #dc2626)',background:'color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 6%, transparent)'}}>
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
    {call&&<Button size="sm" variant="outline" disabled={analyzing} onClick={()=>void analyzeStep()} data-testid="cluskit-trace-ai-analyze">
     {analyzing?'AI 分析中…':aiDiag?'重新 AI 分析':'AI 分析原因'}
    </Button>}
    {active.taskId&&<Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-worker-projection',active.taskId!)}>
     打开 Worker 实时投影
    </Button>}
   </div>
   {analyzeError&&<p className="cluskit-trace-action-note" role="status">{analyzeError}</p>}
   {aiDiag&&<div className="cluskit-trace-ai-card" role="region" aria-label="AI 报错分析结果" data-testid="cluskit-trace-ai-result">
    <div className="cluskit-trace-ai-head">
     <strong>{aiDiag.generatedBy==='error_analyst'?'AI 根因分析':'宿主事实摘要'}</strong>
     <Tag tone={aiDiag.generatedBy==='error_analyst'?'info':'neutral'}>
      {aiDiag.generatedBy==='error_analyst'?'error_analyst':'host_native'}
     </Tag>
    </div>
    <p className="cluskit-dock-summary"><strong>摘要：</strong>{aiDiag.summary}</p>
    <p className="cluskit-dock-summary"><strong>可能根因：</strong>{aiDiag.likelyCause}</p>
    {aiDiag.evidenceItems.length>0&&<ul className="cluskit-dock-diagnostic-list">
     {aiDiag.evidenceItems.map((ev,idx)=><li key={idx}>{ev}</li>)}
    </ul>}
    <p className="cluskit-dock-summary"><strong>建议下一步：</strong>{aiDiag.suggestedAction}</p>
   </div>}
  </section>}

  {showEvidence&&<section className="cluskit-dock-box cluskit-trace-evidence">
   <header>
    <h3>{failed?'脱敏入参摘要与完整报错原文（stderr / MCP 错误体）':'调用参数与归档回执'}</h3>
    {archivedFlag&&<Tag tone="info">已成功归档</Tag>}
   </header>
   <div className="cluskit-trace-evidence-block">
    <h4>脱敏入参摘要</h4>
    <CodeBlock className="cluskit-trace-input" code={(inputText||'// 未记录可展示的脱敏入参')+'\n'}
     lang="json" diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
   </div>
   {(failed||Boolean(stderrText))&&<div className="cluskit-trace-evidence-block">
    <h4>stderr / 远端错误原文</h4>
    <pre className="cluskit-trace-stderr" aria-label="stderr 错误输出">{stderrText||'（未记录 stderr 输出）'}</pre>
   </div>}
   {archivedFlag&&callIdVal&&<div className="cluskit-dock-actions" style={{marginTop:8}}>
    <Button size="sm" variant="outline" disabled={archiveBusy} onClick={()=>void loadArchive()}>{archiveBusy?'读取归档中…':'查看完整归档'}</Button>
    {archiveUrl&&<a className="cluskit-trace-archive-link" href={archiveUrl} download={`${callIdVal??active.id}.json`}>下载 JSON</a>}
   </div>}
   {archiveBody&&<div className="cluskit-trace-evidence-block">
    <CodeBlock className="cluskit-trace-input" code={archiveBody+'\n'} lang="json" diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
   </div>}
  </section>}

  {hasRealLock&&<section className="cluskit-dock-box cluskit-trace-lock">
   <header><h3>物理锁状态与恢复</h3></header>
   <dl className="cluskit-dock-fields">
    <div><dt>物理锁状态</dt><dd>{lockText}</dd></div>
   </dl>
   <div className="cluskit-dock-actions cluskit-trace-recovery-actions">
    <Button size="sm" variant="primary" disabled={retrying} onClick={()=>void retryStep()}>{retrying?'正在入队…':'重试任务'}</Button>
    <Button size="sm" variant="outline" onClick={continueInChat}>在对话中继续排查</Button>
    <Button size="sm" variant="outline" onClick={openSol}>终端排查 SOL ›</Button>
    <Button size="sm" variant="outline" onClick={checkConnection}>检查连接设置 ›</Button>
   </div>
   {actionNote&&<p className="cluskit-trace-action-note" role="status">{actionNote}</p>}
  </section>}

  <EventSummary hideHeader item={showEvidence?{...active,details:Array.isArray((active as {details?:unknown}).details)?((active as {details:Array<{label:string;value:string}>}).details).filter(d=>!/^(脱敏入参|脱敏入参摘要|入参摘要|stderr)$/iu.test(String(d.label??'').trim())):(active as {details?:unknown}).details} as AssistantActivityEvent:active}/>

  {(active.taskId||active.module==='file'||active.module==='parse'||active.module==='stage')&&<section className="cluskit-dock-box">
   <header><h3>上下游关联跳转</h3></header>
   <div className="cluskit-dock-actions">
    {active.taskId&&<Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-matter-detail',active.taskId!)}>打开任务详情 ›</Button>}
    {active.taskId&&<Button size="sm" variant="outline" onClick={()=>onOpenTab('cluskit-worker-projection',active.taskId!)}>打开 Worker 实时投影 ›</Button>}
    {(active.module==='file'||active.module==='parse'||active.module==='stage')&&<Button size="sm" variant="outline" onClick={()=>window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{sessionId,kind:'cluskit-files'},cancelable:true}))}>定位到文件管理 ›</Button>}
    {active.taskId&&onLocateTrajectory&&<Button size="sm" variant="outline" onClick={()=>onLocateTrajectory(active.taskId!,active.id)}>在轨迹中定位</Button>}
   </div>
  </section>}
 </div>
}

function activityLabel(event:AssistantActivityEvent):string{
 return (event.module||'step')+' / '+(event.source||'unknown')
}
