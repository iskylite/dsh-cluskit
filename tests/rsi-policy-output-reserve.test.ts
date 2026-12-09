import {expect,it} from 'vitest'
import {resolvePolicyOutputReserve} from '../packages/plugin-rsi-eval/src/policy-output-reserve.ts'

it('uses a bounded fallback only for a supported pi-ai model with a known window',()=>{
 expect(resolvePolicyOutputReserve('pi-ai',4096,undefined)).toBe(1024)
 expect(resolvePolicyOutputReserve('pi-ai',4097,undefined)).toBe(1024)
 expect(resolvePolicyOutputReserve('pi-ai',65536,undefined)).toBe(16384)
 expect(resolvePolicyOutputReserve('pi-ai',262144,undefined)).toBe(16384)
 for(const window of [undefined,0,4095,4096.1,Infinity,'65536'])
  expect(resolvePolicyOutputReserve('pi-ai',window,undefined)).toBeNull()
 expect(resolvePolicyOutputReserve('native',65536,undefined)).toBeNull()
 expect(resolvePolicyOutputReserve(null,65536,4096)).toBeNull()
})

it('honors explicit positive integral bounds and refuses invalid explicit values rather than falling back',()=>{
 expect(resolvePolicyOutputReserve('pi-ai',10000,8999)).toBe(8999)
 expect(resolvePolicyOutputReserve('native',10000,8999)).toBe(8999)
 for(const tokens of [null,0,-1,0.5,9000,Infinity,'256']){
  expect(resolvePolicyOutputReserve('pi-ai',10000,tokens)).toBeNull()
  expect(resolvePolicyOutputReserve('native',10000,tokens)).toBeNull()
 }
})
