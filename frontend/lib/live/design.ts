import { PART_LABEL, clampKnobs, isPartKind } from './parts'
import type { DesignGraph, DesignPart, Knobs, LiveScenario, Outside, PartKind } from './types'

/**
 * A drawing read as a design (spec 8, 9.1): the parts, who calls whom, and what could not be
 * read. Pure, with no DOM and no Excalidraw import. The elements come from the browser, from a
 * saved drawing that anyone can edit, so every field of every element may be missing or of the
 * wrong type, and nothing here throws on any of it.
 *
 * What counts:
 *  - A part is a live rectangle, ellipse or diamond whose `customData.tr.kind` is a part kind. Any
 *    other shape, a note and a line are not parts and are not mentioned.
 *  - Its name is the text bound to it (a text element whose `containerId` is the part's id): the
 *    `text` if there is one, else the `originalText`, flattened to one line of at most 80
 *    characters; the name of its kind when it has none. An outside service with no text is named
 *    for what the problem calls it.
 *  - A call is an arrow bound at both ends to parts that count, from the start to the end.
 *    Arrowheads are not read. An arrow that is not is skipped and warned about once, unless an end
 *    of it is a part that was left out for a reason of its own, which has been said already.
 *  - One Users part and one part of each outside service the problem names count. The first by
 *    element id is kept; a part for an outside service the problem lacks is left out.
 *
 * Everything is sorted by element id, so the order of the elements changes nothing, and each
 * warning is said once.
 */

type Obj = Record<string, unknown>

const SHAPES = ['rectangle', 'ellipse', 'diamond']
const LABEL_CHARS = 80
const SPACES = /[\u0000-\u001f\u007f-\u009f\s]+/g

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An own key's value, or `undefined`. */
function own(o: Obj, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined
}

function idOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** The element a binding names, or `null` for anything that is not a binding to one. */
function boundId(binding: unknown): string | null {
  return isObject(binding) ? idOf(own(binding, 'elementId')) : null
}

function before(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** One line, at most `LABEL_CHARS` long, without a surrogate pair cut in half. */
function oneLine(value: unknown): string {
  if (typeof value !== 'string') return ''
  let line = value.replace(SPACES, ' ').trim()
  if (line.length > LABEL_CHARS) {
    line = line.slice(0, LABEL_CHARS)
    const last = line.charCodeAt(line.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) line = line.slice(0, -1)
    line = line.trim()
  }
  return line
}

function outsideNamed(scenario: LiveScenario, id: string): Outside | null {
  const list = Array.isArray(scenario.outside) ? scenario.outside : []
  for (const outside of list) if (outside.id === id) return outside
  return null
}

type Candidate = { id: string; kind: PartKind; tr: Obj }

/** Each warning once, in the order first said. */
function once(warnings: string[]): string[] {
  const out: string[] = []
  for (const warning of warnings) if (out.indexOf(warning) < 0) out.push(warning)
  return out
}

/** What is reachable from `start` along `calls`, `start` included. */
function reachable(start: string | null, calls: [string, string][]): string[] {
  if (start === null) return []
  const seen = [start]
  for (let i = 0; i < seen.length; i += 1) {
    for (const [from, to] of calls) {
      if (from === seen[i] && seen.indexOf(to) < 0) seen.push(to)
    }
  }
  return seen
}

export function readDesign(elements: readonly unknown[], scenario: LiveScenario): DesignGraph {
  const live: Obj[] = []
  if (Array.isArray(elements)) {
    for (const element of elements) {
      if (isObject(element) && own(element, 'isDeleted') !== true) live.push(element)
    }
  }

  // The text bound to each shape. Several on one shape: the smallest, as the model's reading does.
  const labels = new Map<string, string>()
  const candidates: Candidate[] = []
  const arrows: Obj[] = []
  const seenIds = new Set<string>()
  for (const element of live) {
    const type = own(element, 'type')
    if (type === 'text') {
      const container = idOf(own(element, 'containerId'))
      const text = oneLine(own(element, 'text')) || oneLine(own(element, 'originalText'))
      if (container === null || text === '') continue
      const known = labels.get(container)
      if (known === undefined || text < known) labels.set(container, text)
    } else if (type === 'arrow') {
      arrows.push(element)
    } else if (typeof type === 'string' && SHAPES.indexOf(type) >= 0) {
      const id = idOf(own(element, 'id'))
      const data = own(element, 'customData')
      const tr = isObject(data) ? own(data, 'tr') : undefined
      const kind = isObject(tr) ? own(tr, 'kind') : undefined
      if (id === null || seenIds.has(id) || !isObject(tr) || !isPartKind(kind)) continue
      seenIds.add(id)
      candidates.push({ id, kind, tr })
    }
  }
  candidates.sort((a, b) => before(a.id, b.id))

  const parts: DesignPart[] = []
  const left = new Set<string>()
  const partWarnings: string[] = []
  let users: DesignPart | null = null
  const outsideTaken = new Set<string>()
  for (const { id, kind, tr } of candidates) {
    const drawn = labels.get(id)
    let label = drawn === undefined ? PART_LABEL[kind] : drawn
    let outside: string | undefined
    if (kind === 'users' && users !== null) {
      partWarnings.push('Only one Users part counts.')
      left.add(id)
      continue
    }
    if (kind === 'outside') {
      const stated = own(tr, 'outside')
      const named = typeof stated === 'string' ? outsideNamed(scenario, stated) : null
      if (named === null) {
        partWarnings.push(`${label} is not part of this problem.`)
        left.add(id)
        continue
      }
      if (outsideTaken.has(named.id)) {
        partWarnings.push(`Only one ${named.label} part counts.`)
        left.add(id)
        continue
      }
      outsideTaken.add(named.id)
      outside = named.id
      if (drawn === undefined) label = named.label
    }
    const { knobs, changed } = clampKnobs(kind, own(tr, 'knobs'))
    if (changed) partWarnings.push(`${label}: a setting was out of range and was changed.`)
    // One cast: `clampKnobs` returns the set of `kind`, which the type system cannot follow.
    const part = {
      id, kind, label, knobs: knobs as Knobs, ...(outside === undefined ? {} : { outside }),
    } as DesignPart
    if (kind === 'users') users = part
    parts.push(part)
  }

  const joined = new Set(parts.map(p => p.id))
  const calls: [string, string][] = []
  const taken = new Set<string>()
  let unjoined = false
  for (const arrow of arrows) {
    const from = boundId(own(arrow, 'startBinding'))
    const to = boundId(own(arrow, 'endBinding'))
    if (from !== null && to !== null && joined.has(from) && joined.has(to)) {
      const key = JSON.stringify([from, to])
      if (!taken.has(key)) {
        taken.add(key)
        calls.push([from, to])
      }
    } else if (!((from !== null && left.has(from)) || (to !== null && left.has(to)))) {
      unjoined = true
    }
  }
  calls.sort((a, b) => before(a[0], b[0]) || before(a[1], b[1]))

  const warnings: string[] = []
  if (users === null) warnings.push('Add the users.')
  warnings.push(...partWarnings)
  if (unjoined) warnings.push('An arrow is not joined to a part at both ends.')

  // A part is called by another part; a part that calls itself is not called.
  const called = new Set<string>()
  for (const [from, to] of calls) if (from !== to) called.add(to)
  for (const part of parts) {
    if (part.kind !== 'users' && !called.has(part.id)) warnings.push(`Nothing calls ${part.label}.`)
  }

  // Not the router, only whether a write can get anywhere that keeps it: plain reachability from
  // Users, through any part. That is at least as generous as any route along these arrows, so it
  // can miss a warning the run will show, and it never gives one the run would not.
  const reached = reachable(users === null ? null : users.id, calls)
  let stores = false
  for (const part of parts) {
    if (reached.indexOf(part.id) < 0) continue
    if (part.kind === 'database' || part.kind === 'queue') stores = true
    if (part.kind === 'outside' && part.outside !== undefined) {
      const outside = outsideNamed(scenario, part.outside)
      if (outside !== null && outside.takes.indexOf('writes') >= 0) stores = true
    }
  }
  const flows = Array.isArray(scenario.flows) ? scenario.flows : []
  for (const flow of flows) {
    if (flow.op === 'write' && flow.must_store === true && !stores) {
      warnings.push(`${flow.label}: nothing stores it.`)
    }
  }

  return { parts, calls, warnings: once(warnings) }
}
