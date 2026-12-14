import {releaseReviewed} from './fixtures/recovery-owner.ts'
import {expect,it} from 'vitest'
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {AssistantSchedules,openRuntimeStore,openStore,backup,restore,acquireRuntimeOwner} from '../packages/plugin-ops-store/src/index.ts'

const stamp={sessionId:'assistant',scheduleId:'review',requestKey:'publish',expectedRevision:0,expectedGeneration:1,expectedBindingRevision:1}
const intervalMs=60000
const plan={...stamp,intervalMs,misfire:'catch_up_once' as const,enabled:true}
const temp=()=>realpathSync(mkdtempSync(join(tmpdir(),'schedule-host-')))

it('always runs embedded even when a legacy control-plane marker file exists and never replays a slot',async()=>{
 const home=temp(),t=Date.now()
 try{
  writeFileSync(join(home,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600})
  const first=openRuntimeStore(home,'ui',()=>{})
  const owner1=acquireRuntimeOwner(home,'daemon')
  try{
   expect(first.controlPlane.role).toBe('embedded')
   expect(first.controlPlane.cognition).toBeUndefined()
   first.db.writeTx(d=>d.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant')"))
   const schedules=new AssistantSchedules(first.db,owner1,()=>t)
   schedules.publish({...plan,firstUtc:t})
   expect(schedules.tick().observed).toBe(1)
   expect(schedules.tick().observed).toBe(0)
  }finally{owner1.close();first.close()}
  const second=openRuntimeStore(home,'ui',()=>{})
  const owner2=acquireRuntimeOwner(home,'daemon')
  try{
   expect(second.controlPlane.role).toBe('embedded')
   const schedules=new AssistantSchedules(second.db,owner2,()=>t+1000)
   expect(schedules.tick().observed).toBe(0)
   for(const [table,n] of Object.entries({source_events:1,assistant_schedule_occurrences:1,source_deliveries:0,tasks:0,run_model_charges:0,ops_operations:0})){
    expect(second.db.readTx(d=>d.prepare('SELECT count(*) n FROM '+table).get()?.n),table).toBe(n)
   }
  }finally{owner2.close();second.close()}
 }finally{rmSync(home,{recursive:true,force:true})}
})

it('protects disabled history and skipped slots; an exact offline restore cannot resume the old clock',()=>{
 const root=temp(),home=join(root,'home'),before=join(root,'before'),archive=join(root,'archive'),t=10000
 try{
  const f=openStore(home,()=>{})
  try{f.db.writeTx(d=>d.exec("INSERT INTO mcp_session_authority VALUES(1,'assistant')"))}finally{f.close()}
  backup(home,before)
  const edit=(now:number,fn:(s:AssistantSchedules,d:typeof f.db)=>void)=>{
   const h=openStore(home,()=>{}),owner=acquireRuntimeOwner(home,'daemon')
   try{fn(new AssistantSchedules(h.db,owner,()=>now),h.db)}finally{owner.close();h.close()}
  }
  edit(t,s=>s.publish({...plan,firstUtc:t,enabled:false}))
  expect(()=>restore(home,before)).toThrow('target has unrepresented live evidence:')
  edit(t,s=>s.publish({...plan,expectedRevision:1,requestKey:'enable',firstUtc:t,misfire:'skip'}))
  backup(home,archive)
  edit(t+intervalMs,s=>expect(s.tick().skipped).toBe(1))
  expect(()=>restore(home,archive)).toThrow(/assistant_schedule_heads|assistant_schedule_occurrences/u)
  const exact=join(root,'exact')
  backup(home,exact)
  expect(restore(home,exact)).toMatchObject({generation:2,quarantined:true})
  edit(t+2*intervalMs,(s,db)=>{
   expect(s.tick().observed).toBe(0)
   releaseReviewed(db,home,2,'Reviewed exact schedule history')
   expect(s.tick()).toEqual({skipped:0,observed:0,context:0})
   expect(db.readTx(d=>d.prepare('SELECT disposition FROM assistant_schedule_occurrences').all())).toEqual([{disposition:'skipped'}])
   s.publish({...plan,firstUtc:t+2*intervalMs,expectedGeneration:2,expectedRevision:2,requestKey:'reapprove'})
   expect(s.tick().observed).toBe(1)
  })
 }finally{rmSync(root,{recursive:true,force:true})}
})
