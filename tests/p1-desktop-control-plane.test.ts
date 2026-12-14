import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as checkpoint} from 'node:timers/promises'
import {Context} from '@deepseek-ai/cordis'
import {expect,it,vi} from 'vitest'
import {TaskControl,openRuntimeStore,AssistantIdentity} from '../packages/plugin-ops-store/src/index.ts'
import {installDesktopLifecycle} from '../packages/plugin-ops-ui/src/desktop-lifecycle.ts'
import {installOpsUiHost} from '../packages/plugin-ops-ui/src/host.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'

const assistant='session-cluskit-daemon-exact',ordinary='session-ordinary-unrelated'

function fixture(fresh=false){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-p1-desktop-')))
 writeFileSync(join(home,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
 const daemon=openRuntimeStore(home,'daemon',()=>{})
 const ui=openRuntimeStore(home,'ui',()=>{})
 const tasks=new TaskControl(daemon.db),ctx=new Context()
 const provider=(key:string,value:unknown)=>(ctx.provide as (k:string,v:unknown)=>void)(key,value)
 const disposeQueueObserver=vi.fn()
 const onWriteCommit=vi.fn((observer:()=>undefined)=>{
  const unsubscribe=ui.db.onWriteCommit(observer)
  return ()=>{disposeQueueObserver();unsubscribe()}
 })
 const identity=new AssistantIdentity(ui.db)
 provider('cluskitDb',{assistantIdentity:identity,controlPlane:ui.controlPlane,readTx:ui.db.readTx.bind(ui.db),writeTx:ui.db.writeTx.bind(ui.db),
  getRuntimeState:ui.db.getRuntimeState.bind(ui.db),tasks:new TaskControl(ui.db),onWriteCommit})
 let lastTurn=4,waitForIdle=()=>Promise.resolve()
 const cwd=join(home,'cluskit','workspaces','assistant')
 mkdirSync(cwd,{recursive:true,mode:0o700})
 const workspace={id:'private-workspace',path:cwd,title:'运维助手',sessionIds:fresh?[]:[assistant]}
 const agents=new Map<string,ReturnType<typeof nativeAgent>>()
 const headers=new Map<string,{id:string;cwd:string}>(fresh?[]:[[assistant,{id:assistant,cwd}]])
 const followup=vi.fn()
 const nativeAgent=(id:string)=>({
  id,status:'idle',inbox:{nextTurn:[],nextStep:[]},session:{header:headers.get(id),seq:42,inheritedEventCount:0},
  whenIdle:()=>waitForIdle(),followup:(prompt:unknown)=>followup(id,prompt),
 })
 const resolveAgent=vi.fn(async(id:string)=>{
  const existing=agents.get(id)
  if(existing)return {agent:existing}
  if(!headers.has(id))throw Error('unexpected timeline')
  const agent=nativeAgent(id)
  agents.set(id,agent)
  return {agent}
 })
 const create=vi.fn(async({sessionId}:{sessionId:string})=>{
  headers.set(sessionId,{id:sessionId,cwd})
  return {sessionId}
 })
 const bindAssistant=vi.fn((id:string)=>identity.bind(id))
 const rebindAssistant=vi.fn((old:string,id:string,cutoff:number,options:{expectedRevision:number;requestKey:string})=>identity.rebind({sessionId:old,targetSessionId:id,cutoff,...options}))
 provider('sessions',{get:()=>undefined})
 provider('agents',{get:(id:string)=>agents.get(id),turnBoundaryOf:()=>({lastTurn})})
 provider('workspaceRegistry',{list:()=>[workspace],resolveByPath:async()=>workspace})
 provider('sessionController',{resolveAgent,create})
 provider('sessionQuery',{observeSession:async(id:string)=>{
  if(!headers.has(id))throw Object.assign(Error('missing session'),{name:'SessionQueryError',code:'SESSION_QUERY_SESSION_NOT_FOUND'})
  return {header:headers.get(id),inheritedEventCount:0,[Symbol.dispose]:()=>{}}
 }})
 provider('opsMcp',{bindAssistant,rebindAssistant})
 if(!fresh)daemon.db.writeTx(d=>{
  d.prepare('INSERT INTO mcp_session_authority VALUES(1,?)').run(assistant)
  seedPolicy(d,{provider:'isolated-fixture',model:'worker'},1)
 })
 const queue=(session:string,key:string)=>{
  const taskId=tasks.createTask(session,key)
  tasks.followup({taskId,requestKey:key,content:key,expectedRevision:1,expectedControlRevision:1})
  return taskId
 }
 const bound=()=>ui.db.readTx(d=>d.prepare('SELECT session_id AS session,turn,task_id AS task FROM task_turns ORDER BY turn').all())
 const end=(taskId:string,turn:number)=>{
  lastTurn=turn
  daemon.db.writeTx(d=>{
   d.prepare("UPDATE task_turns SET state='ended' WHERE task_id=?").run(taskId)
   d.prepare("UPDATE task_followups SET state='injected' WHERE task_id=?").run(taskId)
  })
 }
 const host=installOpsUiHost(ctx)
 let disposed=false
 const dispose=async()=>{if(!disposed){disposed=true;await ctx.fiber.dispose()}}
 return {home,daemon,ui,host,queue,bound,end,workspace,create,resolveAgent,followup,bindAssistant,rebindAssistant,onWriteCommit,disposeQueueObserver,dispose,
  waitForIdle:(gate:()=>Promise<void>)=>{waitForIdle=gate},
  finish:async()=>{await dispose();ui.close();daemon.close();rmSync(home,{recursive:true,force:true})}}
}

it('creates a private cwd session only on explicit open without choosing a DSH workspace',async()=>{
 const f=fixture(true),prior=process.env.DSH_HOME
 process.env.DSH_HOME=f.home
 try{
  await checkpoint()
  expect(f.create).not.toHaveBeenCalled()
  const result=await f.host.openAssistant()
  expect(result.sessionId).toMatch(/^session-cluskit-/)
  expect(result).not.toHaveProperty('workspaceId')
  expect(await f.host.openAssistant()).toEqual(result)
  expect(f.create).toHaveBeenCalledExactlyOnceWith({sessionId:result.sessionId,cwd:f.workspace.path})
  expect(f.workspace.sessionIds).toEqual([])
 }finally{
  if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
  await f.finish()
 }
})

it('resumes the exact queued private assistant on open and reads peer commits only after attachment',async()=>{
 const f=fixture()
 try{
  // Followup delivery and native timeline projection each own one observer.
  await vi.waitFor(()=>expect(f.onWriteCommit).toHaveBeenCalledTimes(2))
  const peerNotices=vi.fn(()=>undefined)
  f.ui.db.onWriteCommit(peerNotices)
  f.queue(ordinary,'ordinary must stay isolated')
  const first=f.queue(assistant,'pending while the window was closed')
  await vi.waitFor(()=>expect(peerNotices).toHaveBeenCalled(),{timeout:4000})
  expect(f.resolveAgent).not.toHaveBeenCalled()
  expect(f.followup).not.toHaveBeenCalled()
  expect(f.bound()).toEqual([])
  expect(await f.host.openAssistant()).toEqual({sessionId:assistant,workspaceId:f.workspace.id})
  await vi.waitFor(()=>expect(f.followup).toHaveBeenCalledOnce())
  expect(f.bound()).toEqual([{session:assistant,turn:5,task:first}])
  expect(f.followup.mock.calls[0]).toEqual([assistant,expect.objectContaining({source:{kind:'cluskit-followup-wake'}})])
  expect(f.bindAssistant).not.toHaveBeenCalled()
  expect(f.create).not.toHaveBeenCalled()
  await f.host.openAssistant()
  await checkpoint()
  expect(f.followup).toHaveBeenCalledOnce()

  let settle!:()=>void
  const idle=new Promise<void>(resolve=>{settle=resolve})
  f.waitForIdle(()=>idle)
  peerNotices.mockClear()
  const second=f.queue(assistant,'arrived through the other connection while busy')
  await vi.waitFor(()=>expect(peerNotices).toHaveBeenCalled(),{timeout:4000})
  expect(f.followup).toHaveBeenCalledOnce()
  expect(f.bound()).toEqual([{session:assistant,turn:5,task:first}])
  f.end(first,5)
  settle()
  await vi.waitFor(()=>expect(f.followup).toHaveBeenCalledTimes(2),{timeout:4000})
  expect(f.resolveAgent).toHaveBeenCalledExactlyOnceWith(assistant)
  expect(f.bound()).toEqual([{session:assistant,turn:5,task:first},{session:assistant,turn:6,task:second}])
  await f.dispose()
  expect(f.disposeQueueObserver).toHaveBeenCalledTimes(2)
  peerNotices.mockClear()
  f.end(second,6)
  f.queue(assistant,'arrived after closing UI')
  await vi.waitFor(()=>expect(peerNotices).toHaveBeenCalled(),{timeout:4000})
  expect(f.followup).toHaveBeenCalledTimes(2)
 }finally{await f.finish()}
})

it('does not load a cold agent for paused, stale or quarantined followups, and rebind never migrates retired work',async()=>{
 const f=fixture(),oldHome=process.env.DSH_HOME
 process.env.DSH_HOME=f.home
 try{
  const paused=f.queue(assistant,'paused')
  const stale=f.queue(assistant,'stale')
  f.daemon.db.writeTx(d=>{
   d.prepare("UPDATE tasks SET status='interrupted',status_reason='paused',control_intent='pause' WHERE id=?").run(paused)
   d.prepare('UPDATE tasks SET revision=2 WHERE id=?').run(stale)
  })
  await f.host.openAssistant()
  await checkpoint()
  expect(f.resolveAgent).not.toHaveBeenCalled()
  expect(f.followup).not.toHaveBeenCalled()
  const valid=f.queue(assistant,'retired, never transferred')
  f.daemon.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  await f.host.openAssistant()
  await checkpoint()
  expect(f.resolveAgent).not.toHaveBeenCalled()
  expect(f.followup).not.toHaveBeenCalled()
  f.daemon.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=0'))
  const replacement=await f.host.rebindAssistant(assistant,1,'desktop-rebind')
  await checkpoint()
  expect(replacement.sessionId).not.toBe(assistant)
  expect(f.create).toHaveBeenCalledExactlyOnceWith({sessionId:replacement.sessionId,cwd:f.workspace.path})
  expect(replacement).not.toHaveProperty('workspaceId')
  expect(f.workspace.sessionIds).toEqual([assistant])
  expect(f.resolveAgent).toHaveBeenCalledExactlyOnceWith(assistant) // explicit rebind verifies old idle state
  expect(f.followup).not.toHaveBeenCalled()
  expect(f.bound()).toEqual([])
  expect(f.daemon.db.readTx(d=>d.prepare("SELECT state FROM task_followups WHERE task_id=?").get(valid))).toEqual({state:'queued'})
 }finally{
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
  await f.finish()
 }
})

it('does not present daemon-owned work as native desktop jobs or scheduled reminders',()=>{
 vi.stubEnv('CLUSKIT_DESKTOP_SHELL','1')
 try{
  const inject=vi.fn(),openAssistant=vi.fn()
  installDesktopLifecycle({inject,cluskitDb:{controlPlane:{role:'ui'}}} as unknown as Context,{openAssistant})
  expect(inject).not.toHaveBeenCalled()
  expect(openAssistant).not.toHaveBeenCalled()
 }finally{vi.unstubAllEnvs()}
})
