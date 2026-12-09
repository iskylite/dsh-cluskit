import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {prepareNativeGuard,assertNativeGuard,quarantineText} from '../packages/plugin-rsi-eval/src/context-native-guard.ts'

const requireFromRsi=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const load=(pkg:string)=>import(pathToFileURL(requireFromRsi.resolve(pkg)).href)
const [{Session},{SessionId,SessionLogOffset,buildSessionHeader},{ArraySessionData},llm]=await Promise.all([
 load('@deepseek-ai/dsh-session-store'),load('@deepseek-ai/dsh-session'),load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-llm'),
])
const dbs:OpsDatabase[]=[];afterEach(()=>{for(const db of dbs.splice(0))db.close()})
const agent='private-session',connection='native-peer',tool='inspect_sample',wire='mcp__fixture__inspect_sample',digest='a'.repeat(64)
const preview='{"temperature":40}',text=(value:string)=>[{type:'text',text:value}]
const source={provider:'test',model:'isolated'}
type Subject=Parameters<typeof prepareNativeGuard>[0]
function fixture(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db)
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,?)").run(agent)
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES(?,'fixture','stdio','{}','healthy',1,1)").run(connection)
  d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,read_only_hint,destructive_hint,definition_digest,
   authorized,authorized_mode,authorized_at_revision,authorized_digest,authorization_epoch) VALUES(?,?,'{}',1,0,?,1,'read_only',1,?,2)`).run(connection,tool,digest,digest)
 })
 const id=SessionId(agent),session=Session.fromData(new ArraySessionData({header:buildSessionHeader(id),events:[],inheritedEventCount:SessionLogOffset(0)}),{mode:'create'})
 session.append('turn/start',{turn:1})
 return {db,session}
}
type Fixture=ReturnType<typeof fixture>
function result(f:Fixture,o:{name?:string;receipt?:string;ledger?:'ok'|'error'|'blocked'|'timeout'|'none';withoutMeta?:boolean;
 isError?:boolean;body?:string;badEdge?:boolean;owner?:string;actualWire?:string;nativeCallMismatch?:boolean}={}){
 const {db,session:s}=f,name=o.name??wire,receipt=o.receipt??randomUUID(),callId='native-'+randomUUID()
 const status=o.ledger??'ok'
 const request=s.append('assistant/message',{turn:1,step:1,stream:[],message:llm.createAssistantMessage({
  content:[{type:'tool-call',id:callId,name,input:{}}],source})},{surfaceOp:'append'})
 const actual=s.append('tool/call',{turn:1,step:1,name,callId,arguments:'{}'})
 const isError=o.isError??(status!=='ok'),msg=llm.createToolResultMessage({callId,isError,content:text(o.body??(isError?
  'untrusted error body NEVER_COPY (call '+receipt+')':preview))})
 const meta=o.withoutMeta||isError?{}:{meta:{kind:'cluskit-mcp-receipt',callId:receipt,connectionRevision:1,authorizationEpoch:2,definitionDigest:digest}}
 const evt=s.append('tool/result',{turn:1,step:1,message:msg,...meta},{surfaceOp:'append',sourceEventSeqs:[o.badEdge?request.seq:actual.seq]})
 if(status!=='none')db.writeTx(d=>d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at,
  public_name,native_call_id,authorization_epoch,definition_digest,error_code,error_detail) VALUES(?,?,?,?,'{}',?,?,1,1,?,?,2,?,?,?)`).run(receipt,connection,tool,o.owner??agent,preview,status,o.actualWire??name,o.nativeCallMismatch?'different-call':callId,digest,
  isError?'ssh_transport_failed:ECONNRESET':null,isError?'工具调用失败：ssh_transport_failed:ECONNRESET：目标机已断开 (call '+receipt+')':null))
 return {request,actual,evt,msg,receipt}
}
function output(s:Subject,id:string){return s.deriveMessages().find(m=>m.id===id)?.content}
async function step({db,session}:Fixture){
 const p=await prepareNativeGuard(session,db)
 db.readTx(tx=>assertNativeGuard(tx,p,session.deriveMessages()))
 return p
}
describe('audited native results on the pinned host model surface',()=>{
 it('preserves issued results even after credential rotation, revocation, removal of the current tool or re-grant',async()=>{
  const f=fixture(),r=result(f)
  await step(f)
  for(const sql of ["UPDATE mcp_connections SET name='renamed',revision=2","UPDATE mcp_connection_tools SET authorized=0,authorization_epoch=3",
   "UPDATE mcp_connection_tools SET authorized=1,authorization_epoch=4","DELETE FROM mcp_connection_tools"]){
    f.db.writeTx(d=>d.exec(sql));await step(f);expect(output(f.session,r.msg.id)).toEqual(text(preview))
  }
 })
 it.each(['blocked','error','timeout'] as const)('accepts an audited %s failure, preserving the pairing but never echoing unaudited error bytes',async status=>{
  const f=fixture(),r=result(f,{ledger:status})
  await step(f)
  const row=output(f.session,r.msg.id)
  expect(row).toEqual(text('工具调用失败：ssh_transport_failed:ECONNRESET：目标机已断开 (call '+r.receipt+')'))
  expect(JSON.stringify(row)).not.toContain('NEVER_COPY')
  const seq=f.session.seq;await step(f);expect(f.session.seq).toBe(seq)
  expect((await f.session.readEvents())[r.evt.seq]).toMatchObject({surfaceOp:'append',data:{message:r.msg}})
 })
 it('also resolves an error receipt in a result lacking native error metadata',async()=>{
  const f=fixture(),id=randomUUID(),r=result(f,{receipt:id,isError:false,withoutMeta:true,body:'Error: failed (call '+id+')',ledger:'error'})
  await step(f);expect(JSON.stringify(output(f.session,r.msg.id))).toContain('工具调用失败')
 })
 it.each([
  {ledger:'none' as const},{ledger:'error' as const,owner:'other-session'},{ledger:'blocked' as const,actualWire:'mcp__other__inspect_sample'},
  {withoutMeta:true},{badEdge:true},{body:'tampered'},{nativeCallMismatch:true},{isError:true,ledger:'ok' as const},
 ])('quarantines one unverified item without changing the original event, a sibling, or subsequent requests: %j',async opts=>{
  const f=fixture(),r=result(f,opts),other=result(f),p=await step(f)
  expect(output(f.session,r.msg.id)).toEqual(text(quarantineText));expect(output(f.session,other.msg.id)).toEqual(text(preview))
  expect([...p.verifiedSuccessIds]).toEqual([other.msg.id])
  expect((await f.session.readEvents())[r.evt.seq]).toEqual(r.evt)
  const before=f.session.seq;await step(f);expect(f.session.seq).toBe(before)
  expect(f.db.readTx(d=>d.prepare('SELECT event_seq,reason FROM rsi_native_history_notices').all())).toEqual([{event_seq:r.evt.seq,reason:'quarantined_result'}])
  const altered=f.session.deriveMessages().map((m:{id:string})=>m.id===r.msg.id?{...m,role:'tool',content:text('forged at dispatch')}:m)
  expect(()=>f.db.readTx(d=>assertNativeGuard(d,p,altered))).toThrow('native_managed_tool_history_unverifiable')
 })
 it('quarantines counterfeit replacements (unchanged ID and forged meta) and permits plain native tool output',async()=>{
  const f=fixture(),r=result(f),plain=result(f,{name:'plain_native',withoutMeta:true,isError:false,ledger:'none',body:'ordinary'})
  f.session.append('tool/result',{...r.evt.data,message:{...r.msg,content:text('forged replacement')}},
   {surfaceOp:{op:'replace',startSeq:r.evt.seq,endSeq:r.evt.seq},sourceEventSeqs:[r.evt.seq]})
  await step(f);expect(output(f.session,r.msg.id)).toEqual(text(quarantineText));expect(output(f.session,plain.msg.id)).toEqual(text('ordinary'))
 })
 it('quarantines both ends of a duplicated receipt instead of trusting the first',async()=>{
  const f=fixture(),id=randomUUID(),before=result(f,{ledger:'none',isError:false,receipt:id}),issued=result(f,{receipt:id})
  await step(f);expect(output(f.session,before.msg.id)).toEqual(text(quarantineText));expect(output(f.session,issued.msg.id)).toEqual(text(quarantineText))
 })
 it('allows compacted checkpoints while recording provenance just once',async()=>{
  const f=fixture(),r=result(f),s=f.session
  const checkpoint=s.append('user/message',llm.createUserMessage({source:{kind:'compact-checkpoint',compactionId:'test'},content:text('Earlier summary')}),
   {surfaceOp:{op:'replace',startSeq:r.request.seq,endSeq:r.evt.seq},sourceEventSeqs:[r.request.seq,r.evt.seq]})
  await step(f);await step(f);expect(output(s,checkpoint.data.id)).toEqual(text('Earlier summary'))
  expect(f.db.readTx(d=>d.prepare('SELECT reason,event_seq FROM rsi_native_history_notices').all())).toEqual([{reason:'managed_checkpoint',event_seq:checkpoint.seq}])
 })
 it('quarantines inherited receipts even when an identical same-session ledger row exists',async()=>{
  const f=fixture(),r=result(f);const cut=f.session.seq
  const inherited=new Proxy(f.session as Subject,{get(target,key){
   if(key==='inheritedEventCount')return cut
   const v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v
  }})
  await prepareNativeGuard(inherited,f.db);expect(output(inherited,r.msg.id)).toEqual(text(quarantineText))
 })
 it('a transient first call with two successful siblings does not stop the next step',async()=>{
  const f=fixture(),a=result(f,{ledger:'error'}),b=result(f),c=result(f)
  await step(f);expect(JSON.stringify(output(f.session,a.msg.id))).toContain('ECONNRESET')
  expect(output(f.session,b.msg.id)).toEqual(text(preview));expect(output(f.session,c.msg.id)).toEqual(text(preview))
 })
})
