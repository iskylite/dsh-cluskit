import {expect,it} from 'vitest'
import {randomUUID} from 'node:crypto'
import {setup} from './fixtures/skill-action-owner.ts'
import {enabledSkillsIn,registerSkillActionGuard} from '../packages/plugin-rsi-eval/src/worker-skills.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'
function fixture(){
 const h=setup((ref,db)=>{
  if(!ref)throw Error('expected_actual_assignment')
  const body='Human-approved reference, not an action approval.'
  db.writeTx(tx=>{
   tx.prepare("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,approved_at) VALUES('reference',1,'global','skill_bundle',?,?,?,'active',1)").run(sha(body),body,sha(body))
   tx.prepare("INSERT INTO rsi_session_skills VALUES('owner','reference',1,1,?)").run(Date.now())
   const skills=enabledSkillsIn(tx,'owner')
   // Trusted host selection witness for this store fence test. The native
   // Worker suite separately proves actual selection, tool reading and wire.
   tx.prepare('INSERT INTO rsi_context_selections VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),ref.executionSessionId,1,1,
    ref.taskId,ref.contractRevision,ref.controlRevision,ref.generation,'host-selection',JSON.stringify({workerRunId:ref.runId,skills,requiredValidators:['rsi.skills.v1']}),'selected',null,Date.now())
  })
 })
 const off=registerSkillActionGuard({actionAuthority:h.authority}),prepared=h.ready()
 const revoke=()=>h.db.writeTx(tx=>tx.prepare("UPDATE skill_bundles SET review_state='revoked',stale_reason='disabled',revision=revision+1 WHERE skill_id='reference'").run())
 return {...h,prepared,revoke,off}
}
it('blocks an actually owner-approved Action after dangerous Skill withdrawal before commitment with zero Operation or Start',()=>{
 const h=fixture(),frozen=h.authority.prepareApproved(h.prepared.decision.actionMandateId!)
 h.revoke()
 expect(()=>h.authority.commitApproved({actionMandateId:frozen.actionMandateId,stepExecutionId:frozen.stepExecutionId},()=>{})).toThrow('worker_skill_withdrawn')
 expect(h.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM ops_operations').get()!.n)).toBe(0)
 expect(h.db.readTx(tx=>tx.prepare("SELECT count(*) n FROM action_transport_attempts WHERE phase='start'").get()!.n)).toBe(0)
 h.off()
})
it('blocks the exact fresh start Permit after prepare/commit then withdrawal and retains the committed obligation without a wire',()=>{
 const h=fixture(),frozen=h.authority.prepareApproved(h.prepared.decision.actionMandateId!),
  committed=h.authority.commitApproved({actionMandateId:frozen.actionMandateId,stepExecutionId:frozen.stepExecutionId},()=>{})
 expect(committed.fresh).toBe(true);h.revoke();let starts=0
 const start=()=>{h.authority.consumeStartPermit(committed.permit!,{bindingDigest:frozen.bindingDigest});starts++}
 expect(start).toThrow('worker_skill_withdrawn');expect(starts).toBe(0)
 expect(h.db.readTx(tx=>tx.prepare('SELECT wire_at FROM action_transport_attempts').all())).toEqual([{wire_at:null}])
 expect(h.db.readTx(tx=>tx.prepare('SELECT count(*) n FROM physical_holds WHERE released_at IS NULL').get()!.n)).toBe(1)
 h.off()
})
