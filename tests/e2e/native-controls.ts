import {expect,type Locator,type Page} from '@playwright/test'
import {join} from 'node:path'

/** Preserve only executable/locale essentials. User credentials, desktop
 * configuration, SSH agent and proxy settings must not reach the fixture. */
export function isolatedHostEnv(home:string,dir:string,fixture:Readonly<Record<string,string>>={}){
 const runtime=Object.fromEntries(Object.entries(process.env).filter(([name])=>
  /^(?:PATH|LANG|LC_[A-Z_]+|SystemRoot|WINDIR)$/u.test(name)))
 return {...runtime,...fixture,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(dir,'agents'),
  XDG_CONFIG_HOME:join(dir,'config'),XDG_CACHE_HOME:join(dir,'cache'),XDG_DATA_HOME:join(dir,'data'),
  XDG_STATE_HOME:join(dir,'state'),TMPDIR:dir,DSH_TELEMETRY_DISABLED:'1',SSH_CONNECTION:'',SSH_TTY:''}
}

/** DSH menus can portal outside the owning pane. Use their public roles and
 * visible labels, not native select values or React/CSS implementation details. */
export async function chooseMenuItem(page:Page,trigger:Locator,label:string|RegExp){
 await expect(trigger).toHaveAttribute('aria-haspopup','menu')
 await trigger.click()
 const item=page.getByRole('menuitem',{name:label,exact:typeof label==='string'})
 await expect(item).toHaveCount(1)
 const selected=(await item.innerText()).trim()
 await item.click()
 await expect(item).toBeHidden()
 return selected
}
