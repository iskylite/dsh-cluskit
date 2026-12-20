import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const OUT_DIR = resolve('docs/verification/evidence/ui-v2-parity')

test.describe('UI V2 Visual Parity (Settings, Natural-Width Tabs, Backup Import/Export)', () => {
  test('verifies natural-width SegmentedTabs and full-width 每日 03:00 select trigger', async ({ page }) => {
    mkdirSync(OUT_DIR, { recursive: true })
    const url = process.env.CLUSKIT_WEB_URL
    test.skip(!url, 'Set CLUSKIT_WEB_URL to run against live cluskit-web instance')
    await page.goto(url!, { waitUntil: 'networkidle' })
    await page.getByText('Cluskit 运维').first().click()
    await page.waitForSelector('.cluskit-settings-tabs')

    // Assert natural-width SegmentedTabs (not flex: 1 stretched)
    const tabMetrics = await page.evaluate(() => {
      const nav = document.querySelector('.cluskit-settings-tabs')!
      const tabs = [...nav.querySelectorAll('[role="tab"]')]
      return {
        navWidth: nav.getBoundingClientRect().width,
        parentWidth: nav.parentElement!.getBoundingClientRect().width,
        flexValues: tabs.map(t => getComputedStyle(t).flexGrow),
      }
    })
    expect(tabMetrics.flexValues.every(g => g === '0')).toBe(true)
    expect(tabMetrics.navWidth).toBeLessThanOrEqual(tabMetrics.parentWidth)

    await page.locator('.cluskit-settings-tabs [role="tab"]:has-text("备份")').first().click()
    const sched = page.locator('.cluskit-backup-schedule-select').first()
    const box = await sched.boundingBox()
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(124)
    expect(await sched.innerText()).toContain('每日 03:00')
    await page.screenshot({ path: resolve(OUT_DIR, 'parity-backup-check.png') })
  })
})
