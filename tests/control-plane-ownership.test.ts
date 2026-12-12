import {afterEach,expect,it} from 'vitest'
import {mkdtempSync,rmSync,writeFileSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {openRuntimeStore,openStore,acquireStoreOwner} from '../packages/plugin-ops-store/src/index.ts'

const cleanup:(()=>void|Promise<void>)[]=[]
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f()})
function home(){
 const dir=mkdtempSync(join(tmpdir(),'cluskit-control-test-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
 writeFileSync(join(dir,'cluskit-control-plane.json'),'{"version":1}',{mode:0o600});return dir
}
const openCode=`import {openRuntimeStore} from "./packages/plugin-ops-store/dist/index.js";
const handle=openRuntimeStore(process.argv[1],process.argv[2],()=>{});`
it.each(['daemon','ui'] as const)('kernel %s role locks survive GC and suspension, release on death, and exclude offline mutation while either participant is live',async heldRole=>{
 const dir=home(),peerRole=heldRole==='daemon'?'ui':'daemon',peer=openRuntimeStore(dir,peerRole,()=>{})
 let closed=false;cleanup.push(()=>{if(!closed)peer.close()})
 // An empty timer keeps the process alive but not the store handle. Its
 // native SQLite connections may then be finalized before SIGSTOP. Retain
 // the actual handle just as production's shutdown scope does, and collect
 // garbage before claiming that a live role is held.
 const holderCode=`import {statSync} from 'node:fs';`+openCode+`
const keepAlive=setInterval(()=>handle.db.getRuntimeState(),10000);
process.on('SIGTERM',()=>{clearInterval(keepAlive);handle.close();process.exit(0)});
setImmediate(()=>{global.gc();const st=statSync(process.argv[1]+"/.cluskit-control-locks/"+process.argv[2]+".sqlite");console.log(JSON.stringify({state:"held",role:process.argv[2],pid:process.pid,dev:st.dev,ino:st.ino}))});`
 const child=spawn(process.execPath,['--expose-gc','--input-type=module','-e',holderCode,dir,heldRole],{stdio:['ignore','pipe','pipe']})
 const ended=once(child,'exit');cleanup.push(async()=>{if(child.exitCode===null&&!child.signalCode){child.kill('SIGKILL');await ended}})
 const first=await Promise.race([once(child.stdout,'data').then(a=>String(a[0]).trim()),ended.then(x=>String(x))])
 const ready=JSON.parse(first)
 expect(ready).toMatchObject({state:'held',role:heldRole,pid:child.pid})
 const lockPath=join(dir,'.cluskit-control-locks',heldRole+'.sqlite'),inode=statSync(lockPath)
 expect({dev:ready.dev,ino:ready.ino}).toEqual({dev:inode.dev,ino:inode.ino})
 expect(child.kill('SIGSTOP')).toBe(true)
 await expect.poll(()=>spawnSync('ps',['-o','stat=','-p',String(child.pid)],{encoding:'utf8'}).stdout.trim(),{timeout:2000,interval:20}).toMatch(/^T/u)
 for(const role of ['ui','daemon']){
  const duplicate=spawnSync(process.execPath,['--input-type=module','-e',openCode,dir,role],{encoding:'utf8'})
  expect(duplicate.status,JSON.stringify({role,heldRole,parentPid:process.pid,childPid:child.pid,stdout:duplicate.stdout,stderr:duplicate.stderr})).toBe(1);expect(duplicate.stderr).toMatch(/locked/)
 }
 expect({dev:statSync(lockPath).dev,ino:statSync(lockPath).ino}).toEqual({dev:inode.dev,ino:inode.ino})
 expect(()=>acquireStoreOwner(dir)).toThrow(/locked/);peer.close();closed=true
 expect(()=>openStore(dir,()=>{})).toThrow(/locked/)
 child.kill('SIGKILL');await ended
 const replacement=openRuntimeStore(dir,heldRole,()=>{});replacement.close()
 expect({dev:statSync(lockPath).dev,ino:statSync(lockPath).ino}).toEqual({dev:inode.dev,ino:inode.ino})
 const exclusive=acquireStoreOwner(dir);try{expect(()=>openRuntimeStore(dir,'ui',()=>{})).toThrow(/locked/)}finally{exclusive.close()}
},30000)
it('uses the same provider snapshot, not a second scheduler when one process is already active',()=>{
 const dir=home(),ui=openRuntimeStore(dir,'ui',()=>{});try{
  writeFileSync(join(dir,'cluskit-control-plane.json'),'{"version":1,"benchmark":{"limits":{}}}')
  expect(()=>openRuntimeStore(dir,'daemon',()=>{})).toThrow('control_plane_provider_config_mismatch')
 }finally{ui.close()}
})
it('notifies a reopened UI of a commit from an independent process without releasing ownership',async()=>{
 const dir=home(),ui=openRuntimeStore(dir,'ui',()=>{})
 try{
  let value='';const off=ui.db.onWriteCommit(()=>{value=String(ui.db.getRuntimeState().quarantine_reason);return undefined})
  try{
   const writer=spawnSync(process.execPath,['--input-type=module','-e',openCode+
    `handle.db.writeTx(d=>d.prepare("UPDATE runtime_state SET quarantine_reason=? WHERE singleton=1").run("peer commit"));handle.close()`,dir,'daemon'],{encoding:'utf8'})
   expect(writer.status,writer.stderr).toBe(0)
   await expect.poll(()=>value,{timeout:4000}).toBe('peer commit')
  }finally{off()}
 }finally{ui.close()}
})
it('reopening the UI interrupts its old turns, not an independently admitted benchmark; daemon restart never recovers a UI turn',async()=>{
 const {TaskControl}=await import('../packages/plugin-ops-store/src/control.ts')
 const dir=home(),first=openRuntimeStore(dir,'ui',()=>{})
 const recover=(db:typeof first.db,role:string)=>new TaskControl(db,role==='ui').recoverAfterRestart()
 try{
  first.db.writeTx(d=>{
   d.exec(`INSERT INTO tasks(id,session_id,task_kind,title,status,status_reason,created_at,updated_at) VALUES
    ('b','s','benchmark','Run','active','queued',1,1),('g','u','general','Chat','active','queued',1,1);
    INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at) VALUES('n','node','n','physical:n','debugging',1,1);
    INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at) VALUES('run','b','n','approved',1,1,1);
    INSERT INTO task_turns VALUES('s',1,'b',1,'running',NULL),('u',1,'g',1,'running',NULL);`)
  })
  const companion=openRuntimeStore(dir,'daemon',()=>{});companion.close()
  expect(first.db.readTx(d=>d.prepare("SELECT count(*) AS n FROM task_turns WHERE state='running'").get()?.n)).toBe(2)
 }finally{first.close()}
 const ui=openRuntimeStore(dir,'ui',recover)
 try{
  expect(ui.db.readTx(d=>d.prepare("SELECT status FROM tasks WHERE id='b'").get()?.status)).toBe('active')
  expect(ui.db.readTx(d=>d.prepare("SELECT status FROM tasks WHERE id='g'").get()?.status)).toBe('interrupted')
  expect(ui.db.readTx(d=>d.prepare("SELECT count(*) AS n FROM task_turns WHERE state='interrupted'").get()?.n)).toBe(2)
 }finally{ui.close()}
})
it('manual UI reconciliation records an original operation lookup; a new generation cannot inherit its approval',async()=>{
 const {queueOwnerLookup,runOwnerLookups}=await import('../packages/plugin-cluskit-ops/src/owner-lookup.ts')
 const dir=home(),ui=openRuntimeStore(dir,'ui',()=>{}),daemon=openRuntimeStore(dir,'daemon',()=>{})
 try{
  const calls:[string,number|undefined][]=[]
  const observe=async(op:string,gen?:number)=>{calls.push([op,gen])}
  queueOwnerLookup(ui.db,'original-operation',1,false,100)
  expect(calls).toEqual([])
  await runOwnerLookups(daemon.db,observe,101)
  expect(calls).toEqual([['original-operation',undefined]])
  ui.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=2 WHERE singleton=1'))
  queueOwnerLookup(ui.db,'old-generation',2,true,102)
  ui.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=3,recovery_quarantine=1 WHERE singleton=1'))
  await runOwnerLookups(daemon.db,observe,103)
  expect(calls).toHaveLength(1)
  expect(()=>queueOwnerLookup(ui.db,'old-generation',3,true)).toThrow('stale_recovery_generation')
  expect(daemon.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM ops_outbox WHERE settled_at IS NULL').get()?.n)).toBe(0)
 }finally{daemon.close();ui.close()}
})
