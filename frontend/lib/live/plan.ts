import { groupKey, replicaDatabases, routes } from './route'
import type { DesignGraph, DesignPart, Flow, LiveScenario, RouteStep } from './types'

/**
 * A design and a scenario compiled for the engine's step loop (spec 8: "the per-step loop touches
 * arrays indexed by part"). Pure, with no DOM and no random numbers. Everything the loop needs
 * that does not change from one second to the next is worked out here once:
 *
 *  - Parts but Users, and flows, are numbered in the order of their ids.
 *  - Every route becomes a list of **nodes**, one for each step of each flow's tree, in depth-first
 *    order (a node's parent always has the smaller number). A part can have several nodes for one
 *    flow, one for each place on the way where the flow reaches it.
 *  - Parts get an **order** in which a part comes before everything it calls, so that a step can
 *    pass what a part served down to the parts behind it in one sweep. Arrows that go round in a
 *    circle have no such order. The node a back arrow leads to is `deferred`: what reaches it is
 *    passed on at the next step, which keeps the run finite and the same every time.
 *  - Each flow's **realizations**: the ways a request of the flow can go through the tree, each with
 *    the nodes it visits and what makes it likely. The engine reads a flow's p99 off them.
 */

/** One way through a flow's tree: the parts a request visits, and what decides whether it does. */
export interface Realization {
  /** Nodes the request waits for, in order. */
  sync: number[]
  /** Those, and the work behind a queue. */
  all: number[]
  /** The part of its probability that does not change: the even splits it took. */
  stat: number
  /** Cache and CDN nodes where this request is answered. */
  hits: number[]
  /** Cache and CDN nodes this request misses. */
  misses: number[]
}

/** Lists of numbers laid end to end: item `i` is `list[start[i]]` up to, not including, `list[start[i + 1]]`. */
export interface Csr {
  start: Int32Array
  list: Int32Array
}

/** Every flow's realizations, laid end to end so that the step loop allocates nothing. */
export interface Ways {
  /** Flow `f` has ways `byFlow[f]` up to `byFlow[f + 1]`. */
  byFlow: Int32Array
  stat: Float64Array
  /** For each way, the parts of the nodes it waits for, those and the work behind queues, and its cache and CDN nodes. */
  sync: Csr
  all: Csr
  hits: Csr
  misses: Csr
}

export interface Plan {
  /** Parts but Users, by id. */
  parts: DesignPart[]
  flows: Flow[]
  hasUsers: boolean
  nodeCount: number
  nodePart: Int32Array
  nodeFlow: Int32Array
  /** The node a node is called from, or -1 for the nodes Users calls. */
  nodeParent: Int32Array
  /** 1 for a node that starts a new group among its siblings: the first of a kind that is not the first call. */
  newGroup: Uint8Array
  /** The share of its parent's output that goes to the node: 1 over the alternatives it splits with. */
  nodeRel: Float64Array
  /** The share of the flow that reaches the node by the splits alone. */
  nodeAbs: Float64Array
  /** The children of each node, in call order. */
  kids: Csr
  /** For each flow, the nodes Users calls. */
  roots: Csr
  partNodes: Csr
  /** For each part, the flows that have a node at it. */
  partFlows: Csr
  /** The parts in the order they are stepped. */
  order: Int32Array
  /** Whether what reaches a node arrives a step late, because the arrow to it goes back. */
  deferred: Uint8Array
  ways: Ways
  /** The database each replica follows, as a part number, or -1. */
  replicaOf: Int32Array
  /** For each queue, the workers it feeds. */
  feeds: Csr
  /** For each worker, how many queues feed it. */
  fedBy: Int32Array
  /** A flow has nothing to run through: no Users, or nothing Users calls takes it. */
  noRoute: Uint8Array
  warnings: string[]
}

/** Past this many ways through one flow, the least likely are left out. */
const MAX_REALIZATIONS = 256

function before(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function combine(a: Realization, b: Realization): Realization {
  return {
    sync: a.sync.concat(b.sync),
    all: a.all.concat(b.all),
    stat: a.stat * b.stat,
    hits: a.hits.concat(b.hits),
    misses: a.misses.concat(b.misses),
  }
}

function trim(list: Realization[]): Realization[] {
  if (list.length <= MAX_REALIZATIONS) return list
  const ranked = list.map((r, i) => ({ r, i })).sort((a, b) => b.r.stat - a.r.stat || a.i - b.i)
  return ranked.slice(0, MAX_REALIZATIONS).map(x => x.r)
}

function csr(lists: number[][]): Csr {
  const start = new Int32Array(lists.length + 1)
  let total = 0
  lists.forEach((list, i) => {
    start[i] = total
    total += list.length
  })
  start[lists.length] = total
  const flat = new Int32Array(total)
  lists.forEach((list, i) => list.forEach((item, j) => {
    flat[start[i] + j] = item
  }))
  return { start, list: flat }
}

export function buildPlan(design: DesignGraph, scenario: LiveScenario): Plan {
  const parts = design.parts.filter(p => p.kind !== 'users').slice().sort((a, b) => before(a.id, b.id))
  const partIndex = new Map<string, number>()
  parts.forEach((part, i) => {
    if (!partIndex.has(part.id)) partIndex.set(part.id, i)
  })
  const flows = (Array.isArray(scenario.flows) ? scenario.flows : []).slice().sort((a, b) => before(a.id, b.id))
  const routed = routes(design, scenario)

  const nodePart: number[] = []
  const nodeFlow: number[] = []
  const nodeParent: number[] = []
  const nodeRel: number[] = []
  const nodeAbs: number[] = []
  const nodeAsync: boolean[] = []
  const nodeKids: number[][] = []

  // A node's shares are the route's own: `share` is what reaches it, and its share of its parent's
  // output is the one over the other. The split rule lives in `route.ts` alone.
  const add = (steps: RouteStep[], flow: number, parent: number, parentShare: number): number[] => {
    const made: number[] = []
    for (const s of steps) {
      const p = partIndex.get(s.part)
      if (p === undefined) continue
      const n = nodePart.length
      nodePart.push(p)
      nodeFlow.push(flow)
      nodeParent.push(parent)
      nodeRel.push(parentShare > 0 ? s.share / parentShare : 0)
      nodeAbs.push(s.share)
      nodeAsync.push(s.async === true)
      nodeKids.push([])
      nodeKids[n] = add(s.calls, flow, n, s.share)
      made.push(n)
    }
    return made
  }

  const flowRoots: number[][] = []
  const noRoute: boolean[] = []
  flows.forEach((flow, f) => {
    const route = routed.routes[flow.id]
    flowRoots.push(route === null || route === undefined ? [] : add(route.calls, f, -1, route.share))
    noRoute.push(flowRoots[f].length === 0)
  })
  const nodeCount = nodePart.length

  // Siblings of one kind are alternatives; a node that starts a different kind starts a new call.
  const newGroup = new Uint8Array(nodeCount)
  const markGroups = (list: number[]): void => {
    let last = ''
    list.forEach((k, i) => {
      const key = groupKey(parts[nodePart[k]])
      if (i > 0 && key !== last) newGroup[k] = 1
      last = key
    })
  }
  nodeKids.forEach(markGroups)
  flowRoots.forEach(markGroups)

  const partNodes: number[][] = parts.map(() => [])
  const partFlows: number[][] = parts.map(() => [])
  for (let n = 0; n < nodeCount; n += 1) {
    partNodes[nodePart[n]].push(n)
    if (partFlows[nodePart[n]].indexOf(nodeFlow[n]) < 0) partFlows[nodePart[n]].push(nodeFlow[n])
  }
  partFlows.forEach(list => list.sort((a, b) => a - b))

  // The order parts are stepped in: callers before what they call, the smallest number first. When
  // arrows go round, the smallest part left goes next and its back arrows are deferred.
  const successors: number[][] = parts.map(() => [])
  const waiting: number[] = parts.map(() => 0)
  for (let n = 0; n < nodeCount; n += 1) {
    if (nodeParent[n] < 0) continue
    const from = nodePart[nodeParent[n]]
    const to = nodePart[n]
    if (from !== to && successors[from].indexOf(to) < 0) {
      successors[from].push(to)
      waiting[to] += 1
    }
  }
  const order: number[] = []
  const placed: boolean[] = parts.map(() => false)
  while (order.length < parts.length) {
    let next = -1
    for (let p = 0; p < parts.length && next < 0; p += 1) if (!placed[p] && waiting[p] === 0) next = p
    for (let p = 0; p < parts.length && next < 0; p += 1) if (!placed[p]) next = p
    placed[next] = true
    order.push(next)
    for (const to of successors[next]) waiting[to] -= 1
  }
  const position: number[] = parts.map(() => 0)
  order.forEach((p, i) => {
    position[p] = i
  })
  const deferred: boolean[] = []
  for (let n = 0; n < nodeCount; n += 1) {
    deferred.push(nodeParent[n] >= 0 && position[nodePart[n]] <= position[nodePart[nodeParent[n]]])
  }

  // The ways through each flow's tree.
  const groupsOf = (kids: number[]): number[][] => {
    const groups: number[][] = []
    let last = ''
    for (const k of kids) {
      const key = groupKey(parts[nodePart[k]])
      if (groups.length > 0 && key === last) groups[groups.length - 1].push(k)
      else groups.push([k])
      last = key
    }
    return groups
  }
  const waysFrom = (n: number): Realization[] => {
    const kind = parts[nodePart[n]].kind
    const own: Realization = { sync: nodeAsync[n] ? [] : [n], all: [n], stat: 1, hits: [], misses: [] }
    const front = kind === 'cache' || kind === 'cdn'
    let ways: Realization[] = [front ? { ...own, misses: [n] } : own]
    for (const group of groupsOf(nodeKids[n])) ways = trim(through(ways, group))
    return front ? [{ ...own, hits: [n] }].concat(ways) : ways
  }
  // Each way so far, taken on through one of the alternatives of a group.
  const through = (ways: Realization[], group: number[]): Realization[] => {
    const next: Realization[] = []
    for (const way of ways) {
      for (const alternative of group) {
        for (const onward of waysFrom(alternative)) {
          next.push(combine(way, { ...onward, stat: onward.stat * nodeRel[alternative] }))
        }
      }
    }
    return next
  }
  const realizations: Realization[][] = flows.map((_, f) => {
    let ways: Realization[] = flowRoots[f].length === 0 ? [] : [{ sync: [], all: [], stat: 1, hits: [], misses: [] }]
    for (const group of groupsOf(flowRoots[f])) ways = trim(through(ways, group))
    return ways
  })

  const owners = replicaDatabases(design)
  const replicaOf = parts.map(part => {
    const owner = part.kind === 'replica' ? owners[part.id] : null
    return owner === null || owner === undefined ? -1 : partIndex.get(owner) ?? -1
  })

  const feeds: number[][] = parts.map(() => [])
  const fedBy: number[] = parts.map(() => 0)
  for (let n = 0; n < nodeCount; n += 1) {
    if (parts[nodePart[n]].kind !== 'queue') continue
    for (const k of nodeKids[n]) {
      const queue = nodePart[n]
      const worker = nodePart[k]
      if (feeds[queue].indexOf(worker) < 0) {
        feeds[queue].push(worker)
        fedBy[worker] += 1
      }
    }
  }

  const wayList: Realization[] = []
  const byFlow = new Int32Array(flows.length + 1)
  realizations.forEach((list, f) => {
    byFlow[f] = wayList.length
    wayList.push(...list)
  })
  byFlow[flows.length] = wayList.length
  const part = (nodes: number[]): number[] => nodes.map(n => nodePart[n])
  const ways: Ways = {
    byFlow,
    stat: Float64Array.from(wayList.map(w => w.stat)),
    sync: csr(wayList.map(w => part(w.sync))),
    all: csr(wayList.map(w => part(w.all))),
    hits: csr(wayList.map(w => w.hits)),
    misses: csr(wayList.map(w => w.misses)),
  }

  const warnings = design.warnings.concat(routed.warnings).filter((w, i, all) => all.indexOf(w) === i)
  return {
    parts, flows, hasUsers: design.parts.some(p => p.kind === 'users'), nodeCount,
    nodePart: Int32Array.from(nodePart), nodeFlow: Int32Array.from(nodeFlow),
    nodeParent: Int32Array.from(nodeParent), newGroup,
    nodeRel: Float64Array.from(nodeRel), nodeAbs: Float64Array.from(nodeAbs),
    kids: csr(nodeKids), roots: csr(flowRoots), partNodes: csr(partNodes), partFlows: csr(partFlows),
    order: Int32Array.from(order), deferred: Uint8Array.from(deferred.map(d => (d ? 1 : 0))), ways,
    replicaOf: Int32Array.from(replicaOf), feeds: csr(feeds), fedBy: Int32Array.from(fedBy),
    noRoute: Uint8Array.from(noRoute.map(r => (r ? 1 : 0))), warnings,
  }
}
