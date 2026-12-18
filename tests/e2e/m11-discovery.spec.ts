import {chooseMenuItem} from './native-controls.ts'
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
  const tool=dome.getByTestId('cluskit-disclosure-sensing')
  await tool.getByRole('button').first().click()
  await expect(tool).toContainText('暂未配置定时发现或巡检计划')
  for(const name of ['discover','task_status','task_stream']){
   const digest=catalog.tools.find(t=>t.toolName===name)!.digest
   await invoke(page,'cluskit.mcp/reviewToolSemantics',{...ready,toolName:name,digest,sessionId:owner.assistantSessionId,
    expectedBindingRevision:owner.bindingRevision,requestKey:'m11-review-'+name,expectedRevision:0,effect:'read',action:'fixture.discovery.'+name})
  }
  await page.getByRole('dialog',{name:'Settings',exact:true}).getByRole('button',{name:'Close',exact:true}).click()
  await openSettingsPage(page,'mcp')
  const tool2=dome.getByTestId('cluskit-disclosure-sensing')
  await tool2.getByRole('button').first().click()
  await tool2.getByRole('button',{name:'+ 新建计划',exact:true}).click()
  const dlg=page.getByRole('dialog',{name:'新建定时发现/巡检计划',exact:true})
  await expect(dlg.getByRole('button',{name:'保存计划',exact:true})).toBeDisabled()
  await dlg.getByLabel('计划名称').fill('POD 测试只读发现')
  await dlg.getByRole('button',{name:/^MCP 来源/u}).click()
  await expect(page.getByRole('menuitem',{name:/尚未握手的来源/u})).toBeDisabled()
  await page.getByRole('menuitem',{name:'隔离 Cluskit2 发现来源',exact:true}).click()
  await dlg.getByLabel('Cron（五段）').fill('0 3 * * *')
  await dlg.getByLabel('IANA 时区').fill('UTC')
  await dlg.getByLabel('目标主机名或 IPv4').fill('synthetic-node')
  await expect(dlg.getByRole('checkbox',{name:'保存后立即启用'})).not.toBeChecked()
  await dlg.getByRole('button',{name:'保存计划',exact:true}).click()
  await expect(tool2.getByTestId('cluskit-schedule-table')).toContainText('POD 测试只读发现')
  await expect(tool2.getByTestId('cluskit-schedule-table')).toContainText('已暂停')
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
  await tool2.getByRole('button',{name:'编辑 POD 测试只读发现',exact:true}).click()
  const editDlg=page.getByRole('dialog',{name:'编辑定时发现/巡检计划',exact:true})
  await editDlg.getByLabel('计划名称').fill('我的发现计划草稿')
  const {nextScheduledAt:_next,...fromRecord}=existing!
  await invoke(page,'cluskit.ledger/saveDiscoveryPlan',{...fromRecord,name:'另一窗口的版本'})
  await editDlg.getByRole('button',{name:'保存计划',exact:true}).click()
  await expect(editDlg.getByRole('alert')).toBeVisible()
  await expect(editDlg.getByLabel('计划名称')).toHaveValue('我的发现计划草稿')
  await editDlg.getByRole('button',{name:'取消',exact:true}).click()
  const [latest]=await invoke<Record<string,unknown>[]>(page,'cluskit.ledger/listDiscoveryPlans',{})
  const {nextScheduledAt:_latestNext,...latestRecord}=latest!
  await invoke(page,'cluskit.ledger/saveDiscoveryPlan',{...latestRecord,name:'我的发现计划草稿'})
  await tool2.getByRole('button',{name:'删除 POD 测试只读发现',exact:true}).click().catch(()=>{})
  expect(existsSync(log)).toBe(false)
  expect(existsSync(receipt)).toBe(false)
 }finally{await host?.close();await peer?.close();await p.close()}
})
