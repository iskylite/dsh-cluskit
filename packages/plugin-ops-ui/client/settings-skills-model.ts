import type {SkillCommitRequest,SkillImportPreview,SkillPayload,SkillScope,SkillStored} from '../../plugin-rsi-eval/src/skill-import.ts'
export type {SkillImportPreview,SkillPayload,SkillScope,SkillStored}
export type UploadKind=SkillPayload['kind']
const KiB=1024,MiB=KiB*1024
export const skillStateLabel:Record<SkillStored['reviewState'],string>={
 draft:'未启用草稿',active:'已签核',stale:'拓扑变更 · 待复审',revoked:'已停用',
}
export function skillDisplayBytes(bytes:number){
 if(bytes>=MiB)return (bytes/MiB).toFixed(1)+' MiB'
 if(bytes>=KiB)return (bytes/KiB).toFixed(1)+' KiB'
 return bytes+' B'
}
export function skillError(error:unknown){
 const msg=error instanceof Error?error.message:String(error??'')
 if(/rsi_eval_model_pending/u.test(msg))return '评测模型已保存，将在运维助手下一轮对话生效。生效后请重新建立提案。'
 if(/rsi_eval_model_not_selected/u.test(msg))return '尚未选择评测模型。请在模型策略中选择并保存，下一轮运维助手对话生效后再建立提案。'
 if(/rsi_missing_eval_policy|rsi_eval_policy_changed/u.test(msg))return '评测策略未生效或已变更。请刷新并核对当前评测模型。'
 if(/ops_physical_wire_unavailable/u.test(msg))return '评测模型尚未配置或暂不可用，当前无法发起 Skill 文本评测。请先在「模型策略」确认评测模型可用；已保存的报告仍可查看。'
 if(/skill_scope_conflict/u.test(msg))return '此作用域已有其他来源的 Skill。请核对原 Skill，不能追加导入草稿。'
 if(/rsi_replay_unresolved|rsi_replay_not_signable|rsi_replay_basis_changed/u.test(msg))return '本轮评测未核准，请刷新核对分组进度与原模型记录。'
 if(/rsi_review_changed/u.test(msg))return '提案或评测结果已变化，请刷新并重新核对后签核。'
 if(/rsi_import_source_changed/u.test(msg))return '原件或版本已变化。请刷新并核对最新草稿。'
 if(/rsi_import_text_only/u.test(msg))return '仅支持单独的 SKILL.md。附带文件不参与文本评测和签核。'
 if(/rsi_import_suite_mismatch/u.test(msg))return '请使用同一专业范围且未引用留出任务的独立用例，并检查禁止复用项。'
 if(/rsi_invalid_or_sensitive_text/u.test(msg))return '正文或作用域包含不适合长期使用的内容，或超过 32 KiB。请核对原件。'
 if(/skill_body_size_invalid/u.test(msg))return 'Skill 正文不能为空，UTF-8 正文最多 32 KiB。请调整正文后重新签核或启用。'
 if(/preview_digest_mismatch|revision_conflict|already_saved|request_key_conflict/u.test(msg))return '内容、范围或版本已变化。已保留选择，请重新预检后再保存。'
 if(/quarantine/u.test(msg))return '恢复隔离期间只能查看，不能更改 Skill 或发起评测。'
 if(/symlink|hidden|unsafe|archive|zip|crc|duplicate_skill|invalid_skill_path/u.test(msg))return '文件路径或压缩包安全校验未通过。请使用普通文件，并移除被拒绝的项目。'
 if(/size_limit|bundle_limit|batch_limit|file_limit|depth|too_many/u.test(msg))return '所选文件超过大小、数量或目录深度限制。'
 if(/main_document_missing|skill_main|document_not_found|utf8|front_matter|skill_document/u.test(msg))return '未找到有效的 UTF-8 SKILL.md，或主文档格式不正确。'
 if(/tool|holdout|rubric|grading/u.test(msg))return '留出用例、评分规则或工具隔离校验未通过，请核对后重试。'
 if(/model|eval_policy|not_evaluable|provider/u.test(msg))return '评测模型或评测条件尚未就绪。请核对已固定的评测模型和用例。'
 if(/assistant_session_required/u.test(msg))return '请先打开运维助手，再启用经过签核的 Skill。'
 if(/owner|scope_denied/u.test(msg))return '当前账号没有执行此操作的权限。'
 if(/directory_selection/u.test(msg))return '浏览器没有返回完整目录结构，请改用 ZIP 或单文件导入。'
 return '操作未完成，原有内容未更改。请核对所选内容或稍后重试。'
}
export interface LocalFile {name:string;size:number;webkitRelativePath:string;arrayBuffer():Promise<ArrayBuffer>}
export interface PreparedUpload {bundlePayload:SkillPayload;ignored:number;size:number}
function b64(bytes:Uint8Array){
 let output=''
 for(let i=0;i<bytes.length;i+=8192)output+=String.fromCharCode(...bytes.subarray(i,i+8192))
 return btoa(output)
}
const housekeeping=(path:string)=>path.split('/').some(p=>p==='__MACOSX'||p==='.DS_Store'||p.startsWith('._'))
const fail=(reason:string):never=>{throw Error(reason)}
async function bytesOf(file:LocalFile,signal?:AbortSignal){
 signal?.throwIfAborted()
 const bytes=new Uint8Array(await file.arrayBuffer())
 signal?.throwIfAborted()
 if(bytes.byteLength!==file.size)fail('preview_digest_mismatch')
 return bytes
}
/** File-picker payloads are bounded before reading, never paths for the server to open. */
export async function prepareSkillUpload(kind:UploadKind,files:readonly LocalFile[],signal?:AbortSignal):Promise<PreparedUpload>{
 signal?.throwIfAborted()
 if(!files.length||files.length>4736)fail('skill_file_limit')
 if(kind==='document'||kind==='zip'){
  const file=files[0]!
  if(files.length!==1||!file.size||file.size>(kind==='document'?48*KiB:4*MiB))fail('skill_file_size_limit')
  if(kind==='document'&&file.name!=='SKILL.md')fail('skill_main_document_missing')
  if(kind==='zip'&&!/\.zip$/iu.test(file.name))fail('invalid_skill_zip')
  const bytes=await bytesOf(file,signal)
  return {bundlePayload:kind==='document'
    ?{kind,filename:'SKILL.md',document:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}
    :{kind,name:file.name,archiveBase64:b64(bytes)},ignored:0,size:file.size}
 }
 const root=files[0]!.webkitRelativePath?.split('/')[0]
 if(!root||root.startsWith('.'))return fail('directory_selection')
 const selected:{path:string;file:LocalFile}[]=[]
 let ignored=0,size=0
 for(const file of files){
  const prefix=root+'/'
  if(!file.webkitRelativePath.startsWith(prefix))fail('directory_selection')
  const path=file.webkitRelativePath.slice(prefix.length),parts=path.split('/')
  if(housekeeping(path)){ignored++;continue}
  if(parts.length>9)fail('skill_depth_limit')
  if(parts.some(p=>!p||p==='.'||p==='..')||/[\\:\x00-\x1f\x7f]/u.test(path))fail('invalid_skill_path')
  if(file.size>MiB||parts.at(-1)==='SKILL.md'&&file.size>48*KiB)fail('skill_file_size_limit')
  size+=file.size
  if(size>(kind==='directory'?4*MiB:32*MiB))fail('skill_bundle_size_limit')
  selected.push({path,file})
 }
 if(!selected.length||kind==='directory'&&selected.length>128)fail('skill_file_limit')
 const encoded=[]
 for(const row of selected)encoded.push({path:row.path,dataBase64:b64(await bytesOf(row.file,signal))})
 return {bundlePayload:{kind,name:root,files:encoded},ignored,size}
}
export function skillScopes(values:Readonly<Record<string,string>>,preview:SkillImportPreview):SkillScope[]{
 return preview.candidates.flatMap(p=>'error' in p?[]:[{candidatePath:p.candidatePath,scopeLabel:values[p.candidatePath]?.trim()||p.scopeLabel}])
}
export function skillSelections(preview:SkillImportPreview,selected:readonly string[]):SkillCommitRequest['selections']{
 const pick=new Set(selected)
 const rows=preview.candidates.flatMap(x=>'error' in x||!pick.has(x.candidatePath)?[]:[x])
 if(!rows.length||rows.length!==pick.size)fail('invalid_skill_selection')
 for(const x of rows)if(x.conflicts.some(c=>pick.has(c)))fail('duplicate_skill_selection')
 return rows.map(x=>({candidatePath:x.candidatePath,scopeLabel:x.scopeLabel,expectedSourceSha256:x.sourceSha256,previewBinding:x.previewBinding}))
}
export type TextBlock={kind:'heading'|'paragraph'|'code'|'bullet';text:string;level?:number}
/** Preview understands only selected Markdown block syntax; no HTML, SVG, link, image, or URL DOM sink. */
export function skillTextBlocks(source:string):TextBlock[]{
 const blocks:TextBlock[]=[],lines=source.split(/\r?\n/u)
 if(lines[0]?.replace(/^\ufeff/u,'')==='---'){
  const end=lines.indexOf('---',1)
  if(end>0)lines.splice(0,end+1)
 }
 let code:string[]|undefined, fence=''
 for(const line of lines){
  const opener=line.match(/^\s*(```+|~~~+)/u)?.[1]
  if(code){
   if(opener&&opener[0]===fence[0]&&opener.length>=fence.length&&line.trim()===opener){blocks.push({kind:'code',text:code.join('\n')});code=undefined}
   else code.push(line)
   continue
  }
  if(opener){code=[];fence=opener;continue}
  const h=/^(#{1,6})\s+(.+)$/u.exec(line)
  if(h){blocks.push({kind:'heading',level:h[1]!.length,text:h[2]!});continue}
  const item=/^\s*(?:[-*+]\s+|\d+\.\s+)(.+)$/u.exec(line)
  if(item){blocks.push({kind:'bullet',text:item[1]!});continue}
  if(line.trim())blocks.push({kind:'paragraph',text:line})
 }
 if(code)blocks.push({kind:'code',text:code.join('\n')})
 return blocks
}
