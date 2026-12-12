/** Real release outside checkout, on the local machine. Not a replacement for Linux or Electron. */
import {chromium,expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve,isAbsolute,relative} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {spawn,execFileSync} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
const stage=realpathSync(process.argv[2]),outside=relative(realpathSync(fileURLToPath(new URL('../',import.meta.url))),stage)
assert(outside.startsWith('..')||isAbsolute(outside),'must validate an installed release outside checkout')
const receipt=JSON.parse(readFileSync(join(stage,'release.json'),'utf8'))
const temp=mkdtempSync(join(tmpdir(),'dsh-m12-packaged-web-')),home=join(temp,'home')
mkdirSync(home,{mode:0o700});const env={DSH_HOME:home,DSH_AGENTS_HOME:join(home,'agents'),HOME:home,PATH:process.env.PATH,LANG:'en_US.UTF-8',DSH_TELEMETRY_DISABLED:'1'}
const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;await new Promise(done=>server.close(done))
let proc,browser,done
try{
 execFileSync(process.execPath,[join(stage,'scripts/bootstrap-profile.mjs'),'cluskit-web'],{cwd:temp,env,stdio:'pipe'})
 const cli=join(stage,'node_modules/@deepseek-ai/dsh/lib/bin.js')
 proc=spawn(process.execPath,[cli,'--profile','cluskit-web','--host','127.0.0.1','--port',String(port),'--no-open'],{cwd:temp,env,stdio:['ignore','pipe','pipe']})
 done=once(proc,'close');let out='';for(const stream of [proc.stdout,proc.stderr])stream.on('data',chunk=>out=(out+chunk).slice(-65536))
 let link;const deadline=Date.now()+120000;while(Date.now()<deadline&&proc.exitCode===null&&proc.signalCode===null){
  link=out.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1];if(link)break;await sleep(150)
 }
 if(!link)throw Error('release emitted no native ready URL (logs withheld rather than expose credentials)')
 const url=new URL(link),origin='http://127.0.0.1:'+port;assert.equal(url.origin,origin);assert(url.searchParams.get('token'))
 const exchange=await fetch(url,{redirect:'manual'});assert.equal(exchange.status,303)
 const pair=exchange.headers.getSetCookie()[0].split(';')[0],delim=pair.indexOf('=')
 browser=await chromium.launch({...(process.env.CLUSKIT_CHROMIUM_EXECUTABLE?{executablePath:process.env.CLUSKIT_CHROMIUM_EXECUTABLE}:{})})
 const ctx=await browser.newContext({viewport:{width:1280,height:820},locale:'en-US'});await ctx.addCookies([{name:pair.slice(0,delim),value:pair.slice(delim+1),url:origin,httpOnly:true}]);const page=await ctx.newPage()
 await page.goto(origin,{waitUntil:'domcontentloaded'});const notice=page.getByRole('dialog',{name:'Preview Notice'});await expect(notice).toBeVisible({timeout:90000});await notice.getByRole('button',{name:'Continue'}).click()
 const provider=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i});await page.addLocatorHandler(provider,()=>provider.getByRole('button',{name:'Close',exact:true}).click())
 // The global navigation button can be visible before the default workspace is connected.
 // Use the actual ready workspace row to create its session; don't click the shell's blank-state shortcut.
 const workspace=page.locator('[role=treeitem][data-row-key^="workspace:"]').filter({has:page.getByText(/^Default workspace$|^默认工作区$/i)})
 await workspace.hover()
 await workspace.getByRole('button',{name:/^New session in Default workspace$|^在“默认工作区”中新建会话$/i}).click({timeout:45000})
 await expect(page.locator('[data-composer-input][contenteditable="true"]').first()).toBeVisible();await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
 await expect(page).toHaveTitle(/(?:^| — )DeepSeek Harness$/u)
 await expect(page.locator('[data-cluskit-wordmark],[data-cluskit-brand-mark],[data-cluskit-version]')).toHaveCount(0)
 const official='[data-plugin="@deepseek-ai/dsh-client-ui-brand-official"]'
 const brand=page.locator('[data-slot="sidebar.brand.name"]'+official+' svg')
 const mark=page.locator('[data-slot="sidebar.brand.mark"]'+official+' svg')
 const wordmark=readFileSync(new URL('../third_party/deepseek-harness/packages/client/ui-primitives/src/client/BrandWordmark.tsx',import.meta.url),'utf8')
 const paths=Array.from(wordmark.matchAll(/<path d="([^"]+)"/gu),match=>match[1])
 assert.equal(paths.length,17)
 await expect(brand).toBeVisible()
 await expect(brand).toHaveAttribute('viewBox','26 0 156 24')
 assert.deepEqual(await brand.locator('path').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('d'))),paths)
 await expect(mark).toBeVisible()
 await expect(mark).toHaveAttribute('viewBox','0 0 23.16 17.04')
 const fish=/FISH_LOGO_PATH = '([^']+)'/u.exec(readFileSync(new URL('../third_party/deepseek-harness/packages/client/ui-primitives/src/client/FishLogo.tsx',import.meta.url),'utf8'))?.[1]
 assert.ok(fish)
 await expect(mark.locator('path')).toHaveAttribute('d',fish)
 const output=process.env.CLUSKIT_RELEASE_EVIDENCE;if(output){mkdirSync(output,{recursive:true,mode:0o700});await page.screenshot({path:join(output,'Web-发布包-普通会话.png')})}
 await page.getByTestId('cluskit-assistant-entry').click();await expect(page.getByTestId('cluskit-policy')).toBeVisible({timeout:60000})
 const migrations=readdirSync(new URL('../packages/plugin-ops-store/migrations/',import.meta.url)).filter(n=>/^\d{3}_.*\.sql$/u.test(n)).sort().map(n=>Number(n.slice(0,3)))
 assert.ok(migrations.length>=31)
 assert.deepEqual(migrations,Array.from({length:migrations.length},(_,i)=>i+1))
 const db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true});try{
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mcp_session_authority WHERE assistant_session_id IS NOT NULL').get().n,1)
  assert.deepEqual(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(x=>x.version),migrations)
 }finally{db.close()}
 if(output)await page.screenshot({path:join(output,'Web-发布包-个人助手.png')})
 console.log(JSON.stringify({release:receipt.payloadSha256,host:receipt.host,target:receipt.platform+'-'+receipt.arch,stageOutsideCheckout:true,ready:true,authenticated:true,product:'DeepSeek Harness',viewport:'1280x820',ordinaryOpsNodes:0,assistantPolicy:true,storedAssistantIdentity:true,migrations:migrations.length},null,2))
}finally{await browser?.close();if(proc&&proc.exitCode===null&&proc.signalCode===null){proc.kill('SIGTERM');const t=setTimeout(()=>proc.kill('SIGKILL'),10000);try{await done}finally{clearTimeout(t)}}rmSync(temp,{recursive:true,force:true})}
