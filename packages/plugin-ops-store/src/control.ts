import { createHash, randomUUID } from 'node:crypto'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { OpsDatabase, type Row, type Sql } from './db.ts'
import {stoppedLocalWaitsIn} from './run-waits.ts'
import {resumeManagedTaskIn} from './task-runs.ts'

export type Intent='run'|'pause'|'stop'
export interface Followup {taskId:string;requestKey:string;expectedRevision:number;expectedControlRevision:number;content:string;materialIds?:readonly string[]}
const task=(db:Sql,id:string)=>{const r=db.prepare('SELECT * FROM tasks WHERE id=?').get(id);if(!r)throw new Error('task_not_found');return r}
const binding=(db:Sql,session:string,turn:number)=>db.prepare('SELECT * FROM task_turns WHERE session_id=? AND turn=?').get(session,turn)
const allowed=(db:Sql,b:Row)=>{
  const t=task(db,String(b.task_id))
  return ['bound','running'].includes(String(b.state)) && t.status==='active' && t.control_intent==='run' && t.control_revision===b.control_revision &&
    db.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine===0 &&
    Boolean(db.prepare("SELECT 1 FROM model_routing_policies WHERE is_active_assistant=1 AND ((mode='single_model' AND worker_model_ref IS NOT NULL) OR (mode='staged_routing' AND router_model_ref IS NOT NULL AND worker_model_ref IS NOT NULL))").get())
}
export class TaskControl {
  readonly db:OpsDatabase
  #live=new Map<string,{turn:number;taskId:string;cancel:()=>void}>()
  private readonly detachedBenchmarks:boolean
  constructor(db:OpsDatabase,detachedBenchmarks=false){this.db=db;this.detachedBenchmarks=detachedBenchmarks}
  // Closing/replaying a conversational turn must not interrupt the separately owned, admitted run.
  private get sessionFailureScope(){return this.detachedBenchmarks?' AND NOT EXISTS (SELECT 1 FROM benchmark_runs r WHERE r.task_id=tasks.id)':''}
  createTask(session:string,title:string,kind:'general'|'discovery'|'benchmark'|'pod_delivery'|'incident'='general'){
    return this.db.writeTx(d=>TaskControl.createTaskIn(d,session,title,kind))
  }
  /** For an atomic product operation that also records the new task’s provenance. */
  static createTaskIn(d:Sql,session:string,title:string,kind:'general'|'discovery'|'benchmark'|'pod_delivery'|'incident'){
    if(!session||!title.trim())throw new Error('missing task identity')
    const id=randomUUID(),now=Date.now(),body=JSON.stringify({requirements:'',acceptance_criteria:'',scope_label:'global',delivery_filename:null,materials:[]})
    d.prepare("INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES(?,?,?,?,'active','queued',?,?)").run(id,session,kind,title,now,now)
    d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(id,1,1,createHash('sha256').update(body).digest('hex'),body,now)
    return id
  }
  control(id:string,intent:Intent,expected:number,reason:string,guardIn?:(d:Sql)=>true){
    if(!reason.trim())throw new Error('control reason required')
    const result=this.db.writeTx(d=>{
      // The caller can bind owner authorization to the very same write as the CAS.
      if(guardIn&&guardIn(d)!==true)throw Error('invalid_task_control_guard')
      return TaskControl.controlIn(d,id,intent,expected,reason)
    })
    const live=this.#live.get(String(result.session_id))
    if(intent!=='run' && live?.taskId===id)live.cancel()
    return result
  }
  static stoppedLocalWaitsIn(d:Sql,taskId:string|null=null){
    return stoppedLocalWaitsIn(d,taskId)
  }
  static controlIn(d:Sql,id:string,intent:Intent,expected:number,reason:string,now=Date.now()){
      if(!reason.trim()||!['run','pause','stop'].includes(intent))throw new Error('invalid_task_intent')
      const t=task(d,id)
      if(t.control_revision!==expected)throw new Error('stale_control_revision')
      if(t.status==='completed'||t.status==='cancelled')throw new Error('terminal_task')
      if(intent===t.control_intent && !(intent==='run'&&t.status==='interrupted'))return t
      const n=expected+1
      if(intent==='run' && d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine)throw new Error('recovery_quarantine')
      d.prepare('UPDATE tasks SET status=?,status_reason=?,control_intent=?,control_revision=?,updated_at=? WHERE id=?')
        .run(intent==='pause'?'interrupted':intent==='stop'?'cancelled':'active', intent==='pause'?'paused':intent==='stop'?'stopped':'queued',intent,n,now,id)
      d.prepare('INSERT INTO control_records VALUES(?,?,?,?,?,?)').run(randomUUID(),id,intent,n,reason,now)
      // Carry only exact, still-current paused inputs into this explicitly resumed revision.
      if(intent==='run')d.prepare("UPDATE task_followups SET state='superseded',updated_at=? WHERE task_id=? AND state='queued' AND (expected_control_revision<>? OR expected_revision<>?)").run(now,id,expected,t.revision!)
      if(intent==='stop'){
        d.prepare("UPDATE task_followups SET state='rejected',updated_at=? WHERE task_id=? AND state='queued'").run(now,id)
        for(const group of TaskControl.stoppedLocalWaitsIn(d,id)){
          d.prepare('UPDATE run_wait_groups SET closed_at=? WHERE group_id=? AND closed_at IS NULL AND successor_run_id IS NULL').run(now,group)
          d.prepare(`UPDATE run_questions SET state='superseded' WHERE task_id=? AND state='pending'
            AND wait_id IN (SELECT wait_id FROM run_wait_members WHERE group_id=? AND kind='user_input')`).run(id,group)
        }
      }
      if(intent==='run')resumeManagedTaskIn(d,id,now)
      return task(d,id)
  }
  static reviseIn(d:Sql,id:string,q:{expectedRevision:number;expectedControlRevision:number;requirements:string;materialIds?:readonly string[]},now=Date.now()){
    const t=task(d,id)
    if(t.revision!==q.expectedRevision||t.control_revision!==q.expectedControlRevision)throw Error('stale_task_revision')
    if(t.status==='completed'||t.status==='cancelled')throw Error('terminal_task')
    if(t.task_kind!=='general'&&t.task_kind!=='discovery')throw Error('assistant_revise_requires_domain_handler')
    if(!q.requirements.trim()||Buffer.byteLength(q.requirements)>48*1024)throw Error('invalid_task_requirements')
    if(d.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine)throw Error('recovery_quarantine')
    const prior=d.prepare('SELECT * FROM task_revisions WHERE task_id=? AND revision=?').get(id,t.current_contract_revision!)
    if(!prior)throw Error('runtime_contract_missing')
    const previous=JSON.parse(String(prior.contract_json)) as {materials?:string[]}
    const body=JSON.stringify({...previous,requirements:q.requirements,materials:[...new Set([...(previous.materials??[]),...(q.materialIds??[])])]})
    const revision=Number(t.current_contract_revision)+1,control=Number(t.control_revision)+1
    d.prepare('INSERT INTO task_revisions VALUES(?,?,?,?,?,?)').run(id,revision,Number(prior.canonical_version)+1,createHash('sha256').update(body).digest('hex'),body,now)
    d.prepare('UPDATE tasks SET requirements=?,revision=revision+1,current_contract_revision=?,control_revision=?,status=?,status_reason=?,updated_at=? WHERE id=?')
     .run(q.requirements,revision,control,t.control_intent==='run'?'active':'interrupted',t.control_intent==='run'?'requirements_changed':'paused',now,id)
    d.prepare('INSERT INTO control_records VALUES(?,?,?,?,?,?)').run(randomUUID(),id,t.control_intent!,control,'requirements_changed',now)
    d.prepare("UPDATE run_wait_groups SET closed_at=? WHERE closed_at IS NULL AND origin_run_id IN (SELECT run_id FROM task_runs WHERE task_id=? AND contract_revision<>?)").run(now,id,revision)
    d.prepare("UPDATE run_questions SET state='superseded' WHERE task_id=? AND state='pending' AND contract_revision<>?").run(id,revision)
    return task(d,id)
  }
  followup(input:Followup){
    const {taskId,requestKey,expectedRevision,expectedControlRevision,content}=input, materials=JSON.stringify(input.materialIds??[])
    if(!requestKey||!content.trim())throw new Error('invalid follow-up')
    return this.db.writeTx(d=>{
      const prior=d.prepare('SELECT * FROM task_followups WHERE request_key=?').get(requestKey)
      if(prior){
        if(prior.task_id!==taskId||prior.content!==content||prior.material_ids_json!==materials||prior.expected_revision!==expectedRevision||prior.expected_control_revision!==expectedControlRevision)throw new Error('request_key_conflict')
        return prior
      }
      const t=task(d,taskId)
      if(t.revision!==expectedRevision||t.control_revision!==expectedControlRevision)throw new Error('stale_task_revision')
      if(t.status==='cancelled'||t.status==='completed')throw new Error('terminal_task')
      const id=randomUUID(),now=Date.now()
      d.prepare("INSERT INTO task_followups VALUES(?,?,?,?,?,?,?,'queued',?,?)").run(id,taskId,requestKey,expectedRevision,expectedControlRevision,content,materials,now,now)
      return d.prepare('SELECT * FROM task_followups WHERE id=?').get(id)!
    })
  }
  /** Bind the exact next Turn before its caller wakes the host. No 'latest task' lookup. */
  bindTurn(id:string,turn:number,expected:number){
    this.db.writeTx(d=>{
      const t=task(d,id)
      if(!Number.isSafeInteger(turn)||turn<1||t.control_revision!==expected||t.control_intent!=='run'||t.status!=='active')throw new Error('turn_not_admissible')
      d.prepare("INSERT INTO task_turns VALUES(?,?,?,?,'bound',NULL)").run(t.session_id!,turn,id,expected)
    })
  }
  isBound(session:string,turn:number){return this.db.readTx(d=>Boolean(binding(d,session,turn)))}
  hasSession(session:string){return this.db.readTx(d=>Boolean(d.prepare('SELECT 1 FROM task_turns WHERE session_id=? LIMIT 1').get(session)))}
  check(session:string,turn:number){return this.db.readTx(d=>{const b=binding(d,session,turn);return !b||allowed(d,b)})}
  admit(session:string,turn:number,cancel:()=>void):UserMessage[]|false {
    const res=this.db.writeTx(d=>{
      const b=binding(d,session,turn);if(!b||!allowed(d,b))return false
      const id=String(b.task_id),t=task(d,id)
      d.prepare("UPDATE task_turns SET state='running' WHERE session_id=? AND turn=?").run(session,turn)
      d.prepare("UPDATE tasks SET status_reason='running',updated_at=? WHERE id=? AND status_reason='queued'").run(Date.now(),id)
      const messages=d.prepare(`SELECT f.* FROM task_followups f WHERE f.task_id=? AND f.state='queued'
        AND f.expected_revision=? AND (f.expected_control_revision=? OR (f.expected_control_revision=?-1 AND EXISTS
        (SELECT 1 FROM control_records WHERE task_id=f.task_id AND intent='run' AND control_revision=?)))
        ORDER BY f.created_at,f.rowid`).all(id,t.revision!,b.control_revision!,b.control_revision!,b.control_revision!)
        .map(f=>{
          const message=createUserMessage({content:[{type:'text',text:String(f.content)}],source:{kind:'user'}})
          // Only a durable user/message with this stable id counts as injected.
          d.prepare(`INSERT INTO task_followup_messages VALUES(?,?,?,?) ON CONFLICT(followup_id)
            DO UPDATE SET session_id=excluded.session_id,turn=excluded.turn,message_id=excluded.message_id`).run(f.id!,session,turn,message.id)
          return message
        })
      return {id,messages}
    })
    if(!res)return false
    this.#live.set(session,{taskId:res.id,turn,cancel});return res.messages
  }
  observe(session:string,event:SessionEvent){
    if(!['assistant/message','assistant/attempt','tool/result','turn/end','user/message'].includes(event.type))return
    if(event.type==='user/message'){
      this.db.writeTx(d=>d.prepare(`UPDATE task_followups SET state='injected',updated_at=? WHERE state='queued' AND id IN
        (SELECT followup_id FROM task_followup_messages WHERE session_id=? AND message_id=?)`).run(event.time,session,event.data.id));return
    }
    if(event.type!=='assistant/message'&&event.type!=='assistant/attempt'&&event.type!=='tool/result'&&event.type!=='turn/end')return
    const turn=event.data.turn
    if(!this.isBound(session,turn))return
    this.db.writeTx(d=>{
      d.prepare('INSERT INTO task_turn_facts VALUES(?,?,?,?,?) ON CONFLICT(session_id,seq) DO NOTHING')
        .run(session,turn,event.seq,event.type,event.type==='assistant/message'&&event.data.usage?JSON.stringify(event.data.usage):null)
      if(event.type==='turn/end'){
        const b=binding(d,session,turn)!
        if(b.state!=='ended') {
          const kind=event.data.reason.kind
          d.prepare("UPDATE task_turns SET state=?,outcome=? WHERE session_id=? AND turn=?").run(kind==='interrupted'?'interrupted':'ended',kind,session,turn)
          const reason=kind==='interrupted'?'process_interrupted':kind==='error'?'run_failed':kind==='aborted'?'stream_stopped':kind==='max-tokens'?'budget_exhausted':undefined
          if(reason)d.prepare("UPDATE tasks SET status='interrupted',status_reason=?,updated_at=? WHERE id=? AND status='active' AND control_intent='run' AND control_revision=?"+this.sessionFailureScope).run(reason,Date.now(),b.task_id!,b.control_revision!)
        }
      }
    })
    if(event.type==='turn/end' && this.#live.get(session)?.turn===turn)this.#live.delete(session)
  }
  recoverAfterRestart(){
    this.db.writeTx(d=>{
      d.prepare(`UPDATE tasks SET status='interrupted',status_reason='process_interrupted',updated_at=?
        WHERE status='active' AND control_intent='run'${this.sessionFailureScope} AND EXISTS (SELECT 1 FROM task_turns b WHERE b.task_id=tasks.id AND b.control_revision=tasks.control_revision AND b.state IN ('running','bound'))`).run(Date.now())
      d.exec("UPDATE task_turns SET state='interrupted', outcome='process_interrupted' WHERE state IN ('bound','running')")
    })
  }
}
