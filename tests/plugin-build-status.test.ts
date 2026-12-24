import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {existsSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {trackBuild} from '../packages/plugin-ops-ui/src/build-status.ts'
import {runtimePlugins} from '../scripts/build-plugins.ts'
import {root} from '../scripts/prepare-bundle.ts'

async function loadEvaluatePluginCompatibility(){
 const dshReq=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
 const bootUrl=pathToFileURL(dshReq.resolve('@deepseek-ai/dsh-app-boot')).href
 const {evaluatePluginCompatibility}=await import(bootUrl) as {
  evaluatePluginCompatibility:(manifest:object,exemptions?:Record<string,readonly string[]>,runtimeVersion?:string)=>unknown
 }
 return evaluatePluginCompatibility
}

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

it('accepts DSH 0.3.0-rc.* and 0.3.x in engines.dsh compatibility check',async()=>{
 const evaluatePluginCompatibility=await loadEvaluatePluginCompatibility()
 const pkg={name:'dsh-cluskit',version:'0.0.8',engines:{dsh:'^0.3.0-rc.1'}}
 for(const ver of ['0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0','0.3.1']){
  expect(evaluatePluginCompatibility(pkg,{},ver)).toBeUndefined()
 }
 expect(evaluatePluginCompatibility(pkg,{},'0.4.0')).toMatchObject({requirements:{'engines.dsh':'^0.3.0-rc.1'}})
})

it('packages top-level and all sub-plugin manifests with engines.dsh and compatible @deepseek-ai/dsh-* peer ranges',async()=>{
 const evaluatePluginCompatibility=await loadEvaluatePluginCompatibility()
 const distDir=join(root,'dist')
 const before=new Set(existsSync(distDir)?readdirSync(distDir):[])
 const stdout=execFileSync(process.execPath,[join(root,'scripts/build-plugin.ts')],{cwd:root,encoding:'utf8'})
 const tgz=stdout.trim().split('\n').at(-1)!
 const sha=tgz+'.sha256'
 const readEntry=(entry:string)=>JSON.parse(execFileSync('tar',['-xOf',tgz,entry],{encoding:'utf8'}))
 const {readFileSync}=await import('node:fs')
 const hostVersion=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
 const compatibleVersions=['0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3',hostVersion,'0.3.0','0.3.1']
 try{
  const top=readEntry('package/package.json')
  expect(top.engines?.dsh).toBe('^0.3.0-rc.1')
  for(const ver of compatibleVersions)expect(evaluatePluginCompatibility(top,{},ver)).toBeUndefined()
  expect(evaluatePluginCompatibility(top,{},'0.4.0')).toMatchObject({requirements:{'engines.dsh':'^0.3.0-rc.1'}})

  for(const plugin of runtimePlugins){
   const sub=readEntry(`package/node_modules/@cluskit/${plugin}/package.json`)
   expect(sub.engines?.dsh).toBe('^0.3.0-rc.1')
   const dshPeers=Object.entries<string>(sub.peerDependencies??{}).filter(([key])=>key.startsWith('@deepseek-ai/dsh-'))
   expect(dshPeers.length).toBeGreaterThan(0)
   for(const [,range] of dshPeers)expect(range).toMatch(/^\^0\.3\.0-rc\.\d+$/)
   const {engines:_engines,...withoutEngines}=sub
   for(const ver of compatibleVersions){
    expect(evaluatePluginCompatibility(sub,{},ver)).toBeUndefined()
   }
   for(const ver of [hostVersion,'0.3.0','0.3.1']){
    expect(evaluatePluginCompatibility(withoutEngines,{},ver)).toBeUndefined()
   }
   expect(evaluatePluginCompatibility(sub,{},'0.4.0')).toMatchObject({requirements:{'engines.dsh':'^0.3.0-rc.1'}})
   expect(evaluatePluginCompatibility(withoutEngines,{},'0.4.0')).toBeDefined()
  }
 }finally{
  if(!before.has(basename(tgz))&&existsSync(tgz))rmSync(tgz,{force:true})
  if(!before.has(basename(sha))&&existsSync(sha))rmSync(sha,{force:true})
 }
},30_000)
