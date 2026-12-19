export type PolicyRouteKind='native'|'pi-ai'|'fixture'|null

const positiveInteger=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0

/** A host-side upper bound, shared by the policy UI and guarded sends. */
export function resolvePolicyOutputReserve(kind:PolicyRouteKind,window:unknown,maxTokens:unknown):number|null{
 if(kind===null||!positiveInteger(window)||(kind==='pi-ai'&&window<4096))return null
 if(maxTokens===undefined&&kind==='pi-ai')return Math.max(1,Math.min(65_536,Math.floor(window*.25)))
 return positiveInteger(maxTokens)&&maxTokens<window*.9?maxTokens:null
}
