import { expect, test as base, Page } from '@playwright/test'

export const API_URL = process.env.E2E_API_URL || 'http://localhost:8000'

type Account = { email: string; token: string }

/**
 * Every test gets a fresh account, signed in by seeding the token the app
 * reads from localStorage — the login form is not what these tests are about.
 */
export const test = base.extend<{ account: Account; errors: string[] }>({
  account: async ({ page, request }, use) => {
    const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`
    const password = 'e2e-password-123'
    const signup = await request.post(`${API_URL}/api/auth/signup`, { data: { email, password } })
    expect(signup.ok(), await signup.text()).toBeTruthy()
    const login = await request.post(`${API_URL}/api/auth/login`, { data: { email, password } })
    expect(login.ok(), await login.text()).toBeTruthy()
    const { access_token: token } = await login.json() as { access_token: string }
    await page.addInitScript(([t, e]) => {
      localStorage.setItem('talentradar_token', t)
      localStorage.setItem('talentradar_email', e)
    }, [token, email])
    await use({ email, token })
  },
  // Uncaught exceptions on the page fail the test that caused them.
  errors: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await use(errors)
    expect(errors, 'uncaught page errors').toEqual([])
  },
})

export { expect }

/** Pages that sit in a top-nav group menu, by the group's label. */
const IN_GROUP: Record<string, string> = {
  'Find roles': 'Job hunt', Applications: 'Job hunt', Outreach: 'Job hunt', Companies: 'Job hunt',
  Practice: 'Prep', 'Mock interviews': 'Prep',
}
/** Pages reached from the account menu. */
const IN_ACCOUNT = ['Profile & goals', 'Resume studio']

/** The avatar button. Its class, `user-trigger`, is what the specs have always found it by, and it stays. */
const accountButton = (page: Page) => page.locator('.user-trigger')

/**
 * Navigate the way a user does — through the top nav or the account menu, a client-side transition.
 * This is the desktop bar: below 560px the pages sit behind a `Menu` button, which no spec using this helper opens.
 * A page's link in a group's panel is named with its one-line description (`Applications Every role, from saved to
 * offer`), so a link is found by the start of its name.
 */
export async function goTo(page: Page, label: string) {
  if (IN_ACCOUNT.includes(label)) {
    await accountButton(page).click()
    await page.getByRole('menuitem', { name: label }).click()
    return
  }
  const nav = page.getByRole('navigation', { name: 'Main' })
  const group = IN_GROUP[label]
  if (group) {
    await nav.getByRole('button', { name: group }).click()
    await nav.getByRole('link', { name: new RegExp(`^${label}`) }).click()
    return
  }
  await nav.getByRole('link', { name: label, exact: true }).click()
}

/** Sign out through the account menu. */
export async function signOutViaMenu(page: Page) {
  await accountButton(page).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
}
