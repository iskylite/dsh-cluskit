import type {Context} from '@deepseek-ai/cordis'
import {resolveUiChangeBus} from '../ui-change-bus.ts'

export function notifyDeliveryChanged(ctx:Context,input:{sessionIds?:string[];taskIds?:string[]}={}){
 resolveUiChangeBus(ctx).emit({
  domains:['delivery','configuration'],
  ...(input.sessionIds?{sessionIds:input.sessionIds}:{}),
  ...(input.taskIds?{taskIds:input.taskIds}:{}),
 })
}

export function executeDirectMonitorAsset(ctx:Context,input:{objectRef:string;requestKey:string;reason:string}){
 const res=ctx.cluskitOps.configTemplates.directMonitorLatest(input.objectRef,input.requestKey,input.reason)
 notifyDeliveryChanged(ctx)
 return res
}

export function executePromoteIdentity(ctx:Context,input:{objectRef:string}){
 const res=ctx.cluskitOps.configTemplates.promotePendingIdentity(input.objectRef)
 notifyDeliveryChanged(ctx)
 return res
}

export function executeDeliveryCommand<T>(ctx:Context,fn:()=>T,meta:{sessionId?:string;taskId?:string}={}):T{
 const res=fn()
 notifyDeliveryChanged(ctx,{
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}
