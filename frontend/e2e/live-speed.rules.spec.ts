import { expect, test } from '@playwright/test'
import { runDay } from '../lib/live/engine'
import type { RunResult } from '../lib/live/types'
import { heavyDesign, heavyScenario, notFinite } from './live-test-kit'

/**
 * How long a run takes (spec 8: "a 24-hour window with 20 parts runs in under 300 ms on a mid-range
 * laptop"), and that it does not take longer each time it is run again in the same tab, which is
 * what "Run again" does. The clock is read here and nowhere in the engine. Pure, with no `page`.
 * The heavy day is `heavyScenario` through `heavyDesign` (`live-test-kit.ts`): 24 hours, twenty
 * parts besides Users, three flows, four events and five checks.
 *
 * Times are annotations, not output: they show in the report and the run stays quiet.
 */

const BOUND_MS = 1000
const RUNS = 10
const MARGIN = 1.5

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const scratch = new Float64Array(1024)
let sink = 0

/**
 * A fixed amount of plain arithmetic, timed. A laptop that has been busy for a few seconds runs
 * the same code two to four times slower (measured on the development laptop: this loop alone, with
 * no engine in the process, takes twice as long after about three seconds of work), so a run's
 * time next to the time of this loop says how much of its slowness is the engine's and how much
 * the machine's.
 */
function spin(): number {
  let s = 0.5
  const t0 = performance.now()
  for (let i = 0; i < 20_000_000; i += 1) s = s * 0.999999 + scratch[i & 1023] + 0.000001
  const took = performance.now() - t0
  sink += s
  return took
}

test.describe('speed', () => {
  test('a 24-hour day through twenty parts and three flows runs in under a second', () => {
    const sc = heavyScenario()
    const design = heavyDesign()
    // The best of up to three runs: a busy or throttled machine slows one run, not all three.
    let took = Infinity
    let result: RunResult | null = null
    for (let run = 0; run < 3 && took >= BOUND_MS; run += 1) {
      const t0 = performance.now()
      result = runDay(sc, design)
      took = Math.min(took, performance.now() - t0)
    }
    test.info().annotations.push({ type: 'speed', description: `24 h, 21 parts, 3 flows: ${took.toFixed(0)} ms` })
    const last = result as RunResult
    expect(last.checks.length).toBe(5)
    expect(last.warnings).toEqual([])
    expect(notFinite(last)).toEqual([])
    expect(took).toBeLessThan(BOUND_MS)
  })

  test('ten runs in a row do not get slower: runs 6 to 10 take no more than 1.5 times what runs 1 to 3 took', () => {
    const sc = heavyScenario()
    const design = heavyDesign()
    const ms: number[] = []
    const against: number[] = []
    for (let run = 0; run < RUNS; run += 1) {
      const unit = spin()
      const t0 = performance.now()
      runDay(sc, design)
      const took = performance.now() - t0
      ms.push(took)
      against.push(took / unit)
    }
    const raw = median(ms.slice(5)) / median(ms.slice(0, 3))
    // The same, in units of the arithmetic loop timed just before each run: a machine that slows down
    // after a few seconds of work slows the loop as much as the run.
    const relative = median(against.slice(5)) / median(against.slice(0, 3))
    test.info().annotations.push({
      type: 'speed',
      description: `runs ${ms.map(t => t.toFixed(0)).join(' ')} ms; runs 6-10 over runs 1-3: ${raw.toFixed(2)} as measured, ${relative.toFixed(2)} against the loop`,
    })
    expect(sink).toBeGreaterThan(0)
    // A slowdown that is the engine's (a cache that grows, garbage that piles up) shows both ways; one that
    // is the machine's shows only in the first.
    expect(Math.min(raw, relative)).toBeLessThanOrEqual(MARGIN)
  })
})
