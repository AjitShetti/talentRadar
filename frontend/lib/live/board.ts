import { readDesign } from './design'
import {
  KNOBS, PART_KINDS_ON_BAR, PART_LABEL, clampKnobs, defaultKnobs, isPartKind, monthlyCost,
} from './parts'
import { replicaDatabases } from './route'
import type { DbSize } from './parts'
import type { DesignPart, Knobs, LiveScenario, PartData, PartKind } from './types'

/**
 * What the Parts bar and the knob panel need to know about the drawing (spec 5, 9.1), and nothing
 * of Excalidraw: the shape of a part as a skeleton the component hands to the library, how a
 * setting is written back, which parts the problem places and which of them the board lacks, and
 * what the panel reads for the selected part. Pure, with no DOM and no React. The elements come
 * from a drawing anyone can edit, so every field may be missing or of the wrong type and nothing
 * here throws on it.
 *
 * A part is a rectangle, ellipse or diamond with `customData.tr = { v: 1, kind, knobs, outside? }`
 * (the rules of what counts are in `design.ts`). The settings written here always go through
 * `clampKnobs`, so what is stored is inside its ranges whatever the field was given.
 */

type Obj = Record<string, unknown>

/** The size of a part's box on the board. */
export const PART_WIDTH = 160
export const PART_HEIGHT = 64

/** A dropped part is tried at spots this far apart, from the one asked for outwards. */
const STEP = 24
/** The least space left between a dropped part and what is already there. */
const AIR = 16
/** Spots are tried up to this many steps from the one asked for: a board is never this full of parts. */
const REACH = 24

/** From the middle of the board to the outer edge of the boxes of Users and of an outside service. */
const EDGE = 300
/** A board narrower than this, in its own units, gets Users and the outside services placed to fit it. */
const NARROW = 700
/** What a placed box keeps clear of the edge of a narrow board. */
const SCREEN_MARGIN = 16
/** Between two outside services stacked at the right. */
const STACK_GAP = 32

const SHAPES = ['rectangle', 'ellipse', 'diamond']

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An own key's value, or `undefined`: a saved drawing's prototype is not its settings. */
function own(o: Obj, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined
}

/**
 * Whether the board will take `value` as an element of a drawing: a text id, a type, and a number for
 * a version. The board adds the versions up to tell an edit from a pan, so one with no version, or a
 * version that is not a number, would make the sum NaN and every pan a save.
 */
export function isSceneElement(value: unknown): boolean {
  if (!isObject(value)) return false
  const id = own(value, 'id')
  const version = own(value, 'version')
  return typeof id === 'string' && id !== '' && typeof own(value, 'type') === 'string'
    && typeof version === 'number' && Number.isFinite(version)
}

function isLiveShape(element: unknown): element is Obj {
  if (!isObject(element) || own(element, 'isDeleted') === true) return false
  const type = own(element, 'type')
  return typeof type === 'string' && SHAPES.indexOf(type) >= 0
}

/** A copy of what the element carries in `customData`, `{}` when it carries nothing. */
function customDataOf(element: unknown): Obj {
  if (!isObject(element)) return {}
  const data = own(element, 'customData')
  return isObject(data) ? { ...data } : {}
}

// -------------------------------------------------------------------------------- reading a part

/**
 * What a shape says it is, with its settings brought inside their ranges, or `null` when it is
 * not a part: not a live rectangle, ellipse or diamond, or a `customData.tr` that names no kind.
 */
export function partData(element: unknown): PartData | null {
  if (!isLiveShape(element)) return null
  const data = own(element, 'customData')
  const tr = isObject(data) ? own(data, 'tr') : undefined
  if (!isObject(tr)) return null
  const kind = own(tr, 'kind')
  if (!isPartKind(kind)) return null
  const outside = own(tr, 'outside')
  return {
    v: 1,
    kind,
    knobs: clampKnobs(kind, own(tr, 'knobs')).knobs,
    ...(kind === 'outside' && typeof outside === 'string' ? { outside } : {}),
  }
}

/** A shape somebody drew that is not a part: what "Make it a part" is offered on. */
export function isPlainShape(element: unknown): boolean {
  return isLiveShape(element) && partData(element) === null
}

// ------------------------------------------------------------------------------- making a part

/**
 * The box of a part, as the skeleton `convertToExcalidrawElements` turns into a rectangle and its
 * bound label: 160 by 64, the kind and its default settings in `customData.tr`. Users and an
 * outside service are drawn dotted, so they read as placed by the problem (spec 9.1); only an
 * outside service carries which outside it is. A list of one skeleton, so a caller can pass it on
 * as it is and add the next ones to the same list.
 */
export function partSkeleton(
  kind: PartKind,
  at: { x: number; y: number },
  label: string,
  outside?: string,
): unknown[] {
  const tr: PartData = {
    v: 1,
    kind,
    knobs: defaultKnobs(kind),
    ...(kind === 'outside' && outside !== undefined ? { outside } : {}),
  }
  return [
    {
      type: 'rectangle',
      x: at.x,
      y: at.y,
      width: PART_WIDTH,
      height: PART_HEIGHT,
      roundness: { type: 3 },
      ...(kind === 'users' || kind === 'outside' ? { strokeStyle: 'dotted' } : {}),
      label: { text: label },
      customData: { tr },
    },
  ]
}

/**
 * The `customData` of a plain shape made a part of `kind`, every setting at its default and every
 * other key kept. Only a kind on the bar can be made (Users and an outside service are the
 * problem's), and only a plain shape: anything else gets back the `customData` it has.
 */
export function asPart(element: unknown, kind: PartKind): Obj {
  const data = customDataOf(element)
  if (PART_KINDS_ON_BAR.indexOf(kind) < 0 || !isPlainShape(element)) return data
  return { ...data, tr: { v: 1, kind, knobs: defaultKnobs(kind) } }
}

// ------------------------------------------------------------------------------- changing a part

/**
 * The new `customData` of a part whose settings are `knobs`: clamped by the kind the part carries,
 * every other key (and `outside`) kept. What is not a part gets back the `customData` it has.
 */
export function withKnobs(element: unknown, knobs: Knobs): Obj {
  const data = customDataOf(element)
  const part = partData(element)
  if (part === null) return data
  const tr = isObject(data.tr) ? data.tr : {}
  return { ...data, tr: { ...tr, v: 1, kind: part.kind, knobs: clampKnobs(part.kind, knobs).knobs } }
}

/** Whether two sets of settings agree on every setting `kind` has. */
export function sameKnobs(kind: PartKind, a: Knobs, b: Knobs): boolean {
  return KNOBS[kind].every(spec => (a[spec.key] ?? null) === (b[spec.key] ?? null))
}

// ----------------------------------------------------------------------- what the problem places

/** A part the problem places, and where, relative to the middle of what is on screen. */
export type StartingPart = {
  kind: 'users' | 'outside'
  label: string
  outside?: string
  at: { x: number; y: number }
}

/** From the middle of the board to the outer edge of the boxes, for a board `width` wide (units of the board). */
function edgeFor(width: number | undefined): number {
  if (width === undefined || !Number.isFinite(width) || width <= 0 || width >= NARROW) return EDGE
  // Inside the visible width, and never so close that the two sides cross: at 320 they touch.
  return Math.max(PART_WIDTH, Math.min(EDGE, width / 2 - SCREEN_MARGIN))
}

/**
 * Users, and each outside service the problem names, with where they go on a blank board: Users
 * at the left edge, the outside services stacked at the right, Users level with the middle of the
 * stack. `at` is the top left of the box, from the middle of what is on screen. `width` is how wide
 * that is, in the board's own units; on a board under 700 the edges come in to keep both sides on
 * screen (a phone), and an unknown or larger width places them as on a desktop.
 */
export function startingParts(scenario: LiveScenario, width?: number): StartingPart[] {
  const named = Array.isArray(scenario.outside) ? scenario.outside : []
  const outsides = named.filter(o => isObject(o) && typeof o.id === 'string' && typeof o.label === 'string')
  const rows = Math.max(1, outsides.length)
  const top = -(rows * PART_HEIGHT + (rows - 1) * STACK_GAP) / 2
  const edge = edgeFor(width)
  const parts: StartingPart[] = [
    { kind: 'users', label: PART_LABEL.users, at: { x: -edge, y: -PART_HEIGHT / 2 } },
  ]
  outsides.forEach((o, i) => {
    parts.push({
      kind: 'outside',
      label: o.label,
      outside: o.id,
      at: { x: edge - PART_WIDTH, y: top + i * (PART_HEIGHT + STACK_GAP) },
    })
  })
  return parts
}

/** The parts the problem places that the board does not have (yet, or any more). */
export function missingParts(scenario: LiveScenario, elements: readonly unknown[]): StartingPart[] {
  let users = false
  const outsides = new Set<string>()
  for (const element of Array.isArray(elements) ? elements : []) {
    const part = partData(element)
    if (part === null) continue
    if (part.kind === 'users') users = true
    else if (part.kind === 'outside' && part.outside !== undefined) outsides.add(part.outside)
  }
  return startingParts(scenario).filter(p =>
    p.kind === 'users' ? !users : p.outside === undefined || !outsides.has(p.outside),
  )
}

// ------------------------------------------------------------------------------- where to drop

/** Every spot within `REACH` steps, nearest first; of two as near, the lower and then the righter one. */
const SPOTS: { dx: number; dy: number }[] = (() => {
  const spots: { dx: number; dy: number; far: number }[] = []
  for (let i = -REACH; i <= REACH; i += 1) {
    for (let j = -REACH; j <= REACH; j += 1) spots.push({ dx: i * STEP, dy: j * STEP, far: i * i + j * j })
  }
  return spots.sort((a, b) => a.far - b.far || b.dy - a.dy || b.dx - a.dx)
})()

/** Lines, arrows and freehand drawing cross a board; what has a place of its own is what a part must not land on. */
const THROUGH = ['arrow', 'line', 'freedraw']

/** The box of a live shape or text that has a place, as left, top, right, bottom; `null` for anything else. */
function boxOf(element: unknown): [number, number, number, number] | null {
  if (!isObject(element) || own(element, 'isDeleted') === true) return null
  const type = own(element, 'type')
  const x = own(element, 'x')
  const y = own(element, 'y')
  if (typeof type !== 'string' || THROUGH.indexOf(type) >= 0) return null
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  const width = own(element, 'width')
  const height = own(element, 'height')
  const w = typeof width === 'number' && Number.isFinite(width) ? Math.abs(width) : 0
  const h = typeof height === 'number' && Number.isFinite(height) ? Math.abs(height) : 0
  return [x, y, x + w, y + h]
}

/**
 * Where a new part goes: at `at` (its top left) when that leaves room around it, else the nearest
 * spot that does, so parts dropped one after another fill in around the middle instead of hiding
 * each other. A part is `PART_WIDTH` by `PART_HEIGHT` and wants `AIR` pixels to what is there.
 */
export function clearSpot(at: { x: number; y: number }, elements: readonly unknown[]): { x: number; y: number } {
  const boxes: [number, number, number, number][] = []
  for (const element of Array.isArray(elements) ? elements : []) {
    const box = boxOf(element)
    if (box !== null) boxes.push(box)
  }
  for (const { dx, dy } of SPOTS) {
    const x = at.x + dx
    const y = at.y + dy
    const free = boxes.every(
      ([left, top, right, bottom]) =>
        x + PART_WIDTH + AIR <= left || x >= right + AIR || y + PART_HEIGHT + AIR <= top || y >= bottom + AIR,
    )
    if (free) return { x, y }
  }
  return { x: at.x, y: at.y }
}

// ------------------------------------------------------------------------------ the panel's read

/** A part as the panel shows it: what the run will read, and what it costs a month at its settings. */
export type PartView = { part: DesignPart; monthly: number }

/**
 * The part with element id `id`, read the way the run reads the drawing (`readDesign`: its name,
 * its settings inside their ranges), and its monthly cost. A read replica costs what its own
 * database does, as the engine prices it. `null` when the id is not a part that counts: not a part
 * at all, a second Users part, or an outside service this problem lacks.
 */
export function partFor(elements: readonly unknown[], scenario: LiveScenario, id: string): PartView | null {
  const design = readDesign(elements, scenario)
  const part = design.parts.find(p => p.id === id)
  if (part === undefined) return null
  let size: DbSize = 'M'
  if (part.kind === 'replica') {
    const owner = replicaDatabases(design)[part.id]
    const database = typeof owner === 'string' ? design.parts.find(p => p.id === owner) : undefined
    if (database !== undefined && database.kind === 'database') size = database.knobs.size
  }
  return { part, monthly: monthlyCost(part, undefined, size) }
}
