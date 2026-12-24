import {execFile} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {expect,it} from 'vitest'
import type {OpsContextPressure} from '../packages/plugin-rsi-eval/src/context-budget.ts'

interface Report {
 pin:string;window:number;reserve:number;toolRuns:number
 stored:{seq:number;id:string;callId:string;bytes:number;exact:boolean}[]
 rewrites:{op:unknown;sourceEventSeqs:number[];id:string}[]
 calls:{toolCalls:string[];toolResults:{id:string;callId:string;content:unknown[]}[];privateParts:number;states:string[]}[]
 attempts:{step:number;ordinal:number;state:string;reason:string|null;manifest_id:string|null;bytes:number;estimated_tokens:number;output_reservation:number;context_window:number}[]
 reportedTokens:(number|null)[];pressures:OpsContextPressure[];endings:{kind:string;error?:{message:string}}[]
}
const fixture=fileURLToPath(new URL('./fixtures/rsi-context-reclaim-host.mjs',import.meta.url))
const run=promisify(execFile)
async function report(scenario:string):Promise<Report>{
 const home=await mkdtemp(join(tmpdir(),'cluskit-context-real-'))
 try{
  const {stdout,stderr}=await run(process.execPath,[fixture,scenario,home],{
   cwd:home,timeout:15_000,env:{HOME:home,USERPROFILE:home,DSH_HOME:home,DSH_AGENTS_HOME:join(home,'agents'),
    DSH_TELEMETRY_DISABLED:'1',NO_COLOR:'1',PATH:process.env.PATH},
  })
  const row=stdout.split('\n').find(s=>s.startsWith('reclaim-host: '))
  expect(row,stderr+'\n'+stdout).toBeDefined()
  return JSON.parse(row!.slice('reclaim-host: '.length)) as Report
 }finally{await rm(home,{recursive:true,force:true})}
}
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
const hostVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).dependencies['@deepseek-ai/dsh']
function paired(q:Report){
 expect(q.pin).toBe(hostVersion)
 expect(q.toolRuns).toBe(1)
 expect(q.endings).toEqual([{kind:'completed'}])
 expect(q.stored).toHaveLength(1)
 const raw=q.stored[0]!
 expect(raw).toMatchObject({exact:true,callId:'fixture-bulk-call'})
 expect(q.rewrites).toEqual([{op:{op:'replace',startSeq:raw.seq,endSeq:raw.seq},sourceEventSeqs:[raw.seq],id:raw.id}])
 expect(q.calls).toHaveLength(2)
 expect(q.calls[1]).toMatchObject({toolCalls:[raw.callId],toolResults:[{id:raw.id,callId:raw.callId,
  content:[{type:'text',text:expect.stringContaining('[已省略工具结果]')}]}],privateParts:1})
 expect(JSON.stringify(q.calls)).not.toContain('containsRaw')
}
it('keeps a real >512 KiB Chinese tool result locally and admits the abbreviated paired next request at 960K',async()=>{
 const q=await report('large')
 paired(q)
 expect(q.reportedTokens).toEqual([103_000,35])
 expect(q.stored[0]!.bytes).toBeGreaterThan(512*1024)
 expect(q.calls.map(c=>c.states)).toEqual([['admitted'],['complete','admitted']])
 expect(q.attempts).toMatchObject([{step:1,ordinal:1,state:'complete',context_window:960_000,output_reservation:q.reserve},
  {step:2,ordinal:1,state:'complete',context_window:960_000,output_reservation:q.reserve}])
 expect(q.pressures).toHaveLength(2)
 for(const [i,p] of q.pressures.entries())expect(p).toMatchObject({bytes:q.attempts[i]!.bytes,estimated:q.attempts[i]!.estimated_tokens,reserve:q.reserve,exceeded:[]})
},20_000)
it('rebuilds an over-budget frozen envelope in the same step without an extra adapter stream or a repeated tool call',async()=>{
 const q=await report('retry')
 paired(q)
 expect(q.calls.map(c=>c.states)).toEqual([['admitted'],['complete','blocked','admitted']])
 expect(q.attempts).toMatchObject([{step:1,ordinal:1,state:'complete'},
  {step:2,ordinal:1,state:'blocked',reason:'ops_context_budget_exceeded',manifest_id:null},
  {step:2,ordinal:2,state:'complete'}])
 expect(q.attempts[2]!.manifest_id).not.toBeNull()
 expect(q.pressures.map(p=>p.exceeded)).toEqual([[],['tokens'],[]])
},20_000)
it('records the exact hard denial when frozen non-message metadata cannot fit even with deterministic recovery',async()=>{
 const q=await report('blocked')
 expect(q.calls).toEqual([])
 expect(q.toolRuns).toBe(0)
 expect(q.attempts).toMatchObject([{step:1,ordinal:1,state:'blocked',reason:'ops_context_budget_exceeded',manifest_id:null}])
 expect(q.pressures).toMatchObject([{exceeded:['tokens']}])
 expect(q.endings[0]).toMatchObject({kind:'error',error:{message:expect.stringMatching(/tokens：\d+ \+ 500（输出预留）\/ 9900.*已尝试/u)}})
},20_000)
