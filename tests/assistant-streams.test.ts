import {randomUUID} from 'node:crypto'
import {afterEach,expect,it} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {reportMessageId} from '../packages/plugin-ops-store/src/index.ts'
import {assistantStreams} from '../packages/plugin-ops-ui/src/assistant-streams.ts'

const sessionId='assistant'
const cleanup:Array<()=>void>=[]
afterEach(()=>{for(const stop of cleanup.splice(0))stop()})
function fixture(){
 const db=new OpsDatabase(':memory:',true)
 db.writeTx(tx=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
 const inbox=new AssistantInbox(db)
 const bus=assistantStreams(db)
 cleanup.push(()=>{bus.close();db.close()})
 const source=()=>({sessionId,messageId:randomUUID(),attemptId:'private-'+randomUUID()})
 return {db,inbox,bus,source}
}

it('publishes independent revisions, ignores late handles and only settles committed identities',async()=>{
 const {bus,inbox,source}=fixture(),first=source(),second={...source(),messageId:inbox.replyMessageId('reply')}
 const a=bus.begin(first),b=bus.begin(second)
 const before=await bus.read(sessionId)
 const next=bus.read(sessionId,before.cursor)
 a.append('甲')
 expect((await next).streams.map(s=>s.text)).toEqual(['甲'])
 b.append('乙')
 a.append('一')
 b.append('二')
 const both=await bus.read(sessionId)
 expect(both.streams.map(s=>[s.messageId,s.text,s.seq])).toEqual([[first.messageId,'甲一',2],[second.messageId,'乙二',2]])
 expect(JSON.stringify(both)).not.toContain('private-')
 expect(inbox.timeline(sessionId)).toHaveLength(0)
 const {inputId}=inbox.admit({sessionId,clientMessageId:'msg',content:'你好'})
 const command={sessionId,requestKey:'reply',decisions:[{inputId,kind:'reply' as const,reply:'乙二。'}]}
 inbox.commit(command)
 expect(inbox.commit(command).duplicate).toBe(true)
 b.finish()
 b.append('迟到')
 b.cancel()
 expect((await bus.read(sessionId)).streams).toMatchObject([{text:'甲一',status:'streaming'},{text:'乙二。',status:'settled'}])
 expect(inbox.timeline(sessionId).filter(x=>x.kind==='reply')).toMatchObject([{messageId:second.messageId,content:'乙二。'}])
 a.finish()
 expect((await bus.read(sessionId)).streams).toHaveLength(1)
})

it('removes aborted previews, rejects stale generation and cross-session readers, drains waits',async()=>{
 const {db,bus,source}=fixture(),id=source(),a=bus.begin(id)
 a.append('旧')
 a.cancel()
 const retry=bus.begin({...id,attemptId:'new'})
 retry.append('新')
 a.append('迟到')
 a.cancel()
 await expect(bus.read('unrelated')).rejects.toThrow('assistant_scope_denied')
 const snapshot=await bus.read(sessionId)
 expect(snapshot.streams.map(s=>s.text)).toEqual(['新'])
 const abort=new AbortController(),wait=bus.read(sessionId,snapshot.cursor,abort.signal)
 abort.abort()
 await expect(wait).rejects.toThrow()
 const pending=bus.read(sessionId,snapshot.cursor)
 db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
 retry.append('更改')
 expect((await pending).streams).toEqual([])
 db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())
 await expect(bus.read(sessionId)).rejects.toThrow('recovery_quarantine')
})

it('labels both acknowledgments when two tasks with the same name are created together',()=>{
 const {inbox}=fixture()
 const decisions=['甲组','乙组'].map(content=>{
  const {inputId}=inbox.admit({sessionId,clientMessageId:content,content})
  return {inputId,kind:'accept' as const,title:'核对资料',reply:'受理'}
 })
 inbox.commit({sessionId,requestKey:'pair',decisions})
 expect(inbox.timeline(sessionId).filter(x=>x.kind==='reply').map(x=>x.content)).toEqual([
  '「核对资料 · 1」已创建任务，等待处理。','「核对资料 · 2」已创建任务，等待处理。',
 ])
})

it('preserves task/thread metadata, filters read by taskId, derives origin and keeps oversized streams alive',async()=>{
 const {inbox,bus}=fixture()
 const a1=inbox.admit({sessionId,clientMessageId:'t1',content:'任务一',threadKey:'conv-1'})
 const accepted=inbox.commit({sessionId,requestKey:'req-accept',decisions:[{inputId:a1.inputId,kind:'accept',title:'检查集群',reply:'已建任务'}]})
 const taskId=accepted.results[0]!.taskId!
 const taskMsg=reportMessageId('rep-1')
 const chatMsg=inbox.replyMessageId('req-chat')
 const chatStream=bus.begin({sessionId,messageId:chatMsg,attemptId:'a-chat',streamKind:'chat',threadKey:'conv-1',inputId:a1.inputId,anchorMessageId:a1.inputId})
 const taskStream=bus.begin({sessionId,messageId:taskMsg,attemptId:'a-task',streamKind:'task',threadKey:'task:'+taskId,taskId,anchorMessageId:a1.inputId,label:'worker'})
 chatStream.append('并发对话回复')
 taskStream.append('正在执行检查。')
 const taskOnly=await bus.read(sessionId,undefined,undefined,{taskId})
 expect(taskOnly.streams).toHaveLength(1)
 expect(taskOnly.streams[0]).toMatchObject({
  messageId:taskMsg,streamKind:'task',threadKey:'task:'+taskId,taskId,anchorMessageId:a1.inputId,
 })
 const big='界'.repeat(20*1024)
 taskStream.append(big)
 const mid=await bus.read(sessionId)
 const oversize=mid.streams.find(s=>s.messageId===taskMsg)
 expect(oversize?.truncated).toBe(true)
 expect(oversize?.status).toBe('streaming')
 expect(oversize?.text).toBe('正在执行检查。')
 expect(mid.streams.find(s=>s.messageId===chatMsg)).toMatchObject({streamKind:'chat',threadKey:'conv-1',inputId:a1.inputId,text:'并发对话回复'})
 const c2=inbox.admit({sessionId,clientMessageId:'t2',content:'普通问题',threadKey:'conv-2'})
 inbox.commit({sessionId,requestKey:'req-chat',decisions:[{inputId:c2.inputId,kind:'reply',reply:'并发对话回复'}]})
 taskStream.finish()
 chatStream.finish()
 const settled=await bus.read(sessionId)
 expect(settled.streams).toHaveLength(1)
 expect(settled.streams[0]).toMatchObject({messageId:chatMsg,status:'settled',origin:'model'})
})

it.each([true,false])('bridges thinking through worker takeover (router released: %s)',async released=>{
 const {bus,source,inbox}=fixture()
 const {inputId}=inbox.admit({sessionId,clientMessageId:'question',content:'问题'})
 const chat={inputId,streamKind:'chat' as const}
 const router=bus.begin({...source(),...chat})
 const before=await bus.read(sessionId)
 const waiting=bus.read(sessionId,before.cursor)
 router.thinking()
 const thinking=await waiting
 expect(thinking.streams).toMatchObject([{phase:'thinking',text:'',seq:1,inputId}])
 router.thinking()
 expect(await bus.read(sessionId)).toEqual(thinking)
 if(released)router.handoff()
 if(released)router.cancel()
 const messageId=inbox.replyMessageId('answer')
 const worker=bus.begin({...source(),...chat,messageId,takeover:!released})
 router.handoff()
 router.cancel()
 router.append('迟到')
 expect((await bus.read(sessionId)).streams).toMatchObject([{messageId,phase:'thinking',text:''}])
 worker.append('正文')
 worker.thinking()
 expect((await bus.read(sessionId)).streams).toMatchObject([{messageId,phase:'responding',text:'正文',seq:2}])
 inbox.commit({sessionId,requestKey:'answer',decisions:[{inputId,kind:'reply',reply:'完成'}]})
 worker.finish()
 const settled=(await bus.read(sessionId)).streams
 expect(settled).toMatchObject([{status:'settled',text:'完成'}])
 expect(settled[0]).not.toHaveProperty('phase')
})

it('clears orphaned handoff thinking rows immediately when worker aborts early',async()=>{
 const {bus,source,inbox}=fixture()
 const {inputId}=inbox.admit({sessionId,clientMessageId:'early-fail',content:'问题'})
 const router=bus.begin({...source(),inputId,streamKind:'chat'})
 router.thinking()
 router.handoff()
 const mid=await bus.read(sessionId)
 expect(mid.streams).toMatchObject([{inputId,phase:'thinking',text:''}])
 const waiting=bus.read(sessionId,mid.cursor)
 bus.clearHandoff(sessionId,inputId)
 const after=await waiting
 expect(after.streams).toEqual([])
})
