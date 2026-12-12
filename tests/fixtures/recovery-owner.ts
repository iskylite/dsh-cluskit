import type {OpsDatabase} from '../../packages/plugin-ops-store/src/db.ts'
import {releaseQuarantine, type RecoveryApproval} from '../../packages/plugin-ops-store/src/restore.ts'
import {SettingsBackup} from '../../packages/plugin-ops-ui/src/settings-backup.ts'

// Never issue a fence or pretend an old writer stopped here. The real
// maintenance restore must have sealed the replacement while holding both locks.
export function releaseReviewed(db:OpsDatabase, home:string, expectedGeneration:number, releaseNote:string) {
  const env={}
  const service=new SettingsBackup({
    readTx:db.readTx.bind(db),
    releaseQuarantine:(g:number,n:string,a?:RecoveryApproval)=>releaseQuarantine(db,g,n,a,home,env),
  },()=>home,env,true,null)
  const review=service.status().review
  if(!review)throw Error('owner review unavailable')
  return service.release({expectedGeneration,reviewDigest:review.digest,reviewedJobs:true,reviewedEnvironment:true,releaseNote})
}
