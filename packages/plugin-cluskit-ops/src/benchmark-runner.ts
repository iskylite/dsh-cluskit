import type {OpsStore} from '@cluskit/plugin-ops-store'
import {coverageReport,type CoverageTx} from './coverage.ts'
import type {BenchmarkRevisions} from './revisions.ts'
import type {DispatchRequest} from './operations.ts'

/** M6 tracks execution completion, M7 independently requires current passing measurements. */
export function assertQualityDependencies(d:CoverageTx, taskId:string, stepId:string, now:number){
 const row=d.prepare(`SELECT s.depends_on_json,r.run_id,r.target_ref FROM benchmark_steps s JOIN benchmark_runs r USING(run_id)
 JOIN benchmark_run_bindings b USING(run_id) WHERE s.step_id=? AND r.task_id=?`).get(stepId,taskId)
 if(!row)return // Existing M6 claim has no M7 plan; it is never automatically admitted or scheduled here.
 const deps:unknown=JSON.parse(String(row.depends_on_json))
 if(!Array.isArray(deps))throw Error('benchmark_dependency_unsatisfied')
 if(!deps.length)return
 const c=coverageReport(d,{taskId,targetRef:String(row.target_ref),now}).planned
 for(const id of deps){
  if(typeof id!=='string')throw Error('benchmark_dependency_unsatisfied')
  const s=d.prepare('SELECT status,step_name FROM benchmark_steps WHERE run_id=? AND step_id=?').get(row.run_id!,id)
  const cells=c.cells.filter(k=>k.stepName===s?.step_name)
  if(s?.status!=='completed'||!cells.length||cells.some(k=>!k.passed||k.status!=='current'))throw Error('benchmark_dependency_unqualified')
 }
}
type Store=Pick<OpsStore,'readTx'|'writeTx'>
type Work={taskId:string;stepId:string;opId:string|null;kind:'evidence'|'dispatch';revision:number;attempts:number}
export class BenchmarkRunner {
 #timer:ReturnType<typeof setInterval>|undefined
 #flight:Promise<void>|undefined
 #closed=false
 constructor(readonly db:Store,readonly revisions:Pick<BenchmarkRevisions,'getDispatchRequest'>,
  readonly dispatch:(request:DispatchRequest)=>Promise<unknown>,readonly collect:(taskId:string,operationId:string)=>Promise<unknown>,
  readonly now=Date.now){}
 private due():Work[]{
  return this.db.readTx(d=>{
   const adopted=d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='benchmark_action_adoptions'").get()
   return d.prepare(`WITH work AS (
   SELECT t.id AS task,s.step_id AS step,s.operation_id AS op,r.revision AS rev,
    CASE WHEN s.status='completed' THEN 'evidence' ELSE 'dispatch' END AS k
   FROM tasks t JOIN benchmark_runs r ON r.task_id=t.id JOIN benchmark_run_bindings b USING(run_id)
   JOIN benchmark_steps s USING(run_id) JOIN runtime_state g ON g.singleton=1
   WHERE b.generation=g.recovery_generation AND g.recovery_quarantine=0 AND t.task_kind='benchmark'
    AND ((s.status='queued' AND s.operation_id IS NULL AND t.status='active' AND t.control_intent='run' AND r.dispatch_paused=0 AND
           json_extract(s.params_json,'$.intent.verification')='auto_verifiable'
           ${adopted?'AND NOT EXISTS(SELECT 1 FROM benchmark_action_adoptions a WHERE a.run_id=r.run_id)':''})
       OR (s.status='completed' AND s.operation_id IS NOT NULL)))
   SELECT w.*,q.attempts FROM work w LEFT JOIN benchmark_progress_queue q ON q.step_id=w.step AND q.work_kind=w.k
   WHERE q.step_id IS NULL OR q.revision<>w.rev OR q.due_at<=?
   ORDER BY CASE w.k WHEN 'evidence' THEN 0 ELSE 1 END,COALESCE(q.due_at,0),w.step LIMIT 16`).all(this.now()).map(r=>({
     taskId:String(r.task),stepId:String(r.step),opId:r.op===null?null:String(r.op),kind:r.k as Work['kind'],revision:Number(r.rev),attempts:Number(r.attempts??0),
   }))})
 }
 tick():Promise<void>{
  if(this.#closed)return Promise.resolve()
  if(this.#flight)return this.#flight
  this.#flight=Promise.resolve().then(async()=>{
   for(const w of this.due()){
    if(this.#closed)return
    let code='dispatched',due=Number.MAX_SAFE_INTEGER
    try{
     if(w.kind==='dispatch')await this.dispatch(this.revisions.getDispatchRequest(w.taskId,w.stepId))
     else {
      await this.collect(w.taskId,w.opId!)
      const qualified=this.db.readTx(d=>{
       const step=d.prepare('SELECT r.target_ref,s.step_name FROM benchmark_steps s JOIN benchmark_runs r USING(run_id) WHERE s.step_id=? AND r.task_id=?').get(w.stepId,w.taskId)
       if(!step)return false
       const cells=coverageReport(d,{taskId:w.taskId,targetRef:String(step.target_ref),now:this.now()}).planned.cells.filter(c=>c.stepName===step.step_name)
       return cells.length>0&&cells.every(c=>c.status==='current')
      })
      code=qualified?'evidence_recorded':'evidence_needs_review'
      if(!qualified)due=this.now()+Math.min(300000,5000*2**Math.min(w.attempts,6))
     }
    }catch(e){
     const reason=e instanceof Error&&/^[a-z][a-z0-9_]{2,80}$/u.test(e.message)?e.message:'benchmark_attempt_unavailable'
     code=reason;due=this.now()+Math.min(300000,1000*2**Math.min(w.attempts,9))
    }
    this.db.writeTx(d=>{
     if(code==='needs_action_adoption')d.prepare("UPDATE tasks SET status='waiting_user',status_reason='needs_action_adoption',updated_at=? WHERE id=? AND status='active' AND control_intent='run'").run(this.now(),w.taskId)
     d.prepare(`INSERT INTO benchmark_progress_queue(step_id,work_kind,revision,attempts,due_at,outcome) VALUES(?,?,?,?,?,?)
     ON CONFLICT(step_id,work_kind) DO UPDATE SET revision=excluded.revision,attempts=excluded.attempts,due_at=excluded.due_at,outcome=excluded.outcome`)
     .run(w.stepId,w.kind,w.revision,w.attempts+1,due,code)
    })
   }
  }).finally(()=>{this.#flight=undefined})
  return this.#flight
 }
 start(warn:()=>void){if(this.#closed||this.#timer)return;const tick=()=>{void this.tick().catch(warn)}
  this.#timer=setInterval(tick,1000);this.#timer.unref();tick()}
 async close(){this.#closed=true;clearInterval(this.#timer);await this.#flight}
}
