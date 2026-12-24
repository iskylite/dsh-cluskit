import {execFile,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {describe,expect,it} from 'vitest'

const run=promisify(execFile)
const fixture=fileURLToPath(new URL('./fixtures/rsi-host.mjs',import.meta.url))
type Phase='success'|'retry'|'revise'|'policy'|'overlay'|'cancel'|'ordinary'|'fork'|'reopen'|'guard-history'
interface Report {
 guardMessages:{id:string;content:{type:string;text:string}[]}[][]; guardOriginals:unknown[];
 pid:number; pin:string; taskId?:string; requests:{provider:string;model:string;sections:string[];tools:string[];manifests:number;maxTokens:number}[];
 prepares:{provider:string;model:string;activeSelections:number}[];
 retryHooks:{sessionId:string;turn:number;step:number;code:string}[];
 selections:{turn:number;step:number;task_revision:number;control_revision:number;state:string;reason:string|null}[];
 attempts:{ordinal:number;state:string;manifest_id:string|null;reason:string|null;bytes:number;estimated_tokens:number;output_reservation:number;envelope_sha256:string}[];
 manifests:{task_revision:number;task_control_revision:number;encoded_bytes:number;estimated_tokens:number}[];
 endings:{turn:number;seq:number;reason:{kind:string;reason?:{kind:string}}}[]; facts:{seq:number;event_type:string}[];
 turns:{turn:number;state:string;outcome:string}[];jsonlTypes:string[];
 forkReport?:{parentMetadata:(string|null)[];seeded:boolean;inheritedCount:number;originalPreserved:boolean;outgoingRaw:boolean;
  opaqueVisible:boolean;auxiliaryBlocked:string|null;ownEndings:{turn:number;reason:{kind:string;error?:{message:string}}}[];ownManifests:unknown[]};
}
const prefix='rsi-host: '
const environment=(home:string):NodeJS.ProcessEnv=>({HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(home,'agents'),
 DSH_TELEMETRY_DISABLED:'1',NO_COLOR:'1',...(process.env.PATH===undefined?{}:{PATH:process.env.PATH})})
async function readFixture(phase:Phase,home:string):Promise<Report>{
 const {stdout,stderr}=await run(process.execPath,[fixture,phase,home],{cwd:home,timeout:12000,maxBuffer:128*1024,env:environment(home)})
 const rows=stdout.split('\n').filter(line=>line.startsWith(prefix))
 expect(rows,stderr+'\n'+stdout).toHaveLength(1)
 return JSON.parse(rows[0]!.slice(prefix.length)) as Report
}
async function invoke(phase:Phase):Promise<Report>{
 const home=await mkdtemp(join(tmpdir(),'cluskit-m8-host-'))
 try{return await readFixture(phase,home)}finally{await rm(home,{recursive:true,force:true})}
}
type InFlight=Pick<Report,'pid'|'pin'|'requests'|'selections'|'jsonlTypes'|'attempts'>
async function killDuringAdmission(home:string):Promise<InFlight>{
 const child=spawn(process.execPath,[fixture,'crash',home],{cwd:home,env:environment(home),stdio:['ignore','pipe','pipe']})
 let stderr='',seen:string|undefined,killed=false
 child.stderr.setEncoding('utf8').on('data',s=>{stderr=(stderr+String(s)).slice(-4000)})
 const output=createInterface({input:child.stdout})
 output.on('line',line=>{
  if(!line.startsWith(prefix)||seen!==undefined)return
  seen=line.slice(prefix.length)
  killed=child.kill('SIGKILL')
 })
 const timeout=setTimeout(()=>child.kill('SIGKILL'),12000)
 try{
  const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}))})
  expect(exit,stderr).toEqual({code:null,signal:'SIGKILL'})
  expect(killed,stderr).toBe(true)
  return JSON.parse(seen!) as InFlight
 }finally{clearTimeout(timeout);output.close();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')}
}
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
const hostVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
function actualTurn(q:Report){
 expect(q.pin).toBe(hostVersion)
 expect(q.jsonlTypes.filter(t=>t==='turn/start')).toEqual(['turn/start'])
 expect(q.endings).toHaveLength(1)
 expect(q.endings[0]).toMatchObject({turn:1})
 if(q.taskId)expect(q.facts).toEqual([{event_type:'turn/end',seq:q.endings[0]!.seq}])
}
describe('M8 admission on the real pinned DSH AgentLoop',()=>{
 it('stores manifest at the actual outbound edge before an admitted adapter can see private context',async()=>{
  const q=await invoke('success');actualTurn(q)
  expect(q.requests).toHaveLength(1)
  expect(q.requests[0]).toMatchObject({provider:'rsi-host-offline',model:'rsi-worker-fixture',maxTokens:128,manifests:1,tools:[]})
  expect(q.requests[0]!.sections).toHaveLength(1)
  expect(q.attempts).toMatchObject([{ordinal:1,state:'complete',reason:null,output_reservation:128}])
  expect(q.attempts[0]!.envelope_sha256).toMatch(/^[0-9a-f]{64}$/u)
  expect(q.manifests).toHaveLength(1)
  expect(q.attempts[0]!.bytes).toBe(q.manifests[0]!.encoded_bytes)
  expect(q.attempts[0]!.estimated_tokens).toBe(q.manifests[0]!.estimated_tokens)
  expect(q.selections).toMatchObject([{turn:1,step:1,task_revision:1,control_revision:1,state:'ended'}])
  expect(q.jsonlTypes).toEqual(expect.arrayContaining(['request/header','assistant/message','turn/end']))
 },15_000)
 it('completes the next actual native step after a failed sibling and quarantines only the unaudited fourth call before adapter dispatch',async()=>{
  const q=await invoke('guard-history');actualTurn(q)
  expect(q.endings[0]?.reason).toMatchObject({kind:'completed'})
  expect(q.guardMessages).toHaveLength(2)
  expect(q.guardMessages[1]!.map(r=>[r.id,r.content.map(b=>b.text)])).toEqual([
   ['native-guard-0',['SSH 连接中断，请重试。']],['native-guard-1',['measured 1']],['native-guard-2',['measured 2']],
   ['native-guard-3',['[已隔离：该工具结果无法在审计账本中验证]']],
  ])
  expect(JSON.stringify(q.guardMessages)).not.toContain('do-not-export')
  expect(JSON.stringify(q.guardOriginals)).toContain('do-not-export-raw-3')
 },15_000)
 it('accounts for each real AgentLoop retry without creating a new turn or reusing a manifest',async()=>{
  const q=await invoke('retry');actualTurn(q)
  expect(q.requests.map(r=>r.manifests)).toEqual([1,2])
  expect(q.requests[0]!.sections).toEqual(q.requests[1]!.sections)
  expect(q.retryHooks).toEqual([{sessionId:'m8-host-ops',turn:1,step:1,code:'RATE_LIMIT'}])
  expect(q.attempts.map(r=>[r.ordinal,r.state])).toEqual([[1,'failed'],[2,'complete']])
  expect(new Set(q.attempts.map(r=>r.manifest_id)).size).toBe(2)
  expect(q.manifests).toHaveLength(2)
  expect(q.jsonlTypes).toEqual(expect.arrayContaining(['assistant/attempt','assistant/message']))
 },15_000)
 it.each([['revise','context_sources_changed'],['policy','ops_model_authority_changed'],['overlay','turn_input_changed']] as const)(
 'rejects %s changed during real adapter preparation before model stream, records refusal and retains official terminal log',async(phase,reason)=>{
  const q=await invoke(phase);actualTurn(q)
  expect(q.prepares[0]?.activeSelections).toBe(1)
  expect(q.requests).toEqual([]);expect(q.manifests).toEqual([])
  expect(q.attempts).toMatchObject([{ordinal:1,state:'blocked',reason,manifest_id:null}])
  expect(q.endings[0]?.reason.kind).toBe('error')
  expect(q.selections).toMatchObject([{turn:1,step:1,state:'ended',reason:'error'}])
 },15_000)
 it('persists cancellation of the actual admitted attempt and associates it with the exact original turn/end',async()=>{
  const q=await invoke('cancel');actualTurn(q)
  expect(q.requests).toHaveLength(1)
  expect(q.manifests).toHaveLength(1)
  expect(q.attempts).toMatchObject([{ordinal:1,state:'cancelled'}])
  expect(q.endings[0]?.reason).toEqual({kind:'aborted',reason:{kind:'user'}})
  expect(q.turns).toEqual([{turn:1,state:'ended',outcome:'aborted'}])
  expect(q.selections).toMatchObject([{turn:1,step:1,state:'ended',reason:'aborted'}])
  expect(q.requests[0]!.sections).toHaveLength(1)
 },15_000)
 it('leaves ordinary native conversations on the host model path with no ops context, receipt or tool',async()=>{
  const q=await invoke('ordinary');actualTurn(q)
  expect(q.requests).toHaveLength(1)
  expect(q.requests[0]).toMatchObject({sections:[],tools:[],manifests:0})
  expect([q.selections,q.attempts,q.manifests,q.turns,q.facts]).toEqual([[],[],[],[],[]])
  expect(q.jsonlTypes).toContain('assistant/message')
 },15_000)
 it('blocks native nested forks even when host compaction removed the raw private section from the model surface',async()=>{
  const q=await invoke('fork');actualTurn(q)
  expect(q.forkReport).toMatchObject({
   seeded:true,parentMetadata:[null,null],originalPreserved:true,outgoingRaw:false,opaqueVisible:true,
   auxiliaryBlocked:'inherited_private_context_blocked',ownManifests:[],
   ownEndings:[{turn:2,reason:{kind:'error',error:{message:'inherited_private_context_blocked'}}}],
  })
  expect(q.forkReport?.inheritedCount).toBeGreaterThan(1)
  expect(q.requests.map(r=>r.manifests)).toEqual([1])
  expect(q.prepares).toHaveLength(1)
 },15_000)
 it('marks a truly interrupted admitted host attempt indeterminate on reopen without redispatch or assuming transport success',async()=>{
  const home=await mkdtemp(join(tmpdir(),'cluskit-m8-admit-'))
  try{
   const before=await killDuringAdmission(home)
   expect(before.pin).toBe(hostVersion)
   expect(before.requests).toHaveLength(1)
   expect(before.attempts).toMatchObject([{state:'admitted',reason:null}])
   expect(before.jsonlTypes).not.toContain('turn/end')
   expect(before.attempts[0]?.manifest_id).toMatch(/^[0-9a-f-]+$/u)
   const after=await readFixture('reopen',home);actualTurn(after)
   expect(after.jsonlTypes).toContain('plugin:cluskit/context-pressure')
   expect(after.pid).not.toBe(before.pid)
   expect(after.requests).toEqual([]);expect(after.prepares).toEqual([])
   expect(after.attempts).toMatchObject([{ordinal:1,state:'indeterminate',reason:'process_interrupted_after_admission',
    manifest_id:before.attempts[0]?.manifest_id,envelope_sha256:before.attempts[0]?.envelope_sha256}])
   expect(after.manifests).toHaveLength(1)
   expect(after.endings[0]?.reason).toEqual({kind:'interrupted'})
   expect(after.turns).toEqual([{turn:1,state:'interrupted',outcome:'interrupted'}])
  }finally{await rm(home,{recursive:true,force:true})}
 },25_000)
})
