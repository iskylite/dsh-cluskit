import type {Context} from '@deepseek-ai/cordis'
import {resolveUiChangeBus,type UiChangeDomain} from '../ui-change-bus.ts'

export function notifyGeneralChanged(
 ctx:Context,
 input:{domains?:UiChangeDomain[];sessionIds?:string[];taskIds?:string[]}={},
){
 resolveUiChangeBus(ctx).emit({
  domains:input.domains?.length?input.domains:['general'],
  ...(input.sessionIds?{sessionIds:input.sessionIds}:{}),
  ...(input.taskIds?{taskIds:input.taskIds}:{}),
 })
}

export function executeGeneralCommand<T>(
 ctx:Context,
 fn:()=>T,
 meta:{domains?:UiChangeDomain[];sessionId?:string;taskId?:string}={},
):T{
 const res=fn()
 notifyGeneralChanged(ctx,{
  ...(meta.domains?{domains:meta.domains}:{}),
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}

export async function executeGeneralCommandAsync<T>(
 ctx:Context,
 fn:()=>Promise<T>,
 meta:{domains?:UiChangeDomain[];sessionId?:string;taskId?:string}={},
):Promise<T>{
 const res=await fn()
 notifyGeneralChanged(ctx,{
  ...(meta.domains?{domains:meta.domains}:{}),
  ...(meta.sessionId?{sessionIds:[meta.sessionId]}:{}),
  ...(meta.taskId?{taskIds:[meta.taskId]}:{}),
 })
 return res
}
