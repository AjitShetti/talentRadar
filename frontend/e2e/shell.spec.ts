import type { Locator, Page, Route } from '@playwright/test'
import { THEME_KEY } from '../lib/theme'
import { API_URL, expect, test } from './fixtures'

/**
 * The shell every signed-in page shares: the nav, the account menu and the theme switch.
 *
 * Needs no API and no account (the `account` fixture signs up against the real API, so none of
 * these tests asks for it). The session is a token and an email seeded into localStorage, and
 * every call the shell makes to the API (and the /health ping the page opens with) is answered
 * here, so the suite runs on a machine with nothing on :8000. A call this file does not know is a
 * 404, which every page reads as an ordinary failure.
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, PUT, POST, PATCH, DELETE, OPTIONS',
}
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) })

const ROUTINE = { has_routine: false, blocks: [], done_today: [], day: '2026-11-30', tour_seen: true, onboarding_completed: true }
const BRIEFING = { generated_at: '2026-11-30T04:00:00Z', headline: '', cards: [], hidden_count: 0, stats: {} }
const OUTREACH = { target: { daily: 5, reached_today: 0 }, conversations_started: 0, due: [], threads: [] }

/** Signs in with a seeded session and answers the calls the shell and the pages these tests visit make. */
async function signIn(page: Page, email = 'asha@example.com') {
  await page.addInitScript(([token, address]) => {
    try {
      localStorage.setItem('talentradar_token', token)
      localStorage.setItem('talentradar_email', address)
    } catch { /* storage blocked */ }
  }, ['e2e-token', email])
  await page.route(url => url.href.startsWith(API_URL), route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const { pathname } = new URL(request.url())
    if (pathname === '/health') return json(route, 200, { status: 'ok' })
    if (pathname === '/api/v1/profile/') return json(route, 200, { onboarding_completed: true, profile: {}, mail_enabled: false })
    if (pathname === '/api/v1/agent/briefing') return json(route, 200, BRIEFING)
    if (pathname === '/api/v1/routine') return json(route, 200, ROUTINE)
    if (pathname === '/api/v1/applications/') return json(route, 200, { applications: [], total: 0 })
    if (pathname === '/api/v1/outreach') return json(route, 200, OUTREACH)
    return json(route, 404, { detail: 'Not mocked.' })
  })
}

const main = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const account = (page: Page) => page.getByRole('button', { name: /^Account menu/ })

test.beforeEach(async ({ page }) => {
  // A dark device, so that "System" and "Light" are two different answers.
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
})

test('desktop groups open and lead to their pages', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/dashboard')
  await main(page).getByRole('button', { name: 'Job hunt' }).click()
  await main(page).getByRole('link', { name: 'Applications', exact: true }).click()
  await expect(page).toHaveURL(/\/applications$/)
  // Opened again, the group marks the page the user is on.
  await main(page).getByRole('button', { name: 'Job hunt' }).click()
  await expect(main(page).getByRole('link', { name: 'Applications', exact: true })).toHaveAttribute('aria-current', 'page')
})

test('opening a group and the account menu logs nothing to the console', async ({ page, errors: _errors }) => {
  // Radix NavigationMenu 1.4 gave a function component a ref when a group opened ("Function components
  // cannot be given refs"); the kit now follows the Radix batch Excalidraw pins, where it does not.
  const logged: string[] = []
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') logged.push(`${message.type()}: ${message.text()}`)
  })
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  await main(page).getByRole('button', { name: 'Job hunt' }).click()
  await expect(main(page).getByRole('link', { name: 'Applications', exact: true })).toBeVisible()
  await main(page).getByRole('button', { name: 'Prep' }).hover()
  await expect(main(page).getByRole('link', { name: 'Practice', exact: true })).toBeVisible()
  await account(page).click()
  await expect(page.getByRole('menu')).toBeVisible()
  expect(logged).toEqual([])
})

test('a group menu sits above the day line and the page, and opens on hover', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  await main(page).getByRole('button', { name: 'Prep' }).hover()
  const link = main(page).getByRole('link', { name: 'Practice', exact: true })
  await expect(link).toBeVisible()
  // A row is its page's name and nothing under it, and still a comfortable target.
  await expect(link).toHaveText('Practice')
  expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(36)
  // The link is what the pointer reaches at its own centre: nothing from the page covers the menu.
  const box = await link.boundingBox()
  if (!box) throw new Error('the Practice link has no box')
  const hit = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x, y)
    return el?.closest('a')?.getAttribute('href') ?? null
  }, [box.x + box.width / 2, box.y + box.height / 2])
  expect(hit).toBe('/practice')
})

test('phone nav is a Menu sheet', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/applications')
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  await expect(menu).toBeVisible()
  await expect(page.getByRole('button', { name: 'Job hunt' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Prep' })).toHaveCount(0)
  await menu.click()
  const sheet = page.getByRole('dialog')
  await expect(sheet).toBeVisible()
  // Every page, grouped as the desktop nav groups them.
  for (const name of ['Overview', 'Job hunt', 'Prep', 'Events', 'Find roles', 'Applications', 'Outreach', 'Companies', 'Practice', 'Mock interviews']) {
    await expect(sheet.getByText(name, { exact: true })).toBeVisible()
  }
  await sheet.getByRole('link', { name: 'Outreach', exact: true }).click()
  await expect(page).toHaveURL(/\/outreach$/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
})

test('the Menu button says it opens a dialog before the sheet has loaded, and Escape returns focus to it', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/applications')
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  await expect(menu).toHaveAttribute('aria-haspopup', 'dialog')
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  // (by its hook: Radix hides the rest of the page from the accessibility tree while the sheet is open)
  const button = page.locator('[data-tour="menu"]')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(menu).toBeFocused()
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
})

test('Enter and Space on the avatar open the menu on its first row, before and after it has loaded', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  const first = page.getByRole('menuitem', { name: 'Settings' })
  for (const key of ['Enter', 'Space']) {
    await account(page).focus()
    await page.keyboard.press(key)
    await expect(first).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(account(page)).toBeFocused()
  }
})

test('an avatar whose menu chunk will not load reloads the page instead of doing nothing', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  // A tab opened before a deploy asks for a chunk that is gone.
  let blocked = 0
  await page.route(/AccountMenu/, route => { blocked += 1; return route.abort() })
  await page.evaluate(() => { (window as unknown as { beforeReload?: boolean }).beforeReload = true })
  await account(page).click()
  // A reload is a new window: the marker set before the press is gone.
  await expect.poll(() => page.evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload ?? false)).toBe(false)
  expect(blocked).toBeGreaterThan(0)
  await page.unroute(/AccountMenu/)
  await expect(account(page)).toBeVisible()
})

test('on a phone the tour points at the Menu button for Job hunt and for Prep, which the bar hides', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/applications')
  await account(page).click()
  await page.getByRole('menuitem', { name: 'Take the tour' }).click()
  const tour = page.getByRole('dialog', { name: 'Find roles' })
  await expect(tour).toBeVisible()
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  const cut = page.locator('.tour-cut')

  // The cut-out is the Menu button, and not the empty middle of the page a missing target leaves.
  const aroundMenu = async () => {
    await expect(cut).not.toHaveAttribute('data-none', 'true')
    await expect.poll(async () => {
      const [spot, button] = await Promise.all([cut.boundingBox(), menu.boundingBox()])
      if (!spot || !button) return false
      return spot.x <= button.x && spot.y <= button.y && spot.x + spot.width >= button.x + button.width && spot.y + spot.height >= button.y + button.height
    }, { message: 'the spotlight surrounds the Menu button' }).toBe(true)
  }
  await expect(tour).toContainText('1 of 5')
  await aroundMenu()
  // The card is named by its step, so it is found by its class from here on.
  const card = page.locator('.tour-card')
  for (let step = 2; step <= 4; step++) await card.getByRole('button', { name: 'Next' }).click()
  await expect(card).toContainText('4 of 5')
  await expect(card.getByRole('heading', { name: 'Practice and mock interviews' })).toBeVisible()
  await aroundMenu()
})

test('at 600 the bar fits: nothing scrolls sideways, the track and the avatar stay apart, every target is 44px', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 600, height: 800 })
  await page.goto('/applications')
  await expect(main(page)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(600)

  const track = main(page).locator('ul').first()
  const [brand, trackBox, avatar] = await Promise.all([page.locator('a.brand').boundingBox(), track.boundingBox(), account(page).boundingBox()])
  if (!brand || !trackBox || !avatar) throw new Error('the brand, the track or the avatar has no box')
  expect(brand.x + brand.width, 'the brand ends before the track').toBeLessThanOrEqual(trackBox.x)
  expect(trackBox.x + trackBox.width, 'the track ends before the avatar').toBeLessThanOrEqual(avatar.x)
  expect(avatar.x + avatar.width, 'the avatar stays on the page').toBeLessThanOrEqual(600)

  for (const control of [
    main(page).getByRole('link', { name: 'Overview', exact: true }),
    main(page).getByRole('button', { name: 'Job hunt' }),
    main(page).getByRole('button', { name: 'Prep' }),
    main(page).getByRole('link', { name: 'Events', exact: true }),
    account(page),
  ]) {
    expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  }

  // A group's panel opens inside the page, and its rows are 44px too.
  await main(page).getByRole('button', { name: 'Job hunt' }).click()
  const row = main(page).getByRole('link', { name: 'Applications', exact: true })
  await expect(row).toBeVisible()
  expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  const panel = main(page).getByRole('link', { name: 'Find roles', exact: true }).locator('xpath=ancestor::ul[1]')
  const panelBox = await panel.boundingBox()
  if (!panelBox) throw new Error('the panel has no box')
  expect(panelBox.x).toBeGreaterThanOrEqual(0)
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(600)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(600)
})

test('avatar menu closes on Escape and returns focus', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  const trigger = account(page)
  await expect(trigger).toHaveClass(/user-trigger/)
  await trigger.click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
})

/** A disc with someone's initials: the signed-in address is asha@example.com, so "AS". */
const disc = (scope: Locator) => scope.locator('span[aria-hidden="true"]', { hasText: 'AS' })
const colourOf = (target: Locator) => target.evaluate(el => getComputedStyle(el).color)
const fillOf = (target: Locator) => target.evaluate(el => getComputedStyle(el).backgroundColor)

/** Opens the account menu on /applications at a desktop width (or the given one) and returns it. */
async function openAccountMenu(page: Page, width = 1280) {
  await signIn(page)
  await page.setViewportSize({ width, height: 800 })
  await page.goto('/applications')
  await account(page).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  return menu
}

test('the account menu names the page it opens Settings, as the page is titled', async ({ page, errors: _errors }) => {
  const menu = await openAccountMenu(page)
  await expect(menu.getByRole('menuitem', { name: 'Profile & goals' })).toHaveCount(0)
  const settings = menu.getByRole('menuitem', { name: 'Settings', exact: true })
  await expect(settings).toHaveAttribute('href', '/settings')
  await settings.click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByRole('heading', { name: 'Settings', level: 1, exact: true })).toBeVisible()
})

test('the Appearance label is meta, so it is --faint, as the Menu sheet group headings are', async ({ page, errors: _errors }) => {
  const menu = await openAccountMenu(page)
  const faint = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.className = 'text-faint'
    document.body.append(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  })
  await expect(menu.getByText('Appearance', { exact: true })).toHaveCSS('color', faint)
})

test('Sign out is an ordinary row, not red: it destroys nothing', async ({ page, errors: _errors }) => {
  const menu = await openAccountMenu(page)
  const resume = menu.getByRole('menuitem', { name: 'Resume studio', exact: true })
  const signOut = menu.getByRole('menuitem', { name: 'Sign out', exact: true })
  // The ink of the rows above it, and the same fill when it is pointed at.
  expect(await colourOf(signOut)).toBe(await colourOf(resume))
  await resume.hover()
  await expect.poll(() => fillOf(resume)).not.toBe('rgba(0, 0, 0, 0)')
  const lit = await fillOf(resume)
  await signOut.hover()
  await expect.poll(() => fillOf(signOut)).toBe(lit)
  expect(await colourOf(signOut)).toBe(await colourOf(resume))
})

test('the avatar is 28px in the bar, 36px on a phone and 40px in the panel, its initials 12px', async ({ page, errors: _errors }) => {
  const box = (target: Locator) => target.evaluate(el => {
    const { width, height } = el.getBoundingClientRect()
    return { width, height, font: getComputedStyle(el).fontSize }
  })
  const menu = await openAccountMenu(page)
  // Radix hides the rest of the page from the accessibility tree while the menu is open, so the bar's disc is found by class.
  expect(await box(disc(page.locator('.user-trigger')))).toEqual({ width: 28, height: 28, font: '12px' })
  expect(await box(disc(menu))).toEqual({ width: 40, height: 40, font: '12px' })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await box(disc(account(page)))).toEqual({ width: 36, height: 36, font: '12px' })
})

test('the theme switch pads its track 4px, as the nav track does, and sits in an 8px pad', async ({ page, errors: _errors }) => {
  const padding = (target: Locator) => target.evaluate(el => {
    const style = getComputedStyle(el)
    return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]
  })
  const menu = await openAccountMenu(page)
  const track = menu.getByRole('radiogroup', { name: 'Appearance' })
  expect(await padding(track)).toEqual(['4px', '4px', '4px', '4px'])
  // (by CSS: Radix hides the rest of the page from the accessibility tree while the menu is open)
  expect(await padding(page.locator('nav[aria-label="Main"] ul').first())).toEqual(['4px', '4px', '4px', '4px'])
  const pad = await padding(track.locator('xpath=..'))
  expect([pad[1], pad[2], pad[3]]).toEqual(['8px', '8px', '8px'])
})

test('the name block of the panel sits 8 or 12px from its disc', async ({ page, errors: _errors }) => {
  const menu = await openAccountMenu(page)
  const gap = await disc(menu).locator('xpath=..').evaluate(el => getComputedStyle(el).columnGap)
  expect(['8px', '12px']).toContain(gap)
})

test('the avatar menu can be driven from the keyboard, the theme switch included', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  await account(page).focus()
  await page.keyboard.press('ArrowDown')
  const profile = page.getByRole('menuitem', { name: 'Settings' })
  await expect(profile).toBeFocused()
  // Up from the first row reaches the theme switch (Radix's own roving focus does not see it), and an arrow there chooses.
  await page.keyboard.press('ArrowUp')
  await expect(page.getByRole('radio', { name: 'System' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Light' })).toBeFocused()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  // Down comes back to the rows and runs to the last.
  await page.keyboard.press('ArrowDown')
  await expect(profile).toBeFocused()
  for (const name of ['Resume studio', 'Take the tour', 'Sign out']) {
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name })).toBeFocused()
  }
})

test('Take the tour opens the tour once the menu has closed, and Skip returns focus to the avatar', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  await account(page).click()
  await page.getByRole('menuitem', { name: 'Take the tour' }).click()
  await expect(page.getByRole('menu')).toBeHidden()
  const tour = page.getByRole('dialog', { name: 'Find roles' })
  await expect(tour).toBeVisible()
  await expect(tour).toContainText('1 of 5')
  await tour.getByRole('button', { name: 'Skip' }).click()
  await expect(tour).toBeHidden()
  await expect(account(page)).toBeFocused()
})

test('a long email does not widen the page at 375', async ({ page, errors: _errors }) => {
  const email = `${'a'.repeat(48)}@example.com`
  expect(email).toHaveLength(60)
  await signIn(page, email)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/applications')
  await account(page).click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('aaaaaaaa')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  const box = await menu.boundingBox()
  if (!box) throw new Error('the menu has no box')
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(375)
})

test('theme switch sets data-theme and keeps it across a reload', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/applications')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await account(page).click()
  await page.getByRole('radio', { name: 'Light' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(key => localStorage.getItem(key), THEME_KEY)).toBe('light')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await account(page).click()
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked()
  await page.getByRole('radio', { name: 'System' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})
