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
  if(m?.proven&&m.budget&&m.canUseForConversation&&(route.reasoningEffort===undefined||m.efforts.some(e=>e.id===route.reasoningEffort)))eligible++
 }
 return {total:seen.size,eligible}
}

export function probeOutcome(row:PolicyProbeResult['checked'][number]){
 if(row.state==='answered')return '收到实际回复'
 switch(row.notSent){
  case 'route': return row.detail?'未发送试答（'+row.detail+'）':'当前客户端未核验发送路径，未发送试答'
  case 'capabilities': return '文本输入或 Token 限制未通过检查，未发送试答'
  case 'catalog': return '未能确认该模型和推理强度，未发送试答'
  default: return '未能确认试答结果，可能已产生费用'
 }
}
