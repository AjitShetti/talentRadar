import { expect, test } from '@playwright/test'
import { clockOf, durationText, parseClock, toSeconds } from '../lib/live/clock'
import { mulberry32 } from '../lib/live/rng'
import { dayItRuns, validateScenario } from '../lib/live/scenario'
import type { LiveScenario } from '../lib/live/types'

/**
 * What a Live day scenario must satisfy before the engine runs it (spec 7), the clock helpers
 * and the seeded generator, run on `lib/live/` itself. It imports the pure rules and uses no
 * `page`. The error messages are pinned on purpose: `domain/practice_live.py` copies them.
 */

// Section 7 of the spec, verbatim.
const EXAMPLE = {
  version: 1,
  seed: 4207,
  window: ['11:00', '15:00'],
  users: { timeout_ms: 5000, retries: 2, retry_after_ms: 1000 },
  outside: [
    { id: 'brookpay', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 },
  ],
  flows: [
    {
      id: 'status', label: 'Check order status', op: 'read', cacheable: true,
      rate: [['11:00', 300], ['12:15', 4000], ['13:30', 600]], noise: 0.1,
      hit_by_gb: [[1, 0.55], [4, 0.85], [16, 0.95]], fresh_within_s: 10,
    },
    {
      id: 'place', label: 'Place an order', op: 'write', must_store: true,
      effect: 'money', repeat_share: 0.02,
      rate: [['11:00', 20], ['12:15', 350], ['13:30', 40]], work: { database: 3 },
    },
  ],
  events: [
    {
      id: 'rush', at: '12:15', kind: 'spike', flow: 'status', factor: 2,
      for_s: 900, label: 'Lunch rush peaks',
    },
    { id: 'db', at: '13:05', kind: 'db_down', for_s: 240, label: "The database's primary fails" },
  ],
  checks: [
    {
      id: 'fast', kind: 'latency', flow: 'status', p99_ms: 800,
      label: "Customers see their order's status within 0.8 s", must_handle: 0,
    },
    {
      id: 'kept', kind: 'stored', flow: 'place', during: 'db',
      label: 'No order is lost while the database fails over', must_handle: 2,
    },
    { id: 'cost', kind: 'budget', inr: 60000, label: 'Runs for ₹60,000 a month or less' },
  ],
}

type Draft = any

function copy(): Draft {
  return JSON.parse(JSON.stringify(EXAMPLE))
}

/** The scenario with `change` applied, run through the validator; the answer must be an error. */
function errorFor(change: (s: Draft) => void, mustHandleCount = 5): string {
  const draft = copy()
  change(draft)
  const result = validateScenario(draft, mustHandleCount)
  if (!('error' in result)) throw new Error('expected the scenario to be refused')
  return result.error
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

test('cache_warmup_s is optional and 60 to 3600', () => {
  for (const ok of [60, 300, 3600]) {
    const draft = copy()
    draft.cache_warmup_s = ok
    expect(scenarioOf(draft).cache_warmup_s).toBe(ok)
  }
  for (const bad of [59, 3601, 0, -1, 90.5, '300', null]) {
    expect(errorFor(s => { s.cache_warmup_s = bad })).toBe(
      'cache_warmup_s: must be a whole number 60 to 3600',
    )
  }
})

test('a scenario that uses every kind of event and check validates', () => {
  const draft = copy()
  draft.outside.push({ id: 'smsco', label: 'SMS gateway', takes: ['reads', 'writes'], capacity: 50, latency_ms: 90 })
  draft.flows[0].callers = 40
  draft.flows[0].abuse = false
  draft.flows.push({
    id: 'otp', label: 'Send a one-time code', op: 'write', abuse: true, callers: 3,
    rate: [['11:00', 5], ['14:00', 200]], work: { service: 2, worker: 5, outside: 1 },
  })
  draft.events.push(
    { id: 'k', at: '11:30', kind: 'kill', for_s: 120, label: 'A server dies', target: 'service' },
    { id: 's', at: '11:40', kind: 'slow', for_s: 300, label: 'A bad query ships', target: 'database', factor: 4 },
    { id: 'f', at: '11:50', kind: 'cache_flush', for_s: 1, label: 'The cache is flushed' },
    { id: 'q', at: '12:00', kind: 'queue_down', for_s: 90, label: 'The queue is down' },
    { id: 'o', at: '12:30', kind: 'outside_down', for_s: 300, label: 'Brookpay is down', outside: 'brookpay' },
    { id: 'a', at: '14:00', kind: 'abuse', for_s: 600, label: 'Scripts hammer the code sender', flow: 'otp' },
  )
  draft.checks.push(
    { id: 'err', kind: 'errors', flow: 'status', max_share: 0.01, label: 'Few errors', during: 'k' },
    { id: 'dup', kind: 'duplicates', flow: 'place', label: 'Nobody is charged twice', must_handle: 4 },
    { id: 'frs', kind: 'fresh', flow: 'status', max_share: 0.05, label: 'Fresh enough', must_handle: 3 },
    { id: 'dly', kind: 'delay', flow: 'otp', within_s: 60, of_window: 0.95, label: 'Codes arrive in a minute' },
  )
  expect(scenarioOf(draft)).toEqual(draft)
})

test('events and checks may be scoped to ids that exist', () => {
  const draft = copy()
  draft.events.push({
    id: 'bp', at: '12:00', kind: 'outside_down', for_s: 60, label: 'Brookpay is down', outside: 'brookpay',
  })
  draft.checks[0].during = 'rush'
  expect(scenarioOf(draft)).toEqual(draft)
})

// ---------------------------------------------------------------------- what is refused, and how

const REFUSED: Array<[string, (s: Draft) => void, string]> = [
  // The scenario itself.
  ['an empty scenario', s => { Object.keys(s).forEach(k => { delete s[k] }) }, 'version: required'],
  ['a missing version', s => { delete s.version }, 'version: required'],
  ['version 0', s => { s.version = 0 }, 'version: must be a whole number 1 to 1000'],
  ['a missing seed', s => { delete s.seed }, 'seed: required'],
  ['a negative seed', s => { s.seed = -1 }, 'seed: must be a whole number 0 to 4294967295'],
  ['a fractional seed', s => { s.seed = 1.5 }, 'seed: must be a whole number 0 to 4294967295'],
  ['a missing flows list', s => { delete s.flows }, 'flows: required'],
  ['a flows list that is empty', s => { s.flows = [] }, 'flows: must be a list with at least one item'],
  ['a checks list that is empty', s => { s.checks = [] }, 'checks: must be a list with at least one item'],
  ['an outside list that is not a list', s => { s.outside = {} }, 'outside: must be a list'],

  // The window and times.
  ['a window whose end is before its start', s => { s.window = ['15:00', '11:00'] }, 'window[1]: must be after the start'],
  ['a window with no length', s => { s.window = ['11:00', '11:00'] }, 'window[1]: must be after the start'],
  ['a window that is not a pair', s => { s.window = ['11:00'] }, 'window: must be [start, end] as HH:MM'],
  ['a window time that is no time', s => { s.window = ['11:00', '25:00'] }, 'window[1]: must be a time like 12:30'],
  ['a rate point after the window', s => { s.flows[0].rate[2][0] = '15:01' }, 'flows[0].rate[2][0]: must be inside the window'],
  ['a rate point before the window', s => { s.flows[1].rate[0][0] = '10:59' }, 'flows[1].rate[0][0]: must be inside the window'],
  ['an event outside the window', s => { s.events[1].at = '16:00' }, 'events[1].at: must be inside the window'],
  ['an event time that is no time', s => { s.events[1].at = '1pm' }, 'events[1].at: must be a time like 12:30'],

  // Rates.
  [
    'a rate point out of time order',
    s => { s.flows[0].rate = [['11:00', 300], ['13:30', 600], ['12:15', 4000]] },
    'flows[0].rate[2][0]: must be later than the point before',
  ],
  [
    'two rate points at one time',
    s => { s.flows[0].rate = [['11:00', 300], ['11:00', 600]] },
    'flows[0].rate[1][0]: must be later than the point before',
  ],
  ['a negative rate', s => { s.flows[0].rate[1][1] = -1 }, 'flows[0].rate[1][1]: must be 0 to 1000000'],
  ['a rate that is a string', s => { s.flows[0].rate[1][1] = '4000' }, 'flows[0].rate[1][1]: must be 0 to 1000000'],
  ['a rate point that is not a pair', s => { s.flows[0].rate[0] = ['11:00'] }, 'flows[0].rate[0]: must be [time, number]'],
  ['a flow with no rate', s => { delete s.flows[0].rate }, 'flows[0].rate: required'],
  ['a flow with an empty rate', s => { s.flows[0].rate = [] }, 'flows[0].rate: must be a list with at least one item'],

  // Ranges of the flow's numbers.
  ['noise of 0.5', s => { s.flows[1].noise = 0.5 }, 'flows[1].noise: must be 0 to 0.3'],
  ['noise that is a word', s => { s.flows[1].noise = 'high' }, 'flows[1].noise: must be 0 to 0.3'],
  ['repeat_share of 0.6', s => { s.flows[1].repeat_share = 0.6 }, 'flows[1].repeat_share: must be 0 to 0.5'],
  ['callers of 0', s => { s.flows[0].callers = 0 }, 'flows[0].callers: must be a whole number 1 to 1000000'],
  ['a freshness window of -1', s => { s.flows[0].fresh_within_s = -1 }, 'flows[0].fresh_within_s: must be a whole number 0 to 86400'],
  ['an op that is neither read nor write', s => { s.flows[0].op = 'delete' }, 'flows[0].op: must be one of read, write'],
  ['an effect that is not money', s => { s.flows[1].effect = 'euro' }, 'flows[1].effect: must be one of money'],
  ['cacheable that is not true or false', s => { s.flows[0].cacheable = 'yes' }, 'flows[0].cacheable: must be true or false'],
  ['a hit rate above 1', s => { s.flows[0].hit_by_gb[0][1] = 1.2 }, 'flows[0].hit_by_gb[0][1]: must be 0 to 1'],
  ['a cache size of 0 GB', s => { s.flows[0].hit_by_gb[0][0] = 0 }, 'flows[0].hit_by_gb[0][0]: must be 0.1 to 1024'],
  [
    'cache sizes out of order',
    s => { s.flows[0].hit_by_gb = [[4, 0.85], [1, 0.55]] },
    'flows[0].hit_by_gb[1][0]: must be larger than the point before',
  ],
  ['work of weight 0', s => { s.flows[1].work.database = 0 }, 'flows[1].work.database: must be 1 to 10000'],

  // Ids, labels and duplicates.
  ['an id with capitals', s => { s.flows[0].id = 'Status' }, 'flows[0].id: must be 1 to 40 characters: a-z, 0-9, - or _'],
  ['a flow with no label', s => { delete s.flows[0].label }, 'flows[0].label: required'],
  ['an empty label', s => { s.flows[0].label = '' }, 'flows[0].label: must be 1 to 120 characters'],
  ['a label of only spaces', s => { s.events[0].label = '   ' }, 'events[0].label: must be 1 to 120 characters'],
  ['a label of 121 characters', s => { s.checks[0].label = 'x'.repeat(121) }, 'checks[0].label: must be 1 to 120 characters'],
  ['two flows with one id', s => { s.flows[1].id = 'status' }, 'flows[1].id: already used'],
  ['two events with one id', s => { s.events.push({ ...s.events[0] }) }, 'events[2].id: already used'],
  ['two checks with one id', s => { s.checks[1].id = 'fast' }, 'checks[1].id: already used'],
  [
    'two outside services with one id',
    s => { s.outside.push({ ...s.outside[0] }) },
    'outside[1].id: already used',
  ],

  // References.
  ['an event on a flow that does not exist', s => { s.events[0].flow = 'nope' }, 'events[0].flow: must be the id of a flow'],
  ['a check on a flow that does not exist', s => { s.checks[0].flow = 'nope' }, 'checks[0].flow: must be the id of a flow'],
  ['a check during an event that does not exist', s => { s.checks[1].during = 'nope' }, 'checks[1].during: must be the id of an event'],
  [
    'an outside_down of a service that does not exist',
    s => {
      s.events.push({ id: 'bp', at: '12:00', kind: 'outside_down', for_s: 60, label: 'Brookpay is down', outside: 'nope' })
    },
    'events[2].outside: must be the id of an outside service',
  ],

  // The problem's own lines.
  ['must_handle past the last line', s => { s.checks[0].must_handle = 5 }, 'checks[0].must_handle: must be a whole number 0 to 4'],
  ['must_handle below the first line', s => { s.checks[0].must_handle = -1 }, 'checks[0].must_handle: must be a whole number 0 to 4'],
  ['must_handle that is fractional', s => { s.checks[0].must_handle = 1.5 }, 'checks[0].must_handle: must be a whole number 0 to 4'],

  // Events.
  ['an event of an unknown kind', s => { s.events[0].kind = 'meteor' },
    'events[0].kind: must be one of spike, kill, db_down, slow, cache_flush, queue_down, outside_down, abuse'],
  ['an event that lasts 0 seconds', s => { s.events[1].for_s = 0 }, 'events[1].for_s: must be a whole number 1 to 86400'],
  ['a spike with no flow', s => { delete s.events[0].flow }, 'events[0].flow: required for spike'],
  ['a spike with no factor', s => { delete s.events[0].factor }, 'events[0].factor: required for spike'],
  ['a spike of factor 1000', s => { s.events[0].factor = 1000 }, 'events[0].factor: must be 0.1 to 100'],
  [
    'a kill with no target',
    s => { s.events.push({ id: 'k', at: '12:00', kind: 'kill', for_s: 60, label: 'A server dies' }) },
    'events[2].target: required for kill',
  ],
  [
    'a slow with no factor',
    s => { s.events.push({ id: 's', at: '12:00', kind: 'slow', for_s: 60, label: 'Slow', target: 'database' }) },
    'events[2].factor: required for slow',
  ],
  [
    'a target that is no kind of part',
    s => { s.events.push({ id: 'k', at: '12:00', kind: 'kill', for_s: 60, label: 'A server dies', target: 'cheese' }) },
    'events[2].target: must be one of users, outside, load_balancer, rate_limiter, cdn, service, cache, database, replica, queue, worker',
  ],
  [
    'an outside_down with no service',
    s => { s.events.push({ id: 'bp', at: '12:00', kind: 'outside_down', for_s: 60, label: 'Down' }) },
    'events[2].outside: required for outside_down',
  ],
  [
    'an abuse with no flow',
    s => { s.events.push({ id: 'ab', at: '12:00', kind: 'abuse', for_s: 60, label: 'Scripts start' }) },
    'events[2].flow: required for abuse',
  ],

  // Checks.
  ['a check of an unknown kind', s => { s.checks[0].kind = 'vibes' },
    'checks[0].kind: must be one of latency, errors, stored, duplicates, fresh, delay, budget'],
  ['a latency check with no limit', s => { delete s.checks[0].p99_ms }, 'checks[0].p99_ms: required for latency'],
  ['a latency check with a negative limit', s => { s.checks[0].p99_ms = -5 }, 'checks[0].p99_ms: must be 1 to 600000'],
  ['a latency check with no flow', s => { delete s.checks[0].flow }, 'checks[0].flow: required for latency'],
  ['a stored check with no flow', s => { delete s.checks[1].flow }, 'checks[1].flow: required for stored'],
  ['a budget check with no amount', s => { delete s.checks[2].inr }, 'checks[2].inr: required for budget'],
  ['a budget of 0 rupees', s => { s.checks[2].inr = 0 }, 'checks[2].inr: must be a whole number 1 to 100000000'],
  [
    'an errors check with no share',
    s => { s.checks.push({ id: 'err', kind: 'errors', flow: 'status', label: 'Few errors' }) },
    'checks[3].max_share: required for errors',
  ],
  [
    'a fresh check with a share above 1',
    s => { s.checks.push({ id: 'frs', kind: 'fresh', flow: 'status', label: 'Fresh', max_share: 2 }) },
    'checks[3].max_share: must be 0 to 1',
  ],
  [
    'a delay check with no time',
    s => { s.checks.push({ id: 'dly', kind: 'delay', flow: 'place', label: 'Quick' }) },
    'checks[3].within_s: required for delay',
  ],
  [
    'a delay check over a share above 1',
    s => { s.checks.push({ id: 'dly', kind: 'delay', flow: 'place', label: 'Quick', within_s: 5, of_window: 1.5 }) },
    'checks[3].of_window: must be 0 to 1',
  ],

  // The users and the outside services.
  ['a missing users block', s => { delete s.users }, 'users: required'],
  ['a user timeout of 0', s => { s.users.timeout_ms = 0 }, 'users.timeout_ms: must be a whole number 100 to 60000'],
  ['six retries', s => { s.users.retries = 6 }, 'users.retries: must be a whole number 0 to 5'],
  ['a retry back-off that is text', s => { s.users.retry_after_ms = 'soon' }, 'users.retry_after_ms: must be a whole number 0 to 60000'],
  ['an outside service that takes nothing', s => { s.outside[0].takes = [] }, 'outside[0].takes: must be a list with at least one item'],
  ['an outside service that takes deletes', s => { s.outside[0].takes = ['deletes'] }, 'outside[0].takes[0]: must be one of reads, writes'],
  ['an outside service of capacity 0', s => { s.outside[0].capacity = 0 }, 'outside[0].capacity: must be 1 to 1000000'],
  ['an outside service of 0 ms', s => { s.outside[0].latency_ms = 0 }, 'outside[0].latency_ms: must be 1 to 60000'],

  // An unknown key, at every level.
  ['an unknown key at the top', s => { s.extra = 1 }, 'extra: unknown key'],
  ['an unknown key in users', s => { s.users.extra = 1 }, 'users.extra: unknown key'],
  ['an unknown key in an outside service', s => { s.outside[0].extra = 1 }, 'outside[0].extra: unknown key'],
  ['an unknown key in a flow', s => { s.flows[1].colour = 'red' }, 'flows[1].colour: unknown key'],
  ['an unknown key in a flow\'s work', s => { s.flows[1].work.cheese = 1 }, 'flows[1].work.cheese: unknown key'],
  ['an unknown key in an event', s => { s.events[0].extra = 1 }, 'events[0].extra: unknown key'],
  ['an unknown key in a check', s => { s.checks[2].extra = 1 }, 'checks[2].extra: unknown key'],
  // Keys are read in sorted order, so two unknown keys always name the same one first.
  ['two unknown keys', s => { s.zeta = 1; s.alpha = 1 }, 'alpha: unknown key'],
]

for (const [name, change, expected] of REFUSED) {
  test(`refuses ${name}`, () => {
    expect(errorFor(change)).toBe(expected)
  })
}

test('refuses anything that is not an object', () => {
  for (const bad of [null, undefined, 7, 'live', [], [EXAMPLE]]) {
    const result = validateScenario(bad, 5)
    expect('error' in result && result.error, String(bad)).toBe('scenario: must be an object')
  }
})

test('must_handle has nothing to point at when the problem lists no lines', () => {
  expect(errorFor(() => { /* the example already points at lines 0 and 2 */ }, 0)).toBe(
    'checks[0].must_handle: the problem has no requirement lines',
  )
  // Checks that prove no line are fine for such a problem.
  const draft = copy()
  delete draft.checks[0].must_handle
  delete draft.checks[1].must_handle
  expect(scenarioOf(draft, 0).checks[0].must_handle).toBeUndefined()
  // Lines 0 and 2 are fine for a problem with three; line 2 is not for one with two.
  expect(scenarioOf(copy(), 3).checks[1].must_handle).toBe(2)
  expect(errorFor(() => { /* unchanged */ }, 2)).toBe('checks[1].must_handle: must be a whole number 0 to 1')
})

test('the first problem found is the one reported, in the order the fields are listed', () => {
  // The id is read before the label, the label before the rate.
  expect(errorFor(s => { s.flows[0].id = 'BAD'; s.flows[0].label = ''; s.flows[0].rate = [] })).toBe(
    'flows[0].id: must be 1 to 40 characters: a-z, 0-9, - or _',
  )
  // Flows are read before events, so a bad flow outranks a bad event.
  expect(errorFor(s => { s.events[0].kind = 'meteor'; s.flows[1].noise = 9 })).toBe(
    'flows[1].noise: must be 0 to 0.3',
  )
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
