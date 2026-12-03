import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test } from '@playwright/test'
import { runDay } from '../lib/live/engine'
import { validateScenario } from '../lib/live/scenario'
import { toRunSummary } from '../lib/live/summary'
import type { DesignGraph, LiveScenario, RunResult } from '../lib/live/types'

/**
 * The run summary the page posts (`lib/live/summary.ts`), pinned across the two languages.
 *
 * The engine runs in the browser and the server checks what it is told (`parse_run` in
 * `domain/practice_live.py`), so `toRunSummary` is a contract between them: whole seconds, whole
 * rupees, `of` never below the worst value, explicit nulls, the scenario's check ids. A summary the
 * server's pydantic fields would not take answers a list-shaped 422 instead of a sentence.
 *
 * This spec runs each launch scenario against its two designs (`live-designs/<slug>.json`, the
 * reference and the naive one), builds the summary and requires it to equal the checked-in
 * `live-run-summaries.json`. `tests/test_practice_live_summaries.py` gives every summary in that
 * file to `parse_run` against the scenario and the drawing that matches, and requires it accepted;
 * so a change here that the server would refuse fails there, and a change that moves a number
 * fails here and shows in the diff of the file. After a change that is meant to move results:
 *
 *     LIVE_GOLDEN_UPDATE=1 npx playwright test e2e/live-summary.rules.spec.ts
 *
 * Pure: no `page`, no server.
 */

const PROBLEMS = join(__dirname, '..', '..', 'data', 'practice', 'system_design')
const DESIGNS = join(__dirname, 'live-designs')
const SUMMARIES = join(__dirname, 'live-run-summaries.json')

const update = process.env.LIVE_GOLDEN_UPDATE === '1'

type Wire = ReturnType<typeof toRunSummary>
type Entry = { slug: string; design: 'reference' | 'naive'; summary: Wire }
type File = { summaries: Entry[]; bent: Entry[] }
type Fixture = { reference: Omit<DesignGraph, 'warnings'>; naive: Omit<DesignGraph, 'warnings'>; naive_breaks: string[] }
type Problem = { slug: string; must_handle: string[]; live?: unknown }

function slugs(): string[] {
  return readdirSync(DESIGNS).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort()
}

/** The problem file for a slug: they are numbered (`01-lunch-rush-order-status.json`), and each says its own slug. */
function problemOf(slug: string): Problem | undefined {
  return readdirSync(PROBLEMS)
    .filter(name => name.endsWith('.json'))
    .map(name => JSON.parse(readFileSync(join(PROBLEMS, name), 'utf8')) as Problem)
    .find(problem => problem.slug === slug)
}

function scenarioOf(slug: string): LiveScenario {
  const problem = problemOf(slug)
  if (problem === undefined) throw new Error(`${slug}: no problem file`)
  const checked = validateScenario(problem.live, problem.must_handle.length)
  if ('error' in checked) throw new Error(`${slug}: ${checked.error}`)
  return checked.scenario
}

function designOf(slug: string, which: 'reference' | 'naive'): DesignGraph {
  const fixture = JSON.parse(readFileSync(join(DESIGNS, `${slug}.json`), 'utf8')) as Fixture
  return { parts: fixture[which].parts, calls: fixture[which].calls, warnings: [] }
}

function runOf(slug: string, which: 'reference' | 'naive'): { scenario: LiveScenario; result: RunResult } {
  const scenario = scenarioOf(slug)
  return { scenario, result: runDay(scenario, designOf(slug, which)) }
}

/**
 * A result the way a messier engine might give it: fractions of a second, of a request and of a
 * rupee, and a total that is only as big as the worst value. The engine's own numbers are mostly
 * whole already, so these are what pin the rounding across the two languages.
 */
function bend(result: RunResult): RunResult {
  const way = result.first_to_give_way
  return {
    ...result,
    cost_inr: result.cost_inr + 0.4,
    checks: result.checks.map(check => {
      const worst = check.worst_value + 0.4
      return {
        ...check,
        worst_value: worst,
        worst_at: check.worst_at === null ? null : check.worst_at + 0.4,
        from: check.from === null ? null : check.from + 0.4,
        to: check.to === null ? null : check.to + 0.4,
        of: check.of === null ? null : worst,
      }
    }),
    first_to_give_way: way === null ? null : { ...way, at: way.at + 0.4 },
  }
}

function computed(): File {
  const summaries: Entry[] = []
  const bent: Entry[] = []
  for (const slug of slugs()) {
    for (const design of ['reference', 'naive'] as const) {
      const { scenario, result } = runOf(slug, design)
      summaries.push({ slug, design, summary: toRunSummary(result, scenario) })
      if (design === 'naive') bent.push({ slug, design, summary: toRunSummary(bend(result), scenario) })
    }
  }
  return { summaries, bent }
}

/** One check to a line, so the diff of a changed run reads check by check. */
function renderEntries(entries: Entry[]): string {
  const blocks = entries.map(({ slug, design, summary }) => {
    const { checks, first_to_give_way: giveWay, ...rest } = summary
    const head = Object.entries(rest).map(([key, value]) => `        ${JSON.stringify(key)}: ${JSON.stringify(value)},`)
    const lines = checks.map(check => `          ${JSON.stringify(check)}`).join(',\n')
    return [
      '    {',
      `      "slug": ${JSON.stringify(slug)},`,
      `      "design": ${JSON.stringify(design)},`,
      '      "summary": {',
      ...head,
      `        "first_to_give_way": ${JSON.stringify(giveWay)},`,
      '        "checks": [',
      lines,
      '        ]',
      '      }',
      '    }',
    ].join('\n')
  })
  return `[\n${blocks.join(',\n')}\n  ]`
}

const ABOUT = 'What lib/live/summary.ts toRunSummary posts for each launch scenario run against the reference and the naive design of e2e/live-designs (summaries), and for the naive run with every number given as a fraction, as a messier engine might (bent). Written by e2e/live-summary.rules.spec.ts (LIVE_GOLDEN_UPDATE=1); every entry must be accepted by domain.practice_live.parse_run (tests/test_practice_live_summaries.py).'

function render(file: File): string {
  return `{\n  "about": ${JSON.stringify(ABOUT)},\n  "summaries": ${renderEntries(file.summaries)},\n  "bent": ${renderEntries(file.bent)}\n}\n`
}

const WHOLE = Number.isInteger

/** Everything `parse_run` and the request schema ask of a summary, said once for each run. */
function takenByTheServer(summary: Wire, scenario: LiveScenario, slug: string, design: 'reference' | 'naive', result: RunResult): void {
  expect(Object.keys(summary).sort()).toEqual(['checks', 'cost_inr', 'engine_version', 'first_to_give_way', 'scenario_version'])
  expect(summary.engine_version).toBe(result.engine_version)
  expect(summary.scenario_version).toBe(scenario.version)
  // The scenario's checks, by id and in its order.
  expect(summary.checks.map(check => check.id)).toEqual(scenario.checks.map(check => check.id))
  expect(WHOLE(summary.cost_inr) && summary.cost_inr >= 0 && summary.cost_inr <= 10_000_000, `cost ${summary.cost_inr}`).toBe(true)
  for (const check of summary.checks) {
    expect(Object.keys(check).sort(), `${check.id} states every field, with null where there is none`).toEqual(['from', 'held', 'id', 'of', 'to', 'worst_at', 'worst_value'])
    expect(typeof check.held).toBe('boolean')
    for (const key of ['worst_at', 'from', 'to'] as const) {
      const value = check[key]
      if (value !== null) expect(WHOLE(value) && value >= 0 && value <= 86_399, `${check.id}.${key} = ${value}`).toBe(true)
    }
    if (check.from !== null && check.to !== null) expect(check.from).toBeLessThanOrEqual(check.to)
    expect(Number.isFinite(check.worst_value) && check.worst_value >= 0 && check.worst_value <= 1e12, `${check.id}.worst_value`).toBe(true)
    if (check.of !== null) {
      expect(WHOLE(check.of) && check.of >= 0 && check.of <= 1e12, `${check.id}.of = ${check.of}`).toBe(true)
      expect(check.of, `${check.id}: of is never below the worst value`).toBeGreaterThanOrEqual(check.worst_value)
    }
  }
  const way = summary.first_to_give_way
  if (way !== null) {
    expect(Object.keys(way).sort(), 'the part is named by its element id, never a label').toEqual(['at', 'element_id', 'reason'])
    expect(designOf(slug, design).parts.map(part => part.id)).toContain(way.element_id)
    expect(WHOLE(way.at) && way.at >= 0 && way.at <= 86_399).toBe(true)
  }
  // What goes over the wire survives it unchanged: no NaN or Infinity (null in JSON), no undefined key.
  expect(JSON.parse(JSON.stringify(summary))).toEqual(summary)
}

test.describe('the summary of each launch run', () => {
  test('there is a fixture for every launch problem, and each problem still carries its scenario', () => {
    expect(slugs().length).toBeGreaterThanOrEqual(3)
    for (const slug of slugs()) {
      expect(problemOf(slug), `${slug} has no problem file`).toBeDefined()
      expect(scenarioOf(slug).checks.length).toBeGreaterThan(0)
    }
  })

  test('the checked-in summaries are what the engine and toRunSummary give', () => {
    const got = computed()
    if (update) {
      mkdirSync(dirname(SUMMARIES), { recursive: true })
      writeFileSync(SUMMARIES, render(got))
      return
    }
    expect(existsSync(SUMMARIES), `${SUMMARIES} is missing: run with LIVE_GOLDEN_UPDATE=1 to write it`).toBe(true)
    const want = JSON.parse(readFileSync(SUMMARIES, 'utf8')) as File
    expect(want.summaries.length, 'a reference and a naive run for each of the three problems').toBeGreaterThanOrEqual(6)
    expect(want.bent.length, 'a bent run for each of the three problems').toBeGreaterThanOrEqual(3)
    expect(want.summaries).toEqual(got.summaries)
    expect(want.bent).toEqual(got.bent)
  })

  test('the written file is the rendering of what it holds, so a hand edit shows', () => {
    if (update) return
    const text = readFileSync(SUMMARIES, 'utf8').replace(/\r\n/g, '\n')
    expect(text).toBe(render(JSON.parse(text) as File))
  })

  test('they cover what the server must be shown: a part that gave way, a broken check, a total behind a count', () => {
    const entries = computed().summaries
    const all = entries.flatMap(entry => entry.summary.checks)
    expect(entries.some(entry => entry.summary.first_to_give_way !== null), 'a give-way').toBe(true)
    expect(entries.some(entry => entry.summary.first_to_give_way === null), 'no give-way').toBe(true)
    expect(all.some(check => !check.held), 'a check that broke').toBe(true)
    expect(all.some(check => check.held), 'a check that held').toBe(true)
    expect(all.some(check => check.of !== null), 'an of').toBe(true)
    expect(all.some(check => check.of === null), 'no of').toBe(true)
    expect(all.some(check => check.from !== null && check.to !== null), 'a stretch').toBe(true)
    expect(all.some(check => check.from === null && check.to === null && check.worst_at === null), 'a check with nothing to say of a moment').toBe(true)
  })

  for (const slug of slugs()) {
    for (const design of ['reference', 'naive'] as const) {
      test(`${slug} ${design}: the summary is exactly what the server's fields take`, () => {
        const { scenario, result } = runOf(slug, design)
        takenByTheServer(toRunSummary(result, scenario), scenario, slug, design, result)
      })
    }
    test(`${slug}: a result of fractions is made whole, and is what the server's fields take`, () => {
      const { scenario, result } = runOf(slug, 'naive')
      const bent = bend(result)
      takenByTheServer(toRunSummary(bent, scenario), scenario, slug, 'naive', bent)
    })
  }
})

// ------------------------------------------------------------------------------- what is cleaned

/** A real run of a real design, for the tests below to change one thing of. */
function base(): { scenario: LiveScenario; result: RunResult } {
  return runOf('partner-api-limits', 'naive')
}

function withChecks(result: RunResult, over: Partial<RunResult['checks'][number]>, index = 0): RunResult {
  return { ...result, checks: result.checks.map((check, i) => (i === index ? { ...check, ...over } : check)) }
}

test.describe('toRunSummary cleans what the engine states', () => {
  test('fractions are rounded to whole seconds and whole rupees', () => {
    const { scenario, result } = base()
    const bent = {
      ...withChecks(result, { worst_at: 40_000.4, from: 39_990.6, to: 40_010.5 }),
      cost_inr: 31_650.5,
      first_to_give_way: { part: 'partner-api', reason: 'saturated' as const, at: 41_234.6 },
    }
    const summary = toRunSummary(bent, scenario)
    expect(summary.checks[0]).toMatchObject({ worst_at: 40_000, from: 39_991, to: 40_011 })
    expect(summary.cost_inr).toBe(31_651)
    expect(summary.first_to_give_way).toEqual({ element_id: 'partner-api', reason: 'saturated', at: 41_235 })
  })

  test('a total behind a count is whole and never below the worst value', () => {
    const { scenario, result } = base()
    const cases: [worst: number, of: number, want: number][] = [
      [12, 1340.4, 1340],
      [12, 1340.6, 1341],
      [12.4, 12.4, 13],
      [0.6, 0.6, 1],
      [7, 7, 7],
      [7, 6.9999999999, 7],
      [0, 0, 0],
    ]
    for (const [worstValue, of, want] of cases) {
      const summary = toRunSummary(withChecks(result, { worst_value: worstValue, of }), scenario)
      expect(summary.checks[0].of, `worst ${worstValue}, of ${of}`).toBe(want)
      expect(summary.checks[0].of as number).toBeGreaterThanOrEqual(worstValue)
      expect(summary.checks[0].worst_value, 'the worst value itself is never rounded').toBe(worstValue)
    }
  })

  test('a time is held inside the day, a number inside its range, and nothing is left that JSON would turn to null', () => {
    const { scenario, result } = base()
    const bent = {
      ...withChecks(result, { worst_at: 90_000, from: -5, to: Number.NaN, worst_value: Number.NaN, of: Number.NaN }),
      cost_inr: -3,
    }
    const summary = toRunSummary(bent, scenario)
    expect(summary.checks[0]).toEqual({ id: result.checks[0].id, held: result.checks[0].held, worst_at: 86_399, from: 0, to: null, worst_value: 0, of: null })
    expect(summary.cost_inr).toBe(0)
    // An infinity is the nearest bound, as a setting out of range is in lib/live/parts.ts.
    const endless = toRunSummary({ ...withChecks(result, { worst_value: Number.POSITIVE_INFINITY, of: Number.POSITIVE_INFINITY }), cost_inr: Number.NEGATIVE_INFINITY }, scenario)
    expect(endless.checks[0]).toMatchObject({ worst_value: 1e12, of: 1e12 })
    expect(endless.cost_inr).toBe(0)
    const huge = toRunSummary({ ...withChecks(result, { worst_value: 1e15, of: 1e15 }), cost_inr: 5e9 }, scenario)
    expect(huge.checks[0].worst_value).toBe(1e12)
    expect(huge.checks[0].of).toBe(1e12)
    expect(huge.cost_inr).toBe(10_000_000)
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary)
  })

  test('minus zero is zero', () => {
    const { scenario, result } = base()
    const summary = toRunSummary({ ...withChecks(result, { worst_value: -0, worst_at: -0 }), cost_inr: -0 }, scenario)
    expect(Object.is(summary.checks[0].worst_value, 0)).toBe(true)
    expect(Object.is(summary.checks[0].worst_at, 0)).toBe(true)
    expect(Object.is(summary.cost_inr, 0)).toBe(true)
  })

  test('no part gave way is an explicit null, and a part id too long for the server makes no summary, never a "nothing gave way"', () => {
    const { scenario, result } = base()
    expect(toRunSummary({ ...result, first_to_give_way: null }, scenario).first_to_give_way).toBeNull()
    // A null here would tell the model nothing gave way, when something did: the run is not posted.
    expect(() => toRunSummary({ ...result, first_to_give_way: { part: 'x'.repeat(201), reason: 'down', at: 5 } }, scenario)).toThrow(RangeError)
    // Counted in code points, as pydantic counts: 200 astral characters are 400 UTF-16 units and fit.
    const grin = '\u{1F600}'
    expect(() => toRunSummary({ ...result, first_to_give_way: { part: grin.repeat(201), reason: 'down', at: 5 } }, scenario)).toThrow(RangeError)
    expect(toRunSummary({ ...result, first_to_give_way: { part: grin.repeat(200), reason: 'down', at: 5 } }, scenario).first_to_give_way?.element_id).toBe(grin.repeat(200))
    const edge = toRunSummary({ ...result, first_to_give_way: { part: 'x'.repeat(200), reason: 'down', at: 5 } }, scenario)
    expect(edge.first_to_give_way).toEqual({ element_id: 'x'.repeat(200), reason: 'down', at: 5 })
  })

  test('the checks come in the scenario\'s order whatever order the result holds them in', () => {
    const { scenario, result } = base()
    const summary = toRunSummary({ ...result, checks: result.checks.slice().reverse() }, scenario)
    expect(summary.checks.map(check => check.id)).toEqual(scenario.checks.map(check => check.id))
  })

  test('a result that is not of this scenario is a mistake and says so, never a summary the server would refuse', () => {
    const { scenario, result } = base()
    expect(() => toRunSummary({ ...result, checks: result.checks.slice(1) }, scenario)).toThrow(RangeError)
    expect(() => toRunSummary({ ...result, checks: [...result.checks, { ...result.checks[0], id: 'extra' }] }, scenario)).toThrow(RangeError)
    expect(() => toRunSummary(withChecks(result, { id: 'renamed' }), scenario)).toThrow(RangeError)
    expect(() => toRunSummary({ ...result, scenario_version: scenario.version + 1 }, scenario)).toThrow(RangeError)
  })

  test('the result it is given is left as it was', () => {
    const { scenario, result } = base()
    const before = JSON.stringify(result)
    toRunSummary(result, scenario)
    expect(JSON.stringify(result)).toBe(before)
  })
})
