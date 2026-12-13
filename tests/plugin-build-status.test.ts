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
