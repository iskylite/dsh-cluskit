import {createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {checkedPreview,previewScope} from '../packages/plugin-ops-ui/client/receipt-preview.tsx'
import {receiptText} from '../packages/plugin-rsi-eval/src/receipt-preview.ts'
import type {DockReceipt} from '../packages/plugin-ops-ui/src/dock-contract.ts'
import type {DockBase} from '../packages/plugin-ops-ui/client/dock-pages.tsx'
const id='accepted',sha256='b'.repeat(64)
const base={acceptanceId:id,bindingRevision:1,generation:2,sha256}
const ref={...base,kind:'report' as const,reportId:'ready',runId:'run'}
const row:DockReceipt={id,kind:'acceptance',at:1,status:'accepted',label:'成果验收',sha256,previewRef:ref}

it.each(['missing','changed','wrong kind','wrong acceptance','unknown','extra path','stale binding','generation','owner','quarantine','rejected','detached','stopped','changing','offline'])('hides the entire preview action for %s',reason=>{
 const item={id:'t',status:'completed',controlIntent:'run',accepted:true,revision:1,controlRevision:1}
 const data={items:[item],policy:{},assistantSessionId:'s',assistantId:'owner',bindingRevision:1,recovery:{generation:2,quarantined:false}}
 const snapshot={current:'s',phase:'ready',data}
 const controller=new AbortController()
 const b={target:{sessionId:'s',taskId:'t'},assistantStore:{snapshot:()=>snapshot},visible:true,signal:controller.signal} as unknown as DockBase
 const r=structuredClone(row),scope=()=>previewScope({b,row:r})
 expect(scope()).not.toBeNull()
 if(reason==='missing')delete r.previewRef
 if(reason==='changed')r.sha256='a'.repeat(64)
 if(reason==='wrong kind')r.kind='publication'
 if(reason==='wrong acceptance')r.id='other'
 if(reason==='unknown')r.status='unknown'
 if(reason==='extra path')Object.assign(r.previewRef!,{path:'other'})
 if(reason==='stale binding')data.bindingRevision++
 if(reason==='generation')data.recovery.generation++
 if(reason==='owner')snapshot.current='other'
 if(reason==='quarantine')data.recovery.quarantined=true
 if(reason==='rejected')item.accepted=false
 if(reason==='detached')controller.abort()
 if(reason==='stopped')item.controlIntent='stop'
 if(reason==='changing')b.synchronizing=true
 if(reason==='offline')snapshot.phase='disconnected'
 expect(scope()).toBeNull()
})

it.each(['核对完成','a'.repeat(8192),'a'.repeat(8189)+'📍','中'.repeat(3000)])('renders only a real owner UTF-8 prefix, with its full digest and byte lengths %#',text=>{
 const bytes=Buffer.from(text),sha=createHash('sha256').update(bytes).digest('hex')
 const original=receiptText(bytes,sha,'artifact'),source={...base,sha256:sha,kind:'artifact' as const,publicationId:'p',artifactId:'a'}
 expect(checkedPreview(original,source)).toEqual(original)
 expect(original.previewBytes).toBeLessThanOrEqual(8192)
 expect(original.sizeBytes).toBe(bytes.length)
 expect(original.truncated).toBe(bytes.length>8192)
 expect(original.text).toBe(bytes.subarray(0,original.previewBytes).toString('utf8'))
 for(const extra of [{status:'unknown'},{sha256},{text:'\ud800',previewBytes:3},{truncated:!original.truncated},{previewBytes:original.previewBytes+1},
  {text:'中'.repeat(3000),previewBytes:9000,sizeBytes:9000,truncated:false}])expect(checkedPreview({...original,...extra},source)).toBeNull()
})

it.each(['artifact','report'] as const)('reconstructs %s via bounded pages without dropping UTF-8 and refuses a mismatched tail',kind=>{
 const long='中'.repeat(2990)+'📍'.repeat(1700)+'尾'
 const bytes=Buffer.from(kind==='report'?JSON.stringify({kind:'ready',summary:long}):long)
 const sha=createHash('sha256').update(bytes).digest('hex')
 const source=kind==='report'?{...ref,sha256:sha}:{...base,kind,sha256:sha,publicationId:'p',artifactId:'a'}
 let offset=0,whole=''
 do{
  const page=receiptText(bytes,sha,kind,offset)
  expect(checkedPreview(page,source,offset)).toEqual(page)
  expect(page.previewBytes).toBeLessThanOrEqual(8192)
  if(offset){
   expect(checkedPreview(page,source)).toBeNull()
   for(const extra of [{offset:offset+1},{sha256:'a'.repeat(64)},{text:'',previewBytes:0},{truncated:!page.truncated}])
    expect(checkedPreview({...page,...extra},source,offset)).toBeNull()
  }
  whole+=page.text;offset+=page.previewBytes
  if(!page.truncated)break
 }while(offset<bytes.length)
 expect(Buffer.from(whole)).toEqual(bytes)
 expect(offset).toBe(bytes.length)
 expect(()=>receiptText(bytes,sha,kind,offset)).toThrow('receipt_preview_unavailable')
})

it('checks the whole original on later pages too and can step past more than one short UTF-8 boundary',()=>{
 const bytes=Buffer.from('测'.repeat(9100)),sha=createHash('sha256').update(bytes).digest('hex')
 const parts=[0,8190,16380,24570].map(start=>receiptText(bytes,sha,'artifact',start).text)
 expect(Buffer.from(parts.join(''))).toEqual(bytes)
 for(const s of ['<unsafe>'+bytes.toString(),bytes.toString()+'<unsafe>']){
  const raw=Buffer.from(s)
  expect(()=>receiptText(raw,createHash('sha256').update(raw).digest('hex'),'artifact',8190)).toThrow('receipt_preview_unavailable')
 }
})

it('separates canonical UTF-8 download chunks from ordinary preview pages',()=>{
 const limit=256*1024,bytes=Buffer.from('a'.repeat(limit-2)+'末尾')
 const sha256=createHash('sha256').update(bytes).digest('hex')
 const selection={...base,kind:'artifact' as const,artifactId:'art',publicationId:'pub',sha256}
 const preview=receiptText(bytes,sha256,'artifact')
 expect(preview.previewBytes).toBe(8192)
 expect(checkedPreview(preview,selection,0,true)).toBeNull()
 const first=receiptText(bytes,sha256,'artifact',0,true)
 expect(first.previewBytes).toBe(limit-2)
 expect(checkedPreview(first,selection)).toBeNull()
 expect(checkedPreview(first,selection,0,true)).toEqual(first)
 const tail=receiptText(bytes,sha256,'artifact',first.previewBytes,true)
 expect(checkedPreview(tail,selection,first.previewBytes,true)?.text).toBe('末尾')
 expect(Buffer.from(first.text+tail.text).equals(bytes)).toBe(true)
 expect(()=>receiptText(bytes,sha256,'artifact',8192,true)).toThrow('receipt_preview_unavailable')
 expect(()=>receiptText(Buffer.concat([bytes,Buffer.from('/denied')]),sha256,'artifact',0,true)).toThrow('receipt_preview_unavailable')
})
