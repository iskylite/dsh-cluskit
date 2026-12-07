import {expect,type Page} from '@playwright/test'
export {openWithAuth as authenticate} from './m9-support.ts'

const tabName={mcp:'受控 MCP 管理',policy:'模型策略',recovery:'备份与恢复',skills:'Skill 管理'} as const
/** Open the installed DSH Settings shell through its native sidebar control,
 * then discover the Cluskit contribution by the same accessible navigation
 * used by an operator. No synthetic settings route or DOM class dependency. */
export async function openSettingsPage(page:Page,section:keyof typeof tabName){
 const modal=page.getByRole('dialog',{name:/^(?:Settings|设置)$/iu})
 if(!await modal.isVisible()){
  const direct=page.getByRole('button',{name:/^(?:Settings|设置)$/iu,exact:true})
  const account=page.getByRole('button',{name:/^(?:Account menu|账号菜单)$/iu,exact:true})
  await expect(direct.or(account).first()).toBeVisible({timeout:20000})
  if(await direct.first().isVisible())await direct.first().click()
  else{
   await account.first().click()
   await page.getByRole('menuitem',{name:/^(?:Settings|设置)$/iu,exact:true}).click()
  }
 }
 await expect(modal).toBeVisible()
 const entry=modal.getByRole('button',{name:'Cluskit 运维',exact:true})
 await expect(entry).toHaveCount(1)
 if(await entry.getAttribute('aria-current')!=='true')await entry.click()
 const tabs=modal.getByRole('tablist',{name:'Cluskit 运维设置',exact:true})
 await expect(tabs.getByRole('tab')).toHaveCount(4)
 const target=tabs.getByRole('tab',{name:tabName[section],exact:true})
 if(await target.getAttribute('aria-selected')!=='true')await target.click()
 await expect(target).toHaveAttribute('aria-selected','true')
 return modal
}
