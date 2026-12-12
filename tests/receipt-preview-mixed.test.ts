import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'

const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const long='带宽 120 GB/s\n合格 39/40\n测试成功\n'.repeat(220)
for(const kind of ['artifact','report'] as const){
 const wire=(summary:string)=>Buffer.from(kind==='artifact'?summary:JSON.stringify({kind:'ready',summary}))
 for(const [name,summary] of [
  ['bandwidth','带宽 120 GB/s'],['fraction','合格 39/40'],['mixed','测试成功\n已完成 39/40'],
  ['mixed-crlf','合格\t0/40\r\n结果正常\r\n带宽\t0.25 GB/s\r\n'],
  ['mixed-tail',long+'运行正常'],['middle','合格 1/1\n实测完毕\n带宽 120.25 GB/s'],
 ] as const)it('original '+kind+' '+name,()=>{
  const bytes=wire(summary),digest=hash(bytes)
  const view=receiptText(bytes,digest,kind)
  let n=Math.min(bytes.length,8192)
  while(n<bytes.length&&(bytes[n]!&0xc0)===0x80)n--
  expect(view).toEqual({text:bytes.subarray(0,n).toString(),sizeBytes:bytes.length,previewBytes:n,sha256:digest,truncated:n<bytes.length})
  expect(hash(bytes)).toBe(digest)
 })
 for(const [name,invalid] of [
  ['negative','合格 -1/40'],['over','合格 41/40'],['zero','合格 1/0'],['leading-zero','合格 01/40'],
  ['oversize','合格 1/1000000'],['unknown-label','路径 39/40'],['wrong-metric','带宽 39/40'],
  ['missing-number','带宽 GB/s'],['exponent','带宽 1e9 GB/s'],['absolute','/tmp/fixture'],
  ['relative','fixture/result'],['hidden','.hidden'],['entity','&#13;'],['markup','<b>'],
  ['encoded','%2Ftmp'],['uri','mailto:fixture'],['bearer','Bearer fixture'],['key','request_key'],
  ['field','access_token=fixture'],['credential-name','password'],['unknown','备注'],['label','路径：'],
  ['empty',''],['join','测\u200b试成功'],['suffix','测试成功:fixture'],['mixed-path','测试成功/1'],
 ] as const)it('mixed rejects '+kind+' '+name,()=>{
  for(const summary of [invalid+'\n合格 39/40','带宽 120 GB/s\n'+invalid+'\n已完成 39/40',long+invalid+'\n']){
   const bytes=wire(summary),digest=hash(bytes)
   expect(()=>receiptText(bytes,digest,kind)).toThrow(/^receipt_preview_unavailable$/u)
   expect(hash(bytes)).toBe(digest)
  }
 })
}
