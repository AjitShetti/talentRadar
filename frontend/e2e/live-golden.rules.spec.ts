import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { runDay } from '../lib/live/engine'
import type { RunResult } from '../lib/live/types'
import { goldenCases } from './live-golden-cases'

/**
 * The engine's output, pinned. Every case in `live-golden-cases.ts` is run and the SHA-256 of
 * `JSON.stringify(runDay(...))` must equal the one in `live-golden/<case>.json`. A run is more than
 * a megabyte of JSON, so a file keeps hashes, not the run: one for the whole, one for each part of
 * a `RunResult` and one for each hour of its samples, so a mismatch names the part, and the hour,
 * that changed first.
 *
 * It is a guard for work that must not change a result (speed, a refactor). A change that is meant
 * to change results (the model, a check's rule) bumps `ENGINE_VERSION` or the scenario's version
 * and rewrites the files:
 *
 *     LIVE_GOLDEN_UPDATE=1 npx playwright test e2e/live-golden.rules.spec.ts
 *
 * and the diff of `live-golden/` is then the review of what moved. Pure, with no `page`.
 */

const DIR = join(__dirname, 'live-golden')
const SAMPLES_PER_HOUR = 360

interface Golden {
  /** What the case is, so a file reads on its own. */
  case: string
  samples: number
  sha256: string
  /** The hash of each field of the result, by name. */
  fields: Record<string, string>
  /** The hash of each hour of samples, from the first sample. */
  hours: string[]
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function fingerprint(name: string, result: RunResult): Golden {
  const { samples, ...rest } = result
  const fields: Record<string, string> = { samples: sha(JSON.stringify(samples)) }
  for (const key of Object.keys(rest).sort()) fields[key] = sha(JSON.stringify((rest as Record<string, unknown>)[key]))
  const hours: string[] = []
  for (let i = 0; i < samples.length; i += SAMPLES_PER_HOUR) hours.push(sha(JSON.stringify(samples.slice(i, i + SAMPLES_PER_HOUR))))
  return { case: name, samples: samples.length, sha256: sha(JSON.stringify(result)), fields, hours }
}

/** Which parts of a run differ from the golden, in words. */
function differences(want: Golden, got: Golden): string[] {
  const out: string[] = []
  if (want.samples !== got.samples) out.push(`${got.samples} samples, not ${want.samples}`)
  for (const key of Object.keys(want.fields)) if (want.fields[key] !== got.fields[key]) out.push(`field "${key}"`)
  const hour = want.hours.findIndex((h, i) => h !== got.hours[i])
  if (hour >= 0) out.push(`samples from hour ${hour} of the window (sample ${hour * SAMPLES_PER_HOUR})`)
  return out
}

const update = process.env.LIVE_GOLDEN_UPDATE === '1'

test.describe('golden runs', () => {
  const cases = goldenCases()

  test('the cases are many, have their own names, and use every kind of event and check', () => {
    expect(cases.length).toBeGreaterThanOrEqual(6)
    expect(new Set(cases.map(c => c.name)).size).toBe(cases.length)
    const events = new Set(cases.flatMap(c => c.scenario.events.map(e => e.kind)))
    expect([...events].sort()).toEqual(['abuse', 'cache_flush', 'db_down', 'kill', 'outside_down', 'queue_down', 'slow', 'spike'])
    const checks = new Set(cases.flatMap(c => c.scenario.checks.map(k => k.kind)))
    expect([...checks].sort()).toEqual(['budget', 'delay', 'duplicates', 'errors', 'fresh', 'latency', 'stored'])
  })

  test('and between them retries, dedupe, autoscale, replicas, a queue limit, shedding and a flow with no route', () => {
    const parts = cases.flatMap(c => c.design.parts)
    const knob = (test: (k: Record<string, unknown>) => boolean) => parts.some(p => test(p.knobs as Record<string, unknown>))
    expect(knob(k => typeof k.retries === 'number' && k.retries > 0)).toBe(true)
    expect(knob(k => k.dedupe === true)).toBe(true)
    expect(knob(k => typeof k.autoscale_max === 'number')).toBe(true)
    expect(knob(k => k.shed === true)).toBe(true)
    expect(knob(k => k.durable === false)).toBe(true)
    expect(knob(k => typeof k.max_backlog === 'number' && k.max_backlog < 100000)).toBe(true)
    expect(parts.some(p => p.kind === 'replica')).toBe(true)
    expect(cases.some(c => c.scenario.users.retries > 0)).toBe(true)
    expect(cases.some(c => c.design.warnings.length > 0)).toBe(true)
  })

  for (const c of cases) {
    test(`${c.name} is the run the engine always gave`, () => {
      const result = runDay(c.scenario, c.design)
      const got = fingerprint(c.name, result)
      const file = join(DIR, `${c.name}.json`)
      if (update) {
        mkdirSync(DIR, { recursive: true })
        writeFileSync(file, `${JSON.stringify(got, null, 2)}\n`)
        return
      }
      expect(existsSync(file), `${file} is missing: run with LIVE_GOLDEN_UPDATE=1 to write it`).toBe(true)
      const want = JSON.parse(readFileSync(file, 'utf8')) as Golden
      expect(differences(want, got), `${c.name} differs from its golden`).toEqual([])
      expect(got.sha256).toBe(want.sha256)
    })
  }
})
