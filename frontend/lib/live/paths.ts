import { percentile99 } from './curves'
import type { Plan } from './plan'
import { TAIL_FACTOR } from './retries'

/**
 * How long a flow takes, second by second (spec 6.3), from the ways through its tree that the plan
 * lists: a hit or a miss at each cache and CDN, this replica or that, this service or that one.
 * Each way has a chance (what the even splits make of it, times the hit rates of the second) and a
 * time (the sum of the latencies of the parts it waits for). The **p99** of a flow is the 99th
 * percentile of the ways' times, times `TAIL_FACTOR`, in milliseconds. Its **delay** is the same
 * percentile of the time over everything the request sets off, the work behind a queue included,
 * with no tail factor and in seconds: a wait in a queue is not bad luck. For a flow with nothing
 * behind a queue it is how long the person waits. Pure; the arrays are made once.
 */
export interface Paths {
  /** Per flow: p99 in milliseconds, and delay in seconds, as of the last `run`. */
  p99: Float64Array
  delay: Float64Array
  /** Works them out for every flow from the parts' latencies and the hit rates now. */
  run(): void
}

export function createPaths(plan: Plan, latency: Float64Array, hitNow: Float64Array): Paths {
  const { ways } = plan
  const F = plan.flows.length
  const p99 = new Float64Array(F)
  const delay = new Float64Array(F)

  let widest = 1
  // A flow with no work behind a queue takes as long to finish as the person waits for it.
  const hasAsync = new Uint8Array(F)
  for (let f = 0; f < F; f += 1) {
    widest = Math.max(widest, ways.byFlow[f + 1] - ways.byFlow[f])
    for (let w = ways.byFlow[f]; w < ways.byFlow[f + 1]; w += 1) {
      const syncLength = ways.sync.start[w + 1] - ways.sync.start[w]
      if (ways.all.start[w + 1] - ways.all.start[w] !== syncLength) hasAsync[f] = 1
    }
  }
  const chance = new Float64Array(widest)
  const syncLat = new Float64Array(widest)
  const fullLat = new Float64Array(widest)
  const rank = new Int32Array(widest)

  const flowLatency = (f: number): void => {
    const first = ways.byFlow[f]
    const count = ways.byFlow[f + 1] - first
    for (let w = 0; w < count; w += 1) {
      const way = first + w
      let odds = ways.stat[way]
      for (let i = ways.hits.start[way]; i < ways.hits.start[way + 1]; i += 1) odds *= hitNow[ways.hits.list[i]]
      for (let i = ways.misses.start[way]; i < ways.misses.start[way + 1]; i += 1) {
        odds *= 1 - hitNow[ways.misses.list[i]]
      }
      let sync = 0
      for (let i = ways.sync.start[way]; i < ways.sync.start[way + 1]; i += 1) sync += latency[ways.sync.list[i]]
      let full = 0
      for (let i = ways.all.start[way]; i < ways.all.start[way + 1]; i += 1) full += latency[ways.all.list[i]]
      chance[w] = odds
      syncLat[w] = sync
      fullLat[w] = full
    }
    const slowest = percentile99(rank, count, syncLat, chance)
    p99[f] = slowest * TAIL_FACTOR * 1000
    delay[f] = hasAsync[f] === 1 ? percentile99(rank, count, fullLat, chance) : slowest
  }

  return {
    p99,
    delay,
    run(): void {
      for (let f = 0; f < F; f += 1) flowLatency(f)
    },
  }
}
