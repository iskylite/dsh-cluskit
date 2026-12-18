import {expect,type Page,type TestInfo} from '@playwright/test'
export {openWithAuth as authenticate} from './m9-support.ts'

// Reply only to the frozen, single-input policy check actually received over HTTP.
export function policyProposal(messages:unknown,expected:string,reply:string){
 if(!Array.isArray(messages))throw Error('Missing Router messages')
 for(const message of [...messages].reverse()){
  if(message?.role!=='user')continue
  const blocks=typeof message.content==='string'?[message.content]:message.content.map((part:{text?:string})=>part.text??'')
  for(const text of [...blocks].reverse()){
   let batch
   try{batch=JSON.parse(text)}catch{continue}
   if(!Array.isArray(batch?.inputs))continue
   const [input]=batch.inputs
   if(batch.inputs.length!==1||input?.content!==expected||!input.inputId)throw Error('Unexpected policy Router batch')
   return {decisions:[{inputId:input.inputId,intents:[{kind:'ignore',quote:input.content,reply}]}]}
  }
 }
 throw Error('Missing policy Router batch')
}

// The sidebar buttons are present on the static shell, before its initial
// sessions projection and Composer permissions have been delivered by DSH.
export async function awaitNativeWorkspace(page:Page){
 await expect(page.getByRole('treeitem',{name:/^(?:New Session|新建会话)$/iu,exact:true,selected:true})).toBeVisible()
 await expect(page.getByRole('button',{name:/^(?:Access mode, current:|访问模式)/iu})).toBeVisible()
}
export async function attachLiveNavigation(info:TestInfo,page:Page,where:string){
 if(page.isClosed())return
 // No response bodies, URLs, cookies, titles, prompts or form values.
 const state=await page.evaluate(()=>({
  reconnecting:!!document.querySelector('button[aria-label="Reconnecting, reconnect now"]'),
  accountMenuExpanded:document.querySelector('button[aria-label="Account menu"]')?.getAttribute('aria-expanded'),
  settings:!!document.querySelector('[data-shortcut-modal="settings"]'),
  assistantOpening:!!document.querySelector('.cluskit-opening'),
  composer:!!document.querySelector('[data-composer-input][contenteditable="true"]'),
  policy:!!document.querySelector('[data-testid="cluskit-policy"]'),
 })).catch(()=>null)
 if(state)await info.attach(where,{body:JSON.stringify(state),contentType:'application/json'})
}
const tabName={mcp:'MCP 与能力开放',templates:'基线与组合模板',policy:'模型与并发策略',recovery:'备份与恢复',skills:'Skill 管理'} as const
/** Open the installed DSH Settings shell through its native sidebar control,
 * then discover the Cluskit contribution by the same accessible navigation
 * used by an operator. No synthetic settings route or DOM class dependency. */
export async function openCluskitSettings(page:Page,{settleFirstRun=false}={}){
 const onboarding=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i})
 const preview=page.getByRole('dialog',{name:/^preview notice$/i})
 if(settleFirstRun){
  await page.removeLocatorHandler(onboarding)
  await page.removeLocatorHandler(preview)
 }
 const dismiss=async()=>{
  if(await preview.isVisible()){
   await preview.getByRole('button',{name:'Continue',exact:true}).click()
   await expect(preview).toBeHidden()
   return true
  }
  if(await onboarding.isVisible()){
   await onboarding.getByRole('button',{name:'Close',exact:true}).click()
   await expect(onboarding).toBeHidden()
   return true
  }
  return false
 }
 if(settleFirstRun)await dismiss()
 const modal=page.getByRole('dialog',{name:/^(?:Settings|设置)$/iu})
 if(!await modal.isVisible()){
  const direct=page.getByRole('button',{name:/^(?:Settings|设置)$/iu,exact:true})
  const account=page.getByRole('button',{name:/^(?:Account menu|账号菜单)$/iu,exact:true})
  await expect(direct.or(account).first()).toBeVisible({timeout:20000})
  if(await direct.first().isVisible())await direct.first().click()
  else{
   const launcher=account.first()
   const item=page.getByRole('menuitem',{name:/^(?:Settings|设置)$/iu,exact:true})
   if(!settleFirstRun){await launcher.click();await item.click()}
   else{
    // An onboarding dialog appearing after the launcher click can close the
    // portalled menu on dismissal. Reopen only in that observed native case.
    let entered=false
    for(let attempt=0;attempt<3;attempt++){
     if(await dismiss())continue
     try{
      if(await launcher.getAttribute('aria-expanded')!=='true')await launcher.click({timeout:5000})
      await expect(item.or(preview).or(onboarding).filter({visible:true}).first()).toBeVisible()
      if(await dismiss())continue
      await item.click({timeout:5000})
      await expect(modal.or(preview).or(onboarding).filter({visible:true}).first()).toBeVisible()
      if(await dismiss()&&!await modal.isVisible())continue
      entered=true;break
     }catch(error){
      // The overlay can appear between the visibility check and the click.
      // Never reissue a click on any other failure.
      if(!await dismiss())throw error
     }
    }
    if(!entered)throw Error('Native Settings menu did not remain open after the first-run dialogs were dismissed')
   }
  }
 }
 if(settleFirstRun){
  // The host can mount first-run onboarding after Settings is already open.
  // Do not let that genuine overlay swallow an unrelated tab/section click.
  await page.addLocatorHandler(preview,()=>preview.getByRole('button',{name:'Continue',exact:true}).click(),{times:1})
  await page.addLocatorHandler(onboarding,()=>onboarding.getByRole('button',{name:'Close',exact:true}).click(),{times:1})
 }
 await expect(modal).toBeVisible()
 const entry=modal.getByRole('button',{name:'Cluskit 运维',exact:true})
 await expect(entry).toHaveCount(1)
 if(await entry.getAttribute('aria-current')!=='true')await entry.click()
 return {modal,dismiss}
}

export async function openSettingsPage(page:Page,section:keyof typeof tabName,{settleFirstRun=false}={}){
 const {modal,dismiss}=await openCluskitSettings(page,{settleFirstRun})
 const tabs=modal.getByRole('tablist',{name:'Cluskit 运维设置',exact:true})
 await expect(tabs.getByRole('tab')).toHaveCount(5)
 const target=tabs.getByRole('tab',{name:tabName[section],exact:true})
 if(await target.getAttribute('aria-selected')!=='true'){
  try{await target.click({timeout:12_000})}
  catch(error){
   // Retry only if the known first-run overlay actually stole this action.
   if(!settleFirstRun||!await dismiss())throw error
   await target.click({timeout:12_000})
  }
 }
 await expect(target).toHaveAttribute('aria-selected','true')
 return modal
}
