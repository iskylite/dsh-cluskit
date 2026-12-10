import {expect,test} from '@playwright/test'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {realpath,readFile,writeFile} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {privateProfile,nativeComposer,openWithAuth} from './m9-support.ts'
import {invoke,openAssistant} from './m10-support.ts'
import {arrangeG7Assistant,g7Credential,startG7Host} from './m12-g7-support.ts'
import {provision} from '../fixtures/benchmark-witness.ts'
import {openStore} from '../../packages/plugin-ops-store/src/inspect.ts'
import {Lifecycle} from '../../packages/plugin-cluster-ledger/src/lifecycle.ts'
import {AssetIdentity} from '../../packages/plugin-cluster-ledger/src/identity.ts'
import {BenchmarkProfiles} from '../../packages/plugin-cluskit-ops/src/profiles.ts'

const prompt='请预演并运行这台测试节点的 HPL，先让我核对资源。'
async function arrange(home:string,targetName:string){
 const store=openStore(home,()=>{})
 try{
  const ledger=new AssetIdentity(store.db),batchId='bench-e2e'
  ledger.recordBatch({batchId,observations:[{channel:'inband_ssh',sampledAt:Date.now(),address:'192.0.2.90',hostname:targetName,serial:'E2E-SN-A',health:'healthy'}]})
  const preview=ledger.previewBatch(batchId),node=ledger.admitBatch({batchId,previewDigest:preview.previewDigest,requestKey:'setup:admit',reason:'已核对测试节点'}).items[0]!.objectRef!
  const revision=store.db.readTx(d=>Number(d.prepare('SELECT revision FROM ops_assets WHERE object_ref=?').get(node)!.revision))
  new Lifecycle(store.db).apply({objectRef:node,targetState:'pending_debug',reason:'复核通过',requestKey:'bench-test:review',expectedRevision:revision,expectedGeneration:1,expectedTopologyRevision:1})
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
 let receipt='(no tool result)'
 const peer=createServer(async(req,res)=>{
  if(req.url!=='/v1/messages'||req.method!=='POST'||req.headers['x-api-key']!==g7Credential.CLUSKIT_G7_LOOPBACK_TOKEN){res.writeHead(404).end();return}
  const chunks:Buffer[]=[];for await(const b of req)chunks.push(Buffer.from(b))
  const wire=JSON.parse(Buffer.concat(chunks).toString('utf8')),targeted=JSON.stringify(wire.messages).includes(prompt)
  for(const message of wire.messages)if(Array.isArray(message.content))for(const c of message.content)if(c.type==='tool_result'&&c.tool_use_id==='toolu_dsh_p0')receipt=JSON.stringify(c).slice(0,2500)
  const call=targeted&&wire.tools?.some((t:{name:string})=>t.name==='ops_propose_benchmark')&&!JSON.stringify(wire.messages).includes('toolu_dsh_p0')
  res.writeHead(200,{'content-type':'text/event-stream'})
  const send=(type:string,fields:object)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n')
  send('message_start',{message:{id:'msg_bench_p0',type:'message',role:'assistant',model:wire.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:0}}})
  send('content_block_start',{index:0,content_block:call?{type:'tool_use',id:'toolu_dsh_p0',name:'ops_propose_benchmark',input:{}}:{type:'text',text:''}})
  send('content_block_delta',{index:0,delta:call?{type:'input_json_delta',partial_json:JSON.stringify({name:'单机验收',targetRef:ref,profileId:'accept-hpl',version:1})}:{type:'text_delta',text:'仅提交方案，未直接启动。'}})
  send('content_block_stop',{index:0});send('message_delta',{delta:{stop_reason:call?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:16}});send('message_stop',{});res.end()
 })
 let host:Awaited<ReturnType<typeof startG7Host>>|undefined
 try{
  await new Promise<void>((yes,no)=>peer.once('error',no).listen(0,'127.0.0.1',yes))
  const addr=peer.address();if(!addr||typeof addr==='string')throw Error('loopback failed')
  await writeFile(join(p.home,'profiles/cluskit-web/cordis.patch.yml'),JSON.stringify([
   {id:'llm-deepseek',config:{baseURL:'http://127.0.0.1:'+addr.port,apiKeyEnv:Object.keys(g7Credential)[0],thinking:'disabled',maxTokens:128,
    models:[{id:'deepseek-flash',name:'Local planning fixture',contextWindow:131072,maxTokens:128}]}},
   {id:'cluskit-ops-engine',config:{benchmark:{cluskit_stdio:{command:install.source.command,env:install.source.env},limits:{revision:1,maxNodes:1,maxDevices:0,maxParallelism:1,maxConcurrentOperations:1}}}},
  ]),{flag:'wx',mode:0o600})
  host=await startG7Host(p,g7Credential);await openWithAuth(page,context,host,true);await openAssistant(page)
  await nativeComposer(page).fill(prompt);await page.getByRole('button',{name:/^Send message$|^发送消息$/i}).click()
  const approval=page.locator('[data-approval-key]');await expect(approval).toBeVisible({timeout:20000})
  expect(query('SELECT * FROM benchmark_runs')).toEqual([])
  await approval.getByRole('button',{name:/^Allow once$|^允许一次$/}).click()
  const card=page.getByTestId('cluskit-business-card').filter({hasText:'基准测试预演'})
  await expect(card).toBeVisible({timeout:20000});await expect(card).toContainText('accept-hpl');await expect(card).toContainText('hpl')
  const [d]=query('SELECT draft_id,session_id,presented_at,task_id FROM benchmark_plan_previews')
  expect(d).toMatchObject({session_id:sid,presented_at:expect.any(Number)})
  expect(query('SELECT * FROM benchmark_runs')).toEqual([]);expect(query('SELECT * FROM ops_operations')).toEqual([])
  expect(query('SELECT t.status,t.status_reason FROM tasks t JOIN benchmark_plan_previews p ON p.task_id=t.id')).toEqual([{status:'waiting_user',status_reason:'approval_required'}])
  const reopened=await invoke<{cardId:string}>(page,'cluskit.ui/offerCard',{sessionId:sid,action:'cluskit.benchmark.preview',draftId:d!.draft_id})
  expect(reopened.cardId).toBe(d!.draft_id);await expect(card).toHaveCount(1)
  await card.getByRole('button',{name:/锁定.*启动/}).click()
  await expect.poll(()=>query("SELECT outcome FROM benchmark_progress_queue WHERE work_kind='evidence'"),{timeout:30000}).toEqual([{outcome:'evidence_recorded'}])
  expect(query('SELECT task_id FROM benchmark_runs')).toEqual([{task_id:d!.task_id}])
  expect(query("SELECT status FROM benchmark_steps")).toEqual([{status:'completed'}]);expect(query('SELECT * FROM physical_holds WHERE released_at IS NULL')).toEqual([])
  const calls=(await readFile(join(install.tasks,'bench-calls.jsonl'),'utf8')).trim().split('\n').map(s=>JSON.parse(s))
  expect(calls.filter(c=>c.name==='bench_run')).toHaveLength(1)
  const key=calls.find(c=>c.name==='bench_run').args.idempotency_key
  expect(calls.filter(c=>c.name==='task_status').every(c=>c.args.idempotency_key===key)).toBe(true)
  expect(calls.some(c=>c.name==='task_status')).toBe(true)
 }catch(e){throw Error('native benchmark proposal: '+receipt+'; rows='+JSON.stringify(query('SELECT draft_id,task_id,presented_at FROM benchmark_plan_previews'))+'; '+(host?.logs().slice(-2400)??'setup'),{cause:e})}
 finally{await host?.close();peer.closeAllConnections();await new Promise<void>(r=>peer.close(()=>r()));await p.close()}
})
