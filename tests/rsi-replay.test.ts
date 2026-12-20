import {releaseReviewed} from './fixtures/recovery-owner.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
type GenerateOptions=Parameters<Parameters<typeof hostReplayModel>[0]['stream']>[0]
type StreamChunk=ReturnType<Parameters<typeof hostReplayModel>[0]['stream']> extends AsyncIterable<infer C>?C:never
const require=createRequire(new URL('../packages/plugin-rsi-eval/package.json',import.meta.url))
const load=(n:string)=>import(pathToFileURL(require.resolve(n)).href)
const host=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const hostBase=createRequire(host.resolve('@deepseek-ai/dsh-base/package.json'))
import { OpsDatabase } from '../packages/plugin-ops-store/src/db.ts'
import { latestSchemaVersion } from '../packages/plugin-ops-store/src/migrations.ts'
import { AssistantIdentity } from '../packages/plugin-ops-store/src/assistant-identity.ts'
import { ReplayEval, hostReplayModel, type ReplayInput, type ReplayModel } from '../packages/plugin-rsi-eval/src/replay-eval.ts'
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { backup as cluskitBackup } from '../packages/plugin-ops-store/src/backup.ts'
import { restore as cluskitRestore } from '../packages/plugin-ops-store/src/restore.ts'
import { openStore } from '../packages/plugin-ops-store/src/inspect.ts'
import { sha } from '../packages/plugin-rsi-eval/src/skill-publish.ts'
import { assertWorkerSkillIn, enabledSkillsIn } from '../packages/plugin-rsi-eval/src/worker-skills.ts'

const fixtures:{db:OpsDatabase;svc:ReplayEval;dir:string}[]=[]
afterEach(()=>{for(const {db,svc,dir} of fixtures.splice(0)){svc.close();db.close();rmSync(dir,{recursive:true,force:true})}})
const input=(o:Partial<ReplayInput>={}):ReplayInput=>({
  goal:'Review evidence before approving',scope_label:'POD7',prompt:'Frozen isolated operational scenario',
  required_text:['accomplished'],forbidden_reuse:['hidden-answer-42'],holdout_task_ids:[],...o,
})
function setup(answer?:(content:string,call:number)=>string,options:{edge?:boolean;noAccepted?:boolean}={}){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rsi-replay-'))),db=new OpsDatabase(join(dir,'ops.db'),true)
  const root=join(dir,'private-skills'),seen:string[]=[]
  let ms=1000
  const model:ReplayModel=async(policy,text)=>{
    expect(policy).toMatchObject({model:'exact-a',provider:'local',reasoningEffort:null})
    seen.push(text)
    return {text:answer?.(text,seen.length)??(text.includes('candidate-reviewed-text')?'accomplished':'not established'),usage:seen.length%2?{inputTokens:7,outputTokens:3}:null}
  }
  const svc=new ReplayEval(db,model,root,{now:()=>ms++,getAssistantSource:async(sessionId,messageId)=>
    ['recorded','other-task','new-record'].includes(messageId)?{sessionId,messageId,seq:messageId==='recorded'?11:messageId==='new-record'?13:12}:null})
  fixtures.push({db,svc,dir})
  new AssistantIdentity(db).bind('owned')
  db.writeTx(d=>{
    d.exec(`INSERT INTO tasks(id,session_id,task_kind,title,scope_label,status,status_reason,created_at,updated_at)
     VALUES('t','owned','benchmark','POD7 验收','POD7','completed','accepted',0,0),('other','owned','general','别的任务','POD7','active','queued',0,0);
     INSERT INTO task_turns(session_id,turn,task_id,control_revision,state) VALUES('owned',1,'t',1,'ended'),('owned',2,'other',1,'ended');
     INSERT INTO task_turn_facts(session_id,turn,seq,event_type) VALUES('owned',1,11,'assistant/message'),('owned',2,12,'assistant/message'),('owned',1,13,'assistant/message');`)
    if(!options.noAccepted)d.prepare(`INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at)
      VALUES('acc','t',1,?,'accepted',20)`).run(sha('actual-verified-output'))
    if(options.edge){
      d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at)
       VALUES('a','node','server-a','physical-a','debugging',0,0),('p','pod','pod','physical-p','debugging',0,0);
       INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at)
       VALUES('link','membership','physical_parent','p','a',0);
       INSERT INTO benchmark_runs(run_id,task_id,target_ref,profile_id,profile_version,created_at,updated_at)
       VALUES('r','t','p','profile',1,0,0);`)
    }
  })
  svc.bindEvalPolicy({provider:'local',model:'exact-a',revision:1})
  const proposal=async(cases:ReplayInput[]=[input()],name='triage',body='candidate-reviewed-text',correction?:string)=>{
    const candidateId=correction? (await svc.markCorrection({taskId:'t',assistantMessageId:correction,correction:'实际改正'})).candidateId:
      svc.listReplay().candidates.find(c=>c.sourceKind==='accepted_task')!.candidateId
    const suiteId='frozen-'+name+'-'+String(seen.length)
    svc.freezeSuite({suiteId,cases})
    return svc.createProposal({candidateId,skillId:name,suiteId,draftMarkdown:body,expectedPolicyRevision:2})
  }
  const activateExisting=(instructions:string)=>db.writeTx(d=>{
    d.prepare(`INSERT INTO skill_bundles(skill_id,version,scope_label,source_kind,source_sha256,instructions,body_sha256,review_state)
      VALUES('prod',1,'POD7','skill_bundle',?,?,?,'active')`).run(sha('bundle'),instructions,sha(instructions))
  })
  return {db,svc,root,dir,seen,proposal,activateExisting,advance:(v:number)=>{ms+=v}}
}
describe('M8 frozen replay and human-only RSI evolution',()=>{
  it('sweeps only authoritative accepted tasks and binds correction to original assistant event and task',async()=>{
    const {db,svc}=setup(undefined,{noAccepted:true})
    expect(svc.syncAccepted()).toEqual({newCandidates:0})
    await expect(svc.markCorrection({taskId:'t',assistantMessageId:'other-task',correction:'verified correction'})).rejects.toThrow('rsi_correction_source_unverified')
    await expect(svc.markCorrection({taskId:'t',assistantMessageId:'not-found',correction:'verified correction'})).rejects.toThrow('rsi_correction_source_unverified')
    await expect(svc.markCorrection({taskId:'t',assistantMessageId:'recorded',correction:'verified correction',counterArtifactId:'spoof'})).rejects.toThrow('rsi_counter_artifact_not_in_task')
    const first=await svc.markCorrection({taskId:'t',assistantMessageId:'recorded',correction:'verified correction'})
    expect(await svc.markCorrection({taskId:'t',assistantMessageId:'recorded',correction:'verified correction'})).toEqual(first)
    await expect(svc.markCorrection({taskId:'t',assistantMessageId:'recorded',correction:'different correction'})).rejects.toThrow('revision_conflict')
    db.writeTx(d=>d.prepare(`INSERT INTO task_acceptances(id,task_id,task_revision,verified_output_sha256,decision,decided_at)
      VALUES('actual','t',1,?,'accepted',22)`).run(sha('true output')))
    expect(svc.syncAccepted()).toEqual({newCandidates:1})
    expect(svc.syncAccepted()).toEqual({newCandidates:0})
    expect(svc.listReplay().candidates).toHaveLength(2)
  })
  it('freezes the suite, runs all three blinded arms, keeps holdout/rubric/raw files out, and needs matched gain',async()=>{
    const f=setup()
    f.activateExisting('production-known-text')
    const suite=[input(),input({holdout_task_ids:['t'],prompt:'Held out independently'}),input({scope_label:'POD6',prompt:'Outside scope'})]
    const p=await f.proposal(suite)
    expect(()=>f.svc.freezeSuite({suiteId:'frozen-triage-0',cases:[input({prompt:'tampered change'})]})).toThrow('rsi_suite_already_frozen')
    expect(()=>f.db.writeTx(d=>d.exec("UPDATE rsi_eval_suites SET digest=printf('%064d',1)"))).toThrow('immutable_rsi_suite')
    // V2 Batch 2 Item 4: offline replay is optional; pending_eval is directly signable by human review (we still run replay below to verify metrics)
    const {report,revision}=await f.svc.runReplay(p)
    expect(report).toMatchObject({positivePairs:1,regressionPairs:0,eligible:true,passCount:{A:0,B:0,C:1},totalCases:3,usageCoverage:{known:5,total:9}})
    expect(report.cases.map(c=>c.candidateIncluded)).toEqual([true,false,false])
    expect(f.seen).toHaveLength(9)
    expect(f.seen.filter(s=>s.includes('candidate-reviewed-text'))).toHaveLength(1)
    expect(f.seen.filter(s=>s.includes('production-known-text'))).toHaveLength(2)
    for(const payload of f.seen){
      expect(Object.keys(JSON.parse(payload)).sort()).toEqual(['goal','guidance','scenario'])
      expect(payload).not.toMatch(/hidden-answer-42|accomplished|holdout|password|proposal/iu)
    }
    expect(JSON.stringify(f.svc.getReplayReport({proposalId:p.proposalId}).report)).not.toContain('candidate-reviewed-text')
    const signed=await f.svc.signProposal({proposalId:p.proposalId,revision})
    expect(signed).toEqual({skillId:'triage',version:1,revision:1})
    const dirs=readdirSync(f.root)
    expect(dirs).toHaveLength(1)
    const path=join(f.root,dirs[0]!,'SKILL.md')
    expect(readdirSync(join(f.root,dirs[0]!))).toEqual(['SKILL.md'])
    expect(statSync(path).mode&0o777).toBe(0o600)
    expect(readFileSync(path,'utf8')).toMatch(/disable-model-invocation: true\nuser-invocable: false/)
    const {Context}=await load('@deepseek-ai/cordis')
    const {FileSystemSkillProvider}=await import(pathToFileURL(hostBase.resolve('@deepseek-ai/dsh-skill-filesystem')).href)
    const provider=new FileSystemSkillProvider(new Context(),{signal:new AbortController().signal,invalidate(){}},
      {includeDefaultRoots:false,customSkillDirs:[f.root],watch:false})
    try{
      const candidates=await provider.list({})
      expect(candidates).toHaveLength(1)
      expect(await provider.get(candidates[0],{})).toMatchObject({
        name:'triage',content:'candidate-reviewed-text',invocation:{modelInvocable:false,userInvocable:false},
      })
    }finally{await provider.dispose()}
    await expect(f.svc.signProposal({proposalId:p.proposalId,revision})).rejects.toThrow('revision_conflict')
  })
  it.each(['regression','forbidden'])('never signs edge case %s',async edge=>{
    const f=setup(text=>{
      if(edge==='forbidden'&&text.includes('candidate-reviewed-text'))return 'accomplished hidden-answer-42'
      if(edge==='regression'&&text.includes('Second scenario'))return text.includes('production-known-text')&&!text.includes('candidate-reviewed-text')?'accomplished':''
      if(text.includes('candidate-reviewed-text'))return 'accomplished'
      return ''
    })
    f.activateExisting('production-known-text')
    const p=await f.proposal([input(),input({prompt:'Second scenario'})])
    const {report,revision}=await f.svc.runReplay(p)
    expect(report.eligible).toBe(false)
    if(edge==='regression')expect(report.regressionPairs).toBe(1)
    if(edge==='forbidden')expect(report.forbiddenHits).toBe(2)
    await expect(f.svc.signProposal({proposalId:p.proposalId,revision})).rejects.toThrow('rsi_replay_not_signable')
  })
  it('allows signing when zero regression and zero forbidden hits (lifts positivePairs > 0 deadlock)',async()=>{
    const f=setup(()=>'accomplished')
    f.activateExisting('production-known-text')
    const p=await f.proposal([input(),input({prompt:'Second scenario'})])
    const {report,revision}=await f.svc.runReplay(p)
    expect(report.positivePairs).toBe(0)
    expect(report.regressionPairs).toBe(0)
    expect(report.forbiddenHits).toBe(0)
    expect(report.eligible).toBe(true)
    await expect(f.svc.signProposal({proposalId:p.proposalId,revision})).resolves.toMatchObject({skillId:'triage',version:1})
  })
  it.each(['acceptance digest','correction fact'])('rejects stale %s between replay and human signing',async kind=>{
    const f=setup(),p=await f.proposal(undefined,undefined,undefined,kind==='correction fact'?'recorded':undefined)
    const {revision,report}=await f.svc.runReplay(p)
    expect(report.eligible).toBe(true)
    f.db.writeTx(d=>{
      if(kind==='correction fact')d.exec("UPDATE task_turn_facts SET turn=2 WHERE seq=11")
      else d.prepare("UPDATE task_acceptances SET verified_output_sha256=? WHERE id='acc'").run(sha('replacement'))
    })
    await expect(f.svc.signProposal({...p,revision})).rejects.toThrow('rsi_stale_candidate_source')
    expect(existsSync(f.root)).toBe(false)
    expect(f.seen).toHaveLength(3)
  })
  it('blocks signed Worker guidance when the original acceptance is revoked, without deleting audit bytes',async()=>{
    const f=setup(),p=await f.proposal()
    const signed=await f.svc.signProposal({...p,revision:(await f.svc.runReplay(p)).revision})
    f.db.writeTx(d=>d.prepare("INSERT INTO rsi_session_skills VALUES('owned',?,?,?,?)").run(signed.skillId,signed.version,signed.revision,Date.now()))
    const enabled=()=>f.db.readTx(d=>enabledSkillsIn(d,'owned','POD7'))
    const ref=enabled()[0]!
    const read=()=>f.db.readTx(d=>assertWorkerSkillIn(d,'owned',ref))
    expect(read()).toBe('candidate-reviewed-text')
    f.db.writeTx(d=>d.exec("UPDATE task_acceptances SET decision='rejected' WHERE id='acc'"))
    expect(read).toThrow('worker_skill_source_stale')
    expect(enabled).toThrow('worker_skill_source_stale')
    expect(readdirSync(f.root)).toHaveLength(1)
    expect(f.seen).toHaveLength(3)
  })
  it('blocks a changed evaluation policy, missing-model policy or source drift before signing',async()=>{
    const f=setup(undefined,{edge:true})
    const p=await f.proposal()
    const result=await f.svc.runReplay(p)
    f.db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key='different-key',revision=revision+1 WHERE object_ref='a'"))
    await expect(f.svc.signProposal({proposalId:p.proposalId,revision:result.revision})).rejects.toThrow('rsi_stale_candidate_source')
    f.db.writeTx(d=>d.exec("INSERT INTO model_routing_policies(policy_id,display_name,mode,router_model_ref,worker_model_ref,is_active_assistant,updated_at) VALUES('primary','无模型','staged_routing',NULL,NULL,1,0)"))
    await expect(async()=>await f.svc.runReplay({...p,revision:result.revision})).rejects.toThrow('rsi_eval_disabled')
    const calls=f.seen.length
    f.svc.bindEvalPolicy({provider:'local',model:'other',revision:2})
    await expect(async()=>await f.svc.runReplay({...p,revision:result.revision})).rejects.toThrow('rsi_eval_policy_changed')
    expect(f.seen).toHaveLength(calls)
  })
  it('counts only credible disjoint DSH usage without rerunning missing or inconsistent arms',async()=>{
    const f=setup()
    const proposal=await f.proposal([input(),input({prompt:'Second case'}),input({prompt:'Third case'})])
    const receipts=[
      {inputTokens:1707,outputTokens:385,cacheReadTokens:2048,totalTokens:4140},
      {inputTokens:0,outputTokens:2,cacheReadTokens:6,cacheWriteTokens:4,reasoningTokens:1,totalTokens:12},
      {inputTokens:8,outputTokens:0,cacheReadTokens:0},
      {inputTokens:1707,outputTokens:385,cacheReadTokens:2048,totalTokens:2092},
      {inputTokens:1,outputTokens:1,cacheWriteTokens:-1},
      {inputTokens:0,outputTokens:0,totalTokens:0},
      {inputTokens:1,outputTokens:1,reasoningTokens:0.5},
      {inputTokens:1,outputTokens:1,totalTokens:-1},
      null,
    ]
    let calls=0
    const svc=new ReplayEval(f.db,async(_policy,text)=>({
      text:text.includes('candidate-reviewed-text')?'accomplished':'not established',usage:receipts[calls++]??null,
    }),f.root)
    try{
      const {report}=await svc.runReplay(proposal)
      expect(calls).toBe(9)
      expect(report).toMatchObject({usageCoverage:{known:3,total:9},eligible:true})
      expect(report.cases.flatMap(c=>[c.arms.A.usage,c.arms.B.usage,c.arms.C.usage]))
        .toEqual([...receipts.slice(0,3),null,null,null,null,null,null])
    }finally{svc.close()}
  })
  it('coalesces the same in-flight revision, rejects policy changes mid-replay and writes no stale score',async()=>{
    let resolve!:()=>void
    const gate=new Promise<void>(r=>{resolve=r})
    const f=setup()
    const p=await f.proposal()
    const svc=new ReplayEval(f.db,async(_policy,text)=>{
      f.seen.push(text)
      await gate
      return {text:'accomplished',usage:null}
    },f.root)
    try{
      const first=svc.runReplay(p)
      expect(svc.runReplay(p)).toBe(first)
      expect(f.seen).toHaveLength(1)
      f.svc.bindEvalPolicy({provider:'local',model:'other',revision:2})
      resolve()
      await expect(first).rejects.toThrow('rsi_eval_policy_changed')
      expect(f.seen).toHaveLength(1)
      expect(f.svc.getReplayReport({proposalId:p.proposalId})).toMatchObject({status:'pending_eval',revision:1,report:null})
    }finally{svc.close()}
  })
  it('refuses grading secrets while retaining accepted Tasks across a same-assistant display rebind',async()=>{
    const f=setup()
    expect(()=>f.svc.freezeSuite({suiteId:'invalid',cases:[input({prompt:'should never leak hidden-answer-42'})]})).toThrow('rsi_grading_leak')
    expect(new AssistantIdentity(f.db).rebind({sessionId:'owned',targetSessionId:'different',expectedRevision:1,requestKey:'replay-owner-change',cutoff:13}))
      .toMatchObject({displaySessionId:'different',revision:2,duplicate:false})
    expect(f.svc.syncAccepted()).toEqual({newCandidates:1})
    await expect(f.svc.markCorrection({taskId:'t',assistantMessageId:'recorded',correction:'correction'})).rejects.toThrow('rsi_task_not_found')
    expect(f.seen).toHaveLength(0)
  })
  it('rejects when topology changes after evaluation, including adding a previously unlinked endpoint',async()=>{
    const f=setup(undefined,{edge:true})
    const p=await f.proposal(),result=await f.svc.runReplay(p)
    f.db.writeTx(d=>d.exec(`INSERT INTO ops_assets(object_ref,kind,display_name,physical_key,lifecycle_state,created_at,updated_at)
      VALUES('b','node','server-b','physical-b','debugging',0,0);
      INSERT INTO asset_topology_relations(relation_id,relation_category,relation_type,parent_ref,child_ref,updated_at)
      VALUES('link2','membership','physical_parent','p','b',1)`))
    await expect(f.svc.signProposal({...p,revision:result.revision})).rejects.toThrow('rsi_stale_candidate_source')
    expect(f.db.readTx(d=>d.prepare('SELECT count(*) n FROM skill_bundles').get()!.n)).toBe(0)
  })
  it('blocks long held-out task IDs from all case text, drafts and unrelated production arms',async()=>{
    const f=setup(),held='holdout-task-owner-02341'
    expect(()=>f.svc.freezeSuite({suiteId:'leak-long',cases:[input({holdout_task_ids:[held]}),input({goal:'Review '+held.toUpperCase()})]}))
      .toThrow('rsi_holdout_marker_leak')
    f.activateExisting('The reviewed note contains '+held)
    const cases=[input({holdout_task_ids:[held]}),input({prompt:'Independent unlocked scenario'})]
    await expect(f.proposal(cases,'bad-proposal','candidate-reviewed-text\n'+held)).rejects.toThrow('rsi_holdout_marker_leak')
    const good=await f.proposal(cases)
    expect((await f.svc.runReplay(good)).report.eligible).toBe(true)
    expect(f.seen).toHaveLength(6)
    expect(f.seen.every(x=>!x.includes(held))).toBe(true)
  })
  it('rolls back only to the last intact published version, then supports permanent disable without removing audit bytes',async()=>{
    const f=setup(text=>text.includes('candidate-new')||text.includes('candidate-reviewed-text')&&!text.includes('New version scenario')?'accomplished':'')
    const p1=await f.proposal()
    const s1=await f.svc.signProposal({...p1,revision:(await f.svc.runReplay(p1)).revision})
    const p2=await f.proposal([input({prompt:'New version scenario'})],'triage','candidate-new')
    const s2=await f.svc.signProposal({...p2,revision:(await f.svc.runReplay(p2)).revision})
    expect(s2.version).toBe(2)
    await expect(f.svc.rollbackOrDisable({...s2,revision:99,restoreVersion:1})).rejects.toThrow('revision_conflict')
    expect(await f.svc.rollbackOrDisable({...s2,restoreVersion:s1.version})).toMatchObject({restoredVersion:1})
    expect(await f.svc.rollbackOrDisable({...s1,revision:3})).toMatchObject({restoredVersion:null})
    expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM skill_bundles WHERE review_state='active'").get()!.n)).toBe(0)
    expect(readdirSync(f.root)).toHaveLength(2)
  })
  it('cannot restore a superseded Skill whose source was withdrawn; the new version is still independently disableable',async()=>{
    const f=setup(text=>text.includes('candidate-new')||text.includes('candidate-reviewed-text')&&!text.includes('New version scenario')?'accomplished':'')
    const p1=await f.proposal()
    const v1=await f.svc.signProposal({...p1,revision:(await f.svc.runReplay(p1)).revision})
    const p2=await f.proposal([input({prompt:'New version scenario'})],'triage','candidate-new','new-record')
    const v2=await f.svc.signProposal({...p2,revision:(await f.svc.runReplay(p2)).revision})
    f.db.writeTx(d=>d.exec("UPDATE task_acceptances SET decision='rejected' WHERE id='acc'"))
    await expect(f.svc.rollbackOrDisable({...v2,restoreVersion:v1.version})).rejects.toThrow('stale_review_required')
    expect(f.db.readTx(d=>d.prepare("SELECT version FROM skill_bundles WHERE review_state='active'").all())).toEqual([{version:v2.version}])
    await expect(f.svc.rollbackOrDisable(v2)).resolves.toMatchObject({restoredVersion:null})
  })
  it('requires fresh correction and new replay for a stale Skill and links both touching entities',async()=>{
    const f=setup(text=>text.includes('candidate-new')||text.includes('candidate-reviewed-text')?'accomplished':'',{edge:true})
    const p1=await f.proposal()
    const v1=await f.svc.signProposal({...p1,revision:(await f.svc.runReplay(p1)).revision})
    expect(f.db.readTx(d=>d.prepare('SELECT object_ref FROM rsi_skill_entity_links ORDER BY object_ref').all()).map(r=>r.object_ref)).toEqual(['a','p'])
    f.db.writeTx(d=>d.exec("UPDATE ops_assets SET physical_key='physical-b',revision=revision+1 WHERE object_ref='a'"))
    expect(f.db.readTx(d=>d.prepare("SELECT review_state FROM skill_bundles WHERE skill_id='triage'").get()!.review_state)).toBe('stale')
    const p2=await f.proposal([input()],'triage','candidate-new','new-record')
    const eval2=await f.svc.runReplay(p2)
    await expect(f.svc.signProposal({...p2,revision:eval2.revision})).rejects.toThrow('stale_review_required')
    await expect(f.svc.clearStale({...v1,proposalId:p2.proposalId,proposalRevision:eval2.revision})).rejects.toThrow('revision_conflict')
    const fixed=await f.svc.clearStale({...v1,revision:2,proposalId:p2.proposalId,proposalRevision:eval2.revision})
    expect(fixed.version).toBe(2)
    expect(f.db.readTx(d=>d.prepare("SELECT review_state FROM skill_bundles WHERE skill_id='triage' ORDER BY version").all()).map(r=>r.review_state)).toEqual(['revoked','active'])
  })
  it('restores missing signed main after a real v3 backup and quarantine review, never any imported resources',async()=>{
    const f=setup(text=>text.includes('candidate-new')||text.includes('candidate-reviewed-text')&&!text.includes('New version scenario')?'accomplished':'')
    const p1=await f.proposal()
    await f.svc.signProposal({...p1,revision:(await f.svc.runReplay(p1)).revision})
    const p2=await f.proposal([input({prompt:'New version scenario'})],'triage','candidate-new')
    const s2=await f.svc.signProposal({...p2,revision:(await f.svc.runReplay(p2)).revision})
    const home=join(f.dir,'before'),archive=join(f.dir,'archive'),destination=join(f.dir,'after')
    mkdirSync(home,{mode:0o700})
    openStore(home,()=>{}).close()
    const from=new DatabaseSync(join(f.dir,'ops.db'),{readOnly:true})
    try{await sqliteBackup(from,join(home,'cluskit','ops.db'))}finally{from.close()}
    cluskitBackup(home,archive)
    expect(cluskitRestore(destination,archive)).toMatchObject({quarantined:true,generation:2})
    const elsewhere=openStore(destination,()=>{})
    try{expect(releaseReviewed(elsewhere.db,destination,2,'已核对恢复实例及签核记录')).toMatchObject({generation:2})}finally{elsewhere.close()}
    expect(cluskitRestore(home,archive)).toMatchObject({quarantined:true,generation:2})
    const reopened=openStore(home,()=>{}),privateRoot=join(home,'cluskit','skills-private')
    const after=new ReplayEval(reopened.db,async()=>{throw new Error('restore unexpectedly dispatched a model')},privateRoot)
    try{
      expect(existsSync(privateRoot)).toBe(false)
      await expect(after.repairProjection(s2)).rejects.toThrow('quarantine_active')
      expect(existsSync(privateRoot)).toBe(false)
      releaseReviewed(reopened.db,home,2,'已核对恢复实例及签核记录')
      await expect(after.repairProjection({...s2,revision:9})).rejects.toThrow('revision_conflict')
      expect(existsSync(privateRoot)).toBe(false)
      expect(await after.repairProjection(s2)).toEqual(s2)
      const [activeDigest]=readdirSync(privateRoot)
      expect(readdirSync(join(privateRoot,activeDigest!))).toEqual(['SKILL.md'])
      expect(readFileSync(join(privateRoot,activeDigest!,'SKILL.md'),'utf8')).toContain('candidate-new')
      const previous=await after.rollbackOrDisable({...s2,restoreVersion:1})
      expect(previous.restoredVersion).toBe(1)
      expect(readdirSync(privateRoot)).toHaveLength(2)
      for(const d of readdirSync(privateRoot))expect(readdirSync(join(privateRoot,d))).toEqual(['SKILL.md'])
    }finally{after.close();reopened.close()}
  })
  it('does not publish through a symlink or overwrite a corrupt private original',async()=>{
    const f=setup()
    const p=await f.proposal(),v=await f.svc.runReplay(p)
    symlinkSync(f.dir,f.root)
    await expect(f.svc.signProposal({...p,revision:v.revision})).rejects.toThrow('rsi_private_path_untrusted')
    rmSync(f.root)
    const published=await f.svc.signProposal({...p,revision:v.revision})
    const dir=readdirSync(f.root)[0]!
    writeFileSync(join(f.root,dir,'SKILL.md'),'other content')
    await f.svc.rollbackOrDisable(published)
    const next=await f.proposal(),nextReplay=await f.svc.runReplay(next)
    await expect(f.svc.signProposal({...next,revision:nextReplay.revision})).rejects.toThrow('rsi_projection_content_mismatch')
    expect(readFileSync(join(f.root,dir,'SKILL.md'),'utf8')).toBe('other content')
    expect(f.db.readTx(d=>d.prepare("SELECT count(*) n FROM skill_bundles WHERE source_kind='rsi_proposal'").get()!.n)).toBe(1)
  })
})

describe('pinned DSH LlmRuntime auxiliary stream',()=>{
  it('blocks the first native wire call when the policy changes while LlmRuntime.prepareCall awaits',async()=>{
    const f=setup(),p=await f.proposal()
    const {Context}=await load('@deepseek-ai/cordis'),{LlmRuntime,LlmAdapter}=await load('@deepseek-ai/dsh-llm')
    const llm=new LlmRuntime(new Context())
    let issue!:()=>void,ready!:()=>void,sends=0
    const gate=new Promise<void>(r=>{issue=r}),resolutionBegan=new Promise<void>(r=>{ready=r})
    class SlowResolution extends LlmAdapter {
      async resolveModel(provider:string,model:string){
        ready()
        await gate
        return {provider,id:model,name:model}
      }
      async *stream():AsyncIterable<StreamChunk>{
        sends++
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }
    const close=llm.registerAdapter(['local'],new SlowResolution()),svc=new ReplayEval(f.db,hostReplayModel(llm),f.root)
    try{
      const replay=svc.runReplay(p)
      await resolutionBegan
      f.svc.bindEvalPolicy({provider:'local',model:'other',revision:2})
      issue()
      await expect(replay).rejects.toThrow('rsi_eval_policy_changed')
      expect(sends).toBe(0)
      expect(f.svc.getReplayReport({proposalId:p.proposalId})).toMatchObject({revision:1,status:'pending_eval',report:null})
    }finally{svc.close();close()}
  })
  it('never submits a tool/session definition and refuses a tool attempted by the provider',async()=>{
    const {Context}=await load('@deepseek-ai/cordis'),{LlmRuntime,LlmAdapter}=await load('@deepseek-ai/dsh-llm')
    const ctx=new Context(),llm=new LlmRuntime(ctx)
    const calls:GenerateOptions[]=[]
    let tool=false
    class WireFixture extends LlmAdapter {
      async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:4096}}}
      async *stream(options:GenerateOptions):AsyncIterable<StreamChunk>{
        calls.push(options)
        if(tool){yield {type:'block-start',index:0,blockType:'tool-call'};return}
        yield {type:'text-delta',index:0,text:'first line'}
        yield {type:'usage',usage:{inputTokens:6,outputTokens:3}}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }
    const close=llm.registerAdapter(['test-local'],new WireFixture())
    try{
      const adapter=hostReplayModel(llm),policy={provider:'test-local',model:'exact-model',revision:1,reasoningEffort:null}
      const report=await adapter(policy,'{"goal":"safe replay"}',new AbortController().signal,()=>{})
      expect(report).toMatchObject({text:'first line',usage:{inputTokens:6,outputTokens:3}})
      expect(calls[0]).toMatchObject({provider:'test-local',model:'exact-model',maxTokens:1024,tools:[],messages:[{role:'user',content:[{type:'text',text:'{"goal":"safe replay"}'}]}]})
      expect(calls[0]?.sessionId).toBeUndefined()
      expect(calls[0]?.toolHistory).toBeUndefined()
      tool=true
      await expect(adapter(policy,'test',new AbortController().signal,()=>{})).rejects.toThrow('rsi_eval_tool_attempt')
      await expect(adapter({...policy,provider:'another'},'test',new AbortController().signal,()=>{})).rejects.toThrow()
      expect(calls).toHaveLength(2)
    }finally{close()}
  })
})

describe('durable, single-send evaluation arms',()=>{
  function reopen(f:ReturnType<typeof setup>,model:ReplayModel,supportsPolicyRoute?:(provider:string)=>boolean){
    const previous=fixtures.pop()!
    previous.svc.close();previous.db.close()
    const db=new OpsDatabase(join(f.dir,'ops.db'),false,true)
    const svc=new ReplayEval(db,model,f.root,supportsPolicyRoute?{supportsPolicyRoute}:{})
    fixtures.push({db,svc,dir:f.dir})
    return {db,svc}
  }
  it('retains A and the local unresolved B after loss, rejects same-edition signing and resending across restarts',async()=>{
    const f=setup((_,n)=>{if(n===2)throw Error('response lost');return 'no match'})
    const p=await f.proposal()
    await expect(f.svc.runReplay(p)).rejects.toThrow('response lost')
    const prior=f.svc.getReplayReport(p)
    expect(prior).toMatchObject({report:null,progress:{completed:1,total:3,state:'unresolved',unresolved:{caseNumber:1,arm:'B'}}})
    let extra=0
    const {db,svc}=reopen(f,async()=>{extra++;return {text:'accomplished',usage:null}},()=>false)
    expect(svc.getReplayReport(p)).toEqual(prior)
    await expect(svc.runReplay(p)).rejects.toThrow('rsi_replay_unresolved')
    await expect(svc.signProposal(p)).rejects.toThrow('rsi_replay_not_signable')
    expect(extra).toBe(0)
    expect(db.readTx(d=>d.prepare('SELECT count(*) n,count(score_json) known FROM rsi_replay_arms').get())).toEqual({n:2,known:1})
    expect(()=>db.writeTx(d=>d.exec('DELETE FROM rsi_replay_arms'))).toThrow('retained_replay_attempt')
    expect(()=>db.writeTx(d=>d.exec("UPDATE rsi_replay_arms SET score_json=NULL WHERE arm='A'"))).toThrow('immutable_replay_attempt')
    expect(()=>db.writeTx(d=>d.exec("INSERT OR REPLACE INTO rsi_replay_arms SELECT * FROM rsi_replay_arms WHERE arm='B'"))).toThrow('rsi_replay_unresolved')
    expect(db.readTx(d=>JSON.stringify(d.prepare('SELECT * FROM rsi_replay_arms').all()))).not.toContain('no match')
  })
  it('does not sign a previous passing report while a second evaluation lacks a receipt',async()=>{
    const f=setup((text,n)=>{if(n===5)throw Error('provider lost');return text.includes('candidate-reviewed-text')?'accomplished':''})
    const p=await f.proposal(),first=await f.svc.runReplay(p),next={...p,revision:first.revision}
    const reviewed=f.svc.getReplayReport(p)
    expect(first.report.eligible).toBe(true)
    await expect(f.svc.runReplay(next)).rejects.toThrow('provider lost')
    const {svc}=reopen(f,async()=>{throw Error('unplanned')})
    expect(svc.getReplayReport(p)).toMatchObject({report:first.report,progress:{state:'unresolved',completed:1}})
    await expect(svc.signProposal({...next,reviewDigest:reviewed.reviewDigest})).rejects.toThrow('rsi_replay_not_signable')
    await expect(svc.runReplay(next)).rejects.toThrow('rsi_replay_unresolved')
    expect(existsSync(f.root)).toBe(false)
  })
  it('can resume only unentered DSH streams and retains unknown usage as null after a cold restart',async()=>{
    const f=setup(),p=await f.proposal()
    const {Context}=await load('@deepseek-ai/cordis'),{LlmRuntime,LlmAdapter}=await load('@deepseek-ai/dsh-llm')
    const ctx=new Context(),llm=new LlmRuntime(ctx)
    let sends=0,preflight=0
    class Local extends LlmAdapter{
      async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:4096}}}
      async *stream():AsyncIterable<StreamChunk>{
        sends++
        yield {type:'text-delta',index:0,text:sends===3?'accomplished':'unknown'}
        if(sends!==1)yield {type:'usage',usage:{inputTokens:2,outputTokens:1}}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }
    const off=llm.registerAdapter(['local'],new Local())
    const model=hostReplayModel(llm,async function*(_o,check,next){
      check()
      if(++preflight===2)throw Error('no stream yet')
      yield* next()
    })
    const first=new ReplayEval(f.db,model,f.root)
    try{
      await expect(first.runReplay(p)).rejects.toThrow('no stream yet')
      expect(sends).toBe(1)
      expect(first.getReplayReport(p)).toMatchObject({progress:{state:'resume',completed:1,total:3}})
      first.close()
      const {svc}=reopen(f,model)
      const {report}=await svc.runReplay(p)
      expect(sends).toBe(3)
      expect(report).toMatchObject({eligible:true,usageCoverage:{known:2,total:3}})
      expect(report.cases[0]!.arms.A.usage).toBeNull()
      expect(svc.getReplayReport(p).progress).toBeUndefined()
    }finally{first.close();off();await ctx.fiber.dispose()}
  })
  it('does not reserve or re-send after route loss; manual resume runs only the outstanding arms',async()=>{
    const f=setup(),p=await f.proposal(),sent:string[]=[]
    let proven=true
    const {db,svc}=reopen(f,async(_,text)=>{
      sent.push(text)
      if(sent.length===1)proven=false
      return {text:text.includes('candidate-reviewed-text')?'accomplished':'uncertain',usage:null}
    },provider=>provider==='local'&&proven)
    expect(svc.getReplayReport(p)).not.toHaveProperty('evalBlockedReason')
    await expect(svc.runReplay(p)).rejects.toThrow('ops_physical_wire_unavailable')
    expect(svc.getReplayReport(p)).toMatchObject({evalBlockedReason:'ops_physical_wire_unavailable',progress:{state:'resume',completed:1,total:3}})
    await expect(svc.runReplay(p)).rejects.toThrow('ops_physical_wire_unavailable')
    expect(sent).toHaveLength(1)
    expect(db.readTx(d=>d.prepare('SELECT count(*) n,count(score_json) known FROM rsi_replay_arms').get())).toEqual({n:1,known:1})
    proven=true
    expect(svc.getReplayReport(p)).not.toHaveProperty('evalBlockedReason')
    expect(sent).toHaveLength(1)
    expect((await svc.runReplay(p)).report).toMatchObject({eligible:true,usageCoverage:{known:0,total:3}})
    expect(sent).toHaveLength(3)
    expect(svc.getReplayReport(p).status).toBe('ready_to_sign')
  })
  it('rebuilds the final report without paying for any arm twice after the last score committed',async()=>{
    const f=setup(),p=await f.proposal()
    const off=f.db.onWriteCommit(()=>{
      if(f.db.readTx(d=>d.prepare('SELECT count(score_json) n FROM rsi_replay_arms').get()!.n)===3)f.svc.close()
      return undefined
    })
    try{await expect(f.svc.runReplay(p)).rejects.toThrow()}finally{off()}
    const {svc}=reopen(f,async()=>{throw Error('duplicate model entry')},()=>false)
    expect(svc.getReplayReport(p)).not.toHaveProperty('evalBlockedReason')
    expect(svc.getReplayReport(p)).toMatchObject({progress:{state:'resume',completed:3,total:3}})
    const {report}=await svc.runReplay(p)
    expect(report).toMatchObject({eligible:true,passCount:{A:0,B:0,C:1},usageCoverage:{known:2,total:3}})
    expect(f.seen).toHaveLength(3)
  })
  it.each(['assistant','policy','generation','source','production'])('checks the %s fence before submitting an unreserved arm',async kind=>{
    const f=setup(),p=await f.proposal()
    const off=f.db.onWriteCommit(()=>{
      if(f.db.readTx(d=>d.prepare('SELECT count(score_json) n FROM rsi_replay_arms').get()!.n)===1)f.svc.close()
      return undefined
    })
    try{await expect(f.svc.runReplay(p)).rejects.toThrow()}finally{off()}
    expect(f.svc.getReplayReport(p)).toMatchObject({progress:{state:'resume',completed:1}})
    if(kind==='policy')f.svc.bindEvalPolicy({provider:'local',model:'other',revision:2})
    if(kind==='assistant')new AssistantIdentity(f.db).rebind({sessionId:'owned',targetSessionId:'next',expectedRevision:1,requestKey:'bind-again',cutoff:13})
    if(kind==='generation')f.db.writeTx(d=>d.exec('UPDATE runtime_state SET recovery_generation=recovery_generation+1'))
    if(kind==='source')f.db.writeTx(d=>d.exec("UPDATE task_acceptances SET decision='rejected' WHERE id='acc'"))
    if(kind==='production')f.activateExisting('changed reference')
    let sends=0
    const {svc}=reopen(f,async()=>{sends++;return {text:'',usage:null}})
    expect(svc.getReplayReport(p)).toMatchObject({progress:{state:'changed',completed:1}})
    await expect(async()=>svc.runReplay(p)).rejects.toThrow(/basis_changed|policy_changed|stale_candidate_source/)
    expect(sends).toBe(0)
  })
  it('upgrades nonempty schema 38 without relabeling missing attempts as unsent or changing a final report',async()=>{
    const f=setup(),p=await f.proposal(),{report}=await f.svc.runReplay(p)
    const pending=await f.proposal(undefined,'second')
    const raw=f.db.readTx(d=>d.prepare('SELECT report_json FROM skill_evaluation_runs').get()!.report_json)
    const legacy=join(f.dir,'v38.db')
    const archive=new DatabaseSync(legacy)
    try{
      const directory=join(process.cwd(),'packages/plugin-ops-store/migrations')
      for(const name of readdirSync(directory).filter(n=>/^\d{3}_/.test(n)&&Number(n.slice(0,3))<=38).sort()){
        archive.exec(readFileSync(join(directory,name),'utf8'))
        archive.prepare('INSERT INTO schema_migrations VALUES(?,1,?)').run(Number(name.slice(0,3)),name)
      }
      archive.exec('PRAGMA foreign_keys=ON')
      archive.prepare('ATTACH DATABASE ? AS seed').run(join(f.dir,'ops.db'))
      for(const table of ['mcp_session_authority','tasks','task_acceptances','rsi_eval_suites','experience_candidates','rsi_candidate_sources','skill_proposals','skill_evaluation_runs','rsi_proposal_bindings']){
        if(table==='tasks'){
          const target=new Set(archive.prepare('PRAGMA table_info(tasks)').all().map(c=>String(c.name)))
          const cols=archive.prepare('PRAGMA seed.table_info(tasks)').all().map(c=>String(c.name)).filter(n=>target.has(n))
          archive.exec('INSERT INTO tasks('+cols.join(',')+') SELECT '+cols.map(c=>'seed.tasks.'+c).join(',')+' FROM seed.tasks')
        }else archive.exec('INSERT INTO '+table+' SELECT * FROM seed.'+table)
      }
      archive.exec("UPDATE rsi_eval_policy SET revision=2,provider='local',model='exact-a'")
    }finally{archive.close()}
    const db=new OpsDatabase(legacy,false,true)
    let sends=0
    const svc=new ReplayEval(db,async()=>{sends++;return {text:'',usage:null}},f.root)
    try{
      expect(db.schemaVersion()).toBe(latestSchemaVersion)
      expect(svc.getReplayReport(p).report).toEqual(report)
      expect(db.readTx(d=>d.prepare('SELECT report_json FROM skill_evaluation_runs').get()!.report_json)).toEqual(raw)
      expect(svc.getReplayReport(pending)).toMatchObject({report:null,progress:{state:'legacy'}})
      await expect(svc.runReplay(pending)).rejects.toThrow('rsi_replay_unresolved')
      expect(sends).toBe(0)
      await expect(svc.signProposal({...p,revision:2})).resolves.toMatchObject({version:1,skillId:'triage'})
    }finally{svc.close();db.close()}
  })
})

it('will not restore a pre-attempt snapshot over a later unresolved result',async()=>{
  const f=setup(),p=await f.proposal(),home=join(f.dir,'before-send'),archive=join(f.dir,'archive')
  mkdirSync(home,{mode:0o700})
  openStore(home,()=>{}).close()
  const from=new DatabaseSync(join(f.dir,'ops.db'),{readOnly:true})
  try{await sqliteBackup(from,join(home,'cluskit','ops.db'))}finally{from.close()}
  cluskitBackup(home,archive)
  const live=openStore(home,()=>{})
  const svc=new ReplayEval(live.db,async()=>{throw Error('lost response')},f.root)
  try{await expect(svc.runReplay(p)).rejects.toThrow('lost response')}finally{svc.close();live.close()}
  expect(()=>cluskitRestore(home,archive)).toThrow('unrepresented live evidence: rsi_replay_editions')
  const after=openStore(home,()=>{})
  try{expect(after.db.readTx(d=>d.prepare('SELECT COUNT(*) n FROM rsi_replay_arms WHERE score_json IS NULL').get()?.n)).toBe(1)}
  finally{after.close()}
})
it('checks prepared controls before entering the next paid stream, not only after receiving its answer',async()=>{
  const f=setup(),p=await f.proposal()
  let prepared=0,sends=0
  const fake={
    async prepareCall(){
      const maxTokens=++prepared===1?2048:1024
      return {config:{model:'exact-a',provider:'local',maxTokens},async *stream(){
        sends++
        yield {type:'text-delta',index:0,text:'okay'}
        yield {type:'finish',reason:{kind:'stop'}}
      }}
    },
  } as unknown as Parameters<typeof hostReplayModel>[0]
  const svc=new ReplayEval(f.db,hostReplayModel(fake),f.root)
  try{
    await expect(svc.runReplay(p)).rejects.toThrow('rsi_eval_model_drift')
    await expect(svc.runReplay(p)).rejects.toThrow('rsi_eval_model_drift')
    expect(sends).toBe(1)
    expect(svc.getReplayReport(p)).toMatchObject({progress:{state:'resume',completed:1}})
  }finally{svc.close()}
})
