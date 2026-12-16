import { lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { acquireStoreOwner, backup, consumePendingReset, restore, type OfflineStoreGuard } from '@cluskit/plugin-ops-store'
import { BackupQueue, backupInstanceDigest, scheduledId } from './settings-backup-queue.ts'
import type { ScheduledBackupReceipt } from './settings-backup-contract.ts'

const classify = (e: unknown): NonNullable<ScheduledBackupReceipt['reason']> => {
  const code = e instanceof Error ? e.message : ''
  if (code.includes('backup_instance_changed') || /unsafe .*lock|unsafe operations directory/u.test(code)) return 'instance_changed'
  if (code.includes('backup_archive_changed')) return 'archive_changed'
  if (code.includes('publication_unsettled')) return 'publication_unsettled'
  return 'archive_validation_failed'
}
const isBusy = (e: unknown) => e instanceof Error && ((e as Error & { errcode?: number }).errcode === 5 || e.message === 'database is locked')
/** One maintenance process, one persisted authorization, no server/model clients. */
export async function performScheduledBackup(home: string,id: string, interval=1000) {
  if (!scheduledId.test(id)) throw Error('invalid_backup_schedule_id')
  const queue = new BackupQueue(home)
  for (;;) {
    const job = queue.get(id)
    if (!job || job.state !== 'waiting') return
    if (Date.now() >= job.expiresAt) {queue.settleExpiry();return}
    let claimed = false
    try {
      if (!lstatSync(home,{throwIfNoEntry:false})?.isDirectory() || backupInstanceDigest(home)!==job.instanceDigest) throw Error('backup_instance_changed')
      // This is merely a cheap availability probe. The actual M3 routine MUST
      // reacquire its own lock and verify identical instance/generation + claim.
      acquireStoreOwner(home).close()
      const guard:OfflineStoreGuard = db => {
        if (backupInstanceDigest(home)!==job.instanceDigest || db.getRuntimeState().recovery_generation!==job.expectedGeneration)
          throw Error('backup_instance_changed')
        if (!queue.claim(id)) throw Error('backup_claim_withdrawn')
        claimed = true
      }
      if (job.action==='backup') {
        const result = backup(home,job.path,guard)
        queue.finish(id,{generation:result.generation,sha256:result.sha256,files:result.files})
      } else {
        if (!job.archiveDigest) throw Error('backup_archive_changed')
        const result = restore(home,job.path,{guard,manifestDigest:job.archiveDigest})
        queue.finish(id,{generation:result.generation,sha256:result.sha256})
      }
      return
    } catch(e) {
      if(!claimed && isBusy(e)){await wait(interval);continue}
      if(!claimed && e instanceof Error && e.message==='backup_claim_withdrawn')return
      queue.fail(id,classify(e),claimed?'running':'waiting');return
    }
  }
}

export async function performScheduledReset(home: string, interval = 1000, timeoutMs = 300_000) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    try {
      consumePendingReset(home, false)
      return
    } catch (e) {
      if (isBusy(e)) { await wait(Math.min(interval, Math.max(0, deadline - performance.now()))); continue }
      return
    }
  }
}

// Built workspace/packaged host invokes this module by its pinned absolute file
// path using the same trusted Node runtime. This opens no Agent/DSH web profile.
if (import.meta.main) {
  const [home,id,...extra] = process.argv.slice(2)
  if (!home||!id||extra.length||resolve(home)!==home) process.exitCode=2
  else if (id === '--reset') {
    try { await performScheduledReset(home) }
    catch { process.exitCode = 1 }
  }
  else try { await performScheduledBackup(home,id) }
  catch { process.exitCode=1 }
}
