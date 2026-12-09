import {describe,it,expect} from 'vitest'
import {pressureReading,pressureLimitText} from '../packages/plugin-ops-ui/client/context-pressure-model.ts'
import {opsContextPressure} from '../packages/plugin-rsi-eval/src/context-budget.ts'

describe('private composer readings',()=>{
 it('uses the measured byte-limited reading instead of provider token occupancy in a 960K CJK request',()=>{
  const p=opsContextPressure({estimated:103000,reserve:16384,window:960000,bytes:960000,runtimeBytes:573440,runtimeEstimated:80000})
  expect(pressureReading(p.ratio)).toBe('25%')
  expect(pressureLimitText(p)).toEqual({over:'',description:'当前更接近上限的是字节。'})
 })
 it('does not present near-threshold measurements as exactly at quota after rounding',()=>{
  expect([0,.99999,1,1.00001,1.2].map(pressureReading)).toEqual(['0%','<100%','100%','>100%','120%'])
 })
 it('identifies token-only, byte-only and simultaneous excess without hiding the secondary limit',()=>{
  const base={estimated:5000,reserve:12000,window:120000,bytes:20000}
  for(const [input,expected] of [[{...base,estimated:100000},'Token'],[{...base,bytes:600000},'字节'],[{...base,estimated:100000,bytes:600000},'Token、字节']] as const){
   expect(pressureLimitText(opsContextPressure(input))).toEqual({over:expected,description:'已超出'+expected+'上限。'})
  }
 })
})
