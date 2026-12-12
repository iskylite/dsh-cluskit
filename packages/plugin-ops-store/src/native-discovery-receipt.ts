import {createHash} from 'node:crypto'
import {isIP} from 'node:net'
import type {Sql} from './db.ts'
const digest=(text:string)=>createHash('sha256').update(text).digest('hex')

// Immutable source envelope, not a permit. Hash the original key, job, plan,
// exact provider and received identity batch together; don't copy RPC payloads,
// credentials, arbitrary identifiers or operator labels into a second store.
export function nativeSourceIn(d:Sql,id:string){
 const source=d.prepare(`SELECT l.lease_id,l.plan_id,l.provider_id,l.provider_revision,l.request_key,l.remote_scan_id,
   l.binding_json,l.generation,l.version,l.scheduled_at_utc,l.submitted_at,l.settled_at,l.outcome_unknown,l.coverage,
   o.status,o.reason,o.observation_count,o.started_at,o.finished_at,b.input_digest,b.received_at
  FROM discovery_scan_leases l JOIN discovery_identity_batches b ON b.batch_id=l.lease_id
   JOIN discovery_occurrences o USING(lease_id) WHERE l.lease_id=? AND o.plan_id=l.plan_id
   AND o.scheduled_at_utc=l.scheduled_at_utc AND l.submitted_at IS NOT NULL AND l.remote_scan_id IS NOT NULL
   AND l.outcome_unknown=0 AND o.finished_at=l.settled_at AND b.received_at=l.settled_at`).get(id)
 if(!source)return
 const pin=JSON.parse(String(source.binding_json))
 const ip=pin?.scope?.targets?.[0]
 if(pin?.kind!=='inband_ssh'||pin.selection!==undefined||!Number.isSafeInteger(pin.originGeneration)||pin.originGeneration<1||
    ![pin.discoverDigest,pin.statusDigest,pin.streamDigest].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))||
    !Number.isSafeInteger(pin.planRevision)||pin.planRevision<1||pin.connectionId!==source.provider_id||pin.revision!==source.provider_revision||
    !Array.isArray(pin.scope?.targets)||Object.keys(pin.scope).length!==1||pin.scope.targets.length!==1||typeof ip!=='string'||isIP(ip)!==4)return
 return {source,ip:ip as string,originGeneration:pin.originGeneration as number,planRevision:pin.planRevision as number,
   sourceSha:digest(JSON.stringify(source))}
}
export function nativeReceiptIn(d:Sql,id:string){
 const row=d.prepare('SELECT * FROM discovery_native_receipts WHERE lease_id=?').get(id)
 if(!row)return // Historical or non-native: unproven, never a synthesized success.
 const source=nativeSourceIn(d,id),json=String(row.receipt_json),proof=JSON.parse(json)
 if(!source||proof.sourceSha!==source.sourceSha||proof.requested!==source.ip||digest(json)!==row.receipt_sha256)
   throw Error('native_receipt_changed')
 return {...source,proof:proof as Record<string,unknown>,digest:String(row.receipt_sha256)}
}

// Settled marked jobs cannot be restored without their original receipt.
// Unsent/dropped claims and legacy records predate that obligation.
export function validateNativeReceiptsIn(d:Sql){
 const missing=d.prepare(`SELECT 1 FROM discovery_scan_leases l WHERE l.settled_at IS NOT NULL AND l.submitted_at IS NOT NULL
  AND l.remote_scan_id IS NOT NULL AND CASE WHEN json_valid(binding_json) THEN json_extract(binding_json,'$.originGeneration') END IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM discovery_native_receipts n WHERE n.lease_id=l.lease_id) LIMIT 1`).get()
 if(missing)throw Error('native_receipt_missing')
 for(const row of d.prepare('SELECT lease_id FROM discovery_native_receipts').all())nativeReceiptIn(d,String(row.lease_id))
}
