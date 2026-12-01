import { toSeconds } from '../lib/live/clock'
import { PART_LABEL, defaultKnobs } from '../lib/live/parts'
import type {
  DesignGraph, DesignPart, Flow, Knobs, LiveScenario, PartKind, RouteStep, RunResult, Sample,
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
