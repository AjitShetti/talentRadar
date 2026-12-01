import type { Page, Route } from '@playwright/test'
import { API_URL, expect, test } from './fixtures'

/**
 * The system design whiteboard (Excalidraw) still opens and works next to the kit's Radix packages.
 * Excalidraw pins @radix-ui/react-popover 1.1.6 and its internals, and the kit's Radix packages are
 * pinned to that same batch so each layer internal exists once (ui-kit.rules.spec.ts): this is the
 * test that a bump of either one breaks the board. Needs no API and no account: the session is a
 * seeded token and every call is answered here (as shell.spec.ts does).
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, PUT, POST, PATCH, DELETE, OPTIONS',
}
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) })

const SLUG = 'live-delivery-eta'
const DESIGN_PAGE = {
  problem: {
    slug: SLUG, title: 'Live delivery ETA', minutes: 30, topics: ['streams'], summary: 'Show customers a live arrival time.',
    context: ['Riders send their location every few seconds.'], must_handle: ['50,000 riders at dinner time'], show_in_answer: ['The main components'], live: null,
  },
  day: '2026-11-01', answer: null, editable: true, done: false, last_answer_day: null, feedback: null, feedback_problem: null,
}

async function signIn(page: Page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('talentradar_token', 'e2e-token')
      localStorage.setItem('talentradar_email', 'asha@example.com')
    } catch { /* storage blocked */ }
  })
  await page.route(url => url.href.startsWith(API_URL), route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const { pathname } = new URL(request.url())
    if (pathname === '/health') return json(route, 200, { status: 'ok' })
    if (pathname === '/api/v1/profile/') return json(route, 200, { onboarding_completed: true, profile: {}, mail_enabled: false })
    if (pathname === '/api/v1/agent/briefing') return json(route, 200, { generated_at: '2026-11-30T04:00:00Z', headline: '', cards: [], hidden_count: 0, stats: {} })
    if (pathname === '/api/v1/routine') return json(route, 200, { has_routine: false, blocks: [], done_today: [], day: '2026-11-30', tour_seen: true, onboarding_completed: true })
    if (pathname.startsWith('/api/v1/practice/design/')) {
      if (request.method() === 'PUT') return json(route, 200, { day: DESIGN_PAGE.day, saved_at: '2026-11-01T10:00:00Z' })
      return json(route, 200, DESIGN_PAGE)
    }
    return json(route, 404, { detail: 'Not mocked.' })
  })
}

test('the whiteboard renders, and its colour popover opens and closes on Escape', async ({ page, errors: _errors }) => {
  await signIn(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/practice/design/${SLUG}`)
  await expect(page.getByRole('heading', { name: 'Live delivery ETA' })).toBeVisible()
  const board = page.locator('.pr-whiteboard .excalidraw')
  await expect(board).toBeVisible({ timeout: 60_000 })

  // A drawn box brings up the properties panel, whose colour swatch opens a Radix popover.
  await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true })
  const area = await page.locator('.pr-whiteboard').boundingBox()
  if (!area) throw new Error('the whiteboard has no box')
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2)
  await page.mouse.down()
  await page.mouse.move(area.x + area.width / 2 + 160, area.y + area.height / 2 + 90, { steps: 6 })
  await page.mouse.up()

  await page.locator('.color-picker__button.active-color').first().click()
  const popover = page.locator('[data-radix-popper-content-wrapper]')
  await expect(popover).toBeVisible()
  await expect(popover.getByText('Hex code')).toBeVisible()

  // Escape belongs to the popover's own layer: it closes, and the board and the page stay.
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()
  await expect(board).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Live delivery ETA' })).toBeVisible()
})
