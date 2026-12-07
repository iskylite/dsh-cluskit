import {describe,expect,it} from 'vitest'
import {measureEnvelope} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
type GenerateOptions=Parameters<typeof measureEnvelope>[0]
describe('host-envelope measurement never silently discounts model-visible attachments',()=>{
 it('marks even small image handles unbounded until a verified adapter-specific projection is available',()=>{
  const o={provider:'local',model:'m',messages:[{role:'user',content:[{type:'image',attachment:{name:'x',sha256:'a'.repeat(64)}}]}]} as unknown as GenerateOptions
  expect(measureEnvelope(o).unknown).toBe(true)
 })
 it('accounts the pinned DSH model-facing file handle separately from the durable reference',()=>{
  const o={provider:'local',model:'m',messages:[{role:'user',content:[{type:'file',attachment:{name:'x'}}]}]} as unknown as GenerateOptions
  expect(measureEnvelope(o).unknown).toBe(true)
  const m=measureEnvelope(o,()=>'/root/a.json');expect(m.unknown).toBe(false);expect(m.bytes).toBeGreaterThan(Buffer.byteLength(JSON.stringify(o)))
 })
})
