import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { readDesign } from '../lib/live/design'
import { clampKnobs } from '../lib/live/parts'
import type { LiveScenario, PartKind } from '../lib/live/types'

/**
 * The settings clamp and the reading of a drawing's parts, against the cases that
 * `domain/practice_live.py` is tested with too. It imports the pure rules and uses no `page`.
 *
 * The server stores a run with the label of the part that gave way and a hash of the drawing's
 * parts, and it reads both from the stored drawing with Python copies of `clampKnobs` and
 * `readDesign`. `live-design-cases.json` is the one file both suites read: a case answered
 * differently by one of them fails in its own suite. Add a case there, never here.
 */

type KnobCase = {
  name: string
  kind: PartKind
  /** Absent: the part states no `knobs` at all. */
  raw?: unknown
  knobs: Record<string, number | boolean | string | null>
  changed: boolean
}

type SceneCase = {
  name: string
  elements: unknown[]
  parts: { id: string; kind: PartKind; label: string }[]
  calls: [string, string][]
}

const SHARED = JSON.parse(readFileSync(join(__dirname, 'live-design-cases.json'), 'utf8')) as {
  knobs: KnobCase[]
  scenes: SceneCase[]
}

// The cases hold no users twice and no outside service, so what the scenario says changes nothing.
const NO_SCENARIO = { outside: [], flows: [] } as unknown as LiveScenario

test('the shared cases are well formed', () => {
  expect(SHARED.knobs.length).toBeGreaterThan(50)
  expect(SHARED.scenes.length).toBeGreaterThan(15)
  for (const list of [SHARED.knobs, SHARED.scenes]) {
    const names = list.map(c => c.name)
    expect(new Set(names).size).toBe(names.length)
  }
  // Both answers are covered, or a clamp that changes nothing would pass.
  expect(SHARED.knobs.some(c => c.changed)).toBe(true)
  expect(SHARED.knobs.some(c => !c.changed)).toBe(true)
})

test.describe('clampKnobs on the shared cases', () => {
  for (const c of SHARED.knobs) {
    test(c.name, () => {
      expect(clampKnobs(c.kind, c.raw)).toEqual({ knobs: c.knobs, changed: c.changed })
    })
  }
})

test.describe('readDesign on the shared cases', () => {
  for (const c of SHARED.scenes) {
    test(c.name, () => {
      const read = readDesign(c.elements, NO_SCENARIO)
      expect(read.parts.map(p => ({ id: p.id, kind: p.kind, label: p.label }))).toEqual(c.parts)
      expect(read.calls).toEqual(c.calls)
    })
  }
})
