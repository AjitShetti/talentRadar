# The dot-matrix ground: today's load behind every signed-in page

Date: 2026-12-01. Preview: https://claude.ai/artifact/G38ppttPodDhtxYBqgF1yB (version 5; version 4 shows the four options side by side).

## Intent

The landing is full of colour and motion. Once someone signs in, the app is flat black or flat light grey, and the user says it has "no life to it". They want the life in the **background**, and they want it spread across the page rather than gathered in one place.

The user picked a dot matrix that shows today's load. It is a field of small dots in the landing's two colours, laid out by an ordered dither:

- A clear day is a sparse drizzle of azure.
- A heavy day is dense and mostly salmon.
- The dots part a little around the pointer.

The background is alive because it means something: you can tell how heavy the day is before you read a word.

The user had one condition: on a heavy day the dots must not run behind the text. The fix shown in version 5 meets it.

## Goals

- Every page drawn by `AppShell` has the dot-matrix ground, in both themes.
- Its density and warmth follow today's load: the number of things the briefing says need you today.
- No dot is ever drawn behind text, a button or the nav, at any load.
- It looks as intended at 375px.

## Non-goals

- No change to cards, rows, buttons or any colour in the content. Azure stays the interactive colour and salmon stays "this needs you".
- The landing, `/login`, `/signup` and the public pages (`/r`, `/hiring`, `/check`) do not change.
- No new API: the load comes from the briefing the app already reads.

## Anti-goals

- Text sitting on dots. This was the user's one condition.
- A muddy mid-colour: each dot is one of two inks, azure or salmon, never a blend of the two.
- Stuttering scrolling or a drained phone battery.
- A page that depends on the effect: without a 2D canvas, or before the briefing arrives, the ground is plain, exactly as today.

## Constraints

- Rule changes, written into these three in the same change:
  - `CLAUDE.md`: "Colour stays out of the ground … no tinted surface, wash or glow".
  - `DESIGN.md` rule 11: "Nothing loops in idle".
  - The header comment of `frontend/app/globals.css`.

  They will say: the ground is plain except for the dot matrix, which shows today's load in the two inks, keeps clear of every word, and is the one ambient motion in the app.
- Free tier and no new dependency: Canvas 2D and about 200 lines.
- No icon library and no change to the theme tokens. The dot colours are `--accent` (azure), and `--warm` on dark or a deeper salmon on light, read from the theme.

## Approaches considered

Shown in the preview, version 4:

- **Prism horizon** (the first pick, then dropped by the user as "too much and concentrated in one place").
- **Radar clock.** The sweep is the IST day, and today's items are blips.
- **Light through blinds.** Bengaluru's sun angle at this hour falls across the page.
- **Activity ridgelines.** The last 14 days drawn as stacked lines.
- **Dot matrix of today's load** (chosen by the user).

## What gets built

### The rule: `loadFromCards`

A pure function in `frontend/lib/day-line.ts`, next to `marksFromCards`, tested in `e2e/day-line.rules.spec.ts`. It counts what the briefing says needs you today:

- each interview today
- an event today that is not cancelled
- a take-home due
- today's problem, if it is not done
- outreach follow-ups due (the card's `count`)
- today's outreach pack, if there is one

The count is capped at 6. 0 is a clear day.

### The store

The day snapshot (`daySnapshot`, `publishBriefing`) gains a `load` field. The data comes from the same single briefing read the day line already makes on every page, or that the Overview publishes, so there is no second request.

### The component: `components/DotGround.tsx`

`AppShell` mounts one fixed, full-viewport canvas behind the nav and the page.

**Drawing.**
- The grid is 11px.
- A 4×4 Bayer threshold sets which dots appear.
- Two layers of value noise give the field its shape, and it drifts very slowly.
- Coverage runs from about 3% on a clear day to about 40% at a load of 6.
- The share of salmon dots rises with the load.

**Keeping clear of the words.**
- After layout, and whenever the layout changes, the component measures:
  - every line of text in `<main>` (a Range's client rects per text node, so the shape is the line itself, not its whole box)
  - every button and link
  - the nav
- No dot is drawn within 10px of any of them, and dots thin out over the next 28px.
- Rects are scaled into the canvas's units, so browser zoom cannot misplace them.

**When it re-measures.**
- A `ResizeObserver` on `<main>`.
- A `MutationObserver` for content that arrives later, throttled to one measure per animation frame.
- Scrolling, by offsetting the measured rects so nothing is re-measured.

**Motion.**
- The slow drift, and dots parting around a fine pointer.
- Drawing stops when the tab is hidden.
- With reduced motion, the ground is drawn once and only redrawn on layout or load changes.

**Fallback.** No canvas, or no briefing yet, gives a plain ground, the same as today.

### Docs

`CLAUDE.md`, `DESIGN.md` and the `globals.css` header are updated with the new rule.

## Left to the builder

- The exact noise scales, colour alphas and per-theme salmon. Use the preview's values as the starting point.
- Whether the canvas scrolls with the page or stays fixed to the viewport. Fixed is the default proposal: the field stays put and the clear zones follow the words.
- How to keep the measuring cheap on long pages, for example measuring only what is within a screen of the viewport.
- Which e2e checks prove "no dot behind text". For example, sample the canvas under each text rect and require it to be empty.
