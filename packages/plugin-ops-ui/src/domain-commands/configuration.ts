import type {Context} from '@deepseek-ai/cordis'
import {applyLedgerFieldPatchIn,readLedgerFieldStateIn,type LedgerFieldKey} from '../assistant-intake.ts'
import {assertAssistant} from '../policy.ts'
import {resolveUiChangeBus} from '../ui-change-bus.ts'

export function notifyConfigurationChanged(ctx:Context,input:{sessionIds?:string[];taskIds?:string[]}={}){
 resolveUiChangeBus(ctx).emit({
  domains:['configuration'],
  ...(input.sessionIds?{sessionIds:input.sessionIds}:{}),
  ...(input.taskIds?{taskIds:input.taskIds}:{}),
 })
}

export function executeSaveLedgerFields(
 ctx:Context,
 input:{
  sessionId:string
  objectRef:string
  patch:Partial<Record<LedgerFieldKey,string>>
  reason:string
  source:'ledger_tab'|'conversation_card'
 },
){
 const res=ctx.cluskitDb.writeTx(tx=>{
  assertAssistant(tx,input.sessionId)
  const result=applyLedgerFieldPatchIn(tx,input.objectRef,input.patch,{reason:input.reason,source:input.source})
  return {...result,node:readLedgerFieldStateIn(tx,input.objectRef).current}
 })
 notifyConfigurationChanged(ctx,{sessionIds:[input.sessionId]})
 return res
}

export function executeConfigCommand<T>(ctx:Context,fn:()=>T,sessionId?:string):T{
 const res=fn()
 notifyConfigurationChanged(ctx,sessionId?{sessionIds:[sessionId]}:{})
 return res
}

export async function executeConfigCommandAsync<T>(ctx:Context,fn:()=>Promise<T>,sessionId?:string):Promise<T>{
 const res=await fn()
 notifyConfigurationChanged(ctx,sessionId?{sessionIds:[sessionId]}:{})
 return res
}
