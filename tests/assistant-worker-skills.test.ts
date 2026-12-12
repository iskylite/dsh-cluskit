import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,expect,it} from 'vitest'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import {installManifest} from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import {RsiEval} from '../packages/plugin-rsi-eval/src/index.ts'
import {ReplayEval} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import {WorkspaceIO} from '../packages/plugin-rsi-eval/src/workspace-io.ts'
import {publishedMarkdown,sha} from '../packages/plugin-rsi-eval/src/skill-publish.ts'
import {enabledSkillsIn} from '../packages/plugin-rsi-eval/src/worker-skills.ts'
import {seedPolicy} from '../packages/plugin-ops-ui/src/policy.ts'
import {installAssistantWorkers} from '../packages/plugin-ops-ui/src/assistant-workers.ts'
const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json'))),base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string)=>import(pathToFileURL(base.resolve(name)).href) as Promise<any>
const clean:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const close of clean.splice(0).reverse())await close()})
async function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'worker-skills-'))),prior=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis'),ctx=new Context(),llm=await load('@deepseek-ai/dsh-llm'),provider='worker-skills-fixture'
 await ctx.plugin(llm.default)
 for(const name of ['session-store','session-projection','tools','agent'])await ctx.plugin((await load('@deepseek-ai/dsh-'+name)).default)
 await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
 await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
 await ctx.plugin((await load('@deepseek-ai/dsh-system-prompt')).default,{personaPrefix:'Authenticated skill reference fixture'})
 await ctx.plugin(await load('@deepseek-ai/dsh-tool-registry-native'))
 await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default,{agents:[]})
 await ctx.plugin(await load('@deepseek-ai/dsh-session-checkpoint-policy'))
 await ctx.plugin(Ops)
 new Ops.AssistantIdentity(ctx.cluskitDb).bind('owner')
 ctx.cluskitDb.writeTx((tx:any)=>seedPolicy(tx,{provider,model:'reader'},Date.now()))
 const manifest=installManifest(ctx,join(home,'materials'),{fixtureRoutes:[provider]}),
  replay=new ReplayEval(ctx.cluskitDb,async()=>{throw Error('no replay model')},join(home,'private-skills')),
  rsi=new RsiEval(ctx.cluskitDb,replay,async()=>null,manifest,()=>new WorkspaceIO(ctx.cluskitDb,home))
 ctx.provide('rsiEval',rsi)
 const requests:any[]=[],chunks:any[]=[],indices:any[]=[];let beforePrepare:(()=>void)|undefined,onFirst:(()=>Promise<void>)|undefined,batch=false
 class Adapter extends llm.LlmAdapter{
  async resolveModel(p:string,id:string){return {provider:p,id,name:id,context:{contextWindow:131072},defaultMaxTokens:4096}}
  async prepareCall(p:string,id:string,signal:AbortSignal){beforePrepare?.();return super.prepareCall(p,id,signal)}
  async *stream(o:any){
   requests.push(o)
   const index=JSON.parse(o.messages.flatMap((m:any)=>m.source?.sections??[]).find((s:any)=>s.name==='cluskit-worker-context').text);indices.push(index)
   if(onFirst){const effect=onFirst;onFirst=undefined;await effect()}
   const ref=index.skills[0],read=o.messages.filter((m:any)=>m.role==='tool').flatMap((m:any)=>m.content??[]).filter((b:any)=>b.type==='text').map((b:any)=>{try{return JSON.parse(b.text)}catch{return null}}).filter((r:any)=>r?.skillId===ref?.skillId&&typeof r.nextOffset==='number')
   for(const chunk of read)if(!chunks.some(c=>c.runId===chunk.runId&&c.offset===chunk.offset))chunks.push(chunk)
   const last=read.at(-1),calls=last?.complete?[{name:'assistant_worker_report',args:{requestKey:'ready',kind:'ready',summary:'Read the exact fixed Skill reference; no device action.'}}]:
    (batch&&!last?[0,8190,16380,24570,32760]:[last?.nextOffset??0]).map(offset=>({name:'assistant_worker_skill',args:{skillId:ref?.skillId,offset,limit:8192}}))
   for(const [index,call] of calls.entries()){
    const id='call-'+requests.length+'-'+index
    yield {type:'block-start',index,blockType:'tool-call'};yield {type:'tool-call-delta',index,id,name:call.name,argumentsDelta:JSON.stringify(call.args)}
    yield {type:'block-end',index,block:{type:'tool-call',id,name:call.name,arguments:JSON.stringify(call.args)}}
   }
   yield {type:'usage',usage:{inputTokens:100,outputTokens:20}};yield {type:'finish',reason:{kind:'tool-calls'}}
  }
 }
 ctx.llm.registerAdapter([provider],new Adapter())
 const workers=installAssistantWorkers(ctx),rows=(sql:string,...args:any[])=>ctx.cluskitDb.readTx((tx:any)=>tx.prepare(sql).all(...args))
 const seed=(id:string,version:number,body:string)=>ctx.cluskitDb.writeTx((tx:any)=>{
  // Explicit human-approved text fixture, not an automatic Skill signer.
  tx.prepare("INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state,approved_at) VALUES(?,?,'global','skill_bundle',?,?,?,'active',?)").run(id,version,sha(body),body,sha(body),Date.now())
 })
 const admit=(key:string)=>{
  const sid=new Ops.AssistantIdentity(ctx.cluskitDb).current()!.displaySessionId,a=ctx.cluskitDb.assistantInbox.admit({sessionId:sid,clientMessageId:key,content:'Read the approved scoped guidance and report; no device permission.'})
  return ctx.cluskitDb.assistantInbox.commit({sessionId:sid,requestKey:'admit-'+key,decisions:[{inputId:a.inputId,kind:'accept',title:key}]}).results[0].taskId
 }
 clean.push(async()=>{replay.close();await ctx.fiber.dispose();if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;rmSync(home,{recursive:true,force:true})})
 return {ctx,rsi,manifest,workers,requests,chunks,indices,rows,seed,admit,batch:()=>{batch=true},prepare:(fn:()=>void)=>{beforePrepare=fn},first:(fn:()=>Promise<void>)=>{onFirst=fn}}
}
it.each([1,8,9,32])('shares a UTF8 %iKiB signing/binding limit and rejects oversized body explicitly',async kib=>{
 const h=await fixture(),body='x'.repeat(kib*1024);expect(publishedMarkdown('reference',body)).toContain(body)
 h.seed('reference',1,body);await expect(h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})).resolves.toEqual({enabled:true})
 h.seed('oversized',1,'中'.repeat(10923));expect(()=>publishedMarkdown('oversized','中'.repeat(10923))).toThrow('skill_body_size_invalid')
 await expect(h.rsi.bindSkill({skillId:'oversized',version:1,revision:1,enabled:true})).rejects.toThrow('skill_body_size_invalid')
 expect(h.requests).toEqual([])
})
it.each([{kib:9,unicode:true},{kib:32,unicode:false},{kib:32,unicode:true}])('reads an actual $kib KiB Skill (unicode=$unicode) through authenticated native tool calls and wire metadata',async({kib,unicode})=>{
 const h=await fixture(),body=unicode?'指导'.repeat(Math.floor(kib*1024/6))+'x'.repeat(kib*1024%6):'x'.repeat(kib*1024)
 // One native model step may request several bounded readonly chunks. The
 // known repetitive UTF8 fixture has aligned offsets; every call is still
 // independently checked by the real assignment-authenticated tool.
 if(kib===32&&unicode)h.batch()
 h.seed('reference',1,body);await h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})
 const taskId=h.admit('long-guidance');await h.workers.whenIdle()
 expect(sha(h.chunks.map(c=>c.text).join('')),JSON.stringify({reports:h.ctx.cluskitDb.runtime.snapshot('owner',taskId).reports,chunks:h.chunks.map(c=>[c.offset,c.nextOffset,c.totalBytes]),requests:h.requests.length,wire:h.rows('SELECT state,reason FROM rsi_wire_attempts')})).toBe(sha(body));expect(h.chunks.every(c=>Buffer.byteLength(c.text)<=8192&&c.sha256===sha(body))).toBe(true)
 expect(h.indices.every(index=>index.skills[0].sizeBytes===Buffer.byteLength(body)&&index.skills[0].bodySha256===sha(body))).toBe(true)
 const selected=h.rows('SELECT refs_json FROM rsi_context_selections'),wires=h.rows('SELECT skill_refs_json FROM context_manifests')
 expect(selected.length).toBeGreaterThan(0);expect(wires).toHaveLength(h.requests.length)
 for(const row of selected)expect(JSON.parse(row.refs_json).skills[0]).toMatchObject({skillId:'reference',version:1,revision:1})
 for(const row of wires)expect(JSON.parse(row.skill_refs_json)[0]).toMatchObject({bodySha256:sha(body),sizeBytes:kib*1024})
 expect(h.ctx.cluskitDb.runtime.snapshot('owner',taskId).reports.some((r:any)=>r.kind==='ready')).toBe(true)
 const ref=h.rows('SELECT assignment_id FROM run_assignments')[0];expect(()=>h.rsi.readWorkerSkill({assignmentId:ref.assignment_id} as any,{skillId:'reference'})).toThrow('worker_identity_not_registered')
})
it('reports a large multilingual Skill budget refusal explicitly without pretending it read the remaining body',async()=>{
 const h=await fixture(),body='指导'.repeat(5461)+'xx';h.seed('reference',1,body)
 await h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})
 const taskId=h.admit('bounded-multilingual');await h.workers.whenIdle()
 const view=h.ctx.cluskitDb.runtime.snapshot('owner',taskId)
 expect(view.reports.some((r:any)=>r.kind==='ready')).toBe(false)
 expect(view.reports).toEqual(expect.arrayContaining([expect.objectContaining({kind:'blocked',summary:expect.stringContaining('runtime_budget_exhausted')})]))
 expect(h.rows("SELECT count(*) n FROM rsi_wire_attempts WHERE state='blocked' AND reason='runtime_budget_exhausted'")[0].n).toBeGreaterThan(0)
 expect(Buffer.byteLength(h.chunks.map(c=>c.text).join(''))).toBeLessThan(Buffer.byteLength(body))
})
it('keeps v1 fixed in its Run after v2 enable, gives a new Run v2 and blocks an explicit disable before any additional adapter request',async()=>{
 const h=await fixture(),v1='first '.repeat(1600),v2='second '.repeat(1400)
 h.seed('reference',1,v1);await h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})
 h.first(async()=>{
  h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("UPDATE skill_bundles SET review_state='revoked',stale_reason='superseded',revision=revision+1 WHERE skill_id='reference' AND version=1").run())
  h.seed('reference',2,v2);await h.rsi.bindSkill({skillId:'reference',version:2,revision:1,enabled:true})
 })
 h.admit('old-run');await h.workers.whenIdle();expect(h.indices.every(index=>index.skills[0].version===1)).toBe(true)
 const count=h.requests.length;h.admit('new-run');await h.workers.whenIdle();expect(h.indices.slice(count).every(index=>index.skills[0].version===2)).toBe(true)
 const sent=h.requests.length;h.prepare(()=>{void h.rsi.bindSkill({skillId:'reference',version:2,revision:1,enabled:false})})
 h.admit('withdrawn-before-wire');await h.workers.whenIdle();expect(h.requests).toHaveLength(sent)
 expect(h.rows("SELECT count(*) n FROM rsi_context_selections WHERE reason='worker_skill_withdrawn'")[0].n).toBeGreaterThan(0)
})
it('keeps legal same-assistant bindings after rebind without adopting pre-membership ordinary Session bindings',async()=>{
 const h=await fixture();h.seed('reference',1,'approved');h.seed('private-ordinary',1,'not shared')
 await h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})
 h.ctx.cluskitDb.writeTx((tx:any)=>tx.prepare("INSERT INTO rsi_session_skills VALUES('future-display','private-ordinary',1,1,1)").run())
 new Ops.AssistantIdentity(h.ctx.cluskitDb).rebind({sessionId:'owner',targetSessionId:'future-display',expectedRevision:1,requestKey:'move',cutoff:0})
 expect(h.ctx.cluskitDb.readTx((tx:any)=>enabledSkillsIn(tx,'future-display').map(r=>r.skillId))).toEqual(['reference'])
})
it.each(['stale','changed-body'])('blocks a fixed Skill %s during actual native preparation before the first adapter request',async cause=>{
 const h=await fixture();h.seed('reference',1,'approved reference');await h.rsi.bindSkill({skillId:'reference',version:1,revision:1,enabled:true})
 h.prepare(()=>h.ctx.cluskitDb.writeTx((tx:any)=>{
  if(cause==='stale')tx.prepare("UPDATE skill_bundles SET review_state='stale',stale_reason='hardware_changed',revision=revision+1 WHERE skill_id='reference'").run()
  else tx.prepare("UPDATE skill_bundles SET instructions='altered without original hash' WHERE skill_id='reference'").run()
 }))
 h.admit('dangerous-change');await h.workers.whenIdle();expect(h.requests).toEqual([])
 expect(h.rows('SELECT count(*) n FROM run_model_charges')[0].n).toBe(0)
})
