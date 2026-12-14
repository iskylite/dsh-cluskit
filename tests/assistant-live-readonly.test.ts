import {readFileSync,readdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {afterEach,expect,it} from 'vitest'

const {verifyReadonly205}=await import(pathToFileURL(resolve('scripts/assistant-action-live.mjs')).href)
const directory=resolve('packages/plugin-ops-store/migrations')
const sql=readdirSync(directory).filter(name=>/^\d{3}_.*\.sql$/u.test(name)).sort().map(name=>readFileSync(resolve(directory,name),'utf8'))
let current:DatabaseSync|undefined
afterEach(()=>{current?.close();current=undefined})

// Rebuild actual historical DDL, not a database that only claims a version.
function fixture(version=36){
 const db=current=new DatabaseSync(':memory:')
 for(const [i,migration] of sql.slice(0,version).entries()){
  db.exec(migration)
  db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(i+1,Date.now(),'fixture')
 }
 return {db,check:(fields:Record<string,unknown>={})=>{
  db.exec('PRAGMA query_only=ON')
  return verifyReadonly205({inspect:(fn:(connection:DatabaseSync)=>number)=>fn(db)},{requests:[],...fields})
 }}
}

it.each([21,22,36])('admits metadata only on audited schema %i without writing',async version=>{
 const {check}=fixture(version)
 await expect(check()).resolves.toBe(version)
 await expect(check({schemaVersion:version})).resolves.toBe(version)
})
it.each([20,23,35,37,38])('refuses unaudited schema %i despite valid DDL',async version=>{
 await expect(fixture(version).check()).rejects.toThrow('Unsupported metadata-only Action schema')
})
it.each([
 ["INSERT INTO schema_migrations VALUES("+ (sql.length+1) +",0,'future')",'unsupported ops.db migration version'],
 ['DELETE FROM schema_migrations WHERE version=21','unsupported ops.db migration version'],
 ['CREATE TABLE extra(x)','unexpected SQLite schema'],
 ['UPDATE runtime_state SET recovery_quarantine=1','recovery quarantine'],
 ["INSERT INTO physical_holds VALUES('hold','key','object','benchmark','ref',1,1,2)",'physical_holds'],
] as const)('rejects unsafe metadata state: %s',async (mutation,error)=>{
 const {db,check}=fixture()
 db.exec(mutation)
 await expect(check()).rejects.toThrow(error)
})
it('refuses a schema change, model request, or rejected forward even after review',async()=>{
 const {check}=fixture()
 await expect(check({schemaVersion:22})).rejects.toThrow('schema changed')
 for(const fields of [{requests:[{}]},{forwarderRejections:[{}]},{fatal:'unexpected forward'}]){
  await expect(check(fields)).rejects.toThrow('attempted model usage')
 }
})
