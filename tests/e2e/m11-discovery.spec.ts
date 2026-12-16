import {expect,test} from '@playwright/test'
import {existsSync} from 'node:fs'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter} from './m9-support-provider.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {openSettingsPage} from './m11-support.ts'

test('M11 发现计划通过已审三工具登记，缺范围与来源均拒绝且从未发起扫描',async({page,context},info)=>{
 const p=await privateProfile()
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined,host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  peer=await prepareOfflineAdapter(p.home)
  const ctl=join(p.dir,'options.json'),log=join(p.dir,'no-discovery.log'),receipt=join(p.dir,'no-discovery-receipt.json'),command=join(p.dir,'clusconf')
  const fixture=fileURLToPath(new URL('../fixtures/g3-discovery-stdio.mjs',import.meta.url))
  await writeFile(ctl,'{}',{mode:0o600})
  await writeFile(command,'#!/bin/sh\nexec '+JSON.stringify(process.execPath)+' '+JSON.stringify(fixture)+'\n',{mode:0o700})
  const env={DSH_G3_CONTROL:ctl,DSH_G3_LOG:log,DSH_G3_PROVIDER:receipt}
  host=await startHost(p,{...fixtureCredential,...env})
  await openWithAuth(page,context,host,true)
  await openAssistant(page)
  const dome=await openSettingsPage(page,'mcp',{settleFirstRun:true})
  await page.removeLocatorHandler(page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i}))
  const cfg={transport:'stdio',command,args:['mcp'],env:Object.keys(env)}
  const pr=await invoke<{digest:string;config:object}>(page,'cluskit.mcp/preview',{config:cfg})
  const ready=await invoke<{connectionId:string;revision:number}>(page,'cluskit.mcp/save',{name:'隔离 Cluskit2 发现来源',config:pr.config,previewDigest:pr.digest})
  const catalog=await invoke<{tools:Array<{toolName:string;digest:string}>}>(page,'cluskit.mcp/syncTools',ready)
  const owner=await invoke<{assistantSessionId:string;bindingRevision:number}>(page,'cluskit.ui/state',{})
  const off=await invoke<{connectionId:string;revision:number}>(page,'cluskit.mcp/save',{name:'尚未握手的来源',config:pr.config,previewDigest:pr.digest})
  expect(ready.connectionId).not.toBe(off.connectionId)
  const tool=dome.getByTestId('cluskit-discovery-settings')
  const disclosure=tool.getByRole('button',{name:'发现计划',exact:true})
  await expect(disclosure).toHaveAttribute('aria-expanded','false')
  await disclosure.press('Enter')
  await expect(disclosure).toHaveAttribute('aria-expanded','true')
  await expect(tool).toContainText('没有可用的 Cluskit2 发现来源')
  for(const name of ['discover','task_status','task_stream']){
   const digest=catalog.tools.find(t=>t.toolName===name)!.digest
   await invoke(page,'cluskit.mcp/reviewToolSemantics',{...ready,toolName:name,digest,sessionId:owner.assistantSessionId,
    expectedBindingRevision:owner.bindingRevision,requestKey:'m11-review-'+name,expectedRevision:0,effect:'read',action:'fixture.discovery.'+name})
  }
  await tool.getByRole('button',{name:'刷新发现来源'}).click()
  await expect(tool).not.toContainText('没有可用的 Cluskit2 发现来源')
  await tool.getByRole('button',{name:'新增发现计划'}).click()
  await expect(tool.getByRole('button',{name:'复核发现计划'})).toBeDisabled()
  await tool.getByLabel('计划名称').fill('POD 测试只读发现')
  const source=tool.getByRole('button',{name:/^发现来源/u})
  await source.click()
  await expect(page.getByRole('menuitem',{name:/尚未握手的来源/u})).toBeDisabled()
  await page.getByRole('menuitem',{name:'隔离 Cluskit2 发现来源',exact:true}).click()
  await tool.getByLabel('Cron（五段）').fill('0 3 * * *')
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  await expect(tool.getByRole('alert')).toContainText('明确的服务器名')
  const iso=tool.getByLabel('目标主机名或 IPv4')
  await iso.fill('synthetic-node')
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  const r=tool.getByRole('region',{name:'复核范围与发现来源'})
  for(const label of ['读取资产信息','核对原发现作业','读取查证事件']){
   await expect(r.getByRole('term').filter({hasText:label})).toHaveCount(1)
  }
  await expect(r.getByRole('definition').filter({hasText:'已核对只读能力'})).toHaveCount(3)
  await expect(r).not.toContainText(/\b(?:discover|task_status|task_stream|readOnlyHint)\b/u)
  await expect(r).toContainText('synthetic-node')
  await expect(r.getByRole('button',{name:'确认保存发现计划'})).toBeDisabled()
  await r.getByRole('checkbox').check()
  await r.getByRole('button',{name:'确认保存发现计划'}).click()
  await expect(tool.getByRole('status')).toContainText('计划已保存为停用')
  await expect(tool.getByRole('listitem').filter({hasText:'POD 测试只读发现'})).toContainText('已停用')
  const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true})
  try{
   expect(db.prepare('SELECT name,enabled,timezone,connection_id AS connection FROM discovery_plans').all())
    .toEqual([{name:'POD 测试只读发现',enabled:0,timezone:'UTC',connection:ready.connectionId}])
   expect(db.prepare('SELECT count(*) AS n FROM discovery_scan_leases').get()).toEqual({n:0})
   expect(db.prepare('SELECT count(*) AS n FROM mcp_connection_tools WHERE expose_to_normal_session=1').get()).toEqual({n:0})
  }finally{db.close()}
  expect(existsSync(log)).toBe(false)
  expect(existsSync(receipt)).toBe(false)
  expect(peer.posts()).toHaveLength(0)
  await page.screenshot({path:info.outputPath('M11-发现计划默认停用.png')})

  const [existing]=await invoke<Record<string,unknown>[]>(page,'cluskit.ledger/listDiscoveryPlans',{})
  await tool.getByRole('button',{name:'编辑发现计划'}).click()
  await tool.getByLabel('计划名称').fill('我的发现计划草稿')
  const {nextScheduledAt:_next,...fromRecord}=existing!
  await invoke(page,'cluskit.ledger/saveDiscoveryPlan',{...fromRecord,name:'另一窗口的版本'})
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  await r.getByRole('checkbox').check()
  await r.getByRole('button',{name:'确认保存发现计划'}).click()
  await expect(tool.getByRole('region',{name:'发现计划配置冲突'})).toContainText('另一窗口的版本')
  await expect(tool.getByLabel('计划名称')).toHaveValue('我的发现计划草稿')
  await tool.getByRole('button',{name:'保留草稿并重新复核'}).click()
  await tool.getByRole('button',{name:'复核发现计划'}).click()
  await expect(r.getByRole('button',{name:'确认保存发现计划'})).toBeDisabled()
  await r.getByRole('checkbox').check()
  await r.getByRole('button',{name:'确认保存发现计划'}).click()
  await expect(tool.getByRole('listitem').filter({hasText:'我的发现计划草稿'})).toContainText('版本 3')
  expect(existsSync(log)).toBe(false)
  expect(existsSync(receipt)).toBe(false)
 }finally{await host?.close();await peer?.close();await p.close()}
})
