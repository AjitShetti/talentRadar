import { toSeconds } from './clock'
import type { Flow } from './types'

/**
 * The curves of the engine's model (spec 6.3), each a pure function of its inputs: how much a part
 * slows down as it fills, how much of its traffic a cache answers, how a flow's rate moves through
 * the day, and the percentile the p99 is read from. No DOM, no random numbers; arithmetic is only
 * `+ - * /` and comparisons, so every machine gives the same bits.
 */

/** The share of cacheable reads a CDN answers. My call: the spec gives it no hit rate. */
export const CDN_HIT = 0.95

/** Past this load a part's service time stops growing; its backlog is what grows then. */
const SATURATION = 0.97

// ------------------------------------------------------------------------------------ curves

/** How much slower a part is at utilisation `u` than idle (the header has the numbers). */
export function congestion(u: number): number {
  const x = u > 0 ? (u < SATURATION ? u : SATURATION) : 0
  const x2 = x * x
  return 1 + (x2 * x2 * x2) / (1 - x)
}

/** The hit rate of a cache of `gb` GB from the flow's listed `[GB, rate]` points, in size order. */
export function cacheHitRate(points: [number, number][] | undefined, gb: number): number {
  if (points === undefined || points.length === 0) return 0
  const first = points[0]
  if (gb <= first[0]) return first[1] * (gb > 0 ? gb / first[0] : 0)
  for (let i = 1; i < points.length; i += 1) {
    const [lowGb, lowRate] = points[i - 1]
    const [highGb, highRate] = points[i]
    if (gb <= highGb) return lowRate + ((gb - lowGb) / (highGb - lowGb)) * (highRate - lowRate)
  }
  return points[points.length - 1][1]
}

export interface RateLine {
  at: number[]
  level: number[]
}

export function rateLine(flow: Flow): RateLine {
  return { at: flow.rate.map(p => toSeconds(p[0])), level: flow.rate.map(p => p[1]) }
}

export function lineAt(line: RateLine, t: number): number {
  const n = line.at.length
  if (n === 0) return 0
  if (t <= line.at[0]) return line.level[0]
  for (let i = 1; i < n; i += 1) {
    if (t <= line.at[i]) {
      const span = line.at[i] - line.at[i - 1]
      if (span <= 0) return line.level[i]
      return line.level[i - 1] + ((t - line.at[i - 1]) / span) * (line.level[i] - line.level[i - 1])
    }
  }
  return line.level[n - 1]
}

/** A flow's requests a second at a second of the day, before noise. */
export function flowRateAt(flow: Flow, seconds: number): number {
  return lineAt(rateLine(flow), seconds)
}

/** Insertion sort of `count` indexes by `key`, smallest first; the scratch arrays are reused. */
function sortBy(order: Int32Array, count: number, key: Float64Array): void {
  for (let i = 0; i < count; i += 1) order[i] = i
  for (let i = 1; i < count; i += 1) {
    const at = order[i]
    let j = i - 1
    while (j >= 0 && key[order[j]] > key[at]) {
      order[j + 1] = order[j]
      j -= 1
    }
    order[j + 1] = at
  }
}

/** The 99th percentile of what `key` says about each of `count` ways, weighted by `weight`. */
export function percentile99(order: Int32Array, count: number, key: Float64Array, weight: Float64Array): number {
  sortBy(order, count, key)
  let total = 0
  for (let i = 0; i < count; i += 1) total += weight[i]
  const wanted = 0.99 * total
  let seen = 0
  for (let i = 0; i < count; i += 1) {
    seen += weight[order[i]]
    if (seen >= wanted - 1e-12) return key[order[i]]
  }
  return count > 0 ? key[order[count - 1]] : 0
}

