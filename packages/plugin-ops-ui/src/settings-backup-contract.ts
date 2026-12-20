export type BackupSettingsMethod = 'status' | 'backup' | 'restore' | 'releaseQuarantine' | 'schedule' | 'cancelScheduled' | 'prepareReset' | 'cancelReset' | 'scheduleConfig' | 'setScheduleConfig' | 'exportHot' | 'inspectArchive' | 'importAndRestore' | 'listSnapshots' | 'deleteSnapshot' | 'executeReset'
export const settingsBackupNamespace = 'cluskit.store'
export const ALL_RESET_SCOPES = ['conversations', 'ledger', 'templates', 'mcp', 'policies'] as const
export type ResetScope = (typeof ALL_RESET_SCOPES)[number]
export interface ResetDataSummary {
  tasks: number
  connections: number
  messages: number
  sessions: number
  unsettled: number
  traces?: number
  assets?: number
  benchmarks?: number
  incidents?: number
  templates?: number
  skills?: number
  memories?: number
  modelPolicies?: number
  schedules?: number
}
export interface PendingResetStatus {
  requestedAt: number
  force: boolean
  scopes: ResetScope[]
  counts: ResetDataSummary
  command: string
  workerScheduled: boolean
}
export interface BackupReviewJob {
  id: string
  title: string | null
  taskId: string | null
  sessionId: string | null
  provider: string
  remoteJobId: string | null
  state: 'prepared' | 'dispatched' | 'completed' | 'failed' | 'unknown'
  unsettled: boolean
}
export interface BackupSettingsStatus {
  generation: number
  quarantined: boolean
  lastArchiveFingerprint: string | null
  offlineSupported: boolean
  scheduleSupported: boolean
  latestSchedule: ScheduledBackupReceipt | null
  resetSummary?: ResetDataSummary
  resetPending?: PendingResetStatus | null
  outstanding: { jobs: number; holds: number; waits: number; publications: number }
  review: null | {
    digest: string
    jobs: BackupReviewJob[]
    connections: { name: string; enabled: boolean; handshakeRecorded: boolean; requiresCredentials: boolean }[]
    environment: { name: string; present: boolean }[]
  }
}
export interface OfflineBackupHandoff {
  mode: 'offline_handoff'
  action: 'backup' | 'restore'
  path: string
  command: string
}
export interface ReleaseBackupReceipt { generation: number; releasedAt: number }
export interface BackupScheduleConfig {
  enabled: boolean
  dailyAt: string
  retention: number
  updatedAt: number
}

export interface HotExportReceipt {
  filename: string
  path: string
  sizeBytes: number
  sha256: string
  generation: number
  files: number
  createdAt: number
}
export interface ArchivePreviewReceipt {
  format: 'tar.gz' | 'directory'
  generation: number
  fileCount: number
  sizeBytes: number
  sha256: string
  dependencies: { connection: string; transport: string; endpoint: string; variables: string[] }[]
  summary: ResetDataSummary
  verified: boolean
}
export interface SnapshotItem {
  name: string
  path: string
  sizeBytes: number
  createdAt: number
  sha256: string
}
export interface HotRestoreReceipt {
  generation: number
  quarantined: boolean
  rollbackPath: string
  summary: ResetDataSummary
}
export interface ScheduledBackupReceipt {
  id: string
  action: 'backup' | 'restore'
  path: string
  state: 'waiting' | 'running' | 'completed' | 'failed' | 'expired' | 'cancelled'
  requestedAt: number
  expiresAt: number
  settledAt: number | null
  result: null | { generation: number; sha256: string; files?: number }
  reason: null | 'instance_changed' | 'archive_changed' | 'publication_unsettled' | 'maintenance_unavailable' | 'archive_validation_failed'
}
