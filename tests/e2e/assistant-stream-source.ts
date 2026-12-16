import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rename,readFile,unlink} from 'node:fs/promises'
import {basename,join} from 'node:path'
import {expect,test,type Page} from '@playwright/test'

/** Explicit evidence roots are split by worker and test so parallel runs never share a filename. */
export function streamEvidenceDir(){
 const output=test.info().outputDir,base=process.env.CLUSKIT_STREAM_EVIDENCE
 return base?join(base,'worker-'+test.info().workerIndex,basename(output)):output
}

export function streamSource(home:string){
 const preload=new URL('../fixtures/assistant-stream-source.mjs',import.meta.url)
 async function command(op:string,label:string,text?:string){
  const path=join(home,'stream-'+randomUUID()+'.request')
  await writeFile(path+'.tmp',JSON.stringify({op,label,text}),{mode:0o600,flag:'wx'})
  await rename(path+'.tmp',path)
  const reply=path+'.done'
  let result:{id:string;error?:string}|undefined
  await expect.poll(async()=>{
   try{result=JSON.parse(await readFile(reply,'utf8'));return true}
   catch(err){if((err as NodeJS.ErrnoException).code!=='ENOENT')throw err;return false}
  },{message:op+' '+label,intervals:[20,50,100],timeout:10000}).toBe(true)
  await unlink(reply)
  if(result!.error)throw Error(result!.error)
  return result!.id
 }
 return {
  env:{NODE_OPTIONS:'--import='+preload.href,CLUSKIT_STREAM_TEST_HOME:home},
  append:(label:string,text:string)=>command('append',label,text),
  finish:(label:string)=>command('finish',label),
  cancel:(label:string)=>command('cancel',label),
 }
}

export async function captureChat(page:Page,name:string,height=634,width=920){
 const chat=page.locator('.cluskit-conversation')
 await expect(chat).toBeVisible()
 await page.evaluate(()=>document.fonts.ready)
 for(let i=0;i<3;i++){
  const box=(await chat.boundingBox())!,viewport=page.viewportSize()!
  if(Math.round(box.width)===width&&Math.round(box.height)===height)break
  await page.setViewportSize({width:viewport.width+width-Math.round(box.width),height:viewport.height+height-Math.round(box.height)})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
 }
 const box=(await chat.boundingBox())!
 expect(Math.round(box.width)).toEqual(width)
 expect(Math.round(box.height)).toEqual(height)
 const dir=streamEvidenceDir()
 await mkdir(dir,{recursive:true})
 const scale=await page.evaluate(()=>({dpr:window.devicePixelRatio,zoom:window.visualViewport?.scale}))
 test.info().annotations.push({type:'screenshot',description:JSON.stringify({name,viewport:page.viewportSize(),box,...scale})})
 await chat.screenshot({path:join(dir,name+'.png'),animations:'disabled'})
}
