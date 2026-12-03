import { expect, test } from '@playwright/test'
import {
  PART_HEIGHT,
  PART_WIDTH,
  asPart,
  clearSpot,
  isPlainShape,
  isSceneElement,
  missingParts,
  partData,
  partFor,
  partSkeleton,
  sameKnobs,
  startingParts,
  withKnobs,
} from '../lib/live/board'
import { PART_KINDS_ON_BAR, PRICE_INR, defaultKnobs } from '../lib/live/parts'
import { readDesign } from '../lib/live/design'
import { PART_KINDS } from '../lib/live/types'
import type { Knobs, LiveScenario } from '../lib/live/types'

/**
 * The pure rules behind the Parts bar and the knob panel (spec 5, 9.1), run on `lib/live/board.ts`
 * itself: no `page`, no Excalidraw. What a part looks like as a drawing, how a setting is written
 * back, which parts the problem places and which are missing, and what the panel reads for the
 * selected one. The skeleton goes through `convertToExcalidrawElements` in the component, so its
 * shape is pinned here and the conversion is checked in the browser.
 */

type El = Record<string, unknown>

const SCENARIO: LiveScenario = {
  version: 1,
  seed: 4207,
  window: ['11:00', '15:00'],
  users: { timeout_ms: 5000, retries: 2, retry_after_ms: 1000 },
  outside: [
    { id: 'brookpay', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 },
    { id: 'texto', label: 'Texto', takes: ['reads'], capacity: 100, latency_ms: 60 },
  ],
  flows: [
    { id: 'status', label: 'Check order status', op: 'read', rate: [['11:00', 300], ['13:30', 600]] },
  ],
  events: [],
  checks: [],
}

const NO_OUTSIDE: LiveScenario = { ...SCENARIO, outside: [] }

/** A drawn shape with `customData`, as the board holds it. */
function shape(id: string, data: unknown, over: El = {}): El {
  return { id, type: 'rectangle', x: 0, y: 0, width: 160, height: 64, isDeleted: false, customData: data, ...over }
}

function part(id: string, kind: string, knobs?: unknown, over: El = {}): El {
  return shape(id, { tr: { v: 1, kind, ...(knobs === undefined ? {} : { knobs }) } }, over)
}

function label(id: string, text: string, containerId: string): El {
  return { id, type: 'text', text, originalText: text, containerId, isDeleted: false }
}

function arrow(id: string, from: string, to: string): El {
  return {
    id, type: 'arrow', isDeleted: false,
    startBinding: { elementId: from, focus: 0, gap: 4 }, endBinding: { elementId: to, focus: 0, gap: 4 },
  }
}

// ------------------------------------------------------------------------------- partSkeleton

test('a part is a 160 by 64 rectangle with a bound label and its kind and default settings in customData.tr', () => {
  const made = partSkeleton('service', { x: 10, y: 20 }, 'Orders API')
  expect(made).toHaveLength(1)
  const box = made[0] as El
  expect(box.type).toBe('rectangle')
  expect([box.x, box.y, box.width, box.height]).toEqual([10, 20, PART_WIDTH, PART_HEIGHT])
  expect([PART_WIDTH, PART_HEIGHT]).toEqual([160, 64])
  expect(box.label).toMatchObject({ text: 'Orders API' })
  expect(box.customData).toEqual({ tr: { v: 1, kind: 'service', knobs: defaultKnobs('service') } })
  expect(box.strokeStyle, 'an ordinary part is drawn as the person would draw it').toBeUndefined()
})

test('every kind on the bar makes a part that reads back as itself', () => {
  for (const kind of PART_KINDS_ON_BAR) {
    const box = partSkeleton(kind, { x: 0, y: 0 }, 'x')[0] as El
    expect(partData(box), kind).toEqual({ v: 1, kind, knobs: defaultKnobs(kind) })
  }
})

test('Users and an outside service are dotted, so they read as placed by the problem', () => {
  const users = partSkeleton('users', { x: 0, y: 0 }, 'Users')[0] as El
  expect(users.strokeStyle).toBe('dotted')
  expect(users.customData).toEqual({ tr: { v: 1, kind: 'users', knobs: {} } })

  const outside = partSkeleton('outside', { x: 0, y: 0 }, 'Brookpay', 'brookpay')[0] as El
  expect(outside.strokeStyle).toBe('dotted')
  expect(outside.customData).toEqual({ tr: { v: 1, kind: 'outside', knobs: {}, outside: 'brookpay' } })

  const service = partSkeleton('service', { x: 0, y: 0 }, 'Orders API', 'brookpay')[0] as El
  expect((service.customData as { tr: El }).tr.outside, 'only an outside service names an outside').toBeUndefined()
})

test('each skeleton has its own settings, so editing one part never edits the next', () => {
  const a = partSkeleton('service', { x: 0, y: 0 }, 'A')[0] as { customData: { tr: { knobs: Knobs } } }
  const b = partSkeleton('service', { x: 0, y: 0 }, 'B')[0] as { customData: { tr: { knobs: Knobs } } }
  a.customData.tr.knobs.instances = 9
  expect(b.customData.tr.knobs.instances).toBe(2)
  expect(defaultKnobs('service').instances).toBe(2)
})

// ---------------------------------------------------------------------------------- partData

test('partData reads back what the skeleton wrote, with the settings inside their ranges', () => {
  expect(partData(part('a', 'service', { instances: 4 }))).toEqual({
    v: 1, kind: 'service', knobs: { ...defaultKnobs('service'), instances: 4 },
  })
  const wild = partData(part('a', 'service', { instances: 1e9, retries: -3, shed: 'yes', timeout_ms: 0.4 }))
  expect(wild?.knobs).toEqual({ ...defaultKnobs('service'), instances: 50, retries: 0, shed: false, timeout_ms: 100 })
  expect(partData(part('a', 'database'))?.knobs, 'a part with no settings stated has the defaults').toEqual(defaultKnobs('database'))
  expect(partData(part('a', 'cdn', { size: 'L', instances: 9 }))?.knobs, 'a setting the kind does not have is dropped').toEqual({})
})

test('partData keeps the outside service a part names, and only for an outside service', () => {
  const outside = shape('o', { tr: { v: 1, kind: 'outside', outside: 'brookpay' } })
  expect(partData(outside)).toEqual({ v: 1, kind: 'outside', knobs: {}, outside: 'brookpay' })
  expect(partData(shape('o', { tr: { v: 1, kind: 'service', outside: 'brookpay' } }))?.outside).toBeUndefined()
  expect(partData(shape('o', { tr: { v: 1, kind: 'outside', outside: 7 } }))?.outside).toBeUndefined()
})

test('partData is null for anything that is not a live shape carrying a kind of part', () => {
  const junk: unknown[] = [
    null, undefined, 7, 'part', [], {},
    shape('a', undefined),
    shape('a', null),
    shape('a', 'tr'),
    shape('a', []),
    shape('a', { tr: null }),
    shape('a', { tr: 'service' }),
    shape('a', { tr: [] }),
    shape('a', { tr: {} }),
    shape('a', { tr: { kind: 'sevice' } }),
    shape('a', { tr: { kind: 3 } }),
    shape('a', { tr: { kind: '__proto__' } }),
    part('a', 'service', undefined, { type: 'text' }),
    part('a', 'service', undefined, { type: 'arrow' }),
    part('a', 'service', undefined, { type: 'line' }),
    part('a', 'service', undefined, { type: 'freedraw' }),
    part('a', 'service', undefined, { isDeleted: true }),
  ]
  for (const one of junk) expect(partData(one), JSON.stringify(one)).toBeNull()
  for (const type of ['rectangle', 'ellipse', 'diamond']) {
    expect(partData(part('a', 'queue', undefined, { type }))?.kind, type).toBe('queue')
  }
})

test('partData does not read a setting from the prototype', () => {
  const polluted = JSON.parse('{"tr":{"kind":"service","knobs":{"__proto__":{"instances":9}}}}')
  expect(partData(shape('a', polluted))?.knobs.instances).toBe(2)
})

// ---------------------------------------------------------------------------------- withKnobs

test('withKnobs returns the new customData and keeps every other key', () => {
  const element = shape('a', {
    note: 'mine', other: { deep: [1, 2] },
    tr: { v: 1, kind: 'service', knobs: defaultKnobs('service'), outside: undefined },
  })
  const next = withKnobs(element, { ...defaultKnobs('service'), instances: 5, shed: true })
  expect(next.note).toBe('mine')
  expect(next.other).toEqual({ deep: [1, 2] })
  expect(next.tr).toMatchObject({ v: 1, kind: 'service', knobs: { ...defaultKnobs('service'), instances: 5, shed: true } })
  expect((element.customData as { tr: { knobs: Knobs } }).tr.knobs.instances, 'the element is not edited').toBe(2)
})

test('withKnobs clamps whatever it is given, by the kind the element carries', () => {
  const element = part('a', 'service', defaultKnobs('service'))
  const wild = withKnobs(element, { instances: 1e9, retries: 2.5, timeout_ms: 5, shed: true, size: 'L', limit_per_caller: 4 } as unknown as Knobs)
  const { knobs } = (wild as { tr: { knobs: Knobs } }).tr
  expect(knobs.instances).toBe(50)
  expect(knobs.retries).toBe(3)
  expect(knobs.timeout_ms).toBe(100)
  expect(knobs.shed).toBe(true)
  expect(knobs.autoscale_max, 'a setting not stated takes its default').toBeNull()
  expect(Object.keys(knobs).sort(), 'a setting the kind lacks is dropped').toEqual(Object.keys(defaultKnobs('service')).sort())
})

test('withKnobs keeps autoscale from going under the instances', () => {
  const element = part('a', 'worker', defaultKnobs('worker'))
  const up = withKnobs(element, { ...defaultKnobs('worker'), instances: 6, autoscale_max: 3 })
  expect((up as { tr: { knobs: Knobs } }).tr.knobs).toMatchObject({ instances: 6, autoscale_max: 6 })
  const off = withKnobs(element, { ...defaultKnobs('worker'), autoscale_max: null })
  expect((off as { tr: { knobs: Knobs } }).tr.knobs.autoscale_max).toBeNull()
})

test('withKnobs leaves what is not a part exactly as it was', () => {
  expect(withKnobs(shape('a', { note: 1 }), { instances: 3 })).toEqual({ note: 1 })
  expect(withKnobs(shape('a', undefined), { instances: 3 })).toEqual({})
  expect(withKnobs(null, { instances: 3 })).toEqual({})
  expect(withKnobs(part('a', 'service', undefined, { type: 'text' }), { instances: 3 })).toEqual({ tr: { v: 1, kind: 'service' } })
})

test('withKnobs keeps the outside a part names and never gives Users a setting', () => {
  const outside = shape('o', { tr: { v: 1, kind: 'outside', outside: 'texto' } })
  expect(withKnobs(outside, { instances: 9 })).toEqual({ tr: { v: 1, kind: 'outside', outside: 'texto', knobs: {} } })
  expect(withKnobs(part('u', 'users'), { instances: 9 })).toEqual({ tr: { v: 1, kind: 'users', knobs: {} } })
})

test('sameKnobs compares the settings a kind has, and nothing else', () => {
  expect(sameKnobs('service', defaultKnobs('service'), { ...defaultKnobs('service') })).toBe(true)
  expect(sameKnobs('service', defaultKnobs('service'), { ...defaultKnobs('service'), retries: 1 })).toBe(false)
  expect(sameKnobs('service', defaultKnobs('service'), { ...defaultKnobs('service'), autoscale_max: 4 })).toBe(false)
  expect(sameKnobs('database', { size: 'M', standby: false }, { size: 'M', standby: false, instances: 7 })).toBe(true)
  expect(sameKnobs('cdn', {}, { instances: 1 })).toBe(true)
})

// ----------------------------------------------------------------------------- startingParts

test('startingParts puts Users first and to the left of every outside service', () => {
  const placed = startingParts(SCENARIO)
  expect(placed.map(p => [p.kind, p.label, p.outside])).toEqual([
    ['users', 'Users', undefined], ['outside', 'Brookpay', 'brookpay'], ['outside', 'Texto', 'texto'],
  ])
  const [users, ...rest] = placed
  for (const outside of rest) {
    expect(users.at.x + PART_WIDTH, `Users end before ${outside.label} begins`).toBeLessThan(outside.at.x)
  }
})

test('startingParts stacks the outside services without touching, and centres Users beside them', () => {
  const placed = startingParts(SCENARIO)
  const [users, first, second] = placed
  expect(first.at.x).toBe(second.at.x)
  expect(second.at.y - first.at.y, 'a gap between two stacked boxes').toBeGreaterThan(PART_HEIGHT)
  expect(users.at.y + PART_HEIGHT / 2, 'Users sit at the middle of the stack').toBeCloseTo((first.at.y + second.at.y + PART_HEIGHT) / 2, 6)
})

test('on a narrow board Users and the outside services are placed inside the visible width', () => {
  // `width` is what is on screen, in the board's own units, centred on the point `at` is measured from.
  for (const width of [320, 375, 480, 600, 699]) {
    const half = width / 2
    for (const placed of [startingParts(SCENARIO, width), startingParts(NO_OUTSIDE, width)]) {
      for (const p of placed) {
        expect(p.at.x, `${p.label} starts on screen at ${width}`).toBeGreaterThanOrEqual(-half)
        expect(p.at.x + PART_WIDTH, `${p.label} ends on screen at ${width}`).toBeLessThanOrEqual(half)
      }
    }
    // Users still sit to the left of the outside services and do not cover them.
    const [users, outside] = startingParts(SCENARIO, width)
    expect(users.at.x + PART_WIDTH, `Users end before ${outside.label} at ${width}`).toBeLessThanOrEqual(outside.at.x)
  }
})

test('a board of 700 or more, or of a width nobody knows, places the parts as it always did', () => {
  const wide = startingParts(SCENARIO)
  for (const width of [700, 1280, Infinity, Number.NaN, 0, -5]) {
    expect(startingParts(SCENARIO, width), `width ${width}`).toEqual(wide)
  }
  expect(wide[0].at.x).toBe(-300)
})

test('the narrower the board the nearer the middle the parts sit, and never past the middle or each other', () => {
  const at = (width: number) => startingParts(SCENARIO, width).map(p => p.at.x)
  const [users699, outside699] = at(699)
  const [users400, outside400] = at(400)
  expect(users400).toBeGreaterThan(users699)
  expect(outside400).toBeLessThan(outside699)
  // Too narrow for both to be whole on screen: they stop at touching rather than crossing.
  const [usersTiny, outsideTiny] = at(200)
  expect(usersTiny + PART_WIDTH).toBeLessThanOrEqual(outsideTiny)
})

test('startingParts has only Users when the problem names no outside service', () => {
  const placed = startingParts(NO_OUTSIDE)
  expect(placed).toHaveLength(1)
  expect(placed[0]).toMatchObject({ kind: 'users', label: 'Users' })
  expect(placed[0].at.y + PART_HEIGHT / 2).toBe(0)
})

test('an element the board will take has a text id, a type and a number for a version', () => {
  const ok = { id: 'a', type: 'rectangle', version: 3 }
  expect(isSceneElement(ok)).toBe(true)
  expect(isSceneElement({ ...ok, version: 0 })).toBe(true)
  // The board adds up versions to tell an edit from a pan: a missing or non-numeric one makes the sum NaN and every pan a save.
  for (const bad of [
    { id: 'a', type: 'rectangle' }, { ...ok, version: '3' }, { ...ok, version: Number.NaN }, { ...ok, version: Infinity },
    { ...ok, id: '' }, { ...ok, id: 4 }, { ...ok, type: undefined }, { ...ok, type: 7 }, null, undefined, 'a', 3, [ok],
  ]) {
    expect(isSceneElement(bad), JSON.stringify(bad)).toBe(false)
  }
})

test('startingParts ignores an outside entry that is not one', () => {
  const odd = { ...SCENARIO, outside: [null, { id: 4 }, { id: 'ok', label: 'Okay' }, 'x'] } as unknown as LiveScenario
  expect(startingParts(odd).map(p => p.outside)).toEqual([undefined, 'ok'])
  expect(startingParts({ ...SCENARIO, outside: undefined } as unknown as LiveScenario)).toHaveLength(1)
})

test('what startingParts places is what readDesign counts, with a warning for nothing', () => {
  const elements: El[] = []
  for (const [i, p] of startingParts(SCENARIO).entries()) {
    const box = partSkeleton(p.kind, p.at, p.label, p.outside)[0] as El
    const id = `p${i}`
    elements.push({ ...box, id, type: 'rectangle', isDeleted: false }, label(`${id}-t`, p.label, id))
  }
  const design = readDesign(elements, SCENARIO)
  expect(design.parts.map(p => [p.kind, p.outside, p.label])).toEqual([
    ['users', undefined, 'Users'], ['outside', 'brookpay', 'Brookpay'], ['outside', 'texto', 'Texto'],
  ])
  expect(design.warnings.filter(w => !w.startsWith('Nothing calls'))).toEqual([])
})

// ---------------------------------------------------------------------------- missingParts

test('on a blank board every part the problem places is missing', () => {
  expect(missingParts(SCENARIO, []).map(p => p.label)).toEqual(['Users', 'Brookpay', 'Texto'])
})

test('a part that is on the board stops being missing, and a plain shape does not stand for one', () => {
  const withUsers = [part('u', 'users')]
  expect(missingParts(SCENARIO, withUsers).map(p => p.label)).toEqual(['Brookpay', 'Texto'])
  const withBoth = [part('u', 'users'), shape('o', { tr: { v: 1, kind: 'outside', outside: 'texto' } })]
  expect(missingParts(SCENARIO, withBoth).map(p => p.label)).toEqual(['Brookpay'])
  expect(missingParts(SCENARIO, [shape('r', undefined), part('s', 'service')]).map(p => p.label)).toEqual(['Users', 'Brookpay', 'Texto'])
})

test('a deleted part is missing again, and a second Users part changes nothing', () => {
  expect(missingParts(NO_OUTSIDE, [part('u', 'users', undefined, { isDeleted: true })]).map(p => p.kind)).toEqual(['users'])
  expect(missingParts(NO_OUTSIDE, [part('u', 'users'), part('v', 'users')])).toEqual([])
})

test('an outside service of another problem does not stand for one of this', () => {
  const foreign = shape('o', { tr: { v: 1, kind: 'outside', outside: 'zomato' } })
  expect(missingParts(SCENARIO, [foreign]).map(p => p.label)).toEqual(['Users', 'Brookpay', 'Texto'])
  expect(missingParts(SCENARIO, 'nope' as unknown as unknown[]).map(p => p.label)).toEqual(['Users', 'Brookpay', 'Texto'])
})

// ----------------------------------------------------------------------- isPlainShape, asPart

test('a plain rectangle, ellipse or diamond can be made a part, and nothing else can', () => {
  for (const type of ['rectangle', 'ellipse', 'diamond']) expect(isPlainShape(shape('a', undefined, { type })), type).toBe(true)
  expect(isPlainShape(shape('a', { note: 1 }))).toBe(true)
  expect(isPlainShape(shape('a', { tr: { kind: 'nope' } })), 'a tr that names no kind is no part').toBe(true)
  expect(isPlainShape(part('a', 'service'))).toBe(false)
  expect(isPlainShape(shape('a', undefined, { isDeleted: true }))).toBe(false)
  for (const type of ['text', 'arrow', 'line', 'freedraw', 'image', 'frame']) expect(isPlainShape(shape('a', undefined, { type })), type).toBe(false)
  for (const junk of [null, undefined, 3, 'a', []]) expect(isPlainShape(junk)).toBe(false)
})

test('asPart gives a plain shape the kind and its default settings and keeps its other customData', () => {
  const plain = shape('a', { note: 'mine' })
  const made = asPart(plain, 'database')
  expect(made).toEqual({ note: 'mine', tr: { v: 1, kind: 'database', knobs: defaultKnobs('database') } })
  expect(plain.customData, 'the element is not edited').toEqual({ note: 'mine' })
  expect(partData({ ...plain, customData: made })).toEqual({ v: 1, kind: 'database', knobs: defaultKnobs('database') })
})

test('asPart replaces a tr that named no kind, and refuses what is not plain or not on the bar', () => {
  expect(asPart(shape('a', { tr: { kind: 'nope', knobs: 5 } }), 'cache')).toEqual({ tr: { v: 1, kind: 'cache', knobs: defaultKnobs('cache') } })
  const already = part('a', 'service')
  expect(asPart(already, 'queue'), 'a part is not made another part').toEqual(already.customData)
  expect(asPart(shape('a', { note: 1 }), 'users'), 'Users are placed by the problem').toEqual({ note: 1 })
  expect(asPart(shape('a', { note: 1 }), 'outside')).toEqual({ note: 1 })
  expect(asPart(shape('a', undefined, { type: 'text' }), 'service')).toEqual({})
  expect(asPart(null, 'service')).toEqual({})
})

test('every kind on the bar is a kind the part catalogue has', () => {
  for (const kind of PART_KINDS_ON_BAR) expect(PART_KINDS).toContain(kind)
})

// ------------------------------------------------------------------------------- clearSpot

/** Whether a part dropped at `at` would sit on, or too close to, a shape that has a place. */
function crowds(at: { x: number; y: number }, element: El): boolean {
  const x = element.x as number
  const y = element.y as number
  const w = (element.width as number | undefined) ?? 0
  const h = (element.height as number | undefined) ?? 0
  return !(at.x + PART_WIDTH + 16 <= x || at.x >= x + w + 16 || at.y + PART_HEIGHT + 16 <= y || at.y >= y + h + 16)
}

test('clearSpot leaves a spot with room around it alone', () => {
  expect(clearSpot({ x: 5, y: 7 }, [])).toEqual({ x: 5, y: 7 })
  expect(clearSpot({ x: 5, y: 7 }, [shape('a', undefined, { x: 400, y: 400 })])).toEqual({ x: 5, y: 7 })
})

test('clearSpot moves to the nearest spot with room, the lower one of two as near', () => {
  const here = shape('a', undefined, { x: 0, y: 0 })
  // Down by 96 leaves 32 between the two boxes (room is 16), and up by 96 is as near: the lower one wins.
  expect(clearSpot({ x: 0, y: 0 }, [here])).toEqual({ x: 0, y: 96 })
  const below = shape('b', undefined, { x: 0, y: 96 })
  expect(clearSpot({ x: 0, y: 0 }, [here, below])).toEqual({ x: 0, y: -96 })
  const above = shape('c', undefined, { x: 0, y: -96 })
  expect(clearSpot({ x: 0, y: 0 }, [here, below, above])).toEqual({ x: 0, y: 192 })
})

test('clearSpot keeps the room it promises, however the shapes lie', () => {
  const lying = [
    shape('a', undefined, { x: -80, y: -32 }),
    shape('b', undefined, { x: -100, y: 40, width: 300, height: 30 }),
    shape('c', undefined, { x: 130, y: -20, width: 90, height: 200 }),
    shape('d', undefined, { x: 10, y: -150, width: 50, height: 90 }),
  ]
  const spot = clearSpot({ x: -80, y: -32 }, lying)
  for (const element of lying) expect(crowds(spot, element), JSON.stringify(element)).toBe(false)
})

test('clearSpot ignores a deleted shape, a line through the board and anything with no place', () => {
  const at = { x: 5, y: 7 }
  expect(clearSpot(at, [shape('a', undefined, { x: 5, y: 7, isDeleted: true })])).toEqual(at)
  for (const type of ['arrow', 'line', 'freedraw']) {
    expect(clearSpot(at, [shape('a', undefined, { type, x: 0, y: 0, width: 600, height: 400 })]), type).toEqual(at)
  }
  expect(clearSpot(at, [null, 4, 'x', { id: 'x' }, { x: 'a', y: 'b' }, { type: 'rectangle', x: NaN, y: 0 }])).toEqual(at)
})

test('clearSpot counts a text with no box as a point, and a shape with no size the same', () => {
  const text = { id: 't', type: 'text', x: 20, y: 20, isDeleted: false }
  const spot = clearSpot({ x: 0, y: 0 }, [text])
  expect(crowds(spot, text)).toBe(false)
  expect(spot).not.toEqual({ x: 0, y: 0 })
})

test('clearSpot always answers, even with the board full around the spot', () => {
  const wall = Array.from({ length: 80 }, (_, i) => shape(`w${i}`, undefined, { x: (i % 10) * 200 - 1000, y: Math.floor(i / 10) * 100 - 400, width: 200, height: 100 }))
  const spot = clearSpot({ x: 0, y: 0 }, wall)
  expect(Number.isFinite(spot.x) && Number.isFinite(spot.y)).toBe(true)
  const everywhere = [shape('all', undefined, { x: -5000, y: -5000, width: 10000, height: 10000 })]
  expect(clearSpot({ x: 3, y: 4 }, everywhere)).toEqual({ x: 3, y: 4 })
})

// ------------------------------------------------------------------------------- partFor

/** Users -> service -> database, each named, plus a replica of that database. */
function drawn(dbSize: 'S' | 'M' | 'L' = 'L'): El[] {
  return [
    part('a-users', 'users'), label('a-users-t', 'Riders', 'a-users'),
    part('b-api', 'service', { instances: 3 }), label('b-api-t', 'Orders API', 'b-api'),
    part('c-db', 'database', { size: dbSize, standby: true }), label('c-db-t', 'Orders DB', 'c-db'),
    part('d-rep', 'replica', { count: 2 }),
    arrow('x1', 'a-users', 'b-api'), arrow('x2', 'b-api', 'c-db'), arrow('x3', 'c-db', 'd-rep'),
  ]
}

test('partFor names a part by its label and prices it by its settings', () => {
  const api = partFor(drawn(), SCENARIO, 'b-api')
  expect(api?.part.label).toBe('Orders API')
  expect(api?.part.kind).toBe('service')
  expect(api?.monthly).toBe(PRICE_INR.service_instance * 3)
  const db = partFor(drawn('L'), SCENARIO, 'c-db')
  expect(db?.monthly, 'a large database, doubled with a standby').toBe(PRICE_INR.database.L * 2)
})

test('partFor falls back to the name of the kind for a part nobody labelled', () => {
  expect(partFor(drawn(), SCENARIO, 'd-rep')?.part.label).toBe('Read replica')
})

test('a read replica costs what its own database costs, and a medium one when it follows none', () => {
  expect(partFor(drawn('S'), SCENARIO, 'd-rep')?.monthly).toBe(PRICE_INR.database.S * 2)
  expect(partFor(drawn('L'), SCENARIO, 'd-rep')?.monthly).toBe(PRICE_INR.database.L * 2)
  const alone = [part('d-rep', 'replica', { count: 3 })]
  expect(partFor(alone, SCENARIO, 'd-rep')?.monthly).toBe(PRICE_INR.database.M * 3)
})

test('Users and an outside service cost nothing, and a Brookpay part is named for what the problem calls it', () => {
  expect(partFor(drawn(), SCENARIO, 'a-users')?.monthly).toBe(0)
  const outside = [shape('o', { tr: { v: 1, kind: 'outside', outside: 'brookpay' } })]
  const read = partFor(outside, SCENARIO, 'o')
  expect(read?.part.label).toBe('Brookpay')
  expect(read?.monthly).toBe(0)
})

test('partFor is null for what is not a part, and for a part that does not count', () => {
  expect(partFor(drawn(), SCENARIO, 'nope')).toBeNull()
  expect(partFor([shape('r', undefined)], SCENARIO, 'r')).toBeNull()
  expect(partFor([...drawn(), part('z-users', 'users')], SCENARIO, 'z-users'), 'a second Users part').toBeNull()
  const foreign = [shape('o', { tr: { v: 1, kind: 'outside', outside: 'zomato' } })]
  expect(partFor(foreign, SCENARIO, 'o'), 'an outside service this problem lacks').toBeNull()
  expect(partFor(drawn(), SCENARIO, '')).toBeNull()
})

test('partFor gives the settings the run will use: inside their ranges', () => {
  const wild = [part('s', 'service', { instances: 1e9, autoscale_max: 2 })]
  const read = partFor(wild, SCENARIO, 's')
  expect(read?.part.knobs).toMatchObject({ instances: 50, autoscale_max: 50 })
  expect(read?.monthly).toBe(PRICE_INR.service_instance * 50)
})
