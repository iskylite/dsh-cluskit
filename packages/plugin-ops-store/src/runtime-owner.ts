import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {sqliteLock} from './inspect.ts'
import type {ControlRole} from './control-plane.ts'

export interface RuntimeOwner {readonly epoch:string;readonly role:'embedded'|'daemon';assertActive():void;close():void}
const trusted=new WeakSet<object>()
/** The kernel lock, never heartbeat expiry, grants cognition ownership. */
export function acquireRuntimeOwner(home:string,role:ControlRole):RuntimeOwner {
 if(role==='ui')throw Error('runtime_owner_required')
 const lock=sqliteLock(join(home,'cluskit','cognition.sqlite'),'exclusive')
 let active=true
 const token:RuntimeOwner=Object.freeze({epoch:randomUUID(),role,
  assertActive(){if(!active)throw Error('runtime_owner_closed')},
  close(){if(active){active=false;trusted.delete(token);lock.close()}}
 })
 trusted.add(token);return token
}
export function assertRuntimeOwner(token:RuntimeOwner|undefined){
 if(!token||!trusted.has(token))throw Error('runtime_owner_required')
 token.assertActive()
}
