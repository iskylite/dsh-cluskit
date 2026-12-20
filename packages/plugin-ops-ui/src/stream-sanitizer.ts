import {assertNoCredentials,assertPortableExperience} from '@cluskit/plugin-ops-store'

export const publicReplyHeader='PUBLIC_REPLY\n'

// Guard private host identifiers and internal channels, not generic language,
// punctuation or JSON syntax. Model text is a conversation, never an operation
// receipt: only a typed proposal + the ledger may change task state.
// V2 Patch 2: Do NOT reject generic hardware/node UUIDs in user-facing output.
// Redact credential field values inline instead of blanking whole replies.
const privateFields=/PUBLIC_REPLY|assistant[_/](?:router|worker)|cluskit-(?:router|worker)|<\/?(?:think|reasoning|tool)|(?:querySnapshotId|snapshotId|inputId|taskId|materialId|sessionId|attemptId|epochId|ownerEpoch|batchId|requestKey|controlIntent|pendingQuestions|priorOwnership|expected(?:Control)?Revision|tool_calls|reasoning_content|frozenBatch|executionSessionId|bindingRevision|policyRevision|materialIds)["']?[:=]/iu

export function redactCredentials(text:string){
 return text
  .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu,'$1[REDACTED]')
  .replace(/((?:password|passwd|secret|token|api[_-]?key|private[_-]?key|authorization|cookie|密码|口令|令牌|密钥|凭据)["']?\s*(?:是|为|[:=])\s*)["']?[^\s"',;}\]]+["']?/giu,'$1[REDACTED]')
  .replace(/([a-z][a-z0-9+.-]*:\/\/[^:\s/]+:)[^@\s/]+@/giu,'$1[REDACTED]@')
}

export function conversationText(text:string,maxBytes=256*1024){
 if(!text.trim()||text.includes('\0')||Buffer.byteLength(text)>maxBytes)return false
 const normalized=text.normalize('NFKC').replace(/[\p{Cf}]/gu,'')
 const compact=normalized.replace(/[\s*]/gu,'')
 if(privateFields.test(compact)||/(?:密码|口令|令牌|密钥|凭据|token|secret|password|api[_-]?key)["']?\s*(?:是|为|[:=])\s*(?!\[REDACTED\])\S/iu.test(normalized))return false
 try{assertNoCredentials(normalized);return true}catch{return false}
}

// Do not apply the owner-facing display exception to an outbound file,
// persisted report, or speculative streaming preview.
export function guardedMaterialText(text:string,maxBytes=256*1024){
 if(!conversationText(text,maxBytes))return false
 try{assertPortableExperience(text);return true}catch{return false}
}

// Compute how many trailing characters must be held back so a secret, internal
// identifier, tag, or proposal payload split across chunks is caught before emission.
function holdbackLength(unemitted:string,fullBody:string){
 if(!unemitted)return 0
 // Hold back incomplete proposal-like JSON object or quoted key-value prefix before checking.
 const trimmed=fullBody.trimStart()
 if(trimmed.startsWith('{')&&trimmed.length<96&&!/[}\n]/u.test(trimmed))return unemitted.length
 const patterns=[
  /<\/?[a-zA-Z_]{0,16}$/u,
  /[a-zA-Z_][a-zA-Z0-9_/-]{0,48}(?:["']?\s*[:=]\s*[^\n]{0,36})?$/u,
  /(?:Bearer\s+|密码|口令|令牌|密钥|凭据)[^\n]{0,48}$/iu,
  /["'][a-zA-Z0-9_/-]{0,48}$/u,
 ]
 let hold=0
 for(const pattern of patterns){
  const match=unemitted.match(pattern)
  if(match&&match[0].length>hold)hold=match[0].length
 }
 return Math.min(hold,unemitted.length)
}

// Resolve only a leading private channel. Later tags remain forbidden by conversationText.
function publicStart(raw:string,onThinking?:()=>void){
 let start=0
 for(;;){
  const rest=raw.slice(start).trimStart()
  start=raw.length-rest.length
  if(rest.length<7&&'<think>'.startsWith(rest.toLowerCase()))return -1
  if(!/^<think>/iu.test(rest))return start
  onThinking?.()
  const end=rest.search(/<\/think>/iu)
  if(end<0||/<think>/iu.test(rest.slice(7,end)))return -1
  start+=end+8
 }
}

export function stripLeadingThoughts(text:string){
 const start=publicStart(text)
 return start<0?'':text.slice(start)
}

export interface StreamChannel {thinking?():void;handoff?():void;append(text:string):void;finish():void;cancel():void}

/** Incrementally sanitizes streamed model text deltas with a small trailing
 * holdback for split identifiers/credentials/tags, supporting Markdown & code. */
export function createStreamSanitizer(options:{
 stripPublicHeader?:boolean
 requirePublicHeader?:boolean
 onThinking?:()=>void
 maxBytes?:number
 onEmit:(delta:string)=>void
 onCancel:()=>void
}){
 const maxBytes=options.maxBytes??256*1024
 const maxRaw=Math.max(maxBytes*2,512*1024)
 const stripHeader=options.requirePublicHeader||options.stripPublicHeader
 let raw='',bodyStart=0,headerResolved=false,emitted=0,cancelled=false,thinking=false
 function markThinking(){
  if(!thinking)options.onThinking?.()
  thinking=true
 }

 function cancel(){
  if(cancelled)return
  cancelled=true
  options.onCancel()
 }

 function push(delta:string){
  if(cancelled||!delta)return
  raw+=delta
  const headerAllowance=stripHeader?publicReplyHeader.length:0
  if(!headerResolved){
   if(raw.length>maxRaw+headerAllowance)return cancel()
   bodyStart=publicStart(raw,markThinking)
   if(bodyStart<0)return
   if(raw.length-bodyStart>maxBytes+headerAllowance)return cancel()
   if(stripHeader){
    const prefix=raw.slice(bodyStart)
    if(publicReplyHeader.startsWith(prefix))return
    if(prefix.startsWith(publicReplyHeader))bodyStart+=publicReplyHeader.length
    else if(options.requirePublicHeader)return
   }
   headerResolved=true
  }else if(raw.length-bodyStart>maxBytes+headerAllowance){
   return cancel()
  }
  if(!emitted)bodyStart=raw.length-raw.slice(bodyStart).trimStart().length
  const currentBody=raw.slice(bodyStart)
  if(!currentBody)return
  // Immediate check on the full accumulated body: reject as soon as any forbidden token forms.
  if(currentBody.trim()&&!conversationText(currentBody,maxBytes))return cancel()
  const pending=currentBody.slice(emitted)
  if(!pending)return
  const hold=holdbackLength(pending,currentBody)
  const safeEnd=currentBody.length-hold
  if(safeEnd<=emitted)return
  const nextChunk=currentBody.slice(emitted,safeEnd)
  const candidate=currentBody.slice(0,safeEnd)
  if(!candidate.trim()){
   // Wait until non-whitespace content arrives so empty whitespace isn't emitted alone.
   return
  }
  if(!conversationText(candidate,maxBytes))return cancel()
  emitted=safeEnd
  options.onEmit(nextChunk)
 }

 function flushSafe(){
  if(cancelled||!headerResolved)return
  const currentBody=raw.slice(bodyStart)
  if(currentBody.length<=emitted)return
  if(!currentBody.trim()||!conversationText(currentBody,maxBytes))return cancel()
  const tail=currentBody.slice(emitted)
  emitted=currentBody.length
  if(tail)options.onEmit(tail)
 }

 return {
  push,
  flushSafe,
  cancel,
  get raw(){return raw},
  get body(){return headerResolved?raw.slice(bodyStart).trim():''},
  get emitted(){return emitted},
  get cancelled(){return cancelled},
 }
}

/** Extracts incremental string deltas for target top-level JSON string keys
 * (e.g. "summary" or "prompt") from streamed tool-call arguments. */
export function createJsonFieldExtractor(options:{
 targetKeys:readonly string[]
 onField:(key:string)=>void
 onDelta:(key:string,text:string)=>void
 onKeyValue?:(key:string,value:string)=>void
}){
 type Mode=
  | 'root_expect_open'
  | 'root_expect_key_or_end'
  | 'key_string'
  | 'key_escape'
  | 'key_unicode'
  | 'expect_colon'
  | 'expect_value'
  | 'target_string'
  | 'target_escape'
  | 'target_unicode'
  | 'capture_string'
  | 'capture_escape'
  | 'capture_unicode'
  | 'skip_string'
  | 'skip_escape'
  | 'skip_primitive'
  | 'skip_nested'
  | 'done'
 let mode:Mode='root_expect_open'
 let currentKey='',unicodeBuf='',captured='',nestedDepth=0,inNestedStr=false,inNestedEsc=false
 const targets=new Set(options.targetKeys)
 const keySet=new Set([...options.targetKeys,'kind','publicStage'])

 function decodeEscape(ch:string,nextMode:Mode,emit:(text:string)=>void){
  switch(ch){
   case '"': emit('"'); mode=nextMode; return
   case '\\': emit('\\'); mode=nextMode; return
   case '/': emit('/'); mode=nextMode; return
   case 'b': emit('\b'); mode=nextMode; return
   case 'f': emit('\f'); mode=nextMode; return
   case 'n': emit('\n'); mode=nextMode; return
   case 'r': emit('\r'); mode=nextMode; return
   case 't': emit('\t'); mode=nextMode; return
   case 'u': unicodeBuf=''; return
   default: mode='done'; return
  }
 }

 function push(chunk:string){
  for(let i=0;i<chunk.length;i++){
   if(mode==='done')return
   const ch=chunk[i]!
   switch(mode){
    case 'root_expect_open':
     if(/\s/u.test(ch))continue
     if(ch==='{')mode='root_expect_key_or_end'
     else mode='done'
     break
    case 'root_expect_key_or_end':
     if(/\s|,/u.test(ch))continue
     if(ch==='"'){currentKey='';mode='key_string'}
     else if(ch==='}')mode='done'
     else mode='done'
     break
    case 'key_string':
     if(ch==='"')mode='expect_colon'
     else if(ch==='\\')mode='key_escape'
     else currentKey+=ch
     break
    case 'key_escape':
     if(ch==='u'){unicodeBuf='';mode='key_unicode'}
     else decodeEscape(ch,'key_string',s=>{currentKey+=s})
     break
    case 'key_unicode':
     unicodeBuf+=ch
     if(unicodeBuf.length===4){
      const code=Number.parseInt(unicodeBuf,16)
      if(Number.isNaN(code)){mode='done';break}
      currentKey+=String.fromCharCode(code)
      mode='key_string'
     }
     break
    case 'expect_colon':
     if(/\s/u.test(ch))continue
     if(ch===':')mode='expect_value'
     else mode='done'
     break
    case 'expect_value':
     if(/\s/u.test(ch))continue
     if(ch==='"'){
      if(targets.has(currentKey)){options.onField(currentKey);mode='target_string'}
      else if(keySet.has(currentKey)){captured='';mode='capture_string'}
      else mode='skip_string'
     }else if(ch==='{'||ch==='['){
      nestedDepth=1;inNestedStr=false;inNestedEsc=false;mode='skip_nested'
     }else{
      mode='skip_primitive'
     }
     break
    case 'target_string':
     if(ch==='"')mode='root_expect_key_or_end'
     else if(ch==='\\')mode='target_escape'
     else options.onDelta(currentKey,ch)
     break
    case 'target_escape':
     if(ch==='u'){unicodeBuf='';mode='target_unicode'}
     else decodeEscape(ch,'target_string',s=>options.onDelta(currentKey,s))
     break
    case 'target_unicode':
     unicodeBuf+=ch
     if(unicodeBuf.length===4){
      const code=Number.parseInt(unicodeBuf,16)
      if(Number.isNaN(code)){mode='done';break}
      options.onDelta(currentKey,String.fromCharCode(code))
      mode='target_string'
     }
     break
    case 'capture_string':
     if(ch==='"'){options.onKeyValue?.(currentKey,captured);mode='root_expect_key_or_end'}
     else if(ch==='\\')mode='capture_escape'
     else captured+=ch
     break
    case 'capture_escape':
     if(ch==='u'){unicodeBuf='';mode='capture_unicode'}
     else decodeEscape(ch,'capture_string',s=>{captured+=s})
     break
    case 'capture_unicode':
     unicodeBuf+=ch
     if(unicodeBuf.length===4){
      const code=Number.parseInt(unicodeBuf,16)
      if(Number.isNaN(code)){mode='done';break}
      captured+=String.fromCharCode(code)
      mode='capture_string'
     }
     break
    case 'skip_string':
     if(ch==='"')mode='root_expect_key_or_end'
     else if(ch==='\\')mode='skip_escape'
     break
    case 'skip_escape':
     mode='skip_string'
     break
    case 'skip_primitive':
     if(ch===',')mode='root_expect_key_or_end'
     else if(ch==='}')mode='done'
     break
    case 'skip_nested':
     if(inNestedStr){
      if(inNestedEsc)inNestedEsc=false
      else if(ch==='\\')inNestedEsc=true
      else if(ch==='"')inNestedStr=false
     }else{
      if(ch==='"')inNestedStr=true
      else if(ch==='{'||ch==='[')nestedDepth++
      else if(ch==='}'||ch===']'){nestedDepth--;if(nestedDepth===0)mode='root_expect_key_or_end'}
     }
     break
   }
  }
 }
 return {push}
}
