# Live day: system design answers you can run

Status: draft for approval, 2026-12-01. Mockup: https://claude.ai/artifact/FkEyufvkYbsDrKWH7cjPFY
(version 2).

This adds to the system design days in `docs/superpowers/specs/2026-11-01-practice-redesign-design.md`.
Anything not mentioned here stays as that document and `CLAUDE.md` describe it.

## 1. Context: the practice platform roadmap

On 2026-12-01 the user asked to think of TalentRadar as only a practice platform, built from first
principles to make new engineers ready for real production work. The thesis we agreed on:

- **Every problem comes with a production.** Practice today never pushes back. Production does:
  load, failures, time, cost. The platform must produce those consequences.
- **Reality is the judge wherever it can be.** The system held or it did not; the root cause matched
  or it did not; the maintainer merged or did not. The model coaches, and scores only what nothing
  else can (a write-up, a postmortem).
- **Their compute, our judgment.** Production runs in the person's browser or their own free GitHub,
  never on servers we pay for.

The user approved this build order. Each phase gets its own design document.

1. **The simulator and runnable designs** (this document).
2. On-call drills on the same simulator, as the daily problem.
3. A fictional company with a real codebase: brownfield tickets and reviewing an AI's pull request;
   the weekly contest moves into it.
4. Real GitHub issues (the verdict is a maintainer's merge) and the logbook.
5. Company problems with a sealed answer, six-week seasons, team game days.

The user also chose **simulation at the centre**, with real problems from companies and GitHub as the
top tier people work up to.

## 2. Intent

Today a system design answer is a drawing and a paragraph, and the only verdict is a model's opinion.
Nothing tells the person that their single database falls over at 12:31, that their retries tripled
the load, or that their design costs four times the budget.

Phase 1 makes the drawing runnable. Boxes on the existing Excalidraw board become **parts** with a
few numbers each. **Go live** plays a simulated day of the problem's traffic and failures through the
design in the browser and reports, in plain words, which of the problem's requirements held, the
first thing to give way and the monthly bill. The person changes a number, runs again, and sees the
difference: that loop is the practice.

## 3. Goals, non-goals, anti-goals

**Goals**

- On a problem with a live scenario, a person can turn their drawing into a runnable design, run it,
  and read what held and what broke, within the 30-45 minutes the problem already asks for.
- A run takes under a second and needs nothing from our servers.
- Every verdict is explainable: each check names the moment it was worst and the number it reached.
- The first thing to give way is named, with when and why.
- The model's feedback reads the latest run and agrees with it.
- 12 problems have a live scenario at launch, each proven passable within budget and failed by a
  naive design.

**Non-goals (later phases or never)**

- Ranking runs, or comparing people. Design days stay private and unranked.
- Checking a run on the server. Phase 1 stores what the browser reports; anything ranked later
  re-runs it (section 12).
- Modelling consistency rules (overselling, double booking), offline sync, search relevance or data
  modelling. Those requirements stay with the model's feedback.
- On-call drills, incidents and an action console (phase 2).
- A random day per run, or choosing the seed. Everyone gets the same day of a problem.
- A separate diagram editor. Parts live on the existing board.
- Sharing runs or replaying someone else's.

**Anti-goals** (a failure even if it technically works)

- A design that "passes" by adding a hundred servers. Every scenario has a budget, and cost is a check.
- A scenario that cannot be passed within its budget, or that a naive design passes.
- Simulated numbers presented as real benchmarks. The page says they come from a model.
- A run that calls our API to compute, or calls the model.
- A drawing without parts behaving any differently from today.
- A drawing lost or blocked because of a run.

## 4. Approaches considered

**Where the engine runs**

| | Browser (TypeScript) | Server (Python) | One engine in Rust → WASM, both sides |
|---|---|---|---|
| Re-run after a change | instant | waits on the API; Render free tier has 0.1 CPU and sleeps | instant |
| Hosting cost | none | CPU on a shared free instance | none |
| A run can be trusted for ranking | not without a re-run | yes | yes |
| New toolchain | none | none | Rust, wasm-bindgen, wasmtime in Python |

**Chosen: browser.** The point is the change-and-run-again loop, and Phase 1 ranks nothing. The engine
is written as a pure, seeded, versioned function so that phase 2 or 3 can re-run it elsewhere when a
run starts to count (section 12).

**How a part is drawn**

- **Chosen: parts are Excalidraw shapes carrying `customData`.** The drawing stays the one answer, and
  the existing reading of labels and arrows keeps working.
- A separate node editor (React Flow) is cleaner to program, but leaves two pictures of one design to
  keep in step, and adds a dependency.
- Guessing kinds from labels ("Redis" means cache) is fragile and silently wrong. A guess may come
  later as a suggestion the person confirms, never as the model.

**How time is simulated**

- **Chosen: a fluid model in 1-second steps.** Each part has a capacity, a backlog and a latency that
  grows with load. That is enough to show saturation, backlogs, retry storms, cold caches, replica
  lag and failover, and a 24-hour day runs in milliseconds.
- Simulating each request one by one is more exact, but a lunch rush at thousands of requests a second
  for hours is tens of millions of events: too slow to feel instant in a browser.

## 5. The experience

1. The design day's card says the problem **runs live** (`GET /practice/today` carries `live: true`
   on the design pick). On the solve page the header's note adds "runs live", and the problem column
   gains **The day it runs**, built from the scenario: the window, the peak rate of each flow (spikes
   included), what goes wrong by name but not by time, and the budget. Knowing that Pingly will slow
   down is fair; knowing it happens at 12:40 would let a design be fitted to the clock. My call.
2. Above the board, a **Parts** bar lists the parts (section 6.1). Pressing one drops a labelled box
   on the board. Selecting any rectangle, ellipse or diamond the person drew offers **Make it a
   part**, to turn an existing drawing into a runnable one.
3. On a blank board, the problem's **Users** and any **outside service** it names (a payment gateway,
   an SMS provider, merchants' servers) are placed for the person, at the left and right edges.
   On a board with content, they are the first two buttons of the Parts bar instead, so nothing moves
   under someone's drawing.
4. Arrows the person draws from part to part mean **calls**: from the caller to the one called.
5. Selecting one part shows its **knobs** below the Parts bar: how many, how big, timeouts, retries
   and so on (section 6.1), with what it costs a month. Plain shapes and notes stay plain.
6. **Go live** sits where Get feedback is today and becomes the primary button; Get feedback moves
   beside it as a secondary one. It saves the drawing, runs the day, and opens the result under the
   board (section 10). Before running, a box above the buttons says what it cannot read: "Nothing
   calls Orders DB", "No part stores a status update", "Add the users". It runs anyway.
7. After the first run the button reads **Run again**. Each run replaces the last.
8. **Get feedback** works as today and now reads the latest run (section 9.3).

A problem with no live scenario looks exactly as it does today, without the Parts bar or Go live.

## 6. The model

### 6.1 Parts

Each part has a kind and a few knobs. Capacities are per instance. My call on every number; they are
constants of the engine version, written so that scenarios are realistic rather than exact.

| Part | Knobs (default) | Capacity, base latency | ₹ a month |
|---|---|---|---|
| Users | none: the problem sets traffic, app timeout and app retries | | 0 |
| Outside service | none: the problem sets its capacity, latency and outages | | 0 |
| Load balancer | none | 50,000/s, 1 ms | 1,500 |
| Rate limiter | limit per caller each second (20) | 50,000/s, 1 ms | 1,000 |
| CDN | none | unlimited, 20 ms on a hit | 3,000 |
| Service | instances (2), autoscale up to (off), timeout to what it calls (2,000 ms), retries (0), shed load when busy (off), dedupe by request id (off) | 250/s, 15 ms | 2,500 each |
| Cache | size in GB (2) | 30,000/s, 1 ms | 1,500 per GB |
| Database | size S, M or L (M), standby for failover (off) | reads 800 / 2,000 / 5,000 per s, writes 250 / 600 / 1,500 per s, 4 ms | 6,000 / 12,000 / 24,000, doubled with standby |
| Read replica | count (1) | reads as its database's size, 4 ms | its database's size price each |
| Queue | durable (on), max backlog (100,000) | 20,000/s in, 2 ms | 2,000, 3,000 if durable |
| Worker | instances (2), autoscale up to (off), retries (3), dedupe by request id (off) | 50/s, 20 ms | 2,000 each |

A design may hold several parts of a kind. One Users part and one of each named outside service are
allowed; more are refused with a message.

### 6.2 How a request moves

A request of a **flow** (section 7) starts at Users and follows arrows from caller to called.

- Reads are taken by: CDN (cacheable reads only), load balancer, rate limiter, service, cache,
  database, read replica, and an outside service the problem marks as taking reads.
- Writes are taken by: load balancer, rate limiter, service, queue, database, and an outside service
  the problem marks as taking writes.
- When a part calls several that take the request:
  - **A cache among them** gets reads first; a miss goes on to the other read-takers (cache-aside).
    If the cache itself calls the database, a miss goes that way (read-through). Either way, once.
  - **Replicas and their database:** reads go to the replicas, split evenly; writes go to the database.
  - **Several of the same kind:** split evenly (two services behind a load balancer).
  - **Different kinds that each take it** (a service writing to a database and to a queue): it calls
    each, one after another. Latency adds up; the request fails if any call fails.
- **A queue ends the request's synchronous path** with an immediate acknowledgement. The workers the
  queue calls drain it at their capacity, and the work goes on from each worker along its arrows. The
  flow's **delay** is the time from the request to the end of that work.
- A request ends at a database, a replica, a cache hit, a CDN hit, an outside service, a queue, or a
  service that calls nothing that takes it (an answer computed in memory).
- A write that never reaches a database, a queue or an outside service that takes writes is **not
  stored**. A flow can require that its writes are stored (section 7).

### 6.3 Each step

The engine advances in 1-second steps over the scenario's window. For each part, per step:

- **Capacity** is capacity per instance × healthy instances. A flow may weigh more than one request
  at a kind of part (an export costs 200 units at a database).
- **In flight.** A service instance holds at most 64 requests at once and a worker instance 8 jobs,
  each for as long as the request spends there, the calls it waits on included. So a part's real
  throughput is the lower of its capacity and its in-flight limit divided by the time each request
  takes. That is how a slow outside service ties up the workers that wait on it, which is the lesson
  a pool of threads teaches in production. My call on the numbers.
- **Backlog** grows by arrivals minus what the part serves. Utilisation is arrivals over capacity.
- **Latency** at a part is its base latency, scaled up as utilisation rises, plus the time to clear the
  backlog ahead of the request. The exact curve is the builder's, within these rules: it rises
  steeply above 80% utilisation, it is the same for the same inputs, and a saturated part's wait
  grows with its backlog. A request's latency is the sum along its path. p99 comes from a fixed tail
  factor over that sum, and the result page says the numbers are a model.
- **Shed load when busy** rejects at once what would wait more than half a second, instead of queueing
  it. Fast failure, no wait.
- **Timeouts and retries.** A caller whose call takes longer than its timeout counts a failure, and
  retries after a back-off if it has retries left. The called part still does the work it queued, so
  retries add load: a retry storm emerges by itself. Users time out and retry as the problem says.
- **Duplicates.** For a flow whose effect must happen once (money), a retry of a request whose first
  attempt still completed is a **duplicate effect**, unless a part on its path before the effect has
  dedupe by request id on. The effect happens where the write ends: a database, or an outside service
  that takes writes. A flow may also say that a share of its requests arrive twice by themselves
  (`repeat_share`: a rider's tap resent on a weak network); those count the same way.
- **Callers.** A flow says how many callers send it (`callers`, default many). A rate limiter passes
  at most its limit × that many requests a second of a flow and drops the rest, so it stops a few
  abusive scripts without touching thousands of ordinary users.
- **Autoscaling.** Above 70% utilisation averaged over 60 seconds, a part adds one instance, ready 90
  seconds later, up to its limit. Below 30% for 10 minutes it removes one. Cost uses the average.
- **Replica lag** starts at 0.2 seconds and grows as the database's write load rises past 60%. A read
  of a flow that needs fresh data is **stale** when served by a replica whose lag exceeds the flow's
  freshness window.
- **Cache hits** follow the scenario's hit rate for the cache's size. After a flush the hit rate
  climbs back over the scenario's warm-up time, and misses land on whatever is behind the cache.
- **Lost writes.** A queue that is not durable loses its backlog when it fails. A queue over its max
  backlog drops what arrives. Writes acknowledged and then dropped are **lost**, which is worse than
  rejected: the person was told it worked.

### 6.4 Failures

The scenario schedules events. Each targets a kind of part. When a design holds several, it hits the
one carrying the most traffic at that moment; when it holds none, the event has nothing to hit.

| Event | What happens |
|---|---|
| `spike` | a flow's traffic is multiplied for a while |
| `kill` | one instance of a kind dies and comes back after its restart time (120 s). Behind a load balancer it stops getting requests after 10 s of failed health checks; called directly, its share keeps failing until it returns |
| `db_down` | the database is unavailable. With a standby, it fails over after 30 s; without one, for the whole event. Replicas keep serving reads |
| `slow` | a kind becomes slower by a factor (a bad query after a deploy) |
| `cache_flush` | caches empty and warm up again |
| `queue_down` | queues are unavailable; a non-durable one loses its backlog |
| `outside_down` | a named outside service fails every call for a while |
| `abuse` | a flow marked as abuse starts; a rate limiter in its path drops what is over the limit |

### 6.5 Checks and the verdict

A scenario's checks are what "held" means. Each has a plain label, a threshold and, where it proves
one, the index of the `must_handle` line it proves.

| Check | Passes when |
|---|---|
| `latency` | a flow's p99 stays at or under a limit in at least a share of the window's minutes (99% unless set) |
| `errors` | the share of a flow's requests that fail, as its users see them, stays at or under a limit |
| `stored` | no write of a flow is lost, and the share rejected stays at or under a limit |
| `duplicates` | no effect of a flow happens twice |
| `fresh` | the share of a flow's reads that are stale stays at or under a limit |
| `delay` | a flow's work finishes within a time for a share of the window |
| `budget` | the design's monthly cost stays at or under the problem's budget |

A check may be scoped to an event ("while the database is down"). Each verdict carries held or broke,
the worst moment and the number reached then.

**The first to give way** is the first part whose backlog grew for 10 seconds running, or that had no
healthy instance, or an outside service that was down. A queue's backlog growing is its job, so a
queue gives way only when it is down or over its max backlog; the workers draining it are what
saturate. It is named with the time and a reason:
`saturated`, `down`, `outside_down` or `retry_storm` (retries over half of what arrived).

The run reports how many checks held of how many, for example "Held 5 of 7". There is no score out of
100 for a run.

## 7. Scenarios

A problem may carry a `live` block in its JSON in `data/practice/system_design/`. It describes the
world and never a solution.

```json
"live": {
  "version": 1,
  "seed": 4207,
  "window": ["11:00", "15:00"],
  "users": { "timeout_ms": 5000, "retries": 2, "retry_after_ms": 1000 },
  "outside": [
    { "id": "brookpay", "label": "Brookpay", "takes": ["writes"], "capacity": 400,
      "latency_ms": 180 }
  ],
  "flows": [
    { "id": "status", "label": "Check order status", "op": "read", "cacheable": true,
      "rate": [["11:00", 300], ["12:15", 4000], ["13:30", 600]], "noise": 0.1,
      "hit_by_gb": [[1, 0.55], [4, 0.85], [16, 0.95]], "fresh_within_s": 10 },
    { "id": "place", "label": "Place an order", "op": "write", "must_store": true,
      "effect": "money", "repeat_share": 0.02,
      "rate": [["11:00", 20], ["12:15", 350], ["13:30", 40]], "work": { "database": 3 } }
  ],
  "events": [
    { "id": "rush", "at": "12:15", "kind": "spike", "flow": "status", "factor": 2,
      "for_s": 900, "label": "Lunch rush peaks" },
    { "id": "db", "at": "13:05", "kind": "db_down", "for_s": 240,
      "label": "The database's primary fails" }
  ],
  "checks": [
    { "id": "fast", "kind": "latency", "flow": "status", "p99_ms": 800,
      "label": "Customers see their order's status within 0.8 s", "must_handle": 0 },
    { "id": "kept", "kind": "stored", "flow": "place", "during": "db",
      "label": "No order is lost while the database fails over", "must_handle": 2 },
    { "id": "cost", "kind": "budget", "inr": 60000,
      "label": "Runs for ₹60,000 a month or less" }
  ]
}
```

- **Validated twice.** `services/practice/design_catalogue.py` validates the block when it loads the
  problems (ids unique, references resolve, times inside the window, numbers in range, `must_handle`
  inside the list), so a bad file fails the existing catalogue test. The engine re-checks what it is
  given and refuses an invalid scenario with a message rather than running it.
- **Served with the problem.** `GET /practice/design/{slug}` returns it as `problem.live`, or `null`.
- **Proven solvable and meaningful.** Each scenario has a test fixture, never served, in
  `frontend/e2e/live-designs/<slug>.json` with two designs: a **reference** that holds every check
  within budget, and a **naive** one (Users → one service → one database) that breaks at least the
  checks the scenario exists to teach. A test runs both. If the engine version changes, both must
  still behave.
- **`must_handle` lines without a check** are shown on the result as "Not tested by the run: say how
  you handle it in your reasoning." The model still reads them.

**Launch set** (my call, the problems whose requirements are mostly load, failure, retries, freshness
and cost): `lunch-rush-order-status`, `transit-card-top-up`, `partner-api-limits`,
`fraud-score-at-checkout`, `clickstream-to-warehouse`, `college-fest-tickets`, `live-sales-tile`,
`webhooks-that-arrive`, `otp-abuse`, `mock-test-rankings`, `big-report-exports`,
`monthly-salary-run`. More follow as their models allow.

**Picking.** `pick_design` still draws a topic by neglect. Within that topic, a problem with a live
scenario that is not done is preferred over one without, so live days come up more often without
changing the topic rule. My call.

## 8. The engine

- `frontend/lib/live/`: pure TypeScript with no DOM, no React and no network. `engine.ts` runs a day,
  `design.ts` reads a design from Excalidraw elements, `scenario.ts` validates a scenario, `rng.ts`
  is a small seeded generator (mulberry32 or similar).
- `runDay(scenario, design) → RunResult` is deterministic: the same engine version, scenario version
  and design give the same result, bit for bit, on any machine. No `Math.random`, no `Date.now`, no
  iteration over unordered keys without sorting.
- `ENGINE_VERSION` is a string constant, stored with every run.
- `readDesign(elements)` returns the parts (element id, kind, label, knobs), the calls (from bound
  arrows whose two ends are parts) and the warnings of step 6 of section 5. Knob values outside their
  range are clamped and noted.
- **Speed.** A 24-hour window with 20 parts runs in under 300 ms on a mid-range laptop. If the page
  would freeze for more than 100 ms, the builder runs it in a Web Worker.
- **Output.** Series sampled every 10 seconds (at most 8,640 points): per flow, requests a second, p99
  and failure share; per part, utilisation and backlog. Plus the verdicts, the first to give way,
  the cost and the warnings.

## 9. Board, storage and feedback

### 9.1 Board

- A part is an Excalidraw rectangle with a bound text label and
  `customData: { "tr": { "v": 1, "kind": "service", "knobs": { … } } }`. Users and outside services
  carry `"kind": "users"` or `"kind": "outside", "outside": "brookpay"`, have no knobs (the problem
  sets them), and are drawn with a dotted second stroke so they read as placed by the problem.
- `DesignBoard` takes an Excalidraw API handle (the `excalidrawAPI` prop) so the page can insert a
  part, read the selection and update a part's `customData`. Changing a knob counts as a change, so
  autosave and the version sum work as today.
- Read-only answers show knobs read-only. They can be run, and the run is shown but not stored.
- The Parts bar and knobs follow the app's conventions: words, no icons; `.segmented` for S/M/L;
  number fields with steppers; toggles as the settings page writes them.

### 9.2 Storing a run

- Migration `027_practice_live_run`: `practice_design_answers.live_run JSONB NULL`. No other change.
  Retention clears it with the drawing after 180 days.
- `POST /practice/design/{slug}/run`, after the page has saved the drawing. It addresses only the open
  answer (409 otherwise, as `PUT` does). The body is the summary: engine version, scenario version,
  each check's id, held, worst time and worst value, the cost, and the first to give way as an element
  id, a reason and a time. The router validates and delegates to `services/practice/design.py`.
- The server checks the scenario version is current, the check ids are the scenario's, every number
  is finite and in range, and the element id is a part in the stored drawing. It stores the summary
  with a hash of the stored drawing's parts, knobs and calls, and the label it reads from the drawing
  (never a label from the request).
- A stored run marks the day done, as feedback does.
- `GET /practice/design/{slug}` returns `answer.live_run`, with `current: false` when the drawing has
  changed since.
- Runs never call the model. The general rate limit applies.

### 9.3 Feedback reads the run

- `describe_scene` writes a part with its kind and knobs: `Orders DB [database, size M, standby on]`.
  Knob values come from validated `customData`; unknown kinds and keys are ignored.
- When `live_run` is current, its lines are added inside the drawing's fence ("Live day: Customers see
  their order's status within 0.8 s: broke at 12:31, p99 2.4 s. First to give way: Orders DB at
  12:31, saturated. Cost ₹48,500 of ₹60,000."), so nothing the person named ever sits outside a fence.
- The system prompt adds: when a live run is given, `scale` and `failure_handling` must agree with
  it, and a requirement the run did not test is judged from the drawing and reasoning as before.
- `DESIGN_PROMPT_VERSION` is bumped. The input hash covers the run lines, so feedback on a changed
  run is not reused.

## 10. The result on the page

Mockup: https://claude.ai/artifact/FkEyufvkYbsDrKWH7cjPFY (version 2). It shows the solve page with a
part selected, a run's result, the feedback that reads it, and the box shown before a run when the
drawing has gaps. The sample numbers in it are illustrative.

Under the board, a `.pr-section` headed **Live day**, newest run only, with "Run 3 · 16:42" beside
the heading:

- **Summary**, laid out as the feedback's `.results-head`: "4 of 5 · checks held" large on the left;
  on the right the first to give way with its time and a one-line reason, the cost against the
  budget, and a quiet note that the numbers come from a model and everyone runs the same day.
- **Checks**, one row each: the label, held or broke (a dot and the word, in the app's green and red),
  and the worst moment ("12:26 to 13:12. Worst 5 min 19 s behind, at 12:54"). Below them, each
  `must_handle` line with no check: "Not tested by the run: … Say how you handle it in your
  reasoning."
- **The day**: small charts on one time axis, one series each, chosen from the scenario's checks:
  the busiest flow's requests a second (with what its consumers can take as a dotted line), each
  checked measure against its limit (dashed), with the part over the limit drawn in red and the worst
  moment marked, and the instance count of any part that autoscaled. Event markers on every chart,
  named once on the top chart without their times (the axis gives them). Hover shows the value at a
  minute. The checks are the text equivalent; the charts are hidden from screen readers.
- **Parts**: a table of each part, what it is, its busiest moment and when, the first to give way
  first and in red.
- On a run, the charts draw left to right over about three seconds with the clock counting; reduced
  motion shows them at once.
- Both themes, from the existing tokens. No icons.

## 11. Testing

- Engine rules (`frontend/e2e/live-engine.rules.spec.ts`): determinism (two runs equal), each event
  kind on a tiny design, retries amplifying load, dedupe removing duplicates, shedding reducing
  timeouts, replica staleness, autoscale lag, cost arithmetic, lost vs rejected writes.
- Scenario fixtures (`live-scenarios.rules.spec.ts`): every shipped scenario's reference holds every
  check within budget; its naive design breaks the checks it lists; every scenario in the data folder
  has a fixture.
- `readDesign`: parts, calls, unbound arrows, plain shapes ignored, clamped knobs, warnings.
- Python: the catalogue validates `live` blocks (bad references fail); the run endpoint (open answer
  only, another user's 404, wrong scenario version 422, unknown element 422, marks the day done, hash
  `current` flag); `describe_scene` with parts; the prompt with and without a current run.
- Playwright (`whiteboard.spec.ts`): insert a part, set a knob, Go live, see the result; a problem
  without `live` shows no Parts bar.
- Migration drift test covers the new column.

## 12. What later phases build on

- **A run that counts** (contests, game days, the logbook) is re-run by something we control with the
  stored design and the same engine version before it is believed. The likely path is a Next.js route
  on Vercel running the same TypeScript, or one engine compiled to WASM; that is decided in the design
  that first ranks runs.
- **On-call drills** (phase 2) reuse the engine with a fixed design we wrote, a broken part, and an
  action console in place of the board.
- The engine's version and the scenario's version are stored with every run so old runs stay readable.

## 13. My calls (for the reader to check)

- Browser engine, parts as Excalidraw `customData`, fluid 1-second model (section 4).
- Every part's numbers and prices (6.1), the in-flight limits (6.3), the event list (6.4) and the
  check list (6.5).
- The problem says what goes wrong by name but not by time (5).
- Go live becomes the primary button and Get feedback the secondary one (5).
- The 12 launch problems and the picking preference for live problems (7).
- A run marks the day done; runs on read-only answers are shown and not stored.
- Users and outside services placed automatically only on a blank board.
- No score out of 100 for a run: "Held n of m", the first to give way, and the cost.

## 14. Left to the builder

- The latency curve within the rules of 6.3, the tail factor and the back-off schedule.
- Whether the engine needs a Web Worker to stay under 100 ms on the main thread.
- Chart drawing (hand-written SVG, no chart library), within the app's tokens.
- How parts look on the board (stroke, fill, a kind tag in the label) as long as the label stays the
  person's own text.
- The wording of warnings, within the app's voice.
