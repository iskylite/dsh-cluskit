import {readFileSync} from 'node:fs'

// Packaged plugin archives carry this file. Read it on module load, not when
// Settings first opens (the archive may already have been replaced by then).
function readBuild(file:URL){
 try{
  const {version,build,id}=JSON.parse(readFileSync(file,'utf8'))
  if(typeof version!=='string'||!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)||
     !Number.isSafeInteger(build)||build<1||typeof id!=='string'||!/^[a-f0-9]{12}$/.test(id))return null
  return `Cluskit ${version} · Build ${build} · ${id}`
 }catch{return null}
}

// Keep the startup baseline across DSH hot reloads, isolated by installation.
// Other Cluskit services can still be running the original code after UI reload.
const key=Symbol.for('dsh-cluskit.startupBuilds')
const scope=globalThis as typeof globalThis & {[key]?:Map<string,string>}
export function trackBuild(file:URL,starts:Map<string,string>){
 const initial=starts.get(file.href)??readBuild(file)
 if(initial)starts.set(file.href,initial)
 return ()=>{
  if(!initial)return null
  const installed=readBuild(file)
  return {running:initial,restartRequired:installed!==null&&installed!==initial}
 }
}
export const buildStatus=trackBuild(new URL('./cluskit-build.json',import.meta.url),scope[key]??=new Map())
