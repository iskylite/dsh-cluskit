// Shared by the preflight, hard wire fence and private-session meter.
// A byte limit is independent of (and cannot replace) the token limit.
export const minByteCeiling=256*1024
const maxByteCeiling=16*1024*1024

export function contextByteCeiling(window:number):number{
 return Math.min(maxByteCeiling,Math.max(minByteCeiling,window*4))
}

export function conservativeReserve(window:number):number{
 return Math.max(1,Math.min(4096,Math.floor(window/4)))
}

export interface OpsContextPressure{
 estimated:number
 reserve:number
 window:number
 tokenCeiling:number
 bytes:number
 byteCeiling:number
 runtimeBytes:number
 runtimeEstimated:number
 ratio:number
 limiting:'tokens'|'bytes'
 exceeded:('tokens'|'bytes')[]
}

export function opsContextPressure(input:{
 estimated:number;reserve:number;window:number;bytes:number;runtimeBytes?:number;runtimeEstimated?:number
}):OpsContextPressure{
 const {estimated,reserve,window,bytes,runtimeBytes=0,runtimeEstimated=0}=input
 const tokenCeiling=Math.max(1,Math.floor(window*.9)),byteCeiling=contextByteCeiling(window)
 const tokenRatio=(estimated+reserve)/tokenCeiling,byteRatio=bytes/byteCeiling
 const exceeded:OpsContextPressure['exceeded']=[]
 if(tokenRatio>1)exceeded.push('tokens')
 if(byteRatio>1)exceeded.push('bytes')
 return {estimated,reserve,window,tokenCeiling,bytes,byteCeiling,runtimeBytes,runtimeEstimated,
  ratio:Math.max(tokenRatio,byteRatio),limiting:byteRatio>tokenRatio?'bytes':'tokens',exceeded}
}

export class OpsContextBudgetError extends Error{
 constructor(readonly pressure:OpsContextPressure,readonly actions:readonly string[]){
  super('ops_context_budget_exceeded')
 }
}
