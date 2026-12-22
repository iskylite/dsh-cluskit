import {useCallback,useEffect,useState} from 'react'
import {Button,Checkbox,Input,Modal,Switch,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import {TriggerScheduleEditor} from './trigger-schedule-editor.tsx'
import {formatTriggerPreview,type TriggerSpec} from '../../plugin-ops-store/src/cron-utils.ts'
import type {ConnectionRow} from './settings-mcp-model.ts'

export interface DualModeScheduleRow{
 scheduleId:string
 name:string
 executionMode:'ai'|'deterministic'
 templateKind:'nhc'|'discovery'|'daily_report'|'custom'
 prompt:string|null
 mcpConnectionIds:string[]
 toolConnectionId:string|null
 toolName:string|null
 toolArgs:Record<string,unknown>
 frozenToolDigest:string|null
 triggerSpec:TriggerSpec
 permissionMode:'readonly'|'auto_execute'
 allowedWriteTools:string[]
 authStrategy:'ledger_or_keyless'|'specific_cred'|'runtime_prompt'
 credId:string|null
 authFailureThreshold:number
 maxConcurrency:number
 resultMapping:{strategy:'native'|'raw'}|{strategy:'jsonpath';path:string;condition?:string}
 enabled:boolean
 pausedReason:string|null
 pausedDetail:string|null
 lastRunAt:number|null
 lastRunStatus:string|null
 lastDryRunOk:boolean
}

export interface DualModeSchedulePanelProps{
 call:<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
 connections:ConnectionRow[]
 disabled?:boolean
}

const TEMPLATE_PRESETS:Record<DualModeScheduleRow['templateKind'],{label:string;name:string;prompt:string}>={
 nhc:{label:'NHC 巡检',name:'每日 NHC 节点健康巡检',prompt:'读取当前已选 MCP 的 NHC 巡检工具 Schema，对在役计算节点执行只读健康检查并汇总异常节点。'},
 discovery:{label:'资产发现',name:'每周新机柜资产发现',prompt:'扫描新上架网段，识别新增服务器与带外 BMC 信息并生成待确认纳管批次。'},
 daily_report:{label:'每日健康日报',name:'Cluster 每日健康日报',prompt:'汇总过去 24 小时集群健康状态、告警与未结故障，输出简明中文日报。'},
 custom:{label:'自定义',name:'',prompt:''},
}

const DEFAULT_TRIGGER:TriggerSpec={kind:'calendar',frequency:'daily',time:'09:00',timezone:'Asia/Shanghai',misfire:'skip'}

function modeBadge(r:DualModeScheduleRow){
 if(r.executionMode==='deterministic')return <Tag tone="neutral">无 AI 直调</Tag>
 return r.permissionMode==='auto_execute'
  ?<Tag tone="warning">AI · 自动执行</Tag>
  :<Tag tone="info">AI · 仅只读</Tag>
}

function authBadge(r:DualModeScheduleRow){
 if(r.pausedReason==='schema_drift')return <Tag tone="danger">Schema 漂移暂停</Tag>
 if(r.pausedReason==='auth_failed')return <Tag tone="danger">认证熔断暂停</Tag>
 if(r.authStrategy==='runtime_prompt')return <Tag tone="warning">运行时补录 · 待填</Tag>
 if(r.authStrategy==='specific_cred')return <Tag tone="success">指定凭据 · 正常</Tag>
 return <Tag tone="success">台账继承 · 正常</Tag>
}

interface SchemaProp{type?:string;description?:string;default?:unknown;format?:string;enum?:unknown[];items?:{type?:string}}
function schemaPropsOf(schema:unknown):{props:Record<string,SchemaProp>;required:Set<string>}|null{
 if(!schema||typeof schema!=='object'||Array.isArray(schema))return null
 const root=schema as {properties?:unknown;required?:unknown}
 if(!root.properties||typeof root.properties!=='object'||Array.isArray(root.properties))return null
 const props=root.properties as Record<string,SchemaProp>
 if(Object.keys(props).length===0)return null
 const required=new Set(Array.isArray(root.required)?root.required.map(String):[])
 return {props,required}
}

function smartFillArgsFromSchema(schema:unknown):Record<string,unknown>{
 const parsed=schemaPropsOf(schema)
 if(!parsed)return {targets:'{{targets}}'}
 const out:Record<string,unknown>={}
 for(const [key,prop] of Object.entries(parsed.props)){
  if(prop.format==='password'||/pass(?:word|wd)?|secret/i.test(key)){
   out[key]='{{$secret:ledger.inband}}'
  }else if(/^(?:target|targets|node|nodes|host|hosts|node_list)$/i.test(key)){
   out[key]=prop.type==='array'?['{{targets}}']:'{{targets}}'
  }else if(/cidr|ip_?range/i.test(key)){
   out[key]=prop.type==='array'?['10.0.0.0/24']:'10.0.0.0/24'
  }else if(prop.default!==undefined){
   out[key]=prop.default
  }else if(parsed.required.has(key)){
   out[key]=prop.type==='array'?[]:prop.type==='number'||prop.type==='integer'?0:prop.type==='boolean'?false:''
  }
 }
 return Object.keys(out).length?out:{targets:'{{targets}}'}
}

/**
 * SVG 31: Dual-Mode Scheduled Tasks Panel inside Settings Tab 1 ("MCP 与能力开放").
 * Mode A (AI-driven default) + Mode B (Zero-Token dynamic inputSchema deterministic invocation)
 * with unified TriggerScheduleEditor, all 10 SVG 31 dropdowns, and A <-> B solidify/fallback loop.
 */
export function DualModeSchedulePanel({call,connections,disabled}:DualModeSchedulePanelProps){
 const [rows,setRows]=useState<DualModeScheduleRow[]>([])
 const [open,setOpen]=useState(false)
 const [editingId,setEditingId]=useState<string|undefined>()
 const [mode,setMode]=useState<'ai'|'deterministic'>('ai')
 const [templateKind,setTemplateKind]=useState<DualModeScheduleRow['templateKind']>('nhc')
 const [name,setName]=useState('')
 const [prompt,setPrompt]=useState('')
 const [selectedMcps,setSelectedMcps]=useState<string[]>([])
 const [permissionMode,setPermissionMode]=useState<'readonly'|'auto_execute'>('readonly')
 const [allowedWriteToolsText,setAllowedWriteToolsText]=useState('')
 const [riskAck,setRiskAck]=useState(false)
 const [authStrategy,setAuthStrategy]=useState<DualModeScheduleRow['authStrategy']>('ledger_or_keyless')
 const [triggerSpec,setTriggerSpec]=useState<TriggerSpec>(DEFAULT_TRIGGER)
 const [toolConnId,setToolConnId]=useState('')
 const [toolName,setToolName]=useState('')
 const [toolArgsJson,setToolArgsJson]=useState('{}')
 const [showRawJson,setShowRawJson]=useState(false)
 const [resultStrategy,setResultStrategy]=useState<'native'|'jsonpath'|'raw'>('jsonpath')
 const [jsonPathExpr,setJsonPathExpr]=useState('$.status')
 const [authThreshold,setAuthThreshold]=useState(1)
 const [maxConcurrency,setMaxConcurrency]=useState(16)
 const [enableAfterDryRun,setEnableAfterDryRun]=useState(true)
 const [notice,setNotice]=useState<string|null>(null)
 const [busy,setBusy]=useState(false)

 const load=useCallback(async()=>{
  try{
   const res=await call<{items:DualModeScheduleRow[]}>('cluskit.ui/listDualModeSchedules',{})
   setRows(res?.items??[])
  }catch{/* keep empty when unavailable */}
 },[call])

 useEffect(()=>{void load()},[load])

 const healthyMcps=connections.filter(c=>c.enabled&&c.handshakeState==='healthy')
 const selectedConn=connections.find(c=>c.connectionId===toolConnId)
 const availableTools=(selectedConn?.tools??[]).filter(t=>t.readOnlyHint===true||permissionMode==='auto_execute')
 const selectedToolMeta=selectedConn?.tools.find(t=>t.toolName===toolName)

 const openCreate=()=>{
  setEditingId(undefined);setMode('ai');setTemplateKind('nhc')
  setName(TEMPLATE_PRESETS.nhc.name);setPrompt(TEMPLATE_PRESETS.nhc.prompt)
  setSelectedMcps(healthyMcps.map(c=>c.connectionId))
  setPermissionMode('readonly');setAllowedWriteToolsText('');setRiskAck(false)
  setAuthStrategy('ledger_or_keyless');setTriggerSpec(DEFAULT_TRIGGER)
  setToolConnId(healthyMcps[0]?.connectionId??'');setToolName('');setToolArgsJson('{}')
  setResultStrategy('jsonpath');setJsonPathExpr('$.status');setAuthThreshold(1);setMaxConcurrency(16)
  setEnableAfterDryRun(true);setNotice(null);setOpen(true)
 }

 const openEdit=(r:DualModeScheduleRow)=>{
  setEditingId(r.scheduleId);setMode(r.executionMode);setTemplateKind(r.templateKind)
  setName(r.name);setPrompt(r.prompt??'');setSelectedMcps(r.mcpConnectionIds)
  setPermissionMode(r.permissionMode);setAllowedWriteToolsText(r.allowedWriteTools.join(','))
  setRiskAck(r.permissionMode==='auto_execute');setAuthStrategy(r.authStrategy)
  setTriggerSpec(r.triggerSpec);setToolConnId(r.toolConnectionId??healthyMcps[0]?.connectionId??'')
  setToolName(r.toolName??'');setToolArgsJson(JSON.stringify(r.toolArgs,null,2))
  setResultStrategy(r.resultMapping.strategy)
  if(r.resultMapping.strategy==='jsonpath')setJsonPathExpr(r.resultMapping.path)
  setAuthThreshold(r.authFailureThreshold);setMaxConcurrency(r.maxConcurrency)
  setNotice(null);setOpen(true)
 }

 const save=async()=>{
  if(!name.trim()){setNotice('请填写任务名称。');return}
  if(permissionMode==='auto_execute'&&!riskAck){setNotice('启用「自动执行（免确认）」前请勾选高风险确认。');return}
  let parsedArgs:Record<string,unknown>={}
  if(mode==='deterministic'){
   try{parsedArgs=JSON.parse(toolArgsJson||'{}') as Record<string,unknown>}catch{setNotice('参数 JSON 格式有误。');return}
  }
  setBusy(true);setNotice(null)
  try{
   await call('cluskit.ui/saveDualModeSchedule',{
    ...(editingId?{scheduleId:editingId}:{}),
    name:name.trim(),
    executionMode:mode,
    templateKind,
    prompt:mode==='ai'?prompt:undefined,
    mcpConnectionIds:mode==='ai'?selectedMcps:[],
    toolConnectionId:mode==='deterministic'?toolConnId:undefined,
    toolName:mode==='deterministic'?toolName:undefined,
    toolArgs:mode==='deterministic'?parsedArgs:{},
    frozenToolDigest:mode==='deterministic'?selectedToolMeta?.digest:undefined,
    triggerSpec,
    permissionMode,
    allowedWriteTools:permissionMode==='auto_execute'?allowedWriteToolsText.split(/[,\s]+/).map(s=>s.trim()).filter(Boolean):[],
    authStrategy,
    authFailureThreshold:authThreshold,
    maxConcurrency,
    resultMapping:resultStrategy==='jsonpath'?{strategy:'jsonpath',path:jsonPathExpr}:{strategy:resultStrategy},
    enabled:enableAfterDryRun,
   })
   setOpen(false);await load()
   setNotice('双模定时任务已保存。')
  }catch(e){
   setNotice(e instanceof Error?e.message:'保存定时任务失败。')
  }finally{setBusy(false)}
 }

 const dryRun=async(scheduleId:string)=>{
  setBusy(true);setNotice(null)
  try{
   await call('cluskit.ui/dryRunDualModeSchedule',{scheduleId})
   await load();setNotice('试跑预检已通过（可固化为无 AI 计划）。')
  }catch{setNotice('试跑失败，请检查 MCP 连通性与凭据。')}
  finally{setBusy(false)}
 }

 const toggle=async(scheduleId:string,enabled:boolean)=>{
  try{await call('cluskit.ui/setDualModeScheduleEnabled',{scheduleId,enabled});await load()}catch{}
 }

 const remove=async(scheduleId:string)=>{
  try{await call('cluskit.ui/deleteDualModeSchedule',{scheduleId});await load()}catch{}
 }

 const fallbackToAi=async(scheduleId:string)=>{
  try{await call('cluskit.ui/fallbackDualModeSchedule',{scheduleId});await load();setNotice('已回退至模式 A（AI 驱动），请试跑并重新适配参数。')}catch{}
 }

 const columns:readonly OpsTableColumn<DualModeScheduleRow>[]=[
  {key:'name',header:'任务名',render:r=><strong>{r.name}</strong>},
  {key:'mode',header:'执行模式',render:r=>modeBadge(r)},
  {key:'schedule',header:'周期 (Cron / 间隔)',render:r=><span style={{fontSize:12}}>{formatTriggerPreview(r.triggerSpec)}</span>},
  {key:'auth',header:'认证状态',render:r=>authBadge(r)},
  {key:'lastRun',header:'最近运行',render:r=>r.lastRunStatus??'尚未运行'},
  {key:'enabled',header:'状态',align:'center',fit:true,render:r=><Switch checked={r.enabled} disabled={Boolean(disabled)} label={`启用 ${r.name}`} onChange={v=>void toggle(r.scheduleId,v)}/>},
  {key:'actions',header:'操作',align:'center',fit:true,render:r=><div style={{display:'flex',gap:4,flexWrap:'wrap',justifyContent:'center'}}>
   {r.pausedReason==='schema_drift'
    ?<Button size="sm" variant="outline" onClick={()=>void fallbackToAi(r.scheduleId)}>AI 适配</Button>
    :<Button size="sm" variant="ghost" disabled={busy} onClick={()=>void dryRun(r.scheduleId)}>试跑</Button>}
   <Button size="sm" variant="ghost" onClick={()=>openEdit(r)}>编辑</Button>
   <Button size="sm" variant="ghost" onClick={()=>void remove(r.scheduleId)}>删除</Button>
  </div>},
 ]

 return <div data-testid="dual-mode-schedule-panel" style={{marginTop:14,display:'flex',flexDirection:'column',gap:8}}>
  <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
   <div>
    <h4 style={{margin:0,fontSize:13}}>双模统一定时任务（AI 主力 + 无 AI 确定性直调）</h4>
    <small style={{color:'var(--dsh-text-muted,#6b7280)'}}>支持任意已启用 MCP；维护窗 / host_rebooting / 压测锁静默避让（bmc_resetting 不阻塞带内采样）</small>
   </div>
   <Button size="sm" variant="primary" disabled={disabled} onClick={openCreate}>+ 新建双模计划</Button>
  </div>
  {notice&&<div role="status" style={{fontSize:12,color:'var(--dsh-text-muted,#4b5563)'}}>{notice}</div>}
  <OpsDataTable
   columns={columns}
   rows={rows}
   getRowKey={r=>r.scheduleId}
   pageSize={10}
   freezeFirstColumn="auto"
   emptyText="暂无双模定时任务，点击「+ 新建双模计划」创建 NHC 巡检 / 资产发现 / 日报。"
  />

  {open&&<Modal open title={editingId?'编辑双模定时任务':'新建定时任务'} closeLabel="关闭" onClose={()=>setOpen(false)}>
   <div style={{display:'flex',flexDirection:'column',gap:10,minWidth:480}}>
    <div style={{display:'flex',gap:8}}>
     <Button size="sm" variant={mode==='ai'?'primary':'outline'} onClick={()=>setMode('ai')}>模式 A · AI 驱动定时任务（推荐）</Button>
     <Button size="sm" variant={mode==='deterministic'?'primary':'outline'} onClick={()=>setMode('deterministic')}>模式 B · 无 AI 确定性直调</Button>
    </div>

    {mode==='ai'?<>
     <div style={{display:'flex',gap:6,flexWrap:'wrap',fontSize:12,alignItems:'center'}}>
      <span>快捷模板：</span>
      {(Object.keys(TEMPLATE_PRESETS) as DualModeScheduleRow['templateKind'][]).map(k=><Button key={k} size="sm" variant={templateKind===k?'primary':'outline'} onClick={()=>{
       setTemplateKind(k)
       if(k!=='custom'){setName(TEMPLATE_PRESETS[k].name);setPrompt(TEMPLATE_PRESETS[k].prompt)}
      }}>{TEMPLATE_PRESETS[k].label}</Button>)}
     </div>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>任务名称</span>
      <Input value={name} onChange={e=>setName(e.target.value)} placeholder="例如：每日 NHC 节点健康巡检"/>
     </label>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>任务指令（Prompt · 运行时实时读取已选 MCP Schema 动态拼参）</span>
      <textarea rows={3} value={prompt} onChange={e=>setPrompt(e.target.value)} style={{borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:8,fontSize:12}}/>
     </label>
     <div style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
       <span>可用 MCP 来源（可多选，不限 Cluskit2-MCP）</span>
       <Button size="sm" variant="ghost" onClick={()=>setSelectedMcps(healthyMcps.map(c=>c.connectionId))}>全选已启用</Button>
      </div>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
       {connections.map(c=>{
        const ok=c.enabled&&c.handshakeState==='healthy'
        return <Checkbox key={c.connectionId} disabled={!ok} label={`${c.name}${ok?'':'（失联）'}`} checked={selectedMcps.includes(c.connectionId)} onChange={on=>setSelectedMcps(prev=>on?[...new Set([...prev,c.connectionId])]:prev.filter(x=>x!==c.connectionId))}/>
       })}
      </div>
     </div>
     <div style={{display:'flex',gap:12,flexWrap:'wrap',fontSize:12}}>
      <label style={{display:'flex',gap:4,alignItems:'center'}}><input type="radio" checked={permissionMode==='readonly'} onChange={()=>setPermissionMode('readonly')}/>仅只读（默认 · 写操作弹审批卡）</label>
      <label style={{display:'flex',gap:4,alignItems:'center'}}><input type="radio" checked={permissionMode==='auto_execute'} onChange={()=>setPermissionMode('auto_execute')}/>自动执行（免确认 · 独立白名单）</label>
     </div>
     {permissionMode==='auto_execute'&&<div style={{display:'flex',flexDirection:'column',gap:6,padding:8,borderRadius:6,background:'rgba(245,158,11,0.08)',fontSize:12}}>
      <Input value={allowedWriteToolsText} onChange={e=>setAllowedWriteToolsText(e.target.value)} placeholder="允许写工具白名单（逗号分隔）"/>
      <Checkbox label="我确认该定时任务可在无人值守时免确认调用上述白名单写工具" checked={riskAck} onChange={setRiskAck}/>
     </div>}
     <div style={{display:'flex',gap:10,flexWrap:'wrap',fontSize:12}}>
      <span>目标节点认证方式：</span>
      <label><input type="radio" checked={authStrategy==='ledger_or_keyless'} onChange={()=>setAuthStrategy('ledger_or_keyless')}/>沿用台账 / 免密</label>
      <label><input type="radio" checked={authStrategy==='specific_cred'} onChange={()=>setAuthStrategy('specific_cred')}/>指定加密凭据</label>
      <label><input type="radio" checked={authStrategy==='runtime_prompt'} onChange={()=>setAuthStrategy('runtime_prompt')}/>运行时交互补录</label>
     </div>
    </>:<>
     <div style={{fontSize:11,padding:'6px 8px',borderRadius:6,background:'rgba(37,99,235,0.06)',color:'#1d4ed8'}}>
      适用场景：30s–5min 高频采样 · 零 Token 消耗 · 运行期严禁调用模型
     </div>
     <label style={{display:'flex',flexDirection:'column',gap:4,fontSize:12}}>
      <span>任务名称</span>
      <Input value={name} onChange={e=>setName(e.target.value)} placeholder="例如：GPU 温度高频采样"/>
     </label>
     <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,fontSize:12}}>
      <label style={{display:'flex',flexDirection:'column',gap:4}}>
       <span>1. MCP 来源</span>
       <select value={toolConnId} onChange={e=>{setToolConnId(e.target.value);setToolName('')}} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
        <option value="">请选择已启用 MCP…</option>
        {healthyMcps.map(c=><option key={c.connectionId} value={c.connectionId}>{c.name}（只读 {c.tools.filter(t=>t.readOnlyHint).length}）</option>)}
       </select>
      </label>
      <label style={{display:'flex',flexDirection:'column',gap:4}}>
       <span>2. 选择工具（tools/list）</span>
       <select value={toolName} onChange={e=>setToolName(e.target.value)} style={{height:32,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 8px'}}>
        <option value="">请选择工具…</option>
        {availableTools.map(t=><option key={t.toolName} value={t.toolName}>{t.toolName}{t.readOnlyHint?'':' [写]'}</option>)}
       </select>
      </label>
     </div>
     <div style={{display:'flex',flexDirection:'column',gap:6,fontSize:12}}>
      <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:6,flexWrap:'wrap'}}>
       <span>3. 参数表单（按工具 inputSchema 自动生成）</span>
       <div style={{display:'flex',gap:6}}>
        <Button size="sm" variant="ghost" onClick={()=>setShowRawJson(v=>!v)}>{showRawJson?'切回动态表单':'高级 JSON'}</Button>
        <Button size="sm" variant="outline" onClick={()=>setToolArgsJson(JSON.stringify(smartFillArgsFromSchema(selectedToolMeta?.inputSchema),null,2))}>AI 帮我填参数</Button>
       </div>
      </div>
      {(()=>{
       const parsedSchema=schemaPropsOf(selectedToolMeta?.inputSchema)
       if(!parsedSchema||showRawJson){
        return <textarea rows={3} value={toolArgsJson} onChange={e=>setToolArgsJson(e.target.value)} style={{borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:8,fontFamily:'monospace',fontSize:12}}/>
       }
       let currentObj:Record<string,unknown>={}
       try{currentObj=JSON.parse(toolArgsJson||'{}') as Record<string,unknown>}catch{currentObj={}}
       const updateField=(k:string,val:unknown)=>{
        const next={...currentObj,[k]:val}
        if(val===''||val===undefined)delete next[k]
        setToolArgsJson(JSON.stringify(next,null,2))
       }
       return <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,padding:8,borderRadius:6,border:'1px solid var(--dsh-border,#e5e7eb)',background:'rgba(248,250,252,0.8)'}}>
        {Object.entries(parsedSchema.props).map(([k,prop])=>{
         const isReq=parsedSchema.required.has(k)
         const isSecret=prop.format==='password'||/pass(?:word|wd)?|secret/i.test(k)
         const curVal=currentObj[k]
         return <label key={k} style={{display:'flex',flexDirection:'column',gap:3,fontSize:11.5}}>
          <span className="mono" style={{fontWeight:600}}>{k}{isReq?<span style={{color:'#dc2626'}}> *</span>:null} <small style={{fontWeight:400,color:'#64748b'}}>({isSecret?'secret':prop.type??'any'})</small></span>
          {prop.type==='boolean'
           ?<Checkbox label={prop.description||k} checked={Boolean(curVal)} onChange={v=>updateField(k,v)}/>
           :<div style={{display:'flex',gap:4}}>
            <Input
             value={Array.isArray(curVal)?curVal.join(','):curVal===undefined?'':String(curVal)}
             placeholder={isSecret?'{{$secret:ledger.inband}}':prop.default!==undefined?String(prop.default):prop.description??''}
             onChange={e=>{
              const raw=e.target.value
              if(prop.type==='number'||prop.type==='integer')updateField(k,raw===''?undefined:Number(raw))
              else if(prop.type==='array')updateField(k,raw.split(',').map(s=>s.trim()).filter(Boolean))
              else updateField(k,raw)
             }}
            />
            {isSecret&&<Button size="sm" variant="ghost" title="填入台账凭据占位符" onClick={()=>updateField(k,'{{$secret:ledger.inband}}')}>引用</Button>}
           </div>}
         </label>
        })}
       </div>
      })()}
      {selectedToolMeta&&<small style={{color:'var(--dsh-text-muted,#6b7280)'}}>已冻结 Schema 摘要：<code>sha256:{selectedToolMeta.digest.slice(0,16)}…</code>（支持 {'{{targets}}'} 与 {'{{$secret:cred_id}}'}）</small>}
     </div>
     <div style={{display:'grid',gridTemplateColumns:'1fr 1fr 1fr',gap:8,fontSize:12}}>
      <label style={{display:'flex',flexDirection:'column',gap:4}}>
       <span>4. 结果解析策略</span>
       <select value={resultStrategy} onChange={e=>setResultStrategy(e.target.value as typeof resultStrategy)} style={{height:30,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 6px'}}>
        <option value="native">Cluskit2 原生契约解析</option>
        <option value="jsonpath">JSONPath 状态提取</option>
        <option value="raw">仅留存原始回执</option>
       </select>
      </label>
      <label style={{display:'flex',flexDirection:'column',gap:4}}>
       <span>认证失败熔断</span>
       <select value={authThreshold} onChange={e=>setAuthThreshold(Number(e.target.value))} style={{height:30,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 6px'}}>
        <option value={1}>1 次失败即暂停（推荐）</option>
        <option value={2}>连续 2 次失败后暂停</option>
        <option value={3}>连续 3 次失败后暂停</option>
       </select>
      </label>
      <label style={{display:'flex',flexDirection:'column',gap:4}}>
       <span>并发上限</span>
       <select value={maxConcurrency} onChange={e=>setMaxConcurrency(Number(e.target.value))} style={{height:30,borderRadius:6,border:'1px solid var(--dsh-border,#d1d5db)',padding:'0 6px'}}>
        {[4,8,16,32,64].map(n=><option key={n} value={n}>{n} 节点{n===16?'（默认）':''}</option>)}
       </select>
      </label>
     </div>
     {resultStrategy==='jsonpath'&&<Input value={jsonPathExpr} onChange={e=>setJsonPathExpr(e.target.value)} placeholder="JSONPath，例如 $.status"/>}
    </>}

    <TriggerScheduleEditor executionMode={mode} value={triggerSpec} onChange={setTriggerSpec}/>

    <Checkbox label="首次试跑通过后自动启用" checked={enableAfterDryRun} onChange={setEnableAfterDryRun}/>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginTop:4}}>
     <span style={{fontSize:11,color:'var(--dsh-text-muted,#6b7280)'}}>{mode==='ai'?'试跑后可一键固化为无 AI 计划':'运行时零 Token 消耗'}</span>
     <div style={{display:'flex',gap:8}}>
      <Button size="sm" variant="outline" onClick={()=>setOpen(false)}>取消</Button>
      <Button size="sm" variant="primary" disabled={busy} onClick={()=>void save()}>保存计划</Button>
     </div>
    </div>
   </div>
  </Modal>}
 </div>
}
