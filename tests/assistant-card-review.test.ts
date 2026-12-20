import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Context} from '@deepseek-ai/cordis'
import {installCardReviewPane} from '../packages/plugin-ops-ui/client/card-review-pane.tsx'
import type {ActionCardProposal} from '@deepseek-ai/dsh-action-cards'
import {expect,it,vi} from 'vitest'
import {CardReviewGate,type CardReviewCall} from '../packages/plugin-ops-ui/client/card-review.ts'
import {AssistantStore,type Snapshot} from '../packages/plugin-ops-ui/client/model.ts'
import {checkCard,sealCard} from '../packages/plugin-ops-ui/src/cards.ts'
import {cardSnapshot,type CardView} from '../packages/plugin-ops-ui/src/cards-domains.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'

const sessionId='assistant',cardId='native-message' as ActionCardProposal['cardId']
function scene():Snapshot{return {phase:'ready',current:sessionId,data:{assistantSessionId:sessionId,assistantId:'logical',
 bindingRevision:1,recovery:{generation:1,quarantined:false},pendingCount:0,items:[],policy:{} as never}}}
const ref={sessionId,cardId,action:'cluskit.benchmark.preview'} as const
const preview:CardView={action:ref.action,title:'基准',brief:'核对',subject:{taskId:'task1'},actions:['authorize_benchmark_work'],
 state:'open',facts:{protocol:2,digest:'a'.repeat(64),steps:[{name:'hidden-output'}]}}
function harness(view:CardView=preview){
 const state={snapshot:scene(),mounted:sessionId,view:structuredClone(view) as CardView|null}
 const act=vi.fn(async(verb:string)=>({status:'settled',decision:{cardId,action:view.action,phase:verb}}))
 const rpc=vi.fn(async(method:string,q:any)=>method==='cardView'?structuredClone(state.view):act(q.verb))
 const gate=new CardReviewGate(()=>state.snapshot,()=>state.mounted,rpc as CardReviewCall)
 const target={...ref,action:view.action}
 const open=()=>gate.open(target)!
 const signal=new AbortController()
 return {state,rpc,act,gate,open,signal,read:(id:unknown=open())=>gate.read(id,signal.signal)}
}

it('sends only ephemeral navigation, fails on restored or stale intent, guest read denial and wrong action',async()=>{
 const {open,read,state,rpc,gate}=harness(),nav=open()
 expect(JSON.stringify(nav)).not.toMatch(/assistant|native-message|task1|hidden-output/)
 expect(rpc).not.toHaveBeenCalled()
 const next=open()
 await expect(read(nav)).resolves.toBeNull()
 await expect(read({...next,cardId:'other'})).resolves.toBeNull()
 expect(rpc).not.toHaveBeenCalled()
 rpc.mockRejectedValueOnce(Error('ops_ui_owner_required'))
 await expect(read(next)).resolves.toBeNull()
 state.view!.action='cluskit.discovery.review'
 await expect(read(next)).resolves.toBeNull()
 expect(rpc).toHaveBeenCalledWith('cardView',{sessionId,cardId},expect.any(AbortSignal))
 gate.clear();expect(gate.resolve(next)).toBeNull()
})

it.each(['generation','binding','owner','session','disconnect','quarantine','hide','abort'] as const)('refuses %s during final read, never dispatches',async reason=>{
 const {read,state,rpc,signal,act}=harness()
 const review=(await read())!
 rpc.mockImplementationOnce(async()=>{
  const d=state.snapshot.data!
  switch(reason){
   case 'generation':d.recovery.generation++;break
   case 'binding':d.bindingRevision=2;break
   case 'owner':d.assistantId='other';break
   case 'session':state.snapshot={...scene(),current:'foreign'};break
   case 'disconnect':state.snapshot={...scene(),phase:'disconnected'};break
   case 'quarantine':d.recovery.quarantined=true;break
   case 'hide':state.mounted='';break
   case 'abort':signal.abort();break
  }
  return preview
 })
 expect((await review.act('authorize_benchmark_work')).status).toBe('refused')
 expect(act).not.toHaveBeenCalled()
})

it.each([
 {action:'cluskit.discovery.review',subject:{batchId:'batch'},verb:'admit_selected',facts:{candidates:[{id:'row',state:'ready'}]},payload:{candidateIds:['row']}},
 {action:'cluskit.mcp.tool_review',subject:{connectionId:'connection'},verb:'save_authorized_tools',facts:{tools:[{name:'tool',digest:'a'.repeat(64),allowed:true,authorized:false}]},payload:{toolName:'tool',digest:'a'.repeat(64),authorized:true}},
] as const)('review of $action needs no invented task; submit through same native key and selected payload',async example=>{
 const {read,rpc}=harness({...preview,action:example.action,subject:{...example.subject},actions:[example.verb],facts:JSON.parse(JSON.stringify(example.facts))})
 const review=(await read())!
 expect(review.view.subject.taskId).toBeUndefined()
 await review.act(example.verb,JSON.parse(JSON.stringify(example.payload)))
 expect(rpc.mock.calls.at(-1)).toEqual(['actCard',{sessionId,cardId,verb:example.verb,payload:example.payload}])
})

it('never infers writes from labels or state; keeps acceptance distinct from activation',async()=>{
 const {read,state,act}=harness({...preview,action:'cluskit.pod.delivery_gate',facts:{stage:'accepted'},actions:[]})
 const accepted=(await read())!
 for(const verb of ['activate_in_service','accept_only','dismiss','lock_and_start'])expect((await accepted.act(verb)).status).toBe('refused')
 state.view!.state='expired';state.view!.actions=['accept_only']
 expect((await (await read())!.act('accept_only')).status).toBe('refused')
 expect(act).not.toHaveBeenCalled()
})

it('preview, first and final authorization are separate; stale digest, late clicks and repeated submissions never advance a phase',async()=>{
 const {read,state,act}=harness()
 const nav=(await read())!
 expect((await nav.act('approve_benchmark_work_final')).status).toBe('refused')
 state.view!.facts={...preview.facts,digest:'b'.repeat(64)}
 expect((await nav.act('authorize_benchmark_work')).status).toBe('refused')
 for(const verb of ['authorize_benchmark_work','approve_benchmark_work']){
  state.view!.actions=[verb]
  const current=(await read())!
  const [one,two]=await Promise.all([current.act(verb),current.act(verb)])
  expect(one.status).toBe('settled');expect(two.status).toBe('refused')
  expect((await current.act(verb)).status).toBe('refused')
 }
 expect(act.mock.calls.map(([verb])=>verb)).toEqual(['authorize_benchmark_work','approve_benchmark_work'])
})

it('an unconfirmed write remains read-only even across re-open, using the same card for the receipt',async()=>{
 const {read,rpc,state,act}=harness()
 act.mockRejectedValueOnce(Error('lost_ack'))
 expect((await (await read())!.act('authorize_benchmark_work')).status).toBe('unconfirmed')
 const retry=(await read())!
 expect(retry.uncertain).toBe(true);expect(retry.view.actions).toEqual([])
 expect((await retry.act('authorize_benchmark_work')).status).toBe('refused')
 state.view={...preview,state:'settled',actions:[]}
 expect((await read())!.view.state).toBe('settled')
 expect(act).toHaveBeenCalledTimes(1)
 for(const [,request] of rpc.mock.calls)expect(request).toMatchObject({sessionId,cardId})
})

it('does not trust a result for another card or replay an unknown command through another tab',async()=>{
 const {read,act}=harness()
 act.mockResolvedValueOnce({status:'settled',decision:{cardId:'other' as typeof cardId,action:ref.action,phase:'confirmed'}})
 expect((await (await read())!.act('authorize_benchmark_work')).status).toBe('unconfirmed')
 expect((await read())!.view.actions).toEqual([])
 expect(act).toHaveBeenCalledTimes(1)
})

it('invalidates navigation on A → B → A even without a surviving component',async()=>{
 const {open,gate,state,read,rpc}=harness()
 const target=open()
 state.mounted='other';gate.invalidate()
 state.mounted=sessionId
 expect(await read(target)).toBeNull()
 expect(rpc).not.toHaveBeenCalled()
})

it('registers only a private native pane; passive mount, failure and reload never send RPCs',async()=>{
 // The pinned host only exports the registry type on Context. Load its real
 // implementation for this fixture without pulling its private dev-only
 // source dependencies into the application's TypeScript project.
 const file='../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
 const {SidebarRightTabRegistry}:{SidebarRightTabRegistry:new(ctx:Context)=>Context['sidebarRightTabs']}=await import(file)
 const host=new Context(),tabs=new SidebarRightTabRegistry(host)
 const bindings=new Set<()=>void>()
 const mounted={getSnapshot:()=>sessionId,subscribe:(fn:()=>void)=>{bindings.add(fn);return ()=>bindings.delete(fn)}}
 const openTab=vi.fn(),rpc=vi.fn(async():Promise<never>=>{throw Error('passive')})
 const slots={inject:(_name:string,install:()=>()=>void)=>install(),register:vi.fn(()=>()=>{})}
 const store=new AssistantStore(async()=>scene().data!)
 const kind='cluskit-card-review'
 let open:ReturnType<typeof installCardReviewPane>|undefined
 try{
  host.provide('sidebarRight',{mounted,openTab})
  host.provide('sidebarRightTabs',tabs)
  host.provide('slots',slots)
  store.select(sessionId);await Promise.resolve()
  for(let i=0;i<2;i++){
   const owner=await host.plugin({name:'test-review',inject:['slots','sidebarRightTabs','sidebarRight'],
    apply(ctx){open=installCardReviewPane(ctx,store,rpc,()=>null)}})
   expect(tabs.get(kind)).toMatchObject({id:kind,keepMounted:false})
   expect(tabs.get(kind)?.guide).toBeUndefined()
   expect(tabs.get(kind)?.patterns).toBeUndefined()
   expect(bindings.size).toBe(1)
   expect(open!({...ref,sessionId:'foreign'})).toBe(false)
   openTab.mockImplementationOnce(()=>{throw Error('unavailable')})
   expect(open!(ref)).toBe(false)
   expect(open!(ref)).toBe(true)
   expect(openTab).toHaveBeenLastCalledWith(kind,{params:{intent:expect.any(String)}})
   await owner.dispose()
   expect(tabs.get(kind)).toBeUndefined()
   expect(bindings.size).toBe(0)
   expect(open!(ref)).toBe(false)
  }
  expect(slots.register).toHaveBeenCalledTimes(4)
  expect(rpc).not.toHaveBeenCalled()
 }finally{store.close();await host.fiber.dispose()}
})

it('uses the real signed card and SQLite snapshot without writes or reissuing on generation change',async()=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'review-read-'))),db=new OpsDatabase(join(dir,'ops.db'),true)
 try{
  new AssistantIdentity(db).bind(sessionId)
  const taskId=new TaskControl(db).createTask(sessionId,'原图','benchmark'),key=randomBytes(32)
  const action='cluskit.chart.metric_view',proposal:ActionCardProposal={cardId,action,turn:1,title:'not authority',brief:'ignored',
   details:sealCard(key,{schema:1,session:sessionId,turn:1,cardId,generation:1,bindingRevision:1,proof:{action,taskId}})}
  const state=scene(),ctx={cluskitDb:db} as unknown as Context
  const rpc=vi.fn(async(method:string,q:{sessionId:string;cardId:string})=>{
   if(method!=='cardView'||q.cardId!==cardId)throw Error('read_only')
   const signed=checkCard(key,q.sessionId,proposal)
   return cardSnapshot(ctx,q.sessionId,signed.proof,signed.generation,v=>createHash('sha256').update(JSON.stringify(v)).digest('hex'))
  })
  const gate=new CardReviewGate(()=>state,()=>sessionId,rpc as CardReviewCall)
  const params=gate.open({...ref,action}),signal=new AbortController().signal
  const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
  const before=changes()
  expect((await gate.read(params,signal))?.view).toMatchObject({action,state:'open',subject:{taskId},actions:['refresh_snapshot']})
  expect(changes()).toBe(before)
  db.writeTx(d=>d.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  expect((await gate.read(params,signal))?.view).toMatchObject({state:'expired',actions:[]})
  expect(rpc.mock.calls.map(([method])=>method)).toEqual(['cardView','cardView'])
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

// Node sees the host package's empty apply(), not the browser ModuleLoader.
// Stub only primitive tags. Render the production summary and review logic;
// this checks button placement, not native browser behavior.
vi.mock('../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/index.js',async()=>{
 const path='../packages/plugin-ops-ui/node_modules/react/index.js'
 const {createElement}=await import(path)
 return {Button:'button',Tag:'span',Checkbox:'input',IconChevronDownOutlineRegular:'i',
  PermissionIconReadOnlyRegular:'i',PermissionIconReadOnlyMedium:'i',
  PermissionIconWorkspaceWriteRegular:'i',PermissionIconWorkspaceWriteMedium:'i',
  PermissionIconFullAccessRegular:'i',PermissionIconFullAccessMedium:'i',
  PermissionIconAutoReviewRegular:'i',PermissionIconAutoReviewMedium:'i',
  IconSearchOutlineRegular:'i',IconFullscreenOutlineRegular:'i',Modal:'div',
  DisclosureRow:({title}:{title:string})=>createElement('span',null,title)}
})
async function renderer(){
 const reactPath='../packages/plugin-ops-ui/node_modules/react/index.js'
 const domPath='../packages/plugin-ops-ui/node_modules/react-dom/server.node.js'
 const {createElement}=await import(reactPath)
 const {renderToStaticMarkup}=await import(domPath)
 const {BusinessSummary,ReviewBody}=await import('../packages/plugin-ops-ui/client/biz-cards.tsx')
 return {
  summary:(view:CardView,phase?:string):string=>renderToStaticMarkup(createElement(BusinessSummary,{view,phase,open:()=>false})),
  details:(view:CardView):string=>renderToStaticMarkup(createElement(ReviewBody,{source:{...ref,action:view.action},review:{view,uncertain:false,act:()=>{throw Error('unexpected action')}},refresh:()=>{},call:()=>{throw Error('unexpected RPC')}})),
 }
}

it('central cards keep a native navigation button but never expose evidence, selections, or approval controls',async()=>{
 const {summary,details}=await renderer()
 const views:CardView[]=[
  {...preview,facts:{...preview.facts,profile:'profile',version:3,destructive:true}},
  {...preview,action:'cluskit.discovery.review',subject:{batchId:'batch'},actions:['admit_selected','defer'],facts:{candidates:[{id:'a',label:'node',serial:'private-serial',state:'ready'}]}},
  {...preview,action:'cluskit.mcp.tool_review',subject:{connectionId:'conn'},actions:['save_authorized_tools'],facts:{tools:[{name:'private-tool',allowed:true,authorized:false}]}},
  {...preview,action:'cluskit.workspace.publish',actions:['confirm_publish'],facts:{path:'hidden-file',diff:'private-diff'}},
  {...preview,action:'cluskit.action.review',actions:['confirm_action'],facts:{destructive:true,steps:[{action:'repair',arguments:'private-args'}]}},
  {...preview,action:'cluskit.pod.delivery_gate',actions:['accept_only'],facts:{}},
  {...preview,action:'cluskit.delivery.gate',actions:['accept_only'],facts:{}},
  {...preview,action:'cluskit.chart.metric_view',actions:['refresh_snapshot'],facts:{}},
 ]
 const expected=['授权并预演本次基准','确认纳管选中设备','授权此工具','确认保存报告','确认并启动这组动作','签署交付验收','签署交付验收','刷新快照']
 for(const [i,v] of views.entries()){
  const html=summary(v)
  expect(html.match(/<button\b/g)?.length??0).toBeGreaterThanOrEqual(1)
  expect(html).not.toMatch(/锁定并启动|确认上线|关闭卡片/u)
  expect(html).not.toContain(expected[i])
  const right=details(v)
  expect(right).toContain(expected[i])
  expect(right).not.toMatch(/锁定并启动|确认上线|关闭卡片/u)
 }
 expect(summary(views[0]!,'confirm_required')).toContain('确认已记录')
 expect(summary(views[0]!,'benchmark_previewed')).toContain('本次基准已授权')
 expect(summary(views[0]!)).toContain('profile · v3')
 expect(details(views[1]!)).toContain('private-serial')
 // Ledger has moved on, but the original card must still identify its own subset.
 const settled:CardView={...views[1]!,state:'settled',actions:[],facts:{total:2,receipt:{count:1,selected:1,defer:false},
  candidates:[{id:'a',label:'node-a',state:'admitted',receiptState:'admitted'},{id:'b',label:'node-b',state:'admitted',receiptState:'unselected'}]}}
 expect(summary(settled)).toContain('本次已纳管 1 台 · 已选 1 台 / 共 2 台')
 expect(details(settled)).toContain('未选择')
 expect(details(settled)).not.toContain('确认纳管选中设备')
 expect(details(views[3]!)).toContain('private-diff')
 expect(details({...views[5]!,actions:[],facts:{stage:'accepted'}})).not.toMatch(/签署验收|确认上线/u)
})
