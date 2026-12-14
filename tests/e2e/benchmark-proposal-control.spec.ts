import {expect,test} from '@playwright/test'
import {benchmarkRouter,submitBenchmark,benchmarkInputCard,reviewBenchmarkProvider} from './benchmark-intake-support.ts'
import {join} from 'node:path'
import {realpath,readFile,writeFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {privateProfile,openWithAuth,startHost} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant} from './m12-g7-support.ts'
import {provision} from '../fixtures/benchmark-witness.ts'
import {openStore} from '../../packages/plugin-ops-store/src/inspect.ts'
import {Lifecycle} from '../../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {AssetIdentity} from '../../packages/plugin-cluster-ledger/src/identity.ts'
import {BenchmarkProfiles} from '../../packages/plugin-cluskit-ops/src/profiles.ts'

const prompt='请在 e2e-hpl-node 上预演并运行 HPL 小规模验收，先让我核对资源。'
async function arrange(home:string,targetName:string){
 const store=openStore(home,()=>{})
 try{
  const ledger=new AssetIdentity(store.db),batchId='bench-e2e'
  ledger.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.90',hostname:targetName,serial:'E2E-SN-A',health:'healthy'}]})
  const preview=ledger.previewBatch(batchId),node=ledger.admitBatch({batchId,previewDigest:preview.previewDigest,requestKey:'setup:admit',reason:'已核对测试节点'}).items[0]!.objectRef!
  const revision=store.db.readTx(d=>Number(d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision))
  new Lifecycle(store.db).apply({objectRef:node,targetState:'pending_debug',reason:'复核通过',requestKey:'bench-test:review',expectedRevision:revision,expectedGeneration:1,expectedTopologyRevision:1})
  const after=store.db.readTx(d=>Number(d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision))
  new Lifecycle(store.db).apply({objectRef:node,targetState:'debugging',reason:'隔离协议就绪',requestKey:'bench-test:debug',expectedRevision:after,expectedGeneration:1,expectedTopologyRevision:1})
  const profiles=new BenchmarkProfiles(store.db),draft=profiles.manageProfileDraft({profileId:'accept-hpl',name:'HPL 小规模验收',spec:{steps:[{
   id:'hpl',dependsOn:[],mandatory:true,verification:'auto_verifiable',parserVersion:'cluskit-hpl-v1',scopeKind:'node',nodeCount:1,deviceCount:0,
   concurrency:1,args:{benchmark:'hpl',protocol:'ssh',mode:'single',percent:0.01},metrics:{Rmax:{unit:'TFLOPS',min:0.005}},weight:1,acceptanceEvidenceTtlMs:300000,
  }]},requestKey:'setup:draft'})
  profiles.publishProfile({draftId:draft.draftId,expectedRevision:draft.revision,requestKey:'setup:publish'})
  return node
 }finally{store.close()}
}

test('published profile proposal → native owner preview → one admitted run, original-key lookup and qualified evidence',async({page,context})=>{
 test.setTimeout(145_000)
 const p=await privateProfile(),sid=await arrangeG7Assistant(p.home),ref=await arrange(p.home,'e2e-hpl-node')
 const install=provision(await realpath(p.dir));install.mode({})
 const query=(sql:string)=>{const db=new DatabaseSync(join(p.home,'cluskit','ops.db'),{readOnly:true});try{return db.prepare(sql).all()}finally{db.close()}}
 const router=await benchmarkRouter(),{routed}=router
 let host:Awaited<ReturnType<typeof startHost>>|undefined
 try{

  await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([
   router.patch,
   {id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:install.source.command,env:install.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxParallelism:1,maxConcurrentOperations:1}}}},
  ]),{flag:'wx',mode:0o600})
  host=await startHost(p,router.env);await openWithAuth(page,context,host,true);await openAssistant(page)
  await router.configure(page)
  const todo=page.getByTestId('cluskit-todo-panel')
  expect(query('SELECT * FROM action_binding_heads')).toEqual([])
  const unclear='请在这台节点上运行 HPL 小规模验收。'
  await submitBenchmark(page,sid,unclear)
  await expect(page.getByText(/请明确一个节点或 POD 名称/u).first()).toBeVisible({timeout:20000})
  expect(query('SELECT * FROM tasks')).toEqual([]);expect(query('SELECT * FROM ops_operations')).toEqual([])
  const {summary,reviewPane:card,cardId,saved,assertNoStart}=await benchmarkInputCard(page,{home:p.home,sessionId:sid,prompt,targetRef:ref,profileId:'accept-hpl'})
  await expect.poll(()=>query('SELECT draft_id FROM benchmark_plan_previews WHERE presented_at IS NOT NULL').length,{timeout:20000}).toBe(1)
  expect(routed).toEqual([unclear,prompt])
  const [d]=query('SELECT draft_id,session_id,presented_at,task_id FROM benchmark_plan_previews')
  expect(d).toMatchObject({task_id:saved.taskId,draft_id:saved.draftId})
  expect(cardId).toMatch(/^cluskit-card-/u);await expect(card).toContainText('e2e-hpl-node');await expect(card).toContainText('1. hpl');await expect(card).toContainText('accept-hpl · v1')
  expect(query('SELECT id FROM tasks')).toEqual([{id:d!.task_id}])
  expect(query('SELECT * FROM work_mandates')).toEqual([])
  expect(query('SELECT * FROM task_runs')).toEqual([])
  expect(d).toMatchObject({session_id:sid,presented_at:expect.any(Number)})
  expect(query('SELECT * FROM benchmark_runs')).toEqual([]);expect(query('SELECT * FROM ops_operations')).toEqual([])
  expect(query('SELECT t.status,t.status_reason FROM tasks t JOIN benchmark_plan_previews p ON p.task_id=t.id')).toEqual([{status:'waiting_user',status_reason:'approval_required'}])
  const reopened=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'cluskit.benchmark.preview',draftId:d!.draft_id})
  expect(reopened.cardId).toBe(cardId);await expect(summary).toHaveCount(1);await expect(card).toHaveCount(1)
  expect(await invoke(page,'cluskit.ui/actCard',{sessionId:sid,cardId,verb:'lock_and_start'})).toMatchObject({status:'refused'})
  expect(query('SELECT * FROM action_binding_heads')).toEqual([])
  await reviewBenchmarkProvider(page,card,cardId,sid,true)
  assertNoStart()
  expect(query('SELECT enabled FROM action_binding_heads')).toEqual([{enabled:1}])
  expect(query('SELECT * FROM physical_holds')).toEqual([])
  expect(query('SELECT * FROM router_model_charges')).toHaveLength(2)
  expect(query('SELECT * FROM run_model_charges')).toEqual([])
  await card.getByRole('button',{name:'授权并预演本次基准',exact:true}).click()
  await expect(card.getByRole('button',{name:'批准这组基准动作',exact:true})).toBeVisible()
  expect(query('SELECT issuer_kind,input_id,quote,span_start,span_end FROM action_owner_commands')).toEqual([{issuer_kind:'input',input_id:saved.inputId,quote:prompt,span_start:0,span_end:prompt.length}])
  expect(query('SELECT target_ref,profile_id FROM benchmark_runs')).toEqual([{target_ref:ref,profile_id:'accept-hpl'}])
  expect(query('SELECT * FROM ops_operations')).toEqual([])
  await card.getByRole('button',{name:'批准这组基准动作',exact:true}).click()
  await expect(card.getByRole('button',{name:'最终确认启动基准',exact:true})).toBeVisible()
  expect(query('SELECT * FROM ops_operations')).toEqual([]);expect(query('SELECT * FROM physical_holds')).toEqual([])
  await card.getByRole('button',{name:'最终确认启动基准',exact:true}).click()
  await expect.poll(async()=>(await invoke<{ready:boolean}>(page,'cluskit.bench/doubleCoverage',{taskId:d!.task_id})).ready,{timeout:30000}).toBe(true)
  expect(query('SELECT task_id FROM benchmark_runs')).toEqual([{task_id:d!.task_id}])
  expect(query('SELECT status FROM benchmark_steps')).toEqual([{status:'completed'}])
  expect(query('SELECT * FROM physical_holds WHERE released_at IS NULL').length).toBeGreaterThan(0)
  const taskToggle=todo.getByRole('button',{name:/^任务/u})
  if(await taskToggle.getAttribute('aria-expanded')==='false')await taskToggle.click()
  const task=todo.getByRole('button',{name:'查看详情：e2e-hpl-node · HPL 小规模验收',exact:true})
  await expect(task).toBeVisible();await task.click()
  await expect(page.getByRole('region',{name:'事项详情',exact:true})).toHaveAttribute('data-cluskit-dock-task',saved.taskId)
  await page.getByTestId('cluskit-action-task').getByRole('button',{name:'释放已验证资源',exact:true}).click()
  await page.getByRole('dialog',{name:'释放已验证资源',exact:true}).getByRole('button',{name:'释放已验证资源',exact:true}).click()
  await expect.poll(()=>query('SELECT * FROM physical_holds WHERE released_at IS NULL')).toEqual([])
  const calls=(await readFile(join(install.tasks,'bench-calls.jsonl'),'utf8')).trim().split('\n').map(s=>JSON.parse(s))
  expect(calls.filter(c=>c.name==='bench_run')).toHaveLength(1)
  const key=calls.find(c=>c.name==='bench_run').args.idempotency_key
  expect(calls.filter(c=>c.name==='task_status').every(c=>c.args.idempotency_key===key)).toBe(true)
  expect(calls.some(c=>c.name==='task_status')).toBe(true)
 }catch(e){throw Error('native benchmark proposal: '+JSON.stringify(routed)+'; rows='+JSON.stringify(query('SELECT draft_id,task_id,presented_at FROM benchmark_plan_previews'))+'; '+(host?.logs().slice(-2400)??'setup'),{cause:e})}
 finally{await host?.close();await router.close();await p.close()}
})
