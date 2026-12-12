import {redactContextText} from './context-selection.ts'

function deny():never{throw Error('receipt_preview_unavailable')}

// A slash in prose is ambiguous. Accept only complete measurement/coverage
// lines, never a matching substring in a path, URL or unrelated field.
function measurement(line:string){
 if(line==='GB/s'||/^(?:带宽(?:[：:][ \t]?|[ \t]+))?(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?[ \t]+GB\/s$/u.test(line))return true
 const ratio=/^(?:(?:已完成|合格)[ \t]+)?(0|[1-9]\d{0,5})\/([1-9]\d{0,5})$/u.exec(line)
 return !!ratio&&Number(ratio[1])<=Number(ratio[2])
}

function checkContent(text:string){
 if(redactContextText(text)!==text||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Cs}\u2028\u2029<>\\／＼∕⁄]|\r(?!\n)/u.test(text)||
    /\b(?:request[_-]?key|credential|private[_-]?key|access[_ -]?token)\b/iu.test(text)||
    /&(?:#|[a-z])|%[0-9a-f]{2}|(?:^|[^\p{L}\p{N}_])\.[\p{L}\p{N}_.-]|(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*:/iu.test(text))deny()
 if(text.includes('/')){
  // Walk the whole document without materializing an array of all lines.
  for(let start=0;start<text.length;){
   const next=text.indexOf('\n',start),end=next<0?text.length:next
   const line=text.slice(start,text[end-1]==='\r'?end-1:end)
   // Allow only standalone status lines between metrics, not arbitrary labels,
   // continuation text or unrecognized values beyond the preview boundary.
   if(line.includes('/')?!measurement(line):!/^(?:测试成功|结果正常|运行正常|实测完毕)$/u.test(line))deny()
   start=end+1
  }
 }
}

// Check the complete verified original before slicing. TaskRuntime.storeResult
// persists JSON.stringify(report); comparing that serialization rejects duplicate
// keys and non-producer escapes. The decoded summary is for policy checks only.
export function receiptText(bytes:Buffer,sha256:string,kind:'report'|'artifact',offset=0,download=false){
 try{
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  if(!Buffer.from(text).equals(bytes))deny()
  if(kind==='report'){
   if(bytes.length>24576)deny()
   const value=JSON.parse(text)
   if(value?.kind!=='ready'||typeof value.summary!=='string'||!value.summary.trim()||
      Object.keys(value).length!==2||Buffer.byteLength(value.summary)>16384||
      JSON.stringify(value)!==text||redactContextText(text)!==text)deny()
   checkContent(value.summary)
  }else if(kind==='artifact')checkContent(text)
  else deny()
  // Reproduce the canonical UTF-8 page boundaries, not arbitrary byte ranges.
  // The reader has already revalidated the complete frozen item in one readTx.
  if(!Number.isSafeInteger(offset)||offset<0||offset>=bytes.length)return deny()
  // Download is explicit and server-sized. A 10 MiB ASCII original needs
  // 40 full rechecks, not 1280. No caller-specified ranges or cached grant.
  const limit=download===true?256*1024:8192
  let start=0
  for(;;){
   let end=Math.min(bytes.length,start+limit)
   while(end<bytes.length&&(bytes[end]!&0xc0)===0x80)end--
   if(start===offset)return {text:bytes.subarray(start,end).toString('utf8'),sha256,sizeBytes:bytes.length,
    previewBytes:end-start,truncated:end<bytes.length,...offset?{offset}:{}}
   if(end>offset)return deny()
   start=end
  }
 }catch{return deny()}
}
