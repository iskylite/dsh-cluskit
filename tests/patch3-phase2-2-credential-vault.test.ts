import {describe,expect,it} from 'vitest'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {migrate,latestSchemaVersion} from '../packages/plugin-ops-store/src/migrations.ts'
import {sealCredential,unsealCredential} from '../packages/plugin-ops-mcp/src/security.ts'
import {CredentialVault,isAuthFailureMessage} from '../packages/plugin-ops-mcp/src/credential-vault.ts'

function setupHome(){
 const home=mkdtempSync(join(tmpdir(),'cluskit-vault-'))
 mkdirSync(join(home,'cluskit'),{recursive:true,mode:0o700})
 writeFileSync(join(home,'cluskit','instance.key'),randomBytes(32),{mode:0o600})
 return home
}

function setupDb(){
 const db=new DatabaseSync(':memory:')
 migrate(db as any,true,latestSchemaVersion)
 const ops={
  readTx:<T>(fn:(d:any)=>T)=>fn(db),
  writeTx:<T>(fn:(d:any)=>T)=>fn(db),
 }
 return {db,ops}
}

describe('Patch 3 Phase 2.2: CredentialVault, AES-256-GCM AAD, 4-level inheritance & circuit breaker',()=>{
 it('seals/unseals with AAD bound to cred_id and rejects cross-record ciphertext substitution',()=>{
  const home=setupHome()
  try{
   const blob=sealCredential(home,'cred_a',{secret:'SuperSecret!1'})
   expect(blob).toBeInstanceOf(Buffer)
   expect(unsealCredential(home,'cred_a',blob).secret).toBe('SuperSecret!1')
   expect(()=>unsealCredential(home,'cred_b',blob)).toThrow('invalid_credential_envelope')
  }finally{rmSync(home,{recursive:true,force:true})}
 })

 it('never exposes plaintext or ciphertext from list/get/save and resolves 4-level inheritance',()=>{
  const home=setupHome()
  const {db,ops}=setupDb()
  try{
   const vault=new CredentialVault(ops,home)
   // Seed hierarchy: cluster:A -> pod:A1 -> rack:R1 -> node:N1, plus sibling node:N2 in rack:R2
   const ins=db.prepare(`INSERT INTO ops_assets (object_ref,kind,display_name,physical_key,lifecycle_state,health_state,source_mode,revision,created_at,updated_at) VALUES (?,?,?,?, 'in_service','healthy','manual',1,1,1)`)
   ins.run('cluster:A','cluster','Cluster-A','pk-cA')
   ins.run('pod:A1','pod','Pod-A1','pk-pA1')
   ins.run('rack:R1','rack','Rack-R1','pk-rR1')
   ins.run('rack:R2','rack','Rack-R2','pk-rR2')
   ins.run('node:N1','node','gpu-01','pk-n1')
   ins.run('node:N2','node','gpu-02','pk-n2')
   ins.run('node:ORPHAN','node','orphan-01','pk-orphan')

   const rel=db.prepare(`INSERT INTO asset_topology_relations (relation_id,relation_category,relation_type,parent_ref,child_ref,metadata_json,revision,updated_at) VALUES (?,?,?,?,?,'{}',1,1)`)
   rel.run('rel1','membership','physical_parent','cluster:A','pod:A1')
   rel.run('rel2','location','located_in','pod:A1','rack:R1')
   rel.run('rel3','location','located_in','rack:R1','node:N1')
   rel.run('rel4','location','located_in','pod:A1','rack:R2')
   rel.run('rel5','location','located_in','rack:R2','node:N2')

   const cCluster=vault.save({name:'Cluster BMC',channel:'outband_bmc',authType:'password',username:'admin',secret:'bmc-cluster-pw',scope:{kind:'cluster',refs:['cluster:A']}})
   const cRack=vault.save({name:'Rack R1 BMC',channel:'outband_bmc',authType:'password',username:'rackadmin',secret:'bmc-rack-pw',scope:{kind:'rack',refs:['rack:R1']}})
   const cNode=vault.save({name:'Node N1 SSH',channel:'inband_ssh',authType:'password',username:'ops',secret:'ssh-node-pw',scope:{kind:'nodeset',refs:['node:N1']}})

   // Metadata MUST NEVER leak secrets
   const json=JSON.stringify(vault.list())
   expect(json).not.toContain('bmc-cluster-pw')
   expect(json).not.toContain('secret_ciphertext')

   vault.bindAsset('cluster:A','outband_bmc',cCluster.credId)
   vault.bindAsset('rack:R1','outband_bmc',cRack.credId)
   vault.bindAsset('node:N1','inband_ssh',cNode.credId)

   // Node N1 inherits outband from Rack R1 (closer than Cluster A)
   const n1Out=vault.resolveForAsset('node:N1','outband_bmc')
   expect(n1Out.state).toBe('resolved')
   expect(n1Out.inherited).toBe(true)
   expect(n1Out.sourceKind).toBe('rack')
   expect(n1Out.cred?.credId).toBe(cRack.credId)

   // Node N2 inherits outband from Cluster A
   const n2Out=vault.resolveForAsset('node:N2','outband_bmc')
   expect(n2Out.state).toBe('resolved')
   expect(n2Out.inherited).toBe(true)
   expect(n2Out.sourceKind).toBe('cluster')
   expect(n2Out.cred?.credId).toBe(cCluster.credId)

   // Node N1 has explicit inband override
   const n1In=vault.resolveForAsset('node:N1','inband_ssh')
   expect(n1In.inherited).toBe(false)
   expect(n1In.sourceKind).toBe('node')

   // Orphan node is unconfigured -> triggers waiting_auth
   expect(vault.resolveForAsset('node:ORPHAN','outband_bmc').state).toBe('unconfigured')

   // Scope check blocks cross-host use
   expect(vault.isTargetInScope(cRack.credId,'node:N1')).toBe(true)
   expect(vault.isTargetInScope(cRack.credId,'node:N2')).toBe(false)
   expect(vault.isTargetInScope(cCluster.credId,'node:N2')).toBe(true)
   expect(vault.isTargetInScope(cCluster.credId,'node:ORPHAN')).toBe(false)

   // BMC forbids keyless / private_key
   expect(()=>vault.save({name:'bad',channel:'outband_bmc',authType:'keyless',username:'admin',scope:{kind:'cluster',refs:['cluster:A']}})).toThrow('bmc_requires_password_auth')
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })

 it('trips circuit breaker at threshold 1 (default), pauses dependent schedules, and recovers cleanly',async()=>{
  const home=setupHome()
  const {db,ops}=setupDb()
  try{
   const vault=new CredentialVault(ops,home)
   const cred=vault.save({name:'Prod BMC',channel:'outband_bmc',authType:'password',username:'admin',secret:'old-pw',scope:{kind:'cluster',refs:['cluster:A']}})
   db.prepare(`INSERT INTO scheduled_task_configs (schedule_id,name,execution_mode,trigger_spec_json,cred_id,enabled,created_at,updated_at) VALUES ('sch1','NHC','ai','{}',?,1,1,1)`).run(cred.credId)

   expect(isAuthFailureMessage('401 Unauthorized')).toBe(true)
   expect(isAuthFailureMessage('Permission denied (publickey,password)')).toBe(true)

   const trip=vault.recordAuthFailure(cred.credId,'401',1)
   expect(trip).toEqual({tripped:true,status:'auth_failed',pausedSchedules:1})
   expect(vault.get(cred.credId)?.status).toBe('auth_failed')
   expect((db.prepare('SELECT enabled,paused_reason FROM scheduled_task_configs WHERE schedule_id=?').get('sch1') as any)).toEqual({enabled:0,paused_reason:'auth_failed'})

   // Failed verification keeps circuit open
   const failRec=await vault.recoverCredential(cred.credId,'still-bad',async()=>false)
   expect(failRec).toEqual({ok:false,resumedSchedules:0})
   expect(vault.get(cred.credId)?.status).toBe('auth_failed')

   // Successful verification clears breaker and resumes schedule
   const okRec=await vault.recoverCredential(cred.credId,'new-good-pw',async()=>true)
   expect(okRec).toEqual({ok:true,resumedSchedules:1})
   expect(vault.get(cred.credId)?.status).toBe('ok')
   expect(vault.unsealForGateway(cred.credId)?.secret).toBe('new-good-pw')
   expect((db.prepare('SELECT enabled,paused_reason FROM scheduled_task_configs WHERE schedule_id=?').get('sch1') as any)).toEqual({enabled:1,paused_reason:null})
  }finally{db.close();rmSync(home,{recursive:true,force:true})}
 })
})
