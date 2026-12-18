import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {crc32,inflateRawSync} from 'node:zlib'
import {isMap,isScalar,parseDocument} from 'yaml'
import type {OpsStore} from '@cluskit/plugin-ops-store'

type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Sql=Parameters<Parameters<Store['writeTx']>[0]>[0]
export const skillImportLimits={maxDepth:8,maxCandidates:32,maxFiles:128,mainBytes:48*1024,fileBytes:1024*1024,bundleBytes:4*1024*1024,batchBytes:32*1024*1024} as const
const L=skillImportLimits, maxEntries=L.maxFiles*L.maxCandidates+640
const hash=(data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex')
const stamp=(x:unknown)=>hash(JSON.stringify(x))
const sort=(a:string,b:string)=>a<b?-1:a>b?1:0
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const forbiddenPath=/[\\:<>"|?*\p{Cc}\p{Cf}\p{Cs}]/u
// Finder metadata is recognized narrowly: it never makes hidden content
// or arbitrary contents of __MACOSX trusted. This importer extracts nothing.
function housekeeping(p:string){return p==='.DS_Store'||p.startsWith('._')}
class SkillImportError extends Error{}
function fail(code:string):never{throw new SkillImportError(code)}
function exact(v:unknown, keys:readonly string[]):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v))||Object.keys(v).some(k=>!keys.includes(k)))fail('invalid_skill_import')
 return v as Record<string,unknown>
}
function safePath(v:unknown,depth=L.maxDepth+1){
 if(typeof v!=='string'||!v.length||Buffer.byteLength(v)>512||forbiddenPath.test(v)||v!==v.normalize('NFC'))fail('invalid_skill_path')
 const parts=v.split('/')
 if(parts.length>depth)fail('skill_depth_limit')
 for(const p of parts)if(!p||Buffer.byteLength(p)>160||p.trim()!==p||p.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(p))fail('invalid_skill_path')
 return v
}
const filename=(v:unknown)=>safePath(v,1)
const role=(p:string):SkillFileRole=>p==='SKILL.md'?'main':p.startsWith('references/')?'reference':p.startsWith('assets/')?'asset':p.startsWith('scripts/')?'script':'other'
function pathDisposition(path:string,directory=false):'retain'|'metadata'{
 const p=path.split('/'),leaf=p.at(-1)!,meta=p.includes('__MACOSX')
 if(!directory&&housekeeping(leaf)&&p.slice(0,-1).every(x=>!x.startsWith('.')))return 'metadata'
 if(directory&&meta&&p.every(x=>!x.startsWith('.')))return 'metadata'
 if(meta||p.some(x=>x.startsWith('.')))fail('hidden_skill_entry')
 return 'retain'
}
type PathEntry={exact:string;directory:boolean;explicit:boolean}
class Paths{
 readonly seen=new Map<string,PathEntry>()
 register(path:string,directory=false){
   const parts=path.split('/')
   let parent=''
   for(const [i,part] of parts.entries()){
     parent+=i===0?part:'/'+part
     const key=parent.toLowerCase(),existing=this.seen.get(key),last=i===parts.length-1,dir=!last||directory
     if(existing&&(existing.exact!==parent||existing.directory!==dir||last&&existing.explicit))fail('duplicate_skill_path')
     this.seen.set(key,{exact:parent,directory:dir,explicit:last||existing?.explicit===true})
   }
 }
}
function measuredBase64(s:unknown,limit:number){
 if(typeof s!=='string'||s.length>Math.ceil(limit/3)*4||s.length%4!==0)fail('skill_file_size_limit')
 if(!/^(?:[A-Za-z0-9+/]*={0,2})$/u.test(s))fail('invalid_skill_base64')
 const bytes=s.length/4*3-(s.endsWith('==')?2:s.endsWith('=')?1:0)
 if(bytes>limit)fail('skill_file_size_limit')
 return bytes
}
function decodeBase64(s:unknown,limit:number){
 const size=measuredBase64(s,limit),b=Buffer.from(s as string,'base64')
 if(b.length!==size||b.toString('base64')!==s)fail('invalid_skill_base64')
 return b
}
function utf8(v:Uint8Array,code:string){
 try{return decoder.decode(v)}catch{return fail(code)}
}
function legalNote(v:unknown,max:number,maybeEmpty=false){
 if(typeof v!=='string'||(!maybeEmpty&&!v.trim())||Array.from(v).length>max||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v))fail('invalid_skill_label')
 return v.trim().normalize('NFC')
}
const scopeName=(v:unknown)=>legalNote(v,40)
const keyOf=(v:unknown)=>typeof v==='string'&&/^[a-zA-Z0-9_.:@/+\-]{1,250}$/u.test(v)?v:fail('invalid_skill_request_key')
export type SkillFileRole='main'|'reference'|'asset'|'script'|'other'
export interface SkillUploadFile{path:string;dataBase64:string}
export type SkillPayload=
 |{kind:'document';filename:'SKILL.md';document:string}
 |{kind:'directory';name:string;files:SkillUploadFile[]}
 |{kind:'zip';name:string;archiveBase64:string}
 |{kind:'batch';name:string;files:SkillUploadFile[]}
export type SkillSourceKind='skill_md_main_document'|'skill_bundle'
export interface SkillFileMeta{path:string;role:SkillFileRole;sizeBytes:number;sha256:string}
type File={path:string;content:Buffer}
type Document={name:string;description:string;instructions:string;unsupportedFields:string[]}
type Prepared={mode:'document'|'directory'|'zip';candidatePath:string;doc:Document;sourceSha256:string;contentDigest:string;
  sourceKind:SkillSourceKind;files:(File&SkillFileMeta)[];ignored:number;sizeBytes:number}
type ErrorCandidate={candidatePath:string;error:string}
export interface SkillScope {candidatePath:string;scopeLabel:string}
export interface SkillDraftSelection extends SkillScope {expectedSourceSha256:string;previewBinding:string}
export interface SkillPreviewRequest {bundlePayload:SkillPayload;scopes?:SkillScope[]}
export interface SkillCommitRequest {bundlePayload:SkillPayload;selections:SkillDraftSelection[];requestKey:string}
export interface SkillDraft {skillId:string;version:number;scopeLabel:string;sourceSha256:string;reviewState:'draft'}
export interface SkillStored {skillId:string;version:number;scopeLabel:string;sourceKind:SkillSourceKind;sourceSha256:string;
  bodySha256:string;reviewState:'draft'|'active'|'stale'|'revoked';staleReason:string|null;revision:number}
export interface SkillRef{skillId:string;version:number}
export interface SkillPreviewCandidate {
 candidatePath:string; mode:'directory'|'zip'|'document'; name:string; description:string; scopeLabel:string; ignored:number; sizeBytes:number;
 sourceKind:SkillSourceKind;sourceSha256:string;previewBinding:string;expectedVersion:number;expectedRevision:number;
 optionalUnsupported:string[]; files:SkillFileMeta[];conflicts:string[]
}
export interface SkillImportPreview {candidates:(SkillPreviewCandidate|ErrorCandidate)[];sourceLabel:string;ignored:number}

function parseSkillDocument(b:Buffer):Document{
 if(!b.length||b.length>L.mainBytes)fail('skill_main_size_limit')
 const text=utf8(b,'invalid_skill_utf8').replace(/^\uFEFF/u,'')
 if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text))fail('invalid_skill_document')
 const lines=text.replaceAll('\r\n','\n').split('\n'),end=lines.indexOf('---',1)
 if(lines[0]!=='---'||end<2)fail('invalid_skill_frontmatter')
 const header=lines.slice(1,end).join('\n'),instructions=lines.slice(end+1).join('\n').trim()
 if(Buffer.byteLength(header)>8192||!instructions)fail('invalid_skill_document')
 let doc:ReturnType<typeof parseDocument>
 try{doc=parseDocument(header,{schema:'core',uniqueKeys:true,strict:true,merge:false})}catch{return fail('invalid_skill_frontmatter')}
 const root=doc.contents
 if(doc.errors.length||doc.warnings.length||!isMap(root)||root.tag||root.anchor||root.items.length>6)fail('invalid_skill_frontmatter')
 function scalar(n:unknown,max:number){
   if(!isScalar(n)||n.tag||n.anchor||typeof n.value!=='string'||Array.from(n.value).length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(n.value))fail('invalid_skill_frontmatter')
   return n.value
 }
 let name='',description=''
 const unsupportedFields:string[]=[]
 for(const pair of root.items){
   const key=scalar(pair.key,64)
   switch(key){
     case 'name':
       name=scalar(pair.value,64)
       if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name))fail('invalid_skill_name')
       break
     case 'description':
       description=scalar(pair.value,1024).trim()
       break
     case 'metadata':{
       const m=pair.value
       if(!isMap(m)||m.tag||m.anchor||m.items.length>32)fail('invalid_skill_frontmatter')
       for(const e of m.items){if(!scalar(e.key,128)||scalar(e.key,128)==='<<')fail('invalid_skill_frontmatter');scalar(e.value,1024)}
       unsupportedFields.push(key);break
     }
     case 'license':case 'compatibility':case 'allowed-tools':scalar(pair.value,1024);unsupportedFields.push(key);break
     default:fail('invalid_skill_frontmatter')
   }
 }
 if(!name||!description)fail('invalid_skill_frontmatter')
 return {name,description,instructions,unsupportedFields:unsupportedFields.sort(sort)}
}

function validatedEntries(input:unknown,max:number,totalLimit:number,maxPerFile:number,limitDepth?:number){
 if(!Array.isArray(input)||!input.length||input.length>max)fail('skill_file_count_limit')
 const paths=new Paths()
 let bytes=0
 return input.map(raw=>{
   const e=exact(raw,['path','dataBase64']),path=safePath(e.path,limitDepth)
   paths.register(path)
   const size=measuredBase64(e.dataBase64,maxPerFile)
   bytes+=size;if(bytes>totalLimit)fail('skill_total_size_limit')
   return {path,dataBase64:e.dataBase64,size}
 })
}
function directory(input:unknown,charge?:(bytes:number)=>void){
 const out:File[]=[]
 let ignored=0
 const entries=validatedEntries(input,L.maxFiles,L.bundleBytes,L.fileBytes)
 charge?.(entries.reduce((n,e)=>n+e.size,0))
 for(const r of entries){
   const b=decodeBase64(r.dataBase64,r.path==='SKILL.md'?L.mainBytes:L.fileBytes)
   if(pathDisposition(r.path)==='metadata')ignored++
   else out.push({path:r.path,content:b})
 }
 return {files:out,ignored}
}
function zip(b:Buffer,charge?:(bytes:number)=>void){
 const invalid=()=>fail('invalid_skill_zip'),paths=new Paths()
 if(b.length<22)invalid()
 let e=b.length-22
 const floor=Math.max(0,e-65535)
 while(e>=floor&&(b.readUInt32LE(e)!==0x06054b50||e+22+b.readUInt16LE(e+20)!==b.length))e--
 if(e<floor)invalid()
 const count=b.readUInt16LE(e+10),len=b.readUInt32LE(e+12),begin=b.readUInt32LE(e+16)
 if(b.readUInt16LE(e+4)!==0||b.readUInt16LE(e+6)!==0||b.readUInt16LE(e+8)!==count||!count||count>L.maxFiles+512||begin+len!==e)invalid()
 const checkExtra=(offset:number,bytes:number)=>{
   const end=offset+bytes
   for(let p=offset;p<end;){
     if(p+4>end)invalid()
     const field=b.readUInt16LE(p),size=b.readUInt16LE(p+2);p+=4
     // Reject ZIP64, Unix link-capable metadata and alternate Unicode paths
     // rather than accepting different addressability in separate readers.
     if(p+size>end||[0x0001,0x000d,0x7075,0x756e,0x9901].includes(field))invalid()
     p+=size
   }
 }
 const entries:{path:string;raw:Buffer;directory:boolean;skip:boolean;method:number;flags:number;crc:number;csize:number;size:number;offset:number}[]=[]
 let bytes=0,files=0,p=begin,ignored=0
 for(let i=0;i<count;i++){
   if(p+46>e||b.readUInt32LE(p)!==0x02014b50)invalid()
   const flags=b.readUInt16LE(p+8),method=b.readUInt16LE(p+10),crc=b.readUInt32LE(p+16),csize=b.readUInt32LE(p+20),size=b.readUInt32LE(p+24)
   const nameLen=b.readUInt16LE(p+28),extra=b.readUInt16LE(p+30),comment=b.readUInt16LE(p+32),ext=b.readUInt32LE(p+38),offset=b.readUInt32LE(p+42)
   if(flags&0x2041)fail('encrypted_skill_zip')
   if((flags&~(method===8?0x080e:0x0808))!==0||![0,8].includes(method)||b.readUInt16LE(p+34)!==0||!nameLen||p+46+nameLen+extra+comment>e)invalid()
   const raw=b.subarray(p+46,p+46+nameLen),display=utf8(raw,'invalid_skill_zip_name')
   const mode=(ext>>>16)&0o170000,directory=display.endsWith('/')
   if((mode!==0&&mode!==0o040000&&mode!==0o100000)||(ext&0x8)!==0)fail('special_skill_zip_entry')
   if((mode===0o040000||Boolean(ext&0x10))&&!directory||mode===0o100000&&directory||directory&&size!==0||method===0&&csize!==size)invalid()
   const path=safePath(directory?display.slice(0,-1):display,L.maxDepth+2)
   paths.register(path,directory)
   const skip=pathDisposition(path,directory)==='metadata'
   checkExtra(p+46+nameLen,extra)
   if(!directory){
     if(++files>L.maxFiles||size>L.fileBytes)fail('skill_file_count_or_size_limit')
     bytes+=size;if(bytes>L.bundleBytes)fail('skill_total_size_limit')
     if(skip)ignored++
   }
   entries.push({path,raw,flags,method,crc,csize,size,offset,directory,skip})
   p+=46+nameLen+extra+comment
 }
 if(p!==e||!files)invalid()
 charge?.(bytes)
 const output:File[]=[]
 const order=entries.sort((a,b)=>a.offset-b.offset)
 let position=0
 for(const x of order){
   const {offset,method,flags,csize,size,crc,raw,path}=x
   if(offset!==position||offset+30>begin||b.readUInt32LE(offset)!==0x04034b50||flags!==b.readUInt16LE(offset+6)||method!==b.readUInt16LE(offset+8))invalid()
   const n=b.readUInt16LE(offset+26),ex=b.readUInt16LE(offset+28),start=offset+30+n+ex,end=start+csize
   if(end>begin||n!==raw.length||!raw.equals(b.subarray(offset+30,offset+30+n)))invalid()
   checkExtra(offset+30+n,ex)
   const local=[b.readUInt32LE(offset+14),b.readUInt32LE(offset+18),b.readUInt32LE(offset+22)],central=[crc,csize,size]
   if(local.some((q,i)=>q!==central[i]&&((flags&8)===0||q!==0)))invalid()
   position=end
   if(flags&8){
     const match=(start:number)=>start+12<=begin&&central.every((q,i)=>b.readUInt32LE(start+4*i)===q)
     if(end+4<=begin&&b.readUInt32LE(end)===0x08074b50&&match(end+4))position=end+16
     else if(match(end))position=end+12
     else invalid()
   }
   const contents=b.subarray(start,end)
   let value:Buffer=contents
   if(method===8){
     try{
       const inflated=inflateRawSync(contents,{maxOutputLength:Math.max(1,size),info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}}
       if(inflated.engine.bytesWritten!==contents.length)invalid()
       value=inflated.buffer
     }catch{return invalid()}
   }
   if(value.length!==size||crc32(value)!==crc)invalid()
   if(!x.directory&&!x.skip)output.push({path,content:value})
 }
 if(position!==begin||!output.length)invalid()
 const mains=output.filter(v=>v.path.split('/').at(-1)?.toLowerCase()==='skill.md')
 if(mains.length!==1||mains[0]?.path.split('/').at(-1)!=='SKILL.md')fail('skill_single_main_required')
 const pieces=mains[0].path.split('/')
 if(pieces.length>2)fail('skill_single_main_required')
 if(pieces.length===2){
   const prefix=pieces[0]+'/'
   if(entries.some(v=>!v.skip&&v.path!==pieces[0]&&!v.path.startsWith(prefix)))fail('skill_zip_multiple_roots')
   for(const v of output)v.path=safePath(v.path.slice(prefix.length))
 }else for(const v of output)safePath(v.path)
 return {files:output,ignored}
}
function finish(mode:Prepared['mode'],candidatePath:string,files:File[],ignored:number):Prepared{
 const main=files.filter(v=>v.path.split('/').at(-1)?.toLowerCase()==='skill.md')
 if(main.length!==1||main[0]?.path!=='SKILL.md')fail('skill_single_main_required')
 const doc=parseSkillDocument(main[0].content)
 const prepared=files.sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path))).map(f=>({...f,role:role(f.path),sizeBytes:f.content.length,sha256:hash(f.content)}))
 // Keep the original Cluskit Go canonical byte identity, independent of
 // deflate mode, ZIP file order, container name and timestamps.
 const legacyManifest=JSON.stringify(prepared.map(({path,role,sizeBytes,sha256})=>({path,size:sizeBytes,role,sha256})))
   .replace(/[&<>\u2028\u2029]/gu,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))
 const contentDigest=hash('skill-bundle\0'+legacyManifest)
 return {mode,candidatePath,doc,files:prepared,sourceSha256:mode==='document'?hash(main[0].content):contentDigest,contentDigest,ignored,
  sourceKind:mode==='document'?'skill_md_main_document':'skill_bundle',sizeBytes:prepared.reduce((n,v)=>n+v.sizeBytes,0)}
}
type Parsed={label:string;ignored:number;entries:(Prepared|ErrorCandidate)[];inputDigest?:string}
function parse(payload:unknown):Parsed{
 const input=exact(payload,['kind','filename','document','name','files','archiveBase64']),kind=input.kind
 if(kind==='document'){
   exact(input,['kind','filename','document'])
   if(input.filename!=='SKILL.md'||typeof input.document!=='string'||/\p{Cs}/u.test(input.document))fail('invalid_skill_document')
   return {label:'SKILL.md',ignored:0,entries:[finish('document','SKILL.md',[{path:'SKILL.md',content:Buffer.from(input.document)}],0)]}
 }
 if(kind!=='directory'&&kind!=='zip'&&kind!=='batch')fail('invalid_skill_import')
 const label=filename(input.name)
 if(pathDisposition(label)!=='retain')fail('invalid_skill_label')
 if(kind==='zip'){
   exact(input,['kind','name','archiveBase64'])
   if(!label.toLowerCase().endsWith('.zip'))fail('invalid_skill_zip')
   const result=zip(decodeBase64(input.archiveBase64,L.bundleBytes))
   return {label,ignored:result.ignored,entries:[finish('zip',label,result.files,result.ignored)]}
 }
 exact(input,['kind','name','files'])
 if(kind==='directory'){
   const result=directory(input.files)
   return {label,ignored:result.ignored,entries:[finish('directory',label,result.files,result.ignored)]}
 }
 // The Browser/desktop picker uploads bounded relative bytes only. The
 // server never traverses host paths. Candidate roots are discovered from
 // SKILL.md, with child documents treated as incompatible nested packages.
 const all=validatedEntries(input.files,maxEntries,L.batchBytes,L.bundleBytes,L.maxDepth+1)
 let ignored=0,size=0
 const charge=(bytes:number)=>{size+=bytes;if(size>L.batchBytes)fail('skill_batch_inflated_limit')}
 const roots=new Map<string,{files:SkillUploadFile[]}>()
 const entries:(Prepared|ErrorCandidate)[]=[]
 const members=all.filter(e=>{
   try{if(pathDisposition(e.path)==='metadata'){ignored++;return false}}
   catch(e2){if(e2 instanceof SkillImportError){ignored++;return false};throw e2}
   return true
 })
 for(const f of members){
   const parts=f.path.split('/')
   if(parts.at(-1)!=='SKILL.md')continue
   const path=parts.length===1?'':parts.slice(0,-1).join('/')
   roots.set(path,{files:[]})
 }
 const archives=members.filter(f=>f.path.toLowerCase().endsWith('.zip')&&![...roots.keys()].some(root=>root===''||f.path.startsWith(root+'/')))
 if(roots.size+archives.length>L.maxCandidates)fail('skill_candidate_limit')
 // A root's path can be at most 8 dirs below the selected folder. Nested
 // independent SKILL.md paths are separate candidates and not packed twice.
 for(const f of [...all].sort((a,b)=>sort(a.path,b.path))){
   const segments=f.path.split('/')
   for(let depth=segments.length-1;depth>=0;depth--){
     const root=segments.slice(0,depth).join('/')
     const candidate=roots.get(root)
     if(!candidate)continue
     const relative=segments.slice(depth).join('/')
     if(typeof f.dataBase64!=='string')fail('invalid_skill_base64')
     candidate.files.push({path:relative,dataBase64:f.dataBase64});break
   }
 }
 function add(candidatePath:string,load:()=>Prepared){
   let candidate:Prepared
   try{candidate=load()}catch(e){if(!(e instanceof SkillImportError)||e.message==='skill_batch_inflated_limit')throw e;entries.push({candidatePath,error:e.message});return}
   entries.push(candidate)
 }
 for(const [root,b] of roots)add(root||label,()=>{
   const result=directory(b.files,charge);return finish('directory',root||label,result.files,result.ignored)
 })
 for(const f of archives)add(f.path,()=>{
   const result=zip(decodeBase64(f.dataBase64,L.bundleBytes),charge);return finish('zip',f.path,result.files,result.ignored)
 })
 if(!entries.length)fail('no_skill_candidates')
 if(new Set(entries.map(e=>e.candidatePath)).size!==entries.length)fail('duplicate_skill_candidate')
 return {label,ignored,inputDigest:stamp(all.map(v=>[v.path,hash(String(v.dataBase64))]).sort((a,b)=>sort(a[0]!,b[0]!))),entries:entries.sort((a,b)=>sort(a.candidatePath,b.candidatePath))}
}

type Latest={skillId:string;version:number;revision:number;sourceSha256:string;reviewState:string}
function latest(d:Sql,scope:string):Latest|null{
 const r=d.prepare('SELECT skill_id,version,revision,source_sha256,review_state FROM skill_bundles WHERE scope_label=? ORDER BY version DESC,skill_id').all(scope)
 if(!r.length)return null
 const p=r[0]!
 // Never append an imported draft to an experience-issued identity.
 // Both preview and transactional commit must see the canonical namespace.
 if(r.some(x=>x.skill_id!=='skill:'+hash(scope)))fail('skill_scope_conflict')
 return {skillId:String(p.skill_id),version:Number(p.version),revision:Number(p.revision),sourceSha256:String(p.source_sha256),reviewState:String(p.review_state)}
}
function readState(d:Sql,write=false){
 const r=d.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(!r)fail('invalid_skill_recovery_state')
 if(write&&r.recovery_quarantine!==0)fail('recovery_quarantine')
 return Number(r.recovery_generation)
}
function asScope(raw:unknown,allowBinding=false){
 const q=exact(raw,allowBinding?['candidatePath','scopeLabel','expectedSourceSha256','previewBinding']:['candidatePath','scopeLabel'])
 return {q,candidatePath:safePath(q.candidatePath),scopeLabel:scopeName(q.scopeLabel)}
}
const assertDigest=(s:unknown)=>typeof s==='string'&&/^[0-9a-f]{64}$/u.test(s)?s:fail('preview_digest_mismatch')
function validateRef(raw:unknown):SkillRef{
 const q=exact(raw,['skillId','version']),skillId=keyOf(q.skillId)
 if(typeof q.version!=='number'||!Number.isSafeInteger(q.version)||q.version<1)fail('invalid_skill_version')
 return {skillId,version:q.version}
}
const projected='skill_id,version,scope_label,source_kind,source_sha256,body_sha256,review_state,stale_reason,revision'
function view(r:Record<string,unknown>):SkillStored{
 return {skillId:String(r.skill_id),version:Number(r.version),scopeLabel:String(r.scope_label),sourceKind:r.source_kind as SkillSourceKind,
  sourceSha256:String(r.source_sha256),bodySha256:String(r.body_sha256),reviewState:r.review_state as SkillStored['reviewState'],
  staleReason:r.stale_reason as string|null,revision:Number(r.revision)}
}
const manifest=(f:File&SkillFileMeta):SkillFileMeta=>({path:f.path,role:f.role,sizeBytes:f.sizeBytes,sha256:f.sha256})
export class SkillImports{
 // Never mint approval from caller hashes alone. The server binds the exact
 // preview to the active service instance, selected scope and current revision.
 readonly #key=randomBytes(32)
 constructor(private readonly store:Store,private readonly now=Date.now){}
 #binding(p:Prepared,scopeLabel:string,base:Latest|null,generation:number,inputDigest?:string){
   return createHmac('sha256',this.#key).update(JSON.stringify([1,generation,p.candidatePath,p.mode,p.sourceSha256,p.contentDigest,scopeLabel,base,inputDigest??null])).digest('hex')
 }
 previewImport(raw:SkillPreviewRequest):SkillImportPreview{
   const req=exact(raw,['bundlePayload','scopes']),batch=parse(req.bundlePayload)
   const scopes=new Map<string,string>()
   if(req.scopes!==undefined){
     if(!Array.isArray(req.scopes)||req.scopes.length>L.maxCandidates)fail('invalid_skill_import')
     for(const a of req.scopes){const {candidatePath,scopeLabel}=asScope(a);if(scopes.has(candidatePath))fail('duplicate_skill_selection');scopes.set(candidatePath,scopeLabel)}
   }
   if([...scopes.keys()].some(p=>!batch.entries.some(e=>e.candidatePath===p&&'doc' in e)))fail('skill_candidate_not_found')
   return this.store.readTx(d=>{
     const gen=readState(d)
     const candidates:(SkillPreviewCandidate|ErrorCandidate)[]=batch.entries.map(p=>{
       if('error' in p)return p
       const scopeLabel=scopes.get(p.candidatePath)??p.doc.name.slice(0,40)
       let base:Latest|null
       try{base=latest(d,scopeLabel)}catch(e){if(e instanceof SkillImportError)return {candidatePath:p.candidatePath,error:e.message};throw e}
       return {candidatePath:p.candidatePath,scopeLabel,mode:p.mode,name:p.doc.name,description:p.doc.description,sizeBytes:p.sizeBytes,ignored:p.ignored,
         sourceKind:p.sourceKind,sourceSha256:p.sourceSha256,previewBinding:this.#binding(p,scopeLabel,base,gen,batch.inputDigest),expectedVersion:base?.version??0,
         expectedRevision:base?.revision??0,optionalUnsupported:p.doc.unsupportedFields,files:p.files.map(manifest),conflicts:[]}
     })
     for(const x of candidates){
       if('error' in x)continue
       const a=batch.entries.find(p=>p.candidatePath===x.candidatePath) as Prepared
       x.conflicts=candidates.flatMap(c=>{
         if(c===x||'error' in c)return []
         const b=batch.entries.find(p=>p.candidatePath===c.candidatePath) as Prepared
         return c.scopeLabel===x.scopeLabel||a.contentDigest===b.contentDigest?[c.candidatePath]:[]
       })
     }
     return {candidates,sourceLabel:batch.label,ignored:batch.ignored}
   })
 }
 commitImportDraft(raw:SkillCommitRequest):{drafts:SkillDraft[]}{
   const q=exact(raw,['bundlePayload','selections','requestKey']),key=keyOf(q.requestKey),batch=parse(q.bundlePayload)
   if(!Array.isArray(q.selections)||!q.selections.length||q.selections.length>L.maxCandidates)fail('invalid_skill_selection')
   const scopes=new Set<string>(),paths=new Set<string>(),contents=new Set<string>()
   const plan=q.selections.map(s=>{
     const {q,candidatePath,scopeLabel}=asScope(s,true),p=batch.entries.find(e=>e.candidatePath===candidatePath)
     if(!p||!('doc' in p))fail('skill_candidate_not_found')
     const binding=assertDigest(q.previewBinding)
     if(assertDigest(q.expectedSourceSha256)!==p.sourceSha256)fail('preview_digest_mismatch')
     if(scopes.has(scopeLabel)||paths.has(candidatePath)||contents.has(p.contentDigest))fail('duplicate_skill_selection')
     scopes.add(scopeLabel);paths.add(candidatePath);contents.add(p.contentDigest)
     return {p,scopeLabel,binding}
   }).sort((a,b)=>sort(a.p.candidatePath,b.p.candidatePath))
   const digest=stamp([batch.inputDigest??null,plan.map(({p,scopeLabel,binding})=>[p.candidatePath,p.mode,p.sourceSha256,scopeLabel,binding])])
   return this.store.writeTx(d=>{
     const generation=readState(d,true),replay=d.prepare('SELECT input_digest,receipt_json FROM skill_import_actions WHERE request_key=?').get(key)
     if(replay){
       if(replay.input_digest!==digest)fail('request_key_conflict')
       return JSON.parse(String(replay.receipt_json)) as {drafts:SkillDraft[]}
     }
     const all=plan.map(entry=>{
       const base=latest(d,entry.scopeLabel)
       if(!timingSafeEqual(Buffer.from(entry.binding,'hex'),Buffer.from(this.#binding(entry.p,entry.scopeLabel,base,generation,batch.inputDigest),'hex')))fail('preview_digest_mismatch')
       if(base?.sourceSha256===entry.p.sourceSha256&&base.reviewState!=='draft')fail('skill_content_already_saved')
       return {...entry,base}
     })
     const data={drafts:all.map(({p,scopeLabel,base}):SkillDraft=>{
       const skillId=base?.skillId??'skill:'+hash(scopeLabel),same=base?.sourceSha256===p.sourceSha256,version=(base?.version??0)+(same?0:1)
       if(!same){
         d.prepare(`INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,revision)
           VALUES(?,?,?,?,?,?,?,'draft',1)`).run(skillId,version,scopeLabel,p.sourceKind,p.sourceSha256,p.doc.instructions,hash(p.doc.instructions))
         const file=d.prepare('INSERT INTO skill_bundle_files(skill_id,version,rel_path,role,size_bytes,sha256,content) VALUES(?,?,?,?,?,?,?)')
         for(const f of p.files)file.run(skillId,version,f.path,f.role,f.sizeBytes,f.sha256,f.content)
       }
       return {skillId,version,scopeLabel,sourceSha256:p.sourceSha256,reviewState:'draft'}
     })}
     d.prepare('INSERT INTO skill_import_actions(request_key,input_digest,receipt_json,created_at) VALUES(?,?,?,?)').run(key,digest,JSON.stringify(data),this.now())
     return data
   })
 }
 listBundles():SkillStored[]{
   return this.store.readTx(d=>d.prepare('SELECT '+projected+' FROM skill_bundles ORDER BY scope_label, skill_id, version DESC').all().map(view))
 }
 bundleDetail(raw:SkillRef):SkillStored&{files:SkillFileMeta[]}{
   const {skillId,version}=validateRef(raw)
   return this.store.readTx(d=>{
     const row=d.prepare('SELECT '+projected+' FROM skill_bundles WHERE skill_id=? AND version=?').get(skillId,version)
     if(!row)fail('skill_bundle_not_found')
     const files=d.prepare('SELECT rel_path,role,size_bytes,sha256 FROM skill_bundle_files WHERE skill_id=? AND version=? ORDER BY rel_path').all(skillId,version)
       .map(x=>({path:String(x.rel_path),role:x.role as SkillFileRole,sizeBytes:Number(x.size_bytes),sha256:String(x.sha256)}))
     return {...view(row),files}
   })
 }
 readBundleFile(raw:SkillRef&{path:string}):SkillFileMeta&{encoding:'utf-8'|'base64';content:string}{
   const q=exact(raw,['skillId','version','path']),{skillId,version}=validateRef({skillId:q.skillId,version:q.version}),path=safePath(q.path)
   return this.store.readTx(d=>{
     const r=d.prepare('SELECT role,size_bytes,sha256,content FROM skill_bundle_files WHERE skill_id=? AND version=? AND rel_path=?').get(skillId,version,path)
     if(!r||!(r.content instanceof Uint8Array))fail('skill_bundle_file_not_found')
     const b=Buffer.from(r.content)
     if(b.length!==r.size_bytes||b.length>L.fileBytes||hash(b)!==r.sha256)fail('skill_file_digest_mismatch')
     const metadata={path,role:r.role as SkillFileRole,sizeBytes:b.length,sha256:String(r.sha256)}
     // No HTML/media mime, data URLs or absolute paths leave the service.
     // Every UTF-8 result is plain source text (including scripts/HTML/SVG).
     try{
       const content=decoder.decode(b)
       if(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(content))return {...metadata,encoding:'utf-8',content}
     }catch{/* Binary viewer uses bytes as Base64, never inline HTML. */}
     return {...metadata,encoding:'base64',content:b.toString('base64')}
   })
 }
}

// A reviewed import uses its own immutable draft identity, never a synthetic
// experience candidate. Verify bytes, parsed body and the original import
// receipt independently. Nothing from the archive is executed or projected.
export function importTextSourceIn(d:Sql,skillId:string,version?:number){
 const row=d.prepare(`SELECT * FROM skill_bundles WHERE skill_id=? AND (? IS NULL OR version=?)
   ORDER BY version DESC LIMIT 1`).get(skillId,version??null,version??null)
 if(!row||row.review_state!=='draft'||row.approved_at!==null||
    !['skill_md_main_document','skill_bundle'].includes(String(row.source_kind))||
    skillId!=='skill:'+hash(String(row.scope_label)))return fail('rsi_import_source_changed')
 if(version===undefined)latest(d,String(row.scope_label))
 const items=d.prepare(`SELECT * FROM skill_bundle_files WHERE skill_id=? AND version=? ORDER BY rel_path`).all(skillId,row.version!)
 if(!items.length)return fail('rsi_import_source_changed')
 if(row.source_kind==='skill_md_main_document'&&items.length!==1)return fail('rsi_import_source_changed')
 const files:File[]=[]
 const paths=new Paths()
 for(const item of items){
   if(typeof item.rel_path!=='string'||!(item.content instanceof Uint8Array)||
      item.content.length!==item.size_bytes||hash(item.content)!==item.sha256)return fail('rsi_import_source_changed')
   const relPath=safePath(item.rel_path)
   paths.register(relPath)
   if(item.role!==role(relPath))return fail('rsi_import_source_changed')
   files.push({path:relPath,content:Buffer.from(item.content)})
 }
 const main=items.find(x=>x.rel_path==='SKILL.md'&&x.role==='main')
 if(!main)return fail('rsi_import_source_changed')
 const parsed=finish(row.source_kind==='skill_bundle'?'directory':'document','SKILL.md',files,0)
 const body=parsed.doc.instructions
 if(row.source_sha256!==parsed.sourceSha256||row.instructions!==body||row.body_sha256!==hash(body)||
   !d.prepare(`SELECT 1 FROM skill_import_actions a,json_each(a.receipt_json,'$.drafts') j
    WHERE json_extract(j.value,'$.skillId')=? AND json_extract(j.value,'$.version')=?
    AND json_extract(j.value,'$.sourceSha256')=? AND json_extract(j.value,'$.scopeLabel')=?
    AND json_extract(j.value,'$.reviewState')='draft' LIMIT 1`).get(skillId,row.version!,parsed.sourceSha256,row.scope_label!))fail('rsi_import_source_changed')
 const origin={skillId,version:Number(row.version),revision:Number(row.revision),scopeLabel:String(row.scope_label),
   sourceKind:parsed.sourceKind,sourceSha256:parsed.sourceSha256,bodySha256:hash(body)}
 return {...origin,body,digest:stamp(origin)}
}
