import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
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
import { latestSchemaVersion } from '../../packages/plugin-ops-store/src/migrations.ts'
import { nativeClient,nativeFlavor } from '../native-input-pin.ts'
import { openCluskitSettings } from './m11-support.ts'
import { isolatedHostEnv } from './native-controls.ts'
const redact=(text:string)=>text.replace(/([?&]token=)[^\s)]+/gu,'$1<redacted>')
test('native web shell: authenticated startup, open a real session, visible composer',async({page,context})=>{
  const dir=await mkdtemp(join(tmpdir(),'cluskit-web-e2e-'))
  const home=join(dir,'home')
  installProfile(home,'cluskit-web')
  const child=spawn(join(root,'node_modules/.bin/dsh'),['--profile','cluskit-web','--host','127.0.0.1','--port','3080','--no-open'],{
    cwd:dir,env:isolatedHostEnv(home,dir),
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
    // The web host strips the source map comment when it serves plugin bundles.
    const compiled=nativeClient.toString('utf8').replace(/\s*\/\/# sourceMappingURL=client\.js\.map\s*$/u,'')
    const loaded:Promise<boolean>[]=[]
    page.on('response',r=>{
      if(/javascript|ecmascript/u.test(r.headers()['content-type']??''))loaded.push(r.body().then(bytes=>bytes.includes(compiled),()=>false))
    })
    await page.goto(ready.origin,{waitUntil:'domcontentloaded',timeout:25_000})
    const configurationRpc=async(method:string,request:object)=>{
      const path='cluskit.configuration/'+method
      const response=await page.request.post(ready!.origin+'/api/'+path,{headers:{origin:ready!.origin},data:{type:'client-request',rpcId:randomUUID(),method:path,payload:{args:{request}}}})
      return (await response.json()).result
    }
    expect(await configurationRpc('options',{})).toMatchObject({ok:true,value:[]})
    const admission={sessionId:'unbound',expectedBindingRevision:1,expectedGeneration:1}
    expect(await configurationRpc('publishAdmissionAudit',{...admission,batchId:'no-batch',objectRef:'no-node',profileId:'no-profile',expectedProfileRevision:1,baselineRef:{id:'dtk',version:1}})).toMatchObject({ok:false})
    expect(await configurationRpc('withdrawAdmissionAudit',{...admission,requestKey:'not-published'})).toMatchObject({ok:false})
    expect(await configurationRpc('changeProfiles',{})).toMatchObject({ok:true,value:[]})
    expect(await configurationRpc('preflightChange',{profileId:'not-configured',sessionId:'unused',draft:{}})).toMatchObject({ok:false})
    expect(await configurationRpc('retainChange',{profileId:'not-configured',sessionId:'unused',requestKey:'test-unbound',expectedEvidenceDigest:'a'.repeat(64),draft:{}})).toMatchObject({ok:false})
    expect(await configurationRpc('publishBaseline',{id:'e2e-dtk',version:1,expected:{'dtk.version':'26.10'}})).toMatchObject({ok:true,value:{id:'e2e-dtk',version:1}})
    expect(await configurationRpc('enqueue',{profileId:'not-configured',targetRefs:['unknown-node'],baselineRef:{id:'e2e-dtk',version:1},requestKey:'e2e-config',expectedGeneration:1})).toMatchObject({ok:false})
    expect(await configurationRpc('status',{requestKey:'e2e-config'})).toMatchObject({ok:true,value:null})
    expect(await configurationRpc('sampleDrain',{sessionId:'unbound',draftKey:'none',objectRef:'node',requestKey:'e2e-no-drain',expectedEvidenceDigest:'a'.repeat(64)})).toMatchObject({ok:false})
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
    expect((await Promise.all(loaded)).some(Boolean),'Browser must have loaded the pinned '+nativeFlavor+' conversation client').toBe(true)
    const entry=page.getByTestId('cluskit-assistant-entry')
    if(nativeFlavor==='legacy-bridge'){
      await expect(entry).toHaveCount(1)
    }else{
      // A missing plugin is NOT a pass. Verify the positive, non-interactive
      // status in native Settings and that closing it preserves an unsent draft.
      await expect(entry).toHaveCount(0)
      const composer=page.locator('[data-composer-input][contenteditable="true"]')
      await expect(composer).toHaveCount(1)
      await composer.fill('仅普通会话草稿，不发送')
      const {modal}=await openCluskitSettings(page)
      const status=modal.getByTestId('cluskit-assistant-unavailable')
      await expect(status).toBeVisible()
      await expect(status).toHaveAttribute('role','status')
      await expect(status).toContainText('运维助手未启用，仅普通会话可用。')
      await expect(status).toContainText('当前宿主未提供助手所需的原生输入接口。')
      await expect(status.locator('button,a,input,select,textarea,[role="button"],[contenteditable]')).toHaveCount(0)
      await expect(modal.getByRole('tablist',{name:'Cluskit 运维设置'})).toHaveCount(0)
      await expect(page.getByTestId('cluskit-settings')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(modal).toBeHidden()
      await expect(composer).toBeEditable()
      await expect(composer).toContainText('仅普通会话草稿，不发送')
      await expect(entry).toHaveCount(0)
    }
    await expect(page.locator('[data-testid=cluskit-todo-panel],[data-testid=cluskit-policy],[data-testid=cluskit-policy-summary],[data-testid=cluskit-activity-tree],[data-testid=cluskit-recovery-banner]')).toHaveCount(0)
    // The profile must launch the real plugin, not merely contain its configuration row.
    const file=join(home,'cluskit','ops.db')
    expect((await stat(file)).isFile()).toBe(true)
    const verification=new DatabaseSync(file,{readOnly:true})
    try{
      const applied=verification.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
      expect(applied).toEqual(Array.from({length:latestSchemaVersion},(_,i)=>({version:i+1})))
    }finally{verification.close()}
    expect(redact(output)).not.toMatch(/name mismatch|skipping incompatible|uncaught exception/i)
  } finally {
    if(child.exitCode===null && child.signalCode===null)child.kill('SIGTERM')
    const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref()
    try{await closed}finally{clearTimeout(timer);await rm(dir,{recursive:true,force:true})}
  }
})
