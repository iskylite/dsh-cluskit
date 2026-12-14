// @deepseek-ai/dsh-llm 0.3.0-rc.1 TokenUsage is disjoint: input is
// uncached, read and write are separate input buckets. Reasoning is already
// part of output. Keep the provider receipt intact; never infer missing usage.
const counter=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0
export function credibleUsage(usage:object|undefined):boolean{
 if(!usage||Array.isArray(usage)||!Object.values(usage).every(counter))return false
 const {inputTokens,outputTokens,cacheReadTokens=0,cacheWriteTokens=0,totalTokens}=usage as Record<string,unknown>
 if(!counter(inputTokens)||!counter(outputTokens)||!counter(cacheReadTokens)||!counter(cacheWriteTokens))return false
 const total=inputTokens+cacheReadTokens+cacheWriteTokens+outputTokens
 return Number.isSafeInteger(total)&&total>0&&(totalTokens===undefined||totalTokens===total)
}
