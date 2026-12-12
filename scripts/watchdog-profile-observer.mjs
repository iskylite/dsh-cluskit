// Only loaded by check-watchdog-profile.mjs in its newly created CLI profile.
// No scheduler, strategy model, action interface, cooldown state or recovery.
import {dirname,join} from 'node:path'
import {readRuntimeHealth} from '../packages/plugin-ops-store/dist/index.js'
import {assessRuntimeHealth,cognitionOwnerPresent} from '../packages/bundle-cluskit/watchdog.mjs'

export const name='watchdog-observer'
export const inject=['profileContext']
export function apply(ctx){
 const p=ctx.profileContext
 if(p.name!=='cluskit-watchdog'||p.home!==process.cwd()||p.dir!==join(p.home,'profiles',p.name)||
    p.startedBundles.length||p.overlayPaths.length)throw Error('unexpected_profile')
 const services=['cluskitDb','llm','agent','sessions','credentials','mcp','http','server'].filter(k=>ctx.get(k))
 if(services.length||Object.keys(process.env).some(k=>/TOKEN|KEY|SECRET|AUTH|CREDENTIAL/i.test(k)))throw Error('unexpected_service')
 const fixture=join(dirname(p.home),'fixture')
 const allowed=process.permission
 if(!allowed||allowed.has('child')||allowed.has('worker')||
    allowed.has('fs.read',join(fixture,'cluskit-control-plane.json'))||
    allowed.has('fs.read',join(fixture,'cluskit','ops.db'))||
    allowed.has('fs.write',join(fixture,'cluskit','runtime-health.json'))||
    allowed.has('fs.write',join(fixture,'cluskit','cognition.sqlite')))throw Error('unexpected_access')
 const health=readRuntimeHealth(fixture),owner=cognitionOwnerPresent(fixture)
 console.log(JSON.stringify({profile:p.name,role:health.role,pid:health.pid,lifecycle:health.lifecycle,
  owner,codes:assessRuntimeHealth(health,owner)}))
}
