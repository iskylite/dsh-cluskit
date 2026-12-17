import {expect,it,vi} from 'vitest'
import {assertNoCredentials,type AssistantInput} from '@cluskit/plugin-ops-store'
import {parseRouterProposal} from '../packages/plugin-ops-ui/src/assistant-router.ts'
import {canPreview,conversationText,guardedMaterialText,observePublicReply} from '../packages/plugin-ops-ui/src/assistant-public-reply.ts'
import {createJsonFieldExtractor} from '../packages/plugin-ops-ui/src/stream-sanitizer.ts'

const input:AssistantInput={inputId:'i',admissionId:'a',triggerId:'t',sessionId:'s',content:'你好',state:'pending_route',materialIds:[],priorOwnership:[],createdAt:0}
it('enables streaming for single inputs including task references and operational queries while blocking batch/supplement inputs',()=>{
 for(const content of ['你好','什么是 RDMA？','你能做什么？','你好，帮我查询任务','解释 RDMA，再帮我排查节点'])expect(canPreview([{...input,content}],false)).toBe(true)
 expect(canPreview([{...input,referenceTaskId:'t'}],true)).toBe(true)
 expect(canPreview([{...input,materialIds:['m']}],false)).toBe(true)
 for(const items of [[input,input],[{...input,taskId:'t'}],[{...input,parentInputId:'p'}]])expect(canPreview(items,false)).toBe(false)
})

function observe(){
 type Args=Parameters<typeof observePublicReply>
 let send!:(event:unknown)=>void
 const off=vi.fn()
 const ctx={on(name:string,cb:typeof send){expect(name).toBe('agent/assistant-stream');send=cb;return off}} as unknown as Args[0]
 const agent={} as Args[1],channel={thinking:vi.fn(),handoff:vi.fn(),append:vi.fn(),finish:vi.fn(),cancel:vi.fn()}
 const preview=observePublicReply(ctx,agent,true,()=>channel)
 let index=0
 const start=()=>send({agent,frame:{type:'start',attemptId:'private'}})
 const chunk=(value:object,position=index++,source=agent)=>send({agent:source,frame:{type:'chunk',attemptId:'private',index:position,chunk:value}})
 const text=(text:string)=>chunk({type:'text-delta',text})
 start()
 return {start,preview,channel,off,chunk,text}
}

it('streams validated incremental deltas before finish (only with PUBLIC_REPLY header) and supports Markdown',()=>{
 const {preview,channel,chunk,text,off}=observe()
 chunk({type:'text-delta',text:'PUBLIC_REPLY\n其他来源。'},0,{} as Parameters<typeof observePublicReply>[1])
 chunk({type:'reasoning-delta',text:'private'})
 text('PUBLIC_');text('REPLY\n你')
 expect(channel.append.mock.calls.map(c=>c[0]).join('')).toBe('你')
 text('好！还有')
 expect(channel.append.mock.calls.map(c=>c[0]).join('')).toBe('你好！还有')
 chunk({type:'text-delta',text:'重复。'},3)
 text('什么问题？\n```ts\nconst ok = true\n```')
 expect(channel.append.mock.calls.map(c=>c[0]).join('')).toBe('你好！还有什么问题？\n```ts\nconst ok = true\n```')
 expect(preview.read('PUBLIC_REPLY\n你好！还有什么问题？\n```ts\nconst ok = true\n```')).toEqual({
  reply:'你好！还有什么问题？\n```ts\nconst ok = true\n```',streamed:true,
 })
 expect(channel.finish).not.toHaveBeenCalled()
 preview.finish();preview[Symbol.dispose]()
 expect(channel.finish).toHaveBeenCalledOnce()
 expect(channel.cancel).not.toHaveBeenCalled()
 expect(off).toHaveBeenCalledOnce()
})

it.each(['{"password":"hidden"}','inputId: x。','assistant_router_propose。','<think>推理。','password=hidden。','内部会话 cluskit-router-abc。'])('rejects unsafe text split across chunks and at durable validation (%s)',value=>{
 const {preview,channel,text}=observe()
 text('PUBLIC_REPLY\n')
 for(const c of value)text(c)
 const emitted=channel.append.mock.calls.map(c=>String(c[0])).join('')
 expect(emitted).not.toMatch(/password|hidden|inputId|assistant_router|<think>|cluskit-router/iu)
 if(emitted)expect(channel.cancel).toHaveBeenCalled()
 expect(conversationText(value)).toBe(false)
 preview[Symbol.dispose]()
})

it.each(['tool','gap','retry','mismatch','error','shutdown'])('withdraws on %s without any late output',mode=>{
 const {preview,channel,chunk,text,start}=observe()
 text('PUBLIC_REPLY\n你好！')
 if(mode==='tool')chunk({type:'tool-call-delta',argumentsDelta:'hidden'})
 if(mode==='gap')chunk({type:'text-delta',text:'跳号。'},4)
 if(mode==='retry')start()
 if(mode==='mismatch')expect(preview.read('PUBLIC_REPLY\n其他内容。').streamed).toBe(false)
 if(mode==='error')chunk({type:'finish',reason:{kind:'error'}})
 if(mode==='shutdown')preview[Symbol.dispose]()
 text('迟到。')
 expect(channel.cancel).toHaveBeenCalledOnce()
 expect(channel.finish).not.toHaveBeenCalled()
 expect(channel.append.mock.calls).toEqual([['你好！']])
 preview[Symbol.dispose]()
})

it('hands off reasoning without publishing unmarked router transitions',()=>{
 const {preview,channel,chunk,text}=observe()
 chunk({type:'block-start',blockType:'reasoning'})
 chunk({type:'reasoning-delta',text:'private'})
 text('普通回复文本。')
 expect(channel.thinking.mock.calls).toEqual([[]])
 expect(channel.append).not.toHaveBeenCalled()
 chunk({type:'tool-call-delta',name:'assistant_router_propose',argumentsDelta:'{}'})
 text('PUBLIC_REPLY\n后续内容。')
 preview.handoff();preview[Symbol.dispose]()
 expect(channel.handoff).toHaveBeenCalledOnce()
 expect(channel.append).not.toHaveBeenCalled()
})

it('extracts incremental summary deltas from streamed tool arguments across escapes and chunk splits',()=>{
 const emitted:string[]=[],kinds:string[]=[]
 const extractor=createJsonFieldExtractor({
  targetKeys:['summary','prompt'],
  onField:()=>{},
  onKeyValue:(k,v)=>{if(k==='kind')kinds.push(v)},
  onDelta:(_k,t)=>{emitted.push(t)},
 })
 const json='{"requestKey":"r1","kind":"ready","summary":"第一行\\n第二行 \\"引文\\" \\u4e2d\\u6587"}'
 for(let i=0;i<json.length;i+=3)extractor.push(json.slice(i,i+3))
 expect(kinds).toEqual(['ready'])
 expect(emitted.join('')).toBe('第一行\n第二行 "引文" 中文')
})

it.each(['{"reply":"未完成。"}','已批准作业。','我已成功执行。','completed 的意思是结束了。','“已完成”表示一件事已经结束。'])('accepts ordinary examples without treating words as a business receipt: %s',value=>{
 expect(conversationText(value)).toBe(true)
 for(const kind of ['reply','clarify']){
  const decision=parseRouterProposal(JSON.stringify({decisions:[{inputId:'i',intents:[{kind,quote:'你好',reply:value}]}]}),['i'],[input])
  expect(decision).toEqual([{inputId:'i',intents:[{kind,quote:'你好',reply:value}]}])
 }
})

it.each(['127.0.0.1 是回环地址。','IPv6 示例 ::1','/tmp 是临时目录。','{"path":"/tmp/test","node":"192.0.2.1"}'])('permits owner-visible technical examples, not material export: %s',text=>{
 expect(conversationText(text)).toBe(true)
 expect(guardedMaterialText(text)).toBe(false)
 expect(parseRouterProposal(JSON.stringify({decisions:[{inputId:'i',intents:[{kind:'reply',quote:'解释',reply:text}]}]}),['i'])[0]?.intents?.[0]?.reply).toBe(text)
})
it.each(['Bearer placeholder','passwd: example','api_key%3Aplaceholder','{"password":"example"}'])('keeps credentials out of both scopes: %s',value=>{
 expect(()=>assertNoCredentials(value)).toThrow('rsi_invalid_or_sensitive_text')
 expect(conversationText(value)).toBe(false)
 expect(guardedMaterialText(value)).toBe(false)
})

it.each(['Internal analysis of the request', '裸文本', '', ' PUBLIC_REPLY\n正文', '{"reply":1}'])('rejects unmarked terminal text: %s',raw=>{
 const {preview,channel,text}=observe()
 text(raw)
 expect(preview.read(raw)).toEqual({reply:'',streamed:false})
 expect(channel.append).not.toHaveBeenCalled()
 preview[Symbol.dispose]()
})
