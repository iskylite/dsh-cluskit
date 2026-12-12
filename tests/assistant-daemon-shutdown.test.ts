import {expect,it} from 'vitest'
import {fileURLToPath,pathToFileURL} from 'node:url'
it('attempts every drain after cleanup failures and releases owner only after cognition and effects close',async()=>{
 const {drainServices}=await import(pathToFileURL(fileURLToPath(new URL('../packages/bundle-cluskit/control-plane.mjs',import.meta.url))).href)
 const order:string[]=[]
 const fail=(name:string)=>async()=>{order.push(name);throw Error('fixture_'+name)}
 const pass=(name:string)=>()=>{order.push(name)}
 await expect(drainServices({schedules:{close:fail('schedules')},cognition:{stop:fail('stop'),close:fail('context')},ledger:{discovery:{close:fail('discovery')}},ops:{close:fail('operations')},gateway:{close:fail('gateway')},health:{close:fail('health')},contextGuard:fail('validator'),owner:{close:fail('owner')},close:pass('store')})).rejects.toThrow('control_plane_shutdown_failed')
 expect(order).toEqual(['schedules','stop','discovery','operations','gateway','context','health','validator','owner','store'])
})
