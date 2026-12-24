import {expect,it,vi} from 'vitest'
import {auditSnapshot,conversationExport,installAssistantMenu,taskHistory} from '../packages/plugin-ops-ui/client/assistant-menu.ts'
import type {UiState} from '../packages/plugin-ops-ui/src/contract.ts'
import {AssistantStore} from '../packages/plugin-ops-ui/client/model.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives',()=>({writeClipboard:async()=>true}))
const state:UiState={
 assistantId:'logical',assistantSessionId:'display',bindingRevision:1,recovery:{quarantined:false,generation:1},
 pendingCount:0,policy:{revision:3,active:{mode:'single_model',router:null,worker:'private-model',eval:null},
  effectiveNext:{mode:'single_model',router:null,worker:'private-model',eval:null}},
 items:[{id:'private-id',title:'private-title',status:'active',reason:'private-reason',controlIntent:'run',controlRevision:1,revision:2,anchorTurnId:null,
  updatedAt:123,worker:{state:'running',summary:'private-report'},children:[{id:'private-child',kind:'operation',status:'running',label:'private-label',remoteJobId:'private-job'}]}],
}

it('exports task and executor statuses without names, identifiers, addresses or reports',()=>{
 const snapshot=auditSnapshot(state)
 expect(snapshot.tasks).toMatchObject([{status:'进行中',worker:'running',children:[{kind:'operation',status:'远端运行中'}]}])
 expect(JSON.stringify(snapshot)).not.toMatch(/private|logical|display/)
})

it('pages only the assistant timeline in display order and strips metadata and credential fields',async()=>{
 const call=vi.fn().mockResolvedValueOnce({items:[{sessionId:'display',kind:'reply',createdAt:3,content:'你好',reasoning:'private-thinking'}],nextCursor:'earlier'})
  .mockResolvedValueOnce({items:[{sessionId:'display',kind:'input',createdAt:2,content:'密码：private-value\n后续消息',messageId:'private-id'}]})
 const signal=new AbortController().signal
 const result=await conversationExport('display',call,signal)
 expect(call).toHaveBeenLastCalledWith('assistantTimeline',{sessionId:'display',before:'earlier',limit:50},signal)
 expect(result).toEqual([{kind:'input',createdAt:2,content:'[已脱敏]\n后续消息'},{kind:'reply',createdAt:3,content:'你好'}])
 await expect(conversationExport('display',vi.fn().mockResolvedValue({items:[],nextCursor:'repeat'}),signal)).rejects.toThrow(/cursor/)
 await expect(conversationExport('display',vi.fn().mockResolvedValue({items:[{sessionId:'other',kind:'reply'}]}),signal)).rejects.toThrow(/export/)
})

it('only adds header actions to the active assistant and withdraws stale commands on navigation',async()=>{
 const store=new AssistantStore(async()=>state)
 store.select('display');await Promise.resolve()
 const panel={activePanelId:'cluskit-assistant'}
 const settings=vi.fn(),register=vi.fn(),heading=vi.fn()
 const ctx={effect:(run:()=>void)=>run(),get:()=>({list:{getSnapshot:()=>({projectionsBySession:{},byId:{}})}}),
  slots:{inject:(_:string,run:()=>void)=>run(),register:heading},contextMenus:{register},layout:{panelInfo:{getSnapshot:()=>panel}}}
 vi.stubGlobal('document',{querySelector:()=>null})
 try{
  installAssistantMenu(ctx as never,store,settings,vi.fn())
  const menu=register.mock.calls[0]![0]
  expect(menu.target).toBe('sessionHeader')
  expect(menu.resolve({sessionId:'normal'})).toEqual([])
  const actions=menu.resolve({sessionId:'display'})
  expect(actions.map((entry:{id:string})=>entry.id)).toEqual(['panel','conversation','directory','history','audit','settings','ledger','files'])
  expect(actions.map((a:{afterContent?:boolean})=>!!a.afterContent)).toEqual([false,false,false,true,true,true,true,true])
  expect(actions[0].label).toBe('切换会话面板停靠 / 浮窗')
  const label=(sessionId:string)=>heading.mock.calls[0]![1]({target:{kind:'sessionHeader',value:{sessionId}}})
  expect(label('display')).toBe('运维扩展')
  expect(label('normal')).toBeNull()
  actions[5].run()
  expect(settings).toHaveBeenCalledWith('policy')
  panel.activePanelId='other'
  actions[6].run()
  expect(settings).toHaveBeenCalledTimes(1)
  expect(menu.resolve({sessionId:'display'})).toEqual([])
 }finally{vi.unstubAllGlobals();store.close()}
})

it('only exports public run timings and counts from each worker history',async()=>{
 const call=vi.fn().mockResolvedValue({
  task:{taskId:'private-id'},budget:{calls:2,reservedTokens:240,unknown:0},
  runs:[{runId:'private-run',executionSessionId:'private-session',createdAt:1,updatedAt:2,state:'completed'}],
  reports:[{runId:'private-run',summary:'private-summary',storedAt:2,appliedAt:3,staleReason:null}],
  inputs:[{content:'private-input'}],
 })
 const result=await taskHistory('display',state,call,new AbortController().signal)
 expect(JSON.stringify(result)).not.toContain('private')
 expect(result).toMatchObject([{number:1,budget:{calls:2},runs:[{state:'completed',reports:[{appliedAt:3}]}]}])
})
