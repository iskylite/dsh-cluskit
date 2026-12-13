import {test,expect} from '@playwright/test'
import {copyFile,cp,mkdir,readFile,realpath,symlink,unlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {privateProfile,startHost,openWithAuth} from './m9-support.ts'
import {awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'

test('Cluskit shows a changed build until the DSH host restarts',async({page,context},info)=>{
 const profile=await privateProfile()
 const peer=await prepareOfflineAdapter(profile.home)
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  // Replace only this temporary profile's symlink, never the workspace build.
  const dir=join(profile.home,'profiles/cluskit-web/node_modules/@cluskit/plugin-ops-ui')
  const bundle=join(dir,'../fixture-bundle'),base=await realpath(join(dir,'../bundle-cluskit'))
  const manifest=join(dir,'../../../package.json')
  const renameBundle=async(file:string)=>writeFile(file,(await readFile(file,'utf8')).replace('@cluskit/bundle-cluskit','@cluskit/fixture-bundle'))
  await renameBundle(manifest)
  await cp(join(base,'dist'),join(bundle,'dist'),{recursive:true})
  for(const file of ['package.json','cordis.patch.yml'])await copyFile(join(base,file),join(bundle,file))
  await renameBundle(join(bundle,'package.json'))
  await mkdir(join(bundle,'node_modules'))
  await symlink(join(base,'node_modules/@deepseek-ai'),join(bundle,'node_modules/@deepseek-ai'),'junction')
  const source=await realpath(dir)
  await unlink(dir)
  await cp(join(source,'dist'),join(dir,'dist'),{recursive:true})
  await copyFile(join(source,'package.json'),join(dir,'package.json'))
  await symlink(join(source,'node_modules'),join(dir,'node_modules'),'junction')
  const install=(id:string)=>writeFile(join(dir,'dist/cluskit-build.json'),JSON.stringify({version:'0.0.6',build:57,id}))
  const start=async(first:boolean)=>{
   host=await startHost(profile,fixtureCredential)
   await openWithAuth(page,context,host,first)
   await awaitNativeWorkspace(page)
   return openSettingsPage(page,'mcp',{settleFirstRun:true})
  }
  await install('111111111111')
  const modal=await start(true)
  await expect(modal.getByText(/Build 57 · 111111111111/)).toBeVisible()
  await expect(modal.getByText(/插件已更新/)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await install('222222222222')
  await openSettingsPage(page,'mcp')
  await expect(modal.getByText(/插件已更新/)).toBeVisible()
  await expect(modal.getByText(/Build 57 · 111111111111/)).toBeVisible()
  await modal.screenshot({path:info.outputPath('restart.png')})
  await page.goto('about:blank')
  await host!.close()
  const restarted=await start(false)
  await expect(restarted.getByText(/Build 57 · 222222222222/)).toBeVisible()
  await expect(restarted.getByText(/插件已更新/)).toHaveCount(0)
 }finally{await host?.close();await peer.close();await profile.close()}
})
