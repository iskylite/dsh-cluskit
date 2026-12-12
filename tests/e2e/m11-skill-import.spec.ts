import {expect,test,type Page} from '@playwright/test'
import {chooseMenuItem} from './native-controls.ts'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {crc32} from 'node:zlib'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {openSettingsPage} from './m11-support.ts'

const markdown=(name:string,text='Inspect only.')=>'---\nname: '+name+'\ndescription: Inert fixture\n---\n# Safety procedure\n'+text+'\n'
function zip(text:string){
 const name=Buffer.from('SKILL.md'),data=Buffer.from(text),crc=crc32(data),header=Buffer.alloc(30),entry=Buffer.alloc(46),end=Buffer.alloc(22)
 header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(crc,14)
 header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(name.length,26)
 entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt32LE(crc,16)
 entry.writeUInt32LE(data.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(name.length,28)
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10)
 end.writeUInt32LE(entry.length+name.length,12);end.writeUInt32LE(header.length+name.length+data.length,16)
 return Buffer.concat([header,name,data,entry,name,end])
}
const panel=(p:Page)=>p.getByTestId('cluskit-settings-skills')
async function select(p:Page,kind:string,path:string){
 await panel(p).getByRole('button',{name:/手动导入 Skill/u}).click()
 const modal=p.getByRole('dialog',{name:'手动导入 Skill',exact:true})
 const source=modal.getByRole('button',{name:/^从本机选择文件或目录：/u})
 await chooseMenuItem(p,source,kind)
 await expect(source).toHaveAccessibleName('从本机选择文件或目录：'+kind)
 await modal.locator('input[type=file]').setInputFiles(path)
 await modal.getByRole('button',{name:'批量离线预检',exact:true}).click()
 await expect(modal.getByText('预检通过').first()).toBeVisible()
 return modal
}
function seedActualDrift(home:string){
 const sql=new DatabaseSync(join(home,'cluskit','ops.db'))
 try{
  sql.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
  const text=markdown('drift-witness','Previously reviewed.'),digest=createHash('sha256').update(text).digest('hex')
  sql.prepare(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at)
   VALUES('m11-fixture','node','替换设备','before','maintenance',1,1)`).run()
  sql.prepare(`INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,approved_at)
   VALUES('drift-witness',1,'换件后复审样本','rsi_proposal',?,?,?,'active',1)`).run(digest,text,digest)
  sql.prepare("INSERT INTO skill_bundle_files VALUES('drift-witness',1,'SKILL.md','main',?,?,?)").run(Buffer.byteLength(text),digest,Buffer.from(text))
  sql.prepare("INSERT INTO rsi_skill_entity_links VALUES('drift-witness',1,'m11-fixture')").run()
  sql.prepare("UPDATE ops_assets SET physical_key='replacement',revision=revision+1,updated_at=2 WHERE object_ref='m11-fixture'").run()
  expect(sql.prepare("SELECT review_state FROM skill_bundles WHERE skill_id='drift-witness'").get()?.review_state).toBe('stale')
  sql.exec('COMMIT')
 }finally{sql.close()}
}
test('M11 native Skill settings: four picker shapes, exact previews, only inert drafts and escaped local resources',async({page,context},info)=>{
 const p=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  const escaped='<img src="/local-skill-fixture-escape-check" onerror="void 0"><svg onload="void 0"></svg>'
  const script='#!/bin/sh\n# inert fixture — not executed'
  await mkdir(join(p.dir,'single'));await writeFile(join(p.dir,'single','SKILL.md'),markdown('native-single',escaped))
  await mkdir(join(p.dir,'folder','scripts'),{recursive:true});await writeFile(join(p.dir,'folder','SKILL.md'),markdown('native-folder'))
  await writeFile(join(p.dir,'folder','scripts','observe.sh'),script)
  const packed=zip(markdown('native-zip'))
  await writeFile(join(p.dir,'packed.zip'),packed)
  const encrypted=Buffer.from(packed),central=encrypted.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]))
  encrypted.writeUInt16LE(1,6);encrypted.writeUInt16LE(1,central+8)
  await writeFile(join(p.dir,'encrypted.zip'),encrypted)
  for(const k of ['first','second']){
   await mkdir(join(p.dir,'batch','outer',k),{recursive:true})
   await writeFile(join(p.dir,'batch','outer',k,'SKILL.md'),markdown('native-'+k))
  }
  host=await startHost(p)
  seedActualDrift(p.home)
  await openWithAuth(page,context,host,true)
  const settings=await openSettingsPage(page,'skills',{settleFirstRun:true})
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).getByText('拓扑变更 · 待复审',{exact:true})).toBeVisible()
  expect(page.viewportSize()).toEqual({width:1280,height:820})
  const openImport=panel(page).getByRole('button',{name:/手动导入 Skill/u})
  await openImport.click()
  const bad=page.getByRole('dialog',{name:'手动导入 Skill',exact:true})
  await chooseMenuItem(page,bad.getByRole('button',{name:/^从本机选择文件或目录：/u}),'ZIP 压缩包')
  await bad.locator('input[type=file]').setInputFiles(join(p.dir,'encrypted.zip'))
  await bad.getByRole('button',{name:'批量离线预检',exact:true}).click()
  await expect(bad.getByRole('status')).toContainText('压缩包安全校验未通过')
  await expect(bad.getByRole('button',{name:'确认导入 0 个草稿',exact:true})).toBeDisabled()
  const retryPreview=bad.getByRole('button',{name:'批量离线预检',exact:true})
  await retryPreview.focus()
  await page.keyboard.press('Tab')
  await expect(bad.getByRole('button',{name:'关闭',exact:true})).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(retryPreview).toBeFocused()
  await retryPreview.evaluate(el=>el.blur())
  expect(await page.evaluate(()=>document.activeElement===document.body)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(bad).toHaveCount(0)
  await expect(settings).toBeVisible()
  await expect(openImport).toBeFocused()
  let attempted=0
  await page.route('**/local-skill-fixture-escape-check',route=>{attempted++;return route.abort()})
  for(const [label,path,name] of [
   ['SKILL.md 单文件',join(p.dir,'single','SKILL.md'),'现场检查范围'],['单目录',join(p.dir,'folder'),'native-folder'],
   ['ZIP 压缩包',join(p.dir,'packed.zip'),'native-zip'],['两层目录批量',join(p.dir,'batch'),'native-first'],
  ] as const){
   const m=await select(page,label,path)
   if(label==='两层目录批量'){
    await expect(m.getByText('预检通过')).toHaveCount(2)
    await m.getByRole('checkbox',{name:'native-second',exact:false}).uncheck()
    const geometry=await m.boundingBox()
    expect(geometry?.width).toBe(824);expect(geometry?.height).toBeLessThanOrEqual(752)
    await page.screenshot({path:info.outputPath('M11-Skill-多包惰性预检-1280x820.png')})
   }
   const confirm=m.getByRole('button',{name:'确认导入 1 个草稿',exact:true})
   if(label==='SKILL.md 单文件'){
    await m.getByLabel('作用域',{exact:true}).fill('现场检查范围')
    await expect(confirm).toBeDisabled()
    await m.getByRole('button',{name:'批量离线预检',exact:true}).click()
   }
   await expect(confirm).toBeEnabled();await confirm.click()
   await expect(m).toHaveCount(0);await expect(panel(page).getByText(name,{exact:true})).toBeVisible()
  }
  await expect(panel(page).getByText('未启用草稿',{exact:true})).toHaveCount(4)
  await expect(panel(page).getByText('native-second',{exact:true})).toHaveCount(0)
  const view=(name:string)=>panel(page).getByRole('listitem').filter({hasText:name}).getByRole('button',{name:'只读查看',exact:true})
  await view('现场检查范围').click()
  const viewer=page.getByRole('dialog',{name:'Skill 内容与附带资源只读查看器',exact:true}),parsed=viewer.getByTestId('cluskit-skill-inert-preview')
  await expect(parsed).toContainText(escaped)
  await expect(parsed.locator('img,svg,script,iframe,a[href]')).toHaveCount(0);expect(attempted).toBe(0)
  const tabs=viewer.getByRole('tablist',{name:'源码与渲染视图'})
  const preview=tabs.getByRole('tab',{name:'渲染预览',exact:true})
  const source=tabs.getByRole('tab',{name:'SKILL.md 原文源码',exact:true})
  await expect(preview).toHaveAttribute('aria-selected','true')
  await expect(tabs.getByRole('tab',{name:/版本差异/u})).toBeDisabled()
  await preview.press('ArrowLeft')
  await expect(source).toBeFocused()
  await expect(source).toHaveAttribute('aria-selected','true')
  await expect(viewer.getByRole('tabpanel',{name:'SKILL.md 原文源码'})).toBeVisible()
  await expect(viewer.getByTestId('cluskit-skill-source')).toContainText('name: native-single')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(settings).toBeVisible()
  await expect(view('现场检查范围')).toBeFocused()
  await view('native-folder').click()
  await viewer.getByRole('button',{name:'查看源码',exact:true}).click()
  await expect(viewer.getByTestId('cluskit-skill-source')).toHaveText(script)
  const d=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try {
   expect(d.prepare('SELECT count(*) n FROM skill_bundles WHERE review_state=\'draft\'').get()?.n).toBe(4)
   expect(d.prepare('SELECT scope_label FROM skill_bundles WHERE scope_label=?').get('现场检查范围')?.scope_label).toBe('现场检查范围')
   expect(d.prepare('SELECT count(*) n FROM rsi_session_skills').get()?.n).toBe(0)
  }finally{d.close()}
 }catch(e){if(host)await info.attach('host-log',{body:host.logs()});throw e}
 finally{await host?.close();await p.close()}
})
