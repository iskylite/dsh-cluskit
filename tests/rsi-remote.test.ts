import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import * as Manifest from '../packages/plugin-rsi-eval/src/context-manifest.ts'
import * as Wire from '../packages/plugin-rsi-eval/src/provider-wire.ts'
import * as Rsi from '../packages/plugin-rsi-eval/src/index.ts'
import * as Ops from '../packages/plugin-ops-store/src/index.ts'
import type {hostReplayModel} from '../packages/plugin-rsi-eval/src/replay-eval.ts'
type GenerateOptions=Parameters<Parameters<typeof hostReplayModel>[0]['stream']>[0]

const req=createRequire(new URL(import.meta.resolve('@deepseek-ai/dsh/package.json')))
const base=createRequire(req.resolve('@deepseek-ai/dsh-base/package.json'))
const load=(name:string,from=base)=>import(pathToFileURL(from.resolve(name)).href)

it.each([false,true])('G6 controlled adapter=%s: owner RPC uses actual Typert peers, host source messages and fixed-model replay; guest cannot write or sign',async trusted=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'dsh-m8-remote-')))
 const nativeWorkspace=join(home,'selected-workspace'),decoy=join(home,'workspace')
 for(const root of [nativeWorkspace,decoy])mkdirSync(join(root,'materials'),{mode:0o700,recursive:true})
 const reviewedMaterial='This is the exact owner-reviewed session Files content.\n'
 writeFileSync(join(nativeWorkspace,'materials','record.md'),reviewedMaterial,{mode:0o600})
 writeFileSync(join(decoy,'materials','record.md'),'a different app-home decoy',{mode:0o600})
 const materialSha=createHash('sha256').update(reviewedMaterial).digest('hex')
 const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home
 const {Context}=await load('@deepseek-ai/cordis',req),ctx=new Context()
 const llm=await load('@deepseek-ai/dsh-llm')
 const [sessionData,sessionTypes]=await Promise.all([load('@deepseek-ai/dsh-session-data'),load('@deepseek-ai/dsh-session')])
 const received:string[]=[]
 class OfflineModelFixture extends llm.LlmAdapter {
  async *stream(q:GenerateOptions){
   expect(q.maxTokens).toBe(4096)
   expect(q.provider).toBe('rsi-test-provider');expect(q.model).toBe('rsi-test-model');expect(q.tools).toEqual([]);expect(q.sessionId).toBeUndefined()
   const payload=JSON.stringify(q.messages)
   received.push(payload)
   yield {type:'text-delta',index:0,text:payload.includes('Owner accepted run guidance')?'matched-answer':'baseline only'}
   yield {type:'usage',usage:{inputTokens:24,outputTokens:4}}
   yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 let detach:(()=>void)|undefined
 try{
  for(const name of ['dsh-typert-registry','dsh-api-remote-access','dsh-api-gateway','dsh-session-store','dsh-session-projection','dsh-system-prompt','dsh-fs-local'])
   await ctx.plugin((await load('@deepseek-ai/'+name)).default)
  await ctx.plugin(await load('@deepseek-ai/dsh-session-persistence-jsonl'),{root:join(home,'sessions'),compression:'none'})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-data-persisted')).default)
  await ctx.plugin((await load('@deepseek-ai/dsh-working-directory')).default,{defaultDirectory:decoy})
  await ctx.plugin((await load('@deepseek-ai/dsh-session-query-sqlite')).default,{path:join(home,'fixture-search.db')})
  await ctx.plugin(llm.default);ctx.llm.registerAdapter(['rsi-test-provider'],new OfflineModelFixture())
  // Directory-backed third-party model with no transport proof or declared window when untrusted.
  ctx.llm.registerConfigurableProviders([{provider:'rsi-test-provider',displayName:'Offline',settingsNs:'llm-pi-ai',settingsPath:[],...(trusted?{}:{error:'unconfigured'})}])
  await ctx.plugin(Ops)
  // Use only the existing process-local test fixture option. The default
  // installation below must not trust the registered directory adapter.
  const install=Manifest.installManifest
  const mock=trusted?vi.spyOn(Manifest,'installManifest').mockImplementationOnce((scope,root,options)=>
   install(scope,root,{...options,fixtureRoutes:['rsi-test-provider']})):undefined
  let probeBudget=0
  const installWire=Wire.installProviderWire
  const mockWire=trusted?vi.spyOn(Wire,'installProviderWire').mockImplementationOnce((...args)=>{
   const wire=installWire(...args)
   return {...wire,stream(guard,next){
    if(probeBudget)guard.check({sequence:1,maxTokens:probeBudget,bytes:512} as Wire.NativeWireProof)
    return wire.stream(guard,next)
   }}
  }):undefined
  try{await ctx.plugin(Rsi)}finally{mock?.mockRestore();mockWire?.mockRestore()}
  const {Peer}=await load('@deepseek-ai/dsh-client-connection',req)
  const owner=new Peer(ctx,{principal:{kind:'owner'}}),guest=new Peer(ctx,{principal:{kind:'non-owner'}})
  const send=(method:string,request:unknown,peer=owner)=>ctx.typertGateway.invoke({peer,namespace:'cluskit.rsi',method,args:{request}})
  const sid=sessionTypes.SessionId('rsi-owned-session'),data=new sessionData.ArraySessionData({
   header:sessionTypes.buildSessionHeader(sid,{cwd:nativeWorkspace}),events:[],inheritedEventCount:sessionTypes.SessionLogOffset(0),
  },ctx.sessionData)
  const session=ctx.sessions.prepare(data,{mode:'create'})
  detach=ctx.sessions.enter(session);ctx.sessions.announce(session)
  new Ops.AssistantIdentity(ctx.cluskitDb).bind(sid)
  const taskId=ctx.cluskitDb.tasks.createTask(sid,'Owner correction source')
  ctx.cluskitDb.tasks.bindTurn(taskId,1,1)
  session.append('turn/start',{turn:1})
  const message=session.append('user/message',llm.createUserMessage({content:[{type:'text',text:'Verified owner preference from the actual session'}],source:{kind:'user'}}),{surfaceOp:'append'})
  const correction=llm.createAssistantMessage({content:[{type:'text',text:'Original guidance'}],source:{provider:'rsi-test-provider',model:'rsi-test-model'}})
  session.append('assistant/message',{turn:1,step:1,stream:[],message:correction},{surfaceOp:'append'})
  session.append('turn/end',{turn:1,reason:{kind:'completed'}})

  // The actual committed working-directory projection is the same one native
  // Files uses. Identical relative names exist in a different app-home root.
  expect(ctx.workingDirectory.get(session)).toBe(nativeWorkspace)
  const q={relPath:'materials/record.md',expectedSha256:materialSha,requestKey:'native-workspace-proof'}
  await expect(send('admitMaterial',q,guest)).rejects.toThrow()
  await expect(send('admitMaterial',{...q,sessionId:'other-session'})).rejects.toThrow()
  await expect(send('admitMaterial',{...q,workspace:decoy})).rejects.toThrow()
  await expect(send('admitMaterial',{...q,relPath:join(decoy,'materials','record.md')})).rejects.toThrow()
  await expect(send('admitMaterial',{...q,relPath:'../workspace/materials/record.md'})).rejects.toThrow()
  const material=await send('admitMaterial',q)
  expect(material).toMatchObject({sizeBytes:Buffer.byteLength(reviewedMaterial),sha256:materialSha,injectable:true})
  const read={materialId:material.materialId}
  await expect(send('readMaterialChunk',read,guest)).rejects.toThrow()
  await expect(send('readMaterialChunk',{...read,sessionId:'other-session'})).rejects.toThrow()
  const chunk=await send('readMaterialChunk',read)
  expect(Buffer.from(chunk.contentBase64,'base64').toString()).toBe(reviewedMaterial)
  // The canonical DSH event selects a non-local environment; the local path is
  // still real/readable, but cannot be used as an implicit fallback.
  session.append('workspace-root/change',{cwd:nativeWorkspace,host:{id:'isolated-remote-fixture',cwd:'/remote/workspace'}})
  expect(ctx.workingDirectory.host(session)).toEqual({id:'isolated-remote-fixture',cwd:'/remote/workspace'})
  await expect(send('admitMaterial',{...q,requestKey:'remote-should-fail'})).rejects.toThrow('local_session_workspace_unavailable')
  await expect(send('readMaterialChunk',read)).rejects.toThrow('local_session_workspace_unavailable')
  session.append('workspace-root/change',{cwd:nativeWorkspace})
  expect(await send('readMaterialChunk',read)).toEqual(chunk)

  const skill={kind:'document',filename:'SKILL.md',document:'---\nname: isolated-reference\ndescription: Owner reference\n---\n安全说明\n'}
  const preview=await send('previewImport',{bundlePayload:skill})
  expect(preview.candidates).toHaveLength(1)
  const select=preview.candidates[0]
  const draft={bundlePayload:skill,selections:[{candidatePath:select.candidatePath,scopeLabel:select.scopeLabel,
    expectedSourceSha256:select.sourceSha256,previewBinding:select.previewBinding}],requestKey:'upload-owner'}
  await expect(send('commitImportDraft',draft,guest)).rejects.toThrow()
  const imported=(await send('commitImportDraft',draft)).drafts[0]
  expect(imported).toMatchObject({version:1,reviewState:'draft'})
  expect(await send('readBundleFile',{skillId:imported.skillId,version:1,path:'SKILL.md'})).toMatchObject({content:skill.document})
  await expect(send('readBundleFile',{skillId:imported.skillId,version:1,path:'SKILL.md'},guest)).rejects.toThrow()
  await expect(send('bindSkill',{skillId:imported.skillId,version:1,revision:1,enabled:true})).rejects.toThrow()

  const memory={sourceConversationId:sid,sourceMessageSeq:message.seq,requestKey:'new-owner-memory',title:'优先校验原件',
   content:'回收原始文件后再签收',scopeKind:'global_preference',scopeValue:'global'}
  await expect(send('createMemory',memory,guest)).rejects.toThrow()
  const m=await send('createMemory',memory)
  await expect(send('reviewMemory',{memoryId:m.memoryId,expectedRevision:1,requestKey:'review',reason:'用户复核实际来源'}))
   .resolves.toMatchObject({revision:2})
  await expect(send('pinMemory',{memoryId:m.memoryId,expectedRevision:2,requestKey:'pin',pinned:true}))
   .resolves.toMatchObject({revision:3})
  expect(await send('listMemories',{})).toEqual([expect.objectContaining({reviewState:'active',pinned:true,revision:3})])
  expect(await send('memorySource',{memoryId:m.memoryId,revision:3})).toMatchObject({excerpt:'Verified owner preference from the actual session'})

  const {candidateId}=await send('markCorrection',{taskId,assistantMessageId:correction.id,correction:'使用核验后的操作说明'})
  const model={provider:'rsi-test-provider',model:'rsi-test-model',revision:1}
  await expect(send('bindEvalPolicy',model,guest)).rejects.toThrow()
  expect(await send('bindEvalPolicy',model)).toMatchObject({revision:2})
  await send('freezeSuite',{suiteId:'rsi-suite',cases:[{goal:'Confirm the evidence',scope_label:'global',prompt:'Lab scenario',
   required_text:['matched-answer'],forbidden_reuse:['private-grading-rubric'],holdout_task_ids:[]}]})
  await send('freezeSuite',{suiteId:'import-suite',cases:[{goal:'Confirm the evidence',scope_label:select.scopeLabel,prompt:'Lab scenario',
   required_text:['matched-answer'],forbidden_reuse:[],holdout_task_ids:[]}]})
  const iq={skillId:imported.skillId,version:1,revision:1,sourceSha256:select.sourceSha256,suiteId:'import-suite',expectedPolicyRevision:2}
  await expect(send('createImportProposal',iq,guest)).rejects.toThrow()
  const fromImport=await send('createImportProposal',iq)
  expect(fromImport).toMatchObject({revision:1})
  const p=await send('createProposal',{candidateId,skillId:'owner-signed',draftMarkdown:'Owner accepted run guidance',suiteId:'rsi-suite',expectedPolicyRevision:2})
  await expect(send('runReplay',p,guest)).rejects.toThrow()
  expect(received).toHaveLength(0)
  const manifest=ctx.rsiEval.manifest
  if(!trusted){
   expect(manifest.policyRouteKind(model.provider)).toBeNull()
   await expect(manifest.probePolicyRoute(model,()=>{})).rejects.toThrow('ops_physical_wire_unavailable')
   const minimal={...model,tools:[],maxTokens:256,messages:[{role:'user',content:[{type:'text',text:'OK'}]}]}
   const blocked=async()=>{for await(const _ of manifest.guardPolicyEvaluation(minimal,()=>{},()=>{throw Error('unexpected_send')}))void _}
   await expect(blocked()).rejects.toThrow('ops_physical_wire_unavailable')
   for(const proposal of [fromImport,p]){
    const {proposalId,revision}=proposal
    const pendingReport=await send('getReplayReport',{proposalId})
    expect(pendingReport).toMatchObject({evalTarget:'rsi-test-provider/rsi-test-model',
     evalBlockedReason:'ops_physical_wire_unavailable',report:null,status:'pending_eval'})
    await expect(send('runReplay',{proposalId,revision})).rejects.toThrow('ops_physical_wire_unavailable')
    const q=proposal===fromImport?{proposalId,revision,reviewDigest:pendingReport.reviewDigest}:{proposalId,revision}
    await expect(send('signProposal',q,guest)).rejects.toThrow()
    await expect(send('signProposal',q)).resolves.toMatchObject({revision:1})
   }
   expect(ctx.cluskitDb.readTx((db:any)=>db.prepare('SELECT count(*) n FROM rsi_replay_arms').get().n)).toBe(0)
   expect(ctx.cluskitDb.readTx((db:any)=>db.prepare('SELECT count(*) n FROM rsi_replay_editions WHERE basis IS NOT NULL').get().n)).toBe(0)
   expect(received).toHaveLength(0)
   return
  }
  expect(manifest.policyRouteKind(model.provider)).toBe('fixture')
  for(const mode of ['plain','usage','delta','truncated','tool']){
   probeBudget=mode==='plain'?256:1024
   const route={...model,reasoningEffort:mode==='plain'?'off':'high'}
   const prepare=vi.spyOn(ctx.llm,'prepareCall').mockImplementationOnce(async(config)=>({config,async *stream(o:GenerateOptions){
    expect(o.maxTokens).toBe(probeBudget);expect(o.tools).toEqual([]);expect(o.sessionId).toBeUndefined()
    expect(o.messages).toEqual([{role:'user',content:[{type:'text',text:'Reply with OK only.'}]}])
    if(mode==='tool')yield {type:'block-start',blockType:'tool-call'}
    if(mode==='delta'||mode==='truncated')yield {type:'reasoning-delta',text:'private reasoning'}
    if(mode!=='truncated')yield {type:'text-delta',text:'private answer'}
    yield {type:'usage',usage:{outputTokens:8,...mode==='usage'?{reasoningTokens:3}:{}}}
    yield {type:'finish',reason:{kind:mode==='truncated'?'max-tokens':'stop'}}
   }}))
   try{
    const probe=manifest.probePolicyRoute(route,()=>{})
    if(mode==='tool')await expect(probe).rejects.toThrow('model_policy_probe_invalid_reply')
    else if(mode==='truncated')await expect(probe).rejects.toThrow('model_policy_probe_reasoning_truncated')
    else await expect(probe).resolves.toEqual({reasoning:mode==='plain'?'not_observed':'observed',finishReason:'stop',
     elapsedMs:expect.any(Number),outputTokens:8,...mode==='usage'?{reasoningTokens:3}:{}})
   }finally{prepare.mockRestore();probeBudget=0}
  }
  expect(await send('getReplayReport',{proposalId:p.proposalId})).not.toHaveProperty('evalBlockedReason')
  const oversized={...model,tools:[],maxTokens:4096,messages:[{role:'user',content:[{type:'text',text:'x'.repeat(400_000)}]}]}
  const blocked=async()=>{for await(const _ of manifest.guardPolicyEvaluation({...oversized},()=>{},()=>{throw Error('unexpected_send')}))void _}
  await expect(blocked()).rejects.toThrow('ops_context_budget_exceeded')
  for(const extra of [{tools:[{name:'fixture'}]},{sessionId:sid},{messages:[{role:'user',content:[{type:'file'}]}]}]){
   const reject=async()=>{for await(const _ of manifest.guardPolicyEvaluation({...oversized,...extra},()=>{},()=>{throw Error('unexpected_send')}))void _}
   await expect(reject()).rejects.toThrow('rsi_eval_text_only')
  }
  const evaluated=await send('runReplay',p)
  expect(evaluated.report).toMatchObject({eligible:true,positivePairs:1,regressionPairs:0,forbiddenHits:0})
  expect(received).toHaveLength(3)
  expect(received.every(x=>!x.includes('private-grading-rubric'))).toBe(true)
  const sign={proposalId:p.proposalId,revision:evaluated.revision}
  await expect(send('signProposal',sign,guest)).rejects.toThrow()
  for(const x of [{score:1},{path:'/private/not-a-skill'},{isOwner:true}])
   await expect(send('signProposal',{...sign,...x})).rejects.toThrow()
  expect(await send('signProposal',sign)).toEqual({skillId:'owner-signed',version:1,revision:1})
  expect(await send('bindSkill',{skillId:'owner-signed',version:1,revision:1,enabled:true})).toEqual({enabled:true})
 }finally{
  detach?.();await ctx.fiber.dispose()
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome
  rmSync(home,{recursive:true,force:true})
 }
},15_000)
