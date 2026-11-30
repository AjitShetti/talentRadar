# shadcn/ui and Magic UI, one page at a time

Date: 2026-11-30. The look this follows is [`DESIGN.md`](../../../DESIGN.md), approved the same day.

## Intent

The user wants every control in the frontend to be a shadcn/ui component, with Magic UI for the small animated details. They also want every page to read cleanly at 375px, with taglines, helper text and secondary labels cut. When a screen needs those words to make sense, the layout gets fixed instead. DESIGN.md sharpens the current Apple-dark look; it does not replace it. The aim is to improve three things at once:

- **For the user:** a calmer screen that holds up on a phone.
- **For developers:** one set of components instead of three button classes and five kinds of drawer.
- **For agents:** a file that says how every page should look, and components to reach for instead of new CSS.

## Goals

- Tailwind and shadcn/ui are installed, and their colours are the existing tokens, so a shadcn component looks like TalentRadar in both themes from the first commit.
- One shared set of components in `frontend/components/ui/` replaces the hand-written controls.
- Every page in `frontend/app/**/page.tsx` (25 of them) is moved to those components. In the same pass it gets its copy cut and its 375px check, and its old CSS is deleted.
- Magic UI supplies only the motion DESIGN.md rule 11 allows: counting numbers, a pulsing live dot, rows that slide in, and a soft fade on arrival.
- Nothing that works today stops working.

## Non-goals

- No new feature, data or API change.
- The palette, fonts and radii stay as they are. DESIGN.md keeps them.
- No React 19 or Next 15 upgrade.
- The map (`CompanyMap`, `EventMap`, `lib/maplibre.ts`), the Excalidraw board, the day line's canvas and the landing page's prism stay hand-drawn. Only the controls around them move.

## Anti-goals: what would make this a failure even if it works

- A page that looks generic: shadcn's default zinc look, shadows or rings that ignore our tokens.
- An icon library coming in through shadcn or Magic UI. CLAUDE.md keeps "No icon library".
- Motion that loops while idle or ignores `prefers-reduced-motion`.
- One giant commit that changes every page at once.
- Copy removed where it was the only thing telling the user what a control does, without the layout being fixed.

## Constraints

- **Versions.** Next 14.2 and React 18.3 are installed. The current shadcn CLI writes React 19 components with no `forwardRef`, so a `ref` passed to them is dropped on React 18. That rules it out. Use **Tailwind 3.4 with `shadcn@2.3.0`**, the line documented for Tailwind v3 and React 18, whose components use `forwardRef`.
- **Preflight is off** (`corePlugins.preflight: false`) for the whole migration. `globals.css` keeps its own reset, and preflight would restyle every untouched page.
- **One class-name clash, fixed first.** `.editor-section-card.hidden` in the resume editor means "faded". Tailwind would generate `.hidden { display: none }` for it, so rename it to `is-hidden` before Tailwind is added. No other existing class matches a Tailwind utility; this was checked against all 1,029 class names in `app/*.css`.
- **No icons.** Every lucide import that shadcn generates is removed:
  - The dialog and sheet close button is the word "Close".
  - Select, dropdown and accordion chevrons are the existing `.caret`.
  - The checkbox tick is a CSS check.
  - The external link arrow stays `↗`.
- **Magic UI needs `motion`.** It's free and about 30 KB gzipped for the parts used. Each Magic UI file is copied in, its icons removed, its classes checked against Tailwind 3.4, and `useReducedMotion` respected.
- **Free tier.** Every new dependency is an npm package that costs nothing, and the Vercel build stays within the free plan.
- **e2e tests select by class.** For example `.ev-row`, `.status-tabs`, `.cp-card`, `.user-trigger`, `.filter-bar select`, `#contest`, `.nav-menu[data-open="true"]`. A migrated element keeps the class a test reads (`className={cn('ev-row', …)}`). Or the test moves to a role or label in the same commit, which is better wherever the element has one.
- **MIT notices.** shadcn/ui and Magic UI are MIT. Add both to `frontend/THIRD_PARTY_NOTICES.md`.

## Approaches considered

- **A. Convert everything in one pass.** Fastest to a uniform result, but every page and test moves at once, and a regression is hard to trace. Rejected.
- **B. Components first, then pages one at a time.** *Chosen by the user.* Tailwind and shadcn go in alongside the existing CSS. The shared components are built once, then each page moves in its own commit, with its copy cut and 375px check, and its CSS deleted.
- **C. Radix primitives under the existing CSS, no Tailwind.** This keeps the 2026-10-26 "no Tailwind" decision, but it isn't shadcn/ui, and Magic UI can't run without Tailwind. Rejected.

## What was decided

### Tokens

- `tailwind.config.ts` maps shadcn's colour names to the existing CSS variables, not to new ones. For example `background → var(--paper)`, `card → var(--surface)`, `muted-foreground → var(--muted)`, `border → var(--line)`, `ring → var(--accent-ring)`, `destructive → var(--danger)`. The builder writes the full table. Both themes then work through `:root` and `:root[data-theme="light"]` with nothing added.
- Radii come from `--r-sm/md/lg/xl/pill` and easing from `--ease-out` and `--ease-spring`.
- shadcn's `primary` is the white `--shine` pill. The azure `--accent` stays "interactive / current", not "primary".

### Components

These live in `components/ui/`:

- **From shadcn:** Button, Input, Textarea, Label, Select, Checkbox, Switch, Badge, Card, Table, Skeleton, Tabs (the Segmented control), ToggleGroup (chip filters), Sheet (every drawer, sliding from the right on desktop and from the bottom at 375px), Dialog, DropdownMenu (the avatar menu and the nav group menus), Accordion (the filter rail), Tooltip, Separator and ScrollArea.
- **Button variants** are restyled to DESIGN.md rule 7: `default` (shine pill), `secondary` (translucent pill), `ghost`, `link` (azure) and `destructive`. Sizes are `sm` (30px), `default` (36px) and `lg` (44px, used for touch targets at 375px).
- **`Segmented`** becomes a wrapper over Tabs/ToggleGroup and keeps its current API and sliding pill, so its callers don't change.
- **From Magic UI:** NumberTicker (Overview and Practice numbers), AnimatedList (new rows in "Apply today" and the outreach due list), BlurFade (sections on first arrival), and a pulse dot for "live" and "now". Nothing else from Magic UI.

### Page order

Each page is one commit. Least-shared pages go first, so problems in the shared components show up while there are few callers:

1. `/settings`
2. `/applications`
3. `/search`
4. `/roles/[id]`
5. `/outreach`
6. `/events`
7. `/company-intel`
8. `/practice`, then `/practice/design/[slug]`, then `/practice/challenges/[slug]`
9. `/interview`
10. `/resume-studio`
11. `/agent`
12. `/dashboard`
13. `/onboarding`
14. the auth pages (login, signup, forgot-password, reset-password, unsubscribe)
15. the public pages (`/r/[slug]`, `/hiring/[slug]`, `/check`)
16. `/` (landing; only its controls move, and its own `.lp` tokens and prism stay)

`AppShell`, the nav and the avatar menu move together with the first page, because every page renders them.

### Done, for each page

- **The page follows DESIGN.md in full** (the user's decision on 2026-11-30). All 12 rules are acceptance criteria, not just the ones the 375px check forces. That includes:
  - lists as hairline rows instead of card grids (rule 2)
  - time first on anything dated (rule 3)
  - big numerals with small units (rule 4)
  - the type scale (rule 5)
  - the filter rail that becomes one "Filters" button on a phone (rule 8)

  `/search`, `/events`, `/company-intel` and `/dashboard` are real redesigns because of this. Each of them gets a rendered preview, published for the user to see, before its code is written.
- No hand-written control is left; every control comes from `components/ui`. Layout classes may stay in CSS, or become Tailwind utilities.
- The copy is cut by DESIGN.md rules 1 and 12. A tagline under the page title goes; a helper paragraph goes. A placeholder or `aria-label` keeps whatever meaning the visible text carried.
- The page is checked at 375×812 in both themes against DESIGN.md rule 10, and its spacing, alignment and hover and focus states are fixed. Hover is never the only way to reveal something (there is no hover on a phone).
- CSS rules this page no longer uses are deleted from `globals.css`, after a grep confirms no other page uses them.
- `npm run lint`, `npm run build` and the page's e2e spec pass. If the spec needs the stack, the run is recorded as done or not done in the commit body.

### Settled after the builder check (my calls, open to correction)

- **Copy that stays.** The cut never removes a statement of fact about data, consent or safety:
  - liveness evidence
  - "likely, unverified" on a guessed email
  - "nothing is sent on your behalf"
  - judge and pass-mark rules
  - consent text on the auth pages

  Empty and error states keep one short line. The landing page and the public pages (`/r`, `/hiring`, `/check`) are pages people find through search, so their headline and one supporting line stay. Their helper text still goes.
- **Preflight stays off for good.** Tailwind's CSS is imported before `globals.css`. `components/ui` adds the small base its classes assume (border style and box-sizing on its own elements) rather than turning on a global reset.
- **Selects.** A plain list of options stays a native `<select>` styled to match shadcn, which keeps the phone's picker and the e2e `selectOption` calls. Radix Select is only for options that need more than text.
- **Tap targets.** Below 700px, Button's `sm` and `default` sizes grow to 44px through the variant itself. Desktop density doesn't change.
- **Delivery.** One branch. The first PR is the foundation (Tailwind, tokens, `components/ui`, `AppShell`) plus `/settings`, and it's a review point before anything else moves. After that, a PR for each group of about four pages, in the order above.
- **e2e.** The specs for the pages in a PR run against the local stack (`make up`) before that PR opens. A spec that can't run is named in the PR body, not left out silently.

## Left to the builder

- The full token-to-shadcn mapping table, and whether the layout CSS of a migrated page becomes Tailwind utilities or stays as classes in CSS.
- How the 375px check runs: the e2e stack where it's up, or Playwright against `next dev` with the API mocked as in `e2e/events.spec.ts`. The check produces a screenshot per page and theme, kept out of git.
- Exactly which sentences each page loses, within rules 1 and 12.
- Whether `Segmented` keeps its own sliding-pill code or uses Tabs' indicator, as long as its API holds.
- Adding a line to CLAUDE.md that points at DESIGN.md and `components/ui`, and updating its "No icon library" bullet to say shadcn's icons are stripped. Do this after the separate CLAUDE.md review branch (`claude/xenodochial-hertz-85f3bd`) has landed, to avoid a conflict.
