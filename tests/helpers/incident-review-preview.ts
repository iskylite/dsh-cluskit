import { Context } from '@deepseek-ai/cordis'
import { expect, vi } from 'vitest'
import { acquireRuntimeOwner } from '../../packages/plugin-ops-store/src/index.ts'
import { startExperienceConsumer } from '../../packages/plugin-rsi-eval/src/index.ts'
import { OpsUiRemote } from '../../packages/plugin-ops-ui/src/index.ts'
import { createHash } from 'node:crypto'
import type { servingFixture } from '../fixtures/serving-domain.ts'
import { ServingService } from '../../packages/plugin-cluskit-ops/src/serving-service.ts'
import { ReplayEval } from '../../packages/plugin-rsi-eval/src/replay-eval.ts'
type Fixture = Awaited<ReturnType<typeof servingFixture>>
const hash = (s:string) => createHash('sha256').update(s).digest('hex')

export async function assertIncidentPreview(f: Fixture, incidentId: string, revision: number, blocked:string[]) {
  const { db } = f
  const calls = f.calls()
  // No more embedded work. Release the sole lock before the daemon turn.
  f.domain.owner.close()
  const owner = acquireRuntimeOwner(f.home,'daemon')
  try {
    const warn = vi.fn()
    const observer = startExperienceConsumer(db, owner, warn)
    try { await new Promise(resolve=>setImmediate(resolve)) }
    finally { observer.close() }
    expect(warn).not.toHaveBeenCalled()
  } finally { owner.close() }
  const taskId = String(db.readTx(d=>d.prepare('SELECT task_id FROM incidents WHERE incident_id=?').get(incidentId)!.task_id))
  const changes = () => db.readTx(d=>d.prepare('SELECT total_changes() n').get()!.n)
  const model = vi.fn(async()=>{throw Error('no model allowed')})
  const replay = new ReplayEval(f.store,model,f.root+'/preview')
  // Register the real Typert remote under Cordis, with a local peer stub.
  const ctx=new Context()
  let principal='guest', serving=f.service
  ctx.accessor('invocation',{get:()=>({peer:{principal:{kind:principal}}}) as unknown as Context['invocation']})
  ctx.provide('typert',{} as Context['typert'])
  ctx.provide('cluskitDb',f.store)
  ctx.provide('rsiEval',{ replay } as Context['rsiEval'])
  ctx.provide('cluskitUi',{} as Context['cluskitUi'])
  ctx.provide('cluskitOps',{ get serving(){return serving} } as Context['cluskitOps'])
  await ctx.plugin(OpsUiRemote)
  try {
    const input = { sessionId:'owner-session', taskId, incidentId, expectedRevision:revision,
      expectedControlRevision:1, expectedBindingRevision:1, expectedGeneration:1 }
    const read = (q:unknown, kind='owner', service=f.service) => {
      const before = changes()
      principal=kind; serving=service
      try { return ctx.cluskitUiRemote.dockIncidentReview(q) }
      finally { expect(changes()).toEqual(before) }
    }
    expect(()=>ctx.cluskitUiRemote.dockIncidentReview(input)).toThrow('ops_ui_owner_required')
    const preview = read(input)
    expect(preview).toMatchObject({ state:'evidence_matches', scope:'node',
      bodySha256:expect.stringMatching(/^[a-f0-9]{64}$/), sourceSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
      previewSha256:expect.stringMatching(/^[a-f0-9]{64}$/) })
    if (preview.state!=='evidence_matches') throw new Error('no preview')
    expect(preview.profileRevision).toBe(f.profile.revision)
    expect(preview.sourceSha256).toBe(db.readTx(d=>d.prepare('SELECT source_sha256 FROM incident_recovery_review_events').get()!.source_sha256))
    expect(hash(preview.body)).toBe(preview.bodySha256)
    expect(Object.keys(preview).sort()).toEqual(['state','scope','body','profileRevision','sourceSha256','bodySha256','previewSha256'].sort())
    expect(JSON.stringify(preview)).not.toMatch(/https?:|\/tmp\/|private|credential|token|owner-session|secret/i)
    for(const raw of blocked)expect(JSON.stringify(preview)).not.toContain(raw)
    const pin = { ...input, expectedPreviewSha256:preview.previewSha256 }
    expect(read(pin)).toEqual(preview)
    expect(()=>read(input,'guest')).toThrow('ops_ui_owner_required')
    expect(()=>read({...input,expectedPreviewSha256:'bad'})).toThrow('invalid_ops_ui_request')
    expect(()=>read({...input,expectedGeneration:0})).toThrow('invalid_ops_ui_request')
    expect(()=>read({...input,scope:'global'})).toThrow()
    expect(()=>read({...input,principal:'owner'})).toThrow()
    for (const stale of [{sessionId:'other'}, {taskId:'other'}, {taskId:f.benchmarkTaskId}, {incidentId:'other'}, {expectedRevision:revision+1},
      {expectedControlRevision:2},{expectedBindingRevision:2},{expectedGeneration:2},{expectedPreviewSha256:'0'.repeat(64)}]) {
      expect(read({...pin,...stale})).toEqual({state:'unavailable'})
    }
    for (const profiles of [[],[{...f.profile,name:'changed'}],[{...f.profile,probe:{...f.profile.probe,revision:f.profile.probe.revision+1}}]]) {
      const service = new ServingService(f.store,f.nhc,f.gateway,profiles,f.clock.now)
      try { expect(read(pin,'owner',service)).toEqual({state:'unavailable'}) }
      finally { await service.close() }
    }
    const stopped=new ServingService(f.store,f.nhc,f.gateway,[f.profile],f.clock.now)
    await stopped.close()
    expect(read(pin,'owner',stopped)).toEqual({state:'unavailable'})
    // Model missing or inconsistent snapshots without altering original audited rows.
    for (const [name,projection] of [
      ['experience_candidates',"SELECT candidate_id,task_id,source_kind,counter_artifact_id,summary,draft_skill_md||' altered' AS draft_skill_md,status,created_at FROM main.experience_candidates"],
      ['rsi_candidate_sources',"SELECT candidate_id,source_key,'{}' AS source_json FROM main.rsi_candidate_sources"],
      ['mcp_connection_tools',"SELECT * FROM main.mcp_connection_tools WHERE tool_name<>'task_status'"],
      ['action_binding_heads',"SELECT binding_id,version,0 AS enabled FROM main.action_binding_heads"],
      ['ops_assets',"SELECT object_ref,kind,lifecycle_state,revision,'wrong' AS physical_key FROM main.ops_assets"],
      ['runtime_state',"SELECT singleton,recovery_generation,1 AS recovery_quarantine FROM main.runtime_state"],
      ['runtime_state',"SELECT singleton,recovery_generation+1 AS recovery_generation,recovery_quarantine FROM main.runtime_state"],
      ['assistant_task_owners',"SELECT * FROM main.assistant_task_owners WHERE 0"],
      ['assistant_display_bindings',"SELECT assistant_id,display_session_id,revision+2 AS revision FROM main.assistant_display_bindings"],
      ['serving_observations',"SELECT rowid AS rowid,* FROM main.serving_observations WHERE outcome<>'unhealthy'"],
    ] as const) {
      db.writeTx(d=>d.exec('CREATE TEMP VIEW '+name+' AS '+projection))
      try { expect(read(pin),name).toEqual({state:'unavailable'}) }
      finally { db.writeTx(d=>d.exec('DROP VIEW temp.'+name)) }
      expect(read(pin)).toEqual(preview)
    }
    const credential=vi.spyOn(f.gateway,'actionConnectionIdentityIn').mockReturnValue('drift')
    try { expect(read(pin)).toEqual({state:'unavailable'}) }
    finally { credential.mockRestore() }
    const staleNHC=vi.spyOn(f.nhc,'sourceIn').mockImplementation(()=>{throw Error('unavailable')})
    try { expect(read(pin)).toEqual({state:'unavailable'}) }
    finally { staleNHC.mockRestore() }
    const fail = vi.spyOn(f.gateway,'servingReadCatalogIn').mockImplementation(()=>{throw new Error('private://temporary.local')})
    try { expect(read(pin)).toEqual({state:'unavailable'}) }
    finally { fail.mockRestore() }
    expect(read(pin)).toEqual(preview)
    db.writeTx(d=>d.exec("UPDATE experience_candidates SET status='rejected' WHERE source_kind='incident_recovery_review'"))
    expect(read(pin)).toEqual({state:'unavailable'})
    expect(read(input)).toEqual({state:'unavailable'})
  } finally { await ctx.fiber.dispose(); replay.close() }
  expect(model).not.toHaveBeenCalled()
  expect(f.calls()).toEqual(calls)
}
