import type {CreateAgentOptions} from '@deepseek-ai/dsh-agent'
import type {OpsStore} from '@cluskit/plugin-ops-store'

/** Native navigation classification for an already registered execution.
 * This is display metadata only. Run/epoch fences still decide every send;
 * neither the name nor this origin grants any execution or history access. */
export function internalSessionMeta(store:Pick<OpsStore,'runtime'|'router'>,executionSessionId:string,cwd:string):NonNullable<CreateAgentOptions['meta']>{
 const worker=store.runtime?.identity(executionSessionId),router=store.router?.identity(executionSessionId)
 if(!worker&&!router||worker&&worker.executionSessionId!==executionSessionId||router&&router.executionSessionId!==executionSessionId)
  throw Error('internal_session_identity_required')
 return {cwd,origin:'side'}
}
