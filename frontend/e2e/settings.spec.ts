import type { Page, Route } from '@playwright/test'
import { THEME_KEY } from '../lib/theme'
import { API_URL, expect, test } from './fixtures'

/**
 * /settings, the first page on the shadcn kit: one primary, sections on hairlines, no helper copy,
 * a dialog for deleting the account.
 *
 * Needs no API and no account (the `account` fixture signs up against the real API, so none of
 * these tests asks for it). The session is a token and an email seeded into localStorage, and every
 * call the page makes to the API is answered here, as in shell.spec.ts. Every request is recorded, so
 * a test can say what was and was not sent.
 */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, PUT, POST, PATCH, DELETE, OPTIONS',
}
const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) })

const PROFILE = {
  full_name: 'Asha Rao',
  headline: 'Backend engineer, payments',
  target_roles: ['Backend Engineer', 'Platform Engineer'],
  target_locations: ['Bengaluru', 'Remote'],
  years_experience: 4,
  skills: ['Python', 'PostgreSQL', 'Kafka'],
  is_remote_preferred: true,
  digest_email: true,
  career_goals: 'Land a job and get interview-ready at the same time.',
}
const ROUTINE = {
  has_routine: true,
  blocks: [
    { id: 'b1', at: '09:00', kind: 'apply', label: 'Find roles and apply' },
    { id: 'b2', at: '09:45', kind: 'connect', label: 'Reach out to people' },
    { id: 'b3', at: '19:00', kind: 'mock', label: 'Mock interview' },
  ],
  done_today: [],
  day: '2026-11-30',
  tour_seen: true,
  onboarding_completed: true,
}
const RESUME = { id: 'r1', extracted_text: 'Asha Rao. Backend engineer.', filename: 'Asha_Rao_Resume.pdf', updated_at: '2026-11-12T09:30:00Z' }
const BRIEFING = { generated_at: '2026-11-30T04:00:00Z', headline: '', cards: [], hidden_count: 0, stats: {} }
const OVERVIEW = {
  analytics: { total_applications: 14, interview: 3, offers: 1 },
  agenda: [],
  interviews: { sessions_analyzed: 5, questions_analyzed: 21, average_score: 72, delta: 6, abandoned: 0, trend: [], dimensions: [], weakest_dimension: null, tracks: [], weakest_track: null, focus: [] },
}
const OUTREACH = { target: { daily: 5, reached_today: 0 }, conversations_started: 4, due: [], threads: [] }

type Sent = { method: string; path: string }

/** Signs in with a seeded session and answers what /settings and the shell ask for. `resume: null` is an account with none on file. */
async function signIn(page: Page, { resume = RESUME }: { resume?: typeof RESUME | null } = {}): Promise<Sent[]> {
  const sent: Sent[] = []
  await page.addInitScript(([token, address]) => {
    try {
      localStorage.setItem('talentradar_token', token)
      localStorage.setItem('talentradar_email', address)
    } catch { /* storage blocked */ }
  }, ['e2e-token', 'asha@example.com'])
  await page.route(url => url.href.startsWith(API_URL), route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const { pathname } = new URL(request.url())
    sent.push({ method: request.method(), path: pathname })
    if (pathname === '/health') return json(route, 200, { status: 'ok' })
    if (pathname === '/api/v1/profile/') {
      if (request.method() === 'POST') return json(route, 200, { profile: PROFILE })
      return json(route, 200, { onboarding_completed: true, profile: PROFILE, mail_enabled: true })
    }
    if (pathname === '/api/v1/routine') {
      if (request.method() === 'PUT') return json(route, 200, { ...ROUTINE, blocks: (request.postDataJSON() as { blocks: unknown[] }).blocks })
      return json(route, 200, ROUTINE)
    }
    if (pathname === '/api/v1/resumes/me') return json(route, 200, resume)
    if (pathname === '/api/v1/dashboard/overview') return json(route, 200, OVERVIEW)
    if (pathname === '/api/v1/agent/briefing') return json(route, 200, BRIEFING)
    if (pathname === '/api/v1/outreach') return json(route, 200, OUTREACH)
    if (pathname === '/api/v1/applications/') return json(route, 200, { applications: [], total: 0 })
    return json(route, 404, { detail: 'Not mocked.' })
  })
  return sent
}

async function open(page: Page, width: number, theme: 'dark' | 'light' = 'dark') {
  await page.setViewportSize({ width, height: 900 })
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
  await page.addInitScript(([key, value]) => {
    try { localStorage.setItem(key, value) } catch { /* storage blocked */ }
  }, [THEME_KEY, theme])
  await page.goto('/settings')
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  // What the page loads, so that a test starts on the finished page.
  await expect(page.getByLabel('Full name')).toHaveValue('Asha Rao')
  await expect(page.getByRole('form', { name: 'Daily routine' })).toBeVisible()
}

test('one primary and no helper paragraphs', async ({ page, errors: _errors }) => {
  await signIn(page, { resume: null })
  await open(page, 1280)
  await expect(page.getByRole('heading', { name: 'Settings', level: 1, exact: true })).toBeVisible()

  // One primary on the page, and it is Save (the routine's own save is a quieter one).
  const primary = page.locator('[data-variant="default"]')
  await expect(primary).toHaveCount(1)
  await expect(primary).toHaveText('Save')

  // The four sections, each a heading of its own.
  await expect(page.getByRole('heading', { level: 2 }).filter({ hasText: /^(Search|Day|Resume|Account)$/ })).toHaveText(['Search', 'Day', 'Resume', 'Account'])

  // The words the design cuts: the lead under the title and the hint under the upload.
  await expect(page.getByText('These pre-fill your search')).toHaveCount(0)
  await expect(page.getByText('PDF, DOCX or TXT')).toHaveCount(0)
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
})

test('editing shows Unsaved and saving clears it', async ({ page, errors: _errors }) => {
  const sent = await signIn(page)
  await open(page, 1280)
  const unsaved = page.getByText('Unsaved', { exact: true })
  await expect(unsaved).toHaveCount(0)

  await page.getByLabel('Full name').fill('Asha R. Rao')
  await expect(unsaved).toBeVisible()

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const saved = page.getByRole('status').filter({ hasText: 'Saved.' })
  await expect(saved).toHaveText('Saved.')
  await expect(unsaved).toHaveCount(0)
  expect(sent.filter(request => request.method === 'POST' && request.path === '/api/v1/profile/')).toHaveLength(1)
})

test('delete asks in a dialog', async ({ page, errors: _errors }) => {
  const sent = await signIn(page)
  await open(page, 1280)

  await page.getByRole('button', { name: 'Delete account', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel(/password/i)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Delete everything', exact: true })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // Nothing was deleted: no DELETE request, and the call that deletes an account was never made.
  expect(sent.filter(request => request.method === 'DELETE')).toEqual([])
  expect(sent.filter(request => request.path === '/api/auth/account/delete')).toEqual([])
})

for (const theme of ['dark', 'light'] as const) {
  test(`375 in ${theme}: no overflow, 44px targets`, async ({ page, errors: _errors }) => {
    await signIn(page)
    await open(page, 375, theme)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    // A button or field is measured itself. A checkbox or a switch keeps its small look inside a row
    // that is the tap target (the label around it), so that row is measured instead.
    const short = await page.evaluate(() => {
      const visible = (el: Element) => {
        const box = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      const small: string[] = []
      const controls = document.querySelectorAll('button, [role="switch"], input, select')
      for (const el of Array.from(controls)) {
        if (el instanceof HTMLInputElement && ['hidden', 'file'].includes(el.type)) continue
        if (!visible(el)) continue
        const row = el.matches('[role="switch"], [role="checkbox"], input[type="checkbox"]') ? el.closest('label') : el
        const height = row ? row.getBoundingClientRect().height : 0
        if (height < 44) small.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? el.id).trim().slice(0, 40)}" ${Math.round(height)}px`)
      }
      return small
    })
    expect(short, 'controls under 44px at 375').toEqual([])

    await page.screenshot({ path: `test-results/settings-375-${theme}.png`, fullPage: true })
  })
}
