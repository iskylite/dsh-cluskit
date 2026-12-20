import {expect,test} from '@playwright/test'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'
import {openAssistant} from './m10-support.ts'
import {awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'

test('P2 native MCP multiline preserves IME and blank lines; only the explicit fixture sync exposes schema',async({page,context},info)=>{
 const p=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(p.home)
  const options=join(p.dir,'options.json'),wire=join(p.dir,'stdio.log')
  await writeFile(options,'{}')
  host=await startHost(p,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await openAssistant(page)
  const settings=await openSettingsPage(page,'mcp',{settleFirstRun:true})
  const panel=page.getByTestId('settings-mcp-page')
  const add=panel.getByRole('button',{name:/新增 MCP 服务/u})
  const dialog=page.getByRole('dialog',{name:'新增 / 编辑 MCP 服务',exact:true})
  const args=dialog.getByRole('textbox',{name:'参数（每行一个，空行是空参数）',exact:true})
  const confirm=dialog.getByRole('button',{name:'保存并同步',exact:true})
  const calls:string[]=[]
  page.on('request',r=>{
   const key=new URL(r.url()).pathname.split('/api/cluskit.mcp/')[1]
   if(key&&key!=='list')calls.push(key)
  })
  await add.click()
  await expect(args).toHaveClass(/\bcluskit-multiline\b/u)
  await args.focus()
  const input=await context.newCDPSession(page)
  try{
   await input.send('Input.imeSetComposition',{text:'shou',selectionStart:4,selectionEnd:4})
   await expect(args).toHaveValue('shou')
   await input.send('Input.insertText',{text:'首行'})
  }finally{await input.detach()}
  await args.press('Enter')
  await args.press('Enter')
  await page.keyboard.insertText('尾行')
  await expect(args).toHaveValue('首行\n\n尾行')
  await args.press('Tab')
  await expect(dialog.getByLabel('环境变量白名单（只填名称）',{exact:true})).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(args).toBeFocused()
  await expect(args).toHaveValue('首行\n\n尾行')
  await expect(confirm).toBeEnabled()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('P2-MCP-multiline.png')})
  await args.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(settings).toBeVisible()
  await expect(add).toBeFocused()
  expect(calls).toEqual([])
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT count(*) n FROM mcp_connections').get()?.n).toBe(0)
   await add.click()
   await expect(args).toHaveValue('')
   await dialog.getByLabel('服务名称（工具命名空间前缀）',{exact:true}).fill('参数只读样例')
   await dialog.getByLabel('本地可执行文件绝对路径',{exact:true}).fill(process.execPath)
   await args.fill(fileURLToPath(new URL('../fixtures/m4-gateway-stdio.mjs',import.meta.url)))
   for(const line of [options,wire]){await args.press('Enter');await page.keyboard.insertText(line)}
   await dialog.getByRole('checkbox',{name:'保存后自动握手、同步工具并启用给运维助手',exact:true}).uncheck()
   await dialog.getByRole('button',{name:'离线预检（不连接）',exact:true}).click()
   await expect(confirm).toBeEnabled()
   await confirm.click()
   const row=panel.locator('article').filter({has:page.getByRole('heading',{name:'参数只读样例',exact:true})})
   await expect(row).toContainText('待握手')
   await row.getByRole('button',{name:'测试连接',exact:true}).click()
   await expect(row).toContainText('已握手 · 无可见工具')
   await row.getByRole('button',{name:'同步并 AI 识别域',exact:true}).click()
   await row.getByRole('button',{name:/^扩展 · read 工具/u}).click()
   const sample=row.getByRole('row').filter({has:page.getByRole('rowheader').filter({hasText:'read_sample'})})
   await sample.getByRole('button',{name:'参数',exact:true}).click()
   const review=page.getByRole('dialog',{name:'工具详情 · read_sample',exact:true})
   const schema=review.getByRole('tree',{name:'工具参数定义',exact:true})
   const props=schema.getByRole('treeitem').filter({hasText:'properties'})
   await props.getByRole('button',{name:'展开节点',exact:true}).press('ArrowRight')
   const query=props.getByRole('group').getByRole('treeitem').filter({hasText:'query'})
   await query.getByRole('button',{name:'展开节点',exact:true}).press('ArrowRight')
   await expect(query.getByRole('group')).toContainText('string')
   await page.screenshot({path:info.outputPath('P2-MCP-schema.png')})
   await page.keyboard.press('Escape')
   await expect(review).toHaveCount(0)
   await expect(sample).toContainText('只读')
   expect(calls).toEqual(['preview','save','handshake','syncTools'])
   const events=(await readFile(wire,'utf8')).trim().split('\n')
   expect(events).toContain('list')
   expect(events.filter(x=>x.startsWith('call:'))).toEqual([])
   expect(db.prepare('SELECT count(*) n FROM mcp_connection_tools WHERE expose_to_normal_session=1').get()?.n).toBe(0)
   expect(peer.posts()).toEqual([])
  }finally{db.close()}
 }finally{await host?.close();await peer?.close();await p.close()}
})

test('P2 native Skill viewer keeps links inert, copies archive bytes and compares only a genuine previous version',async({page,context},info)=>{
 const p=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  const requests:string[]=[],copies:string[]=[]
  await context.route('https://p2-skill.invalid/**',r=>{requests.push(r.request().url());return r.abort()})
  // Replace only the host clipboard boundary, including the legacy fallback.
  await page.exposeFunction('recordP2Copy',(s:string)=>{copies.push(s)})
  await page.addInitScript(()=>{
   const record=(window as Window & {recordP2Copy?:(s:string)=>Promise<void>}).recordP2Copy
   Object.defineProperty(navigator,'clipboard',{value:{writeText:(s:string)=>record!(s)}})
   Object.defineProperty(document,'execCommand',{value:()=>false})
  })
  host=await startHost(p)
  await openWithAuth(page,context,host,true)
  await openSettingsPage(page,'skills',{settleFirstRun:true})
  const panel=page.getByTestId('cluskit-settings-skills')
  const hero='---\nname: native-preview\ndescription: Inert preview fixture\n---\n# 说明\n'
  const prev=hero+'第一版'
  const link='[文档](https://p2-skill.invalid/document)'
  const image='![插图](https://p2-skill.invalid/image.png)'
  const tag='<img src="https://p2-skill.invalid/inline.png">'
  const current=hero+'第二版\n'+link+'\n'+image+'\n'+tag+'\n\n'
  for(const body of [prev,current]){
   await panel.getByRole('button',{name:/手动导入 Skill/u}).click()
   const modal=page.getByRole('dialog',{name:'手动导入 Skill',exact:true})
   await modal.locator('input[type=file]').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',buffer:Buffer.from(body)})
   await modal.getByRole('button',{name:'批量离线预检',exact:true}).click()
   await modal.getByRole('button',{name:'确认导入 1 个草稿',exact:true}).click()
   await expect(modal).toHaveCount(0)
   await expect(panel.getByText('未启用草稿',{exact:true})).toHaveCount(body===prev?1:2)
  }
  const open=(version:number)=>panel.getByRole('row').filter({hasText:'native-preview'}).filter({hasText:'v'+version}).getByRole('button',{name:'只读查看',exact:true})
  const viewer=page.getByRole('dialog',{name:'Skill 内容与附带资源只读查看器',exact:true})
  const diff=viewer.getByRole('tab',{name:/版本差异/u})
  await open(1).click()
  await expect(diff).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(open(1)).toBeFocused()
  await open(2).click()
  const preview=viewer.getByTestId('cluskit-skill-inert-preview')
  for(const literal of [link,image,tag])await expect(preview).toContainText(literal)
  await expect(preview.locator('a[href],img,iframe,svg,script,object,embed')).toHaveCount(0)
  await viewer.getByRole('tab',{name:'SKILL.md 原文源码',exact:true}).click()
  const source=viewer.getByRole('tabpanel',{name:'SKILL.md 原文源码',exact:true})
  await expect(source.getByTestId('cluskit-skill-source')).toContainText('第二版')
  await source.getByRole('button',{name:'复制原文',exact:true}).click()
  await expect.poll(()=>copies).toEqual([current])
  await expect(diff).toHaveAccessibleName('版本差异（对比 v1）')
  await diff.click()
  const comparison=viewer.getByRole('tabpanel',{name:/版本差异/u})
  await expect(comparison).toContainText('当前版增加了末尾换行。')
  const block=comparison.locator('[data-diff]')
  await expect(block).toContainText('第一版')
  await expect(block).toContainText('第二版')
  await page.screenshot({path:info.outputPath('P2-Skill-diff.png')})
  await comparison.getByRole('button',{name:'对照两版原文',exact:true}).press('Enter')
  const originals=comparison.getByRole('button',{name:'复制原文',exact:true})
  await expect(originals).toHaveCount(2)
  await originals.first().click()
  await expect.poll(()=>copies).toEqual([current,prev])
  await expect(viewer.locator('a[href],img,iframe,script,object,embed')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(open(2)).toBeFocused()
  expect(requests).toEqual([])
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT version,review_state FROM skill_bundles ORDER BY version').all()).toEqual([{version:1,review_state:'draft'},{version:2,review_state:'draft'}])
   expect(db.prepare('SELECT count(*) n FROM rsi_session_skills').get()?.n).toBe(0)
  }finally{db.close()}
 }finally{await host?.close();await p.close()}
})
