import {describe,expect,it} from 'vitest'
import {measureEnvelope,turnBudget} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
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

it('uses a recorded bounded estimate for unavailable route budget while preserving declared output',()=>{
 expect(turnBudget(null,undefined,undefined)).toEqual({window:131072,reserve:4096,reservationApproximate:true,declaredOutput:false})
 expect(turnBudget('native',256,undefined)).toEqual({window:256,reserve:64,reservationApproximate:true,declaredOutput:false})
 expect(turnBudget('pi-ai',4096,undefined)).toEqual({window:4096,reserve:1024,reservationApproximate:false,declaredOutput:false})
 expect(turnBudget('native',32768,2000)).toEqual({window:32768,reserve:2000,reservationApproximate:false,declaredOutput:true})
})
