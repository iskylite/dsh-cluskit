import {test,expect} from '@playwright/test'
import {privateProfile,startHost,openWithAuth,nativeComposer} from './m9-support.ts'
import {awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'

test('assistant editor matches DSH focus on click and keyboard navigation',async({page,context},info)=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  host=await startHost(profile)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  const native=nativeComposer(page)
  await native.click()
  const caret=await native.evaluate(el=>getComputedStyle(el).caretColor)
  await page.getByRole('button',{name:'运维助手',exact:true}).click()
  const editor=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  await expect(editor).toBeEnabled({timeout:15000})
  const card=page.locator('.cluskit-composer [data-composer-card]')
  const shadow=await card.evaluate(el=>getComputedStyle(el).boxShadow)
  const checkFocus=async()=>{
   await expect(editor).toBeFocused()
   await expect(editor).toHaveCSS('outline-style','none')
   await expect(editor).toHaveCSS('border-width','0px')
   await expect(editor).toHaveCSS('caret-color',caret)
   await expect(card).toHaveCSS('box-shadow',shadow)
  }
  await editor.click()
  await card.screenshot({path:info.outputPath('assistant-focus.png')})
  await checkFocus()
  await page.keyboard.press('Tab')
  await expect(editor).not.toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await checkFocus()

  // Standalone fields still need a visible focus border, like DSH Input.
  await openSettingsPage(page,'mcp',{settleFirstRun:true})
  await page.getByTestId('settings-mcp-page').getByRole('button',{name:/新增 MCP 服务/u}).click()
  const args=page.getByRole('textbox',{name:'参数（每行一个，空行是空参数）',exact:true})
  await args.click()
  await expect(args).toHaveCSS('outline-style','none')
  await expect(args).toHaveCSS('border-color',caret)
  await expect(args).toHaveCSS('border-style','solid')
 }finally{await host?.close();await profile.close()}
})
