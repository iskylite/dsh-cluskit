import { createHash } from 'node:crypto'
import { chmodSync, constants, lstatSync, openSync, closeSync, fstatSync, readFileSync, writeFileSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { OpsDatabase } from './db.ts'
import { openStore, inspectAll, inspectDb } from './inspect.ts'
import { archiveFiles, disjoint, fail, managedFiles, mkdir, same, stat, syncDir, type Entry } from './archive-files.ts'

export interface Dependency {connection:string; transport:string; endpoint:string; variables:string[]}
export interface Manifest {version:3; generation:number; files:Entry[]; dependencies:Dependency[]}
const hash=(s:Buffer|string)=>createHash('sha256').update(s).digest('hex')
export function rejectUnsettled(db:OpsDatabase){
 if(db.readTx(d=>d.prepare("SELECT 1 FROM publications WHERE status IN ('unknown','dispatched') LIMIT 1").get()))fail('publication_unsettled: reconcile pending external writes before backup or restore')
}
const variable=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(x)
const variables=(x:unknown):x is string[]=>Array.isArray(x)&&x.every(variable)
const reference=(x:unknown):x is string=>typeof x==='string'&&x.startsWith('env:')&&variable(x.slice(4))
function safeConfig(value:unknown, refs:Set<string>):void{
 if(typeof value==='string'&&/^https?:\/\//i.test(value)){
  const u=new URL(value)
  if(u.username||u.password||u.search||u.hash)fail('unsafe credential-bearing MCP endpoint')
 }
 if(Array.isArray(value)){value.forEach(v=>safeConfig(v,refs));return}
 if(!value||typeof value!=='object')return
 for(const [k,v] of Object.entries(value)){
   const key=k.toLowerCase().replace(/[^a-z0-9]/g,'')
   if(key==='env'){
    if(!variables(v))throw new Error('unsafe inline MCP credential configuration')
    for(const name of v)refs.add(name)
   }else if(key==='bearerref'){
    if(reference(v))refs.add(v.slice(4))
    else if(v!=='stored')fail('unsafe inline MCP credential configuration')
   }else if(/(?:password|passphrase|privatekey|apikey|bearer|token|authorization|secret)$/.test(key)||key==='headers'){
    // In particular, reject old plaintext or hand-edited rows hidden inside ops.db.
    if(reference(v))refs.add(v.slice(4))
    else if(v!=null)fail('unsafe inline MCP credential configuration')
   }
   safeConfig(v,refs)
 }
}
function sshEndpoint(c:unknown){
 if(!c||typeof c!=='object'||Array.isArray(c))throw new Error('invalid SSH endpoint baseline')
 const {host,port}=c as {host?:unknown;port?:unknown}
 if(typeof host!=='string'||!/^[A-Za-z0-9.:[\]_-]+$/.test(host))throw new Error('invalid SSH host')
 if(port===undefined)return host
 if(typeof port!=='number'||!Number.isInteger(port)||port<1||port>65535)throw new Error('invalid SSH port')
 // Bracket IPv6 to separate the port without altering a hostname.
 const label=host.includes(':')&&!host.startsWith('[')?'['+host+']':host
 return label+':'+port
}
function dependencies(db:OpsDatabase):Dependency[]{
 return db.readTx(d=>d.prepare('SELECT id,transport,env_allowlist_json,config_json FROM mcp_connections ORDER BY id').all()).map(r=>{
  const vars:unknown=JSON.parse(String(r.env_allowlist_json)), c=JSON.parse(String(r.config_json))
  if(!variables(vars)||!c||typeof c!=='object'||Array.isArray(c))throw new Error('invalid MCP dependency baseline')
  const refs=new Set(vars)
  safeConfig(c,refs)
  let endpoint=''
  if(typeof c.url==='string'){const u=new URL(c.url);if(!['http:','https:'].includes(u.protocol))fail('invalid MCP URL');endpoint=u.origin+u.pathname}
  else if(c.target)endpoint=c.jump?sshEndpoint(c.jump)+' → '+sshEndpoint(c.target):sshEndpoint(c.target)
  else if(typeof c.host==='string')endpoint=sshEndpoint(c)
  else if(typeof c.command==='string')endpoint=c.command
  return {connection:String(r.id),transport:String(r.transport),endpoint,variables:[...refs].sort()}
 })
}
function revoke(db:OpsDatabase){
 const advanced=db.schemaVersion()>=2?' ,authorized_digest=NULL,authorization_epoch=authorization_epoch+1':''
 db.writeTx(d=>d.exec(`UPDATE mcp_connections SET secrets_ciphertext=NULL, enabled=0,handshake_state='pending',last_handshake_at=NULL,expose_to_normal_session=0;
 UPDATE mcp_connection_tools SET authorized=0,authorized_mode=NULL,authorized_at_revision=NULL,expose_to_normal_session=0${advanced}`))
}
export {revoke,dependencies}
export function readManifest(dir:string){
 const p=join(dir,'manifest.json'),s=lstatSync(p)
 if(!s.isFile()||s.nlink!==1||s.size>16*1024*1024)fail('invalid v3 manifest file')
 const fd=openSync(p,constants.O_NOFOLLOW|constants.O_RDONLY|constants.O_NONBLOCK)
 let bytes:Buffer;try{if(!fstatSync(fd).isFile())fail('invalid manifest');bytes=readFileSync(fd)}finally{closeSync(fd)}
 const m=JSON.parse(bytes.toString('utf8')) as Manifest
 if(!m||m.version!==3||!Number.isSafeInteger(m.generation)||m.generation<1||!Array.isArray(m.files)||!Array.isArray(m.dependencies))fail('invalid v3 manifest')
 return {manifest:m,digest:hash(bytes)}
}
/** Terminal/offline path. A lock conflict is a refusal, not permission to suspend a running owner. */
export type OfflineStoreGuard=(owner:OpsDatabase)=>void
export function backup(home:string,to:string,guard?:OfflineStoreGuard){
 const target=disjoint(home,resolve(to),false)
 if(stat(target))fail('backup destination exists')
 if(inspectAll(home).fresh)fail('no initialized store')
 const owner=openStore(home,()=>{},{preserveVersion:true});let stage:string|undefined, scratch:string|undefined
 try{
  const db=owner.db;rejectUnsettled(db);guard?.(db);const v=db.dataVersion()
  stage=mkdtempSync(join(dirname(target),'.clusclaw-backup-'));scratch=mkdtempSync(join(dirname(target),'.clusclaw-vacuum-'))
  const raw=join(scratch,'source.db'),final=join(stage,'clusclaw','ops.db')
  mkdir(dirname(final));db.vacuumInto(raw);chmodSync(raw,0o600)
  const snap=new OpsDatabase(raw,false)
  let generation:number, deps:Dependency[]
  try{generation=Number(snap.getRuntimeState().recovery_generation);deps=dependencies(snap)
    // Remove the encrypted column *before* the final VACUUM (including free pages).
    revoke(snap);snap.vacuumInto(final);chmodSync(final,0o600)
  }finally{snap.close()}
  inspectDb(final)
  const initial=managedFiles(home,stage)
  const archived=archiveFiles(stage)
  const manifest:Manifest={version:3,generation,files:archived.entries,dependencies:deps}
  const bytes=JSON.stringify(manifest,null,2)+'\n'
  writeFileSync(join(stage,'manifest.json'),bytes,{flag:'wx',mode:0o600,flush:true})
  same(initial,managedFiles(home),'source changed before publish')
  same(archived,archiveFiles(stage),'staging changed before publish')
  const copies=new Map(archived.entries.map(entry=>[entry.path,entry]))
  for(const src of initial.entries)same(src,copies.get(src.path),'copied file differs from source')
  rejectUnsettled(db);if(v!==db.dataVersion())fail('source database changed during backup')
  same(hash(bytes),readManifest(stage).digest,'manifest changed before publish')
  if(stat(target))fail('backup destination exists')
  syncDir(stage);renameSync(stage,target);stage=undefined;syncDir(dirname(target))
  const digest=hash(bytes);db.writeTx(d=>d.prepare('UPDATE runtime_state SET last_backup_sha256=?,updated_at=? WHERE singleton=1').run(digest,Date.now()))
  return {path:target,sha256:digest,generation,files:manifest.files.length}
 }finally{try{if(stage)rmSync(stage,{recursive:true,force:true});if(scratch)rmSync(scratch,{recursive:true,force:true})}finally{owner.close()}}
}
