# shadcn/ui foundation and /settings: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Install Tailwind and shadcn/ui on the existing tokens, build `components/ui` and four Magic UI details, then move `AppShell` and `/settings` over to them. This is the first PR of the migration, and the user reviews it before anything else moves.

**Architecture:** Tailwind 3.4 runs alongside the hand-written CSS with Preflight off. Its stylesheet is imported before `globals.css`, and its colours, radii and easing are the existing CSS variables, so both themes work without `dark:` classes. shadcn components are copied into `components/ui` with their icons removed. Magic UI pieces go in `components/magicui`. A dev-only gallery at `/dev/ui` shows every component, and the guard tests run against it.

**Tech Stack:** Next 14.2, React 18.3, Tailwind 3.4, `shadcn@2.3.0`, Radix UI, `class-variance-authority`, `clsx`, `tailwind-merge`, `tailwindcss-animate`, `motion`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-shadcn-magic-ui-design.md`. The look is set by `DESIGN.md`, and every rule in it is an acceptance criterion.

**Later plans (not this one):** pages 2–16 of the spec's order, in PRs of about four pages. Each is written once this PR has been reviewed. `/search`, `/events`, `/company-intel` and `/dashboard` each get a published rendered preview, approved before their code is written.

## Global Constraints

- Tailwind `3.4.x`, and shadcn added with `npx shadcn@2.3.0 add …`, never a later CLI. Components must keep `React.forwardRef`.
- `corePlugins.preflight: false` permanently. `app/tailwind.css` is imported before `app/globals.css` in `app/layout.tsx`.
- No icon package: `lucide-react` and `@radix-ui/react-icons` never appear in `package.json`. The close button is the word "Close", chevrons are `<i className="caret" aria-hidden="true" />`, and the external link mark is `↗`.
- No `dark:` classes. Colours come only from token-backed Tailwind names; no hex, `zinc-*`, `slate-*`, `white` or `black` utilities. Overlays use `rgb(var(--hi) / <alpha>)`.
- Button sizes are `sm` 30px, `default` 36px and `lg` 44px. Below 700px, `sm` and `default` render 44px tall.
- A plain list of options is a native `<select>` (`NativeSelect`). Radix Select is not added in this plan.
- Motion runs only for live/now, number changes, new rows and first arrival, and none of it runs under `prefers-reduced-motion: reduce`.
- Copy follows DESIGN.md rules 1 and 12. Statements of fact about data, consent or safety stay, and so does one short line on empty and error states.
- A migrated element keeps any class an e2e spec selects it by, unless that spec moves to a role or label in the same commit.
- MIT notices for shadcn/ui and Magic UI go in `frontend/THIRD_PARTY_NOTICES.md`.
- Commands run from `frontend/`. Lint is `npm run lint`, build is `npm run build`, and e2e is `npx playwright test <spec>`. Specs named `*.rules.spec.ts` and `ui-kit.spec.ts` need no API. The other specs need `make up`.

## Review Focus

1. **Untouched pages must not move.** Adding Tailwind must not restyle a page that hasn't migrated. Task 1 pins this with screenshot baselines of `/login`, `/check` and `/` taken before the install.
2. **Light theme.** Every component has to read correctly under `data-theme="light"`, because the tokens flip and nothing else does. Task 2 checks that Button `default` and `secondary` differ from the page background in both themes.
3. **Reduced motion.** With `reduce`, NumberTicker shows its final value at once and nothing animates. Pinned in Task 4.
4. **Keyboard and focus.** A Sheet or menu traps focus, Escape closes it, and focus goes back to the trigger. Pinned in Tasks 3 and 5.
5. **Long text at 375px.** A 60-character email in the avatar menu or a long role name wraps and never widens the page. Pinned in Tasks 2 and 6 (`scrollWidth <= clientWidth`).

---

### Task 1: Tailwind beside the existing CSS, with nothing moving

**Files:**
- Modify: `frontend/app/resume-studio/page.tsx:460`. Change the class `hidden` to `is-hidden`.
- Modify: `frontend/app/globals.css:1306`. Change `.editor-section-card.hidden` to `.editor-section-card.is-hidden`.
- Modify: `frontend/app/layout.tsx`. Import `./tailwind.css` before `./globals.css`, and delete the stale THESIS/OWN-WORLD comment, which describes the retired board look.
- Create: `frontend/tailwind.config.ts`, `frontend/postcss.config.js`, `frontend/app/tailwind.css`, `frontend/components.json`, `frontend/lib/utils.ts`
- Modify: `frontend/package.json`
- Test: `frontend/e2e/ui-kit.rules.spec.ts`, `frontend/e2e/untouched.spec.ts`

**Interfaces:**
- Produces: `cn(...inputs: ClassValue[]): string` in `lib/utils.ts`.
- Produces the Tailwind colour names `background`, `foreground`, `card`, `card-foreground`, `popover`, `popover-foreground`, `primary`, `primary-foreground`, `secondary`, `secondary-foreground`, `muted`, `muted-foreground`, `accent`, `accent-foreground`, `destructive`, `destructive-foreground`, `border`, `input`, `ring`, `warm`, `success`, `warning`, `danger`, `faint`. Also the radii `sm/md/lg/xl/pill`, which read `--r-*`, and the easings `out/spring`, which read `--ease-*`.

- [ ] **Step 1: Take the baselines before anything is installed.** Write `e2e/untouched.spec.ts`. It visits `/login`, `/check` and `/` at 1440×900 and 375×812, each in dark and light (set `localStorage` theme in `addInitScript`), and calls `expect(page).toHaveScreenshot(\`${name}-${w}-${theme}.png\`, { maxDiffPixelRatio: 0.002 })`. Run `npx playwright test untouched --update-snapshots`. Expected: 12 baselines are written. Commit them.
- [ ] **Step 2: Write the failing guard test.** `e2e/ui-kit.rules.spec.ts` is a pure test with no browser. It reads files with `fs`:
  - `test('no icon package')`: `package.json` dependencies and devDependencies have no `lucide-react` or `@radix-ui/react-icons`.
  - `test('preflight stays off')`: the text of `tailwind.config.ts` matches `/preflight:\s*false/`.
  - `test('tailwind loads before globals')`: in `app/layout.tsx`, `indexOf("./tailwind.css") < indexOf("./globals.css")`, and both are found.
  - `test('no dark: classes and no raw palette')`: no `.tsx` file under `app` or `components` matches `/\bdark:/` or `/\b(bg|text|border)-(zinc|slate|gray|neutral|white|black)\b/`.
  - `test('no bare hidden class meant as faded')`: `app/resume-studio/page.tsx` does not contain `' hidden'`.
- [ ] **Step 3:** Run `npx playwright test ui-kit.rules`. Expected: FAIL. There's no tailwind config, layout doesn't import it, and `' hidden'` is still present.
- [ ] **Step 4: Install and configure.**
  - Install: `npm i -D tailwindcss@3.4 postcss autoprefixer tailwindcss-animate` and `npm i class-variance-authority clsx tailwind-merge`.
  - Write `components.json`: style `new-york`, `rsc: true`, `tsx: true`, tailwind config `tailwind.config.ts`, css `app/tailwind.css`, `baseColor: "neutral"`, `cssVariables: true`, aliases `components: "@/components"`, `utils: "@/lib/utils"`, `ui: "@/components/ui"`.
  - In `tailwind.config.ts`: `content` covers `app/**/*.{ts,tsx}`, `components/**/*.{ts,tsx}` and `lib/**/*.{ts,tsx}`; `corePlugins: { preflight: false }`; the colour map from the Interfaces block. Point each colour at its token, e.g. `background: 'var(--paper)'`, `foreground: 'var(--ink)'`, `card: 'var(--surface)'`, `muted: 'var(--surface-2)'`, `muted-foreground: 'var(--muted)'`, `faint: 'var(--faint)'`, `primary: 'var(--ink)'` with `primary-foreground: 'var(--on-ink)'`, `accent: 'var(--accent)'`, `border: 'var(--line)'`, `input: 'var(--field)'`, `ring: 'var(--accent-ring)'`, `destructive: 'var(--danger)'`. Colours are written as `var(...)` and not `hsl(var(...))`, because the tokens are hex and rgba. `fontFamily.sans` is `var(--font-text)`, and `display` is `var(--font-display)`. The plugin is `tailwindcss-animate`.
  - `app/tailwind.css` is `@tailwind base; @tailwind components; @tailwind utilities;`, plus `@layer base { [data-ui] { box-sizing: border-box; border-width: 0; border-style: solid; border-color: var(--line) } }`. That gives shadcn elements the border defaults Preflight would have given them; each `components/ui` root sets `data-ui`.
  - Make the resume rename and edit the layout as listed under Files.
- [ ] **Step 5:** Run `npx playwright test ui-kit.rules untouched`. Expected: PASS. All 12 screenshots match their baselines. If one differs, find the Tailwind base rule responsible and fix it before going on.
- [ ] **Step 6:** Run `npm run lint && npm run build`. Expected: both exit 0.
- [ ] **Step 7: Commit.** Message: `build(frontend): Tailwind 3.4 beside the existing CSS, preflight off, tokens as colours`

### Task 2: `components/ui` controls and the `/dev/ui` gallery

**Files:**
- Create: `frontend/components/ui/{button,input,textarea,label,native-select,checkbox,switch,badge,card,table,skeleton,separator,tooltip,scroll-area}.tsx`
- Create: `frontend/app/dev/ui/page.tsx`
- Test: `frontend/e2e/ui-kit.spec.ts`

**Interfaces:**
- Produces `Button`: `React.forwardRef<HTMLButtonElement, ButtonProps>`. `variant` is `'default' | 'secondary' | 'ghost' | 'link' | 'destructive'`, `size` is `'sm' | 'default' | 'lg'`, and `asChild?: boolean`. Also `buttonVariants`, the cva output. `default` is the `--shine` pill with `--on-shine` text, `secondary` is `rgb(var(--hi) / .08)`, `link` is azure, `destructive` is `--danger` text on `--danger-soft`, and everything is `rounded-pill`. It renders `data-variant` and `data-size` attributes, which the tests select on.
- Produces `NativeSelect`: `forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>`. A styled `<select>` with a `.caret` after it.
- Produces `Badge`: its `variant` is `'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'warm'`, a tint at `--*-soft` with `--*-dark` text. `warm` is only for "needs you".
- The other components keep shadcn's names and props, with `forwardRef` and `data-ui` on their root. `Checkbox`'s tick is a CSS check (`after:` border), with no icon.
- `/dev/ui` calls `notFound()` when `process.env.NODE_ENV === 'production'`. It renders every component in every variant and size, with each button labelled `<Variant> <size>` (for example `Default default` or `Secondary sm`), plus a block with id `long` holding a 60-character email and an 80-character role title.

- [ ] **Step 1: Write the failing test.** `e2e/ui-kit.spec.ts` uses the base Playwright `test`, needs no account, and opens `/dev/ui`:
  - `test('buttons are 36px on desktop and 44px on a phone')`: at 1440 wide, `getByRole('button', { name: 'Default default' })` has a bounding-box height of 36. At 375 wide it's 44, and `'Default sm'` is also 44.
  - `test('buttons stand out in both themes')`: for dark and light, the computed `background-image` or `background-color` of `Default default` and `Secondary default` differs from `body`'s background.
  - `test('no horizontal overflow at 375')`: `document.documentElement.scrollWidth <= 375`, and `#long` has `scrollWidth <= clientWidth`.
  - `test('no svg icons inside ui controls')`: `page.locator('[data-ui] svg')` has count 0.
- [ ] **Step 2:** Run `npx playwright test ui-kit.spec`. Expected: FAIL, because `/dev/ui` is a 404.
- [ ] **Step 3:** Add the components with `npx shadcn@2.3.0 add button input textarea label checkbox switch badge card table skeleton separator tooltip scroll-area`. Then edit each one to the Interfaces above: delete the lucide imports, add `data-ui`, and give it token classes. Write `native-select.tsx` by hand, then the gallery page.
- [ ] **Step 4:** Run `npx playwright test ui-kit.spec ui-kit.rules untouched`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(ui): shadcn controls on the house tokens, with a dev gallery`

### Task 3: Overlays, menus and `Segmented`

**Files:**
- Create: `frontend/components/ui/{sheet,dialog,dropdown-menu,navigation-menu,tabs,toggle-group,accordion}.tsx`
- Modify: `frontend/components/Segmented.tsx`, so it's built on `ToggleGroup`, or on links styled as tabs when it's given `links`.
- Modify: `frontend/app/dev/ui/page.tsx`, to add each of these.
- Test: `frontend/e2e/ui-kit.spec.ts`

**Interfaces:**
- Produces `Sheet`, `SheetTrigger`, `SheetContent` and so on. `SheetContent`'s `side` defaults to `'right'`, and becomes `'bottom'` below 700px whenever it is `'right'`, via a `useMediaQuery('(max-width: 699px)')` hook in `lib/use-media-query.ts`. Its close control is a `Button variant="ghost" size="sm"` labelled `Close`.
- `DialogContent` uses the same close control.
- `Segmented` keeps exactly the props it has today (`Props<T>` in `components/Segmented.tsx`), so no caller changes. It still renders `role="radiogroup"` semantics through ToggleGroup `type="single"`, and the sliding pill stays.

- [ ] **Step 1: Write the failing tests** in `ui-kit.spec.ts`:
  - `test('sheet slides from the right on desktop and from the bottom on a phone')`: open the gallery's sheet. At 1440 its box's `right` is 1440. At 375 its `bottom` is 812 and its `left` is 0.
  - `test('sheet traps focus, closes on Escape and returns focus')`: open it, press Tab 20 times, and focus is still inside `[role="dialog"]`. Press Escape: the dialog is hidden, and the trigger is `document.activeElement`.
  - `test('sheet close is a word')`: `getByRole('button', { name: 'Close' })` is visible inside the dialog.
  - `test('segmented moves with arrow keys')`: focus the first segment and press ArrowRight. The second has `aria-checked="true"`.
- [ ] **Step 2:** Run them. Expected: FAIL, because the components don't exist yet.
- [ ] **Step 3:** Add `sheet dialog dropdown-menu navigation-menu tabs toggle-group accordion` with `shadcn@2.3.0`. Strip their icons: chevrons become `.caret`, the dropdown's check indicator is a CSS mark, and close is the word. Add `use-media-query`, and rebuild `Segmented`.
- [ ] **Step 4:** Run `npx playwright test ui-kit`. Expected: PASS. Then run `npx playwright test practice.spec events.spec` with the stack up, because both use `Segmented`. Expected: PASS. If the stack is down, record that in the commit body.
- [ ] **Step 5: Commit.** Message: `feat(ui): sheet, dialog, menus and tabs; Segmented on ToggleGroup`

### Task 4: Four Magic UI details

**Files:**
- Create: `frontend/components/magicui/{number-ticker,animated-list,blur-fade,pulse-dot}.tsx`
- Modify: `frontend/package.json` (add `motion`), `frontend/THIRD_PARTY_NOTICES.md` (shadcn/ui and Magic UI, MIT), `frontend/app/dev/ui/page.tsx`
- Test: `frontend/e2e/ui-kit.spec.ts`

**Interfaces:**
- `NumberTicker({ value: number; format?: (n: number) => string; className?: string })` counts up from 0 once it's in view, using `en-IN` grouping by default. Rupee figures are grouped the Indian way (DESIGN.md, Levels.fyi).
- `AnimatedList({ children: React.ReactNode })` slides in only the new children. Items present at mount are shown without animation.
- `BlurFade({ children; delay?: number })` fades and unblurs once, on first view.
- `PulseDot({ tone: 'success' | 'warm' | 'danger'; label: string })` is a pulsing 8px dot followed by a visible label, such as "Live" or "Now".
- Every one of them reads `useReducedMotion()` from `motion/react` and renders its final state when it returns true.

- [ ] **Step 1: Write the failing tests:**
  - `test('ticker lands on the formatted value')`: wait 2s; the gallery's ticker for `12128855` reads `1,21,28,855`.
  - `test('reduced motion shows the final value at once')`: call `page.emulateMedia({ reducedMotion: 'reduce' })`, then goto. The ticker reads `1,21,28,855` with no wait, and `PulseDot` has computed `animation-name: none`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** `npm i motion`. Copy each piece from magicui.design, strip any icons, keep only the Tailwind 3.4 classes, and add the reduced-motion branch. Add the notices.
- [ ] **Step 4:** Run `npx playwright test ui-kit`. Expected: PASS. Check that `npm run build` reports the `/dashboard` first-load JS. Record the before and after sizes in the commit body.
- [ ] **Step 5: Commit.** Message: `feat(ui): number ticker, animated list, blur fade and pulse dot`

### Task 5: `AppShell`, the nav, the avatar menu and the theme switch

**Files:**
- Modify: `frontend/components/AppShell.tsx` (`NavBar` and `UserMenu`), `frontend/components/ThemeSwitch.tsx`, `frontend/app/globals.css` (delete the nav and user-menu rules this replaces), `frontend/e2e/fixtures.ts:45-65`
- Create: `docs/superpowers/checklists/app-shell-and-settings.md`
- Test: `frontend/e2e/shell.spec.ts`

**Interfaces:**
- On desktop, the nav groups are `NavigationMenu` and open on hover and click. The avatar menu is a `DropdownMenu` whose trigger keeps the class `user-trigger`.
- Below 560px the nav shows the brand, a `Button variant="secondary" size="sm"` labelled `Menu`, and the avatar. `Menu` opens a `Sheet` listing every page grouped as today (Overview · Job hunt · Prep · Events).
- `ThemeSwitch` is a `ToggleGroup type="single"` with System / Light / Dark. It keeps the `lib/theme.ts` calls exactly as they are.
- `fixtures.ts`: `goToPage(page, label)` finds links by role within `getByRole('navigation', { name: 'Main' })` on desktop. The old `.nav-menu[data-open]` locator goes.

- [ ] **Step 1:** Run the `ui-consistency:finding-patterns` skill for `AppShell` and `/settings`, and save its checklist to `docs/superpowers/checklists/app-shell-and-settings.md`. Tasks 5 and 6 are checked against it, together with DESIGN.md.
- [ ] **Step 2: Write the failing tests.** `e2e/shell.spec.ts` uses the account fixture:
  - `test('desktop groups open and lead to their pages')`: open Job hunt, click Applications, and the URL ends `/applications`.
  - `test('phone nav is a Menu sheet')`: at 375, `getByRole('button', { name: 'Menu' })` is visible and the group buttons aren't. Open it, click Outreach, and the URL ends `/outreach` with the sheet closed.
  - `test('avatar menu closes on Escape and returns focus')`.
  - `test('a long email does not widen the page at 375')`: seed `talentradar_email` with 60 characters, open the avatar menu, and `scrollWidth <= 375`.
  - `test('theme switch sets data-theme')`: choose Light, and `html` has `data-theme="light"`. The choice survives a reload.
- [ ] **Step 3:** Run `npx playwright test shell` with the stack up. Expected: FAIL, because there's no Menu button at 375.
- [ ] **Step 4:** Rebuild `NavBar`, `UserMenu` and `ThemeSwitch` on the components above, keeping the day line and the `bleed` and `narrow` behaviour. Delete the replaced CSS after grepping each selector across `app` and `components`, and update `fixtures.ts`.
- [ ] **Step 5:** Run `npx playwright test shell state-persistence ui-kit untouched`. Expected: PASS. The `untouched` pages don't use `AppShell`, so their screenshots must still match.
- [ ] **Step 6: Commit.** Message: `feat(shell): nav, account menu and theme switch on shadcn; Menu sheet on phones`

### Task 6: `/settings` follows DESIGN.md

**Files:**
- Modify: `frontend/app/settings/page.tsx`, `frontend/components/RoutineEditor.tsx` (controls only), `frontend/app/globals.css` (delete the settings-only rules), `frontend/e2e/state-persistence.spec.ts:169`
- Test: `frontend/e2e/settings.spec.ts`

**Interfaces:**
- Consumes: `Button`, `Input`, `Label`, `Checkbox`, `Switch`, `Card`, `Separator` and `Badge` (Task 2), `Dialog` (Task 3) and `AppShell` (Task 5).
- Page shape:
  - The title is `Settings` in `.day-title` (rule 5: 28–32px, w600), followed by sections on hairlines (rule 2), not three card-forms: **Search**, **Day**, **Resume**, **Account**.
  - Section headings are 20px w600.
  - The one primary on the page is `Save` (rule 7).
- Copy cut by rules 1 and 12:
  - Remove the lead paragraph under the title, the routine helper line, the resume explainer paragraph and the upload hint. The `accept` attribute carries the file types.
  - The digest toggle becomes a `Switch` labelled `Morning email`, and its `<small>` goes.
  - "You have unsaved changes." becomes the `Badge` `Unsaved`.
  - The account-deletion sentence stays, because it's a safety statement. Deleting goes through a `Dialog` that asks for the password and has the buttons `Cancel` and `Delete everything`.
- State lines (error, saved) stay as one short line each with `role="alert"` or `role="status"`.

- [ ] **Step 1: Write the failing tests.** `e2e/settings.spec.ts`, with the account fixture:
  - `test('one primary and no helper paragraphs')`: the heading `Settings` is level 1. Exactly one element matches `[data-variant="default"]`, and it's `Save`. There's no text `These pre-fill your search` or `PDF, DOCX or TXT`.
  - `test('editing shows Unsaved and saving clears it')`: type in the first input, and `Unsaved` is visible. Click Save, and `Saved.` has role `status`.
  - `test('delete asks in a dialog')`: click `Delete account`, and a dialog with a password field and `Delete everything` opens. Escape closes it, and the account still exists (`GET /api/auth/me` returns 200).
  - `test('375 in both themes: no overflow, 44px targets')`: for dark and light, `scrollWidth <= 375`. Every visible `button`, `[role="switch"]` and `input[type="checkbox"]` + label has a box height of at least 44. Save a screenshot to `test-results/settings-375-<theme>.png`.
  - In `state-persistence.spec.ts`, change the `/settings` heading regex to `/^Settings$/`.
- [ ] **Step 2:** Run `npx playwright test settings`. Expected: FAIL.
- [ ] **Step 3:** Rebuild the page to the shape above. In the same pass, fix spacing, alignment and hover/focus against DESIGN.md rules 9 and 10 and the Task 5 checklist. Delete the CSS that only this page used.
- [ ] **Step 4:** Run `npx playwright test settings shell state-persistence ui-kit untouched`, then `npm run lint && npm run build`. Expected: all PASS, exit 0.
- [ ] **Step 5: Show the user.** Publish the 375 screenshots for both themes and a 1440 screenshot of `/settings` as one preview artifact (memory: show UI, don't describe it).
- [ ] **Step 6: Commit.** Message: `feat(settings): one page on shadcn, sections on hairlines, helper copy cut`

### Task 7: Hand-off for review

**Files:**
- Modify: `DESIGN.md`. Add a short **Components** section: use `components/ui` and `components/magicui`, see `/dev/ui` in dev, and don't hand-write a control.

- [ ] **Step 1:** Run the `ui-consistency:verifying` skill against the Task 5 checklist for `AppShell` and `/settings`, and fix what it reports.
- [ ] **Step 2:** Run the whole frontend gate: `npm run lint && npm run build && npx playwright test`, with the stack up. Expected: all PASS. Name any spec that couldn't run.
- [ ] **Step 3:** Commit the DESIGN.md change. Message: `docs(design): point pages at components/ui`
- [ ] **Step 4:** Stop. Ask the user to review the branch before the PR opens, and before the plan for pages 2–5 (`/applications`, `/search`, `/roles/[id]`, `/outreach`) is written.
