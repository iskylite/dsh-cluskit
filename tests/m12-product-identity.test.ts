import {expect,it} from 'vitest'
import {productDocumentTitle} from '../packages/plugin-ops-ui/client/product-identity.tsx'
it('rebrands only native product titles and preserves actual session names, including the native product text inside a session title',()=>{
 expect(productDocumentTitle('DeepSeek Harness')).toBe('DeepSeek OpeHarness')
 expect(productDocumentTitle('Compare DeepSeek Harness — DeepSeek Harness')).toBe('Compare DeepSeek Harness — DeepSeek OpeHarness')
 expect(productDocumentTitle('Authentication')).toBe('Authentication')
 expect(productDocumentTitle('')).toBe('')
 expect(productDocumentTitle('Notes — DeepSeek OpeHarness')).toBe('Notes — DeepSeek OpeHarness')
})
it.each(['DSH 本地构建','DSH Local Build'])('rebrands the pinned desktop shell locale %s without touching session text or other document titles',brand=>{
 expect(productDocumentTitle(brand)).toBe('DeepSeek OpeHarness')
 expect(productDocumentTitle(`My ${brand} notes — ${brand}`)).toBe(`My ${brand} notes — DeepSeek OpeHarness`)
 expect(productDocumentTitle(`My ${brand} notes`)).toBe(`My ${brand} notes`)
})
