import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {windowsPrivateAccess} from '../packages/plugin-ops-store/src/private-access.ts'

it('rejects invalid ACL probe inputs',()=>{
  expect(windowsPrivateAccess([])).toBe(false)
  expect(windowsPrivateAccess(['relative'])).toBe(false)
  expect(windowsPrivateAccess([join(tmpdir(),'bad\npath')])).toBe(false)
})

it.runIf(process.platform==='win32')('reopens an inherited private Windows store and rejects a public file',()=>{
  const temp=mkdtempSync(join(tmpdir(),'cluskit-acl-')),root=join(temp,'Windows 权限'),home=join(root,'data')
  const system=join(process.env.SystemRoot!,'System32')
  try{
    execFileSync(join(system,'WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',readFileSync('scripts/windows/app/private-home.ps1','utf8')],
      {env:{...process.env,CLUSKIT_PRIVATE_ROOT:root}})
    openStore(home,()=>{}).close()
    openStore(home,()=>{}).close()
    const sample=join(home,'cluskit','acl-test.txt')
    writeFileSync(sample,'fixture')
    expect(windowsPrivateAccess([home,sample])).toBe(true)
    execFileSync(join(system,'icacls.exe'),[sample,'/grant','*S-1-1-0:R'])
    expect(()=>openStore(home,()=>{})).toThrow('unsafe operations ACL')
  }finally{rmSync(temp,{recursive:true,force:true})}
},60000)
