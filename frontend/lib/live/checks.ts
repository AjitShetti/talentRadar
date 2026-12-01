import { SAMPLE_EVERY_S, clockOf, durationText, toSeconds } from './clock'
import { DEFAULT_WARMUP_S, KILL_RESTART_S } from './retries'
import type { Check, CheckVerdict, LiveEvent, LiveScenario, RunResult, Sample } from './types'

export { createWatch, firstToGiveWay } from './giveway'
export type { Watch, WatchInputs } from './giveway'

/**
 * The verdicts of a run (spec 6.5) and the text of a check's row (spec 10). Pure, with no DOM and
 * no random numbers; `judge` reads what the engine returned, so it can be run again on a stored
 * run and gives the same answers.
 *
 * ## What is judged, and over what
 *
 * A check is judged over the samples of its flow (ten seconds apart), all of the window or, for a
 * check with `during`, those inside that event's span: from the second the event starts for as
 * long as it lasts, as the engine ran it (a kill is 120 s and a cache flush its warm-up whatever
 * `for_s` says, a database with a standby is back after 30 s). A sample in which the flow had no
 * requests has nothing to say about latency, errors, freshness or delay and is left out. When
 * nothing is left, there is nothing to judge: the check holds, with no worst moment.
 *
 *  - **latency**: a sample is over when its p99 is over `p99_ms`. The window is cut into minutes
 *    of the clock; a minute is bad when any of its samples is over, and the check holds when the
 *    good minutes are at least `of_window` of the minutes judged (0.99 unless set). A sample in
 *    which every request failed is over whatever its p99 says: a design that serves nobody is not
 *    a fast one. `worst_value` is the highest p99, in milliseconds.
 *  - **delay**: the same, with `delay_s` against `within_s`; `worst_value` is in seconds.
 *  - **errors**: a sample is over when the share of the flow's requests that fail for the person
 *    is above `max_share`. The same minutes, but `of_window` is 1 unless set: the share stays at or
 *    under the limit all the time, and a check that wants some bad minutes forgiven says how many.
 *    `worst_value` is the highest share, 0 to 1.
 *  - **fresh**: as errors, with the share of the flow's reads that are stale.
 *  - **stored**: breaks when any write of the flow is lost (a count that rounds to one or more:
 *    half a write is not a write), or when any sample has more than `max_share` of the writes
 *    turned away, which is `STORED_MAX_SHARE` (1%) unless the check says. `worst_value` is the
 *    number lost, `of` the writes of the span (the whole window's come from `totals`, a span's from
 *    the samples' ten-second counts). A span's `of` is never below the loss, because the writes
 *    lost in a span may have arrived before it.
 *  - **duplicates**: breaks when any effect of the flow happened twice. `worst_value` is how many,
 *    `of` how many repeats and retries reached the write and could have: the dedupe case reads
 *    "0 of 1,840".
 *  - **budget**: the cost, to the rupee, against `inr`; it breaks at one rupee over.
 *
 * `worst_at` is the sample of the worst value (the first, when two are as bad); for a count it is
 * the sample that lost or duplicated the most, and it is null when nothing happened. `from` is the
 * start of the first sample that was breaking and `to` the end of the last (its second plus ten,
 * and never past the end of the window, nor of the event's span for a check `during` one), so a
 * break that runs until 13:12:00 reads "to 13:12". Both are null when the check held.
 *
 * The worst value of a latency or delay check is the worst of the seconds somebody was answered in.
 * A second in which nobody was answered has no p99 of its own (it reads 0), so it is the worst only
 * for a check that broke because of such seconds, whose row says "No request was answered"; a
 * check that forgave them, or broke on slow minutes besides, names the worst real value.
 */

/** Share of a flow's minutes that must be good: latency and delay forgive one minute in a hundred. */
const OF_WINDOW_DEFAULT = { latency: 0.99, delay: 0.99, errors: 1, fresh: 1 }

/** How much of a write flow may be turned away before `stored` breaks, when the check does not say. My call. */
export const STORED_MAX_SHARE = 0.01

/** Rounding must not decide a verdict that arithmetic has already settled. */
const SLACK = 1e-9

type FlowSample = Sample['flows'][string]

/** The seconds an event is judged over: `[start, end)`, in seconds of the IST day. */
export type Span = readonly [start: number, end: number]

/** The span of an event as the scenario states it, with the engine's fixed lengths for a kill and a flush. */
export function eventSpan(event: LiveEvent, warmupS: number): Span {
  const start = toSeconds(event.at)
  const length = event.kind === 'kill' ? KILL_RESTART_S : event.kind === 'cache_flush' ? warmupS : event.for_s
  return [start, start + length]
}

// ------------------------------------------------------------------------------------- judging

function own(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key)
}

function flowAt(s: Sample, id: string): FlowSample | undefined {
  return own(s.flows, id) ? s.flows[id] : undefined
}

interface Scan {
  /** The worst value of the seconds somebody was answered in, and where; `null` when there was none. */
  worst: number
  worstAt: number | null
  /** The first sample in which every request failed (only for a scan that looks for one). */
  noAnswerAt: number | null
  /** The first and last sample that was over the limit, or had no answer. */
  from: number | null
  to: number | null
  minutes: number
  /** Minutes with a bad sample, whatever the reason; and those with one over the limit, which are bad without a second nobody was answered in. */
  badMinutes: number
  overMinutes: number
}

/**
 * One measure of one flow over the rows. A row with no requests is skipped. `noAnswer` makes a
 * sample in which every request failed count as over; its value (a p99 of 0, which means nothing)
 * is left out of the worst, and `noAnswerAt` says where it was.
 */
function scan(rows: Sample[], flow: string, read: (f: FlowSample) => number, limit: number, noAnswer: boolean): Scan {
  const out: Scan = { worst: 0, worstAt: null, noAnswerAt: null, from: null, to: null, minutes: 0, badMinutes: 0, overMinutes: 0 }
  let minute = -1
  let minuteBad = false
  let minuteOver = false
  let worstValue = -Infinity
  for (let i = 0; i < rows.length; i += 1) {
    const f = flowAt(rows[i], flow)
    if (f === undefined || !(f.rps > 0)) continue
    const t = rows[i].t
    const m = Math.floor(t / 60)
    if (m !== minute) {
      if (minuteBad) out.badMinutes += 1
      if (minuteOver) out.overMinutes += 1
      minute = m
      minuteBad = false
      minuteOver = false
      out.minutes += 1
    }
    const value = read(f)
    const none = noAnswer && f.fail_share >= 1
    if (none) {
      minuteBad = true
      if (out.noAnswerAt === null) out.noAnswerAt = t
    } else {
      if (value > limit) {
        minuteBad = true
        minuteOver = true
      }
      if (value > worstValue) {
        worstValue = value
        out.worst = value
        out.worstAt = t
      }
    }
    if (none || value > limit) {
      if (out.from === null) out.from = t
      out.to = t
    }
  }
  if (minuteBad) out.badMinutes += 1
  if (minuteOver) out.overMinutes += 1
  return out
}

function seriesVerdict(check: Check, rows: Sample[], read: (f: FlowSample) => number, limit: number, noAnswer: boolean): CheckVerdict {
  const ofWindow = check.of_window ?? OF_WINDOW_DEFAULT[check.kind as keyof typeof OF_WINDOW_DEFAULT]
  const s = scan(rows, check.flow ?? '', read, limit, noAnswer)
  const holds = (bad: number): boolean => s.minutes === 0 || s.minutes - bad >= ofWindow * s.minutes - SLACK
  const held = holds(s.badMinutes)
  // It broke because of a second nobody was answered in when it would have held without them. Only
  // then are they the worst; otherwise, and when they were forgiven, the worst is a real value.
  const nobody = s.noAnswerAt !== null && (s.worstAt === null || (!held && holds(s.overMinutes)))
  return {
    id: check.id,
    held,
    worst_at: nobody ? s.noAnswerAt : s.worstAt,
    worst_value: nobody ? 0 : s.worst,
    from: held ? null : s.from,
    to: held ? null : s.to,
    of: null,
  }
}

function earliest(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b)
}

function latest(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.max(a, b)
}

/** A count over the rows: the sum of a ten-second count, and the sample with the most of it. */
function tally(rows: Sample[], flow: string, read: (f: FlowSample) => number): { sum: number; top: number; topAt: number | null; from: number | null; to: number | null } {
  const out = { sum: 0, top: 0, topAt: null as number | null, from: null as number | null, to: null as number | null }
  for (let i = 0; i < rows.length; i += 1) {
    const f = flowAt(rows[i], flow)
    if (f === undefined) continue
    const n = read(f)
    out.sum += n
    if (n > 0) {
      if (out.from === null) out.from = rows[i].t
      out.to = rows[i].t
      if (n > out.top) {
        out.top = n
        out.topAt = rows[i].t
      }
    }
  }
  return out
}

function storedVerdict(check: Check, rows: Sample[], whole: boolean, totals: RunResult['totals']): CheckVerdict {
  const flow = check.flow ?? ''
  const total = own(totals, flow) ? totals[flow] : undefined
  const refused = scan(rows, flow, f => f.fail_share, check.max_share ?? STORED_MAX_SHARE, false)
  const lostRows = tally(rows, flow, f => f.lost)
  const writes = whole ? (total?.requests ?? 0) : Math.round(tally(rows, flow, f => f.requests).sum)
  const lost = whole ? (total?.lost ?? 0) : Math.round(lostRows.sum)
  const lostBroke = lost >= 1
  const refusedBroke = refused.from !== null
  const held = !lostBroke && !refusedBroke
  return {
    id: check.id,
    held,
    worst_at: lostBroke ? lostRows.topAt : refusedBroke ? refused.worstAt : null,
    worst_value: lost,
    from: held ? null : earliest(lostBroke ? lostRows.from : null, refusedBroke ? refused.from : null),
    to: held ? null : latest(lostBroke ? lostRows.to : null, refusedBroke ? refused.to : null),
    of: Math.max(writes, lost),
  }
}

function duplicatesVerdict(check: Check, rows: Sample[], whole: boolean, totals: RunResult['totals']): CheckVerdict {
  const flow = check.flow ?? ''
  const total = own(totals, flow) ? totals[flow] : undefined
  const twice = tally(rows, flow, f => f.duplicates)
  const repeats = whole ? (total?.repeats ?? 0) : Math.round(tally(rows, flow, f => f.repeats).sum)
  const count = whole ? (total?.duplicates ?? 0) : Math.round(twice.sum)
  const held = count < 1
  return {
    id: check.id,
    held,
    worst_at: held ? null : twice.topAt,
    worst_value: count,
    from: held ? null : twice.from,
    to: held ? null : twice.to,
    of: Math.max(repeats, count),
  }
}

/**
 * One verdict for each check of the scenario, in its order. `samples` and `totals` are the run's,
 * `costInr` its monthly cost. `spans` are the spans the engine ran each event over, by event id;
 * without one the event's span is worked out from the scenario (`eventSpan`).
 */
export function judge(
  scenario: LiveScenario,
  samples: Sample[],
  totals: RunResult['totals'],
  costInr: number,
  spans?: Record<string, Span>,
): CheckVerdict[] {
  const warmup = scenario.cache_warmup_s ?? DEFAULT_WARMUP_S
  const windowEnd = toSeconds(scenario.window[1])
  return scenario.checks.map(check => {
    if (check.kind === 'budget') {
      const cost = Math.round(costInr)
      return {
        id: check.id, held: cost <= (check.inr ?? Infinity), worst_at: null, worst_value: cost, from: null, to: null, of: null,
      }
    }
    let rows = samples
    let whole = true
    let end = windowEnd
    if (check.during !== undefined) {
      whole = false
      let span: Span | null = spans !== undefined && own(spans, check.during) ? spans[check.during] : null
      if (span === null) {
        const event = scenario.events.find(e => e.id === check.during)
        span = event === undefined ? [0, 0] : eventSpan(event, warmup)
      }
      const [from, to] = span
      rows = samples.filter(s => s.t >= from && s.t < to)
      end = Math.min(end, to)
    }
    const v = judgeRows(check, rows, whole, totals)
    // `to` is where the last breaking sample ends, not where it starts.
    return v.to === null ? v : { ...v, to: Math.min(v.to + SAMPLE_EVERY_S, end) }
  })
}

function judgeRows(check: Check, rows: Sample[], whole: boolean, totals: RunResult['totals']): CheckVerdict {
  switch (check.kind) {
    case 'latency': return seriesVerdict(check, rows, f => f.p99_ms, check.p99_ms ?? Infinity, true)
    case 'delay': return seriesVerdict(check, rows, f => f.delay_s, check.within_s ?? Infinity, true)
    case 'errors': return seriesVerdict(check, rows, f => f.fail_share, check.max_share ?? 1, false)
    case 'fresh': return seriesVerdict(check, rows, f => f.stale_share, check.max_share ?? 1, false)
    case 'stored': return storedVerdict(check, rows, whole, totals)
    default: return duplicatesVerdict(check, rows, whole, totals)
  }
}

// ----------------------------------------------------------------------------------------- text

/** A number with the grouping of en-IN (12,34,567), rounded to a whole number, without leaning on the platform's locale data. */
export function inNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  const whole = Math.round(Math.abs(n))
  const digits = String(whole)
  const sign = n < 0 && whole > 0 ? '-' : ''
  if (digits.length <= 3) return sign + digits
  return `${sign}${digits.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ',')},${digits.slice(-3)}`
}

function percent(share: number): string {
  const x = share * 100
  if (x >= 10) return `${Math.round(x)}%`
  if (x >= 1) return `${Math.round(x * 10) / 10}%`
  if (x >= 0.01) return `${Math.round(x * 100) / 100}%`
  return x > 0 ? 'under 0.01%' : '0%'
}

function rupees(n: number): string {
  return `₹${inNumber(n)}`
}

/** "12:26 to 13:12. " for a check that broke, "At 12:26. " when it was all in one minute, nothing when it held. */
function when(v: CheckVerdict): string {
  if (v.held || v.from === null || v.to === null) return ''
  const first = clockOf(v.from)
  const last = clockOf(v.to)
  return first === last ? `At ${first}. ` : `${first} to ${last}. `
}

/**
 * The line a check's row shows under its label (spec 10): where it was breaking and the worst
 * moment, in the numbers of the check. Times by `clockOf`, durations by `durationText`, numbers
 * grouped as en-IN.
 */
export function checkDetail(check: Check, v: CheckVerdict): string {
  const at = v.worst_at === null ? '' : `, at ${clockOf(v.worst_at)}`
  const lead = when(v)
  switch (check.kind) {
    case 'latency':
      if (!v.held && v.worst_value === 0) return `${lead}No request was answered`
      if (v.worst_at === null) return 'No requests to judge'
      return `${lead}Worst p99 ${inNumber(v.worst_value)} ms${at}`
    case 'delay':
      if (!v.held && v.worst_value === 0) return `${lead}No request was answered`
      if (v.worst_at === null) return 'No requests to judge'
      return `${lead}Worst ${durationText(v.worst_value)} behind${at}`
    case 'errors':
      if (v.worst_at === null) return 'No requests to judge'
      if (v.worst_value === 0) return 'No request failed'
      return `${lead}Worst ${percent(v.worst_value)} of requests failed${at}`
    case 'fresh':
      if (v.worst_at === null) return 'No reads to judge'
      if (v.worst_value === 0) return 'No read was stale'
      return `${lead}Worst ${percent(v.worst_value)} of reads stale${at}`
    case 'stored': {
      const of = v.of ?? 0
      const writes = `${inNumber(of)} write${of === 1 ? '' : 's'}`
      if (v.held) return of === 0 ? 'No writes in this span' : `None of ${writes} lost`
      if (v.worst_value === 0) return `${lead}None of ${writes} lost, but some were refused`
      return `${lead}${inNumber(v.worst_value)} of ${writes} lost`
    }
    case 'duplicates': {
      const of = v.of ?? 0
      if (of === 0 && v.worst_value === 0) return 'No repeats reached the write'
      return `${lead}${inNumber(v.worst_value)} of ${inNumber(of)} repeat${of === 1 ? '' : 's'} applied twice`
    }
    default: {
      if (v.held || check.inr === undefined) return rupees(v.worst_value)
      return `${rupees(v.worst_value)}, ${rupees(v.worst_value - check.inr)} over`
    }
  }
}
