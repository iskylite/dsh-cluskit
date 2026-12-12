import {expect,it} from 'vitest'
import {assessConfiguration,draftConfigurationChange,type ConfigurationObservation} from '../packages/plugin-cluskit-ops/src/config-assessment.ts'
const a={objectRef:'node-a',physicalKey:'dcu:A',configurationRevision:'r1'},b={objectRef:'node-b',physicalKey:'dcu:B',configurationRevision:'r2'}
const baseline={id:'driver-release',version:3,expected:{'dcu.driver.version':'6.4.2','dtk.version':'26.10'}}
const observed=(target=a,versions:ConfigurationObservation['versions']=baseline.expected):ConfigurationObservation=>({...target,sourceRef:'reviewed.read',receiptDigest:'a'.repeat(64),observedAt:9500,versions})
const scope={now:10000,maxAgeMs:1000,topologyRevision:4,targets:[a,b]}
it('keeps the full required denominator and distinguishes missing nodes from drift',()=>{
 const report=assessConfiguration({...scope,baseline,observations:[observed(a,{'dcu.driver.version':'6.4.2','dtk.version':'26.04'})]})
 expect(report.coverage).toEqual({required:4,checked:2,matched:1,different:1,unknown:2,informational:0})
 expect(report.compliant).toBeNull()
 expect(report.rows[0]?.cells).toMatchObject([{state:'matches',evidence:{sourceRef:'reviewed.read'}},{state:'different',expected:'26.10',observed:'26.04'}])
 expect(report.rows[1]?.cells.map(c=>c.reason)).toEqual(['not_observed','not_observed'])
})
it('provides facts without assuming a desired baseline or declaring compliance',()=>{
 const report=assessConfiguration({...scope,observations:[observed()]})
 expect(report.baseline).toBeNull()
 expect(report.compliant).toBeNull()
 expect(report.coverage).toMatchObject({required:0,informational:2})
 expect(report.rows[0]?.cells.every(cell=>cell.state==='no_baseline')).toBe(true)
})
it('rejects previous hardware, configuration revisions and stale samples as evidence',()=>{
 for(const [overrides,reason] of [[{physicalKey:'different'},'identity_changed'],[{configurationRevision:'old'},'configuration_changed'],[{observedAt:8999},'stale']] as const){
  const report=assessConfiguration({...scope,baseline,observations:[{...observed(),...overrides}]})
  expect(report.coverage).toMatchObject({checked:0,unknown:4})
  expect(report.rows[0]?.cells).toEqual(expect.arrayContaining([expect.objectContaining({state:'unknown',reason})]))
  expect(report.rows[0]?.cells.every(c=>!c.evidence&&!c.observed)).toBe(true)
 }
})
it('rejects duplicate physical targets, future, out-of-scope and unrecognized configuration facts',()=>{
 expect(()=>assessConfiguration({...scope,targets:[a,{...b,physicalKey:a.physicalKey}],observations:[]})).toThrow('ambiguous_configuration_target')
 for(const observation of [{...observed(),observedAt:10001},{...observed(),objectRef:'node-c'}])expect(()=>assessConfiguration({...scope,observations:[observation]})).toThrow('invalid_configuration_observation')
 const unreviewed={...baseline.expected,password:'fixture-secret'}
 expect(()=>assessConfiguration({...scope,observations:[{...observed(),versions:unreviewed}]})).toThrow('invalid_configuration_version_facts')
})
it('binds report hashes to exact scope and evidence, not iteration order or the time of viewing',()=>{
 const report=assessConfiguration({...scope,baseline,observations:[observed(),observed(b)]})
 expect(report.compliant).toBe(true)
 expect(assessConfiguration({...scope,baseline,targets:[b,a],now:10010,observations:[observed(b),observed()]}).reportDigest).toBe(report.reportDigest)
 expect(assessConfiguration({...scope,baseline,observations:[observed(),{...observed(b),receiptDigest:'b'.repeat(64)}]}).reportDigest).not.toBe(report.reportDigest)
 expect(assessConfiguration({...scope,baseline,observations:[observed(),observed(b,{'dtk.version':'26.04','dcu.driver.version':'6.4.2'})]}).compliant).toBe(false)
})

function changeInput(){
 const mismatch={'dcu.driver.version':'6.4.2','dtk.version':'26.04'}
 const report=assessConfiguration({...scope,baseline,observations:[observed(a,mismatch),observed(b,mismatch)]})
 return {report,artifact:{ref:'channel/dtk/26.10',sha256:'d'.repeat(64)},bindingRef:'published.install.v1',probeRef:'published.probe.v1',backupRef:'backup-123',window:{notBefore:12000,notAfter:24000},batches:[[a.objectRef],[b.objectRef]],reversibility:{kind:'manual_recovery' as const}}
}
it('freezes canary, dependency, exact physical targets, prior values and evidence in an inert draft',()=>{
 const q=changeInput(),draft=draftConfigurationChange(q)
 expect(draft).toMatchObject({kind:'configuration_change_draft_v1',topologyRevision:4,reportDigest:q.report.reportDigest,batches:[{batch:0,canary:true,dependsOn:[],targets:[{objectRef:a.objectRef,physicalKey:a.physicalKey,configurationRevision:a.configurationRevision,changes:[{field:'dtk.version',from:'26.04',to:'26.10'}]}]},{batch:1,canary:false,dependsOn:[0]}]})
 expect(draftConfigurationChange({...q,batches:[[b.objectRef],[a.objectRef]]}).planDigest).not.toBe(draft.planDigest)
 expect('operationId' in draft).toBe(false)
})
it('refuses unknown checks, scope changes, forged report receipts and masquerading optional program args',()=>{
 const q=changeInput()
 expect(()=>draftConfigurationChange({...q,report:assessConfiguration({...scope,baseline,observations:[observed()]})})).toThrow('configuration_change_basis_unavailable')
 expect(()=>draftConfigurationChange({...q,report:{...q.report,topologyRevision:6}})).toThrow('configuration_change_basis_unavailable')
 for(const batches of [[[a.objectRef]],[[a.objectRef],[a.objectRef]],[[a.objectRef],['other']]])expect(()=>draftConfigurationChange({...q,batches})).toThrow('configuration_change_scope_mismatch')
 expect(()=>draftConfigurationChange({...q,batches:[[a.objectRef,b.objectRef]]})).toThrow('configuration_canary_required')
 expect(()=>draftConfigurationChange({...q,window:{notBefore:24,notAfter:12}})).toThrow('invalid_configuration_change_window')
 const artifact={...q.artifact,argv:['arbitrary']}
 expect(draftConfigurationChange({...q,artifact}).artifact).toEqual(q.artifact)
})
