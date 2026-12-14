import {test,expect} from '@playwright/test'
import {execFileSync,spawn,type ChildProcess} from 'node:child_process'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {startHost,openWithAuth,newNativeSession} from './m9-support.ts'
import {relayLink} from '../../packages/plugin-ops-ui/client/relay.ts'

test('Composer controls a local Go relay across page reloads',async({page,context})=>{
 const kit=process.env.CLUSKIT_WEB_KIT
 test.skip(!kit||process.platform!=='darwin','Requires the complete macOS-prepared Web kit')
 const dir=mkdtempSync(join(tmpdir(),'web-kit-test-'))
 const profile={dir,home:join(dir,'home'),release:kit!}
 let host:Awaited<ReturnType<typeof startHost>>|undefined,child:ChildProcess|undefined
 try{
  execFileSync(process.execPath,[join(kit!,'scripts/bootstrap-profile.mjs'),'cluskit-web'],{env:{DSH_HOME:profile.home}})
  const exe=join(profile.dir,'OPS AI Relay.app/Contents/MacOS/ops-ai-relay')
  host=await startHost(profile)
  const origin=host.origin
  await openWithAuth(page,context,host,true)
  await newNativeSession(page).click()
  // Emulate OS dispatch without registering a handler or opening an installed app.
  await page.route('**/api**',async route=>{
   const req=route.request()
   if(!(req.url()+req.postData()).includes('relayStart'))return route.continue()
   const response=await route.fetch()
   const body=await response.text()
   const ticket=/"ticket":"([A-Za-z0-9_-]{43})"/.exec(body)?.[1]
   if(ticket)child=spawn(exe,[relayLink(origin,ticket)],{stdio:'ignore'})
   await route.fulfill({response,body:body.replace(/"ticket":"[A-Za-z0-9_-]{43}"/g,'"ticket":null')})
  })
  const toggle=page.locator('.cluskit-relay [role=switch]').first()
  const name='ops-ai-relay-darwin-universal.zip'
  const path='/ops-ai-relay/download/'+name
  expect((await fetch(origin+path,{redirect:'manual'})).status).not.toBe(200)
  expect((await context.request.head(origin+path)).status()).toBe(200)
  const download=page.waitForEvent('download',{timeout:18000})
  await toggle.click({timeout:12000})
  const item=await download
  expect(item.suggestedFilename()).toBe(name)
  const archive=join(profile.dir,name)
  await item.saveAs(archive)
  expect(readFileSync(archive).equals(readFileSync(join(kit!,'deploy/relay',name)))).toBe(true)
  execFileSync('ditto',['-x','-k',archive,profile.dir])
  await toggle.click({timeout:12000})
  await expect(page.locator('.cluskit-relay[data-state=on]')).toBeVisible({timeout:12000})
  await page.reload()
  await expect(page.locator('.cluskit-relay[data-state=on]')).toBeVisible({timeout:15000})
  await toggle.click()
  await expect.poll(()=>child?.exitCode).toBe(0)
  await expect(page.locator('.cluskit-relay[data-state=off]')).toBeVisible()
 }finally{
  if(child?.exitCode===null)child.kill()
  await host?.close()
  rmSync(dir,{recursive:true,force:true})
 }
})

test('desktop shell does not expose local forwarding even with a Web kit',async({page,context})=>{
 const kit=process.env.CLUSKIT_WEB_KIT
 test.skip(!kit||process.platform!=='darwin','Requires the complete macOS-prepared Web kit')
 const dir=mkdtempSync(join(tmpdir(),'desktop-relay-check-'))
 const profile={dir,home:join(dir,'home'),release:kit!}
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  execFileSync(process.execPath,[join(kit!,'scripts/bootstrap-profile.mjs'),'cluskit-web'],{env:{DSH_HOME:profile.home}})
  host=await startHost(profile,{CLUSKIT_DESKTOP_SHELL:'1'})
  await openWithAuth(page,context,host,true)
  await newNativeSession(page).click()
  await expect(page.locator('[data-composer-input]').first()).toBeVisible()
  const path=host.origin+'/ops-ai-relay/download/ops-ai-relay-darwin-universal.zip'
  expect((await context.request.head(path)).status()).toBe(404)
  await expect(page.locator('.cluskit-relay')).toHaveCount(0)
 }finally{
  await host?.close()
  rmSync(dir,{recursive:true,force:true})
 }
})
