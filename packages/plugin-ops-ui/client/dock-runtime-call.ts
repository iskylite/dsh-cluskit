import type {RuntimeCall} from './runtime-task.tsx'

const reads=new Set<Parameters<RuntimeCall>[0]>(['runtimeTask','previewRuntimeChildWait','assistantActions','runtimeChildReconfirmation','assistantStreams'])

/** Owner writes can commit even when their response is lost. Invalidate the
 * enclosing task overview after either outcome, while retaining the mounted
 * form and its exact request. Read polling does not invalidate itself. */
export function runtimeDockCall(call:RuntimeCall,refresh:()=>void,pending:(change:1|-1)=>void):RuntimeCall {
 return async<T,>(method:Parameters<RuntimeCall>[0],request:object,signal?:AbortSignal):Promise<T>=>{
  const write=!reads.has(method)
  if(write)pending(1)
  try{return await call<T>(method,request,signal)}
  finally{if(write){if(!signal?.aborted)refresh();pending(-1)}}
 }
}
