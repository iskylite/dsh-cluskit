import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,Modal,SegmentedControl,SegmentedTabs,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import {clusbenchRuncCatalog} from '../../plugin-cluskit-ops/src/config-template-catalog.ts'
import './settings-templates.css'

export type TemplatesCall=<T>(route:string,request:object,signal?:AbortSignal)=>Promise<T>
type AnyRecord=Record<string,unknown>
type Baseline={specId:string;version:number;name:string;description:string;model:string;status:string;isDefault:boolean;definition:{schema:string;entries:AnyRecord[]};source:AnyRecord;createdAt:number;updatedAt:number;publishedAt:number|null}
type Template={templateId:string;version:number;name:string;description:string;status:string;isDefault:boolean;configBaselineSpecId:string;configBaselineVersion:number;performanceBaseline:AnyRecord;switches:AnyRecord}
type Candidate={objectRef:string;displayName:string;state:string;health:string;aliases:number;recommended:boolean}
type SeedingCandidate={domain:string;group:string;instance:string;capability:string;postaction:string;want:unknown;selected:boolean;anomaly:string|null}
type DraftDiff={key:string;domain:string;group:string;instance:string;current:unknown;incoming:unknown;change:'new'|'changed'|'same'|'missing';selected:boolean}
type CatalogField={name:string;type:string;enumValues?:string[];description?:string}
type CatalogEntry={domain:string;group:string;instance:string;capability:string;postaction:string;description?:string;fields:CatalogField[]}
type DraftRef={specId:string;version:number}
type HistoryRun={label:string;operationId:string;objectRef:string;recordedAt:number;items:AnyRecord[]}
type State={baselines:Baseline[];templates:Template[];bindings:AnyRecord[];nodeCandidates:Candidate[];catalog?:CatalogEntry[];defaultStageSwitches?:{outband:boolean;inband:boolean;benchmark:boolean;revision:number;updatedAt:number}}
type EditTarget={kind:'baseline'|'template';specId?:string;templateId?:string;version?:number;isNew?:boolean}
type TemplateTab='config'|'performance'
interface RuncCaseItem{caseId:string;name?:string;description?:string;kind?:string;image?:string|null;modelPath?:string|null;cards?:number|null;required?:boolean;thresholds?:{tokensPerSec?:string;ttftSec?:string;mfuPct?:string};dryRunSupported?:boolean}
interface RuncCatalogCase{caseId:string;name:string;description:string;kind?:string;image?:string|null;modelPath?:string|null;cards?:number|null;dryRunSupported?:boolean}
const coreBenchmarks=[
 {name:'RCCL',type:'基础 · 多节点 DCU 通信',threshold:'BusBW ≥ 185 GB/s',required:true},
 {name:'HPL / OSU / STREAM',type:'基础 · 算力/延迟/内存',threshold:'效率 ≥ 85% · P99 ≤ 1.9μs',required:true},
 {name:'NHC',type:'基础 · 独立健康复检',threshold:'0 Critical / 0 Error',required:true},
] as const
const postActionTone=(e:AnyRecord)=>e.postaction==='REBOOT'?'danger':e.postaction==='RESET'?'warning':'info'
const postActionLabel=(e:AnyRecord)=>e.postaction==='REBOOT'?'更新后需重启主机':e.postaction==='RESET'?'仅复位 BMC（主机不重启）':e.capability==='check_only'?'仅检查':'即时更新'

const emptyDefinition={schema:'cluskit2-config-baseline/v1',entries:[]}
const errText=(e:unknown)=>e instanceof Error?e.message:'请求未返回确认，请重试。'
const stageItems=[['outband','带外固件 / SNMPTrap / NTP'],['inband','带内配置'],['benchmark','性能压测']] as const
const domainOptions=[{value:'outband',label:'带外 outband'},{value:'inband',label:'带内 inband'}]
const statusTag=(status:string)=><Tag tone={status==='published'?'success':'warning'}>{status==='published'?'已发布':'草稿'}</Tag>

function TplModal({title,shortcutModal,wide,busy,onClose,footer,children}:{title:string;shortcutModal:string;wide?:boolean;busy:boolean;onClose:()=>void;footer?:ReactNode;children:ReactNode}){
 return <Modal open title={title} closeLabel="关闭" className={wide?'cluskit-tpl-modal cluskit-tpl-modal-wide':'cluskit-tpl-modal'}
  shortcutModal={shortcutModal} contentClassName="cluskit-tpl-modal-body" footer={footer} onClose={()=>{if(!busy)onClose()}}>
  {children}
 </Modal>
}

/** 设置 → Cluskit 运维 → 「基线与组合模板」：单栏主视图 + 单列编辑/向导弹窗，对齐宿主设置规范。 */
export function TemplatesSettings({call,seedObjectRef,draftRef,quarantined,onClose}:{call:TemplatesCall;seedObjectRef?:string|null;draftRef?:DraftRef|null;quarantined?:boolean;onClose?:()=>void}){
 const [state,setState]=useState<State|null>(null)
 const [error,setError]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false)
 const [edit,setEdit]=useState<EditTarget|null>(null)
 const [draftName,setDraftName]=useState(''),[draftDesc,setDraftDesc]=useState(''),[draftDef,setDraftDef]=useState('')
 const [wizard,setWizard]=useState<1|2|3|null>(null),[nodeRef,setNodeRef]=useState(''),[margin,setMargin]=useState('95')
 const [domains,setDomains]=useState({outband:true,inband:true})
 const [seeding,setSeeding]=useState<{objectRef:string;sampledAt:number;source:string;candidates:SeedingCandidate[];anomalies:SeedingCandidate[];diffs?:DraftDiff[];template?:Template;baseline?:Baseline}|null>(null)
 const [stepFilter,setStepFilter]=useState<'all'|'changed'|'missing'|'blank'>('all')
 const [jsonView,setJsonView]=useState(false),[history,setHistory]=useState<HistoryRun[]|null>(null),[openedDraft,setOpenedDraft]=useState('')
 const reloadedDraftRef=useRef('')
 const [importOpen,setImportOpen]=useState(false)
 const [editorTab,setEditorTab]=useState<TemplateTab>('config')
 const [runcCatalog,setRuncCatalog]=useState<RuncCatalogCase[]>([])
 const [runcOpen,setRuncOpen]=useState(false),[runcLoading,setRuncLoading]=useState(false),[runcMessage,setRuncMessage]=useState('')
 const [runcPreflight,setRuncPreflight]=useState<Record<string,{busy?:boolean;ok?:boolean;text:string}>>({})
 const modeSwitchId=useId()

 const reload=useCallback(async()=>{try{setState(await call<State>('cluskit.ui/configTemplatesState',{}))}catch(e){setError(errText(e))}},[call])
 useEffect(()=>{void reload()},[reload])
 useEffect(()=>{if(seedObjectRef){setNodeRef(seedObjectRef);setWizard(1)}},[seedObjectRef])

 const run=async<T=unknown>(fn:()=>Promise<T>,ok?:string):Promise<T|undefined>=>{
  setBusy(true);setError('');setNote('')
  try{const r=await fn();if(ok)setNote(ok);await reload();return r}
  catch(e){setError(errText(e));return undefined}
  finally{setBusy(false)}
 }

 const beginEditBaseline=(b:Baseline)=>{setEdit({kind:'baseline',specId:b.specId,version:b.version});setDraftName(b.name);setDraftDesc(b.description);setDraftDef(JSON.stringify(b.definition,null,2));setJsonView(false)}
 const beginNewBaseline=()=>{setEdit({kind:'baseline',isNew:true});setDraftName('');setDraftDesc('');setDraftDef(JSON.stringify(emptyDefinition,null,2));setJsonView(false)}
 const beginEditTemplate=(t:Template)=>{setEdit({kind:'template',templateId:t.templateId,version:t.version});setDraftName(t.name);setDraftDesc(t.description);setDraftDef(JSON.stringify({configBaselineSpecId:t.configBaselineSpecId,configBaselineVersion:t.configBaselineVersion,performanceBaseline:t.performanceBaseline,switches:t.switches},null,2));setJsonView(false)}
 const beginNewTemplate=(baselines:Baseline[])=>{
  const base=baselines.find(x=>x.isDefault)??baselines[0]
  setEdit({kind:'template',isNew:true});setDraftName('');setDraftDesc('')
  setDraftDef(JSON.stringify({configBaselineSpecId:base?.specId??'',configBaselineVersion:base?.version??1,performanceBaseline:{},switches:{outband:true,inband:true,benchmark:true}},null,2))
  setJsonView(false);setEditorTab('config')
 }

 useEffect(()=>{
  if(!state||edit)return
  const t=state.templates.find(x=>x.isDefault)??state.templates[0]
  if(t){beginEditTemplate(t);return}
  const b=state.baselines.find(x=>x.isDefault)??state.baselines[0]
  if(b)beginEditBaseline(b)
 },[state])

 useEffect(()=>{
  if(!draftRef||!state)return
  const key=draftRef.specId+':'+draftRef.version
  if(openedDraft===key)return
  const b=state.baselines.find(x=>x.specId===draftRef.specId&&x.version===draftRef.version)
  if(b){beginEditBaseline(b);setOpenedDraft(key)}
  else if(reloadedDraftRef.current!==key){reloadedDraftRef.current=key;void reload()}
 },[draftRef,state,openedDraft,reload])

 const saveDraft=()=>{
  if(!edit)return
  void run(async()=>{
   let parsed:AnyRecord
   try{parsed=JSON.parse(draftDef)}catch{throw Error('定义必须是合法 JSON')}
   if(edit.kind==='baseline'){
    if(edit.isNew){
     const saved=await call<Baseline>('cluskit.ui/configBaselineSaveDraft',{name:draftName,description:draftDesc,definition:parsed})
     setEdit({kind:'baseline',specId:saved.specId,version:saved.version})
     return saved
    }
    return call('cluskit.ui/configBaselineUpdateDraft',{specId:edit.specId,version:edit.version,name:draftName,description:draftDesc,definition:parsed})
   }
   if(edit.isNew){
    const saved=await call<Template>('cluskit.ui/configTemplateSaveDraft',{name:draftName,description:draftDesc,...parsed})
    setEdit({kind:'template',templateId:saved.templateId,version:saved.version})
    return saved
   }
   return call('cluskit.ui/configTemplateUpdateDraft',{templateId:edit.templateId,version:edit.version,name:draftName,description:draftDesc,...parsed})
  },'草稿已保存。')
 }

 if(!state)return <section data-testid="cluskit-settings-templates" className="cluskit-tpl" aria-label="基线与组合模板"><p className={error?'cluskit-tpl-alert':'cluskit-tpl-status'} role={error?'alert':'status'}>{error||'正在读取配置基线…'}</p></section>

 const locked=busy||quarantined===true
 const selNode=nodeRef||state.nodeCandidates[0]?.objectRef||''
 const bList=state.baselines,tList=state.templates
 const cat=state.catalog??[]
 const allDiffs=seeding?.diffs??[]
 const visibleDiffs=allDiffs.filter(d=>stepFilter==='all'||(stepFilter==='changed'?d.change==='changed'||d.change==='new':stepFilter==='missing'?d.change==='missing':d.change==='new'))
 const toggleDiff=(key:string,on:boolean)=>setSeeding(s=>s?{...s,diffs:(s.diffs??[]).map(d=>d.key===key?{...d,selected:on}:d),candidates:s.candidates.map(c=>c.instance===key?{...c,selected:on}:c)}:s)

 const parseDef=():AnyRecord=>{try{const o=JSON.parse(draftDef);return o&&typeof o==='object'&&!Array.isArray(o)?o as AnyRecord:{}}catch{return {}}}
 const defObj=parseDef()
 const entries=Array.isArray(defObj.entries)?defObj.entries as AnyRecord[]:[]
 const setEntries=(next:AnyRecord[])=>setDraftDef(JSON.stringify({...defObj,schema:'cluskit2-config-baseline/v1',entries:next},null,2))
 const patchDef=(patch:AnyRecord)=>setDraftDef(JSON.stringify({...defObj,...patch},null,2))
 const updateEntry=(i:number,patch:AnyRecord)=>setEntries(entries.map((x,idx)=>idx===i?{...x,...patch}:x))
 const chooseInstance=(i:number,inst:string)=>{const c=cat.find(x=>x.instance===inst);if(c)updateEntry(i,{domain:c.domain,group:c.group,instance:c.instance,capability:c.capability,postaction:c.postaction,want:''});else updateEntry(i,{instance:inst})}
 const addEntry=()=>{const c=cat[0];setEntries([...entries,c?{domain:c.domain,group:c.group,instance:c.instance,capability:c.capability,postaction:c.postaction,want:''}:{domain:'inband',group:'os',instance:'',capability:'check_only',postaction:'NONE',want:''}])}
 const removeEntry=(i:number)=>setEntries(entries.filter((_,idx)=>idx!==i))

 const wantOf=(e:AnyRecord,f:CatalogField,single:boolean)=>{
  if(e.want&&typeof e.want==='object'&&!Array.isArray(e.want))return (e.want as AnyRecord)[f.name]
  if(single)return e.want
  if(f.name==='ServiceEnabled'&&f.type==='bool')return e.want===true||e.want==='enabled'
  return undefined
 }
 const setWant=(i:number,e:AnyRecord,f:CatalogField,v:unknown)=>{
  const c=cat.find(x=>x.instance===String(e.instance));const single=(c?.fields.length??0)===1
  if(single){updateEntry(i,{want:v});return}
  const base=e.want&&typeof e.want==='object'&&!Array.isArray(e.want)?e.want as AnyRecord:(f.name!=='ServiceEnabled'&&e.want==='enabled'?{ServiceEnabled:true}:f.name!=='ServiceEnabled'&&e.want==='disabled'?{ServiceEnabled:false}:{})
  updateEntry(i,{want:{...base,[f.name]:v}})
 }

 const applyPerformance=(items:readonly unknown[],sourceLabel:string)=>{
  if(!edit||edit.kind!=='template'){setError('请先打开或新建组合模板草稿，再应用性能基准。');return}
  const prevPerf=defObj.performanceBaseline&&typeof defObj.performanceBaseline==='object'&&!Array.isArray(defObj.performanceBaseline)?defObj.performanceBaseline as AnyRecord:{}
  patchDef({performanceBaseline:{...prevPerf,items,marginPct:Number(margin),source:sourceLabel}})
  setImportOpen(false)
  setNote('已应用到当前组合模板草稿（尚未保存，请点保存草稿）。')
 }
 const loadHistory=async()=>{try{setHistory(await call<HistoryRun[]>('cluskit.ui/configPerformanceHistory',{...(selNode?{objectRef:selNode}:{}),marginPct:Number(margin)}))}catch(e){setError(errText(e))}}

 const baselineName=(specId:string)=>bList.find(x=>x.specId===specId)?.name??specId
 const tplSwitches=(defObj.switches&&typeof defObj.switches==='object'&&!Array.isArray(defObj.switches)?defObj.switches as AnyRecord:{})
 const tplPerf=(defObj.performanceBaseline&&typeof defObj.performanceBaseline==='object'&&!Array.isArray(defObj.performanceBaseline)?defObj.performanceBaseline as AnyRecord:{})
 const tplPerfItems=Array.isArray(tplPerf.items)?(tplPerf.items as unknown[]).length:0
 const tplRuncCases=(Array.isArray(tplPerf.runcCases)?tplPerf.runcCases as RuncCaseItem[]:[])
 // 性能基准与 runc 算例持久化到模板 performanceBaseline.runcCases（Tokens/s / TTFT / MFU）
 const patchPerf=(patch:AnyRecord)=>patchDef({performanceBaseline:{...tplPerf,...patch}})
 const setRuncCases=(next:RuncCaseItem[])=>patchPerf({runcCases:next})
 const updateRuncCase=(index:number,patch:Partial<RuncCaseItem>)=>setRuncCases(tplRuncCases.map((item,i)=>i===index?{...item,...patch}:item))
 const updateRuncThreshold=(index:number,key:keyof NonNullable<RuncCaseItem['thresholds']>,value:string)=>updateRuncCase(index,{thresholds:{...tplRuncCases[index]?.thresholds,[key]:value}})
 const removeRuncCase=(index:number)=>setRuncCases(tplRuncCases.filter((_,i)=>i!==index))
 const addRuncCase=(item:RuncCatalogCase)=>{
  if(tplRuncCases.some(existing=>existing.caseId===item.caseId)){setNote('该 runc 算例已在当前模板中。');return}
  setRuncCases([...tplRuncCases,{caseId:item.caseId,name:item.name,description:item.description,kind:item.kind??'inference',image:item.image??null,modelPath:item.modelPath??null,cards:item.cards??null,required:true,dryRunSupported:item.dryRunSupported!==false,thresholds:{tokensPerSec:'',ttftSec:'',mfuPct:''}}])
  setRuncOpen(false);setNote('已添加 runc 算例到当前模板草稿（尚未保存）。')
 }
 const loadRuncCatalog=async()=>{
  if(runcLoading)return
  setRuncLoading(true);setRuncMessage('')
  try{
   const result=await call<{cases?:RuncCatalogCase[]}>('cluskit.mcp/listRuncCases',{})
   const cases=Array.isArray(result?.cases)?result.cases:[]
   setRuncCatalog(cases);setRuncOpen(true)
   if(!cases.length)setRuncMessage('远端 runc_case_list 未返回已注册算例；请先在目标集群登记容器算例或检查 MCP 连接。')
  }catch(e){setRuncMessage('runc_case_list 拉取未完成：'+errText(e));setRuncOpen(true)}
  finally{setRuncLoading(false)}
 }
 const preflightRunc=async(row:RuncCaseItem)=>{
  const key=row.caseId
  setRuncPreflight(prev=>({...prev,[key]:{busy:true,text:'正在调用 runc_exec(dry_run=true)…'}}))
  try{
   const result=await call<{ok?:boolean;dryRun?:boolean;result?:unknown}>('cluskit.mcp/preflightRuncCase',{caseName:row.caseId,...(row.kind==='training'?{args:{mode:'train'}}:{})})
   const ok=result?.ok!==false
   const detail=typeof result?.result==='string'?result.result:JSON.stringify(result?.result??result)
   setRuncPreflight(prev=>({...prev,[key]:{ok,text:(ok?'预检通过：':'预检返回需核对：')+detail.slice(0,240)}}))
  }catch(e){setRuncPreflight(prev=>({...prev,[key]:{ok:false,text:'runc_exec(dry_run=true) 预检未完成：'+errText(e)}}))}
 }
 const linkedBaselineSpecId=String(defObj.configBaselineSpecId??'')
 const linkedBaselineVersion=Number(defObj.configBaselineVersion??1)
 const linkedBaseline=bList.find(x=>x.specId===linkedBaselineSpecId&&x.version===linkedBaselineVersion)
 const linkedEntries=linkedBaseline?.definition.entries??[]
 const baselineEntryCount=(t:Template)=>bList.find(x=>x.specId===t.configBaselineSpecId&&x.version===t.configBaselineVersion)?.definition.entries.length??0
 const templateRuncCount=(t:Template)=>Array.isArray((t.performanceBaseline as AnyRecord|undefined)?.runcCases)?((t.performanceBaseline as AnyRecord).runcCases as unknown[]).length:0
 const notices=<>{error&&<p className="cluskit-tpl-alert" role="alert">{error}</p>}{note&&<p className="cluskit-tpl-status" role="status">{note}</p>}</>

 const editorTabs:readonly [{value:TemplateTab;label:string;id:string;panelId:string},{value:TemplateTab;label:string;id:string;panelId:string}]=[
  {value:'config',label:'配置与固件基线（Cluskit2 枚举）',id:'cluskit-tpl-tab-config',panelId:'cluskit-tpl-panel-config'},
  {value:'performance',label:'性能基准与 runc 容器算例（动态目录）',id:'cluskit-tpl-tab-performance',panelId:'cluskit-tpl-panel-performance'},
 ]

 const editorTitle=edit?(edit.kind==='baseline'?(edit.isNew?'新建配置基线':'编辑配置基线'+(draftName?' · '+draftName:'')):(edit.isNew?'新建调试组合模板':'编辑组合模板'+(draftName?' · '+draftName:''))):''

 return <section data-testid="cluskit-settings-templates" className="cluskit-tpl" aria-label="基线与组合模板">
  <div className="cluskit-tpl-topbar">
   <Button size="sm" variant="ghost" onClick={()=>{window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-resource-ledger'},cancelable:true}))}}>资源台账</Button>
   {notices}
  </div>

  <section className="cluskit-tpl-group" aria-label="全局默认阶段开关">
   <header className="cluskit-tpl-header">
    <div>
     <h3>全局默认阶段开关</h3>
     <p>新建调试任务未指定组合模板时，默认开启以下检查与执行阶段。</p>
    </div>
   </header>
   <div className="cluskit-tpl-stages">
    {stageItems.map(([k,label])=><Checkbox key={k} label={label} checked={state.defaultStageSwitches?.[k]===true} disabled={locked}
     onChange={v=>void run(()=>call('cluskit.ui/configStageDefaultsSave',{outband:state.defaultStageSwitches?.outband??true,inband:state.defaultStageSwitches?.inband??true,benchmark:state.defaultStageSwitches?.benchmark??true,[k]:v}),'已保存全局默认阶段开关。')}/>)}
   </div>
  </section>

  <div className="cluskit-tpl-layout">
   <aside className="cluskit-tpl-left" aria-label="组合模板清单">
    <section className="cluskit-tpl-group" aria-label="组合模板清单">
     <header className="cluskit-tpl-header">
      <div>
       <h3>组合模板清单</h3>
       <p>配置基线、性能基准与阶段策略一次绑定。</p>
      </div>
      <Button size="sm" variant="primary" disabled={locked} onClick={()=>beginNewTemplate(bList)}>+ 新建</Button>
     </header>
     {tList.length===0?<p className="cluskit-tpl-empty">尚无调试组合模板。点击「+ 新建」或从节点采集一键生成。</p>:
      <ul className="cluskit-tpl-list">{tList.map(t=>{
       const perf=t.performanceBaseline as AnyRecord|undefined
       const perfCount=Array.isArray(perf?.items)?perf.items.length:0
       const selected=edit?.kind==='template'&&edit.templateId===t.templateId&&edit.version===t.version
       const bound=state.bindings.filter(b=>String(b.templateId??'')===t.templateId).map(b=>String(b.objectRef??b.displayName??'')).filter(Boolean).slice(0,4)
       return <li key={t.templateId+':'+t.version} className={selected?'cluskit-tpl-card is-selected':'cluskit-tpl-card'} data-selected={selected?'true':'false'}>
        <div className="cluskit-tpl-card-head">
         <div className="cluskit-tpl-card-title">
          <strong>{t.name} · v{t.version}</strong>
          {statusTag(t.status)}
          {t.isDefault&&<Tag tone="info">全局默认</Tag>}
         </div>
        </div>
        <p className="cluskit-tpl-card-meta">配置 {baselineEntryCount(t)} · 基准 {perfCount} · runc {templateRuncCount(t)}</p>
        {bound.length>0&&<p className="cluskit-tpl-card-meta">已绑定：{bound.join('、')}</p>}
        <div className="cluskit-tpl-actions">
         <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>{beginEditTemplate(t);setEditorTab('config')}}>打开编辑</Button>
         <Button size="sm" variant="ghost" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSaveDraft',{templateId:t.templateId,name:t.name,description:t.description,configBaselineSpecId:t.configBaselineSpecId,configBaselineVersion:t.configBaselineVersion,performanceBaseline:t.performanceBaseline,switches:t.switches}),'已创建新草稿版本。')}>新版本</Button>
         <Button size="sm" variant="ghost" disabled={locked||t.status!=='published'||t.isDefault} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSetDefault',{templateId:t.templateId,version:t.version}),'已设为默认组合模板。')}>{t.isDefault?'默认':'设默认'}</Button>
        </div>
       </li>
      })}</ul>}
    </section>

    <section className="cluskit-tpl-group" aria-label="阈值与基线来源">
     <div className="cluskit-tpl-banner">
      <div>
       <strong>阈值与基线来源（2 种）</strong>
       <p>① 从健康节点采集回填向导 › ② 从历史通过实测导入阈值 › 或在右侧直接手工编辑 / 在主对话用自然语言修订。</p>
      </div>
      <div className="cluskit-tpl-banner-actions">
       <Button size="sm" variant="outline" disabled={locked} onClick={()=>setWizard(1)}>从健康节点采集回填向导 ›</Button>
       <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>setImportOpen(true)}>从历史通过实测导入阈值 ›</Button>
      </div>
     </div>
    </section>

    <section className="cluskit-tpl-group" aria-label="配置基线">
     <header className="cluskit-tpl-header">
      <div>
       <h3>配置基线</h3>
       <p>对齐 Cluskit2-MCP 带外与带内支持项，已发布版本不可变。</p>
      </div>
      <Button size="sm" variant="outline" disabled={locked} onClick={beginNewBaseline}>+ 新建配置基线</Button>
     </header>
     {bList.length===0?<p className="cluskit-tpl-empty">尚无配置基线。点击「+ 新建配置基线」或「从健康节点采集回填向导」创建首版基线。</p>:
      <ul className="cluskit-tpl-list">{bList.map(b=><li key={b.specId+':'+b.version} className={edit?.kind==='baseline'&&edit.specId===b.specId&&edit.version===b.version?'cluskit-tpl-card is-selected':'cluskit-tpl-card'}>
       <div className="cluskit-tpl-card-head">
        <div className="cluskit-tpl-card-title">
         <strong>{b.name} · v{b.version}</strong>
         {statusTag(b.status)}
         {b.isDefault&&<Tag tone="info">全局默认</Tag>}
        </div>
       </div>
       <p className="cluskit-tpl-card-meta">{b.description||'共 '+b.definition.entries.length+' 项配置条目'}</p>
       <div className="cluskit-tpl-actions">
        <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>beginEditBaseline(b)}>打开编辑</Button>
        <Button size="sm" variant="ghost" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSaveDraft',{specId:b.specId,name:b.name,description:b.description,definition:b.definition,baseVersion:b.version}),'已创建新草稿版本。')}>新版本</Button>
        <Button size="sm" variant="ghost" disabled={locked||b.status!=='published'||b.isDefault} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSetDefault',{specId:b.specId,version:b.version}),'已设为默认基线。')}>{b.isDefault?'默认':'设默认'}</Button>
       </div>
      </li>)}</ul>}
    </section>
   </aside>

   <div className="cluskit-tpl-editor-pane" aria-label="模板编辑器">
    {!edit?<p className="cluskit-tpl-empty">从左侧选择组合模板或配置基线开始编辑。</p>:
    <article className="cluskit-tpl-editor" data-testid="cluskit-tpl-editor">
     <header className="cluskit-tpl-editor-head">
      <div>
       <h3>{editorTitle}</h3>
       <p className="cluskit-tpl-card-meta">{edit.kind==='template'?'配置与固件基线（Cluskit2 枚举）与性能基准 / runc 容器算例（动态目录）':'严格限定在 Cluskit2-MCP 声明的配置对象（bmc.yaml / base.yaml / global.yaml），不支持自定义脚本。'}</p>
      </div>
      <div className="cluskit-tpl-actions">
       <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setEdit(null)}>取消</Button>
       {edit.kind==='baseline'&&edit.version!==undefined&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSaveDraft',{specId:edit.specId,name:draftName,description:draftDesc,definition:parseDef(),baseVersion:edit.version}),'已创建新草稿版本。')}>另存为新版本</Button>}
       {edit.kind==='template'&&edit.version!==undefined&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSaveDraft',{templateId:edit.templateId,name:draftName,description:draftDesc,configBaselineSpecId:String(defObj.configBaselineSpecId??''),configBaselineVersion:Number(defObj.configBaselineVersion??1),performanceBaseline:tplPerf,switches:tplSwitches}),'已另存为新草稿版本。')}>另存为新版本</Button>}
       <Button size="sm" variant="outline" disabled={locked} onClick={saveDraft}>保存草稿</Button>
       {edit.kind==='baseline'&&edit.version!==undefined&&<Button size="sm" variant="primary" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselinePublish',{specId:edit.specId,version:edit.version}),'已发布基线新版本。')}>发布此版本</Button>}
       {edit.kind==='template'&&edit.version!==undefined&&<Button size="sm" variant="primary" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplatePublish',{templateId:edit.templateId,version:edit.version}),'已发布组合模板新版本。')}>发布此版本</Button>}
      </div>
     </header>
     {notices}
     <div className="cluskit-tpl-two">
      <label className="cluskit-tpl-field"><span>名称</span><SettingsInput aria-label="名称" value={draftName} onChange={e=>setDraftName(e.target.value)}/></label>
      <label className="cluskit-tpl-field"><span>说明</span><SettingsInput aria-label="说明" value={draftDesc} onChange={e=>setDraftDesc(e.target.value)}/></label>
     </div>
     <div className="cluskit-tpl-toolbar">
      <SegmentedControl id={modeSwitchId} label="编辑视图模式" value={jsonView?'json':'form'} onChange={v=>setJsonView(v==='json')}
       options={edit.kind==='baseline'
        ?[{value:'form',label:'结构化表单 ('+entries.length+')'},{value:'json',label:'JSON 源码'}]
        :[{value:'form',label:'可视化编辑'},{value:'json',label:'JSON 源码'}]}/>
      {edit.kind==='baseline'&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>setWizard(1)}>从节点采集填充草稿…</Button>}
      {edit.kind==='template'&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>setImportOpen(true)}>导入性能基准…</Button>}
     </div>

     {edit.kind==='template'&&!jsonView&&<>
      <SegmentedTabs items={editorTabs} value={editorTab} onChange={setEditorTab} label="组合模板编辑视图" className="cluskit-tpl-dual-tabs" size="sm"/>
      {editorTab==='config'&&<div className="cluskit-tpl-structured" id="cluskit-tpl-panel-config" role="tabpanel" aria-labelledby="cluskit-tpl-tab-config">
       <label className="cluskit-tpl-field">
        <span>绑定配置基线</span>
        <DshSelect label="绑定配置基线" value={String(defObj.configBaselineSpecId??'')+':'+String(defObj.configBaselineVersion??1)}
         options={bList.map(b=>({value:b.specId+':'+b.version,label:b.name+' · v'+b.version+(b.isDefault?'（默认）':'')}))}
         disabled={locked} onChange={v=>{const [specId,ver]=v.split(':');patchDef({configBaselineSpecId:specId,configBaselineVersion:Number(ver)||1})}}/>
       </label>
       <fieldset className="cluskit-tpl-wizard-fieldset"><legend>默认阶段开关</legend>
        {stageItems.map(([k,label])=><Checkbox key={k} label={label} checked={tplSwitches[k]!==false} disabled={locked} onChange={v=>patchDef({switches:{...tplSwitches,[k]:v}})}/>)}
       </fieldset>
       <div className="cluskit-tpl-section-head">
        <h4>Cluskit2 真实配置项（{linkedEntries.length}）</h4>
        {linkedBaseline&&<Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>beginEditBaseline(linkedBaseline)}>编辑关联配置基线</Button>}
       </div>
       {linkedEntries.length===0?<p className="cluskit-tpl-empty">当前绑定的配置基线暂无配置条目。</p>:
        <table className="cluskit-tpl-table" aria-label="Cluskit2 配置与固件基线">
         <thead><tr><th>Cluskit2 真实配置项</th><th>生效动作</th><th>模板期望值（可编辑）</th><th>启用</th></tr></thead>
         <tbody>{linkedEntries.map((e,i)=><tr key={i}>
          <td><strong>{String(e.instance)}</strong><span className="cluskit-tpl-card-meta">{String(e.group??'')}</span></td>
          <td><Tag tone={postActionTone(e)}>{postActionLabel(e)}</Tag></td>
          <td>{typeof e.want==='string'?e.want:JSON.stringify(e.want??'')}</td>
          <td><Checkbox label={'启用 '+String(e.instance)} checked={e.enabled!==false} disabled onChange={()=>{}}/></td>
         </tr>)}</tbody>
        </table>}
       <p className="cluskit-tpl-note">严格限定在 Cluskit2-MCP 声明的配置对象（bmc.yaml / base.yaml / global.yaml），不支持自定义脚本。其余配置条目已折叠 · 仅保留 Cluskit2 真实枚举。</p>
      </div>}
      {editorTab==='performance'&&<div className="cluskit-tpl-structured cluskit-tpl-runc-panel" id="cluskit-tpl-panel-performance" role="tabpanel" aria-labelledby="cluskit-tpl-tab-performance" data-testid="cluskit-runc-catalog">
       <div className="cluskit-tpl-section-head">
        <h4>配套性能基准与 runc 容器算例（对齐 bench_list + runc_case_list 动态目录）</h4>
       </div>
       <table className="cluskit-tpl-table" aria-label="性能基准与 runc 算例">
        <thead><tr><th>测项 / 算例名称</th><th>类型与口径</th><th>达标阈值（标杆/手工）</th><th>必测</th><th>操作</th></tr></thead>
        <tbody>
         {coreBenchmarks.map(item=><tr key={item.name}>
          <td><strong>{item.name}</strong></td>
          <td>{item.type}</td>
          <td>{item.threshold}</td>
          <td><Tag tone="info">必测</Tag></td>
          <td><Tag tone="neutral">基础</Tag></td>
         </tr>)}
         {tplRuncCases.map((row,index)=>{
          const preflightState=row.caseId?runcPreflight[row.caseId]:undefined
          return <tr key={row.caseId+':'+index}>
           <td><strong>{row.name||row.caseId}</strong><span className="cluskit-tpl-card-meta">{row.caseId}{row.image?' · '+row.image:''}{row.modelPath?' · '+row.modelPath:''}</span></td>
           <td>{row.kind==='training'?'runc 训练算例':'runc 推理算例'}{row.description?' · '+row.description:''}</td>
           <td>
            <div className="cluskit-tpl-thresholds">
             <label className="cluskit-tpl-field"><span>Tokens/s</span><SettingsInput aria-label={(row.caseId||'runc')+' Tokens/s'} value={row.thresholds?.tokensPerSec??''} onChange={e=>updateRuncThreshold(index,'tokensPerSec',e.target.value)} placeholder="≥ 1,800"/></label>
             <label className="cluskit-tpl-field"><span>TTFT</span><SettingsInput aria-label={(row.caseId||'runc')+' TTFT'} value={row.thresholds?.ttftSec??''} onChange={e=>updateRuncThreshold(index,'ttftSec',e.target.value)} placeholder="≤ 0.4s"/></label>
             <label className="cluskit-tpl-field"><span>MFU</span><SettingsInput aria-label={(row.caseId||'runc')+' MFU'} value={row.thresholds?.mfuPct??''} onChange={e=>updateRuncThreshold(index,'mfuPct',e.target.value)} placeholder="≥ 48%"/></label>
            </div>
           </td>
           <td><Checkbox label={(row.caseId||'runc')+' 必测'} checked={row.required!==false} disabled={locked} onChange={next=>updateRuncCase(index,{required:next})}/></td>
           <td>
            <div className="cluskit-tpl-actions">
             <Button size="sm" variant="outline" disabled={locked||!!preflightState?.busy} onClick={()=>void preflightRunc(row)}>{preflightState?.busy?'预检中…':'runc_exec(dry_run=true) 预检'}</Button>
             <Button size="sm" variant="ghost" disabled={locked} onClick={()=>removeRuncCase(index)}>移除</Button>
            </div>
            {preflightState&&<span className={preflightState.ok?'cluskit-tpl-preflight ok':'cluskit-tpl-preflight'}>{preflightState.text}</span>}
           </td>
          </tr>
         })}
        </tbody>
       </table>
       <div className="cluskit-tpl-actions">
        <Button size="sm" variant="outline" disabled={locked||runcLoading} onClick={()=>void loadRuncCatalog()}>{runcLoading?'正在拉取 runc_case_list…':'+ 从 runc_case_list 添加算例'}</Button>
        <span className="cluskit-tpl-card-meta">阈值仅来自标杆/历史实测导入或手工设定</span>
       </div>
       {runcOpen&&<div className="cluskit-tpl-runc-picker" aria-label="runc_case_list 可用算例">
        {runcMessage&&<p className="cluskit-tpl-alert" role="alert">{runcMessage}</p>}
        {runcCatalog.length>0&&<ul className="cluskit-tpl-list">{runcCatalog.map(item=><li key={item.caseId} className="cluskit-tpl-runc-option">
         <div><strong>{item.name}</strong><span className="cluskit-tpl-card-meta">{item.caseId} · {item.description||'runc 容器算例'}</span></div>
         <Button size="sm" variant="outline" disabled={locked||tplRuncCases.some(existing=>existing.caseId===item.caseId)} onClick={()=>addRuncCase(item)}>{tplRuncCases.some(existing=>existing.caseId===item.caseId)?'已添加':'添加到模板'}</Button>
        </li>)}</ul>}
        {!runcCatalog.length&&!runcMessage&&!runcLoading&&<p className="cluskit-tpl-empty">正在读取 runc_case_list 目录…</p>}
       </div>}
       <p className="cluskit-tpl-note">派发前自动支持 runc_exec(dry_run=true) 核验镜像与模型路径；执行期接入异步 task_status 对账与 runc_logs 实时流。</p>
      </div>}
     </>}

     {edit.kind==='baseline'&&!jsonView&&<div className="cluskit-tpl-structured" aria-label="结构化配置条目">
      <h4>结构化配置条目（{entries.length}）</h4>
      {entries.map((e,i)=>{
       const c=cat.find(x=>x.instance===String(e.instance))
       const instOpts=[...cat.filter(x=>x.domain===String(e.domain)).map(x=>({value:x.instance,label:x.instance+' · '+x.group})),...(cat.some(x=>x.domain===String(e.domain)&&x.instance===String(e.instance))||!e.instance?[]:[{value:String(e.instance),label:String(e.instance)}])]
       return <div key={i} className="cluskit-tpl-entry" data-entry-index={i}>
        <div className="cluskit-tpl-entry-head">
         <div className="cluskit-tpl-entry-title">
          <span>条目 {i+1} · {String(e.instance||'未选择')}</span>
          <Tag tone={e.capability==='check_only'?'neutral':'info'}>{e.capability==='check_only'?'check_only · 仅检查':'updatable · 支持更新'}</Tag>
          <Tag tone={e.postaction==='REBOOT'?'danger':e.postaction==='RESET'?'warning':'info'}>{e.postaction==='REBOOT'?'更新后需重启主机':e.postaction==='RESET'?'仅复位 BMC（主机不重启）':e.capability==='check_only'?'仅检查':'即时更新'}</Tag>
         </div>
         <Button size="sm" variant="ghost" disabled={locked} onClick={()=>removeEntry(i)}>删除条目</Button>
        </div>
        <div className="cluskit-tpl-entry-fields">
         <label className="cluskit-tpl-field"><span>域</span><DshSelect label={'条目 '+i+' 域'} value={String(e.domain)} options={domainOptions} disabled={locked} onChange={v=>updateEntry(i,{domain:v})}/></label>
         <label className="cluskit-tpl-field"><span>实例</span><DshSelect label={'条目 '+i+' 实例'} value={String(e.instance)} options={instOpts} disabled={locked} onChange={v=>chooseInstance(i,v)}/></label>
         {c?.fields.map(f=>{
          const single=(c.fields.length??0)===1;const v=wantOf(e,f,single)
          if(f.type==='enum'&&f.enumValues?.length)return <label key={f.name} className="cluskit-tpl-field"><span>{f.name}</span><DshSelect label={f.name} value={String(v??'')} options={[...f.enumValues.map(x=>({value:x,label:x})),...(v!==undefined&&v!==null&&v!==''&&!f.enumValues.includes(String(v))?[{value:String(v),label:String(v)}]:[])]} disabled={locked} onChange={x=>setWant(i,e,f,x)}/></label>
          if(f.type==='bool')return <Checkbox key={f.name} label={f.name} checked={v===true} disabled={locked} onChange={x=>setWant(i,e,f,x)}/>
          if(f.type==='list'&&f.enumValues?.length){
           const cur=Array.isArray(v)?v.map(String):typeof v==='string'&&v?v.split(',').map(s=>s.trim()).filter(Boolean):[]
           return <fieldset key={f.name} className="cluskit-tpl-fieldset"><legend>{f.name}</legend>{f.enumValues.map(opt=><Checkbox key={opt} label={opt} checked={cur.includes(opt)} disabled={locked} onChange={on=>setWant(i,e,f,on?[...cur,opt]:cur.filter(x=>x!==opt))}/>)}</fieldset>
          }
          return <label key={f.name} className="cluskit-tpl-field"><span>{f.name}</span><SettingsInput aria-label={'条目 '+i+' '+f.name+' want'} value={Array.isArray(v)?v.join(', '):typeof v==='string'||typeof v==='number'?String(v):v===undefined||v===null?'':JSON.stringify(v)} onChange={x=>{const raw=x.target.value;if(f.type==='int')setWant(i,e,f,raw===''?'':Number(raw));else if(f.type==='list'){try{const p=JSON.parse(raw);if(Array.isArray(p)){setWant(i,e,f,p);return}}catch{}setWant(i,e,f,raw.split(',').map(s=>s.trim()).filter(Boolean))}else if(f.type==='hash'){try{const p=JSON.parse(raw);if(p&&typeof p==='object'&&!Array.isArray(p)){setWant(i,e,f,p);return}}catch{}setWant(i,e,f,raw)}else setWant(i,e,f,raw)}}/></label>
         })}
         {!c&&<label className="cluskit-tpl-field"><span>want</span><SettingsInput aria-label={'条目 '+i+' want'} value={typeof e.want==='string'?e.want:JSON.stringify(e.want??'')} onChange={x=>updateEntry(i,{want:x.target.value})}/></label>}
        </div>
       </div>
      })}
      <Button size="sm" variant="outline" className="cluskit-tpl-add-entry" disabled={locked} onClick={addEntry}>+ 添加基线条目</Button>
      <p className="cluskit-tpl-note">切换上方「JSON 源码」标签可查看或批量粘贴完整 JSON 定义。</p>
     </div>}

     {jsonView&&<label className="cluskit-tpl-field"><span>定义（JSON）</span><SettingsTextarea aria-label="定义 JSON" value={draftDef} onChange={e=>setDraftDef(e.target.value)} rows={12}/></label>}
    </article>}
   </div>
  </div>

  {wizard!==null&&<TplModal title="从节点采集回填向导" shortcutModal="cluskit-tpl-wizard" wide={wizard===2} busy={busy} onClose={()=>setWizard(null)} footer={
   <div className="cluskit-tpl-modal-footer">
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setWizard(null)}>取消</Button>
    <div className="cluskit-tpl-modal-footer-right">
     {wizard===1&&<Button size="sm" variant="primary" disabled={busy||quarantined||!selNode} onClick={()=>void run(async()=>{setNodeRef(selNode);let draft:AnyRecord|undefined;if(edit?.kind==='baseline'){try{const o=JSON.parse(draftDef);if(o&&Array.isArray(o.entries))draft=o}catch{}}const raw=await call<NonNullable<typeof seeding>>('cluskit.ui/configSeedingDraft',{objectRef:selNode,...(draft?{draft}:{})});const pickedSet=new Set((raw.diffs??[]).filter(x=>x.selected).map(x=>x.key));setSeeding({...raw,candidates:raw.candidates.map(c=>({...c,selected:pickedSet.has(c.instance)}))});setWizard(2)})}>开始只读采集</Button>}
     {wizard===2&&<><Button size="sm" variant="ghost" onClick={()=>setWizard(1)}>上一步</Button><Button size="sm" variant="primary" onClick={()=>setWizard(3)}>下一步：填入草稿</Button></>}
     {wizard===3&&seeding&&<>
      <Button size="sm" variant="ghost" onClick={()=>setWizard(2)}>上一步</Button>
      <Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(async()=>{const r=await call<{baseline:Baseline;template:Template}>('cluskit.ui/configSeedingCommit',{name:'标杆采集基线',objectRef:seeding.objectRef,candidates:seeding.candidates,publish:false,marginPct:Number(margin)});setSeeding({...seeding,...r});setWizard(null);beginEditBaseline(r.baseline)},'已存草稿，可在编辑器继续精修。')}>存草稿并去设置精修 ›</Button>
      <Button size="sm" variant="primary" disabled={locked} onClick={()=>void run(async()=>{const r=await call<{baseline:Baseline;template:Template}>('cluskit.ui/configSeedingCommit',{name:'标杆采集基线',objectRef:seeding.objectRef,candidates:seeding.candidates,publish:true,marginPct:Number(margin)});setSeeding({...seeding,...r})},'已生成基线与组合模板 v1。')}>确认生成基线与组合模板 v1</Button>
     </>}
    </div>
   </div>
  }>
   {notices}
   <ol className="cluskit-tpl-steps">
    <li aria-current={wizard===1}>1. 选样本源与范围</li>
    <li aria-current={wizard===2}>2. 实测差异对比与勾选</li>
    <li aria-current={wizard===3}>3. 填入草稿微调发布</li>
   </ol>
   {wizard===1&&<>
    <h4>向导 Step 1 · 选择采集源、采集域与性能基准数据源</h4>
    <div className="cluskit-tpl-two">
     <label className="cluskit-tpl-field"><span>指定节点</span><DshSelect label="配置采集标杆节点" value={selNode} options={state.nodeCandidates.map(c=>({value:c.objectRef,label:c.displayName+'（'+c.state+' · '+c.health+'）'}))} onChange={setNodeRef}/></label>
     <label className="cluskit-tpl-field"><span>阈值系数</span><DshSelect label="阈值系数" value={margin} options={[{value:'100',label:'100% 保持原值'},{value:'95',label:'95% 安全裕度'},{value:'90',label:'90% 安全裕度'}]} onChange={setMargin}/></label>
    </div>
    <fieldset className="cluskit-tpl-wizard-fieldset"><legend>采集域</legend>
     <Checkbox label="采集带外配置（bmc_snmptrap/ntp）" checked={domains.outband} onChange={v=>setDomains({...domains,outband:v})}/>
     <Checkbox label="采集带内支持项" checked={domains.inband} onChange={v=>setDomains({...domains,inband:v})}/>
    </fieldset>
   </>}
   {wizard===2&&seeding&&<>
    <h4>向导 Step 2 · 采回数据与当前草稿差异对比（人工勾选需要覆盖/填入的项）</h4>
    <p>采样时间：{new Date(seeding.sampledAt).toLocaleString('zh-CN',{hour12:false})} · 来源：{seeding.source} · 共 {seeding.candidates.length} 项，异常 {seeding.anomalies.length} 项（异常项默认未勾选）</p>
    <div className="cluskit-tpl-filters">
     {([['all','全部'],['changed','有变化'],['missing','未采到'],['blank','仅勾选空白与新增项']] as const).map(([v,l])=><Button key={v} size="sm" variant={stepFilter===v?'primary':'outline'} onClick={()=>{if(v==='blank')setSeeding(s=>s?{...s,diffs:(s.diffs??[]).map(d=>({...d,selected:d.change==='new'})),candidates:s.candidates.map(c=>{const x=(s.diffs??[]).find(d=>d.key===c.instance);return {...c,selected:!!x&&x.change==='new'}})}:s);setStepFilter(v)}}>{l}</Button>)}
    </div>
    <table className="cluskit-tpl-table">
     <thead><tr><th>覆盖</th><th>基线字段 / 测项</th><th>当前草稿原值 → 本次采回/提取值</th><th>变化</th></tr></thead>
     <tbody>{visibleDiffs.map(d=><tr key={d.key}>
      <td><Checkbox label={'覆盖 '+d.instance} checked={d.selected} onChange={v=>toggleDiff(d.key,v)}/></td>
      <td>{d.instance}</td>
      <td>{d.current===null||d.current===undefined||d.current===''?'（空白）':String(d.current)} → {String(d.incoming)}</td>
      <td>{d.change==='new'?'新增':d.change==='changed'?'有变化':d.change==='missing'?'未采到':'一致'}</td>
     </tr>)}</tbody>
    </table>
   </>}
   {wizard===3&&seeding&&<>
    <h4>向导 Step 3 · 填入编辑器草稿（而非跳过审查直接覆盖线上版）</h4>
    <p>将所选 {seeding.candidates.filter(c=>c.selected).length} 项填入 v1 草稿。提交后可继续在编辑器调整再发布。</p>
    {seeding.template&&<div className="cluskit-tpl-actions">
     <Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configAssetBindTemplate',{objectRef:seeding.objectRef,templateId:seeding.template!.templateId,templateVersion:seeding.template!.version}),'已绑定到节点。')}>立即绑定到 POD / 节点 ›</Button>
     <Button size="sm" variant="ghost" onClick={()=>{setWizard(null);onClose?.()}}>回对话继续原任务立项 ›</Button>
    </div>}
   </>}
  </TplModal>}

  {importOpen&&<TplModal title="导入历史实测性能基准" shortcutModal="cluskit-tpl-import" busy={busy} onClose={()=>setImportOpen(false)} footer={
   <div className="cluskit-tpl-modal-footer">
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setImportOpen(false)}>关闭</Button>
    <div className="cluskit-tpl-modal-footer-right">
     <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>void loadHistory()}>列出历史达标压测运行</Button>
    </div>
   </div>
  }>
   {notices}
   <label className="cluskit-tpl-field"><span>安全裕度</span><DshSelect label="导入安全裕度" value={margin} options={[{value:'100',label:'100%'},{value:'95',label:'95%'},{value:'90',label:'90%'}]} onChange={v=>{setMargin(v);setHistory(null)}}/></label>
   {history&&<ul className="cluskit-tpl-history" aria-label="历史达标压测运行">
    {history.length===0&&<li>暂无历史达标压测</li>}
    {history.map(h=><li key={h.operationId}><span>{h.label} · {h.objectRef}</span><Button size="sm" variant="outline" disabled={locked} onClick={()=>applyPerformance(h.items,h.label)}>一键回填 performanceBaseline</Button></li>)}
   </ul>}
  </TplModal>}
 </section>
}
