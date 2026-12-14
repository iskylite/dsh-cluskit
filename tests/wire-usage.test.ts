import {expect,it} from 'vitest'
import {credibleUsage} from '../packages/plugin-rsi-eval/src/wire-usage.ts'

it('counts disjoint DSH input buckets once and keeps reasoning within output',()=>{
 for(const usage of [
  {inputTokens:1707,outputTokens:385,cacheReadTokens:2048,totalTokens:4140},
  {inputTokens:1386,outputTokens:116,cacheReadTokens:2816,totalTokens:4318},
  {inputTokens:3218,outputTokens:135,totalTokens:3353},
  {inputTokens:0,outputTokens:10,cacheReadTokens:13,cacheWriteTokens:7,reasoningTokens:8,totalTokens:30},
  {inputTokens:1,outputTokens:2}
 ])expect(credibleUsage(usage)).toBe(true)
})

it('leaves missing, contradictory, malformed and overflowing usage unknown',()=>{
 for(const usage of [
  undefined,{}, {inputTokens:0,outputTokens:0}, {outputTokens:3,cacheReadTokens:1,totalTokens:4},
  {inputTokens:1707,outputTokens:385,cacheReadTokens:2048,totalTokens:2092},
  {inputTokens:1,outputTokens:3,reasoningTokens:2,totalTokens:6},
  {inputTokens:1,outputTokens:3,cacheReadTokens:null},
  {inputTokens:1,outputTokens:3,cacheReadTokens:-1},
  {inputTokens:1,outputTokens:3,cacheWriteTokens:1.5},
  {inputTokens:1,outputTokens:3,cacheReadTokens:Number.MAX_SAFE_INTEGER}
 ])expect(credibleUsage(usage)).toBe(false)
})
