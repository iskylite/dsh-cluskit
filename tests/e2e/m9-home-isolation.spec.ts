import {expect,test,type Page} from '@playwright/test'
import {assistantIdentity,nativeComposer,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'
import {awaitNativeWorkspace} from './m11-support.ts'

// The brand also announces this action. Exercise the actual sidebar plus
// button at its documented native HOC seam, not the separate wordmark button.
const newNativeSession=(page:Page)=>page.locator('[data-slot="sidebar.session.action"]')
 .getByRole('button',{name:/^(?:New session|新建会话)$/iu,exact:true})
const conversation=(page:Page)=>page.locator('[data-conversation-content]')
const workspacePicker=(page:Page)=>conversation(page).getByRole('button',{name:/^(?:Choose workspace|选择工作区)$/iu})
const agentPreset=(page:Page)=>conversation(page).locator('[data-slot="conversation.hero.agentPreset"] button').first()
const assistantEntry=(page:Page)=>page.getByRole('button',{name:'运维助手',exact:true})
const plugins=(page:Page)=>page.getByRole('button',{name:/^(?:Plugins|插件)$/iu,exact:true})
const schedules=(page:Page)=>page.getByRole('button',{name:/^(?:Automation tasks|Scheduled tasks|Automations|自动化任务)$/iu,exact:true})
function gate(){
 let resolve!:()=>void
 const promise=new Promise<void>(ready=>{resolve=ready})
 return {promise,resolve}
}

test('native assistant hero keeps its fixed scope; sidebar New Conversation leaves assistant, plugins and Automations',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 const errors:string[]=[]
 page.on('pageerror',error=>errors.push(error.stack??error.message))
 page.on('console',message=>{if(message.type()==='error')errors.push(message.text())})
 try{
  peer=await prepareOfflineAdapter(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  const ordinary=await conversation(page).getAttribute('data-conversation-session')
  expect(ordinary).toBeTruthy()
  await expect(workspacePicker(page)).toBeVisible()
  await expect(agentPreset(page)).toBeVisible()
  const nativeCard=page.locator('[data-composer-card]:not(.cluskit-composer [data-composer-card])')
  const appearance=(element:Element)=>{
   const style=getComputedStyle(element)
   return {borderRadius:style.borderRadius,fontSize:style.fontSize,padding:style.padding,width:element.getBoundingClientRect().width}
  }
  await expect(nativeCard).toBeVisible()
  const nativeClass=await nativeCard.getAttribute('class')
  const nativeAppearance=await nativeCard.evaluate(appearance)
  await page.screenshot({path:info.outputPath('ordinary-native-composer.png')})
  await nativeComposer(page).fill('普通会话独立草稿')
  const assertOrdinary=async()=>{
   await expect(conversation(page)).toHaveAttribute('data-conversation-session',ordinary!)
   await expect(nativeComposer(page)).toContainText('普通会话独立草稿')
   await expect(nativeCard).toBeVisible()
   expect(await nativeCard.getAttribute('class')).toBe(nativeClass)
   expect(await nativeCard.evaluate(appearance)).toEqual(nativeAppearance)
   await expect(workspacePicker(page)).toBeVisible()
   await expect(agentPreset(page)).toBeVisible()
   await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
   await expect(assistantEntry(page)).not.toHaveAttribute('aria-current','page')
  }
  const open=async()=>{
   await assistantEntry(page).click()
   await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:18000})
   const id=assistantIdentity(profile.home)
   expect(id).toBeTruthy()
   await expect(conversation(page)).toHaveAttribute('data-conversation-session',id!)
   await expect(workspacePicker(page)).toHaveCount(0)
   await expect(agentPreset(page)).toBeHidden()
   await expect(conversation(page).locator('[data-slot="conversation.hero.workspace"]')).toBeHidden()
   return id
  }
  const id=await open()
  expect(id).not.toBe(ordinary)
  // rc.1 leaves a hidden native workspace picker mounted during the assistant
  // panel. Measure the visible composer instead of that zero-sized placeholder.
  const assistantInput=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  const assistantCard=page.locator('.cluskit-composer [data-composer-card]').filter({has:page.locator('[data-composer-input][contenteditable="true"]')})
  const assistantCardWrap=page.locator('.cluskit-composer').filter({has:page.locator('[data-composer-input][contenteditable="true"]')})
  await expect(assistantInput).toBeEditable()
  await expect(nativeCard).toBeHidden()
  await expect(assistantCardWrap).toBeVisible()
  expect(await assistantCard.evaluate(appearance)).toEqual(nativeAppearance)
  await page.screenshot({path:info.outputPath('assistant-composer.png')})
  await assistantInput.fill('运维助手独立草稿')
  await newNativeSession(page).click()
  await assertOrdinary()
  for(const panel of [plugins(page),schedules(page)]){
   expect(await open()).toBe(id)
   await expect(assistantInput).toHaveText('运维助手独立草稿')
   await panel.click()
   await expect(panel).toHaveAttribute('aria-current','page')
   await newNativeSession(page).click()
   await expect(panel).not.toHaveAttribute('aria-current','page')
   await assertOrdinary()
  }
  // Hold only the browser delivery of the real create response. The active
  // nav must leave assistant immediately and a later panel click must win.
  expect(await open()).toBe(id)
  const create=/\/api\/session\/create$/u
  const received=gate(),release=gate()
  await page.route(create,async route=>{
   const response=await route.fetch()
   received.resolve()
   await release.promise
   await route.fulfill({response})
  },{times:1})
  try{
   const response=page.waitForResponse(r=>create.test(new URL(r.url()).pathname))
   await newNativeSession(page).click()
   await expect(assistantEntry(page)).not.toHaveAttribute('aria-current','page')
   await expect(page.getByText('正在打开新会话…',{exact:true})).toBeVisible()
   await expect(conversation(page)).toHaveCount(0)
   await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
   await received.promise
   await plugins(page).click()
   await expect(plugins(page)).toHaveAttribute('aria-current','page')
   release.resolve()
   const reply=await response
   expect(reply.ok()).toBe(true)
   // DSH reuses the existing ordinary blank, including its unsent draft.
   expect(await reply.json()).toMatchObject({result:{ok:true,value:{sessionId:ordinary}}})
   await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
   await expect(plugins(page)).toHaveAttribute('aria-current','page')
   await expect(conversation(page)).toHaveCount(0)
  }finally{release.resolve();await page.unrouteAll({behavior:'wait'})}
  await newNativeSession(page).click()
  await assertOrdinary()
  expect(assistantIdentity(profile.home)).toBe(id)
  expect(peer.posts()).toEqual([])
 }catch(error){
  await info.attach('page errors',{body:errors.join('\n')})
  await page.screenshot({path:info.outputPath('failure.png')}).catch(()=>{})
  if(host)await info.attach('native host log',{body:host.logs().slice(-5000)})
  throw error
 }finally{await host?.close();await peer?.close();await profile.close()}
})
