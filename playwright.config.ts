import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, defineConfig } from '@playwright/test'

function resolveExecutablePath(): string | undefined {
  if (process.env.CLUSKIT_CHROMIUM_EXECUTABLE) return process.env.CLUSKIT_CHROMIUM_EXECUTABLE
  const bundled = chromium.executablePath()
  if (existsSync(bundled)) return undefined
  const match = bundled.match(/^(.*)[\\/]chromium-([^\\/]+)[\\/]/u)
  if (!match) return undefined
  const [, cacheDir, rev] = match
  if (!cacheDir || !rev || !existsSync(cacheDir)) return undefined
  if (existsSync(join(cacheDir, 'chromium_headless_shell-' + rev))) return undefined
  const binary = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell'
  // Fall back to any cached Playwright headless shell rather than forcing full branded Chrome.
  for (const entry of readdirSync(cacheDir).sort().reverse()) {
    if (!entry.startsWith('chromium_headless_shell-')) continue
    const dir = join(cacheDir, entry)
    for (const sub of readdirSync(dir)) {
      const candidate = join(dir, sub, binary)
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

const executablePath = resolveExecutablePath()
const workers = process.env.CLUSKIT_E2E_WORKERS
  ? Number(process.env.CLUSKIT_E2E_WORKERS)
  : process.env.CI ? 2 : 4

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: true,
  workers,
  timeout: 150_000,
  use: {
    viewport: { width: 1280, height: 820 },
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
})
