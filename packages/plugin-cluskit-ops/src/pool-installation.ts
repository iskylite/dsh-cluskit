// Identity of the operator-selected local installation, independent of PID or chat.
// A replaced task directory can hold a different idempotency index even at the same pathname.
import {constants,lstatSync,realpathSync} from 'node:fs'
import {lstat,open,realpath} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {sep} from 'node:path'
type Pin={identity:string;sha256:string}
export class InstallationPin {
 #cache=new Map<string,Pin>()
 /** Validate the identities/hash witnesses prepared above without yielding at
  * the final send boundary. Changed files require a new asynchronous prepare. */
 checkPrepared(command:string,env:Record<string,string>):string{
  const dirs=[env.CLUS_ROOT!,env.CLUS_TASK_DIR!,env.CLUSKIT_LOG_DIR!],files=[command,env.CLUS_CONFIG_FILE!]
  const describe=(path:string,isFile:boolean)=>{
   const original=realpathSync(path),match=process.platform==='darwin'&&/^\/(tmp|var|etc)(?:\/|$)/.exec(path)
   const canonical=match&&realpathSync('/'+match[1])==='/private/'+match[1]?'/private'+path:path
   if(original!==canonical)throw Error('unsafe_benchmark_installation_path')
   const s=lstatSync(path,{bigint:true})
   if((s.mode&0o022n)!==0n||isFile&&!s.isFile()||!isFile&&!s.isDirectory()||path===command&&((s.mode&0o111n)===0n||(s.mode&0o6000n)!==0n))throw Error('unsafe_benchmark_installation_entry')
   const id=[original,s.dev,s.ino,s.mode,s.uid,s.gid].join(':')
   if(!isFile)return id
   const sig=[id,s.size,s.mtimeNs,s.ctimeNs].join(':'),prior=this.#cache.get(path)
   if(prior?.identity!==sig)throw Error('benchmark_installation_changed')
   return sig+':'+prior.sha256
  }
  return createHash('sha256').update(JSON.stringify([...dirs.map(p=>describe(p,false)),...files.map(p=>describe(p,true))])).digest('hex')
 }
 async check(command:string,env:Record<string,string>):Promise<string>{
  const dirs=[env.CLUS_ROOT!,env.CLUS_TASK_DIR!,env.CLUSKIT_LOG_DIR!],files=[command,env.CLUS_CONFIG_FILE!]
  const describe=async(path:string,isFile:boolean)=>{
   const original=await realpath(path)
   // macOS presents /var, /tmp, /etc through fixed /private aliases. Do not permit an
   // application-owned symlink (including an intermediate bin/ or task directory).
   const match=process.platform==='darwin'&&/^\/(tmp|var|etc)(?:\/|$)/.exec(path)
   const canonical=match&&await realpath('/'+match[1])==='/private/'+match[1]?'/private'+path:path
   if(original!==canonical)throw Error('unsafe_benchmark_installation_path')
   const s=await lstat(path,{bigint:true})
   if((s.mode&0o022n)!==0n||isFile&&!s.isFile()||!isFile&&!s.isDirectory()||
     path===command&&((s.mode&0o111n)===0n||(s.mode&0o6000n)!==0n))throw Error('unsafe_benchmark_installation_entry')
   const id=[original,s.dev,s.ino,s.mode,s.uid,s.gid].join(':')
   if(!isFile)return id
   const sig=[id,s.size,s.mtimeNs,s.ctimeNs].join(':')
   const previous=this.#cache.get(path)
   if(previous?.identity===sig)return sig+':'+previous.sha256
   const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
   try{
    const stable=async()=>{
     const actual=await fd.stat({bigint:true})
     if(!actual.isFile()||actual.dev!==s.dev||actual.ino!==s.ino||actual.ctimeNs!==s.ctimeNs||actual.size!==s.size)throw Error('benchmark_installation_changed')
    }
    await stable();const h=createHash('sha256')
    for await(const buf of fd.createReadStream({autoClose:false}))h.update(buf)
    await stable();const sha256=h.digest('hex')
    this.#cache.set(path,{identity:sig,sha256});return sig+':'+sha256
   }finally{await fd.close()}
  }
  if(!command.startsWith(dirs[0]+sep))throw Error('unsafe_benchmark_installation_command')
  const identities=await Promise.all([...dirs.map(p=>describe(p,false)),...files.map(p=>describe(p,true))])
  return createHash('sha256').update(JSON.stringify(identities)).digest('hex')
 }
}
