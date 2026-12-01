import { toSeconds } from '../lib/live/clock'
import { PART_LABEL, defaultKnobs } from '../lib/live/parts'
import type {
  DesignGraph, DesignPart, Flow, Knobs, LiveEvent, LiveScenario, PartKind, RouteStep, RunResult, Sample,
} from '../lib/live/types'

/**
 * Builders and readers shared by the pure Live day specs (`live-engine`, `live-failures`, ...):
 * tiny designs from `graph`, valid scenarios from `scenario`, and plain reads of a run. Not a spec
 * itself, so the runner never picks it up. Part ids sort the way their names read, so a test can
 * say which part comes first.
 */

export type Extra = { label?: string; outside?: string }
export type PartSpec = [id: string, kind: PartKind, knobs?: Partial<Knobs>, extra?: Extra]

/** A design from parts and calls, every setting at its default unless the test says otherwise. */
export function graph(parts: PartSpec[], calls: [string, string][], warnings: string[] = []): DesignGraph {
  return {
    parts: parts.map(([id, kind, knobs, extra]) => ({
      id,
      kind,
      label: extra?.label ?? PART_LABEL[kind],
      knobs: { ...defaultKnobs(kind), ...(knobs ?? {}) },
      ...(extra?.outside === undefined ? {} : { outside: extra.outside }),
    }) as DesignPart),
    calls,
    warnings,
  }
}

/**
 * A valid scenario: the engine refuses one that `validateScenario` would, so a test that states no
 * checks gets one harmless check on its first flow.
 */
export function scenario(over: Partial<LiveScenario> = {}): LiveScenario {
  const flows = over.flows ?? []
  return {
    version: 3,
    seed: 4207,
    window: ['11:00', '12:00'],
    users: { timeout_ms: 5000, retries: 0, retry_after_ms: 1000 },
    outside: [],
    flows,
    events: [],
    checks: flows.length > 0
      ? [{ id: 'watch', kind: 'errors', flow: flows[0].id, max_share: 1, label: 'Watch' }]
      : [],
    ...over,
  }
}

export function read(id: string, rate: [string, number][], over: Partial<Flow> = {}): Flow {
  return { id, label: `Flow ${id}`, op: 'read', rate, ...over }
}

export function write(id: string, rate: [string, number][], over: Partial<Flow> = {}): Flow {
  return { id, label: `Flow ${id}`, op: 'write', rate, ...over }
}

/** The sample at a time of day. Samples are 10 s apart from the start of the window. */
export function at(result: RunResult, clock: string): Sample {
  const t = toSeconds(clock)
  const found = result.samples.find(s => s.t === t)
  if (found === undefined) throw new Error(`No sample at ${clock}`)
  return found
}

export function peak(result: RunResult, part: string): RunResult['peaks'][number] {
  const found = result.peaks.find(p => p.part === part)
  if (found === undefined) throw new Error(`No peak for ${part}`)
  return found
}

/** The highest value a series reaches over the samples. */
export function top(result: RunResult, pick: (s: Sample) => number): number {
  let best = -Infinity
  for (const s of result.samples) best = Math.max(best, pick(s))
  return best
}

/** Users -> service -> database: the smallest design that answers a read and a write. */
export function plain(serviceKnobs: Partial<Knobs> = {}, dbKnobs: Partial<Knobs> = {}): DesignGraph {
  return graph(
    [['a-users', 'users'], ['b-svc', 'service', serviceKnobs], ['c-db', 'database', dbKnobs]],
    [['a-users', 'b-svc'], ['b-svc', 'c-db']],
  )
}

/** Paths to every number in a value that is not finite: a JSON round trip would turn each into null. */
export function notFinite(value: unknown, path = 'result'): string[] {
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [path]
  if (Array.isArray(value)) return value.flatMap((item, i) => notFinite(item, `${path}[${i}]`))
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) => notFinite(item, `${path}.${key}`))
  }
  return []
}

export function walk(step: RouteStep): RouteStep[] {
  return [step, ...step.calls.flatMap(walk)]
}

export function parts(step: RouteStep | null): string[] {
  return step === null ? [] : walk(step).map(s => s.part)
}

/** An event with a label, so a test says only what matters about it. */
export function liveEvent(over: Partial<LiveEvent> & Pick<LiveEvent, 'id' | 'at' | 'kind'>): LiveEvent {
  return { for_s: 60, label: `Event ${over.id}`, ...over }
}

/**
 * The heaviest design the specs build: twenty parts besides Users (a front door, five services, three
 * caches, two databases and their replicas, two queues, two workers and an outside service), wired
 * so that every kind of part takes traffic. Used by the speed spec and the golden cases.
 */
export function heavyDesign(): DesignGraph {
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

/** A whole day (00:00 to 23:59) for `heavyDesign`: three flows, four events, five checks. */
export function heavyScenario(): LiveScenario {
  return scenario({
    window: ['00:00', '23:59'],
    outside: [{ id: 'brook', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 }],
    flows: [
      read('page', [['00:00', 200], ['09:00', 2500], ['13:00', 5000], ['21:00', 800]], { cacheable: true, noise: 0.1, hit_by_gb: [[1, 0.5], [4, 0.85]], fresh_within_s: 30 }),
      read('feed', [['00:00', 100], ['12:00', 1500], ['23:00', 300]], { noise: 0.1 }),
      write('order', [['00:00', 10], ['12:00', 220], ['23:00', 30]], { noise: 0.1, effect: 'money', repeat_share: 0.02, must_store: true }),
    ],
    events: [
      liveEvent({ id: 'rush', at: '12:15', kind: 'spike', flow: 'page', factor: 1.5, for_s: 900 }),
      liveEvent({ id: 'kill', at: '10:00', kind: 'kill', target: 'service' }),
      liveEvent({ id: 'db', at: '14:00', kind: 'db_down', for_s: 240 }),
      liveEvent({ id: 'flush', at: '16:00', kind: 'cache_flush', for_s: 60 }),
    ],
    checks: [
      { id: 'fast', kind: 'latency', flow: 'page', p99_ms: 800, label: 'Fast' },
      { id: 'few', kind: 'errors', flow: 'feed', max_share: 0.05, label: 'Few errors' },
      { id: 'kept', kind: 'stored', flow: 'order', during: 'db', label: 'Kept' },
      { id: 'once', kind: 'duplicates', flow: 'order', label: 'Once' },
      { id: 'cost', kind: 'budget', inr: 500000, label: 'Cheap' },
    ],
  })
}
