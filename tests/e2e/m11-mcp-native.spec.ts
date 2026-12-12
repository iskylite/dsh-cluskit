import {expect,test,type Page} from '@playwright/test'
import {chooseMenuItem} from './native-controls.ts'
import {access,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {openAssistant} from './m10-support.ts'
import {openSettingsPage} from './m11-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'

const add=(p:Page)=>p.getByRole('button',{name:/新增 MCP 服务/u})
const manager=(p:Page)=>p.getByTestId('settings-mcp-page')
const dialog=(p:Page,title='新增受控 MCP 服务')=>p.getByRole('dialog',{name:title,exact:true})
const sha=(value:number)=>'SHA256:'+Buffer.alloc(32,value).toString('base64').replace(/=+$/u,'')
const exists=(p:string)=>access(p).then(()=>true,()=>false)
const preflight=(p:Page)=>p.getByRole('button',{name:'离线预检（不连接）',exact:true})
const confirm=(p:Page)=>p.getByRole('button',{name:'确认登记（待握手）',exact:true})
const nameField=(p:Page)=>p.getByLabel('服务名称（工具命名空间前缀）',{exact:true})
const row=(p:Page,n:string)=>manager(p).locator('article').filter({has:p.getByRole('heading',{name:n,exact:true})})
type Host=Awaited<ReturnType<typeof startHost>>
// SettingsRoot intentionally closes overlays during initial onboarding
// registration, even when the registered component renders no dialog.
async function workspaceReady(page:Page){
 await expect(page.getByRole('treeitem',{name:'New Session',exact:true,selected:true})).toBeVisible()
 await expect(page.getByRole('button',{name:/^Access mode, current:/u})).toBeVisible()
}

test('M11 native MCP protocol modal independently validates target/jump, blocks URL credentials, and does not record preflights',async({page,context},info)=>{
 page.setDefaultTimeout(12000)
 const p=await privateProfile()
 let host:Host|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(p.home)
  host=await startHost(p,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await workspaceReady(page)
  await openSettingsPage(page,'mcp')
  // The shared M9 helper auto-clicks the independent native provider onboarding
  // modal during model tests. Once Settings is open it must not try to interact
  // with that inert backdrop underneath this native modal's top layer.
  await page.removeLocatorHandler(page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i}))
  await expect(manager(page)).toBeVisible()
  await add(page).click()
  await expect(dialog(page)).toBeVisible()
  await page.keyboard.press('Tab')
  expect(await dialog(page).evaluate(d=>d.contains(document.activeElement))).toBe(true)
  expect(page.viewportSize()).toEqual({width:1280,height:820})
  await expect(confirm(page)).toBeDisabled()
  await nameField(page).fill('独立指纹预检')
  const transport=dialog(page).getByRole('button',{name:/^连接传输协议：/u})
  await expect(transport).toHaveAccessibleName('连接传输协议：本地 Stdio')
  await transport.press('ArrowDown')
  await expect(page.getByRole('menuitem',{name:'本地 Stdio',exact:true})).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitem',{name:'远程 Stdio (SSH)',exact:true})).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(transport).toBeFocused()
  await expect(transport).toHaveAccessibleName('连接传输协议：远程 Stdio (SSH)')
  await page.getByLabel('目标主机',{exact:true}).fill('target.invalid')
  await page.getByLabel('目标主机用户名',{exact:true}).fill('test-owner')
  await page.getByLabel('远端可执行文件绝对路径',{exact:true}).fill('/opt/test/clusmcp')
  await page.getByLabel('目标主机 SHA256 指纹',{exact:true}).fill('SHA256:bad-target')
  await preflight(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('目标主机的 SHA256 指纹无效')
  await expect(confirm(page)).toBeDisabled()
  await page.getByLabel('目标主机 SHA256 指纹',{exact:true}).fill(sha(41))
  await page.getByRole('checkbox',{name:'启用 SSH 跳板机（可选）',exact:true}).check()
  await page.getByLabel('跳板机',{exact:true}).fill('jump.invalid')
  await page.getByLabel('跳板机用户名',{exact:true}).fill('isolated-jump')
  await page.getByLabel('跳板机 SHA256 指纹',{exact:true}).fill('SHA256:bad-jump')
  await preflight(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('跳板机的 SHA256 指纹无效')
  await expect(confirm(page)).toBeDisabled()
  await page.getByLabel('跳板机 SHA256 指纹',{exact:true}).fill(sha(43))
  await preflight(page).click()
  await expect(dialog(page).getByRole('status')).toContainText('离线预检通过')
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({path:info.outputPath('M11-MCP-双独立指纹预检-1280x820.png')})
  // Skipping the host-key check stays available, but only behind an explicit
  // per-endpoint risk acknowledgement; preflight refuses the unchecked draft.
  await page.getByRole('button',{name:/^目标主机密钥核验/u}).click()
  await page.getByRole('menuitem',{name:'跳过主机密钥校验（不安全）',exact:true}).click()
  await preflight(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('必须勾选风险确认')
  await expect(confirm(page)).toBeDisabled()
  await page.getByRole('checkbox',{name:'目标主机跳过主机密钥校验（我已知悉中间人风险）',exact:true}).check()
  await preflight(page).click()
  await expect(dialog(page).getByRole('status')).toContainText('离线预检通过')
  await expect(confirm(page)).toBeEnabled()
  // The jump host has its own independent acknowledgement and failure.
  await page.getByRole('button',{name:/^跳板机密钥核验/u}).click()
  await page.getByRole('menuitem',{name:'跳过主机密钥校验（不安全）',exact:true}).click()
  await preflight(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('跳板机：跳过主机密钥校验前必须勾选风险确认')
  await expect(confirm(page)).toBeDisabled()
  await page.getByRole('checkbox',{name:'跳板机跳过主机密钥校验（我已知悉中间人风险）',exact:true}).check()
  await preflight(page).click()
  await expect(dialog(page).getByRole('status')).toContainText('离线预检通过')
  await expect(confirm(page)).toBeEnabled()
  await page.screenshot({path:info.outputPath('M11-MCP-双端跳过主机密钥校验-1280x820.png')})
  // Choosing the already-selected transport must not invalidate preflight.
  await chooseMenuItem(page,transport,'远程 Stdio (SSH)')
  await expect(confirm(page)).toBeEnabled()
  await chooseMenuItem(page,transport,'HTTP / SSE')
  await expect(transport).toHaveAccessibleName('连接传输协议：HTTP / SSE')
  const handshake=dialog(page).getByRole('button',{name:/^HTTP 握手方式/u})
  await expect(handshake).toHaveAttribute('aria-haspopup','menu')
  await handshake.click()
  await page.getByRole('menuitem',{name:/^HTTP SSE/u}).click()
  await expect(confirm(page)).toBeDisabled()
  await page.getByLabel('服务端 URL',{exact:true}).fill('https://public.invalid/sse?token=do-not-reflect-test')
  await preflight(page).click()
  await expect(dialog(page).getByRole('alert')).toContainText('URL 不得含凭据')
  await expect(dialog(page).getByRole('alert')).not.toContainText('do-not-reflect-test')
  await page.getByLabel('服务端 URL',{exact:true}).fill('https://public.invalid/sse')
  await preflight(page).click()
  await expect(dialog(page).getByRole('status')).toContainText('离线预检通过')
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(manager(page)).toBeVisible() // native underlying Settings stays open
  expect(peer.posts()).toHaveLength(0)
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{expect(db.prepare('SELECT count(*) AS n FROM mcp_connections').get()).toEqual({n:0})}finally{db.close()}
 }finally{await host?.close();await peer?.close();await p.close()}
})

test('M11 native MCP no-spawn registration, two-tab revision conflict and scoped authorized readonly tools',async({page,context},info)=>{
 page.setDefaultTimeout(12000)
 const p=await privateProfile()
 let host:Host|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  peer=await prepareOfflineAdapter(p.home)
  // Exercise two owner tabs without the unrelated, automatically opened
  // cloud sign-in step racing Settings in the second tab. This is the
  // pinned host's dedicated option and applies only to this private fixture.
  const patch=join(p.home,'profiles','cluskit-web','cordis.patch.yml')
  const overlay=JSON.parse(await readFile(patch,'utf8')) as object[]
  await writeFile(patch,JSON.stringify([...overlay,{id:'ui-settings-models',config:{credentialOnboarding:false}}]))
  const mutable=join(p.dir,'mcp-fixture-options.json'),wire=join(p.dir,'mcp-fixture-wire.txt')
  await writeFile(mutable,'{}',{mode:0o600})
  const secret='isolated-diagnostic-token-for-m11',env='CLUSKIT_G2_TEST_CREDENTIAL'
  host=await startHost(p,{...fixtureCredential,[env]:secret})
  await openWithAuth(page,context,host,true)
  await workspaceReady(page)
  await openAssistant(page)
  await openSettingsPage(page,'mcp',{settleFirstRun:true})
  // The shared M9 helper auto-clicks the independent native provider onboarding
  // modal during model tests. Once Settings is open it must not try to interact
  // with that inert backdrop underneath this native modal's top layer.
  await page.removeLocatorHandler(page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i}))
  await add(page).click()
  await nameField(page).fill('本地测试目录')
  await page.getByLabel('本地可执行文件绝对路径',{exact:true}).fill(process.execPath)
  await page.getByLabel(/参数（每行一个/u).fill([fileURLToPath(new URL('../fixtures/m4-gateway-stdio.mjs',import.meta.url)),mutable,wire].join('\n'))
  await page.getByLabel('环境变量白名单（只填名称）',{exact:true}).fill(env)
  await preflight(page).click()
  await expect(dialog(page).getByRole('status')).toContainText('离线预检通过')
  expect(await exists(wire)).toBe(false)
  await confirm(page).click()
  await expect(row(page,'本地测试目录')).toContainText('待握手')
  expect(await exists(wire)).toBe(false)

  const other=await context.newPage()
  other.setDefaultTimeout(12000)
  try{
   await other.goto(host.origin)
   await expect(newNativeSession(other)).toBeVisible()
   // The second renderer resumes the active owner's assistant, not a blank ordinary session.
   await expect(other.getByTestId('cluskit-policy')).toBeVisible()
   await expect(other.getByRole('button',{name:/^Access mode, current:/u})).toBeVisible()
   const notice=other.getByRole('dialog',{name:/^preview notice$/i})
   await other.addLocatorHandler(notice,()=>notice.getByRole('button',{name:'Continue',exact:true}).click(),{times:1})
   const provider=other.getByRole('dialog',{name:/^(Get started|Could not sign in)$/iu})
   await other.addLocatorHandler(provider,()=>provider.getByRole('button',{name:'Close',exact:true}).click())
   await openSettingsPage(other,'mcp')
   await other.removeLocatorHandler(provider)
   await row(other,'本地测试目录').getByRole('button',{name:'编辑配置'}).click()
   await nameField(other).fill('窗口二草稿保留')
   await preflight(other).click()
   await expect(confirm(other)).toBeEnabled()

   await row(page,'本地测试目录').getByRole('button',{name:'编辑配置'}).click()
   await nameField(page).fill('窗口一已保存')
   await preflight(page).click()
   await confirm(page).click()
   await expect(row(page,'窗口一已保存')).toBeVisible()
   expect(await exists(wire)).toBe(false)

   await confirm(other).click()
   await expect(dialog(other,'编辑受控 MCP 服务').getByRole('region',{name:'连接配置冲突'})).toContainText('窗口一已保存')
   await expect(nameField(other)).toHaveValue('窗口二草稿保留')
   await expect(confirm(other)).toBeDisabled()
   await other.screenshot({path:info.outputPath('M11-MCP-冲突保留草稿-1280x820.png')})
   await other.getByRole('button',{name:'保留草稿，按最新修订重新预检'}).click()
   await preflight(other).click()
   await confirm(other).click()
   await expect(row(other,'窗口二草稿保留')).toContainText('待握手')
   expect(await exists(wire)).toBe(false)
   const c=row(other,'窗口二草稿保留')
   await c.getByRole('button',{name:'测试连接',exact:true}).click()
   await expect(c.getByText('已握手 · 无可见工具',{exact:true})).toBeVisible()
   const handshakeWire=(await readFile(wire,'utf8')).trim().split('\n')
   expect(handshakeWire).toContain('initialize')
   expect(handshakeWire).not.toContain('list')
   await expect(c.getByRole('table')).toHaveCount(0)
   await c.getByRole('button',{name:'同步能力',exact:true}).click()
   await expect(c.getByText('已握手 · 无漂移',{exact:true})).toBeVisible()
   expect(await exists(wire)).toBe(true)
   const ordinary=c.getByRole('checkbox',{name:'read_sample 开放给普通会话',exact:true})
   const personal=c.getByRole('checkbox',{name:'read_sample 开放给个人助手',exact:true})
   for(const name of ['read_sample','mutating_sample','bench_run']){
    const unreviewed=c.getByRole('row').filter({has:other.getByRole('rowheader').filter({hasText:name})})
    await expect(unreviewed.getByRole('cell',{name:'待语义审核',exact:true})).toBeVisible()
    await expect(unreviewed.getByRole('checkbox')).toHaveCount(0)
    await expect(unreviewed.getByRole('button',{name:/试调/u})).toHaveCount(0)
   }
   const sample=c.getByRole('row',{name:/read_sample/u})
   await sample.getByRole('button',{name:'审核语义'}).click()
   const review=dialog(other,'审核工具语义')
   await review.getByRole('button',{name:/^实际影响/u}).click()
   await other.getByRole('menuitem',{name:'整个工具只读取证',exact:true}).click()
   await review.getByRole('button',{name:'确认审核并发布能力'}).click()
   await expect(sample.getByRole('cell',{name:'已审核只读',exact:true})).toBeVisible()
   await expect(ordinary).not.toBeChecked()
   await expect(ordinary).toBeDisabled()
   await expect(personal).not.toBeChecked()
   await personal.check()
   await c.getByRole('button',{name:'保存策略',exact:true}).click()
   await expect(manager(other).getByRole('status')).toContainText('已保存 1 项授权')
   await expect(ordinary).not.toBeChecked()
   const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
   try{
    expect(db.prepare('SELECT tool_name,authorized,expose_to_normal_session FROM mcp_connection_tools WHERE authorized=1').all())
     .toEqual([{tool_name:'read_sample',authorized:1,expose_to_normal_session:0}])
   }finally{db.close()}
   await other.screenshot({path:info.outputPath('M11-MCP-真实目录与范围-1280x820.png')})
   await c.getByRole('row',{name:/read_sample/u}).getByRole('button',{name:/试调/u}).click()
   const debug=dialog(other,'只读试调 · read_sample')
   await expect(debug).toBeVisible()
   await debug.getByRole('textbox',{name:'试调参数（JSON 对象）',exact:true}).fill(JSON.stringify({query:'safe-fixture-query'}))
   await debug.getByRole('button',{name:'运行只读试调',exact:true}).click()
   const output=debug.getByRole('status',{name:'已脱敏试调结果',exact:true})
   await expect(output).toContainText('safe-fixture-query')
   await expect(output).toContainText('[REDACTED:'+env+']')
   await expect(output).not.toContainText(secret)
   expect((await readFile(wire,'utf8')).split('\n').filter(s=>s.startsWith('call:'))).toEqual(['call:read_sample'])
   expect(peer.posts()).toHaveLength(0)
  }catch(error){
   const snapshot=info.outputPath('second-tab-error-snapshot.txt')
   await writeFile(snapshot,await other.locator('body').ariaSnapshot(),{mode:0o600})
   await info.attach('second-tab-error-snapshot',{path:snapshot,contentType:'text/plain'})
   throw error
  }finally{await other.close()}
 }finally{await host?.close();await peer?.close();await p.close()}
})
