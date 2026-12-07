/** Re-preparing an identical profile must not hot-reload other native hosts sharing its generated assets. */
import {randomUUID} from 'node:crypto'
import {lstatSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
export function writeGeneratedFile(path:string,value:string):void{
  const st=lstatSync(path,{throwIfNoEntry:false})
  if(st) {
    if(!st.isFile())throw Error('Generated output is not a regular file: '+path)
    if(readFileSync(path).equals(Buffer.from(value)))return
  }
  // Publish changed contents atomically; never leave a partial Cordis manifest or browser factory.
  const tmp=path+'.'+randomUUID()+'.tmp'
  try{writeFileSync(tmp,value,{flag:'wx'});renameSync(tmp,path)}
  finally{rmSync(tmp,{force:true})}
}
