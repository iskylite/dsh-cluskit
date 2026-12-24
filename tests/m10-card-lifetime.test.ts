import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { ActionCardRegistry } from '../packages/plugin-ops-ui/node_modules/@deepseek-ai/dsh-client-ui-action-cards/src/client/registry.ts'
import { installBusinessCards } from '../packages/plugin-ops-ui/client/biz-cards.tsx'
import { AssistantStore } from '../packages/plugin-ops-ui/client/model.ts'

const actions = [
  'cluskit.action.review',
  'cluskit.discovery.review',
  'cluskit.benchmark.preview',
  'cluskit.pod.delivery_gate',
  'cluskit.delivery.gate',
  'cluskit.mcp.tool_review',
  'cluskit.workspace.publish',
  'cluskit.chart.metric_view',
  'intake.gaps',
  'intake.template',
  'intake.batch_precheck',
  'intake.seed_confirm',
  'intake.seed_review',
  'intake.diff_actions',
  'intake.dual_sync',
  'intake.template_diff',
  'intake.ledger_field_diff',
  'cluskit.task.proposal',
  'cluskit.artifact.stage',
  'cluskit.auth.credential',
]
const seat = 'conversation.chat.turnTail'
const nativeId = '@deepseek-ai/dsh-client-ui-action-cards'

it('removes all eight Ops card bodies without replacing the native reader on each plugin reload', async () => {
  const host = new Context()
  // Only the slot surface is a fixture; the long-lived registry and the two
  // reloadable owners use the pinned host ActionCardRegistry and real Cordis fibers.
  const registry = new ActionCardRegistry(host)
  const nativeReader = { options: { id: nativeId, order: 0 }, module: nativeId, component: () => null, inject: () => ({}) }
  const visible = [nativeReader]
  const slots = {
    inject: vi.fn((name: string, install: () => () => void) => {
      expect(name).toBe(seat)
      return install()
    }),
    entries: vi.fn((name: string) => {
      expect(name).toBe(seat)
      return visible
    }),
    subscribe: vi.fn((_name: string, _listener: () => void) => unsubscribe),
    register: vi.fn((options: { id: string; order: number; priority: number }, component: () => null) => {
      expect(options).toMatchObject({ id: nativeId, priority: -15 })
      const decorated = { ...nativeReader, component }
      visible.push(decorated)
      return () => {
        const index = visible.indexOf(decorated)
        if (index >= 0) visible.splice(index, 1)
      }
    }),
  }
  const unsubscribe = vi.fn()
  const noRpc = vi.fn(async (): Promise<never> => { throw Error('registration must not send an RPC') })
  const store = new AssistantStore(async () => { throw Error('registration must not open a session') })
  try {
    host.provide('actionCards', registry)
    host.provide('slots', slots)
    const removeNative = registry.register({ action: 'host.fixture', locale: 'actionCards', Body: () => null })
    const onlyNative = registry.source.getSnapshot()
    const nativeBody = onlyNative.get('host.fixture')
    expect(nativeBody).toBeDefined()
    const mounted: ReadonlyMap<string, unknown>[] = []
    for (let reload = 0; reload < 2; reload++) {
      const owner = await host.plugin({
        name: 'cluskit-card-reload-fixture',
        inject: ['actionCards', 'slots'],
        apply(ctx) { installBusinessCards(ctx, store, noRpc) },
      })
      const bodies = registry.source.getSnapshot()
      mounted.push(bodies)
      expect([...bodies.keys()]).toEqual(['host.fixture', ...actions])
      expect(bodies.get('host.fixture')).toBe(nativeBody)
      expect(visible).toEqual([nativeReader])
      expect(visible[0]).toBe(nativeReader)
      await owner.dispose()
      expect([...registry.source.getSnapshot()]).toEqual([...onlyNative])
      expect(visible).toEqual([nativeReader])
      expect(slots.inject).not.toHaveBeenCalled()
      expect(slots.subscribe).not.toHaveBeenCalled()
      expect(slots.register).not.toHaveBeenCalled()
    }
    for (const action of actions) expect(mounted[0]!.get(action)).not.toBe(mounted[1]!.get(action))
    expect(noRpc).not.toHaveBeenCalled()
    removeNative()
    expect(registry.source.getSnapshot().size).toBe(0)
  } finally {
    store.close()
    await host.fiber.dispose()
  }
})
