import {useCallback,useEffect,useId,useRef,useState,type ReactNode} from 'react'
import {Button,Checkbox,Modal,SegmentedControl,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsInput,SettingsTextarea} from './settings-controls.tsx'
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
 const [importOpen,setImportOpen]=useState(false),[importText,setImportText]=useState(''),[importResult,setImportResult]=useState<{items:{metric:string;baseline:number;threshold:number;marginPct:number;unit:string;source:string}[];marginPct:number}|null>(null)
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
  setJsonView(false)
 }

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
 const tplPerfItems=Array.isArray((defObj.performanceBaseline as AnyRecord|undefined)?.items)?((defObj.performanceBaseline as AnyRecord).items as unknown[]).length:0
 const notices=<>{error&&<p className="cluskit-tpl-alert" role="alert">{error}</p>}{note&&<p className="cluskit-tpl-status" role="status">{note}</p>}</>

 const editorTitle=edit?(edit.kind==='baseline'?(edit.isNew?'新建配置基线':'编辑配置基线'+(draftName?' · '+draftName:'')):(edit.isNew?'新建调试组合模板':'编辑组合模板'+(draftName?' · '+draftName:''))):''

 return <section data-testid="cluskit-settings-templates" className="cluskit-tpl" aria-label="基线与组合模板">
  {notices}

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

  <section className="cluskit-tpl-group" aria-label="采集回填与历史导入">
   <div className="cluskit-tpl-banner">
    <div>
     <strong>采集回填与历史导入</strong>
     <p>从标杆节点只读采集配置填充基线，或导入历史达标压测与预设基准。</p>
    </div>
    <div className="cluskit-tpl-banner-actions">
     <Button size="sm" variant="outline" disabled={locked} onClick={()=>setWizard(1)}>从节点采集…</Button>
     <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>setImportOpen(true)}>导入实测/预设…</Button>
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
   {bList.length===0?<p className="cluskit-tpl-empty">尚无配置基线。点击右上角「+ 新建配置基线」或上方「从节点采集…」创建首版基线。</p>:
    <ul className="cluskit-tpl-list">{bList.map(b=><li key={b.specId+':'+b.version} className="cluskit-tpl-card">
     <div className="cluskit-tpl-card-head">
      <div className="cluskit-tpl-card-title">
       <strong>{b.name} · v{b.version}</strong>
       {statusTag(b.status)}
       {b.isDefault&&<Tag tone="info">全局默认</Tag>}
      </div>
      <div className="cluskit-tpl-actions">
       <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>beginEditBaseline(b)}>编辑</Button>
       <Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSaveDraft',{specId:b.specId,name:b.name,description:b.description,definition:b.definition,baseVersion:b.version}),'已创建新草稿版本。')}>新版本</Button>
       <Button size="sm" variant="outline" disabled={locked||b.status!=='published'||b.isDefault} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSetDefault',{specId:b.specId,version:b.version}),'已设为默认基线。')}>{b.isDefault?'默认':'设默认'}</Button>
      </div>
     </div>
     <p className="cluskit-tpl-card-meta">{b.description||'共 '+b.definition.entries.length+' 项配置条目'}</p>
    </li>)}</ul>}
  </section>

  <section className="cluskit-tpl-group" aria-label="调试组合模板">
   <header className="cluskit-tpl-header">
    <div>
     <h3>调试组合模板</h3>
     <p>组合配置基线、性能基准与阶段策略，供任务立项或资产绑定选用。</p>
    </div>
    <Button size="sm" variant="primary" disabled={locked} onClick={()=>beginNewTemplate(bList)}>+ 新建组合模板</Button>
   </header>
   {tList.length===0?<p className="cluskit-tpl-empty">尚无调试组合模板。可先创建配置基线，再点击右上角「+ 新建组合模板」或通过节点采集一键生成。</p>:
    <ul className="cluskit-tpl-list">{tList.map(t=>{
     const perf=t.performanceBaseline as AnyRecord|undefined
     const perfCount=Array.isArray(perf?.items)?perf.items.length:0
     return <li key={t.templateId+':'+t.version} className="cluskit-tpl-card">
      <div className="cluskit-tpl-card-head">
       <div className="cluskit-tpl-card-title">
        <strong>{t.name} · v{t.version}</strong>
        {statusTag(t.status)}
        {t.isDefault&&<Tag tone="info">全局默认</Tag>}
       </div>
       <div className="cluskit-tpl-actions">
        <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>beginEditTemplate(t)}>编辑</Button>
        <Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSaveDraft',{templateId:t.templateId,name:t.name,description:t.description,configBaselineSpecId:t.configBaselineSpecId,configBaselineVersion:t.configBaselineVersion,performanceBaseline:t.performanceBaseline,switches:t.switches}),'已创建新草稿版本。')}>新版本</Button>
        <Button size="sm" variant="outline" disabled={locked||t.status!=='published'||t.isDefault} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSetDefault',{templateId:t.templateId,version:t.version}),'已设为默认组合模板。')}>{t.isDefault?'默认':'设默认'}</Button>
       </div>
      </div>
      <p className="cluskit-tpl-card-meta">配置基线：{baselineName(t.configBaselineSpecId)} v{t.configBaselineVersion}{perfCount>0?` · 性能基准：${perfCount} 项（${Number(perf?.marginPct??100)}% 裕度）`:''}{t.description?` · ${t.description}`:''}</p>
     </li>
    })}</ul>}
  </section>

  {edit&&<TplModal title={editorTitle} shortcutModal="cluskit-tpl-editor" busy={busy} onClose={()=>setEdit(null)} footer={
   <div className="cluskit-tpl-modal-footer">
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setEdit(null)}>取消</Button>
    <div className="cluskit-tpl-modal-footer-right">
     <Button size="sm" variant="outline" disabled={locked} onClick={saveDraft}>保存草稿</Button>
     {edit.kind==='baseline'&&edit.version!==undefined&&<Button size="sm" variant="primary" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselinePublish',{specId:edit.specId,version:edit.version}),'已发布基线新版本。')}>发布基线新版本</Button>}
     {edit.kind==='template'&&edit.version!==undefined&&<Button size="sm" variant="primary" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplatePublish',{templateId:edit.templateId,version:edit.version}),'已发布组合模板新版本。')}>发布组合模板</Button>}
    </div>
   </div>
  }>
   {notices}
   <div className="cluskit-tpl-two">
    <label className="cluskit-tpl-field"><span>名称</span><SettingsInput aria-label="名称" value={draftName} onChange={e=>setDraftName(e.target.value)}/></label>
    <label className="cluskit-tpl-field"><span>说明</span><SettingsInput aria-label="说明" value={draftDesc} onChange={e=>setDraftDesc(e.target.value)}/></label>
   </div>
   <div className="cluskit-tpl-toolbar">
    <SegmentedControl id={modeSwitchId} label="编辑视图模式" value={jsonView?'json':'form'} onChange={v=>setJsonView(v==='json')}
     options={edit.kind==='baseline'
      ?[{value:'form',label:`结构化表单 (${entries.length})`},{value:'json',label:'JSON 源码'}]
      :[{value:'form',label:'基础配置与开关'},{value:'json',label:'JSON 源码'}]}/>
    {edit.kind==='baseline'&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>setWizard(1)}>从节点采集填充草稿…</Button>}
    {edit.kind==='template'&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>setImportOpen(true)}>导入性能基准…</Button>}
   </div>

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
        <Tag tone={e.postaction==='REBOOT'?'warning':'quiet'}>{e.postaction==='REBOOT'?'REBOOT':'NONE'}</Tag>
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

   {edit.kind==='template'&&!jsonView&&<div className="cluskit-tpl-structured">
    <label className="cluskit-tpl-field">
     <span>绑定配置基线</span>
     <DshSelect label="绑定配置基线" value={String(defObj.configBaselineSpecId??'')+':'+String(defObj.configBaselineVersion??1)}
      options={bList.map(b=>({value:b.specId+':'+b.version,label:`${b.name} · v${b.version}${b.isDefault?'（默认）':''}`}))}
      disabled={locked} onChange={v=>{const [specId,ver]=v.split(':');patchDef({configBaselineSpecId:specId,configBaselineVersion:Number(ver)||1})}}/>
    </label>
    <fieldset className="cluskit-tpl-wizard-fieldset"><legend>默认阶段开关</legend>
     {stageItems.map(([k,label])=><Checkbox key={k} label={label} checked={tplSwitches[k]!==false} disabled={locked} onChange={v=>patchDef({switches:{...tplSwitches,[k]:v}})}/>)}
    </fieldset>
    <p className="cluskit-tpl-note">当前已关联性能基准项：{tplPerfItems} 项。可点击上方「导入性能基准…」从历史压测或 `hpc.efficiency.yaml` 回填。</p>
   </div>}

   {jsonView&&<label className="cluskit-tpl-field"><span>定义（JSON）</span><SettingsTextarea aria-label="定义 JSON" value={draftDef} onChange={e=>setDraftDef(e.target.value)} rows={12}/></label>}
  </TplModal>}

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

  {importOpen&&<TplModal title="导入历史实测 / hpc.efficiency.yaml 性能基准" shortcutModal="cluskit-tpl-import" busy={busy} onClose={()=>setImportOpen(false)} footer={
   <div className="cluskit-tpl-modal-footer">
    <Button size="sm" variant="ghost" disabled={busy} onClick={()=>setImportOpen(false)}>关闭</Button>
    <div className="cluskit-tpl-modal-footer-right">
     <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>void loadHistory()}>列出历史达标压测运行</Button>
     <Button size="sm" variant="primary" disabled={busy||quarantined||!importText.trim()} onClick={()=>void run(async()=>{const r=await call<typeof importResult>('cluskit.ui/configImportHpcEfficiency',{text:importText,marginPct:Number(margin)});setImportResult(r)},'已提取性能基准。')}>提取性能基准</Button>
    </div>
   </div>
  }>
   {notices}
   <label className="cluskit-tpl-field"><span>hpc.efficiency 文本</span><SettingsTextarea aria-label="hpc.efficiency 文本" value={importText} onChange={e=>setImportText(e.target.value)} rows={6}/></label>
   <label className="cluskit-tpl-field"><span>安全裕度</span><DshSelect label="导入安全裕度" value={margin} options={[{value:'100',label:'100%'},{value:'95',label:'95%'},{value:'90',label:'90%'}]} onChange={v=>{setMargin(v);setHistory(null)}}/></label>
   {importResult&&<div className="cluskit-tpl-status" role="status">
    <div>已提取 {importResult.items.length} 项：{importResult.items.map(x=>x.metric+' '+x.threshold).join('、')}</div>
    <div className="cluskit-tpl-actions"><Button size="sm" variant="outline" disabled={locked} onClick={()=>applyPerformance(importResult.items,'hpc.efficiency.yaml')}>应用提取项到当前组合模板草稿</Button></div>
   </div>}
   {history&&<ul className="cluskit-tpl-history" aria-label="历史达标压测运行">
    {history.length===0&&<li>暂无历史达标压测</li>}
    {history.map(h=><li key={h.operationId}><span>{h.label} · {h.objectRef}</span><Button size="sm" variant="outline" disabled={locked} onClick={()=>applyPerformance(h.items,h.label)}>一键回填 performanceBaseline</Button></li>)}
   </ul>}
  </TplModal>}
 </section>
}
