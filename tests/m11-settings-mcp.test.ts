import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {expect,it,vi} from 'vitest'
import {builtinReview} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'
import {Gateway} from '../packages/plugin-ops-mcp/src/gateway.ts'
import {previewConfig} from '../packages/plugin-ops-mcp/src/config.ts'
import {TaskControl} from '../packages/plugin-ops-store/src/control.ts'
import {openStore} from '../packages/plugin-ops-store/src/inspect.ts'
import {configSummary,connectionHealth,emptyDraft,emptyEndpoint,fingerprintValid,fromConnection,makeSave,message,publicDraft,scopeCurrent,stamp,toolDraft,toolEligibility,unverifiedHost,
 type ConnectionRow,type Draft,type ToolRow} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'

const good='SHA256:'+Buffer.from(new Uint8Array(32).fill(79)).toString('base64').slice(0,-1)
const checked=(d:Draft)=>{const p=publicDraft(d);return {...previewConfig(p.config),stamp:stamp(p)}}
const local=():Draft=>({...emptyDraft(),name:'Local MCP',command:'/opt/cluskit/bin/clusmcp',args:'--domains=clusconf\nvalue with spaces',env:'FOO,BAR,FOO'})
const ssh=():Draft=>({...emptyDraft(),name:'SSH MCP',transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',target:{...emptyEndpoint(),host:'Node.Example',username:'ops',auth:'agent' as const,fingerprint:good}})
function row(d:Draft):ConnectionRow{
 const p=publicDraft(d)
 return {name:d.name,config:p.config,connectionId:'c1',revision:4,enabled:true,exposeToNormalSession:false,handshakeState:'healthy',
  hasPassword:false,hasPrivateKey:false,hasPassphrase:false,hasBearer:false,tools:[]}
}
it('defaults a new SSH endpoint to password/private-key auth rather than requiring SSH Agent',()=>{
 const a=emptyEndpoint()
 expect(a.auth).not.toBe('agent')
 expect(['private_key',a.auth]).toContain('private_key')
})
it('keeps three transport previews equivalent to the server, with no credential read and no SSH environment forwarding',()=>{
 const original=local(),p=publicDraft(original)
 expect(p.config).toEqual({transport:'stdio',command:'/opt/cluskit/bin/clusmcp',args:['--domains=clusconf','value with spaces'],env:['BAR','FOO']})
 expect(previewConfig(p.config).config).toEqual(p.config)
 for(const httpMode of ['streamable_http','http_sse'] as const){
  const form:Draft={...emptyDraft(),name:'TLS MCP',transport:'http',httpMode,url:'https://mcp.example/mcp',bearer:'env',bearerEnv:'MCP_KEY'}
  expect(checked(form).config).toEqual({transport:httpMode,url:'https://mcp.example/mcp',bearerRef:'env:MCP_KEY'})
 }
 const host={...ssh(),env:'NO_FORWARDING'}
 expect(checked(host).config).not.toHaveProperty('env')
 expect(previewConfig(publicDraft(host).config).config).toEqual(publicDraft(host).config)
 expect(()=>checked({...original,env:'MCP_KEY=secret'})).toThrow('invalid_env_name')
 expect(()=>checked({...original,args:'--token=x'})).toThrow('credentials_must_use_secret_slot')
 expect(()=>checked({...emptyDraft(),name:'HTTP',transport:'http',url:'http://public.example'})).toThrow('untrusted_http_endpoint')
 expect(()=>checked({...emptyDraft(),name:'HTTP',transport:'http',url:'https://public.example/?token=x'})).toThrow('untrusted_http_endpoint')
})
it('round-trips the opt-in system proxy and omits it when disabled for every MCP transport',()=>{
 const http=(httpMode:Draft['httpMode']):Draft=>({...emptyDraft(),name:'HTTP',transport:'http',url:'https://example.com/mcp',httpMode})
 for(const d of [local(),ssh(),http('streamable_http'),http('http_sse')]){
  expect(d.useSystemProxy).toBe(false)
  const direct=checked(d)
  expect(direct.config).not.toHaveProperty('useSystemProxy')
  expect(fromConnection(row(d)).useSystemProxy).toBe(false)
  const enabled={...d,useSystemProxy:true},preview=checked(enabled)
  expect(preview.digest).not.toBe(direct.digest)
  const saved=makeSave(enabled,preview,undefined,()=> '')
  expect(saved.config).toEqual({...direct.config,useSystemProxy:true})
  expect(configSummary(saved.config)).toContain('系统代理')
  const edited=fromConnection({...row(d),config:saved.config})
  expect(edited.useSystemProxy).toBe(true)
  expect(checked({...edited,useSystemProxy:false})).toEqual(direct)
 }
})
it('shows the latest check failure on its connection without discarding the previous handshake state',()=>{
 const connected=row(ssh()),failed={...connected,handshakeState:'error'},lastCheckError='SSH 握手超时 [transport_timeout]'
 expect(connectionHealth(connected)).toMatchObject({tone:'success'})
 expect(connectionHealth(failed).detail).toContain('测试连接')
 expect(connectionHealth({...failed,lastCheckError})).toMatchObject({tone:'danger',detail:lastCheckError})
 expect(connectionHealth({...connected,lastCheckError})).toEqual({tone:'danger',label:'曾握手成功 · 最近检查失败',detail:lastCheckError})
 expect(connectionHealth({...connected,handshakeState:'drifted',lastCheckError})).toMatchObject({tone:'warning',detail:lastCheckError})
 expect(connectionHealth({...failed,enabled:false,lastCheckError})).toEqual({tone:'neutral',label:'已停用'})
})
it('rejects the target and jump independently and does not silently weaken SSH trust',()=>{
 const base=ssh(),withJump={...base,jumpEnabled:true,jump:{...emptyEndpoint(),host:'bastion.example',username:'jump',auth:'agent' as const}}
 expect(fingerprintValid(good)).toBe(true)
 const wrongPad=good.slice(0,-1)+'B'
 expect(fingerprintValid(wrongPad)).toBe(false)
 expect(()=>checked({...base,target:{...base.target,fingerprint:wrongPad}})).toThrow('target_fingerprint_invalid')
 expect(()=>checked(withJump)).toThrow('jump_fingerprint_invalid')
 const known={...withJump,jump:{...withJump.jump,trust:'knownHosts' as const,knownHosts:'/var/known_hosts'}}
 expect(checked(known).config).toMatchObject({target:{fingerprint:good},jump:{knownHosts:'/var/known_hosts'}})
 expect(()=>checked({...known,jump:{...known.jump,knownHosts:'relative'}})).toThrow('absolute_path_required')
})
it('allows an explicit host-key check opt-out only with a per-endpoint risk acknowledgement',()=>{
 const base=ssh(),skip={...base.target,trust:'none' as const,fingerprint:'',insecureAck:false}
 expect(()=>checked({...base,target:skip})).toThrow('target_host_key_check_ack_required')
 const form={...base,target:{...skip,insecureAck:true}}
 expect(checked(form).config).toMatchObject({target:{hostKeyCheck:false}})
 expect(previewConfig(publicDraft(form).config).config).toEqual(publicDraft(form).config)
 expect(fromConnection(row(form)).target).toMatchObject({trust:'none',insecureAck:true})
 expect(unverifiedHost(checked(form).config)).toBe(true)
 expect(configSummary(checked(form).config)).toContain('未校验主机身份')
 expect(unverifiedHost(checked(local()).config)).toBe(false)
 const withJump={...form,jumpEnabled:true,jump:{...emptyEndpoint(),host:'bastion.example',username:'jump',auth:'agent' as const,trust:'none' as const}}
 expect(()=>checked(withJump)).toThrow('jump_host_key_check_ack_required')
 expect(message(new Error('jump_host_key_check_ack_required'))).toContain('跳板机')
 expect(message(new Error('target_host_key_check_ack_required'))).toContain('目标主机')
 expect(checked({...withJump,jump:{...withJump.jump,insecureAck:true}}).config).toMatchObject({jump:{hostKeyCheck:false}})
 for(const target of [{hostKeyCheck:false,fingerprint:good},{hostKeyCheck:true},{hostKeyCheck:false,knownHosts:'/var/known_hosts'}])
  expect(()=>previewConfig({transport:'ssh_stdio',command:'/mcp',target:{host:'node.example',username:'u',auth:'agent' as const,...target}})).toThrow('ssh_host_key_untrusted')
})
it('serializes secrets only after the exact preview and never carries them to an altered endpoint',()=>{
 const start=ssh(),form={...start,target:{...start.target,auth:'password' as const}},receipt=checked(form),secret=vi.fn(()=> 'sensitive-in-dom')
 expect(receipt.stamp).not.toContain('sensitive-in-dom')
 expect(JSON.stringify(receipt)).not.toContain('targetPassword')
 expect(makeSave(form,receipt,undefined,secret)).toMatchObject({secrets:{targetPassword:'sensitive-in-dom'}})
 expect(secret).toHaveBeenCalledExactlyOnceWith('targetPassword')
 secret.mockClear()
 expect(()=>makeSave({...form,name:'Name changed'},receipt,undefined,secret)).toThrow('preview_digest_mismatch')
 expect(secret).not.toHaveBeenCalled()
 const existing={...row(form),hasPassword:true}
 const onlyPublic=fromConnection(existing)
 expect(onlyPublic.target.auth).toBe('password')
 expect(JSON.stringify(onlyPublic)).not.toContain('targetPassword')
 expect(makeSave(form,receipt,existing,()=> '')).toMatchObject({connectionId:'c1',revision:4})
 expect(makeSave(form,receipt,existing,()=> '')).not.toHaveProperty('secrets')
 const changed={...form,target:{...form.target,host:'different.example'}}
 expect(()=>makeSave(changed,checked(changed),existing,()=> '')).toThrow('credential_unavailable')
 const proxied={...form,useSystemProxy:true}
 expect(()=>makeSave(proxied,receipt,existing,()=> '')).toThrow('preview_digest_mismatch')
 expect(()=>makeSave(proxied,checked(proxied),existing,()=> '')).toThrow('credential_unavailable')
})
it('retains original user draft and requires explicit new compare-and-swap revision after a conflict',()=>{
 const form={...local(),name:'my edited name'},r=row(local()),preview=checked(form)
 expect(makeSave(form,preview,r,()=> '')).toMatchObject({name:'my edited name',revision:4})
 const newer={...r,revision:5,name:'concurrent edit'}
 // The UI retains form and re-previews it on explicit rebase, not the newer name.
 const retried=makeSave(form,checked(form),newer,()=> '')
 expect(retried).toMatchObject({name:'my edited name',revision:5})
 expect(retried).not.toHaveProperty('secrets')
 expect(message(Error('revision_conflict: unexpected backend text secret=bad'))).not.toContain('bad')
})
it('derives tool eligibility and scope draft directly from connection health, schema and risk tier without per-tool semantic gating',()=>{
 const valid:ToolRow={toolName:'inspect_nodes',digest:'d'.repeat(64),description:'Read',inputSchema:{},readOnlyHint:true,destructiveHint:false,schemaError:null,authorized:true,mode:'read_only',ordinary:false}
 const c={...row(local()),tools:[valid]}
 expect(toolEligibility(c,valid)).toEqual({allowed:true,label:'只读',risk:'read'})
 expect(toolEligibility(c,{...valid,readOnlyHint:false})).toEqual({allowed:true,label:'写入',risk:'write'})
 expect(toolEligibility(c,{...valid,destructiveHint:true})).toEqual({allowed:true,label:'高风险',risk:'destructive'})
 expect(toolEligibility(c,{...valid,toolName:'clus_call_example'}).risk).toBe('write')
 expect(toolEligibility(c,{...valid,schemaError:'schema_changed'}).allowed).toBe(false)
 expect(toolEligibility({...c,enabled:false},valid).allowed).toBe(false)
 expect(toolEligibility({...c,handshakeState:'pending'},valid).allowed).toBe(false)
 for(const hints of [{readOnlyHint:false},{destructiveHint:true}])expect(toolDraft(c,{...valid,...hints,ordinary:true})).toMatchObject({mode:'confirmed',ordinary:true})
 expect(builtinReview({...valid,toolName:'nhc'})).toBe('read')
 expect(builtinReview({...valid,toolName:'nhc',destructiveHint:true})).toBeNull()
 expect(builtinReview({...valid,toolName:'bench_run'})).toBe('action')
 const grant=toolDraft(c,valid)
 expect(grant.mode).toBe('read_only')
 expect(toolDraft(c,{...valid,readOnlyHint:false,mode:null}).mode).toBe('confirmed')
 expect(scopeCurrent(c,grant)).toBe(true)
 expect(scopeCurrent({...c,revision:99},grant)).toBe(false)
 expect(scopeCurrent({...c,tools:[{...valid,digest:'e'.repeat(64)}]},grant)).toBe(false)
 expect(scopeCurrent({...c,handshakeState:'drifted'},grant)).toBe(false)
})
it('removes an MCP connection cleanly while blocking deletion when active work or immutable previews depend on it',()=>{
 const home=mkdtempSync(join(tmpdir(),'dsh-mcp-remove-'))
 const handle=openStore(home,()=>{})
 try{
  const dbStore={readTx:handle.db.readTx.bind(handle.db),writeTx:handle.db.writeTx.bind(handle.db),getRuntimeState:handle.db.getRuntimeState.bind(handle.db)}
  const gw=new Gateway(dbStore,home)
  const form=local(),p=publicDraft(form),checkedPreview=previewConfig(p.config)
  const first=gw.save({name:p.name,config:checkedPreview.config,previewDigest:checkedPreview.digest})
  const second=gw.save({name:'Secondary MCP',config:checkedPreview.config,previewDigest:checkedPreview.digest})
  handle.db.writeTx(d=>{
   d.prepare("INSERT INTO mcp_connection_tools(connection_id,tool_name,input_schema_json,definition_digest) VALUES(?,'list_nodes','{}','abc')").run(first.connectionId)
   d.prepare("INSERT INTO discovery_plans(id,name,source_kind,connection_id,scope_json,cron_expr,enabled,updated_at) VALUES('dp-1','dp-1','mcp_source',?,'{}','* * * * *',1,1)").run(first.connectionId)
   d.prepare("INSERT INTO mcp_business_plan_drafts(draft_id,session_id,origin_call_id,generation,purpose,connection_id,connection_revision,body_json,body_sha256,state,created_at) VALUES('draft-1','s1','c1',1,'benchmark',?,1,'{}','sha','confirmed',1)").run(first.connectionId)
  })
  expect(()=>gw.remove({connectionId:first.connectionId,revision:99})).toThrow('revision_conflict')
  expect(gw.remove({connectionId:first.connectionId,revision:first.revision})).toEqual({connectionId:first.connectionId,deleted:true})
  expect(gw.list().map(c=>c.connectionId)).toEqual([second.connectionId])
  expect(handle.db.readTx(d=>d.prepare("SELECT enabled,connection_id FROM discovery_plans WHERE id='dp-1'").get())).toEqual({enabled:0,connection_id:null})
  expect(handle.db.readTx(d=>d.prepare("SELECT count(*) AS n FROM mcp_connection_tools WHERE connection_id=?").get(first.connectionId))).toEqual({n:0})

  const taskId=new TaskControl(handle.db).createTask('s-op','active op')
  handle.db.writeTx(d=>{
   d.prepare("INSERT INTO ops_operations(operation_id,kind,task_id,generation,provider_id,request_key,params_digest,effect_state,created_at,updated_at) VALUES('op-1','benchmark_run',?,1,?,'rk','sha','unknown',1,1)").run(taskId,'mcp:'+second.connectionId)
  })
  expect(()=>gw.remove({connectionId:second.connectionId,revision:second.revision})).toThrow('connection_in_use')
  expect(message(Error('connection_in_use'))).toContain('未结作业')
  expect(message(Error('connection_has_pending_drafts'))).toContain('计划草案')
  expect(message(Error('connection_referenced_by_benchmark_preview'))).toContain('不可变')
 }finally{handle.close();rmSync(home,{recursive:true,force:true})}
})
