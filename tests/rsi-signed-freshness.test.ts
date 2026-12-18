import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, realpathSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import { OpsDatabase, TaskControl, AssistantIdentity, type OpsStore } from '../packages/plugin-ops-store/src/index.ts'
import { RsiEval, RsiRemote } from '../packages/plugin-rsi-eval/src/index.ts'
import { ReplayEval } from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import { assertWorkerSkillIn, enabledSkillsIn } from '../packages/plugin-rsi-eval/src/worker-skills.ts'
import { publishedMarkdown, sha } from '../packages/plugin-rsi-eval/src/skill-publish.ts'

const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{ for(const close of cleanup.splice(0).reverse())await close() })
const original='first approved reference',fresh='newly reviewed reference'
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'rsi-freshness-'))),root=join(home,'private-skills')
 const db=new OpsDatabase(join(home,'ops.db'),true),identity=new AssistantIdentity(db)
 identity.bind('owner')
 const store:OpsStore={readTx:db.readTx.bind(db),writeTx:db.writeTx.bind(db),tasks:new TaskControl(db),
   getRuntimeState:db.getRuntimeState.bind(db),releaseQuarantine:()=>{throw Error('no recovery')}}
 const ctx=new Context(),seen:string[][]=[]
 let principal='owner',duringRead:(()=>void)|undefined
 const replay=new ReplayEval(store,async(_policy,text)=>{
   const {guidance,scenario}=JSON.parse(text) as {guidance:string[];scenario:string}
   seen.push(guidance)
   duringRead?.()
   return {text:guidance.includes(scenario==='one'?original:fresh)?'passed':'not met',usage:null}
 },root)
 cleanup.push(async()=>{replay.close();await ctx.fiber.dispose();db.close();rmSync(home,{recursive:true,force:true})})
 const rsi=new RsiEval(store,replay,async()=>{throw Error('no memory access')},Object.create(null),()=>{throw Error('no workspace access')})
 ctx.accessor('invocation',{get:()=>({peer:{principal:{kind:principal}}}) as unknown as Context['invocation']})
 ctx.provide('typert',{} as Context['typert'])
 ctx.provide('rsiEval',rsi)
 await ctx.plugin(RsiRemote)
 const owner=ctx.cluskitRsiRemote
 owner.bindEvalPolicy({provider:'fixed',model:'offline',revision:1})
 db.writeTx(tx=>{
  for(const id of ['one','two']){
   tx.prepare("INSERT INTO tasks(id,session_id,task_kind,title,scope_label,status,status_reason,created_at,updated_at) VALUES(?,'owner','general','test','POD7','completed','accepted',0,0)").run(id)
   tx.prepare("INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at) VALUES(?,?,1,?,'accepted',20)").run(id,id,sha('verified-'+id))
  }
 })
 function proposal(taskId:string,skillId='example'){
  const candidateId=owner.listReplay({}).candidates.find(c=>c.taskId===taskId)!.candidateId
  owner.freezeSuite({suiteId:taskId,cases:[{goal:'review',scope_label:'POD7',prompt:taskId,required_text:['passed'],forbidden_reuse:[],holdout_task_ids:[]}]})
  return owner.createProposal({candidateId,skillId,suiteId:taskId,draftMarkdown:taskId==='one'?original:fresh,expectedPolicyRevision:2})
 }
 const first=proposal('one')
 const result=await owner.runReplay(first)
 expect(result.report.eligible).toBe(true)
 const q={...first,revision:result.revision}
 principal='guest'
 expect(()=>owner.signProposal(q)).toThrow('rsi_owner_required')
 expect(existsSync(root)).toBe(false)
 const count=(table:string)=>db.readTx(tx=>tx.prepare('SELECT count(*) n FROM '+table).get()!.n)
 expect(count('skill_bundles')).toBe(0)
 expect(count('rsi_session_skills')).toBe(0)
 principal='owner'
 const signed=await owner.signProposal(q)
 expect(readdirSync(root)).toHaveLength(1)
 expect(count('rsi_session_skills')).toBe(0)
 const activate=()=>owner.bindSkill({...signed,enabled:true})
 const withdraw=()=>db.writeTx(tx=>tx.exec("UPDATE task_acceptances SET decision='rejected' WHERE id='one'"))
 function intact(){
  expect(count('ops_operations')).toBe(0)
  expect(count('action_plans')).toBe(0)
  expect(count('run_model_charges')).toBe(0)
  expect(db.readTx(tx=>tx.prepare("SELECT instructions FROM skill_bundles WHERE skill_id='example' AND version=1").get()!.instructions)).toBe(original)
 }
 return {owner,replay,db,home,signed,seen,proposal,activate,withdraw,count,intact,onArm:(index:number,go:()=>void)=>{duringRead=()=>{if(seen.length===3+index)go()}}}
}
// Text replay signs only this proposal's inert main document, never an
// executable bundle. Simulate a drifted restore without running any script.
it.each(['script','scope','replacement','kind'])('guards %s drift after text sign-off without rewriting the source',async drift=>{
 const f=await fixture()
 await f.activate()
 const enabled=()=>f.db.readTx(tx=>enabledSkillsIn(tx,'owner','POD7'))
 const ref=enabled()[0]!
 const read=()=>f.db.readTx(tx=>assertWorkerSkillIn(tx,'owner',ref))
 expect(read()).toBe(original)
 f.db.writeTx(tx=>{
  if(drift==='script'){
   const bytes=Buffer.from('inert fixture')
   tx.prepare("INSERT INTO skill_bundle_files VALUES('example',1,'scripts/unreviewed.txt','script',?,?,?)").run(bytes.length,sha(bytes),bytes)
  }else if(drift==='scope')tx.exec("UPDATE skill_bundles SET scope_label='global'")
  else if(drift==='kind')tx.exec("UPDATE skill_bundles SET source_kind='skill_bundle'")
  else{
   const main=Buffer.from(publishedMarkdown('example',fresh))
   tx.prepare('UPDATE skill_bundles SET instructions=?,body_sha256=?,source_sha256=?').run(fresh,sha(fresh),sha(main))
   tx.prepare('UPDATE skill_bundle_files SET content=?,sha256=?,size_bytes=?').run(main,sha(main),main.length)
  }
 })
 const unavailable='rsi_signed_projection_unavailable'
 if(drift==='script'){
  // V2 multi-file archives keep scripts inert and never execute or project them.
  expect(enabled()).toHaveLength(1)
  expect(read()).toBe(original)
  await expect(f.replay.repairProjection(f.signed)).resolves.toMatchObject({skillId:'example',version:1})
 }else{
  expect(enabled).toThrow(unavailable)
  if(drift!=='replacement')expect(read).toThrow(unavailable)
  else expect(read).toThrow('worker_skill_source_changed')
  await expect(f.activate()).rejects.toThrow(unavailable)
  await expect(f.replay.repairProjection(f.signed)).rejects.toThrow(unavailable)
 }
 expect(f.seen).toHaveLength(3)
 expect(f.count('skill_bundle_files')).toBe(drift==='script'?2:1)
 expect(f.count('ops_operations')).toBe(0)
 expect(f.count('action_plans')).toBe(0)
 expect(f.db.readTx(tx=>tx.prepare('SELECT draft_markdown FROM skill_proposals').get()!.draft_markdown)).toBe(original)
 await expect(f.owner.bindSkill({...f.signed,enabled:false})).resolves.toEqual({enabled:false})
 expect(f.count('rsi_session_skills')).toBe(0)
})
it('refuses to bind a signed version after its acceptance was withdrawn',async()=>{
 const f=await fixture()
 f.withdraw()
 await expect(f.activate()).rejects.toThrow('worker_skill_source_stale')
 expect(f.count('rsi_session_skills')).toBe(0)
 f.intact()
})
it('revalidates a signed source in the bind transaction after the projection was verified',async()=>{
 const f=await fixture()
 const pending=f.activate()
 // The existing file verifies before the write continuation. This queued
 // withdrawal occurs after the repair continuation but before bind commits.
 queueMicrotask(f.withdraw)
 await expect(pending).rejects.toThrow('worker_skill_source_stale')
 expect(f.count('rsi_session_skills')).toBe(0)
 f.intact()
})
it('cannot recreate a private projection from a stale source',async()=>{
 const f=await fixture(),root=join(f.home,'restored')
 const restored=new ReplayEval(f.db,async()=>{throw Error('no evaluation')},root)
 try{
  f.withdraw()
  await expect(restored.repairProjection(f.signed)).rejects.toThrow('worker_skill_source_stale')
  expect(existsSync(root)).toBe(false)
  f.intact()
 }finally{restored.close()}
})
it('omits only withdrawn production text from both comparison arms',async()=>{
 const f=await fixture()
 f.withdraw()
 const result=await f.owner.runReplay(f.proposal('two','other'))
 expect(f.seen.slice(3)).toEqual([[],[],[fresh]])
 expect(result.report.cases[0]).toMatchObject({excludedSkillCount:1,candidateIncluded:true})
 f.intact()
})
it.each([1,3])('invalidates a pending comparison on withdrawal after arm %i',async arm=>{
 const f=await fixture()
 const p=f.proposal('two','other')
 f.onArm(arm,f.withdraw)
 await expect(f.owner.runReplay(p)).rejects.toThrow('rsi_replay_basis_changed')
 expect(f.seen.slice(3)).toHaveLength(arm)
 expect(f.count('skill_evaluation_runs')).toBe(1)
 f.intact()
})
it('keeps valid production evidence, then blocks existing Worker reads and permits explicit disable',async()=>{
 const f=await fixture()
 await f.activate()
 const ref=f.db.readTx(tx=>enabledSkillsIn(tx,'owner','POD7'))[0]!
 const read=()=>f.db.readTx(tx=>assertWorkerSkillIn(tx,'owner',ref))
 expect(read()).toBe(original)
 await f.owner.runReplay(f.proposal('two','other'))
 expect(f.seen.slice(3)).toEqual([[],[original],[original,fresh]])
 f.withdraw()
 expect(read).toThrow('worker_skill_source_stale')
 await expect(f.owner.rollbackOrDisable(f.signed)).resolves.toMatchObject({restoredVersion:null})
 expect(read).toThrow('worker_skill_withdrawn')
 f.intact()
})

it('does not sign a comparison with changed production evidence, keeping the old report and signature',async()=>{
 const f=await fixture()
 const p=f.proposal('two','other')
 const {revision,report}=await f.owner.runReplay(p)
 expect(report.eligible).toBe(true)
 f.withdraw()
 await expect(f.owner.signProposal({...p,revision})).rejects.toThrow('rsi_replay_not_signable')
 expect(f.owner.getReplayReport({proposalId:p.proposalId}).report).toEqual(report)
 expect(f.count('skill_bundles')).toBe(1)
 expect(f.count('skill_evaluation_runs')).toBe(2)
 f.intact()
})

it('rechecks before restoring missing private bytes after a concurrent withdrawal',async()=>{
 const f=await fixture(),root=join(f.home,'concurrent')
 const restored=new ReplayEval(f.db,async()=>{throw Error('no evaluation')},root)
 try{
  const repairing=restored.repairProjection(f.signed)
  f.withdraw()
  await expect(repairing).rejects.toThrow('worker_skill_source_stale')
  expect(existsSync(root)).toBe(false)
  f.intact()
 }finally{restored.close()}
})
