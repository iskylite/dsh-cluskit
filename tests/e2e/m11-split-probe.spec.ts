import {expect,test} from '@playwright/test'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chooseMenuItem} from './native-controls.ts'
import {awaitNativeWorkspace,openSettingsPage} from './m11-support.ts'
import {openAssistant} from './m10-support.ts'
import {openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {fixtureCredential,prepareOfflineAdapter,workerModel} from './m9-support-provider.ts'

// No companion is running. These are local client probes, not proof of a daemon turn.
for(const {title,verified,drop} of [
 {title:'未核验时不发送且允许保存',verified:false,drop:false},
 {title:'可用时需确认且按配置去重',verified:true,drop:false},
 {title:'确认回执丢失不重发且保留草稿',verified:true,drop:true},
])test('G7 split: 客户端试答路径'+title,async({page,context})=>{
 const statuses:number[]=[]
 const profile=await privateProfile()
 let peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{
  peer=await prepareOfflineAdapter(profile.home)
  await writeFile(join(profile.home,'cluskit-control-plane.json'),JSON.stringify({version:1,cognition:{profile:'ops-cognition'}}),{flag:'wx',mode:0o600})
  if(!verified){
   // Stock inventory enabled: the private non-standalone profile cannot attest the final body.
   const patch=join(profile.home,'profiles','cluskit-web','cordis.patch.yml')
   const rows=JSON.parse(await readFile(patch,'utf8'))
   await writeFile(patch,JSON.stringify([...rows,{id:'plugin-package-inventory-deepseek',config:{enabled:true}}]))
  }
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  await openAssistant(page)
  await openSettingsPage(page,'policy',{settleFirstRun:true})
  const policy=page.getByTestId('cluskit-policy-settings')
  await expect(policy.getByText(/试答由当前客户端发送，不经过独立后台/u)).toBeVisible()
  await chooseMenuItem(page,policy.getByRole('button',{name:/^默认调度模式：/u}),'单模型')
  for(const name of [/^执行模型(?:：|$)/u,/^评测模型(?:：|$)/u]){
   await chooseMenuItem(page,policy.getByRole('button',{name}),/^fixture-worker · /u)
  }
  const probe=policy.getByRole('button',{name:'试答连通性'})
  expect(peer.posts()).toHaveLength(0)
  if(verified){
   if(drop)await page.route('**/api/cluskit.ui/probePolicySettings',async route=>{
    const response=await route.fetch({maxRetries:0})
    statuses.push(response.status())
    await route.abort('failed')
   })
   await probe.click()
   await expect(policy.getByRole('group',{name:'确认试答'})).toContainText('当前客户端最多发送 1 次试答')
   expect(peer.posts()).toHaveLength(0)
   await policy.getByRole('button',{name:'确认发送试答'}).click()
   if(drop){
    await expect(policy.getByRole('alert')).toContainText('未能确认试答结果，可能已产生费用。请勿重复提交。当前草稿已保留。')
    await expect(policy.getByRole('list',{name:'连通性结果'})).toHaveCount(0)
    await expect(policy.getByRole('button',{name:/^执行模型：fixture-worker/u})).toBeVisible()
   }else await expect(policy.getByRole('list',{name:'连通性结果'})).toContainText('执行模型、评测模型：收到实际回复')
   expect(peer.posts()).toHaveLength(1)
   expect(peer.posts()[0]).toMatchObject({model:workerModel,output:256,tools:[],privateSection:false})
  }else{
   await expect(policy.getByText(/当前客户端没有可试答的已选模型/u)).toBeVisible()
   await expect(policy.getByText(/不发送试答或评测用的 Skill 正文/u)).toBeVisible()
   await expect(probe).toBeDisabled()
   await expect(policy.getByRole('group',{name:'确认试答'})).toHaveCount(0)
  }
  await policy.getByRole('button',{name:/保存策略/}).click()
  await expect(policy.getByText('策略已保存。')).toBeVisible()
  await expect(policy.getByText(/待下一回合生效/u)).toBeVisible()
  expect(peer.posts()).toHaveLength(verified?1:0)
  if(drop)expect(statuses).toEqual([200])
 }finally{
  await host?.close()
  await peer?.close()
  await profile.close()
 }
})
