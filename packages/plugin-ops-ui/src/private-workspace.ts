import {join} from 'node:path'
import {lstat,mkdir,realpath} from 'node:fs/promises'
import {resolveDshHome} from '@deepseek-ai/dsh-home-paths'
import {windowsPrivateAccess} from '@cluskit/plugin-ops-store'

export async function prepareWorkspace(parts:readonly string[],errorCode:string){
  let path=await realpath(resolveDshHome())
  const directories:string[]=[]
  for(const part of parts){
    path=join(path,part)
    try{await mkdir(path,{mode:0o700})}
    catch(error){if((error as NodeJS.ErrnoException)?.code!=='EEXIST')throw error}
    const st=await lstat(path)
    if(!st.isDirectory()||st.isSymbolicLink()||await realpath(path)!==path)throw Error(errorCode)
    if(process.platform==='win32')directories.push(path)
    else if((process.getuid&&st.uid!==process.getuid())||(st.mode&0o022)!==0)throw Error(errorCode)
  }
  if(process.platform==='win32'&&!windowsPrivateAccess(directories))throw Error(errorCode)
  return path
}
