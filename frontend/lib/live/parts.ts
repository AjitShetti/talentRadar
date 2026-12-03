import { PART_KINDS } from './types'
import type { DesignPart, Knobs, PartKind } from './types'

/**
 * The part catalogue of Live day (spec 6.1): what each kind is called, which settings it has and
 * their defaults and ranges, how much each can take, and what it costs a month. Constants of the
 * engine version; pure, with no DOM and no React.
 *
 * The settings table (`KNOBS`) is the one place the ranges live. `domain/practice_live.py` copies
 * it, and copies `clampKnobs` as well, so change them together. A saved drawing can hold any
 * value, so `readDesign` never trusts one: `clampKnobs` brings every setting of a part inside its
 * range, by these rules, in this order, and nothing else is done to a number.
 *
 *  - A setting the part does not state takes its default, and that is not a change.
 *  - A `knobs` value that is not an object, or a setting that is not of its type, takes the
 *    default, and that is a change. A count is a finite or infinite number; `NaN`, a string, a
 *    boolean, `null`, an array and an object are not. A flag is `true` or `false`. A size is
 *    exactly `"S"`, `"M"` or `"L"`.
 *  - A count is rounded with `floor(x + 0.5)` (halves go up; this is not Python's `round`), then
 *    moved to the nearest bound of its range: below the minimum is the minimum, above the maximum
 *    is the maximum, and so is minus or plus infinity. Zero is `0`, never minus zero. If the
 *    result is not the number that was stated, that is a change.
 *  - `autoscale_max` is `null` (off) or a count from `instances` up to 50. `instances` is read
 *    first, so the bound is the instances after it was clamped. `null` is valid, and anything that
 *    is neither `null` nor a number is `null` and a change.
 *  - A setting a kind does not have is dropped, and is not a change. Users and outside services
 *    have no settings at all (the problem sets them), so whatever they carry is dropped.
 */

// ------------------------------------------------------------------------------------- the bar

/** What the Parts bar offers, in order. Users and outside services are placed by the problem. */
export const PART_KINDS_ON_BAR: PartKind[] = [
  'load_balancer', 'rate_limiter', 'cdn', 'service', 'cache', 'database', 'replica', 'queue',
  'worker',
]

/** The name of each kind, on the bar and on a part nobody labelled. */
export const PART_LABEL: Record<PartKind, string> = {
  users: 'Users',
  outside: 'Outside service',
  load_balancer: 'Load balancer',
  rate_limiter: 'Rate limiter',
  cdn: 'CDN',
  service: 'Service',
  cache: 'Cache',
  database: 'Database',
  replica: 'Read replica',
  queue: 'Queue',
  worker: 'Worker',
}

export function isPartKind(value: unknown): value is PartKind {
  return typeof value === 'string' && (PART_KINDS as readonly string[]).indexOf(value) >= 0
}

// ------------------------------------------------------------------------------------ settings

export type KnobSpec = {
  key: keyof Knobs
  label: string
  type: 'int' | 'bool' | 'size'
  min?: number
  max?: number
  /** An int setting that may also be `null` (autoscale off). */
  nullable?: true
  /** Another setting this one may not go below: autoscale up to is at least the instances. */
  min_from?: keyof Knobs
  default: number | boolean | string | null
}

/** The sizes of a database, smallest first. */
export type DbSize = 'S' | 'M' | 'L'
export const DB_SIZES: DbSize[] = ['S', 'M', 'L']

const MAX_INSTANCES = 50

const INSTANCES: KnobSpec = {
  key: 'instances', label: 'Instances', type: 'int', min: 1, max: MAX_INSTANCES, default: 2,
}
const AUTOSCALE: KnobSpec = {
  key: 'autoscale_max', label: 'Autoscale up to', type: 'int', min: 1, max: MAX_INSTANCES,
  nullable: true, min_from: 'instances', default: null,
}
const DEDUPE: KnobSpec = {
  key: 'dedupe', label: 'Dedupe by request id', type: 'bool', default: false,
}

/**
 * The settings of each kind, in the order they are read, shown and hashed (the table in spec 6.1).
 * Ranges are my call.
 */
export const KNOBS: Record<PartKind, KnobSpec[]> = {
  users: [],
  outside: [],
  load_balancer: [],
  rate_limiter: [
    {
      key: 'limit_per_caller', label: 'Limit per caller each second', type: 'int', min: 1,
      max: 1000, default: 20,
    },
  ],
  cdn: [],
  service: [
    INSTANCES,
    AUTOSCALE,
    {
      key: 'timeout_ms', label: 'Timeout to what it calls (ms)', type: 'int', min: 100,
      max: 30000, default: 2000,
    },
    { key: 'retries', label: 'Retries', type: 'int', min: 0, max: 5, default: 0 },
    { key: 'shed', label: 'Shed load when busy', type: 'bool', default: false },
    DEDUPE,
  ],
  cache: [{ key: 'size_gb', label: 'Size (GB)', type: 'int', min: 1, max: 64, default: 2 }],
  database: [
    { key: 'size', label: 'Size', type: 'size', default: 'M' },
    { key: 'standby', label: 'Standby for failover', type: 'bool', default: false },
  ],
  replica: [{ key: 'count', label: 'Replicas', type: 'int', min: 1, max: 10, default: 1 }],
  queue: [
    { key: 'durable', label: 'Durable', type: 'bool', default: true },
    {
      key: 'max_backlog', label: 'Max backlog', type: 'int', min: 1000, max: 10000000,
      default: 100000,
    },
  ],
  worker: [
    INSTANCES,
    AUTOSCALE,
    { key: 'retries', label: 'Retries', type: 'int', min: 0, max: 5, default: 3 },
    DEDUPE,
  ],
}

/** A fresh copy of a kind's settings, every one at its default. */
export function defaultKnobs(kind: PartKind): Knobs {
  const knobs: Record<string, number | boolean | string | null> = {}
  for (const spec of KNOBS[kind]) knobs[spec.key] = spec.default
  return knobs as Knobs
}

type Obj = Record<string, unknown>

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An own key's value, or `undefined`: a saved drawing's prototype is not its settings. */
function own(o: Obj, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined
}

type Reading = { value: number | boolean | string | null; changed: boolean }

function readKnob(spec: KnobSpec, stated: unknown, read: Obj): Reading {
  const refused: Reading = { value: spec.default, changed: true }
  if (spec.type === 'bool') {
    return typeof stated === 'boolean' ? { value: stated, changed: false } : refused
  }
  if (spec.type === 'size') {
    return stated === 'S' || stated === 'M' || stated === 'L'
      ? { value: stated, changed: false }
      : refused
  }
  if (stated === null && spec.nullable === true) return { value: null, changed: false }
  if (typeof stated !== 'number' || Number.isNaN(stated)) return refused
  let low = spec.min === undefined ? -Infinity : spec.min
  if (spec.min_from !== undefined) {
    const floor = read[spec.min_from]
    if (typeof floor === 'number' && floor > low) low = floor
  }
  const high = spec.max === undefined ? Infinity : spec.max
  const rounded = Math.floor(stated + 0.5)
  const value = Math.min(high, Math.max(low, rounded)) + 0
  return { value, changed: value !== stated }
}

/**
 * A part's settings from whatever a drawing holds, inside their ranges (the rules are in the
 * header of this file). `changed` says a setting that was there had to be corrected; a setting
 * that was simply missing does not count.
 */
export function clampKnobs(kind: PartKind, raw: unknown): { knobs: Knobs; changed: boolean } {
  const specs = KNOBS[kind]
  if (specs.length === 0) return { knobs: {}, changed: false }
  const stated = isObject(raw) ? raw : null
  let changed = raw !== undefined && stated === null
  const knobs: Record<string, number | boolean | string | null> = {}
  for (const spec of specs) {
    const value = stated === null ? undefined : own(stated, spec.key)
    if (value === undefined) {
      knobs[spec.key] = spec.default
      continue
    }
    const reading = readKnob(spec, value, knobs)
    knobs[spec.key] = reading.value
    if (reading.changed) changed = true
  }
  return { knobs: knobs as Knobs, changed }
}

// ----------------------------------------------------------------------------------- capacity

/**
 * What one instance of a part takes, and how long it takes: requests a second, base latency, and
 * for services and workers how many requests or jobs one instance holds at once (spec 6.1, 6.3).
 * A CDN takes everything, at 20 ms on a hit; a database's capacity is by size, and a read
 * replica reads as its database's size. Users and outside services have none here: the problem
 * sets an outside service's.
 */
export const CAPACITY = {
  load_balancer: { per_s: 50000, latency_ms: 1 },
  rate_limiter: { per_s: 50000, latency_ms: 1 },
  cdn: { per_s: Infinity, latency_ms: 20 },
  service: { per_s: 250, latency_ms: 15, in_flight: 64 },
  cache: { per_s: 30000, latency_ms: 1 },
  database: {
    reads_per_s: { S: 800, M: 2000, L: 5000 } as Record<DbSize, number>,
    writes_per_s: { S: 250, M: 600, L: 1500 } as Record<DbSize, number>,
    latency_ms: 4,
  },
  replica: { latency_ms: 4 },
  queue: { per_s: 20000, latency_ms: 2 },
  worker: { per_s: 50, latency_ms: 20, in_flight: 8 },
}

// ---------------------------------------------------------------------------------------- cost

/** Rupees a month (spec 6.1). A database's price is doubled with a standby. */
export const PRICE_INR = {
  load_balancer: 1500,
  rate_limiter: 1000,
  cdn: 3000,
  service_instance: 2500,
  cache_gb: 1500,
  database: { S: 6000, M: 12000, L: 24000 } as Record<DbSize, number>,
  queue: 2000,
  queue_durable: 3000,
  worker_instance: 2000,
}

/** `average` when it can be an average of instances, else what the part is set to. */
function instancesFor(set: number, average: number | undefined): number {
  return average !== undefined && Number.isFinite(average) && average >= 0 ? average : set
}

/**
 * What a part costs a month, in whole rupees. `averageInstances` is the average count over the
 * window for a part that autoscales (a service or a worker); without it, the setting counts. A
 * read replica costs its database's size price each, and it does not know its database, so the
 * caller says which size it follows (`databaseSize`, the default size when it follows none).
 */
export function monthlyCost(
  part: DesignPart,
  averageInstances?: number,
  databaseSize: DbSize = 'M',
): number {
  switch (part.kind) {
    case 'users':
    case 'outside':
      return 0
    case 'load_balancer':
      return PRICE_INR.load_balancer
    case 'rate_limiter':
      return PRICE_INR.rate_limiter
    case 'cdn':
      return PRICE_INR.cdn
    case 'service':
      return Math.round(
        PRICE_INR.service_instance * instancesFor(part.knobs.instances, averageInstances),
      )
    case 'cache':
      return PRICE_INR.cache_gb * part.knobs.size_gb
    case 'database':
      return PRICE_INR.database[part.knobs.size] * (part.knobs.standby ? 2 : 1)
    case 'replica':
      return PRICE_INR.database[databaseSize] * part.knobs.count
    case 'queue':
      return part.knobs.durable ? PRICE_INR.queue_durable : PRICE_INR.queue
    case 'worker':
      return Math.round(
        PRICE_INR.worker_instance * instancesFor(part.knobs.instances, averageInstances),
      )
  }
}
