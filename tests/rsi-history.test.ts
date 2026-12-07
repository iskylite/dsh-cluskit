import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {describe,expect,it} from 'vitest'
import {prepareContextHistory} from '../packages/plugin-rsi-eval/src/context-history.ts'

const requireFromRsi=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const load=(pkg:string)=>import(pathToFileURL(requireFromRsi.resolve(pkg)).href)
const [{Session},{SessionId,SessionLogOffset,buildSessionHeader},{ArraySessionData},llm]=await Promise.all([
 load('@deepseek-ai/dsh-session-store'),load('@deepseek-ai/dsh-session'),load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-llm'),
])
type Session=Parameters<typeof prepareContextHistory>[0]['session']
function fixture():Session{
 const id=SessionId('history-proof')
 return Session.fromData(new ArraySessionData({header:buildSessionHeader(id),events:[],inheritedEventCount:SessionLogOffset(0)}),{mode:'create'})
}
const text=(t:string)=>[{type:'text',text:t}]
const user=(t:string)=>llm.createUserMessage({content:text(t),source:{kind:'user'}})
const source={provider:'isolated-fixture',model:'no-network'}
function runtimeSnapshot(...parts:{name:string;text:string}[]){
 return llm.createUserMessage({content:text(parts.map(p=>p.text).join('\n\n')),source:{kind:'runtime-context',form:'snapshot',sections:parts}})
}
function humanTurn(s:Session,turn:number,t:string,pair?:string){
 s.append('turn/start',{turn})
 s.append('user/message',user(t),{surfaceOp:'append'})
 if(pair){
  s.append('assistant/message',{turn,step:1,stream:[],message:llm.createAssistantMessage({
   content:[{type:'tool-call',id:pair,name:'fixture',input:{}}],source,
  })},{surfaceOp:'append'})
  s.append('tool/result',{turn,step:1,message:llm.createToolResultMessage({callId:pair,content:text('output '+pair),isError:false})},{surfaceOp:'append'})
 }
 s.append('assistant/message',{turn,step:pair?2:1,stream:[],message:llm.createAssistantMessage({content:text('resolved '+turn),source})},{surfaceOp:'append'})
 s.append('turn/end',{turn,reason:{kind:'completed'}})
}
const op='cluskit-ops-context'
const derived=(s:Session)=>JSON.stringify(s.deriveMessages())
describe('M8 real pinned session history cuts',()=>{
 it('keeps current mandatory oversized input and existing log untouched on refusal',async()=>{
  const s=fixture();humanTurn(s,1,'known previous')
  s.append('turn/start',{turn:2})
  const before=await s.readEvents(),count=s.seq
  expect(await prepareContextHistory({session:s},2,[user('decisive'.repeat(90_000))],'strict rules',128*1024,1000)).toBe(false)
  expect(await s.readEvents()).toEqual(before);expect(s.seq).toBe(count)
  expect(derived(s)).toContain('known previous')
 })
 it('sanitizes only the prior Cluskit section and keeps unrelated context, user and original raw event intact',async()=>{
  const s=fixture()
  s.append('turn/start',{turn:1})
  const event=s.append('user/message',runtimeSnapshot({name:op,text:'prior-only stale memory version'}, {name:'provider-plugin',text:'required environment origin'}),{surfaceOp:'append'})
  s.append('user/message',user('ordinary historical input'),{surfaceOp:'append'})
  s.append('turn/end',{turn:1,reason:{kind:'completed'}})
  s.append('turn/start',{turn:2})
  expect(await prepareContextHistory({session:s},2,[],'fresh operational snapshot',128*1024,300)).toBe(true)
  expect(derived(s)).not.toContain('prior-only stale memory version')
  expect(derived(s)).toContain('required environment origin')
  expect(derived(s)).toContain('ordinary historical input')
  expect(JSON.stringify(await s.readEvents())).toContain('prior-only stale memory version')
  const updated=(await s.readEvents()).at(-1)
  expect(updated).toMatchObject({type:'user/message',surfaceOp:{op:'replace',startSeq:event.seq,endSeq:event.seq},sourceEventSeqs:[event.seq],data:{source:{kind:'cluskit-history-fence'}}})
 })
 it('evicts only the oldest complete balanced turn, never leaves an orphaned tool result or removes the current tool pair',async()=>{
  const s=fixture()
  humanTurn(s,1,'ELDEST-A'.repeat(800),'fixture-call-old')
  humanTurn(s,2,'separate recent decision','fixture-call-recent')
  s.append('turn/start',{turn:3})
  s.append('user/message',user('current remains'),{surfaceOp:'append'})
  s.append('assistant/message',{turn:3,step:1,stream:[],message:llm.createAssistantMessage({
   content:[{type:'tool-call',id:'fixture-current',name:'fixture',input:{}}],source,
  })},{surfaceOp:'append'})
  s.append('tool/result',{turn:3,step:1,message:llm.createToolResultMessage({callId:'fixture-current',content:text('actual current evidence'),isError:false})},{surfaceOp:'append'})
  const orig=await s.readEvents()
  expect(await prepareContextHistory({session:s},3,[user('new decisive input')],'current contract',2000,400)).toBe(true)
  const wire=derived(s)
  expect(wire).not.toContain('ELDEST-A');expect(wire).not.toContain('fixture-call-old')
  expect(wire).toContain('fixture-call-recent');expect(wire).toContain('actual current evidence');expect(wire).toContain('current remains')
  expect((await s.readEvents()).slice(0,orig.length)).toEqual(orig)
  const marker=(await s.readEvents()).at(-1)
  expect(marker).toMatchObject({type:'user/message',data:{source:{kind:'cluskit-history-fence'}}})
 })
 it('does not evict an unpaired or blocked historical turn even if a smaller request would then fit',async()=>{
  const s=fixture()
  s.append('turn/start',{turn:1})
  s.append('user/message',user('OLD-UNBALANCED'.repeat(1000)),{surfaceOp:'append'})
  s.append('assistant/message',{turn:1,step:1,stream:[],message:llm.createAssistantMessage({
   content:[{type:'tool-call',id:'unknown-output',name:'fixture',input:{}}],source,
  })},{surfaceOp:'append'})
  s.append('turn/end',{turn:1,reason:{kind:'completed'}})
  s.append('turn/start',{turn:2})
  expect(await prepareContextHistory({session:s},2,[],'preserve',2000,200)).toBe(false)
  expect(derived(s)).toContain('unknown-output')
 })
 it('refuses a model-written checkpoint that could conceal an earlier stale Cluskit section',async()=>{
  const s=fixture()
  s.append('turn/start',{turn:1})
  const old=s.append('user/message',runtimeSnapshot({name:op,text:'original old memory'}),{surfaceOp:'append'})
  s.append('user/message',llm.createUserMessage({content:text('opaque summary mentioning an old policy, exact content provenance lost'),source:{kind:'compact-checkpoint',compactionId:'legacy'}}),
   {surfaceOp:{op:'replace',startSeq:old.seq,endSeq:old.seq},sourceEventSeqs:[old.seq]})
  s.append('turn/end',{turn:1,reason:{kind:'completed'}})
  s.append('turn/start',{turn:2})
  expect(await prepareContextHistory({session:s},2,[],'authoritative new context',128*1024,1000)).toBe(false)
 })
})
