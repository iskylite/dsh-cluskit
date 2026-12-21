import {readFileSync} from 'node:fs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {afterEach,describe,expect,it,vi} from 'vitest'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskRuntime} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {OpsUiRemote} from '../packages/plugin-ops-ui/src/index.ts'
import {formatExecutionEffort} from '../packages/plugin-ops-ui/client/worker-projection-tab.tsx'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const fn of cleanup.splice(0).reverse())fn()})

const clientDir=resolve(import.meta.dirname,'../packages/plugin-ops-ui/client')
const readClient=(rel:string)=>readFileSync(resolve(clientDir,rel),'utf8')

function ruleBody(css:string,selector:string):string{
 const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
 const match=css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
 if(!match)throw new Error(`Selector not found: ${selector}`)
 return match[1]!
}

function setupFixture(modelRef:string,policyRevision=12){
 const home=mkdtempSync(join(tmpdir(),'worker-proj-model-'))
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const handle=openStore(home,()=>{})
 cleanup.push(()=>handle.close())
 const owner=acquireRuntimeOwner(home,'embedded')
 cleanup.push(()=>owner.close())
 const db=handle.db
 const inbox=new AssistantInbox(db,()=>1_700_000_000_000)
 const runtime=new TaskRuntime(db,owner,()=>1_700_000_000_000)
 db.writeTx(d=>{
  d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run()
  d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model',?,?,1,?,1)").run(modelRef,modelRef,policyRevision)
 })
 const admitted=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content:'排查 p6c9 BMC 固件'})
 const committed=inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:admitted.inputId,kind:'accept',title:'排查 p6c9 BMC 固件'}]})
 const taskId=committed.results[0]!.taskId!
 return {db,runtime,taskId}
}

function invokeWorkerProjection(db:unknown,taskId:string,llm?:{resolveModelInfo:ReturnType<typeof vi.fn>}){
 const fakeSelf={
  owner:()=>({}),
  ctx:{
   cluskitDb:db,
   ...(llm?{llm}:{}),
   agents:undefined,
   sessionQuery:undefined,
  },
 }
 return OpsUiRemote.prototype.workerProjection.call(fakeSelf as unknown as OpsUiRemote,{sessionId:'assistant',taskId})
}

describe('workerProjection executionModel resolution',()=>{
 it('resolves explicit reasoningEffort and enriches display names from ctx.llm',async()=>{
  const h=setupFixture(JSON.stringify(['group','deepseek-v4.1','high']),12)
  h.runtime.claimNext()
  const resolveModelInfo=vi.fn(async()=>({
   name:'DeepSeek V4.1',
   reasoning:{
    defaultEffort:'medium',
    efforts:[{id:'low',name:'低'},{id:'medium',name:'中'},{id:'high',name:'高'}],
   },
  }))
  const res=await invokeWorkerProjection(h.db,h.taskId,{resolveModelInfo})
  expect(resolveModelInfo).toHaveBeenCalledWith('group','deepseek-v4.1',expect.any(AbortSignal))
  expect(res.executionModel).toEqual({
   provider:'group',
   model:'deepseek-v4.1',
   modelName:'DeepSeek V4.1',
   reasoningEffort:'high',
   effortLabel:'高',
   effortSource:'explicit',
   policyRevision:12,
  })
 })

 it('falls back to catalog defaultEffort when model_ref omits reasoningEffort',async()=>{
  const h=setupFixture('group/deepseek-v4.1',7)
  h.runtime.claimNext()
  const resolveModelInfo=vi.fn(async()=>({
   name:'DeepSeek V4.1',
   reasoning:{
    defaultEffort:'medium',
    efforts:[{id:'low',name:'低'},{id:'medium',name:'中'},{id:'high',name:'高'}],
   },
  }))
  const res=await invokeWorkerProjection(h.db,h.taskId,{resolveModelInfo})
  expect(res.executionModel).toEqual({
   provider:'group',
   model:'deepseek-v4.1',
   modelName:'DeepSeek V4.1',
   reasoningEffort:'medium',
   effortLabel:'中',
   effortSource:'default',
   policyRevision:7,
  })
  expect(formatExecutionEffort(res.executionModel!)).toBe('默认 (中)')
 })

 it('gracefully falls back to frozen route ids when resolveModelInfo fails or ctx.llm is absent',async()=>{
  const h=setupFixture(JSON.stringify(['group','deepseek-v4.1','high']),9)
  // Intentionally do NOT claim so fallback to runs[0].model_ref is also verified.
  const failingLlm={resolveModelInfo:vi.fn(async()=>{throw new Error('catalog_offline')})}
  const res1=await invokeWorkerProjection(h.db,h.taskId,failingLlm)
  expect(res1.executionModel).toEqual({
   provider:'group',
   model:'deepseek-v4.1',
   modelName:'deepseek-v4.1',
   reasoningEffort:'high',
   effortLabel:'high',
   effortSource:'explicit',
   policyRevision:9,
  })
  const res2=await invokeWorkerProjection(h.db,h.taskId)
  expect(res2.executionModel).toEqual(res1.executionModel)
 })
})

describe('Worker projection footer aligns with native DSH ModelSelect selected state',()=>{
 it('renders readout in both Worker and Subagent footers without icon or chevron',()=>{
  const tsx=readClient('worker-projection-tab.tsx')
  const fnStart=tsx.indexOf('export function WorkerExecutionModelReadout')
  const fnEnd=tsx.indexOf('\nexport ',fnStart+1)
  const fnBody=tsx.slice(fnStart,fnEnd>fnStart?fnEnd:tsx.length)
  expect(fnBody).toContain('data-testid="cluskit-wp-execution-model"')
  expect(fnBody).toContain('cluskit-wp-model-label')
  expect(fnBody).toContain('cluskit-wp-model-effort')
  expect(fnBody).not.toMatch(/Icon|<svg/i)
  const usages=tsx.match(/<WorkerExecutionModelReadout\b/g)??[]
  expect(usages.length).toBe(2)
 })

 it('uses exact native DSH typography, tokens, and single-row SVG footer layout in dock.css',()=>{
  const css=readClient('dock.css')
  const composer=ruleBody(css,'.cluskit-wp-readonly-composer')
  expect(composer).toMatch(/flex-wrap\s*:\s*nowrap/)
  expect(composer).toMatch(/height\s*:\s*40px/)
  expect(composer).toMatch(/overflow\s*:\s*hidden/)
  const readout=ruleBody(css,'.cluskit-wp-model-readout')
  expect(readout).toMatch(/gap\s*:\s*4px/)
  expect(readout).toMatch(/background\s*:\s*transparent/)
  expect(readout).toMatch(/border\s*:\s*none/)
  expect(readout).toMatch(/font-size\s*:\s*13px/)
  expect(readout).toMatch(/line-height\s*:\s*20px/)
  expect(readout).toMatch(/font-weight\s*:\s*400/)
  expect(ruleBody(css,'.cluskit-wp-model-label')).toMatch(/var\(--dsw-alias-label-secondary\)/)
  expect(ruleBody(css,'.cluskit-wp-model-label')).toMatch(/text-overflow\s*:\s*ellipsis/)
  const effort=ruleBody(css,'.cluskit-wp-model-effort')
  expect(effort).toMatch(/flex\s*:\s*none/)
  expect(effort).toMatch(/white-space\s*:\s*nowrap/)
  expect(effort).toMatch(/var\(--dsw-alias-label-caption/)
 })
})
