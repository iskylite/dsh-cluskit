import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'

const many='120.25 GB/s\n'.repeat(800)
const report=(summary:string)=>JSON.stringify({kind:'ready',summary})
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
for(const kind of ['report','artifact'] as const){
 it('can cut an entire valid metric document at the original byte boundary: '+kind,()=>{
  const bytes=Buffer.from(kind==='report'?report(many):many)
  const digest=hash(bytes)
  const view=receiptText(bytes,digest,kind)
  expect(view).toEqual({text:bytes.subarray(0,8192).toString(),sha256:digest,sizeBytes:bytes.length,previewBytes:8192,truncated:true})
  expect(hash(bytes)).toBe(digest)
 })
 for(const [tag,suffix] of [
  ['path','GB/s/file.txt'],['token','access_token=fixture'],['entity','&lt;'],['malformed','120.25 GB/sx'],
  ['unknown','备注'],['hidden','.hidden'],['uri','file:fixture'],['empty-line','\nGB/s'],
 ] as const)it('reject suffix after cutoff: '+kind+' '+tag,()=>{
  const bytes=Buffer.from(kind==='report'?report(many+suffix):many+suffix)
  const digest=hash(bytes)
  expect(()=>receiptText(bytes,digest,kind)).toThrow(/^receipt_preview_unavailable$/u)
  expect(hash(bytes)).toBe(digest)
 })
}
