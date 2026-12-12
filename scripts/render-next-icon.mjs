/** Rasterize the Next macOS artwork at native size for electron-builder. */
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const assets = new URL('../packages/bundle-cluskit/assets/', import.meta.url)
const executablePath = process.env.CLUSKIT_CHROMIUM_EXECUTABLE ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({ executablePath })
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 })
  await page.goto(new URL('next-icon-macos.svg', assets).href)
  await page.screenshot({ path: fileURLToPath(new URL('next-icon-macos.png', assets)), omitBackground: true })
} finally {
  await browser.close()
}
