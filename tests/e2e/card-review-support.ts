import {expect,type Page} from '@playwright/test'

// Only the native turn can mint a review intent. Always follow its exact card,
// never whichever tab (or prior task) happened to be open.
export async function openCardReview(page:Page,cardId:string){
 const original=page.locator('section[data-action-card='+JSON.stringify(cardId)+']')
 const summary=original.getByTestId('cluskit-business-card')
 await expect(summary).toBeVisible({timeout:20000})
 await expect(summary.getByRole('button')).toHaveCount(1)
 await expect(summary.locator('form,input,textarea,select,[role="checkbox"],[aria-label="性能图表"]')).toHaveCount(0)
 await summary.getByRole('button',{name:'查看详情',exact:true}).click()
 const pane=page.locator('[data-sidebar-right-session] section[data-cluskit-dock-tab="cluskit-card-review"][data-review-card='+JSON.stringify(cardId)+']')
 await expect(pane).toHaveAccessibleName('卡片复核')
 await expect(pane.getByTestId('cluskit-card-review-body')).toBeVisible({timeout:15000})
 await expect(original).toHaveCount(1)
 return pane
}
