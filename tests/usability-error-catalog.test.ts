import {describe,expect,it} from 'vitest'
import {lookupOpsError,formatOpsError,findOpsError} from '../packages/plugin-ops-store/src/error-catalog.ts'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {runInNewContext} from 'node:vm'
import {opsFailureMessage,mountOpsTurnError} from '../packages/plugin-ops-ui/client/ops-error-view.tsx'
const codes='receipt_archive_failed CONNECTION_CLOSED REQUEST_TIMEOUT ssh_transport_failed ssh_transport_failed:ECONNRESET ssh_host_key_untrusted ssh_jump_forward_failed remote_command_failed transport_closed outcome_unknown MCP_INVALID_ARGUMENTS MCP_TOOL_ERROR MCP_INVALID_RESULT tool_not_authorized schema_drift_revoked connection_requires_sync native_managed_tool_history_unverifiable native_managed_tool_grant_changed native_managed_tool_history_hidden_in_checkpoint ops_model_policy_not_enabled ops_context_budget_exceeded ops_context_not_exactly_admitted attachment_budget_unbounded unknown_output_reservation inherited_private_context_blocked private_session_auxiliary_request_blocked ops_physical_wire_unavailable assistant_already_bound reserved_tool mcp_dynamic_read_requires_fixed_child mcp_known_destructive_cannot_be_read mcp_known_destructive_risk_required invalid_manual_mcp_target_mapping invalid_manual_mcp_binding invalid_mcp_semantic_review action_provider_identity_unavailable manual_mcp_capability_unverified'.split(' ')
describe('运维错误词表',()=>{
 it.each(codes)('%s has a Chinese title, explanation and next action',code=>{
  const entry=lookupOpsError(code);expect(entry).toMatchObject({title:expect.stringMatching(/\p{Script=Han}/u),cause:expect.stringMatching(/\p{Script=Han}/u),action:expect.stringMatching(/\p{Script=Han}/u)})
 })
 it('preserves the audit key and one actual retry, without implying a replay after send',()=>{
  const callId='146800d7-a565-4aeb-9948-6ac0d8406a68'
  const formatted=formatOpsError('ssh_transport_failed:ECONNRESET',{callId,detail:'目标机 (target) · host=g6:22 · code=ECONNRESET · level=client-socket · read ECONNRESET',connectionName:'集群',toolName:'inspect_nodes',retried:true})
  expect(formatted).toContain('「集群 / inspect_nodes」');expect(formatted).toContain('对端重置了连接')
  expect(formatted).toContain('发送前重连 1 次');expect(formatted.endsWith('(call '+callId+')')).toBe(true)
  expect(opsFailureMessage(formatted)).toBe(formatted)
  expect(opsFailureMessage('ssh_transport_failed:ECONNRESET password=unredacted')).not.toContain('unredacted')
  expect(lookupOpsError('ssh_transport_failed:constructor')?.cause).toBe(lookupOpsError('ssh_transport_failed')?.cause)
  expect(lookupOpsError('__proto__')).toBeUndefined()
  expect(opsFailureMessage('ACCOUNT_SIGNED_OUT')).toBeUndefined();expect(findOpsError('ssh_transport_failed_forged')).toBeUndefined()
 })

 it('shadows one native keyed row while mounted, delegates non-ops errors, and unregisters cleanly',()=>{
  // Exercise the shipped, pinned browser SlotCore; the public entries() ledger
  // and the actual renderer's elected entriesOfSlot() have different semantics.
  type Result={type:unknown;props:Record<string,unknown>}
  type View=(props:{node:{data:{message:string;code:string}}})=>Result|null
  type Entry={component:View;options:{key?:string;priority?:number}}
  type Core={register(options:object,component:unknown):()=>void;entries(key:string):Entry[];entriesOfSlot(key:string):Entry[]}
  type Face={factory(require:NodeRequire):{SlotCore:new()=>Core}}
  const require=createRequire(new URL('../packages/plugin-ops-ui/package.json',import.meta.url))
  const faces:Face[]=[]
  runInNewContext(readFileSync(require.resolve('@deepseek-ai/dsh-client-ui-slots/client'),'utf8'),{
   queueMicrotask,window:{__ModuleLoader__:{load:(face:Face)=>faces.push(face)}}
  })
  const core=new (faces[0]!.factory(require).SlotCore)(), slot='conversation.chat.node'
  const stock=()=>null
  core.register({name:'root',children:{[slot]:{kind:'keyed',scope:'session'}}},()=>null)
  core.register({name:slot,key:'turn-error',locale:'chat'},stock)
  const dispose=mountOpsTurnError({inject:(_key:string,mount:()=>unknown)=>mount(),register:core.register.bind(core),entries:core.entries.bind(core)} as unknown as Parameters<typeof mountOpsTurnError>[0])
  const row=core.entriesOfSlot(slot)[0]!.component
  const generic={node:{data:{message:'account signed out',code:'ACCOUNT_SIGNED_OUT'}}}
  expect(row(generic)).toMatchObject({type:stock,props:{node:generic.node}})
  const localized=row({node:{data:{message:'upstream failure',code:'connection_requires_sync'}}})
  expect(localized?.props).toMatchObject({'data-cluskit-session-ui':true,role:'status'})
  expect(JSON.stringify(localized)).toContain('同步工具目录')
  dispose()
  expect(core.entriesOfSlot(slot)[0]?.component).toBe(stock)
 })
})
