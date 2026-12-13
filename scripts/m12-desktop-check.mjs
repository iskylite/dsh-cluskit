/** Opt-in, real macOS acceptance for the packaged shell. Never use a live DSH home. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron, expect } from '@playwright/test'
import { desktopApp,desktopId,desktopName,upstreamRelease,productVersion, verifyDesktopBundleVersion } from './m12-desktop-version.mjs'
import { verifyProductFiles } from './stage-release.mjs'
import { desktopBlockers } from './m12-desktop-package.mjs'

// Direct invocation must not mount/copy a DMG, create an installation tree
// or start a desktop host that can register dsh:// before it is qualified.
const local = process.argv.includes('--local-check')
if (desktopBlockers.length && (!local || process.argv.includes('--install') || process.argv.includes('--approve-isolated-quit'))) throw Error('Not qualified: '+desktopBlockers.join(', '))
const input = realpathSync(process.argv[2] ?? '')
assert.equal(process.platform,'darwin')
assert.equal(process.versions.node,'24.22.3')
const installing=process.argv.includes('--install')
const approving=process.argv.includes('--approve-isolated-quit')
if(approving)assert.ok(!installing&&input.endsWith('.app')&&!process.argv.includes('--boot-only'),
 'An approved active-quit test can only run from an existing App with a new isolated test profile.')
const expectedSeal=process.argv.find(value=>value.startsWith('--expected-seal='))?.slice('--expected-seal='.length)
if(installing || local)assert.match(expectedSeal??'',/^[0-9a-f]{64}$/u,'Real installation requires the exact expected first-party seal')
const log = realpathSync(mkdtempSync(join(tmpdir(),'opeharness-m12-native-')))
function productSeal(appPath){
 return JSON.parse(readFileSync(join(appPath,'Contents','Resources','cluskit','release.json'),'utf8'))
}
let app=input, signatureVerified=false
if(input.endsWith('.dmg')){
 const mount=join(log,'mounted')
 // For the expressly requested install qualification, use a real, non-overwriting
 // per-user App installation. Model and UI state are always isolated below.
 const install=installing?join(homedir(),'Applications'):join(log,'isolated-install')
 mkdirSync(mount,{mode:0o700});mkdirSync(install,{mode:0o700,recursive:true})
 const ownership=lstatSync(install)
 assert.ok(ownership.isDirectory()&&!ownership.isSymbolicLink(), 'App install directory must be a real directory')
 assert.ok((ownership.mode&0o022)===0&&ownership.uid===process.getuid(), 'App install directory must be owned by this user')
 app=join(install,desktopApp)
 assert.equal(lstatSync(app,{throwIfNoEntry:false}),undefined,'Refusing to replace an existing App')
 const attach=spawnSync('/usr/bin/hdiutil',['attach',input,'-readonly','-nobrowse','-mountpoint',mount],{encoding:'utf8',timeout:120_000})
 assert.equal(attach.status,0,attach.stderr)
 const copyStage=mkdtempSync(join(install,'.opeharness-install-'))
 try{
  const prepared=join(copyStage,desktopApp)
  const copy=spawnSync('/usr/bin/ditto',[join(mount,desktopApp),prepared],{encoding:'utf8',timeout:120_000})
  assert.equal(copy.status,0,copy.stderr)
  const verified=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict',prepared],{encoding:'utf8',timeout:120_000})
  assert.equal(verified.status,0,verified.stderr)
  const stagedSeal=productSeal(prepared)
  assert.equal(stagedSeal.version,productVersion)
  verifyDesktopBundleVersion(prepared,productVersion,{local})
  if(expectedSeal)assert.equal(stagedSeal.payloadSha256,expectedSeal,'Mounted artifact is not the final qualified release')
  assert.equal(lstatSync(app,{throwIfNoEntry:false}),undefined,'App destination is no longer empty')
  renameSync(prepared,app)
  // Atomic rename inside the same owner-only directory preserves the verified inode.
  signatureVerified=true
  console.log('Actual read-only DMG install completed:',app)
 } finally{
  rmSync(copyStage,{recursive:true,force:true})
  const detached=spawnSync('/usr/bin/hdiutil',['detach',mount],{encoding:'utf8',timeout:20_000})
  assert.equal(detached.status,0,detached.stderr)
 }
}
assert.equal(app.split('/').at(-1),desktopApp)
const home = join(log,'.dsh-cluskit-next')
mkdirSync(home,{mode:0o700})
// Populate only pinned native Workspace V2 persistence in this test-owned home,
// so stock first-start does not create/reuse the user's Documents workspace.
const workspaces=join(home,'storages'), isolatedWorkspace=join(log,'sandbox-workspace')
const workspaceId=randomUUID(), createdAt=new Date().toISOString()
mkdirSync(workspaces,{mode:0o700});mkdirSync(isolatedWorkspace,{mode:0o700})
writeFileSync(join(workspaces,'workspace.json'),JSON.stringify({unit:{name:'workspace',version:2},
 global:{initialized:true,workspaceIds:[workspaceId],archivedSessionIds:[],pinnedSessionIds:[],defaultWorkspaceId:workspaceId},
 tables:{workspaces:{[workspaceId]:{path:isolatedWorkspace,title:'default-workspace',sessionIds:[],createdAt,updatedAt:createdAt}}}
}),{mode:0o600})
function appValue(key) {
  const call=spawnSync('/usr/libexec/PlistBuddy',['-c','Print :'+key,join(app,'Contents','Info.plist')],{encoding:'utf8'})
  assert.equal(call.status,0,call.stderr);return call.stdout.trim()
}
const bin = join(app,'Contents','MacOS',appValue('CFBundleExecutable'))
assert.equal(appValue('CFBundleIdentifier'),desktopId)
assert.equal(appValue('CFBundleName'),desktopName)
const verifiedVersion=verifyDesktopBundleVersion(app,productVersion,{local})
if(!signatureVerified){
 const signature=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{encoding:'utf8',timeout:120_000})
 assert.equal(signature.status,0,signature.stderr)
}
assert.equal(existsSync(join(app,'Contents','Resources','app-update.yml')),false,'Derivative must not point at the stock updater')
const resources=join(app,'Contents','Resources'), product=join(resources,'cluskit')
verifyProductFiles(product)
if (local) {
 const icon = readFileSync(new URL('../packages/bundle-cluskit/assets/next-icon-macos.png',import.meta.url))
 assert.ok(readFileSync(join(resources,'icon.png')).equals(icon),'Next app icon mismatch')
 const icns=join(resources,appValue('CFBundleIconFile'))
 assert.ok(lstatSync(icns).isFile(),'Missing macOS icon')
 const decoded=join(log,'Next.iconset')
 const unpack=spawnSync('/usr/bin/iconutil',['--convert','iconset','-o',decoded,icns],{encoding:'utf8'})
 assert.equal(unpack.status,0,unpack.stderr)
 assert.ok(existsSync(join(decoded,'icon_512x512@2x.png')))
 console.log('Verified Next macOS icon:',decoded)
}
// Resolve every daemon import using the delivered Node and product packages, never developer dependencies or credentials.
const daemonProbe=spawnSync(join(resources,'runtime/primary-runtime/dependencies/node/bin/node'),
 [join(product,'packages/bundle-cluskit/control-plane.mjs'),'--help'],
 {cwd:home,env:{HOME:home,DSH_HOME:home,LANG:'C',PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:30_000})
assert.equal(daemonProbe.status,0,daemonProbe.error?.message??daemonProbe.stderr)
assert.match(daemonProbe.stdout,/Usage: node control-plane\.mjs --home/u)
console.log('PASS packaged control-plane CLI, documentation, migration 012 and six plugin entrypoints')
const embedded=productSeal(app)
assert.equal(embedded.version,productVersion)
console.log('Verified packaged product version:',JSON.stringify(verifiedVersion))
if(expectedSeal)assert.equal(embedded.payloadSha256,expectedSeal)
assert.equal(embedded.host,'da0d9842537f4ce472691d53ad9467eaa5a0b0a8')
assert.equal(embedded.platform,'darwin')
assert.equal(embedded.node,'24.22.3')
assert.match(embedded.payloadSha256,/^[0-9a-f]{64}$/u)
console.log('Packaged first-party seal:',embedded.payloadSha256)
console.log('Verified independent macOS bundle plus native code signature:', app)
const fixtureLog=join(log,'mcp-calls.log')
const fixtureEnv={DSH_G3_CONTROL:join(log,'fixture.json'),DSH_G3_LOG:fixtureLog,DSH_G3_PROVIDER:join(log,'fixture-receipt.json')}
const fixtureCommand=join(log,'clusconf')
const shellQuote=value=>String.fromCharCode(39)+value.replaceAll(String.fromCharCode(39),String.fromCharCode(39,34,39,34,39))+String.fromCharCode(39)
writeFileSync(fixtureEnv.DSH_G3_CONTROL,'{}',{mode:0o600})
writeFileSync(fixtureCommand,'#!/bin/sh\nexec '+shellQuote(process.execPath)+' '+shellQuote(fileURLToPath(new URL('../tests/fixtures/g3-discovery-stdio.mjs',import.meta.url)))+'\n',{mode:0o700})
const controlledEnvironment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:TMPDIR|LANG|LC_|PATH|SHELL|HOME|USER$|LOGNAME$)/u.test(key)))
function stockSchemeHandler(){
 const read=spawnSync('/usr/bin/osascript',['-l','JavaScript','-e',
  'ObjC.import("AppKit"); var app=$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("dsh://open")); app ? (ObjC.unwrap(app.path)||"") : ""'],{encoding:'utf8',timeout:15_000})
 assert.equal(read.status,0,read.stderr)
 return read.stdout.trim()
}
const priorSchemeHandler=stockSchemeHandler()
const proc=await _electron.launch({executablePath:bin,args:['--lang=zh-CN'],env:{...controlledEnvironment,...fixtureEnv,CLUSKIT_NEXT_TEST_ROOT:log,DSH_HOME:home,DSH_DESKTOP_DIAGNOSTIC_FILE:join(log,'diagnostic.txt')},timeout:120_000})
const nativeChild=proc.process() // ElectronApplication.process() is disposed after real app.quit.
try{
 const meta=await proc.evaluate(({app})=>({name:app.getName(),version:app.getVersion(),userData:app.getPath('userData'),sessionData:app.getPath('sessionData'),agents:process.env.DSH_AGENTS_HOME,versions:{electron:process.versions.electron,node:process.versions.node}}))
 assert.equal(meta.version,upstreamRelease,'Electron must report the pinned upstream release')
 assert.equal(meta.name,desktopName)
 const aboutMenu=await proc.evaluate(({Menu})=>Menu.getApplicationMenu()?.items
  .flatMap(item=>item.submenu?.items??[]).find(item=>item.role==='about')?.label)
 assert.match(aboutMenu??'',/DeepSeek Harness/u,'Preserve upstream About menu')
 console.log('Verified native About menu:',aboutMenu)
 assert.equal(stockSchemeHandler(),priorSchemeHandler,'The stock DSH protocol association was changed')
 assert.equal(meta.userData,join(realpathSync(home),'electron'))
 assert.equal(meta.sessionData,meta.userData)
 assert.equal(meta.agents,join(home,'agents'))
 assert.deepEqual(meta.versions,{electron:'44.11.5',node:'24.22.3'})
 const doc=JSON.parse(readFileSync(join(home,'profiles','desktop','package.json'),'utf8'))
 assert.ok(doc.dsh.profile.bundles.includes('@deepseek-ai/dsh-desktop-host'))
 assert.ok(doc.dsh.profile.bundles.includes('@cluskit/bundle-cluskit'))
 const page=await proc.firstWindow({timeout:120_000})
 const monitor=await page.context().newCDPSession(page)
 monitor.on('Runtime.consoleAPICalled',event=>{
  for(const arg of event.args){
   const msg=String(arg.description??arg.value??'')
   for(const label of ['native_submission_adapter_unavailable','session/workspace-attach-failed','@cluskit/plugin-ops-ui: failed'])
    if(msg.includes(label))console.warn('Renderer diagnostic:',label)
  }
 })
 await monitor.send('Runtime.enable')
 const native=await proc.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>({id:w.id,url:w.webContents.getURL()})))
 console.log('Native application and isolated Desktop profile ready; private backend/window count:',native.length)
 const assistant=/^(?:运维助手|Operations Assistant)$/u
 const sidebarButton=candidate=>candidate.getByRole('button',{name:assistant,exact:true}).filter({
  has:candidate.locator('[data-slot="sidebar.panellist"] [data-plugin="@cluskit/plugin-ops-ui"]'),
 })
 let workspace
 const expire=Date.now()+120_000
 while(Date.now()<expire && !workspace){
  for(const candidate of proc.windows()){
   if(await candidate.locator('#api-key').isVisible().catch(()=>false)) await candidate.locator('#api-key').click()
   if(await candidate.locator('#skip-key').isVisible().catch(()=>false)) await candidate.locator('#skip-key').click()
   const preview=candidate.getByRole('dialog',{name:/^preview notice$|预览说明|预览须知/iu})
   if(await preview.isVisible().catch(()=>false))await preview.getByRole('button',{name:/^Continue$|^继续$/iu}).click()
   const button=sidebarButton(candidate)
   if(await button.isVisible().catch(()=>false)){workspace=candidate;break}
  }
  if(!workspace)await sleep(200)
 }
 assert.ok(workspace,'Native packaged host never exposed the personal operations entry: '+page.url())
 await expect(workspace).toHaveTitle(/(?:^| — )DSH (?:本地构建|Local Build)$/u,{timeout:15_000})
 const assistantButton=sidebarButton(workspace)
 await expect(assistantButton).toHaveCount(1)
 const [opened]=await Promise.all([
  workspace.waitForResponse(response=>new URL(response.url()).pathname==='/api/cluskit.ui/openAssistant'&&
   response.request().method()==='POST',{timeout:30_000}),
  assistantButton.click(),
 ])
 assert.equal(opened.status(),200)
 const openedEnvelope=await opened.json()
 assert.equal(openedEnvelope.result?.ok,true,'The real Desktop assistant open failed: '+(openedEnvelope.result?.error?.code??'no receipt'))
 await expect(workspace.getByTestId('cluskit-policy')).toBeVisible({timeout:40_000})
 const toolsPanel=workspace.getByTestId('cluskit-todo-panel')
 await expect(toolsPanel).toHaveCount(1)
 const emptyList=toolsPanel.getByRole('button',{name:/^任务清单.*0 项/u})
 await expect(emptyList).toBeVisible()
 await expect(emptyList).toHaveAttribute('aria-expanded','false')
 await expect(toolsPanel.getByRole('button')).toHaveCount(1)
 await emptyList.press('Enter')
 await expect(toolsPanel.getByText('暂无运维任务',{exact:true})).toBeVisible()
 await expect(toolsPanel.locator('.cluskit-task-row')).toHaveCount(0)
 await expect(toolsPanel).not.toContainText(/在会话中查看|新建基准任务|审核当前基准执行端|MCP 工具审查/u)
 await expect(toolsPanel.getByRole('button')).toHaveCount(1)
 await emptyList.press('Space')
 await expect(emptyList).toHaveAttribute('aria-expanded','false')
 const nativeInput=workspace.locator('[data-composer-input][contenteditable="true"]')
 await expect(nativeInput).toHaveCount(1)
 await expect(nativeInput).toBeVisible()
 console.log('PASS unique assistant entry, openAssistant HTTP 200 ok, policy, task panel and one native composer',new Date().toISOString())
 const official='[data-plugin="@deepseek-ai/dsh-client-ui-brand-official"]'
 const wordmark=workspace.locator('[data-slot="sidebar.brand.name"][data-plugin="@cluskit/plugin-ops-ui"] [data-next-wordmark]')
 const brand=wordmark.locator('svg')
 const badge=wordmark.locator('img[alt=""][draggable="false"]')
 const mark=workspace.locator('[data-slot="sidebar.brand.mark"]'+official+' svg')
 const lettering=readFileSync(new URL('../third_party/deepseek-harness/packages/client/ui-primitives/src/client/BrandWordmark.tsx',import.meta.url),'utf8')
 const paths=Array.from(lettering.matchAll(/<path d="([^"]+)"/gu),match=>match[1])
 assert.equal(paths.length,17)
 const fish=/FISH_LOGO_PATH = '([^']+)'/u.exec(readFileSync(new URL('../third_party/deepseek-harness/packages/client/ui-primitives/src/client/FishLogo.tsx',import.meta.url),'utf8'))?.[1]
 assert.ok(fish)
 const nativeVersion='0.2.3-alpha.4-'+productSeal(app).host.slice(0,7)
 const verifySidebar=async()=>{
  await expect(workspace.locator('[data-cluskit-wordmark],[data-cluskit-brand-mark],[data-cluskit-version]')).toHaveCount(0)
  await expect(brand).toBeVisible()
  await expect(workspace.locator('[data-slot^="sidebar.brand."] [data-copy-version]')).toHaveCount(0)
  await expect(badge).toBeVisible()
  const asset=await badge.evaluate(async image=>{
   await image.decode()
   const box=image.getBoundingClientRect(),parent=image.parentElement.getBoundingClientRect()
   return {src:image.getAttribute('src'),width:image.naturalWidth,height:image.naturalHeight,
    aligned:box.x===parent.x&&box.y===parent.y&&box.width===188&&box.height===24}
  })
  assert.ok(asset.aligned&&asset.width===188&&asset.height===24,'NEXT badge is not aligned to the native name')
  assert.ok(asset.src?.startsWith('data:image/svg+xml,'))
  // The complete red plate plus all four original glyph paths, not just the image tag.
  const artwork=decodeURIComponent(asset.src.slice('data:image/svg+xml,'.length))
  assert.equal(createHash('sha256').update(artwork).digest('hex'),'14a260e7dfb0ebafe1998baf4f8e01183fadbca013794a5e897431162aaf31f7')
  await expect(brand).toHaveAttribute('viewBox','26 0 156 24')
  await expect(brand.locator('rect[width="52"][height="14"]')).toHaveCount(1)
  assert.deepEqual(await brand.locator('path').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('d'))),paths)
  await expect(mark).toBeVisible()
  await expect(mark).toHaveAttribute('viewBox','0 0 23.16 17.04')
  await expect(mark.locator('path')).toHaveAttribute('d',fish)
 }
 await verifySidebar()
 const toggle=workspace.locator('[data-sidebar-toggle]')
 await toggle.click()
 await expect(brand).toHaveCount(0)
 // On macOS the collapsed sidebar width is zero. The native opener
 // moves to shell.leading; never force a click through the outgoing rail.
 const opener=workspace.locator('[data-shell-leading] [data-sidebar-opener]')
 await expect(opener).toHaveCount(1)
 await expect(opener).toBeVisible()
 await expect.poll(()=>opener.evaluate(el=>{
  const box=el.getBoundingClientRect()
  return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
 })).toBe(true)
 await workspace.screenshot({path:join(log,'M12-collapsed.png')})
 await opener.click()
 await expect(brand).toBeVisible()
 await verifySidebar()
 await expect(nativeInput).toBeVisible()
 await expect(workspace.getByTestId('cluskit-policy')).toBeVisible()
 console.log('PASS native DSH sidebar, FishLogo and collapse/expand; build: '+nativeVersion+' product version:',verifiedVersion.version,new Date().toISOString())
 const main=await proc.browserWindow(workspace)
 await main.evaluate(win=>{win.setContentSize(1280,820);win.center()})
 await expect.poll(()=>wordmark.evaluate(el=>{
  const box=el.getBoundingClientRect()
  return box.x>=0&&box.width>0&&el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
 })).toBe(true)
 const box=await wordmark.boundingBox()
 assert.ok(box && box.width===188 && box.height===24,'Unexpected native wordmark size')
 await workspace.screenshot({path:join(log,'Next-sidebar.png'),clip:{x:0,y:0,width:280,height:145},animations:'disabled'})
 await workspace.screenshot({path:join(log,'M12-Desktop-真实窗口.png'),animations:'disabled'})
 console.log('PASS packaged Desktop title, visible personal assistant and private Workspace 1280×820:',log)
 if(!process.argv.includes('--boot-only')){
  // macOS close is the genuine pinned BrowserWindow.close path, not exit or renderer disposal.
  await main.evaluate(win=>{win.close()})
  await expect.poll(()=>main.evaluate(win=>({visible:win.isVisible(),destroyed:win.isDestroyed()}))).toEqual({visible:false,destroyed:false})
  console.log('PASS actual native close hides the application and keeps the host running')
  await proc.evaluate(({app})=>{app.emit('activate')})
  await expect.poll(()=>main.evaluate(win=>win.isVisible())).toBe(true)
  // Owner Native IPC/HTTP interface, executed inside the true packaged renderer so the DSH owner
  // authentication remains intact. The fixture server only handles a synthetic local stdio catalogue.
  const invoke=async(method,request)=>workspace.evaluate(async({method,request,rpcId})=>{
   const response=await fetch('/api/'+method, {method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({type:'client-request',rpcId,method,payload:{args:{request}}})})
   const envelope=await response.json()
   if(response.status!==200 || envelope.rpcId!==rpcId || !envelope.result.ok)
    throw Error(method+' rejected: '+JSON.stringify(envelope.result.error))
   return envelope.result.value
  },{method,request,rpcId:randomUUID()})
  const askForQuit=async(kind,decision='cancel')=>{
   // Trigger real packaged Electron quit, then use a separate OS AX process:
   // its ownerless Cocoa modal blocks Playwright's main JS inspector.
   await proc.evaluate(({app})=>{setTimeout(()=>app.quit(),100)})
   const witness=fileURLToPath(new URL('./m12-desktop-native-alert.swift',import.meta.url))
   const result=spawnSync('/usr/bin/swift',[witness,String(nativeChild.pid),kind,decision],{encoding:'utf8',timeout:20_000})
   assert.equal(result.status,0,'Native quit alert check: '+result.stderr)
   console.log(result.stdout.trim())
   if(decision==='cancel')await expect.poll(()=>main.evaluate(win=>({visible:win.isVisible(),destroyed:win.isDestroyed()})),{timeout:10_000})
    .toEqual({visible:true,destroyed:false})
  }
  const cfg={transport:'stdio',command:fixtureCommand,args:['mcp'],env:Object.keys(fixtureEnv)}
  const pr=await invoke('cluskit.mcp/preview',{config:cfg})
  const con=await invoke('cluskit.mcp/save',{name:'M12 隔离发现来源',config:pr.config,previewDigest:pr.digest})
  await invoke('cluskit.mcp/syncTools',con)
  const dbFile=join(home,'cluskit','ops.db')
  assert.ok(lstatSync(dbFile).isFile())
  const read=dbAction=>{
   const db=new DatabaseSync(dbFile,{readOnly:true});try{return dbAction(db)}finally{db.close()}
  }
  const met=read(db=>db.prepare('SELECT tool_name,definition_digest FROM mcp_connection_tools WHERE connection_id=?').all(con.connectionId))
  const digest=name=>met.find(t=>t.tool_name===name)?.definition_digest
  // The isolated discovery peer needs the same exact owner reviews as a real source.
  // A successful handshake or a readOnlyHint is not a semantic authorization.
  const sessionId=openedEnvelope.result.value.sessionId
  const {binding}=await invoke('cluskit.ui/assistantActions',{sessionId,limit:1})
  assert.equal(binding.displaySessionId,sessionId)
  const tools=['discover','task_status','task_stream']
  const sourceTools=async()=> (await invoke('cluskit.mcp/list')).find(c=>c.connectionId===con.connectionId).tools
  const beforeReview=await sourceTools()
  for(const toolName of tools){
   const tool=beforeReview.find(t=>t.toolName===toolName)
   assert.equal(tool.semanticEffect,null,'New discovery tool must not be auto-approved')
   assert.equal(tool.digest,digest(toolName))
   await invoke('cluskit.mcp/reviewToolSemantics',{connectionId:con.connectionId,revision:con.revision,toolName,digest:tool.digest,
    sessionId,expectedBindingRevision:binding.revision,requestKey:'m12-review-'+toolName,expectedRevision:0,effect:'read',action:'fixture.inventory.'+toolName})
  }
  const reviewed=await sourceTools()
  for(const name of tools)assert.equal(reviewed.find(t=>t.toolName===name&&t.digest===digest(name))?.semanticEffect,'read')
  assert.equal(existsSync(fixtureLog),false,'Reviewing the catalogue must not invoke discovery')
  const planData={name:'未来发现计划',sourceKind:'inband_ssh',connectionId:con.connectionId,scope:{targets:['fixture-host']},
   cronExpr:'0 0 1 1 *',timezone:'UTC',misfirePolicy:'skip',enabled:true,
   review:{revision:con.revision,discoverDigest:digest('discover'),statusDigest:digest('task_status'),streamDigest:digest('task_stream')}}
  const plan=await invoke('cluskit.ledger/saveDiscoveryPlan',planData)
  if(!approving){
   await askForQuit('scheduled')
   assert.equal(existsSync(fixtureLog),false,'An armed future schedule did not execute discovery')
   console.log('PASS real scheduled-plan native alert and actual UI Cancel, no scans')
  }
  const testDb=new DatabaseSync(dbFile)
  try{
   // Historical/unknown arrange-only row; the authoritative provider deliberately does not exist.
   testDb.exec(`BEGIN IMMEDIATE;
    INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at)
    VALUES('m12-native-wait','benchmark_run',1,'not-registered','original-m12-key','m12','unknown',1,1);
    INSERT INTO ops_waits VALUES('m12-native-draft','m12-native-wait','benchmark','fixture',1,9999999999999,NULL,NULL);
    INSERT INTO physical_holds VALUES('m12-native-hold','fixture-physical','fixture','benchmark','m12-native-wait',1,1,NULL);
    COMMIT`)
  }finally{testDb.close()}
  await sleep(1300) // The product watch projects unsettled durable state to DSH every 500 ms.
  if(approving){
   const snapshot=()=>read(db=>({
    operation:db.prepare("SELECT request_key,provider_id,effect_state,generation FROM ops_operations WHERE operation_id='m12-native-wait'").get(),
    wait:db.prepare("SELECT operation_id,closed_at,close_reason FROM ops_waits WHERE wait_id='m12-native-draft'").get(),
    hold:db.prepare("SELECT holder_ref,released_at,generation FROM physical_holds WHERE hold_id='m12-native-hold'").get(),
    recovery:db.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get(),
    schedule:db.prepare('SELECT enabled,cursor_at_utc,revision FROM discovery_plans WHERE id=?').get(plan.planId),
    originalCount:db.prepare("SELECT count(*) AS total FROM ops_operations WHERE provider_id='not-registered'").get().total,
   }))
   const before=snapshot()
   assert.equal(before.operation?.request_key,'original-m12-key')
   assert.equal(before.operation?.effect_state,'unknown')
   assert.equal(before.wait?.closed_at,null)
   assert.equal(before.hold?.released_at,null)
   assert.equal(before.schedule?.enabled,1)
   assert.equal(before.originalCount,1)
   const quit=proc.waitForEvent('close',{timeout:30_000})
   await askForQuit('combined','quit')
   await quit
   assert.equal(nativeChild.exitCode,0,'The native process did not quit cleanly')
   assert.deepEqual(snapshot(),before)
   assert.equal(existsSync(fixtureLog),false,'Approved exit must not dispatch or repeat any operation')
   assert.equal(stockSchemeHandler(),priorSchemeHandler)
   console.log('PASS actual active+armed Quit exited cleanly; schedule, original key, Wait, hold, recovery unchanged; no peer call:',log)
  } else {
   await askForQuit('combined')
   await invoke('cluskit.ledger/saveDiscoveryPlan',{...planData,planId:plan.planId,revision:plan.revision,enabled:false})
   await askForQuit('active')
   assert.equal(read(db=>db.prepare("SELECT released_at FROM physical_holds WHERE hold_id='m12-native-hold'").get()?.released_at),null)
   assert.equal(read(db=>db.prepare("SELECT request_key FROM ops_operations WHERE operation_id='m12-native-wait'").get()?.request_key),'original-m12-key')
   assert.equal(existsSync(fixtureLog),false,'Exit inspection never calls a peer')
   const settleDb=new DatabaseSync(dbFile)
   try {settleDb.exec("BEGIN IMMEDIATE; UPDATE ops_operations SET effect_state='completed' WHERE operation_id='m12-native-wait'; UPDATE ops_waits SET closed_at=2 WHERE wait_id='m12-native-draft'; COMMIT")}finally{settleDb.close()}
   await sleep(1300)
   console.log('PASS real combined and active-only native alerts; Cancel preserved original key and physical hold')
   // Settled work and disabled schedule; direct standard app.quit now must be silent.
   const idle=proc.waitForEvent('close',{timeout:20_000})
   await proc.evaluate(({app})=>{setTimeout(()=>app.quit(),50)})
   await idle
   assert.equal(stockSchemeHandler(),priorSchemeHandler)
   console.log('PASS actual idle app.quit completed; screenshot and isolated profile:',log)
  }
 } else {
  const closed=proc.waitForEvent('close',{timeout:20_000})
  await proc.evaluate(({app})=>{setTimeout(()=>app.quit(),50)})
  await closed
  console.log('PASS native packaged window and brand; evidence:',log)
 }
}catch(error){
 console.error('Desktop evidence retained at:',log)
 console.error(error)
 process.exitCode=1
}finally{
 if(nativeChild.exitCode===null&&nativeChild.signalCode===null) nativeChild.kill('SIGKILL')
 assert.equal(stockSchemeHandler(),priorSchemeHandler,'DSH protocol owner changed after launch')
}
