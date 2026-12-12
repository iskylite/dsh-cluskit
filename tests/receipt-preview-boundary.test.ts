import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'

const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const report=(summary:string)=>JSON.stringify({kind:'ready',summary})
function blocked(kind:'artifact'|'report',s:string|Buffer){
 const bytes=Buffer.from(s),before=hash(bytes)
 let error:unknown
 try{receiptText(bytes,before,kind)}catch(e){error=e}
 expect(error).toBeInstanceOf(Error)
 expect((error as Error).message).toBe('receipt_preview_unavailable')
 expect(hash(bytes)).toBe(before)
}
const badExamples=[
 ['prefix','xGB/s'],['suffix','GB/s2'],['directory','GB/s/'],['extension','GB/s.log'],
 ['drive','D:GB/s'],['unc','\\\\server\\share'],['dot-prefix','.1/2'],['hidden-digit','.1'],
 ['units-relative','logs GB/s'],['fraction-parent','1/2/3'],['fraction-suffix','1/2?key'],
 ['prefix-label','路径：\n1/2'],['secret-label','password:\nGB/s'],['other-label','来源：GB/s'],
 ['suffix-unrelated','带宽：120.25 GB/s\n附注'],['extra-digit','1/2000000'],['leading-zero','01/2'],
 ['space-around','1 / 2'],['negative','-1/2'],['zero-denominator','1/0'],['too-many','3/2'],
 ['filename','1/2\n.third'],['empty-directory','./'],['home','~/private'],['upper-entity','&LT;'],
 ['secret-value','access_token=fixture'],['token-name','access_token'],['url-without-slash','data:text,fixture'],
 ['obscured-path','path: %2e%2e%2fdir'],['escaped-quote','"access_token":"fixture"'],
 ['path-with-tab','目录\t./x'],['hidden-unicode','.隐私'],['fullwidth-slash','目录／文件'],
 ['single-return','x\ry'],['nul-after','GB/s\0'],['hidden-direction','GB/s\u2066'],['line-break','1/2\u2028其他'],
 ['literal-escape','\\n'],['invisible-join','已\u200b完成'],['json-entity','&amp;lt;em&amp;gt;'],
] as const
for(const [label,s] of badExamples)for(const kind of ['artifact','report'] as const)
 it('boundaries:'+kind+':'+label,()=>blocked(kind,kind==='report'?report(s):s))
for(const [label,s] of [
 ['dupe-kind','{"kind":"ready","kind":"ready","summary":"已完成"}'],
 ['dupe-escaped-key','{"kind":"ready","summ\\u0061ry":"hidden","summary":"已完成"}'],
 ['container','["ready","正常"]'],['incomplete','{"summary":"fixture"'],
 ['empty-summary',report('  ')],['object-summary','{"kind":"ready","summary":{}}'],
 ['surrogate',report('\ud800')],['unicode-escape','{"kind":"ready","summary":"\\u0041"}'],
 ['raw-control','{"kind":"ready","summary":"\t"}'],['unknown-kind',JSON.stringify({kind:'other',summary:'已完成'})],
 ['unknown-escape','{"kind":"ready","summary":"GB\\/s"}'],['invalid-utf8',Buffer.from([0x80])],
] as const)it('schema:'+label,()=>blocked('report',s))
for(const [label,kind,value] of [
 ['unit','artifact','120.25 GB/s'],['percentage','artifact','已完成 0/1'],
 ['crlf','artifact','带宽：120 GB/s\r\n已完成 1/2\r\n'],
 ['wire-order','report',JSON.stringify({summary:'已完成 1/2',kind:'ready'})],
 ['quoted-tab','report',report('备注\t"实测完毕"\r\n结果正常')],
 ['multibyte-at-edge','report',report('中'.repeat(2790))],
] as const)it('boundary-allow:'+label,()=>{
 const bytes=Buffer.from(value),digest=hash(bytes),result=receiptText(bytes,digest,kind)
 expect(result.sha256).toBe(digest)
 expect(result.sizeBytes).toBe(bytes.length)
 expect(result.previewBytes).toBeLessThanOrEqual(8192)
 expect(result.truncated).toBe(bytes.length>8192)
 expect(Buffer.from(result.text).equals(bytes.subarray(0,result.previewBytes))).toBe(true)
 expect(hash(bytes)).toBe(digest)
})
