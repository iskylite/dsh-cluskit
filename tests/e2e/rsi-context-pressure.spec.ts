import {expect,test} from '@playwright/test'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {assistantIdentity,nativeComposer,newNativeSession,openWithAuth,privateProfile,startHost} from './m9-support.ts'
import {offlineProvider,routerModel,fixtureCredential,fixtureModelPolicy,prepareOfflineAdapter,workerModel} from './m9-support-provider.ts'
import {awaitNativeWorkspace,policyProposal} from './m11-support.ts'

test('independent assistant inputs bind to distinct audited Router requests without a chat meter; ordinary retains its provider meter',async({page,context})=>{
 const profile=await privateProfile()
 let host:Awaited<ReturnType<typeof startHost>>|undefined,peer:Awaited<ReturnType<typeof prepareOfflineAdapter>>|undefined
 try{
  const turns=[
   {prompt:'你好，今天第一次打招呼。',reply:'你好，收到第一次问候。'},
   {prompt:'再见，今天就到这里。',reply:'再见，祝你顺利。'},
  ]
  const ids:string[]=[]
  peer=await prepareOfflineAdapter(profile.home,{routerProposal:messages=>{
   const turn=turns[ids.length]
   if(!turn)throw Error('Unexpected Router request')
   // Bounded recall may contain earlier facts. Only the current input may be decided.
   const proposal=policyProposal(messages,turn.prompt,turn.reply)
   ids.push(proposal.decisions[0]!.inputId)
   return proposal
  }})
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,true)
  await awaitNativeWorkspace(page)
  const openAssistant=async()=>{
   await page.getByRole('button',{name:'运维助手',exact:true}).click()
   await expect(page.getByTestId('cluskit-policy')).toBeVisible()
  }
  await openAssistant()
  await page.goto('about:blank')
  await host.close();host=undefined
  await fixtureModelPolicy(profile.home)
  host=await startHost(profile,fixtureCredential)
  await openWithAuth(page,context,host,false)
  await openAssistant()
  peer.release()
  const editor=page.locator('.cluskit-composer [data-composer-input][contenteditable="true"]')
  for(const {prompt,reply} of turns){
   await editor.fill(prompt)
   await editor.press('Enter')
   await expect(page.getByText(reply,{exact:true})).toBeVisible()
   await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
   await expect(page.locator('[data-composer-dock] > span[style*="--dsh-context-"]:visible')).toHaveCount(0)
  }
  expect(new Set(ids).size).toBe(turns.length)
  const requests=peer.posts()
  expect(requests).toHaveLength(turns.length)
  const db=new DatabaseSync(join(profile.home,'cluskit','ops.db'),{readOnly:true})
  try{
   const records=db.prepare(`SELECT w.bytes,w.estimated_tokens,w.output_reservation,w.context_window,p.body_bytes,p.payload_sha,
      p.estimated_tokens AS physical_estimate,p.output_tokens,c.reserved_tokens,c.batch_id,i.input_id
    FROM rsi_wire_attempts w JOIN router_model_charges c ON c.wire_attempt_id=w.attempt_id
    JOIN router_epochs e ON e.epoch_id=c.epoch_id JOIN rsi_transport_proofs p ON p.attempt_id=w.attempt_id
    JOIN assistant_route_batches b ON b.batch_id=c.batch_id AND b.attempt_id=c.attempt_id
    JOIN assistant_route_batch_inputs i ON i.batch_id=b.batch_id
    WHERE e.source_session_id=? AND w.provider=? AND w.model=? AND b.state='committed'
    AND c.state='known' AND w.state='complete' AND p.decision='armed' ORDER BY w.created_at,w.rowid`)
    .all(assistantIdentity(profile.home),offlineProvider,routerModel)
   expect(records).toHaveLength(turns.length)
   expect(new Set(records.map(r=>r.batch_id)).size).toBe(turns.length)
   for(const [index,request] of requests.entries()){
    expect(request).toMatchObject({model:routerModel,output:4096,privateSection:true,ordinary:false})
    const row=records[index]!
    expect(row).toMatchObject({input_id:ids[index],body_bytes:request.bytes,payload_sha:request.sha256,
     output_reservation:request.output,output_tokens:request.output,context_window:131072})
    expect(Number(row.bytes)).toBeGreaterThanOrEqual(request.bytes)
    expect(Number(row.bytes)).toBeLessThanOrEqual(64*1024)
    expect(Number(row.physical_estimate)).toBeGreaterThan(0)
    expect(Number(row.estimated_tokens)).toBeGreaterThanOrEqual(Number(row.physical_estimate))
    expect(row.reserved_tokens).toBe(Number(row.estimated_tokens)+request.output)
    expect(Number(row.reserved_tokens)).toBeLessThanOrEqual(Math.floor(Number(row.context_window)*.9))
   }
  }finally{db.close()}

  await newNativeSession(page).click()
  await awaitNativeWorkspace(page)
  await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
  await page.getByRole('button',{name:/^Select model$|^选择模型$/iu}).click()
  await page.getByRole('menuitemradio',{name:workerModel,exact:true}).click()
  await nativeComposer(page).fill('M9 普通会话工具隔离检查')
  await nativeComposer(page).press('Enter')
  await expect(page.getByRole('paragraph').filter({hasText:/^M9 普通会话回执 · 回执完整$/u})).toBeVisible()
  const ordinary=page.locator('[data-composer-dock] > span[style*="--dsh-context-"]').getByRole('button')
  await expect(ordinary).toBeVisible()
  await expect(page.locator('[data-composer-stat="activity"]')).toBeVisible()
  await expect(page.locator('[data-composer-stat="usage"]')).toBeVisible()
  await ordinary.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByText('其中：运行时注入')).toHaveCount(0)
  await expect(page.locator('[data-cluskit-ops-pressure]')).toHaveCount(0)
 }finally{await host?.close();await peer?.close();await profile.close()}
})
