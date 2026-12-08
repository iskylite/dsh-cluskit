/** Render the checked-in, transparent orca and its porcelain squircle to the macOS app icon. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

if (process.versions.node !== '24.22.3') throw new Error('Render with Node 24.22.3.')
const assets = new URL('../packages/bundle-cluskit/assets/', import.meta.url)
const mark = readFileSync(new URL('orca-mark.svg', assets), 'utf8')
const shapes = /^<svg[^>]*>([\s\S]*?)<\/svg>\s*$/u.exec(mark)?.[1]
if (!shapes) throw new Error('Missing color orca geometry.')
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="porcelain" x1="0%" y1="0%" x2="72%" y2="100%">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F2F4F7"/>
    </linearGradient>
  </defs>
  <path d="M350 100H674C755 100 798 103 839 122C870 136 888 154 902 185C921 226 924 269 924 350V674C924 755 921 798 902 839C888 870 870 888 839 902C798 921 755 924 674 924H350C269 924 226 921 185 902C154 888 136 870 122 839C103 798 100 755 100 674V350C100 269 103 226 122 185C136 154 154 136 185 122C226 103 269 100 350 100Z"
    fill="url(#porcelain)" stroke="#DDE2E9" stroke-width="1.5"/>
  <g transform="translate(130.7 118.4) scale(6.15)">${shapes}</g>
</svg>`
const executablePath = process.env.CLUSKIT_CHROMIUM_EXECUTABLE ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({executablePath})
try {
  const page = await browser.newPage({viewport: {width: 1024,height: 1024}, deviceScaleFactor: 1})
  await page.goto('data:image/svg+xml,' + encodeURIComponent(svg))
  await page.screenshot({path: fileURLToPath(new URL('icon-macos.png', assets)), omitBackground: true})
} finally {
  await browser.close()
}
