import {createHash} from 'node:crypto'
import {constants,type Stats} from 'node:fs'
import {lstat,open,realpath} from 'node:fs/promises'
import {isAbsolute,normalize} from 'node:path'

export type ReviewedFile={path:string;sha256:string;maxBytes:number}
const sha=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/u.test(v)

/** Files are selected only from fixed operator configuration, never from
 * an RPC pathname. No extraction, execution, or follow of a symlink. */
export async function verifyConfigurationFile(pin:ReviewedFile,signal?:AbortSignal){
 if(!isAbsolute(pin.path)||normalize(pin.path)!==pin.path||!sha(pin.sha256)||
    !Number.isSafeInteger(pin.maxBytes)||pin.maxBytes<1||pin.maxBytes>16*1024**3)
  throw Error('configuration_artifact_pin_invalid')
 const same=(a:Stats,b:Stats)=>
  a.dev===b.dev&&a.ino===b.ino&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.mode===b.mode&&a.size===b.size
 if(await realpath(pin.path)!==pin.path)throw Error('configuration_artifact_unsafe_path')
 const fd=await open(pin.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const first=await fd.stat()
  if(!first.isFile()||first.nlink!==1||first.size<1||first.size>pin.maxBytes||(first.mode&0o022)!==0||first.uid!==process.getuid?.())
   throw Error('configuration_artifact_unsafe_file')
  const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(1024*1024)
  let count=0
  while(count<first.size){
   signal?.throwIfAborted()
   const {bytesRead:n}=await fd.read(buffer,0,Math.min(buffer.length,first.size-count),null)
   if(!n)throw Error('configuration_artifact_changed')
   hash.update(buffer.subarray(0,n));count+=n
  }
  if((await fd.read(buffer,0,1,null)).bytesRead!==0||!same(first,await fd.stat())||await realpath(pin.path)!==pin.path||!same(first,await lstat(pin.path)))throw Error('configuration_artifact_changed')
  if(hash.digest('hex')!==pin.sha256)throw Error('configuration_artifact_digest_mismatch')
  return {sha256:pin.sha256,sizeBytes:count}
 }finally{await fd.close()}
}
