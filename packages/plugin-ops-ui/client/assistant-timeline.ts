import type {Context} from '@deepseek-ai/cordis'
import type {ConversationMatchHandler,ConversationNodeDefinitionInput,NodeKey} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {ChatNode} from '@deepseek-ai/dsh-client-ui-chat/client'
import {z} from 'zod'

const recordType='plugin:cluskit/assistant-output'
const outputKind='cluskit-assistant-output'
// Mirror the DSH assembler's length-prefixed conversationContextKey. Its
// public registry doesn't export this helper. Assert against the real builder
// so provisional and durable seats always use the same React identity.
export function assistantRowKey(messageId:string):NodeKey{
 return (outputKind.length+':'+outputKind+messageId) as NodeKey
}
const encoder=new TextEncoder()
const attachmentItem=z.strictObject({
 attachmentId:z.string().min(1),
 name:z.string().min(1),
 mimeType:z.string().min(1),
 bytes:z.number().int().nonnegative(),
})
const item=z.strictObject({
 projectionId:z.string().min(1),messageId:z.string().min(1),inputId:z.string().min(1).nullable(),ownerCommandId:z.string().min(1).optional(),
 sourceLabel:z.string().min(1).max(512).optional(),kind:z.enum(['input','reply']),content:z.string().max(48*1024),
 attachments:z.array(attachmentItem).max(8).optional(),
}).refine(value=>value.sourceLabel===undefined||value.kind==='reply'&&value.inputId!==null&&value.content.startsWith('「'+value.sourceLabel+'」'))
 .refine(value=>value.inputId!==null?value.ownerCommandId===undefined:value.ownerCommandId!==undefined&&value.kind==='reply').refine(value=>encoder.encode(value.content).byteLength<=48*1024)
type Item=z.infer<typeof item>
type State=Item&{readonly seq:number;readonly time:number}
type Event=Parameters<ConversationMatchHandler>[0]

function parse(event:Event):State|null{
 if(String(event.type)!==recordType||!('ignorable' in event)||event.ignorable!==true
  ||!Number.isSafeInteger(event.seq)||event.seq<0||!Number.isFinite(event.time)||event.time<0)return null
 const result=item.safeParse(event.data)
 return result.success?{...result.data,seq:event.seq,time:event.time}:null
}

/** Only presentation nodes are emitted; durable records remain plugin records. */
const definition:ConversationNodeDefinitionInput<State>={
 kind:outputKind,target:'chat',
 match:{[recordType]:event=>{
  const state=parse(event)
  return state?{id:state.messageId,role:'start'}:null
 }},
 start:(_context,match)=>{
  const state=parse(match.event)
  if(!state)throw new Error('assistant_timeline_invalid_record')
  return state
 },
 // One fixed business message has one row. Replayed/conflicting duplicates
 // cannot replace the first durable record's content, seq, time, or role.
 update:context=>context.state,
 buildViewNode:context=>{
  const state=context.state
  if(!state)return null
  // The host Session stores display history for this assistant, not one chat per task.
  // Replaying a row cannot create, complete or authorize a persisted task.
  const common={key:context.key,id:context.id,target:'chat' as const,anchorSeq:state.seq,
   location:{kind:'session' as const},visibility:'visible' as const}
  if(state.kind==='input'){
   const fileBlocks=(state.attachments??[]).map(a=>({
    type:'file' as const,
    attachment:{attachmentId:a.attachmentId as never,name:a.name,bytes:a.bytes},
   }))
   return {...common,kind:'user',data:{kind:'user',seq:state.seq,time:state.time,
    content:[...fileBlocks,{type:'text',text:state.content}],source:{kind:recordType,inputId:state.inputId}}} satisfies ChatNode<'user'>
  }
  // Native AssistantChatData requires numeric coordinates. Session location
  // owns placement; these structural zeroes publish no Turn/Step facts.
  return {...common,kind:'assistant-step',data:{status:'settled',turn:0,step:0,...state.sourceLabel?{label:state.sourceLabel}:{},
   blocks:[{kind:'text',text:state.content}],time:state.time}} satisfies ChatNode<'assistant-step'>
 },
}

/** Reuse the native Chat user/assistant renderers, history, and scroll container. */
export function installNativeAssistantTimeline(ctx:Context):()=>void{
 return ctx.uiConversation.events.register(definition)
}
