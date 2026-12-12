import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto'
import {readFileSync,lstatSync,mkdirSync,writeFileSync,openSync,closeSync,constants} from 'node:fs'
import {join} from 'node:path'
import {AjvJsonSchemaValidator,addFormats} from '@modelcontextprotocol/client/validators/ajv'
import {Ajv} from 'ajv'
import {Ajv2020} from 'ajv/dist/2020.js'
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
export function archive(home:string,id:string,text:string){
 let dir=home
 for(const name of ['workspace','cluskit-mcp-receipts']){
   dir=join(dir,name)
   try{mkdirSync(dir,{mode:0o700})}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
   const s=lstatSync(dir);if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o022))fail('unsafe_archive_directory')
 }
 const name=id+'.json', second=cap(text,1024*1024)
 // Keep truncated exports valid JSON. The preview is text; the archive is a JSON receipt.
 let bytes=text
 if(second.truncated){
   // JSON escaping can expand; cap the serialized envelope, not just its contents.
   let lo=0,hi=1024*1024-96
   while(lo<hi){const mid=(lo+hi+1)>>>1;const v=JSON.stringify({truncated:true,preview:cap(text,mid).text});if(Buffer.byteLength(v)<=1024*1024)lo=mid;else hi=mid-1}
   bytes=JSON.stringify({truncated:true,preview:cap(text,lo).text})
 }
 const fd=openSync(join(dir,name),constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600)
 try{writeFileSync(fd,bytes,{flush:true})}finally{closeSync(fd)}
 return 'workspace/cluskit-mcp-receipts/'+name
}
const compiled=new Map<string,(v:unknown)=>boolean>()
export function compile(schema:unknown){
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
 // SDK's bundled format plugin is compatible with the same AJV 8 public API.
 addFormats(engine as Parameters<typeof addFormats>[0])
 const provider=new AjvJsonSchemaValidator({compile:(s:unknown)=>engine.compile(s as object) as (value:unknown)=>boolean,getSchema:k=>engine.getSchema(k) as ((value:unknown)=>boolean)|undefined,errorsText:()=> 'invalid value'})
 const validate=provider.getValidator(schema)
 const checkValue=(v:unknown)=>validate(v).valid
 if(compiled.size>=512)compiled.delete(compiled.keys().next().value!)
 compiled.set(fingerprint,checkValue);return checkValue
}
