import {expect,test,type Page} from '@playwright/test'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {assistantIdentity,fixtureHistory,nativeComposer,openWithAuth,privateProfile} from './m9-support.ts'
import {openSettingsPage} from './m11-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,authoritativeOps,g7Credential,g7Prompts,prepareG7Peer,startG7Host,reply,type G7Phase} from './m12-g7-support.ts'

const businessSelector='[data-cluskit-session-ui],.cluskit-card-frame,[data-action^="cluskit."],[data-testid="cluskit-settings"]'
const managed=(tools:string[])=>tools.filter(t=>/^mcp__|^cluskit\./u.test(t))
async function ordinary(p:Page){
 const workspace=p.locator('[role=treeitem][data-row-key^="workspace:"]').filter({has:p.getByText(/^Default workspace$|^默认工作区$/i)})
 await workspace.hover()
 await workspace.getByRole('button',{name:/^New session in Default workspace$|^在“默认工作区”中新建会话$/i}).click()
 await expect(nativeComposer(p)).toHaveCount(1)
 await expect(nativeComposer(p)).toBeVisible()
 await expect(p.locator(businessSelector)).toHaveCount(0)
}
async function turn(p:Page,id:G7Phase){
 const c=nativeComposer(p)
 await c.fill(g7Prompts[id])
 await c.press('Enter')
 await expect(p.getByText(reply(id),{exact:true}).first()).toBeVisible({timeout:20000})
 await expect(p.locator(businessSelector)).toHaveCount(0)
}

test('G7 native 1280×820 ordinary scope is opt-in, exactly one read-only wire, revoke immediately, forged dispatch/lifecycle stay rejected',async({page,context},info)=>{
 // Includes TS/bundle preparation before the native app is started.
 test.setTimeout(210_000)
 const p=await privateProfile()
 let phase='arrange checked fixtures'
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined,peer:Awaited<ReturnType<typeof prepareG7Peer>>|undefined
 try{
  const control=join(p.dir,'g7-mcp.json'),wire=join(p.dir,'g7-stdio-events.txt')
  await writeFile(control,'{}',{mode:0o600})
  peer=await prepareG7Peer(p.home)
  const env={...g7Credential,CLUSKIT_G2_TEST_CREDENTIAL:'g7-private-fixture-token'}
  const assistant=await arrangeG7Assistant(p.home)
  await fixtureHistory(p.home,assistant) // protected work items that ordinary conversations must not mutate
  phase='native private profile login'
  host=await startG7Host(p,env)
  await openWithAuth(page,context,host,true)
  expect(page.viewportSize()).toEqual({width:1280,height:820})
  await openAssistant(page)
  expect(assistantIdentity(p.home)).toBe(assistant)
  phase='register real test-only MCP'
  const config={transport:'stdio',command:process.execPath,args:[
   fileURLToPath(new URL('../fixtures/m4-gateway-stdio.mjs',import.meta.url)),control,wire],env:['CLUSKIT_G2_TEST_CREDENTIAL']}
  const prepared=await invoke<{digest:string;config:object}>(page,'cluskit.mcp/preview',{config})
  const connected=await invoke<{connectionId:string;revision:number}>(page,'cluskit.mcp/save',{name:'G7 受控只读试验台',previewDigest:prepared.digest,config:prepared.config})
  const catalog=await invoke<{tools:{toolName:string;digest:string}[]}>(page,'cluskit.mcp/syncTools',connected)
  const readTool=catalog.tools.find(tool=>tool.toolName==='read_sample')
  expect(readTool).toBeDefined()
  const owner=await invoke<{binding:{revision:number}}>(page,'cluskit.ui/assistantActions',{sessionId:assistant,limit:1})
  await invoke(page,'cluskit.mcp/reviewToolSemantics',{...connected,toolName:'read_sample',digest:readTool!.digest,sessionId:assistant,
   expectedBindingRevision:owner.binding.revision,requestKey:'g7-review-read-sample',expectedRevision:0,effect:'read',action:'g7.sample.read'})
  await invoke(page,'cluskit.ledger/manualRegister',{requestKey:'g7-owned-asset',asset:{kind:'node',displayName:'G7 隔离测试资产'},reason:'用来证明普通会话不得推进资产状态'})
  const before=authoritativeOps(p.home)
  expect(before.tasks).toHaveLength(2)
  expect(before.assets).toHaveLength(1)
  phase='ordinary default wire'
  await ordinary(page)
  await turn(page,'baseline')
  const baseline=peer.posts().filter(p=>p.phase==='baseline')
  expect(baseline.some(p=>p.agentTurn)).toBe(true)
  expect(baseline.flatMap(p=>managed(p.tools))).toEqual([])

  const permission=async(allow:boolean)=>{
   const modal=await openSettingsPage(page,'mcp')
   await page.removeLocatorHandler(page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i}))
   const container=modal.getByRole('article').filter({hasText:'G7 受控只读试验台'})
   const connOrdinary=container.getByRole('checkbox',{name:'G7 受控只读试验台 允许接入普通会话',exact:true})
   await container.getByRole('button',{name:/^扩展 · read 工具/u}).click()
   const normal=container.getByRole('checkbox',{name:'read_sample 开放给普通会话',exact:true})
   if(allow){
    await connOrdinary.check()
    await normal.check()
   }else{
    await normal.uncheck()
    await connOrdinary.uncheck()
   }
   await container.getByRole('button',{name:'保存策略',exact:true}).click()
   await expect(modal.getByTestId('settings-mcp-page').getByRole('status')).toContainText('已保存')
   const focusable=modal.getByRole('button',{name:'Cluskit 运维',exact:true})
   await focusable.focus()
   await page.keyboard.press('Tab')
   expect(await page.evaluate(()=>!!document.activeElement?.closest('[data-shortcut-modal=settings]'))).toBe(true)
   await page.keyboard.press('Escape')
   await expect(modal).toHaveCount(0)
   await expect(page.locator(businessSelector)).toHaveCount(0)
  }
  phase='explicitly grant ordinary MCP scope'
  await permission(true)
  phase='genuine one read from the normal AgentLoop'
  await turn(page,'granted')
  const granted=peer.posts().filter(p=>p.phase==='granted')
  expect(granted.some(p=>p.toolErrors.length===1&&p.toolErrors[0]===false&&p.redacted)).toBe(true)
  for(const p of granted.filter(p=>p.agentTurn))expect(managed(p.tools)).toEqual([expect.stringMatching(/^mcp__.+read_sample$/u)])
  const seen=(await readFile(wire,'utf8')).split('\n').filter(s=>s.startsWith('call:'))
  expect(seen).toEqual(['call:read_sample'])

  phase='revoke and reject forged commands'
  await permission(false)
  await turn(page,'revoked')
  await turn(page,'denied')
  const observed=peer.posts()
  expect(observed.some(p=>p.phase==='revoked'&&p.agentTurn)).toBe(true)
  expect(observed.filter(p=>p.phase==='revoked').flatMap(p=>managed(p.tools))).toEqual([])
  expect(observed.filter(p=>p.phase==='denied').some(p=>p.attempts.includes('bench_run')&&p.attempts.includes('apply_lifecycle')&&p.toolErrors.length===2&&p.toolErrors.every(Boolean))).toBe(true)
  for(const p of observed.filter(p=>p.phase==='denied'))expect(managed(p.tools)).toEqual([])
  expect(observed.every(p=>!p.containsOps)).toBe(true)
  expect((await readFile(wire,'utf8')).split('\n').filter(s=>s.startsWith('call:'))).toEqual(seen)
  expect(authoritativeOps(p.home)).toEqual(before)
  expect(assistantIdentity(p.home)).toBe(assistant)
  const evidence=info.outputPath('G7-普通会话收回只读授权且拒绝运维.png')
  await page.screenshot({path:evidence})
  await info.attach('G7-普通会话收回只读授权且拒绝运维',{path:evidence,contentType:'image/png'})
 }catch(e){throw new Error('G7 native ordinary scope at '+phase+': '+(host?.logs().slice(-4500)??String(e)),{cause:e})}
 finally{await host?.close();await peer?.close();await p.close()}
})
