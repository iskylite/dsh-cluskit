import {describe,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {CredentialVault} from '../packages/plugin-ops-mcp/src/credential-vault.ts'
import {injectSecretsForWire,notifyAuthFailureIfMatched} from '../packages/plugin-ops-mcp/src/secret-bypass.ts'
import {scrub} from '../packages/plugin-ops-mcp/src/security.ts'
import {detectPlaintextSecretInDraft} from '../packages/plugin-ops-ui/client/assistant-composer.tsx'

function setup(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-bypass-'))
 mkdirSync(join(home,'cluskit'),{recursive:true,mode:0o700})
 writeFileSync(join(home,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 const db=new DatabaseSync(':memory:')
 migrate(db as any,true,latestSchemaVersion)
 const ops={readTx:<T>(fn:(d:any)=>T)=>fn(db),writeTx:<T>(fn:(d:any)=>T)=>fn(db)}
 const vault=new CredentialVault(ops,home)
 return {home,db,vault}
}

describe('Patch 3 Phase 2.3: Secret Bypass Injection & Plaintext Guards',()=>{
 it('injects {{$secret:cred_id}} and format:password handles only on wire, never mutating args or leaking through scrub()',()=>{
  const {home,db,vault}=setup()
  try{
   const cred=vault.save({name:'Rack R1 BMC',channel:'outband_bmc',authType:'password',username:'admin',secret:'TopSecret#99',scope:{kind:'nodeset',refs:['node-01']}})
   const originalArgs={target:'node-01',password:`{{$secret:${cred.credId}}}`}
   const inj=injectSecretsForWire(originalArgs,vault)
   expect((inj.wireArgs as any).password).toBe('TopSecret#99')
   // Original args object (used for audit logs) keeps opaque placeholder!
   expect(originalArgs.password).toBe(`{{$secret:${cred.credId}}}`)
   expect(JSON.stringify(originalArgs)).not.toContain('TopSecret#99')
   // scrub() removes any accidental echo in response/receipts
   const echoed={ok:false,stderr:'login failed with TopSecret#99'}
   expect(JSON.stringify(scrub(echoed,inj.scrubValues))).not.toContain('TopSecret#99')
   expect(JSON.stringify(scrub(echoed,inj.scrubValues))).toContain('[REDACTED:cred_1]')

   // format: "password" schema declaration with bare handle
   const inj2=injectSecretsForWire(
    {target:'node-01',bmcPass:cred.credId},
    vault,
    {properties:{bmcPass:{type:'string',format:'password'}}},
   )
   expect((inj2.wireArgs as any).bmcPass).toBe('TopSecret#99')
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })

 it('blocks cross-host credential injection when target is outside cred.scope',()=>{
  const {home,db,vault}=setup()
  try{
   const cred=vault.save({name:'Rack R1 BMC',channel:'outband_bmc',authType:'password',username:'admin',secret:'RackASecret',scope:{kind:'nodeset',refs:['node-A']}})
   expect(()=>injectSecretsForWire({target:'node-B',password:`{{$secret:${cred.credId}}}`},vault)).toThrow('credential_scope_violation')
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })

 it('burns ephemeral one-time memory slots immediately after single use',()=>{
  const {home,db,vault}=setup()
  try{
   const slotId=vault.storeOnceSecret({taskId:'T-1',channel:'inband_ssh',username:'root',secret:'OncePass!1',targetRefs:['node-01']})
   expect(vault.hasOnceSecret(slotId)).toBe(true)
   const inj=injectSecretsForWire({target:'node-01',password:`{{$secret:${slotId}}}`},vault)
   expect((inj.wireArgs as any).password).toBe('OncePass!1')
   expect(vault.hasOnceSecret(slotId)).toBe(false)
   // Second use fails
   expect(()=>injectSecretsForWire({target:'node-01',password:`{{$secret:${slotId}}}`},vault)).toThrow('credential_unavailable')
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })

 it('trips circuit breaker immediately on auth failure responses',()=>{
  const {home,db,vault}=setup()
  try{
   const cred=vault.save({name:'BMC',channel:'outband_bmc',authType:'password',username:'admin',secret:'pw123',scope:{kind:'nodeset',refs:['n1']}})
   expect(notifyAuthFailureIfMatched(vault,[cred.credId],'HTTP 401 Unauthorized')).toBe(true)
   expect(vault.get(cred.credId)?.status).toBe('auth_failed')
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })

 it('intercepts accidental plaintext passwords & private keys in chat composer',()=>{
  expect(detectPlaintextSecretInDraft('帮我查 node-01 的健康状态')).toBe(false)
  expect(detectPlaintextSecretInDraft('密码：Abc123456')).toBe(true)
  expect(detectPlaintextSecretInDraft('password=MySecretPass')).toBe(true)
  expect(detectPlaintextSecretInDraft('-----BEGIN OPENSSH PRIVATE KEY-----\nabc')).toBe(true)
 })
})
