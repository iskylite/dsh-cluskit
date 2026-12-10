/** Opt-in, real macOS acceptance for the packaged shell. Never use a live DSH home. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron, expect } from '@playwright/test'
import { productVersion, verifyDesktopBundleVersion } from './m12-desktop-version.mjs'
import { verifyProductFiles } from './stage-release.mjs'

const input = realpathSync(process.argv[2] ?? '')
assert.equal(process.platform,'darwin')
assert.equal(process.versions.node,'24.22.3')
const installing=process.argv.includes('--install')
const approving=process.argv.includes('--approve-isolated-quit')
if(approving)assert.ok(!installing&&input.endsWith('.app')&&!process.argv.includes('--boot-only'),
 'An approved active-quit test can only run from an existing App with a new isolated test profile.')
const expectedSeal=process.argv.find(value=>value.startsWith('--expected-seal='))?.slice('--expected-seal='.length)
if(installing)assert.match(expectedSeal??'',/^[0-9a-f]{64}$/u,'Real installation requires the exact expected first-party seal')
const log = mkdtempSync(join(tmpdir(),'opeharness-m12-native-'))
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
 app=join(install,'DeepSeek OPS-HARNESS.app')
 assert.equal(lstatSync(app,{throwIfNoEntry:false}),undefined,'Refusing to replace an existing App')
 const attach=spawnSync('/usr/bin/hdiutil',['attach',input,'-readonly','-nobrowse','-mountpoint',mount],{encoding:'utf8',timeout:120_000})
 assert.equal(attach.status,0,attach.stderr)
 const copyStage=mkdtempSync(join(install,'.opeharness-install-'))
 try{
  const prepared=join(copyStage,'DeepSeek OPS-HARNESS.app')
  const copy=spawnSync('/usr/bin/ditto',[join(mount,'DeepSeek OPS-HARNESS.app'),prepared],{encoding:'utf8',timeout:120_000})
  assert.equal(copy.status,0,copy.stderr)
  const verified=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict',prepared],{encoding:'utf8',timeout:120_000})
  assert.equal(verified.status,0,verified.stderr)
  const stagedSeal=productSeal(prepared)
  assert.equal(stagedSeal.version,productVersion)
  verifyDesktopBundleVersion(prepared,productVersion)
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
assert.equal(app.split('/').at(-1),'DeepSeek OPS-HARNESS.app')
const home = join(log,'dsh-home')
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
assert.equal(appValue('CFBundleIdentifier'),'com.iskylite.dshcluskit')
assert.equal(appValue('CFBundleName'),'DeepSeek OPS-HARNESS')
const verifiedVersion=verifyDesktopBundleVersion(app,productVersion)
if(!signatureVerified){
 const signature=spawnSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{encoding:'utf8',timeout:120_000})
 assert.equal(signature.status,0,signature.stderr)
}
assert.equal(existsSync(join(app,'Contents','Resources','app-update.yml')),false,'Derivative must not point at the stock updater')
const resources=join(app,'Contents','Resources'), product=join(resources,'cluskit')
verifyProductFiles(product)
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
const proc=await _electron.launch({executablePath:bin,args:['--lang=zh-CN'],env:{...controlledEnvironment,...fixtureEnv,DSH_HOME:home,DSH_DESKTOP_DIAGNOSTIC_FILE:join(log,'diagnostic.txt')},timeout:120_000})
const nativeChild=proc.process() // ElectronApplication.process() is disposed after real app.quit.
try{
 const meta=await proc.evaluate(({app})=>({name:app.getName(),version:app.getVersion(),userData:app.getPath('userData'),versions:{electron:process.versions.electron,node:process.versions.node}}))
 assert.equal(meta.version,productVersion,'Electron must report the exact product prerelease version')
 assert.equal(meta.name,'DeepSeek OPS-HARNESS')
 const aboutMenu=await proc.evaluate(({Menu})=>Menu.getApplicationMenu()?.items
  .flatMap(item=>item.submenu?.items??[]).find(item=>item.role==='about')?.label)
 assert.match(aboutMenu??'',/DeepSeek OPS-HARNESS/u,'Native About menu must use the product name')
 console.log('Verified native About menu:',aboutMenu)
 assert.equal(stockSchemeHandler(),priorSchemeHandler,'The stock DSH protocol association was changed')
 assert.equal(meta.userData,join(realpathSync(home),'electron'))
 assert.deepEqual(meta.versions,{electron:'44.11.5',node:'24.22.3'})
 const doc=JSON.parse(readFileSync(join(home,'profiles','desktop','package.json'),'utf8'))
 assert.ok(doc.dsh.profile.bundles.includes('@deepseek-ai/dsh-desktop-host'))
 assert.ok(doc.dsh.profile.bundles.includes('@cluskit/bundle-cluskit'))
 const page=await proc.firstWindow({timeout:120_000})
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
 await expect(workspace).toHaveTitle(/DeepSeek OPS-HARNESS/u,{timeout:15_000})
 // 侧栏品牌是 SVG 词标（原生 BrandWordmark 几何 + OPS-HARNESS 徽章），不是文本节点。
 await expect(workspace.locator('[data-cluskit-wordmark]')).toBeVisible()
 await expect(workspace.locator('[data-cluskit-brand-mark]')).toBeVisible()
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
 await expect(workspace.getByTestId('cluskit-todo-panel')).toHaveCount(0)
 const main=await proc.browserWindow(workspace)
 await main.evaluate(win=>{win.setContentSize(1280,820);win.center()})
 await workspace.screenshot({path:join(log,'M12-Desktop-真实窗口.png')})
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
}
