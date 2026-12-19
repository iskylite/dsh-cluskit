import type {ModelChoice,PolicyDraft,PolicyProbeResult,Role} from '../src/settings-policy.ts'

/** A catalogue preview, not send approval. The host rechecks each route at dispatch. */
export function probePreview(draft:PolicyDraft,models:ModelChoice[]){
 const seen=new Set<string>()
 let eligible=0
 const roles:Role[]=draft.mode==='single_model'?['worker','eval','watchdog','errorAnalyst']:['router','worker','eval','watchdog','errorAnalyst']
 if(draft.mode==='deterministic_only'||!draft.worker||draft.mode==='staged_routing'&&!draft.router)return {total:0,eligible}
 for(const role of roles){
  const route=draft[role]
  if(!route)continue
  const m=models.find(v=>v.provider===route.provider&&v.model===route.model)
  const roleAllowed=role==='router'?m?.canUseForRouter:m?.canUseForConversation
  const splitRouter=role==='router'&&!!m?.canUseForConversation&&!m.canUseForRouter
  const key=JSON.stringify([route.provider,route.model,route.reasoningEffort,splitRouter?'router_blocked':''])
  if(seen.has(key))continue
  seen.add(key)
  if(m?.proven&&roleAllowed&&(route.reasoningEffort===undefined||m.efforts.some(e=>e.id===route.reasoningEffort)))eligible++
 }
 return {total:seen.size,eligible}
}

export function probeOutcome(row:PolicyProbeResult['checked'][number]){
 if(row.state==='answered'){
  const parts=['收到实际回复']
  if(row.reasoning)parts.push(row.reasoning==='observed'?'观察到推理输出':'未观察到推理输出')
  if(row.elapsedMs!==undefined)parts.push(`耗时 ${row.elapsedMs} ms`)
  if(row.finishReason)parts.push(`结束原因：${row.finishReason}`)
  if(row.outputTokens!==undefined)parts.push(`输出 ${row.outputTokens} tokens`)
  if(row.reasoningTokens!==undefined)parts.push(`推理 ${row.reasoningTokens} tokens`)
  if(row.detail)parts.push(`注意：${row.detail}`)
  return parts.join('；')
 }
 switch(row.notSent){
  case 'route': return row.detail?'未发送测试请求（'+row.detail+'）':'模型提供方未就绪，未发送测试请求'
  case 'capabilities': return row.detail?row.detail+'，未发送测试请求':'该模型不支持文本输入或上下文参数无效，未发送测试请求'
  case 'catalog': return '在当前模型目录中找不到该模型或推理强度选项，未发送测试请求'
  default: return row.detail?'未确认连通（'+row.detail+'）':'未能收到测试回复，连接异常或可能已产生费用'
 }
}
