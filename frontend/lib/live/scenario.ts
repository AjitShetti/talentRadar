import { parseClock } from './clock'
import { PART_KINDS } from './types'
import type { Check, Flow, LiveEvent, LiveScenario, Outside, PartKind } from './types'

/**
 * A Live day scenario, checked before the engine runs it (spec 7), and the short summary the page
 * shows of the day it runs. Pure, with no DOM and no schema library.
 *
 * Every error is one line, `"<path>: <problem>"` (`"flows[1].noise: must be 0 to 0.3"`), and it is
 * the first one found, reading keys in the order they are listed in the code below and, within an
 * object, unknown keys first in sorted order. `domain/practice_live.py` copies the paths, the
 * messages and that order, so change them together.
 */

// ------------------------------------------------------------------------------------ plumbing

type Obj = Record<string, unknown>
type Reader<T> = (path: string, value: unknown) => T

/** What a failed read throws inside this file; `validateScenario` turns it into an `error`. */
interface Rejection {
  readonly rejection: string
}

function reject(path: string, problem: string): never {
  const rejection: Rejection = { rejection: `${path}: ${problem}` }
  throw rejection
}

function isRejection(value: unknown): value is Rejection {
  return typeof value === 'object' && value !== null && typeof (value as Rejection).rejection === 'string'
}

function at(path: string, key: string): string {
  return path ? `${path}.${key}` : key
}

/** An own key's value, or `undefined` when the object does not state it. */
function get(o: Obj, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined
}

function asObject(path: string, value: unknown): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) reject(path, 'must be an object')
  return value as Obj
}

/** Refuses the first key (in sorted order) that `allowed` does not list. */
function onlyKeys(path: string, o: Obj, allowed: readonly string[]): void {
  const keys = Object.keys(o).sort()
  for (let i = 0; i < keys.length; i += 1) {
    if (allowed.indexOf(keys[i]) < 0) reject(at(path, keys[i]), 'unknown key')
  }
}

function mandatory<T>(path: string, o: Obj, key: string, read: Reader<T>): T {
  const value = get(o, key)
  if (value === undefined) reject(at(path, key), 'required')
  return read(at(path, key), value)
}

function optional<T>(path: string, o: Obj, key: string, read: Reader<T>): T | undefined {
  const value = get(o, key)
  return value === undefined ? undefined : read(at(path, key), value)
}

/** Sets an optional field only when it was stated, so a result never carries an empty key. */
function set<T, K extends keyof T>(target: T, key: K, value: T[K]): void {
  if (value !== undefined) target[key] = value
}

function readList(path: string, value: unknown, least = 0): unknown[] {
  if (!Array.isArray(value)) reject(path, 'must be a list')
  if ((value as unknown[]).length < least) reject(path, 'must be a list with at least one item')
  return value as unknown[]
}

// ----------------------------------------------------------------------------------- readers

/** A number from `low` to `high`. */
function num(low: number, high: number): Reader<number> {
  return (path, value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
      reject(path, `must be ${low} to ${high}`)
    }
    return value as number
  }
}

/** A whole number from `low` to `high`. */
function whole(low: number, high: number): Reader<number> {
  return (path, value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) {
      reject(path, `must be a whole number ${low} to ${high}`)
    }
    return value as number
  }
}

const readBool: Reader<boolean> = (path, value) => {
  if (typeof value !== 'boolean') reject(path, 'must be true or false')
  return value as boolean
}

function oneOf<T extends string>(options: readonly T[]): Reader<T> {
  return (path, value) => {
    if (typeof value !== 'string' || options.indexOf(value as T) < 0) reject(path, `must be one of ${options.join(', ')}`)
    return value as T
  }
}

const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/

const readId: Reader<string> = (path, value) => {
  if (typeof value !== 'string' || !ID.test(value)) reject(path, 'must be 1 to 40 characters: a-z, 0-9, - or _')
  return value as string
}

const readLabel: Reader<string> = (path, value) => {
  if (typeof value !== 'string' || value.trim().length === 0 || Array.from(value).length > 120) {
    reject(path, 'must be 1 to 120 characters')
  }
  return value as string
}

/** Seconds of the day for an "HH:MM" string. */
function clockSeconds(path: string, value: unknown): number {
  const seconds = typeof value === 'string' ? parseClock(value) : null
  if (seconds === null) reject(path, 'must be a time like 12:30')
  return seconds as number
}

/** A name already given to something else in the same list is refused. */
function claim(seen: Record<string, true>, path: string, id: string): void {
  if (seen[id] === true) reject(at(path, 'id'), 'already used')
  seen[id] = true
}

function newIds(): Record<string, true> {
  return Object.create(null) as Record<string, true>
}

// -------------------------------------------------------------------------------- the scenario

const TOP_KEYS = ['cache_warmup_s', 'checks', 'events', 'flows', 'outside', 'seed', 'users', 'version', 'window']
const USERS_KEYS = ['retries', 'retry_after_ms', 'timeout_ms']
const OUTSIDE_KEYS = ['capacity', 'id', 'label', 'latency_ms', 'takes']
const FLOW_KEYS = [
  'abuse', 'cacheable', 'callers', 'effect', 'fresh_within_s', 'hit_by_gb', 'id', 'label', 'must_store',
  'noise', 'op', 'rate', 'repeat_share', 'work',
]
const EVENT_KEYS = ['at', 'factor', 'flow', 'for_s', 'id', 'kind', 'label', 'outside', 'target']
const CHECK_KEYS = [
  'during', 'flow', 'id', 'inr', 'kind', 'label', 'max_share', 'must_handle', 'of_window', 'p99_ms', 'within_s',
]

const EVENT_KINDS: readonly LiveEvent['kind'][] = [
  'spike', 'kill', 'db_down', 'slow', 'cache_flush', 'queue_down', 'outside_down', 'abuse',
]
const CHECK_KINDS: readonly Check['kind'][] = [
  'latency', 'errors', 'stored', 'duplicates', 'fresh', 'delay', 'budget',
]

/** The fields an event of each kind cannot do without, in the order they are reported. */
const EVENT_NEEDS: Record<LiveEvent['kind'], readonly string[]> = {
  spike: ['flow', 'factor'],
  kill: ['target'],
  db_down: [],
  slow: ['factor', 'target'],
  cache_flush: [],
  queue_down: [],
  outside_down: ['outside'],
  abuse: ['flow'],
}

/** The fields a check of each kind cannot do without, in the order they are reported. */
const CHECK_NEEDS: Record<Check['kind'], readonly string[]> = {
  latency: ['flow', 'p99_ms'],
  errors: ['flow', 'max_share'],
  stored: ['flow'],
  duplicates: ['flow'],
  fresh: ['flow', 'max_share'],
  delay: ['flow', 'within_s'],
  budget: ['inr'],
}

/** What the list readers below need to know about the scenario read so far. */
interface Context {
  /** The window, in seconds of the day. */
  start: number
  end: number
  /** How many `must_handle` lines the problem has. */
  mustHandleCount: number
  outsideIds: Record<string, true>
  flowIds: Record<string, true>
  eventIds: Record<string, true>
  checkIds: Record<string, true>
}

function insideWindow(ctx: Context, path: string, seconds: number): void {
  if (seconds < ctx.start || seconds > ctx.end) reject(path, 'must be inside the window')
}

function readUsers(path: string, value: unknown): LiveScenario['users'] {
  const o = asObject(path, value)
  onlyKeys(path, o, USERS_KEYS)
  return {
    timeout_ms: mandatory(path, o, 'timeout_ms', whole(100, 60000)),
    retries: mandatory(path, o, 'retries', whole(0, 5)),
    retry_after_ms: mandatory(path, o, 'retry_after_ms', whole(0, 60000)),
  }
}

function readOutside(path: string, value: unknown, ctx: Context): Outside {
  const o = asObject(path, value)
  onlyKeys(path, o, OUTSIDE_KEYS)
  const id = mandatory(path, o, 'id', readId)
  claim(ctx.outsideIds, path, id)
  const label = mandatory(path, o, 'label', readLabel)
  const takes = mandatory(path, o, 'takes', (p, v): Outside['takes'] => {
    const items = readList(p, v, 1)
    const read = oneOf<'reads' | 'writes'>(['reads', 'writes'])
    return items.map((item, i) => read(`${p}[${i}]`, item))
  })
  const capacity = mandatory(path, o, 'capacity', num(1, 1000000))
  const latency_ms = mandatory(path, o, 'latency_ms', num(1, 60000))
  return { id, label, takes, capacity, latency_ms }
}

/** `[time, number]` points: a time inside the window, later than the point before it. */
function readRate(ctx: Context): Reader<[string, number][]> {
  const level = num(0, 1000000)
  return (path, value) => {
    const points: [string, number][] = []
    let before = -1
    const items = readList(path, value, 1)
    for (let i = 0; i < items.length; i += 1) {
      const p = `${path}[${i}]`
      const pair = items[i]
      if (!Array.isArray(pair) || pair.length !== 2) reject(p, 'must be [time, number]')
      const seconds = clockSeconds(`${p}[0]`, (pair as unknown[])[0])
      insideWindow(ctx, `${p}[0]`, seconds)
      if (seconds <= before) reject(`${p}[0]`, 'must be later than the point before')
      before = seconds
      points.push([(pair as unknown[])[0] as string, level(`${p}[1]`, (pair as unknown[])[1])])
    }
    return points
  }
}

/** `[GB, hit rate]` points, in cache-size order. */
const readHitByGb: Reader<[number, number][]> = (path, value) => {
  const size = num(0.1, 1024)
  const share = num(0, 1)
  const points: [number, number][] = []
  const items = readList(path, value, 1)
  for (let i = 0; i < items.length; i += 1) {
    const p = `${path}[${i}]`
    const pair = items[i]
    if (!Array.isArray(pair) || pair.length !== 2) reject(p, 'must be [GB, share]')
    const gb = size(`${p}[0]`, (pair as unknown[])[0])
    if (i > 0 && gb <= points[i - 1][0]) reject(`${p}[0]`, 'must be larger than the point before')
    points.push([gb, share(`${p}[1]`, (pair as unknown[])[1])])
  }
  return points
}

const readWork: Reader<Partial<Record<PartKind, number>>> = (path, value) => {
  const o = asObject(path, value)
  onlyKeys(path, o, PART_KINDS)
  const work: Partial<Record<PartKind, number>> = {}
  for (let i = 0; i < PART_KINDS.length; i += 1) {
    const weight = optional(path, o, PART_KINDS[i], num(1, 10000))
    if (weight !== undefined) work[PART_KINDS[i]] = weight
  }
  return work
}

function readFlow(path: string, value: unknown, ctx: Context): Flow {
  const o = asObject(path, value)
  onlyKeys(path, o, FLOW_KEYS)
  const id = mandatory(path, o, 'id', readId)
  claim(ctx.flowIds, path, id)
  const label = mandatory(path, o, 'label', readLabel)
  const op = mandatory(path, o, 'op', oneOf<Flow['op']>(['read', 'write']))
  const cacheable = optional(path, o, 'cacheable', readBool)
  const rate = mandatory(path, o, 'rate', readRate(ctx))
  const noise = optional(path, o, 'noise', num(0, 0.3))
  const hitByGb = optional(path, o, 'hit_by_gb', readHitByGb)
  const freshWithin = optional(path, o, 'fresh_within_s', whole(0, 86400))
  const mustStore = optional(path, o, 'must_store', readBool)
  const effect = optional(path, o, 'effect', oneOf<'money'>(['money']))
  const repeatShare = optional(path, o, 'repeat_share', num(0, 0.5))
  const callers = optional(path, o, 'callers', whole(1, 1000000))
  const abuse = optional(path, o, 'abuse', readBool)
  const work = optional(path, o, 'work', readWork)
  const flow: Flow = { id, label, op, rate }
  set(flow, 'cacheable', cacheable)
  set(flow, 'noise', noise)
  set(flow, 'hit_by_gb', hitByGb)
  set(flow, 'fresh_within_s', freshWithin)
  set(flow, 'must_store', mustStore)
  set(flow, 'effect', effect)
  set(flow, 'repeat_share', repeatShare)
  set(flow, 'callers', callers)
  set(flow, 'abuse', abuse)
  set(flow, 'work', work)
  return flow
}

/** A reference to an id in one of the scenario's lists. */
function refTo(known: Record<string, true>, what: string): Reader<string> {
  return (path, value) => {
    if (typeof value !== 'string' || known[value] !== true) reject(path, `must be the id of ${what}`)
    return value as string
  }
}

function readEvent(path: string, value: unknown, ctx: Context): LiveEvent {
  const o = asObject(path, value)
  onlyKeys(path, o, EVENT_KEYS)
  const id = mandatory(path, o, 'id', readId)
  claim(ctx.eventIds, path, id)
  const when = mandatory(path, o, 'at', (p, v) => {
    insideWindow(ctx, p, clockSeconds(p, v))
    return v as string
  })
  const kind = mandatory(path, o, 'kind', oneOf(EVENT_KINDS))
  const forSeconds = mandatory(path, o, 'for_s', whole(1, 86400))
  const label = mandatory(path, o, 'label', readLabel)
  const flow = optional(path, o, 'flow', refTo(ctx.flowIds, 'a flow'))
  const factor = optional(path, o, 'factor', num(0.1, 100))
  const target = optional(path, o, 'target', oneOf<PartKind>(PART_KINDS))
  const outside = optional(path, o, 'outside', refTo(ctx.outsideIds, 'an outside service'))
  const needs = EVENT_NEEDS[kind]
  for (let i = 0; i < needs.length; i += 1) {
    if (get(o, needs[i]) === undefined) reject(at(path, needs[i]), `required for ${kind}`)
  }
  const event: LiveEvent = { id, at: when, kind, for_s: forSeconds, label }
  set(event, 'flow', flow)
  set(event, 'factor', factor)
  set(event, 'target', target)
  set(event, 'outside', outside)
  return event
}

function readCheck(path: string, value: unknown, ctx: Context): Check {
  const o = asObject(path, value)
  onlyKeys(path, o, CHECK_KEYS)
  const id = mandatory(path, o, 'id', readId)
  claim(ctx.checkIds, path, id)
  const kind = mandatory(path, o, 'kind', oneOf(CHECK_KINDS))
  const label = mandatory(path, o, 'label', readLabel)
  const flow = optional(path, o, 'flow', refTo(ctx.flowIds, 'a flow'))
  const during = optional(path, o, 'during', refTo(ctx.eventIds, 'an event'))
  const mustHandle = optional(path, o, 'must_handle', (p, v) => {
    if (!(ctx.mustHandleCount >= 1)) reject(p, 'the problem has no requirement lines')
    return whole(0, ctx.mustHandleCount - 1)(p, v)
  })
  const p99 = optional(path, o, 'p99_ms', num(1, 600000))
  const maxShare = optional(path, o, 'max_share', num(0, 1))
  const withinSeconds = optional(path, o, 'within_s', whole(1, 86400))
  const ofWindow = optional(path, o, 'of_window', num(0, 1))
  const inr = optional(path, o, 'inr', whole(1, 100000000))
  const needs = CHECK_NEEDS[kind]
  for (let i = 0; i < needs.length; i += 1) {
    if (get(o, needs[i]) === undefined) reject(at(path, needs[i]), `required for ${kind}`)
  }
  const check: Check = { id, kind, label }
  set(check, 'flow', flow)
  set(check, 'during', during)
  set(check, 'must_handle', mustHandle)
  set(check, 'p99_ms', p99)
  set(check, 'max_share', maxShare)
  set(check, 'within_s', withinSeconds)
  set(check, 'of_window', ofWindow)
  set(check, 'inr', inr)
  return check
}

function readScenario(raw: unknown, mustHandleCount: number): LiveScenario {
  const root = asObject('scenario', raw)
  onlyKeys('', root, TOP_KEYS)
  const version = mandatory('', root, 'version', whole(1, 1000))
  const seed = mandatory('', root, 'seed', whole(0, 4294967295))
  const bounds = mandatory('', root, 'window', (path, value) => {
    if (!Array.isArray(value) || value.length !== 2) reject(path, 'must be [start, end] as HH:MM')
    const pair = value as unknown[]
    const start = clockSeconds(`${path}[0]`, pair[0])
    const end = clockSeconds(`${path}[1]`, pair[1])
    if (end <= start) reject(`${path}[1]`, 'must be after the start')
    return { start, end, clocks: [pair[0] as string, pair[1] as string] as [string, string] }
  })
  const users = mandatory('', root, 'users', readUsers)
  const warmup = optional('', root, 'cache_warmup_s', whole(60, 3600))

  const ctx: Context = {
    start: bounds.start,
    end: bounds.end,
    mustHandleCount,
    outsideIds: newIds(),
    flowIds: newIds(),
    eventIds: newIds(),
    checkIds: newIds(),
  }
  const outside = mandatory('', root, 'outside', (path, value) =>
    readList(path, value).map((item, i) => readOutside(`${path}[${i}]`, item, ctx)))
  const flows = mandatory('', root, 'flows', (path, value) =>
    readList(path, value, 1).map((item, i) => readFlow(`${path}[${i}]`, item, ctx)))
  const events = mandatory('', root, 'events', (path, value) =>
    readList(path, value).map((item, i) => readEvent(`${path}[${i}]`, item, ctx)))
  const checks = mandatory('', root, 'checks', (path, value) =>
    readList(path, value, 1).map((item, i) => readCheck(`${path}[${i}]`, item, ctx)))

  const scenario: LiveScenario = { version, seed, window: bounds.clocks, users, outside, flows, events, checks }
  set(scenario, 'cache_warmup_s', warmup)
  return scenario
}

/**
 * The scenario, checked and rebuilt from the fields it states, or the first problem as
 * `"<path>: <problem>"`. `mustHandleCount` is how many `must_handle` lines the problem has: a check
 * may point at none of them or at one of them.
 */
export function validateScenario(
  raw: unknown,
  mustHandleCount: number,
): { scenario: LiveScenario } | { error: string } {
  try {
    return { scenario: readScenario(raw, mustHandleCount) }
  } catch (caught) {
    if (isRejection(caught)) return { error: caught.rejection }
    throw caught
  }
}

// ----------------------------------------------------------------------------- the day it runs

/**
 * What the page says before the learner runs anything: the window, how hard each flow is hit at
 * its worst, what goes wrong, and the budget. No times, so it names what happens and never when.
 * A flow's peak is its largest rate times the biggest spike on it (a spike below 1 never lowers it).
 */
export function dayItRuns(s: LiveScenario): {
  window: string
  peaks: { label: string; perSecond: number }[]
  goesWrong: string[]
  budgetInr: number | null
} {
  const peaks = s.flows.map(flow => {
    let top = 0
    for (let i = 0; i < flow.rate.length; i += 1) top = Math.max(top, flow.rate[i][1])
    let boost = 1
    for (let i = 0; i < s.events.length; i += 1) {
      const event = s.events[i]
      if (event.kind === 'spike' && event.flow === flow.id && event.factor !== undefined) {
        boost = Math.max(boost, event.factor)
      }
    }
    return { label: flow.label, perSecond: Math.round(top * boost * 100) / 100 }
  })
  const goesWrong = s.events.filter(event => event.kind !== 'spike').map(event => event.label)
  const budget = s.checks.filter(check => check.kind === 'budget' && check.inr !== undefined)[0]
  return {
    window: `${s.window[0]} to ${s.window[1]}`,
    peaks,
    goesWrong,
    budgetInr: budget && budget.inr !== undefined ? budget.inr : null,
  }
}
