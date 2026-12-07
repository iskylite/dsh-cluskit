import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type { ScheduledBackupReceipt } from './settings-backup-contract.ts'

type State = ScheduledBackupReceipt['state']
type Reason = NonNullable<ScheduledBackupReceipt['reason']>
type Entry = ScheduledBackupReceipt & { expectedGeneration: number; instanceDigest: string; archiveDigest: string | null }
const identity = /^[0-9a-f]{64}$/u
export const scheduledId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u
const timeline = 15 * 60_000

function ensurePrivateFile(file: string, forCreate: boolean) {
  if (forCreate && !lstatSync(file, { throwIfNoEntry: false })) {
    try { closeSync(openSync(file, 'wx', 0o600)) }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return false
  if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
    throw Error('backup_sidecar_unsafe')
  return true
}
function privateDir(home: string) {
  if (typeof process.getuid !== 'function') throw Error('backup_offline_host_unsupported')
  const dir = join(realpathSync(home), 'clusclaw')
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) throw Error('backup_sidecar_unsafe')
  return dir
}
export function backupInstanceDigest(home: string) {
  const dir = privateDir(home), file = join(dir, 'instance.key')
  ensurePrivateFile(file, false)
  const dirInfo = lstatSync(dir,{bigint:true})
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const i = fstatSync(fd)
    if (!i.isFile() || i.nlink !== 1 || i.size !== 32 || i.uid !== process.getuid?.() || (i.mode & 0o077) !== 0)
      throw Error('backup_instance_changed')
    return createHash('sha256').update(dirInfo.dev.toString()+':'+dirInfo.ino+'\0').update(readFileSync(fd)).digest('hex')
  } finally { closeSync(fd) }
}
const toEntry = (row: Record<string,SQLOutputValue> | undefined): Entry | null => {
  if (!row) return null
  const { id, action, path, state, requested_at, expires_at, settled_at, result_json, reason, generation, instance_digest, archive_digest } = row
  if (typeof id !== 'string' || !scheduledId.test(id) || (action !== 'backup' && action !== 'restore') || typeof path !== 'string'
    || typeof instance_digest !== 'string' || !identity.test(instance_digest) || (archive_digest !== null && (typeof archive_digest !== 'string' || !identity.test(archive_digest))))
    throw Error('backup_sidecar_unsafe')
  return { id, action, path, state:state as State, requestedAt:Number(requested_at), expiresAt:Number(expires_at),
    settledAt:settled_at === null ? null : Number(settled_at), result:result_json === null ? null : JSON.parse(String(result_json)),
    reason:reason as ScheduledBackupReceipt['reason'], expectedGeneration:Number(generation), instanceDigest:instance_digest, archiveDigest:archive_digest }
}
export const publicReceipt = (job: Entry): ScheduledBackupReceipt => {
  const { expectedGeneration: _generation, instanceDigest: _instance, archiveDigest: _archive, ...receipt } = job
  return receipt
}

/** Independent small sidecar: a backup or restore must never write to this
 * live database. It is not part of either archive, and never authorizes MCP. */
export class BackupQueue {
  constructor(private readonly home: string, private readonly now: () => number = Date.now) {}
  private withDb<T>(create: boolean, fn: (db: DatabaseSync) => T): T | null {
    const file = join(privateDir(this.home), 'offline-backup.sqlite')
    if (!ensurePrivateFile(file, create)) return null
    const db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA busy_timeout=2500; PRAGMA trusted_schema=OFF')
      if (create) db.exec(`
        CREATE TABLE IF NOT EXISTS requests(
          id TEXT PRIMARY KEY, action TEXT NOT NULL CHECK(action IN ('backup','restore')), path TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('waiting','running','completed','failed','expired','cancelled')),
          requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER, generation INTEGER NOT NULL,
          instance_digest TEXT NOT NULL, archive_digest TEXT, result_json TEXT, reason TEXT
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS one_offline_request ON requests((1)) WHERE state IN ('waiting','running');
      `)
      return fn(db)
    } finally { db.close() }
  }
  private write<T>(create: boolean, fn: (db: DatabaseSync) => T) {
    return this.withDb(create, db => {
      db.exec('BEGIN IMMEDIATE')
      try { const value = fn(db);db.exec('COMMIT');return value }
      catch (e) { if (db.isTransaction) db.exec('ROLLBACK');throw e }
    })
  }
  private expire(db: DatabaseSync) {
    const t = this.now()
    db.prepare("UPDATE requests SET state='expired',settled_at=? WHERE state='waiting' AND expires_at<=?").run(t,t)
  }
  latestCurrent() {
    const file=join(privateDir(this.home),'offline-backup.sqlite')
    return ensurePrivateFile(file,false)?this.latest(backupInstanceDigest(this.home)):null
  }
  latest(instanceDigest: string) {
    return this.withDb(false, db => {
      const row = toEntry(db.prepare('SELECT * FROM requests WHERE instance_digest=? ORDER BY requested_at DESC,rowid DESC LIMIT 1').get(instanceDigest))
      if (!row) return null
      const receipt = publicReceipt(row)
      return receipt.state === 'waiting' && this.now() >= receipt.expiresAt ? { ...receipt,state:'expired' as const,settledAt:receipt.expiresAt } : receipt
    })
  }
  get(id: string) { return this.withDb(false,db => toEntry(db.prepare('SELECT * FROM requests WHERE id=?').get(id))) }
  request(input: Pick<Entry,'id'|'action'|'path'|'expectedGeneration'|'archiveDigest'|'instanceDigest'>) {
    return this.write(true, db => {
      this.expire(db)
      const existing = toEntry(db.prepare('SELECT * FROM requests WHERE id=?').get(input.id))
      if (existing) {
        if (existing.action!==input.action || existing.path!==input.path || existing.expectedGeneration!==input.expectedGeneration ||
          existing.archiveDigest!==input.archiveDigest || existing.instanceDigest!==input.instanceDigest) throw Error('backup_request_conflict')
        return { job:publicReceipt(existing), start:false }
      }
      if (db.prepare("SELECT 1 FROM requests WHERE state IN ('waiting','running')").get()) throw Error('backup_schedule_in_progress')
      const t = this.now()
      db.prepare("INSERT INTO requests(id,action,path,state,requested_at,expires_at,generation,instance_digest,archive_digest) VALUES(?,?,?,'waiting',?,?,?,?,?)")
        .run(input.id,input.action,input.path,t,t+timeline,input.expectedGeneration,input.instanceDigest,input.archiveDigest)
      return { job:publicReceipt(toEntry(db.prepare('SELECT * FROM requests WHERE id=?').get(input.id))!), start:true }
    })!
  }
  cancel(id: string, generation: number, instance: string) {
    return this.write(false,db => {
      this.expire(db)
      const row = toEntry(db.prepare('SELECT * FROM requests WHERE id=?').get(id))
      if (!row || row.expectedGeneration!==generation || row.instanceDigest!==instance) throw Error('backup_request_conflict')
      if (row.state === 'cancelled' || row.state === 'expired') return publicReceipt(row)
      if (row.state !== 'waiting') throw Error('backup_schedule_in_progress')
      db.prepare("UPDATE requests SET state='cancelled',settled_at=? WHERE id=? AND state='waiting'").run(this.now(),id)
      return publicReceipt(toEntry(db.prepare('SELECT * FROM requests WHERE id=?').get(id))!)
    })
  }
  claim(id: string) {
    return this.write(false, db => {
      this.expire(db)
      return db.prepare("UPDATE requests SET state='running' WHERE id=? AND state='waiting'").run(id).changes === 1
    }) ?? false
  }
  finish(id: string, value: NonNullable<ScheduledBackupReceipt['result']>) {
    this.write(false,db => db.prepare("UPDATE requests SET state='completed',settled_at=?,result_json=? WHERE id=? AND state='running'")
      .run(this.now(),JSON.stringify(value),id))
  }
  fail(id: string, reason: Reason, allowed: 'waiting' | 'running') {
    this.write(false,db => {
      this.expire(db)
      db.prepare("UPDATE requests SET state='failed',settled_at=?,reason=? WHERE id=? AND state=?").run(this.now(),reason,id,allowed)
    })
  }
  settleExpiry() { this.write(false, db => this.expire(db)) }
}
