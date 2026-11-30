import { expect, test, type Locator, type Page } from '@playwright/test'
import { THEME_KEY } from '../lib/theme'

/**
 * The components in components/ui and components/magicui, looked at through /dev/ui, the gallery
 * that renders each one in every variant and size. Needs no account and no API. The rules that
 * need no browser are in ui-kit.rules.spec.ts. `open` asks for reduced motion unless a test says
 * otherwise, so only the tests of motion itself see anything move.
 *
 * /dev/ui is a 404 in a production build, so this spec needs `next dev` (which `npx playwright test`
 * starts) or a non-production build, and fails fast on the missing gallery against `next start`.
 */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function open(
  page: Page,
  width: number,
  theme: 'dark' | 'light' = 'dark',
  motion: 'reduce' | 'no-preference' = 'reduce'
) {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ reducedMotion: motion, colorScheme: theme })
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

/** The box of an element as its four edges, so a test can say "touches the right edge". */
async function edges(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('no box: the element is not rendered')
  return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height }
}

const sheet = (page: Page) => page.getByRole('dialog')

test('sheet slides from the right on desktop and from the bottom on a phone', async ({ page }) => {
  await open(page, 1440)
  await button(page, 'Open sheet').click()
  await expect(sheet(page)).toBeVisible()
  await expect.poll(async () => (await edges(sheet(page))).right).toBeCloseTo(1440, 0)
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toBeHidden()

  // Below 700px a sheet asked for the right is a sheet from the bottom.
  await page.setViewportSize({ width: 375, height: 812 })
  await button(page, 'Open sheet').click()
  await expect(sheet(page)).toBeVisible()
  await expect.poll(async () => (await edges(sheet(page))).bottom).toBeCloseTo(812, 0)
  expect((await edges(sheet(page))).left).toBeCloseTo(0, 0)
  expect((await edges(sheet(page))).right).toBeCloseTo(375, 0)
})

test('sheet traps focus, closes on Escape and returns focus', async ({ page }) => {
  await open(page, 1440)
  const trigger = button(page, 'Open sheet')
  await trigger.click()
  await expect(sheet(page)).toBeVisible()
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), `Tab ${i + 1} stays inside the sheet`).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('sheet close is a word', async ({ page }) => {
  await open(page, 1440)
  await button(page, 'Open sheet').click()
  const close = sheet(page).getByRole('button', { name: 'Close', exact: true })
  await expect(close).toBeVisible()
  await expect(close).toHaveAttribute('data-variant', 'ghost')
  await expect(close).toHaveAttribute('data-size', 'sm')
  expect(await close.textContent()).toBe('Close')
  await close.click()
  await expect(sheet(page)).toBeHidden()
})

test('dialog and sheet titles are semibold, as rule 5 says', async ({ page }) => {
  await open(page, 1440)
  const weight = (title: Locator) => title.evaluate(el => getComputedStyle(el).fontWeight)
  await button(page, 'Open sheet').click()
  expect(await weight(sheet(page).getByRole('heading', { name: 'Saved search' }))).toBe('600')
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toBeHidden()
  await button(page, 'Open dialog').click()
  expect(await weight(sheet(page).getByRole('heading', { name: 'Delete this search?' }))).toBe('600')
})

test('dialog closes with the same word', async ({ page }) => {
  await open(page, 1440)
  await button(page, 'Open dialog').click()
  await expect(sheet(page)).toBeVisible()
  await sheet(page).getByRole('button', { name: 'Close', exact: true }).click()
  await expect(sheet(page)).toBeHidden()
  await expect(button(page, 'Open dialog')).toBeFocused()
})

test('segmented moves with arrow keys', async ({ page }) => {
  await open(page, 1440)
  const group = page.getByRole('radiogroup', { name: 'Gallery stage' })
  const radios = group.getByRole('radio')
  await expect(radios).toHaveCount(3)
  await expect(radios.first()).toHaveAttribute('aria-checked', 'true')
  // Onboarding puts a Segmented inside a form, so a segment must never be a submit button.
  await expect(radios.first()).toHaveAttribute('type', 'button')

  await radios.first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(radios.nth(1)).toHaveAttribute('aria-checked', 'true')
  await expect(radios.first()).toHaveAttribute('aria-checked', 'false')
  await expect(radios.nth(1)).toBeFocused()
  // The sliding pill sits under the chosen segment.
  const pill = group.locator('.seg-pill')
  await expect.poll(async () => (await edges(pill)).left).toBeCloseTo((await edges(radios.nth(1))).left, 0)

  await page.keyboard.press('ArrowLeft')
  await expect(radios.first()).toHaveAttribute('aria-checked', 'true')
  // The ends wrap, as they do today.
  await page.keyboard.press('ArrowLeft')
  await expect(radios.last()).toHaveAttribute('aria-checked', 'true')
  await expect(radios.last()).toBeFocused()
})

test('segmented is one tab stop and a click picks a segment', async ({ page }) => {
  await open(page, 1440)
  const radios = page.getByRole('radiogroup', { name: 'Gallery stage' }).getByRole('radio')
  expect(await radios.evaluateAll(items => items.filter(item => (item as HTMLElement).tabIndex === 0).length)).toBeLessThanOrEqual(1)
  await radios.nth(2).click()
  await expect(radios.nth(2)).toHaveAttribute('aria-checked', 'true')
  // Clicking the chosen segment again does not clear it.
  await radios.nth(2).click()
  await expect(radios.nth(2)).toHaveAttribute('aria-checked', 'true')
})

test('a tie between tailwind.css and globals.css goes to globals.css, in dev and in a build', async ({ page }) => {
  // `.seg-item` (globals.css) and `.rounded-pill` (tailwind.css, used by every Button) are one class
  // each and both set the radius. Whichever sheet comes later wins. Next puts the two in a different
  // order in `next dev` and `next build` unless globals.css imports tailwind.css itself, and then it
  // is globals.css that is later in both. /login exists in a production build, which /dev/ui does not,
  // so this runs unchanged against `next start` (E2E_BASE_URL=http://localhost:3100).
  await page.goto('/login')
  const radius = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.className = 'seg-item rounded-pill'
    document.body.append(probe)
    const value = getComputedStyle(probe).borderTopLeftRadius
    probe.remove()
    return value
  })
  expect(radius).toBe('9px')
})

/** The alpha of a computed colour: `rgba(0, 0, 0, 0.6)` or `color(srgb 0 0 0 / 0.6)`. No fourth number means opaque. */
function alphaOf(css: string): number {
  const numbers = css.match(/[\d.]+/g)?.map(Number) ?? []
  return numbers.length > 3 ? numbers[3] : 1
}

for (const theme of ['dark', 'light'] as const) {
  test(`a sheet dims the page behind it in the ${theme} theme`, async ({ page }) => {
    await open(page, 1440, theme)
    await button(page, 'Open sheet').click()
    const scrim = page.locator('[data-overlay]')
    await expect(scrim).toBeVisible()
    const dim = alphaOf(await scrim.evaluate(el => getComputedStyle(el).backgroundColor))
    // Black at 60% on the dark theme and 40% on the light one: dark-tinted in both.
    expect(dim).toBeGreaterThan(0.3)
    expect(dim).toBeLessThan(0.7)
    // The panel itself is a solid surface, not the page showing through.
    expect(alphaOf(await sheet(page).evaluate(el => getComputedStyle(el).backgroundColor))).toBe(1)
    await expect(sheet(page)).toHaveAttribute('data-side', 'right')
  })
}

test('overlays move only when motion is allowed', async ({ page }) => {
  await open(page, 1440)
  const animation = (locator: Locator) => locator.evaluate(el => getComputedStyle(el).animationName)
  await button(page, 'Open sheet').click()
  await expect(sheet(page)).toBeVisible()
  expect(await animation(sheet(page))).toBe('none')
  expect(await animation(page.locator('[data-overlay]'))).toBe('none')
  await page.keyboard.press('Escape')
  await expect(sheet(page)).toBeHidden()

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await button(page, 'Open sheet').click()
  // Read it before the 300ms slide is over: a sheet that does not move has no animation name.
  await expect(sheet(page)).toBeVisible()
  expect(await animation(sheet(page))).toBe('enter')
})

test('a dropdown menu opens, moves with the arrows, checks an item and gives focus back', async ({ page }) => {
  await open(page, 1440)
  const trigger = button(page, 'Open menu')
  await trigger.click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  expect(await menu.evaluate(el => getComputedStyle(el).zIndex)).toBe('70')

  const closed = page.getByRole('menuitemcheckbox', { name: 'Show closed roles' })
  const reposts = page.getByRole('menuitemcheckbox', { name: 'Show reposts' })
  await expect(closed).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('menuitemradio', { name: 'Newest first' })).toHaveAttribute('aria-checked', 'true')
  // The tick is CSS: nothing in the menu is an svg.
  await expect(menu.locator('svg')).toHaveCount(0)

  await reposts.click()
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.click()
  await expect(reposts).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('a dropdown submenu opens with the right arrow', async ({ page }) => {
  await open(page, 1440)
  await button(page, 'Open menu').click()
  const more = page.getByRole('menuitem', { name: 'More' })
  await more.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('menuitem', { name: 'Export' })).toBeVisible()
  await expect(more.locator('.caret')).toHaveCount(1)
})

// One copy of every Radix layer internal (see ui-kit.rules.spec.ts): when a menu and the sheet or dialog
// around it each carried their own, Escape closed both, a click in the menu counted as outside the
// sheet, and the sheet's focus trap took focus back from the menu.
for (const [layer, trigger, menuName] of [
  ['sheet', 'Open sheet with menu', 'Sheet menu'],
  ['dialog', 'Open dialog with menu', 'Dialog menu'],
] as const) {
  async function openMenuIn(page: Page) {
    await open(page, 1440)
    await button(page, trigger).click()
    await expect(sheet(page)).toBeVisible()
    const menuTrigger = sheet(page).getByRole('button', { name: menuName, exact: true })
    await menuTrigger.click()
    await expect(page.getByRole('menu')).toBeVisible()
    return menuTrigger
  }

  test(`Escape in a menu inside a ${layer} closes the menu alone`, async ({ page }) => {
    const menuTrigger = await openMenuIn(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
    await expect(sheet(page)).toBeVisible()
    await expect(menuTrigger).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
    await expect(button(page, trigger)).toBeFocused()
  })

  test(`a menu inside a ${layer} keeps focus when the arrows move`, async ({ page }) => {
    await openMenuIn(page)
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeFocused()
  })

  test(`choosing a menu item inside a ${layer} leaves the ${layer} open`, async ({ page }) => {
    const menuTrigger = await openMenuIn(page)
    await page.getByRole('menuitem', { name: 'Archive' }).click()
    await expect(page.getByRole('menu')).toBeHidden()
    await expect(sheet(page)).toBeVisible()
    await expect(menuTrigger).toBeFocused()
  })
}

test('menu items are 44px tall on a phone', async ({ page }) => {
  await open(page, 375)
  await button(page, 'Open menu').click()
  expect((await page.getByRole('menuitem', { name: 'Settings' }).boundingBox())?.height).toBeGreaterThanOrEqual(44)
})

test('tabs change panel with the arrow keys', async ({ page }) => {
  await open(page, 1440)
  const tabs = page.getByRole('tablist', { name: 'Gallery tabs' }).getByRole('tab')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel')).toHaveText('Eleven roles match this search.')
  await tabs.first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('tabpanel')).toHaveText('Four companies are hiring for it.')
})

test('an accordion section opens and closes, and its arrow is a caret', async ({ page }) => {
  await open(page, 1440)
  const why = page.getByRole('button', { name: 'Why is this role shown?' })
  await expect(why).toHaveAttribute('aria-expanded', 'false')
  await why.click()
  await expect(why).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('It matches your title and was posted')).toBeVisible()
  await expect(why.locator('.caret')).toHaveCount(1)
  await why.click()
  await expect(why).toHaveAttribute('aria-expanded', 'false')
})

test('a navigation menu opens its panel and its trigger ends in a caret', async ({ page }) => {
  await open(page, 1440)
  const trigger = page.getByRole('button', { name: 'Job hunt' })
  await expect(trigger.locator('.caret')).toHaveCount(1)
  await trigger.click()
  await expect(page.getByRole('link', { name: 'Applications' })).toBeVisible()
  await expect(trigger).toHaveAttribute('data-state', 'open')
})

test('a toggle group is a radiogroup of one pressed item, or a toolbar of several', async ({ page }) => {
  await open(page, 1440)
  const range = page.getByRole('radiogroup', { name: 'Gallery range' }).getByRole('radio')
  await expect(range.nth(1)).toHaveAttribute('aria-checked', 'true')
  await range.first().click()
  await expect(range.first()).toHaveAttribute('aria-checked', 'true')
  await expect(range.nth(1)).toHaveAttribute('aria-checked', 'false')
  const sources = page.getByRole('toolbar', { name: 'Gallery sources' }).getByRole('button')
  await sources.first().click()
  await sources.last().click()
  await expect(sources.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(sources.last()).toHaveAttribute('aria-pressed', 'true')
})

test('segmented links are a labelled nav with the current page marked', async ({ page }) => {
  await open(page, 1440)
  const nav = page.getByRole('navigation', { name: 'Gallery pages' })
  await expect(nav.getByRole('link', { name: 'Kit' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: 'Login' })).not.toHaveAttribute('aria-current', /.*/)
  // The pill sits under the current link.
  const pill = nav.locator('.seg-pill')
  await expect.poll(async () => (await edges(pill)).left).toBeCloseTo((await edges(nav.getByRole('link', { name: 'Kit' }))).left, 0)
})

/* ── components/magicui: the four motion details ─────────────────────────────────────────── */

const RUPEES = '1,21,28,855'

/**
 * React puts its fiber on a DOM node when it hydrates it, so this is "the page is interactive".
 * The server's HTML already carries the final figure and visible content, so a test that reads it
 * before this would pass for a component that never looked at the motion setting.
 */
async function hydrated(locator: Locator) {
  await expect.poll(() => locator.evaluate(el => Object.keys(el).some(key => key.startsWith('__reactFiber')))).toBe(true)
}

test('ticker lands on the formatted value', async ({ page }) => {
  await open(page, 1440, 'dark', 'no-preference')
  const ticker = page.locator('#gallery-ticker')
  // Below the fold it has not started: a ticker counts once it is in view, not when the page loads.
  await expect(ticker).toHaveText('0')
  await ticker.scrollIntoViewIfNeeded()
  await page.waitForTimeout(2000)
  // Rupees are grouped the Indian way: lakh and crore, not thousand and million.
  await expect(ticker).toHaveText(RUPEES)
})

test('reduced motion shows the final value at once', async ({ page }) => {
  await open(page, 1440)
  const ticker = page.locator('#gallery-ticker')
  // Fail in seconds, not at the test timeout, when the gallery has no ticker.
  await expect(ticker).toBeAttached()
  expect(await ticker.textContent()).toBe(RUPEES)
  // Then once React owns the page: a ticker that ignored the setting would be back at 0 by now.
  await hydrated(ticker.locator('span'))
  await ticker.scrollIntoViewIfNeeded()
  expect(await ticker.textContent()).toBe(RUPEES)

  const pulse = page.locator('#gallery-pulse')
  await hydrated(pulse.locator('[data-ui]').first())
  const names = await pulse.evaluate(root =>
    [root, ...root.querySelectorAll('*')].map(el => getComputedStyle(el).animationName)
  )
  expect(names.length).toBeGreaterThan(3)
  expect(new Set(names)).toEqual(new Set(['none']))
})

test('a pulse dot is an 8px dot with its word, and pulses only when motion is allowed', async ({ page }) => {
  await open(page, 1440, 'dark', 'no-preference')
  const pulse = page.locator('#gallery-pulse')
  for (const label of ['Live', 'Now', 'Down']) await expect(pulse.getByText(label, { exact: true })).toBeVisible()
  const dot = pulse.locator('[data-pulse-dot]').first()
  expect((await dot.boundingBox())?.width).toBe(8)
  expect((await dot.boundingBox())?.height).toBe(8)
  const ring = pulse.locator('[data-pulse-ring]').first()
  await expect.poll(() => ring.evaluate(el => getComputedStyle(el).animationName)).toBe('ping')
  // The dot is the state; the ring is the movement. The dot itself never moves.
  expect(await dot.evaluate(el => getComputedStyle(el).animationName)).toBe('none')
})

test('a pulse dot has no ring at all when motion is reduced', async ({ page }) => {
  await open(page, 1440)
  const pulse = page.locator('#gallery-pulse')
  await hydrated(pulse.locator('[data-ui]').first())
  await expect(pulse.locator('[data-pulse-ring]')).toHaveCount(0)
  await expect(pulse.locator('[data-pulse-dot]')).toHaveCount(3)
})

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`an animated list slides in only the rows added after it mounted (${motion})`, async ({ page }) => {
    // Records every row inserted already dimmed, which is how a row that is about to slide in arrives.
    await page.addInitScript(() => {
      const dimmed: string[] = []
      ;(window as unknown as { __dimmed: string[] }).__dimmed = dimmed
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of Array.from(record.addedNodes)) {
            if (node instanceof HTMLElement && node.closest('#gallery-list') && node.style.opacity !== '' && Number(node.style.opacity) < 1) {
              dimmed.push(node.textContent ?? '')
            }
          }
        }
      }).observe(document, { childList: true, subtree: true })
    })
    await open(page, 1440, 'dark', motion)
    const dimmed = () => page.evaluate(() => (window as unknown as { __dimmed: string[] }).__dimmed)
    const rows = page.locator('#gallery-list [role="listitem"]')
    await expect(rows).toHaveCount(3)
    await hydrated(rows.first())
    // The three that were there at mount are never dimmed.
    expect(await dimmed()).toEqual([])

    await button(page, 'Add a role').click()
    await expect(rows).toHaveCount(4)
    await expect(rows.first()).toContainText('Staff engineer')
    if (motion === 'no-preference') {
      await expect.poll(dimmed).toHaveLength(1)
      expect((await dimmed())[0]).toContain('Staff engineer')
    } else {
      expect(await dimmed()).toEqual([])
    }
    await expect(rows.first()).toHaveCSS('opacity', '1')
    // The old rows were not touched.
    expect(await dimmed()).toHaveLength(motion === 'no-preference' ? 1 : 0)
  })
}

test('blur fade unblurs once, on first view', async ({ page }) => {
  await open(page, 1440, 'dark', 'no-preference')
  const block = page.locator('#gallery-blur-fade > *').first()
  // Below the fold it waits, faded and blurred.
  await expect.poll(() => block.evaluate(el => getComputedStyle(el).opacity)).toBe('0')
  expect(await block.evaluate(el => getComputedStyle(el).filter)).toContain('blur(')

  await block.scrollIntoViewIfNeeded()
  await expect(block).toHaveCSS('opacity', '1')
  await expect.poll(() => block.evaluate(el => getComputedStyle(el).filter)).toBe('none')

  // Once: scrolling away and back does not hide it again.
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForTimeout(300)
  expect(await block.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
})

test('blur fade shows its content at once when motion is reduced', async ({ page }) => {
  await open(page, 1440)
  const block = page.locator('#gallery-blur-fade > *').first()
  await expect(block).toHaveCSS('opacity', '1')
  await hydrated(block)
  expect(await block.evaluate(el => getComputedStyle(el).opacity)).toBe('1')
  expect(await block.evaluate(el => getComputedStyle(el).filter)).toBe('none')
})
