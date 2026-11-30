import { expect, test, type Page } from '@playwright/test'

/**
 * The dot ground on /dev/ground, a bench that mounts AppShell with a fixed load and a mock
 * Overview. Needs no API. The user's one condition is checked in pixels: no dot is drawn
 * under any line of text, any button or link, the nav or the day line, at the heaviest load.
 *
 * /dev/ground is a 404 in a production build, so this spec needs `next dev`.
 */

async function open(page: Page, load = 6) {
  await page.goto(`/dev/ground?load=${load}`)
  await expect(page.locator(`canvas.dot-ground[data-load="${load}"]`)).toBeAttached()
  await frames(page)
}

/** Two animation frames, plus a draw interval, so whatever changed has been measured and drawn. */
const frames = (page: Page) => page.evaluate(() => new Promise<void>(done => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80)))
}))

/**
 * Canvas pixels with any alpha inside each visible text line, control and the nav, each grown by
 * 2 px. Measured here independently of the component, the way a reader would see the page.
 */
const dotsUnder = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.dot-ground')
  if (!canvas) throw new Error('no ground')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no context')
  const scale = canvas.width / canvas.clientWidth
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const rects: DOMRect[] = []
  const add = (r: DOMRect) => { if (r.width > 0 && r.height > 0) rects.push(r) }
  const range = document.createRange()
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue
    const parent = node.parentElement
    if (!parent || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName)) continue
    range.selectNodeContents(node)
    for (const r of range.getClientRects()) add(r)
  }
  document.querySelectorAll('a, button, [role=button], input, select, textarea, .topnav, .day-line').forEach(el => {
    for (const r of el.getClientRects()) add(r)
  })
  let lit = 0
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor((r.left - 2) * scale)), x1 = Math.min(width, Math.ceil((r.right + 2) * scale))
    const y0 = Math.max(0, Math.floor((r.top - 2) * scale)), y1 = Math.min(height, Math.ceil((r.bottom + 2) * scale))
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[(y * width + x) * 4 + 3] > 0) lit++
  }
  return lit
})

const drawn = (page: Page) => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.dot-ground')!
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  let lit = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) lit++
  return lit
})

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
})

test('at the heaviest load no dot is drawn under any text, button or the nav', async ({ page }) => {
  await open(page)
  expect(await drawn(page)).toBeGreaterThan(5000)
  expect(await dotsUnder(page)).toBe(0)
})

test('text added after load is cleared within a frame', async ({ page }) => {
  await open(page)
  await page.evaluate(() => {
    const p = document.createElement('p')
    p.textContent = 'A line that arrived late, long enough to cross the field where the dots are thickest, '.repeat(3)
    document.querySelector('.page-wrap')!.prepend(p)
  })
  await frames(page)
  expect(await dotsUnder(page)).toBe(0)
})

test('after scrolling the window and the inner scroller, text is still clear', async ({ page }) => {
  await open(page)
  await page.mouse.wheel(0, 700)
  await frames(page)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300)
  expect(await dotsUnder(page)).toBe(0)
  await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('[data-bench="scroller"] [data-radix-scroll-area-viewport]')!
    viewport.scrollIntoView({ block: 'center' })
    viewport.scrollTop = 160
  })
  await frames(page)
  expect(await dotsUnder(page)).toBe(0)
})

test('text in an open dialog is clear', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Open a dialog', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.waitForTimeout(400)
  await frames(page)
  expect(await dotsUnder(page)).toBe(0)
})

test('at 375 px wide no dot is under text', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await open(page)
  expect(await drawn(page)).toBeGreaterThan(1000)
  expect(await dotsUnder(page)).toBe(0)
})

test('with reduced motion the ground draws once and holds still', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const shot = () => page.evaluate(() => document.querySelector<HTMLCanvasElement>('canvas.dot-ground')!.toDataURL())
  const first = await shot()
  await page.waitForTimeout(300)
  expect(await shot()).toBe(first)
  expect(await dotsUnder(page)).toBe(0)
})

test('no load means a plain ground', async ({ page }) => {
  await page.goto('/dev/ground?load=none')
  await expect(page.locator('canvas.dot-ground[data-load="none"]')).toBeAttached()
  await frames(page)
  expect(await drawn(page)).toBe(0)
})
