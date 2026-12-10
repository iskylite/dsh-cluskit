/** Bring the product's durable activities into the pinned DSH native quit inspector through its public plugin seams. */
import type {Context} from '@deepseek-ai/cordis'
import {SessionId} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@cluskit/plugin-ops-store'
import type {} from '@cluskit/plugin-ops-mcp'
import type {} from '@cluskit/plugin-cluster-ledger'
import {assistantId} from './policy.ts'
import type {OpsUiHost} from './host.ts'

type Activity = { active: boolean; plans: { id: string; label: string }[] }

/** Unresolved effects count even in quarantine; enabled scans cannot run there. No projection writes or calls to a peer. */
export function inspectDesktopActivity(ctx: Context): Activity {
  const state = ctx.cluskitDb.readTx(tx => ({
    active: tx.prepare(`SELECT 1 WHERE EXISTS (
      SELECT 1 FROM ops_operations o JOIN ops_waits w USING(operation_id)
      WHERE o.effect_state IN ('prepared','dispatched','unknown') AND w.closed_at IS NULL
    ) OR EXISTS (SELECT 1 FROM discovery_scan_leases WHERE settled_at IS NULL AND submitted_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM publications WHERE status IN ('dispatched','unknown'))`).get() !== undefined,
    quarantined: tx.prepare('SELECT recovery_quarantine FROM runtime_state WHERE singleton=1').get()?.recovery_quarantine !== 0,
  }))
  const plans = state.quarantined ? [] : ctx.cluskitLedger.discovery.listPlans().filter(plan => {
    if (!plan.enabled || typeof plan.nextScheduledAt !== 'number') return false
    if(plan.reviewState==='needs_review')return false
    if('review' in plan&&plan.review){try{ctx.opsMcp.discoveryCatalog({connectionId:plan.connectionId,...plan.review});return true}catch{return false}}
    return ctx.cluskitLedger.discovery.isPlanAvailable(plan.planId)
  }).map(plan=>({id:plan.planId,label:plan.name}))
  return {active:state.active,plans}
}

export function installDesktopLifecycle(ctx: Context, host: Pick<OpsUiHost,'openAssistant'>): void {
  if (process.env.CLUSKIT_DESKTOP_SHELL !== '1') return
  // The pinned quit inspector only has “interrupted” and “will not run”
  // warnings. Neither is true for work owned by the independent control plane.
  // The native host still warns for its own active agent turns and schedules.
  if (ctx.cluskitDb.controlPlane?.role === 'ui') return
  ctx.inject(['jobs'], (native) => {
    const jobs = native.get('jobs')
    const store = native.cluskitDb
    const subscribe = store.onWriteCommit
    if (!jobs || !subscribe) throw new Error('Cluskit Desktop needs the native jobs and committed store lifecycle')
    let stopped = false, checking = false, reported = false
    let settleJob: (() => void) | undefined
    native.on('workspace/session-activity', async ({sessionId}, next) => {
      const rest = await next()
      if (sessionId !== native.cluskitDb.readTx(assistantId)) return rest
      const {plans} = inspectDesktopActivity(native)
      return plans.length ? [...rest,{kind:'schedule',items:plans}] : rest
    })
    const watch = new AbortController()
    async function collect(id: string, owner: ReturnType<typeof SessionId>) {
      // A live waiter consumes this internal watch's settlement instead of
      // letting tool-jobs wake the model for a duplicate background notice.
      while (!watch.signal.aborted) {
        const outcome = await jobs.wait(id,86_400_000,owner,watch.signal)
        if (outcome.status === 'running' || outcome.status === 'stopping') continue
        jobs.remove(id,owner)
        return
      }
    }
    const refresh = async (afterCommit = false) => {
      if (stopped || checking) return
      checking = true
      try {
        const state = inspectDesktopActivity(native)
        if (!state.active) settleJob?.()
        if (!state.active && !state.plans.length) return
        const persisted = native.cluskitDb.readTx(assistantId)
        // Loading a cold session may write its native persistence. Leave this
        // strictly outside the synchronous post-commit observer.
        if(afterCommit && (!persisted || !native.agents.get(SessionId(persisted)))){
          queueMicrotask(()=>{void refresh()})
          return
        }
        const sessionId = SessionId(persisted ?? (await host.openAssistant()).sessionId)
        if (!native.agents.get(sessionId)) {
          const reopened = await native.sessionController.resolveAgent(sessionId)
          if ('error' in reopened) throw new Error('Cannot attach the native quit activity to the personal timeline')
        }
        if (stopped || !state.active || settleJob || !inspectDesktopActivity(native).active) return
        // This native job is the local watch, not an execution or cancellation handle for the remote job.
        // Removing it does not alter Wait, operation claims, holds, retries or credentials.
        const id = jobs.start({
          // Native JobRegistry treats merged kind names as an opaque id prefix.
          kind:'cluskit-watch', label:'跟踪未结运维作业', owner:sessionId,
          run:()=>{
            let resolveOutcome!: (outcome: {status:'completed'|'killed'}) => void
            const done = new Promise<{status:'completed'|'killed'}>(resolve=>{resolveOutcome=resolve})
            settleJob = () => {settleJob=undefined;resolveOutcome({status:'completed'})}
            return {done,cancel:()=>{settleJob=undefined;resolveOutcome({status:'killed'})}}
          }
        })
        reported = false
        void collect(id,sessionId).catch(() => {
          if (!watch.signal.aborted) native.logger.warn('Cluskit could not collect its local quit watch')
        })
      } catch {
        // Do not emit target names or endpoint/configuration data into native logs.
        if (!reported) native.logger.warn('Cluskit could not attach its native quit activity; retrying locally')
        reported = true
      } finally { checking = false }
    }
    native.effect(() => {
      const detach = jobs.attachController('cluskit-desktop-observer')
      const unlisten = subscribe.call(store,()=>{void refresh(true)})
      void refresh()
      const interval = setInterval(() => { void refresh() }, 500)
      interval.unref()
      return () => { stopped=true; clearInterval(interval); unlisten(); settleJob?.(); watch.abort(); detach() }
    })
  })
}

declare module '@deepseek-ai/dsh-workspace/types' {
  interface SessionActivityKindMap { schedule: true }
}
