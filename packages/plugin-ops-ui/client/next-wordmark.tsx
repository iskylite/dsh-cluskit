import { BrandWordmark, isDarwinDesktop } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { nextBadgeSvg } from './next-badge.ts'

const badgeSource = 'data:image/svg+xml,' + encodeURIComponent(nextBadgeSvg)
const overlay = { position: 'absolute', inset: 0, pointerEvents: 'none' } as const

// The official name ends at x=181.348 minus the native viewBox offset of 26.
// Keep its theme-dependent edge, and position the static badge in the same canvas.
function NextWordmark() {
  return <span data-next-wordmark="" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, position: 'relative', width: 188, height: 24 }}>
    <BrandWordmark includeMark={false}/>
    <span style={{ ...overlay, backgroundColor: 'currentColor', clipPath: 'inset(5.5px 32.152px 4.5px 153.348px)' }}/>
    <img src={badgeSource} width={188} height={24} alt="" draggable={false} style={overlay}/>
  </span>
}

export function installNextWordmark(slots: SlotRegistry) {
  if (!isDarwinDesktop()) return
  // Keep the stock whale and the Web host's original name slot.
  slots.inject('sidebar.brand.name', () =>
    slots.register({ name: 'sidebar.brand.name', priority: -1 }, NextWordmark))
}
