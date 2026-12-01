import { toSeconds } from './clock'
import type { Plan } from './plan'
import { FAILOVER_S, HEALTH_CHECK_S, KILL_RESTART_S } from './retries'
import type { Flow, LiveEvent, LiveScenario, PartKind } from './types'

/**
 * What happens during the day (spec 6.4), turned into the state of each second: how much traffic
 * a flow carries, which instances are dead, which parts are down, how slow a part is and how cold
 * a cache is. Pure, with no DOM and no random numbers: nothing here draws from the seeded stream,
 * so a design without events runs as it did before, and one with events draws the same noise.
 *
 * Each event targets a kind of part, and when a design holds several of the kind it hits the one
 * carrying the most arrivals in the second the event starts (ties go to the lower element id),
 * for the whole of the event. A design with none of the kind has nothing to hit. A field an event
 * of its kind has no use for is ignored.
 *
 *  - `spike`: a flow's arrivals times `factor`, for `for_s`.
 *  - `abuse`: a flow marked `abuse` sends for `for_s`; a marked flow that no abuse event names
 *    sends all day, and an event that names a flow not marked does nothing.
 *  - `kill`: one instance of the part `target` names is dead for `KILL_RESTART_S` (120 s), whatever
 *    `for_s` says. A part with one instance is down for that long, and a queue that is not durable
 *    loses its backlog when it is killed, as when it goes down.
 *  - `db_down`: a database is down for `for_s`, or for `FAILOVER_S` (30 s) with a standby.
 *  - `queue_down`, `outside_down`: a queue, or the outside service the event names, is down for `for_s`.
 *  - `slow`: the part `target` names takes `factor` times as long for `for_s`.
 *  - `cache_flush`: a cache is empty and climbs back in a line over the scenario's `cache_warmup_s`.
 */

type EventKind = LiveEvent['kind']

/** The part an event hits, by kind of part, or `null` for an event that hits a flow. */
function wantedKind(event: LiveEvent): PartKind | null {
  switch (event.kind) {
    case 'kill':
    case 'slow':
      return event.target ?? null
    case 'db_down':
      return 'database'
    case 'cache_flush':
      return 'cache'
    case 'queue_down':
      return 'queue'
    case 'outside_down':
      return 'outside'
    default:
      return null
  }
}

/** Finds the part of a kind with the most arrivals, or -1 when the design has none. */
export type PickPart = (kind: PartKind, outside: string | undefined) => number

export interface Events {
  /** How many events there are, and whether any of them flushes a cache. */
  count: number
  hasFlush: boolean
  /**
   * Per event, in the order of the scenario's list: the second it starts and the second it ends
   * (the first without it), as the engine ran it. A kill lasts its restart time and a flush its
   * warm-up, whatever `for_s` says, and a database with a standby is back after its failover, which
   * is known once the event has started. `checks.ts` judges a check `during` an event over this span.
   */
  starts: Float64Array
  ends: Float64Array
  /** Per flow, this second: what its arrivals are multiplied by, and whether an abuse event is on it. */
  spike: Float64Array
  abuseOn: Uint8Array
  /** Per flow: a flow marked as abuse that an abuse event names sends only while one is on. */
  gated: Uint8Array
  /** Per part, this second: instances dead, of those the ones a balancer still sends to, whether it is down. */
  dead: Float64Array
  undetected: Float64Array
  down: Uint8Array
  /** Per part: how many times as long it takes, and how much of its hit rate a flush has left. */
  slow: Float64Array
  warm: Float64Array
  flowsAt(t: number): void
  /**
   * The state of the parts at second `t`. Called for each second of the run in order: before the first
   * event that hits a part starts, and after the last has ended, the arrays hold their defaults and
   * the call returns at once.
   */
  partsAt(t: number, pick: PickPart, started: (kind: EventKind, part: number) => void): void
}

export function createEvents(
  scenario: LiveScenario,
  flows: Flow[],
  partCount: number,
  hasStandby: (part: number) => boolean,
  warmupS: number,
): Events {
  const list = Array.isArray(scenario.events) ? scenario.events : []
  const count = list.length
  const F = flows.length
  const flowIndex = new Map<string, number>()
  flows.forEach((flow, f) => flowIndex.set(flow.id, f))

  const kind: EventKind[] = list.map(e => e.kind)
  const wanted = list.map(wantedKind)
  const outsideOf = list.map(e => e.outside)
  const start = new Float64Array(count)
  const end = new Float64Array(count)
  const length = new Float64Array(count)
  const flow = new Int32Array(count).fill(-1)
  const factor = new Float64Array(count)
  const target = new Int32Array(count).fill(-1)
  const resolved = new Uint8Array(count)
  list.forEach((e, i) => {
    start[i] = toSeconds(e.at)
    length[i] = e.for_s
    end[i] = e.kind === 'kill' ? start[i] + KILL_RESTART_S : e.kind === 'cache_flush' ? start[i] + warmupS : start[i] + e.for_s
    const f = e.flow === undefined ? undefined : flowIndex.get(e.flow)
    if (f !== undefined) flow[i] = f
    factor[i] = e.factor ?? 1
  })

  const spike = new Float64Array(F).fill(1)
  const abuseOn = new Uint8Array(F)
  const gated = new Uint8Array(F)
  for (let e = 0; e < count; e += 1) {
    if (kind[e] === 'abuse' && flow[e] >= 0 && flows[flow[e]].abuse === true) gated[flow[e]] = 1
  }
  const dead = new Float64Array(partCount)
  const undetected = new Float64Array(partCount)
  const down = new Uint8Array(partCount)
  const slow = new Float64Array(partCount).fill(1)
  const warm = new Float64Array(partCount).fill(1)
  // The events that hit a part: before the first starts, and after the last has ended and been
  // looked at once more, every second would only write the defaults the arrays already hold.
  let firstPartStart = Infinity
  let lastPartEnd = -Infinity
  let unresolved = 0
  for (let e = 0; e < count; e += 1) {
    if (wanted[e] === null) continue
    unresolved += 1
    if (start[e] < firstPartStart) firstPartStart = start[e]
    if (end[e] > lastPartEnd) lastPartEnd = end[e]
  }
  let settled = false

  return {
    count,
    hasFlush: kind.indexOf('cache_flush') >= 0,
    starts: start,
    ends: end,
    spike, abuseOn, gated, dead, undetected, down, slow, warm,
    flowsAt(t: number): void {
      spike.fill(1)
      abuseOn.fill(0)
      for (let e = 0; e < count; e += 1) {
        const f = flow[e]
        if (f < 0 || t < start[e] || t >= start[e] + length[e]) continue
        if (kind[e] === 'spike') spike[f] *= factor[e]
        else if (kind[e] === 'abuse') abuseOn[f] = 1
      }
    },
    partsAt(t: number, pick: PickPart, started: (k: EventKind, part: number) => void): void {
      if (t < firstPartStart || settled) return
      dead.fill(0)
      undetected.fill(0)
      down.fill(0)
      slow.fill(1)
      warm.fill(1)
      for (let e = 0; e < count; e += 1) {
        const k = kind[e]
        if (wanted[e] === null || t < start[e]) continue
        if (resolved[e] === 0) {
          resolved[e] = 1
          unresolved -= 1
          target[e] = pick(wanted[e] as PartKind, outsideOf[e])
          if (target[e] >= 0) {
            if (k === 'db_down' && hasStandby(target[e])) end[e] = start[e] + Math.min(length[e], FAILOVER_S)
            started(k, target[e])
          }
        }
        const p = target[e]
        if (p < 0 || t >= end[e]) continue
        if (k === 'kill') {
          dead[p] += 1
          if (t < start[e] + HEALTH_CHECK_S) undetected[p] += 1
        } else if (k === 'db_down' || k === 'queue_down' || k === 'outside_down') {
          down[p] = 1
        } else if (k === 'slow') {
          slow[p] *= factor[e]
        } else if (k === 'cache_flush') {
          const climbed = (t - start[e]) / warmupS
          if (climbed < warm[p]) warm[p] = climbed
        }
      }
      if (unresolved === 0 && t >= lastPartEnd) settled = true
    },
  }
}

/**
 * The part of a kind that carries the most arrivals, estimated for the second an event starts from
 * that second's rates (`rate`), the even splits of the routes and the hit rates of the caches and
 * CDNs in front (`hitBase`). It leaves out what a rate limiter drops, what retries add and what a
 * saturated part sheds, which would not change which of two parts of a kind is the busier by much.
 * The first of equal parts, by element id, wins; a design with none of the kind gets -1.
 */
export function createPicker(plan: Plan, rate: Float64Array, hitBase: Float64Array): PickPart {
  const { parts, nodePart, nodeFlow, nodeParent, nodeAbs } = plan
  const N = plan.nodeCount
  const front = parts.map(part => part.kind === 'cache' || part.kind === 'cdn')
  const reach = new Float64Array(N)
  const arrivals = new Float64Array(parts.length)
  return (kind, outside) => {
    arrivals.fill(0)
    for (let n = 0; n < N; n += 1) {
      const parent = nodeParent[n]
      reach[n] = parent < 0 ? 1 : reach[parent] * (front[nodePart[parent]] ? 1 - hitBase[parent] : 1)
      arrivals[nodePart[n]] += rate[nodeFlow[n]] * nodeAbs[n] * reach[n]
    }
    let best = -1
    for (let p = 0; p < parts.length; p += 1) {
      const part = parts[p]
      if (part.kind !== kind) continue
      if (kind === 'outside' && outside !== undefined && part.outside !== outside) continue
      if (best < 0 || arrivals[p] > arrivals[best]) best = p
    }
    return best
  }
}
