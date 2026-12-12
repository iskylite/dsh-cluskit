import type {Context} from '@deepseek-ai/cordis'
import type {BenchmarkDraftPort} from './benchmark-draft.ts'
import {installAssistantRouter} from './assistant-router.ts'
import {installAssistantWorkers} from './assistant-workers.ts'

/** The same executors as the embedded host, without a display-session writer. */
export function installAssistantCognition(ctx:Context,benchmarkDraftPort?:BenchmarkDraftPort){
 if(ctx.cluskitDb.controlPlane?.role!=='daemon'||!ctx.cluskitDb.router||!ctx.cluskitDb.runtime||!ctx.get('rsiEval'))throw Error('daemon_cognition_authority_required')
 // There is deliberately no sessionController here. The UI owns native root
 // projection; Router/Worker results remain in the durable outbox while offline.
 const router=installAssistantRouter(ctx,{project:async()=>{},...benchmarkDraftPort?{benchmarkDraftPort}:{}})
 const workers=installAssistantWorkers(ctx)
 let stopping:Promise<void>|undefined
 return {router,workers,stop(){return stopping??=Promise.allSettled([router.close(),workers.close()]).then(results=>{const failed=results.find(r=>r.status==='rejected');if(failed?.status==='rejected')throw failed.reason})}}
}
