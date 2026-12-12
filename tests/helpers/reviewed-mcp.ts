import {ActionAuthority,type OpsStore} from '../../packages/plugin-ops-store/src/index.ts'
import type {Gateway,ToolRef} from '../../packages/plugin-ops-mcp/src/gateway.ts'

/** Explicit review of the local test peer's whole-tool contract. This is not
 * a production backfill and never claims verified site/device capabilities. */
export function installFixtureReadReviewer(db:Pick<OpsStore,'readTx'|'writeTx'>&Partial<Pick<OpsStore,'actionAuthority'>>,gateway:Gateway){
 const authority=db.actionAuthority??new ActionAuthority(db)
 Object.assign(db,{actionAuthority:authority} satisfies Pick<OpsStore,'actionAuthority'>)
 const off=authority.registerBindingAdapter('manual_sync_mcp',gateway.createActionAdapter(authority))
 let count=0
 return {authority,close:off,review:(q:ToolRef,sessionId:string)=>{
  const action='fixture.read.'+q.toolName,old=authority.bindings(sessionId).find(b=>b.definition.action===action&&b.definition.providerId==='mcp:'+q.connectionId)
  return gateway.reviewToolSemantics({...q,sessionId,expectedBindingRevision:1,requestKey:'explicit-fixture-review:'+ ++count,
   ...old?{bindingId:old.bindingRef.bindingId}:{},expectedRevision:old?.revision??0,effect:'read',action})
 }}
}
