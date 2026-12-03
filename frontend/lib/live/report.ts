import type { GiveWayReason, LiveRun } from '../api'
import { eventSpan, inNumber } from './checks'
import { SAMPLE_EVERY_S, clockOf, durationText, toSeconds } from './clock'
import { CAPACITY, PART_LABEL } from './parts'
import { DEFAULT_WARMUP_S } from './retries'
import { routes } from './route'
import type {
  Check, CheckVerdict, DesignGraph, DesignPart, LiveEvent, LiveScenario, PartKind, RouteStep, RunResult, Sample,
} from './types'

/**
 * What the result of a run says and draws (spec 10), worked out from the run and the design and
 * the scenario, so that the components only lay it out and a rule can be tested without a page.
 * Pure: no DOM, no React, no clock, no random numbers. Everything here reads a run the engine made
 * or the server stored, and nothing is trusted to be there (a stored run's check may be one this
 * scenario has no line for; a sample may lack a flow).
 */

function own(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key)
}

function before(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Each string once, in the order first seen. */
function once(items: string[]): string[] {
  const out: string[] = []
  for (const item of items) if (out.indexOf(item) < 0) out.push(item)
  return out
}

// ------------------------------------------------------------------------------ before it runs

/** What `readDesign` says when the drawing has no Users part. */
export const NO_USERS = 'Add the users.'

/**
 * The box above the buttons (spec 5.6): what the drawing cannot say, as `readDesign` read it and as
 * the routing could place it. Each line once. Without Users nothing can be routed, so every flow
 * would also say "nothing stores it" and every part "nothing calls it": only the one line that
 * explains all of that is given.
 */
export function beforeRun(design: DesignGraph, scenario: LiveScenario): string[] {
  if (design.warnings.indexOf(NO_USERS) >= 0) return [NO_USERS]
  return once(design.warnings.concat(routes(design, scenario).warnings))
}

/**
 * The drawing as the server hashes it: the parts, their settings and the calls, and not their
 * names or where they sit. Two drawings with one key run the same day, so a run of the first is a
 * run of the second.
 */
export function designKey(design: DesignGraph): string {
  return JSON.stringify([
    design.parts.map(part => [part.id, part.kind, part.knobs, part.outside === undefined ? null : part.outside]),
    design.calls,
  ])
}

// ------------------------------------------------------------------------------------ the parts

/** The name of a part's kind, as the table says what it is. */
export function kindText(part: DesignPart): string {
  return PART_LABEL[part.kind]
}

/**
 * A part's settings in words, for the table (a read-only answer cannot select a part to show them):
 * "×3, autoscale to 8, timeout 2000 ms, retries 2, dedupe on" and "size M, standby on". A switch is
 * named only when it is on. A part with no settings of its own says nothing.
 */
export function settingsText(part: DesignPart): string {
  switch (part.kind) {
    case 'service': {
      const k = part.knobs
      const out = [`×${k.instances}`]
      if (k.autoscale_max !== null) out.push(`autoscale to ${k.autoscale_max}`)
      out.push(`timeout ${k.timeout_ms} ms`, `retries ${k.retries}`)
      if (k.shed) out.push('shed on')
      if (k.dedupe) out.push('dedupe on')
      return out.join(', ')
    }
    case 'worker': {
      const k = part.knobs
      const out = [`×${k.instances}`]
      if (k.autoscale_max !== null) out.push(`autoscale to ${k.autoscale_max}`)
      out.push(`retries ${k.retries}`)
      if (k.dedupe) out.push('dedupe on')
      return out.join(', ')
    }
    case 'cache':
      return `${part.knobs.size_gb} GB`
    case 'database':
      return part.knobs.standby ? `size ${part.knobs.size}, standby on` : `size ${part.knobs.size}`
    case 'replica':
      return `×${part.knobs.count}`
    case 'queue':
      return `${part.knobs.durable ? 'durable' : 'not durable'}, max backlog ${inNumber(part.knobs.max_backlog)}`
    case 'rate_limiter':
      return `${part.knobs.limit_per_caller} per caller each second`
    default:
      return ''
  }
}

// ---------------------------------------------------------------------------------- the verdicts

/** One line of the verdict: the check the scenario states and what the run came to. */
export type Row = { check: Check; verdict: CheckVerdict }

/** The part that gave way, as the page says it. */
export type Way = { id: string; label: string; reason: GiveWayReason; at: number }

/** What a result states, whether it is a run made here or the one the server kept. */
export type Shown = { held: number; total: number; rows: Row[]; cost: number; budget: number | null; way: Way | null }

function nameOf(design: DesignGraph | null, id: string, fallback: string): string {
  const part = design === null ? undefined : design.parts.filter(p => p.id === id)[0]
  return part === undefined ? fallback : part.label
}

/** A run made here, with the design it ran (which names the part that gave way). */
export function shownRun(result: RunResult, scenario: LiveScenario, design: DesignGraph): Shown {
  const rows: Row[] = []
  for (const check of scenario.checks) {
    const verdict = result.checks.filter(v => v.id === check.id)[0]
    if (verdict !== undefined) rows.push({ check, verdict })
  }
  const way = result.first_to_give_way
  return {
    held: rows.filter(row => row.verdict.held).length,
    total: rows.length,
    rows,
    cost: result.cost_inr,
    budget: result.budget_inr,
    way: way === null ? null : { id: way.part, label: nameOf(design, way.part, way.part), reason: way.reason, at: way.at },
  }
}

/** The run the server kept: its checks, and the label the part has in the saved drawing. */
export function shownStored(run: LiveRun, scenario: LiveScenario): Shown {
  const rows: Row[] = []
  for (const check of scenario.checks) {
    const verdict = run.checks.filter(v => v.id === check.id)[0]
    if (verdict !== undefined) rows.push({ check, verdict })
  }
  const way = run.first_to_give_way
  return {
    held: run.held,
    total: run.total,
    rows,
    cost: run.cost_inr,
    budget: run.budget_inr,
    way: way === null ? null : { id: way.element_id, label: way.label === '' ? way.element_id : way.label, reason: way.reason, at: way.at },
  }
}

/** Which kind of part each outage the day plans takes down. */
const OUTAGE_OF: Partial<Record<LiveEvent['kind'], PartKind>> = {
  db_down: 'database',
  queue_down: 'queue',
  outside_down: 'outside',
}

/**
 * The outage the scenario plans that explains why a part was down, or `null`. A design that holds
 * every check can still name a part an event took down: the database is "down" while the day takes
 * it down. That is the day and not the design giving way, so it is not worded as a failure.
 * `at` is the second the engine first saw the part with nothing to answer from.
 */
export function plannedOutage(scenario: LiveScenario, part: Pick<DesignPart, 'kind' | 'outside'>, at: number): LiveEvent | null {
  for (const event of scenario.events) {
    const kind = OUTAGE_OF[event.kind]
    if (kind === undefined || kind !== part.kind) continue
    if (event.kind === 'outside_down' && event.outside !== part.outside) continue
    const start = toSeconds(event.at)
    if (at >= start && at < start + event.for_s + SAMPLE_EVERY_S) return event
  }
  return null
}

const REASON_TEXT: Record<GiveWayReason, string> = {
  saturated: 'saturated. More arrived than it could take.',
  down: 'down. Nothing was left to answer.',
  outside_down: 'down. It is outside your design.',
  retry_storm: 'saturated by retries. Over half of what it was asked was a retry.',
}

/** The same reasons when every check held: what came closest, said with no failure in it. */
const CLOSEST_TEXT: Record<GiveWayReason, string> = {
  saturated: 'saturated.',
  down: 'down.',
  outside_down: 'down.',
  retry_storm: 'saturated by retries.',
}

/** The line about the first part to give way, in three pieces so that the middle can be set in bold. */
export type WayText = { lead: string; strong: string; tail: string; planned: boolean }

/**
 * "First to give way: **Status worker at 12:24**, saturated. More arrived than it could take." A part
 * that was down for an outage the day plans is said plainly and not as a failure: "**Orders DB was
 * down at 12:30**. The day plans that outage." When every check held (`allHeld`) nothing failed, so
 * the part is the one that came closest: "Closest to giving way: **Status worker at 12:24**, saturated."
 */
export function wayText(way: Way | null, scenario: LiveScenario, design: DesignGraph | null, allHeld = false): WayText {
  if (way === null) return { lead: '', strong: '', tail: 'Nothing gave way.', planned: false }
  const part = design === null ? undefined : design.parts.filter(p => p.id === way.id)[0]
  const planned = (way.reason === 'down' || way.reason === 'outside_down') && part !== undefined
    && plannedOutage(scenario, part, way.at) !== null
  if (planned) return { lead: '', strong: `${way.label} was down at ${clockOf(way.at)}`, tail: '. The day plans that outage.', planned: true }
  if (allHeld) return { lead: 'Closest to giving way: ', strong: `${way.label} at ${clockOf(way.at)}`, tail: `, ${CLOSEST_TEXT[way.reason]}`, planned: false }
  return { lead: 'First to give way: ', strong: `${way.label} at ${clockOf(way.at)}`, tail: `, ${REASON_TEXT[way.reason]}`, planned: false }
}

/**
 * The problem's `must_handle` lines that no check proves, each without its closing full stop, so
 * the page can say "Not tested by the run: <line>." and mean it.
 */
export function untestedLines(scenario: LiveScenario, mustHandle: readonly string[]): string[] {
  const proved: Record<number, true> = {}
  for (const check of scenario.checks) if (check.must_handle !== undefined) proved[check.must_handle] = true
  const out: string[] = []
  mustHandle.forEach((line, i) => {
    if (proved[i] === true) return
    out.push(line.replace(/[\s.]+$/, ''))
  })
  return out
}

// ---------------------------------------------------------------------------------- parts table

export type PartRow = {
  id: string
  name: string
  kind: string
  settings: string
  /** The highest utilisation, "130%", and when. */
  busiest: string
  at: string
  /** "up to 28,700 waiting" for a part that held work back, else `null`. */
  waiting: string | null
  /** What the first row says of itself, and whether it is the first to give way in earnest. */
  note: string | null
  first: boolean
}

function utilText(util: number): string {
  if (!(util > 0)) return '0%'
  const percent = Math.round(util * 100)
  return percent < 1 ? 'under 1%' : `${inNumber(percent)}%`
}

/** A backlog is worth a line when it is more than this many requests. */
const WORTH_WAITING = 100

/**
 * One row for each part but Users, the first to give way first and the rest by how busy they got.
 * A part that was down for an outage the day plans is not put first and not set in red.
 */
export function partRows(result: RunResult, design: DesignGraph, scenario: LiveScenario): PartRow[] {
  const peaks: Record<string, RunResult['peaks'][number]> = {}
  for (const peak of result.peaks) peaks[peak.part] = peak
  const mostWaiting: Record<string, number> = {}
  for (const sample of result.samples) {
    for (const id of Object.keys(sample.parts)) {
      const backlog = sample.parts[id].backlog
      if (!(backlog <= mostWaiting[id])) mostWaiting[id] = backlog
    }
  }
  const way = shownRun(result, scenario, design).way
  const said = way === null ? null : wayText(way, scenario, design)
  const rows: PartRow[] = design.parts.filter(p => p.kind !== 'users').map(part => {
    const peak = own(peaks, part.id) ? peaks[part.id] : undefined
    const waiting = own(mostWaiting, part.id) ? Math.round(mostWaiting[part.id]) : 0
    const isWay = way !== null && way.id === part.id
    let note: string | null = null
    if (isWay && way !== null && said !== null) {
      note = said.planned ? `Down at ${clockOf(way.at)}, planned` : `First to give way at ${clockOf(way.at)}`
    }
    return {
      id: part.id,
      name: part.label,
      kind: kindText(part),
      settings: settingsText(part),
      busiest: peak === undefined ? '–' : utilText(peak.util),
      at: peak === undefined ? '' : clockOf(peak.at),
      waiting: waiting > WORTH_WAITING ? `up to ${inNumber(waiting)} waiting` : null,
      note,
      first: isWay && said !== null && !said.planned,
    }
  })
  const util = (row: PartRow): number => (own(peaks, row.id) ? peaks[row.id].util : -1)
  rows.sort((a, b) => (a.first === b.first ? 0 : a.first ? -1 : 1) || util(b) - util(a) || before(a.id, b.id))
  return rows
}

// ------------------------------------------------------------------------------------ the charts

/** A tick or a value as the chart's axis writes it. */
export type Format = (value: number) => string

export type ChartSpec = {
  id: string
  title: string
  /** The line beside the title when nothing is hovered. */
  note: string
  /** Seconds of the IST day at the two ends of the axis. */
  start: number
  end: number
  /** The series: a time and a value for each point. */
  times: number[]
  values: number[]
  /** A second line (what the part draining the flow can take), dotted; `null` when there is none in view. */
  ref: number[] | null
  top: number
  ticks: number[]
  format: Format
  /** A dashed line the series is held against, on the span it applies to (all of the axis when `span` is `null`). */
  limit: { value: number; label: string; span: [number, number] | null } | null
  /** Drawn as steps (a count of instances). */
  steps: boolean
  /** The worst moment of a check that broke, drawn as a dot with its label. */
  worst: { time: number; value: number; label: string } | null
  events: { time: number; label: string }[]
  /** What the header says in place of the note for the point `i`. */
  hover: (i: number) => string
}

const TEN = [1, 2, 5]
/** Round steps of a quantity of time, in seconds. */
const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400]
/** Round steps of a share, 0 to 1. */
const SHARE_STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1]

function decades(): number[] {
  const out: number[] = []
  for (let power = -3; power <= 9; power += 1) for (const base of TEN) out.push(base * Math.pow(10, power))
  return out
}

/**
 * Round gridlines for a value up to `max`: about three steps, and the top is the first of them at
 * or over `max`. A count that is not a number, or is not above 0, still gets a scale.
 */
export function niceScale(max: number, steps: number[] = decades()): { top: number; ticks: number[] } {
  const reach = Number.isFinite(max) && max > 0 ? max : 1
  let step = steps[steps.length - 1]
  for (const candidate of steps) {
    if (Math.ceil(reach / candidate - 1e-9) <= 3) {
      step = candidate
      break
    }
  }
  const count = Math.max(1, Math.ceil(reach / step - 1e-9))
  const ticks: number[] = []
  for (let i = 0; i <= count; i += 1) ticks.push(Math.round(i * step * 1e9) / 1e9)
  return { top: ticks[ticks.length - 1], ticks }
}

function shareText(share: number): string {
  const x = share * 100
  if (x >= 10) return `${Math.round(x)}%`
  if (x >= 1) return `${Math.round(x * 10) / 10}%`
  if (x >= 0.01) return `${Math.round(x * 100) / 100}%`
  return x > 0 ? 'under 0.01%' : '0%'
}

function msText(ms: number): string {
  return ms >= 1000 ? durationText(ms / 1000) : `${inNumber(ms)} ms`
}

function rateText(n: number): string {
  return n >= 10 ? inNumber(n) : String(Math.round(n * 10) / 10)
}

/**
 * A chart of a check reaches up to six times its limit and no further. A design that falls over
 * can run a p99 into hours, and a scale that reaches that leaves the limit on the floor of the
 * chart and says nothing of how far over it went; clipped at six times, the line is pinned to the
 * top, which reads as "far over", and the hover and the worst moment still give the real number.
 */
const REACH_OF_LIMIT = 6

/** The series is at most this long: a day of 8,640 samples is thinned, a window of a few hours is not. */
const MAX_POINTS = 1500

function flowAt(sample: Sample, id: string): Sample['flows'][string] | null {
  return own(sample.flows, id) ? sample.flows[id] : null
}

function partAt(sample: Sample, id: string): Sample['parts'][string] | null {
  return own(sample.parts, id) ? sample.parts[id] : null
}

/** The points of a series, with a long one thinned to its highest value in each stretch (a worst moment must stay). */
function thin(times: number[], values: number[]): { times: number[]; values: number[] } {
  if (times.length <= MAX_POINTS) return { times, values }
  const every = Math.ceil(times.length / MAX_POINTS)
  const t: number[] = []
  const v: number[] = []
  for (let from = 0; from < times.length; from += every) {
    let top = from
    for (let i = from; i < Math.min(from + every, times.length); i += 1) if (values[i] > values[top]) top = i
    t.push(times[from])
    v.push(values[top])
  }
  return { times: t, values: v }
}

function walkRoute(step: RouteStep | null, into: string[]): string[] {
  if (step === null) return into
  into.push(step.part)
  for (const next of step.calls) walkRoute(next, into)
  return into
}

/** What one instance of a part takes of a kind of request, a second; 0 for a part this does not weigh. */
function perInstance(part: DesignPart, op: 'read' | 'write'): number {
  if (part.kind === 'service') return CAPACITY.service.per_s
  if (part.kind === 'worker') return CAPACITY.worker.per_s
  if (part.kind === 'database') {
    return op === 'read' ? CAPACITY.database.reads_per_s[part.knobs.size] : CAPACITY.database.writes_per_s[part.knobs.size]
  }
  return 0
}

/** The busiest flow of the day, by its highest rate, the earlier one when two are as busy; `null` when nothing arrived. */
function busiestFlow(result: RunResult, scenario: LiveScenario): { id: string; label: string; op: 'read' | 'write'; peak: number } | null {
  let best: { id: string; label: string; op: 'read' | 'write'; peak: number } | null = null
  for (const flow of scenario.flows) {
    let peak = 0
    for (const sample of result.samples) {
      const f = flowAt(sample, flow.id)
      if (f !== null && f.rps > peak) peak = f.rps
    }
    if (peak > 0 && (best === null || peak > best.peak)) best = { id: flow.id, label: flow.label, op: flow.op, peak }
  }
  return best
}

/**
 * The part draining a flow: of the services, workers and databases on its route, the one that got
 * the busiest, the earlier id when two are as busy. `null` when its route holds none.
 */
function drainerOf(flow: string, result: RunResult, design: DesignGraph, scenario: LiveScenario): DesignPart | null {
  const ids = walkRoute(routes(design, scenario).routes[flow] ?? null, [])
  let best: DesignPart | null = null
  let bestUtil = -1
  for (const part of design.parts.slice().sort((a, b) => before(a.id, b.id))) {
    if (ids.indexOf(part.id) < 0 || perInstance(part, 'read') === 0) continue
    const peak = result.peaks.filter(p => p.part === part.id)[0]
    const util = peak === undefined ? 0 : peak.util
    if (util > bestUtil) {
      best = part
      bestUtil = util
    }
  }
  return best
}

function eventLines(scenario: LiveScenario, start: number, end: number): { time: number; label: string }[] {
  const out: { time: number; label: string }[] = []
  for (const event of scenario.events) {
    const time = toSeconds(event.at)
    if (time >= start && time <= end) out.push({ time, label: event.label })
  }
  return out.sort((a, b) => a.time - b.time)
}

type Series = { times: number[]; values: number[] }

function series(result: RunResult, read: (sample: Sample) => number | null): Series {
  const times: number[] = []
  const values: number[] = []
  for (const sample of result.samples) {
    const value = read(sample)
    if (value === null || !Number.isFinite(value)) continue
    times.push(sample.t)
    values.push(value)
  }
  return thin(times, values)
}

function highest(values: number[]): number {
  let top = 0
  for (const value of values) if (value > top) top = value
  return top
}

function atTime(s: Series, t: number): number | null {
  for (let i = 0; i < s.times.length; i += 1) {
    if (s.times[i] >= t) return s.values[i]
  }
  return null
}

const MEASURES: Partial<Record<Check['kind'], {
  read: (f: Sample['flows'][string]) => number
  limit: (check: Check) => number | null
  format: Format
  steps?: number[]
}>> = {
  latency: { read: f => f.p99_ms, limit: c => c.p99_ms ?? null, format: msText },
  delay: { read: f => f.delay_s, limit: c => c.within_s ?? null, format: durationText, steps: TIME_STEPS },
  errors: { read: f => f.fail_share, limit: c => c.max_share ?? null, format: shareText, steps: SHARE_STEPS },
  fresh: { read: f => f.stale_share, limit: c => c.max_share ?? null, format: shareText, steps: SHARE_STEPS },
}

/**
 * The charts of a run, in the order they are drawn (spec 10), all on the time axis of the window:
 * the busiest flow's requests a second with what the part draining it can take; one chart for each
 * check of a measure (p99, behind-by, failure share, stale share) against its limit; and the
 * instance count of each part that autoscaled. Nothing for `stored`, `duplicates` and `budget`:
 * their row says it.
 */
export function buildCharts(result: RunResult, design: DesignGraph, scenario: LiveScenario): ChartSpec[] {
  const start = toSeconds(scenario.window[0])
  const end = toSeconds(scenario.window[1])
  const events = eventLines(scenario, start, end)
  const charts: ChartSpec[] = []

  const busiest = busiestFlow(result, scenario)
  if (busiest !== null) {
    const s = series(result, sample => flowAt(sample, busiest.id)?.rps ?? null)
    const drainer = drainerOf(busiest.id, result, design, scenario)
    let ref: number[] | null = null
    let note = `peak ${rateText(busiest.peak)} a second`
    let top = niceScale(busiest.peak * 1.1)
    if (drainer !== null) {
      const each = perInstance(drainer, busiest.op)
      // What the engine said the part could do that second (its healthy instances, less what the in-flight
      // limit of a slow outside service or a `slow` event takes), over what one request of the flow costs it.
      const flow = scenario.flows.filter(f => f.id === busiest.id)[0]
      const weight = flow === undefined || flow.work === undefined ? 1 : flow.work[drainer.kind]
      const work = typeof weight === 'number' && weight > 0 ? weight : 1
      const can = series(result, sample => {
        const p = partAt(sample, drainer.id)
        if (p === null) return null
        const speed = Number.isFinite(p.speed) ? p.speed : p.instances
        return (speed * each) / work
      })
      const least = Math.min.apply(null, can.values.length > 0 ? can.values : [0])
      // Out of view is said in words: a dotted line that never comes into the chart would explain nothing.
      if (can.values.length === s.values.length && least <= top.top) {
        ref = can.values
        note += `. Dotted: what ${drainer.label} can take`
        top = niceScale(Math.max(busiest.peak * 1.1, Math.min(highest(can.values), top.top)))
      } else if (can.values.length > 0) {
        note += `. ${drainer.label} can take ${rateText(least)}`
      }
    }
    charts.push({
      id: 'load', title: busiest.label, note, start, end, times: s.times, values: s.values, ref, top: top.top, ticks: top.ticks,
      format: rateText, limit: null, steps: false, worst: null, events,
      hover: i => `${clockOf(s.times[i])} · ${rateText(s.values[i])} a second${ref === null ? '' : `, can take ${rateText(ref[i])}`}`,
    })
  }

  for (const check of scenario.checks) {
    const measure = MEASURES[check.kind]
    const flowId = check.flow
    if (measure === undefined || flowId === undefined) continue
    if (scenario.flows.filter(f => f.id === flowId).length === 0) continue
    const verdict = result.checks.filter(v => v.id === check.id)[0]
    const s = series(result, sample => {
      const f = flowAt(sample, flowId)
      return f === null || !(f.rps > 0) ? null : measure.read(f)
    })
    const limit = measure.limit(check)
    const event = check.during === undefined ? undefined : scenario.events.filter(e => e.id === check.during)[0]
    const span = event === undefined ? null : eventSpan(event, scenario.cache_warmup_s ?? DEFAULT_WARMUP_S)
    const ceiling = limit === null || !(limit > 0) ? Infinity : limit * REACH_OF_LIMIT
    const reach = Math.max(Math.min(highest(s.values) * 1.1, ceiling), limit === null ? 0 : limit * 1.2)
    const scale = niceScale(reach, measure.steps)
    let note = 'nothing to judge'
    let worst: ChartSpec['worst'] = null
    if (verdict !== undefined) {
      if (!verdict.held && verdict.from !== null && verdict.to !== null) {
        note = `over the limit ${clockOf(verdict.from)} to ${clockOf(verdict.to)}`
        const at = verdict.worst_at
        const value = at === null ? null : atTime(s, at)
        if (at !== null && value !== null) worst = { time: at, value, label: `${measure.format(value)} · ${clockOf(at)}` }
      } else if (verdict.worst_at !== null) {
        note = `worst ${measure.format(verdict.worst_value)} at ${clockOf(verdict.worst_at)}`
      }
    }
    charts.push({
      id: `check-${check.id}`, title: check.label, note, start, end, times: s.times, values: s.values, ref: null, top: scale.top, ticks: scale.ticks,
      format: measure.format,
      limit: limit === null ? null : { value: limit, label: `limit ${measure.format(limit)}`, span: span === null ? null : [span[0], span[1]] },
      steps: false, worst, events,
      hover: i => `${clockOf(s.times[i])} · ${measure.format(s.values[i])}`,
    })
  }

  for (const part of design.parts) {
    if (part.kind !== 'service' && part.kind !== 'worker') continue
    if (part.knobs.autoscale_max === null) continue
    const s = series(result, sample => partAt(sample, part.id)?.instances ?? null)
    const low = Math.min.apply(null, s.values.length > 0 ? s.values : [0])
    const high = highest(s.values)
    if (s.values.length === 0 || low === high) continue
    const scale = niceScale(high, [1, 2, 5, 10, 20, 50])
    const noun = part.kind === 'service' ? 'servers' : 'workers'
    charts.push({
      id: `count-${part.id}`, title: `${part.label}, ${noun}`, note: `${low} to ${high}, autoscaled`, start, end, times: s.times, values: s.values,
      ref: null, top: scale.top, ticks: scale.ticks, format: String, limit: null, steps: true, worst: null, events,
      hover: i => `${clockOf(s.times[i])} · ${s.values[i]} ${noun}`,
    })
  }
  return charts
}

/** The hours the time axis is labelled at: round times inside the window, at most six of them. */
export function axisTimes(start: number, end: number): number[] {
  const steps = [900, 1800, 3600, 7200, 10800, 21600, 43200]
  let step = steps[steps.length - 1]
  for (const candidate of steps) {
    if ((end - start) / candidate <= 6) {
      step = candidate
      break
    }
  }
  const out: number[] = []
  for (let t = Math.ceil(start / step) * step; t <= end; t += step) out.push(t)
  return out
}
