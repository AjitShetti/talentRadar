import {
  SCALE_DOWN_AFTER_S, SCALE_DOWN_BELOW, SCALE_READY_S, SCALE_UP_ABOVE, SCALE_WINDOW_S,
} from './retries'

/**
 * Autoscaling of services and workers (spec 6.3). Above 70% utilisation averaged over the last 60
 * seconds a part adds one instance, which is ready 90 seconds later, up to its limit; below 30%
 * for 10 minutes it removes one, down to the instances it was set to. Pure, with no DOM and no
 * random numbers; the state is typed arrays made once, so a second of the run allocates nothing.
 *
 * Decisions start once a full minute has been seen, and only one instance is on its way at a
 * time. The minute starts again when an instance becomes ready, so that the next decision is made
 * on the part as it now is and not on the load it had before. Removing one restarts the ten
 * minutes: a part that stays quiet goes down one instance every ten minutes.
 */
export interface Autoscaler {
  /** Parts that can scale. */
  count: number
  /** Start of a second: an instance that was asked for 90 s ago joins. */
  begin(t: number): void
  /** End of a second, with its utilisation known: decides whether to ask for one or let one go. */
  end(t: number): void
}

/**
 * `limit[p]` is the most instances part `p` may grow to (0 for a part that does not scale),
 * `floor[p]` the instances it was set to, `instances` the live count the engine reads, and `util`
 * the utilisation of the second just run.
 */
export function createAutoscaler(
  limit: number[],
  floor: number[],
  instances: Float64Array,
  util: Float64Array,
): Autoscaler {
  const ids: number[] = []
  limit.forEach((max, p) => {
    if (max > floor[p]) ids.push(p)
  })
  const n = ids.length
  const ring = new Float64Array(n * SCALE_WINDOW_S)
  const filled = new Int32Array(n)
  const head = new Int32Array(n)
  const low = new Int32Array(n)
  const readyAt = new Float64Array(n).fill(-1)

  return {
    count: n,
    begin(t: number): void {
      for (let i = 0; i < n; i += 1) {
        if (readyAt[i] >= 0 && t >= readyAt[i]) {
          instances[ids[i]] += 1
          readyAt[i] = -1
          filled[i] = 0
          head[i] = 0
        }
      }
    },
    end(t: number): void {
      for (let i = 0; i < n; i += 1) {
        const p = ids[i]
        const at = i * SCALE_WINDOW_S
        ring[at + head[i]] = util[p]
        head[i] = head[i] + 1 === SCALE_WINDOW_S ? 0 : head[i] + 1
        if (filled[i] < SCALE_WINDOW_S) filled[i] += 1
        if (filled[i] < SCALE_WINDOW_S) continue
        let sum = 0
        for (let j = 0; j < SCALE_WINDOW_S; j += 1) sum += ring[at + j]
        const average = sum / SCALE_WINDOW_S
        if (readyAt[i] < 0 && average > SCALE_UP_ABOVE && instances[p] < limit[p]) readyAt[i] = t + SCALE_READY_S
        low[i] = average < SCALE_DOWN_BELOW ? low[i] + 1 : 0
        if (low[i] >= SCALE_DOWN_AFTER_S && readyAt[i] < 0 && instances[p] > floor[p]) {
          instances[p] -= 1
          low[i] = 0
        }
      }
    },
  }
}
