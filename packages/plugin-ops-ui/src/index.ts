import type {Context} from '@deepseek-ai/cordis'
import {TypertRemoteService,type InvocationDescriptor} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {installOpsUiHost,type OpsUiHost} from './host.ts'
import {fail,fields,id,revision,text,uiNamespace} from './contract.ts'
import {installMcpPlanning} from './mcp-planning.ts'
import {installOpsCards} from './cards.ts'
import {installPolicySettings} from './settings-policy.ts'
import {settingsBackupInvocations,registerSettingsBackup} from './settings-backup.ts'
import {DockDataService} from './dock-data.ts'
import {installDesktopLifecycle} from './desktop-lifecycle.ts'
import {modes,type PolicyMode} from './policy.ts'
import {installOpsContextPressureProjection} from './context-pressure-projection.ts'
export const name='cluskit-ops-ui'
export const inject=['cluskitDb','opsMcp','agents','sessions','sessionController','sessionQuery','sessionProjections','workspaceRegistry','agentDefaultModel','cluskitOps','cluskitLedger','rsiEval','actionCards','llm','typert']
const pkg='@cluskit/plugin-ops-ui',codec={mode:'src-json'} as const
const methods=['state','openAssistant','rebindAssistant','stagePolicy','control','submitFollowup','dockOverview','dockOperations','dockPoll','dockCoverage','dockReceipts','dockTopology','dockRevision','dockOriginal','cardView','offerCard','cardSources','actCard','dockChart','policySettings','savePolicySettings','probePolicySettings'] as const

declare module '@deepseek-ai/cordis' { interface Context {
 cluskitUi:OpsUiHost&{policySettings:ReturnType<typeof installPolicySettings>;dock:DockDataService;cards?:ReturnType<typeof installOpsCards>}
 cluskitUiRemote:OpsUiRemote
}}
const dockTarget=(q:Record<string,unknown>)=>({sessionId:id(q.sessionId),taskId:id(q.taskId)})
export class OpsUiRemote extends TypertRemoteService{
 static inject=['cluskitUi','typert']
 constructor(ctx:Context){super(ctx,'cluskitUiRemote',{namespace:uiNamespace})}
 private owner(){if(this.ctx.invocation?.peer.principal.kind!=='owner')return fail('ops_ui_owner_required');return this.ctx.cluskitUi}
 policySettings(input:unknown){return this.owner().policySettings.get(input,this.ctx.invocation?.signal)}
 savePolicySettings(input:unknown){return this.owner().policySettings.save(input,this.ctx.invocation?.signal)}
 probePolicySettings(input:unknown){return this.owner().policySettings.probe(input,this.ctx.invocation?.signal)}
 state(input:unknown){const h=this.owner(),q=fields(input,'sessionId');return h.service.state(q.sessionId===undefined?undefined:id(q.sessionId))}
 openAssistant(input:unknown){const h=this.owner();fields(input);return h.openAssistant()}
 rebindAssistant(input:unknown){const h=this.owner(),q=fields(input,'expectedSessionId');return h.rebindAssistant(id(q.expectedSessionId))}
 stagePolicy(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','mode','expectedRevision')
  if(!modes.includes(q.mode as PolicyMode))return fail('invalid_assistant_policy')
  return h.service.stage(id(q.sessionId),q.mode as PolicyMode,revision(q.expectedRevision,0))
 }
 control(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','taskId','intent','expectedControlRevision','reason')
  if(q.intent!=='run'&&q.intent!=='pause'&&q.intent!=='stop')return fail('invalid_ops_ui_request')
  const sessionId=id(q.sessionId)
  const r=h.service.control({sessionId,taskId:id(q.taskId),intent:q.intent,expectedControlRevision:revision(q.expectedControlRevision),reason:text(q.reason,512)})
  if(q.intent==='run')h.wakeFollowup(sessionId)
  return r
 }
 submitFollowup(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','taskId','expectedControlRevision','expectedRevision','requestKey','content','materialIds')
  const raw=q.materialIds??[]
  if(!Array.isArray(raw)||raw.length>4)return fail('invalid_ops_ui_request')
  const materialIds=raw.map(id)
  if(new Set(materialIds).size!==materialIds.length)return fail('invalid_ops_ui_request')
  const sessionId=id(q.sessionId),r=h.service.submitFollowup({sessionId,taskId:id(q.taskId),expectedControlRevision:revision(q.expectedControlRevision),
   expectedRevision:revision(q.expectedRevision),requestKey:id(q.requestKey),content:text(q.content),materialIds})
  if(r.state==='queued')h.wakeFollowup(sessionId)
  return r
 }
 cardView(input:unknown){return (this.owner().cards??fail('ops_cards_unavailable')).view(input)}
 cardSources(input:unknown){return (this.owner().cards??fail('ops_cards_unavailable')).sources(input)}
 dockChart(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','taskId','operationId')
  return h.dock.chart({...dockTarget(q),...q.operationId===undefined?{}:{operationId:id(q.operationId)}},this.ctx.invocation?.signal)
 }
 actCard(input:unknown){return (this.owner().cards??fail('ops_cards_unavailable')).act(input)}
 offerCard(input:unknown){return (this.owner().cards??fail('ops_cards_unavailable')).offer(input)}
 dockOverview(input:unknown){const h=this.owner();return h.dock.overview(dockTarget(fields(input,'sessionId','taskId')))}
 dockOperations(input:unknown){const h=this.owner();return h.dock.operations(dockTarget(fields(input,'sessionId','taskId')))}
 dockCoverage(input:unknown){const h=this.owner();return h.dock.coverage(dockTarget(fields(input,'sessionId','taskId')))}
 dockReceipts(input:unknown){const h=this.owner();return h.dock.receipts(dockTarget(fields(input,'sessionId','taskId')))}
 dockRevision(input:unknown){const h=this.owner();return h.dock.revision(dockTarget(fields(input,'sessionId','taskId')))}
 dockOriginal(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','taskId','resultId')
  return h.dock.original({...dockTarget(q),resultId:id(q.resultId)})
 }
 dockPoll(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','taskId','operationId','sinceSeq')
  return h.dock.poll({...dockTarget(q),operationId:id(q.operationId),...q.sinceSeq===undefined?{}:{sinceSeq:revision(q.sinceSeq,0)}},this.ctx.invocation?.signal)
 }
 dockTopology(input:unknown){
  const h=this.owner(),q=fields(input,'sessionId','filterState','cursor','limit')
  return h.dock.topology({sessionId:id(q.sessionId),...q.filterState===undefined?{}:{filterState:id(q.filterState)},
   ...q.cursor===undefined?{}:{cursor:id(q.cursor)},...q.limit===undefined?{}:{limit:revision(q.limit)}})
 }
}
export async function apply(ctx:Context){
 await installOpsContextPressureProjection(ctx)
 const cards=ctx.get('actionCards')?installOpsCards(ctx):undefined
 if(ctx.get('opsMcp')&&ctx.get('cluskitLedger'))installMcpPlanning(ctx,cards)
 const host=installOpsUiHost(ctx)
 installDesktopLifecycle(ctx,host)
 ctx.provide('cluskitUi',{...host,policySettings:installPolicySettings(ctx),...(cards?{cards}:{}),dock:new DockDataService(ctx.cluskitDb,ctx.get('cluskitOps'),ctx.get('cluskitLedger')?.topology)})
 ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:[...settingsBackupInvocations,...methods.map((method):InvocationDescriptor=>({
  id:pkg+'#'+uiNamespace+'/'+method,service:'cluskitUiRemote',namespace:uiNamespace,method,invocation:{kind:'direct'},
  parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec,
 }))]})
 await registerSettingsBackup(ctx)
 await ctx.plugin(OpsUiRemote)
}
