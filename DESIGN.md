# DESIGN.md

TalentRadar is dark the way Apple does dark. The ground is true black, the layers on it are neutral greys, and the type is bright white. Azure marks what you can act on, salmon marks only what needs you, and the system colours mean state. Controls are pills, panels are rounded, and motion is short. The tokens live in `frontend/app/globals.css` (`:root`, with the light theme under `:root[data-theme="light"]`). This file doesn't change any of that. It records the rules that sharpen the look, taken from ten real products in our space, and every page follows them.

References captured 2026-11-30 at 1440×900 and at 375×812 (dark scheme requested). The screenshots are in [`docs/design-references/`](docs/design-references/).

## The rules

1. **One job per screen.** A page is its title and the thing itself: no tagline under the title, no helper paragraph, no secondary label that restates the control. If a screen only makes sense with explanation, change its layout. *(Apple Jobs, Luma)*
2. **Lists are ledgers, not card grids.** Rows sit on hairlines (`--line-soft`). Each row has a faint meta line, then the title in ink, with any figure or action aligned right. Cards are for a single object that holds its own controls. *(Apple Jobs, Luma, Mercor, YC)*
3. **Time comes first on anything dated.** "Tomorrow, 6:00 pm" sits above the title, not below it. A day's items hang off a rail labelled "Today Monday". This is the day line's grammar, and it applies to events, the day plan and interviews. *(Luma)*
4. **Big numbers, small units.** Set the numeral at 28–40px, weight 500–600, tabular. Set the unit or denominator at about 55% of that size in `--muted`, and the label at 12px in `--faint` underneath. *(Mercor, Levels.fyi, NeetCode)*
5. **Type scale.** Use the system stack (`--font-display` / `--font-text`); Luma, Apple and NeetCode all ship `-apple-system`.
   - Page title: 28–32px / 1.15, weight 600.
   - Section: 20/24, weight 600.
   - Row title: 15–17/1.3, weight 600.
   - Body: 14–15/20.
   - Meta: 12–13px in `--faint`.
   - Tracking: −0.02em on anything 40px and up (NeetCode runs −0.04em at 48px), normal below that.
6. **One interactive colour.** Links, current tabs and focus rings are azure. Nothing else is. Difficulty, status and liveness use the state colours, as small text or a dot, never as a fill behind a whole row. *(Apple Jobs, NeetCode)*
7. **Controls are translucent pills.** Secondary controls are `rgb(var(--hi) / .08)`, about 30–36px tall in the app. Luma's own: radius 15px, 7px 10px padding, 30px high. There is one primary per view, the white `--shine` pill. On search, the field and its button are one pill, with the button inside. *(Luma, Paraform, Contra)*
8. **Filters: a rail on desktop, one button on mobile.** On desktop, filters sit in a left rail as quiet accordions with counts beside the options. At 375px they collapse into a single "Filters" button plus the applied chips. Chip rails scroll sideways and are the only thing that does. *(YC, Apple Jobs, Contra, Levels.fyi)*
9. **Spacing.** Use a 4px base.
   - Row padding: 12–16px vertical.
   - Between sections: 40–48px.
   - Reading column for lists: about 790px, centred (Luma's list column is 788px).
   - App max width: 1200px.
   - Page gutter at 375px: 16px.
10. **At 375px:**
    - One column.
    - The nav is the mark, one primary and a menu.
    - A side panel (stats, streak, calendar) moves below the main list.
    - Thumbnails shrink to 48–56px.
    - Tap targets are at least 44px.
    - Nothing scrolls sideways except a chip rail.

    *(Every reference does this.)*
11. **Motion marks "now", not decoration.** A live dot pulses. A number changes with a count. A new row slides in. Nothing loops in idle, except the ground's slow drift (rule 13), the one ambient motion, which holds still for reduced motion. *(Wellfound's "Interview booked · just now", Luma's LIVE)*
12. **Words are short.** Labels are one word. Meta is compressed: "3h ago", "Free", "Online". A button says what it does.
13. **The ground is plain except for the dot matrix** (`components/DotGround.tsx`). Azure and salmon dots, never a mix, thicken and warm with today's load from the briefing. No dot is ever behind a word, a button, the nav or the day line. Without a load the ground is plain.

## Components

Build a page from `frontend/components/ui` and `frontend/components/magicui`. In dev, `/dev/ui` shows every piece. Controls come from the kit: if a page needs one the kit lacks, add it to the kit. A layout helper only one page uses (a field row, a toggle row, a menu-row recipe) may live with that page until a second page needs it, and then it moves into the kit.

- **A long page is `PageSection`s.** Each is a hairline, a 20px heading and what it holds, 45px from one to the next (rule 9).
- **State lines go where the eye already is.** An error sits under the last field and above the action row (`role="alert"`). A success sits inline, right of the button that caused it (`role="status"`).

## The ten references

### 1. Luma Discover: `luma.com/discover`

![Luma Discover, desktop](docs/design-references/luma-desktop.jpg)
![Luma Discover, 375px](docs/design-references/luma-375.jpg)

- **Layout:** one 788px column on near-black. Two columns of event rows, each with a 80px square thumbnail and a text stack. The category tiles below are the only cards.
- **Type:** `-apple-system`; h1 28/33.6 w600, section titles 20/24 w600. The time line is muted and sits above a white title.
- **Colour:** no accent at all. White, two greys and the posters' own colour. Controls are white at 8% alpha.
- **Spacing:** about 24px between rows and 48px between sections. The column alone gives the page its calm.
- **We take:** the event row (time first, poster, title, place) for `/events` and the "Hosted by" block, and the absence of any accent.

### 2. Luma city page: `luma.com/bengaluru`

![Luma Bengaluru, desktop](docs/design-references/luma-city-desktop.jpg)
![Luma Bengaluru, 375px](docs/design-references/luma-city-375.jpg)

- **Layout:** a city hero (52px w500 title, local clock), then a dated timeline ("Today Monday", "Tomorrow ...") with dots on a dashed rail. The city summary sits in a right column, which drops below the list at 375px.
- **Type:** a light 28px line "What's happening in" above a 52px city name. The two weights carry the hierarchy, not colour.
- **Colour:** an orange "LIVE" word next to the time is the only coloured text on the page.
- **Spacing:** cards 16px inside and 12px apart; the rail runs 20px from the left edge of the list.
- **We take:** the dated rail for the Overview's day plan and the events list, the live word instead of a badge, and the right column dropping below on mobile.

### 3. NeetCode Practice: `neetcode.io/practice`

![NeetCode Practice, desktop](docs/design-references/neetcode-desktop.jpg)
![NeetCode Practice, 375px](docs/design-references/neetcode-375.jpg)

- **Layout:** the app shell is a 280px menu, the main column and a 280px stats column (ring, streak calendar). Problems are a table with status, title and difficulty, separated by hairlines.
- **Type:** Geist 48px w700 at −1.92px tracking for the title, `-apple-system` 14px w600 for rows. Difficulty is coloured *text* (green, amber, red), never a fill.
- **Colour:** a dark grey ground (`oklch(.23 …)`), panels one step lighter with a 1px border, and the solved ring in state colours.
- **Spacing:** dense: 48px rows and 12px panel gaps. It reads as a tool, not a page.
- **We take:** `/practice`'s progress block (solved X/Y, the ring and the year) and difficulty as coloured text. On mobile the menu becomes an icon rail, which we don't copy because we have no icons; our nav menu covers it.

### 4. Jobs at Apple: `jobs.apple.com/en-in/search`

![Jobs at Apple, desktop](docs/design-references/applejobs-desktop.jpg)
![Jobs at Apple, 375px](docs/design-references/applejobs-375.jpg)

- **Layout:** a large centred search field, then a "Refine by" rail of accordions with `+`, then results as hairline rows: role (blue link), team, date, and place in its own column.
- **Type:** SF Pro Display 32/36 w600 for the title; SF Pro Text 14/20 at −0.224px for body, in `#6E6E73`. The results count is set as a heading ("193 Result(s)").
- **Colour:** black, greys and one blue for every link and control. The primary is a small black pill, 24px high with radius 980px. That's our `--r-pill`.
- **Spacing:** generous: 64px between rows, 32px between rail items.
- **We take:** the structure of `/search` (rail plus ledger, count as heading, sort on the right) and "Filters · Clear all" on mobile. We drop the helper line under the search field.

### 5. Wellfound: `wellfound.com`

![Wellfound, desktop](docs/design-references/wellfound-desktop.jpg)
![Wellfound, 375px](docs/design-references/wellfound-375.jpg)

- **Layout:** two big panels, one dark and one light, each with an embedded live list. The list rows are logo, **role**, then company · city · range in muted text, with a status word on the right ("REPLIED", "PITCHED", "NEW").
- **Type:** Graphik; 88px w500 at −3.52px for the display, 40px w500 at −1.2px for panel titles. The italic accent word is marketing, so we skip it.
- **Colour:** a single magenta used for primaries and for one word. Statuses are tinted pills in their own colour at 15% alpha.
- **Spacing:** pills 52px tall and 24px across on marketing; panel radius 24px, matching our `--r-xl`.
- **We take:** the outreach row (person, role @ company, status word on the right) for `/outreach` and the pack, and the tinted status pill (`--success-soft` plus `--success-dark` text).

### 6. Paraform: `paraform.com`

![Paraform, desktop](docs/design-references/paraform-desktop.jpg)
![Paraform, 375px](docs/design-references/paraform-375.jpg)

- **Layout:** a left-aligned hero on black. A white pill field holds an ink pill button inside it, with one line of proof under it.
- **Type:** a serif display (bureauSerif 50/52.5, −1px) over a sans body at 14/21. The contrast between the two sets the tone.
- **Colour:** pure black and white. The only grey is the proof line.
- **Spacing:** the field is 64px tall and the button inset 8px. The whole hero is three blocks.
- **We take:** the field with the button inside it, for the search bar and for `/check`'s URL field, and that restraint on the landing page. We keep our own sans.

### 7. Levels.fyi: `levels.fyi`

![Levels.fyi, desktop](docs/design-references/levels-desktop.jpg)
![Levels.fyi, 375px](docs/design-references/levels-375.jpg)

- **Layout:** search first, then an industry and role chip rail, then a row of small salary cards (company, ₹ figure, city, age).
- **Type:** the ₹ figures are the largest text on each card, and city and age are 11px. Rupee figures are grouped the Indian way (₹1,21,28,855).
- **Colour:** light, with one blue. Shown for structure only, not palette.
- **Spacing:** cards are 170px wide with 12px gaps. On mobile the rail and the cards scroll sideways.
- **We take:** the numeral leading its card and Indian digit grouping for every ₹ we show (Role Dossier, company drawer).

### 8. YC Startup Directory: `ycombinator.com/companies`

![YC Directory, desktop](docs/design-references/yc-desktop.jpg)
![YC Directory, 375px](docs/design-references/yc-375.jpg)

- **Layout:** a filter rail of checkboxes with grey count chips, and company rows (64px logo, name, place, one-liner, tag chips). "Showing 40 of 1,000+" sits above the list.
- **Type:** Source Serif 60px for the title; Avenir for rows; tags in 11px caps with letter-spacing.
- **Colour:** a warm off-white with the YC orange only on the batch tag.
- **Spacing:** rows 108px tall with 16px padding. Checkbox rows at 26px are dense but readable.
- **We take:** the company map's List view (logo, name · area, one line, stage/sector chips) and "Showing N of M" as plain text over the list. On mobile, its "Filter" button above the search.

### 9. Contra: `contra.com`

![Contra, desktop](docs/design-references/contra-desktop.jpg)
![Contra, 375px](docs/design-references/contra-375.jpg)

- **Layout:** a centred ask box, rounded 16px with the action pill inside its bottom-right corner, and suggestion chips under it. Then a segmented "Projects | People" next to a filter chip rail.
- **Type:** GT Standard; 58px w500 for the title, 12px w500 caps at +0.6px for small headers like "Trending topics".
- **Colour:** white with grey chips, where the active chip is a filled grey. The cards are photography, not UI colour.
- **Spacing:** chips are 36px tall with 16px across and 8px gaps. The segmented control is 44px.
- **We take:** the copilot's ask box on `/agent` (action inside the box, chips under it as starters) and the segmented control beside the chip rail, which is our `Segmented` plus topic chips on `/events`.

### 10. Mercor: `mercor.com`

![Mercor, desktop](docs/design-references/mercor-desktop.jpg)
![Mercor, 375px](docs/design-references/mercor-375.jpg)

- **Layout:** over a dark full-bleed image, three stacked big numbers on the left and a "Latest roles" ledger on the right: title, "N recently hired" under it, and the rate aligned right, with hairlines between rows. The video player failed to load during capture, which is why "Player error" sits in the middle.
- **Type:** Inter, 64px w300 at −2.56px for headlines. Stats are about 52px with a small unit ("$142/hr").
- **Colour:** white at 100% and 80% on black. Nothing else.
- **Spacing:** stats separated by hairlines with 24px between them; ledger rows 68px.
- **We take:** the Overview's numbers (big numeral, small unit, hairline between) and the right-hand "latest" ledger for "Apply today".

## Measured

| Site | Title | Body / rows | Primary control |
|---|---|---|---|
| Luma | `-apple-system` 28/33.6 w600 | 20/24 w600 sections | translucent white 8%, r15, 30px |
| Luma city | `-apple-system` 52/62.4 w500 | 28/33.6 w400 | same |
| NeetCode | Geist 48/43.2 w700, −1.92px | 14.4/19.4 w600 | violet, r10, 28px |
| Jobs at Apple | SF Pro Display 32/36 w600 | SF Pro Text 14/20, −0.224px | black pill, r980, 24px |
| Wellfound | Graphik 88/86 w500, −3.52px | 20/30 | magenta pill, 52px |
| Paraform | bureauSerif 50/52.5 w400 | 14/21 | ink pill inside a white pill |
| YC | Source Serif 60/75 w500 | Avenir 18/32 | black pill, 40px |
| Contra | GT Standard 58/61 w500 | 19/28 | pill, r24, 48px |
| Mercor | Inter 64/75.5 w300, −2.56px | 17/25.5 | r6, 38px |

## What we don't take

- Promo banners, logo walls, floating proof chips and cookie walls: every reference has at least one, and none of them help someone do the job.
- Icon-led menus (NeetCode, Unstop). TalentRadar has no icon library; a control says what it does in a word.
- Display serifs and italic accent words (Paraform, YC, Wellfound). They are marketing voice, and the app uses one sans.
- Tinted grounds (Levels.fyi's blue-grey, YC's cream). Colour stays out of the ground, except the dot matrix of rule 13.
