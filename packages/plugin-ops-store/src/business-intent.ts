export const domains=['platform','discovery','assets','configuration','benchmark','incident','delivery','serving','tasks','general'] as const
export type BusinessDomain = typeof domains[number]
export type TaskKindValue = 'general' | 'discovery' | 'benchmark' | 'pod_delivery' | 'incident'
export function domainToTaskKind(domain: BusinessDomain | undefined): TaskKindValue {
 switch (domain) {
  case 'discovery': return 'discovery'
  case 'benchmark': return 'benchmark'
  case 'incident': return 'incident'
  case 'delivery': return 'pod_delivery'
  default: return 'general'
 }
}
export const intents=['query','investigate','prepare','execute','control','summarize'] as const
export const workModes=['instant','investigation','draft','confirmation'] as const
export interface BusinessIntent {domain:typeof domains[number];intent:typeof intents[number];workMode:typeof workModes[number]}

// Coordination metadata only. Never a capability grant or a target selector.
export function businessIntent(value:BusinessIntent|undefined){
 if(value===undefined)return
 if(!value||Object.keys(value).length!==3||!domains.includes(value.domain)||!intents.includes(value.intent)||!workModes.includes(value.workMode))throw Error('invalid_business_intent')
 return {domain:value.domain,intent:value.intent,workMode:value.workMode}
}

export function delegatedPlatformInquiry(text:string){
 return /mcp|cluskit/i.test(text)&&/接入|能力域|授权目录|工具清单|连接情况/.test(text)&&/派发|委托|智能体|worker|调查|派个/i.test(text)&&!/不要|不用|别|示例|假设|如果|取消|执行|修改|发现|扫描|纳管|删除|然后|再去|[;；\n]/.test(text)
}
