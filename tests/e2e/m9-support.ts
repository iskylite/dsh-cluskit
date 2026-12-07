import {expect,type BrowserContext,type Page} from '@playwright/test'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,chmod,rm,writeFile,mkdir} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {root} from '../../scripts/prepare-bundle.ts'
import {installProfile} from '../../scripts/install-profile.ts'
import {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {Gateway} from '../../packages/plugin-ops-mcp/src/gateway.ts'
import {TaskControl} from '../../packages/plugin-ops-store/src/control.ts'

const redact=(s:string)=>s.replace(/([?&]token=)[^\s)]+/gu,'$1<redacted>')
const loopback='127.0.0.1'
async function freePort(){
 const server=createServer()
 server.listen({port:0,host:loopback})
 try{
  await once(server,'listening')
  const a=server.address();if(!a||typeof a==='string')throw Error('isolated DSH port unavailable')
  return a.port
 }finally{if(server.listening)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))}
}
export async function privateProfile(){
 const dir=await mkdtemp(join(tmpdir(),'cluskit-m9-chrome-')),home=join(dir,'home')
 try{installProfile(home,'clusclaw-web')}catch(e){await rm(dir,{recursive:true,force:true});throw e}
 return {dir,home,close:()=>rm(dir,{recursive:true,force:true})}
}
export async function startHost(profile:Pick<Awaited<ReturnType<typeof privateProfile>>,'home'|'dir'>, fixtureEnvironment:Readonly<Record<string,string>>={}){
 const {dir,home}=profile,port=await freePort()
 const publicEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/KEY|SECRET|TOKEN|PASSWORD|PROXY/i.test(k)))
 const child=spawn(join(root,'node_modules/.bin/dsh'),['--profile','clusclaw-web','--host',loopback,'--port',String(port),'--no-open'],{
  cwd:dir,env:{...publicEnv,...fixtureEnvironment,HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1',SSH_CONNECTION:'',SSH_TTY:''},stdio:['ignore','pipe','pipe'],
 })
 const closed=once(child,'close')
 let output=''
 for(const out of [child.stdout,child.stderr])out.on('data',b=>{output=(output+String(b)).slice(-64*1024)})
 async function close(){
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')
  const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},5000)
  timer.unref()
  try{await closed}finally{clearTimeout(timer)}
 }
 try{
  let signIn:URL|undefined
  for(let i=0;i<300;i++){
   const s=output.match(/dsh web: (http:\/\/[^\s\x1b]+)/u)?.[1]
   if(s){signIn=new URL(s);break}
   if(child.exitCode!==null||child.signalCode!==null)break
   await delay(100)
  }
  if(!signIn||signIn.origin!=='http://'+loopback+':'+port||!signIn.searchParams.get('token'))
    throw Error('Isolated DSH Web did not become ready: '+redact(output))
  return {signIn,origin:signIn.origin,close,logs:()=>redact(output)}
 }catch(e){await close();throw e}
}
export const nativeComposer=(p:Page)=>p.locator('[data-composer-input][contenteditable="true"]')
export const newNativeSession=(p:Page)=>p.getByRole('button',{name:/^new session$|^新建会话$/i}).first()
export async function openWithAuth(page:Page,context:BrowserContext,host:Pick<Awaited<ReturnType<typeof startHost>>,'signIn'|'origin'>,firstBoot:boolean){
 const exchange=await fetch(host.signIn,{redirect:'manual',signal:AbortSignal.timeout(10_000)})
 expect(exchange.status).toBe(303)
 const cookie=exchange.headers.getSetCookie()[0]?.split(';')[0]
 if(!cookie)throw Error('DSH authentication cookie missing')
 const split=cookie.indexOf('=')
 await context.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:host.origin,httpOnly:true}])
 await page.goto(host.origin,{waitUntil:'domcontentloaded',timeout:25_000})
 await expect(newNativeSession(page)).toBeVisible({timeout:45_000})
 const notice=page.getByRole('dialog',{name:/^preview notice$/i})
 if(firstBoot){
  await expect(notice).toBeVisible({timeout:12_000})
  await notice.getByRole('button',{name:'Continue'}).click()
  await expect(notice).toHaveCount(0)
 }else{
  // A different origin/port legitimately resets client-local notice acknowledgement.
  await page.addLocatorHandler(notice,()=>notice.getByRole('button',{name:'Continue'}).click())
 }
 const provider=page.getByRole('dialog',{name:/^(Get started|Could not sign in)$/i})
 await page.addLocatorHandler(provider,()=>provider.getByRole('button',{name:'Close',exact:true}).click())
}
export function assistantIdentity(home:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{
  const ids=db.prepare('SELECT assistant_session_id FROM mcp_session_authority').all()
  if(ids.length!==1||typeof ids[0]?.assistant_session_id!=='string')return null
  return ids[0].assistant_session_id
 }finally{db.close()}
}
export const testTask='M9 回环任务：核对作业'
export const runningTask='M9 回环任务：资产只读核查'
export const testJob='bench-m9-local-fixture'
/** Arrange test-owned history with real storage APIs while the temporary
 * DSH host is stopped. Nothing here dispatches to a cluster or provider. */
export async function fixtureHistory(home:string,sessionId:string,{quarantine=false}={}){
 const file=join(home,'clusclaw','ops.db')
 await chmod(file,0o600)
 const db=new OpsDatabase(file,false)
 try{
  const tasks=new TaskControl(db),pending=tasks.createTask(sessionId,testTask,'benchmark'),other=tasks.createTask(sessionId,runningTask,'discovery'),at=Date.now()
  db.writeTx(d=>{
   d.prepare("UPDATE tasks SET status='waiting_user',status_reason='approval_required' WHERE id=?").run(pending)
   d.prepare("UPDATE tasks SET status='active',status_reason='running' WHERE id=?").run(other)
   d.prepare(`INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,remote_job_id,effect_state,created_at,updated_at)
     VALUES('m9-fixture-operation','benchmark_run',?,1,'m9-local-fixture','m9-fixture-key','test-only',?,'unknown',?,?)`).run(pending,testJob,at,at)
   if(quarantine)d.prepare("UPDATE runtime_state SET recovery_quarantine=1,quarantine_reason=?,updated_at=? WHERE singleton=1").run('M9 isolated restore fixture',at)
  })
  return {pending,other}
 }finally{db.close()}
}
export function persistedPolicy(home:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{return db.prepare('SELECT mode,is_active_assistant AS active,revision FROM model_routing_policies ORDER BY is_active_assistant DESC,policy_id').all()}finally{db.close()}
}
export function fixtureTaskState(home:string,taskId:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{return {
  task:db.prepare('SELECT control_intent AS intent,control_revision AS revision FROM tasks WHERE id=?').get(taskId),
  followups:db.prepare('SELECT state,content FROM task_followups WHERE task_id=? ORDER BY rowid').all(taskId),
 }}finally{db.close()}
}

/** Owner authorizes a real read-only local MCP fixture for the assistant only. */
export async function fixtureAssistantOnlyTool(home:string,sessionId:string){
 const state=join(home,'m9-mcp-stdio-state.json'),events=join(home,'m9-mcp-stdio-events.txt')
 await writeFile(state,'{}',{flag:'wx',mode:0o600})
 const db=new OpsDatabase(join(home,'clusclaw','ops.db'),false)
 const gateway=new Gateway(db,home)
 try{
  const config={transport:'stdio',command:process.execPath,args:[join(root,'tests','fixtures','m4-gateway-stdio.mjs'),state,events],env:[]}
  const saved=gateway.save({name:'M9 isolated MCP peer',config,previewDigest:gateway.preview(config).digest})
  await gateway.handshake(saved)
  const synced=await gateway.syncTools(saved)
  const read=synced.tools?.find(tool=>tool.toolName==='read_sample')
  if(!read)throw Error('isolated MCP peer did not advertise read_sample')
  gateway.saveToolScope({...saved,toolName:read.toolName,digest:read.digest,authorized:true,ordinary:false})
  const first=gateway.tools(sessionId)
  expect(first).toHaveLength(1)
  expect(gateway.tools('ordinary-never-bound')).toHaveLength(0)
  return first[0]!.publicName
 }finally{await gateway.close();db.close()}
}

export const materialPath='materials/m9-local-note.md'
export async function fixtureWorkspaceMaterial(home:string){
 const workspace=join(home,'clusclaw','workspaces','assistant')
 await mkdir(join(workspace,'materials'),{mode:0o700})
 await writeFile(join(workspace,materialPath),'# M9 本地验收材料\n只用于独立浏览器验证，不能触发任何集群操作。\n',{flag:'wx',mode:0o600})
}
/** Compare the actual RSI material snapshot and its durable followup binding. */
export function fixtureFollowupMaterials(home:string,taskId:string){
 const db=new DatabaseSync(join(home,'clusclaw','ops.db'),{readOnly:true})
 try{
  const followup=db.prepare('SELECT material_ids_json AS ids FROM task_followups WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(taskId)
  if(typeof followup?.ids!=='string')return []
  return (JSON.parse(followup.ids) as string[]).map(id=>db.prepare('SELECT session_id AS sessionId,rel_path AS path,sha256 FROM materials WHERE material_id=?').get(id))
 }finally{db.close()}
}
