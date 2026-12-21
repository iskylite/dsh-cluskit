import type {Context} from '@deepseek-ai/cordis'
import {resolveUiChangeBus} from '../ui-change-bus.ts'

export function notifyIncidentChanged(ctx:Context,input:{sessionIds?:string[];taskIds?:string[]}={}){
 resolveUiChangeBus(ctx).emit({
  domains:['incident'],
  ...(input.sessionIds?{sessionIds:input.sessionIds}:{}),
  ...(input.taskIds?{taskIds:input.taskIds}:{}),
 })
}

export function executeIncidentCommand<T>(ctx:Context,fn:()=>T,meta:{sessionId?:string;taskId?:string}={}):T{
 const res=fn()
 notifyIncidentChanged(ctx,{
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}
