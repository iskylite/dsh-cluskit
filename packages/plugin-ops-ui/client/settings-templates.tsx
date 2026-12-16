import {useCallback,useEffect,useRef,useState} from 'react'
import {Button,Checkbox,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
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
const emptyDefinition={schema:'cluskit2-config-baseline/v1',entries:[]}
const errText=(e:unknown)=>e instanceof Error?e.message:'请求未返回确认，请重试。'

/** 设置 → Cluskit 运维 → 第 5 子页「基线与组合模板」：全部数据来自 ops.db 的 Typert RPC。 */
export function TemplatesSettings({call,seedObjectRef,draftRef,quarantined,onClose}:{call:TemplatesCall;seedObjectRef?:string|null;draftRef?:DraftRef|null;quarantined?:boolean;onClose?:()=>void}){
 const [state,setState]=useState<State|null>(null)
 const [error,setError]=useState(''),[note,setNote]=useState(''),[busy,setBusy]=useState(false)
 const [edit,setEdit]=useState<{kind:'baseline'|'template';specId?:string;templateId?:string;version?:number;isNew?:boolean}|null>(null)
 const [draftName,setDraftName]=useState(''),[draftDesc,setDraftDesc]=useState(''),[draftDef,setDraftDef]=useState('')
 const [wizard,setWizard]=useState<1|2|3|null>(null),[nodeRef,setNodeRef]=useState(''),[margin,setMargin]=useState('95')
 const [domains,setDomains]=useState({outband:true,inband:true})
 const [seeding,setSeeding]=useState<{objectRef:string;sampledAt:number;source:string;candidates:SeedingCandidate[];anomalies:SeedingCandidate[];diffs?:DraftDiff[];template?:Template;baseline?:Baseline}|null>(null)
 const [stepFilter,setStepFilter]=useState<'all'|'changed'|'missing'|'blank'>('all')
 const [jsonView,setJsonView]=useState(false),[history,setHistory]=useState<HistoryRun[]|null>(null),[openedDraft,setOpenedDraft]=useState('')
 const reloadedDraftRef=useRef('')
 const [importOpen,setImportOpen]=useState(false),[importText,setImportText]=useState(''),[importResult,setImportResult]=useState<{items:{metric:string;baseline:number;threshold:number;marginPct:number;unit:string;source:string}[];marginPct:number}|null>(null)
 const reload=useCallback(async()=>{try{setState(await call<State>('cluskit.ui/configTemplatesState',{}))}catch(e){setError(errText(e))}},[call])
 useEffect(()=>{void reload()},[reload])
 useEffect(()=>{if(seedObjectRef){setNodeRef(seedObjectRef);setWizard(1)}},[seedObjectRef])
 const run=async<T=unknown>(fn:()=>Promise<T>,ok?:string):Promise<T|undefined>=>{setBusy(true);setError('');setNote('');try{const r=await fn();if(ok)setNote(ok);await reload();return r}catch(e){setError(errText(e));return undefined}finally{setBusy(false)}}
 const beginEditBaseline=(b:Baseline)=>{setEdit({kind:'baseline',specId:b.specId,version:b.version});setDraftName(b.name);setDraftDesc(b.description);setDraftDef(JSON.stringify(b.definition,null,2))}
 const beginNewBaseline=()=>{setEdit({kind:'baseline',isNew:true});setDraftName('');setDraftDesc('');setDraftDef(JSON.stringify(emptyDefinition,null,2))}
 const beginEditTemplate=(t:Template)=>{setEdit({kind:'template',templateId:t.templateId,version:t.version});setDraftName(t.name);setDraftDesc(t.description);setDraftDef(JSON.stringify({configBaselineSpecId:t.configBaselineSpecId,configBaselineVersion:t.configBaselineVersion,performanceBaseline:t.performanceBaseline,switches:t.switches},null,2))}
 useEffect(()=>{if(!draftRef||!state)return;const key=draftRef.specId+':'+draftRef.version;if(openedDraft===key)return;const b=state.baselines.find(x=>x.specId===draftRef.specId&&x.version===draftRef.version);if(b){beginEditBaseline(b);setOpenedDraft(key)}else if(reloadedDraftRef.current!==key){reloadedDraftRef.current=key;void reload()}},[draftRef,state,openedDraft,reload])
 const saveDraft=()=>{if(!edit)return;void run(async()=>{if(edit.kind==='baseline'){let definition;try{definition=JSON.parse(draftDef)}catch{throw Error('定义必须是合法 JSON')}if(edit.isNew){const saved=await call<Baseline>('cluskit.ui/configBaselineSaveDraft',{name:draftName,description:draftDesc,definition});setEdit({kind:'baseline',specId:saved.specId,version:saved.version});return saved}return call('cluskit.ui/configBaselineUpdateDraft',{specId:edit.specId,version:edit.version,name:draftName,description:draftDesc,definition})}let extra;try{extra=JSON.parse(draftDef)}catch{throw Error('定义必须是合法 JSON')}if(edit.isNew){const saved=await call<Template>('cluskit.ui/configTemplateSaveDraft',{name:draftName,description:draftDesc,...extra});setEdit({kind:'template',templateId:saved.templateId,version:saved.version});return saved}return call('cluskit.ui/configTemplateUpdateDraft',{templateId:edit.templateId,version:edit.version,name:draftName,description:draftDesc,...extra})},'草稿已保存。')}
 if(!state)return <section data-testid="cluskit-settings-templates" className="cluskit-templates" aria-label="基线与组合模板"><p role="status">{error||'正在读取配置基线…'}</p></section>
 const locked=busy||quarantined===true
 const selNode=nodeRef||state.nodeCandidates[0]?.objectRef||''
 const bList=state.baselines,tList=state.templates
 const allDiffs=seeding?.diffs??[]
 const visibleDiffs=allDiffs.filter(d=>stepFilter==='all'||(stepFilter==='changed'?d.change==='changed'||d.change==='new':stepFilter==='missing'?d.change==='missing':d.change==='new'))
 const toggleDiff=(key:string,on:boolean)=>setSeeding(s=>s?{...s,diffs:(s.diffs??[]).map(d=>d.key===key?{...d,selected:on}:d),candidates:s.candidates.map(c=>c.instance===key?{...c,selected:on}:c)}:s)
 const parseDef=():AnyRecord=>{try{const o=JSON.parse(draftDef);return o&&typeof o==='object'&&!Array.isArray(o)?o as AnyRecord:{}}catch{return {}}}
 const entries=Array.isArray(parseDef().entries)?parseDef().entries as AnyRecord[]:[]
 const cat=state.catalog??[]
 const setEntries=(next:AnyRecord[])=>setDraftDef(JSON.stringify({...parseDef(),schema:'cluskit2-config-baseline/v1',entries:next},null,2))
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
 const applyPerformance=(items:readonly unknown[],sourceLabel:string)=>{if(!edit||edit.kind!=='template'){setError('请先打开或新建组合模板草稿，再应用性能基准。');return}const o=parseDef();o.performanceBaseline={...(o.performanceBaseline&&typeof o.performanceBaseline==='object'&&!Array.isArray(o.performanceBaseline)?o.performanceBaseline as AnyRecord:{}),items,marginPct:Number(margin),source:sourceLabel};setDraftDef(JSON.stringify(o,null,2));setNote('已应用到当前组合模板草稿（尚未保存，请点保存草稿）。')}
 const loadHistory=async()=>{try{const h=await call<HistoryRun[]>('cluskit.ui/configPerformanceHistory',{...(selNode?{objectRef:selNode}:{}),marginPct:Number(margin)});setHistory(h)}catch(e){setError(errText(e))}}
 return <section data-testid="cluskit-settings-templates" className="cluskit-templates" aria-label="基线与组合模板">
  <div className="cluskit-templates-default-stages" aria-label="全局默认阶段开关"><strong>全局默认阶段开关</strong>{([['outband','带外固件 / SNMPTrap / NTP'],['inband','带内配置'],['benchmark','性能压测']] as const).map(([k,label])=><Checkbox key={k} label={label} checked={state.defaultStageSwitches?.[k]===true} disabled={locked} onChange={v=>void run(()=>call('cluskit.ui/configStageDefaultsSave',{outband:state.defaultStageSwitches?.outband??true,inband:state.defaultStageSwitches?.inband??true,benchmark:state.defaultStageSwitches?.benchmark??true,[k]:v}),'已保存全局默认阶段开关。')}/>)}</div>
  {error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
  <div className="cluskit-templates-grid">
   <div>
    <div className="cluskit-templates-head"><h3>1. 配置基线清单（带外 + 带内支持项）</h3><Button size="sm" variant="outline" disabled={locked} onClick={beginNewBaseline}>+ 新建配置基线</Button></div>
    <ul className="cluskit-templates-list">{bList.map(b=><li key={b.specId+':'+b.version}>
     <div><strong>{b.name} · v{b.version}</strong>{b.isDefault&&<Tag>全局默认</Tag>} <Tag>{b.status}</Tag></div>
     <p>{b.description||'共 '+b.definition.entries.length+' 项'}</p>
     <div className="cluskit-templates-actions">
      <Button size="sm" variant="ghost" disabled={busy||quarantined} onClick={()=>beginEditBaseline(b)}>编辑</Button>
      <Button size="sm" variant="ghost" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSaveDraft',{specId:b.specId,name:b.name,description:b.description,definition:b.definition,baseVersion:b.version}),'已创建新草稿版本。')}>新版本</Button>
      <Button size="sm" variant="ghost" disabled={locked||b.status!=='published'} onClick={()=>void run(()=>call('cluskit.ui/configBaselineSetDefault',{specId:b.specId,version:b.version}),'已设为默认基线。')}>设默认</Button>
     </div>
    </li>)}</ul>
   </div>
   <div>
    <div className="cluskit-templates-head"><h3>2. 调试组合模板清单（配置基线 × 性能基准）</h3><Button size="sm" variant="outline" disabled={locked} onClick={()=>{setEdit({kind:'template',isNew:true});setDraftName('');setDraftDesc('');setDraftDef(JSON.stringify({configBaselineSpecId:bList.find(x=>x.isDefault)?.specId??bList[0]?.specId??'',configBaselineVersion:bList.find(x=>x.isDefault)?.version??1,performanceBaseline:{},switches:{}},null,2))}}>+ 新建组合模板</Button></div>
    <ul className="cluskit-templates-list">{tList.map(t=><li key={t.templateId+':'+t.version}>
     <div><strong>{t.name} · v{t.version}</strong>{t.isDefault&&<Tag>全局默认</Tag>} <Tag>{t.status}</Tag></div>
     <p>配置基线：{t.configBaselineSpecId} v{t.configBaselineVersion}</p>
     <div className="cluskit-templates-actions"><Button size="sm" variant="ghost" disabled={busy||quarantined} onClick={()=>beginEditTemplate(t)}>编辑</Button><Button size="sm" variant="ghost" disabled={locked||t.status!=='published'} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSetDefault',{templateId:t.templateId,version:t.version}),'已设为默认组合模板。')}>设默认</Button><Button size="sm" variant="ghost" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplateSaveDraft',{templateId:t.templateId,name:t.name,description:t.description,configBaselineSpecId:t.configBaselineSpecId,configBaselineVersion:t.configBaselineVersion,performanceBaseline:t.performanceBaseline,switches:t.switches}),'已创建新草稿版本。')}>新版本</Button></div>
    </li>)}</ul>
   </div>
  </div>
  {edit&&<div className="cluskit-templates-editor">
   <h3>{edit.kind==='baseline'?'编辑配置基线':'编辑组合模板'}</h3>
   <label>名称<SettingsInput aria-label="名称" value={draftName} onChange={e=>setDraftName(e.target.value)}/></label>
   <label>说明<SettingsInput aria-label="说明" value={draftDesc} onChange={e=>setDraftDesc(e.target.value)}/></label>
   {edit.kind==='baseline'&&<div className="cluskit-templates-mode"><Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>setJsonView(v=>!v)}>{jsonView?'切换结构化表单视图':'切换 JSON 源码视图'}</Button></div>}
   {edit.kind==='baseline'&&!jsonView&&<div className="cluskit-templates-structured" aria-label="结构化配置条目">
    <h4>结构化配置条目（{entries.length}）</h4>
    {entries.map((e,i)=>{const c=cat.find(x=>x.instance===String(e.instance));const domOpts=[{value:'outband',label:'带外 outband'},{value:'inband',label:'带内 inband'}];const instOpts=[...cat.filter(x=>x.domain===String(e.domain)).map(x=>({value:x.instance,label:x.instance+' · '+x.group})),...(cat.some(x=>x.domain===String(e.domain)&&x.instance===String(e.instance))||!e.instance?[]:[{value:String(e.instance),label:String(e.instance)}])];return <div key={i} className="cluskit-templates-entry" data-entry-index={i}>
      <strong>条目 {i+1} · {String(e.instance??'')}</strong>
      <label>域 <DshSelect label={'条目 '+i+' 域'} value={String(e.domain)} options={domOpts} disabled={locked} onChange={v=>updateEntry(i,{domain:v})}/></label>
      <label>实例 <DshSelect label={'条目 '+i+' 实例'} value={String(e.instance)} options={instOpts} disabled={locked} onChange={v=>chooseInstance(i,v)}/></label>
      <Tag>{e.capability==='check_only'?'check_only · 仅检查':'updatable · 支持更新'}</Tag><Tag>{e.postaction==='REBOOT'?'REBOOT':'NONE'}</Tag>
      {c?.fields.map(f=>{const single=(c.fields.length??0)===1;const v=wantOf(e,f,single);if(f.type==='enum'&&f.enumValues?.length)return <label key={f.name}><span>{f.name}</span><DshSelect label={f.name} value={String(v??'')} options={[...f.enumValues.map(x=>({value:x,label:x})),...(v!==undefined&&v!==null&&v!==''&&!f.enumValues.includes(String(v))?[{value:String(v),label:String(v)}]:[])]} disabled={locked} onChange={x=>setWant(i,e,f,x)}/></label>;if(f.type==='bool')return <Checkbox key={f.name} label={f.name} checked={v===true} disabled={locked} onChange={x=>setWant(i,e,f,x)}/>;if(f.type==='list'&&f.enumValues?.length){const cur=Array.isArray(v)?v.map(String):typeof v==='string'&&v?v.split(',').map(s=>s.trim()).filter(Boolean):[];return <fieldset key={f.name}><legend>{f.name}</legend>{f.enumValues.map(opt=><Checkbox key={opt} label={opt} checked={cur.includes(opt)} disabled={locked} onChange={on=>setWant(i,e,f,on?[...cur,opt]:cur.filter(x=>x!==opt))}/>)}</fieldset>}return <label key={f.name}><span>{f.name}</span><SettingsInput aria-label={'条目 '+i+' '+f.name+' want'} value={Array.isArray(v)?v.join(', '):typeof v==='string'||typeof v==='number'?String(v):v===undefined||v===null?'':JSON.stringify(v)} onChange={x=>{const raw=x.target.value;if(f.type==='int')setWant(i,e,f,raw===''?'':Number(raw));else if(f.type==='list'){try{const p=JSON.parse(raw);if(Array.isArray(p)){setWant(i,e,f,p);return}}catch{}setWant(i,e,f,raw.split(',').map(s=>s.trim()).filter(Boolean))}else if(f.type==='hash'){try{const p=JSON.parse(raw);if(p&&typeof p==='object'&&!Array.isArray(p)){setWant(i,e,f,p);return}}catch{}setWant(i,e,f,raw)}else setWant(i,e,f,raw)}}/></label>})}
      {!c&&<label>want <SettingsInput aria-label={'条目 '+i+' want'} value={typeof e.want==='string'?e.want:JSON.stringify(e.want??'')} onChange={x=>updateEntry(i,{want:x.target.value})}/></label>}
      <Button size="sm" variant="ghost" disabled={locked} onClick={()=>removeEntry(i)}>删除条目</Button>
    </div>})}
    <Button size="sm" variant="outline" disabled={locked} onClick={addEntry}>+ 添加基线条目</Button>
   </div>}
   <label>定义（JSON）<SettingsTextarea aria-label="定义 JSON" value={draftDef} onChange={e=>setDraftDef(e.target.value)} rows={10}/></label>
   <Button size="sm" variant="outline" disabled={locked} onClick={saveDraft}>保存草稿</Button>{' '}
   {edit.kind==='baseline'&&edit.version!==undefined&&<Button size="sm" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configBaselinePublish',{specId:edit.specId,version:edit.version}),'已发布基线新版本。')}>发布基线新版本</Button>}
   {edit.kind==='template'&&edit.version!==undefined&&<Button size="sm" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configTemplatePublish',{templateId:edit.templateId,version:edit.version}),'已发布组合模板新版本。')}>发布组合模板</Button>}
   <Button size="sm" variant="ghost" onClick={()=>setEdit(null)}>关闭编辑器</Button>
  </div>}
  <div className="cluskit-templates-wizard-entry">
   <h4>采集回填向导（选源 → 差异对比勾选 → 填入草稿，详见 31 号图）</h4>
   <Button size="sm" variant="outline" disabled={locked} onClick={()=>setWizard(1)}>从节点采集回填向导…</Button>{' '}<Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>setImportOpen(v=>!v)}>导入历史实测/预设向导…</Button>
  </div>
  {importOpen&&<div className="cluskit-templates-import" aria-label="历史实测/预设导入">
   <h4>导入历史实测 / hpc.efficiency.yaml 性能基准</h4>
   <label>hpc.efficiency 文本<SettingsTextarea aria-label="hpc.efficiency 文本" value={importText} onChange={e=>setImportText(e.target.value)} rows={5}/></label>
   <label>安全裕度：<DshSelect label="导入安全裕度" value={margin} options={[{value:'100',label:'100%'},{value:'95',label:'95%'},{value:'90',label:'90%'}]} onChange={v=>{setMargin(v);setHistory(null)}}/></label>
   <Button size="sm" disabled={busy||quarantined||!importText.trim()} onClick={()=>void run(async()=>{const r=await call<typeof importResult>('cluskit.ui/configImportHpcEfficiency',{text:importText,marginPct:Number(margin)});setImportResult(r)},'已提取性能基准。')}>提取性能基准</Button>
   {importResult&&<p role="status">已提取 {importResult.items.length} 项：{importResult.items.map(x=>x.metric+' '+x.threshold).join('、')}</p>}
   {importResult&&<Button size="sm" variant="outline" disabled={locked} onClick={()=>applyPerformance(importResult.items,'hpc.efficiency.yaml')}>应用提取项到当前组合模板草稿</Button>}
   <Button size="sm" variant="outline" disabled={busy||quarantined} onClick={()=>void loadHistory()}>列出历史达标压测运行</Button>
   {history&&<ul aria-label="历史达标压测运行">
    {history.length===0&&<li>暂无历史达标压测</li>}
    {history.map(h=><li key={h.operationId}>{h.label} · {h.objectRef} <Button size="sm" variant="outline" disabled={locked} onClick={()=>applyPerformance(h.items,h.label)}>一键回填 performanceBaseline</Button></li>)}
   </ul>}
  </div>}
  {wizard!==null&&<div className="cluskit-templates-wizard" aria-label="采集回填向导">
   <ol className="cluskit-templates-steps"><li aria-current={wizard===1}>1. 选样本源与范围</li><li aria-current={wizard===2}>2. 实测差异对比与勾选</li><li aria-current={wizard===3}>3. 填入草稿微调发布</li></ol>
   {wizard===1&&<div>
    <h4>向导 Step 1 · 选择采集源、采集域与性能基准数据源</h4>
    <label>指定节点：<DshSelect label="配置采集标杆节点" value={selNode} options={state.nodeCandidates.map(c=>({value:c.objectRef,label:c.displayName+'（'+c.state+' · '+c.health+'）'}))} onChange={setNodeRef}/></label>
    <fieldset><legend>采集域</legend><Checkbox label="采集带外配置（bmc_snmptrap/ntp）" checked={domains.outband} onChange={v=>setDomains({...domains,outband:v})}/><Checkbox label="采集带内支持项" checked={domains.inband} onChange={v=>setDomains({...domains,inband:v})}/></fieldset>
    <label>阈值系数：<DshSelect label="阈值系数" value={margin} options={[{value:'100',label:'100% 保持原值'},{value:'95',label:'95% 安全裕度'},{value:'90',label:'90% 安全裕度'}]} onChange={setMargin}/></label>
    <Button size="sm" disabled={busy||quarantined||!selNode} onClick={()=>void run(async()=>{setNodeRef(selNode);let draft:any;if(edit?.kind==='baseline'){try{const o=JSON.parse(draftDef);if(o&&Array.isArray(o.entries))draft=o}catch{}}const raw=await call<NonNullable<typeof seeding>>('cluskit.ui/configSeedingDraft',{objectRef:selNode,...(draft?{draft}:{})});const pickedSet=new Set((raw.diffs??[]).filter(x=>x.selected).map(x=>x.key));setSeeding({...raw,candidates:raw.candidates.map(c=>({...c,selected:pickedSet.has(c.instance)}))});setWizard(2)})}>开始只读采集</Button>
   </div>}
   {wizard===2&&seeding&&<div>
    <h4>向导 Step 2 · 采回数据与当前草稿差异对比（人工勾选需要覆盖/填入的项）</h4>
    <p>采样时间：{new Date(seeding.sampledAt).toLocaleString('zh-CN',{hour12:false})} · 来源：{seeding.source} · 共 {seeding.candidates.length} 项，异常 {seeding.anomalies.length} 项（异常项默认未勾选）</p>
    <div className="cluskit-templates-filters">{[['all','全部'],['changed','有变化'],['missing','未采到'],['blank','仅勾选空白与新增项']] .map(([v,l])=><Button key={v} size="sm" variant={stepFilter===v?'primary':'outline'} onClick={()=>{if(v==='blank')setSeeding(s=>s?{...s,diffs:(s.diffs??[]).map(d=>({...d,selected:d.change==='new'})),candidates:s.candidates.map(c=>{const x=(s.diffs??[]).find(d=>d.key===c.instance);return {...c,selected:!!x&&x.change==='new'}})}:s);setStepFilter(v as typeof stepFilter)}}>{l}</Button>)}</div>
    <table><thead><tr><th>覆盖</th><th>基线字段 / 测项</th><th>当前草稿原值 → 本次采回/提取值</th><th>变化</th></tr></thead>
    <tbody>{visibleDiffs.map(d=><tr key={d.key}><td><Checkbox label={'覆盖 '+d.instance} checked={d.selected} onChange={v=>toggleDiff(d.key,v)}/></td><td>{d.instance}</td><td>{d.current===null||d.current===undefined||d.current===''?'（空白）':String(d.current)} → {String(d.incoming)}</td><td>{d.change==='new'?'新增':d.change==='changed'?'有变化':d.change==='missing'?'未采到':'一致'}</td></tr>)}</tbody></table>
    <Button size="sm" variant="ghost" onClick={()=>setWizard(1)}>上一步</Button>{' '}<Button size="sm" onClick={()=>setWizard(3)}>下一步：填入草稿</Button>
   </div>}
   {wizard===3&&seeding&&<div>
    <h4>向导 Step 3 · 填入编辑器草稿（而非跳过审查直接覆盖线上版）</h4>
    <p>将所选 {seeding.candidates.filter(c=>c.selected).length} 项填入 v1 草稿。提交后可继续在编辑器调整再发布。</p>
    <Button size="sm" variant="ghost" onClick={()=>setWizard(2)}>上一步</Button>{' '}
    <Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(async()=>{const r=await call<{baseline:Baseline;template:Template}>('cluskit.ui/configSeedingCommit',{name:'标杆采集基线',objectRef:seeding.objectRef,candidates:seeding.candidates,publish:false,marginPct:Number(margin)});setSeeding({...seeding,...r});beginEditBaseline(r.baseline);setJsonView(false)},'已存草稿，可在编辑器继续精修。')}>存草稿并去设置精修 ›</Button>{' '}
    <Button size="sm" disabled={locked} onClick={()=>void run(async()=>{const r=await call<{baseline:Baseline;template:Template}>('cluskit.ui/configSeedingCommit',{name:'标杆采集基线',objectRef:seeding.objectRef,candidates:seeding.candidates,publish:true,marginPct:Number(margin)});setSeeding({...seeding,...r})},'已生成基线与组合模板 v1。')}>确认生成基线与组合模板 v1</Button>
   </div>}
   {seeding?.template&&<div className="cluskit-templates-actions"><Button size="sm" variant="outline" disabled={locked} onClick={()=>void run(()=>call('cluskit.ui/configAssetBindTemplate',{objectRef:seeding.objectRef,templateId:seeding.template!.templateId,templateVersion:seeding.template!.version}),'已绑定到节点。')}>立即绑定到 POD / 节点 ›</Button><Button size="sm" variant="ghost" onClick={()=>{setWizard(null);onClose?.()}}>回对话继续原任务立项 ›</Button></div>}
   <Button size="sm" variant="ghost" onClick={()=>setWizard(null)}>取消</Button>
  </div>}
 </section>
}
