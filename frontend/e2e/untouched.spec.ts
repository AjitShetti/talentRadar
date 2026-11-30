import { expect, test } from '@playwright/test'
import { THEME_KEY } from '../lib/theme'
import { API_URL } from './fixtures'

/**
 * Pages the shadcn migration does not touch must look the same after it. Each is shot at a
 * desktop and a phone width in both themes, and the baselines were taken before Tailwind was
 * installed. A difference here means a Tailwind rule reached a page that never asked for one.
 *
 * Each shot is the first screen only (the viewport, not the whole page): a full-page PNG of the
 * landing page is 3 MB, and a rule that reaches a page shows on the first screen as it does lower
 * down. The baselines are Windows renderings (`-chromium-win32.png`), so the spec skips elsewhere:
 * a Linux run would only write new files. Record them again on Windows with `--update-snapshots`.
 *
 * Needs no API, but answers the page's /health ping itself: with nothing on :8000 the page shows
 * its "Starting the server" strip, with a ticking clock, from 2.5 s after load, so a screenshot
 * taken a moment earlier or later would differ. Motion is off (reduced motion, animations
 * disabled), which also freezes the prism canvas on its settled frame, so two runs of unchanged
 * code draw the same pixels. The canvas is not masked: on the sign-in page it fills the
 * viewport, and a mask would blank the whole baseline.
 */

test.skip(process.platform !== 'win32', 'baselines are recorded on Windows')

const PAGES = [
  { name: 'login', path: '/login' },
  { name: 'check', path: '/check' },
  { name: 'landing', path: '/' },
] as const

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
] as const

const THEMES = ['dark', 'light'] as const

for (const { name, path } of PAGES) {
  for (const { width, height } of WIDTHS) {
    for (const theme of THEMES) {
      test(`${name} at ${width} in ${theme} is unchanged`, async ({ page }) => {
        await page.setViewportSize({ width, height })
        await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
        await page.addInitScript(([key, value]) => {
          try { localStorage.setItem(key, value) } catch { /* storage blocked */ }
        }, [THEME_KEY, theme])

        await page.route(`${API_URL}/health`, route => route.fulfill({
          status: 200, json: { status: 'ok' }, headers: { 'access-control-allow-origin': '*' },
        }))

        await page.goto(path)
        await page.evaluate(() => document.fonts.ready)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)

        await expect(page).toHaveScreenshot(`${name}-${width}-${theme}.png`, {
          animations: 'disabled',
          maxDiffPixelRatio: 0.002,
        })
      })
    }
  }
}
