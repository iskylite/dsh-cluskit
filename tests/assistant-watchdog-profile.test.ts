import {expect,it} from 'vitest'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readdirSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const checker=fileURLToPath(new URL('../scripts/check-watchdog-profile.mjs',import.meta.url))

it('checks a real split daemon with stock DSH in model-free, read-only profiles and rejects caller-selected homes',()=>{
 const base=realpathSync(mkdtempSync(join(tmpdir(),'dsh-profile-test-')))
 try{
  const home=join(base,'other'),alias=join(base,'alias')
  mkdirSync(home,{mode:0o700})
  writeFileSync(join(home,'cluskit-control-plane.json'),'{}',{mode:0o600})
  symlinkSync(home,alias)
  const run=(dir:string,...args:string[])=>spawnSync(process.execPath,[checker,...args],{cwd:base,encoding:'utf8',
   env:{HOME:home,DSH_HOME:alias,TMPDIR:dir,DSH_TEST_API_KEY:'must-not-inherit'}})
  for(const flag of ['--home','--profile','--state-dir','--patch']){
   expect(run(base,flag,home).status).toBe(2)
  }
  for(const dir of [home,alias]){
   const refused=run(dir)
   expect(refused.status).toBe(1)
   expect(refused.stderr).toContain('business_tmpdir')
   expect(refused.stdout).toBe('')
  }
  const result=run(base)
  expect(result.status,result.stderr).toBe(0)
  const receipt=JSON.parse(result.stdout)
  expect(receipt).toEqual({scope:'isolated-cli-fixture',version:'0.2.3-alpha.4',
   active:{profile:'cluskit-watchdog',role:'daemon',lifecycle:'running',pid:expect.any(Number),owner:true,codes:[]},
   stopped:{profile:'cluskit-watchdog',role:'daemon',lifecycle:'stopped',pid:receipt.active.pid,owner:false,codes:['runtime_stopped']}})
  expect(readdirSync(home)).toEqual(['cluskit-control-plane.json'])
  expect(readdirSync(base).sort()).toEqual(['alias','other'])
 }finally{rmSync(base,{recursive:true,force:true})}
},15000)
