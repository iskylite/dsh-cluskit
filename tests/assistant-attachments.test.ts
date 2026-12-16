import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,readFileSync,writeFileSync,statSync,existsSync,copyFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it,vi} from 'vitest'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {selectContext} from '../packages/plugin-rsi-eval/src/context-selection.ts'
import {resolveAssistantAttachments} from '../packages/plugin-ops-ui/src/assistant-attachments.ts'

const from=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
const dsh=createRequire(from.resolve('@deepseek-ai/dsh/package.json')),base=createRequire(dsh.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,via=base)=>import(pathToFileURL(via.resolve(name)).href) as Promise<any>
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex')
async function fixture(root='cluskit/workspaces/assistant'){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-native-attachments-'))),prior=process.env.DSH_HOME
 process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),db=new OpsDatabase(join(home,'ops.db'),true)
 const workspace=join(home,...root.split('/'));mkdirSync(workspace,{mode:0o700,recursive:true})
 const io=new WorkspaceIO(db,workspace),handles:any[]=[]
 try{
  await ctx.plugin((await load('@deepseek-ai/dsh-llm')).default)
  for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Native file acceptance'})
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default)
  const {default:LocalAttachments}=await load('@deepseek-ai/dsh-attachment-local')
  const attachments=new LocalAttachments(ctx,{dshHome:home})
  await ctx.plugin(await load('@deepseek-ai/dsh-client-connection',from))
  await ctx.plugin((await load('@deepseek-ai/dsh-commands')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-client-file-upload',from)).default)
  ctx.provide('cluskitDb',db);ctx.provide('rsiEval',{workspace:io})
  db.writeTx(tx=>tx.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run())
  const create=async(id='assistant')=>{const h=await ctx.agents.create({sessionId:id,meta:{cwd:workspace}});handles.push(h);return h}
  const owner=await create(),other=await create('other')
  const upload=async(body:string|Uint8Array,name='facts.md',sid='assistant')=>ctx.fileUploads.uploadStream({sessionId:sid,name,data:(async function*(){yield Buffer.from(body)})()})
  const resolve=(receipt:string,key='attach-1',sid='assistant')=>resolveAssistantAttachments(ctx,{sessionId:sid,requestKey:key,attachments:[{type:'file',receiptId:receipt}]})
  const count=(table='materials')=>Number(db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()?.n))
  return {ctx,db,home,workspace,io,attachments,owner,other,create,upload,resolve,count,async close(){
   vi.restoreAllMocks();await ctx.fiber.dispose();db.close()
   if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior
   rmSync(home,{recursive:true,force:true})
  }}
 }catch(error){await ctx.fiber.dispose();db.close();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true});throw error}
}

it('resolves real native upload receipts into one immutable material snapshot with exact original metadata and idempotent concurrent replay',async()=>{
 const f=await fixture()
 try{
  const body='原始现场材料。\n',upload=await f.upload(body,'C:\\fakepath\\facts.md')
  const [first,duplicate]=await Promise.all([f.resolve(upload.receiptId),f.resolve(upload.receiptId)])
  expect(first).toEqual(duplicate);expect(first.materialIds).toHaveLength(1);expect(f.count()).toBe(1)
  const material=f.db.readTx(tx=>tx.prepare('SELECT * FROM materials').get())!
  expect(material).toMatchObject({session_id:'assistant',mime_type:'text/markdown',size_bytes:Buffer.byteLength(body),sha256:sha(body)})
  const snapshot=join(f.workspace,String(material.rel_path))
  expect(readFileSync(snapshot,'utf8')).toBe(body);expect(statSync(snapshot).mode&0o777).toBe(0o600)
  const source=f.db.readTx(tx=>tx.prepare('SELECT * FROM rsi_material_sources').get())!
  expect(JSON.parse(String(source.source_json))).toEqual({kind:'native-file-upload',receiptId:upload.receiptId,attachmentId:upload.file.attachmentId,name:'facts.md',mimeType:'text/markdown',sha256:sha(body),workspaceRelRoot:'cluskit/workspaces/assistant'})
  expect(source.source_digest).toBe(sha(String(source.source_json)))
  const context=await selectContext(f.db,{sessionId:'assistant',materialIds:first.materialIds},join(f.workspace,'materials'))
  expect(context?.blocks.find(block=>block.kind==='附带资料')?.text).toContain(body.trim())
  expect(await f.resolve(upload.receiptId)).toEqual(first)
  expect(f.count('rsi_material_batches')).toBe(1)
  expect(f.db.readTx(tx=>tx.prepare('SELECT state FROM rsi_material_batches').get()?.state)).toBe('applied')
  expect((await f.owner.agent.session.readEvents()).some((e:any)=>['turn/start','user/message','assistant/message'].includes(e.type))).toBe(false)
 }finally{await f.close()}
})

it('rejects foreign, invented, stale receipts and path/file-ref spoofing before any material admission',async()=>{
 const f=await fixture()
 try{
  const foreign=await f.upload('other session','other.txt','other')
  await expect(f.resolve(foreign.receiptId)).rejects.toThrow('assistant_attachment_receipt_unavailable')
  await expect(f.resolve('made-up-receipt')).rejects.toThrow('assistant_attachment_receipt_unavailable')
  await expect(f.resolve(foreign.receiptId,'other-key','other')).rejects.toThrow('assistant_scope_denied')
  expect(()=>resolveAssistantAttachments(f.ctx,{sessionId:'assistant',requestKey:'spoof',attachments:[{type:'file',receiptId:foreign.receiptId,path:'/etc/passwd'}]} as any)).toThrow()
  expect(()=>resolveAssistantAttachments(f.ctx,{sessionId:'assistant',requestKey:'spoof',attachments:[{type:'file',attachment:{name:'/etc/passwd',attachmentId:'sha256:'+sha('x')}}]} as any)).toThrow()
  const local=await f.upload('native scoped','local.txt')
  await f.owner.dispose();await f.create()
  await expect(f.resolve(local.receiptId)).rejects.toThrow('assistant_attachment_receipt_unavailable')
  expect(f.count()).toBe(0);expect(f.count('rsi_material_batches')).toBe(0)
 }finally{await f.close()}
})

it('refuses inline images, binaries, disguised binary text, active markup and oversize files without clearing or consuming native receipts',async()=>{
 const f=await fixture()
 try{
  await expect(resolveAssistantAttachments(f.ctx,{sessionId:'assistant',requestKey:'image',attachments:[{type:'image',mediaType:'image/png',data:'not-decoded'}]})).rejects.toThrow('assistant_attachment_unsupported')
  const image=await f.upload('opaque image','image.png'),binary=await f.upload(Buffer.from([0xff,0,1]),'binary.txt'),markup=await f.upload('<script>no</script>','unsafe.md')
  for(const file of [image,binary,markup])await expect(f.resolve(file.receiptId,'reject-'+file.receiptId)).rejects.toThrow('assistant_attachment_unsupported')
  const tooLarge=await f.upload(Buffer.alloc(10*1024*1024+1,0x61),'big.txt')
  await expect(f.resolve(tooLarge.receiptId,'too-large')).rejects.toThrow('assistant_attachment_size_limit')
  expect(f.ctx.fileUploads.resolve(f.owner.agent,binary.receiptId)).toMatchObject({type:'file',attachment:binary.file})
  expect(f.count()).toBe(0);expect(f.count('rsi_material_batches')).toBe(0)
 }finally{await f.close()}
})

it('reuses an applied batch after a real Session restart and refuses changed parameters, generation or corrupted snapshot',async()=>{
 const f=await fixture()
 try{
  const upload=await f.upload('durable first','first.txt'),first=await f.resolve(upload.receiptId)
  const changed=await f.upload('different','second.txt')
  await expect(f.resolve(changed.receiptId)).rejects.toThrow('workspace_request_key_conflict')
  await f.owner.dispose();const next=await f.create()
  expect(f.ctx.fileUploads.resolve(next.agent,upload.receiptId)).toBeUndefined()
  expect(await f.resolve(upload.receiptId)).toEqual(first);expect(f.count()).toBe(1)
  const path=f.db.readTx(tx=>tx.prepare('SELECT rel_path FROM materials').get()?.rel_path)
  writeFileSync(join(f.workspace,String(path)),'corrupt')
  await expect(f.resolve(upload.receiptId)).rejects.toThrow('workspace_material_digest_changed')
  f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  await expect(f.resolve(upload.receiptId)).rejects.toThrow('workspace_request_key_conflict')
 }finally{await f.close()}
})

it('checks quarantine and actual Session identity again while reading native chunks; neither race produces a material',async()=>{
 const f=await fixture()
 try{
  const upload=await f.upload('race material','race.txt'),original=f.attachments.readFileStream.bind(f.attachments)
  vi.spyOn(f.attachments,'readFileStream').mockImplementation(async function*(ref:any){
   for await(const chunk of original(ref)){yield chunk;f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=1').run())}
  })
  await expect(f.resolve(upload.receiptId,'quarantine-race')).rejects.toThrow('recovery_quarantine')
  expect(f.count()).toBe(0)
  vi.restoreAllMocks();f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_quarantine=0').run())
  vi.spyOn(f.attachments,'readFileStream').mockImplementation(async function*(ref:any){
   for await(const chunk of original(ref)){yield chunk;await f.owner.dispose()}
  })
  await expect(f.resolve(upload.receiptId,'session-race')).rejects.toThrow('assistant_attachment_session_changed')
  expect(f.count()).toBe(0);expect(f.count('rsi_material_batches')).toBe(0)
 }finally{await f.close()}
})

it('retains a prepared batch after a lost importer receipt, reconciles only with an available native receipt, and never invents restart success',async()=>{
 const f=await fixture()
 try{
  const upload=await f.upload('recover exact','recovery.md'),original=f.io.admitMaterialBytes.bind(f.io)
  const fault=vi.spyOn(f.io,'admitMaterialBytes').mockImplementationOnce(async q=>{await original(q);throw Error('simulated_lost_receipt')})
  await expect(f.resolve(upload.receiptId)).rejects.toThrow('simulated_lost_receipt');fault.mockRestore()
  expect(f.count()).toBe(1);expect(f.db.readTx(tx=>tx.prepare('SELECT state FROM rsi_material_batches').get()?.state)).toBe('prepared')
  const fixed=await f.resolve(upload.receiptId)
  expect(fixed.materialIds).toHaveLength(1);expect(f.count()).toBe(1)
  const pending=await f.upload('unresolved exact','pending.txt')
  vi.spyOn(f.io,'admitMaterialBytes').mockImplementationOnce(async q=>{await original(q);throw Error('simulated_lost_receipt')})
  await expect(f.resolve(pending.receiptId,'pending')).rejects.toThrow('simulated_lost_receipt');vi.restoreAllMocks()
  await f.owner.dispose();await f.create()
  await expect(f.resolve(pending.receiptId,'pending')).rejects.toThrow('assistant_attachment_receipt_unavailable')
  expect(f.db.readTx(tx=>tx.prepare("SELECT state FROM rsi_material_batches WHERE request_key='pending'").get()?.state)).toBe('prepared')
  expect(f.count()).toBe(2)
 }finally{await f.close()}
})

it('byte intake preserves the existing prepared boundary: a root change after DB preparation never recopies or invents the absent snapshot',async()=>{
 const f=await fixture()
 try{
  const body=Buffer.from('prepared exact bytes'),upload=await f.upload(body,'prepared.txt')
  let current=true
  const io=new WorkspaceIO(f.db,f.workspace,Date.now,()=>current)
  const q={sessionId:'assistant',requestKey:'direct-byte-fault',filename:'prepared.txt',bytes:body,
   source:{kind:'native-file-upload' as const,receiptId:upload.receiptId,attachmentId:String(upload.file.attachmentId),name:'prepared.txt',sha256:sha(body)}}
  await expect(io.admitMaterialBytes({...q,source:{...q.source,sha256:'a'.repeat(64)}})).rejects.toThrow('workspace_material_source_invalid')
  await expect(io.admitMaterialBytes({...q,filename:'../prepared.txt'})).rejects.toThrow('unsafe_workspace_path')
  const unwatch=f.db.onWriteCommit(()=>{current=false;return undefined})
  await expect(io.admitMaterialBytes(q)).rejects.toThrow('workspace_root_changed');unwatch()
  const pending=f.db.readTx(tx=>tx.prepare('SELECT * FROM materials').get())!
  expect(f.count()).toBe(1);expect(existsSync(join(f.workspace,String(pending.rel_path)))).toBe(false)
  expect(f.db.readTx(tx=>tx.prepare("SELECT state FROM rsi_workspace_requests WHERE request_key='direct-byte-fault'").get()?.state)).toBe('prepared')
  current=true
  await expect(io.admitMaterialBytes(q)).rejects.toThrow('workspace_material_admission_unsettled')
  expect(f.count()).toBe(1);expect(existsSync(join(f.workspace,String(pending.rel_path)))).toBe(false)
 }finally{await f.close()}
})

it('derives only controlled workspace roots from real DSH_HOME and never accepts a caller-selected or escaping archive location',async()=>{
 const f=await fixture(),external=realpathSync(mkdtempSync(join(tmpdir(),'cluskit-external-workspace-')))
 try{
  for(const root of ['workspace','workspace/nested','cluskit/workspaces','cluskit/workspaces/assistant']){
   const path=join(f.home,...root.split('/'));mkdirSync(path,{recursive:true,mode:0o700})
   expect(await new WorkspaceIO(f.db,path).materialWorkspaceRelRoot()).toBe(root)
  }
  const upload=await f.upload('root proof','root.txt'),q={sessionId:'assistant',requestKey:'external',filename:'root.txt',bytes:Buffer.from('root proof'),
   source:{kind:'native-file-upload' as const,receiptId:upload.receiptId,attachmentId:String(upload.file.attachmentId),name:'root.txt',sha256:sha('root proof')}}
  for(const path of [external,join(f.home,'workspace-lookalike')]){
   mkdirSync(path,{recursive:true,mode:0o700})
   await expect(new WorkspaceIO(f.db,path).admitMaterialBytes(q)).rejects.toThrow('workspace_material_external_root_unsupported')
  }
  const alias=join(f.home,'workspace','alias');symlinkSync(external,alias)
  await expect(new WorkspaceIO(f.db,alias).admitMaterialBytes(q)).rejects.toThrow('unsafe_workspace_directory')
  expect(()=>resolveAssistantAttachments(f.ctx,{sessionId:'assistant',requestKey:'client-root',attachments:[{type:'file',receiptId:upload.receiptId}],workspaceRelRoot:'../../external'} as any)).toThrow()
  expect(f.count()).toBe(0);expect(f.count('rsi_material_sources')).toBe(0)
 }finally{rmSync(external,{recursive:true,force:true});await f.close()}
})

it('applied batch replay rejects a changed controlled cwd even when an identical snapshot was copied there',async()=>{
 const f=await fixture()
 try{
  const upload=await f.upload('bound to one cwd','root.txt'),first=await f.resolve(upload.receiptId)
  const material=f.db.readTx(tx=>tx.prepare('SELECT rel_path FROM materials WHERE material_id=?').get(first.materialIds[0]!))!
  const other=join(f.home,'workspace','different');mkdirSync(join(other,'materials'),{recursive:true,mode:0o700})
  copyFileSync(join(f.workspace,String(material.rel_path)),join(other,String(material.rel_path)))
  f.ctx.rsiEval.workspace=new WorkspaceIO(f.db,other)
  await expect(f.resolve(upload.receiptId)).rejects.toThrow('workspace_material_source_invalid')
  expect(f.count()).toBe(1)
 }finally{await f.close()}
})

it.each([false,true])('routes a confirmed click locally across Router restarts (expired=%s)',async expired=>{
 const {AssistantInbox,RouterState}=await import('@cluskit/plugin-ops-store')
 const {installAssistantRouter}=await import('../packages/plugin-ops-ui/src/assistant-router.ts')
 const {reviewChoices,confirmFileReview}=await import('../packages/plugin-ops-ui/src/assistant-file-review.ts')
 const {seedPolicy}=await import('../packages/plugin-ops-ui/src/policy.ts')
 const f=await fixture(),sessionId='assistant'
 try{
  const inbox=new AssistantInbox(f.db),file=await f.upload('正文')
  const {materialIds}=await f.resolve(file.receiptId,'attach-1:materials')
  const {inputId}=inbox.admit({sessionId,clientMessageId:'attach-1',content:'文件',materialIds})
  inbox.commit({sessionId,requestKey:'clarify',decisions:[{inputId,kind:'clarify',reply:'请选择文件。'}]})
  const seed=()=>f.db.writeTx(tx=>seedPolicy(tx,{provider:'mock',model:'router'},Date.now()))
  if(!expired)seed()
  const req=f.db.readTx(tx=>confirmFileReview(tx,sessionId,reviewChoices(tx,sessionId,inputId)[0]!.key))
  inbox.admit(req);expect(inbox.admit(req).duplicate).toBe(true)
  if(expired)seed()
  const stream=vi.spyOn(f.ctx.llm,'stream')
  f.ctx.rsiEval.manifest={registerRouter:vi.fn()}
  for(let i=0;i<2;i++){
   const owner=(await import('../packages/plugin-ops-store/src/runtime-owner.ts')).acquireRuntimeOwner(f.home,'embedded')
   Object.assign(f.db,{assistantInbox:inbox,router:new RouterState(f.db,owner),controlPlane:{role:'embedded'}})
   const host=installAssistantRouter(f.ctx,{project:async()=>{}})
   try{await host.whenIdle()}finally{await host.close();owner.close()}
   expect(f.count('task_runs')).toBe(expired?0:1)
   expect(stream).not.toHaveBeenCalled()
  }
 }finally{await f.close()}
})

it('offers only a prompted native file and binds selection to one original receipt, policy, generation and owner',async()=>{
 const {AssistantInbox}=await import('../packages/plugin-ops-store/src/assistant-inbox.ts')
 const {reviewChoices,confirmFileReview}=await import('../packages/plugin-ops-ui/src/assistant-file-review.ts')
 const {seedPolicy}=await import('../packages/plugin-ops-ui/src/policy.ts')
 const f=await fixture()
 try{
  const inbox=new AssistantInbox(f.db),sessionId='assistant',clientMessageId='native-owner-1'
  const files=await Promise.all(['示例甲','示例乙','测'.repeat(11000)].map(body=>f.upload(body,'同名.txt')))
  const {materialIds}=await resolveAssistantAttachments(f.ctx,{sessionId,requestKey:clientMessageId+':materials',
   attachments:files.map(file=>({type:'file' as const,receiptId:file.receiptId}))})
  const {inputId}=inbox.admit({sessionId,clientMessageId,content:'文件在这',materialIds})
  const choices=()=>f.db.readTx(tx=>reviewChoices(tx,sessionId,inputId))
  const confirm=(key:string,sid=sessionId)=>f.db.readTx(tx=>confirmFileReview(tx,sid,key))
  expect(choices()).toEqual([])
  inbox.commit({sessionId,requestKey:'clarify',decisions:[{inputId,kind:'clarify',reply:'请选择一个文件。'}]})
  const offers=choices()
  expect(offers.map(o=>[o.ordinal,o.name,o.eligible])).toEqual([[1,'同名.txt',true],[2,'同名.txt',true],[3,'同名.txt',false]])
  expect(()=>confirm(offers[2]!.key)).toThrow()
  expect(()=>confirm(offers[0]!.key,'other')).toThrow()
  const chosen=offers[1]!.key
  const request=confirm(chosen)
  expect(request.materialIds).toEqual([materialIds[1]])
  const first=inbox.admit(request),second=inbox.admit(confirm(chosen))
  expect(second).toEqual({...first,duplicate:true})
  expect(choices().map(o=>o.ordinal)).toEqual([1,3])
  f.db.writeTx(tx=>seedPolicy(tx,undefined,Date.now()))
  expect(()=>confirm(offers[0]!.key)).toThrow('attachment_review_selection_changed')
  const current=choices()[0]!
  expect(current.key).not.toBe(offers[0]!.key)
  f.db.writeTx(tx=>tx.prepare('UPDATE runtime_state SET recovery_generation=recovery_generation+1').run())
  expect(()=>confirm(current.key)).toThrow('attachment_review_selection_changed')
  expect(choices()).toEqual([])
  expect(f.count('materials')).toBe(3)
 }finally{await f.close()}
})
