export interface UiInvalidationDetail {
 domains?:string[]
 sessionId?:string
 taskId?:string
 seq?:number
}

export const UI_INVALIDATE_EVENT='cluskit-ui:invalidate'
export const DOCK_REFRESH_EVENT='cluskit-ui:dock-refresh'

/**
 * Broadcast cross-panel invalidation on window.
 * Emits both the new unified event and the legacy dock-refresh event so all panels stay in sync.
 */
export function emitUiInvalidation(detail:UiInvalidationDetail={}){
 if(typeof window==='undefined')return
 const payload:UiInvalidationDetail={
  domains:detail.domains?.length?detail.domains:['all'],
  ...(detail.sessionId?{sessionId:detail.sessionId}:{}),
  ...(detail.taskId?{taskId:detail.taskId}:{}),
  ...(detail.seq!==undefined?{seq:detail.seq}:{}),
 }
 window.dispatchEvent(new CustomEvent(UI_INVALIDATE_EVENT,{detail:payload}))
 window.dispatchEvent(new CustomEvent(DOCK_REFRESH_EVENT,{detail:{sessionId:payload.sessionId,taskId:payload.taskId}}))
}

export function subscribeUiInvalidation(
 handler:(detail:UiInvalidationDetail)=>void,
 filter?:{domains?:readonly string[];sessionId?:string;taskId?:string},
):()=>void{
 if(typeof window==='undefined')return ()=>{}
 const matches=(detail:UiInvalidationDetail)=>{
  if(filter?.sessionId&&detail.sessionId&&detail.sessionId!==filter.sessionId)return false
  if(filter?.taskId&&detail.taskId&&detail.taskId!==filter.taskId)return false
  if(filter?.domains?.length&&detail.domains?.length&&!detail.domains.includes('all')){
   if(!filter.domains.some(d=>detail.domains!.includes(d)))return false
  }
  return true
 }
 const onInvalidate=(ev:Event)=>{
  const detail=((ev as CustomEvent<UiInvalidationDetail|undefined>).detail)??{domains:['all']}
  if(matches(detail))handler(detail)
 }
 const onLegacyRefresh=(ev:Event)=>{
  const raw=((ev as CustomEvent<{sessionId?:string;taskId?:string}|undefined>).detail)??{}
  const detail:UiInvalidationDetail={domains:['all'],...raw}
  if(matches(detail))handler(detail)
 }
 window.addEventListener(UI_INVALIDATE_EVENT,onInvalidate)
 window.addEventListener(DOCK_REFRESH_EVENT,onLegacyRefresh)
 return ()=>{
  window.removeEventListener(UI_INVALIDATE_EVENT,onInvalidate)
  window.removeEventListener(DOCK_REFRESH_EVENT,onLegacyRefresh)
 }
}
