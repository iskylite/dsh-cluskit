import {afterEach,describe,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,readlinkSync,rmSync,existsSync,lstatSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {writeGeneratedFile} from '../scripts/write-generated-file.ts'
import {pathToFileURL} from 'node:url'

const {bootstrap}=await import(pathToFileURL(resolve('scripts/bootstrap-profile.mjs')).href)
const roots:string[]=[]
const newDir=()=>{const d=mkdtempSync(join(tmpdir(),'dsh-release-profile-'));roots.push(d);return d}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const names=['bundle-clusclaw','plugin-ops-store','plugin-ops-mcp','plugin-cluster-ledger','plugin-cluskit-ops','plugin-rsi-eval','plugin-ops-ui']
function release(){
 const dir=newDir()
 const manifest={product:'dsh-cluskit',host:'da0d9842537f4ce472691d53ad9467eaa5a0b0a8',platform:process.platform,arch:process.arch}
 writeFileSync(join(dir,'release.json'),JSON.stringify(manifest))
 for(const pkg of names)mkdirSync(join(dir,'node_modules','@clusclaw',pkg),{recursive:true})
 for(const profile of ['clusclaw','clusclaw-web','clusclaw-desktop']){
  const path=join(dir,'profiles',profile);mkdirSync(path,{recursive:true});writeFileSync(join(path,'package.json'),readFileSync(resolve('profiles',profile,'package.json')))
  if(profile==='clusclaw')writeFileSync(join(path,'cordis.patch.yml'),readFileSync(resolve('profiles',profile,'cordis.patch.yml')))
 }
 return dir
}
describe('sealed release profile bootstrap',()=>{
 it('installs all seven published packages, idempotently, and never touches an unrelated home',()=>{
  const dir=release(),home=newDir(),profile=bootstrap('clusclaw-web',home,dir)
  expect(profile).toBe(join(home,'profiles','clusclaw-web'))
  expect(bootstrap('clusclaw-web',home,dir)).toBe(profile)
  for(const pkg of names)expect(readlinkSync(join(profile,'node_modules','@clusclaw',pkg))).toBe(join(dir,'node_modules','@clusclaw',pkg))
  expect(lstatSync(join(profile,'package.json')).mode&0o777).toBe(0o600)
  expect(existsSync(join(home,'profiles','default'))).toBe(false)
 })
 it('rejects unknown releases, wrong target and mismatching native profile without overwrites',()=>{
  const dir=release(),home=newDir(),dest=join(home,'profiles','desktop');mkdirSync(dest,{recursive:true});writeFileSync(join(dest,'package.json'),'{"mine":1}')
  expect(()=>bootstrap('clusclaw-desktop',home,dir)).toThrow('existing profile differs')
  expect(readFileSync(join(dest,'package.json'),'utf8')).toBe('{"mine":1}')
  expect(existsSync(join(dest,'node_modules'))).toBe(false)
  expect(()=>bootstrap('../danger',home,dir)).toThrow('unknown profile')
  const file=join(dir,'release.json'),meta=JSON.parse(readFileSync(file,'utf8'));writeFileSync(file,JSON.stringify({...meta,arch:'unrelated'}))
  expect(()=>bootstrap('clusclaw-web',home,dir)).toThrow('wrong target')
 })
 it('only moves links it issued; refuses a forged foreign link even if its target is missing',()=>{
  const oldDir=release(),newRelease=release(),home=newDir(),profile=bootstrap('clusclaw-web',home,oldDir)
  expect(bootstrap('clusclaw-web',home,newRelease)).toBe(profile)
  const link=join(profile,'node_modules','@clusclaw','plugin-ops-mcp')
  expect(readlinkSync(link)).toBe(join(newRelease,'node_modules','@clusclaw','plugin-ops-mcp'))
  rmSync(link);symlinkSync('/nonexistent/foreign-module',link)
  expect(()=>bootstrap('clusclaw-web',home,oldDir)).toThrow('foreign package')
  expect(readlinkSync(link)).toBe('/nonexistent/foreign-module')
 })
 it('maintenance exposes the offline store only; refuses a symlinked profile hierarchy',()=>{
  const dir=release(),home=newDir(),profile=bootstrap('clusclaw',home,dir)
  expect(readFileSync(join(profile,'cordis.patch.yml'),'utf8')).toContain('offline: true')
  expect(existsSync(join(profile,'node_modules/@clusclaw/plugin-ops-ui'))).toBe(false)
  const h2=newDir(),elsewhere=newDir();symlinkSync(elsewhere,join(h2,'profiles'))
  expect(()=>bootstrap('clusclaw',h2,dir)).toThrow('not a private directory')
  expect(existsSync(join(elsewhere,'clusclaw'))).toBe(false)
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
