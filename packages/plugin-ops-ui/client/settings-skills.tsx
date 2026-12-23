import {useEffect,useLayoutEffect,useId,useRef,useState,type ReactNode,type FormEvent} from 'react'
import type {SkillFileMeta,SkillRef} from '../../plugin-rsi-eval/src/skill-import.ts'
import type {ReplayReport,ReplayProgress} from '../../plugin-rsi-eval/src/replay-eval.ts'
import {
 prepareSkillUpload,skillDisplayBytes,skillError,skillScopes,skillSelections,skillStateLabel,skillTextBlocks,
 type PreparedUpload,type SkillImportPreview,type SkillStored,type UploadKind,
} from './settings-skills-model.ts'
import {Button,Checkbox,CodeBlock,DiffBlock,type DiffBlockLabels,useClipboardCopy,SegmentedControl,IconCheckOutlineRegular,IconPlusOutlineRegular,IconTreeCornerRegular,Modal as DshModal,Tag} from '@deepseek-ai/dsh-client-ui-primitives'
import {DshSelect} from './dsh-select.tsx'
import {SettingsDisclosure,SettingsInput,SettingsTextarea} from './settings-controls.tsx'
import {OpsDataTable,type OpsTableColumn} from './ops-data-table.tsx'
import './settings-skills.css'

export type SkillSettingsCall=<T>(uri:string,input:object,signal?:AbortSignal)=>Promise<T>
export interface SkillSettingsProps {call:SkillSettingsCall;signal?:AbortSignal|undefined;quarantined?:boolean|undefined}
type Shared={call:SkillSettingsCall;signal:AbortSignal|undefined;quarantined:boolean}
type FileView=SkillFileMeta&{encoding:'utf-8'|'base64';content:string}
type BundleDetail=SkillStored&{files:SkillFileMeta[]}
type Candidate={candidateId:string;taskId:string|null;sourceKind:string;summary:string;draftMarkdown:string;status:string}
type Proposal={proposalId:string;importScope?:string;skillId:string;status:string;revision:number;suiteId:string;publishedVersion:number|null}
type ReplayList={candidates:Candidate[];proposals:Proposal[];suites:{suiteId:string;caseCount:number}[]}
type Report={evalBlockedReason?:'ops_physical_wire_unavailable';progress?:ReplayProgress;proposalId:string;reviewDigest:string;evalTarget:string;status:string;revision:number;draftMarkdown:string;report:ReplayReport|null}
type Memory={title:string;memoryId:string;reviewState:string;pinned:boolean}
type SkillComparisonData=ReturnType<typeof import('../../plugin-rsi-eval/src/skill-overlay.ts').skillComparisonIn>
const uri=(method:string)=>'cluskit.rsi/'+method
const bundleKey=(row:SkillRef)=>row.skillId+'@'+row.version
const uploadLabels:Record<UploadKind,string>={document:'SKILL.md 单文件',directory:'单目录',zip:'ZIP 压缩包',batch:'两层目录批量'}
const roles:Record<SkillFileMeta['role'],string>={main:'主文档',reference:'参考文档',asset:'资源',script:'脚本（仅存档）',other:'附带文件'}
const reasons:Record<string,string>={hardware_changed:'关联硬件已更换。',topology_changed:'关联拓扑已变化。',parser_version_changed:'测项的结果解析版本已更新。',parts_replaced:'已记录换件。'}
const short=(sha:string)=>sha.length>16?sha.slice(0,8)+'…'+sha.slice(-6):sha
function localSignal(parent:AbortSignal|undefined,local:AbortSignal){return parent?AbortSignal.any([parent,local]):local}
function skillRef({skillId,version}:SkillRef):SkillRef{return {skillId,version}}
function Notes({value}:{value:string|null}){return value?<p className="cluskit-sk-status" role="status">{value}</p>:null}
function SkillState({value}:{value:SkillStored['reviewState']}){return <Tag tone={value==='active'?'success':value==='stale'?'warning':'neutral'}>{skillStateLabel[value]}</Tag>}
function Modal({title,children,footer,onClose,busy=false}:{title:string;children:ReactNode;footer?:ReactNode;onClose:()=>void;busy?:boolean}){
 return <DshModal open title={title} closeLabel="关闭" className="cluskit-sk-modal" shortcutModal="cluskit-skill"
  contentClassName="cluskit-sk-body" footer={footer} onClose={()=>{if(!busy)onClose()}}>
  {children}
 </DshModal>
}
function inlineText(text:string):ReactNode[]{
 const out:ReactNode[]=[]
 const markers=/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/gu
 let at=0
 for(const m of text.matchAll(markers)){
  if(m.index>at)out.push(text.slice(at,m.index))
  const raw=m[0]
  out.push(raw[0]==='`'?<code key={m.index}>{raw.slice(1,-1)}</code>:raw.startsWith('**')?<strong key={m.index}>{raw.slice(2,-2)}</strong>:<em key={m.index}>{raw.slice(1,-1)}</em>)
  at=m.index+raw.length
 }
 if(at<text.length)out.push(text.slice(at))
 return out
}
const diffLabels:DiffBlockLabels={
 codeLabel:'SKILL.md',wrapLabel:'自动换行',unwrapLabel:'不换行',copy:'复制差异',copied:'已复制',
 collapseAria:'收起差异',expandAria:n=>'展开其余 '+n+' 行差异',collapse:'收起差异',expand:n=>'展开其余 '+n+' 行',
}
export function SkillSource({content}:{content:string}){
 // The native block trims one display LF. Keep all original terminators and
 // copy directly from the archive, never from formatted DOM text.
 const {copied,onCopy}=useClipboardCopy(content)
 return <>
  <Button variant="outline" onClick={onCopy}>{copied?'已复制':'复制原文'}</Button>
  <div data-testid="cluskit-skill-source">
   <CodeBlock code={content+'\n'} diff={false} showHeader={false} copyLabel="复制" copiedLabel="已复制"/>
  </div>
 </>
}
export function SkillComparison({file,prior,version,previous}:{
 file:FileView;prior:FileView|null;version:number;previous:number|undefined
}){
 if(!prior)return <p>正在读取上一版…</p>
 if(!previous||previous>=version||[file,prior].some(f=>f.path!=='SKILL.md'||f.encoding!=='utf-8'))return <p>没有可对照的主文档。</p>
 const oldText=prior.content,newText=file.content
 const terminator=oldText.endsWith('\n')!==newText.endsWith('\n')
 return <>
  <h4>上一版 v{previous} 与当前版 v{version}</h4>
  {oldText===newText?<p>两版原文一致。</p>:<>
   {terminator&&<p>{newText.endsWith('\n')?'当前版增加了末尾换行。':'当前版移除了末尾换行。'}</p>}
   <DiffBlock diffs={[{path:'SKILL.md',oldText,newText}]} labels={diffLabels}/>
  </>}
  <SettingsDisclosure title="对照两版原文"><div className="cluskit-sk-diff">
   <div><h4>上一版 v{previous}</h4><SkillSource content={oldText}/></div>
   <div><h4>当前版 v{version}</h4><SkillSource content={newText}/></div>
  </div></SettingsDisclosure>
 </>
}
// MarkdownText permits network images and live links. Keep this untrusted
// archive inert: text nodes and the native plain code viewer only.
export function Preview({source}:{source:string}){
 return <div className="cluskit-sk-markdown" data-testid="cluskit-skill-inert-preview">
  {skillTextBlocks(source).map((b,i)=>b.kind==='heading'?<div key={i} role="heading" aria-level={Math.min(6,(b.level??1)+2)} className="cluskit-sk-heading">{inlineText(b.text)}</div>
   :b.kind==='code'?<CodeBlock key={i} code={b.text+'\n'} diff={false} copyLabel="复制" copiedLabel="已复制"/>
   :b.kind==='bullet'?<p key={i} className="cluskit-sk-bullet">{inlineText(b.text)}</p>
   :<p key={i}>{inlineText(b.text)}</p>)}
 </div>
}
function ImportDialog({shared,onClose,onDone}:{shared:Shared;onClose:()=>void;onDone:(n:number)=>void}){
 const [kind,setKind]=useState<UploadKind>('document'),[upload,setUpload]=useState<PreparedUpload|null>(null),[busy,setBusy]=useState(false)
 const [preview,setPreview]=useState<SkillImportPreview|null>(null),[checked,setChecked]=useState<string[]>([]),[edit,setEdit]=useState<Record<string,string>>({})
 const [dirty,setDirty]=useState(false),[error,setError]=useState<string|null>(null)
 const input=useRef<HTMLInputElement>(null),change=useRef<AbortController|null>(null)
 const commitKey=useRef<{signature:string;requestKey:string}|null>(null)
 const invalidated=useRef(0),folder=kind==='directory'||kind==='batch'
 useEffect(()=>()=>change.current?.abort(),[])
 function fresh(next:UploadKind){
  invalidated.current++;change.current?.abort();setKind(next);setUpload(null);setPreview(null);setDirty(false);setChecked([]);setEdit({});setError(null);setBusy(false)
 }
 async function choose(files:File[]){
  const gen=++invalidated.current
  change.current?.abort();const controller=new AbortController();change.current=controller
  setUpload(null);setPreview(null);setDirty(false);setChecked([]);setEdit({});setError(null);setBusy(true)
  let msg:string|null=null
  try{
   const value=await prepareSkillUpload(kind,files,localSignal(shared.signal,controller.signal))
   if(gen===invalidated.current)setUpload(value)
  }catch(e){msg=e instanceof TypeError?'所选 SKILL.md 不是有效的 UTF-8 文本。':skillError(e)}
  finally{if(gen===invalidated.current){setBusy(false);setError(msg)}}
 }
 async function preflight(){
  if(!upload||busy)return
  setError(null);setBusy(true)
  try{
   const scopes=preview?skillScopes(edit,preview):undefined
   const response=await shared.call<SkillImportPreview>(uri('previewImport'),{bundlePayload:upload.bundlePayload,...scopes?{scopes}:{}},shared.signal)
   setPreview(response);setDirty(false);setEdit({})
   const available=response.candidates.flatMap(x=>'error'in x?[]:[x])
   // Conflicting candidates are deliberately left unselected for a choice.
   setChecked(available.filter(x=>checked.includes(x.candidatePath)||!preview&&!x.conflicts.length).map(x=>x.candidatePath))
  }catch(e){setError(skillError(e))}
  finally{setBusy(false)}
 }
 const conflict=Boolean(preview?.candidates.some(c=>!('error'in c)&&checked.includes(c.candidatePath)&&c.conflicts.some(x=>checked.includes(x))))
 async function commit(){
  if(!upload||!preview||busy||dirty||conflict||shared.quarantined)return
  setError(null);setBusy(true)
  try{
   const selections=skillSelections(preview,checked),signature=JSON.stringify(selections)
   if(commitKey.current?.signature!==signature)commitKey.current={signature,requestKey:crypto.randomUUID()}
   const r=await shared.call<{drafts:SkillRef[]}>(uri('commitImportDraft'),{bundlePayload:upload.bundlePayload,selections,requestKey:commitKey.current.requestKey},shared.signal)
   onDone(r.drafts.length)
  }catch(e){setError(skillError(e));setDirty(true)}
  finally{setBusy(false)}
 }
 return <Modal title="手动导入 Skill" onClose={onClose} busy={busy} footer={
  <div className="cluskit-sk-footer"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
   <Button variant="outline" disabled={!upload||busy} onClick={()=>void preflight()}>{busy?'处理中…':'批量离线预检'}</Button>
   <Button variant="primary" disabled={!preview||busy||!checked.length||dirty||conflict||shared.quarantined} onClick={()=>void commit()}>确认导入 {checked.length} 个草稿</Button></div>
 }>
   <div className="cluskit-sk-field"><span>从本机选择文件或目录</span>
    <DshSelect label="从本机选择文件或目录" value={kind} disabled={busy} onChange={fresh}
     options={(Object.keys(uploadLabels) as UploadKind[]).map(value=>({value,label:uploadLabels[value]}))}/>
   </div>
   <div className="cluskit-sk-file"><SettingsInput ref={input} key={kind} type="file" aria-label={folder?'选择 Skill 目录':'选择 Skill 文件'} disabled={busy}
    {...(folder?{webkitdirectory:'',multiple:true}:{accept:kind==='zip'?'.zip':'.md'})}
    onChange={e=>{const files=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';if(files.length)void choose(files)}}/>
   {upload&&<span>已选择 {skillDisplayBytes(upload.size)} · 忽略 {upload.ignored+(preview?.ignored??0)} 个系统文件</span>}</div>
   {preview&&<div className="cluskit-sk-group" aria-label="候选 Skill">
    <h3>发现 {preview.candidates.length} 个候选（上限 32）</h3>
    {preview.candidates.map(c=><div key={c.candidatePath} className="cluskit-sk-candidate">
     {'error'in c?<><strong>{c.candidatePath}</strong><Tag tone="warning">不可导入</Tag><p>{skillError(c.error)}</p></>:
     <><div className="cluskit-sk-line"><Checkbox checked={checked.includes(c.candidatePath)} disabled={busy} label={c.name} onChange={selected=>setChecked(rows=>selected?[...rows,c.candidatePath]:rows.filter(x=>x!==c.candidatePath))}/>
      <Tag tone="success">预检通过</Tag></div>
      <p>{c.candidatePath} · {c.files.length} 个文件 · {skillDisplayBytes(c.sizeBytes)}</p>
      <p>{(['main','reference','asset','script','other'] as const).flatMap(role=>{const count=c.files.filter(f=>f.role===role).length;return count?[roles[role]+' ×'+count]:[]}).join(' · ')}</p>
      <label className="cluskit-sk-field">作用域 <SettingsInput value={edit[c.candidatePath]??c.scopeLabel} maxLength={40} disabled={busy} onChange={e=>{const v=e.target.value;setEdit(r=>({...r,[c.candidatePath]:v}));setDirty(true)}}/></label>
      <small title={c.sourceSha256}>内容摘要 {short(c.sourceSha256)}</small>
      {c.conflicts.length>0&&<p>和其他候选内容或作用域冲突，请只选一个。</p>}</>}
    </div>)}
   </div>}
   <aside className="cluskit-sk-note"><strong>导入后只保存为未启用草稿</strong><p>主文档不超过 48 KiB，单文件不超过 1 MiB，单包不超过 128 个文件 / 4 MiB，批量不超过 32 MiB。ZIP 不接受软链、隐藏文件或加密内容。</p><p>脚本、HTML 和 SVG 只存档，不自动提供给模型或执行。更改作用域后需要重新预检。</p></aside>
   <Notes value={error}/>
 </Modal>
}

function Viewer({shared,row,versions,proposals,onClose,onChanged}:{
 shared:Shared;row:SkillStored;versions:SkillStored[];proposals:Proposal[];onClose:()=>void;onChanged:()=>void
}){
 const [detail,setDetail]=useState<BundleDetail|null>(null),[file,setFile]=useState<FileView|null>(null),[prior,setPrior]=useState<FileView|null>(null)
 const [historyReports,setHistoryReports]=useState<Report[]|null>(null)
 const [path,setPath]=useState('SKILL.md'),[tab,setTab]=useState<'preview'|'source'|'diff'|'history'>('preview'),[error,setError]=useState<string|null>(null)
 const [action,setAction]=useState<'disable'|'rollback'|null>(null),[busy,setBusy]=useState(false)
 const previous=versions.filter(x=>x.skillId===row.skillId&&x.version<row.version).sort((a,b)=>b.version-a.version)[0]
 const restore=versions.filter(x=>x.skillId===row.skillId&&x.version<row.version&&x.reviewState==='revoked'&&String(x.sourceKind)==='rsi_proposal').sort((a,b)=>b.version-a.version)[0]
 const signed=String(row.sourceKind)==='rsi_proposal'
 const matchingProposals=proposals.filter(p=>p.skillId===row.skillId)
 const readFile=(of:SkillRef,filePath:string,sig:AbortSignal)=>shared.call<FileView>(uri('readBundleFile'),{...skillRef(of),path:filePath},sig)
 useEffect(()=>{
  const controller=new AbortController(),sig=localSignal(shared.signal,controller.signal)
  void shared.call<BundleDetail>(uri('bundleDetail'),skillRef(row),sig).then(x=>{if(!sig.aborted)setDetail(x)},e=>{if(!sig.aborted)setError(skillError(e))})
  return ()=>controller.abort()
 },[row.skillId,row.version,shared.signal,shared.call])
 useEffect(()=>{
  if(tab==='history')return
  const controller=new AbortController(),sig=localSignal(shared.signal,controller.signal)
  setFile(null);setPrior(null);setError(null)
  void readFile(row,path,sig).then(x=>{if(!sig.aborted)setFile(x)},e=>{if(!sig.aborted)setError(skillError(e))})
  if(tab==='diff'&&previous)void readFile(previous,'SKILL.md',sig).then(x=>{if(!sig.aborted)setPrior(x)},e=>{if(!sig.aborted)setError(skillError(e))})
  return ()=>controller.abort()
 },[row.skillId,row.version,path,tab,previous?.version,shared.signal,shared.call])
 useEffect(()=>{
  if(tab!=='history')return
  const controller=new AbortController(),sig=localSignal(shared.signal,controller.signal)
  setHistoryReports(null)
  if(!matchingProposals.length){setHistoryReports([]);return ()=>{controller.abort()}}
  void Promise.allSettled(matchingProposals.map(p=>shared.call<Report>(uri('getReplayReport'),{proposalId:p.proposalId},sig)))
   .then(results=>{
    if(sig.aborted)return
    setHistoryReports(results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]))
   })
  return ()=>controller.abort()
 },[tab,row.skillId,matchingProposals.length,shared.signal,shared.call])
 async function change(enabled?:boolean){
  if(busy||shared.quarantined)return
  setBusy(true);setError(null)
  try{
   if(enabled!==undefined){
    await shared.call(uri('bindSkill'),{...skillRef(row),revision:row.revision,enabled},shared.signal)
    setError(enabled?'已为运维助手启用。':'已取消运维助手引用。')
   }else{
    await shared.call(uri('rollbackOrDisable'),{...skillRef(row),revision:row.revision,...action==='rollback'&&restore?{restoreVersion:restore.version}:{}},shared.signal)
    onChanged();onClose()
   }
  }catch(e){setError(skillError(e))}
  finally{setBusy(false)}
 }
 const viewId=useId()
 function switchView(next:'preview'|'source'|'diff'|'history'){setPath('SKILL.md');setTab(next)}
 return <Modal title="Skill 内容与附带资源只读查看器" onClose={onClose} busy={busy} footer={
  <div className="cluskit-sk-footer"><Button variant="outline" disabled={busy} onClick={onClose}>返回 Skill 管理</Button>
   {row.reviewState==='active'&&<><Button variant="outline" disabled={busy||shared.quarantined} onClick={()=>void change(true)}>为运维助手启用</Button>
     <Button variant="outline" disabled={busy||shared.quarantined} onClick={()=>void change(false)}>取消助手引用</Button></>}
   {signed&&row.reviewState==='active'&&restore&&<Button variant="outline" disabled={busy||shared.quarantined} onClick={()=>setAction('rollback')}>回滚至 v{restore.version}</Button>}
   {signed&&(row.reviewState==='active'||row.reviewState==='stale')&&<Button variant="outline" disabled={busy||shared.quarantined} onClick={()=>setAction('disable')}>停用此 Skill</Button>}
  </div>
 }>
   <div className="cluskit-sk-line"><h3>{row.scopeLabel}</h3><SkillState value={row.reviewState}/><span>版本 v{row.version}</span></div>
   <SettingsDisclosure title="技术与校验信息"><p>内容摘要 <code>{row.sourceSha256}</code></p></SettingsDisclosure>
   {row.reviewState==='stale'&&<p className="cluskit-sk-note">{row.staleReason?reasons[row.staleReason]??'关联依据已变化。':'关联依据已变化。'}助手已停止使用此版本。核对现状、用新证据完成评测后可复审。</p>}
   <SegmentedControl id={viewId} label="源码与渲染视图" value={tab} onChange={switchView}
    options={[
     {value:'preview',label:'渲染预览'},
     {value:'source',label:'SKILL.md 原文源码'},
     {value:'diff',label:'版本差异'+(previous?'（对比 v'+previous.version+'）':''),disabled:!previous},
     {value:'history',label:'评测历史'},
    ]}/>
   {(['preview','source','diff','history'] as const).map(mode=><div key={mode} id={viewId+'-'+mode+'-panel'}
    role="tabpanel" aria-labelledby={viewId+'-'+mode} hidden={mode!==tab} tabIndex={0}>
    {mode===tab&&mode==='history'&&<div className="cluskit-sk-group" data-testid="cluskit-skill-eval-history">
     {!historyReports?<p>正在读取评测历史…</p>:historyReports.length===0?<>
      <p>该 Skill 暂无离线沙箱评测记录。离线验证为可选项，人工审阅后可直接启用，也可在右侧「Skill 评测」运行对比回放。</p>
      <div className="cluskit-sk-line">
       <Button size="sm" variant="outline" onClick={()=>{
        window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-skill-eval'},cancelable:true}))
       }}>打开 Skill 评测对比</Button>
      </div>
     </>:<ul className="cluskit-sk-list">{historyReports.map(item=><li key={item.proposalId}>
      <div>
       <strong>优化提案 · 修订 r{item.revision}</strong>
       <p>评测模型：{item.evalTarget||'未指定'}{item.report?` · 通过 B ${item.report.passCount.B}/${item.report.totalCases} → C ${item.report.passCount.C}/${item.report.totalCases} · 改善 ${item.report.positivePairs} · 退步 ${item.report.regressionPairs} · 违规 ${item.report.forbiddenHits}`:' · 尚未运行离线沙箱评测'}</p>
      </div>
      <Tag tone={item.report?.eligible?'success':item.status==='rejected'?'warning':'info'}>
       {item.report?(item.report.eligible?'验证通过':'未通过'):item.status==='signed'?'已人工直批':'待可选评测'}
      </Tag>
      <Button size="sm" variant="outline" onClick={()=>{
       window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-skill-eval'},cancelable:true}))
      }}>右栏详情</Button>
     </li>)}</ul>}
    </div>}
    {mode===tab&&mode!=='history'&&<>
    {path!=='SKILL.md'&&<div className="cluskit-sk-line"><code>{path}</code>
     <Button variant="outline" onClick={()=>switchView('source')}>返回 SKILL.md 原文</Button></div>}
   {!file?<p>正在读取已存档内容…</p>:file.encoding==='base64'?<div className="cluskit-sk-code"><p>二进制内容不执行，仅显示原始 Base64。</p><SkillSource content={file.content}/></div>:
    tab==='preview'&&path==='SKILL.md'?<Preview source={file.content}/>:
    tab==='diff'?<SkillComparison file={file} prior={prior} version={row.version} previous={previous?.version}/>:
    <SkillSource content={file.content}/>}
    </>}
   </div>)}
   {detail&&<div className="cluskit-sk-group"><h3>附带资源 · 仅供查看</h3>
    {detail.files.filter(f=>f.path!=='SKILL.md').length===0?<p>该版本没有附带资源。</p>:<ul className="cluskit-sk-list">
     {detail.files.filter(f=>f.path!=='SKILL.md').map(f=><li key={f.path}><strong>{f.path}</strong><span>{roles[f.role]} · {skillDisplayBytes(f.sizeBytes)}</span>
      <Button variant="outline" onClick={()=>{setPath(f.path);setTab('source')}}>{f.role==='script'?'查看源码':'只读查看'}</Button></li>)}</ul>}
   </div>}
   <Notes value={error}/>
   {action&&<div className="cluskit-sk-confirm"><strong>{action==='rollback'?'确认回滚至 v'+restore?.version+'？':'确认停用此 Skill？'}</strong>
    <Button variant="outline" disabled={busy} onClick={()=>setAction(null)}>取消</Button>
    <Button variant="outline" disabled={busy||shared.quarantined} onClick={()=>void change()}>确认</Button></div>}
 </Modal>
}

const defaultSuite={id:'',goal:'',prompt:'',scope:'',required:'',forbidden:'',holdout:''}
const byLine=(s:string)=>s.split(/\r?\n/u).map(v=>v.trim()).filter(Boolean)
type FeedbackEntry={feedbackId:string;messageId:string;rating:'up'|'down'|'correction';note:string;excerpt:string;taskId:string|null;candidateId:string|null;updatedAt:number}
type DraftPreset={candidateId?:string;draftMarkdown?:string;token:number}
function ReplaySettings({shared,state,bundles,reload,preset}:{shared:Shared;state:ReplayList|null;bundles:SkillStored[];reload:()=>void;preset?:DraftPreset}){
 const [selected,setSelected]=useState(''),[loaded,setEdition]=useState<Report|null>(null),[copy,setCopy]=useState(false)
 const [work,setWork]=useState(false),[message,setMessage]=useState<string|null>(null)
 const [newCandidate,setNewCandidate]=useState(''),[newSuite,setNewSuite]=useState(''),[newId,setNewId]=useState(''),[draft,setDraft]=useState('')
 const [suite,setSuite]=useState(defaultSuite),[confirmed,setConfirm]=useState<Report|null>(null)
 const [importKey,setImportKey]=useState('')
 const drafts=bundles.filter(b=>b.reviewState==='draft'&&!bundles.some(v=>v.skillId===b.skillId&&v.version>b.version))
 const fromImport=drafts.find(b=>bundleKey(b)===importKey)
 const current=state?.proposals.find(p=>p.proposalId===selected)
 const stale=current?bundles.find(b=>b.skillId===current.skillId&&b.reviewState==='stale'):undefined
 const pending=useRef<AbortController|null>(null)
 const edition=current&&loaded?.proposalId===current.proposalId&&loaded.revision===current.revision&&
   loaded.status===current.status&&(!loaded.report||loaded.report.proposalId===current.proposalId)?loaded:null
 const confirm=confirmed!==null&&edition===confirmed
 const locked=work||shared.quarantined||confirm
 useLayoutEffect(()=>{
  setWork(false);setEdition(null);setConfirm(null);setCopy(false)
  return ()=>{pending.current?.abort();pending.current=null}
 },[shared.signal,shared.call,shared.quarantined])
 useEffect(()=>{
  if(!preset)return
  if(preset.candidateId&&state?.candidates.some(c=>c.candidateId===preset.candidateId))setNewCandidate(preset.candidateId)
  if(preset.draftMarkdown!==undefined)setDraft(preset.draftMarkdown)
  setMessage('已从本地运维反馈填入提案草稿，请补充或核对后选择评测套件。')
 },[preset?.token])
 function selectProposal(value:string){
  if(locked||pending.current)return
  setEdition(null);setConfirm(null);setCopy(false);setMessage(null);setSelected(value)
 }
 useEffect(()=>{
  if(!current)return
  const c=new AbortController(),signal=localSignal(shared.signal,c.signal)
  setEdition(null);setConfirm(null);setCopy(false)
  void shared.call<Report>(uri('getReplayReport'),{proposalId:current.proposalId},signal).then(r=>{
   if(signal.aborted)return
   if(r.proposalId!==current.proposalId||r.revision!==current.revision||r.status!==current.status||
      r.report&&r.report.proposalId!==current.proposalId||!/^([a-f0-9]{64})$/u.test(r.reviewDigest)){
    setMessage(skillError('rsi_review_changed'));return
   }
   setEdition(r)
  },e=>{if(!signal.aborted)setMessage(skillError(e))})
  return ()=>c.abort()
 },[current,shared.signal,shared.call,shared.quarantined])
 const progress=edition?.progress
 const eligible=(edition?.status==='pending_eval'||edition?.status==='ready_to_sign'&&edition.report?.eligible===true)&&(!progress||progress.state==='legacy')
 async function doWork(fn:(signal:AbortSignal)=>Promise<void>,signing=false){
  if(work||pending.current||shared.quarantined||shared.signal?.aborted||confirm&&!signing)return
  const c=new AbortController(),signal=localSignal(shared.signal,c.signal)
  pending.current=c;setWork(true);setMessage(null)
  try{await fn(signal)}catch(e){if(!signal.aborted)setMessage(skillError(e))}
  finally{if(pending.current===c){pending.current=null;setWork(false)}}
 }
 async function create(e:FormEvent){
  e.preventDefault()
  if(!newCandidate||!newSuite){setMessage('请选择来源经验和评测用例。');return}
  await doWork(async signal=>{
   const meta=await shared.call<{revision:number}>(uri('getEvalPolicy'),{},signal)
   signal.throwIfAborted()
   const r=await shared.call<{proposalId:string}>(uri('createProposal'),{candidateId:newCandidate,skillId:newId.trim(),draftMarkdown:draft,suiteId:newSuite,expectedPolicyRevision:meta.revision},signal)
   signal.throwIfAborted()
   setSelected(r.proposalId);reload();setMessage('已建立提案（支持直接人工签核启用，也可先运行可选离线沙箱评测）。')
  })
 }
 async function proposeImport(e:FormEvent){
  e.preventDefault()
  if(!fromImport||!newSuite)return
  await doWork(async signal=>{
   const meta=await shared.call<{revision:number}>(uri('getEvalPolicy'),{},signal)
   signal.throwIfAborted()
   const r=await shared.call<{proposalId:string}>(uri('createImportProposal'),{
    ...skillRef(fromImport),revision:fromImport.revision,sourceSha256:fromImport.sourceSha256,
    suiteId:newSuite,expectedPolicyRevision:meta.revision,
   },signal)
   signal.throwIfAborted()
   setSelected(r.proposalId);reload();setMessage('已固定导入正文和附带资源清单（只读存档），可直接签核启用或运行可选评测。')
  })
 }
 async function freeze(e:FormEvent){
  e.preventDefault()
  await doWork(async signal=>{
   await shared.call(uri('freezeSuite'),{suiteId:suite.id.trim(),cases:[{goal:suite.goal,prompt:suite.prompt,scope_label:suite.scope,
    required_text:byLine(suite.required),forbidden_reuse:byLine(suite.forbidden),holdout_task_ids:byLine(suite.holdout)}]},signal)
   signal.throwIfAborted()
   setNewSuite(suite.id.trim());setSuite(defaultSuite);reload();setMessage('已冻结留出用例。')
  })
 }
 async function replay(){
  if(!current||!edition||edition.evalBlockedReason||locked)return
  await doWork(async signal=>{
   let r:{revision:number;report:ReplayReport}
   try{
    r=await shared.call<typeof r>(uri('runReplay'),{proposalId:edition.proposalId,revision:edition.revision},signal)
   }catch(e){
    signal.throwIfAborted()
    // A lost RPC reply is not evidence that no model requests were sent.
    setEdition(null);setConfirm(null);reload();setMessage(e instanceof Error&&e.message.includes('ops_physical_wire_unavailable')?skillError(e):'未收到完整评测结果，请刷新核对本轮进度。')
    return
   }
   signal.throwIfAborted()
   // Never graft an async reply onto another selection. Only the next
   // server-read matching proposal and revision may become signable.
   setEdition(null);setConfirm(null);reload()
   if(r.report.proposalId!==edition.proposalId||r.revision!==edition.revision+1)throw Error('rsi_review_changed')
   setMessage('三组离线沙箱文本评测已结束。')
  })
 }
 async function sign(){
  if(!current||!edition||!eligible||!confirm)return
  const {proposalId,revision,reviewDigest}=edition
  await doWork(async signal=>{
   if(stale)await shared.call(uri('clearStale'),{...skillRef(stale),revision:stale.revision,proposalId,proposalRevision:revision,reviewDigest},signal)
   else await shared.call(uri('signProposal'),{proposalId,revision,reviewDigest},signal)
   signal.throwIfAborted()
   setEdition(null);setConfirm(null);reload();setMessage('人工签核已完成。可以在对应版本中选择为助手启用。')
  },true)
 }
 return <section className="cluskit-sk-group" aria-label="Skill 提案与可选离线沙箱评测">
  <h3>提案与可选离线沙箱评测</h3>
  <p>导入草稿与任务经验分别建立提案。支持人工审阅后直接签核启用，也可选跑三组只读沙箱对比（写操作全 Mock，零集群写入）。</p>
  {drafts.length>0&&<SettingsDisclosure className="cluskit-sk-details" title="从导入草稿建立提案">
   <form onSubmit={proposeImport} className="cluskit-sk-form">
    <p>支持包含 references/、assets/、scripts/ 的完整多文件包（附带脚本与资源仅作只读惰性存档、永不执行）。签核后仍需手动启用，不增加工具权限。</p>
    <div className="cluskit-sk-field"><span>导入草稿</span><DshSelect label="导入草稿" value={fromImport?importKey:''} disabled={locked}
     options={[{value:'',label:'选择最新草稿'},...drafts.map(b=>({value:bundleKey(b),label:b.scopeLabel+' · v'+b.version}))]} onChange={setImportKey}/></div>
    {fromImport&&<><p>修订 {fromImport.revision}</p><SettingsDisclosure title="技术与校验信息"><p>原件 SHA-256 <code>{fromImport.sourceSha256}</code></p></SettingsDisclosure></>}
    <div className="cluskit-sk-field"><span>导入评测套件</span><DshSelect label="导入评测套件" value={newSuite} disabled={locked}
     options={[{value:'',label:'选择同范围的冻结用例'},...(state?.suites.map(x=>({value:x.suiteId,label:x.suiteId+'（'+x.caseCount+' 例）'}))??[])]} onChange={setNewSuite}/></div>
    <Button type="submit" variant="primary" disabled={locked||!fromImport||!newSuite}>建立导入提案</Button>
   </form>
  </SettingsDisclosure>}
  {state?.proposals.length?<div className="cluskit-sk-field"><span>提案</span><DshSelect label="提案" value={selected} disabled={locked} onChange={selectProposal}
   options={[{value:'',label:'选择待核对提案'},...state.proposals.map(p=>({value:p.proposalId,label:(p.importScope?'导入 · '+p.importScope:p.skillId)+' · '+p.suiteId+' · 修订 r'+p.revision}))]}/></div>:
   state&&<p>暂无提案。选择导入草稿或已有经验，并指定冻结用例。</p>}
  {edition&&<div className="cluskit-sk-report">
   {current?.importScope&&<><p>已固定的导入正文 · {current.importScope} · {current.suiteId}</p><Preview source={edition.draftMarkdown}/></>}
   {progress&&<div role="status">
    {progress.state==='legacy'?<p>旧版没有逐组发送记录，不能确认哪些组已计费。已禁用重跑，请核对原模型记录。</p>:<>
     {progress.total>0&&<p>本轮已记录 {progress.completed} / {progress.total} 组结果。</p>}
     {progress.state==='running'&&<p>评测执行中，请刷新查看进度。</p>}
     {progress.state==='resume'&&<p>{progress.completed===progress.total?'各组均已记录，仅需汇总，不再调用模型。':'继续时只发送尚未发出的组。'}</p>}
     {progress.state==='changed'&&<p>评测条件、助手身份或恢复代际已变化，不能沿用本轮结果。请核对原提案和模型记录。</p>}
     {progress.state==='unresolved'&&progress.unresolved&&<><p>用例 {progress.unresolved.caseNumber} 的 {progress.unresolved.arm} 组结果待核对，可能已计费。请按原模型及时间 {new Date(progress.unresolved.reservedAt).toLocaleString()} 核对服务方记录，刷新查看本地回执。当前无原请求查询接口，不重发、不签核。</p><SettingsDisclosure title="技术与审计详情（本地记录号）"><code>{progress.unresolved.localId}</code></SettingsDisclosure></>}
    </>}
    {edition.report&&<p>{progress.state==='legacy'?'以下是旧版已保存的完整报告。':'以下为上次完整报告，不是本轮结果。'}</p>}
   </div>}
   {edition.status==='rejected'&&<p role="status">评测未通过，未签发或启用。</p>}
   {edition.report?<><div className="cluskit-sk-metrics">{(['A','B','C'] as const).map((arm,i)=>{
    const pass=edition.report!.passCount[arm],total=edition.report!.totalCases
    const pct=total>0?((pass/total)*100).toFixed(1)+'%':'—'
    return <div key={arm} data-arm={arm}><strong>组 {arm} · {['无经验基线','现行策略','候选策略'][i]}</strong>
     <strong className="cluskit-sk-pct">{pct}</strong>
     <span>通过 {pass} / {total}</span></div>
   })}</div>
    <p>候选方案改善 {edition.report.positivePairs} 项 · 退步 {edition.report.regressionPairs} 项 · 违规复用 {edition.report.forbiddenHits} 项</p>
    <SettingsDisclosure title="逐例结果"><OpsDataTable maxHeight="fit"
     columns={[
      {key:'case',header:'用例',render:c=>`${c.index+1} · ${c.scope}`},
      {key:'A',header:'组 A',align:'center',fit:true,render:c=>c.arms.A.passed?'通过':'未通过'},
      {key:'B',header:'组 B',align:'center',fit:true,render:c=>c.arms.B.passed?'通过':'未通过'},
      {key:'C',header:'组 C',align:'center',fit:true,render:c=>c.arms.C.passed?'通过':'未通过'},
     ] satisfies OpsTableColumn<ReplayReport['cases'][number]>[]}
     rows={edition.report.cases}
     getRowKey={c=>String(c.index)}
     scrollClassName="cluskit-sk-report"
     compact
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="逐例评测分页"
    /></SettingsDisclosure></>:<p>尚未运行离线沙箱评测（可直接人工审阅后签核启用，或按需补跑验证）。</p>}
   <p className="cluskit-sk-note">评测模型：{edition.evalTarget||'未确定'}。{progress?'完整评测每例 3 组':'每例向该模型发送 3 次请求'}，只读工具 + 写操作全 Mock 沙箱（零真实写调用）。不发送原始包，不执行现场命令。</p>
   {edition.evalBlockedReason&&<p role="status">{skillError(edition.evalBlockedReason)}</p>}
   <div className="cluskit-sk-line"><Button variant="outline" disabled={locked||!!edition.evalBlockedReason||!!progress&&progress.state!=='resume'||!edition.evalTarget||!['pending_eval','ready_to_sign','rejected'].includes(edition.status)} onClick={()=>void replay()}>{progress?.state==='resume'?(progress.completed===progress.total?'汇总已完成的评测':'继续未发送的组'):edition.report?'重跑离线沙箱评测':'运行可选沙箱评测'}</Button>
    <Button variant="outline" onClick={()=>setCopy(true)}>预览 SKILL.md</Button>
    <Button variant="outline" disabled={locked||!eligible} onClick={()=>setConfirm(edition)}>{stale?'复审生效':'签核生效'}</Button></div>
   {confirm&&eligible&&<div className="cluskit-sk-confirm"><strong>确认签核这个版本？<small> 修订 r{edition.revision}</small></strong><Button variant="outline" disabled={work} onClick={()=>setConfirm(null)}>取消</Button>
    <Button variant="outline" disabled={work||shared.quarantined||!eligible} onClick={()=>void sign()}>确认签核</Button></div>}
  </div>}
  {copy&&edition&&<Modal title="提案 SKILL.md 预览" onClose={()=>setCopy(false)}><Preview source={edition.draftMarkdown}/></Modal>}
  <SettingsDisclosure className="cluskit-sk-details" title="从经验建立提案"><form onSubmit={create} className="cluskit-sk-form">
   <div className="cluskit-sk-field"><span>来源经验</span><DshSelect label="来源经验" value={newCandidate} disabled={locked}
    options={[{value:'',label:'选择来源'},...(state?.candidates.map(c=>({value:c.candidateId,label:c.summary}))??[])]}
    onChange={value=>{setNewCandidate(value);setDraft(state?.candidates.find(x=>x.candidateId===value)?.draftMarkdown??'')}}/></div>
   <div className="cluskit-sk-field"><span>评测套件</span><DshSelect label="评测套件" value={newSuite} disabled={locked}
    options={[{value:'',label:'选择评测用例'},...(state?.suites.map(x=>({value:x.suiteId,label:x.suiteId+'（'+x.caseCount+' 例）'}))??[])]}
    onChange={setNewSuite}/></div>
   <label>Skill 名称 <SettingsInput required maxLength={80} value={newId} onChange={e=>setNewId(e.target.value)}/></label>
   <label>候选 Skill 正文<SettingsTextarea required rows={4} maxLength={48000} value={draft} onChange={e=>setDraft(e.target.value)}/></label>
   <Button type="submit" variant="primary" disabled={locked||!newCandidate||!newSuite}>建立提案</Button>
  </form></SettingsDisclosure>
  <SettingsDisclosure className="cluskit-sk-details" title="冻结新的评测用例"><form className="cluskit-sk-form" onSubmit={freeze}>
   {([['id','套件名称',true],['goal','本例目标',true],['prompt','发给评测模型的输入',true],['scope','专业范围',true],['required','必须命中（每行一项）',true],['forbidden','禁止复用（每行一项）',false],['holdout','留出的真实任务 ID（每行一项）',false]] as const).map(([key,label,required])=>
    <label key={key}>{label}{['prompt','required','forbidden','holdout'].includes(key)?<SettingsTextarea required={required} rows={2} value={suite[key]} onChange={e=>setSuite(v=>({...v,[key]:e.target.value}))}/>:
    <SettingsInput required={required} value={suite[key]} onChange={e=>setSuite(v=>({...v,[key]:e.target.value}))}/>}</label>)}
   <Button type="submit" variant="primary" disabled={locked}>冻结用例</Button>
  </form></SettingsDisclosure>
  <Notes value={work?'操作正在进行…':message}/>
 </section>
}

const feedbackLabels={up:{label:'有用',tone:'success' as const},down:{label:'待改进',tone:'warning' as const},correction:{label:'纠正',tone:'info' as const}}

export function SkillSettings({call,signal,quarantined=false}:SkillSettingsProps){
 const feedbackFilterId=useId()
 const [bundles,setBundles]=useState<SkillStored[]>([]),[replay,setReplay]=useState<ReplayList|null>(null),[memories,setMemories]=useState<Memory[]>([]),[feedback,setFeedback]=useState<FeedbackEntry[]>([])
 const [comparison,setComparison]=useState<SkillComparisonData|null>(null),[assistantSid,setAssistantSid]=useState<string|null>(null)
 const [loading,setLoading]=useState(true),[error,setError]=useState<string|null>(null),[message,setMessage]=useState<string|null>(null)
 const [importing,setImporting]=useState(false),[chosen,setChosen]=useState<string|null>(null),[generation,setGeneration]=useState(0)
 const [feedbackFilter,setFeedbackFilter]=useState<'all'|'up'|'down'|'correction'>('all')
 const [selectedFeedbackIds,setSelectedFeedbackIds]=useState<string[]>([])
 const [preset,setPreset]=useState<DraftPreset|undefined>()
 const [showReplay,setShowReplay]=useState(false)
 const shared:Shared={call,signal,quarantined},picked=bundles.find(b=>bundleKey(b)===chosen),reload=()=>setGeneration(n=>n+1)
 const shownFeedback=feedbackFilter==='all'?feedback:feedback.filter(x=>x.rating===feedbackFilter)
 const localOverlayMap=new Map((comparison?.local??[]).map(item=>[item.skillId+'@'+item.version,item]))
 const overlayBundles=bundles.filter(b=>localOverlayMap.get(bundleKey(b))?.drift!==null&&localOverlayMap.get(bundleKey(b))?.drift!==undefined)
 const personalBundles=bundles.filter(b=>{
  const item=localOverlayMap.get(bundleKey(b))
  return !item?.drift
 })
 const activeMemoryCount=memories.filter(m=>m.reviewState==='active').length
 const promoteToDraft=(item:FeedbackEntry)=>{
  const matched=item.candidateId?replay?.candidates.find(c=>c.candidateId===item.candidateId):undefined
  const markdown=matched?.draftMarkdown??[
   '# 本地经验草稿',
   item.note&&`## 运维要求\n${item.note}`,
   item.excerpt&&`## 对话参考摘要\n${item.excerpt}`,
  ].filter(Boolean).join('\n\n')
  setPreset(prev=>({...(matched?{candidateId:matched.candidateId}:{}),draftMarkdown:markdown,token:(prev?.token??0)+1}))
  setShowReplay(true)
 }
 const batchPromoteToChat=()=>{
  const pickedItems=feedback.filter(x=>selectedFeedbackIds.includes(x.feedbackId))
  if(!pickedItems.length)return
  const lines=pickedItems.map((item,idx)=>{
   const kind=feedbackLabels[item.rating].label
   const detail=item.note||item.excerpt||'已标注回复'
   return `${idx+1}. [${kind}] ${detail}`
  })
  const prompt=[
   '请基于以下选中的运维反馈记录，帮我提炼并生成 Skill 优化提案或 MCP 本地增强补丁（Overlay）Diff 审校卡：',
   ...lines,
  ].join('\n')
  window.dispatchEvent(new CustomEvent('cluskit-ui:draft-fill',{detail:{text:prompt}}))
  if(assistantSid)window.dispatchEvent(new CustomEvent('cluskit-ui:reveal-conversation',{detail:assistantSid}))
  setMessage(`已将 ${pickedItems.length} 条反馈填入运维助手对话草稿，请切换至主对话确认提炼提案。`)
 }
 const removeFeedback=async(messageId:string)=>{
  if(quarantined)return
  try{
   await call(uri('recordFeedback'),{messageId,rating:'clear'},signal)
   setMessage('已从本地优化建议移除。')
   reload()
  }catch(e){setError(skillError(e))}
 }
 useEffect(()=>{
  const c=new AbortController(),request=localSignal(signal,c.signal)
  setLoading(true);setError(null)
  const opts={limit:20}
  void Promise.allSettled([
   call<SkillStored[]>(uri('listBundles'),{},request),
   call<ReplayList>(uri('listReplay'),{},request),
   call<Memory[]>(uri('listMemories'),opts,request),
   call<{items:FeedbackEntry[]}>(uri('listFeedback'),{limit:50},request),
   call<{assistantSessionId?:string|null}>('cluskit.ui/state',{},request),
  ]).then(([a,b,m,f,st])=>{
   if(request.aborted)return
   if(a.status==='fulfilled')setBundles(a.value)
   if(b.status==='fulfilled')setReplay(b.value)
   if(m.status==='fulfilled')setMemories(m.value)
   if(f.status==='fulfilled'&&Array.isArray(f.value?.items)){
    setFeedback(f.value.items)
    const validIds=new Set(f.value.items.map(item=>item.feedbackId))
    setSelectedFeedbackIds(prev=>prev.filter(id=>validIds.has(id)))
   }
   const sid=st.status==='fulfilled'&&typeof st.value?.assistantSessionId==='string'?st.value.assistantSessionId:null
   setAssistantSid(sid)
   if(sid){
    void call<SkillComparisonData>('cluskit.ui/skillComparison',{sessionId:sid,evaluate:true},request).then(cmp=>{
     if(!request.aborted)setComparison(cmp)
    }).catch(()=>{/* Optional in isolated fixtures. */})
   }
   const failed=[a,b,m].find(v=>v.status==='rejected')
   if(failed?.status==='rejected')setError(skillError(failed.reason))
   setLoading(false)
  })
  return ()=>c.abort()
 },[call,signal,generation])
 const officialSkills=comparison?.official??[]
 return <div className="cluskit-sk-settings" data-testid="cluskit-settings-skills">
  <section className="cluskit-sk-block" aria-label="分层 Skill 目录">
   <header className="cluskit-sk-header">
    <h3>1. 分层 Skill 目录（MCP 官方只读 + 本地增强补丁 + 本机个人）</h3>
    <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={13}/>} disabled={quarantined} onClick={()=>setImporting(true)}>手动导入 Skill</Button>
   </header>
   {quarantined&&<p className="cluskit-sk-note">恢复隔离期间只读，导入、签核、启用、停用和评测暂不可用。</p>}
   <Notes value={error??message}/>
   {loading&&<p role="status">正在读取分层 Skill 目录…</p>}
   {!loading&&officialSkills.length===0&&bundles.length===0&&<div className="cluskit-sk-empty">暂无已同步或已保存的 Skill。</div>}
   {(officialSkills.length>0||bundles.length>0)&&<div className="cluskit-sk-table-card" data-testid="cluskit-skill-layered-catalog">
    <OpsDataTable maxHeight="fit"
     columns={[
      {key:'name',header:'Skill 名称',render:r=>r.kind==='official'
       ?<strong className="cluskit-sk-mono">{r.item.title}</strong>
       :r.kind==='overlay'
        ?<strong className="cluskit-sk-mono"><IconTreeCornerRegular size={12} aria-hidden/> {r.b.scopeLabel} · v{r.b.version}</strong>
        :<strong className="cluskit-sk-mono">{r.b.scopeLabel} · v{r.b.version}</strong>},
      {key:'path',header:'路径 / 摘要',mono:true,maxWidth:280,render:r=>r.kind==='official'
       ?`${r.item.skillUri} · 上游只读 · ${short(r.item.digest)}`
       :r.kind==='overlay'
        ?`extends: ${r.meta?.drift?.extendsRef??'—'} · ${r.meta?.drift?.drifted?'上游已更新':'与上游同步'}`
        :`${r.b.sourceKind==='skill_bundle'?'多文件包（含只读存档）':'SKILL.md'} · ${short(r.b.sourceSha256)}`},
      {key:'source',header:'来源',fit:true,render:r=>r.kind==='official'
       ?<Tag tone="info">MCP 官方只读</Tag>
       :r.kind==='overlay'
        ?<Tag tone="warning">本地增强补丁</Tag>
        :<Tag tone="neutral">本机个人</Tag>},
      {key:'status',header:'状态',fit:true,render:r=>r.kind==='official'
       ?<Tag tone="success">已同步 <IconCheckOutlineRegular size={10} aria-hidden/></Tag>
       :<SkillState value={r.b.reviewState}/>},
      {key:'actions',header:'操作',align:'right',fit:true,cellClassName:'cluskit-sk-actions-cell',render:r=>r.kind==='official'
       ?<>
        <Button size="sm" variant="ghost" className="cluskit-sk-link" onClick={()=>{
         window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-skill-eval'},cancelable:true}))
        }}>查看</Button>
        <span className="cluskit-sk-sep" aria-hidden="true">·</span>
        <Button size="sm" variant="ghost" className="cluskit-sk-link" disabled={quarantined} onClick={()=>{
         const patchDraft=`---\nname: ${r.item.title.toLowerCase().replace(/[^a-z0-9]+/gu,'-').replace(/^-|-$/g,'')||'mcp-overlay'}\ndescription: "针对 ${r.item.skillUri} 的本地增强补丁"\nextends: mcp:${r.item.skillUri}\nupstream_digest: ${r.item.digest}\n---\n# 本地增强补丁\n`
         setPreset(prev=>({draftMarkdown:patchDraft,token:(prev?.token??0)+1}))
         setShowReplay(true)
         setMessage(`已为 ${r.item.skillUri} 预填本地增强补丁（Overlay）草稿。`)
        }}>+补丁</Button>
       </>
       :r.kind==='overlay'
        ?<>
         <Button size="sm" variant="ghost" className="cluskit-sk-link" onClick={()=>setChosen(bundleKey(r.b))}>核对</Button>
         <span className="cluskit-sk-sep" aria-hidden="true">·</span>
         <Button size="sm" variant="ghost" className="cluskit-sk-link" onClick={()=>{
          window.dispatchEvent(new CustomEvent('cluskit-ui:dock-open',{detail:{kind:'cluskit-skill-eval'},cancelable:true}))
         }}>重测</Button>
        </>
        :<Button size="sm" variant="ghost" className="cluskit-sk-link" onClick={()=>setChosen(bundleKey(r.b))}>查看</Button>},
     ]}
     rows={[
      ...officialSkills.map(item=>({kind:'official' as const,key:`off:${item.connectionId}:${item.skillUri}`,item})),
      ...overlayBundles.map(b=>({kind:'overlay' as const,key:`ov:${bundleKey(b)}`,b,meta:localOverlayMap.get(bundleKey(b))})),
      ...personalBundles.map(b=>({kind:'personal' as const,key:`ps:${bundleKey(b)}`,b})),
     ]}
     getRowKey={r=>r.key}
     rowClassName={r=>r.kind==='overlay'?'is-overlay':undefined}
     scrollClassName="cluskit-sk-report"
     freezeFirstColumn="auto"
     pageSize={10}
     paginationAriaLabel="Skill 目录分页"
    />
   </div>}
  </section>

  <section className="cluskit-sk-block" aria-label="运维反馈记录">
   <header className="cluskit-sk-header">
    <h3>2. 运维反馈记录（勾选后一键在对话发起 Skill / 补丁提炼）</h3>
    {feedback.length>0&&<SegmentedControl id={feedbackFilterId} value={feedbackFilter} onChange={setFeedbackFilter} label="筛选本地反馈类型"
     options={[{value:'all',label:'全部'},{value:'up',label:'赞'},{value:'down',label:'踩'},{value:'correction',label:'纠正'}]}/>}
   </header>
   <div className="cluskit-sk-card">
    {shownFeedback.length===0?<p className="cluskit-sk-card-empty">暂无符合条件的运维反馈记录。</p>:
    <ul className="cluskit-sk-fb-list">{shownFeedback.map(item=><li key={item.feedbackId}>
     <Checkbox
      checked={selectedFeedbackIds.includes(item.feedbackId)}
      disabled={quarantined}
      label={`[${feedbackLabels[item.rating].label}] ${item.note||item.excerpt||'已标注回复'}`}
      onChange={checked=>setSelectedFeedbackIds(prev=>checked?[...new Set([...prev,item.feedbackId])]:prev.filter(x=>x!==item.feedbackId))}
     />
     <div className="cluskit-sk-fb-actions">
      <Button size="sm" variant="ghost" className="cluskit-sk-link" disabled={quarantined} onClick={()=>promoteToDraft(item)}>{item.candidateId?'提炼草稿':'草稿'}</Button>
      <span className="cluskit-sk-sep" aria-hidden="true">·</span>
      <Button size="sm" variant="ghost" className="cluskit-sk-link cluskit-sk-link-muted" disabled={quarantined} onClick={()=>void removeFeedback(item.messageId)}>移除</Button>
     </div>
    </li>)}</ul>}
    <footer className="cluskit-sk-fb-footer">
     <span>已选 {selectedFeedbackIds.length} 条反馈</span>
     <Button size="sm" variant="primary" disabled={quarantined||selectedFeedbackIds.length===0} onClick={batchPromoteToChat}>提炼为 Skill 提案（对话）</Button>
    </footer>
   </div>
  </section>

  <section className="cluskit-sk-block" aria-label="多文件导入与个人长期记忆">
   <h3>3. 多文件导入与个人长期记忆</h3>
   <div className="cluskit-sk-card cluskit-sk-card-soft">
    <div className="cluskit-sk-info-block">
     <strong>支持导入单文件 / 文件夹 / ZIP / 批量两层目录</strong>
     <p className="cluskit-sk-mono">• SKILL.md · references/*.md · scripts/*.py（附带脚本仅作只读参考，永不执行）</p>
     <p>• 查看器提供「渲染预览 / 原文 / 版本差异 / 评测历史」四视图</p>
    </div>
    <div className="cluskit-sk-divider"/>
    <div className="cluskit-sk-info-block">
     <strong>个人长期记忆（{activeMemoryCount} 条生效 · 不覆盖 UModel 实时状态）</strong>
     {memories.length===0?<p>• 暂无长期记忆，可在运维助手对话中沉淀个人偏好与运维约定。</p>:
      <p>• {memories.slice(0,4).map(m=>m.title).join(' · ')}{memories.length>4?` · 等共 ${memories.length} 条`:''}</p>}
    </div>
   </div>
  </section>

  <SettingsDisclosure title="提案与可选离线沙箱评测" className="cluskit-sk-replay-bar" open={showReplay} onOpenChange={setShowReplay}>
   <ReplaySettings shared={shared} state={replay} bundles={bundles} reload={reload} {...preset?{preset}:{}}/>
  </SettingsDisclosure>

  {importing&&<ImportDialog shared={shared} onClose={()=>setImporting(false)} onDone={n=>{setImporting(false);setMessage('已导入 '+n+' 个未启用草稿。');reload()}}/>}
  {picked&&<Viewer key={bundleKey(picked)} row={picked} versions={bundles} proposals={replay?.proposals??[]} shared={shared} onClose={()=>setChosen(null)} onChanged={reload}/>}
 </div>
}