import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { clockOf, durationText, parseClock, toSeconds } from '../lib/live/clock'
import { mulberry32 } from '../lib/live/rng'
import { dayItRuns, validateScenario } from '../lib/live/scenario'
import type { LiveScenario } from '../lib/live/types'

/**
 * What a Live day scenario must satisfy before the engine runs it (spec 7), the clock helpers
 * and the seeded generator, run on `lib/live/` itself. It imports the pure rules and uses no
 * `page`. The error messages are pinned on purpose: `domain/practice_live.py` copies them.
 *
 * The scenarios that are refused (and a few unusual ones that are accepted) live in
 * `live-scenario-cases.json`, one file that this spec and `tests/test_practice_live.py` both read,
 * so the two validators cannot drift: a case that one of them answers differently fails in its own
 * suite. Add a case there, never here.
 */

type Step = { set: (string | number)[]; to: unknown } | { delete: (string | number)[] } | { append: (string | number)[]; item: unknown }

type SharedCase = {
  name: string
  must_handle_count: number
  /** The base scenario with these steps applied in order; absent when `raw` is given. */
  mutations?: Step[]
  raw?: unknown
  /** The exact first problem, or null when the scenario is valid. */
  error: string | null
}

const SHARED = JSON.parse(readFileSync(join(__dirname, 'live-scenario-cases.json'), 'utf8')) as {
  base: unknown
  cases: SharedCase[]
}

// Section 7 of the spec, verbatim (the base of every shared case).
const EXAMPLE = SHARED.base

type Draft = any

function copy(): Draft {
  return JSON.parse(JSON.stringify(EXAMPLE))
}

function scenarioOf(draft: unknown, mustHandleCount = 5): LiveScenario {
  const result = validateScenario(draft, mustHandleCount)
  if (!('scenario' in result)) throw new Error(`expected a valid scenario, got: ${result.error}`)
  return result.scenario
}

// ---------------------------------------------------------------------------------------- clock

test('toSeconds reads HH:MM as seconds of the day and refuses anything else', () => {
  expect(toSeconds('12:54')).toBe(46440)
  expect(toSeconds('00:00')).toBe(0)
  expect(toSeconds('23:59')).toBe(86340)
  for (const bad of ['24:00', '12:60', '9:05', '12:5', '12:54:00', ' 12:54', '', 'noon']) {
    expect(parseClock(bad), bad).toBeNull()
    expect(() => toSeconds(bad), bad).toThrow()
  }
})

test('clockOf writes a second of the IST day as HH:MM and reads back', () => {
  expect(clockOf(46440)).toBe('12:54')
  expect(clockOf(0)).toBe('00:00')
  expect(clockOf(86399)).toBe('23:59')
  expect(clockOf(46499.9)).toBe('12:54')
  // A time of day wraps rather than printing 24:00 or a negative hour.
  expect(clockOf(86400)).toBe('00:00')
  expect(clockOf(-60)).toBe('23:59')
  for (let minute = 0; minute < 1440; minute += 1) {
    expect(toSeconds(clockOf(minute * 60))).toBe(minute * 60)
  }
  expect(() => clockOf(Number.NaN)).toThrow()
})

test('durationText is short and plain', () => {
  expect(durationText(319)).toBe('5 min 19 s')
  expect(durationText(38)).toBe('38 s')
  expect(durationText(0.8)).toBe('0.8 s')
  expect(durationText(0)).toBe('0 s')
  expect(durationText(1)).toBe('1 s')
  expect(durationText(2.5)).toBe('2.5 s')
  expect(durationText(38.6)).toBe('39 s')
  expect(durationText(60)).toBe('1 min')
  expect(durationText(59.6)).toBe('1 min')
  expect(durationText(300)).toBe('5 min')
  expect(durationText(3600)).toBe('1 h')
  expect(durationText(3720)).toBe('1 h 2 min')
  expect(durationText(7500.4)).toBe('2 h 5 min')
  // Nothing to show for a time that is not one.
  expect(durationText(-5)).toBe('0 s')
  expect(durationText(Number.NaN)).toBe('0 s')
})

// ----------------------------------------------------------------------------------------- rng

test('mulberry32 gives the same numbers for the same seed, all in [0, 1)', () => {
  const first = mulberry32(4207)
  const second = mulberry32(4207)
  const a = [first(), first(), first(), first(), first()]
  const b = [second(), second(), second(), second(), second()]
  expect(a).toEqual(b)
  for (const value of a) {
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThan(1)
  }
  // A different seed is a different day; the stream does not stall on one value.
  const other = mulberry32(4208)
  expect([other(), other(), other(), other(), other()]).not.toEqual(a)
  expect(new Set(a).size).toBe(5)
  // Pinned against an independent BigInt run of the algorithm: a change here changes every
  // stored run of every scenario.
  expect(a).toEqual([
    0.13735605729743838, 0.29776155576109886, 0.4384602855425328, 0.8275199378840625, 0.3013846904505044,
  ])
  // A seed outside 0 to 2^32 - 1 is folded into it, the same way on every machine.
  expect(mulberry32(4207 + 4294967296)()).toBe(a[0])
  expect(mulberry32(-1)()).toBe(mulberry32(4294967295)())
})

test('mulberry32 is spread evenly enough to model noise with', () => {
  const next = mulberry32(99)
  let sum = 0
  const count = 2000
  for (let i = 0; i < count; i += 1) {
    const value = next()
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThan(1)
    sum += value
  }
  expect(sum / count).toBeGreaterThan(0.45)
  expect(sum / count).toBeLessThan(0.55)
})

// ---------------------------------------------------------------------------- what is accepted

test('the spec example validates and comes back unchanged', () => {
  const scenario = scenarioOf(EXAMPLE, 5)
  expect(scenario).toEqual(EXAMPLE)
  expect(scenario).not.toBe(EXAMPLE)
  expect(scenario.cache_warmup_s).toBeUndefined()
})

// ---------------------------------------------------------------------- what is refused, and how

/** One step of a shared case, applied to a draft. */
function apply(draft: Draft, step: Step): void {
  const path = 'set' in step ? step.set : 'delete' in step ? step.delete : step.append
  let node: Draft = draft
  const last = 'append' in step ? path.length : path.length - 1
  for (let i = 0; i < last; i += 1) node = node[path[i]]
  if ('set' in step) node[path[path.length - 1]] = clone(step.to)
  else if ('delete' in step) delete node[path[path.length - 1]]
  else node.push(clone(step.item))
}

/** A deep copy that keeps what `JSON.stringify` would lose (an infinity). */
function clone(value: unknown): Draft {
  if (Array.isArray(value)) return value.map(clone)
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value)) out[key] = clone((value as Record<string, unknown>)[key])
    return out
  }
  return value
}

const NAMES = SHARED.cases.map(c => c.name)

test('every shared case has a name of its own, and says what it expects', () => {
  expect(NAMES.length).toBeGreaterThan(150)
  expect(new Set(NAMES).size).toBe(NAMES.length)
  for (const shared of SHARED.cases) {
    expect(Number.isInteger(shared.must_handle_count), shared.name).toBe(true)
    expect('raw' in shared !== 'mutations' in shared, shared.name).toBe(true)
    expect(shared.error === null || typeof shared.error === 'string', shared.name).toBe(true)
  }
})

// What is refused (and a few oddities that are accepted), the same cases `tests/test_practice_live.py` reads.
for (const shared of SHARED.cases) {
  test(`shared case: ${shared.name}`, () => {
    let raw: Draft
    if ('raw' in shared) raw = clone(shared.raw)
    else {
      raw = clone(EXAMPLE)
      for (const step of shared.mutations ?? []) apply(raw, step)
    }
    const result = validateScenario(raw, shared.must_handle_count)
    if (shared.error === null) {
      expect('error' in result ? result.error : null).toBeNull()
      // A valid scenario comes back as it was written, with nothing added.
      expect('scenario' in result ? result.scenario : null).toEqual(raw)
    } else {
      expect('error' in result ? result.error : null).toBe(shared.error)
    }
  })
}

test('refuses what is not there at all', () => {
  // `undefined` is no JSON, so no shared case can say it.
  const result = validateScenario(undefined, 5)
  expect('error' in result && result.error).toBe('scenario: must be an object')
})

test('validation does not touch what it is given', () => {
  const draft = copy()
  const before = JSON.stringify(draft)
  scenarioOf(draft)
  validateScenario({ ...draft, extra: 1 }, 5)
  expect(JSON.stringify(draft)).toBe(before)
})

// ------------------------------------------------------------------------------ dayItRuns

test('dayItRuns summarises the spec example for the page', () => {
  const day = dayItRuns(scenarioOf(EXAMPLE))
  expect(day.window).toBe('11:00 to 15:00')
  expect(day.peaks).toEqual([
    { label: 'Check order status', perSecond: 8000 },
    { label: 'Place an order', perSecond: 350 },
  ])
  expect(day.goesWrong).toEqual(["The database's primary fails"])
  expect(day.budgetInr).toBe(60000)
})

test('dayItRuns multiplies a peak by the biggest spike on that flow, never lowering it', () => {
  const draft = copy()
  draft.events.push(
    { id: 'rush2', at: '13:00', kind: 'spike', flow: 'status', factor: 3, for_s: 60, label: 'A second rush' },
    { id: 'dip', at: '14:00', kind: 'spike', flow: 'place', factor: 0.5, for_s: 60, label: 'Orders dip' },
  )
  const day = dayItRuns(scenarioOf(draft))
  expect(day.peaks).toEqual([
    { label: 'Check order status', perSecond: 12000 },
    { label: 'Place an order', perSecond: 350 },
  ])
  // Spikes are traffic, not something that goes wrong.
  expect(day.goesWrong).toEqual(["The database's primary fails"])
})

test('dayItRuns lists what goes wrong in the order written, with no times', () => {
  const draft = copy()
  draft.events = [
    { id: 'q', at: '14:00', kind: 'queue_down', for_s: 90, label: 'The queue is down' },
    { id: 'rush', at: '12:15', kind: 'spike', flow: 'status', factor: 2, for_s: 900, label: 'Lunch rush peaks' },
    { id: 'f', at: '11:50', kind: 'cache_flush', for_s: 1, label: 'The cache is flushed' },
  ]
  delete draft.checks[1].during // the event it was scoped to is gone
  expect(dayItRuns(scenarioOf(draft)).goesWrong).toEqual(['The queue is down', 'The cache is flushed'])
})

test('dayItRuns has no budget when no check names one, and uses the first when several do', () => {
  const none = copy()
  none.checks = none.checks.filter((c: { kind: string }) => c.kind !== 'budget')
  expect(dayItRuns(scenarioOf(none)).budgetInr).toBeNull()
  const two = copy()
  two.checks.push({ id: 'cost2', kind: 'budget', inr: 10000, label: 'Cheaper still' })
  expect(dayItRuns(scenarioOf(two)).budgetInr).toBe(60000)
})
