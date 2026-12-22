import {expect,test} from '@playwright/test'
import {awaitNativeWorkspace} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
import {nativeComposer,newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'

test('assistant composer supports text & file paste, + command menu, and message quote insertion',async({page,context})=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(profile.home)
  host=await startHost(profile,fixtureCredential)
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:host.origin})
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)

  // Keep an independent draft in the ordinary session first.
  const native=nativeComposer(page)
  await native.fill('普通会话草稿')

  await openAssistant(page)
  const input=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(input).toBeEditable({timeout:15000})

  // 1. Real clipboard paste (Meta+V / Ctrl+V) into the assistant editor.
  await input.click()
  await page.keyboard.type('前缀 ')
  await page.evaluate(()=>navigator.clipboard.writeText('剪贴板粘贴文本'))
  await page.keyboard.press(process.platform==='darwin'?'Meta+v':'Control+v')
  await expect(input).toContainText('前缀 剪贴板粘贴文本')

  // 2. Paste a file into the focused editor via ClipboardEvent -> PASTE_COMMAND -> wrappedAddFiles.
  const uploaded=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/session/uploadFileBinary'&&r.ok())
  await input.evaluate(el=>{
   const dt=new DataTransfer()
   dt.items.add(new File(['pasted-log-content\n'],'pasted-log.txt',{type:'text/plain'}))
   el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))
  })
  await uploaded
  await expect(page.locator('.cluskit-composer [role="group"]')).toContainText('pasted-log.txt')
  await expect(page.locator('.cluskit-composer [role="group"] button')).toHaveCount(1)

  // 3. "+" button opens the command menu and exposes the native local file picker.
  const addButton=page.locator('.cluskit-composer').getByRole('button',{name:/^(?:Add files or run commands|添加文件或运行命令)$/iu})
  await expect(addButton).toBeVisible()
  await addButton.click()
  const menu=page.locator('.cluskit-composer [data-trigger-menu]')
  await expect(menu).toBeVisible()
  await expect(menu.locator('[role="option"]').first()).toBeVisible()
  const fileOption=menu.locator('[role="option"]').filter({hasText:/^(?:文件|File)/iu}).first()
  await expect(fileOption).toBeVisible()
  const pickedUpload=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/session/uploadFileBinary'&&r.ok())
  const [fileChooser]=await Promise.all([
   page.waitForEvent('filechooser'),
   fileOption.click(),
  ])
  await fileChooser.setFiles({
   name:'picked-local.txt',
   mimeType:'text/plain',
   buffer:Buffer.from('picked-local-content\n'),
  })
  await pickedUpload
  await expect(page.locator('.cluskit-composer [role="group"]')).toContainText('picked-local.txt')
  await expect(page.locator('.cluskit-composer [role="group"] button')).toHaveCount(2)
  await expect(menu).toHaveCount(0)

  // 4. Submit pasted text + pasted & picked attachments through admitAssistantAttachments + admitAssistant.
  const attachReq=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/cluskit.ui/admitAssistantAttachments')
  const admitReq=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/cluskit.ui/admitAssistant')
  await input.focus()
  await page.keyboard.press('Enter')
  await attachReq
  const reqJson=(await admitReq).postDataJSON() as {payload?:{args?:{request?:{content?:string;materialIds?:string[]}}}}
  expect(reqJson.payload?.args?.request?.content).toBe('前缀 剪贴板粘贴文本')
  expect(reqJson.payload?.args?.request?.materialIds).toHaveLength(2)
  await expect(input).toHaveText('')

  // 5. Selecting text in a sent message and clicking Quote inserts into the assistant composer (blocks.set removed).
  const userMessage=page.locator('.cluskit-conversation [data-chat-flow-kind="user"]').filter({hasText:'前缀 剪贴板粘贴文本'}).last()
  await expect(userMessage).toBeVisible()
  await userMessage.evaluate(el=>{
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
   let textNode:Text|null=null
   while(walker.nextNode()){
    const candidate=walker.currentNode as Text
    if(candidate.textContent?.includes('剪贴板粘贴文本')){textNode=candidate;break}
   }
   if(!textNode)throw Error('user message text node not found')
   const range=document.createRange()
   range.selectNodeContents(textNode)
   const sel=window.getSelection()!
   sel.removeAllRanges()
   sel.addRange(range)
   document.dispatchEvent(new Event('selectionchange'))
  })
  const quoteBtn=page.locator('[data-selection-action-bar] button').first()
  await expect(quoteBtn).toBeVisible()
  await quoteBtn.click()
  await expect(page.locator('.cluskit-composer')).toContainText('前缀 剪贴板粘贴文本')

  // 6. Ordinary session remains untouched.
  await newNativeSession(page).click()
  await expect(native).toContainText('普通会话草稿')
 }finally{
  await peer?.close()
  await host?.close()
  await profile.close()
 }
})
