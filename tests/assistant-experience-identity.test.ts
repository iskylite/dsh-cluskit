import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {OpsDatabase} from '../packages/plugin-ops-store/src/db.ts'
import {AssistantIdentity} from '../packages/plugin-ops-store/src/assistant-identity.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {ReplayEval} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'
const cleanup:(()=>void)[]=[];afterEach(()=>{for(const off of cleanup.splice(0).reverse())off()})
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'experience-identity-')),db=new OpsDatabase(join(root,'ops.db'),true),identity=new AssistantIdentity(db),tasks=new TaskControl(db)
 identity.bind('A');let modelCalls=0
 const svc=new ReplayEval(db,async()=>{modelCalls++;throw Error('no model allowed')},join(root,'skills'))
 cleanup.push(()=>{svc.close();db.close();rmSync(root,{recursive:true,force:true})})
 // These are historical signed-source fixtures. They test collection and
 // current identity gates, not execution or the owner's signing workflow.
 const accept=(taskId:string,key:string)=>db.writeTx(d=>{
  d.prepare("UPDATE tasks SET status='completed',status_reason='accepted' WHERE id=?").run(taskId)
  d.prepare("INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at) VALUES(?,?,1,?,'accepted',10)").run(key,taskId,sha(key))
 })
 const setupProposal=()=>{svc.bindEvalPolicy({provider:'fixture',model:'not-called',revision:1});svc.freezeSuite({suiteId:'source-scope',cases:[{goal:'Review scope',scope_label:'global',prompt:'An isolated scenario',required_text:['verified'],forbidden_reuse:[],holdout_task_ids:[]}]})}
 const proposal=(candidateId:string)=>svc.createProposal({candidateId,skillId:'scope-review',draftMarkdown:'Review current evidence before reuse.',suiteId:'source-scope',expectedPolicyRevision:2})
 return {db,identity,tasks,svc,accept,setupProposal,proposal,calls:()=>modelCalls}
}
it('collects the same logical assistant accepted Task after display rebind without importing ordinary Tasks or EXITED',()=>{
 const f=fixture(),owned=f.tasks.createTask('A','原助手已签署'),futureOrdinary=f.tasks.createTask('B','换绑前普通B任务'),foreign=f.tasks.createTask('foreign','未归属任务'),exitOnly=f.tasks.createTask('A','只有退出，没有验收')
 f.accept(owned,'owned-acceptance');f.accept(futureOrdinary,'ordinary-acceptance');f.accept(foreign,'foreign-acceptance')
 f.db.writeTx(d=>{
  d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at) VALUES('exited-op','benchmark_run',?,1,'fixture','original','digest','job','completed',1,2)").run(exitOnly)
  d.prepare("INSERT INTO ops_effect_receipts VALUES('exited-proof','exited-op','fixture','original',1,'job',?,'EXITED',1,'completed',2,NULL)").run('a'.repeat(32))
 })
 f.identity.rebind({sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'display-move',cutoff:1})
 const retiredOrdinary=f.tasks.createTask('A','旧展示后普通任务');f.accept(retiredOrdinary,'retired-acceptance')
 expect(f.svc.syncAccepted()).toEqual({newCandidates:1});expect(f.svc.syncAccepted()).toEqual({newCandidates:0})
 const candidates=f.svc.listReplay().candidates;expect(candidates.map(c=>c.taskId)).toEqual([owned])
 expect(f.db.readTx(d=>d.prepare('SELECT session_id FROM tasks WHERE id=?').get(owned)!.session_id)).toBe('A')
 f.setupProposal();expect(f.proposal(candidates[0]!.candidateId)).toMatchObject({revision:1})
 // A stale candidate imported by an older collector does not acquire scope
 // merely because its Task now shares the display Session name.
 f.db.writeTx(d=>{
  d.prepare("INSERT INTO experience_candidates(candidate_id,task_id,source_kind,summary,draft_skill_md,status,created_at) VALUES('stale-foreign',?,'accepted_task','old import','old draft','pending',1)").run(futureOrdinary)
  d.prepare('INSERT INTO rsi_candidate_sources VALUES(?,?,?)').run('stale-foreign','task:ordinary-acceptance',JSON.stringify({taskId:futureOrdinary,scope:'global',entities:[],evidence:'task:ordinary-acceptance',at:10,entityDigest:sha('[]')}))
 })
 expect(()=>f.proposal('stale-foreign')).toThrow('rsi_stale_candidate_source')
 expect(f.calls()).toBe(0);expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM skill_bundles').get()!.n)).toBe(0)
})
it('uses node acceptance source keys for actual nodes and preserves old POD keys with scope-checked proposal reads',()=>{
 const f=fixture(),nodeTask=f.tasks.createTask('A','node台账交付','benchmark'),podTask=f.tasks.createTask('A','POD历史交付','benchmark')
 f.db.writeTx(d=>{
  for(const [ref,kind,taskId] of [['node','node',nodeTask],['pod','pod',podTask]] as const){
   d.prepare("INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES(?,?,?,?,'pending_delivery',1,1)").run(ref,kind,ref,'physical:'+ref)
   d.prepare("INSERT INTO pod_deliveries(delivery_id,pod_ref,task_id,stage,member_snapshot_sha256,accepted_at,scope_kind) VALUES(?,?,?,'accepted',?,10,?)").run(ref+'-delivery',ref,taskId,sha(ref),kind)
   d.prepare('INSERT INTO pod_acceptance_bases VALUES(?,?,1,1,?,?,999999,10,?)').run(ref+'-acceptance',ref+'-delivery',sha(ref+'-coverage'),sha(ref),JSON.stringify({members:[{object_ref:ref,kind,physical_key:'physical:'+ref}]}))
  }
 })
 f.identity.rebind({sessionId:'A',targetSessionId:'B',expectedRevision:1,requestKey:'move',cutoff:1})
 expect(f.svc.syncAccepted()).toEqual({newCandidates:2});expect(f.svc.syncAccepted()).toEqual({newCandidates:0})
 expect(f.db.readTx(d=>d.prepare('SELECT source_key FROM rsi_candidate_sources ORDER BY source_key').all())).toEqual([{source_key:'node:node-acceptance'},{source_key:'pod:pod-acceptance'}])
 f.setupProposal();const nodeCandidate=f.svc.listReplay().candidates.find(c=>c.taskId===nodeTask)!
 expect(f.proposal(nodeCandidate.candidateId)).toMatchObject({revision:1})
 f.db.writeTx(d=>{
  d.prepare("INSERT INTO experience_candidates(candidate_id,task_id,source_kind,summary,draft_skill_md,status,created_at) VALUES('fake-pod',?,'accepted_task','old wrong key','draft','pending',1)").run(nodeTask)
  d.prepare('INSERT INTO rsi_candidate_sources VALUES(?,?,?)').run('fake-pod','pod:node-acceptance',JSON.stringify({taskId:nodeTask,scope:'global',entities:[],evidence:'pod:node-acceptance',at:10,entityDigest:sha('[]')}))
 })
 expect(()=>f.proposal('fake-pod')).toThrow('rsi_stale_candidate_source')
 expect(f.calls()).toBe(0);expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM skill_bundles').get()!.n)).toBe(0)
})
