import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {expect,it} from 'vitest'
import {installNativeAssistantTimeline} from '../packages/plugin-ops-ui/client/assistant-timeline.ts'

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
   kind:'user',seq:4,time:1700000000004,content:[{type:'text',text:'原始输入'}],source:null,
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
