import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {AssistantInbox} from '../packages/plugin-ops-store/src/assistant-inbox.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {TaskRuntime,type WorkerClaim,type WorkerReport} from '../packages/plugin-ops-store/src/task-runs.ts'
import {acquireRuntimeOwner} from '../packages/plugin-ops-store/src/runtime-owner.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {readAcceptedOriginal} from '../packages/plugin-rsi-eval/src/accepted-original.ts'
const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const f of cleanup.splice(0).reverse())f()})
function setup(){
 const home=mkdtempSync(join(tmpdir(),'assistant-runtime-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
 const handle=openStore(home,()=>{});let closed=false
 const closeStore=()=>{if(!closed){handle.close();closed=true}};cleanup.push(closeStore)
 const owner=acquireRuntimeOwner(home,'embedded');cleanup.push(()=>owner.close())
 const db=handle.db,inbox=new AssistantInbox(db),runtime=new TaskRuntime(db,owner),tasks=new TaskControl(db)
 db.writeTx(d=>{d.prepare("INSERT INTO mcp_session_authority VALUES(1,'assistant')").run();d.prepare("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,revision,updated_at) VALUES('policy','test','single_model','fixture/model','fixture/model',1,1,1)").run()})
 const create=(content='只读检查')=>{const a=inbox.admit({sessionId:'assistant',clientMessageId:crypto.randomUUID(),content});const r=inbox.commit({sessionId:'assistant',requestKey:crypto.randomUUID(),decisions:[{inputId:a.inputId,kind:'accept',title:content}]});return {taskId:r.results[0]!.taskId!,inputId:a.inputId}}
 return {home,handle,db,owner,inbox,runtime,tasks,create,closeStore}
}
function report(runtime:TaskRuntime,claim:WorkerClaim,body:WorkerReport){
 // This fixture supplies the real host's durable native delivery proof.
 for(const delivery of runtime.deliveries(claim)){if(delivery.state==='pending')runtime.markDelivered(claim,delivery.messageId,2);if(delivery.state!=='included')runtime.markIncluded(claim,delivery.messageId,1)}
 const r=runtime.storeResult(claim,crypto.randomUUID(),body);return {...r,...runtime.applyResult(r.resultId)}
}
type Ref=Parameters<typeof readAcceptedOriginal>[1]
type Actor=Parameters<typeof readAcceptedOriginal>[0]
const sessionId='assistant'
const hash=(s:Uint8Array)=>createHash('sha256').update(s).digest('hex')
const fixture=()=>{
 const f=setup(),{db}=f
 const changes=()=>db.readTx(d=>d.prepare('SELECT total_changes() AS n').get()!.n)
 function read(q:Ref,kind='owner'){
  const before=changes()
  try{return readAcceptedOriginal({invocation:{peer:{principal:{kind}}} as Actor['invocation'],cluskitDb:db},q)}
  finally{expect(changes()).toBe(before)}
 }
 function common(taskId:string,body:Buffer){
  const contractSha256=String(db.readTx(d=>d.prepare('SELECT content_digest FROM task_revisions WHERE task_id=? AND revision=1').get(taskId)!.content_digest))
  return {sessionId,taskId,contractRevision:1,contractSha256,generation:1,bindingRevision:1,requestKey:'accept',sizeBytes:body.length,sha256:hash(body)}
 }
 function exact(q:Ref,body:Buffer){
  const copy=read(q);expect(copy).toEqual(body);copy.fill(0)
  expect(read(q)).toEqual(body)
  expect(()=>read(q,'non-owner')).toThrow()
  for(const changed of [{requestKey:'other'},{acceptanceId:'another'},{sessionId:'ordinary'},{generation:2},{bindingRevision:2},{taskId:'not-this-task'},
   {sizeBytes:q.sizeBytes+1},{sha256:'0'.repeat(64)},{contractSha256:'0'.repeat(64)},{contractRevision:2}])
   expect(()=>read({...q,...changed})).toThrow()
 }
 return {...f,read,common,exact}
}
const literal='\uFEFF 审核后的原件\r\n {"z":2, "a":1} \n'
async function file(){
 const f=fixture(),root=realpathSync(f.home),io=new WorkspaceIO(f.db,root),taskId=f.tasks.createTask(sessionId,'原件')
 const t={taskId,sessionId,expectedRevision:1},stage={...t,text:literal,filename:'report.md'}
 const a=io.stageArtifact({...stage,requestKey:'stage'}),other=io.stageArtifact({...stage,requestKey:'alias'})
 const p=await io.previewPublication({...t,artifactId:a.artifactId,targetRelPath:'outputs/report.md',requestKey:'preview'})
 const confirm={sessionId,publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null}
 const q={...f.common(taskId,Buffer.from(literal)),kind:'artifact' as const,publicationId:p.publicationId,artifactId:a.artifactId,acceptanceId:'not-signed'}
 const sign=async()=>{await io.confirmPublication(confirm);q.acceptanceId=(await io.verifyAcceptance({...t,publicationIds:[p.publicationId],requestKey:'accept'})).acceptanceId}
 return {...f,io,t,other,q,confirm,root,sign}
}
it('returns the accepted BLOB, not a same-name file or a different identical artifact',async()=>{
 const {read,exact,other,q,confirm,root,io,sign}=await file()
 expect(()=>read(q)).toThrow()
 await io.confirmPublication(confirm)
 expect(()=>read(q)).toThrow()
 await sign()
 writeFileSync(join(root,'outputs/report.md'),'DIFFERENT')
 exact(q,Buffer.from(literal))
 expect(()=>read({...q,artifactId:other.artifactId})).toThrow()
 expect(()=>read({...q,publicationId:'wrong'})).toThrow()
 expect(()=>read({...q,kind:'report',reportId:q.artifactId,runId:'other'})).toThrow()
})
it('blocks unresolved publication, later generation, and invalidated acceptance without rewriting any original',async()=>{
 const {db,read,q,sign}=await file();await sign()
 const write=(sql:string)=>db.writeTx(d=>d.exec(sql))
 write("UPDATE publications SET status='unknown'");expect(()=>read(q)).toThrow()
 write("UPDATE publications SET status='applied'");expect(read(q)).toEqual(Buffer.from(literal))
 write('UPDATE runtime_state SET recovery_quarantine=1');expect(()=>read(q)).toThrow()
 write('UPDATE runtime_state SET recovery_quarantine=0,recovery_generation=2');expect(()=>read({...q,generation:2})).toThrow()
 write("UPDATE runtime_state SET recovery_generation=1;UPDATE task_acceptances SET decision='rejected'");expect(()=>read(q)).toThrow()
 expect(db.readTx(d=>d.prepare('SELECT count(*) AS n FROM artifacts').get()!.n)).toBe(2)
})
it.each(['handler','direct','unsupported'] as const)('checks %s owner receipt order and exact original UTF8 after identical superseded Run',order=>{
 const f=fixture(),{runtime,inbox,create,db,read,exact}=f,{taskId}=create()
 db.writeTx(d=>d.prepare("UPDATE tasks SET completion_policy='manual_acceptance' WHERE id=?").run(taskId))
 const first=runtime.claimNext()!
 const a=inbox.admit({sessionId,clientMessageId:crypto.randomUUID(),content:'再核对一次'})
 inbox.commit({sessionId,requestKey:'attach',decisions:[{inputId:a.inputId,kind:'attach',taskId,expectedRevision:1,expectedControlRevision:1}]})
 const ready={kind:'ready' as const,summary:'同样的报告\n有中文',evidenceRefs:['id-only']}
 const old=report(runtime,first,ready);runtime.endAssignment(first)
 const next=runtime.claimNext()!,latest=report(runtime,next,ready);runtime.endAssignment(next)
 const contents=(id:string)=>Buffer.from(db.readTx(d=>d.prepare('SELECT CAST(body_json AS BLOB) AS bytes FROM run_results WHERE result_id=?').get(id)!.bytes) as Uint8Array)
 const body=contents(latest.resultId)
 expect(body).toEqual(contents(old.resultId))
 const q={...f.common(taskId,body),kind:'report' as const,reportId:latest.resultId,runId:next.runId,acceptanceId:'not-yet'}
 expect(()=>read(q)).toThrow()
 const reportId=latest.resultId,expectedRevision=1,expectedControlRevision=1,requestKey='accept'
 const input=order==='handler'?{sessionId,taskId,expectedRevision,expectedControlRevision,reportId,requestKey}:
  order==='direct'?{sessionId,taskId,reportId,expectedRevision,expectedControlRevision,requestKey}:
  {sessionId,taskId,expectedRevision,reportId,expectedControlRevision,requestKey}
 expect(runtime.accept(input)).toMatchObject({state:'completed',duplicate:false})
 expect(db.readTx(d=>d.prepare("SELECT payload_hash FROM run_owner_actions WHERE kind='accept' AND request_key=?").get(requestKey)!.payload_hash))
  .toBe(hash(Buffer.from(JSON.stringify(input))))
 q.acceptanceId=String(db.readTx(d=>d.prepare("SELECT id FROM task_acceptances WHERE decision='accepted'").get()!.id))
 if(order==='unsupported'){expect(()=>read(q)).toThrow('accepted_original_unavailable');return}
 exact(q,body)
 expect(()=>read({...q,reportId:old.resultId})).toThrow()
 expect(()=>read({...q,runId:first.runId})).toThrow()
 expect(()=>read({...q,reportId:old.resultId,runId:first.runId})).toThrow()
 expect(()=>read({...q,kind:'artifact',artifactId:q.reportId,publicationId:q.runId})).toThrow()
 db.writeTx(d=>d.prepare("UPDATE task_revisions SET contract_json='{}' WHERE task_id=?").run(taskId))
 expect(()=>read(q)).toThrow()
 expect(contents(old.resultId)).toEqual(body)
})
it('fails closed when the acceptance id remains but its actual input binding is lost',async()=>{
 const {db,read,q,sign}=await file();await sign()
 expect(read(q)).toEqual(Buffer.from(literal))
 db.writeTx(d=>d.prepare("UPDATE rsi_workspace_requests SET input_digest=? WHERE request_key=?").run('0'.repeat(64),q.requestKey))
 expect(()=>read(q)).toThrow()
})
it('does not accept a content-identical artifact created under an earlier generation',async()=>{
 const {db,read,q,t,other,io}=await file()
 db.writeTx(d=>d.exec("UPDATE publications SET status='rejected';UPDATE runtime_state SET recovery_generation=2"))
 const intent={...t,artifactId:other.artifactId,targetRelPath:'outputs/second.md',requestKey:'after-restore'}
 await expect(io.previewPublication(intent)).rejects.toThrow('workspace_artifact_source_changed')
 const fresh=io.stageArtifact({...t,filename:'report.md',text:literal,requestKey:'fresh-stage'})
 const p=await io.previewPublication({...intent,artifactId:fresh.artifactId})
 await io.confirmPublication({sessionId,publicationId:p.publicationId,previewDigest:p.previewDigest,expectedOldSha256:null})
 const signed=await io.verifyAcceptance({...t,publicationIds:[p.publicationId],requestKey:q.requestKey})
 const accepted={...q,artifactId:fresh.artifactId,generation:2,publicationId:p.publicationId,acceptanceId:signed.acceptanceId}
 expect(read(accepted)).toEqual(Buffer.from(literal))
 // Simulate legacy records that escaped the write guard before it existed.
 db.writeTx(d=>d.prepare("UPDATE rsi_workspace_requests SET generation=1 WHERE request_key='fresh-stage'").run())
 expect(()=>read(accepted)).toThrow('accepted_original_unavailable')
})
