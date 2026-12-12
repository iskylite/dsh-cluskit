import {expect,it} from 'vitest'
import {AssistantIdentity,OpsDatabase} from '../packages/plugin-ops-store/src/index.ts'
import {incidentRetrospectiveIn,reviewableClosure} from '../packages/plugin-rsi-eval/src/incident-retrospective.ts'
import {sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'

const ref={sessionId:'owner',incidentId:'incident:fixture',expectedBindingRevision:1,expectedGeneration:1,expectedRevision:8}
const fence={i:ref.incidentId,key:'fixture',rev:7,gen:1}
const note='独立复核已确认'
const receipt=(text:string)=>sha(JSON.stringify(['verified-serving-close',fence,text,ref.sessionId,'serving:fixture']))
it('requires the owner close digest; an ordinary pending-review closure or note substitute cannot qualify',()=>{
 expect(reviewableClosure(ref,fence.key,note,'serving:fixture',receipt(note))).toBe(true)
 expect(reviewableClosure(ref,fence.key,'换一段说明','serving:fixture',receipt(note))).toBe(false)
 expect(reviewableClosure(ref,fence.key,note,'serving:other',receipt(note))).toBe(false)
 expect(reviewableClosure(ref,fence.key,note,'serving:fixture',sha(JSON.stringify([fence,note])))).toBe(false)
})
it.each(['确认 /tmp/fixture/a','密码=fixture','节点 192.0.2.10','Bearer fake-auth-token'])('rejects sensitive close text even with a matching historical digest (%#)',text=>{
 expect(reviewableClosure(ref,fence.key,text,'serving:fixture',receipt(text))).toBe(false)
})
it('fails closed on open incidents, quarantine and a restored generation without producing candidates',()=>{
 const db=new OpsDatabase(':memory:',true)
 try{
  new AssistantIdentity(db).bind(ref.sessionId)
  db.writeTx(d=>d.exec("INSERT INTO ops_assets(object_ref,kind,display_name,lifecycle_state,created_at,updated_at) VALUES('synthetic','node','test','maintenance',1,1)"))
  db.writeTx(d=>d.prepare("INSERT INTO incidents(incident_id,target_ref,status,created_at,updated_at) VALUES(?,?,'open',1,1)").run(ref.incidentId,'synthetic'))
  const read=()=>db.readTx(d=>incidentRetrospectiveIn(d,ref,'owner'))
  expect(read()).toBeNull()
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_quarantine=1'))
  expect(read()).toBeNull()
  db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1,recovery_quarantine=0'))
  expect(read()).toBeNull()
  expect(db.readTx(d=>d.prepare('SELECT count(*) n FROM experience_candidates').get()!.n)).toBe(0)
 }finally{db.close()}
})
