import {afterEach,expect,it} from 'vitest'
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const {checkLinuxSplit}=await import(new URL('../scripts/check-linux-split.mjs',import.meta.url).href)
const paths:string[]=[]
afterEach(()=>{for(const path of paths.splice(0))rmSync(path,{recursive:true,force:true})})

// Only the first-party slice stageKit copies. This is not a sealed package,
// an installation, a Web launch, or a Linux systemd acceptance result.
function fixture(){
 const stage=mkdtempSync(join(tmpdir(),'linux-split-contract-'))
 paths.push(stage)
 const bundle='packages/bundle-cluskit',deploy='deploy/linux'
 const declared=JSON.parse(readFileSync(join(root,bundle,'package.json'),'utf8')).files
 const copy=(file:string,target=file)=>{
  mkdirSync(dirname(join(stage,target)),{recursive:true})
  copyFileSync(join(root,file),join(stage,target))
 }
 for(const leaf of ['control-plane.mjs','watchdog.mjs']){
  expect(declared).toContain(leaf)
  copy(join(bundle,leaf))
 }
 for(const leaf of ['cluskit-web.service','cluskit-watchdog.service','cluskit-control-plane.service','cluskit-web.mjs']){
  copy(join(bundle,deploy,leaf),join(deploy,leaf))
 }
 return stage
}

it('maps the three unit commands to the staged first-party entrypoints without launching any service',()=>{
 const stage=fixture()
 const result=checkLinuxSplit(stage)
 expect(result).toMatchObject({scope:'linux-staged-entrypoints-only',systemdExecuted:false})
 expect(result.units.map((u:{entry:string})=>u.entry)).toEqual([
  'deploy/linux/cluskit-web.mjs','packages/bundle-cluskit/control-plane.mjs','packages/bundle-cluskit/watchdog.mjs'])
})

it('rejects a staged watchdog redirected into business state or inheriting the Web environment',()=>{
 const stage=fixture(),watch=join(stage,'deploy/linux/cluskit-watchdog.service'),source=readFileSync(watch,'utf8')
 writeFileSync(watch,source.replace('--state-dir /var/lib/cluskit-watchdog','--state-dir /var/lib/cluskit'))
 expect(()=>checkLinuxSplit(stage)).toThrow('watchdog: unexpected ExecStart')
 writeFileSync(watch,source.replace('[Service]','[Service]\nEnvironmentFile=/etc/cluskit/cluskit-web.env'))
 expect(()=>checkLinuxSplit(stage)).toThrow('watchdog: unexpected EnvironmentFile')
})

it('rejects replaced bytes and a link even when it points to a byte-identical entry',()=>{
 const stage=fixture(),file='packages/bundle-cluskit/control-plane.mjs',entry=join(stage,file)
 writeFileSync(entry,'throw Error("never execute package input")')
 expect(()=>checkLinuxSplit(stage)).toThrow('staged content differs: '+file)
 unlinkSync(entry)
 symlinkSync(join(root,file),entry)
 expect(()=>checkLinuxSplit(stage)).toThrow('invalid staged file: '+file)
})
