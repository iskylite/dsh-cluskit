import { BrandWordmark, isDarwinDesktop } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'

// The original name's viewBox starts at 26. Its 52×14 badge ends at 181.348.
// Fill the two inside corners so both halves meet at the same edge in either theme.
function NextWordmark() {
  return <svg width="188" height="24" viewBox="0 0 188 24" aria-hidden="true">
    <BrandWordmark includeMark={false}/>
    <rect x="153.348" y="5.5" width="2" height="14" fill="currentColor"/>
    <g transform="translate(155.348 5.5)">
      <path d="M0 0H30Q32 0 32 2V12Q32 14 30 14H0Z" fill="#F5222D"/>
      <g fill="white">
        <path transform="translate(-149.596 -5.5)" d="M153.58 9.57005L153.591 8.93205H154.46L157.584 15.51V16.137H156.704L153.58 9.57005ZM158.024 16.137H156.968L156.88 8.93205H158.024V16.137ZM154.24 16.137H153.096V8.93205H154.152L154.24 16.137Z"/>
        <path transform="translate(-149.596 -5.5)" d="M159.963 8.93205H161.206V16.137H159.963V8.93205ZM160.095 9.96605V8.93205H164.858V9.96605H160.095ZM160.095 16.137V15.103H164.902V16.137H160.095ZM160.095 13.013V11.99H164.374V13.013H160.095Z"/>
        <path d="M16.58 3.432H17.99L19.457 6.023L20.931 3.432H22.307L20.173 6.934L22.429 10.637H21.002L19.432 7.889L17.864 10.637H16.475L18.73 6.957Z"/>
        <path d="M23.31 3.432H28.5V4.51H26.525V10.637H25.282V4.51H23.31Z"/>
      </g>
    </g>
  </svg>
}

export function installNextWordmark(slots: SlotRegistry) {
  if (!isDarwinDesktop()) return
  // Keep the stock whale and the Web host's original name slot.
  slots.inject('sidebar.brand.name', () =>
    slots.register({ name: 'sidebar.brand.name', priority: -1 }, NextWordmark))
}
