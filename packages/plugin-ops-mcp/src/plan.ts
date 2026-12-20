import {CLUSTER_MAX_TARGETS,TEXT_OUTPUT_MAX_BYTES} from '@cluskit/plugin-ops-store'
import {canonical,fail,object} from './security.ts'

export type PlanJson = string | number | boolean | null | PlanJson[] | {[key:string]:PlanJson}
export type PlanArgs = {[key:string]:PlanJson}
export interface PlanTool { toolName:string; toolDigest:string; argsTemplate:PlanArgs }
export interface McpPlan extends PlanTool {
 connectionId:string
 statusTool?:PlanTool
 resultMapping:'cluskit2'|'model'
}
export type PlanPurpose='discovery'|'nhc'|'benchmark'
const exact=(o:Record<string,unknown>,keys:readonly string[])=>Object.keys(o).every(key=>keys.includes(key))
const identifier=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,249}$/u.test(s)
const sha=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{64}$/u.test(s)
const unsafeKeys=/^(?:__proto__|prototype|constructor|authorization|password|passphrase|secret|token|api[_-]?key|private[_-]?key)$/iu
const variables=new Set(['targets','targetsCsv','nodeset','ipRange','bmcRange','requestKey','jobId','benchmarkArgs'])
function json(v:unknown,depth=0):PlanJson{
 if(depth>12)throw Error('mcp_plan_arguments_too_large')
 if(v===null||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v))return v
 if(typeof v==='string'){if(v.length>TEXT_OUTPUT_MAX_BYTES||v.includes('\0'))throw Error('mcp_plan_arguments_too_large');return v}
 if(Array.isArray(v)){
  if(v.length>CLUSTER_MAX_TARGETS)throw Error('mcp_plan_arguments_too_large')
  return v.map(i=>json(i,depth+1))
 }
 if(!object(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))return fail('invalid_mcp_plan_arguments')
 const fields=Object.entries(v)
 if(fields.length>128||fields.some(([k])=>!k||k.length>128||unsafeKeys.test(k)))fail('invalid_mcp_plan_arguments')
 if(Object.hasOwn(v,'$cluskit')&&(fields.length!==1||typeof v.$cluskit!=='string'||!variables.has(v.$cluskit)))fail('invalid_mcp_plan_variable')
 return Object.fromEntries(fields.map(([k,value])=>[k,json(value,depth+1)]))
}
function args(v:unknown){
 const q=json(v)
 if(!object(q)||Object.hasOwn(q,'$cluskit')||Buffer.byteLength(canonical(q))>TEXT_OUTPUT_MAX_BYTES*2)return fail('invalid_mcp_plan_arguments')
 return q as PlanArgs
}
function tool(v:unknown):PlanTool{
 if(!object(v)||!exact(v,['toolName','toolDigest','argsTemplate'])||!identifier(v.toolName)||v.toolName.length>128||!sha(v.toolDigest))return fail('invalid_mcp_plan_tool')
 return {toolName:v.toolName,toolDigest:v.toolDigest,argsTemplate:args(v.argsTemplate)}
}
export function mcpPlan(v:unknown):McpPlan{
 if(!object(v)||!exact(v,['connectionId','toolName','toolDigest','argsTemplate','statusTool','resultMapping'])||
  !identifier(v.connectionId)||v.resultMapping!=='cluskit2'&&v.resultMapping!=='model')return fail('invalid_mcp_plan')
 return {connectionId:v.connectionId,...tool({toolName:v.toolName,toolDigest:v.toolDigest,argsTemplate:v.argsTemplate}),
  resultMapping:v.resultMapping,...v.statusTool===undefined?{}:{statusTool:tool(v.statusTool)}}
}
export function renderPlanArgs(template:PlanArgs,bindings:Readonly<Record<string,PlanJson|undefined>>):PlanArgs{
 const expand=(value:PlanJson):PlanJson=>{
  if(Array.isArray(value))return value.map(expand)
  if(!object(value))return value
  if(Object.hasOwn(value,'$cluskit')){
   const key=value.$cluskit
   if(typeof key!=='string'||!Object.hasOwn(bindings,key)||bindings[key]===undefined)return fail('mcp_plan_variable_unavailable')
   return structuredClone(bindings[key]!)
  }
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,expand(v)]))
 }
 return args(expand(args(template)))
}
