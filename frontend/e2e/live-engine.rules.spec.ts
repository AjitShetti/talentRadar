import { expect, test } from '@playwright/test'
import { toSeconds } from '../lib/live/clock'
import { ENGINE_VERSION, TAIL_FACTOR, cacheHitRate, congestion, flowRateAt, runDay } from '../lib/live/engine'
import { PART_LABEL, defaultKnobs } from '../lib/live/parts'
import { buildPlan } from '../lib/live/plan'
import { replicaDatabases, routes } from '../lib/live/route'
import type {
  DesignGraph, DesignPart, Flow, Knobs, LiveScenario, PartKind, RouteStep, RunResult, Sample,
} from '../lib/live/types'

/**
 * Routes (spec 6.2) and the engine's step model (spec 6.3, 8) run on `lib/live/` itself, with
 * tiny designs built by `graph` and scenarios built by `scenario`. It imports the pure rules and
 * uses no `page`. Part ids sort the way their names read, so a test can say which one comes first.
 */

// ------------------------------------------------------------------------------------ builders

type Extra = { label?: string; outside?: string }
type PartSpec = [id: string, kind: PartKind, knobs?: Partial<Knobs>, extra?: Extra]

/** A design from parts and calls, every setting at its default unless the test says otherwise. */
function graph(parts: PartSpec[], calls: [string, string][], warnings: string[] = []): DesignGraph {
  return {
    parts: parts.map(([id, kind, knobs, extra]) => ({
      id,
      kind,
      label: extra?.label ?? PART_LABEL[kind],
      knobs: { ...defaultKnobs(kind), ...(knobs ?? {}) },
      ...(extra?.outside === undefined ? {} : { outside: extra.outside }),
    }) as DesignPart),
    calls,
    warnings,
  }
}

function scenario(over: Partial<LiveScenario> = {}): LiveScenario {
  return {
    version: 3,
    seed: 4207,
    window: ['11:00', '12:00'],
    users: { timeout_ms: 5000, retries: 0, retry_after_ms: 1000 },
    outside: [],
    flows: [],
    events: [],
    checks: [],
    ...over,
  }
}

function read(id: string, rate: [string, number][], over: Partial<Flow> = {}): Flow {
  return { id, label: `Flow ${id}`, op: 'read', rate, ...over }
}

function write(id: string, rate: [string, number][], over: Partial<Flow> = {}): Flow {
  return { id, label: `Flow ${id}`, op: 'write', rate, ...over }
}

/** The sample at a time of day. Samples are 10 s apart from the start of the window. */
function at(result: RunResult, clock: string): Sample {
  const t = toSeconds(clock)
  const found = result.samples.find(s => s.t === t)
  if (found === undefined) throw new Error(`No sample at ${clock}`)
  return found
}

function peak(result: RunResult, part: string): RunResult['peaks'][number] {
  const found = result.peaks.find(p => p.part === part)
  if (found === undefined) throw new Error(`No peak for ${part}`)
  return found
}

/** The highest value a series reaches over the samples. */
function top(result: RunResult, pick: (s: Sample) => number): number {
  let best = -Infinity
  for (const s of result.samples) best = Math.max(best, pick(s))
  return best
}

/** Users -> service -> database: the smallest design that answers a read and a write. */
function plain(serviceKnobs: Partial<Knobs> = {}, dbKnobs: Partial<Knobs> = {}): DesignGraph {
  return graph(
    [['a-users', 'users'], ['b-svc', 'service', serviceKnobs], ['c-db', 'database', dbKnobs]],
    [['a-users', 'b-svc'], ['b-svc', 'c-db']],
  )
}

/** Paths to every number in a value that is not finite: a JSON round trip would turn each into null. */
function notFinite(value: unknown, path = 'result'): string[] {
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [path]
  if (Array.isArray(value)) return value.flatMap((item, i) => notFinite(item, `${path}[${i}]`))
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) => notFinite(item, `${path}.${key}`))
  }
  return []
}

function walk(step: RouteStep): RouteStep[] {
  return [step, ...step.calls.flatMap(walk)]
}

function parts(step: RouteStep | null): string[] {
  return step === null ? [] : walk(step).map(s => s.part)
}

// ------------------------------------------------------------------------------------ the curves

test.describe('the latency curve and the day the engine reads', () => {
  test('the versions and the tail factor are the ones the spec names', () => {
    expect(ENGINE_VERSION).toBe('1')
    expect(TAIL_FACTOR).toBe(2.5)
  })

  test('congestion is 1 when idle, rises with load, is steep above 80% and is flat past saturation', () => {
    expect(congestion(0)).toBe(1)
    let last = congestion(0)
    for (let u = 0.05; u <= 1.5; u += 0.05) {
      const now = congestion(u)
      expect(now).toBeGreaterThanOrEqual(last)
      last = now
    }
    expect(congestion(0.5)).toBeLessThan(1.1)
    expect(congestion(0.8)).toBeLessThan(3)
    expect(congestion(0.95)).toBeGreaterThan(5 * congestion(0.8))
    expect(congestion(1)).toBe(congestion(7))
    expect(Number.isFinite(congestion(1e9))).toBe(true)
  })

  test('a flow moves in a line between its points, and is flat before the first and after the last', () => {
    const flow = read('f', [['11:10', 100], ['11:20', 300], ['11:30', 100]])
    expect(flowRateAt(flow, toSeconds('11:00'))).toBe(100)
    expect(flowRateAt(flow, toSeconds('11:10'))).toBe(100)
    expect(flowRateAt(flow, toSeconds('11:15'))).toBe(200)
    expect(flowRateAt(flow, toSeconds('11:20'))).toBe(300)
    expect(flowRateAt(flow, toSeconds('11:25'))).toBe(200)
    expect(flowRateAt(flow, toSeconds('11:45'))).toBe(100)
    expect(flowRateAt(read('one', [['11:00', 42]]), toSeconds('11:30'))).toBe(42)
  })

  test('a cache hit rate runs in a line between the listed sizes, from zero below the first', () => {
    const points: [number, number][] = [[1, 0.55], [4, 0.85], [16, 0.95]]
    expect(cacheHitRate(points, 1)).toBeCloseTo(0.55, 10)
    expect(cacheHitRate(points, 2)).toBeCloseTo(0.65, 10)
    expect(cacheHitRate(points, 4)).toBeCloseTo(0.85, 10)
    expect(cacheHitRate(points, 10)).toBeCloseTo(0.9, 10)
    expect(cacheHitRate(points, 64)).toBeCloseTo(0.95, 10)
    expect(cacheHitRate([[4, 0.85]], 2)).toBeCloseTo(0.425, 10)
    expect(cacheHitRate([[4, 0.85]], 8)).toBeCloseTo(0.85, 10)
    expect(cacheHitRate(undefined, 8)).toBe(0)
  })
})

// --------------------------------------------------------------------------------------- routes

test.describe('routes: how a request moves through a design', () => {
  test('a read goes users, service, database, and each step says what share reaches it', () => {
    const out = routes(plain(), scenario({ flows: [read('f', [['11:00', 10]])] }))
    expect(out.warnings).toEqual([])
    const step = out.routes.f
    expect(step).toEqual({
      part: 'a-users',
      share: 1,
      calls: [{ part: 'b-svc', share: 1, calls: [{ part: 'c-db', share: 1, calls: [] }] }],
    })
  })

  test('there is no route for a flow when the design has no users', () => {
    const noUsers = graph([['b-svc', 'service'], ['c-db', 'database']], [['b-svc', 'c-db']])
    const out = routes(noUsers, scenario({ flows: [read('f', [['11:00', 10]]), write('g', [['11:00', 5]])] }))
    expect(out.routes).toEqual({ f: null, g: null })
  })

  test('two services behind a load balancer split the share, and a service that calls a database and a queue calls both', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-svc1', 'service'], ['d-svc2', 'service'],
        ['e-db', 'database'], ['f-q', 'queue'],
      ],
      [
        ['a-users', 'b-lb'], ['b-lb', 'c-svc1'], ['b-lb', 'd-svc2'],
        ['c-svc1', 'e-db'], ['c-svc1', 'f-q'], ['d-svc2', 'e-db'], ['d-svc2', 'f-q'],
      ],
    )
    const step = routes(design, scenario({ flows: [write('w', [['11:00', 10]])] })).routes.w as RouteStep
    const lb = step.calls[0]
    expect(lb.calls.map(c => [c.part, c.share])).toEqual([['c-svc1', 0.5], ['d-svc2', 0.5]])
    expect(lb.calls[0].calls.map(c => [c.part, c.share])).toEqual([['e-db', 0.5], ['f-q', 0.5]])
  })

  test('a queue ends the synchronous path: the workers behind it, and what they call, are async', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue'], ['d-w', 'worker'], ['e-db', 'database'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db']],
    )
    const step = routes(design, scenario({ flows: [write('w', [['11:00', 10]])] })).routes.w as RouteStep
    const svc = step.calls[0]
    const queue = svc.calls[0]
    expect(svc.async).toBeUndefined()
    expect(queue.part).toBe('c-q')
    expect(queue.async).toBeUndefined()
    expect(queue.calls[0]).toMatchObject({ part: 'd-w', share: 1, async: true })
    expect(queue.calls[0].calls[0]).toMatchObject({ part: 'e-db', async: true })
  })

  test('a read is taken by a cache first, and a miss goes on to the database, once, however it is drawn', () => {
    const aside = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-cache', 'cache'], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db']],
    )
    const through = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-cache', 'cache'], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['c-cache', 'd-db']],
    )
    const both = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-cache', 'cache'], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db'], ['c-cache', 'd-db']],
    )
    const sc = scenario({ flows: [read('f', [['11:00', 10]])] })
    const shape = (g: DesignGraph) => parts(routes(g, sc).routes.f)
    expect(shape(aside)).toEqual(['a-users', 'b-svc', 'c-cache', 'd-db'])
    expect(shape(through)).toEqual(['a-users', 'b-svc', 'c-cache', 'd-db'])
    expect(shape(both)).toEqual(['a-users', 'b-svc', 'c-cache', 'd-db'])
    // A write is not taken by a cache: it goes to the database directly.
    const w = scenario({ flows: [write('w', [['11:00', 10]])] })
    expect(parts(routes(aside, w).routes.w)).toEqual(['a-users', 'b-svc', 'd-db'])
    expect(parts(routes(through, w).routes.w)).toEqual(['a-users', 'b-svc'])
  })

  test('reads go to the replicas of a database, split evenly, and writes go to the database', () => {
    const called = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-r1', 'replica'], ['e-r2', 'replica'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-r1'], ['b-svc', 'e-r2']],
    )
    const drawn = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-r1', 'replica'], ['e-r2', 'replica'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['c-db', 'd-r1'], ['c-db', 'e-r2']],
    )
    const sc = scenario({ flows: [read('r', [['11:00', 10]]), write('w', [['11:00', 10]])] })
    for (const design of [called, drawn]) {
      const out = routes(design, sc).routes
      const svc = (out.r as RouteStep).calls[0]
      expect(svc.calls.map(c => [c.part, c.share])).toEqual([['d-r1', 0.5], ['e-r2', 0.5]])
      expect(parts(out.w)).toEqual(['a-users', 'b-svc', 'c-db'])
    }
  })

  test('a replica follows the database with an arrow to it, else the one its caller also calls, else none', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-db1', 'database'], ['d-db2', 'database'],
        ['e-r1', 'replica'], ['f-r2', 'replica'], ['g-r3', 'replica'],
      ],
      [
        ['a-users', 'b-svc'], ['b-svc', 'c-db1'], ['b-svc', 'e-r1'], ['d-db2', 'f-r2'], ['b-svc', 'g-r3'],
      ],
    )
    expect(replicaDatabases(design)).toEqual({ 'e-r1': 'c-db1', 'f-r2': 'd-db2', 'g-r3': 'c-db1' })
    const lonely = graph([['a-users', 'users'], ['e-r', 'replica']], [['a-users', 'e-r']])
    expect(replicaDatabases(lonely)).toEqual({ 'e-r': null })
  })

  test('a CDN takes cacheable reads, and a miss goes on; writes and other reads pass through it', () => {
    const design = graph(
      [['a-users', 'users'], ['b-cdn', 'cdn'], ['c-lb', 'load_balancer'], ['d-svc', 'service']],
      [['a-users', 'b-cdn'], ['b-cdn', 'c-lb'], ['c-lb', 'd-svc']],
    )
    const sc = scenario({
      flows: [
        read('a-page', [['11:00', 10]], { cacheable: true }),
        read('b-live', [['11:00', 10]]),
        write('c-post', [['11:00', 10]]),
      ],
    })
    const out = routes(design, sc).routes
    expect(parts(out['a-page'])).toEqual(['a-users', 'b-cdn', 'c-lb', 'd-svc'])
    expect(parts(out['b-live'])).toEqual(['a-users', 'c-lb', 'd-svc'])
    expect(parts(out['c-post'])).toEqual(['a-users', 'c-lb', 'd-svc'])
  })

  test('an outside service is reached only by a flow it takes', () => {
    const design = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-pay', 'outside', {}, { outside: 'brookpay' }]],
      [['a-users', 'b-svc'], ['b-svc', 'c-pay']],
    )
    const sc = scenario({
      outside: [{ id: 'brookpay', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 }],
      flows: [read('r', [['11:00', 10]]), write('w', [['11:00', 10]])],
    })
    const out = routes(design, sc).routes
    expect(parts(out.r)).toEqual(['a-users', 'b-svc'])
    expect(parts(out.w)).toEqual(['a-users', 'b-svc', 'c-pay'])
  })

  test('arrows that go round in a circle stop at the repeat, with one warning for each repeated part', () => {
    const circle = graph(
      [['a-users', 'users'], ['b-svcA', 'service', {}, { label: 'Orders' }], ['c-svcB', 'service', {}, { label: 'Billing' }]],
      [['a-users', 'b-svcA'], ['b-svcA', 'c-svcB'], ['c-svcB', 'b-svcA']],
    )
    const sc = scenario({ flows: [read('f', [['11:00', 10]]), write('g', [['11:00', 10]])] })
    const out = routes(circle, sc)
    expect(out.warnings).toEqual(['Arrows go round in a circle at Orders.'])
    expect(parts(out.routes.f)).toEqual(['a-users', 'b-svcA', 'c-svcB'])
    expect(parts(out.routes.g)).toEqual(['a-users', 'b-svcA', 'c-svcB'])
    const self = graph(
      [['a-users', 'users'], ['b-svc', 'service', {}, { label: 'Loop' }]],
      [['a-users', 'b-svc'], ['b-svc', 'b-svc']],
    )
    const out2 = routes(self, sc)
    expect(out2.warnings).toEqual(['Arrows go round in a circle at Loop.'])
    expect(parts(out2.routes.f)).toEqual(['a-users', 'b-svc'])
  })
})

test.describe('the engine runs the shares the route gives', () => {
  /** The steps under Users, in the order the plan numbers its nodes (parent before kids). */
  function preorder(step: RouteStep | null): RouteStep[] {
    return step === null ? [] : step.calls.flatMap(walk)
  }

  test('each node has the share of its route step, for load balancer, cache, CDN, replica and outside designs', () => {
    const lb = graph(
      [['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-s1', 'service'], ['d-s2', 'service'], ['e-s3', 'service'], ['f-db', 'database']],
      [['a-users', 'b-lb'], ['b-lb', 'c-s1'], ['b-lb', 'd-s2'], ['b-lb', 'e-s3'], ['c-s1', 'f-db'], ['d-s2', 'f-db'], ['e-s3', 'f-db']],
    )
    const caches = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-c1', 'cache'], ['d-c2', 'cache'], ['e-db', 'database'], ['f-q', 'queue']],
      [['a-users', 'b-svc'], ['b-svc', 'c-c1'], ['b-svc', 'd-c2'], ['b-svc', 'e-db'], ['b-svc', 'f-q']],
    )
    const cdn = graph(
      [['a-users', 'users'], ['b-cdn', 'cdn'], ['c-lb', 'load_balancer'], ['d-s1', 'service'], ['e-s2', 'service']],
      [['a-users', 'b-cdn'], ['b-cdn', 'c-lb'], ['c-lb', 'd-s1'], ['c-lb', 'e-s2']],
    )
    const replicas = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-r1', 'replica'], ['e-r2', 'replica'], ['f-r3', 'replica']],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['c-db', 'd-r1'], ['c-db', 'e-r2'], ['c-db', 'f-r3']],
    )
    const outside = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-pay', 'outside', {}, { outside: 'pay' }], ['d-sms', 'outside', {}, { outside: 'sms' }], ['e-q', 'queue'], ['f-w1', 'worker'], ['g-w2', 'worker']],
      [['a-users', 'b-svc'], ['b-svc', 'c-pay'], ['b-svc', 'd-sms'], ['b-svc', 'e-q'], ['e-q', 'f-w1'], ['e-q', 'g-w2'], ['f-w1', 'c-pay']],
    )
    const sc = scenario({
      outside: [
        { id: 'pay', label: 'Pay', takes: ['reads', 'writes'], capacity: 400, latency_ms: 180 },
        { id: 'sms', label: 'Sms', takes: ['reads', 'writes'], capacity: 400, latency_ms: 60 },
      ],
      flows: [
        read('a-read', [['11:00', 10]], { cacheable: true }),
        write('b-write', [['11:00', 10]]),
      ],
    })
    for (const design of [lb, caches, cdn, replicas, outside]) {
      const plan = buildPlan(design, sc)
      const out = routes(design, sc).routes
      let at = 0
      sc.flows.forEach((flow, f) => {
        const expected = preorder(out[flow.id])
        expect(plan.partNodes.list.length).toBeGreaterThan(0)
        const nodes: number[] = []
        for (let n = 0; n < plan.nodeCount; n += 1) if (plan.nodeFlow[n] === f) nodes.push(n)
        expect(nodes.length).toBe(expected.length)
        nodes.forEach((n, i) => {
          expect(plan.parts[plan.nodePart[n]].id).toBe(expected[i].part)
          expect(plan.nodeAbs[n]).toBe(expected[i].share)
        })
        at += nodes.length
      })
      expect(at).toBe(plan.nodeCount)
    }
    // A split is by thirds: the shares are the route's and so are their sums.
    const thirds = preorder(routes(lb, sc).routes['b-write'])
    expect(thirds.filter(s => s.part !== 'b-lb' && s.part !== 'f-db').map(s => s.share)).toEqual([1 / 3, 1 / 3, 1 / 3])
  })
})

// ----------------------------------------------------------------------------------- the engine

test.describe('runDay: the step model', () => {
  test('the same input gives the same result bit for bit, noise included', () => {
    const sc = scenario({
      flows: [
        read('a', [['11:00', 300], ['11:30', 700]], { noise: 0.1, cacheable: true, hit_by_gb: [[2, 0.5]] }),
        write('b', [['11:00', 60]], { noise: 0.2 }),
      ],
    })
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 3 }], ['c-cache', 'cache'], ['d-db', 'database'],
        ['e-q', 'queue'], ['f-w', 'worker'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db'], ['b-svc', 'e-q'], ['e-q', 'f-w'], ['f-w', 'd-db']],
    )
    const one = JSON.stringify(runDay(sc, design))
    const two = JSON.stringify(runDay(sc, design))
    expect(two).toBe(one)
    const other = JSON.stringify(runDay({ ...sc, seed: sc.seed + 1 }, design))
    expect(other).not.toBe(one)
  })

  test('the result names its engine, scenario and seed, and samples every 10 seconds of the window', () => {
    const sc = scenario({ flows: [read('f', [['11:00', 100]])] })
    const result = runDay(sc, plain())
    expect(result.engine_version).toBe('1')
    expect(result.scenario_version).toBe(3)
    expect(result.seed).toBe(4207)
    expect(result.samples.length).toBe(360)
    expect(result.samples[0].t).toBe(toSeconds('11:00'))
    expect(result.samples[1].t).toBe(toSeconds('11:00') + 10)
    expect(result.samples[359].t).toBe(toSeconds('12:00') - 10)
    expect(Object.keys(result.samples[0].flows)).toEqual(['f'])
    expect(Object.keys(result.samples[0].parts)).toEqual(['b-svc', 'c-db'])
    expect(result.checks).toEqual([])
    expect(result.first_to_give_way).toBeNull()
  })

  test('each flow draws once a step, in sorted flow order, so another flow\'s noise never moves it', () => {
    const base = (noiseB: number) => scenario({
      flows: [
        read('a', [['11:00', 100]], { noise: 0.2 }),
        read('b', [['11:00', 100]], { noise: noiseB }),
      ],
    })
    const one = runDay(base(0.1), plain())
    const two = runDay(base(0.3), plain())
    const rates = (r: RunResult, id: string) => r.samples.map(s => s.flows[id].rps)
    expect(rates(two, 'a')).toEqual(rates(one, 'a'))
    expect(rates(two, 'b')).not.toEqual(rates(one, 'b'))
    for (const r of rates(one, 'a')) {
      expect(r).toBeGreaterThanOrEqual(80)
      expect(r).toBeLessThanOrEqual(120)
    }
    const flat = runDay(base(0), plain())
    expect(new Set(rates(flat, 'b'))).toEqual(new Set([100]))
  })

  test('a flow with no users to start it fails whole, and the day still runs', () => {
    const noUsers = graph([['b-svc', 'service'], ['c-db', 'database']], [['b-svc', 'c-db']], ['Add the users.'])
    const result = runDay(scenario({ flows: [read('f', [['11:00', 50]])] }), noUsers)
    expect(result.warnings).toContain('Add the users.')
    expect(result.samples[3].flows.f.fail_share).toBe(1)
    expect(result.totals.f.requests).toBe(180000)
    expect(result.totals.f.failed).toBe(180000)
    expect(peak(result, 'b-svc').util).toBe(0)
  })

  test('users, service x2, database: a read at 400/s sits at 80% with no backlog; at 600/s from 12:00 a backlog grows', () => {
    const steady = runDay(scenario({ flows: [read('f', [['11:00', 400]])] }), plain())
    expect(peak(steady, 'b-svc').util).toBeGreaterThan(0.78)
    expect(peak(steady, 'b-svc').util).toBeLessThan(0.82)
    expect(top(steady, s => s.parts['b-svc'].backlog)).toBe(0)
    expect(peak(steady, 'c-db').util).toBeCloseTo(400 / 2000, 5)

    const surge = runDay(
      scenario({
        window: ['11:00', '12:30'],
        flows: [read('f', [['11:00', 400], ['12:00', 400], ['12:01', 600]])],
      }),
      plain(),
    )
    expect(at(surge, '12:00').parts['b-svc'].backlog).toBe(0)
    expect(at(surge, '12:02').parts['b-svc'].backlog).toBeGreaterThan(0)
    expect(at(surge, '12:05').parts['b-svc'].backlog).toBeGreaterThan(20000)
    expect(at(surge, '12:20').parts['b-svc'].backlog).toBeGreaterThan(at(surge, '12:10').parts['b-svc'].backlog)
    expect(peak(surge, 'b-svc').util).toBeCloseTo(1.2, 5)
    expect(peak(surge, 'b-svc').at).toBe(toSeconds('12:01'))
    // A saturated service passes on only what it serves: the database sees 500/s, not 600/s.
    expect(at(surge, '12:20').parts['c-db'].util).toBeCloseTo(500 / 2000, 2)
    // A saturated part's latency climbs with its backlog.
    expect(at(surge, '12:20').flows.f.p99_ms).toBeGreaterThan(at(surge, '12:05').flows.f.p99_ms)
    expect(at(surge, '12:20').flows.f.p99_ms).toBeGreaterThan(10000)
  })

  test('a flow\'s p99 is its path\'s latencies summed and scaled by the tail factor, rising with load', () => {
    const idle = runDay(scenario({ flows: [read('f', [['11:00', 1]])] }), plain())
    const expected = (15 + 4) * TAIL_FACTOR
    expect(idle.samples[10].flows.f.p99_ms).toBeGreaterThan(expected - 0.1)
    expect(idle.samples[10].flows.f.p99_ms).toBeLessThan(expected + 0.5)
    const busy = runDay(scenario({ flows: [read('f', [['11:00', 450]])] }), plain())
    expect(busy.samples[10].flows.f.p99_ms).toBeGreaterThan(2 * expected)
  })

  test('a 4 GB cache with a hit rate of 85% leaves 15% of the reads for the database, drawn either way', () => {
    const flow = read('f', [['11:00', 1000]], { hit_by_gb: [[4, 0.85]] })
    const sc = scenario({ window: ['11:00', '11:10'], flows: [flow] })
    const knobs = { instances: 8 }
    const aside = graph(
      [['a-users', 'users'], ['b-svc', 'service', knobs], ['c-cache', 'cache', { size_gb: 4 }], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db']],
    )
    const through = graph(
      [['a-users', 'users'], ['b-svc', 'service', knobs], ['c-cache', 'cache', { size_gb: 4 }], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['c-cache', 'd-db']],
    )
    const bare = graph(
      [['a-users', 'users'], ['b-svc', 'service', knobs], ['d-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'd-db']],
    )
    const share = (g: DesignGraph) => (peak(runDay(sc, g), 'd-db').util * 2000) / 1000
    expect(share(bare)).toBeCloseTo(1, 3)
    for (const g of [aside, through]) {
      expect(share(g)).toBeGreaterThan(0.13)
      expect(share(g)).toBeLessThan(0.17)
    }
    const cache = peak(runDay(sc, aside), 'c-cache')
    expect(cache.util).toBeCloseTo(1000 / 30000, 5)
  })

  test('between the listed sizes the hit rate interpolates, and below the first it scales from zero', () => {
    const points: [number, number][] = [[4, 0.85]]
    const sc = (gb: number, hits: [number, number][] | undefined) => ({
      sc: scenario({
        window: ['11:00', '11:05'],
        flows: [read('f', [['11:00', 1000]], hits === undefined ? {} : { hit_by_gb: hits })],
      }),
      design: graph(
        [['a-users', 'users'], ['b-svc', 'service', { instances: 8 }], ['c-cache', 'cache', { size_gb: gb }], ['d-db', 'database']],
        [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db']],
      ),
    })
    const dbShare = (gb: number, hits: [number, number][] | undefined) => {
      const { sc: s, design } = sc(gb, hits)
      return (peak(runDay(s, design), 'd-db').util * 2000) / 1000
    }
    expect(dbShare(2, points)).toBeCloseTo(1 - 0.425, 3)
    expect(dbShare(8, points)).toBeCloseTo(1 - 0.85, 3)
    const three: [number, number][] = [[1, 0.55], [4, 0.85], [16, 0.95]]
    expect(dbShare(2, three)).toBeCloseTo(1 - 0.65, 3)
    expect(dbShare(8, three)).toBeCloseTo(1 - (0.85 + (4 / 12) * 0.1), 3)
    expect(dbShare(32, three)).toBeCloseTo(1 - 0.95, 3)
    // A flow with no listed hit rate gets no hits from a cache.
    expect(dbShare(4, undefined)).toBeCloseTo(1, 3)
  })

  test('a database with two replicas serves reads from the replicas only, evenly, and writes itself', () => {
    const sc = scenario({
      window: ['11:00', '11:10'],
      flows: [read('r', [['11:00', 400]]), write('w', [['11:00', 100]])],
    })
    const called = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-r1', 'replica'], ['e-r2', 'replica'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-r1'], ['b-svc', 'e-r2']],
    )
    const drawn = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-r1', 'replica'], ['e-r2', 'replica'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['c-db', 'd-r1'], ['c-db', 'e-r2']],
    )
    for (const design of [called, drawn]) {
      const result = runDay(sc, design)
      expect(peak(result, 'c-db').util).toBeCloseTo(100 / 600, 5)
      expect(peak(result, 'd-r1').util).toBeCloseTo(200 / 2000, 5)
      expect(peak(result, 'e-r2').util).toBeCloseTo(200 / 2000, 5)
    }
  })

  test('a replica reads as its database\'s size, and a part of two replicas takes twice as much', () => {
    const sc = scenario({ window: ['11:00', '11:05'], flows: [read('r', [['11:00', 1000]])] })
    const make = (size: 'S' | 'M' | 'L', count: number) => graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 8 }], ['c-db', 'database', { size }],
        ['d-r', 'replica', { count }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-r']],
    )
    expect(peak(runDay(sc, make('S', 1)), 'd-r').util).toBeCloseTo(1000 / 800, 5)
    expect(peak(runDay(sc, make('L', 1)), 'd-r').util).toBeCloseTo(1000 / 5000, 5)
    expect(peak(runDay(sc, make('M', 2)), 'd-r').util).toBeCloseTo(1000 / 4000, 5)
  })

  test('a write to a service that calls a database and a queue reaches both, and its p99 counts both', () => {
    const design = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-db', 'database'], ['d-q', 'queue']],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-q']],
    )
    const sc = scenario({ window: ['11:00', '11:10'], flows: [write('w', [['11:00', 100]])] })
    const result = runDay(sc, design)
    expect(peak(result, 'c-db').util).toBeCloseTo(100 / 600, 5)
    expect(peak(result, 'd-q').util).toBeCloseTo(100 / 20000, 5)
    const p99 = result.samples[20].flows.w.p99_ms
    expect(p99).toBeGreaterThan((15 + 4 + 2) * TAIL_FACTOR - 0.2)
    expect(p99).toBeLessThan((15 + 4 + 2) * TAIL_FACTOR + 0.6)
    // Nothing drains this queue, so what it takes in stays there.
    expect(at(result, '11:09').parts['d-q'].backlog).toBeGreaterThan(50000)
  })

  test('users, service, queue, workers x2, database: 200/s of writes leaves the queue growing 100 a second', () => {
    const design = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue'], ['d-w', 'worker'], ['e-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db']],
    )
    const result = runDay(scenario({ flows: [write('w', [['11:00', 200]])] }), design)
    const backlog = (clock: string) => at(result, clock).parts['c-q'].backlog
    expect(backlog('11:10')).toBeGreaterThan(0.95 * 100 * 600)
    expect(backlog('11:10')).toBeLessThan(1.05 * 100 * 600)
    expect((backlog('11:40') - backlog('11:20')) / 1200).toBeGreaterThan(95)
    expect((backlog('11:40') - backlog('11:20')) / 1200).toBeLessThan(105)
    const crossed = result.samples.find(s => s.flows.w.delay_s > 60)
    expect(crossed).toBeDefined()
    expect((crossed as Sample).t - toSeconds('11:00')).toBeLessThanOrEqual(600)
    // The user is told at once, whatever the backlog.
    expect(top(result, s => s.flows.w.p99_ms)).toBeLessThan(100)
    // The workers are what saturate, and they pass on only what they work through.
    expect(peak(result, 'd-w').util).toBeCloseTo(2, 5)
    expect(at(result, '11:30').parts['e-db'].util).toBeCloseTo(100 / 600, 2)
    expect(at(result, '11:30').parts['d-w'].backlog).toBe(at(result, '11:30').parts['c-q'].backlog)
  })

  test('workers that wait on a 2-second outside service get through at most 8 jobs a second', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue'], ['d-w', 'worker'],
        ['e-pay', 'outside', {}, { outside: 'slowpay' }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-pay']],
    )
    const sc = scenario({
      outside: [{ id: 'slowpay', label: 'Slowpay', takes: ['writes'], capacity: 400, latency_ms: 2000 }],
      flows: [write('w', [['11:00', 100]])],
    })
    const result = runDay(sc, design)
    const backlog = (clock: string) => at(result, clock).parts['c-q'].backlog
    const throughput = 100 - (backlog('11:50') - backlog('11:20')) / 1800
    expect(throughput).toBeLessThanOrEqual(8)
    expect(throughput).toBeGreaterThan(7)
    expect(at(result, '11:50').parts['e-pay'].util).toBeCloseTo(throughput / 400, 3)
    // With more worker instances the same outside service lets more through.
    const wide = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue'], ['d-w', 'worker', { instances: 4 }],
        ['e-pay', 'outside', {}, { outside: 'slowpay' }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-pay']],
    )
    const faster = runDay(sc, wide)
    const slope = (faster.samples[180].parts['c-q'].backlog - faster.samples[120].parts['c-q'].backlog) / 600
    expect(100 - slope).toBeGreaterThan(15)
    expect(100 - slope).toBeLessThanOrEqual(16)
  })

  test('a rate limiter passes its limit times the callers and drops the rest; a flow with no callers passes whole', () => {
    const design = graph(
      [['a-users', 'users'], ['b-rl', 'rate_limiter'], ['c-svc', 'service', { instances: 4 }], ['d-db', 'database']],
      [['a-users', 'b-rl'], ['b-rl', 'c-svc'], ['c-svc', 'd-db']],
    )
    const sc = scenario({
      window: ['11:00', '11:10'],
      flows: [
        write('abuse', [['11:00', 2000]], { callers: 20, abuse: true }),
        read('ordinary', [['11:00', 100]]),
      ],
    })
    const result = runDay(sc, design)
    // 400 of the abuse and all 100 of the ordinary reach the service: 500 of 1,000 a second.
    expect(peak(result, 'c-svc').util).toBeGreaterThan(0.49)
    expect(peak(result, 'c-svc').util).toBeLessThan(0.51)
    expect(result.totals.abuse.rejected).toBe(1600 * 600)
    expect(result.totals.abuse.failed).toBe(1600 * 600)
    expect(result.totals.abuse.requests).toBe(2000 * 600)
    expect(result.totals.ordinary.rejected).toBe(0)
    expect(result.totals.ordinary.failed).toBe(0)
    expect(result.samples[10].flows.abuse.fail_share).toBeCloseTo(0.8, 5)
    expect(result.samples[10].flows.ordinary.fail_share).toBe(0)
    // A looser limit lets more through.
    const loose = graph(
      [['a-users', 'users'], ['b-rl', 'rate_limiter', { limit_per_caller: 50 }], ['c-svc', 'service', { instances: 4 }], ['d-db', 'database']],
      [['a-users', 'b-rl'], ['b-rl', 'c-svc'], ['c-svc', 'd-db']],
    )
    expect(runDay(sc, loose).totals.abuse.rejected).toBe(1000 * 600)
  })

  test('a CDN answers 95% of the cacheable reads, and the rest, with every write, go on', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-lb', 'load_balancer'], ['d-svc', 'service', { instances: 4 }],
        ['e-db', 'database'],
      ],
      [['a-users', 'b-cdn'], ['b-cdn', 'c-lb'], ['c-lb', 'd-svc'], ['d-svc', 'e-db']],
    )
    const sc = scenario({
      window: ['11:00', '11:10'],
      flows: [
        read('page', [['11:00', 1000]], { cacheable: true }),
        write('post', [['11:00', 100]]),
      ],
    })
    const result = runDay(sc, design)
    // 50 misses and 100 writes: 150 of 1,000 a second at the service.
    expect(peak(result, 'd-svc').util).toBeCloseTo(150 / 1000, 5)
    expect(peak(result, 'c-lb').util).toBeCloseTo(150 / 50000, 7)
    expect(peak(result, 'b-cdn').util).toBe(0)
    // 5% miss the CDN, which is over 1% of the requests, so the slow path sets the p99.
    const p99 = result.samples[20].flows.page.p99_ms
    expect(p99).toBeGreaterThan((20 + 1 + 15 + 4) * TAIL_FACTOR - 0.2)
    expect(p99).toBeLessThan((20 + 1 + 15 + 4) * TAIL_FACTOR + 1)
  })

  test('a read the CDN does not take reaches the service untouched', () => {
    const design = graph(
      [['a-users', 'users'], ['b-cdn', 'cdn'], ['c-svc', 'service', { instances: 4 }]],
      [['a-users', 'b-cdn'], ['b-cdn', 'c-svc']],
    )
    const sc = scenario({ window: ['11:00', '11:05'], flows: [read('live', [['11:00', 500]])] })
    expect(peak(runDay(sc, design), 'c-svc').util).toBeCloseTo(0.5, 5)
  })

  test('arrows in a circle do not stop the run, and the warning is passed on once', () => {
    const circle = graph(
      [
        ['a-users', 'users'], ['b-svcA', 'service', {}, { label: 'Orders' }],
        ['c-svcB', 'service', {}, { label: 'Billing' }],
      ],
      [['a-users', 'b-svcA'], ['b-svcA', 'c-svcB'], ['c-svcB', 'b-svcA']],
      ['Nothing calls Billing.'],
    )
    const sc = scenario({ window: ['11:00', '11:10'], flows: [read('f', [['11:00', 100]]), write('g', [['11:00', 50]])] })
    const result = runDay(sc, circle)
    expect(result.warnings).toEqual(['Nothing calls Billing.', 'Arrows go round in a circle at Orders.'])
    expect(result.samples.length).toBe(60)
    expect(peak(result, 'b-svcA').util).toBeCloseTo(150 / 500, 5)
    expect(peak(result, 'c-svcB').util).toBeCloseTo(150 / 500, 5)
    expect(JSON.stringify(runDay(sc, circle))).toBe(JSON.stringify(result))
  })

  test('parts that call each other from two sides do not hang the run either', () => {
    const crossed = graph(
      [['a-users', 'users'], ['b-x', 'service'], ['c-y', 'service']],
      [['a-users', 'b-x'], ['a-users', 'c-y'], ['b-x', 'c-y'], ['c-y', 'b-x']],
    )
    const sc = scenario({ window: ['11:00', '11:05'], flows: [read('f', [['11:00', 100]])] })
    const result = runDay(sc, crossed)
    expect(result.samples.length).toBe(30)
    expect(result.warnings.filter(w => w.startsWith('Arrows go round')).length).toBeGreaterThan(0)
    for (const s of result.samples) expect(Number.isFinite(s.flows.f.p99_ms)).toBe(true)
  })

  test('a heavy request costs several units at its kind of part', () => {
    const sc = scenario({
      window: ['11:00', '11:05'],
      flows: [read('export', [['11:00', 10]], { work: { database: 100 } })],
    })
    expect(peak(runDay(sc, plain({ instances: 2 })), 'c-db').util).toBeCloseTo((10 * 100) / 2000, 5)
  })

  test('the peaks list every part but Users, by part id, each with when and the backlog then', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 100], ['11:10', 700], ['11:20', 100]])],
    })
    const result = runDay(sc, plain())
    expect(result.peaks.map(p => p.part)).toEqual(['b-svc', 'c-db'])
    const svc = peak(result, 'b-svc')
    expect(svc.util).toBeCloseTo(1.4, 5)
    expect(svc.at).toBe(toSeconds('11:10'))
    expect(svc.backlog).toBeGreaterThan(0)
    expect(peak(result, 'c-db').util).toBeGreaterThan(0)
  })

  test('the cost is the catalogue sum for the design, and the budget is the budget check\'s', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-rl', 'rate_limiter'], ['d-lb', 'load_balancer'],
        ['e-svc', 'service', { instances: 2 }], ['f-cache', 'cache', { size_gb: 4 }],
        ['g-db', 'database', { size: 'L', standby: true }], ['h-rep', 'replica', { count: 2 }],
        ['i-q', 'queue', { durable: true }], ['j-w', 'worker', { instances: 3 }],
        ['k-pay', 'outside', {}, { outside: 'brookpay' }],
      ],
      [
        ['a-users', 'b-cdn'], ['b-cdn', 'c-rl'], ['c-rl', 'd-lb'], ['d-lb', 'e-svc'], ['e-svc', 'f-cache'],
        ['e-svc', 'g-db'], ['g-db', 'h-rep'], ['e-svc', 'i-q'], ['i-q', 'j-w'], ['j-w', 'k-pay'],
      ],
    )
    const sc = scenario({
      outside: [{ id: 'brookpay', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 180 }],
      flows: [read('f', [['11:00', 10]])],
      checks: [
        { id: 'fast', kind: 'latency', flow: 'f', p99_ms: 800, label: 'Fast' },
        { id: 'cost', kind: 'budget', inr: 60000, label: 'Cheap' },
      ],
    })
    const result = runDay(sc, design)
    // cdn 3,000 + limiter 1,000 + lb 1,500 + service 2 x 2,500 + cache 4 x 1,500
    // + database L with standby 2 x 24,000 + replicas 2 x 24,000 + queue 3,000 + workers 3 x 2,000.
    expect(result.cost_inr).toBe(3000 + 1000 + 1500 + 5000 + 6000 + 48000 + 48000 + 3000 + 6000)
    expect(result.budget_inr).toBe(60000)
    expect(runDay(scenario({ flows: [read('f', [['11:00', 10]])] }), plain()).budget_inr).toBeNull()
  })

  test('a part nothing calls still costs, and a replica with no database costs the middle size', () => {
    const design = graph([['a-users', 'users'], ['b-svc', 'service'], ['c-rep', 'replica']], [['a-users', 'b-svc']])
    const result = runDay(scenario({ flows: [read('f', [['11:00', 10]])] }), design)
    expect(result.cost_inr).toBe(5000 + 12000)
    expect(peak(result, 'c-rep').util).toBe(0)
  })

  test('nothing in a run is not a number, whatever the design', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-svc', 'service', { instances: 1 }], ['d-cache', 'cache'],
        ['e-db', 'database', { size: 'S' }], ['f-q', 'queue'], ['g-w', 'worker', { instances: 1 }],
      ],
      [
        ['a-users', 'b-cdn'], ['b-cdn', 'c-svc'], ['c-svc', 'd-cache'], ['c-svc', 'e-db'], ['c-svc', 'f-q'],
        ['f-q', 'g-w'], ['g-w', 'e-db'],
      ],
    )
    const sc = scenario({
      flows: [
        read('a', [['11:00', 5000], ['11:30', 0]], { cacheable: true, noise: 0.3, hit_by_gb: [[1, 0.2]] }),
        write('b', [['11:00', 3000], ['11:40', 10]], { noise: 0.3 }),
      ],
    })
    const result = runDay(sc, design)
    expect(notFinite(result)).toEqual([])
    expect(result.samples.length).toBe(360)
  })
})
