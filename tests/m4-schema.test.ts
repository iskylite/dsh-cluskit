import { afterEach,describe,expect,it,vi } from 'vitest'
import { chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { controlledMcpSql,initSql } from '../packages/plugin-ops-store/src/migrations.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { backup,readManifest } from '../packages/plugin-ops-store/src/backup.ts'
import { restore } from '../packages/plugin-ops-store/src/restore.ts'
import { root } from '../scripts/prepare-bundle.ts'

const dirs:string[]=[]
function scratch(){
 const dir=mkdtempSync(join(tmpdir(),'cluskit-m4-schema-'))
 dirs.push(dir)
 return dir
}
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true})})
function v1(home:string){
 const dir=join(home,'cluskit'),path=join(dir,'ops.db')
 mkdirSync(dir,{mode:0o700,recursive:true})
 writeFileSync(join(dir,'instance.key'),Buffer.alloc(32),{mode:0o600})
 const old=new DatabaseSync(path)
 try{old.exec(initSql)
  old.exec(`INSERT INTO schema_migrations VALUES(1,1,'Initial Cluskit operations schema');
  INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,handshake_state,expose_to_normal_session,revision,created_at,updated_at)
  VALUES('conn','old','streamable_http','{"url":"https://example.test/mcp"}',X'616263','healthy',1,5,1,1);
  INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,read_only_hint,definition_digest,authorized,authorized_mode,authorized_at_revision,expose_to_normal_session)
  VALUES('conn','read','{}',1,'old-sha',1,'read_only',5,1);
  INSERT INTO mcp_connection_calls(call_id,connection_id,tool_name,session_id,args_redacted_json,status,duration_ms,created_at)
  VALUES('old-call','conn','read','s','{}','ok',200,1);`)
 }finally{old.close();chmodSync(path,0o600)}
 return path
}
const versions=(path:string)=>{const d=new DatabaseSync(path,{readOnly:true});try{return d.prepare('SELECT version FROM schema_migrations ORDER BY version').all()}finally{d.close()}}
describe('M4 controlled gateway storage',()=>{
 it('pins the additive DDL to the implementation manual and upgrades a real v1 fixture once',()=>{
  expect(readFileSync(join(root,'docs/IMPL/01-ops-db完整DDL与状态迁移表.md'),'utf8').split('```sql\n')[2]?.split('\n```')[0]?.trim()).toBe(controlledMcpSql.trim())
  const home=scratch(),file=v1(home)
  expect(versions(file)).toEqual([{version:1}])
  const start=vi.fn(),h=openStore(home,start),{db}=h
  try{
   expect(start).toHaveBeenCalledOnce()
   expect(versions(file)).toEqual([{version:1},{version:2},{version:3},{version:4},{version:5},{version:6},{version:7},{version:8},{version:9},{version:10},{version:11},{version:12}])
   expect(db.readTx(d=>d.prepare('SELECT * FROM mcp_connections').get())).toMatchObject({handshake_state:'pending',expose_to_normal_session:0,revision:5,secrets_ciphertext:Uint8Array.from([97,98,99])})
   expect(db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools').get())).toMatchObject({authorized:0,authorization_epoch:0,authorized_at_revision:null,authorized_digest:null})
   expect(db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_calls').get())).toMatchObject({call_id:'old-call',connection_revision:1,outcome_unknown:0,duration_ms:200})
   expect(db.readTx(d=>d.prepare('SELECT * FROM mcp_tool_exposure_policies').get())).toMatchObject({enabled:0,expose_to_ordinary_sessions:0})
   expect(()=>db.writeTx(d=>d.exec('PRAGMA quick_check(mcp_connection_tools)'))).toThrow('not authorized')
   expect(()=>db.writeTx(d=>d.exec('UPDATE mcp_tool_exposure_policies SET enabled=1'))).toThrow()
   expect(()=>db.writeTx(d=>d.exec("INSERT INTO mcp_session_authority VALUES(2,'spoof')"))).toThrow('CHECK')
   db.writeTx(d=>d.exec(`INSERT INTO mcp_session_authority VALUES(1,'assistant');
    UPDATE mcp_connections SET handshake_state='healthy',expose_to_normal_session=1;
    UPDATE mcp_connection_tools SET authorized=1,authorized_mode='read_only',authorized_at_revision=5,authorized_digest=definition_digest,
                                    authorization_epoch=1,expose_to_normal_session=1`))
   expect(db.readTx(d=>d.prepare('SELECT * FROM mcp_tool_exposure_policies').get())).toMatchObject({enabled:1,expose_to_ordinary_sessions:1})
   db.writeTx(d=>d.exec("UPDATE mcp_connection_tools SET definition_digest='drifted'"))
   expect(db.readTx(d=>d.prepare('SELECT enabled FROM mcp_tool_exposure_policies').get()?.enabled)).toBe(0)
  }finally{h.close()}
  const re=openStore(home,()=>{})
  try{expect(re.db.readTx(d=>d.prepare('SELECT assistant_session_id FROM mcp_session_authority').get()?.assistant_session_id)).toBe('assistant')
   expect(re.db.readTx(d=>d.prepare('SELECT authorization_epoch FROM mcp_connection_tools').get()?.authorization_epoch)).toBe(1)
  }finally{re.close()}
 })
 it.each(["DROP TRIGGER trg_tasks_reason_insert","INSERT INTO schema_migrations VALUES(2,1,'forged')","UPDATE schema_migrations SET version=3"])(
 'refuses invalid v1 catalog or metadata (%s) before touching the source or starting',
 sql=>{
  const home=scratch(),file=v1(home),damaged=new DatabaseSync(file)
  try{damaged.exec(sql)}finally{damaged.close()}
  const before=readFileSync(file),start=vi.fn()
  expect(()=>openStore(home,start)).toThrow(/unexpected SQLite schema|unsupported ops.db migration version/)
  expect(start).not.toHaveBeenCalled()
  expect(readFileSync(file)).toEqual(before)
 })
 it('restores a genuine v1 archive through current staging while never upgrading or revoking the source instance',()=>{
  const outer=scratch(),source=join(outer,'old'),dest=join(outer,'new'),archive=join(outer,'archive'),file=v1(source)
  backup(source,archive)
  expect(versions(file)).toEqual([{version:1}]);expect(versions(join(archive,'cluskit/ops.db'))).toEqual([{version:1}])
  const old=new DatabaseSync(file,{readOnly:true});try{expect(old.prepare('SELECT authorized FROM mcp_connection_tools').get()?.authorized).toBe(1)}finally{old.close()}
  expect(restore(dest,archive)).toMatchObject({quarantined:true,generation:2})
  const h=openStore(dest,()=>{})
  try{
    expect(h.db.schemaVersion()).toBe(12)
    expect(h.db.readTx(d=>d.prepare('SELECT * FROM mcp_connections').get())).toMatchObject({enabled:0,handshake_state:'pending',secrets_ciphertext:null})
    expect(h.db.readTx(d=>d.prepare('SELECT * FROM mcp_connection_tools').get())).toMatchObject({authorized:0,authorized_digest:null,authorization_epoch:1})
  }finally{h.close()}
 })
 it('exports names, SSH endpoint baseline and archives but leaves authorization proof and credentials behind',()=>{
  const outer=scratch(),home=join(outer,'home'),arc=join(outer,'arc')
  mkdirSync(home);const h=openStore(home,()=>{})
  try{
   h.db.writeTx(d=>{
    const c=d.prepare("INSERT INTO mcp_connections(id,name,transport,config_json,secrets_ciphertext,enabled,created_at,updated_at) VALUES(?,?,?,?,X'7072697661746564617461',1,1,1)")
    c.run('ssh','ssh','ssh_stdio',JSON.stringify({transport:'ssh_stdio',command:'/remote',args:[],target:{host:'2001:db8::1',port:22,auth:'private_key',fingerprint:'SHA256:verified'},jump:{host:'bastion.example.test',port:78,auth:'agent',knownHosts:'/tmp/known_hosts'}}))
    c.run('http','http','http_sse',JSON.stringify({transport:'http_sse',url:'https://example.test/api',bearerRef:'env:ACME_TOKEN'}))
    c.run('store','store','streamable_http',JSON.stringify({transport:'streamable_http',url:'https://example.test/mcp',bearerRef:'stored'}))
    c.run('stdio','stdio','stdio',JSON.stringify({transport:'stdio',command:'/local/tool',args:[],env:['B_TOKEN','A_TOKEN']}))
    d.exec(`INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,definition_digest,authorized,authorized_mode,authorized_digest,authorization_epoch)
       VALUES('ssh','peek','{}','proof',1,'read_only','proof',4)`)
   })
  }finally{h.close()}
  mkdirSync(join(home,'workspace','mcp'),{recursive:true});writeFileSync(join(home,'workspace','mcp','evidence.json'),'{"receipt":"retained"}')
  const before=process.env.ACME_TOKEN
  process.env.ACME_TOKEN='env-value-must-not-be-in-package'
  try{backup(home,arc)}finally{if(before===undefined)delete process.env.ACME_TOKEN;else process.env.ACME_TOKEN=before}
  expect(readManifest(arc).manifest.dependencies).toEqual([
   {connection:'http',transport:'http_sse',endpoint:'https://example.test/api',variables:['ACME_TOKEN']},
   {connection:'ssh',transport:'ssh_stdio',endpoint:'bastion.example.test:78 → [2001:db8::1]:22',variables:[]},
   {connection:'stdio',transport:'stdio',endpoint:'/local/tool',variables:['A_TOKEN','B_TOKEN']},
   {connection:'store',transport:'streamable_http',endpoint:'https://example.test/mcp',variables:[]}
  ])
  expect(readFileSync(join(arc,'workspace','mcp','evidence.json'),'utf8')).toBe('{"receipt":"retained"}')
  const snap=join(arc,'cluskit','ops.db')
  expect(readFileSync(snap).includes('privatedata')).toBe(false)
  expect(readFileSync(snap).includes('env-value-must-not-be-in-package')).toBe(false)
  const s=new DatabaseSync(snap,{readOnly:true})
  try{
   expect(s.prepare('SELECT authorized,authorized_digest,authorization_epoch FROM mcp_connection_tools').get()).toEqual({authorized:0,authorized_digest:null,authorization_epoch:5})
   expect(s.prepare('SELECT enabled FROM mcp_tool_exposure_policies').get()?.enabled).toBe(0)
  }finally{s.close()}
 })
 it.each([{bearerRef:'inline-secret'},{env:{TOKEN:'inline-secret'}},{targetPrivateKey:'inline-secret'},{ssh:{targetPassword:'inline-secret'}}])(
 'refuses an accidentally stored plaintext credential instead of sealing it (%j)',
 unsafe=>{
  const h=scratch(),file=v1(join(h,'source')),raw=new DatabaseSync(file)
  try{raw.prepare('UPDATE mcp_connections SET config_json=?').run(JSON.stringify(unsafe))}finally{raw.close()}
  expect(()=>backup(join(h,'source'),join(h,'out'))).toThrow('unsafe inline MCP credential configuration')
 })
})
