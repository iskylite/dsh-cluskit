import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto'
import {readFileSync,lstatSync,mkdirSync,writeFileSync,openSync,closeSync,constants,unlinkSync,readdirSync,statSync} from 'node:fs'
import {join,normalize,resolve,sep} from 'node:path'
import {zstdCompressSync,zstdDecompressSync} from 'node:zlib'
import {AjvJsonSchemaValidator,addFormats} from '@modelcontextprotocol/client/validators/ajv'
import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
import {MCP_ARCHIVE_MAX_BYTES,MCP_RECEIPT_READ_DEFAULT_LIMIT,MCP_RECEIPT_READ_MAX_LIMIT} from '@cluskit/plugin-ops-store'
export const fail=(msg:string):never=>{throw new Error(msg)}
export function canonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}'
 return JSON.stringify(value)??fail('not_json')
}
export const hash=(v:unknown)=>createHash('sha256').update(canonical(v)).digest('hex')
export const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)
function key(home:string){return readFileSync(join(home,'cluskit','instance.key'))}
/** An instance-local opaque principal/config fingerprint, never a reusable credential. */
export function credentialIdentity(home:string,connectionId:string,revision:number,config:unknown,values:Record<string,string>){
 return createHmac('sha256',key(home)).update(canonical({domain:'cluskit-action-principal-v1',connectionId,revision,config,values})).digest('hex')
}
export function seal(home:string,id:string,values:Record<string,string>){
 if(!Object.keys(values).length)return null
 const iv=randomBytes(12),a=createCipheriv('aes-256-gcm',key(home),iv);a.setAAD(Buffer.from('mcp:'+id))
 return Buffer.concat([iv,a.update(JSON.stringify(values),'utf8'),a.final(),a.getAuthTag()])
}
export function unseal(home:string,id:string,blob:unknown):Record<string,string>{
 if(blob===null||blob===undefined)return {}
 if(!(blob instanceof Uint8Array))return fail('invalid_credential_envelope')
 try{const b=Buffer.from(blob),d=createDecipheriv('aes-256-gcm',key(home),b.subarray(0,12));d.setAAD(Buffer.from('mcp:'+id));d.setAuthTag(b.subarray(-16))
 return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString('utf8')) as Record<string,string>
 }catch{return fail('invalid_credential_envelope')}
}
/** Patch 3 §4.1: AES-256-GCM envelope for target-node credentials with AAD bound to 'cred:' + credId. */
export function sealCredential(home:string,credId:string,payload:{secret?:string;passphrase?:string}):Buffer|null{
 if(!payload.secret&&!payload.passphrase)return null
 const iv=randomBytes(12)
 const cipher=createCipheriv('aes-256-gcm',key(home),iv)
 cipher.setAAD(Buffer.from('cred:'+credId))
 return Buffer.concat([iv,cipher.update(JSON.stringify(payload),'utf8'),cipher.final(),cipher.getAuthTag()])
}
export function unsealCredential(home:string,credId:string,blob:unknown):{secret?:string;passphrase?:string}{
 if(blob===null||blob===undefined)return {}
 if(!(blob instanceof Uint8Array))return fail('invalid_credential_envelope')
 try{
  const b=Buffer.from(blob)
  const decipher=createDecipheriv('aes-256-gcm',key(home),b.subarray(0,12))
  decipher.setAAD(Buffer.from('cred:'+credId))
  decipher.setAuthTag(b.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(b.subarray(12,-16)),decipher.final()]).toString('utf8')) as {secret?:string;passphrase?:string}
 }catch{return fail('invalid_credential_envelope')}
}
export function scrub(value:unknown,values:Record<string,string>):unknown{
 const list=Object.entries(values).filter(([,v])=>v.length).sort((a,b)=>b[1].length-a[1].length)
 const str=(s:string)=>list.reduce((v,[k,secret])=>v.split(secret).join('[REDACTED:'+k+']'),s)
 function walk(v:unknown):unknown{
   if(typeof v==='string')return str(v)
   if(Array.isArray(v))return v.map(walk)
   if(object(v))return Object.fromEntries(Object.entries(v).map(([k,w])=>[str(k),walk(w)]))
   return v
 }
 return walk(value)
}
export function cap(text:string,max:number){
 const b=Buffer.from(text);if(b.length<=max)return {text,truncated:false}
 const suffix='\n[TRUNCATED: total '+b.length+' bytes]'
 let n=max-Buffer.byteLength(suffix)
 while(n>0&&(b[n]!&0xc0)===0x80)n--
 return {text:b.subarray(0,n).toString('utf8')+suffix,truncated:true}
}
function ensureSafeDir(base:string,parts:string[]){
 let dir=base
 for(const name of parts){
  dir=join(dir,name)
  try{mkdirSync(dir,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  const s=lstatSync(dir);if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o022))fail('unsafe_archive_directory')
 }
 return dir
}
export function archive(home:string,id:string,text:string,at=Date.now()){
 const d=new Date(at)
 const yyyy=String(d.getUTCFullYear())
 const mm=String(d.getUTCMonth()+1).padStart(2,'0')
 const dd=String(d.getUTCDate()).padStart(2,'0')
 const ym=yyyy+'-'+mm
 const dir=ensureSafeDir(home,['workspace','cluskit-mcp-receipts',ym,dd])
 const rawBytes=Buffer.from(text,'utf8')
 if(rawBytes.length>MCP_ARCHIVE_MAX_BYTES)fail('receipt_archive_too_large')
 const name=id+'.json.zst'
 const compressed=zstdCompressSync(rawBytes)
 const fd=openSync(join(dir,name),constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600)
 try{writeFileSync(fd,compressed,{flush:true})}finally{closeSync(fd)}
 return `workspace/cluskit-mcp-receipts/${ym}/${dd}/${name}`
}
function extractJsonPath(root:unknown,pathExpr:string):unknown{
 const trimmed=pathExpr.trim().replace(/^\$\.?/,'')
 if(!trimmed)return root
 const tokens:Array<string|number>=[]
 const re=/([^\.\[\]]+)|\[(\d+)\]/g
 let m:RegExpExecArray|null
 while((m=re.exec(trimmed))!==null){
  if(m[1]!==undefined)tokens.push(m[1])
  else if(m[2]!==undefined)tokens.push(Number(m[2]))
 }
 let cur:unknown=root
 for(const tok of tokens){
  if(typeof tok==='number'){
   if(!Array.isArray(cur)||tok>=cur.length)return undefined
   cur=cur[tok]
  }else{
   if(!object(cur)||!(tok in cur))return undefined
   cur=cur[tok]
  }
 }
 return cur
}
export function readArchivedReceipt(home:string,relPath:string,offset=0,limit=MCP_RECEIPT_READ_DEFAULT_LIMIT,jsonPath?:string){
 const safeRoot=resolve(home,'workspace','cluskit-mcp-receipts')
 const target=resolve(home,normalize(relPath))
 if(!target.startsWith(safeRoot+sep))fail('unsafe_archive_path')
 const s=lstatSync(target)
 if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid?.())fail('unsafe_archive_path')
 const raw=readFileSync(target)
 const text=target.endsWith('.zst')?zstdDecompressSync(raw).toString('utf8'):raw.toString('utf8')
 let sourceText=text
 if(jsonPath&&jsonPath.trim()){
  const parsed:unknown=JSON.parse(text)
  const selected=extractJsonPath(parsed,jsonPath)
  sourceText=selected===undefined?'null':JSON.stringify(selected)
 }
 const buf=Buffer.from(sourceText,'utf8')
 const clampedLimit=Math.max(1,Math.min(MCP_RECEIPT_READ_MAX_LIMIT,Math.floor(limit)))
 let start=Math.max(0,Math.min(buf.length,Math.floor(offset)))
 while(start>0&&start<buf.length&&(buf[start]!&0xc0)===0x80)start--
 let end=Math.min(buf.length,start+clampedLimit)
 while(end>start&&end<buf.length&&(buf[end]!&0xc0)===0x80)end--
 return {
  content:buf.subarray(start,end).toString('utf8'),
  offset:start,
  nextOffset:end,
  totalBytes:buf.length,
  hasMore:end<buf.length,
  compressedBytes:raw.length,
 }
}
export interface ReceiptGcOptions {ttlDays?:number;maxBytes?:number;now?:number;protectedPaths?:Set<string>}
export interface ReceiptGcResult {removedPaths:string[];removedBytes:number;remainingBytes:number;remainingFiles:number}
export function gcReceiptFiles(home:string,options:ReceiptGcOptions={}):ReceiptGcResult{
 const root=join(home,'workspace','cluskit-mcp-receipts')
 let rootStat:ReturnType<typeof lstatSync>
 try{rootStat=lstatSync(root)}catch{return {removedPaths:[],removedBytes:0,remainingBytes:0,remainingFiles:0}}
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink())return {removedPaths:[],removedBytes:0,remainingBytes:0,remainingFiles:0}
 const now=options.now??Date.now()
 const ttlMs=(options.ttlDays??30)*24*60*60*1000
 const maxBytes=options.maxBytes??20*1024*1024*1024
 const protectedPaths=options.protectedPaths??new Set<string>()
 const entries:Array<{abs:string;rel:string;size:number;mtimeMs:number}>=[]
 const walk=(dir:string,relPrefix:string)=>{
  for(const ent of readdirSync(dir,{withFileTypes:true})){
   const abs=join(dir,ent.name)
   const rel=relPrefix+'/'+ent.name
   if(ent.isSymbolicLink())continue
   if(ent.isDirectory()){walk(abs,rel);continue}
   if(!ent.isFile())continue
   const st=statSync(abs)
   entries.push({abs,rel,size:st.size,mtimeMs:st.mtimeMs})
  }
 }
 walk(root,'workspace/cluskit-mcp-receipts')
 const removedPaths:string[]=[]
 let removedBytes=0
 const kept:typeof entries=[]
 for(const item of entries){
  if(!protectedPaths.has(item.rel)&&now-item.mtimeMs>ttlMs){
   try{unlinkSync(item.abs);removedPaths.push(item.rel);removedBytes+=item.size;continue}catch{kept.push(item);continue}
  }
  kept.push(item)
 }
 let remainingBytes=kept.reduce((s,x)=>s+x.size,0)
 if(remainingBytes>maxBytes){
  kept.sort((a,b)=>a.mtimeMs-b.mtimeMs)
  const stillKept:typeof entries=[]
  for(const item of kept){
   if(remainingBytes>maxBytes&&!protectedPaths.has(item.rel)){
    try{unlinkSync(item.abs);removedPaths.push(item.rel);removedBytes+=item.size;remainingBytes-=item.size;continue}catch{}
   }
   stillKept.push(item)
  }
  return {removedPaths,removedBytes,remainingBytes,remainingFiles:stillKept.length}
 }
 return {removedPaths,removedBytes,remainingBytes,remainingFiles:kept.length}
}
export function gcArchivedReceipts(
 db:{readTx:<T>(fn:(d:any)=>any)=>T;writeTx:<T>(fn:(d:any)=>any)=>T},
 home:string,
 options:Omit<ReceiptGcOptions,'protectedPaths'>={},
):ReceiptGcResult{
 const protectedPaths=db.readTx<Set<string>>(d=>{
  const set=new Set<string>()
  const collect=(sql:string)=>{
   try{for(const row of d.prepare(sql).all())if(typeof row.archive_rel_path==='string'&&row.archive_rel_path)set.add(row.archive_rel_path)}catch{/* table optional */}
  }
  collect("SELECT m.archive_rel_path FROM mcp_connection_calls m JOIN ops_effect_receipts r ON instr(r.payload_json, m.call_id)>0 WHERE m.archive_rel_path IS NOT NULL")
  collect("SELECT m.archive_rel_path FROM mcp_connection_calls m JOIN incidents i ON i.nhc_evidence_id IS NOT NULL AND instr(i.nhc_evidence_id, m.call_id)>0 WHERE m.archive_rel_path IS NOT NULL")
  collect("SELECT m.archive_rel_path FROM mcp_connection_calls m JOIN pod_deliveries p ON instr(coalesce(p.evidence_json,''), m.call_id)>0 WHERE m.archive_rel_path IS NOT NULL")
  return set
 })
 const res=gcReceiptFiles(home,{...options,protectedPaths})
 if(res.removedPaths.length){
  db.writeTx(d=>{
   d.prepare('UPDATE mcp_connection_calls SET archive_rel_path=NULL WHERE archive_rel_path IN (SELECT value FROM json_each(?))').run(JSON.stringify(res.removedPaths))
  })
 }
 return res
}
export interface CompiledValidator {(v:unknown):boolean;lastError?:string|undefined}
const compiled=new Map<string,CompiledValidator>()
function formatAjvError(err:{keyword?:string;instancePath?:string;message?:string;params?:Record<string,unknown>}){
 const path=err.instancePath?err.instancePath.replace(/^\//,'').replace(/\//g,'.'):''
 if(err.keyword==='additionalProperties'&&typeof err.params?.additionalProperty==='string'){
  const prop=err.params.additionalProperty
  return `未知参数: ${path?`${path}.${prop}`:prop}`
 }
 if(err.keyword==='required'&&typeof err.params?.missingProperty==='string'){
  const prop=err.params.missingProperty
  return `缺少必填参数: ${path?`${path}.${prop}`:prop}`
 }
 return `${path||'input'}: ${err.message??'invalid value'}`
}
function formatAjvErrors(errors:unknown):string{
 const list=Array.isArray(errors)?errors:[]
 if(!list.length)return 'invalid value'
 return [...new Set(list.map(e=>formatAjvError(e as {keyword?:string;instancePath?:string;message?:string;params?:Record<string,unknown>})))].join('; ')
}
export function compile(schema:unknown):CompiledValidator{
 if(!object(schema))return fail('invalid_schema')
 const fingerprint=hash(schema),prior=compiled.get(fingerprint);if(prior)return prior
 const family=schema.$schema??'https://json-schema.org/draft/2020-12/schema'
 const classic=family==='http://json-schema.org/draft-07/schema#'||family==='http://json-schema.org/draft-07/schema'
 if(!classic&&family!=='https://json-schema.org/draft/2020-12/schema'&&family!=='https://json-schema.org/draft/2020-12/schema#')fail('unsupported_schema_dialect')
 function check(x:unknown){if(Array.isArray(x))x.forEach(check);else if(object(x))for(const [k,v] of Object.entries(x)){
   if(['$ref','$dynamicRef','$recursiveRef'].includes(k)&&(typeof v!=='string'||!v.startsWith('#')))fail('external_schema_reference')
   if(k==='$async'||k==='x-mcp-header')fail('unsupported_schema_keyword')
   check(v)
 }}
 check(schema)
 const options={strict:true,strictRequired:false,strictTypes:false,allErrors:false,ownProperties:true,addUsedSchema:false}
 const engine=classic?new Ajv(options):new Ajv2020(options)
 addFormats(engine as Parameters<typeof addFormats>[0])
 const validateFn=engine.compile(schema as object)
 const provider=new AjvJsonSchemaValidator({
  compile:(s:unknown)=>engine.compile(s as object) as (value:unknown)=>boolean,
  getSchema:k=>engine.getSchema(k) as ((value:unknown)=>boolean)|undefined,
  errorsText:(errors)=>formatAjvErrors(errors),
 })
 const validate=provider.getValidator(schema)
 const checkValue:CompiledValidator=(v:unknown)=>{
  const res=validate(v)
  if(res.valid){delete checkValue.lastError;return true}
  const directOk=validateFn(v)
  if(!directOk&&Array.isArray(validateFn.errors)&&validateFn.errors.length){
   checkValue.lastError=formatAjvErrors(validateFn.errors)
  }else{
   checkValue.lastError=res.errorMessage??'invalid value'
  }
  return false
 }
 if(compiled.size>=512)compiled.delete(compiled.keys().next().value!)
 compiled.set(fingerprint,checkValue);return checkValue
}
