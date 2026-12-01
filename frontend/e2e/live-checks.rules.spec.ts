import { expect, test } from '@playwright/test'
import { toSeconds } from '../lib/live/clock'
import { checkDetail, eventSpan, inNumber, judge } from '../lib/live/checks'
import { runDay } from '../lib/live/engine'
import type { Check, CheckVerdict, DesignGraph, LiveEvent, RunResult, Sample } from '../lib/live/types'
import { graph, notFinite, plain, read, scenario, write } from './live-test-kit'

/**
 * Checks and the first part to give way (spec 6.5, 10) on `lib/live/` itself. `judge` is tried on
 * hand-made samples, so each rule is stated in the numbers it reads; `runDay` is then asked for
 * the same verdicts, the name of the part that gave way first, and how long a heavy day takes.
 * Pure, with no `page`. Builders are in `live-test-kit.ts`.
 */

// ------------------------------------------------------------------------------------ builders

const START = toSeconds('11:00')
type FlowSample = Sample['flows'][string]
type Totals = RunResult['totals'][string]

function flowSample(over: Partial<FlowSample> = {}): FlowSample {
  return {
    rps: 100, p99_ms: 100, fail_share: 0, delay_s: 0, stale_share: 0,
    requests: 1000, lost: 0, repeats: 0, duplicates: 0, ...over,
  }
}

/** Samples every 10 s for `minutes` from `from`; `bits(t)` says what is different at a second. */
function series(minutes: number, bits: (t: number) => Partial<FlowSample> = () => ({}), from = START): Sample[] {
  const out: Sample[] = []
  for (let t = from; t < from + minutes * 60; t += 10) out.push({ t, flows: { f: flowSample(bits(t)) }, parts: {} })
  return out
}

/** The seconds of the given minutes (counted from 11:00) of a two-hour series. */
function inMinutes(...minutes: number[]): (t: number) => boolean {
  return t => minutes.indexOf(Math.floor((t - START) / 60)) >= 0
}

function totals(over: Partial<Totals> = {}): RunResult['totals'] {
  return { f: { requests: 0, failed: 0, lost: 0, rejected: 0, duplicates: 0, stale: 0, repeats: 0, ...over } }
}

function event(over: Partial<LiveEvent> & Pick<LiveEvent, 'id' | 'at' | 'kind'>): LiveEvent {
  return { for_s: 60, label: `Event ${over.id}`, ...over }
}

function check(over: Partial<Check> & Pick<Check, 'kind'>): Check {
  return { id: 'c', label: 'A check', flow: 'f', ...over }
}

interface Options {
  totals?: RunResult['totals']
  cost?: number
  events?: LiveEvent[]
  spans?: Record<string, [number, number]>
  warmup?: number
  /** The scenario's window; two hours from 11:00 unless a test needs a longer day. */
  window?: [string, string]
}

/** One check judged over two hours of one flow. */
function verdictOf(c: Check, samples: Sample[], options: Options = {}): CheckVerdict {
  const sc = scenario({
    window: options.window ?? ['11:00', '13:00'],
    flows: [read('f', [['11:00', 100]])],
    checks: [c],
    events: options.events ?? [],
    ...(options.warmup === undefined ? {} : { cache_warmup_s: options.warmup }),
  })
  return judge(sc, samples, options.totals ?? totals(), options.cost ?? 0, options.spans)[0]
}

const latency = (p99_ms: number, over: Partial<Check> = {}) => check({ kind: 'latency', p99_ms, ...over })

// ----------------------------------------------------------------------------------- latency

test.describe('latency', () => {
  test('holds when no minute is over the limit, and says where the worst was', () => {
    const samples = series(120, t => (t === toSeconds('12:04') ? { p99_ms: 165 } : {}))
    const v = verdictOf(latency(800), samples)
    expect(v).toEqual({ id: 'c', held: true, worst_at: toSeconds('12:04'), worst_value: 165, from: null, to: null, of: null })
  })

  test('breaks from the first second over the limit to the last, with the worst moment', () => {
    const samples = series(120, t => {
      if (t < toSeconds('11:26') || t >= toSeconds('11:47')) return {}
      return { p99_ms: t === toSeconds('11:40') ? 3100 : 2400 }
    })
    const v = verdictOf(latency(800), samples)
    expect(v.held).toBe(false)
    expect(v.from).toBe(toSeconds('11:26'))
    expect(v.to).toBe(toSeconds('11:47'))
    expect(v.worst_value).toBe(3100)
    expect(v.worst_at).toBe(toSeconds('11:40'))
    expect(v.of).toBeNull()
  })

  test('the limit itself is fine: only over it counts', () => {
    expect(verdictOf(latency(800), series(120, () => ({ p99_ms: 800 }))).held).toBe(true)
    expect(verdictOf(latency(800), series(120, () => ({ p99_ms: 800.5 }))).held).toBe(false)
  })

  test('of_window 0.99 lets one bad minute in 120 pass and two fail', () => {
    const one = verdictOf(latency(800), series(120, t => (inMinutes(30)(t) ? { p99_ms: 900 } : {})))
    expect(one.held).toBe(true)
    expect(one.from).toBeNull()
    expect(one.to).toBeNull()
    expect(one.worst_value).toBe(900)
    expect(one.worst_at).toBe(START + 30 * 60)

    const two = verdictOf(latency(800), series(120, t => (inMinutes(30, 31)(t) ? { p99_ms: 900 } : {})))
    expect(two.held).toBe(false)
    expect(two.from).toBe(START + 30 * 60)
    expect(two.to).toBe(START + 32 * 60)

    const apart = verdictOf(latency(800), series(120, t => (inMinutes(10, 90)(t) ? { p99_ms: 900 } : {})))
    expect(apart.held).toBe(false)
    expect(apart.from).toBe(START + 10 * 60)
    expect(apart.to).toBe(START + 91 * 60)
  })

  test('one slow sample makes its whole minute a bad minute, and no more', () => {
    const blip = series(120, t => (t === START + 30 * 60 + 20 ? { p99_ms: 900 } : {}))
    expect(verdictOf(latency(800), blip).held).toBe(true)
    // Two blips in two minutes are two bad minutes; two in one minute are still one.
    const twoMinutes = series(120, t => (t === START + 30 * 60 + 20 || t === START + 40 * 60 ? { p99_ms: 900 } : {}))
    expect(verdictOf(latency(800), twoMinutes).held).toBe(false)
    const sameMinute = series(120, t => (t === START + 30 * 60 + 20 || t === START + 30 * 60 + 30 ? { p99_ms: 900 } : {}))
    expect(verdictOf(latency(800), sameMinute).held).toBe(true)
  })

  test('of_window is the check\'s own when it states one', () => {
    const bad = (n: number) => series(120, t => (inMinutes(...Array.from({ length: n }, (_, i) => i * 3))(t) ? { p99_ms: 900 } : {}))
    expect(verdictOf(latency(800, { of_window: 1 }), bad(1)).held).toBe(false)
    expect(verdictOf(latency(800, { of_window: 0.9 }), bad(12)).held).toBe(true)
    expect(verdictOf(latency(800, { of_window: 0.9 }), bad(13)).held).toBe(false)
    expect(verdictOf(latency(800, { of_window: 0 }), bad(40)).held).toBe(true)
  })

  test('seconds with no requests are not judged, and a flow that never sent has nothing to judge', () => {
    const idle = series(120, t => (inMinutes(30, 31, 32)(t) ? { rps: 0, p99_ms: 9000 } : {}))
    expect(verdictOf(latency(800), idle).held).toBe(true)
    const never = verdictOf(latency(800), series(120, () => ({ rps: 0, p99_ms: 9000 })))
    expect(never).toEqual({ id: 'c', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: null })
  })

  test('a second in which every request failed breaks it, whatever the p99 says', () => {
    const none = series(120, t => (inMinutes(30, 31)(t) ? { p99_ms: 0, fail_share: 1 } : {}))
    const v = verdictOf(latency(800), none)
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(0)
    expect(v.worst_at).toBe(START + 30 * 60)
    expect(checkDetail(latency(800), v)).toBe('11:30 to 11:32. No request was answered')
  })

  // A second that nobody answered ranks worst, with a p99 of 0 of its own. A check that forgives
  // that minute (of_window) is held, and its worst value is the worst real one.
  const nobody = inMinutes(30)
  const forgiven = (t: number) => (nobody(t) ? { p99_ms: 0, fail_share: 1 } : t === toSeconds('12:04') ? { p99_ms: 165 } : {})

  test('a held check that forgave a minute nobody was answered in names the worst real p99, not 0 ms', () => {
    const v = verdictOf(latency(800), series(120, forgiven))
    expect(v).toEqual({ id: 'c', held: true, worst_at: toSeconds('12:04'), worst_value: 165, from: null, to: null, of: null })
    expect(checkDetail(latency(800), v)).toBe('Worst p99 165 ms, at 12:04')
  })

  test('a check that broke on slow minutes does not hide the worst one behind a forgiven minute nobody was answered in', () => {
    const slow = inMinutes(40, 41)
    const v = verdictOf(latency(800), series(120, t => (nobody(t) ? { p99_ms: 0, fail_share: 1 } : slow(t) ? { p99_ms: t === toSeconds('11:41') + 20 ? 3100 : 900 } : {})))
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(3100)
    expect(v.worst_at).toBe(toSeconds('11:41') + 20)
    expect(checkDetail(latency(800), v)).toBe('11:30 to 11:42. Worst p99 3,100 ms, at 11:41')
  })

  test('a check that broke because of the minute nobody was answered in still says so', () => {
    // One slow minute alone is let through (1 in 120); with the minute nobody was answered in, it is two.
    const slow = inMinutes(40)
    const bits = (t: number) => (nobody(t) ? { p99_ms: 0, fail_share: 1 } : slow(t) ? { p99_ms: 900 } : {})
    const v = verdictOf(latency(800), series(120, bits))
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(0)
    expect(v.worst_at).toBe(START + 30 * 60)
    expect(checkDetail(latency(800), v)).toBe('11:30 to 11:41. No request was answered')
  })

  test('to is where the last breaking sample ends, so a break that runs to 12:12 reads "to 12:12"', () => {
    const samples = series(120, t => (t >= toSeconds('11:26') && t < toSeconds('12:12') ? { p99_ms: 2400 } : {}))
    const v = verdictOf(latency(800), samples)
    expect(v.from).toBe(toSeconds('11:26'))
    expect(v.to).toBe(toSeconds('12:12'))
    expect(checkDetail(latency(800), v)).toBe('11:26 to 12:12. Worst p99 2,400 ms, at 11:26')
  })

  test('a break that runs to the end of the window ends there, and never past it', () => {
    const tail = series(120, t => (t >= toSeconds('12:30') ? { p99_ms: 2400 } : {}))
    expect(verdictOf(latency(800), tail).to).toBe(toSeconds('13:00'))
    // Samples beyond the window's end (the engine makes none) do not stretch the break past it.
    const beyond = series(130, t => (t >= toSeconds('12:30') ? { p99_ms: 2400 } : {}))
    expect(verdictOf(latency(800), beyond).to).toBe(toSeconds('13:00'))
  })
})

// --------------------------------------------------------------------------------------- during

test.describe('during', () => {
  const db = event({ id: 'db', at: '11:30', kind: 'db_down', for_s: 240 })
  const over = (when: (t: number) => boolean) => series(120, t => (when(t) ? { p99_ms: 900 } : {}))

  test('narrows the judging to the event\'s span, which ends where the event does', () => {
    const during = latency(800, { during: 'db' })
    const before = verdictOf(during, over(t => t >= toSeconds('11:20') && t < toSeconds('11:28')), { events: [db] })
    expect(before.held).toBe(true)
    expect(before.worst_value).toBe(100)

    const inside = verdictOf(during, over(t => t >= toSeconds('11:31') && t < toSeconds('11:32')), { events: [db] })
    expect(inside.held).toBe(false)
    expect(inside.from).toBe(toSeconds('11:31'))
    expect(inside.to).toBe(toSeconds('11:32'))

    // 11:34:00 is the first second after four minutes; the sample at 11:33:50 is the last inside.
    const after = verdictOf(during, over(t => t >= toSeconds('11:34')), { events: [db] })
    expect(after.held).toBe(true)
    const last = verdictOf(during, over(t => t === toSeconds('11:34') - 10), { events: [db] })
    expect(last.held).toBe(false)

    // The same slow minutes judged over the whole day are a pass; the event's four minutes are not.
    const whole = verdictOf(latency(800), over(t => t >= toSeconds('11:31') && t < toSeconds('11:32')), { events: [db] })
    expect(whole.held).toBe(true)
  })

  test('of_window counts the minutes of the span: one bad minute in four fails', () => {
    const v = verdictOf(latency(800, { during: 'db' }), over(inMinutes(31)), { events: [db] })
    expect(v.held).toBe(false)
  })

  test('a span the engine resolved wins over the one the scenario states', () => {
    const during = latency(800, { during: 'db' })
    const slow = over(t => t >= toSeconds('11:31') && t < toSeconds('11:32'))
    expect(verdictOf(during, slow, { events: [db] }).held).toBe(false)
    // With a standby the database is back after 30 s.
    expect(verdictOf(during, slow, { events: [db], spans: { db: [toSeconds('11:30'), toSeconds('11:30') + 30] } }).held).toBe(true)
  })

  test('a kill lasts 120 s and a flush lasts the warm-up, whatever for_s says', () => {
    const kill = event({ id: 'k', at: '11:30', kind: 'kill', target: 'service', for_s: 20 })
    expect(eventSpan(kill, 300)).toEqual([toSeconds('11:30'), toSeconds('11:30') + 120])
    const flush = event({ id: 'fl', at: '11:30', kind: 'cache_flush', for_s: 10 })
    expect(eventSpan(flush, 300)).toEqual([toSeconds('11:30'), toSeconds('11:35')])
    expect(eventSpan(flush, 900)).toEqual([toSeconds('11:30'), toSeconds('11:45')])
    expect(eventSpan(db, 300)).toEqual([toSeconds('11:30'), toSeconds('11:34')])

    const at100 = over(t => t === toSeconds('11:30') + 100)
    expect(verdictOf(latency(800, { during: 'k' }), at100, { events: [kill] }).held).toBe(false)
    const at130 = over(t => t === toSeconds('11:30') + 130)
    expect(verdictOf(latency(800, { during: 'k' }), at130, { events: [kill] }).held).toBe(true)
    // The scenario's own warm-up is the flush's span.
    const at250 = over(t => t >= toSeconds('11:30') + 250 && t < toSeconds('11:30') + 270)
    expect(verdictOf(latency(800, { during: 'fl' }), at250, { events: [flush] }).held).toBe(false)
    expect(verdictOf(latency(800, { during: 'fl' }), at250, { events: [flush], warmup: 120 }).held).toBe(true)
  })

  test('an event with no samples inside it leaves nothing to judge, and that holds', () => {
    const late = event({ id: 'late', at: '13:30', kind: 'spike', flow: 'f', factor: 2 })
    const v = verdictOf(latency(800, { during: 'late' }), series(120, () => ({ p99_ms: 9000 })), { events: [late] })
    expect(v).toEqual({ id: 'c', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: null })
  })
})

// ------------------------------------------------------------------------- errors, fresh, delay

test.describe('errors and fresh', () => {
  const errors = (max_share: number, over: Partial<Check> = {}) => check({ kind: 'errors', max_share, ...over })
  const fresh = (max_share: number, over: Partial<Check> = {}) => check({ kind: 'fresh', max_share, ...over })

  test('errors hold while the share failing stays at or under the limit, as a share of 0 to 1', () => {
    const v = verdictOf(errors(0.01), series(120, t => (t === toSeconds('11:40') ? { fail_share: 0.01 } : { fail_share: 0.002 })))
    expect(v.held).toBe(true)
    expect(v.worst_value).toBe(0.01)
    expect(v.worst_at).toBe(toSeconds('11:40'))
    expect(v.from).toBeNull()
  })

  test('one second over the limit breaks it, unless the check forgives some minutes', () => {
    const blip = series(120, t => (t === toSeconds('11:40') ? { fail_share: 0.3 } : {}))
    const v = verdictOf(errors(0.01), blip)
    expect(v.held).toBe(false)
    expect(v.from).toBe(toSeconds('11:40'))
    expect(v.to).toBe(toSeconds('11:40') + 10)
    expect(v.worst_value).toBe(0.3)
    expect(verdictOf(errors(0.01, { of_window: 0.99 }), blip).held).toBe(true)
  })

  test('seconds with no requests have no share to judge', () => {
    const v = verdictOf(errors(0.01), series(120, t => (t === toSeconds('11:40') ? { rps: 0, fail_share: 1 } : {})))
    expect(v.held).toBe(true)
  })

  test('fresh reads the share of reads that are stale in the same way', () => {
    const ok = verdictOf(fresh(0.05), series(120, () => ({ stale_share: 0.04 })))
    expect(ok.held).toBe(true)
    expect(ok.worst_value).toBe(0.04)
    const stale = series(120, t => (t >= toSeconds('12:00') && t < toSeconds('12:05') ? { stale_share: 0.5 } : {}))
    const v = verdictOf(fresh(0.05), stale)
    expect(v.held).toBe(false)
    expect(v.from).toBe(toSeconds('12:00'))
    expect(v.to).toBe(toSeconds('12:05'))
    expect(v.worst_value).toBe(0.5)
  })
})

test.describe('delay', () => {
  const delay = (within_s: number, over: Partial<Check> = {}) => check({ kind: 'delay', within_s, ...over })

  test('breaks from 12:26 to 13:12 when the work runs behind, with the worst moment in seconds', () => {
    const samples = series(150, t => {
      if (t < toSeconds('12:26') || t >= toSeconds('13:12')) return {}
      return { delay_s: t === toSeconds('12:54') ? 319 : 200 }
    })
    const v = verdictOf(delay(120), samples, { window: ['11:00', '13:30'] })
    expect(v).toEqual({
      id: 'c', held: false, worst_at: toSeconds('12:54'), worst_value: 319,
      from: toSeconds('12:26'), to: toSeconds('13:12'), of: null,
    })
  })

  test('is judged over minutes like latency: one bad minute in 120 is let through', () => {
    const v = verdictOf(delay(120), series(120, t => (inMinutes(50)(t) ? { delay_s: 400 } : {})))
    expect(v.held).toBe(true)
    expect(v.worst_value).toBe(400)
  })

  test('a second in which every request failed breaks it', () => {
    const v = verdictOf(delay(120), series(120, t => (inMinutes(5, 6)(t) ? { delay_s: 0, fail_share: 1 } : {})))
    expect(v.held).toBe(false)
    expect(checkDetail(delay(120), v)).toBe('11:05 to 11:07. No request was answered')
  })

  test('a held check that forgave a minute nobody was answered in names the worst real delay, not 0 s', () => {
    const v = verdictOf(delay(120), series(120, t => (inMinutes(5)(t) ? { delay_s: 0, fail_share: 1 } : t === toSeconds('12:04') ? { delay_s: 38 } : {})))
    expect(v.held).toBe(true)
    expect(v.worst_value).toBe(38)
    expect(v.worst_at).toBe(toSeconds('12:04'))
    expect(checkDetail(delay(120), v)).toBe('Worst 38 s behind, at 12:04')
  })
})

// -------------------------------------------------------------------------------------- stored

test.describe('stored', () => {
  const stored = (over: Partial<Check> = {}) => check({ kind: 'stored', ...over })

  test('holds when nothing was lost and little was refused, and says out of how many writes', () => {
    const v = verdictOf(stored(), series(120, () => ({ fail_share: 0.005 })), { totals: totals({ requests: 12400 }) })
    expect(v).toEqual({ id: 'c', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: 12400 })
  })

  test('breaks on one lost write', () => {
    const v = verdictOf(stored(), series(120), { totals: totals({ requests: 12400, lost: 1 }) })
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(1)
    expect(v.of).toBe(12400)
  })

  test('half a write is not a write: a loss that rounds to none holds', () => {
    const samples = series(120, t => (t === toSeconds('11:30') ? { lost: 0.3 } : {}))
    expect(verdictOf(stored(), samples, { totals: totals({ requests: 12400, lost: 0 }) }).held).toBe(true)
    const during = stored({ during: 'q' })
    const q = event({ id: 'q', at: '11:29', kind: 'queue_down', for_s: 120 })
    expect(verdictOf(during, samples, { events: [q] }).held).toBe(true)
  })

  test('says when the writes were lost, and which moment lost the most', () => {
    const samples = series(120, t => {
      if (t === toSeconds('11:30')) return { lost: 5 }
      if (t === toSeconds('11:30') + 30) return { lost: 9 }
      if (t === toSeconds('11:31')) return { lost: 2 }
      return {}
    })
    const v = verdictOf(stored(), samples, { totals: totals({ requests: 12400, lost: 16 }) })
    expect(v).toEqual({
      id: 'c', held: false, worst_at: toSeconds('11:30') + 30, worst_value: 16,
      from: toSeconds('11:30'), to: toSeconds('11:31') + 10, of: 12400,
    })
  })

  test('breaks when more than max_share of the writes were refused, which is 1% unless the check says', () => {
    const refused = series(120, t => (inMinutes(40)(t) ? { fail_share: 0.05 } : {}))
    const v = verdictOf(stored(), refused, { totals: totals({ requests: 12400 }) })
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(0)
    expect(v.worst_at).toBe(START + 40 * 60)
    expect(v.from).toBe(START + 40 * 60)
    expect(v.to).toBe(START + 41 * 60)
    expect(verdictOf(stored({ max_share: 0.1 }), refused, { totals: totals({ requests: 12400 }) }).held).toBe(true)
    expect(verdictOf(stored({ max_share: 0.04 }), refused, { totals: totals({ requests: 12400 }) }).held).toBe(false)
    const exactly = series(120, () => ({ fail_share: 0.01 }))
    expect(verdictOf(stored(), exactly, { totals: totals({ requests: 12400 }) }).held).toBe(true)
  })

  test('during an event it counts only what that event\'s span lost and wrote, and `of` is never below the loss', () => {
    const q = event({ id: 'q', at: '11:30', kind: 'queue_down', for_s: 120 })
    const samples = series(120, t => {
      if (t === toSeconds('11:20')) return { lost: 5 }
      if (t === toSeconds('11:31')) return { lost: 3, requests: 40 }
      return {}
    })
    const v = verdictOf(stored({ during: 'q' }), samples, { events: [q], totals: totals({ requests: 99999, lost: 8 }) })
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(3)
    expect(v.from).toBe(toSeconds('11:31'))
    expect(v.to).toBe(toSeconds('11:31') + 10)
    // 12 samples of 1,000 writes (one of 40) in the span: 11,040 writes.
    expect(v.of).toBe(11 * 1000 + 40)
    const small = series(120, t => (t === toSeconds('11:31') ? { lost: 30, requests: 4 } : { requests: 0 }))
    const clamped = verdictOf(stored({ during: 'q' }), small, { events: [q] })
    expect(clamped.worst_value).toBe(30)
    expect(clamped.of).toBe(30)
  })
})

// ---------------------------------------------------------------------------------- duplicates

test.describe('duplicates', () => {
  const duplicates = (over: Partial<Check> = {}) => check({ kind: 'duplicates', ...over })

  test('holds with none, out of the repeats that could have been applied twice', () => {
    const v = verdictOf(duplicates(), series(120), { totals: totals({ repeats: 1840 }) })
    expect(v).toEqual({ id: 'c', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: 1840 })
  })

  test('breaks on one, with where they happened', () => {
    const samples = series(120, t => (t === toSeconds('12:10') ? { duplicates: 4 } : t === toSeconds('12:11') ? { duplicates: 2 } : {}))
    const v = verdictOf(duplicates(), samples, { totals: totals({ repeats: 1840, duplicates: 6 }) })
    expect(v).toEqual({
      id: 'c', held: false, worst_at: toSeconds('12:10'), worst_value: 6,
      from: toSeconds('12:10'), to: toSeconds('12:11') + 10, of: 1840,
    })
  })

  test('during an event it counts that span\'s duplicates and repeats', () => {
    const db = event({ id: 'db', at: '11:30', kind: 'db_down', for_s: 240 })
    const samples = series(120, t => {
      if (t === toSeconds('11:10')) return { duplicates: 7, repeats: 20 }
      if (t === toSeconds('11:31')) return { duplicates: 2, repeats: 30 }
      return {}
    })
    const v = verdictOf(duplicates({ during: 'db' }), samples, { events: [db], totals: totals({ duplicates: 9, repeats: 50 }) })
    expect(v.worst_value).toBe(2)
    expect(v.of).toBe(30)
    expect(v.held).toBe(false)
  })
})

// ----------------------------------------------------------------------------------------- budget

test.describe('budget', () => {
  const budget = check({ kind: 'budget', inr: 60000, flow: undefined })

  test('breaks at one rupee over, and holds at the budget itself', () => {
    expect(verdictOf(budget, series(1), { cost: 60000 })).toEqual({
      id: 'c', held: true, worst_at: null, worst_value: 60000, from: null, to: null, of: null,
    })
    const over = verdictOf(budget, series(1), { cost: 60001 })
    expect(over.held).toBe(false)
    expect(over.worst_value).toBe(60001)
    expect(verdictOf(budget, series(1), { cost: 60000.4 }).held).toBe(true)
    expect(verdictOf(budget, series(1), { cost: 60000.6 }).held).toBe(false)
  })
})

// ------------------------------------------------------------------------------ the whole verdict

test.describe('judge', () => {
  test('answers in the order of the scenario\'s checks, one verdict each, none with a number that is not a number', () => {
    const sc = scenario({
      window: ['11:00', '13:00'],
      flows: [read('f', [['11:00', 100]])],
      checks: [
        { id: 'z', kind: 'budget', inr: 100, label: 'Budget' },
        { id: 'a', kind: 'latency', flow: 'f', p99_ms: 800, label: 'Fast' },
        { id: 'm', kind: 'errors', flow: 'f', max_share: 0.01, label: 'Few errors' },
      ],
    })
    const out = judge(sc, series(120), totals(), 90)
    expect(out.map(v => v.id)).toEqual(['z', 'a', 'm'])
    expect(notFinite(out)).toEqual([])
  })

  test('a check on a flow the samples do not carry has nothing to judge', () => {
    const v = verdictOf(latency(800, { flow: 'nobody' }), series(120))
    expect(v.held).toBe(true)
    expect(v.worst_at).toBeNull()
  })
})

// ---------------------------------------------------------------------------------- checkDetail

test.describe('checkDetail', () => {
  const verdict = (over: Partial<CheckVerdict>): CheckVerdict => ({
    id: 'c', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: null, ...over,
  })

  test('a held latency names the worst moment', () => {
    const v = verdict({ worst_at: toSeconds('12:04'), worst_value: 165 })
    expect(checkDetail(latency(800), v)).toBe('Worst p99 165 ms, at 12:04')
  })

  test('a latency that broke says when, and groups thousands the Indian way', () => {
    const v = verdict({ held: false, from: toSeconds('11:26'), to: toSeconds('11:47'), worst_at: toSeconds('11:40'), worst_value: 2431.4 })
    expect(checkDetail(latency(800), v)).toBe('11:26 to 11:47. Worst p99 2,431 ms, at 11:40')
    const huge = verdict({ held: false, from: toSeconds('11:26'), to: toSeconds('11:47'), worst_at: toSeconds('11:40'), worst_value: 1234567 })
    expect(checkDetail(latency(800), huge)).toBe('11:26 to 11:47. Worst p99 12,34,567 ms, at 11:40')
  })

  test('a break inside one minute says only the minute', () => {
    const v = verdict({ held: false, from: toSeconds('11:26'), to: toSeconds('11:26') + 20, worst_at: toSeconds('11:26'), worst_value: 2000 })
    expect(checkDetail(latency(800), v)).toBe('At 11:26. Worst p99 2,000 ms, at 11:26')
  })

  test('a delay that broke says how far behind', () => {
    const v = verdict({ held: false, from: toSeconds('12:26'), to: toSeconds('13:12'), worst_at: toSeconds('12:54'), worst_value: 319 })
    expect(checkDetail(check({ kind: 'delay', within_s: 120 }), v)).toBe('12:26 to 13:12. Worst 5 min 19 s behind, at 12:54')
    const held = verdict({ worst_at: toSeconds('12:54'), worst_value: 38 })
    expect(checkDetail(check({ kind: 'delay', within_s: 120 }), held)).toBe('Worst 38 s behind, at 12:54')
  })

  test('errors and fresh say the share as a percentage', () => {
    const errors = check({ kind: 'errors', max_share: 0.01 })
    expect(checkDetail(errors, verdict({ worst_at: toSeconds('12:54'), worst_value: 0.004 }))).toBe('Worst 0.4% of requests failed, at 12:54')
    expect(checkDetail(errors, verdict({ worst_at: toSeconds('12:54'), worst_value: 0 }))).toBe('No request failed')
    expect(checkDetail(errors, verdict({ held: false, from: toSeconds('12:00'), to: toSeconds('12:05'), worst_at: toSeconds('12:02'), worst_value: 0.126 })))
      .toBe('12:00 to 12:05. Worst 13% of requests failed, at 12:02')
    expect(checkDetail(errors, verdict({ held: false, from: toSeconds('12:00'), to: toSeconds('12:05'), worst_at: toSeconds('12:02'), worst_value: 0.035 })))
      .toBe('12:00 to 12:05. Worst 3.5% of requests failed, at 12:02')
    const fresh = check({ kind: 'fresh', max_share: 0.05 })
    expect(checkDetail(fresh, verdict({ worst_at: toSeconds('12:54'), worst_value: 0.02 }))).toBe('Worst 2% of reads stale, at 12:54')
    expect(checkDetail(fresh, verdict({ worst_at: toSeconds('12:54'), worst_value: 0 }))).toBe('No read was stale')
  })

  test('stored says how many writes were lost out of how many, or that some were refused', () => {
    const stored = check({ kind: 'stored' })
    expect(checkDetail(stored, verdict({ of: 12400 }))).toBe('None of 12,400 writes lost')
    expect(checkDetail(stored, verdict({ held: false, from: toSeconds('11:30'), to: toSeconds('11:31'), worst_at: toSeconds('11:30'), worst_value: 37, of: 12400 })))
      .toBe('11:30 to 11:31. 37 of 12,400 writes lost')
    expect(checkDetail(stored, verdict({ held: false, from: toSeconds('11:30'), to: toSeconds('11:31'), worst_at: toSeconds('11:30'), worst_value: 0, of: 12400 })))
      .toBe('11:30 to 11:31. None of 12,400 writes lost, but some were refused')
    expect(checkDetail(stored, verdict({ held: false, worst_value: 1, of: 1 }))).toBe('1 of 1 write lost')
    expect(checkDetail(stored, verdict({ of: 0 }))).toBe('No writes in this span')
  })

  test('duplicates says how many repeats were applied twice', () => {
    const dup = check({ kind: 'duplicates' })
    expect(checkDetail(dup, verdict({ of: 1840 }))).toBe('0 of 1,840 repeats applied twice')
    expect(checkDetail(dup, verdict({ held: false, from: toSeconds('12:10'), to: toSeconds('12:11'), worst_value: 12, of: 1840 })))
      .toBe('12:10 to 12:11. 12 of 1,840 repeats applied twice')
    expect(checkDetail(dup, verdict({ of: 1 }))).toBe('0 of 1 repeat applied twice')
    expect(checkDetail(dup, verdict({ of: 0 }))).toBe('No repeats reached the write')
  })

  test('budget is the cost, and how far over when it broke', () => {
    const budget = check({ kind: 'budget', inr: 60000 })
    expect(checkDetail(budget, verdict({ worst_value: 31650 }))).toBe('₹31,650')
    expect(checkDetail(budget, verdict({ held: false, worst_value: 1261650 }))).toBe('₹12,61,650, ₹12,01,650 over')
  })

  test('nothing to judge says so', () => {
    expect(checkDetail(latency(800), verdict({}))).toBe('No requests to judge')
    expect(checkDetail(check({ kind: 'errors', max_share: 0.01 }), verdict({}))).toBe('No requests to judge')
  })

  test('the Indian grouping of a number matches the platform\'s en-IN', () => {
    for (const n of [0, 7, 999, 1000, 1840, 31650, 99999, 100000, 1234567, 123456789, 40000000]) {
      expect(inNumber(n)).toBe(n.toLocaleString('en-IN'))
    }
    expect(inNumber(1840.4)).toBe('1,840')
    expect(inNumber(-31650)).toBe('-31,650')
  })
})

// ---------------------------------------------------------------------------- through the engine

/** Users -> service -> queue -> worker -> database. */
function queued(queueKnobs = {}, workerKnobs = {}): DesignGraph {
  return graph(
    [
      ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', queueKnobs], ['d-w', 'worker', workerKnobs],
      ['e-db', 'database'],
    ],
    [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db']],
  )
}

test.describe('runDay judges the checks', () => {
  const checks = (cost: number): Check[] => [
    { id: 'fast', kind: 'latency', flow: 'f', p99_ms: 800, label: 'Fast' },
    { id: 'few', kind: 'errors', flow: 'f', max_share: 0.01, label: 'Few errors' },
    { id: 'cost', kind: 'budget', inr: cost, label: 'Cheap' },
  ]

  test('a calm day holds every check, the budget one by the cost the run reports', () => {
    const calm = scenario({ window: ['11:00', '12:00'], flows: [read('f', [['11:00', 100]])] })
    const cost = runDay(calm, plain()).cost_inr
    const result = runDay({ ...calm, checks: checks(Math.round(cost)) }, plain())
    expect(result.checks.map(c => c.id)).toEqual(['fast', 'few', 'cost'])
    expect(result.checks.every(c => c.held)).toBe(true)
    expect(result.checks[0].worst_at).not.toBeNull()
    expect(result.checks[2].worst_value).toBe(Math.round(cost))
    const dearer = runDay({ ...calm, checks: checks(Math.round(cost) - 1) }, plain())
    expect(dearer.checks.map(c => c.held)).toEqual([true, true, false])
  })

  test('a flow far past what the service can take breaks latency and errors, from where it starts to where it ends', () => {
    const hot = scenario({ window: ['11:00', '12:00'], flows: [read('f', [['11:00', 100], ['11:20', 100], ['11:30', 3000], ['11:40', 100]])] })
    const result = runDay({ ...hot, checks: checks(1e6) }, plain())
    const [fast, few] = result.checks
    expect(fast.held).toBe(false)
    expect(few.held).toBe(false)
    for (const v of [fast, few]) {
      expect(v.from).toBeGreaterThanOrEqual(toSeconds('11:20'))
      expect(v.from).toBeLessThan(toSeconds('11:40'))
      expect(v.to).toBeGreaterThan(v.from as number)
    }
    expect(fast.worst_value).toBeGreaterThan(800)
    expect(result.checks[2].held).toBe(true)
  })

  test('a break that runs to the end of the day ends at the end of the window', () => {
    const hot = scenario({ window: ['11:00', '12:00'], flows: [read('f', [['11:00', 100], ['11:30', 3000]])] })
    const [fast] = runDay({ ...hot, checks: checks(1e6) }, plain()).checks
    expect(fast.held).toBe(false)
    expect(fast.to).toBe(toSeconds('12:00'))
    expect(checkDetail(checks(1e6)[0], fast)).toMatch(/^\d\d:\d\d to 12:00\. Worst p99 /)
  })

  test('a check during an event judges only the event: the spike hurts, the quiet event does not', () => {
    const sc = scenario({
      window: ['11:00', '12:00'],
      flows: [read('f', [['11:00', 100]])],
      events: [
        event({ id: 'quiet', at: '11:05', kind: 'spike', flow: 'f', factor: 1, for_s: 300 }),
        event({ id: 'rush', at: '11:30', kind: 'spike', flow: 'f', factor: 12, for_s: 600 }),
      ],
      checks: [
        { id: 'a', kind: 'latency', flow: 'f', p99_ms: 800, label: 'Quiet', during: 'quiet' },
        { id: 'b', kind: 'latency', flow: 'f', p99_ms: 800, label: 'Rush', during: 'rush' },
      ],
    })
    const [quiet, rush] = runDay(sc, plain()).checks
    expect(quiet.held).toBe(true)
    expect(rush.held).toBe(false)
    expect(rush.from).toBeGreaterThanOrEqual(toSeconds('11:30'))
    expect(rush.to).toBeLessThanOrEqual(toSeconds('11:40'))
  })

  test('stored breaks when a non-durable queue goes down with a backlog, from the second it did', () => {
    const w = write('w', [['11:00', 150]], { must_store: true })
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [w],
      events: [event({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 })],
      checks: [
        { id: 'whole', kind: 'stored', flow: 'w', label: 'Kept' },
        { id: 'during', kind: 'stored', flow: 'w', label: 'Kept while it is down', during: 'qd' },
      ],
    })
    const result = runDay(sc, queued({ durable: false }))
    const [whole, during] = result.checks
    expect(result.totals.w.lost).toBeGreaterThan(20000)
    expect(whole.held).toBe(false)
    expect(whole.worst_value).toBe(result.totals.w.lost)
    expect(whole.of).toBe(result.totals.w.requests)
    expect(whole.from).toBe(toSeconds('11:10'))
    expect(during.held).toBe(false)
    expect(during.from).toBe(toSeconds('11:10'))
    expect(during.worst_value).toBeGreaterThan(20000)
    expect(during.of as number).toBeGreaterThanOrEqual(during.worst_value)
    // A durable queue loses nothing, but a queue that is down turns writes away, and that breaks it too.
    const durable = runDay(sc, queued({ durable: true }))
    expect(durable.totals.w.lost).toBe(0)
    expect(durable.checks[0].held).toBe(false)
    expect(durable.checks[0].worst_value).toBe(0)
    expect(checkDetail(sc.checks[0], durable.checks[0])).toMatch(/but some were refused$/)
  })

  test('duplicates: repeats reach the database twice without dedupe, and dedupe turns them into "0 of N"', () => {
    const pay = write('pay', [['11:00', 100]], { effect: 'money', repeat_share: 0.1 })
    const sc = scenario({
      window: ['11:00', '12:00'],
      flows: [pay],
      checks: [{ id: 'once', kind: 'duplicates', flow: 'pay', label: 'Once' }],
    })
    const loose = runDay(sc, plain())
    const [v] = loose.checks
    expect(v.held).toBe(false)
    expect(v.worst_value).toBe(loose.totals.pay.duplicates)
    expect(v.of).toBe(loose.totals.pay.repeats)
    // 100 a second, one in ten repeated, over an hour.
    expect(Math.abs((v.worst_value) - 36000)).toBeLessThan(400)
    const deduped = runDay(sc, plain({ dedupe: true }))
    const [d] = deduped.checks
    expect(d.held).toBe(true)
    expect(d.worst_value).toBe(0)
    expect(d.of).toBe(loose.totals.pay.repeats)
    expect(checkDetail(sc.checks[0], d)).toBe(`0 of ${inNumber(d.of as number)} repeats applied twice`)
  })

  test('the samples\' ten-second counts add up to the totals', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [write('w', [['11:00', 150]], { effect: 'money', repeat_share: 0.05, noise: 0.1 })],
      events: [event({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 })],
    })
    const result = runDay(sc, queued({ durable: false }))
    const sum = (pick: (f: Sample['flows'][string]) => number) => result.samples.reduce((n, s) => n + pick(s.flows.w), 0)
    expect(Math.abs(sum(f => f.requests) - result.totals.w.requests)).toBeLessThanOrEqual(1)
    expect(Math.abs(sum(f => f.lost) - result.totals.w.lost)).toBeLessThanOrEqual(1)
    expect(Math.abs(sum(f => f.duplicates) - result.totals.w.duplicates)).toBeLessThanOrEqual(1)
    expect(Math.abs(sum(f => f.repeats) - result.totals.w.repeats)).toBeLessThanOrEqual(1)
    expect(result.totals.w.lost).toBeGreaterThan(0)
    expect(result.totals.w.duplicates).toBeGreaterThan(0)
    expect(result.totals.w.repeats).toBeGreaterThanOrEqual(result.totals.w.duplicates)
  })

  test('verdicts, and everything beside them, are the same on a second run and are real numbers', () => {
    const sc = scenario({
      window: ['11:00', '11:40'],
      flows: [write('w', [['11:00', 150]], { effect: 'money', repeat_share: 0.05, noise: 0.1 })],
      events: [event({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 })],
      checks: [
        { id: 'k', kind: 'stored', flow: 'w', label: 'Kept' },
        { id: 'd', kind: 'duplicates', flow: 'w', label: 'Once', during: 'qd' },
        { id: 'c', kind: 'budget', inr: 20000, label: 'Cheap' },
      ],
    })
    const one = runDay(sc, queued({ durable: false }))
    expect(JSON.stringify(runDay(sc, queued({ durable: false })))).toBe(JSON.stringify(one))
    expect(notFinite(one)).toEqual([])
  })
})

// ------------------------------------------------------------------------ the first to give way

test.describe('the first part to give way', () => {
  const firstOf = (sc: ReturnType<typeof scenario>, design: DesignGraph) => runDay(sc, design).first_to_give_way

  test('a day nothing gives way in has none', () => {
    expect(firstOf(scenario({ flows: [read('f', [['11:00', 100]])] }), plain())).toBeNull()
  })

  test('the worker in a queue design, at the second its backlog began ten seconds of growth', () => {
    // The rate climbs 4 a second from 50 at 11:10:00. The workers take 100: 98 is fine, 102 is not.
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [write('w', [['11:00', 50], ['11:10', 50], ['11:11', 290]])],
    })
    expect(firstOf(sc, queued())).toEqual({ part: 'd-w', reason: 'saturated', at: toSeconds('11:10') + 13 })
  })

  test('a backlog that grew for nine seconds and stopped is not giving way; ten seconds is', () => {
    const burst = (seconds: number) => scenario({
      window: ['11:00', '11:30'],
      flows: [write('w', [['11:00', 50]])],
      events: [event({ id: 'burst', at: '11:10', kind: 'spike', flow: 'w', factor: 3, for_s: seconds })],
    })
    // 150 a second against workers that take 100: the backlog grows for as long as the burst lasts.
    expect(firstOf(burst(9), queued())).toBeNull()
    expect(firstOf(burst(10), queued())).toEqual({ part: 'd-w', reason: 'saturated', at: toSeconds('11:10') })
  })

  test('a queue alone is never named for a backlog, however long it grows', () => {
    const alone = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue']],
      [['a-users', 'b-svc'], ['b-svc', 'c-q']],
    )
    const sc = scenario({ window: ['11:00', '11:20'], flows: [write('w', [['11:00', 50]])] })
    const result = runDay(sc, alone)
    expect(result.samples[result.samples.length - 1].parts['c-q'].backlog).toBeGreaterThan(50 * 1000)
    expect(result.first_to_give_way).toBeNull()
    // The workers are the ones that give way when they cannot keep up.
    const behind = runDay(scenario({ window: ['11:00', '11:20'], flows: [write('w', [['11:00', 150]])] }), queued())
    expect(behind.first_to_give_way?.part).toBe('d-w')
  })

  test('a queue is named when it is over its max backlog (saturated), at the second it first dropped a write', () => {
    const alone = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', { max_backlog: 1000 }]],
      [['a-users', 'b-svc'], ['b-svc', 'c-q']],
    )
    const sc = scenario({ window: ['11:00', '11:20'], flows: [write('w', [['11:00', 50]])] })
    const result = runDay(sc, alone)
    expect(result.totals.w.lost).toBeGreaterThan(0)
    // 50 a second fills 1,000 in 20 seconds; the 21st second has no room.
    expect(result.first_to_give_way).toEqual({ part: 'c-q', reason: 'saturated', at: toSeconds('11:00') + 20 })
  })

  test('a queue that is down is named down, at the second it went down', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [write('w', [['11:00', 50]])],
      events: [event({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 })],
    })
    expect(firstOf(sc, queued())).toEqual({ part: 'c-q', reason: 'down', at: toSeconds('11:10') })
  })

  test('a database that is down is named down; one that nothing was asking is not', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 100]])],
      events: [event({ id: 'db', at: '11:10', kind: 'db_down', for_s: 120 })],
    })
    expect(firstOf(sc, plain())).toEqual({ part: 'c-db', reason: 'down', at: toSeconds('11:10') })
    // A design in which nothing calls a database has none to take down.
    const noDb = graph([['a-users', 'users'], ['b-svc', 'service']], [['a-users', 'b-svc']])
    expect(firstOf(sc, noDb)).toBeNull()
    // One that is drawn but that no arrow leads to is taken down, and nobody was asking it for anything.
    const unused = graph([['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database']], [['a-users', 'b-svc']])
    expect(firstOf(sc, unused)).toBeNull()
  })

  test('two parts down in the same second: the lower element id is named, whichever kind it is', () => {
    const both = scenario({
      window: ['11:00', '11:30'],
      flows: [read('r', [['11:00', 50]]), write('w', [['11:00', 50]])],
      events: [
        event({ id: 'db', at: '11:10', kind: 'db_down', for_s: 120 }),
        event({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 }),
      ],
    })
    // The service asks the database for reads and the queue for writes, so both are asked.
    const named = (database: string, queue: string) => firstOf(both, graph(
      [['a-users', 'users'], ['c-svc', 'service'], [database, 'database'], [queue, 'queue']],
      [['a-users', 'c-svc'], ['c-svc', database], ['c-svc', queue]],
    ))
    expect(named('b-db', 'e-q')).toEqual({ part: 'b-db', reason: 'down', at: toSeconds('11:10') })
    expect(named('e-db', 'b-q')).toEqual({ part: 'b-q', reason: 'down', at: toSeconds('11:10') })
  })

  test('an outside service that was down is named outside_down', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      outside: [{ id: 'brook', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 }],
      flows: [write('w', [['11:00', 20]])],
      events: [event({ id: 'o', at: '11:10', kind: 'outside_down', outside: 'brook', for_s: 300 })],
    })
    const design = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-pay', 'outside', {}, { outside: 'brook' }]],
      [['a-users', 'b-svc'], ['b-svc', 'c-pay']],
    )
    expect(firstOf(sc, design)).toEqual({ part: 'c-pay', reason: 'outside_down', at: toSeconds('11:10') })
  })

  test('a part with no healthy instance left is named down, and one that still has a healthy instance is not', () => {
    const kill = event({ id: 'k', at: '11:10', kind: 'kill', target: 'service' })
    const sc = (instances: number) => ({ sc: scenario({ window: ['11:00', '11:30'], flows: [read('f', [['11:00', 50]])], events: [kill] }), design: plain({ instances }) })
    const one = sc(1)
    expect(firstOf(one.sc, one.design)).toEqual({ part: 'b-svc', reason: 'down', at: toSeconds('11:10') })
    const two = sc(2)
    expect(firstOf(two.sc, two.design)).toBeNull()
  })

  test('two parts that give way in the same second: the lower element id is named', () => {
    const twin = graph(
      [['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-svc2', 'service'], ['c-svc1', 'service'], ['d-db', 'database']],
      [['a-users', 'b-lb'], ['b-lb', 'c-svc1'], ['b-lb', 'c-svc2'], ['c-svc1', 'd-db'], ['c-svc2', 'd-db']],
    )
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 100], ['11:10', 100], ['11:11', 1700]])],
    })
    const first = firstOf(sc, twin)
    expect(first?.part).toBe('c-svc1')
    expect(first?.reason).toBe('saturated')
  })

  test('Users never give way: with nothing to take the traffic, nobody is named', () => {
    const empty = graph([['a-users', 'users']], [])
    expect(firstOf(scenario({ flows: [read('f', [['11:00', 100]])] }), empty)).toBeNull()
  })

  test('a part whose arrivals are mostly retries is a retry storm; without retries the same overload is saturation', () => {
    // The database answers in 200 ms for ten minutes, past the 100 ms the users wait; they retry
    // three times, and the service is asked four times as often as the people asking.
    const sc = (retries: number) => scenario({
      window: ['11:00', '11:40'],
      users: { timeout_ms: 100, retries, retry_after_ms: 100 },
      flows: [read('f', [['11:00', 300]])],
      events: [event({ id: 'slow', at: '11:10', kind: 'slow', target: 'database', factor: 50, for_s: 600 })],
    })
    const storm = firstOf(sc(3), plain())
    expect(storm?.part).toBe('b-svc')
    expect(storm?.reason).toBe('retry_storm')
    expect(storm?.at).toBeGreaterThanOrEqual(toSeconds('11:10'))
    expect(storm?.at).toBeLessThan(toSeconds('11:10') + 30)
    expect(firstOf(sc(0), plain())).toBeNull()
  })

  test('plain overload with no retries at all is saturation', () => {
    const sc = scenario({ window: ['11:00', '11:30'], flows: [read('f', [['11:00', 100], ['11:10', 100], ['11:11', 1500]])] })
    const first = firstOf(sc, plain())
    expect(first?.part).toBe('b-svc')
    expect(first?.reason).toBe('saturated')
  })
})

// -------------------------------------------------------------------------------------- speed

test.describe('speed', () => {
  /** Twenty parts besides Users: a front door, five services, caches, databases, queues, workers and an outside service. */
  function heavy(): DesignGraph {
    return graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-lim', 'rate_limiter'], ['d-lb', 'load_balancer'],
        ['e-svc1', 'service'], ['e-svc2', 'service'], ['e-svc3', 'service', { autoscale_max: 6 }],
        ['e-svc4', 'service', { retries: 2 }], ['e-svc5', 'service', { shed: true }],
        ['f-c1', 'cache', { size_gb: 4 }], ['f-c2', 'cache', { size_gb: 4 }], ['f-c3', 'cache', { size_gb: 4 }],
        ['g-db1', 'database', { size: 'L' }], ['g-db2', 'database', { size: 'L', standby: true }],
        ['h-rep1', 'replica', { count: 2 }], ['h-rep2', 'replica'],
        ['i-q1', 'queue'], ['i-q2', 'queue', { durable: false }],
        ['j-w1', 'worker', { autoscale_max: 6 }], ['j-w2', 'worker'],
        ['k-pay', 'outside', {}, { outside: 'brook' }],
      ],
      [
        ['a-users', 'b-cdn'], ['b-cdn', 'c-lim'], ['c-lim', 'd-lb'],
        ['d-lb', 'e-svc1'], ['d-lb', 'e-svc2'], ['d-lb', 'e-svc3'], ['d-lb', 'e-svc4'], ['d-lb', 'e-svc5'],
        ['e-svc1', 'f-c1'], ['e-svc2', 'f-c1'], ['e-svc3', 'f-c2'], ['e-svc4', 'f-c2'], ['e-svc5', 'f-c3'],
        ['f-c1', 'g-db1'], ['f-c2', 'g-db1'], ['f-c3', 'g-db2'], ['g-db1', 'h-rep1'], ['g-db2', 'h-rep2'],
        ['e-svc1', 'i-q1'], ['e-svc2', 'i-q1'], ['e-svc3', 'i-q1'], ['e-svc4', 'i-q2'], ['e-svc5', 'i-q2'],
        ['i-q1', 'j-w1'], ['i-q2', 'j-w2'], ['j-w1', 'g-db1'], ['j-w2', 'g-db2'], ['j-w2', 'k-pay'],
      ],
    )
  }

  test('a 24-hour day through twenty parts and three flows runs in under a second', () => {
    const sc = scenario({
      window: ['00:00', '23:59'],
      outside: [{ id: 'brook', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 }],
      flows: [
        read('page', [['00:00', 200], ['09:00', 2500], ['13:00', 5000], ['21:00', 800]], { cacheable: true, noise: 0.1, hit_by_gb: [[1, 0.5], [4, 0.85]], fresh_within_s: 30 }),
        read('feed', [['00:00', 100], ['12:00', 1500], ['23:00', 300]], { noise: 0.1 }),
        write('order', [['00:00', 10], ['12:00', 220], ['23:00', 30]], { noise: 0.1, effect: 'money', repeat_share: 0.02, must_store: true }),
      ],
      events: [
        event({ id: 'rush', at: '12:15', kind: 'spike', flow: 'page', factor: 1.5, for_s: 900 }),
        event({ id: 'kill', at: '10:00', kind: 'kill', target: 'service' }),
        event({ id: 'db', at: '14:00', kind: 'db_down', for_s: 240 }),
        event({ id: 'flush', at: '16:00', kind: 'cache_flush', for_s: 60 }),
      ],
      checks: [
        { id: 'fast', kind: 'latency', flow: 'page', p99_ms: 800, label: 'Fast' },
        { id: 'few', kind: 'errors', flow: 'feed', max_share: 0.05, label: 'Few errors' },
        { id: 'kept', kind: 'stored', flow: 'order', during: 'db', label: 'Kept' },
        { id: 'once', kind: 'duplicates', flow: 'order', label: 'Once' },
        { id: 'cost', kind: 'budget', inr: 500000, label: 'Cheap' },
      ],
    })
    const design = heavy()
    // The best of up to three runs: a busy or throttled machine slows one run, not all three. The
    // clock is read here and nowhere in the engine.
    let took = Infinity
    let result: RunResult | null = null
    for (let run = 0; run < 3 && took >= 1000; run += 1) {
      const t0 = performance.now()
      result = runDay(sc, design)
      took = Math.min(took, performance.now() - t0)
    }
    test.info().annotations.push({ type: 'speed', description: `24 h, 21 parts, 3 flows: ${took.toFixed(0)} ms` })
    const last = result as RunResult
    expect(last.checks.length).toBe(5)
    expect(last.warnings).toEqual([])
    expect(notFinite(last)).toEqual([])
    expect(took).toBeLessThan(1000)
  })
})
