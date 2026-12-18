import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync,existsSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {ReplayEval,assertSignedSkillCurrentIn} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {SkillImports,type SkillPayload} from '../packages/plugin-rsi-eval/src/skill-import.ts'
import {enabledSkillsIn} from '../packages/plugin-rsi-eval/src/worker-skills.ts'
const dispose:(()=>void)[]=[]
afterEach(()=>{for(const clean of dispose.splice(0))clean()})
function setup(positive=true){
 const db=new OpsDatabase(':memory:',true),skills=new SkillImports(db)
 const root=realpathSync(mkdtempSync(join(tmpdir(),'rsi-review-'))),dir=join(root,'projection')
 const calls:string[]=[]
 const svc=new ReplayEval(db,async(_policy,prompt,_signal,authorize)=>{
  authorize();calls.push(prompt)
  const marker=prompt.includes('marker-to-check')
  return {text:positive?(marker?'confirmed':'incomplete'):(marker?'incomplete':'confirmed'),usage:null}
 },dir)
 dispose.push(()=>{svc.close();db.close();rmSync(root,{recursive:true,force:true})})
 new AssistantIdentity(db).bind('owned')
 svc.bindEvalPolicy({provider:'local',model:'fixture',revision:1})
 const suiteId='s'
 svc.freezeSuite({suiteId,cases:[{goal:'Check title',scope_label:'sample',prompt:'Summarize',required_text:['confirmed'],forbidden_reuse:[],holdout_task_ids:[]}]})
 function save(body='marker-to-check',script=false){
  const document='---\nname: sample\ndescription: test\nallowed-tools: arbitrary\n---\n'+body+'\n'
  const file=(path:string,s:string)=>({path,dataBase64:Buffer.from(s).toString('base64')})
  const bundlePayload:SkillPayload=script?{kind:'directory',name:'bundle',files:[file('SKILL.md',document),file('scripts/sample.sh','# inert')]}:{kind:'document',filename:'SKILL.md',document}
  const item=skills.previewImport({bundlePayload}).candidates[0]!
  if('error' in item)throw Error(item.error)
  const {scopeLabel,candidatePath,previewBinding,sourceSha256}=item
  const {skillId,version}=skills.commitImportDraft({bundlePayload,requestKey:sourceSha256,selections:[{scopeLabel,candidatePath,previewBinding,expectedSourceSha256:sourceSha256}]}).drafts[0]!
  return {skillId,version,revision:1,sourceSha256,suiteId,expectedPolicyRevision:2}
 }
 return {db,skills,svc,save,calls,dir}
}
it('binds the original bytes to owner review, publishes only a separate inert text version, and checks the original on use',async()=>{
 const {db,skills,svc,save,calls,dir}=setup()
 const draft=save(),p=svc.createImportProposal(draft)
 expect(svc.listReplay().candidates).toHaveLength(0)
 expect(svc.listReplay().proposals[0]).toMatchObject({importScope:'sample',status:'pending_eval'})
 const {report,revision}=await svc.runReplay(p)
 expect(report).toMatchObject({eligible:true,passCount:{A:0,B:0,C:1}})
 expect(calls).toHaveLength(3)
 expect(calls.join('')).not.toContain('allowed-tools')
 expect(existsSync(dir)).toBe(false)
 const signed=await svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})
 expect(signed).toEqual({skillId:draft.skillId,version:2,revision:1})
 expect(skills.listBundles().map(b=>b.reviewState)).toEqual(['active','draft'])
 expect(skills.readBundleFile({skillId:draft.skillId,version:signed.version,path:'SKILL.md'}).content).not.toContain('allowed-tools')
 expect(db.readTx(d=>enabledSkillsIn(d,'owned'))).toEqual([])
 db.readTx(d=>assertSignedSkillCurrentIn(d,signed.skillId,signed.version))
 await expect(svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})).rejects.toThrow()
 await svc.repairProjection(signed)
 save('new marker-to-check')
 db.readTx(d=>assertSignedSkillCurrentIn(d,signed.skillId,signed.version))
 db.writeTx(d=>d.exec("UPDATE skill_bundle_files SET content=x'01' WHERE version=1"))
 await expect(svc.repairProjection(signed)).rejects.toThrow('rsi_import_source_changed')
})
it('refuses stale revision, substituted digest, a newer draft after replay, and missing import provenance',async()=>{
 const {db,svc,save,dir}=setup()
 const draft=save()
 for(const patch of [{version:2},{revision:2},{sourceSha256:'a'.repeat(64)}])expect(()=>svc.createImportProposal({...draft,...patch})).toThrow('rsi_import_source_changed')
 const p=svc.createImportProposal(draft),{revision}=await svc.runReplay(p)
 const newer=save('another marker-to-check')
 await expect(svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})).rejects.toThrow('rsi_import_source_changed')
 db.writeTx(d=>d.exec('DELETE FROM skill_import_actions'))
 expect(()=>svc.createImportProposal(newer)).toThrow('rsi_import_source_changed')
 expect(existsSync(dir)).toBe(false)
})
it('keeps rejected evaluations as drafts without projection or enablement',async()=>{
 const {svc,skills,save,dir}=setup(false),p=svc.createImportProposal(save())
 const {report,revision}=await svc.runReplay(p)
 expect(report.eligible).toBe(false)
 await expect(svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})).rejects.toThrow('rsi_replay_not_signable')
 expect(skills.listBundles().map(b=>b.reviewState)).toEqual(['draft'])
 expect(existsSync(dir)).toBe(false)
})
it('allows pending_eval import signing without replay evaluation',async()=>{
 const {skills,svc,save,calls}=setup()
 const draft=save(),p=svc.createImportProposal(draft)
 const pending=svc.getReplayReport(p)
 const signed=await svc.signProposal({...p,reviewDigest:pending.reviewDigest})
 expect(signed).toEqual({skillId:draft.skillId,version:2,revision:1})
 expect(skills.listBundles().map(b=>b.reviewState)).toEqual(['active','draft'])
 expect(calls).toHaveLength(0)
})
it('keeps script archives inert and cannot mistake their text score for permission to execute',async()=>{
 const {db,skills,svc,save,calls,dir}=setup()
 const p=svc.createImportProposal(save('marker-to-check',true))
 expect(calls).toHaveLength(0);expect(existsSync(dir)).toBe(false)
 const {report,revision}=await svc.runReplay(p)
 expect(report.eligible).toBe(true)
 expect(calls.join('')).not.toContain('# inert')
 const signed=await svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})
 expect(skills.readBundleFile({skillId:signed.skillId,version:signed.version,path:'scripts/sample.sh'}).content).toBe('# inert')
 expect(readdirSync(dir,{recursive:true}).map(String).some(path=>path.includes('sample.sh'))).toBe(false)
 expect(db.readTx(d=>enabledSkillsIn(d,'owned'))).toEqual([])
})

it('requires a same-scope independent case and rejects changed model policy or generation quarantine',()=>{
 const {db,svc,save,calls}=setup(),d=save()
 for(const [key,scope,holdout] of [['other','different',[]],['held','sample',['held-task']]] as const){
  svc.freezeSuite({suiteId:key,cases:[{goal:'Test',scope_label:scope,prompt:'Sample',required_text:['OK'],forbidden_reuse:[],holdout_task_ids:[...holdout]}]})
  expect(()=>svc.createImportProposal({...d,suiteId:key})).toThrow('rsi_import_suite_mismatch')
 }
 expect(()=>svc.createImportProposal({...d,expectedPolicyRevision:1})).toThrow('rsi_missing_eval_policy')
 db.writeTx(tx=>tx.exec('UPDATE runtime_state SET recovery_quarantine=1'))
 expect(()=>svc.createImportProposal(d)).toThrow('quarantine_active')
 expect(calls).toHaveLength(0)
})
it('rechecks a signed import when rolling back and does not implicitly reactivate a binding',async()=>{
 const {db,svc,save,skills}=setup()
 async function publish(body:string){
  const p=svc.createImportProposal(save(body)),{revision}=await svc.runReplay(p)
  return svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})
 }
 const first=await publish('marker-to-check v1')
 svc.freezeSuite({suiteId:'upgrade',cases:[{goal:'Test',scope_label:'sample',prompt:'New',required_text:['confirmed'],forbidden_reuse:['v1'],holdout_task_ids:[]}]})
 const p=svc.createImportProposal({...save('marker-to-check v3'),suiteId:'upgrade'}),{revision}=await svc.runReplay(p)
 const second=await svc.signProposal({...p,revision,reviewDigest:svc.getReplayReport(p).reviewDigest})
 expect(second.version).toBe(4)
 await expect(svc.rollbackOrDisable({...second,restoreVersion:first.version})).resolves.toMatchObject({restoredVersion:2})
 db.readTx(d=>assertSignedSkillCurrentIn(d,first.skillId,2))
 expect(skills.listBundles().map(b=>b.reviewState)).toEqual(['revoked','draft','active','draft'])
 expect(db.readTx(d=>enabledSkillsIn(d,'owned'))).toEqual([])
})

it('binds signature to the exact reviewed origin and report even when proposals share the same revision',async()=>{
 const {db,svc,save,dir}=setup(),draft=save()
 const a=svc.createImportProposal(draft),b=svc.createImportProposal(draft)
 await svc.runReplay(a);await svc.runReplay(b)
 const first=svc.getReplayReport(a),second=svc.getReplayReport(b)
 expect(first.revision).toBe(second.revision)
 expect(first.reviewDigest).not.toBe(second.reviewDigest)
 await expect(svc.signProposal({proposalId:b.proposalId,revision:second.revision})).rejects.toThrow('rsi_review_changed')
 await expect(svc.signProposal({proposalId:b.proposalId,revision:second.revision,reviewDigest:first.reviewDigest})).rejects.toThrow('rsi_review_changed')
 expect(existsSync(dir)).toBe(false)
 expect(db.readTx(tx=>tx.prepare("SELECT 1 FROM skill_bundles WHERE review_state='active'").all())).toEqual([])
 await expect(svc.signProposal({proposalId:b.proposalId,revision:second.revision,reviewDigest:second.reviewDigest})).resolves.toMatchObject({version:2})
})
it('rejects an experience-owned scope before import and rechecks an earlier preflight inside the write transaction',()=>{
 const {db,skills}=setup()
 const bundlePayload={kind:'document' as const,filename:'SKILL.md' as const,document:'---\nname: sample\ndescription: Test\n---\nNotes'}
 const preview=()=>skills.previewImport({bundlePayload}).candidates[0]!
 const candidate=preview()
 if('error' in candidate)throw Error(candidate.error)
 const {scopeLabel,candidatePath,sourceSha256,previewBinding}=candidate
 db.writeTx(tx=>tx.exec(`INSERT INTO skill_bundles(skill_id,version,revision,source_sha256,review_state,scope_label,source_kind,approved_at,instructions,body_sha256)
    VALUES('existing-experience',1,1,'old','active','sample','rsi_proposal',1,'original','old')`))
 expect(preview()).toMatchObject({error:'skill_scope_conflict'})
 expect(()=>skills.commitImportDraft({requestKey:'conflict',bundlePayload,selections:[{scopeLabel,candidatePath,expectedSourceSha256:sourceSha256,previewBinding}]})).toThrow('skill_scope_conflict')
 expect(skills.listBundles().map(b=>[b.skillId,b.version,b.reviewState])).toEqual([['existing-experience',1,'active']])
 expect(db.readTx(tx=>tx.prepare("SELECT 1 FROM skill_import_actions").all())).toEqual([])
})

it('never binds the prior evaluator while a different selection is staged',()=>{
 const {db,svc,save,calls}=setup(),d=save()
 db.writeTx(tx=>tx.exec(`INSERT INTO model_routing_policies(policy_id,display_name,mode,eval_model_ref,is_active_assistant,updated_at)
   VALUES('cluskit-assistant-pending','下回合详细模型策略','single_model','local/other',0,123)`))
 expect(()=>svc.createImportProposal(d)).toThrow('rsi_eval_model_pending')
 db.writeTx(tx=>tx.prepare('UPDATE model_routing_policies SET eval_model_ref=?').run(JSON.stringify(['local','fixture','high'])))
 expect(()=>svc.createImportProposal(d)).toThrow('rsi_eval_model_pending')
 db.writeTx(tx=>tx.exec('UPDATE model_routing_policies SET eval_model_ref=NULL'))
 expect(()=>svc.createImportProposal(d)).toThrow('rsi_eval_model_not_selected')
 expect(svc.getEvalPolicy()).toMatchObject({model:'fixture',revision:2})
 expect(svc.listReplay().proposals).toHaveLength(0)
 db.writeTx(tx=>tx.exec("UPDATE model_routing_policies SET eval_model_ref='local/fixture'"))
 expect(svc.createImportProposal(d)).toMatchObject({revision:1})
 expect(calls).toEqual([])
})
