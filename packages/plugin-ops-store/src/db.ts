import { DatabaseSync, constants as c, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { types } from 'node:util'
import { migrate, readSchemaVersion } from './migrations.ts'
import { defaultCpuConcurrency } from './task-runs.ts'
export { initSql } from './migrations.ts'

export type Row = Record<string,SQLOutputValue>
export interface Query {
  get(...args:SQLInputValue[]):Row|undefined
  all(...args:SQLInputValue[]):Row[]
  run(...args:SQLInputValue[]):{ changes:number|bigint; lastInsertRowid:number|bigint }
}
export interface Sql { prepare(sql:string):Query; exec(sql:string):void }
type Sync<T> = T extends PromiseLike<unknown> ? never : T
const forbidden=new Set([c.SQLITE_ATTACH,c.SQLITE_DETACH,c.SQLITE_TRANSACTION,c.SQLITE_SAVEPOINT,c.SQLITE_PRAGMA])
const ro=new Set([c.SQLITE_SELECT,c.SQLITE_READ,c.SQLITE_FUNCTION,c.SQLITE_RECURSIVE])
/** Revoke even prepared statement handles when the callback returns. */
function transact<T>(db:DatabaseSync,write:boolean,fn:(db:Sql)=>Sync<T>,migration=false):T {
  if(types.isAsyncFunction(fn)) throw new TypeError('transaction callback must be synchronous')
  if(db.isTransaction) throw new Error('nested transaction')
  db.exec(write?'BEGIN IMMEDIATE':'BEGIN') // No lock acquired? Preserve SQLITE_BUSY, never run callback/ROLLBACK.
  let open=true
  function guard(){if(!open)throw new Error('expired transaction')}
  const sql:Sql={
    exec(text){guard();db.exec(text)},
    prepare(text){guard();const s=db.prepare(text);return {
      get(...v){guard();return s.get(...v)},all(...v){guard();return s.all(...v)},run(...v){guard();return s.run(...v)}
    }}
  }
  try {
    db.setAuthorizer((action,arg1,arg2)=>{
      // SQLite ALTER ADD COLUMN CHECK performs its own read-only targeted integrity check.
      // Only the internal, static migration can admit this special authorizer callback.
      const catalogCheck=migration&&action===c.SQLITE_PRAGMA&&(
        arg1==='foreign_key_check'&&arg2==null||arg1==='defer_foreign_keys'&&arg2==='ON'||arg1==='quick_check'&&
        (arg2==='mcp_connection_tools'||arg2==='mcp_connection_calls'||arg2==='mcp_connections'||arg2==='tasks'||arg2==='discovery_scan_leases'||arg2==='runtime_state'||arg2==='runtime_limits'||arg2==='run_inputs'||arg2==='rsi_transport_proofs'||arg2==='config_update_gates'||arg2==='model_routing_policies'||arg2==='model_routing_policy_revisions'))
      return (write?catalogCheck||!forbidden.has(action):ro.has(action))?c.SQLITE_OK:c.SQLITE_DENY
    })
    const value=fn(sql)
    if(value!=null && typeof (value as {then?:unknown}).then==='function') throw new TypeError('transaction callback must be synchronous')
    open=false; db.setAuthorizer(null); db.exec('COMMIT');return value
  }catch(error){
    open=false;db.setAuthorizer(null)
    if(db.isTransaction){try{db.exec('ROLLBACK')}catch(undo){throw new AggregateError([error,undo],'transaction and rollback failed',{cause:error})}}
    throw error
  }
}
export class OpsDatabase {
  #file:string
  #db:DatabaseSync
  #writeObservers=new Set<() => undefined>()
  #notifyingWriteObservers=false
  #peerTimer?:ReturnType<typeof setInterval>
  #changeCount:ReturnType<DatabaseSync['prepare']>|undefined
  constructor(file:string,fresh:boolean,migrateExisting=false){
    this.#file=file
    this.#db=new DatabaseSync(file)
    try{
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536; PRAGMA wal_autocheckpoint=4000')
      if(fresh||migrateExisting){
        const version=fresh?0:readSchemaVersion(this.#db)
        // Historical migrations rely on FK actions. Only 044 may suppress them.
        if(!fresh&&version<44){
          if(version<43)transact(this.#db,true,d=>migrate(d,false,43),true)
          this.#db.exec('PRAGMA foreign_keys=OFF')
          try{
            transact(this.#db,true,d=>{
              if(readSchemaVersion(d)!==43)throw Error('unexpected rebuild version')
              migrate(d,false,44)
              if(this.#db.prepare('PRAGMA foreign_key_check').get())throw new Error('migration foreign key violation')
            },true)
          }finally{this.#db.exec('PRAGMA foreign_keys=ON')}
        }
        transact(this.#db,true,d=>{
          migrate(d,fresh)
          const cpu=defaultCpuConcurrency()
          d.prepare('UPDATE runtime_limits SET model_slots=?, max_resident=? WHERE singleton=1 AND revision=1 AND model_slots=2 AND max_resident=3').run(cpu,cpu)
        },true)
      }
    }catch(e){this.#db.close();throw e}
  }
  writeTx<T>(fn:(db:Sql)=>Sync<T>):T{
    if(this.#notifyingWriteObservers)throw Error('write observer must not start a transaction')
    if(!this.#writeObservers.size)return transact(this.#db,true,fn)
    if(!this.#changeCount){
      this.#changeCount=this.#db.prepare('SELECT total_changes() AS n')
      this.#changeCount.setReadBigInts(true)
    }
    const before=this.#changeCount.get()!.n
    const result=transact(this.#db,true,fn)
    // Only a successful COMMIT reaches this point. total_changes() counts writes
    // including trigger-induced DB changes; reads and missed update targets don't notify.
    if(this.#changeCount.get()!.n!==before)this.#notify()
    return result
  }
  #notify(){
    this.#notifyingWriteObservers=true
    try{for(const observer of [...this.#writeObservers]){
      if(!this.#writeObservers.has(observer))continue
      try{observer()}catch{/* A projection failure must not invalidate a committed write. */}
    }}finally{this.#notifyingWriteObservers=false}
  }
  /** data_version changes for commits from other connections, not this one's own writes. */
  watchPeerCommits(){
    if(this.#peerTimer)return
    let v=this.dataVersion()
    this.#peerTimer=setInterval(()=>{
      const next=this.dataVersion()
      if(next!==v){v=next;this.#notify()}
    },1000)
    this.#peerTimer.unref()
  }
  /** Synchronous local post-commit notification; callers must only read or queue work. */
  onWriteCommit(observer:()=>undefined){
    if(typeof observer!=='function'||types.isAsyncFunction(observer))throw TypeError('write observer must be synchronous')
    this.#writeObservers.add(observer)
    return ()=>{this.#writeObservers.delete(observer)}
  }
  readTx<T>(fn:(db:Sql)=>Sync<T>):T{return transact(this.#db,false,fn)}
  schemaVersion(){return this.readTx(readSchemaVersion)}
  getRuntimeState(){return this.readTx(db=>db.prepare('SELECT * FROM runtime_state WHERE singleton=1').get()!)}
  /** SQLite requires VACUUM INTO outside transactions; caller holds the instance owner lock. */
  vacuumInto(newFile:string){this.#db.prepare('VACUUM INTO ?').run(newFile)}
  /** Atomically reopen the underlying SQLite handle after an online restore or reset. */
  reopen(file?:string,migrateExisting=false){
    const target=file??this.#file
    if(this.#db.isTransaction)throw new Error('cannot reopen during active transaction')
    try{this.#db.close()}catch{/* ignore close error */}
    this.#file=target
    this.#changeCount=undefined
    this.#db=new DatabaseSync(target)
    this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536; PRAGMA wal_autocheckpoint=4000')
    if(migrateExisting)transact(this.#db,true,d=>migrate(d,false),true)
    this.#notify()
  }
  /** Temporarily close the SQLite handle to replace/rebuild the DB file, then always reopen it. */
  withClosedHandle<T>(fn:()=>T,migrateExisting=false):T{
    if(this.#db.isTransaction)throw new Error('cannot close during active transaction')
    try{this.#db.close()}catch{/* ignore close error */}
    try{
      return fn()
    }finally{
      this.#changeCount=undefined
      this.#db=new DatabaseSync(this.#file)
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-65536; PRAGMA wal_autocheckpoint=4000')
      if(migrateExisting)transact(this.#db,true,d=>migrate(d,false),true)
      this.#notify()
    }
  }
  get filePath(){return this.#file}
  dataVersion(){return this.#db.prepare('PRAGMA data_version').get()!.data_version}
  close(){clearInterval(this.#peerTimer);this.#writeObservers.clear();this.#db.close()}
}
