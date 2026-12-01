import type { DesignGraph, DesignPart, Flow, LiveScenario, Outside, PartKind, RouteStep } from './types'

/**
 * How a request moves through a design (spec 6.2): for each flow, the tree of parts it visits,
 * starting at Users and following arrows from caller to called. Pure, with no DOM and no random
 * numbers; every list is walked in the order of the part ids, so the same design gives the same
 * routes whatever order the drawing was read in.
 *
 * What takes a request (`takes`):
 *  - reads: a CDN (cacheable reads only), load balancer, rate limiter, service, cache, database,
 *    read replica, and an outside service the problem marks as taking reads;
 *  - writes: load balancer, rate limiter, service, queue, database, and an outside service the
 *    problem marks as taking writes;
 *  - only a queue calls a worker, and only a worker is called by a queue.
 *  A part that does not take a request is not on its route and nothing behind it is reached through
 *  it, with one exception: a CDN is an edge proxy, so a write or a read it does not cache passes
 *  through it to whatever it calls.
 *
 * How a part's calls are read, for a part that calls several that take the request:
 *  - **Several of the same kind** are alternatives and split the request evenly (two services behind
 *    a load balancer). Each outside service is a kind of its own, so two of them are both called.
 *    Read replica parts split by `count`: a part of three replicas takes three shares of a part of one.
 *  - **Different kinds** each take it, one after another (a service writing to a database and to a
 *    queue). Latency adds up.
 *  - **A cache or a CDN among them** is asked first. Whatever else was called alongside it, and
 *    whatever it calls itself (read-through), is reached by its misses, once, so both ways of
 *    drawing a cache give the same route: the other read-takers become the cache's own `calls`.
 *    With a CDN and a cache both, the CDN is asked first and the cache sits behind its misses.
 *  - **A database with read replicas** takes no reads itself: its replicas do, split evenly. The
 *    replicas of a database are the replicas it has an arrow to, else the ones called by a part that
 *    also calls it (`replicaDatabases`). Writes go to the database and never to a replica.
 *  - **A queue** ends the synchronous path. The workers it calls, and everything they call, are
 *    marked `async`.
 *  - **A request ends** at a database, a replica, an outside service, a cache or CDN hit, a queue,
 *    or a part that calls nothing that takes it. Nothing behind a database or an outside service is
 *    walked.
 *
 * A flow that Users calls nothing for, because no part Users calls takes it, gets the warning
 * `<Flow label>: no part takes it.` and its route is the Users step with no calls.
 *
 * Arrows that go round in a circle: a part that is already on the way down is not visited again.
 * The route stops there, and the warning `Arrows go round in a circle at <label>.` is given once for
 * each part that was repeated. An arrow from a part to itself counts.
 */

// ---------------------------------------------------------------------------------------- order

/** The order calls of different kinds are made in: the edge first, the stores, then the rest. */
const CALL_ORDER: PartKind[] = [
  'cdn', 'load_balancer', 'rate_limiter', 'service', 'cache', 'database', 'replica', 'queue',
  'worker', 'outside', 'users',
]

function rank(kind: PartKind): number {
  return CALL_ORDER.indexOf(kind)
}

function before(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * What a part's alternatives are: parts with the same key split a request between them. One kind
 * of part is one key, except that each outside service stands alone.
 */
export function groupKey(part: DesignPart): string {
  return part.kind === 'outside' ? `outside:${part.outside ?? part.id}` : part.kind
}

/** What a part counts for when alternatives split a request: a read replica part is `count` replicas. */
function splitWeight(part: DesignPart): number {
  return part.kind === 'replica' ? part.knobs.count : 1
}

/** Part order inside one call list: by kind in call order, then by element id. */
function inCallOrder(a: DesignPart, b: DesignPart): number {
  return rank(a.kind) - rank(b.kind) || before(a.id, b.id)
}

// ----------------------------------------------------------------------------------- the index

interface Index {
  byId: Map<string, DesignPart>
  /** Called parts of each part, by id, each once. */
  callees: Map<string, string[]>
  callers: Map<string, string[]>
}

function indexOf(design: DesignGraph): Index {
  const byId = new Map<string, DesignPart>()
  const ordered = design.parts.slice().sort((a, b) => before(a.id, b.id))
  for (const part of ordered) if (!byId.has(part.id)) byId.set(part.id, part)
  const callees = new Map<string, string[]>()
  const callers = new Map<string, string[]>()
  const calls = design.calls.slice().sort((a, b) => before(a[0], b[0]) || before(a[1], b[1]))
  for (const [from, to] of calls) {
    if (!byId.has(from) || !byId.has(to)) continue
    const out = callees.get(from) ?? []
    if (out.indexOf(to) < 0) out.push(to)
    callees.set(from, out)
    const into = callers.get(to) ?? []
    if (into.indexOf(from) < 0) into.push(from)
    callers.set(to, into)
  }
  return { byId, callees, callers }
}

/**
 * The database each read replica belongs to, by replica id, or `null` for one that follows none.
 * A replica belongs to the first database (by element id) with an arrow to it. Failing that, to
 * the first database called by a part that also calls the replica (the callers are taken in
 * element-id order, and so are the databases each of them calls).
 */
export function replicaDatabases(design: DesignGraph): Record<string, string | null> {
  const index = indexOf(design)
  const out: Record<string, string | null> = {}
  const replicas = design.parts.filter(p => p.kind === 'replica').map(p => p.id).sort(before)
  for (const id of replicas) {
    let found: string | null = null
    const callers = index.callers.get(id) ?? []
    for (const caller of callers) {
      const part = index.byId.get(caller)
      if (found === null && part !== undefined && part.kind === 'database') found = caller
    }
    for (const caller of callers) {
      if (found !== null) break
      for (const called of index.callees.get(caller) ?? []) {
        const part = index.byId.get(called)
        if (found === null && part !== undefined && part.kind === 'database') found = called
      }
    }
    out[id] = found
  }
  return out
}

// ----------------------------------------------------------------------------- what takes what

function takesOp(outside: Outside | undefined, flow: Flow): boolean {
  if (outside === undefined || !Array.isArray(outside.takes)) return false
  return outside.takes.indexOf(flow.op === 'read' ? 'reads' : 'writes') >= 0
}

/** Whether `part`, called by `caller`, takes a request of `flow` (the lists in the header). */
function takes(part: DesignPart, flow: Flow, caller: DesignPart, outsides: Map<string, Outside>): boolean {
  if (caller.kind === 'queue') return part.kind === 'worker'
  switch (part.kind) {
    case 'users':
    case 'worker':
      return false
    case 'outside':
      return takesOp(part.outside === undefined ? undefined : outsides.get(part.outside), flow)
    case 'cdn':
      return flow.op === 'read' && flow.cacheable === true
    case 'cache':
    case 'replica':
      return flow.op === 'read'
    case 'queue':
      return flow.op === 'write'
    default:
      return true
  }
}

// ------------------------------------------------------------------------------------ the walk

interface Walk {
  flow: Flow
  index: Index
  outsides: Map<string, Outside>
  /** Replicas of each database, by database id. */
  replicasOf: Map<string, DesignPart[]>
  warned: Set<string>
  warnings: string[]
}

function unique(parts: DesignPart[]): DesignPart[] {
  const seen = new Set<string>()
  const out: DesignPart[] = []
  for (const part of parts) {
    if (seen.has(part.id)) continue
    seen.add(part.id)
    out.push(part)
  }
  return out
}

/** The parts a part calls, with a CDN that does not take the request replaced by what it calls. */
function reachedFrom(caller: DesignPart, w: Walk, passing: string[] = []): DesignPart[] {
  const out: DesignPart[] = []
  for (const id of w.index.callees.get(caller.id) ?? []) {
    const part = w.index.byId.get(id)
    if (part === undefined) continue
    const proxy = part.kind === 'cdn' && caller.kind !== 'queue' && !takes(part, w.flow, caller, w.outsides)
    if (proxy) {
      if (passing.indexOf(part.id) < 0) out.push(...reachedFrom(part, w, passing.concat(part.id)))
    } else {
      out.push(part)
    }
  }
  return out
}

/** The parts that take the request among those `caller` calls. */
function takersOf(caller: DesignPart, w: Walk): DesignPart[] {
  return unique(reachedFrom(caller, w).filter(part => takes(part, w.flow, caller, w.outsides)))
}

/**
 * Takers made ready to step into: a database that has replicas gives its reads to them, each part
 * once, and a part already on the way down is dropped with a warning.
 */
function prepare(takers: DesignPart[], ancestors: string[], w: Walk): DesignPart[] {
  const swapped: DesignPart[] = []
  for (const part of takers) {
    const replicas = part.kind === 'database' && w.flow.op === 'read' ? w.replicasOf.get(part.id) : undefined
    if (replicas !== undefined && replicas.length > 0) swapped.push(...replicas)
    else swapped.push(part)
  }
  const out: DesignPart[] = []
  for (const part of unique(swapped)) {
    if (ancestors.indexOf(part.id) < 0) {
      out.push(part)
    } else if (!w.warned.has(part.id)) {
      w.warned.add(part.id)
      w.warnings.push(`Arrows go round in a circle at ${part.label}.`)
    }
  }
  return out
}

/** The calls under a part: nothing for a part where a request ends, else its prepared takers. */
function below(part: DesignPart, share: number, ancestors: string[], async: boolean, w: Walk): RouteStep[] {
  if (part.kind === 'database' || part.kind === 'replica' || part.kind === 'outside') return []
  const trail = ancestors.concat(part.id)
  const behindQueue = async || part.kind === 'queue'
  return stepsFor(prepare(takersOf(part, w), trail, w), share, trail, behindQueue, w)
}

function step(part: DesignPart, share: number, calls: RouteStep[], async: boolean): RouteStep {
  return async ? { part: part.id, share, calls, async: true } : { part: part.id, share, calls }
}

/** One call list as steps, the `share` being what reaches the part that makes the calls. */
function stepsFor(takers: DesignPart[], share: number, ancestors: string[], async: boolean, w: Walk): RouteStep[] {
  const cdns: DesignPart[] = takers.filter(p => p.kind === 'cdn')
  const caches: DesignPart[] = takers.filter(p => p.kind === 'cache')
  const fronts = cdns.length > 0 ? cdns : caches
  if (fronts.length > 0) {
    const rest = takers.filter(p => fronts.indexOf(p) < 0)
    return fronts.map(front => {
      const mine = share / fronts.length
      const trail = ancestors.concat(front.id)
      const behind = prepare(unique(takersOf(front, w).concat(rest)), trail, w)
      return step(front, mine, stepsFor(behind, mine, trail, async, w), async)
    })
  }
  const groups = new Map<string, DesignPart[]>()
  const keys: string[] = []
  for (const part of takers.slice().sort(inCallOrder)) {
    const key = groupKey(part)
    const members = groups.get(key)
    if (members === undefined) {
      groups.set(key, [part])
      keys.push(key)
    } else {
      members.push(part)
    }
  }
  const out: RouteStep[] = []
  for (const key of keys) {
    const members = groups.get(key) as DesignPart[]
    // Replicas are split by how many each part stands for; everything else, by part.
    let weights = 0
    for (const part of members) weights += splitWeight(part)
    for (const part of members) {
      const each = part.kind === 'replica' ? (share * splitWeight(part)) / weights : share / members.length
      out.push(step(part, each, below(part, each, ancestors, async, w), async))
    }
  }
  return out
}

/**
 * Each flow's route, by flow id, and the warnings the routing gave. A flow's route is `null` when
 * the design has no Users part to start it; with Users but nothing that takes the flow, it is the
 * Users step with no calls.
 */
export function routes(
  design: DesignGraph,
  scenario: LiveScenario,
): { routes: Record<string, RouteStep | null>; warnings: string[] } {
  const index = indexOf(design)
  const users = design.parts.filter(p => p.kind === 'users').sort((a, b) => before(a.id, b.id))[0]
  const outsides = new Map<string, Outside>()
  for (const outside of Array.isArray(scenario.outside) ? scenario.outside : []) outsides.set(outside.id, outside)

  const owners = replicaDatabases(design)
  const replicasOf = new Map<string, DesignPart[]>()
  for (const part of design.parts.slice().sort((a, b) => before(a.id, b.id))) {
    const owner = part.kind === 'replica' ? owners[part.id] : null
    if (owner === null || owner === undefined) continue
    replicasOf.set(owner, (replicasOf.get(owner) ?? []).concat(part))
  }

  const warned = new Set<string>()
  const warnings: string[] = []
  const out: Record<string, RouteStep | null> = {}
  const flows = (Array.isArray(scenario.flows) ? scenario.flows : []).slice().sort((a, b) => before(a.id, b.id))
  for (const flow of flows) {
    if (users === undefined) {
      out[flow.id] = null
      continue
    }
    const w: Walk = { flow, index, outsides, replicasOf, warned, warnings }
    const trail = [users.id]
    const calls = stepsFor(prepare(takersOf(users, w), trail, w), 1, trail, false, w)
    if (calls.length === 0) warnings.push(`${flow.label}: no part takes it.`)
    out[flow.id] = { part: users.id, share: 1, calls }
  }
  return { routes: out, warnings }
}
