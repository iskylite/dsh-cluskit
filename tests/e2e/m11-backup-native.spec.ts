import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { privateProfile, startHost, openWithAuth, newNativeSession } from './m9-support.ts'
import { attachLiveNavigation,awaitNativeWorkspace,openSettingsPage } from './m11-support.ts'
import { invoke,rpc } from './m10-support.ts'
import { openStore } from '../../packages/plugin-ops-store/src/inspect.ts'
import { BackupQueue } from '../../packages/plugin-ops-ui/src/settings-backup-queue.ts'
import type { BackupSettingsStatus } from '../../packages/plugin-ops-ui/src/settings-backup-contract.ts'

test.use({ viewport:{width:1280,height:820}, locale:'en-US' })
async function openBackupPage(page:Page, context:BrowserContext, host:Awaited<ReturnType<typeof startHost>>, firstBoot:boolean){
  await openWithAuth(page,context,host,firstBoot)
  // This isolated profile has no credential and intentionally remains signed out.
  // Finish the real provider onboarding step before opening Settings: if its
  // dialog arrives after Settings portals, its Close button can be occluded.
  const onboarding=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i})
  await page.removeLocatorHandler(onboarding)
  await expect(onboarding).toBeVisible({timeout:20_000})
  await onboarding.getByRole('button',{name:'Close',exact:true}).click({timeout:5_000})
  await expect(onboarding).toBeHidden()
  await awaitNativeWorkspace(page)
}
async function arrange(panel:Locator,action:'backup'|'restore',directory:string){
  await panel.getByRole('button',{name:action==='backup'?'立即导出备份':'选择备份目录恢复',exact:true}).click()
  await panel.getByLabel('宿主机备份目录（绝对路径）',{exact:true}).fill(directory)
  await panel.getByRole('button',{name:'核对目录与命令',exact:true}).click()
  const handoff=panel.getByTestId('cluskit-offline-backup-command')
  await expect(handoff).toBeVisible()
  const command=handoff.getByRole('button',{name:'手动执行命令',exact:true})
  await expect(command).toHaveAttribute('aria-expanded','false')
  await command.press('Enter')
  await expect(command).toHaveAttribute('aria-expanded','true')
  await expect(handoff.getByRole('textbox')).toHaveValue(new RegExp('dsh cluskit '+action+' '))
  const submit=panel.getByRole('button',{name:action==='backup'?'安排离线备份':'安排离线恢复',exact:true})
  await expect(submit).toBeDisabled()
  await panel.getByRole('checkbox',{name:action==='backup'?/确认向该目录创建新备份/u:/确认此备份来源可信/u}).check()
  await submit.click()
  await expect(panel.getByTestId('cluskit-offline-job')).toContainText('等待实例退出')
}
function authority(home:string){
  const db=new DatabaseSync(join(home,'cluskit','ops.db'),{readOnly:true})
  try{return {
    runtime:db.prepare('SELECT recovery_generation AS generation,recovery_quarantine AS quarantined,last_backup_sha256 AS digest,quarantine_reason AS review FROM runtime_state WHERE singleton=1').get()!,
    held:db.prepare("SELECT released_at AS released FROM physical_holds WHERE hold_id='m11-backup-h'").get(),
    operation:db.prepare("SELECT request_key AS originalKey,effect_state AS state FROM ops_operations WHERE operation_id='m11-backup-op'").get(),
    wait:db.prepare("SELECT closed_at AS closed FROM ops_waits WHERE wait_id='m11-backup-w'").get(),
  }}finally{db.close()}
}

test('owner safely arranges real offline v3 backup and restore, then reviews actual recovery in native Chrome',async({page:initialPage,context},info)=>{
  test.setTimeout(120_000)
  const profile=await privateProfile(),archive=join(profile.dir,'archive-v3')
  let host:Awaited<ReturnType<typeof startHost>>|undefined,page=initialPage
  try{
    const initial=openStore(profile.home,()=>{})
    try{
      initial.db.writeTx(sql=>sql.exec(`INSERT INTO ops_operations(operation_id,kind,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
        VALUES('m11-backup-op','benchmark_run',1,'unreachable-fixture','m11-original-unique','test','remote-manual-evidence','unknown',1,1);
        INSERT INTO physical_holds VALUES('m11-backup-h','independent-test-node','fixture','benchmark','m11-backup-op',1,1,NULL);
        INSERT INTO ops_waits VALUES('m11-backup-w','m11-backup-op','poll','fixture',1,10,NULL,NULL)`))
    }finally{initial.close()}
    await mkdir(join(profile.home,'workspace'),{mode:0o700})
    await writeFile(join(profile.home,'workspace','before.txt'),'M11 real offline archive fixture',{mode:0o600})

    host=await startHost(profile)
    await openBackupPage(page,context,host,true)
    await newNativeSession(page).click()
    await expect(page.locator('[data-cluskit-session-ui]')).toHaveCount(0)
    let settings=await openSettingsPage(page,'recovery'),panel=settings.getByTestId('cluskit-settings-backup')
    await expect(panel).toContainText('此实例尚无备份校验记录。')
    await arrange(panel,'backup',archive)
    await page.waitForTimeout(1400) // Wait past one real independent lock check.
    expect(existsSync(archive)).toBe(false)
    expect(authority(profile.home).runtime).toMatchObject({ generation:1,quarantined:0,digest:null })
    await page.screenshot({path:info.outputPath('M11-离线备份已登记但尚未执行-1280x820.png')})
    await host.close();host=undefined

    const queue=new BackupQueue(profile.home)
    await expect.poll(()=>queue.latestCurrent()?.state,{timeout:20_000}).toBe('completed')
    const first=queue.latestCurrent()!
    const manifest=await readFile(join(archive,'manifest.json'))
    const digest=createHash('sha256').update(manifest).digest('hex')
    expect(first.result?.sha256).toBe(digest)
    expect(JSON.parse(manifest.toString('utf8'))).toMatchObject({version:3,generation:1})
    expect(await readFile(join(archive,'workspace','before.txt'),'utf8')).toBe('M11 real offline archive fixture')
    await writeFile(join(profile.home,'workspace','before.txt'),'modified after backup',{mode:0o600})

    host=await startHost(profile)
    // Each host restart has its own origin and client; do not carry over
    // any Page-scoped locator handlers or reconnect state from its predecessor.
    await page.close();page=await context.newPage()
    await openBackupPage(page,context,host,false)
    settings=await openSettingsPage(page,'recovery');panel=settings.getByTestId('cluskit-settings-backup')
    await expect(panel.getByTestId('cluskit-offline-job')).toContainText('已校验并完成')
    await arrange(panel,'restore',archive)
    expect(authority(profile.home).runtime.generation).toBe(1)
    expect(await readFile(join(profile.home,'workspace','before.txt'),'utf8')).toBe('modified after backup')
    await host.close();host=undefined

    await expect.poll(()=>queue.latestCurrent()?.state,{timeout:20_000}).toBe('completed')
    expect(queue.latestCurrent()?.result).toEqual({generation:2,sha256:digest})
    expect(await readFile(join(profile.home,'workspace','before.txt'),'utf8')).toBe('M11 real offline archive fixture')
    expect(authority(profile.home)).toMatchObject({
      runtime:{generation:2,quarantined:1,digest},held:{released:null},wait:{closed:null},
      operation:{originalKey:'m11-original-unique',state:'unknown'},
    })

    host=await startHost(profile)
    // Each host restart has its own origin and client; do not carry over
    // any Page-scoped locator handlers or reconnect state from its predecessor.
    await page.close();page=await context.newPage()
    await openBackupPage(page,context,host,false)
    settings=await openSettingsPage(page,'recovery');panel=settings.getByTestId('cluskit-settings-backup')
    await expect(panel.getByRole('heading',{name:'恢复后复核中',exact:true})).toBeVisible()
    await panel.getByRole('button',{name:'复核留存未结作业',exact:true}).click()
    await expect(panel.getByRole('region',{name:'留存作业',exact:true})).toContainText('remote-manual-evidence')
    const recorded=await invoke<BackupSettingsStatus>(page,'cluskit.store/status',{})
    expect(recorded.review?.digest).toMatch(/^[a-f0-9]{64}$/u)
    const wrong=await rpc(page,'cluskit.store/releaseQuarantine',{request:{
      expectedGeneration:1,reviewDigest:recorded.review!.digest,reviewedJobs:true,reviewedEnvironment:true,releaseNote:'错误代际不能放行',
    }})
    expect(wrong).toMatchObject({ok:false,error:{message:expect.stringContaining('stale_recovery_generation')}})
    expect(authority(profile.home).runtime.quarantined).toBe(1)
    await panel.getByRole('button',{name:'确认无误并解除隔离',exact:true}).click()
    const release=panel.getByRole('button',{name:'解除恢复隔离',exact:true})
    await expect(release).toBeDisabled()
    await panel.getByRole('checkbox',{name:/已核对宿主环境与目标连接/u}).check()
    await panel.getByRole('checkbox',{name:/已核对留存作业、等待及占用/u}).check()
    await panel.getByLabel('核对说明',{exact:true}).fill('本机环境已核对，未结作业和节点占用保持原状。')
    await page.screenshot({path:info.outputPath('M11-原生恢复隔离人工核对-1280x820.png')})
    await release.click()
    await expect(panel).toContainText('实例未处于恢复隔离')
    expect(authority(profile.home)).toMatchObject({
      runtime:{generation:2,quarantined:0,digest,review:expect.stringContaining('未结作业和节点占用保持原状')},
      held:{released:null},wait:{closed:null},operation:{originalKey:'m11-original-unique',state:'unknown'},
    })
  }catch(error){
    await attachLiveNavigation(info,page,'M11 backup live native navigation before teardown')
    throw error
  }finally{await host?.close();await profile.close()}
})
