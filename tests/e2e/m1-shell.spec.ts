import { test, expect } from '@playwright/test'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { root } from '../../scripts/prepare-bundle.ts'
import { installProfile } from '../../scripts/install-profile.ts'
const redact=(text:string)=>text.replace(/([?&]token=)[^\s)]+/gu,'$1<redacted>')
test('native web shell: authenticated startup, open a real session, visible composer',async({page,context})=>{
  const dir=await mkdtemp(join(tmpdir(),'clusclaw-web-e2e-'))
  const home=join(dir,'home')
  installProfile(home,'clusclaw-web')
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/KEY|SECRET|TOKEN|PASSWORD/i.test(name)))
  const child=spawn(join(root,'node_modules/.bin/dsh'),['--profile','clusclaw-web','--host','127.0.0.1','--port','3080','--no-open'],{
    cwd:dir,env:{...env,DSH_HOME:home,DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1',SSH_CONNECTION:'',SSH_TTY:''},
    stdio:['ignore','pipe','pipe'],
  })
  const closed=once(child,'close')
  let output=''
  child.stdout.on('data',(b)=>{output=(output+b.toString()).slice(-131072)})
  child.stderr.on('data',(b)=>{output=(output+b.toString()).slice(-131072)})
  try {
    let ready:URL|undefined
    for(let i=0;i<500 && !ready;i++){
      if(child.exitCode!==null || child.signalCode!==null) break
      const value=output.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1]
      if(value)ready=new URL(value)
      else await delay(150)
    }
    expect(ready,redact(output)).toBeDefined()
    if(!ready)throw new Error('The host did not report readiness')
    expect(ready.origin).toBe('http://127.0.0.1:3080')
    const credential=ready.searchParams.get('token')
    expect(Boolean(credential)).toBe(true)
    // Exchange host token without exposing it in a Playwright URL, log or artifact.
    const exchange=await fetch(ready,{redirect:'manual',signal:AbortSignal.timeout(10_000)})
    expect(exchange.status).toBe(303)
    const cookie=exchange.headers.getSetCookie()[0]?.split(';')[0]
    if(!cookie) throw new Error('Host issued no browser authentication cookie')
    const split=cookie.indexOf('=')
    await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:ready.origin,httpOnly:true}])
    await page.goto(ready.origin,{waitUntil:'domcontentloaded',timeout:25_000})
    const newSession=page.getByRole('button',{name:/^new session$|^新建会话$/i}).first()
    await expect(newSession).toBeVisible({timeout:45_000})
    // The pinned alpha presents a first-run preview notice on a fresh profile.
    const notice=page.getByRole('dialog',{name:'Preview Notice'})
    await expect(notice).toBeVisible({timeout:12_000})
    await notice.getByRole('button',{name:'Continue'}).click()
    await expect(notice).toHaveCount(0)
    // On first boot the host may additionally show account setup ("Get started")
    // or its failure view ("Could not sign in"). Both have an official Close.
    // Cloud account enrollment is separate from the Web session cookie above.
    const providerModal=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i})
    const dismissProvider=()=>providerModal.getByRole('button',{name:'Close',exact:true}).click()
    if(await providerModal.waitFor({state:'visible',timeout:4_000}).then(()=>true,e=>{
      if(e instanceof Error && e.name==='TimeoutError')return false
      throw e
    }))await dismissProvider()
    await page.addLocatorHandler(providerModal,dismissProvider)
    await newSession.click({timeout:12_000})
    await expect(page.locator('[data-composer-input][contenteditable="true"]').first()).toBeVisible({timeout:15_000})
    // M9 adds a permanent navigation entry, never an operations component in a native ordinary conversation.
    await expect(page.getByTestId('cluskit-assistant-entry')).toHaveCount(1)
    await expect(page.locator('[data-testid=cluskit-todo-panel],[data-testid=cluskit-policy],[data-testid=cluskit-policy-summary],[data-testid=cluskit-activity-tree],[data-testid=cluskit-recovery-banner]')).toHaveCount(0)
    // The profile must launch the real plugin, not merely contain its configuration row.
    const file=join(home,'clusclaw','ops.db')
    expect((await stat(file)).isFile()).toBe(true)
    const verification=new DatabaseSync(file,{readOnly:true})
    try{expect(verification.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([{version:1},{version:2},{version:3},{version:4},{version:5},{version:6},{version:7}])}finally{verification.close()}
    expect(redact(output)).not.toMatch(/name mismatch|skipping incompatible|uncaught exception/i)
  } finally {
    if(child.exitCode===null && child.signalCode===null)child.kill('SIGTERM')
    const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref()
    try{await closed}finally{clearTimeout(timer);await rm(dir,{recursive:true,force:true})}
  }
})
