import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page, Route } from '@playwright/test'
import type { DesignPage, LiveRun, RunSummary } from '../lib/api'
import { API_URL, expect, test } from './fixtures'
import { drawingOf } from './live-test-kit'

/**
 * The system design whiteboard (Excalidraw) still opens and works next to the kit's Radix packages.
 * Excalidraw pins @radix-ui/react-popover 1.1.6 and its internals, and the kit's Radix packages are
 * pinned to that same batch so each layer internal exists once (ui-kit.rules.spec.ts): this is the
 * test that a bump of either one breaks the board. Needs no API and no account: the session is a
 * seeded token and every call is answered here (as shell.spec.ts does).
 *
 * The same file holds the Live day tests that need the real board: a part is put on it, a setting
 * is changed, Go live runs the day in the page and posts what it came to. The scenario and the
 * designs are the ones the problems ship (`data/practice/system_design`, `live-designs/`).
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

// ------------------------------------------------------------------------------- a live problem

const SHIPPED = join(__dirname, '..', '..', 'data', 'practice', 'system_design')
const LUNCH = JSON.parse(readFileSync(join(SHIPPED, '01-lunch-rush-order-status.json'), 'utf8')) as {
  slug: string; title: string; minutes: number; topics: string[]; summary: string; context: string[]; must_handle: string[]; show_in_answer: string[]
  live: { version: number; checks: { id: string; must_handle?: number }[] }
}
const REFERENCE = (JSON.parse(readFileSync(join(__dirname, 'live-designs', `${LUNCH.slug}.json`), 'utf8')) as { reference: Parameters<typeof drawingOf>[0] }).reference
const CHECK_IDS = LUNCH.live.checks.map(check => check.id)

const LIVE_PAGE = {
  ...DESIGN_PAGE,
  problem: {
    slug: LUNCH.slug, title: LUNCH.title, minutes: LUNCH.minutes, topics: LUNCH.topics, summary: LUNCH.summary, context: LUNCH.context,
    must_handle: LUNCH.must_handle, show_in_answer: LUNCH.show_in_answer, live: LUNCH.live,
  },
} as unknown as DesignPage

const ANSWER_AT = '2026-11-01T10:00:00Z'
const answerOf = (elements: unknown[] | null, live_run: LiveRun | null = null) => ({ elements, reasoning: 'Taps go through a queue.', saved_at: ANSWER_AT, live_run })

/** What the server would send back for a posted summary: the same checks, the part's label from the drawing. */
function stored(body: RunSummary, over: Partial<LiveRun> = {}): LiveRun {
  return {
    at: '2026-11-01T11:12:00Z', runs: 1, held: body.checks.filter(check => check.held).length, total: body.checks.length, checks: body.checks,
    cost_inr: body.cost_inr, budget_inr: 45000,
    first_to_give_way: body.first_to_give_way === null ? null : { ...body.first_to_give_way, label: body.first_to_give_way.element_id },
    current: true, ...over,
  }
}

type Seen = { method: string; path: string; body: unknown }
type Serve = { design: DesignPage; onRun?: (route: Route, body: RunSummary) => Promise<void> }

/** The session, and every call answered here; what the page sent to the design routes is returned in order. */
async function signIn(page: Page, serve: Serve = { design: DESIGN_PAGE as unknown as DesignPage }) {
  const seen: Seen[] = []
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
      const method = request.method()
      if (method === 'PUT') {
        seen.push({ method, path: 'answer', body: JSON.parse(request.postData() ?? 'null') })
        return json(route, 200, { day: serve.design.day, saved_at: '2026-11-01T10:00:00Z' })
      }
      if (method === 'POST' && pathname.endsWith('/run')) {
        const body = JSON.parse(request.postData() ?? 'null') as RunSummary
        seen.push({ method, path: 'run', body })
        return serve.onRun ? serve.onRun(route, body) : json(route, 200, stored(body))
      }
      return json(route, 200, serve.design)
    }
    return json(route, 404, { detail: 'Not mocked.' })
  })
  return seen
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

// ------------------------------------------------------------------------------------ Live day

async function openLive(page: Page, serve: Serve) {
  const seen = await signIn(page, serve)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto(`/practice/design/${LUNCH.slug}`)
  await expect(page.getByRole('heading', { name: LUNCH.title })).toBeVisible()
  await expect(page.locator('.pr-whiteboard .excalidraw')).toBeVisible({ timeout: 60_000 })
  return seen
}

const isWhole = (value: unknown) => value === null || (typeof value === 'number' && Number.isInteger(value))

test.describe('Live day', () => {
  test('a part is put on the board, a setting is changed, Go live runs the day and posts what it came to', async ({ page, errors: _errors }) => {
    const seen = await openLive(page, { design: LIVE_PAGE })

    // The problem says it runs live, and what the day is like, without saying when anything happens.
    await expect(page.getByText('System design · about 35 min · runs live')).toBeVisible()
    const day = page.locator('.pr-prose')
    await expect(day.getByText('The day it runs')).toBeVisible()
    await expect(day).toContainText('11:00 to 15:00')
    await expect(day).toContainText('up to 1,100 a second')
    await expect(day).toContainText('Pingly slows down')
    await expect(day).not.toContainText('12:40')

    // The Parts bar drops a labelled box, its settings show, and Instances goes to 3.
    await expect(page.getByRole('group', { name: 'Parts' })).toBeVisible()
    await page.getByRole('group', { name: 'Parts' }).getByRole('button', { name: 'Service', exact: true }).click()
    const settings = page.getByRole('region', { name: 'Service settings' })
    await expect(settings).toBeVisible()
    await settings.getByLabel('Instances').fill('3')
    await settings.getByLabel('Instances').press('Enter')

    // Go live is the primary button, Get feedback sits beside it as the secondary one.
    const goLive = page.getByRole('button', { name: 'Go live' })
    await expect(goLive).toHaveAttribute('data-variant', 'default')
    await expect(page.getByRole('button', { name: 'Get feedback' })).toHaveAttribute('data-variant', 'secondary')
    await goLive.click()

    // What the drawing cannot say is listed above the buttons, and the run goes ahead anyway.
    await expect(page.getByText('Before it runs')).toBeVisible()
    await expect(page.locator('.lv-warn')).toContainText('Nothing calls Service.')
    await expect(page.getByRole('heading', { name: 'Live day' })).toBeVisible()
    await expect(page.locator('.lv-verdict').first()).toHaveText(/Held|Broke/)
    await expect(page.locator('.lv-checks > li')).toHaveCount(CHECK_IDS.length)
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible()
    await expect(page.locator('.pr-section-head').filter({ hasText: 'Live day' })).toContainText('Run 1 · 16:42')

    // It saved the drawing first, then posted the summary: whole numbers, the scenario's checks in its order.
    await expect.poll(() => seen.filter(call => call.path === 'run').length).toBe(1)
    const calls = seen.map(call => call.path)
    expect(calls.indexOf('answer')).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf('answer')).toBeLessThan(calls.indexOf('run'))
    const saved = seen.filter(call => call.path === 'answer').pop()!.body as { elements: { customData?: { tr?: { kind: string; knobs: { instances?: number } } } }[] }
    expect(saved.elements.some(element => element.customData?.tr?.kind === 'service' && element.customData.tr.knobs.instances === 3)).toBe(true)
    const posted = seen.find(call => call.path === 'run')!.body as RunSummary
    expect(posted.scenario_version).toBe(LUNCH.live.version)
    expect(posted.engine_version).toBe('1')
    expect(posted.checks.map(check => check.id)).toEqual(CHECK_IDS)
    for (const check of posted.checks) {
      for (const value of [check.worst_at, check.from, check.to, check.of]) expect(isWhole(value), `${check.id}: ${value}`).toBe(true)
    }
    expect(Number.isInteger(posted.cost_inr)).toBe(true)
    if (posted.first_to_give_way !== null) expect(Number.isInteger(posted.first_to_give_way.at)).toBe(true)
  })

  test('a problem with no live scenario shows no Parts bar and no Go live', async ({ page, errors: _errors }) => {
    await signIn(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(`/practice/design/${SLUG}`)
    await expect(page.getByRole('heading', { name: 'Live delivery ETA' })).toBeVisible()
    await expect(page.locator('.pr-whiteboard .excalidraw')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('button', { name: 'Get feedback' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Parts' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Go live' })).toHaveCount(0)
    await expect(page.getByText('runs live')).toHaveCount(0)
    await expect(page.getByText('The day it runs')).toHaveCount(0)
  })

  test('a stored run is shown when the page opens, and says when it is of an earlier drawing', async ({ page, errors: _errors }) => {
    const run: LiveRun = {
      at: '2026-11-01T11:12:00Z', runs: 3, held: 4, total: 5, cost_inr: 31650, budget_inr: 45000, current: false,
      checks: [
        { id: 'once', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: 1840 },
        { id: 'new-status', held: false, worst_at: 46440, worst_value: 319, from: 44760, to: 47520, of: null },
        { id: 'taps-fast', held: true, worst_at: 45600, worst_value: 120, from: null, to: null, of: null },
        { id: 'status-fast', held: true, worst_at: 43440, worst_value: 165, from: null, to: null, of: null },
        { id: 'cost', held: true, worst_at: null, worst_value: 31650, from: null, to: null, of: null },
      ],
      first_to_give_way: { element_id: 'status-worker', label: 'Status worker', reason: 'saturated', at: 44640 },
    }
    await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf(REFERENCE), run) } })
    const section = page.locator('.pr-section').filter({ has: page.getByRole('heading', { name: 'Live day' }) })
    await expect(section).toContainText('Run 3 · 16:42')
    await expect(section).toContainText('This run was of an earlier drawing or an earlier version of the day.')
    await expect(section.locator('.lv-held')).toContainText('4')
    await expect(section.locator('.lv-held')).toContainText('of 5')
    await expect(section).toContainText('Status worker at 12:24')
    await expect(section.locator('.lv-checks > li')).toHaveCount(5)
    await expect(section).toContainText('12:26 to 13:12')
    // The summary is all there is until the day is run again.
    await expect(page.locator('.lv-chart')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go live' })).toHaveCount(0)
  })

  test('a stored run of this drawing says nothing about it, until the drawing is changed', async ({ page, errors: _errors }) => {
    const run: LiveRun = {
      at: '2026-11-01T11:12:00Z', runs: 2, held: 5, total: 5, cost_inr: 42233, budget_inr: 45000, current: true, first_to_give_way: null,
      checks: CHECK_IDS.map(id => ({ id, held: true, worst_at: null, worst_value: 0, from: null, to: null, of: null })),
    }
    await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf(REFERENCE), run) } })
    const section = page.locator('.pr-section').filter({ has: page.getByRole('heading', { name: 'Live day' }) })
    await expect(section).toContainText('Run 2 · 16:42')
    await expect(section).toContainText('Nothing gave way.')
    await expect(section).not.toContainText('This run was of an earlier drawing or an earlier version of the day.')
    // A part dropped on the board makes it a different drawing, and the run on the screen is of the old one.
    await page.getByRole('group', { name: 'Parts' }).getByRole('button', { name: 'Cache', exact: true }).click()
    await expect(section).toContainText('This run was of an earlier drawing or an earlier version of the day.')
  })

  test('a drawing with no Users says only to add them', async ({ page, errors: _errors }) => {
    const parts = REFERENCE.parts.filter(part => part.kind !== 'users')
    const calls = REFERENCE.calls.filter(([from]) => from !== 'users')
    await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf({ parts, calls })) } })
    await page.getByRole('button', { name: 'Go live' }).click()
    await expect(page.locator('.lv-warn li')).toHaveText(['Add the users.'])
    await expect(page.getByRole('heading', { name: 'Live day' })).toBeVisible()
  })

  test('pressing the button of a missing part twice drops it once', async ({ page, errors: _errors }) => {
    const parts = REFERENCE.parts.filter(part => part.kind !== 'users')
    const calls = REFERENCE.calls.filter(([from]) => from !== 'users')
    const seen = await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf({ parts, calls })) } })
    const bar = page.getByRole('group', { name: 'Parts' })
    await bar.getByRole('button', { name: 'Users', exact: true }).dblclick()
    // Go live saves the drawing before it runs, so what it saved is what the board held.
    await page.getByRole('button', { name: 'Go live' }).click()
    await expect.poll(() => seen.filter(call => call.path === 'answer').length).toBeGreaterThan(0)
    const saved = seen.filter(call => call.path === 'answer').pop()!.body as { elements: { isDeleted?: boolean; customData?: { tr?: { kind: string } } }[] }
    expect(saved.elements.filter(element => element.customData?.tr?.kind === 'users' && element.isDeleted !== true)).toHaveLength(1)
    // It landed, so the bar no longer offers it.
    await expect(bar.getByRole('button', { name: 'Users', exact: true })).toHaveCount(0)
  })

  test('a run that could not be saved stays on the screen and says so', async ({ page, errors: _errors }) => {
    await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf(REFERENCE)) }, onRun: route => json(route, 500, { detail: 'Try again.' }) })
    await page.getByRole('button', { name: 'Go live' }).click()
    await expect(page.locator('.form-error').filter({ hasText: 'This run was not saved, so feedback will not read it.' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Live day' })).toBeVisible()
    await expect(page.locator('.lv-checks > li')).toHaveCount(CHECK_IDS.length)
    await expect(page.getByRole('button', { name: 'Run again' })).toBeEnabled()
    // Only the server counts runs: one it did not keep has no number, so a second would not be "Run 2".
    const head = page.locator('.pr-section-head').filter({ hasText: 'Live day' })
    await expect(head).toContainText(/Run · \d\d:\d\d/)
    await expect(head).not.toContainText(/Run \d/)
    await page.getByRole('button', { name: 'Run again' }).click()
    await expect(page.locator('.form-error').filter({ hasText: 'This run was not saved' })).toBeVisible()
    await expect(head).not.toContainText(/Run \d/)
  })

  test('a read-only answer runs and shows, with its settings in the table, and never posts', async ({ page, errors: _errors }) => {
    const seen = await openLive(page, { design: { ...LIVE_PAGE, editable: false, answer: answerOf(drawingOf(REFERENCE)) } })
    await expect(page.getByRole('button', { name: 'Get feedback' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Go live' }).click()
    await expect(page.getByRole('heading', { name: 'Live day' })).toBeVisible()
    const table = page.locator('.lv-parts-table')
    await expect(table.getByRole('columnheader', { name: 'Settings' })).toBeVisible()
    await expect(table.getByRole('row').filter({ hasText: 'Orders API' })).toContainText('×2, autoscale to 8, timeout 2000 ms, retries 0, dedupe on')
    await expect(table.getByRole('row').filter({ hasText: 'Orders DB' })).toContainText('size M')
    expect(seen.filter(call => call.path === 'run')).toEqual([])
    // A run nobody kept has no number.
    const head = page.locator('.pr-section-head').filter({ hasText: 'Live day' })
    await expect(head).toContainText(/Run · \d\d:\d\d/)
    await expect(head).not.toContainText(/Run \d/)
  })

  test('a run draws its charts, which the checks describe in words', async ({ page, errors: _errors }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openLive(page, { design: { ...LIVE_PAGE, answer: answerOf(drawingOf(REFERENCE)) } })
    await page.getByRole('button', { name: 'Go live' }).click()
    const charts = page.locator('.lv-chart')
    await expect(charts.first()).toBeVisible()
    expect(await charts.count()).toBeGreaterThanOrEqual(4)
    // Hidden from a screen reader, which has the checks.
    await expect(page.locator('.lv-day')).toHaveAttribute('aria-hidden', 'true')
    // Reduced motion draws them at once: the clock already says the whole window.
    await expect(page.locator('.lv-clock')).toHaveText('11:00 to 15:00')
    // Hovering a chart puts that minute's value in its header in place of its note.
    const first = charts.first()
    const note = await first.locator('.lv-chart-head span').textContent()
    await first.locator('.lv-plot').hover({ position: { x: 300, y: 30 } })
    await expect(first.locator('.lv-chart-head span')).not.toHaveText(note ?? '')
    await expect(first.locator('.lv-chart-head span')).toContainText(/^\d\d:\d\d/)
  })
})
