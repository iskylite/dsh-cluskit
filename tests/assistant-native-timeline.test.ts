import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {LiveReplies,replyPositions,replaySiblings,type PublicStream} from '../packages/plugin-ops-ui/client/assistant-live.ts'
import {assistantRowKey,installNativeAssistantTimeline} from '../packages/plugin-ops-ui/client/assistant-timeline.ts'

const from=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
const dsh=createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json'))
const base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(from.resolve(name)).href) as Promise<any>
const entry=(seq:number,type:string,data:unknown,extra:object={})=>({type:'event',event:{seq,time:1700000000000+seq,type,data,...extra}})
const projection=(seq:number,kind='input',messageId='input-1',content='原始输入')=>entry(seq,'plugin:cluskit/assistant-output',{
 projectionId:`projection-${seq}`,messageId,inputId:'input-1',kind,content,
},{ignorable:true})

async function fixture(){
 const {Context}=await import(pathToFileURL(base.resolve('@deepseek-ai/cordis')).href)
 const ctx=new Context()
 const {ConversationEventRegistry}=await load('@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/event-registry.ts')
 const {ConversationNodeAssembler}=await load('@deepseek-ai/dsh-client-ui-conversation/src/client/conversation/assembler.ts')
 const {chatViewDefinition}=await load('@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts')
 const {processGroupDefinition}=await load('@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/process-groups.ts')
 const events=new ConversationEventRegistry(ctx)
 ctx.provide('uiConversation',{events})
 const dispose=installNativeAssistantTimeline(ctx)
 const engine=()=>new ConversationNodeAssembler(events,{entries:()=>[chatViewDefinition]},
  {entries:()=>[processGroupDefinition],forTarget:(target:string)=>target==='chat'?processGroupDefinition:undefined})
 const assembled=(inputs:any[])=>{
  const assembler=engine();assembler.replaceWindow(inputs,false);assembler.activateTarget('chat')
  return {assembler,snapshot:assembler.snapshot('chat')}
 }
 return {ctx,events,dispose,engine,assembled}
}

it('uses native registry, assembler, and chat view without inventing Turns, usage, or actionable native message identities',async()=>{
 const f=await fixture()
 try{
  expect(f.events.forEvent('plugin:cluskit/assistant-output').size).toBe(1)
  expect(f.events.forEvent('user/message').size).toBe(0)
  expect(f.events.forEvent('assistant/message').size).toBe(0)
  const originals=[projection(4),projection(9,'reply','reply-1','**已受理**\n\n继续检查。')]
  const before=structuredClone(originals),{assembler,snapshot}=f.assembled(originals)
  expect(originals).toEqual(before)
  expect(snapshot.order).toHaveLength(2)
  const [user,reply]=snapshot.order.map((key:string)=>snapshot.nodes.get(key))
  expect(user).toMatchObject({kind:'user',id:'input-1',anchorSeq:4,location:{kind:'session'},data:{
   kind:'user',seq:4,time:1700000000004,content:[{type:'text',text:'原始输入'}],source:{kind:'plugin:cluskit/assistant-output',inputId:'input-1'},
  }})
  expect(user.data).not.toHaveProperty('messageId') // Native renderer requires it before registering edit/fork actions.
  expect(reply).toMatchObject({kind:'assistant-step',id:'reply-1',anchorSeq:9,location:{kind:'session'},data:{
   status:'settled',turn:0,step:0,blocks:[{kind:'text',text:'**已受理**\n\n继续检查。'}],time:1700000000009,
  }})
  for(const key of ['usage','finalNode','requestConfig','providerMetadata','timing'])expect(reply.data).not.toHaveProperty(key)
  expect(snapshot.timeline.turnOrder).toEqual([]);expect(snapshot.timeline.turns.size).toBe(0)
  expect(snapshot.navigation.items()).toEqual([])
  expect(snapshot.locations.getTurn(0)).toEqual([]);expect(snapshot.locations.getStep(0,0)).toEqual([])
  expect(snapshot.nodes.turnDataSource(0,'assistant-step').getSnapshot()).toEqual([])
  expect(snapshot.nodes.processSource(reply.key).getSnapshot()).toBeUndefined()
  expect(snapshot.legacy.partial).toBeNull();expect(snapshot.legacy.runningCalls).toEqual([])
  expect(snapshot.legacy.turnTimings.size).toBe(0);expect(snapshot.legacy.turnEnds.size).toBe(0)
  expect(snapshot.legacy.nodes.map((n:any)=>n.kind)).toEqual(['user'])
  expect(assembler.openTurn()).toBeUndefined()
  expect(assembler.grouped('chat').entries).toEqual(snapshot.order.map((key:string)=>({kind:'node',key})))
  // Native chat has no Turn-tail contribution or billing data for these session-level rows.
  expect(snapshot.nodes.values().map((n:any)=>n.kind)).toEqual(['user','assistant-step'])
 }finally{await f.ctx.fiber.dispose()}
})

it('renders a typed owner-command reply without manufacturing a user input or native Turn',async()=>{
 const f=await fixture()
 try{
  const record=entry(3,'plugin:cluskit/assistant-output',{projectionId:'typed-command-projection',messageId:'typed-command-reply',inputId:null,ownerCommandId:'owner-command-1',kind:'reply',content:'已保存本次结构化基准预演。'},{ignorable:true})
  const {snapshot}=f.assembled([record])
  expect(snapshot.nodes.values()).toHaveLength(1)
  expect(snapshot.nodes.values()[0]).toMatchObject({kind:'assistant-step',data:{blocks:[{kind:'text',text:'已保存本次结构化基准预演。'}]}})
  expect(snapshot.timeline.turnOrder).toEqual([])
  const invalid=entry(4,'plugin:cluskit/assistant-output',{projectionId:'invalid-command',messageId:'invalid-command',inputId:null,ownerCommandId:'owner-command-1',kind:'input',content:'不能伪造原始输入'},{ignorable:true})
  expect(f.assembled([invalid]).snapshot.order).toEqual([])
 }finally{await f.ctx.fiber.dispose()}
})

it('deduplicates by fixed message ID across live tail, older-page prepend, and full reload without changing first durable seq/time/content',async()=>{
 const f=await fixture()
 try{
  const {assembler,snapshot}=f.assembled([projection(10,'input','stable','原始')])
  const key=snapshot.order[0]
  assembler.append(projection(11,'reply','stable','冲突重放'));assembler.flush()
  expect(assembler.snapshot('chat').order).toEqual([key])
  expect(assembler.snapshot('chat').nodes.get(key)).toMatchObject({kind:'user',anchorSeq:10,data:{seq:10,time:1700000000010,content:[{type:'text',text:'原始'}]}})
  // Loading the actual earlier durable record chooses it, not the latest loaded duplicate.
  assembler.prepend([projection(3,'input','stable','更早的持久原文')],false);assembler.flush()
  expect(assembler.snapshot('chat').order).toEqual([key])
  expect(assembler.snapshot('chat').nodes.get(key)).toMatchObject({anchorSeq:3,data:{seq:3,time:1700000000003,content:[{type:'text',text:'更早的持久原文'}]}})
  const reloaded=f.assembled([projection(11,'reply','stable','冲突重放'),projection(3,'input','stable','更早的持久原文'),projection(10,'input','stable','原始')]).snapshot
  expect(reloaded.order).toEqual([key]);expect(reloaded.nodes.get(key)).toEqual(assembler.snapshot('chat').nodes.get(key))
  expect(f.assembled([projection(2,'reply','stable','另一个会话')]).snapshot.nodes.values()[0].data.blocks[0].text).toBe('另一个会话')
 }finally{await f.ctx.fiber.dispose()}
})

it('ignores malformed payloads and preserves native user and assistant definitions unchanged',async()=>{
 const f=await fixture()
 try{
  const {messageDefinition}=await load('@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/message.ts')
  const {assistantDefinition}=await load('@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/assistant.ts')
  f.events.register(messageDefinition);f.events.register(assistantDefinition)
  const malformed=[
   entry(1,'plugin:cluskit/assistant-output',{}),
   {...projection(2),event:{...projection(2).event,ignorable:false}},
   projection(3,'unknown'),projection(4,'input',''),projection(5,'input','oversized','界'.repeat(17*1024)),
   {...projection(6),event:{...projection(6).event,data:{...(projection(6).event.data as object),messageId:17}}},
   {...projection(7),event:{...projection(7).event,data:{...(projection(7).event.data as object),usage:{inputTokens:1}}}},
  ]
  expect(f.assembled(malformed).snapshot.order).toEqual([])
  const native=[
   entry(20,'turn/start',{turn:1}),entry(21,'step/start',{turn:1,step:1}),
   entry(22,'user/message',{id:'native-user',content:[{type:'text',text:'普通原生用户消息'}],source:{kind:'user'}},{surfaceOp:'append'}),
   entry(23,'assistant/message',{turn:1,step:1,message:{id:'native-assistant',role:'assistant',content:[{type:'text',text:'普通原生回复'}]},usage:{inputTokens:10,outputTokens:3}},{surfaceOp:'append'}),
  ]
  const {snapshot}=f.assembled([...malformed,...native,projection(25,'reply','projection-reply','业务投影')])
  const rows=snapshot.order.map((key:string)=>snapshot.nodes.get(key))
  const user=rows.find((n:any)=>n.data.messageId==='native-user')
  expect(user).toMatchObject({kind:'user',data:{content:[{type:'text',text:'普通原生用户消息'}],messageId:'native-user'}})
  const nativeReply=rows.find((n:any)=>n.data.finalNode?.messageId==='native-assistant')
  expect(nativeReply).toMatchObject({kind:'assistant-step',location:{kind:'step'},data:{usage:{inputTokens:10,outputTokens:3}}})
  expect(rows.find((n:any)=>n.id==='projection-reply')).toMatchObject({location:{kind:'session'}})
  expect(snapshot.timeline.turnOrder).toEqual([1]);expect(snapshot.locations.getTurn(0)).toEqual([])
  f.dispose();expect(f.events.entries().map((d:any)=>d.kind)).toEqual(['input-message','assistant-step'])
 }finally{await f.ctx.fiber.dispose()}
})

const stream=(messageId:string,seq:number,text:string,extra:Partial<PublicStream>={}):PublicStream=>({
 sessionId:'panel',messageId,attemptId:'v1',seq,text,status:'streaming',time:1700000000000,...extra,
})

it('tracks thinking by input without reserving a bubble seat',()=>{
 const store=new LiveReplies('panel'),inputId='input'
 store.update([stream('a',1,'',{inputId,phase:'thinking'})])
 expect(store.keys()).toEqual([])
 expect(store.inputPhases().get(inputId)).toBe('thinking')
 store.update([stream('a',2,'正文',{inputId,phase:'responding'})])
 expect(store.keys()).toEqual([assistantRowKey('a')])
 expect(store.inputPhases().get(inputId)).toBe('responding')
 store.update([stream('a',3,'正文',{inputId,status:'settled'})])
 expect(store.inputPhases().has(inputId)).toBe(false)
})

it('isolates interleaved replies by session, attempt and revision without refreshing unrelated subscribers',()=>{
 const a=assistantRowKey('a'),b=assistantRowKey('b'),store=new LiveReplies('panel')
 let list=0,changes=0
 const releaseList=store.subscribe(()=>list++),releaseSeat=store.watch(b,()=>changes++)
 store.update([stream('a',1,'相同'),stream('elsewhere',1,'其他',{sessionId:'other'})])
 store.update([stream('a',1,'相同'),stream('b',1,'相同')])
 expect(store.keys()).toEqual([a,b])
 const first=store.get(b)
 store.update([stream('a',3,'第一条'),stream('b',1,'冲突')])
 expect(store.get(b)).toBe(first)
 expect([list,changes]).toEqual([2,1])
 store.update([stream('a',2,'迟到'),stream('b',2,'第二条',{status:'settled'})])
 expect(store.get(a)?.source.text).toBe('第一条')
 const settled=store.get(b)
 expect(settled?.node.data.status).toBe('settled')
 store.update([stream('a',1,'重试',{attemptId:'v2'}),stream('b',3,'末尾迟到')])
 store.update([stream('a',4,'旧尝试'),stream('b',3,'末尾迟到')])
 expect(store.get(a)?.source.text).toBe('重试')
 expect(store.get(b)).toBe(settled)
 store.update([stream('b',2,'第二条',{status:'settled'})])
 expect(store.get(a)).toBeUndefined()
 expect(store.get(b)).toBe(settled)
 expect([list,changes]).toEqual([3,2])
 releaseList();releaseSeat()
 store.update([])
 expect([list,changes]).toEqual([3,2])
})

for(const ids of [['a','b'],['b','a']])it('retains seats and native order around cards when durable replies arrive '+ids.join(','),async()=>{
 const f=await fixture()
 try{
  const history=projection(10,'input','user'),a=assistantRowKey('a'),b=assistantRowKey('b')
  const {assembler}=f.assembled([history])
  const entries=()=>assembler.grouped('chat').entries
  const initial=replyPositions(new Map(),entries(),[a,b])
  const card={kind:'node' as const,key:assistantRowKey('independent-card')}
  const withCard=replyPositions(initial.pins,[...entries(),card],[a,b])
  expect(withCard.entries).toEqual([...initial.entries,card])
  assembler.append(projection(11,'reply',ids[0],'相同'));assembler.flush()
  expect(assembler.snapshot('chat').order.at(-1)).toBe(assistantRowKey(ids[0]!))
  const first=replyPositions(withCard.pins,[...entries(),card],[a,b])
  expect(first.entries).toEqual(withCard.entries)
  assembler.append(projection(12,'reply',ids[1],'相同'));assembler.flush()
  const done=replyPositions(first.pins,[...entries(),card],[])
  expect(done.entries).toEqual(withCard.entries)
  assembler.prepend([projection(1,'reply','earlier')],false);assembler.flush()
  expect(replyPositions(done.pins,[...entries(),card],[]).entries).toEqual([
   {kind:'node',key:assistantRowKey('earlier')},...done.entries,
  ])
  expect(replyPositions(new Map(),entries(),[]).entries).toEqual(entries())
 }finally{await f.ctx.fiber.dispose()}
})

it('restores only simultaneous siblings around intervening card and history rows',()=>{
 const store=new LiveReplies('panel')
 store.update([stream('old',1,'内容',{status:'settled'}),stream('a',1,'内容'),stream('b',1,'内容')])
 expect(store.groups).toEqual([['a','b']])
 const rows=['old','b','card','a','summary'].map(id=>({kind:'node' as const,key:assistantRowKey(id)}))
 expect(replaySiblings(rows,store.groups)).toEqual([rows[0],rows[3],rows[2],rows[1],rows[4]])
 expect(replaySiblings(rows.slice(0,3),store.groups)).toEqual(rows.slice(0,3))
 expect(replaySiblings(rows,new LiveReplies('elsewhere').groups)).toEqual(rows)
})

it('resumes an active attempt after disconnect without reviving a cancelled attempt',()=>{
 const store=new LiveReplies('panel'),key=assistantRowKey('answer')
 store.update([stream('answer',1,'首段')])
 store.disconnect()
 expect(store.get(key)).toBeUndefined()
 store.update([stream('answer',3,'完整新快照')])
 expect(store.get(key)?.source.text).toBe('完整新快照')
 store.update([])
 store.update([stream('answer',4,'取消后迟到')])
 expect(store.get(key)).toBeUndefined()
 store.update([stream('answer',1,'新尝试',{attemptId:'v2'})])
 expect(store.get(key)?.source.text).toBe('新尝试')
})

it('anchors concurrent live replies directly beneath their corresponding user/task rows',async()=>{
 const f=await fixture()
 try{
  const u1=entry(1,'plugin:cluskit/assistant-output',{projectionId:'p1',messageId:'msg-u1',inputId:'in-1',kind:'input',content:'线程一'},{ignorable:true})
  const u2=entry(2,'plugin:cluskit/assistant-output',{projectionId:'p2',messageId:'msg-u2',inputId:'in-2',kind:'input',content:'线程二'},{ignorable:true})
  const {assembler}=f.assembled([u1,u2])
  const entries=()=>assembler.grouped('chat').entries
  const live1=assistantRowKey('reply-1'),live2=assistantRowKey('reply-2')
  const anchored=new Set<typeof live1>()
  const anchors=new Map([[live1,assistantRowKey('msg-u1')],[live2,assistantRowKey('msg-u2')]])
  const out=replyPositions(new Map(),entries(),[live1,live2],k=>anchors.get(k),anchored)
  expect(out.entries.map(e=>e.key)).toEqual([
   assistantRowKey('msg-u1'),live1,assistantRowKey('msg-u2'),live2,
  ])
  // Subsequent updates keep anchored bubbles adjacent to their own anchors even after settled projection arrives for one branch.
  assembler.append(entry(3,'plugin:cluskit/assistant-output',{projectionId:'p3',messageId:'reply-1',inputId:'in-1',kind:'reply',content:'回复一'},{ignorable:true}))
  assembler.flush()
  const next=replyPositions(out.pins,entries(),[live2],k=>anchors.get(k),anchored)
  expect(next.entries.map(e=>e.key)).toEqual([
   assistantRowKey('msg-u1'),assistantRowKey('reply-1'),assistantRowKey('msg-u2'),live2,
  ])
  // Fresh reload when durable rows already exist in `native` alongside settled streams must never duplicate nodes.
  assembler.append(entry(4,'plugin:cluskit/assistant-output',{projectionId:'p4',messageId:'reply-2',inputId:'in-2',kind:'reply',content:'回复二'},{ignorable:true}))
  assembler.flush()
  const reloaded=replyPositions(new Map(),entries(),[live1,live2],k=>anchors.get(k),new Set())
  expect(reloaded.entries.map(e=>e.key)).toEqual([
   assistantRowKey('msg-u1'),assistantRowKey('msg-u2'),assistantRowKey('reply-1'),assistantRowKey('reply-2'),
  ])
 }finally{await f.ctx.fiber.dispose()}
})
