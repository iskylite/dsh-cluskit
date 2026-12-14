import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,readlinkSync,rmSync,existsSync,lstatSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {writeGeneratedFile} from '../scripts/write-generated-file.ts'
import {pathToFileURL} from 'node:url'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {realpathSync} from 'node:fs'

const {bootstrap}=await import(pathToFileURL(resolve('scripts/bootstrap-profile.mjs')).href)
const roots:string[]=[]
const newDir=()=>{const d=mkdtempSync(join(tmpdir(),'dsh-release-profile-'));roots.push(d);return d}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const names=['bundle-cluskit','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
function release(){
 const dir=newDir()
 const manifest={product:'dsh-cluskit',host:'da0d9842537f4ce472691d53ad9467eaa5a0b0a8',platform:process.platform,arch:process.arch}
 writeFileSync(join(dir,'release.json'),JSON.stringify(manifest))
 for(const pkg of names)mkdirSync(join(dir,'node_modules','@cluskit',pkg),{recursive:true})
 for(const profile of ['cluskit','cluskit-web','cluskit-desktop']){
  const path=join(dir,'profiles',profile);mkdirSync(path,{recursive:true});writeFileSync(join(path,'package.json'),readFileSync(resolve('profiles',profile,'package.json')))
  if(profile==='cluskit')writeFileSync(join(path,'cordis.patch.yml'),readFileSync(resolve('profiles',profile,'cordis.patch.yml')))
 }
 return dir
}
describe('sealed release profile bootstrap',()=>{
 it('installs all seven published packages, idempotently, and never touches an unrelated home',()=>{
  const dir=release(),home=newDir(),profile=bootstrap('cluskit-web',home,dir)
  expect(profile).toBe(join(home,'profiles','cluskit-web'))
  expect(bootstrap('cluskit-web',home,dir)).toBe(profile)
  for(const pkg of names)expect(readlinkSync(join(profile,'node_modules','@cluskit',pkg))).toBe(join(dir,'node_modules','@cluskit',pkg))
  expect(lstatSync(join(profile,'package.json')).mode&0o777).toBe(0o600)
  expect(existsSync(join(home,'profiles','default'))).toBe(false)
 })
 it('rejects unknown releases, wrong target and mismatching native profile without overwrites',()=>{
  const dir=release(),home=newDir(),dest=join(home,'profiles','desktop');mkdirSync(dest,{recursive:true});writeFileSync(join(dest,'package.json'),'{"mine":1}')
  expect(()=>bootstrap('cluskit-desktop',home,dir)).toThrow('existing profile differs')
  expect(readFileSync(join(dest,'package.json'),'utf8')).toBe('{"mine":1}')
  expect(existsSync(join(dest,'node_modules'))).toBe(false)
  expect(()=>bootstrap('../danger',home,dir)).toThrow('unknown profile')
  const file=join(dir,'release.json'),meta=JSON.parse(readFileSync(file,'utf8'));writeFileSync(file,JSON.stringify({...meta,arch:'unrelated'}))
  expect(()=>bootstrap('cluskit-web',home,dir)).toThrow('wrong target')
 })
 it('only moves links it issued; refuses a forged foreign link even if its target is missing',()=>{
  const oldDir=release(),newRelease=release(),home=newDir(),profile=bootstrap('cluskit-web',home,oldDir)
  expect(bootstrap('cluskit-web',home,newRelease)).toBe(profile)
  const link=join(profile,'node_modules','@cluskit','plugin-ops-mcp')
  expect(readlinkSync(link)).toBe(join(newRelease,'node_modules','@cluskit','plugin-ops-mcp'))
  rmSync(link);symlinkSync('/nonexistent/foreign-module',link)
  expect(()=>bootstrap('cluskit-web',home,oldDir)).toThrow('foreign package')
  expect(readlinkSync(link)).toBe('/nonexistent/foreign-module')
 })
 it('maintenance exposes the offline store only; refuses a symlinked profile hierarchy',()=>{
  const dir=release(),home=newDir(),profile=bootstrap('cluskit',home,dir)
  expect(readFileSync(join(profile,'cordis.patch.yml'),'utf8')).toContain('offline: true')
  expect(existsSync(join(profile,'node_modules/@cluskit/plugin-ops-ui'))).toBe(false)
  const h2=newDir(),elsewhere=newDir();symlinkSync(elsewhere,join(h2,'profiles'))
  expect(()=>bootstrap('cluskit',h2,dir)).toThrow('not a private directory')
  expect(existsSync(join(elsewhere,'cluskit'))).toBe(false)
 })
})

it('repeated profile assembly does not invalidate other live hosts; changed bytes replace atomically',()=>{
  const root=newDir(),asset=join(root,'cordis.patch.yml')
  writeGeneratedFile(asset,'authority: restricted\n')
  const first=lstatSync(asset,{bigint:true})
  writeGeneratedFile(asset,'authority: restricted\n')
  const next=lstatSync(asset,{bigint:true})
  expect([next.ino,next.mtimeNs]).toEqual([first.ino,first.mtimeNs])
  writeGeneratedFile(asset,'authority: revised\n')
  expect(lstatSync(asset,{bigint:true}).ino).not.toBe(first.ino)
  expect(readFileSync(asset,'utf8')).toBe('authority: revised\n')
  symlinkSync(asset,join(root,'symlink'))
  expect(()=>writeGeneratedFile(join(root,'symlink'),'wrong')).toThrow('not a regular file')
  expect(readFileSync(asset,'utf8')).toBe('authority: revised\n')
})

const {requiredProductFiles,verifyProductFiles,copyKitInputs,payloadDigest}=await import(pathToFileURL(resolve('scripts/stage-release.mjs')).href)
describe('release kit and desktop control-plane payload',()=>{
 const standalone=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']==='0.3.0-rc.1'
 const daemon='node_modules/@cluskit/bundle-cluskit/control-plane.mjs'
 const cognition='node_modules/@cluskit/bundle-cluskit/cognition.mjs'
 const manual='node_modules/@cluskit/bundle-cluskit/CONTROL-PLANE.md'
 const migration='node_modules/@cluskit/plugin-ops-store/migrations/012_benchmark_proposals.sql'
 const web='packages/bundle-cluskit/node_modules/@deepseek-ai/dsh-web-app'
 const conversation='@deepseek-ai/dsh-client-ui-conversation'
 const installed=createRequire(realpathSync(join(web,'package.json'))).resolve(conversation+'/package.json')
 const adapter=join(web,'node_modules',conversation,'lib/client.js')
 const files=[daemon,cognition,manual,migration,
  'node_modules/@cluskit/bundle-cluskit/assistant-headless.mjs',
  'node_modules/@cluskit/bundle-cluskit/watchdog.mjs',
  'node_modules/@cluskit/plugin-ops-store/migrations/021_action_authority.sql',
  'node_modules/@cluskit/plugin-ops-store/migrations/031_incident_recovery_probe_refresh.sql',
  'node_modules/@cluskit/plugin-ops-store/migrations/032_assistant_schedules.sql',
  ...names.filter(x=>x.startsWith('plugin-')).map(x=>'node_modules/@cluskit/'+x+'/dist/index.js')]
 function fixture(){
  const dir=newDir()
  for(const path of requiredProductFiles){const dest=join(dir,path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,path.endsWith('.json')?'{}':'payload')}
  mkdirSync(dirname(join(dir,adapter)),{recursive:true})
  writeFileSync(join(dir,web,'node_modules',conversation,'package.json'),readFileSync(installed))
  writeFileSync(join(dir,adapter),readFileSync(join(dirname(installed),'lib/client.js')))
  return dir
 }
 it('copies the locked pnpm patch into an isolated kit and includes its bytes in the seal',()=>{
  const dir=newDir(),patch='patches/@deepseek-ai__dsh-client-ui-conversation@0.2.3-alpha.4.patch'
  copyKitInputs(dir)
  for(const folder of ['packages','deploy'])mkdirSync(join(dir,folder))
  const workspace=readFileSync(join(dir,'pnpm-workspace.yaml'),'utf8')
  if(standalone){
   expect(workspace).not.toContain(patch)
   expect(readFileSync(join(dir,'pnpm-lock.yaml'),'utf8')).not.toContain('patchedDependencies:')
   const manifest=readFileSync(resolve('packages/bundle-cluskit/standalone.patch.yml'),'utf8')
   expect([...manifest.matchAll(/^      name: '@cluskit\/(plugin-[a-z-]+)'$/gm)].map(m=>m[1])).toEqual(names.slice(1))
  }else expect(workspace).toContain(patch)
  expect(readFileSync(join(dir,patch)).equals(readFileSync(patch))).toBe(true)
  const digest=payloadDigest(dir)
  writeFileSync(join(dir,patch),'changed')
  expect(payloadDigest(dir)).not.toBe(digest)
 })
 it('rejects an unpatched production conversation client even with the development adapter installed',()=>{
  const dir=fixture()
  writeFileSync(join(dir,adapter),'unpatched')
  expect(()=>verifyProductFiles(dir)).toThrow('InputHub adapter')
 })
 it('accepts a complete payload and requires each runnable plugin, the native compactor, daemon, instructions and proposal migration',()=>{
  expect(requiredProductFiles).toEqual(expect.arrayContaining([...files,'node_modules/@cluskit/plugin-rsi-eval/dist/native-compaction.js']))
  if(standalone){
   // The supported plugin build must be current, but it must never satisfy
   // the old patched-host verification contract by accident.
   expect(JSON.parse(readFileSync(installed,'utf8')).version).toBe('0.3.0-rc.1')
   expect(createHash('sha256').update(readFileSync(join(dirname(installed),'lib/client.js'))).digest('hex')).toBe('6bc8a50d7032c42eca5ba2b16b73777a5cf3624fb1586ee1b98f0df95b623d53')
   expect(()=>verifyProductFiles(fixture())).toThrow('unexpected conversation client: the pinned InputHub adapter is required')
   execFileSync(process.execPath,['scripts/build-plugins.ts','--check-only'])
  }else expect(()=>verifyProductFiles(fixture())).not.toThrow()
 })
 it.each(files)('refuses to qualify a release missing %s (even if its parent directory exists)',(file)=>{
  const dir=fixture();rmSync(join(dir,file));expect(()=>verifyProductFiles(dir)).toThrow(file)
 })
 it('rejects empty bytes and an otherwise valid entry that traverses a foreign directory',()=>{
  const dir=fixture(),entry=join(dir,daemon);writeFileSync(entry,'');expect(()=>verifyProductFiles(dir)).toThrow(daemon)
  const folder=dirname(entry),elsewhere=newDir()
  for(const path of [daemon,manual,'node_modules/@cluskit/bundle-cluskit/dist/cordis.patch.yml']){
   const dest=join(elsewhere,path.slice(path.indexOf('bundle-cluskit/')+'bundle-cluskit/'.length))
   mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,'foreign')
  }
  rmSync(folder,{recursive:true});symlinkSync(elsewhere,folder)
  expect(()=>verifyProductFiles(dir)).toThrow(/escaped release root/u)
 })
})
