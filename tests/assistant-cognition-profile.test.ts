import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {expect,it} from 'vitest'
const moduleURL=pathToFileURL(fileURLToPath(new URL('../packages/bundle-cluskit/cognition.mjs',import.meta.url))).href
it.each(['js-tag','public-config','symlink','traversal'] as const)('rejects %s profile before creating DSH/provider services and returns only a stable code',async kind=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-p7-profile-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 try{
  mkdirSync(join(home,'profiles','trusted'),{recursive:true,mode:0o700})
  const path=join(home,'profiles','trusted','cordis.patch.yml'),secret='SYNTHETIC_PROFILE_BODY_MUST_NOT_BE_RETURNED'
  if(kind==='symlink'){const target=join(home,'target.yml');writeFileSync(target,secret,{mode:0o600});symlinkSync(target,path)}
  else{writeFileSync(path,kind==='js-tag'?'- id: llm-pi-ai\n  config: !!js '+secret+'\n':secret,{mode:0o600});if(kind==='public-config')chmodSync(path,0o644)}
  const {startCognition}=await import(moduleURL)
  const result=await startCognition(home,{}, {profile:kind==='traversal'?'../trusted':'trusted'})
  expect(result.enabled).toBe(false);expect(result.reason).toMatch(/^cognition_(profile_unsupported|profile_unsafe|initialization_failed)$/u)
  expect(JSON.stringify(result)).not.toContain(secret)
  await result.stop();await result.close()
 }finally{if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})}
})
