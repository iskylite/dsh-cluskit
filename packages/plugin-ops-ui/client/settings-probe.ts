import type {ModelChoice,PolicyDraft,PolicyProbeResult,Role} from '../src/settings-policy.ts'

/** A catalogue preview, not send approval. The host rechecks each route at dispatch. */
export function probePreview(draft:PolicyDraft,models:ModelChoice[]){
 const seen=new Set<string>()
 let eligible=0
 const roles:Role[]=draft.mode==='single_model'?['worker','eval']:['router','worker','eval']
 if(draft.mode==='deterministic_only'||!draft.worker||draft.mode==='staged_routing'&&!draft.router)return {total:0,eligible}
 for(const role of roles){
  const route=draft[role]
  if(!route)continue
  const key=JSON.stringify([route.provider,route.model,route.reasoningEffort])
  if(seen.has(key))continue
  seen.add(key)
  const m=models.find(v=>v.provider===route.provider&&v.model===route.model)
  if(m?.proven&&m.canUseForConversation&&(route.reasoningEffort===undefined||m.efforts.some(e=>e.id===route.reasoningEffort)))eligible++
 }
 return {total:seen.size,eligible}
}

export function probeOutcome(row:PolicyProbeResult['checked'][number]){
 if(row.state==='answered')return '收到实际回复'
 switch(row.notSent){
  case 'route': return row.detail?'未发送测试请求（'+row.detail+'）':'模型提供方未就绪，未发送测试请求'
  case 'capabilities': return '该模型不支持文本输入或上下文参数无效，未发送测试请求'
  case 'catalog': return '在当前模型目录中找不到该模型或推理强度选项，未发送测试请求'
  default: return row.detail?'未确认连通（'+row.detail+'）':'未能收到测试回复，连接异常或可能已产生费用'
 }
}
