import type {Context} from '@deepseek-ai/cordis'
import {resolveUiChangeBus} from '../ui-change-bus.ts'

export function notifyBenchmarkChanged(ctx:Context,input:{sessionIds?:string[];taskIds?:string[]}={}){
 resolveUiChangeBus(ctx).emit({
  domains:['benchmark'],
  ...(input.sessionIds?{sessionIds:input.sessionIds}:{}),
  ...(input.taskIds?{taskIds:input.taskIds}:{}),
 })
}

export function executeBenchmarkCommand<T>(ctx:Context,fn:()=>T,meta:{sessionId?:string;taskId?:string}={}):T{
 const res=fn()
 notifyBenchmarkChanged(ctx,{
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}

export async function executeBenchmarkCommandAsync<T>(ctx:Context,fn:()=>Promise<T>,meta:{sessionId?:string;taskId?:string}={}):Promise<T>{
 const res=await fn()
 notifyBenchmarkChanged(ctx,{
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}
