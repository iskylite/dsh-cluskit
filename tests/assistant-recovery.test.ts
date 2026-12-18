import {readFileSync} from 'node:fs'
import {reviewScope} from '../packages/plugin-ops-ui/client/card-review.ts'
import {RecoveryGate} from '../packages/plugin-ops-ui/client/assistant-recovery-pane.tsx'
import type {Snapshot} from '../packages/plugin-ops-ui/client/model.ts'
import {expect,it,vi} from 'vitest'
import {AssistantRecoveryRequests,type AssistantRecoveryCall} from '../packages/plugin-ops-ui/client/assistant-recovery.tsx'
const preview={previewDigest:'a'.repeat(64),expectedGeneration:1,expectedBindingRevision:1,expectedPolicyRevision:1,inputIds:['input']}
const complete={state:'settled',outcome:'completed'}
it('reconciles a lost owner acknowledgement with the original frozen body/key, excluding display-only fields',async()=>{
 const requests:{method:string;request:object}[]=[],key=vi.fn(()=> 'owner-action-1')
 let loseReceipt=true
 const call:AssistantRecoveryCall=async(method,request)=>{
  requests.push({method,request:structuredClone(request)})
  if(method==='routerControlPreview')return {...request,...preview} as any
  if(method==='routerControlReceipt'&&requests.length===3)throw Error('read acknowledgement lost')
  if(loseReceipt){loseReceipt=false;throw Error('receipt lost after durable reconciliation')}
  return {...request,...complete,kind:'resolve_unknown'} as any
 }
 const actions=new AssistantRecoveryRequests('assistant',call,()=>true,key),attempt={attemptId:'attempt-1',batchId:'batch-1',createdAt:123,state:'dispatch_unknown'}
 await expect(actions.reconcile(attempt)).rejects.toThrow('receipt lost')
 await expect(actions.reconcile(attempt)).rejects.toThrow('read acknowledgement lost')
 await expect(actions.reconcile(attempt)).resolves.toBe(true)
 const writes=requests.filter(r=>r.method==='resolveRouterAttempt')
 expect(writes).toHaveLength(1);expect(key).toHaveBeenCalledTimes(1)
 expect(requests.filter(r=>r.method==='routerControlPreview')).toHaveLength(1)
 expect(writes[0]!.request).toMatchObject({sessionId:'assistant',attemptId:'attempt-1',batchId:'batch-1',requestKey:'owner-action-1',...preview})
 expect(Object.keys(writes[0]!.request)).not.toContain('createdAt');expect(Object.keys(writes[0]!.request)).not.toContain('state')
})
it('coalesces clicks and never dispatches model retry as part of resolving an unknown attempt',async()=>{
 let done!:()=>void
 const calls:string[]=[],call:AssistantRecoveryCall=async(method,request)=>{calls.push(method);if(method==='routerControlPreview')return {...request,...preview} as any;if(method==='resolveRouterAttempt')await new Promise<void>(ok=>{done=ok});return {...request,...complete,kind:method==='retryAssistant'?'retry':'resolve_unknown'} as any}
 const actions=new AssistantRecoveryRequests('assistant',call,()=>true,()=> 'owner-action'),first=actions.reconcile({attemptId:'unknown',batchId:'batch'})
 await expect(actions.reconcile({attemptId:'unknown',batchId:'batch'})).resolves.toBe(false);await expect(actions.retry()).resolves.toBe(false)
 expect(calls).toEqual(['routerControlPreview','resolveRouterAttempt']);done();await expect(first).resolves.toBe(true)
 expect(calls).not.toContain('retryAssistant');await expect(actions.retry()).resolves.toBe(true)
 expect(calls).toEqual(['routerControlPreview','resolveRouterAttempt','routerControlPreview','retryAssistant'])
})
it('sends no commands while disabled and rejects the same attempt changing its batch',async()=>{
 let enabled=false
 const calls:{method:string;request:object}[]=[],call:AssistantRecoveryCall=async(method,request)=>{calls.push({method,request});return {...request,...method==='routerControlPreview'?preview:{...complete,kind:'resolve_unknown'}} as any}
 const actions=new AssistantRecoveryRequests('assistant',call,()=>enabled,()=> 'stable-key')
 await expect(actions.reconcile({attemptId:'attempt',batchId:'batch'})).resolves.toBe(false);await expect(actions.retry()).resolves.toBe(false);expect(calls).toEqual([])
 enabled=true;await actions.reconcile({attemptId:'attempt',batchId:'batch'})
 await expect(actions.reconcile({attemptId:'attempt',batchId:'different-batch'})).rejects.toThrow('assistant_reconcile_identity_conflict')
 expect(calls).toHaveLength(2)
})
it('keeps queued distinct from completed and reads the original receipt before a subsequent explicit retry',async()=>{
 const calls:string[]=[],key=vi.fn(()=> 'retry-key')
 let settled=false
 const call:AssistantRecoveryCall=async(method,request)=>{calls.push(method);if(method==='routerControlPreview')return {...request,...preview} as any;return {...request,kind:'retry',...settled?complete:{state:'queued'}} as any}
 const actions=new AssistantRecoveryRequests('assistant',call,()=>true,key)
 await expect(actions.retry()).resolves.toBe(false);expect(actions.state).toBe('queued')
 await expect(actions.retry()).resolves.toBe(false);settled=true
 await expect(actions.retry()).resolves.toBe(true)
 expect(calls).toEqual(['routerControlPreview','retryAssistant','routerControlReceipt','routerControlReceipt']);expect(key).toHaveBeenCalledTimes(1)
})

it('uses a fresh preview only after a definitive rejection and a new explicit click, retaining unknown requests',async()=>{
 const calls:{method:string;request:Record<string,unknown>}[]=[],key=vi.fn().mockReturnValueOnce('rejected-key').mockReturnValueOnce('fresh-key')
 let reject=true
 const call:AssistantRecoveryCall=async(method,request)=>{
  calls.push({method,request:structuredClone(request) as Record<string,unknown>})
  if(method==='routerControlPreview')return {...request,...preview} as any
  if(reject)return {...request,kind:'retry',state:'settled',outcome:'rejected',error:'router_command_preview_stale'} as any
  throw Error('transport receipt unknown')
 }
 const actions=new AssistantRecoveryRequests('assistant',call,()=>true,key)
 await expect(actions.retry()).rejects.toThrow('router_command_preview_stale')
 expect(actions.state).toBe('settled');expect(calls).toHaveLength(2)
 reject=false
 await expect(actions.retry()).rejects.toThrow('transport receipt unknown')
 expect(actions.state).toBe('idle')
 await expect(actions.retry()).rejects.toThrow('transport receipt unknown')
 expect(calls.filter(r=>r.method==='routerControlPreview')).toHaveLength(2)
 expect(calls.filter(r=>r.method==='retryAssistant').map(r=>r.request.requestKey)).toEqual(['rejected-key','fresh-key'])
 expect(key).toHaveBeenCalledTimes(2)
})
it('does not send after a preview was requested on a tab that has since closed',async()=>{
 let visible=true
 const calls:string[]=[],actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  calls.push(method)
  if(method==='routerControlPreview'){visible=false;return {...request,...preview} as any}
  return complete as any
 },()=>visible)
 await expect(actions.retry()).resolves.toBe(false)
 expect(calls).toEqual(['routerControlPreview'])
})

it('a lost receipt read never replays a write, even on an explicit click',async()=>{
 const calls:string[]=[],key=vi.fn(()=> 'original')
 const actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  calls.push(method)
  if(method==='routerControlPreview')return {...request,...preview} as any
  throw Error('transport_unknown')
 },()=>true,key)
 await expect(actions.retry()).rejects.toThrow('transport_unknown')
 await expect(actions.retry()).rejects.toThrow('transport_unknown')
 expect(calls).toEqual(['routerControlPreview','retryAssistant','routerControlReceipt'])
 expect(key).toHaveBeenCalledTimes(1)
})

it('requires the original preview and exact receipt identity, not merely a successful outcome',async()=>{
 let wrong=true
 const writes:string[]=[]
 const actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  if(method==='routerControlPreview')return {...request,...preview,...wrong?{attemptId:'other'}:{}} as any
  writes.push(method)
  return {...complete,kind:'resolve_unknown',requestKey:'different'} as any
 },()=>true,()=> 'original')
 const attempt={batchId:'b',attemptId:'a'}
 await expect(actions.reconcile(attempt)).rejects.toThrow('router_command_preview_stale')
 expect(writes).toEqual([])
 wrong=false
 await expect(actions.reconcile(attempt)).rejects.toThrow('router_receipt_mismatch')
 await expect(actions.check()).rejects.toThrow('router_receipt_mismatch')
 expect(writes).toEqual(['resolveRouterAttempt','routerControlReceipt'])
 expect(actions.outstanding).toBe('resolve_unknown')
})

it('binds an unassigned input to a live private session and keeps only its original key across tab changes',async()=>{
 const policy={mode:'staged_routing',router:null,worker:null,eval:null} as const
 const snap:Snapshot={phase:'ready',current:'assistant',data:{assistantSessionId:'assistant',assistantId:'ops',bindingRevision:1,
  pendingCount:0,items:[],recovery:{generation:1,quarantined:false},policy:{revision:1,active:policy,effectiveNext:policy}}}
 let mounted:string|undefined='assistant'
 const calls:{method:string;request:object}[]=[]
 const gate=new RecoveryGate(()=>snap,()=>mounted,async(method,request)=>{
  calls.push({method,request})
  if(method==='routerControlPreview')return {...request,...preview} as any
  if(method==='retryAssistant')throw Error('lost_ack')
  return {...request,kind:'retry',...complete} as any
 })
 const scope=reviewScope(snap,mounted,'assistant')!
 expect(gate.resolve({intent:'restored'})).toBeNull()
 expect(gate.open('assistant','foreign')).toBeNull()
 const first=gate.open('assistant',scope)!
 expect(Object.keys(first)).toEqual(['intent'])
 expect(gate.resolve({...first,taskId:'invented'})).toBeNull()
 const target=gate.resolve(first)!
 await expect(target.requests.retry(()=>false)).resolves.toBe(false)
 expect(calls).toEqual([])
 await expect(target.requests.retry()).rejects.toThrow('lost_ack')
 mounted='ordinary';gate.invalidate()
 expect(gate.resolve(first)).toBeNull()
 await expect(target.requests.check()).resolves.toBe(false)
 mounted='assistant'
 expect(gate.resolve(first)).toBeNull()
 const next=gate.resolve(gate.open('assistant',scope)!)!
 expect(next.requests).toBe(target.requests)
 expect(gate.outstanding(scope)).toBe(true)
 await expect(next.requests.check()).resolves.toBe(true)
 expect(calls.map(x=>x.method)).toEqual(['routerControlPreview','retryAssistant','routerControlReceipt'])
 expect(calls.at(-1)!.request).toEqual({sessionId:'assistant',requestKey:(calls[1]!.request as any).requestKey})
 expect(gate.outstanding(scope)).toBe(false)
 snap.data!.recovery.quarantined=true
 expect(gate.open('assistant',scope)).toBeNull()
})

it.each(['generation','binding','policy','guest','hidden','replaced'] as const)('blocks %s drift before submission',async mode=>{
 const policy={mode:'staged_routing',router:null,worker:null,eval:null} as const
 const snap:Snapshot={phase:'ready',current:'assistant',data:{assistantSessionId:'assistant',assistantId:'ops',bindingRevision:1,
  pendingCount:0,items:[],recovery:{generation:1,quarantined:false},policy:{revision:1,active:policy,effectiveNext:policy}}}
 const calls:string[]=[]
 let visible=true
 const gate:RecoveryGate=new RecoveryGate(()=>snap,()=>snap.current??undefined,async(method,request)=>{
  calls.push(method)
  if(mode==='guest')throw Error('ops_ui_owner_required')
  if(mode==='hidden')visible=false
  if(mode==='generation')snap.data!.recovery.generation++
  if(mode==='binding')snap.data!.bindingRevision=2
  if(mode==='policy')snap.data!.policy={...snap.data!.policy!,revision:2}
  if(mode==='replaced')gate.clear()
  return {...request,...preview} as any
 })
 const params=gate.open('assistant',reviewScope(snap,snap.current!,'assistant')!)!
 const target=gate.resolve(params)!
 const result=target.requests.retry(()=>visible&&gate.resolve(params)===target)
 if(mode==='guest'||mode==='policy')await expect(result).rejects.toThrow(mode==='guest'?'ops_ui_owner_required':'router_command_preview_stale')
 else await expect(result).resolves.toBe(false)
 expect(calls).toEqual(['routerControlPreview'])
 expect(target.requests.outstanding).toBeUndefined()
})

it('polls a queued command by its original key only, including a missing or mismatched receipt',async()=>{
 const calls:string[]=[],key=vi.fn(()=> 'only-original')
 const actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  calls.push(method)
  if(method==='routerControlPreview')return {...request,...preview} as any
  if(method==='retryAssistant')return {...request,kind:'retry',state:'queued'} as any
  if(calls.length===3)throw Error('router_command_not_found')
  return {...request,kind:calls.length===4?'resolve_unknown':'retry',...complete} as any
 },()=>true,key)
 await expect(actions.retry()).resolves.toBe(false)
 await expect(actions.check()).rejects.toThrow('router_command_not_found')
 await expect(actions.check()).rejects.toThrow('router_receipt_mismatch')
 await expect(actions.check()).resolves.toBe(true)
 await expect(actions.check()).resolves.toBe(false)
 expect(calls).toEqual(['routerControlPreview','retryAssistant','routerControlReceipt','routerControlReceipt','routerControlReceipt'])
 expect(key).toHaveBeenCalledTimes(1)
})

it('keeps task-list navigation read-only with separate detail, projection and locate actions',()=>{
 const source=readFileSync('packages/plugin-ops-ui/client/index.tsx','utf8')
 const activities=readFileSync('packages/plugin-ops-ui/client/assistant-activities.tsx','utf8')
 const section=source.slice(source.indexOf('function AssistantActivitiesSection('),source.indexOf('declare module'))
 expect(section).toContain('openTaskDetail(task,sessionId)')
 expect(section).toContain('cluskit-worker-projection')
 expect(section).toContain("call<TaskFlowView[]>('listTaskFlows'")
 expect(section).not.toMatch(/cluskit-activity-detail|setSelected|submitFollowup|admitAssistant/u)
 expect(source).toContain("window.addEventListener('cluskit-ui:task-locate',locate)")
 expect(source).toContain('locator.locate(task,null)')
 expect(activities).toContain('暂时无法打开右栏详情。')
 expect(activities).toContain('role="status"')
})

it('freezes only selected inputs across pages and rejects changed versions before issuing a command',async()=>{
 const selected=['a','z'].map(inputId=>({inputId,version:inputId+'1',text:'消息 '+inputId,blocked:false}))
 const calls:{method:string;request:object}[]=[]
 let stale=true
 const actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  calls.push({method,request})
  if(method==='routerControlPreview')return {...preview,...request,items:stale?[selected[0],{...selected[1],version:'z2'}]:selected} as any
  return {...request,...complete,kind:'retry'} as any
 },()=>true,()=> 'selection-key')
 await expect(actions.retry(()=>true,selected)).rejects.toThrow('router_command_preview_stale')
 expect(calls).toEqual([{method:'routerControlPreview',request:{sessionId:'assistant',kind:'retry',inputIds:['a','z']}}])
 stale=false
 await expect(actions.retry(()=>true,selected)).resolves.toBe(true)
 expect(calls.at(-1)).toEqual({method:'retryAssistant',request:{sessionId:'assistant',requestKey:'selection-key',...preview,inputIds:['a','z']}})
})

it('retries a specific input directly, blocks conflicting inputs while pending, and reconciles the original receipt',async()=>{
 const calls:{method:string;request:object}[]=[]
 let failFirst=true
 const actions=new AssistantRecoveryRequests('assistant',async(method,request)=>{
  calls.push({method,request:structuredClone(request)})
  if(method==='routerControlPreview')return {...preview,...request,items:[{inputId:'m1',version:'v1',text:'单条重试',blocked:false}]} as any
  if(failFirst){failFirst=false;throw Error('lost_direct_ack')}
  return {...request,...complete,kind:'retry'} as any
 },()=>true,()=> 'direct-key')
 await expect(actions.retryInputs(['m1'])).rejects.toThrow('lost_direct_ack')
 await expect(actions.retryInputs(['m2'])).rejects.toThrow('assistant_reconcile_identity_conflict')
 await expect(actions.retryInputs(['m1'])).resolves.toBe(true)
 expect(calls.map(c=>c.method)).toEqual(['routerControlPreview','retryAssistant','routerControlReceipt'])
 expect(calls[2]!.request).toEqual({sessionId:'assistant',requestKey:'direct-key'})
})
