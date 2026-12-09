import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {prepareContextHistory,toolResultByteLimit} from '../packages/plugin-rsi-eval/src/context-history.ts'
import type {OpsContextPressure} from '../packages/plugin-rsi-eval/src/context-budget.ts'
import {prepareNativeGuard,assertNativeGuard,quarantineText} from '../packages/plugin-rsi-eval/src/context-native-guard.ts'

const resolve=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const load=(pkg:string)=>import(pathToFileURL(resolve.resolve(pkg)).href)
const [{Session},{SessionId,SessionLogOffset,buildSessionHeader},{ArraySessionData},llm]=await Promise.all([
 load('@deepseek-ai/dsh-session-store'),load('@deepseek-ai/dsh-session'),load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-llm'),
])
type Subject=Parameters<typeof prepareContextHistory>[0]['session']
const source={provider:'local',model:'no-network'}
const text=(t:string)=>[{type:'text' as const,text:t}]
const snapshot=(s:Subject)=>JSON.stringify(s.deriveMessages())
function fixture():Subject{
 const id=SessionId('private-regression')
 const session=Session.fromData(new ArraySessionData({header:buildSessionHeader(id),events:[],inheritedEventCount:SessionLogOffset(0)}),{mode:'create'})
 session.append('turn/start',{turn:1})
 return session
}
function pair(s:Subject,id:string,value:string,step:number,name='fixture',receipt?:string){
 const msg=llm.createAssistantMessage({source,content:[{type:'tool-call',id,name,input:{}}]})
 s.append('assistant/message',{turn:1,step,stream:[],message:msg},{surfaceOp:'append'})
 const call=s.append('tool/call',{turn:1,step,callId:llm.ToolCallId(id),name,arguments:'{}'})
 const result=llm.createToolResultMessage({callId:id,isError:false,content:text(value)})
 return s.append('tool/result',{turn:1,step,message:result,...receipt?{meta:{kind:'cluskit-mcp-receipt',callId:receipt,connectionRevision:1,authorizationEpoch:2,definitionDigest:'a'.repeat(64)}}:{}},
  {surfaceOp:'append',sourceEventSeqs:[call.seq]})
}
describe('private tool projections in the real pinned Session',()=>{
 it('caps a single large same-turn result although the 960K model budget has room; leaves original + exact pair intact',async()=>{
  const s=fixture(),raw='集群状态：全部正常。'.repeat(23000)+'RAW-END-MARKER'
  expect(Buffer.byteLength(raw)).toBeGreaterThan(512*1024)
  const a=pair(s,'first',raw,1)
  const actions:string[]=[]
  expect(await prepareContextHistory({session:s},1,[],'合同',960000,0,{actions})).toBe(true)
  expect(actions).toEqual(['tool_size_cap:1'])
  expect(snapshot(s)).not.toContain('RAW-END-MARKER')
  expect(s.deriveMessages()).toMatchObject([{role:'assistant',content:[{type:'tool-call',id:'first'}]},
   {role:'tool',id:a.data.message.id,toolCallId:'first',content:[{text:expect.stringContaining('本机会话事件 #'+a.seq)}]}])
  expect((await s.readEvents())[a.seq]).toEqual(a)
  const ev=(await s.readEvents()).at(-1)!
  expect(ev).toMatchObject({type:'tool/result',sourceEventSeqs:[a.seq],surfaceOp:{op:'replace',startSeq:a.seq,endSeq:a.seq}})
  const count=s.seq;expect(await prepareContextHistory({session:s},1,[],'合同',960000,16384)).toBe(true)
  expect(s.seq).toBe(count)
 })
 it('reclaims earlier same-turn results in order on later steps, even with no declared output reserve',async()=>{
  const s=fixture(),raw='X'.repeat(6000),actions:string[]=[]
  expect(raw.length).toBeLessThan(toolResultByteLimit(4600))
  const a=pair(s,'first','OLD-RESULT'+raw,1)
  expect(await prepareContextHistory({session:s},1,[],'规则',4600,0)).toBe(true)
  expect(snapshot(s)).toContain('OLD-RESULT')
  const b=pair(s,'second','RECENT-EVIDENCE'+raw,2)
  expect(await prepareContextHistory({session:s},1,[],'规则',4600,0,{actions})).toBe(true)
  expect(actions).toEqual(['current_turn_tool:1'])
  const m=s.deriveMessages()
  expect(m).toMatchObject([{role:'assistant',content:[{id:'first'}]},{role:'tool',id:a.data.message.id,toolCallId:'first'},
   {role:'assistant',content:[{id:'second'}]},{role:'tool',id:b.data.message.id,toolCallId:'second'}])
  expect(snapshot(s)).not.toContain('OLD-RESULT');expect(snapshot(s)).toContain('RECENT-EVIDENCE')
  expect((await s.readEvents())[a.seq]).toEqual(a);expect((await s.readEvents())[b.seq]).toEqual(b)
 })
 it('still reclaims a completed turn with a mixed stale runtime section without discarding another plugin’s control text',async()=>{
  const s=fixture(),sections=[{name:'cluskit-ops-context',text:'old-contract'},{name:'other',text:'protected-setting'}]
  s.append('user/message',llm.createUserMessage({content:text(sections.map(x=>x.text).join(' ')),source:{kind:'runtime-context',form:'snapshot',sections}}),{surfaceOp:'append'})
  s.append('user/message',llm.createUserMessage({source:{kind:'user'},content:text('LARGE-OLD'.repeat(1400))}),{surfaceOp:'append'})
  pair(s,'historic','verified',1)
  s.append('turn/end',{turn:1,reason:{kind:'completed'}});s.append('turn/start',{turn:2})
  // First pass is the pre-native safety fence. The second pass must still
  // recognize the old turn after its protected runtime node has a newer seq.
  expect(await prepareContextHistory({session:s},2,[],'new-contract',3000,600,{onlySanitize:true})).toBe(true)
  expect(snapshot(s)).toContain('LARGE-OLD')
  expect(await prepareContextHistory({session:s},2,[],'new-contract',3000,600)).toBe(true)
  expect(snapshot(s)).toContain('protected-setting');expect(snapshot(s)).not.toContain('old-contract')
  expect(snapshot(s)).not.toContain('LARGE-OLD');expect(snapshot(s)).not.toContain('historic')
  expect(JSON.stringify(await s.readEvents())).toContain('LARGE-OLD')
 })
 it('sanitizes before native compaction without hiding genuine pressure or evicting the current turn',async()=>{
  const s=fixture(),a=pair(s,'probe','host-result'.repeat(520),1),actions:string[]=[],pressure:OpsContextPressure[]=[]
  expect(await prepareContextHistory({session:s},1,[],'规则',1000,250,{onlySanitize:true,actions,onPressure:p=>pressure.push(p)})).toBe(true)
  expect(actions).toEqual([]);expect(pressure[0]?.exceeded).toContain('tokens')
  expect(s.deriveMessages().at(-1)?.content).toEqual(a.data.message.content)
  expect(await prepareContextHistory({session:s},1,[],'规则',1000,250,{actions})).toBe(true)
  expect(actions).toEqual(['current_turn_tool:1'])
 })
 it('accepts a trusted stale checkpoint only as a safe tombstone; arbitrary checkpoints still fail closed',async()=>{
  const s=fixture(),t='old-private-version'
  const old=s.append('user/message',llm.createUserMessage({content:text(t),source:{kind:'runtime-context',form:'snapshot',sections:[{name:'cluskit-ops-context',text:t}]}}),{surfaceOp:'append'})
  const cp=s.append('user/message',llm.createUserMessage({content:text('potential copy of '+t),source:{kind:'compact-checkpoint',compactionId:'fixture'}}),
   {surfaceOp:{op:'replace',startSeq:old.seq,endSeq:old.seq},sourceEventSeqs:[old.seq]})
  expect(await prepareContextHistory({session:s},1,[],'新规则',10000,500,{onlySanitize:true})).toBe(false)
  expect(await prepareContextHistory({session:s},1,[],'新规则',10000,500,{onlySanitize:true,trustedCheckpointSeqs:new Set([cp.seq])})).toBe(true)
  expect(snapshot(s)).not.toContain(t);expect((await s.readEvents())[old.seq]).toEqual(old)
 })
 it('does not drop current user instructions to satisfy an impossible budget',async()=>{
  const s=fixture(),seq=s.seq
  const message=llm.createUserMessage({source:{kind:'user'},content:text('硬性约束'.repeat(400))})
  const pressure:OpsContextPressure[]=[]
  expect(await prepareContextHistory({session:s},1,[message],'规则',3000,0,{onPressure:p=>pressure.push(p)})).toBe(false)
  expect(s.seq).toBe(seq)
  expect(pressure[0]).toMatchObject({reserve:750,exceeded:['tokens']})
 })
 it('preserves a required unchanged current runtime section on steps with no fresh delta',async()=>{
  const s=fixture(),t='active ops contract'
  s.append('user/message',llm.createUserMessage({content:text(t),source:{kind:'runtime-context',form:'snapshot',sections:[{name:'cluskit-ops-context',text:t}]}}),{surfaceOp:'append'})
  const n=s.seq;expect(await prepareContextHistory({session:s},1,[],t,10000,500)).toBe(true);expect(s.seq).toBe(n)
 })
 it('authenticates omission against its exact previous receipt and does not revive a stale or forged result',async()=>{
  const s=fixture(),db=new OpsDatabase(':memory:',true)
  try{
   const wire='mcp__fixture__inspect',receipt=randomUUID(),raw='local-only-receipt'.repeat(250),hash='a'.repeat(64)
   db.writeTx(d=>{
    d.prepare("INSERT INTO mcp_session_authority VALUES(1,?)").run(s.id)
    d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES('peer','peer','stdio','{}','healthy',1,1)").run()
    d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at,
     public_name,native_call_id,authorization_epoch,definition_digest) VALUES(?,'peer','inspect',?,'{}',?,'ok',1,1,?,'issued',2,?)`).run(receipt,s.id,raw,wire,hash)
   })
   const r=pair(s,'issued',raw,1,wire,receipt)
   const verified=await prepareNativeGuard(s,db)
   expect(verified.verifiedSuccessIds.has(r.data.message.id)).toBe(true)
   expect(await prepareContextHistory({session:s},1,[],'规则',1000,100)).toBe(true)
   const n=s.seq,safe=(await s.readEvents()).at(-1)!
   expect(safe).toMatchObject({type:'tool/result',data:{message:{content:[{text:expect.stringContaining('已省略')}]}}})
   const proof=await prepareNativeGuard(s,db)
   expect(s.seq).toBe(n);expect(proof.verifiedSuccessIds.size).toBe(0)
   expect(snapshot(s)).not.toContain(raw);db.readTx(tx=>assertNativeGuard(tx,proof,s.deriveMessages()))
   if(safe.type!=='tool/result')throw Error('expected content-only replacement')
   s.append('tool/result',{...safe.data,message:{...safe.data.message,content:text('伪造的摘要，不可进入模型')}},
    {sourceEventSeqs:[safe.seq],surfaceOp:{op:'replace',startSeq:safe.seq,endSeq:safe.seq}})
   await prepareNativeGuard(s,db);expect(snapshot(s)).toContain(quarantineText);expect(snapshot(s)).not.toContain('伪造的摘要')
   expect((await s.readEvents())[r.seq]).toEqual(r)
  }finally{db.close()}
 })
})
