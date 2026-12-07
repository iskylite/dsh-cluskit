import type {Context} from '@deepseek-ai/cordis'
import type {SlotRegistry} from '@deepseek-ai/dsh-client-ui-renderer/client'

export const PRODUCT_NAME='DeepSeek OpeHarness'
// AppFrame uses the pinned zh/en brand.localBuild when the native shell has no build-time title.
const hostTitles=['DeepSeek Harness','DSH 本地构建','DSH Local Build'] as const
/** The stock npm client inlines its title at upstream build time. Preserve native session
 * names and authentication, file-viewer or other custom titles rather than replacing all titles. */
export function productDocumentTitle(native:string):string{
 for(const hostTitle of hostTitles){
  if(native===hostTitle)return PRODUCT_NAME
  const suffix=' — '+hostTitle
  if(native.endsWith(suffix))return native.slice(0,-suffix.length)+' — '+PRODUCT_NAME
 }
 return native
}
export function installProductIdentity(ctx:Context,slots:SlotRegistry){
 slots.inject('sidebar.brand.name',()=>slots.register({name:'sidebar.brand.name', priority:-5},()=> <span>{PRODUCT_NAME}</span>))
 ctx.effect(()=>{
  const head=document.head
  const update=()=>{const original=document.title,next=productDocumentTitle(original);if(next!==original)document.title=next}
  // Observe only the document head: DSH may recreate <title> during navigation.
  const observer=new MutationObserver(update)
  observer.observe(head,{childList:true,characterData:true,subtree:true});update()
  return ()=>observer.disconnect()
 },'product: native document title')
}
