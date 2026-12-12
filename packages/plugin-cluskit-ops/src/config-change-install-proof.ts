import {createHash} from 'node:crypto'
import {canonicalMcpJson} from '@cluskit/plugin-ops-mcp'
import type {ActionAuthority,ConfigurationInstallVerifier,ActionPreparedValidator,ActionTarget} from '@cluskit/plugin-ops-store'
import type {ConfigurationDrainQueue} from './config-change-drain-queue.ts'
import type {RetainedConfigurationDraft} from './config-change-preflight.ts'

type Tx=Parameters<ActionPreparedValidator>[0]
type Review=ReturnType<ActionAuthority['reviewConfigurationBindingIn']>
type Pin=Readonly<{providerId:string;providerRevision:string;credentialIdentity:string;catalogDigest:string}>
type Reader={currentIn(tx:Tx):Pin;receiptIn(tx:Tx,receiptId:string):unknown}
type Witness={draft:RetainedConfigurationDraft;objectRef:string;target:ActionTarget;topologyRevision:number;generation:number;
 binding:Review;installerPin:Pin;recoveryPin:Pin;recoveryTarget:{physicalKey:string;isolationEvidenceDigest:string};installReceiptId:string;restoreReceiptId:string;now:number;maxAgeMs:number}
const hash=(value:unknown)=>createHash('sha256').update(canonicalMcpJson(value)).digest('hex')
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value)
const ref=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/+@-]{0,249}$/u.test(value)
const integer=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0
function closed(value:unknown,fields:readonly string[],message:string){
 if(!value||typeof value!=='object'||!([null,Object.prototype].includes(Object.getPrototypeOf(value)))||
    Object.keys(value).length!==fields.length||fields.some(k=>!Object.hasOwn(value,k)))throw Error(message)
 return value as Record<string,unknown>
}
function samePin(a:Pin,b:Pin){
 return ref(a.providerId)&&ref(a.providerRevision)&&ref(a.credentialIdentity)&&sha(a.catalogDigest)&&
  a.providerId===b.providerId&&a.providerRevision===b.providerRevision&&a.credentialIdentity===b.credentialIdentity&&a.catalogDigest===b.catalogDigest
}

/** Only reviewed adapter-owned readers belong here. There is intentionally no
 * public tool/RPC that accepts install or restore receipts or a success bit. */
export function assertConfigurationInstallProofIn(tx:Tx,ports:{installer:Reader;restore:Reader},q:Witness){
 const plan=q.draft.plan,e=q.draft.evidence,d=plan.draft
 const members=d.batches.flatMap(batch=>batch.targets)
 const member=members.find(m=>m.objectRef===q.objectRef)
 const scopeError='configuration_install_proof_scope_changed'
 if(!integer(q.now)||!integer(q.maxAgeMs)||q.maxAgeMs>300000||q.generation!==plan.generation||q.topologyRevision!==d.topologyRevision||
    q.now<d.window.notBefore||q.now>=d.window.notAfter||!member||q.target.objectRef!==member.objectRef||
    q.target.physicalKey!==member.physicalKey||q.target.configurationRevision!==member.configurationRevision||
    !q.binding.activeConsumer||q.binding.authorizationEpoch!==e.binding.authorizationEpoch||
    hash(q.binding.bindingRef)!==hash(e.binding.bindingRef)||q.binding.providerId!==e.binding.providerId||
    q.binding.providerRevision!==e.binding.providerRevision||q.installerPin.providerId!==q.binding.providerId||
    q.installerPin.providerRevision!==q.binding.providerRevision)throw Error(scopeError)
 if(!samePin(q.installerPin,ports.installer.currentIn(tx))||!samePin(q.recoveryPin,ports.restore.currentIn(tx))||
    q.installerPin.credentialIdentity===q.recoveryPin.credentialIdentity||q.installerPin.catalogDigest===q.recoveryPin.catalogDigest||
    !ref(q.recoveryTarget.physicalKey)||!sha(q.recoveryTarget.isolationEvidenceDigest)||
    !ref(q.installReceiptId)||!ref(q.restoreReceiptId)||q.installReceiptId===q.restoreReceiptId)throw Error('configuration_install_proof_source_unavailable')
 const installError='configuration_install_artifact_unproved', restoreError='configuration_install_restore_unproved'
 const installer=closed(ports.installer.receiptIn(tx,q.installReceiptId),
  ['receiptId','kind','catalogDigest','bindingSha256','draftEvidenceDigest','objectRef','physicalKey','generation','oldConfigurationRevision',
   'artifactRef','artifactSha256','observedAt','expectedVersionsDigest'],installError)
 const fresh=(v:unknown,since:number)=>integer(v)&&v>=since&&v<=q.now&&q.now-v<=q.maxAgeMs
 if(installer.kind!=='installer_artifact_observed_v1'||installer.receiptId!==q.installReceiptId||
    installer.catalogDigest!==q.installerPin.catalogDigest||installer.bindingSha256!==q.binding.bindingRef.sha256||
    installer.draftEvidenceDigest!==e.evidenceDigest||installer.objectRef!==member.objectRef||installer.physicalKey!==member.physicalKey||
    installer.generation!==q.generation||installer.oldConfigurationRevision!==member.configurationRevision||
    installer.artifactRef!==d.artifact.ref||!sha(installer.artifactSha256)||installer.artifactSha256!==d.artifact.sha256||
    installer.artifactSha256!==e.artifact.sha256||!fresh(installer.observedAt,d.window.notBefore)||
    installer.expectedVersionsDigest!==hash(Object.fromEntries(member.changes.map(c=>[c.field,c.to]))))throw Error(installError)
 const restore=closed(ports.restore.receiptIn(tx,q.restoreReceiptId),
  ['receiptId','kind','catalogDigest','draftEvidenceDigest','objectRef','physicalKey','generation','scopeDigest','configurationRevision',
   'backupRef','backupSha256','isolatedPhysicalKey','isolationEvidenceDigest','restoredValuesDigest','completedAt'],restoreError)
 const expected=hash(Object.fromEntries(member.changes.map(c=>[c.field,c.from])))
 if(restore.kind!=='independent_backup_restore_verified_v1'||restore.receiptId!==q.restoreReceiptId||
    restore.catalogDigest!==q.recoveryPin.catalogDigest||restore.draftEvidenceDigest!==e.evidenceDigest||
    restore.objectRef!==member.objectRef||restore.physicalKey!==member.physicalKey||restore.generation!==q.generation||
    restore.scopeDigest!==plan.scopeDigest||restore.configurationRevision!==member.configurationRevision||
    restore.backupRef!==d.backupRef||!sha(restore.backupSha256)||restore.backupSha256!==e.backup.sha256||
    restore.isolatedPhysicalKey!==q.recoveryTarget.physicalKey||restore.isolationEvidenceDigest!==q.recoveryTarget.isolationEvidenceDigest||
    members.some(m=>m.physicalKey===restore.isolatedPhysicalKey)||
    restore.restoredValuesDigest!==expected||!fresh(restore.completedAt,1))throw Error(restoreError)
 const proof={installReceiptId:q.installReceiptId,restoreReceiptId:q.restoreReceiptId,artifactSha256:installer.artifactSha256,
  expectedVersionsDigest:installer.expectedVersionsDigest,configurationRevisionPolicy:'ledger_after_verified_exit_v1' as const,objectRef:member.objectRef,physicalKey:member.physicalKey,generation:q.generation}
 return Object.freeze({...proof,proofDigest:hash({proof,installer,restore,installerPin:q.installerPin,recoveryPin:q.recoveryPin})})
}

type SelectedProof=Pick<Witness,'installerPin'|'recoveryPin'|'recoveryTarget'|'installReceiptId'|'restoreReceiptId'|'maxAgeMs'>
type InstallReaders={installer:Reader;restore:Reader
 selectIn(tx:Tx,scope:{evidenceDigest:string;objectRef:string;physicalKey:string;generation:number}):SelectedProof|undefined}

/** Internal registration only. The reviewed adapters own their receipt
 * selectors; neither the worker nor the owner RPC supplies pins or bytes.
 * A missing approved reader must leave the verifier unregistered. */
export function configurationInstallVerifier(authority:Pick<ActionAuthority,'configurationDraftIn'|'reviewConfigurationBindingIn'>,
 queue:Pick<ConfigurationDrainQueue,'assertCurrentDrainIn'>,ports:InstallReaders):ConfigurationInstallVerifier{
 return (tx,f)=>{
  const {sessionId,target,draftKey,now}=f
  const saved=authority.configurationDraftIn<RetainedConfigurationDraft>(tx,{sessionId,requestKey:draftKey})
  if(!saved||saved.assistantId!==f.assistantId)throw Error('configuration_install_proof_scope_changed')
  const {draft}=saved,{evidence,plan}=draft,{objectRef,physicalKey}=target
  const {evidenceDigest,...facts}=evidence,{previewDigest,...preview}=plan,{planDigest,...body}=plan.draft
  const member=body.batches.flatMap(b=>b.targets).find(t=>t.objectRef===objectRef)
  if(draft.requestKey!==draftKey||draft.kind!=='configuration_change_draft_v1'||draft.executable!==false||
     plan.executable!==false||evidence.executable!==false||evidenceDigest!==hash(facts)||
     previewDigest!==hash(preview)||planDigest!==hash(body)||previewDigest!==evidence.previewDigest||
     evidence.generation!==f.generation||plan.scopeDigest!==evidence.scopeDigest||
     !member||member.changes.some(c=>c.evidence.sourceRef!==f.versionCatalogDigest))
   throw Error('configuration_install_proof_scope_changed')
  const binding=authority.reviewConfigurationBindingIn(tx,sessionId,f.binding,true)
  const selected=ports.selectIn(tx,{evidenceDigest,objectRef,physicalKey,generation:f.generation})
  if(!selected||!f.credentialIdentity||selected.installerPin.credentialIdentity!==f.credentialIdentity)
   throw Error('configuration_install_proof_source_unavailable')
  queue.assertCurrentDrainIn(tx,{sessionId,draftKey,objectRef,expectedEvidenceDigest:evidenceDigest})
  return assertConfigurationInstallProofIn(tx,ports,{...selected,draft,objectRef,target,binding,
   topologyRevision:f.topologyRevision,generation:f.generation,now}).proofDigest
 }
}
