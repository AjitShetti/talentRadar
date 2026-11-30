import { expect, test, type Locator, type Page } from '@playwright/test'
import { THEME_KEY } from '../lib/theme'

/**
 * The components in components/ui, looked at through /dev/ui, the gallery that renders each one
 * in every variant and size. Needs no account and no API. The rules that need no browser are in
 * ui-kit.rules.spec.ts.
 */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function open(page: Page, width: number, theme: 'dark' | 'light' = 'dark') {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
  await page.addInitScript(([key, value]) => {
    try { localStorage.setItem(key, value) } catch { /* storage blocked */ }
  }, [THEME_KEY, theme])
  await page.goto('/dev/ui')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  // Fail in seconds, not at the test timeout, when the gallery is missing (a 404 has no buttons).
  await expect(button(page, 'Default default')).toBeVisible()
}

test('buttons are 36px on desktop and 44px on a phone', async ({ page }) => {
  await open(page, 1440)
  const desktop = await button(page, 'Default default').boundingBox()
  expect(desktop?.height).toBe(36)
  expect((await button(page, 'Default sm').boundingBox())?.height).toBe(30)
  expect((await button(page, 'Default lg').boundingBox())?.height).toBe(44)

  await page.setViewportSize({ width: 375, height: 812 })
  expect((await button(page, 'Default default').boundingBox())?.height).toBe(44)
  expect((await button(page, 'Default sm').boundingBox())?.height).toBe(44)
  expect((await button(page, 'Default lg').boundingBox())?.height).toBe(44)
})

for (const theme of ['dark', 'light'] as const) {
  test(`buttons stand out in the ${theme} theme`, async ({ page }) => {
    await open(page, 1440, theme)
    const ground = await page.evaluate(() => {
      const s = getComputedStyle(document.body)
      return `${s.backgroundImage}|${s.backgroundColor}`
    })
    for (const name of ['Default default', 'Secondary default']) {
      const own = await button(page, name).evaluate(el => {
        const s = getComputedStyle(el)
        return `${s.backgroundImage}|${s.backgroundColor}`
      })
      expect(own, `${name} must not be the page's own background`).not.toBe(ground)
    }
  })
}

test('no horizontal overflow at 375', async ({ page }) => {
  await open(page, 375)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  const long = page.locator('#long')
  await expect(long).toBeVisible()
  expect(await long.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('no svg icons inside ui controls', async ({ page }) => {
  await open(page, 1440)
  expect(await page.locator('[data-ui]').count()).toBeGreaterThan(0)
  await expect(page.locator('[data-ui] svg')).toHaveCount(0)
})

test('the gallery carries every variant and size it names', async ({ page }) => {
  await open(page, 1440)
  for (const variant of ['Default', 'Secondary', 'Ghost', 'Link', 'Destructive']) {
    for (const size of ['sm', 'default', 'lg']) {
      const one = button(page, `${variant} ${size}`)
      await expect(one).toHaveAttribute('data-variant', variant.toLowerCase())
      await expect(one).toHaveAttribute('data-size', size)
    }
  }
})

/** `rgb(44, 117, 255)` or `color(srgb 0.17 0.46 1)` (what a color-mix resolves to), as whole 0-255 channels. */
function channels(css: string): number[] {
  const numbers = css.match(/[\d.]+/g)?.map(Number) ?? []
  return css.startsWith('color(') ? numbers.slice(0, 3).map(n => Math.round(n * 255)) : numbers.slice(0, 3)
}

test('focus keeps each control its own shape and shows azure', async ({ page }) => {
  // globals.css squares every :focus-visible element to --r-sm. A pill that turned into a rounded
  // rectangle the moment a keyboard user reached it would be that rule winning over rounded-pill.
  // (next build puts tailwind.css before globals.css, so there a tie goes to globals.css; next dev
  // puts it after. Each control repeats its radius under focus-visible, which wins in both.)
  await open(page, 1440)
  const azure = [44, 117, 255]
  const style = (locator: Locator, property: string) =>
    locator.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property)

  await page.keyboard.press('Tab')
  const focused = page.locator(':focus-visible')
  await expect(focused).toHaveAttribute('data-ui', /.*/)
  expect(await style(focused, 'border-top-left-radius')).toBe('980px')
  expect(await style(focused, 'outline-style')).toBe('solid')
  await expect.poll(async () => channels(await style(focused, 'outline-color'))).toEqual(azure)

  const field = page.getByLabel('Name', { exact: true })
  await field.focus()
  expect(await style(field, 'border-top-left-radius')).toBe('12px')
  // The border eases to azure over 200ms, so wait for it rather than read it mid-way.
  await expect.poll(async () => channels(await style(field, 'border-top-color'))).toEqual(azure)
})
