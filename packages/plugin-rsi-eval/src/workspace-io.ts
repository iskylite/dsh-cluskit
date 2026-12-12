import type {Context} from '@deepseek-ai/cordis'
import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {lstatSync,realpathSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {basename,extname,isAbsolute,join,normalize,relative,sep} from 'node:path'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {verifiedReceipt} from './accepted-receipt.ts'
import {assertArtifactOriginIn,reportArtifactId,assertAssistantDisplayIn,assertLogicalSourceIn,assertTaskAssistantIn,assertMaterialAssistantIn,sourceSessionsIn,type AssistantBinding,type OpsStore} from '@cluskit/plugin-ops-store'
import {redactContextText} from './context-selection.ts'
import {materialWorkspaceSourceIn,materialWorkspacePath} from './material-source.ts'

type WorkspaceStore=Pick<OpsStore,'readTx'|'writeTx'>
type Tx=Parameters<Parameters<WorkspaceStore['writeTx']>[0]>[0]
type DbValue=string|number|bigint|null|Uint8Array
const max=10*1024*1024, ttl=24*60*60*1000
const fail=(reason:string):never=>{throw Error(reason)}
const sha=(bytes:string|Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
const digest=(x:unknown)=>sha(JSON.stringify(x))
const validSha=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/u.test(v)
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:@+/-]{0,249}$/u.test(v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const code=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e?String(e.code):''
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)
const safeText=(bytes:Uint8Array)=>{
 let text=''
 try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)}catch{return fail('workspace_invalid_utf8')}
 if(text.includes('\x00')||Buffer.from(text,'utf8').compare(bytes)!==0)return fail('workspace_invalid_utf8')
 return text
}
const MIME:Readonly<Record<string,string>>={'.md':'text/markdown','.txt':'text/plain','.log':'text/plain','.csv':'text/csv','.tsv':'text/tab-separated-values',
 '.json':'application/json','.yaml':'application/yaml','.yml':'application/yaml'}
const mime=(path:string)=>MIME[extname(path).toLowerCase()]??fail('unsupported_workspace_file')
function relPath(raw:string,prefix:'materials'|'outputs'){
 if(typeof raw!=='string'||!raw||raw.length>500||raw.normalize('NFC')!==raw||/[\\:\x00-\x1f\x7f]/u.test(raw)||isAbsolute(raw))return fail('unsafe_workspace_path')
 const parts=(raw.startsWith(prefix+'/')?raw.slice(prefix.length+1):raw).split('/')
 if(parts.length>8||parts.some(p=>!p||p.startsWith('.')||p.trim()!==p||p.endsWith('.')||Buffer.byteLength(p)>128||
   /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(p)))return fail('unsafe_workspace_path')
 return parts
}
const exactRequest=(v:unknown)=>id(v)?v:fail('invalid_workspace_request_key')
function authority(tx:Tx,session:string,trustedSource=false){
 if(!id(session))return fail('workspace_owner_session_required')
 try{if(trustedSource)assertLogicalSourceIn(tx,session);else assertAssistantDisplayIn(tx,session)}catch{return fail('workspace_owner_session_required')}
 const r=tx.prepare('SELECT recovery_generation,recovery_quarantine FROM runtime_state WHERE singleton=1').get()
 if(!r||r.recovery_quarantine!==0||!positive(r.recovery_generation))return fail('recovery_quarantine')
 return r.recovery_generation
}
function task(tx:Tx,q:{sessionId:string;taskId:string;expectedRevision:number}){
 const generation=authority(tx,q.sessionId)
 if(!id(q.taskId)||!positive(q.expectedRevision))return fail('invalid_workspace_task')
 let row:ReturnType<ReturnType<Tx['prepare']>['get']>
 try{row=assertTaskAssistantIn(tx,q.sessionId,q.taskId)}catch{return fail('workspace_task_revision_conflict')}
 if(!row||row.revision!==q.expectedRevision||row.control_intent!=='run'||row.status==='cancelled')return fail('workspace_task_revision_conflict')
 return {row,generation,control:Number(row.control_revision),contract:Number(row.current_contract_revision)}
}
function prior(tx:Tx,key:string,action:string,binding:string,generation:number){
 const r=tx.prepare('SELECT * FROM rsi_workspace_requests WHERE request_key=?').get(key)
 if(r&&(r.action!==action||r.input_digest!==binding||r.generation!==generation))return fail('workspace_request_key_conflict')
 return r
}
function put(tx:Tx,key:string,action:string,binding:string,oid:string,generation:number,now:number,status='applied'){
 tx.prepare('INSERT INTO rsi_workspace_requests VALUES(?,?,?,?,?,?,?)').run(key,action,binding,oid,generation,status,now)
}
interface FileSnapshot {bytes:Buffer;sha256:string;identity:string;fingerprint:string}
interface DirectorySnapshot {path:string;identity:string;mode:number}
function identity(s:{dev:bigint;ino:bigint}){return [s.dev,s.ino].join(':')}
function equivalent(x:FileSnapshot|null,y:FileSnapshot|null){return (x?.identity??null)===(y?.identity??null)&&(x?.sha256??null)===(y?.sha256??null)}
async function safeDir(path:string,allowAlias=false){
 const s=await lstat(path,{bigint:true}),actual=await realpath(path)
 const alias=allowAlias&&process.platform==='darwin'&&/^\/(?:var|tmp|etc)\//u.test(path)?'/private'+path:path
 if(!s.isDirectory()||s.uid!==BigInt(process.geteuid?.()??-1)||(s.mode&0o022n)||actual!==path&&actual!==alias)return fail('unsafe_workspace_directory')
 return {path:actual,identity:identity(s),mode:Number(s.mode)}
}
async function makeDir(path:string){
 try{await mkdir(path,{mode:0o700})}catch(e){if(code(e)!=='EEXIST')throw e}
 return safeDir(path)
}
// POSIX Node lacks openat/renameat and /dev/fd/N/child does not resolve on
// macOS. An isolated Node child verifies the kernel-pinned working-directory
// inode and uses basename-only relative syscalls. Replacing an ancestor after
// validation cannot redirect these operations onto an attacker-selected path.
const anchoredScript=String.raw`
 import { open, lstat, link, rename, stat, unlink } from 'node:fs/promises'
 import { constants } from 'node:fs'
 import { createHash } from 'node:crypto'
 const [directory,op,name,other] = process.argv.slice(1), max=10*1024*1024
 const inode=s=>[s.dev,s.ino].join(':')
 const stamp=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,s.mode].join(':')
 const hash=b=>createHash('sha256').update(b).digest('hex')
 const named=n=>typeof n==='string'&&n.length>0&&n!=='.'&&n!=='..'&&!/[\/\\\x00-\x1f\x7f]/u.test(n)
 const assert=(value,c)=>{if(!value)throw new Error(c)}
 async function read(path,missing){
  let f
  try{f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)}
  catch(e){if(e.code==='ENOENT'&&missing)return null;throw new Error('unsafe_workspace_file')}
  try{
   const before=await f.stat({bigint:true})
   assert(before.isFile()&&before.uid===BigInt(process.geteuid())&&before.nlink===1n&&!(before.mode&0o022n)&&before.size>=0n&&before.size<=BigInt(max),'unsafe_workspace_file')
   const b=Buffer.alloc(Number(before.size));let at=0
   while(at<b.length){const next=await f.read(b,at,b.length-at,at);assert(next.bytesRead,'workspace_file_changed');at+=next.bytesRead}
   const after=await f.stat({bigint:true}),live=await lstat(path,{bigint:true})
   assert(stamp(before)===stamp(after)&&stamp(after)===stamp(live),'workspace_file_changed')
   return {bytes:b.toString('base64'),sha256:hash(b),identity:inode(live),fingerprint:stamp(live)}
  }finally{await f.close()}
 }
 async function run(){
  const dir=await stat('.',{bigint:true})
  assert(dir.isDirectory()&&dir.uid===BigInt(process.geteuid())&&!(dir.mode&0o022n)&&inode(dir)===directory,'workspace_directory_rebound')
  if(op==='sync'){const f=await open('.',constants.O_RDONLY);try{await f.sync();return null}finally{await f.close()}}
  assert(named(name),'unsafe_workspace_path')
  if(op==='read')return read(name,other==='missing')
  if(op==='write'){
   const chunks=[];let length=0
   for await(const chunk of process.stdin){length+=chunk.length;assert(length<=max,'workspace_file_too_large');chunks.push(chunk)}
   const f=await open(name,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600)
   try{await f.writeFile(Buffer.concat(chunks));await f.sync();return inode(await f.stat({bigint:true}))}finally{await f.close()}
  }
  if(op==='remove'){
   const s=await lstat(name,{bigint:true}).catch(e=>{if(e.code!=='ENOENT')throw e;return null})
   if(s?.isFile()&&inode(s)===other)await unlink(name)
   return null
  }
  assert(named(other),'unsafe_workspace_path')
  if(op==='link'){await link(name,other);return null}
  if(op==='park'){
   try{await lstat(other);throw new Error('workspace_publication_staging_conflict')}catch(e){if(e.code!=='ENOENT')throw e}
   await rename(name,other);return null
  }
  throw new Error('invalid_workspace_io')
 }
 try{process.stdout.write(JSON.stringify({ok:true,value:await run()}))}
 catch(e){process.stdout.write(JSON.stringify({ok:false,reason:e.code??e.message}))}
 `
interface Anchored {dir:string;directoryIdentity:string}
function boundOp(node:Anchored,op:string,filename='',other='',input?:Uint8Array):Promise<unknown>{
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,['--input-type=module','-e',anchoredScript,node.directoryIdentity,op,filename,other],{
   cwd:node.dir,shell:false,windowsHide:true,env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:undefined}:{NODE_OPTIONS:undefined},
   stdio:['pipe','pipe','ignore'],
  })
  const chunks:Buffer[]=[];let n=0
  const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('workspace_io_timeout'))},15_000)
  child.on('error',()=>{clearTimeout(timer);reject(Error('workspace_io_unavailable'))})
  child.stdout.on('data',(b:Buffer)=>{n+=b.length;if(n>Math.ceil(max*4/3)+16384){child.kill('SIGKILL');reject(Error('workspace_file_too_large'))}else chunks.push(b)})
  child.stdin.on('error',()=>{/* Child exit/receipt is authoritative. */})
  child.stdin.end(input)
  child.on('close',status=>{
   clearTimeout(timer)
   if(status!==0)return reject(Error('workspace_io_outcome_unknown'))
   try{
    const msg=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(msg.ok===true)resolve(msg.value)
    else reject(Error(typeof msg.reason==='string'&&/^[A-Za-z_]+$/u.test(msg.reason)?msg.reason:'workspace_io_failed'))
   }catch{reject(Error('workspace_io_outcome_unknown'))}
  })
 })
}
async function anchoredFile(dir:Anchored,path:string,allowMissing=false):Promise<FileSnapshot|null>{
 const raw=await boundOp(dir,'read',basename(path),allowMissing?'missing':'required')
 if(raw===null)return null
 if(!raw||typeof raw!=='object')return fail('workspace_io_outcome_unknown')
 const r=raw as Partial<Omit<FileSnapshot,'bytes'>&{bytes:string}>
 if(!validSha(r.sha256)||typeof r.identity!=='string'||typeof r.fingerprint!=='string'||typeof r.bytes!=='string')return fail('workspace_io_outcome_unknown')
 return {identity:r.identity,fingerprint:r.fingerprint,sha256:r.sha256,bytes:Buffer.from(r.bytes,'base64')}
}
async function writePrivate(dir:Anchored,path:string,bytes:Uint8Array){
 const inode=await boundOp(dir,'write',basename(path),'',bytes)
 if(typeof inode!=='string'||!/^\d+:\d+$/u.test(inode))return fail('workspace_io_outcome_unknown')
 return inode
}
const syncDirectory=(dir:Anchored)=>boundOp(dir,'sync')
const removeOwn=(dir:Anchored,path:string,inode:string)=>boundOp(dir,'remove',basename(path),inode)
async function publicState(dir:Anchored,path:string,expectedIdentity:string,expectedSha:string):Promise<boolean>{
 try{const r=await anchoredFile(dir,path);return r?.identity===expectedIdentity&&r.sha256===expectedSha}catch{return false}
}
const oldName=(dir:string,uuid:string)=>join(dir,'.cluskit-'+uuid+'.old')
const tmpName=(dir:string,uuid:string)=>join(dir,'.cluskit-'+uuid+'.tmp')
interface DisplayDiff {kind:'create'|'replace'|'unchanged';prefixLines:number;suffixLines:number;before:string;after:string;truncated:boolean}
function excerpt(bytes:string,limit=4096){let n=0,out='';for(const v of bytes){n+=Buffer.byteLength(v);if(n>limit)break;out+=v}return out}
function diff(old:FileSnapshot|null,next:Buffer):DisplayDiff{
 const was=old?safeText(old.bytes):'',will=safeText(next)
 if((old?.bytes.length??0)+next.length>512*1024)return {kind:old?old.sha256===sha(next)?'unchanged':'replace':'create',prefixLines:0,suffixLines:0,before:excerpt(was),after:excerpt(will),truncated:true}
 const a=old?was.split('\n'):[],b=will.split('\n')
 let prefix=0,suffix=0
 while(prefix<Math.min(a.length,b.length)&&a[prefix]===b[prefix])prefix++
 while(suffix<Math.min(a.length-prefix,b.length-prefix)&&a[a.length-suffix-1]===b[b.length-suffix-1])suffix++
 const before=a.slice(prefix,a.length-suffix).join('\n'),after=b.slice(prefix,b.length-suffix).join('\n')
 return {kind:old?old.sha256===sha(next)?'unchanged':'replace':'create',prefixLines:prefix,suffixLines:suffix,before:excerpt(before),after:excerpt(after),
  truncated:Buffer.byteLength(before)>4096||Buffer.byteLength(after)>4096}
}
export interface MaterialAdmission {sessionId:string;relPath:string;expectedSha256?:string;requestKey:string}
export interface MaterialBytesAdmission {sessionId:string;filename:string;bytes:Uint8Array;requestKey:string;
 source:{kind:'native-file-upload';receiptId:string;attachmentId:string;name:string;sha256:string}}
type ReportRef=Omit<Extract<Parameters<typeof verifiedReceipt>[2],{kind:'report'}>,'sessionId'|'taskId'>
export type StageArtifact={sessionId:string;taskId:string;expectedRevision:number;filename:string;requestKey:string}&(
 {text:string;reportRef?:never}|{reportRef:ReportRef;text?:never})
export interface PreviewPublication {sessionId:string;taskId:string;expectedRevision:number;artifactId:string;targetRelPath:string;requestKey:string}
export interface ConfirmPublication {sessionId:string;publicationId:string;previewDigest:string;expectedOldSha256:string|null}
export interface VerifyAcceptance {sessionId:string;taskId:string;expectedRevision:number;publicationIds:string[];requestKey:string;note?:string}
export interface PublicationPreview {publicationId:string;targetRelPath:string;targetSha256:string;expectedOldSha256:string|null;
 previewDigest:string;expiresAt:number;state:'pending'|'dispatched'|'applied'|'rejected'|'unknown';diff:DisplayDiff}
export interface MaterialView {materialId:string;relPath:string;sizeBytes:number;sha256:string;injectable:boolean}
type PublicationRow=Record<string,DbValue>
const display=(p:PublicationRow):PublicationPreview=>({
 publicationId:String(p.id),targetRelPath:String(p.target_rel_path),targetSha256:String(p.target_sha256),expectedOldSha256:p.expected_old_sha256 as string|null,
 previewDigest:String(p.preview_digest),expiresAt:Number(p.expires_at),state:p.status as PublicationPreview['state'],diff:JSON.parse(String(p.diff_json)) as DisplayDiff,
})
function publication(tx:Tx,session:string,pid:string){
 authority(tx,session)
 if(!id(pid))return fail('invalid_workspace_publication')
 const p=tx.prepare(`SELECT p.*, b.session_id,b.generation,b.contract_revision,b.control_revision,b.workspace_digest,b.dir_identity,b.preview_digest,
  b.target_identity,b.diff_json,b.staged_id,b.stage_identity FROM publications p
  JOIN rsi_publication_bindings b ON b.publication_id=p.id WHERE p.id=?`).get(pid)
 if(!p)return fail('workspace_publication_unavailable')
 let owner:ReturnType<typeof assertTaskAssistantIn>
 try{owner=assertTaskAssistantIn(tx,session,String(p.task_id))}catch{return fail('workspace_publication_unavailable')}
 if(p.session_id!==owner.session_id)return fail('workspace_publication_unavailable')
 return p
}
function approvalDigest(p:PublicationRow,owner:AssistantBinding){
 return digest([p.id,p.session_id,p.task_id,p.task_revision,p.control_revision,p.contract_revision,p.generation,p.artifact_id,p.target_sha256,
  p.target_rel_path,p.workspace_digest,p.dir_identity,p.expected_old_sha256,p.target_identity,JSON.parse(String(p.diff_json)),p.expires_at,owner])
}
const outputName=(path:string)=>path.normalize('NFC').toLocaleLowerCase('en-US')
/** A claim excludes concurrent writes; releasing it does not transfer ownership
 * of the output. Keep the same Unicode key as acceptance (SQLite NOCASE is
 * ASCII-only). Check before reading a diff and again under the writer lock.
 * Never disclose another task's name/content or assume an unbound legacy row
 * belongs to this workspace. An unresolved write is reconciled by ID only. */
function outputAvailable(tx:Tx,workspace:string,target:string,taskId:string){
 const name=outputName(target),pathKey=digest([workspace,name])
 if(tx.prepare('SELECT 1 FROM rsi_output_claims WHERE path_key=?').get(pathKey))return fail('workspace_publication_target_busy')
 // Page within the current snapshot: rowid is only a scan cursor, never identity.
 // A restore re-creates directories, so an earlier generation's digest
 // cannot identify or exclude the current destination. Reserve that name
 // without granting the old approval or reading the prior owner's bytes.
 const query=tx.prepare(`SELECT p.rowid AS cursor,p.target_rel_path,p.status,b.workspace_digest
  FROM publications p LEFT JOIN rsi_publication_bindings b ON b.publication_id=p.id
  WHERE p.rowid>? AND p.status IN ('applied','dispatched','unknown')
   AND (b.publication_id IS NULL OR b.generation<>(SELECT recovery_generation FROM runtime_state WHERE singleton=1)
    OR (b.workspace_digest=? AND (p.task_id<>? OR p.status<>'applied')))
  ORDER BY p.rowid LIMIT 128`)
 let cursor=Number.MIN_SAFE_INTEGER
 for(;;){
  const rows=query.all(cursor,workspace,taskId)
  for(const row of rows){
   const path=outputName(String(row.target_rel_path))
   if(path!==name&&!(row.workspace_digest===null&&'outputs/'+path===name))continue
   if(row.workspace_digest!==workspace)return fail('workspace_publication_target_unverified')
   return fail(row.status==='applied'?'workspace_publication_target_owned':'workspace_publication_target_busy')
  }
  if(rows.length<128)return pathKey
  cursor=Number(rows.at(-1)!.cursor)
 }
}
function eligible(tx:Tx,session:string,p:PublicationRow,confirm=false){
 const t=task(tx,{sessionId:session,taskId:String(p.task_id),expectedRevision:Number(p.task_revision)})
 if(t.generation!==p.generation||t.control!==p.control_revision||t.contract!==p.contract_revision)return fail('workspace_publication_revision_conflict')
 if(confirm&&approvalDigest(p,assertAssistantDisplayIn(tx,session))!==p.preview_digest)return fail('workspace_preview_binding_changed')
}
// The immutable BLOB only proves content. Its unique committed stage request
// identifies the owner's input revision and recovery generation. A logical
// assistant may change display between stage and a NEW preview; the original
// digest still belongs to its historical display, not an unrelated assistant.
function assertArtifactSource(tx:Tx,session:string,p:PublicationRow){
 assertArtifactOriginIn(tx,String(p.artifact_id))
 const rows=tx.prepare(`SELECT a.filename,r.input_digest,r.state,r.generation FROM artifacts a
  JOIN rsi_workspace_requests r ON r.action='artifact' AND r.object_id=a.artifact_id
  JOIN tasks t ON t.id=a.task_id AND t.session_id=a.session_id
  WHERE a.artifact_id=? AND a.task_id=? AND a.task_revision=? AND a.sha256=? LIMIT 2`)
  .all(p.artifact_id!,p.task_id!,p.contract_revision!,p.target_sha256!)
 const source=rows[0]
 if(rows.length!==1||!source||source.state!=='applied'||source.generation!==p.generation||typeof source.filename!=='string')
  return fail('workspace_artifact_source_changed')
 const parts=source.filename.split('/')
 const matches=(sid:string)=>source.input_digest===digest([sid,p.task_id,p.task_revision,parts,p.target_sha256])
 if(!matches(session)&&!sourceSessionsIn(tx,session).some(matches))return fail('workspace_artifact_source_changed')
}
function artifact(tx:Tx,session:string,taskId:string,aid:string){
 const owner=assertTaskAssistantIn(tx,session,taskId)
 const a=tx.prepare('SELECT * FROM artifacts WHERE artifact_id=? AND session_id=? AND task_id=?').get(aid,owner.session_id!,taskId)
 if(!a||!validSha(a.sha256)||!(a.content instanceof Uint8Array)||a.content.byteLength!==a.size_bytes||a.content.byteLength>max||
    sha(a.content)!==a.sha256)return fail('workspace_artifact_unavailable')
 return {id:String(a.artifact_id),sha256:a.sha256,bytes:Buffer.from(a.content),filename:String(a.filename),revision:Number(a.task_revision)}
}

// Compare metadata to the pinned read, not to a new path-based read. This
// narrows the observation window; SQLite cannot lock out external POSIX writers.
interface PublicationProof {directories:DirectorySnapshot[];path:string;fingerprint:string}
function unchangedAtSettlement(proof:PublicationProof){
 try{
  const uid=BigInt(process.geteuid?.()??-1)
  for(const d of proof.directories){
   const s=lstatSync(d.path,{bigint:true})
   if(!s.isDirectory()||s.uid!==uid||identity(s)!==d.identity||Number(s.mode)!==d.mode||realpathSync.native(d.path)!==d.path)return false
  }
  const f=lstatSync(proof.path,{bigint:true})
  return f.isFile()&&f.uid===uid&&f.nlink===1n&&
   [f.dev,f.ino,f.size,f.mtimeNs,f.ctimeNs,f.mode].join(':')===proof.fingerprint
 }catch{return false}
}
export interface PublicationCheck {
 sessionId:string;taskId:string;publicationId:string;generation:number;bindingRevision:number
 expectedRevision:number;expectedControlRevision:number;contractRevision:number;previewDigest:string;sha256:string
}
type CheckActor=Pick<Context,'invocation'>
const checkKeys=['sessionId','taskId','publicationId','generation','bindingRevision','expectedRevision','expectedControlRevision','contractRevision','previewDigest','sha256'] as const
// A lookup can settle an effect and release its claim. A publication ID alone
// does not prove which assistant binding or result the operator reviewed.
export function publicationCheck(input:unknown):PublicationCheck{
 if(!input||typeof input!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(input))||
    Object.keys(input).length!==checkKeys.length||!checkKeys.every(k=>Object.hasOwn(input,k)))return fail('invalid_publication_check')
 const q={...input} as PublicationCheck
 if(!id(q.sessionId)||!id(q.taskId)||!id(q.publicationId)||!positive(q.generation)||!positive(q.bindingRevision)||
    !positive(q.expectedRevision)||!positive(q.expectedControlRevision)||!positive(q.contractRevision)||
    !validSha(q.previewDigest)||!validSha(q.sha256))return fail('invalid_publication_check')
 return q
}
function checkPublicationIn(tx:Tx,actor:CheckActor,q:PublicationCheck){
 const active=actor.invocation
 if(active?.peer.principal.kind!=='owner'||active.signal?.aborted)return fail('rsi_owner_required')
 const p=publication(tx,q.sessionId,q.publicationId)
 const applied=p.status==='applied'
 if(!applied&&p.status!=='unknown'&&p.status!=='dispatched'||p.task_id!==q.taskId||p.task_revision!==q.expectedRevision||
    p.control_revision!==q.expectedControlRevision||p.contract_revision!==q.contractRevision||p.generation!==q.generation||
    p.preview_digest!==q.previewDigest||p.target_sha256!==q.sha256||
    assertAssistantDisplayIn(tx,q.sessionId).revision!==q.bindingRevision)return fail('workspace_publication_revision_conflict')
 // Recompute the original approval on this binding; never refresh it from a newer display.
 eligible(tx,q.sessionId,p,true)
 const op='publication:'+q.publicationId
 const records=tx.prepare(`SELECT o.effect_state,w.wait_id,w.kind,w.target_ref,w.version,w.deadline_at,w.closed_at,w.close_reason
   FROM ops_operations o JOIN ops_waits w ON w.operation_id=o.operation_id
   WHERE o.operation_id=? AND o.task_id=? AND o.kind='publication' AND o.provider_id='rsi:local-workspace'
    AND o.generation=? AND o.request_key=? AND o.params_digest=? LIMIT 2`).all(op,q.taskId,q.generation,q.publicationId,q.previewDigest)
 const wait=records[0]
 const claim=tx.prepare('SELECT path_key FROM rsi_output_claims WHERE publication_id=?').get(q.publicationId)
 if(records.length!==1||!wait||wait.wait_id!==op+'-wait'||wait.kind!=='workspace_publication'||
    wait.target_ref!==p.target_rel_path||wait.deadline_at!==p.expires_at)return fail('workspace_publication_evidence_mismatch')
 if(applied){
  if(wait.effect_state!=='completed'||wait.version!==2||wait.closed_at!==p.updated_at||wait.close_reason!=='applied'||claim)
   return fail('workspace_publication_evidence_mismatch')
 }else if(wait.effect_state!==p.status||wait.version!==1||wait.closed_at!==null||wait.close_reason!==null||
   claim?.path_key!==digest([p.workspace_digest,outputName(String(p.target_rel_path))]))return fail('workspace_publication_evidence_mismatch')
 return p
}

// Project only an existing operation that can be checked. This is a read of
// the caller's receipt snapshot, not a new approval or a file inspection.
export function reconciliationRefIn(tx:Tx,actor:CheckActor,target:{sessionId:string;taskId:string},publicationId:string):PublicationCheck|undefined{
 try{
  if(actor.invocation?.peer.principal.kind!=='owner'||actor.invocation.signal?.aborted)return
  const p=publication(tx,target.sessionId,publicationId)
  if((p.status!=='unknown'&&p.status!=='dispatched')||p.task_id!==target.taskId||
     typeof p.stage_identity!=='string'||!/^\d+:\d+$/u.test(p.stage_identity)||!id(p.staged_id))return
  const ref=publicationCheck({sessionId:target.sessionId,taskId:target.taskId,publicationId,generation:p.generation,
   bindingRevision:assertAssistantDisplayIn(tx,target.sessionId).revision,expectedRevision:p.task_revision,
   expectedControlRevision:p.control_revision,contractRevision:p.contract_revision,previewDigest:p.preview_digest,sha256:p.target_sha256})
  checkPublicationIn(tx,actor,ref)
  return ref
 }catch{return undefined} // Incomplete historical evidence may still be listed, never acted on.
}

export class WorkspaceIO {
 readonly #publishing=new Set<string>()
 constructor(readonly store:WorkspaceStore,readonly workingDirectory:string,readonly now:()=>number=Date.now,readonly stillCurrent?:()=>boolean){
  if(!isAbsolute(workingDirectory)||workingDirectory==='/'||normalize(workingDirectory)!==workingDirectory)fail('invalid_workspace_root')
 }
 #assertCurrent(){
  if(this.stillCurrent&&this.stillCurrent()!==true)return fail('workspace_root_changed')
 }
 async #target(kind:'materials'|'outputs',parts:readonly string[],create=false,checkCurrent=true){
  if(checkCurrent)this.#assertCurrent()
  const root=await safeDir(this.workingDirectory,true),sub=join(root.path,kind)
  if(checkCurrent)this.#assertCurrent()
  let current=create?await makeDir(sub):await safeDir(sub),directories=[root,current]
  for(const part of parts.slice(0,-1)){current=await safeDir(join(current.path,part));directories.push(current)}
  if(checkCurrent)this.#assertCurrent()
  return {path:join(current.path,parts.at(-1)!),dir:current.path,directoryIdentity:current.identity,directories,dirIdentity:digest(directories.map(d=>d.identity)),workspace:digest([root.path,root.identity])}
 }
 #material(tx:Tx,session:string,mid:string,trustedSource=false):MaterialView{
  this.#assertCurrent()
  authority(tx,session,trustedSource)
  if(!id(mid))return fail('invalid_workspace_material')
  let r:ReturnType<typeof assertMaterialAssistantIn>
  try{r=assertMaterialAssistantIn(tx,session,mid)}catch{return fail('workspace_material_unavailable')}
  if(!r||!validSha(r.sha256)||!positive(r.size_bytes)||r.size_bytes>max)return fail('workspace_material_unavailable')
  return {materialId:mid,relPath:String(r.rel_path),sizeBytes:r.size_bytes,sha256:r.sha256,injectable:r.size_bytes<=32*1024}
 }
 async admitMaterial(q:MaterialAdmission):Promise<MaterialView>{
  this.#assertCurrent()
  const key=exactRequest(q.requestKey),path=relPath(q.relPath,'materials');mime(path.at(-1)!)
  if(q.expectedSha256!==undefined&&!validSha(q.expectedSha256))return fail('invalid_expected_sha')
  const claim=digest([q.sessionId,path,q.expectedSha256??null])
  const existing=this.store.readTx(tx=>prior(tx,key,'material',claim,authority(tx,q.sessionId)))
  if(existing?.state==='applied')return this.store.readTx(tx=>this.#material(tx,q.sessionId,String(existing.object_id)))
  if(existing){
   // A prior commit may have lost the caller's receipt after writing an
   // immutable file. Reconcile that exact staged snapshot; never recopy a
   // possibly changed source or create a different snapshot for this key.
   const pending=this.store.readTx(tx=>this.#material(tx,q.sessionId,String(existing.object_id)))
   const dst=await this.#target('materials',relPath(pending.relPath,'materials'))
   const witness=await anchoredFile(dst,dst.path,true)
   if(!witness||witness.sha256!==pending.sha256||witness.bytes.length!==pending.sizeBytes)return fail('workspace_material_admission_unsettled')
   return this.store.writeTx(tx=>{
    this.#assertCurrent()
    const g=authority(tx,q.sessionId),r=prior(tx,key,'material',claim,g)
    if(r?.object_id!==pending.materialId||!same(pending,this.#material(tx,q.sessionId,pending.materialId)))return fail('workspace_material_admission_conflict')
    tx.prepare("UPDATE rsi_workspace_requests SET state='applied' WHERE request_key=? AND state='prepared'").run(key)
    return pending
   })
  }
  const before=this.store.readTx(tx=>authority(tx,q.sessionId)),origin=await this.#target('materials',path)
  const snapshot=await anchoredFile(origin,origin.path)
  if(!snapshot?.bytes.length||q.expectedSha256&&snapshot.sha256!==q.expectedSha256)return fail('workspace_material_digest_changed')
  const text=safeText(snapshot.bytes)
  if(/<\s*\/?\s*(?:script|iframe|object|embed|svg)\b/iu.test(text))return fail('workspace_unsuitable_material')
  const mid=randomUUID(),saved='snapshot-'+mid+extname(path.at(-1)!).toLowerCase(),relative='materials/'+saved
  this.store.writeTx(tx=>{
   this.#assertCurrent()
   const g=authority(tx,q.sessionId)
   if(g!==before||prior(tx,key,'material',claim,g))return fail('workspace_material_admission_conflict')
   put(tx,key,'material',claim,mid,g,this.now(),'prepared')
   tx.prepare('INSERT INTO materials VALUES(?,?,?,?,?,?,?)').run(mid,q.sessionId,relative,mime(saved),snapshot.bytes.length,snapshot.sha256,this.now())
  })
  const dst=await this.#target('materials',[saved])
  this.#assertCurrent()
  const inode=await writePrivate(dst,dst.path,snapshot.bytes)
  await syncDirectory(dst)
  if(!await publicState(dst,dst.path,inode,snapshot.sha256))return fail('workspace_material_digest_changed')
  return this.store.writeTx(tx=>{
   this.#assertCurrent()
   const g=authority(tx,q.sessionId)
   if(g!==before||prior(tx,key,'material',claim,g)?.object_id!==mid)return fail('workspace_material_admission_conflict')
   const proof=this.#material(tx,q.sessionId,mid)
   if(proof.sha256!==snapshot.sha256||proof.sizeBytes!==snapshot.bytes.length||proof.relPath!==relative)return fail('workspace_material_admission_conflict')
   tx.prepare("UPDATE rsi_workspace_requests SET state='applied' WHERE request_key=? AND state='prepared'").run(key)
   return proof
  })
 }
 async readMaterialChunk(q:{sessionId:string;materialId:string;offset?:number;limit?:number}){return this.#readMaterialChunk(q,false)}
 /** Host-derived archive root. A native display name or RPC path never
  * chooses a workspace, and external working directories cannot be archived. */
 async materialWorkspaceRelRoot():Promise<string>{
  this.#assertCurrent()
  const home=await safeDir(resolveDshHome(),true),workspace=await safeDir(this.workingDirectory,true)
  this.#assertCurrent()
  const root=relative(home.path,workspace.path).split(sep).join('/')
  if(!(root==='workspace'||root.startsWith('workspace/')||root==='cluskit/workspaces'||root.startsWith('cluskit/workspaces/'))
   ||root.split('/').some(part=>!part||part==='.'||part==='..'||/[\\\x00-\x1f\x7f]/u.test(part)))return fail('workspace_material_external_root_unsupported')
  return root
 }
 /** Host-only intake of bytes already resolved from a Session-owned native receipt.
  * It uses the same pinned-directory, exclusive-write and fsync publication as
  * local workspace admissions; a display name is never a source path. */
 async admitMaterialBytes(q:MaterialBytesAdmission):Promise<MaterialView>{
  this.#assertCurrent()
  const key=exactRequest(q.requestKey),parts=relPath(q.filename,'materials')
  if(parts.length!==1||parts[0]!==q.filename)return fail('unsafe_workspace_path')
  const workspaceRelRoot=await this.materialWorkspaceRelRoot()
  const mimeType=mime(q.filename)
  if(!(q.bytes instanceof Uint8Array)||q.bytes.length===0||q.bytes.length>max)return fail('workspace_file_too_large')
  const bytes=Buffer.from(q.bytes),sha256=sha(bytes),text=safeText(bytes)
  if(/<\s*\/?\s*(?:script|iframe|object|embed|svg)\b/iu.test(text))return fail('workspace_unsuitable_material')
  if(!q.source||q.source.kind!=='native-file-upload'||!id(q.source.receiptId)||q.source.name!==q.filename
   ||q.source.sha256!==sha256||q.source.attachmentId!=='sha256:'+sha256)return fail('workspace_material_source_invalid')
  const source={kind:q.source.kind,receiptId:q.source.receiptId,attachmentId:q.source.attachmentId,
   name:q.filename,mimeType,sha256,workspaceRelRoot},sourceJson=JSON.stringify(source),sourceDigest=digest(source)
  const claim=digest([q.sessionId,'native-bytes',q.filename,sha256,sourceDigest])
  const head=this.store.readTx(tx=>({generation:authority(tx,q.sessionId),existing:prior(tx,key,'material',claim,authority(tx,q.sessionId))}))
  if(head.existing){
   const saved=this.store.readTx(tx=>{
    const view=this.#material(tx,q.sessionId,String(head.existing!.object_id))
    const origin=tx.prepare('SELECT source_json,source_digest FROM rsi_material_sources WHERE material_id=?').get(view.materialId)
    if(origin?.source_json!==sourceJson||origin.source_digest!==sourceDigest)return fail('workspace_material_admission_conflict')
    return view
   })
   const dst=await this.#target('materials',relPath(saved.relPath,'materials')),witness=await anchoredFile(dst,dst.path,true)
   if(!witness||witness.sha256!==sha256||witness.bytes.length!==bytes.length)return fail('workspace_material_admission_unsettled')
   if(await this.materialWorkspaceRelRoot()!==workspaceRelRoot)return fail('workspace_material_root_changed')
   return this.store.writeTx(tx=>{
    this.#assertCurrent()
    const g=authority(tx,q.sessionId),r=prior(tx,key,'material',claim,g)
    if(g!==head.generation||r?.object_id!==saved.materialId||!same(saved,this.#material(tx,q.sessionId,saved.materialId)))return fail('workspace_material_admission_conflict')
    tx.prepare("UPDATE rsi_workspace_requests SET state='applied' WHERE request_key=? AND state='prepared'").run(key)
    return saved
   })
  }
  const mid=randomUUID(),saved='snapshot-'+mid+extname(q.filename).toLowerCase(),relative='materials/'+saved
  const dst=await this.#target('materials',[saved],true)
  this.store.writeTx(tx=>{
   this.#assertCurrent()
   const g=authority(tx,q.sessionId)
   if(g!==head.generation||prior(tx,key,'material',claim,g))return fail('workspace_material_admission_conflict')
   put(tx,key,'material',claim,mid,g,this.now(),'prepared')
   tx.prepare('INSERT INTO materials VALUES(?,?,?,?,?,?,?)').run(mid,q.sessionId,relative,mimeType,bytes.length,sha256,this.now())
   tx.prepare('INSERT INTO rsi_material_sources(material_id,source_json,source_digest) VALUES(?,?,?)').run(mid,sourceJson,sourceDigest)
  })
  this.#assertCurrent()
  const inode=await writePrivate(dst,dst.path,bytes)
  await syncDirectory(dst)
  if(!await publicState(dst,dst.path,inode,sha256))return fail('workspace_material_digest_changed')
  if(await this.materialWorkspaceRelRoot()!==workspaceRelRoot)return fail('workspace_material_root_changed')
  return this.store.writeTx(tx=>{
   this.#assertCurrent()
   const g=authority(tx,q.sessionId)
   if(g!==head.generation||prior(tx,key,'material',claim,g)?.object_id!==mid)return fail('workspace_material_admission_conflict')
   const proof=this.#material(tx,q.sessionId,mid)
   if(proof.sha256!==sha256||proof.sizeBytes!==bytes.length||proof.relPath!==relative)return fail('workspace_material_admission_conflict')
   tx.prepare("UPDATE rsi_workspace_requests SET state='applied' WHERE request_key=? AND state='prepared'").run(key)
   return proof
  })
 }
 /** Host-only Worker view. Redact the complete verified source before slicing,
  * so a credential crossing a chunk boundary cannot escape the filter. */
 async readRedactedMaterialChunk(q:{sessionId:string;materialId:string;offset?:number;limit?:number}){return this.#readMaterialChunk(q,true)}
 async #readMaterialChunk(q:{sessionId:string;materialId:string;offset?:number;limit?:number},redacted:boolean){
  const inspect=(tx:Tx)=>({grant:this.#material(tx,q.sessionId,q.materialId,redacted),source:materialWorkspaceSourceIn(tx,assertMaterialAssistantIn(tx,q.sessionId,q.materialId))})
  const proof=this.store.readTx(inspect),grant=proof.grant,offset=q.offset??0,limit=q.limit??32768
  if(!Number.isSafeInteger(offset)||offset<0||!positive(limit)||limit>32768)return fail('invalid_workspace_chunk')
  const io=proof.source?new WorkspaceIO(this.store,materialWorkspacePath(proof.source),this.now):this
  const target=await io.#target('materials',relPath(grant.relPath,'materials')),snapshot=await anchoredFile(target,target.path)
  if(!snapshot||snapshot.sha256!==grant.sha256||snapshot.bytes.length!==grant.sizeBytes)return fail('workspace_material_digest_changed')
  if(!same(proof,this.store.readTx(inspect)))return fail('workspace_material_admission_conflict')
  this.#assertCurrent()
  const view=redacted?Buffer.from(redactContextText(safeText(snapshot.bytes)),'utf8'):snapshot.bytes
  if(offset>view.length||redacted&&offset<view.length&&(view[offset]!&0xc0)===0x80)return fail('invalid_workspace_chunk')
  let end=Math.min(view.length,offset+limit)
  if(redacted)while(end<view.length&&(view[end]!&0xc0)===0x80)end--
  if(end===offset&&offset<view.length)return fail('invalid_workspace_chunk')
  const body=view.subarray(offset,end)
  return {...grant,offset,nextOffset:end,eof:end===view.length,contentBase64:body.toString('base64'),
   ...redacted?{viewSha256:sha(view),viewSizeBytes:view.length,redacted:true}:{}}
 }
 stageArtifact(q:StageArtifact,actor?:Pick<Context,'invocation'>){
  this.#assertCurrent()
  const key=exactRequest(q.requestKey),parts=relPath(q.filename,'outputs');mime(parts.at(-1)!)
  if('reportRef' in q){
   const ref=q.reportRef
   if(!actor||'text' in q||!ref||ref.kind!=='report'||'sessionId' in ref||'taskId' in ref||
      mime(parts.at(-1)!)!=='application/json')return fail('invalid_workspace_artifact')
   // Strict owner-selected approved report only. No preview text, latest-version
   // lookup, file access, publication or send. Capture proof in this writer.
   return this.store.writeTx(tx=>{
    this.#assertCurrent()
    const t=task(tx,q),filename=parts.join('/')
    const {bytes,contractSha256,acceptKey}=verifiedReceipt(actor,{readTx:fn=>fn(tx)},{...ref,sessionId:q.sessionId,taskId:q.taskId})
    const aid=reportArtifactId({...ref,stageKey:key,filename,sessionId:q.sessionId,taskId:q.taskId,taskRevision:q.expectedRevision,
     controlRevision:t.control,contractRevision:t.contract,contractSha256,acceptKey,sizeBytes:bytes.length})
    const binding=digest([q.sessionId,q.taskId,q.expectedRevision,parts,ref.sha256])
    const earlier=prior(tx,key,'artifact',binding,t.generation)
    if(earlier){
     if(earlier.object_id!==aid)return fail('workspace_request_key_conflict')
    }else{
     const at=this.now()
     tx.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?)').run(aid,q.taskId,q.sessionId,t.contract,filename,ref.sha256,bytes.length,bytes,at)
     put(tx,key,'artifact',binding,aid,t.generation,at)
     tx.prepare(`INSERT INTO artifact_origins(artifact_id,stage_key,intent_hash,session_id,task_id,task_rev,control_rev,
       contract_rev,contract_hash,generation,binding_rev,run_id,report_id,acceptance_id,accept_key,sha,size_bytes)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(aid,key,aid.slice('report:'.length),q.sessionId,q.taskId,q.expectedRevision,
       t.control,t.contract,contractSha256,t.generation,ref.bindingRevision,ref.runId,ref.reportId,ref.acceptanceId,acceptKey,ref.sha256,bytes.length)
    }
    assertArtifactOriginIn(tx,aid)
    return {artifactId:aid,filename,sha256:ref.sha256,sizeBytes:bytes.length,taskRevision:t.contract}
   })
  }
  if(typeof q.text!=='string'||!q.text||Buffer.byteLength(q.text)>max)return fail('invalid_workspace_artifact')
  const bytes=Buffer.from(q.text,'utf8');if(safeText(bytes)!==q.text)return fail('workspace_invalid_utf8')
  const sha256=sha(bytes),binding=digest([q.sessionId,q.taskId,q.expectedRevision,parts,sha256]),filename=parts.join('/')
  return this.store.writeTx(tx=>{
   this.#assertCurrent()
   const t=task(tx,q),earlier=prior(tx,key,'artifact',binding,t.generation),aid=earlier?String(earlier.object_id):randomUUID()
   if(earlier&&aid.startsWith('report:'))return fail('workspace_request_key_conflict')
   if(!earlier){
    tx.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?)').run(aid,q.taskId,t.row.session_id!,t.contract,filename,sha256,bytes.length,bytes,this.now())
    put(tx,key,'artifact',binding,aid,t.generation,this.now())
   }else assertArtifactSource(tx,q.sessionId,{task_id:q.taskId,artifact_id:aid,task_revision:q.expectedRevision,
    contract_revision:t.contract,generation:t.generation,target_sha256:sha256})
   return {artifactId:aid,filename,sha256,sizeBytes:bytes.length,taskRevision:t.contract}
  })
 }
 async previewPublication(q:PreviewPublication):Promise<PublicationPreview>{
  this.#assertCurrent()
  const key=exactRequest(q.requestKey),wanted=relPath(q.targetRelPath,'outputs');mime(wanted.at(-1)!)
  const requestBinding=digest([q.sessionId,q.taskId,q.expectedRevision,q.artifactId,wanted])
  const head=this.store.readTx(tx=>{
   const t=task(tx,q),earlier=prior(tx,key,'preview',requestBinding,t.generation),a=artifact(tx,q.sessionId,q.taskId,q.artifactId)
   if(a.revision!==t.contract)return fail('workspace_artifact_revision_conflict')
   const source={task_id:q.taskId,artifact_id:a.id,task_revision:q.expectedRevision,contract_revision:t.contract,generation:t.generation,target_sha256:a.sha256}
   assertArtifactSource(tx,q.sessionId,source)
   return {t,a,earlier,source}
  })
  this.#assertCurrent()
  if(head.earlier)return this.store.readTx(tx=>display(publication(tx,q.sessionId,String(head.earlier!.object_id))))
  const target=await this.#target('outputs',wanted,true),canonical='outputs/'+wanted.join('/')
  this.store.readTx(tx=>outputAvailable(tx,target.workspace,canonical,q.taskId))
  const before=await anchoredFile(target,target.path,true),preview=diff(before,head.a.bytes)
  const pid=randomUUID(),at=this.now(),expires=at+ttl
  return this.store.writeTx(tx=>{
   this.#assertCurrent()
   const t=task(tx,q),earlier=prior(tx,key,'preview',requestBinding,t.generation)
   assertArtifactSource(tx,q.sessionId,head.source)
   if(earlier)return display(publication(tx,q.sessionId,String(earlier.object_id)))
   if(t.generation!==head.t.generation||t.control!==head.t.control||t.contract!==head.t.contract)return fail('workspace_publication_revision_conflict')
   outputAvailable(tx,target.workspace,canonical,q.taskId)
   const signed=approvalDigest({id:pid,session_id:t.row.session_id!,task_id:q.taskId,task_revision:q.expectedRevision,control_revision:t.control,
    contract_revision:t.contract,generation:t.generation,artifact_id:head.a.id,target_sha256:head.a.sha256,target_rel_path:canonical,
    workspace_digest:target.workspace,dir_identity:target.dirIdentity,expected_old_sha256:before?.sha256??null,target_identity:before?.identity??null,
    diff_json:JSON.stringify(preview),expires_at:expires},assertAssistantDisplayIn(tx,q.sessionId))
   tx.prepare("INSERT INTO publications VALUES(?,?,?,?,?,?,?,'pending',?,?,?)")
    .run(pid,q.taskId,q.expectedRevision,head.a.id,canonical,head.a.sha256,before?.sha256??null,expires,at,at)
   tx.prepare(`INSERT INTO rsi_publication_bindings(publication_id,artifact_id,session_id,generation,contract_revision,control_revision,workspace_digest,dir_identity,preview_digest,target_identity,diff_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(pid,head.a.id,t.row.session_id!,t.generation,t.contract,t.control,target.workspace,target.dirIdentity,signed,before?.identity??null,JSON.stringify(preview))
   put(tx,key,'preview',requestBinding,pid,t.generation,at)
   return display(publication(tx,q.sessionId,pid))
  })
 }
 async confirmPublication(q:ConfirmPublication):Promise<PublicationPreview>{
  this.#assertCurrent()
  if(!validSha(q.previewDigest)||q.expectedOldSha256!==null&&!validSha(q.expectedOldSha256))return fail('invalid_publication_confirmation')
  const {p,a}=this.store.readTx(tx=>{
   const p=publication(tx,q.sessionId,q.publicationId)
   if(p.preview_digest!==q.previewDigest||p.expected_old_sha256!==q.expectedOldSha256)return fail('workspace_preview_binding_changed')
   if(p.status==='applied')return {p,a:null}
   if(p.status!=='pending')return fail('workspace_publication_not_pending')
   eligible(tx,q.sessionId,p,true)
   assertArtifactSource(tx,q.sessionId,p)
   if(this.now()>=Number(p.expires_at))return fail('workspace_publication_expired')
   outputAvailable(tx,String(p.workspace_digest),String(p.target_rel_path),String(p.task_id))
   return {p,a:artifact(tx,q.sessionId,String(p.task_id),String(p.artifact_id))}
  })
  this.#assertCurrent()
  if(!a)return display(p)
  const parts=relPath(String(p.target_rel_path),'outputs'),t=await this.#target('outputs',parts),before=await anchoredFile(t,t.path,true)
  if(t.workspace!==p.workspace_digest||t.dirIdentity!==p.dir_identity||
    (before?.identity??null)!==p.target_identity||(before?.sha256??null)!==p.expected_old_sha256||
    a.sha256!==p.target_sha256)return fail('workspace_publication_target_changed')
  const nonce=randomUUID(),tmp=tmpName(t.dir,nonce),park=oldName(t.dir,nonce),op='publication:'+q.publicationId
  this.store.writeTx(tx=>{
   this.#assertCurrent()
   const v=publication(tx,q.sessionId,q.publicationId);eligible(tx,q.sessionId,v,true)
   if(v.status!=='pending'||v.preview_digest!==p.preview_digest||this.now()>=Number(v.expires_at))return fail('workspace_publication_revision_conflict')
   assertArtifactSource(tx,q.sessionId,v)
   const pathKey=outputAvailable(tx,t.workspace,String(v.target_rel_path),String(v.task_id))
   const at=this.now()
   tx.prepare('INSERT INTO rsi_output_claims VALUES(?,?,?)').run(pathKey,q.publicationId,at)
   tx.prepare('UPDATE rsi_publication_bindings SET staged_id=? WHERE publication_id=?').run(nonce,q.publicationId)
   tx.prepare("UPDATE publications SET status='dispatched',updated_at=? WHERE id=?").run(at,q.publicationId)
   tx.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
     VALUES(?,'publication',?,?,'rsi:local-workspace',?,?,'prepared',?,?)`).run(op,v.task_id!,v.generation!,q.publicationId,v.preview_digest!,at,at)
   tx.prepare(`INSERT INTO ops_waits(wait_id,operation_id,kind,target_ref,deadline_at) VALUES(?,?,'workspace_publication',?,?)`)
    .run(op+'-wait',op,v.target_rel_path!,v.expires_at!)
  })
  this.#publishing.add(q.publicationId)
  let stage:string|null=null,moved=false,installed=false,parkAttempt=false,linkAttempt=false
  try{
   this.#assertCurrent()
   stage=await writePrivate(t,tmp,a.bytes);await syncDirectory(t)
   this.store.writeTx(tx=>{
    this.#assertCurrent()
    const v=publication(tx,q.sessionId,q.publicationId);eligible(tx,q.sessionId,v,true)
    if(v.status!=='dispatched'||v.staged_id!==nonce||this.now()>=Number(v.expires_at))return fail('workspace_publication_revision_conflict')
    tx.prepare('UPDATE rsi_publication_bindings SET stage_identity=? WHERE publication_id=?').run(stage,q.publicationId)
    tx.prepare("UPDATE ops_operations SET effect_state='dispatched',updated_at=? WHERE operation_id=? AND effect_state='prepared'").run(this.now(),op)
   })
   const dir=await this.#target('outputs',parts)
   if(dir.dirIdentity!==t.dirIdentity||dir.workspace!==t.workspace||!equivalent(before,await anchoredFile(t,t.path,true)))return fail('workspace_publication_target_changed')
   this.#assertCurrent()
   if(before){
    // A POSIX rename cannot conditionally overwrite a specific inode. Capture
    // the old directory entry first, and verify the actual moved bytes before
    // making the new inode visible. Never overwrite a concurrent external file.
    parkAttempt=true
    await boundOp(t,'park',basename(t.path),basename(park));moved=true
    const captured=await anchoredFile(t,park)
    if(!equivalent(before,captured))return fail('workspace_publication_target_changed')
   }
   const active=await this.#target('outputs',parts)
   if(active.dirIdentity!==t.dirIdentity||active.workspace!==t.workspace)return fail('workspace_publication_target_changed')
   this.store.readTx(tx=>{
    const v=publication(tx,q.sessionId,q.publicationId);eligible(tx,q.sessionId,v,true)
    assertArtifactSource(tx,q.sessionId,v)
    if(v.status!=='dispatched'||v.stage_identity!==stage||this.now()>=Number(v.expires_at))return fail('workspace_publication_revision_conflict')
   })
   this.#assertCurrent()
   linkAttempt=true
   await boundOp(t,'link',basename(tmp),basename(t.path));installed=true
   await removeOwn(t,tmp,stage)
   await syncDirectory(t)
   // Record an effect already committed under the original authorization.
   // Never resume writes in a newly selected workspace. The stored directory
   // identity and exact output inode, not the newly selected root, are proof.
   const currentTarget=await this.#target('outputs',parts,false,false)
   if(currentTarget.dirIdentity!==t.dirIdentity||currentTarget.workspace!==t.workspace||
      !await publicState(t,t.path,stage,a.sha256))return fail('workspace_publication_target_changed')
   const out=this.store.writeTx(tx=>{
    const v=publication(tx,q.sessionId,q.publicationId);eligible(tx,q.sessionId,v,true)
    if(v.status!=='dispatched'||v.stage_identity!==stage)return fail('workspace_publication_revision_conflict')
    this.#finish(tx,q.publicationId,'applied');return display(publication(tx,q.sessionId,q.publicationId))
   })
   if(before&&moved)try{await removeOwn(t,park,before.identity);await syncDirectory(t)}catch{/* Safe private retained backup; never undo a proven publish. */}
   return out
  }catch(e){
   let restored=false
   if(moved&&!installed)try{
    // Only re-expose the exact entry we moved; link() refuses to displace a later writer.
    const captured=await anchoredFile(t,park)
    if(captured){await boundOp(t,'link',basename(park),basename(t.path));await removeOwn(t,park,captured.identity);await syncDirectory(t)
     restored=await publicState(t,t.path,captured.identity,captured.sha256)}
   }catch{/* Conflicting target remains untouched. Preserve escrow for explicit reconciliation. */}
   if(stage&&!linkAttempt)try{await removeOwn(t,tmp,stage)}catch{/* retained temporary file */}
   // Either an untouched target or successfully restored exact older entry
   // is known no-effect; anything else keeps the durable claim and Wait.
   try{this.store.writeTx(tx=>{
    const s=tx.prepare('SELECT status FROM publications WHERE id=?').get(q.publicationId)
    if(s?.status==='dispatched')this.#finish(tx,q.publicationId,!installed&&(!parkAttempt&&!linkAttempt||restored)?'rejected':'unknown')
   })}catch{/* Dispatched was already committed and is unresolved on restart. */}
   if(installed||(parkAttempt||linkAttempt)&&!restored)return fail('workspace_publication_outcome_unknown')
   throw e
  }finally{this.#publishing.delete(q.publicationId)}
 }
 #finish(tx:Tx,pid:string,status:'applied'|'rejected'|'unknown'){
  const last=status==='applied'?Number(tx.prepare("SELECT max(updated_at) AS n FROM publications WHERE status='applied'").get()?.n??0):0
  const at=Math.max(this.now(),last+1),op='publication:'+pid
  tx.prepare('UPDATE publications SET status=?,updated_at=? WHERE id=?').run(status,at,pid)
  tx.prepare('UPDATE ops_operations SET effect_state=?,updated_at=?,last_poll_at=?,last_poll_error=? WHERE operation_id=?')
   .run(status==='applied'?'completed':status==='rejected'?'failed':'unknown',at,at,status==='unknown'?'publication_reconciliation_required':null,op)
  if(status!=='unknown'){
   tx.prepare('UPDATE ops_waits SET closed_at=?,close_reason=?,version=version+1 WHERE operation_id=? AND closed_at IS NULL').run(at,status,op)
   tx.prepare('DELETE FROM rsi_output_claims WHERE publication_id=?').run(pid)
  }
 }
 rejectPublication(q:{sessionId:string;publicationId:string;previewDigest:string}):PublicationPreview{
  return this.store.writeTx(tx=>{
   this.#assertCurrent()
   const p=publication(tx,q.sessionId,q.publicationId)
   if(!validSha(q.previewDigest)||p.preview_digest!==q.previewDigest)return fail('workspace_preview_binding_changed')
   if(p.status==='rejected')return display(p)
   if(p.status!=='pending')return fail('workspace_publication_not_pending')
   this.#finish(tx,q.publicationId,'rejected');return display(publication(tx,q.sessionId,q.publicationId))
  })
 }
 async reconcilePublication(actor:CheckActor,input:PublicationCheck){
  const q=publicationCheck(input)
  const snapshot=(tx:Tx)=>{
   this.#assertCurrent()
   return checkPublicationIn(tx,actor,q)
  }
  const result=(row:PublicationRow)=>({...q,state:row.status as 'applied'|'unknown'|'dispatched'})
  const p=this.store.readTx(snapshot)
  // A settled receipt is historical, not permission to open/rewrite today's path.
  if(p.status==='applied'||this.#publishing.has(q.publicationId))return result(p)
  let proof:PublicationProof|undefined
  if(typeof p.stage_identity==='string')try{
   const t=await this.#target('outputs',relPath(String(p.target_rel_path),'outputs'))
   if(t.workspace===p.workspace_digest&&t.dirIdentity===p.dir_identity){
    const original=await anchoredFile(t,t.path)
    if(original?.identity===p.stage_identity&&original.sha256===q.sha256)
     proof={directories:t.directories,path:t.path,fingerprint:original.fingerprint}
   }
  }catch{/* Never infer an effect from the path alone. */}
  // No evidence means no transition, even for a possibly active dispatch.
  const verified=proof
  if(!verified)return this.store.readTx(tx=>result(snapshot(tx)))
  return this.store.writeTx(tx=>{
   const current=snapshot(tx)
   if(current.status==='applied'||this.#publishing.has(q.publicationId))return result(current)
   if(!same(p,current))return fail('workspace_publication_revision_conflict')
   if(!unchangedAtSettlement(verified))return fail('workspace_publication_target_changed')
   this.#finish(tx,q.publicationId,'applied')
   return result(snapshot(tx))
  })
 }
 // Read-only preflight for the current Session's native Files tab. Do not
 // issue acceptance, recover a write, or project a historical root by name.
 async verifiedPublicationPath(q:{sessionId:string;taskId:string;publicationId:string}){
  const snapshot=(tx:Tx)=>{
   this.#assertCurrent()
   const p=publication(tx,q.sessionId,q.publicationId)
   if(p.status!=='applied'||p.session_id!==q.sessionId||p.task_id!==q.taskId||typeof p.stage_identity!=='string')
    return fail('workspace_publication_unavailable')
   const t=assertTaskAssistantIn(tx,q.sessionId,q.taskId)
   if(authority(tx,q.sessionId)!==p.generation||t.current_contract_revision!==p.contract_revision)
    return fail('workspace_publication_revision_conflict')
   assertArtifactSource(tx,q.sessionId,p)
   const a=artifact(tx,q.sessionId,q.taskId,String(p.artifact_id))
   if(a.revision!==p.contract_revision||a.sha256!==p.target_sha256)return fail('workspace_artifact_unavailable')
   const path=String(p.target_rel_path),workspace=String(p.workspace_digest)
   // Only an output-specific acceptance can attest this publication. An
   // unrelated Worker report decision is not a file approval or rejection.
   if(tx.prepare(`SELECT 1 FROM rsi_acceptance_outputs x LEFT JOIN task_acceptances a ON a.id=x.acceptance_id
    WHERE x.publication_id=? AND (a.id IS NULL OR a.task_id<>? OR a.task_revision<>? OR a.decision<>'accepted'
      OR x.sha256<>? OR x.target_rel_path<>?) LIMIT 1`).get(q.publicationId,q.taskId,a.revision,a.sha256,path))
    return fail('workspace_acceptance_output_changed')
   outputAvailable(tx,workspace,path,q.taskId)
   return {publicationId:q.publicationId,path,sha256:a.sha256,workspace,dir:p.dir_identity,stage:p.stage_identity,artifactId:a.id,binding:assertAssistantDisplayIn(tx,q.sessionId)}
  }
  const original=this.store.readTx(snapshot)
  const target=await this.#target('outputs',relPath(original.path,'outputs'))
  if(target.workspace!==original.workspace||target.dirIdentity!==original.dir||
     !await publicState(target,target.path,original.stage,original.sha256)||
     !same(original,this.store.readTx(snapshot)))return fail('workspace_publication_target_changed')
  return {publicationId:q.publicationId,path:original.path,sha256:original.sha256}
 }
 async verifyAcceptance(q:VerifyAcceptance){
  this.#assertCurrent()
  const key=exactRequest(q.requestKey),note=q.note??''
  if(!Array.isArray(q.publicationIds)||q.publicationIds.length===0||q.publicationIds.length>32||q.publicationIds.some(v=>!id(v))||
    new Set(q.publicationIds).size!==q.publicationIds.length||typeof note!=='string'||Buffer.byteLength(note)>4096)return fail('invalid_workspace_acceptance')
  const ids=[...q.publicationIds].sort(),requestBinding=digest([q.sessionId,q.taskId,q.expectedRevision,ids,note])
  const snapshot=(tx:Tx)=>{
   this.#assertCurrent()
   const t=task(tx,q),previous=prior(tx,key,'accept',requestBinding,t.generation)
   if(t.row.status!=='completed'&&t.row.task_kind!=='general')return fail('workspace_domain_task_incomplete')
   if(tx.prepare("SELECT 1 FROM publications WHERE task_id=? AND status IN ('pending','dispatched','unknown')").get(q.taskId)||
     tx.prepare("SELECT 1 FROM ops_operations WHERE task_id=? AND effect_state IN ('prepared','dispatched','unknown')").get(q.taskId)||
     tx.prepare('SELECT 1 FROM ops_waits w JOIN ops_operations o USING(operation_id) WHERE o.task_id=? AND w.closed_at IS NULL').get(q.taskId))
    return fail('workspace_external_work_unsettled')
   const applied=tx.prepare(`SELECT p.id,p.task_id,p.artifact_id,p.task_revision,b.contract_revision,b.generation,p.target_rel_path,p.target_sha256,b.workspace_digest,b.dir_identity,b.stage_identity
    FROM publications p JOIN rsi_publication_bindings b ON b.publication_id=p.id
    WHERE p.task_id=? AND p.status='applied' AND b.session_id=? AND b.contract_revision=? AND b.generation=?
    ORDER BY p.updated_at DESC,p.id DESC LIMIT 1025`).all(q.taskId,t.row.session_id!,t.contract,t.generation)
   if(applied.length>1024)return fail('workspace_acceptance_scope_too_large')
   const latest=new Map<string,PublicationRow>()
   for(const p of applied){
    const path=outputName(String(p.target_rel_path))
    if(!latest.has(path))latest.set(path,p)
   }
   const proof=[...latest.values()].sort((a,b)=>String(a.id).localeCompare(String(b.id)))
   if(!same(proof.map(p=>p.id).slice().sort(),ids))return fail('workspace_acceptance_requires_latest_outputs')
   for(const p of proof)assertArtifactSource(tx,q.sessionId,p)
   return {proof,t,previous}
  }
  const start=this.store.readTx(snapshot)
  const checked=async()=>{
   const output:{publicationId:string;path:string;sha256:string;fingerprint:string}[]=[]
   for(const p of start.proof){
    const path=String(p.target_rel_path),t=await this.#target('outputs',relPath(path,'outputs')),now=await anchoredFile(t,t.path,true)
    // As in reconciliation, equal bytes alone do not prove the staged entry.
    // Rollback re-links the original inode; a fresh approval binds a new one.
    if(!now||now.identity!==p.stage_identity||now.sha256!==p.target_sha256||t.workspace!==p.workspace_digest||t.dirIdentity!==p.dir_identity)return fail('workspace_acceptance_output_changed')
    output.push({publicationId:String(p.id),path,sha256:now.sha256,fingerprint:now.fingerprint})
   }
   return output
  }
  const first=await checked(),second=await checked()
  if(!same(first,second))return fail('workspace_acceptance_output_changed')
  return this.store.writeTx(tx=>{
   const after=snapshot(tx)
   if(!same(start.proof,after.proof)||start.t.generation!==after.t.generation||start.t.contract!==after.t.contract||start.t.control!==after.t.control)
    return fail('workspace_acceptance_changed')
   const outputs=second.map(({publicationId,path,sha256})=>({publicationId,path,sha256})),verified=outputs.length===1?outputs[0]!.sha256:digest(outputs)
   if(after.previous)return {acceptanceId:String(after.previous.object_id),verifiedOutputSha256:verified,outputs}
   const acceptanceId=randomUUID()
   tx.prepare("INSERT INTO task_acceptances VALUES(?,?,?,?,'accepted',?,?)").run(acceptanceId,q.taskId,after.t.contract,verified,note,this.now())
   const stmt=tx.prepare('INSERT INTO rsi_acceptance_outputs VALUES(?,?,?,?)')
   for(const out of outputs)stmt.run(acceptanceId,out.publicationId,out.sha256,out.path)
   if(after.t.row.status!=='completed')tx.prepare("UPDATE tasks SET status='completed',status_reason='completed',updated_at=? WHERE id=? AND revision=?").run(this.now(),q.taskId,q.expectedRevision)
   put(tx,key,'accept',requestBinding,acceptanceId,after.t.generation,this.now())
   return {acceptanceId,verifiedOutputSha256:verified,outputs}
  })
 }
}
