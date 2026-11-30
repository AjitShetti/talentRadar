import type { Locator, Page, Route } from '@playwright/test'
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

/**
 * Signs in with a seeded session and answers what /settings and the shell ask for. `resume: null` is an
 * account with none on file. Deleting the account is always refused (400, the server's own sentence for a
 * wrong password), and `holdDelete` keeps that answer back until the promise settles, so a test can look at
 * the dialog while the request is out. `resumeFails` answers the read of the saved resume with a 500, and an
 * upload is always refused (400) with a sentence of the server's.
 */
async function signIn(page: Page, { resume = RESUME, holdDelete, resumeFails = false }: { resume?: typeof RESUME | null; holdDelete?: Promise<void>; resumeFails?: boolean } = {}): Promise<Sent[]> {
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
    if (pathname === '/api/auth/account/delete') return (holdDelete ?? Promise.resolve()).then(() => json(route, 400, { detail: 'That password is not right.' }))
    if (pathname === '/api/v1/profile/') {
      if (request.method() === 'POST') return json(route, 200, { profile: PROFILE })
      return json(route, 200, { onboarding_completed: true, profile: PROFILE, mail_enabled: true })
    }
    if (pathname === '/api/v1/routine') {
      if (request.method() === 'PUT') return json(route, 200, { ...ROUTINE, blocks: (request.postDataJSON() as { blocks: unknown[] }).blocks })
      return json(route, 200, ROUTINE)
    }
    if (pathname === '/api/auth/password') return route.fulfill({ status: 204, headers: CORS })
    if (pathname === '/api/v1/resumes/extract-text') return json(route, 400, { detail: 'That file is not a resume.' })
    if (pathname === '/api/v1/resumes/me') return resumeFails ? json(route, 500, { detail: 'The resume store is down.' }) : json(route, 200, resume)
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

/** A success line is inline beside the button that caused it: to its right, on the same row. */
async function expectBeside(line: Locator, button: Locator) {
  await expect(line).toBeVisible()
  const [l, b] = await Promise.all([line.boundingBox(), button.boundingBox()])
  if (!l || !b) throw new Error('the line or the button has no box')
  expect(l.x, 'the line starts after the button ends').toBeGreaterThanOrEqual(b.x + b.width)
  expect(Math.abs(l.y + l.height / 2 - (b.y + b.height / 2)), 'the line and the button share a row').toBeLessThan(2)
}

/** An error sits under the last field and above the action row it belongs to. */
async function expectAbove(line: Locator, row: Locator) {
  await expect(line).toBeVisible()
  const [l, r] = await Promise.all([line.boundingBox(), row.boundingBox()])
  if (!l || !r) throw new Error('the line or the row has no box')
  expect(l.y + l.height, 'the error ends before the action row begins').toBeLessThanOrEqual(r.y)
}

const section = (page: Page, id: string) => page.locator(`section[aria-labelledby="${id}"]`)

test('one primary and no helper paragraphs', async ({ page, errors: _errors }) => {
  await signIn(page, { resume: null })
  await open(page, 1280)
  await expect(page.getByRole('heading', { name: 'Settings', level: 1, exact: true })).toBeVisible()

  // One primary on the page, and it is Save (the routine's own save is a quieter one).
  const primary = page.locator('[data-variant="default"]')
  await expect(primary).toHaveCount(1)
  await expect(primary).toHaveText('Save')

  // The five sections, each a heading of its own, the journey last.
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Profile', 'Day', 'Resume', 'Account', 'Journey'])

  // The words the design cuts: the lead under the title and the hint under the upload.
  await expect(page.getByText('These pre-fill your search')).toHaveCount(0)
  await expect(page.getByText('PDF, DOCX or TXT')).toHaveCount(0)
  await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
  await expect(page.getByText('Your journey so far')).toHaveCount(0)

  // No resume on file is an answer, not a failure: nothing in the Resume section says "error".
  await expect(section(page, 'settings-resume').getByRole('alert')).toHaveCount(0)
})

test('sections sit 40 to 48px apart, the hairline inside that', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  // From the last row of one section to the next heading: the grid gap (24) + the hairline (1) + the gap under it (20) = 45.
  const save = await page.getByRole('button', { name: 'Save', exact: true }).boundingBox()
  const day = await page.getByRole('heading', { level: 2, name: 'Day', exact: true }).boundingBox()
  if (!save || !day) throw new Error('Save or the Day heading has no box')
  const distance = day.y - (save.y + save.height)
  expect(distance).toBeGreaterThanOrEqual(40)
  expect(distance).toBeLessThanOrEqual(48)

  // The hairline is part of the section: the first section (the profile) has none, Account has its own and one between the
  // password and the delete row, the others one each.
  const rules = (id: string) => page.locator(`section[aria-labelledby="${id}"] [role="none"][data-orientation="horizontal"]`)
  await expect(rules('settings-profile')).toHaveCount(0)
  for (const id of ['settings-day', 'settings-resume', 'journey-title']) await expect(rules(id)).toHaveCount(1)
  await expect(rules('settings-account')).toHaveCount(2)
})

test('the routine actions share a row, and an empty name shows its kind as the placeholder', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  const form = page.getByRole('form', { name: 'Daily routine' })
  await expect(form.getByText('Times are in IST.', { exact: true })).toBeVisible()
  const add = (await form.getByRole('button', { name: 'Add a block', exact: true }).boundingBox())!
  const saveRoutine = (await form.getByRole('button', { name: 'Save routine', exact: true }).boundingBox())!
  expect(Math.abs(add.y - saveRoutine.y)).toBeLessThan(1)
  expect(add.x).toBeLessThan(saveRoutine.x)
  // Block 1 is "Apply": cleared, its name field says what a block of that kind is called.
  const name = form.getByLabel('Name of block 1')
  await name.fill('')
  await expect(name).toHaveAttribute('placeholder', 'Find roles and apply')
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
  // The dialog is titled by the button that opened it.
  const dialog = page.getByRole('dialog', { name: 'Delete account', exact: true })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel(/password/i)).toBeVisible()
  // Cancel is the quiet way out (ghost), as the routine's is; the destructive button is the only loud one.
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toHaveAttribute('data-variant', 'ghost')
  await expect(dialog.getByRole('button', { name: 'Delete everything', exact: true })).toHaveAttribute('data-variant', 'destructive')
  await expect(dialog.getByRole('button', { name: 'Delete everything', exact: true })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  // Nothing was deleted: the call that deletes an account (a POST) was never made.
  expect(sent.filter(request => request.path === '/api/auth/account/delete')).toEqual([])
})

test('a refused delete keeps the dialog open with the reason, and nothing closes it while the request is out', async ({ page, errors: _errors }) => {
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const sent = await signIn(page, { holdDelete: hold })
  await open(page, 1280)

  await page.getByRole('button', { name: 'Delete account', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const password = dialog.getByLabel(/password/i)
  await password.fill('not-my-password')
  await dialog.getByRole('button', { name: 'Delete everything', exact: true }).click()

  // The request is out: every way out of the dialog is switched off, and Escape does nothing.
  await expect(dialog.getByRole('button', { name: 'Deleting…', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()

  // The server says no: the sentence it gave, in the dialog, and the password field still there.
  release()
  await expect(dialog.getByRole('alert')).toHaveText('That password is not right.')
  await expect(dialog).toBeVisible()
  await expect(password).toBeVisible()
  await expect(password).toHaveValue('not-my-password')
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeEnabled()
  await expect(dialog.getByRole('button', { name: 'Delete everything', exact: true })).toBeEnabled()
  // Submitting disabled the button that had focus, and focus fell to <body>: it goes back to the password to retype.
  await expect(password).toBeFocused()
  expect(sent.filter(request => request.method === 'POST' && request.path === '/api/auth/account/delete')).toHaveLength(1)
})

test('the profile says Saved. beside Save, and its error sits above the row', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  // The server refuses the first save (the browser's own checks of the fields would stop a bad number before the page does).
  let refuse = true
  await page.route(url => url.href.startsWith(API_URL) && new URL(url.href).pathname === '/api/v1/profile/', route => {
    if (refuse && route.request().method() === 'POST') return json(route, 500, { detail: 'The profile store is down.' })
    return route.fallback()
  })
  const profile = section(page, 'settings-profile')
  const save = profile.getByRole('button', { name: 'Save', exact: true })

  // The error sits under the last field and over the action row.
  await save.click()
  await expect(profile.getByRole('alert')).toHaveText('The profile store is down.')
  await expectAbove(profile.getByRole('alert'), save)
  await expectAbove(profile.getByLabel('Skills', { exact: true }), profile.getByRole('alert'))

  refuse = false
  await save.click()
  await expectBeside(profile.getByRole('status'), save)
})

test('the routine says Saved. beside Save routine, and its error sits above the actions', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  const form = page.getByRole('form', { name: 'Daily routine' })
  const add = form.getByRole('button', { name: 'Add a block', exact: true })
  const saveRoutine = form.getByRole('button', { name: 'Save routine', exact: true })

  // A block with no time cannot be saved: the sentence is under the last block and over the buttons.
  await form.getByLabel('Time of block 1').fill('')
  await saveRoutine.click()
  const problem = form.getByRole('alert')
  await expect(problem).toHaveText('Give each block a time from 00:00 to 23:59, like 09:00.')
  await expectAbove(problem, add)
  await expectAbove(form.getByLabel('Name of block 3'), problem)

  await form.getByLabel('Time of block 1').fill('08:30')
  await saveRoutine.click()
  const saved = form.getByRole('status')
  await expect(saved).toHaveText('Saved.')
  await expect(problem).toHaveCount(0)
  await expectBeside(saved, saveRoutine)

  // The next edit makes it untrue, so it goes.
  await form.getByLabel('Name of block 1').fill('Apply early')
  await expect(saved).toHaveCount(0)
})

test('the password form says Password changed. beside its button, and its error sits above', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  const account = section(page, 'settings-account')
  const change = account.getByRole('button', { name: 'Change password', exact: true })
  await account.getByLabel('Current password').fill('old-password')
  await account.getByLabel('New password', { exact: true }).fill('new-password-1')
  await account.getByLabel('Repeat the new password').fill('new-password-2')
  await change.click()
  const problem = account.getByRole('alert')
  await expect(problem).toHaveText('The new passwords do not match.')
  await expectAbove(problem, change)

  await account.getByLabel('Repeat the new password').fill('new-password-1')
  await change.click()
  const changed = account.getByRole('status')
  await expect(changed).toHaveText('Password changed.')
  await expect(problem).toHaveCount(0)
  await expectBeside(changed, change)

  // The next edit makes it untrue, as it does the profile's and the routine's Saved.
  await account.getByLabel('Current password').fill('x')
  await expect(changed).toHaveCount(0)
})

test('a refused upload says why above the resume row', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  const resume = section(page, 'settings-resume')
  await resume.getByLabel('Resume file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a resume') })
  const problem = resume.getByRole('alert')
  await expect(problem).toHaveText('That file is not a resume.')
  await expectAbove(problem, resume.getByRole('button', { name: 'Replace resume', exact: true }))
})

test('a resume that fails to load is an error line, not an empty section', async ({ page, errors: _errors }) => {
  await signIn(page, { resumeFails: true })
  await open(page, 1280)
  const resume = section(page, 'settings-resume')
  await expect(resume.getByRole('alert')).toHaveText('Could not load your resume.')
  // Nothing is claimed about a file: the way in is still there.
  await expect(resume.getByRole('button', { name: 'Upload resume', exact: true })).toBeVisible()
})

test('a checkbox and a switch start their words at the same x', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  // Where a label's own words begin (the control inside it is not part of them).
  const wordsStart = (label: Locator) => label.evaluate(el => {
    const text = Array.from(el.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
    if (!text) throw new Error('the label has no words of its own')
    const range = document.createRange()
    range.selectNodeContents(text)
    return range.getBoundingClientRect().left
  })
  const remote = page.locator('label', { hasText: 'Prefer remote opportunities' })
  const morning = page.locator('label', { hasText: 'Morning email' })
  await expect(remote.getByRole('checkbox')).toBeVisible()
  await expect(morning.getByRole('switch')).toBeVisible()
  expect(Math.abs((await wordsStart(remote)) - (await wordsStart(morning)))).toBeLessThan(0.5)
  // The checkbox is centred in the switch's slot: its centre is under the switch's centre.
  const centreX = async (control: Locator) => { const box = await control.boundingBox(); if (!box) throw new Error('no box'); return box.x + box.width / 2 }
  expect(Math.abs((await centreX(remote.getByRole('checkbox'))) - (await centreX(morning.getByRole('switch'))))).toBeLessThan(0.5)
  // Still 44px rows: the label is the tap target.
  expect((await remote.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  expect((await morning.boundingBox())?.height).toBeGreaterThanOrEqual(44)
})

test('clicking the words of a checkbox row or a switch row toggles its control', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  // The 44px row is only a tap target if the label hands the click on to its control.
  const remote = page.locator('label', { hasText: 'Prefer remote opportunities' })
  const checkbox = remote.getByRole('checkbox')
  const before = await checkbox.getAttribute('aria-checked')
  await remote.getByText('Prefer remote opportunities', { exact: true }).click()
  await expect(checkbox).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true')
  await remote.getByText('Prefer remote opportunities', { exact: true }).click()
  await expect(checkbox).toHaveAttribute('aria-checked', before ?? 'false')

  const morning = page.locator('label', { hasText: 'Morning email' })
  const toggle = morning.getByRole('switch')
  const was = await toggle.getAttribute('aria-checked')
  await morning.getByText('Morning email', { exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-checked', was === 'true' ? 'false' : 'true')
  await morning.getByText('Morning email', { exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-checked', was ?? 'false')
})

test('fields tell autofill what they are', async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  await expect(page.getByLabel('Full name')).toHaveAttribute('autocomplete', 'name')
  // No standard token fits these, so the browser is told to leave them alone.
  for (const label of ['Professional headline', 'Target roles', 'Preferred locations', 'Years of experience', 'Skills']) {
    await expect(page.getByLabel(label, { exact: true }), label).toHaveAttribute('autocomplete', 'off')
  }
})

test("the title steps up at 700px, the kit's phone edge", async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 1280)
  const title = page.getByRole('heading', { name: 'Settings', level: 1, exact: true })
  for (const [width, size] of [[699, '28px'], [700, '32px'], [641, '28px']] as const) {
    await page.setViewportSize({ width, height: 900 })
    await expect(title, `at ${width}px`).toHaveCSS('font-size', size)
  }
})

test("routine blocks: a phone sets blocks 20px apart and a block's own lines 8px, a desktop keeps its 12px", async ({ page, errors: _errors }) => {
  await signIn(page)
  await open(page, 375)
  const form = page.getByRole('form', { name: 'Daily routine' })
  const edges = async () => {
    const [time1, name1, row1, row2] = await Promise.all([
      form.getByLabel('Time of block 1').boundingBox(),
      form.getByLabel('Name of block 1').boundingBox(),
      form.locator('li').nth(0).boundingBox(),
      form.locator('li').nth(1).boundingBox(),
    ])
    if (!time1 || !name1 || !row1 || !row2) throw new Error('a routine row has no box')
    return { inside: name1.y - (time1.y + time1.height), between: row2.y - (row1.y + row1.height) }
  }
  // Wrapped: time and kind over name and Remove.
  const phone = await edges()
  expect(phone.inside).toBeCloseTo(8, 0)
  expect(phone.between).toBeGreaterThanOrEqual(20)

  await page.setViewportSize({ width: 1280, height: 900 })
  // One line a block on a desktop, so only the 12px between blocks is left to measure.
  expect((await edges()).between).toBeCloseTo(12, 0)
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
