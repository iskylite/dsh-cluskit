import {isAbsolute} from 'node:path'
import type {OpsDatabase} from './db.ts'
import {consumePendingReset} from './reset.ts'
import {openStore} from './inspect.ts'

/** Embedded mode is the sole standard runtime topology for the personal assistant plugin. */
export type ControlRole='embedded'|'ui'|'daemon'
export interface ControlPlane {role:ControlRole;benchmark?:unknown;serving?:unknown;configurationAudit?:unknown;configurationChange?:unknown;cognition?:{profile:string}}

export function openRuntimeStore(home:string,_kind:'embedded'|'ui'|'daemon'='embedded',start:(db:OpsDatabase,role:ControlRole)=>void=()=>{},_hasLaunchOverlay=false){
  if(!isAbsolute(home))throw Error('absolute_control_plane_home_required')
  try{consumePendingReset(home)}catch(error){
    // Keep the marker cancellable from Settings if new work appeared after scheduling.
    if(!(error instanceof Error && error.message==='reset_unsettled_work'))throw error
  }
  return {...openStore(home,db=>start(db,'embedded')),controlPlane:{role:'embedded'} as ControlPlane}
}
