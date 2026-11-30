# Dot-matrix ground Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every `AppShell` page has a dot-matrix background whose density and warmth follow today's load, and it never draws a dot behind text, a button or the nav.

**Architecture:**
- **The load.** A pure `loadFromCards` rule in `lib/day-line.ts` turns the briefing the day line already shares into a 0–6 count. The day snapshot carries it.
- **The field.** Pure rules in `lib/dot-ground.ts` decide each dot: Bayer threshold, value noise, the clear zones and the two inks.
- **The drawing.** `components/DotGround.tsx` measures the page, keeps the clear zones current, and draws on one fixed canvas that `AppShell` mounts behind everything.

**Tech Stack:** Next 14 App Router, React 18, Canvas 2D, Playwright (rules specs run with no browser).

**Spec:** `docs/superpowers/specs/2026-12-01-dot-matrix-ground-design.md`. The tuned prototype is `C:\Users\ajitp\AppData\Local\Temp\claude\ea61f59538a390f7\7fc587f2-3703-4280-a4d2-75f62431d5ed\scratchpad\app-ground\dots.html`. Its numbers are the starting values below.

## Global Constraints

- No new dependency, no icon library, no change to theme tokens.
- Ink colours come from the theme:
  - dark: `--accent` (#2C75FF) and `--warm` (#FFA07A)
  - light: `--accent` (#1F66F0) and `--warm` (#F4845A)
- Each dot is exactly one of the two inks, never a mix.
- The grid is `GRID = 11` px.
- No dot within `PAD = 10` px of a measured rect. Dots thin out over the next `FADE = 28` px.
- The load is capped at `MAX_LOAD = 6`. Coverage is about 3% at load 0 and about 40% at load 6.
- Nothing may depend on the effect. With no 2D context, or no briefing for this user and IST day, nothing is drawn.
- Motion:
  - At most one draw per 50 ms.
  - Nothing is drawn while `document.hidden`.
  - With `prefers-reduced-motion: reduce`, there is no drift and no pointer push; the ground redraws only on scroll, layout, load or theme change.
- Not mounted on a `bleed` page.

## Review Focus

1. **Content that arrives after the first paint** (briefing cards, search results, a list that loads): the clear zones must follow within a frame. Test it in Task 3's e2e by adding text after load.
2. **Scrolling, including inner scrollers** (`ScrollArea`, an overflow list): rects are stored in document coordinates, and a capture-phase `scroll` listener re-measures. Test it in Task 3's e2e by scrolling, then sampling.
3. **A theme switch mid-session:** the inks change without a reload, through a `MutationObserver` on `<html data-theme>`. Checked by eye in Task 3, Step 8.
4. **Signed out, another account, or yesterday's snapshot:** the load is `null` and nothing is drawn, which is different from a load of 0, a clear day that still gets a sparse drizzle. Test it in Task 1.
5. **Dialogs, sheets and the tour** render in portals outside `<main>`: the measure covers `document.body`, so text in a portal is cleared too. Test it in Task 3's e2e with a dialog on the dev page.

---

### Task 1: Today's load in the day snapshot

**Files:**
- Modify: `frontend/lib/day-line.ts`. Add `loadFromCards`, a `load` field on `Snapshot`, and set it in `publishBriefing`.
- Test: `frontend/e2e/day-line.rules.spec.ts`

**Interfaces:**
- Produces:
  - `export const MAX_LOAD = 6`
  - `export function loadFromCards(cards: BriefingCard[], nowMs: number): number`
  - `Snapshot.load: number | null`, which is `null` in `EMPTY`.
  - `useDay()` in `components/DayLine.tsx` already spreads the snapshot, so `useDay().load` is how Task 3 reads it. No new hook.

**What counts** (each adds to the total, capped at `MAX_LOAD`):
- each `scheduled_interview` card whose `meta.scheduled_at` falls on today's IST day
- each `event_today` card not cancelled: `meta.status !== 'cancelled'` and `tone !== 'warning'`, the same skip as `marksFromCards`
- `practice_deadline`: 1
- `practice_today`: 1. The server sends it only while today's problem is not done.
- `outreach_followup`: `meta.count`, or 1 when it is missing or not a number
- `outreach_pack`: 1

Every other kind counts 0.

- [ ] **Step 1: Write the failing tests** in `e2e/day-line.rules.spec.ts`, using the file's `card()` helper and `NOW`:
  - `'the load counts what needs you today, capped at six'`: an interview today, an event today, `practice_deadline`, `practice_today`, and `outreach_followup` with `count: 3` give `MAX_LOAD` (7 capped to 6). Without the follow-up, the same cards give 4.
  - `'an interview on another IST day, a cancelled event and cards that are not for today add nothing'`: the interview the existing tests call `tomorrow`, an `event_today` with `meta.status: 'cancelled'`, `interview_stage` and `stale_application` give 0.
  - `'a follow-up with no readable count is one'`: `outreach_followup` with `meta: {}` gives 1.
  - `'the load is null until a briefing for this user and day is published'`: `dayFor(daySnapshot(), 'a@x', NOW).load` is `null` after `clearDay()`. After `publishBriefing({ generated_at: new Date(NOW).toISOString(), cards: [card({ id: 'p', kind: 'practice_today' })], headline: '', hidden_count: 0, stats: {} }, 'a@x')`, `dayFor(daySnapshot(), 'a@x', Date.now()).load` is 1. Use the existing tests' pattern for publishing with a real `Date.now()`.

- [ ] **Step 2: Run them and see them fail**

  Run: `npx playwright test e2e/day-line.rules.spec.ts` (from `frontend/`)

  Expected: FAIL. `loadFromCards` is not exported.

- [ ] **Step 3: Implement `loadFromCards`, `MAX_LOAD` and `Snapshot.load`**

  `EMPTY.load = null`. `publishBriefing` sets `load: loadFromCards(briefing.cards, now)`.

- [ ] **Step 4: Run the tests and see them pass**

  Run: `npx playwright test e2e/day-line.rules.spec.ts`

  Expected: every test passes, the existing ones included.

- [ ] **Step 5: Type-check and commit**

  Run: `npx tsc --noEmit`. Expected: no output.

  ```bash
  git add frontend/lib/day-line.ts frontend/e2e/day-line.rules.spec.ts
  git commit -m "feat(day-line): today's load, counted from the briefing"
  ```

### Task 2: The field's pure rules

**Files:**
- Create: `frontend/lib/dot-ground.ts`
- Test: `frontend/e2e/dot-ground.rules.spec.ts`

**Interfaces:**
- Consumes: `MAX_LOAD` from `lib/day-line.ts`.
- Produces:
  - `export const GRID = 11, PAD = 10, FADE = 28`
  - `export type Rect = { left: number; top: number; right: number; bottom: number }`. These are document coordinates.
  - `export function quietField(rects: Rect[], cols: number, rows: number, scrollY: number): Float32Array`
    - Returns one value per viewport cell, in row-major order. Cell centre `(i*GRID + GRID/2, j*GRID + GRID/2)` is in viewport coordinates.
    - The value is `smoothstep(PAD, PAD + FADE, distance to the nearest rect)`, from 0 to 1.
    - Rasterise each rect only over the cells inside it expanded by `PAD + FADE`. Skip rects outside the viewport. Never compare every cell with every rect.
  - `export type Dot = { x: number; y: number; r: number; ink: 0 | 1; alpha: number }`. Ink 0 is azure and 1 is salmon. The alpha is the base alpha, before the theme's multiplier.
  - `export function dotAt(i: number, j: number, load: number, t: number, quiet: number, pointer: [number, number] | null): Dot | null`
    - The prototype's `paint` loop body, in pure form.
    - `v = noise(x*.006 + t*.04, y*.006 - t*.024)*.7 + noise(x*.018 - t*.04, y*.018)*.3`, then `v = (v - .5)*1.9 + .5`.
    - Then `v = v*(.3 + L*.5) - .12 + L*.12`, where `L = load / MAX_LOAD`.
    - A pointer within reach adds `push*.2` and moves the dot up to 9 px away from the pointer: `push = exp(-d²/(2·70²))`.
    - Then `v *= quiet`. The dot appears when `v > (BAYER[(j%4)*4 + i%4] + .5) / 16`.
    - `r = min(2.4, 1 + (v - thr)*3) * (.55 + .45*quiet)`.
    - The ink is 1 when `hash2(i, j) < clamp(L*1.05 - .12 + (noise(x*.012 + t*.04, y*.012) - .5)*.55, 0, 1)`.
    - `alpha = .5 + .5*quiet`.
  - `hash2`, `valueNoise` and `BAYER` stay module-private.

- [ ] **Step 1: Write the failing tests** in `e2e/dot-ground.rules.spec.ts`:
  - `'a cell inside a rect, or within PAD of one, is fully quiet'`: one rect `{left: 100, top: 100, right: 300, bottom: 140}`, scrollY 0. The cell whose centre is inside it is 0, and so is the cell whose centre is 8 px above its top.
  - `'a cell PAD + FADE away or further is not quiet at all'`: the cell centred 40 px or more from every edge is 1.
  - `'rects are in document coordinates, so scrolling moves the quiet zone'`: the same rect with `scrollY = 100` makes the cell centred at viewport y 20 (document y 120) quiet. The cell at viewport y 120 is 1.
  - `'a quiet cell never has a dot, at any load or time'`: for every `i, j` in a 40×30 grid, `dotAt(i, j, 6, t, 0, null)` is null, for t in `[0, 7.3, 100]`.
  - `'coverage follows the load'`: the share of non-null `dotAt(i, j, load, 0, 1, null)` over a 120×80 grid is below .08 at load 0, between .3 and .5 at load 6, and strictly rises from load 0 to 3 to 6.
  - `'every dot is one of two inks, and salmon grows with the load'`: every `ink` is 0 or 1. The salmon share at load 6 is at least .3 more than at load 0.

- [ ] **Step 2: Run them and see them fail**

  Run: `npx playwright test e2e/dot-ground.rules.spec.ts`

  Expected: FAIL. The module is not found.

- [ ] **Step 3: Implement `lib/dot-ground.ts`** with the signatures above. Port `hash2`, `vnoise` and `BAYER` from the prototype unchanged.

- [ ] **Step 4: Run the tests and see them pass**

  Run: `npx playwright test e2e/dot-ground.rules.spec.ts`

  Expected: all pass. If the coverage bounds miss, tune only the two constants in `v*(.3 + L*.5) - .12 + L*.12` and note the new values in the commit message.

- [ ] **Step 5: Type-check and commit**

  Run: `npx tsc --noEmit`. Expected: no output.

  ```bash
  git add frontend/lib/dot-ground.ts frontend/e2e/dot-ground.rules.spec.ts
  git commit -m "feat(ground): the dot field's rules: dither, clear zones, two inks"
  ```

### Task 3: The ground on every signed-in page

**Files:**
- Create: `frontend/components/DotGround.tsx`
- Create: `frontend/app/dev/ground/page.tsx`. This is the dev-only bench: `notFound()` in production, as `app/dev/ui/page.tsx` does.
- Modify: `frontend/components/AppShell.tsx`. Mount `{!bleed && <DotGround load={groundLoad} />}` as the first child of `.app-shell`, and add the `groundLoad?: number` prop, used only by the bench.
- Modify: `frontend/app/globals.css`, next to `.app-shell` (line 212):
  - `.app-shell{position:relative;isolation:isolate}`
  - `.dot-ground{position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}`
  - `.main-content,.day-line{position:relative;z-index:1}`
  - `@media print{.dot-ground{display:none}}`
- Test: `frontend/e2e/dot-ground.spec.ts`

**Interfaces:**
- Consumes: `useDay()` from `components/DayLine.tsx` (`.load`), and from Task 2: `GRID`, `quietField`, `dotAt`, `Rect`.
- Produces:
  - `export default function DotGround({ load }: { load?: number })`. The prop overrides the snapshot, for the bench only.
  - The canvas has class `dot-ground`, `aria-hidden="true"`, and `data-load` holding the load it drew, or `none`.

**Behaviour** (`DotGround`):
- `effectiveLoad = load ?? useDay().load`. When it is `null`, or `getContext('2d')` fails, clear the canvas and stop.
- Measure into document-coordinate `Rect`s:
  - Every text node under `document.body` that has non-blank text and a rendered parent: a `Range` per node, one rect per `getClientRects()` entry.
  - Every `a, button, [role=button], input, select, textarea`.
  - `.topnav`.
  - Skip anything inside `.dot-ground`.
  - Scale each rect by `canvas.clientWidth / canvas.getBoundingClientRect().width`, which is the zoom fix from the prototype.
- Re-measure, at most once per animation frame, on:
  - `ResizeObserver(document.body)`
  - `MutationObserver(document.body, { childList, subtree, characterData })`
  - capture-phase `scroll` on `document` for inner scrollers. Window scroll needs no re-measure: only `scrollY` changes.
- Draw at most every 50 ms:
  - `quietField(rects, cols, rows, scrollY)`, then `dotAt` for each cell. The pointer comes from `pointermove` on `window`, for a fine pointer only.
  - `fill = rgba(ink, alpha * (light ? .62 : .8))`, with the inks read from `getComputedStyle(document.documentElement)` (`--accent`, `--warm`).
  - Re-read the inks when `<html data-theme>` changes.
- Stop while `document.hidden`.
- With reduced motion, `t` stays 0 and there is no pointer. Draw only on measure, scroll, load or theme change.

**Bench** (`/dev/ground`):
- `<AppShell groundLoad={n}>` holding:
  - a mock Overview: `.day-title` with `.day-h1`, a lead line, six rows with a button each
  - a `ScrollArea` of 20 lines
  - a `Dialog` with a paragraph
- `n` comes from `?load=` (0–6, default 6).
- Use the kit's own components, as `app/dev/ui/page.tsx` does.

- [ ] **Step 1: Write the failing e2e** `e2e/dot-ground.spec.ts`, against `/dev/ground?load=6`. It needs no API. A helper `dotsUnder(page)` returns the count of canvas pixels with alpha > 0 inside every visible text rect, measured the same way, plus a 2 px margin.
  - `'at the heaviest load no dot is drawn under any text, button or the nav'`: wait for `[data-load="6"]`, then `dotsUnder` is 0. Also, the canvas has more than 5,000 non-transparent pixels, so the test fails if nothing is drawn at all.
  - `'text added after load is cleared within a frame'` (Review Focus 1): append a `<p>` with a long line into the page, wait two frames, and `dotsUnder` is 0.
  - `'after scrolling the window and the inner scroller, text is still clear'` (Review Focus 2).
  - `'text in an open dialog is clear'` (Review Focus 5).
  - `'at 375 px wide no dot is under text'`.
  - `'with reduced motion the ground draws once and holds still'`: with `page.emulateMedia({ reducedMotion: 'reduce' })`, two canvas snapshots 300 ms apart are identical.

- [ ] **Step 2: Run it and see it fail**

  Run: `npx playwright test e2e/dot-ground.spec.ts`

  Expected: FAIL. `/dev/ground` is a 404.

- [ ] **Step 3: Add the CSS layering** to `globals.css`, and mount `DotGround` in `AppShell` with the `groundLoad` prop.

- [ ] **Step 4: Implement `components/DotGround.tsx`** with the behaviour above.

- [ ] **Step 5: Implement `app/dev/ground/page.tsx`.**

- [ ] **Step 6: Run the e2e and see it pass**

  Run: `npx playwright test e2e/dot-ground.spec.ts`

  Expected: 6 passed.

- [ ] **Step 7: Run the rules specs, tsc and lint**

  Run: `npx playwright test e2e/day-line.rules.spec.ts e2e/dot-ground.rules.spec.ts`, then `npx tsc --noEmit`, then `npm run lint`.

  Expected: all pass, with no type errors and no lint errors.

- [ ] **Step 8: Look at it** in the browser pane: `/dev/ground?load=0`, `?load=3` and `?load=6`, in dark and light, switching the theme from the avatar menu while it's open, and at 375 px. Check the console for errors. Compare with the prototype. Tune alphas only if the field reads clearly lighter or darker than the prototype.

- [ ] **Step 9: Commit**

  ```bash
  git add frontend/components/DotGround.tsx frontend/components/AppShell.tsx frontend/app/globals.css frontend/app/dev/ground/page.tsx frontend/e2e/dot-ground.spec.ts
  git commit -m "feat(ground): the dot-matrix ground behind every signed-in page"
  ```

### Task 4: Write the new rule down

**Files:**
- Modify: `CLAUDE.md`. In the "Colour stays out of the ground" bullet under Key architectural conventions, add an exception, and add one line naming `components/DotGround.tsx`, `lib/dot-ground.ts` and `loadFromCards`.
- Modify: `DESIGN.md`. Change rule 11 to allow the ground's drift as the one ambient motion. Add one rule for the ground: two inks, the load from the briefing, never behind text.
- Modify: `frontend/app/globals.css`, the header comment at lines 10–19.

Wording to use, adapted to each file's voice: "The ground is plain except for the dot matrix (components/DotGround.tsx): azure and salmon dots, never a mix, that thicken and warm with today's load from the briefing, keep clear of every word, button and the nav, and drift slowly; it is the one ambient motion, and it holds still for reduced motion."

- [ ] **Step 1: Make the three edits.**

- [ ] **Step 2: Check nothing else still says the ground is plain without the exception**

  Run: `git grep -n "Colour stays out of the ground\|Nothing loops in idle"`

  Expected: every hit carries the exception.

- [ ] **Step 3: Commit**

  ```bash
  git add CLAUDE.md DESIGN.md frontend/app/globals.css
  git commit -m "docs: the dot-matrix ground is the one exception to a plain ground"
  ```
