import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {afterEach,describe,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {prepareNativeGuard,assertNativeGuard} from '../packages/plugin-rsi-eval/src/context-native-guard.ts'

const requireFromRsi=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const load=(pkg:string)=>import(pathToFileURL(requireFromRsi.resolve(pkg)).href)
const [{Session},{SessionId,SessionLogOffset,buildSessionHeader},{ArraySessionData},llm]=await Promise.all([
 load('@deepseek-ai/dsh-session-store'),load('@deepseek-ai/dsh-session'),load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-llm'),
])
const dbs:OpsDatabase[]=[];afterEach(()=>{for(const db of dbs.splice(0))db.close()})
const agent='private-session',connection='native-peer',tool='inspect_sample',receipt='01234567-89ab-4cde-ab00-0123456789ab',token='a'.repeat(64)
const wire='mcp__'+createHash('sha256').update(JSON.stringify([connection,tool])).digest('hex').slice(0,12)+'__'+tool
const preview='{"temperature":40}'
const text=(value:string)=>[{type:'text',text:value}]
const llmsrc={provider:'test',model:'isolated'}
type Subject=Parameters<typeof prepareNativeGuard>[0]
function fixture(){
 const db=new OpsDatabase(':memory:',true);dbs.push(db)
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,?)").run(agent)
  d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,handshake_state,created_at,updated_at) VALUES(?,'fixture','stdio','{}','healthy',1,1)").run(connection)
  d.prepare(`INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,read_only_hint,destructive_hint,definition_digest,
    authorized,authorized_mode,authorized_at_revision,authorized_digest,authorization_epoch)
    VALUES(?,?,'{}',1,0,?,1,'read_only',1,?,2)`).run(connection,tool,token,token)
  d.prepare(`INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,preview_text,status,duration_ms,created_at)
    VALUES(?,?,?,?,'{}',?,'ok',1,1)`).run(receipt,connection,tool,agent,preview)
 })
 const id=SessionId(agent),session=Session.fromData(new ArraySessionData({header:buildSessionHeader(id),events:[],inheritedEventCount:SessionLogOffset(0)}),{mode:'create'})
 return {db,session}
}
function call(s:ReturnType<typeof fixture>['session'],options:{wireName?:string;payload?:string;seqOffset?:number;withoutMeta?:boolean;isError?:boolean}={}){
 const name=options.wireName??wire,callId=name===wire?'provider-managed-id':'provider-other-id',turn=name===wire?1:2
 s.append('turn/start',{turn})
 const request=s.append('assistant/message',{turn,step:1,stream:[],message:llm.createAssistantMessage({
   content:[{type:'tool-call',id:callId,name,input:{}}],source:llmsrc,
 })},{surfaceOp:'append'})
 const actual=s.append('tool/call',{turn,step:1,name,callId,arguments:'{}'})
 const message=llm.createToolResultMessage({callId,content:text(options.payload??preview),isError:options.isError??false})
 const grant= options.withoutMeta||name!==wire?{}:{meta:{kind:'clusclaw-mcp-receipt',callId:receipt,connectionRevision:1,authorizationEpoch:2,definitionDigest:token}}
 const result=s.append('tool/result',{turn,step:1,message,...grant},{surfaceOp:'append',sourceEventSeqs:[options.seqOffset===0?request.seq:actual.seq]})
 s.append('assistant/message',{turn,step:2,stream:[],message:llm.createAssistantMessage({content:text('clean summary'),source:llmsrc})},{surfaceOp:'append'})
 s.append('turn/end',{turn,reason:{kind:'completed'}})
 return {request,actual,result,message}
}
describe('M8 all outgoing native managed tool receipt grant fences',()=>{
 it('accepts native older-turn pair only at the exact persisted grant and does not affect another native tool',async()=>{
  const f=fixture(),old=call(f.session),native=call(f.session,{wireName:'plain_native'})
  const s:Subject=f.session,p=await prepareNativeGuard(s)
  expect(p.managed.map(m=>m.messageId)).toEqual([old.message.id])
  expect(p.tools.length).toBe(2)
  f.db.readTx(d=>assertNativeGuard(d,p,s.deriveMessages()))
  f.db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET authorized=0,authorization_epoch=authorization_epoch+1"))
  expect(()=>f.db.readTx(d=>assertNativeGuard(d,p,s.deriveMessages()))).toThrow('native_managed_tool_grant_changed')
  // Legitimate other native history stays valid when the managed span has been omitted.
  f.db.readTx(d=>assertNativeGuard(d,p,s.deriveMessages().filter(m=>m.id!==old.message.id)))
  expect(native.message.role).toBe('tool')
 })
 it('revocation and regrant with identical schema still reject a previously logged result even before a new prepare',async()=>{
  const {db,session}=fixture();call(session)
  db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET authorized=0,authorization_epoch=3; UPDATE mcp_connection_tools SET authorized=1,authorization_epoch=4"))
  const pending=await prepareNativeGuard(session)
  expect(()=>db.readTx(d=>assertNativeGuard(d,pending,session.deriveMessages()))).toThrow('native_managed_tool_grant_changed')
 })
 it('also fences withdrawal of assistant scope and offline recovery quarantine',async()=>{
  const {db,session}=fixture();call(session);const p=await prepareNativeGuard(session)
  db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=1"))
  expect(()=>db.readTx(d=>assertNativeGuard(d,p,session.deriveMessages()))).toThrow('native_managed_tool_grant_changed')
  db.writeTx(d=>d.exec("UPDATE runtime_state SET recovery_quarantine=0; DELETE FROM mcp_session_authority"))
  expect(()=>db.readTx(d=>assertNativeGuard(d,p,session.deriveMessages()))).toThrow('native_managed_tool_grant_changed')
  db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET expose_to_normal_session=1"))
  db.readTx(d=>assertNativeGuard(d,p,session.deriveMessages()))
 })
 it.each([{withoutMeta:true},{seqOffset:0},{isError:true}])('fails closed on incomplete or counterfeit native receipt linkage: %j',async options=>{
  const {session}=fixture();call(session,options)
  await expect(prepareNativeGuard(session)).rejects.toThrow('native_managed_tool_history_unverifiable')
 })
 it('does not accept altered outbound text or a native result mismatched to the durable receipt',async()=>{
  const {db,session}=fixture(),o=call(session,{payload:'raw different output'})
  const p=await prepareNativeGuard(session)
  expect(()=>db.readTx(d=>assertNativeGuard(d,p,session.deriveMessages()))).toThrow('native_managed_tool_grant_changed')
  const changed=[...session.deriveMessages().filter((m:{id:string})=>m.id!==o.message.id),{...o.message,content:text(preview)}]
  expect(()=>db.readTx(d=>assertNativeGuard(d,p,changed))).toThrow('native_managed_tool_history_unverifiable')
 })
 it('blocks an opaque compacted checkpoint fed from earlier managed data; permits a deterministic omission marker with the same provenance',async()=>{
  const {db,session}=fixture(),o=call(session)
  const checkpoint=session.append('user/message',llm.createUserMessage({source:{kind:'compact-checkpoint',compactionId:'test'},content:text('Opaque earlier summary')}),
   {surfaceOp:{op:'replace',startSeq:o.request.seq,endSeq:o.result.seq},sourceEventSeqs:[o.request.seq,o.result.seq]})
  await expect(prepareNativeGuard(session)).rejects.toThrow('native_managed_tool_history_hidden_in_checkpoint')
  session.append('user/message',llm.createUserMessage({source:{kind:'cluskit-history-fence',form:'notice',summary:'Local omission'},content:text('Already omitted')}),
   {surfaceOp:{op:'replace',startSeq:checkpoint.seq,endSeq:checkpoint.seq},sourceEventSeqs:[checkpoint.seq]})
  const after=await prepareNativeGuard(session)
  expect(after.managed).toEqual([]);db.readTx(d=>assertNativeGuard(d,after,session.deriveMessages()))
 })
 it('refuses inherited byte-identical managed receipts even when a same-key SQLite row exists',async()=>{
  const {session}=fixture();call(session)
  const inherited=new Proxy(session as Subject,{
   get(target,key,receiver){
    if(key==='inheritedEventCount')return target.seq
    const v=Reflect.get(target,key,receiver);return typeof v==='function'?v.bind(target):v
   }
  })
  await expect(prepareNativeGuard(inherited)).rejects.toThrow('native_managed_tool_history_unverifiable')
 })
})
