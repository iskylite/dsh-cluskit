import {expect,it,vi} from 'vitest'
import {previewConfig} from '../packages/plugin-ops-mcp/src/config.ts'
import {configSummary,connectionHealth,emptyDraft,emptyEndpoint,fingerprintValid,fromConnection,makeSave,message,publicDraft,scopeCurrent,stamp,toolDraft,toolEligibility,unverifiedHost,
 type ConnectionRow,type Draft,type ToolRow} from '../packages/plugin-ops-ui/client/settings-mcp-model.ts'

const good='SHA256:'+Buffer.from(new Uint8Array(32).fill(79)).toString('base64').slice(0,-1)
const checked=(d:Draft)=>{const p=publicDraft(d);return {...previewConfig(p.config),stamp:stamp(p)}}
const local=():Draft=>({...emptyDraft(),name:'Local MCP',command:'/opt/cluskit/bin/clusmcp',args:'--domains=clusconf\nvalue with spaces',env:'FOO,BAR,FOO'})
const ssh=():Draft=>({...emptyDraft(),name:'SSH MCP',transport:'ssh_stdio',command:'/opt/cluskit/bin/clusmcp',target:{...emptyEndpoint(),host:'Node.Example',username:'ops',fingerprint:good}})
function row(d:Draft):ConnectionRow{
 const p=publicDraft(d)
 return {name:d.name,config:p.config,connectionId:'c1',revision:4,enabled:true,handshakeState:'healthy',
  hasPassword:false,hasPrivateKey:false,hasPassphrase:false,hasBearer:false,tools:[]}
}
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
 const base=ssh(),withJump={...base,jumpEnabled:true,jump:{...emptyEndpoint(),host:'bastion.example',username:'jump'}}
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
 const withJump={...form,jumpEnabled:true,jump:{...emptyEndpoint(),host:'bastion.example',username:'jump',trust:'none' as const}}
 expect(()=>checked(withJump)).toThrow('jump_host_key_check_ack_required')
 expect(message(new Error('jump_host_key_check_ack_required'))).toContain('跳板机')
 expect(message(new Error('target_host_key_check_ack_required'))).toContain('目标主机')
 expect(checked({...withJump,jump:{...withJump.jump,insecureAck:true}}).config).toMatchObject({jump:{hostKeyCheck:false}})
 for(const target of [{hostKeyCheck:false,fingerprint:good},{hostKeyCheck:true},{hostKeyCheck:false,knownHosts:'/var/known_hosts'}])
  expect(()=>previewConfig({transport:'ssh_stdio',command:'/mcp',target:{host:'node.example',username:'u',auth:'agent',...target}})).toThrow('ssh_host_key_untrusted')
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
it('requires explicit semantic review before exposure and keeps same-named true reads independent of metadata labels',()=>{
 const valid:ToolRow={toolName:'inspect_nodes',digest:'d'.repeat(64),description:'Read',inputSchema:{},readOnlyHint:true,destructiveHint:false,schemaError:null,authorized:false,mode:null,ordinary:false}
 const c={...row(local()),tools:[valid]}
 expect(toolEligibility(c,valid)).toEqual({allowed:false,label:'待语义审核',risk:'read'})
 expect(toolEligibility(c,{...valid,readOnlyHint:false}).allowed).toBe(false)
 const reviewed={...valid,semanticEffect:'read' as const}
 expect(toolEligibility(c,reviewed)).toEqual({allowed:true,label:'已审核只读',risk:'read'})
 expect(toolEligibility(c,{...reviewed,toolName:'clus_call_example'}).risk).toBe('read')
 expect(toolEligibility(c,{...valid,toolName:'bench_run'}).allowed).toBe(false)
 expect(toolEligibility(c,{...valid,semanticEffect:'device_write'})).toEqual({allowed:false,label:'仅动作入口',risk:'write'})
 expect(toolEligibility(c,{...reviewed,schemaError:'schema_changed'}).allowed).toBe(false)
 const grant={...toolDraft(c,reviewed),authorized:true}
 expect(scopeCurrent({...c,tools:[reviewed]},grant)).toBe(true)
 expect(scopeCurrent({...c,revision:99,tools:[reviewed]},grant)).toBe(false)
 expect(scopeCurrent({...c,tools:[{...reviewed,digest:'e'.repeat(64)}]},grant)).toBe(false)
 expect(scopeCurrent({...c,handshakeState:'drifted',tools:[reviewed]},grant)).toBe(false)
})
