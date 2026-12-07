import type {Context} from '@deepseek-ai/cordis'
import {TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import {installOpsUiHost,type OpsUiHost} from './host.ts'
import {fail,fields,id,revision,text,uiNamespace} from './contract.ts'
import {modes,type PolicyMode} from './policy.ts'
export const name='clusclaw-ops-ui'
export const inject=['clusclawDb','opsMcp','agents','sessions','sessionController','sessionQuery','workspaceRegistry','agentDefaultModel','typert']
const pkg='@clusclaw/plugin-ops-ui',codec={mode:'src-json'} as const
const methods=['state','openAssistant','stagePolicy','control','submitFollowup'] as const

declare module '@deepseek-ai/cordis' { interface Context {
 cluskitUi:OpsUiHost
 cluskitUiRemote:OpsUiRemote
}}
export class OpsUiRemote extends TypertRemoteService{
 static inject=['cluskitUi','typert']
 constructor(ctx:Context){super(ctx,'cluskitUiRemote',{namespace:uiNamespace})}
 private owner(){if(this.ctx.invocation?.peer.principal.kind!=='owner')return fail('ops_ui_owner_required');return this.ctx.cluskitUi}
 state(input:unknown){const h=this.owner(),q=fields(input,'sessionId');return h.service.state(q.sessionId===undefined?undefined:id(q.sessionId))}
 openAssistant(input:unknown){const h=this.owner();fields(input);return h.openAssistant()}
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
}
export async function apply(ctx:Context){
 ctx.provide('cluskitUi',installOpsUiHost(ctx))
 ctx.typert.register({package:pkg,face:'host',schemas:[],model:{objects:[],services:[],events:[]},invocations:methods.map(method=>({
  id:pkg+'#'+uiNamespace+'/'+method,service:'cluskitUiRemote',namespace:uiNamespace,method,invocation:{kind:'direct'},
  parameters:[{name:'request',wire:'request',source:'json',codec}],result:codec,
 }))})
 await ctx.plugin(OpsUiRemote)
}
