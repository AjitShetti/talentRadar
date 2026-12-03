import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { checkDetail } from '../lib/live/checks'
import { runDay } from '../lib/live/engine'
import { clampKnobs } from '../lib/live/parts'
import { validateScenario } from '../lib/live/scenario'
import type { DesignGraph, DesignPart, Knobs, LiveScenario, PartKind, RunResult } from '../lib/live/types'
import { graph } from './live-test-kit'
import type { PartSpec } from './live-test-kit'

/**
 * The scenarios the problems ship (spec 7), run against the two designs each one is proven with.
 * Every problem file in `data/practice/system_design/` that carries a `live` block must:
 *
 *  - validate, with the problem's own number of `must_handle` lines;
 *  - have a fixture in `live-designs/<slug>.json`: a `reference` that holds every check within its
 *    budget (and on other seeds too, so it is not tuned to one), a `naive` design (Users, one
 *    service, one database, and the problem's outside services) that breaks at least the checks the
 *    scenario exists to teach, and `naive_breaks`, the ids of those checks.
 *
 * A fixture is a `DesignGraph` without its warnings, every part carrying the full set of settings
 * of its kind. Each scenario is also run against a few designs made from its reference by taking one
 * thing away (`LESSONS`), so that each check is shown to answer for the thing it is about and not for
 * another. Pure: no `page`, no server.
 */

const PROBLEMS = join(__dirname, '..', '..', 'data', 'practice', 'system_design')
const DESIGNS = join(__dirname, 'live-designs')

/** The problems that run live from the first release (spec 7). Add a slug here as its scenario is written. */
const LAUNCH = [
  'lunch-rush-order-status', 'transit-card-top-up', 'partner-api-limits',
  'fraud-score-at-checkout', 'clickstream-to-warehouse', 'college-fest-tickets', 'live-sales-tile',
  'webhooks-that-arrive', 'otp-abuse', 'mock-test-rankings', 'big-report-exports', 'monthly-salary-run',
]

type Fixture = {
  reference: Omit<DesignGraph, 'warnings'>
  naive: Omit<DesignGraph, 'warnings'>
  naive_breaks: string[]
}

type Problem = { slug: string; must_handle: string[]; live?: unknown }

function problems(): Problem[] {
  return readdirSync(PROBLEMS)
    .filter(name => name.endsWith('.json'))
    .sort()
    .map(name => JSON.parse(readFileSync(join(PROBLEMS, name), 'utf8')) as Problem)
}

function scenarioOf(problem: Problem): LiveScenario {
  const checked = validateScenario(problem.live, problem.must_handle.length)
  if ('error' in checked) throw new Error(`${problem.slug}: ${checked.error}`)
  return checked.scenario
}

function fixtureOf(slug: string): Fixture {
  return JSON.parse(readFileSync(join(DESIGNS, `${slug}.json`), 'utf8')) as Fixture
}

function designOf(fixture: Omit<DesignGraph, 'warnings'>): DesignGraph {
  return { parts: fixture.parts, calls: fixture.calls, warnings: [] }
}

/** What a run says about each check, in the words the result page shows. */
function words(scenario: LiveScenario, run: RunResult): string[] {
  return scenario.checks.map((check, i) => {
    const v = run.checks[i]
    return `${check.id} ${v.held ? 'held' : 'broke'}: ${checkDetail(check, v)}`
  })
}

function broken(run: RunResult): string[] {
  return run.checks.filter(v => !v.held).map(v => v.id)
}

const live = problems().filter(problem => problem.live !== undefined)

test.describe('launch scenarios', () => {
  test('the twelve launch problems carry a live block', () => {
    const slugs = live.map(problem => problem.slug)
    for (const slug of LAUNCH) expect(slugs, `${slug} has no live block`).toContain(slug)
  })

  test('every scenario that ships is covered by a fixture, and every fixture by a scenario', () => {
    const fixtures = readdirSync(DESIGNS).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort()
    expect(fixtures).toEqual(live.map(problem => problem.slug).sort())
  })
})

for (const problem of live) {
  test.describe(problem.slug, () => {
    test('the scenario validates, and each check points at a line it can prove', () => {
      const checked = validateScenario(problem.live, problem.must_handle.length)
      expect('error' in checked ? checked.error : null).toBeNull()
      const scenario = scenarioOf(problem)
      const proved = scenario.checks.filter(check => check.must_handle !== undefined).map(check => check.must_handle)
      // A check names a line only where it tests it, so a scenario may name none (the page then says every
      // line is not tested). Two checks may prove one line, but never a line that is not there.
      for (const line of proved) expect(problem.must_handle[line as number]).toBeTruthy()
      // The budget is the problem's, and there is exactly one.
      expect(scenario.checks.filter(check => check.kind === 'budget')).toHaveLength(1)
      // Every stored check says its own share (spec rulings R16 and R18), so none leans on a default.
      for (const check of scenario.checks) {
        if (check.kind === 'stored') expect(check.max_share, `${check.id} must set max_share`).toBeDefined()
      }
    })

    test('the fixture is two designs, each part with its full settings and each arrow between parts', () => {
      expect(existsSync(join(DESIGNS, `${problem.slug}.json`)), 'fixture missing').toBe(true)
      const scenario = scenarioOf(problem)
      const fixture = fixtureOf(problem.slug)
      expect(Object.keys(fixture).sort()).toEqual(['naive', 'naive_breaks', 'reference'])
      for (const name of ['reference', 'naive'] as const) {
        const design = fixture[name]
        const ids = design.parts.map(part => part.id)
        expect(new Set(ids).size, `${name}: part ids are unique`).toBe(ids.length)
        expect(design.parts.filter(part => part.kind === 'users'), `${name}: one Users`).toHaveLength(1)
        for (const part of design.parts) {
          // The settings are exactly the kind's, all present and inside their ranges.
          const read = clampKnobs(part.kind, part.knobs)
          expect(read.changed, `${name}: ${part.id} has a setting out of range or of the wrong type`).toBe(false)
          expect(part.knobs, `${name}: ${part.id} carries its kind's full set of settings`).toEqual(read.knobs)
          expect(part.label.trim().length, `${name}: ${part.id} has a label`).toBeGreaterThan(0)
          if (part.kind === 'outside') {
            expect(scenario.outside.map(o => o.id), `${name}: ${part.id}`).toContain(part.outside)
          } else {
            expect(part.outside, `${name}: ${part.id} is not an outside service`).toBeUndefined()
          }
        }
        for (const [from, to] of design.calls) {
          expect(ids, `${name}: arrow from ${from}`).toContain(from)
          expect(ids, `${name}: arrow to ${to}`).toContain(to)
        }
        // One of each outside service the problem names, so the design can reach all of them.
        const named = design.parts.filter(part => part.kind === 'outside').map(part => part.outside).sort()
        expect(named, `${name}: every outside service of the problem is placed once`).toEqual(scenario.outside.map(o => o.id).sort())
      }
    })

    test('the reference holds every check within the budget, and runs without warnings', () => {
      const scenario = scenarioOf(problem)
      const run = runDay(scenario, designOf(fixtureOf(problem.slug).reference))
      expect(words(scenario, run).filter(line => line.includes(' broke')), 'checks that broke').toEqual([])
      expect(run.checks.every(v => v.held)).toBe(true)
      expect(run.budget_inr, 'the scenario has a budget').not.toBeNull()
      expect(run.cost_inr).toBeLessThanOrEqual(run.budget_inr as number)
      expect(run.warnings).toEqual([])
    })

    test('the reference is not tuned to one seed', () => {
      const scenario = scenarioOf(problem)
      const design = designOf(fixtureOf(problem.slug).reference)
      for (const seed of [1, 99, 31337]) {
        const run = runDay({ ...scenario, seed }, design)
        expect(words(scenario, run).filter(line => line.includes(' broke')), `seed ${seed}`).toEqual([])
      }
    })

    test('the naive design is Users, one service and one database (and the outside services), and breaks what the scenario teaches', () => {
      const scenario = scenarioOf(problem)
      const fixture = fixtureOf(problem.slug)
      const naive = fixture.naive
      const kinds = (list: Omit<DesignGraph, 'warnings'>): PartKind[] => list.parts.map(part => part.kind).sort()
      const outside = scenario.outside.length
      expect(kinds(naive)).toEqual(['database', ...Array<PartKind>(outside).fill('outside'), 'service', 'users'].sort())
      const byId = new Map<string, DesignPart>(naive.parts.map(part => [part.id, part]))
      const shape = naive.calls.map(([from, to]) => `${byId.get(from)?.kind}>${byId.get(to)?.kind}`).sort()
      expect(shape).toEqual(['service>database', ...Array<string>(outside).fill('service>outside'), 'users>service'].sort())
      // Every setting at its default: the point is what the naive design is missing, not how it is tuned.
      for (const part of naive.parts) {
        expect(part.knobs, `${part.id} is at its defaults`).toEqual(clampKnobs(part.kind, undefined).knobs)
      }

      expect(fixture.naive_breaks.length, 'naive_breaks is not empty').toBeGreaterThan(0)
      expect(new Set(fixture.naive_breaks).size).toBe(fixture.naive_breaks.length)
      const ids = scenario.checks.map(check => check.id)
      for (const id of fixture.naive_breaks) expect(ids, `${id} is a check of the scenario`).toContain(id)
      const run = runDay(scenario, designOf(naive))
      const lines = words(scenario, run)
      for (const id of fixture.naive_breaks) {
        expect(broken(run), `the naive design should break ${id}:\n${lines.join('\n')}`).toContain(id)
      }
    })
  })
}

// ------------------------------------------------------------------------------------- the lessons

/** The design with some settings of one part changed. */
function setting(design: DesignGraph, id: string, knobs: Partial<Knobs>): DesignGraph {
  const found = design.parts.some(part => part.id === id)
  if (!found) throw new Error(`No part ${id}`)
  return { ...design, parts: design.parts.map(part => (part.id === id ? ({ ...part, knobs: { ...part.knobs, ...knobs } } as DesignPart) : part)) }
}

/** The design without some parts, and without the arrows that touched them. */
function without(design: DesignGraph, ...ids: string[]): DesignGraph {
  return {
    ...design,
    parts: design.parts.filter(part => !ids.includes(part.id)),
    calls: design.calls.filter(([from, to]) => !ids.includes(from) && !ids.includes(to)),
  }
}

/** The design with more arrows. */
function calling(design: DesignGraph, ...more: [string, string][]): DesignGraph {
  return { ...design, calls: [...design.calls, ...more] }
}

/** The design with more parts (each at its defaults but for what is said) and the arrows that join them. */
function adding(design: DesignGraph, parts: PartSpec[], ...more: [string, string][]): DesignGraph {
  return { ...design, parts: [...design.parts, ...graph(parts, []).parts], calls: [...design.calls, ...more] }
}

type Lesson = {
  what: string
  change: (reference: DesignGraph) => DesignGraph
  /** Checks the changed design must break; with `only`, the only ones that break. */
  breaks: string[]
  only?: true
  /**
   * The part that must be the first to give way. Where a check claims a line of the problem
   * that is about one part (the database not being reached), the lesson shows that part is what broke.
   */
  gives_way?: string
}

/**
 * What each check is for: the reference with one thing taken away, and the checks that give way
 * for it. A check that broke for every change would prove nothing, and one that never broke would
 * be a check nobody could fail.
 */
const LESSONS: Record<string, Lesson[]> = {
  'lunch-rush-order-status': [
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(d, 'orders-api', { instances: 8, autoscale_max: null }), 'status-worker', { instances: 8, autoscale_max: null }),
      breaks: ['cost'],
      only: true,
    },
    { what: 'no dedupe by request id', change: d => setting(d, 'orders-api', { dedupe: false }), breaks: ['once'], only: true },
    {
      what: 'the API calling the database and Pingly itself, with no queue',
      change: d => calling(without(setting(d, 'orders-api', { instances: 3, autoscale_max: 10 }), 'updates-queue', 'status-worker'), ['orders-api', 'orders-db'], ['orders-api', 'pingly']),
      breaks: ['taps-fast'],
      only: true,
    },
    {
      what: 'the API reading the database itself, with no cache',
      change: d => calling(without(d, 'status-cache'), ['orders-api', 'orders-db']),
      breaks: ['status-fast'],
    },
  ],
  'transit-card-top-up': [
    {
      what: 'no dedupe by request id',
      change: d => setting(setting(d, 'payments-api', { dedupe: false }), 'payment-worker', { dedupe: false }),
      breaks: ['once'],
      only: true,
    },
    {
      what: 'the API calling Kaveripay itself, with no queue',
      change: d => calling(without(setting(d, 'payments-api', { instances: 3, autoscale_max: 8 }), 'topup-queue', 'payment-worker'), ['payments-api', 'ledger-db'], ['payments-api', 'kaveripay']),
      breaks: ['kept', 'credited', 'pay-fast'],
      only: true,
    },
    {
      what: 'two workers behind the queue, and no autoscaling',
      change: d => setting(d, 'payment-worker', { instances: 2, autoscale_max: null }),
      breaks: ['credited'],
      only: true,
    },
  ],
  'partner-api-limits': [
    { what: 'the limiter left at its default of 20 a second', change: d => setting(d, 'limiter', { limit_per_caller: 20 }), breaks: ['sale-ok'], only: true },
    { what: 'a limit so high it limits nothing', change: d => setting(d, 'limiter', { limit_per_caller: 400 }), breaks: ['book-ok', 'track-ok'], only: true },
    { what: 'no limiter, only autoscaling', change: d => calling(without(d, 'limiter'), ['users', 'lb']), breaks: ['book-ok', 'track-ok'], only: true },
    {
      what: 'no limiter, a fleet big enough to serve the polling loop',
      change: d => setting(setting(setting(calling(without(d, 'limiter'), ['users', 'lb']), 'partner-api', { instances: 12, autoscale_max: 20 }), 'track-cache', { size_gb: 4 }), 'freight-db', { size: 'L' }),
      breaks: ['cost'],
      only: true,
    },
  ],
  'fraud-score-at-checkout': [
    { what: 'a feature cache of 7 GB, just short of the hot features', change: d => setting(d, 'feature-cache', { size_gb: 7 }), breaks: ['fast'], only: true },
    { what: 'a feature cache of 1 GB', change: d => setting(d, 'feature-cache', { size_gb: 1 }), breaks: ['fast', 'rules'], only: true },
    { what: 'one scoring server to start with', change: d => setting(d, 'scoring-api', { instances: 1 }), breaks: ['fast', 'rules'], only: true },
    {
      what: 'decisions written straight to the database, with no queue',
      change: d => calling(without(d, 'decision-queue', 'log-worker'), ['scoring-api', 'feature-db']),
      breaks: ['explain'],
      only: true,
    },
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(d, 'scoring-api', { instances: 8, autoscale_max: null }), 'log-worker', { instances: 8, autoscale_max: null }),
      breaks: ['cost'],
      only: true,
    },
  ],
  'clickstream-to-warehouse': [
    { what: 'no dedupe by event id', change: d => setting(d, 'collector', { dedupe: false }), breaks: ['once'], only: true },
    { what: 'a queue that holds only 100,000 batches', change: d => setting(d, 'events-queue', { max_backlog: 100000 }), breaks: ['kept'], only: true },
    { what: 'five loaders and no autoscaling', change: d => setting(d, 'loader', { instances: 5, autoscale_max: null }), breaks: ['ready'], only: true },
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(d, 'collector', { instances: 6, autoscale_max: null }), 'loader', { instances: 12, autoscale_max: null }),
      breaks: ['cost'],
      only: true,
    },
  ],
  'college-fest-tickets': [
    { what: 'no CDN in front of the site', change: d => calling(without(d, 'cdn'), ['users', 'limiter']), breaks: ['site-up'] },
    { what: 'no rate limiter', change: d => calling(without(d, 'limiter'), ['cdn', 'lb']), breaks: ['bots-held'] },
    { what: 'a limit of 20 a second for each caller', change: d => setting(d, 'limiter', { limit_per_caller: 20 }), breaks: ['bots-held'] },
    {
      what: 'orders written straight to the database, with no queue',
      change: d => calling(without(d, 'orders-queue', 'order-worker'), ['tickets-api', 'tickets-db']),
      breaks: ['answer-fast', 'kept'],
    },
    { what: 'two API servers to start with', change: d => setting(d, 'tickets-api', { instances: 2 }), breaks: ['answer-fast'] },
    { what: 'four order workers, six at most', change: d => setting(d, 'order-worker', { instances: 4, autoscale_max: 6 }), breaks: ['settled'], only: true },
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(setting(d, 'tickets-api', { instances: 10, autoscale_max: null }), 'order-worker', { instances: 12, autoscale_max: null }), 'tickets-db', { size: 'L' }),
      breaks: ['cost'],
      only: true,
    },
  ],
  'live-sales-tile': [
    { what: 'no cache between the API and the database', change: d => without(d, 'tile-cache'), breaks: ['tiles-fast', 'restart-ok'] },
    { what: 'four API servers to start with', change: d => setting(d, 'dash-api', { instances: 4 }), breaks: ['tiles-fast'], only: true },
    { what: 'no load balancer', change: d => calling(without(d, 'lb'), ['users', 'dash-api']), breaks: ['kill-ok'], only: true },
    {
      what: 'sales behind a queue with one worker',
      change: d => adding(setting(d, 'dash-api', {}), [['sale-queue', 'queue'], ['sale-worker', 'worker', { instances: 1, autoscale_max: null }]], ['dash-api', 'sale-queue'], ['sale-queue', 'sale-worker'], ['sale-worker', 'shop-db']),
      breaks: ['appears'],
      only: true,
    },
    { what: 'an API fleet sized for the peak and paid for all day', change: d => setting(d, 'dash-api', { instances: 14, autoscale_max: null }), breaks: ['cost'], only: true },
  ],
  'webhooks-that-arrive': [
    { what: 'a queue that holds only 100,000 webhooks', change: d => setting(d, 'hook-queue', { max_backlog: 100000 }), breaks: ['kept'], only: true },
    { what: 'four deliverers and no autoscaling', change: d => setting(d, 'deliverer', { instances: 4, autoscale_max: null }), breaks: ['on-time'], only: true },
    {
      what: "no queue: a big intake fleet calls the merchants' servers itself",
      change: d => calling(without(setting(d, 'intake', { instances: 12, autoscale_max: null }), 'hook-queue', 'deliverer'), ['intake', 'delivery-log'], ['intake', 'merchants']),
      breaks: ['kept', 'pay-fast'],
      only: true,
    },
    { what: 'deliverers paid for all day', change: d => setting(d, 'deliverer', { instances: 16, autoscale_max: null }), breaks: ['cost'], only: true },
  ],
  'otp-abuse': [
    { what: 'the limiter left at its default of 20 a second', change: d => setting(d, 'limiter', { limit_per_caller: 20 }), breaks: ['codes-fast', 'office-ok'], only: true },
    { what: 'a limit of 3 a second', change: d => setting(d, 'limiter', { limit_per_caller: 3 }), breaks: ['office-ok'], only: true },
    { what: 'no rate limiter', change: d => calling(without(d, 'limiter'), ['users', 'lb']), breaks: ['codes-fast', 'office-ok'], only: true },
    { what: 'an API fleet paid for all day', change: d => setting(d, 'login-api', { instances: 20, autoscale_max: null }), breaks: ['cost'], only: true },
  ],
  'mock-test-rankings': [
    { what: 'no CDN in front of the boards', change: d => calling(without(d, 'cdn'), ['users', 'lb']), breaks: ['board-ok'] },
    // `rank-fast` claims "refreshes do not reach the database each time": without the cache they do, and the database is what gives way first.
    { what: 'no cache for ranks', change: d => without(d, 'rank-cache'), breaks: ['rank-fast'], gives_way: 'exam-db' },
    { what: 'a database of size M', change: d => setting(d, 'exam-db', { size: 'M' }), breaks: ['rank-ready'] },
    { what: 'three API servers to start with', change: d => setting(d, 'rank-api', { instances: 3 }), breaks: ['rank-fast'] },
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(d, 'rank-api', { instances: 12, autoscale_max: null }), 'exam-db', { size: 'L', standby: true }),
      breaks: ['cost'],
      only: true,
    },
  ],
  'big-report-exports': [
    { what: 'no rate limiter', change: d => calling(without(d, 'limiter'), ['users', 'lb']), breaks: ['fair'], only: true },
    { what: 'one exporter', change: d => setting(d, 'exporter', { instances: 1 }), breaks: ['ready', 'fair'], only: true },
    { what: 'six exporters', change: d => setting(d, 'exporter', { instances: 6 }), breaks: ['product-fast'] },
    {
      what: 'exports run in the request, with no queue',
      change: d => calling(without(d, 'export-queue', 'exporter'), ['app', 'main-db']),
      breaks: ['leave', 'product-fast'],
    },
    { what: 'an app fleet sized for the peak and paid for all day', change: d => setting(d, 'app', { instances: 8, autoscale_max: null }), breaks: ['cost'], only: true },
  ],
  'monthly-salary-run': [
    {
      what: 'no dedupe by request id',
      change: d => setting(setting(d, 'payroll-api', { dedupe: false }), 'transferer', { dedupe: false }),
      breaks: ['once'],
      only: true,
    },
    { what: 'a queue that holds only 1,000 transfers', change: d => setting(d, 'transfer-queue', { max_backlog: 1000 }), breaks: ['kept'], only: true },
    {
      what: 'no queue: the API sends the transfers itself',
      change: d => calling(without(d, 'transfer-queue', 'transferer'), ['payroll-api', 'ledger'], ['payroll-api', 'bank']),
      breaks: ['kept', 'paid'],
      only: true,
    },
    {
      what: 'a fleet sized for the peak and paid for all day',
      change: d => setting(setting(d, 'payroll-api', { instances: 8, autoscale_max: null }), 'transferer', { instances: 10, autoscale_max: null }),
      breaks: ['cost'],
      only: true,
    },
  ],
}

test.describe('what each check is for', () => {
  test('every scenario that ships has lessons, and every lesson names checks of its scenario', () => {
    expect(Object.keys(LESSONS).sort()).toEqual(live.map(problem => problem.slug).sort())
    for (const problem of live) {
      const ids = scenarioOf(problem).checks.map(check => check.id)
      for (const lesson of LESSONS[problem.slug]) {
        expect(lesson.breaks.length, `${lesson.what} breaks something`).toBeGreaterThan(0)
        for (const id of lesson.breaks) expect(ids, `${lesson.what}: ${id}`).toContain(id)
      }
    }
  })

  for (const problem of live) {
    for (const lesson of LESSONS[problem.slug] ?? []) {
      test(`${problem.slug}: ${lesson.what} breaks ${lesson.breaks.join(', ')}`, () => {
        const scenario = scenarioOf(problem)
        const design = lesson.change(designOf(fixtureOf(problem.slug).reference))
        const run = runDay(scenario, design)
        const got = broken(run)
        const context = words(scenario, run).join('\n')
        for (const id of lesson.breaks) expect(got, `${id} should break:\n${context}`).toContain(id)
        if (lesson.only === true) expect(got.slice().sort(), `only ${lesson.breaks.join(', ')} should break:\n${context}`).toEqual(lesson.breaks.slice().sort())
        if (lesson.gives_way !== undefined) expect(run.first_to_give_way?.part, `${lesson.gives_way} should be the first to give way:\n${context}`).toBe(lesson.gives_way)
        // A changed design must still be one the engine can read.
        expect(run.warnings).toEqual([])
      })
    }
  }
})
