import type {Context} from '@deepseek-ai/cordis'
import type {Agent,CreateAgentOptions} from '@deepseek-ai/dsh-agent'
import type {ToolDefinition,ToolRegistry} from '@deepseek-ai/dsh-tools'
import type {OpsStore} from '@cluskit/plugin-ops-store'

type ToolScope = Parameters<ToolRegistry['get']>[1]

/** Native navigation classification for an already registered execution.
 * This is display metadata only. Run/epoch fences still decide every send;
 * neither the name nor this origin grants any execution or history access. */
export function internalSessionMeta(store:Pick<OpsStore,'runtime'|'router'>,executionSessionId:string,cwd:string):NonNullable<CreateAgentOptions['meta']>{
 const worker=store.runtime?.identity(executionSessionId),router=store.router?.identity(executionSessionId)
 if(!worker&&!router||worker&&worker.executionSessionId!==executionSessionId||router&&router.executionSessionId!==executionSessionId)
  throw Error('internal_session_identity_required')
 return {cwd,origin:'side'}
}

/**
 * Isolate an internal Router/Worker Agent's tool root and prompt surface so
 * child-scope or host injections (such as `@deepseek-ai/dsh-cua`'s
 * `cua_run_code` and `computer-use:*` prompt sections) can never enter its
 * model envelope.
 */
export function isolateAgentSurface(agentCtx:Context,agent:Agent,allowed:ReadonlySet<string>){
 agentCtx.tools.restrict({allow:[]})
 const own=new Map<string,ToolDefinition>()
 const included=new Set<Pick<ToolRegistry,'get'|'getAll'>>()
 const root:ToolRegistry={
  register(tool){
   if(!allowed.has(tool.name))return ()=>{}
   if(own.has(tool.name))throw Error(`duplicate_isolated_tool:${tool.name}`)
   own.set(tool.name,tool)
   return ()=>{if(own.get(tool.name)===tool)own.delete(tool.name)}
  },
  include(registry){
   included.add(registry)
   return ()=>{included.delete(registry)}
  },
  get(name,scope?:ToolScope){
   if(scope!==agent||!allowed.has(name))return undefined
   const local=own.get(name)
   if(local)return local
   for(const source of included){const hit=source.get(name,scope);if(hit)return hit}
   return undefined
  },
  getAll(scope?:ToolScope){
   if(scope!==agent)return []
   const entries=new Map<string,ToolDefinition>()
   for(const [name,tool]of own)entries.set(name,tool)
   for(const source of included)for(const tool of source.getAll(scope)){
    if(allowed.has(tool.name)&&!entries.has(tool.name))entries.set(tool.name,tool)
   }
   return [...entries.values()]
  },
 }
 agentCtx.tools.setRoot(root)
 agentCtx.on('system-prompt/assemble',async(_assembly,_context,next)=>{
  const assembled=await next()
  return {...assembled,sections:assembled.sections.filter(section=>!section.name.startsWith('computer-use:'))}
 })
}
