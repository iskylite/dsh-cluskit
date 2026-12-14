import {createRequire} from 'node:module'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {trackBuild} from '../packages/plugin-ops-ui/src/build-status.ts'

it('keeps the initial Cluskit build across same-version replacements and hot reloads until restart',()=>{
 const dir=mkdtempSync(join(tmpdir(),'cluskit-build-'))
 try{
  const file=pathToFileURL(join(dir,'cluskit-build.json')),starts=new Map<string,string>()
  const install=(id:string)=>writeFileSync(file,JSON.stringify({version:'0.0.6',build:57,id}))
  expect(trackBuild(file,starts)()).toBeNull()
  install('111111111111')
  const status=trackBuild(file,starts)
  const running='Cluskit 0.0.6 · Build 57 · 111111111111'
  expect(status()).toEqual({running,restartRequired:false})
  writeFileSync(file,'{')
  expect(status()).toEqual({running,restartRequired:false})
  install('222222222222')
  expect(status()).toEqual({running,restartRequired:true})
  expect(trackBuild(file,starts)()).toEqual(status())
  expect(trackBuild(file,new Map())()).toEqual({running:'Cluskit 0.0.6 · Build 57 · 222222222222',restartRequired:false})
 }finally{rmSync(dir,{recursive:true,force:true})}
})

it('accepts both DSH 0.3.0-rc.1 and 0.3.0-rc.2 in engines.dsh compatibility check',async()=>{
 const dshReq=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
 const bootUrl=pathToFileURL(dshReq.resolve('@deepseek-ai/dsh-app-boot')).href
 const {evaluatePluginCompatibility}=await import(bootUrl) as {
  evaluatePluginCompatibility:(manifest:object,exemptions?:Record<string,readonly string[]>,runtimeVersion?:string)=>unknown
 }
 const pkg={name:'dsh-cluskit',version:'0.0.7',engines:{dsh:'^0.3.0-rc.1'}}
 expect(evaluatePluginCompatibility(pkg,{},'0.3.0-rc.1')).toBeUndefined()
 expect(evaluatePluginCompatibility(pkg,{},'0.3.0-rc.2')).toBeUndefined()
 expect(evaluatePluginCompatibility(pkg,{},'0.3.0')).toBeUndefined()
 expect(evaluatePluginCompatibility(pkg,{},'0.4.0')).toMatchObject({requirements:{'engines.dsh':'^0.3.0-rc.1'}})
})
