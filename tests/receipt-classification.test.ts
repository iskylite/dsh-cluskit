/** Synthetic contract candidates only. No service, workspace, network, or credential access. */
import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'

type Kind='artifact'|'report'
const ready=(summary:string)=>JSON.stringify({kind:'ready',summary})
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
function original(kind:Kind,body:string,end?:number){
 const bytes=Buffer.from(body),expected=Buffer.from(bytes),sha256=hash(bytes)
 const result=receiptText(bytes,sha256,kind)
 const previewBytes=end??bytes.length
 expect(result.sha256).toBe(sha256)
 expect(result.sizeBytes).toBe(expected.length)
 expect(result.previewBytes).toBe(previewBytes)
 expect(result.truncated).toBe(previewBytes<expected.length)
 expect(Buffer.from(result.text).equals(expected.subarray(0,previewBytes))).toBe(true)
 expect(bytes.equals(expected)).toBe(true)
}
function rejected(kind:Kind,body:string|Buffer){
 const bytes=Buffer.from(body),expected=Buffer.from(bytes)
 let allowed=true
 try{receiptText(bytes,hash(bytes),kind)}catch{allowed=false}
 expect(bytes.equals(expected)).toBe(true)
 expect(allowed).toBe(false)
}

const examples:[string,Kind,string][]=[
 ['unit','artifact','GB/s'],
 ['measured','artifact','带宽：120.25 GB/s'],
 ['fraction','artifact','1/2'],
 ['coverage','artifact','已完成 1/2'],
 ['report-unit','report',ready('带宽：120.25 GB/s')],
 ['report-coverage','report',ready('已完成 1/2')],
 ['report-newline','report',ready('结果正常\n已完成')],
 ['report-quote','report',ready('状态为"已完成"')],
 ['report-tab','report',ready('结果\t已完成')],
 ['combined','report',ready('带宽：120.25 GB/s\n已完成 1/2')],
]
for(const [name,kind,value] of examples)it('allow:'+name,()=>original(kind,value))
const denials:[string,string][]=[
 ['absolute','/tmp/example'],
 ['hidden-segment','./.private/sample'],
 ['dotfile','.private'],
 ['relative','outputs/result.txt'],
 ['traversal','../fixture'],
 ['windows','C:\\fixture\\file.txt'],
 ['uri','https://example.invalid/'],
 ['nonhierarchical-uri','mailto:fixture@example.invalid'],
 ['encoded-path','%2Ftmp%2Ffixture'],
 ['embedded-unit','tmp/GB/s'],
 ['extended-unit','GB/s/results'],
 ['extended-fraction','1/2.txt'],
 ['label-path','路径：1/2'],
 ['uri-ratio','file:1/2'],
 ['unit-credential','access_token=GB/s'],
 ['token','access_token=fixture'],
 ['bearer','Bearer fixture'],
 ['html','<em>fixture</em>'],
 ['entity-html','&lt;em&gt;fixture&lt;/em&gt;'],
 ['named-entity-only','&lt;em&gt;'],
 ['numeric-entity','&#60;em&#62;'],
 ['bidi','结果\u202e已完成'],
 ['control','测试\0'],
 ['request-key','request_key'],
]
for(const [name,s] of denials){
 it('deny:artifact:'+name,()=>rejected('artifact',s))
 it('deny:report:'+name,()=>rejected('report',ready(s)))
}
for(const [name,s] of [
 ['unicode-html','\\u003cem\\u003efixture\\u003c\\u002fem\\u003e'],
 ['unicode-path','\\u002ftmp\\u002ffixture'],
 ['unicode-token','access\\u005ftoken=fixture'],
 ['escaped-unix-path','\\/tmp\\/fixture'],
 ['escaped-hidden','\\u002eprivate'],
 ['escaped-controls','\\u0000'],
 ['literal-backslash','\\\\u003cscript\\\\u003e'],
] as const)it('deny:serialized:'+name,()=>rejected('report','{"kind":"ready","summary":"'+s+'"}'))
it('deny:serialized:duplicate-summary',()=>rejected('report','{"kind":"ready","summary":"hidden","summary":"已完成"}'))
it('deny:serialized:unknown-field',()=>rejected('report','{"kind":"ready","summary":"已完成","extra":true}'))
it('deny:serialized:wrong-kind',()=>rejected('report','{"kind":"other","summary":"已完成"}'))
it('deny:serialized:malformed',()=>rejected('report','{"kind":"ready"'))
it('deny:invalid-utf8',()=>rejected('artifact',Buffer.from([0xc0,0xaf])))
it('deny:truncated-utf8',()=>rejected('artifact',Buffer.concat([Buffer.alloc(8191,97),Buffer.from([0xe4,0xb8])])))
for(const [label,example] of [['token',' access_token=fixture'],['path',' /tmp/fixture'],['html',' <em>fixture</em>'],['bidi','\u202e']] as const){
 it('deny:after-cutoff:'+label,()=>rejected('artifact','a'.repeat(8192)+example))
}
it('control:normal',()=>original('artifact','运行正常'))
it('control:ready',()=>original('report',ready('已完成')))
it('control:exact-limit',()=>original('artifact','a'.repeat(8192)))
for(const [i,character] of ['é','中','🌞'].entries()){
 for(let n=1;n<Buffer.byteLength(character);n++) it('control:split-'+(i+2)+'-'+n,()=>original('artifact','a'.repeat(8192-n)+character+'b',8192-n))
}
it('control:full-scalar',()=>original('artifact','a'.repeat(8189)+'中'+'z',8192))
