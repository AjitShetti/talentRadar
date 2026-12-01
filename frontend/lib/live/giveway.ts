import type { PartKind, RunResult } from './types'

/**
 * The first part to give way (spec 6.5). Pure, with no DOM and no random numbers; every array is
 * made once, so watching a second allocates nothing.
 *
 * A part gives way at the first of these, and the first part to do so is named:
 *
 *  - **It had no healthy instance** while something was asking it for work: every instance dead,
 *    or the part down (`db_down`, `queue_down`). Reason `down`, or `outside_down` for an outside
 *    service. A part nothing asked in that second did not give way to anybody.
 *  - **Its backlog grew for ten seconds running**, each second more than the one before. The time
 *    is the first of those seconds. Reason `saturated`, or `retry_storm` when more than half of
 *    what was asked of the part in those ten seconds was a retry.
 *  - **A queue was over its max backlog** and dropped what arrived: `saturated`. A queue's backlog
 *    growing is its job, so a queue is named only for this and for being down; the workers
 *    draining it are what saturate.
 *
 * Users never give way. Two parts in the same second: the lower element id.
 *
 * The engine feeds a `Watch` once a second, after the second has been worked out, and asks
 * `firstToGiveWay` at the end. Once the second is past the first candidate by more than the length
 * of a run of growth, nothing later could be first, and the watch switches itself off.
 */

/** A backlog that grows this many seconds running has given way. */
export const GROWTH_RUN_S = 10

/** A backlog grew when it rose by more than this many requests, so that rounding is not growth. */
const GROWTH_EPSILON = 1e-6

/** Retries over this share of what a part was asked make the overload a retry storm. */
export const STORM_SHARE = 0.5

/** What the engine keeps up to date for the watch. All arrays are by part, in the engine's order. */
export interface WatchInputs {
  /** Per part, what it holds back as of this second. A queue's own is not read: its jobs are at its workers. */
  backlog: Float64Array
  /** The instances that can answer right now: none when the part is down. */
  healthy: (part: number) => number
  /** Whether anything in the day can take an instance away: a day with no events never needs `healthy`. */
  canFail: boolean
  /** This second, what was asked of each part, and the retries among that. */
  asked: Float64Array
  retried: Float64Array
  /** This second: 1 for a queue that dropped what arrived because it was over its max backlog. */
  full: Uint8Array
}

export interface Watch {
  /** Whether the engine still has to feed it. */
  active: boolean
  /** Looks at second `t`, now that it has been worked out. */
  second(t: number): void
  /** Per part: the first second of each kind of trouble, or -1. */
  downAt: Int32Array
  fullAt: Int32Array
  growAt: Int32Array
  /** Per part: 1 when the ten seconds that made its backlog count were mostly retries. */
  storm: Uint8Array
  ids: string[]
  outside: Uint8Array
}

/** The parts to watch, as the engine numbers them (`plan.parts`: no Users). */
export function createWatch(parts: readonly { id: string; kind: PartKind }[], inputs: WatchInputs): Watch {
  const P = parts.length
  const { backlog, healthy, asked, retried, full, canFail } = inputs
  const isQueue = Uint8Array.from(parts.map(part => (part.kind === 'queue' ? 1 : 0)))
  const outside = Uint8Array.from(parts.map(part => (part.kind === 'outside' ? 1 : 0)))
  const downAt = new Int32Array(P).fill(-1)
  const fullAt = new Int32Array(P).fill(-1)
  const growAt = new Int32Array(P).fill(-1)
  const storm = new Uint8Array(P)
  const before = new Float64Array(P)
  const run = new Int32Array(P)
  const runStart = new Int32Array(P)
  const runAsked = new Float64Array(P)
  const runRetried = new Float64Array(P)
  let best = Infinity

  const watch: Watch = {
    active: true,
    downAt, fullAt, growAt, storm,
    ids: parts.map(part => part.id),
    outside,
    second(t: number): void {
      for (let p = 0; p < P; p += 1) {
        if (canFail && downAt[p] < 0 && asked[p] > 0 && healthy(p) <= 0) {
          downAt[p] = t
          if (t < best) best = t
        }
        if (isQueue[p] === 1) {
          if (fullAt[p] < 0 && full[p] === 1) {
            fullAt[p] = t
            if (t < best) best = t
          }
          continue
        }
        if (growAt[p] >= 0) continue
        const now = backlog[p]
        if (now > before[p] + GROWTH_EPSILON) {
          if (run[p] === 0) {
            runStart[p] = t
            runAsked[p] = 0
            runRetried[p] = 0
          }
          run[p] += 1
          runAsked[p] += asked[p]
          runRetried[p] += retried[p]
          if (run[p] >= GROWTH_RUN_S) {
            growAt[p] = runStart[p]
            storm[p] = runRetried[p] > STORM_SHARE * runAsked[p] ? 1 : 0
            if (runStart[p] < best) best = runStart[p]
          }
        } else {
          run[p] = 0
        }
        before[p] = now
      }
      // A run found from now on began no earlier than the last GROWTH_RUN_S seconds.
      if (t - GROWTH_RUN_S > best) watch.active = false
    },
  }
  return watch
}

/** The part that gave way first, when and why, or `null` for a day nothing gave way in. */
export function firstToGiveWay(watch: Watch): RunResult['first_to_give_way'] {
  let part = -1
  let at = Infinity
  let reason: NonNullable<RunResult['first_to_give_way']>['reason'] = 'saturated'
  for (let p = 0; p < watch.ids.length; p += 1) {
    // Within one part, trouble that is certain comes before trouble that is a trend.
    if (watch.downAt[p] >= 0 && watch.downAt[p] < at) {
      part = p
      at = watch.downAt[p]
      reason = watch.outside[p] === 1 ? 'outside_down' : 'down'
    }
    if (watch.fullAt[p] >= 0 && watch.fullAt[p] < at) {
      part = p
      at = watch.fullAt[p]
      reason = 'saturated'
    }
    if (watch.growAt[p] >= 0 && watch.growAt[p] < at) {
      part = p
      at = watch.growAt[p]
      reason = watch.storm[p] === 1 ? 'retry_storm' : 'saturated'
    }
  }
  return part < 0 ? null : { part: watch.ids[part], reason, at }
}
