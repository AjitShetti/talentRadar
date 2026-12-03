import { expect, test } from '@playwright/test'
import { toSeconds } from '../lib/live/clock'
import { runDay } from '../lib/live/engine'
import { routes } from '../lib/live/route'
import type { DesignGraph, LiveEvent, RouteStep, RunResult, Sample } from '../lib/live/types'
import { graph, notFinite, peak, plain, read, scenario, top, write } from './live-test-kit'

/**
 * Failures, retries, duplicates and autoscaling (spec 6.3, 6.4) on `lib/live/` itself: events that
 * kill, slow or take parts down, timeouts and retries (and the storm they make), shedding, a queue
 * that loses its backlog, duplicate effects, autoscaling, replica lag and the cache after a
 * flush. Pure, with no `page`. Builders are in `live-test-kit.ts`.
 */

// ------------------------------------------------------------------------------------ builders

function event(over: Partial<LiveEvent> & Pick<LiveEvent, 'id' | 'at' | 'kind'>): LiveEvent {
  return { for_s: 60, label: `Event ${over.id}`, ...over }
}

/** The sample `plus` seconds after a time of day. */
function sampleAt(result: RunResult, clock: string, plus = 0): Sample {
  const t = toSeconds(clock) + plus
  const found = result.samples.find(s => s.t === t)
  if (found === undefined) throw new Error(`No sample at ${clock} + ${plus} s`)
  return found
}

/** The samples from a time of day up to, not including, `seconds` later. */
function span(result: RunResult, from: string, seconds: number): Sample[] {
  const t = toSeconds(from)
  return result.samples.filter(s => s.t >= t && s.t < t + seconds)
}

function failShares(result: RunResult, flow: string, from: string, seconds: number): number[] {
  return span(result, from, seconds).map(s => s.flows[flow].fail_share)
}

function closeTo(value: number, expected: number, within: number): void {
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(within)
}

function each(values: number[], check: (v: number) => void): void {
  expect(values.length).toBeGreaterThan(0)
  for (const v of values) check(v)
}

/** Users -> load balancer -> service -> database. */
function behindBalancer(serviceKnobs = {}): DesignGraph {
  return graph(
    [['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-svc', 'service', serviceKnobs], ['d-db', 'database']],
    [['a-users', 'b-lb'], ['b-lb', 'c-svc'], ['c-svc', 'd-db']],
  )
}

/** Users -> service -> queue -> worker -> database. */
function queued(queueKnobs = {}, workerKnobs = {}): DesignGraph {
  return graph(
    [
      ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', queueKnobs], ['d-w', 'worker', workerKnobs],
      ['e-db', 'database'],
    ],
    [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db']],
  )
}

/** Users -> service -> outside service `brook`. */
function payDirect(serviceKnobs = {}): DesignGraph {
  return graph(
    [['a-users', 'users'], ['b-svc', 'service', serviceKnobs], ['c-pay', 'outside', {}, { outside: 'brook' }]],
    [['a-users', 'b-svc'], ['b-svc', 'c-pay']],
  )
}

/** Users -> service -> queue -> worker -> outside service `brook`. */
function payQueued(workerKnobs = {}): DesignGraph {
  return graph(
    [
      ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue'], ['d-w', 'worker', workerKnobs],
      ['e-pay', 'outside', {}, { outside: 'brook' }],
    ],
    [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-pay']],
  )
}

function brook(latency_ms = 180) {
  return { id: 'brook', label: 'Brookpay', takes: ['writes' as const], capacity: 400, latency_ms }
}

// ------------------------------------------------------------------------------- the scenario

test.describe('the engine refuses what it should not run', () => {
  test('an invalid scenario is refused with the message of the first problem', () => {
    const bad = scenario({
      flows: [read('f', [['11:00', 10]])],
      users: { timeout_ms: 5000, retries: 9, retry_after_ms: 1000 },
    })
    expect(() => runDay(bad, plain())).toThrow('users.retries: must be a whole number 0 to 5')
    const noChecks = scenario({ flows: [read('f', [['11:00', 10]])], checks: [] })
    expect(() => runDay(noChecks, plain())).toThrow('checks: must be a list with at least one item')
    expect(() => runDay(scenario({ flows: [read('f', [['11:00', 10]])] }), plain())).not.toThrow()
  })
})

// ----------------------------------------------------------------------------- what an event hits

test.describe('events: what each one hits', () => {
  test('a kill takes one instance of the part carrying the most traffic, and a tie goes to the lower id', () => {
    // 'c-front' takes every request, 'a-back' only the cache's misses, so the busier one dies.
    const unequal = graph(
      [
        ['a-users', 'users'], ['b-cache', 'cache'], ['c-front', 'service'], ['a-back', 'service'],
        ['z-db', 'database'],
      ],
      [['a-users', 'c-front'], ['c-front', 'b-cache'], ['b-cache', 'a-back'], ['a-back', 'z-db']],
    )
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 100]], { hit_by_gb: [[2, 0.85]] })],
      events: [event({ id: 'k', at: '11:10', kind: 'kill', target: 'service', for_s: 120 })],
    })
    const during = sampleAt(runDay(sc, unequal), '11:10', 30)
    expect(during.parts['c-front'].instances).toBe(1)
    expect(during.parts['a-back'].instances).toBe(2)

    const tied = graph(
      [['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-s1', 'service'], ['d-s2', 'service'], ['e-db', 'database']],
      [['a-users', 'b-lb'], ['b-lb', 'c-s1'], ['b-lb', 'd-s2'], ['c-s1', 'e-db'], ['d-s2', 'e-db']],
    )
    const hit = sampleAt(runDay(sc, tied), '11:10', 30)
    expect(hit.parts['c-s1'].instances).toBe(1)
    expect(hit.parts['d-s2'].instances).toBe(2)
  })

  test('an event whose kind of part is not in the design hits nothing, and fields it does not use are ignored', () => {
    const flows = [read('f', [['11:00', 100]], { noise: 0.1 }), write('w', [['11:00', 30]], { noise: 0.1 })]
    const base = scenario({ window: ['11:00', '11:30'], flows })
    const none = JSON.stringify(runDay(base, plain()))
    const absent = scenario({
      window: ['11:00', '11:30'],
      flows,
      events: [
        event({ id: 'q', at: '11:05', kind: 'queue_down', for_s: 300 }),
        event({ id: 'k', at: '11:10', kind: 'kill', target: 'worker', for_s: 120 }),
        event({ id: 'c', at: '11:12', kind: 'cache_flush' }),
        event({ id: 's', at: '11:15', kind: 'slow', target: 'cdn', factor: 5, for_s: 300 }),
      ],
    })
    expect(JSON.stringify(runDay(absent, plain()))).toBe(none)

    const clean = JSON.stringify(runDay(
      { ...base, events: [event({ id: 'd', at: '11:10', kind: 'db_down', for_s: 120 })] }, plain(),
    ))
    const noisy = event({ id: 'd', at: '11:10', kind: 'db_down', for_s: 120, factor: 9, flow: 'f', target: 'service' })
    expect(JSON.stringify(runDay({ ...base, events: [noisy] }, plain()))).toBe(clean)
  })

  test('events leave the seeded stream alone: a flow\'s noise is the same with or without them', () => {
    const flows = [read('a', [['11:00', 100]], { noise: 0.2 }), read('b', [['11:00', 100]], { noise: 0.2 })]
    const calm = runDay(scenario({ window: ['11:00', '11:20'], flows }), plain())
    const stormy = runDay(
      scenario({
        window: ['11:00', '11:20'],
        flows,
        events: [
          event({ id: 'k', at: '11:05', kind: 'kill', target: 'service', for_s: 120 }),
          event({ id: 'd', at: '11:10', kind: 'db_down', for_s: 60 }),
        ],
      }),
      plain(),
    )
    const rates = (r: RunResult, id: string) => r.samples.map(s => s.flows[id].rps)
    expect(rates(stormy, 'a')).toEqual(rates(calm, 'a'))
    expect(rates(stormy, 'b')).toEqual(rates(calm, 'b'))
  })

  test('the same events and design give the same run bit for bit', () => {
    const sc = scenario({
      window: ['11:00', '11:40'],
      outside: [brook()],
      flows: [
        read('a', [['11:00', 300]], { noise: 0.1, hit_by_gb: [[2, 0.5]] }),
        write('b', [['11:00', 50]], { noise: 0.1, effect: 'money', repeat_share: 0.02 }),
      ],
      events: [
        event({ id: 'e1', at: '11:05', kind: 'spike', flow: 'a', factor: 2, for_s: 300 }),
        event({ id: 'e2', at: '11:10', kind: 'kill', target: 'service', for_s: 120 }),
        event({ id: 'e3', at: '11:20', kind: 'db_down', for_s: 120 }),
      ],
    })
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { retries: 1 }], ['c-cache', 'cache'], ['d-db', 'database'],
        ['e-pay', 'outside', {}, { outside: 'brook' }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['b-svc', 'd-db'], ['b-svc', 'e-pay']],
    )
    expect(JSON.stringify(runDay(sc, design))).toBe(JSON.stringify(runDay(sc, design)))
  })
})

// --------------------------------------------------------------------------------------- kill

test.describe('kill: one instance dies and comes back after 120 s', () => {
  const flows = [read('f', [['11:00', 100]])]
  const kill = event({ id: 'k', at: '11:10', kind: 'kill', target: 'service', for_s: 120 })
  const sc = scenario({ window: ['11:00', '11:30'], flows, events: [kill] })
  const instances = (r: RunResult) => r.samples.map(s => s.parts['c-svc'].instances)

  test('behind a load balancer the dead instance\'s share fails for 10 s, then the balancer stops sending it requests', () => {
    const result = runDay(sc, behindBalancer({ instances: 2 }))
    closeTo(sampleAt(result, '11:10').flows.f.fail_share, 0.5, 0.01)
    each(failShares(result, 'f', '11:00', 600), v => expect(v).toBe(0))
    each(span(result, '11:10', 130).slice(1).map(s => s.flows.f.fail_share), v => expect(v).toBe(0))
    expect(result.totals.f.failed).toBe(500)
    // The instance is out for 120 s, and the one that is left carries all of it.
    each(span(result, '11:10', 120).map(s => s.parts['c-svc'].instances), v => expect(v).toBe(1))
    expect(sampleAt(result, '11:10', 120).parts['c-svc'].instances).toBe(2)
    expect(sampleAt(result, '11:09', 50).parts['c-svc'].instances).toBe(2)
    closeTo(sampleAt(result, '11:10', 60).parts['c-svc'].util, 100 / 250, 0.01)
    expect(Math.min(...instances(result))).toBe(1)
  })

  test('a balancer further up the way counts too: behind a rate limiter, or a cache, the dead instance is dropped after 10 s', () => {
    const behindLimiter = graph(
      [
        ['a-users', 'users'], ['b-lb', 'load_balancer'], ['b2-rl', 'rate_limiter'], ['c-svc', 'service'],
        ['d-db', 'database'],
      ],
      [['a-users', 'b-lb'], ['b-lb', 'b2-rl'], ['b2-rl', 'c-svc'], ['c-svc', 'd-db']],
    )
    const limited = runDay(sc, behindLimiter)
    closeTo(sampleAt(limited, '11:10').flows.f.fail_share, 0.5, 0.01)
    each(span(limited, '11:10', 130).slice(1).map(s => s.flows.f.fail_share), v => expect(v).toBe(0))
    expect(limited.totals.f.failed).toBe(500)
    expect(sampleAt(limited, '11:10', 60).parts['c-svc'].instances).toBe(1)

    // Half the reads are answered by the cache, so half of the half that fail do not reach the service.
    const cacheScenario = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 100]], { hit_by_gb: [[2, 0.5]] })],
      events: [kill],
    })
    const behindCache = graph(
      [['a-users', 'users'], ['b-lb', 'load_balancer'], ['b2-cache', 'cache'], ['c-svc', 'service'], ['d-db', 'database']],
      [['a-users', 'b-lb'], ['b-lb', 'b2-cache'], ['b2-cache', 'c-svc'], ['c-svc', 'd-db']],
    )
    const cached = runDay(cacheScenario, behindCache)
    closeTo(sampleAt(cached, '11:10').flows.f.fail_share, 0.25, 0.01)
    each(span(cached, '11:10', 130).slice(1).map(s => s.flows.f.fail_share), v => expect(v).toBe(0))
    expect(cached.totals.f.failed).toBe(250)
    // Without the balancer above it, the same design keeps failing for all 120 s.
    const direct = graph(
      [['a-users', 'users'], ['b2-cache', 'cache'], ['c-svc', 'service'], ['d-db', 'database']],
      [['a-users', 'b2-cache'], ['b2-cache', 'c-svc'], ['c-svc', 'd-db']],
    )
    each(failShares(runDay(cacheScenario, direct), 'f', '11:10', 120), v => closeTo(v, 0.25, 0.01))
  })

  test('a service between the balancer and the part breaks the chain: its dead instance is not dropped, and keeps failing for the whole 120 s', () => {
    // 'c-orders' sorts before 'd-api', so the tie in traffic is the kill's to take.
    const behindService = graph(
      [
        ['a-users', 'users'], ['b-lb', 'load_balancer'], ['d-api', 'service', { instances: 4 }],
        ['c-orders', 'service', { instances: 2 }], ['e-db', 'database'],
      ],
      [['a-users', 'b-lb'], ['b-lb', 'd-api'], ['d-api', 'c-orders'], ['c-orders', 'e-db']],
    )
    const result = runDay(sc, behindService)
    expect(sampleAt(result, '11:10', 30).parts['c-orders'].instances).toBe(1)
    expect(sampleAt(result, '11:10', 30).parts['d-api'].instances).toBe(4)
    each(failShares(result, 'f', '11:10', 120), v => closeTo(v, 0.5, 0.01))
    each(failShares(result, 'f', '11:12', 1200), v => expect(v).toBe(0))
    expect(result.totals.f.failed).toBe(6000)
  })

  test('called directly, about half the requests fail for the whole 120 s', () => {
    const result = runDay(sc, plain({ instances: 2 }))
    each(failShares(result, 'f', '11:10', 120), v => closeTo(v, 0.5, 0.01))
    each(failShares(result, 'f', '11:12', 1200), v => expect(v).toBe(0))
    expect(result.totals.f.failed).toBe(6000)
    // Behind nothing, the answer to a dead instance is the user's own retry.
    const retrying = runDay({ ...sc, users: { timeout_ms: 5000, retries: 2, retry_after_ms: 1000 } }, plain({ instances: 2 }))
    each(failShares(retrying, 'f', '11:10', 120), v => closeTo(v, 0.125, 0.002))
  })

  test('a part with a single instance is down until it is back', () => {
    const result = runDay(sc, plain({ instances: 1 }))
    each(failShares(result, 'f', '11:10', 120), v => expect(v).toBe(1))
    each(failShares(result, 'f', '11:12', 600), v => expect(v).toBe(0))
    expect(sampleAt(result, '11:11').parts['b-svc'].instances).toBe(0)
  })
})

// ----------------------------------------------------------------------------------- db_down

test.describe('db_down: the database is unavailable; replicas keep serving reads', () => {
  const flows = [read('r', [['11:00', 100]]), write('w', [['11:00', 50]])]
  const down = event({ id: 'db', at: '11:10', kind: 'db_down', for_s: 240 })
  const sc = scenario({ window: ['11:00', '11:40'], flows, events: [down] })
  const withReplica = (standby: boolean): DesignGraph => graph(
    [['a-users', 'users'], ['b-svc', 'service', { instances: 4 }], ['c-db', 'database', { standby }], ['d-rep', 'replica']],
    [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-rep']],
  )

  test('without a standby writes fail for the whole event, and reads from the replicas never fail', () => {
    const result = runDay(sc, withReplica(false))
    each(failShares(result, 'w', '11:10', 240), v => expect(v).toBe(1))
    each(failShares(result, 'w', '11:14', 1500), v => expect(v).toBe(0))
    each(failShares(result, 'w', '11:00', 600), v => expect(v).toBe(0))
    each(result.samples.map(s => s.flows.r.fail_share), v => expect(v).toBe(0))
    expect(result.totals.w.failed).toBe(50 * 240)
    expect(result.totals.r.failed).toBe(0)
    const mid = sampleAt(result, '11:10', 60)
    expect(mid.parts['d-rep'].util).toBeGreaterThan(0.04)
    expect(mid.parts['c-db'].instances).toBe(0)
    expect(sampleAt(result, '11:15').parts['c-db'].instances).toBe(1)
  })

  test('with a standby the primary fails over after 30 s', () => {
    const result = runDay(sc, withReplica(true))
    each(failShares(result, 'w', '11:10', 30), v => expect(v).toBe(1))
    expect(sampleAt(result, '11:10', 30).flows.w.fail_share).toBe(0)
    each(span(result, '11:10', 240).slice(3).map(s => s.flows.w.fail_share), v => expect(v).toBe(0))
    expect(result.totals.w.failed).toBe(50 * 30)
  })

  test('reads that go to the database itself fail while it is down', () => {
    const result = runDay(sc, plain({ instances: 4 }))
    each(failShares(result, 'r', '11:10', 240), v => expect(v).toBe(1))
    each(failShares(result, 'r', '11:14', 600), v => expect(v).toBe(0))
  })

  test('a durable queue in front of the database keeps every write, and the workers deliver them once it is back', () => {
    const flow = write('w', [['11:00', 40]], { must_store: true })
    const result = runDay(scenario({ window: ['11:00', '11:40'], flows: [flow], events: [down] }), queued())
    expect(result.totals.w.lost).toBe(0)
    expect(result.totals.w.failed).toBe(0)
    const backlog = sampleAt(result, '11:14').parts['c-q'].backlog
    expect(backlog).toBeGreaterThan(40 * 240 * 0.9)
    expect(backlog).toBeLessThan(40 * 240 + 500)
    expect(sampleAt(result, '11:10', 60).parts['e-db'].util).toBe(0)
    // Back up: the workers' retries get through, and the backlog goes down to nothing.
    expect(sampleAt(result, '11:15').parts['e-db'].util).toBeGreaterThan(0.1)
    expect(sampleAt(result, '11:30').parts['c-q'].backlog).toBeLessThan(5)
  })
})

// -------------------------------------------------------------------- queue_down and lost writes

test.describe('queues: what is lost and what is only turned away', () => {
  const flow = write('w', [['11:00', 160]], { must_store: true })
  const down = event({ id: 'q', at: '11:10', kind: 'queue_down', for_s: 120 })
  const sc = scenario({ window: ['11:00', '11:20'], flows: [flow], events: [down] })

  test('a queue that is not durable loses its backlog when it goes down; writes that arrive meanwhile are rejected', () => {
    const result = runDay(sc, queued({ durable: false }))
    // 60 a second more arrive than the two workers take, for ten minutes.
    expect(result.totals.w.lost).toBeGreaterThan(34000)
    expect(result.totals.w.lost).toBeLessThan(38000)
    expect(sampleAt(result, '11:10', 130).parts['c-q'].backlog).toBeLessThan(2000)
    expect(result.totals.w.failed).toBe(160 * 120)
    expect(result.totals.w.rejected).toBe(160 * 120)
    each(failShares(result, 'w', '11:10', 120), v => expect(v).toBe(1))
  })

  test('a durable queue keeps its backlog through the same event, and loses nothing', () => {
    const result = runDay(sc, queued({ durable: true }))
    expect(result.totals.w.lost).toBe(0)
    expect(result.totals.w.failed).toBe(160 * 120)
    // While it is down nothing is taken in and nothing is drained.
    const before = sampleAt(result, '11:09', 50).parts['c-q'].backlog
    const after = sampleAt(result, '11:10', 120).parts['c-q'].backlog
    closeTo(after, before, 1500)
    expect(after).toBeGreaterThan(30000)
  })

  test('a kill takes a queue as an outage does: a queue that is not durable loses its backlog, a durable one keeps it', () => {
    const kill = event({ id: 'q', at: '11:10', kind: 'kill', target: 'queue', for_s: 120 })
    const killed = scenario({ window: ['11:00', '11:20'], flows: [flow], events: [kill] })
    const lossy = runDay(killed, queued({ durable: false }))
    expect(lossy.totals.w.lost).toBeGreaterThan(34000)
    expect(lossy.totals.w.lost).toBeLessThan(38000)
    expect(sampleAt(lossy, '11:10', 130).parts['c-q'].backlog).toBeLessThan(2000)
    // What arrives while it is dead is turned away, and was never acknowledged.
    expect(lossy.totals.w.failed).toBe(160 * 120)
    expect(lossy.totals.w.rejected).toBe(160 * 120)
    expect(sampleAt(lossy, '11:10', 60).parts['c-q'].instances).toBe(0)

    const kept = runDay(killed, queued({ durable: true }))
    expect(kept.totals.w.lost).toBe(0)
    expect(kept.totals.w.failed).toBe(160 * 120)
    // Nothing is taken in and, with the queue gone, the workers have nothing to pull from.
    const before = sampleAt(kept, '11:09', 50).parts['c-q'].backlog
    const after = sampleAt(kept, '11:10', 120).parts['c-q'].backlog
    closeTo(after, before, 1500)
    expect(after).toBeGreaterThan(30000)
  })

  test('a queue over its max backlog drops what arrives; the writes were acknowledged, so they are lost, not failed', () => {
    const over = scenario({ window: ['11:00', '11:10'], flows: [write('w', [['11:00', 200]], { must_store: true })] })
    for (const durable of [true, false]) {
      const result = runDay(over, queued({ durable, max_backlog: 1000 }))
      expect(result.totals.w.lost).toBeGreaterThan(55000)
      expect(result.totals.w.lost).toBeLessThan(62000)
      expect(result.totals.w.failed).toBe(0)
      expect(top(result, s => s.parts['c-q'].backlog)).toBeLessThanOrEqual(1100)
    }
  })
})

// ------------------------------------------------------------------------ timeouts and retries

test.describe('timeouts and retries', () => {
  test('users retry a saturated service, and what they send comes on top of the flow: a retry storm', () => {
    const sat = (retries: number) => runDay(
      scenario({
        window: ['11:00', '11:30'],
        users: { timeout_ms: 5000, retries, retry_after_ms: 1000 },
        flows: [read('f', [['11:00', 600]])],
      }),
      plain({ instances: 2 }),
    )
    const calm = sat(0)
    const storm = sat(2)
    closeTo(peak(calm, 'b-svc').util, 600 / 500, 0.01)
    expect(peak(storm, 'b-svc').util).toBeGreaterThan(1.5 * (600 / 500))
    closeTo(peak(storm, 'b-svc').util, 3 * 600 / 500, 0.05)
    // Both end up failing everyone: the backlog is longer than the users wait.
    expect(storm.samples[storm.samples.length - 1].flows.f.fail_share).toBeGreaterThan(0.99)
  })

  test('a service\'s retries multiply the load on the part it calls', () => {
    const run = (retries: number) => runDay(
      scenario({
        window: ['11:00', '11:10'],
        outside: [brook(1500)],
        flows: [write('w', [['11:00', 20]])],
      }),
      payDirect({ retries, timeout_ms: 1000 }),
    )
    closeTo(peak(run(0), 'c-pay').util, 20 / 400, 0.002)
    closeTo(peak(run(2), 'c-pay').util, 3 * 20 / 400, 0.004)
    // Every attempt took longer than the timeout, so every request failed, and the users were told so.
    expect(run(2).totals.w.failed).toBe(20 * 600)
  })

  test('a call that timed out leaves its work queued at the callee, which still does it', () => {
    // 20 requests a second of 120 units each is more than a database takes; the service gives up after 0.5 s.
    const sc = scenario({
      window: ['11:00', '11:30'],
      flows: [read('f', [['11:00', 20]], { work: { database: 120 } })],
    })
    const result = runDay(sc, plain({ instances: 2, timeout_ms: 500 }))
    expect(sampleAt(result, '11:20').flows.f.fail_share).toBe(1)
    closeTo(peak(result, 'c-db').util, (20 * 120) / 2000, 0.01)
    // It does 2,000 / 120 = 16.7 of the 20 requests a second, and the other 3.3 pile up for 20 minutes.
    const piled = sampleAt(result, '11:20').parts['c-db'].backlog
    expect(piled).toBeGreaterThan(0.95 * (20 - 2000 / 120) * 1200)
    expect(piled).toBeLessThan(1.05 * (20 - 2000 / 120) * 1200)
  })

  test('a timeout caps how long a call holds a thread: the service gives up after a second instead of five', () => {
    const run = (timeout_ms: number) => runDay(
      scenario({ window: ['11:00', '11:20'], outside: [brook(5000)], flows: [write('w', [['11:00', 100]])] }),
      payDirect({ instances: 2, timeout_ms }),
    )
    // Held 1.015 s a request, two instances take 126 a second; held 5.015 s, they take 25.
    closeTo(peak(run(1000), 'b-svc').util, 100 / (2 * 64 / 1.015), 0.05)
    closeTo(peak(run(30000), 'b-svc').util, 100 / (2 * 64 / 5.015), 0.3)
    // The call fails either way, but only one of them leaves the service able to answer the rest.
    expect(sampleAt(run(1000), '11:10').flows.w.fail_share).toBe(1)
  })

  test('a service waits out its back-offs holding its thread: 200 ms, then 400 ms', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      outside: [brook()],
      flows: [write('w', [['11:00', 300]])],
      events: [event({ id: 'o', at: '11:00', kind: 'outside_down', outside: 'brook', for_s: 1800 })],
    })
    // Three attempts that fail at once, with 0.2 s and 0.4 s between them: held 0.015 + 0.6 s.
    closeTo(peak(runDay(sc, payDirect({ instances: 2, retries: 2 })), 'b-svc').util, 300 / (2 * 64 / 0.615), 0.06)
    // With no retries nothing is waited out and the instances are not the limit.
    closeTo(peak(runDay(sc, payDirect({ instances: 2, retries: 0 })), 'b-svc').util, 300 / 500, 0.01)
  })

  test('a service\'s in-flight limit binds when what it calls is slow, and not when it is quick', () => {
    const run = (latency: number) => runDay(
      scenario({ window: ['11:00', '11:30'], outside: [brook(latency)], flows: [write('w', [['11:00', 200]])] }),
      payDirect({ instances: 2 }),
    )
    // 2 instances x 64 in flight, each held for 1.016 s: 126 a second, against 200 asked for.
    closeTo(peak(run(1000), 'b-svc').util, 200 / (2 * 64 / 1.016), 0.04)
    expect(sampleAt(run(1000), '11:20').parts['b-svc'].backlog).toBeGreaterThan(0)
    // A quick outside service leaves the catalogue's 250 a second an instance.
    closeTo(peak(run(100), 'b-svc').util, 200 / 500, 0.01)
  })
})

// --------------------------------------------------------------------------------- duplicates

test.describe('duplicate effects of a flow that must happen once', () => {
  const money = (over = {}) => write('pay', [['11:00', 10]], { effect: 'money', must_store: true, ...over })

  test('a retry of a call that timed out but was done is a duplicate; dedupe on a part before the effect stops it', () => {
    const run = (knobs: object, flow = money()) => runDay(
      scenario({ window: ['11:00', '11:10'], outside: [brook(1500)], flows: [flow] }),
      payDirect(knobs),
    )
    const retried = run({ retries: 2, timeout_ms: 1000 })
    expect(retried.totals.pay.duplicates).toBeGreaterThan(0)
    // Two retries, each of them a second effect: twice as many as the requests.
    closeTo(retried.totals.pay.duplicates / retried.totals.pay.requests, 2, 0.1)
    expect(run({ retries: 2, timeout_ms: 1000, dedupe: true }).totals.pay.duplicates).toBe(0)
    // Without retries nothing is sent twice, and a flow whose effect may happen twice has none to count.
    expect(run({ retries: 0, timeout_ms: 1000 }).totals.pay.duplicates).toBe(0)
    expect(run({ retries: 2, timeout_ms: 1000 }, write('pay', [['11:00', 10]])).totals.pay.duplicates).toBe(0)
  })

  test('requests that arrive twice by themselves are duplicates too, 4% of them at repeat_share 0.04', () => {
    const flow = write('pay', [['11:00', 100]], { effect: 'money', must_store: true, repeat_share: 0.04 })
    const run = (knobs: object) => runDay(scenario({ window: ['11:00', '11:30'], flows: [flow] }), plain(knobs))
    const result = run({ instances: 2 })
    const share = result.totals.pay.duplicates / result.totals.pay.requests
    expect(share).toBeGreaterThan(0.035)
    expect(share).toBeLessThan(0.045)
    expect(run({ instances: 2, dedupe: true }).totals.pay.duplicates).toBe(0)
    // The repeats are load as well.
    closeTo(peak(result, 'b-svc').util, (100 * 1.04) / 500, 0.005)
  })
})

// ------------------------------------------------------------------------------------ shedding

test.describe('shed load when busy', () => {
  const sc = (flow = read('f', [['11:00', 600]])) => scenario({ window: ['11:00', '11:30'], flows: [flow] })
  const service = (shed: boolean) => plain({ instances: 2, shed })

  test('turns away at once what would wait more than half a second, instead of letting it time out', () => {
    const off = runDay(sc(), service(false))
    const on = runDay(sc(), service(true))
    const requests = on.totals.f.requests
    // Off: the queue outgrows the users' patience and nearly everything times out.
    expect(off.totals.f.failed / requests).toBeGreaterThan(0.95)
    expect(off.totals.f.rejected).toBe(0)
    // On: the 100 a second it cannot do (one in six) are refused fast, and nothing times out.
    expect(on.totals.f.failed / requests).toBeGreaterThan(0.14)
    expect(on.totals.f.failed / requests).toBeLessThan(0.18)
    expect(on.totals.f.rejected / on.totals.f.failed).toBeGreaterThan(0.99)
    expect(on.totals.f.failed).toBeLessThan(off.totals.f.failed / 5)
    expect(top(on, s => s.flows.f.p99_ms)).toBeLessThan(3000)
    expect(top(off, s => s.flows.f.p99_ms)).toBeGreaterThan(10000)
    expect(top(on, s => s.parts['b-svc'].backlog)).toBeLessThan(0.55 * 500)
  })

  test('on a write that must be stored, what it refuses is rejected and never lost', () => {
    const result = runDay(sc(write('w', [['11:00', 700]], { must_store: true })), service(true))
    expect(result.totals.w.rejected).toBeGreaterThan(0)
    expect(result.totals.w.lost).toBe(0)
    expect(result.totals.w.failed).toBeGreaterThanOrEqual(result.totals.w.rejected)
  })
})

// -------------------------------------------------------------------------------- autoscaling

test.describe('autoscaling', () => {
  const ramp = [['11:00', 100], ['11:10', 1600], ['12:00', 1600], ['12:01', 100]] as [string, number][]
  const sc = scenario({ window: ['11:00', '13:00'], flows: [read('f', ramp)] })
  const scaled = plain({ instances: 2, autoscale_max: 6 }, { size: 'L' })
  const series = (r: RunResult) => r.samples.map(s => ({ t: s.t, n: s.parts['b-svc'].instances, util: s.parts['b-svc'].util }))

  test('adds one instance at a time, ready 90 s after the last minute averaged above 70%, up to its limit', () => {
    const result = runDay(sc, scaled)
    const points = series(result)
    expect(points[0].n).toBe(2)
    expect(Math.max(...points.map(p => p.n))).toBe(6)
    const ups: number[] = []
    points.forEach((p, i) => {
      if (i === 0) return
      expect(Math.abs(p.n - points[i - 1].n)).toBeLessThanOrEqual(1)
      if (p.n > points[i - 1].n) ups.push(p.t)
    })
    expect(ups.length).toBe(4)
    // The load is (100 + 2.5 t) a second, so a service of two is at 70% at 100 s and the last
    // minute averages above it from 130 s: the decision is made then and the instance is ready 90
    // s later, at 220 s. A scaler that waited no minute would be ready at 100 + 90 = 190 s, and one
    // that waited longer would be later; sample times are 10 s apart.
    expect(ups[0] - toSeconds('11:00')).toBeGreaterThanOrEqual(220 - 15)
    expect(ups[0] - toSeconds('11:00')).toBeLessThanOrEqual(220 + 15)
    // Every instance after the first has the minute to fill again (the average is of the part as it
    // now is) and then 90 s: 150 s apart, and not 90.
    for (let i = 1; i < ups.length; i += 1) {
      expect(ups[i] - ups[i - 1]).toBeGreaterThanOrEqual(150 - 10)
      expect(ups[i] - ups[i - 1]).toBeLessThanOrEqual(150 + 10)
    }
  })

  test('removes one after ten minutes below 30%, one at a time, back to the instances it was set to', () => {
    const result = runDay(sc, scaled)
    const points = series(result)
    const downs: number[] = []
    points.forEach((p, i) => {
      if (i > 0 && p.n < points[i - 1].n) downs.push(p.t)
    })
    expect(downs.length).toBe(4)
    // The load is down to 100 a second at 12:01; the minute's average is under 30% some 20 s later,
    // and ten minutes after that the first instance goes: 600 s to 720 s from 12:01, not before.
    expect(downs[0] - toSeconds('12:01')).toBeGreaterThanOrEqual(600)
    expect(downs[0] - toSeconds('12:01')).toBeLessThanOrEqual(720)
    // Then one every ten minutes, no sooner and no later.
    for (let i = 1; i < downs.length; i += 1) {
      expect(downs[i] - downs[i - 1]).toBeGreaterThanOrEqual(590)
      expect(downs[i] - downs[i - 1]).toBeLessThanOrEqual(610)
    }
    expect(points[points.length - 1].n).toBe(2)
    for (const p of points) expect(p.n).toBeGreaterThanOrEqual(2)
  })

  test('costs the average number of instances, not the largest and not the first', () => {
    const result = runDay(sc, scaled)
    const average = series(result).reduce((sum, p) => sum + p.n, 0) / result.samples.length
    expect(average).toBeGreaterThan(2.5)
    expect(average).toBeLessThan(5.5)
    closeTo(result.cost_inr, 2500 * average + 24000, 0.01 * result.cost_inr)
    const fixed = (n: number) => runDay(sc, plain({ instances: n }, { size: 'L' })).cost_inr
    expect(result.cost_inr).toBeGreaterThan(fixed(2))
    expect(result.cost_inr).toBeLessThan(fixed(6))
  })

  test('a part with autoscale off stays as it was set, however busy', () => {
    const result = runDay(sc, plain({ instances: 2 }, { size: 'L' }))
    each(series(result).map(p => p.n), v => expect(v).toBe(2))
  })

  test('workers scale too', () => {
    const design = queued({}, { instances: 1, autoscale_max: 4 })
    const result = runDay(
      scenario({ window: ['11:00', '11:30'], flows: [write('w', [['11:00', 150]])] }),
      design,
    )
    const counts = result.samples.map(s => s.parts['d-w'].instances)
    expect(counts[0]).toBe(1)
    expect(Math.max(...counts)).toBe(4)
  })
})

// ------------------------------------------------------------------------------ replica lag

test.describe('replica lag and stale reads', () => {
  const withReplica = (): DesignGraph => graph(
    [['a-users', 'users'], ['b-svc', 'service', { instances: 4 }], ['c-db', 'database'], ['d-rep', 'replica']],
    [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-rep']],
  )
  const flows = (fresh: number, writes: number) => [
    read('r', [['11:00', 100]], { fresh_within_s: fresh }),
    write('w', [['11:00', writes]]),
  ]

  test('when the database is 90% busy with writes, a replica lags past a one-second window and its reads are stale', () => {
    const result = runDay(scenario({ window: ['11:00', '11:20'], flows: flows(1, 540) }), withReplica())
    closeTo(peak(result, 'c-db').util, 0.9, 0.01)
    expect(result.totals.r.stale).toBeGreaterThan(0)
    expect(sampleAt(result, '11:10').flows.r.stale_share).toBeGreaterThan(0.99)
    expect(result.totals.r.stale).toBeLessThanOrEqual(result.totals.r.requests)
  })

  test('retries ask a replica again, but no more reads are stale than were asked for', () => {
    // The replica takes 0.2 s, the service waits 0.1 s and tries three times: three times the reads reach it.
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 8, timeout_ms: 100, retries: 2 }], ['c-db', 'database'],
        ['d-rep', 'replica'],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['b-svc', 'd-rep']],
    )
    const result = runDay(
      scenario({
        window: ['11:00', '11:20'],
        flows: flows(1, 540),
        events: [event({ id: 's', at: '11:00', kind: 'slow', target: 'replica', factor: 50, for_s: 1200 })],
      }),
      design,
    )
    closeTo(peak(result, 'd-rep').util, (3 * 100) / 2000, 0.01)
    expect(result.totals.r.stale).toBeGreaterThan(0.99 * result.totals.r.requests)
    expect(result.totals.r.stale).toBeLessThanOrEqual(result.totals.r.requests)
    for (const s of result.samples) expect(s.flows.r.stale_share).toBeLessThanOrEqual(1)
  })

  test('a wider window, or a quiet database, or no replica at all, leaves nothing stale', () => {
    const lag = (fresh: number, writes: number) => runDay(
      scenario({ window: ['11:00', '11:20'], flows: flows(fresh, writes) }), withReplica(),
    )
    expect(lag(30, 540).totals.r.stale).toBe(0)
    expect(lag(1, 100).totals.r.stale).toBe(0)
    const direct = runDay(scenario({ window: ['11:00', '11:20'], flows: flows(1, 540) }), plain({ instances: 4 }))
    expect(direct.totals.r.stale).toBe(0)
    expect(top(direct, s => s.flows.r.stale_share)).toBe(0)
  })
})

// ----------------------------------------------------------------------------------- cache_flush

test.describe('cache_flush', () => {
  const flow = read('f', [['11:00', 1000]], { hit_by_gb: [[4, 0.85]] })
  const design = graph(
    [['a-users', 'users'], ['b-svc', 'service', { instances: 8 }], ['c-cache', 'cache', { size_gb: 4 }], ['d-db', 'database']],
    [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['c-cache', 'd-db']],
  )
  const flush = event({ id: 'f', at: '11:10', kind: 'cache_flush', for_s: 60 })
  const dbUtil = (r: RunResult, plus: number) => sampleAt(r, '11:10', plus).parts['d-db'].util

  test('the database sees every read at once, and the load falls back in a line over the 300 s warm-up', () => {
    const result = runDay(scenario({ window: ['11:00', '11:30'], flows: [flow], events: [flush] }), design)
    closeTo(sampleAt(result, '11:09').parts['d-db'].util, 150 / 2000, 0.005)
    closeTo(dbUtil(result, 0), 1000 / 2000, 0.01)
    closeTo(dbUtil(result, 150), (1000 * (1 - 0.425)) / 2000, 0.01)
    closeTo(dbUtil(result, 300), 150 / 2000, 0.01)
    closeTo(dbUtil(result, 600), 150 / 2000, 0.005)
  })

  test('the scenario\'s own warm-up time is used', () => {
    const result = runDay(
      scenario({ window: ['11:00', '11:40'], flows: [flow], events: [flush], cache_warmup_s: 900 }), design,
    )
    closeTo(dbUtil(result, 0), 1000 / 2000, 0.01)
    closeTo(dbUtil(result, 450), (1000 * (1 - 0.425)) / 2000, 0.01)
    closeTo(dbUtil(result, 900), 150 / 2000, 0.01)
  })
})

// ----------------------------------------------------------------------------------- outside_down

test.describe('outside_down', () => {
  const down = event({ id: 'o', at: '11:10', kind: 'outside_down', outside: 'brook', for_s: 300 })

  test('calls to it fail for as long as it is down', () => {
    const result = runDay(
      scenario({ window: ['11:00', '11:30'], outside: [brook()], flows: [write('w', [['11:00', 20]])], events: [down] }),
      payDirect(),
    )
    each(failShares(result, 'w', '11:10', 300), v => expect(v).toBe(1))
    each(failShares(result, 'w', '11:15', 900), v => expect(v).toBe(0))
    each(failShares(result, 'w', '11:00', 600), v => expect(v).toBe(0))
    expect(result.totals.w.failed).toBe(20 * 300)
    expect(sampleAt(result, '11:12').parts['c-pay'].instances).toBe(0)
  })

  test('a worker with retries 3 keeps the jobs, and delivers the backlog once it is back', () => {
    const result = runDay(
      scenario({
        window: ['11:00', '11:45'],
        outside: [brook()],
        flows: [write('w', [['11:00', 20]], { must_store: true })],
        events: [down],
      }),
      payQueued({ retries: 3 }),
    )
    expect(result.totals.w.failed).toBe(0)
    expect(result.totals.w.lost).toBe(0)
    expect(sampleAt(result, '11:15').parts['c-q'].backlog).toBeGreaterThan(20 * 300 * 0.9)
    expect(sampleAt(result, '11:15', 30).parts['e-pay'].util).toBeGreaterThan(0.1)
    expect(sampleAt(result, '11:40').parts['c-q'].backlog).toBeLessThan(5)
  })
})

// ------------------------------------------------------------------------- slow, spike, abuse

test.describe('slow, spike and abuse', () => {
  test('slow x4 on the database makes its latency four times as long for the event, and only then', () => {
    const sc = scenario({
      window: ['11:00', '11:40'],
      flows: [read('f', [['11:00', 10]])],
      events: [event({ id: 's', at: '11:20', kind: 'slow', target: 'database', factor: 4, for_s: 600 })],
    })
    const result = runDay(sc, plain())
    const p99 = (clock: string, plus = 0) => sampleAt(result, clock, plus).flows.f.p99_ms
    closeTo(p99('11:10'), (15 + 4) * 2.5, 0.5)
    closeTo(p99('11:25'), (15 + 16) * 2.5, 0.8)
    closeTo(p99('11:30', 10), (15 + 4) * 2.5, 0.5)
  })

  test('spike x2 doubles a flow\'s arrivals for its length, and leaves the other flows alone', () => {
    const sc = scenario({
      window: ['11:00', '11:40'],
      flows: [read('a', [['11:00', 100]]), read('b', [['11:00', 50]])],
      events: [event({ id: 'x', at: '11:20', kind: 'spike', flow: 'a', factor: 2, for_s: 300 })],
    })
    const result = runDay(sc, plain())
    each(span(result, '11:20', 300).map(s => s.flows.a.rps), v => expect(v).toBe(200))
    each(span(result, '11:00', 1200).map(s => s.flows.a.rps), v => expect(v).toBe(100))
    each(span(result, '11:25', 600).map(s => s.flows.a.rps), v => expect(v).toBe(100))
    each(result.samples.map(s => s.flows.b.rps), v => expect(v).toBe(50))
    expect(result.totals.a.requests).toBe(100 * 2400 + 100 * 300)
  })

  test('a flow marked as abuse sends only while an abuse event names it, and all the time when none does', () => {
    const limited = graph(
      [['a-users', 'users'], ['b-rl', 'rate_limiter'], ['c-svc', 'service', { instances: 4 }], ['d-db', 'database']],
      [['a-users', 'b-rl'], ['b-rl', 'c-svc'], ['c-svc', 'd-db']],
    )
    const flows = [
      write('a-bot', [['11:00', 2000]], { callers: 20, abuse: true }),
      read('b-user', [['11:00', 100]]),
    ]
    const gated = runDay(
      scenario({ window: ['11:00', '11:40'], flows, events: [event({ id: 'ab', at: '11:20', kind: 'abuse', flow: 'a-bot', for_s: 300 })] }),
      limited,
    )
    each(span(gated, '11:00', 1200).map(s => s.flows['a-bot'].rps), v => expect(v).toBe(0))
    each(span(gated, '11:20', 300).map(s => s.flows['a-bot'].rps), v => expect(v).toBe(2000))
    each(span(gated, '11:25', 900).map(s => s.flows['a-bot'].rps), v => expect(v).toBe(0))
    // The limiter lets 20 callers x 20 a second through and drops the other 1,600 of every 2,000.
    expect(gated.totals['a-bot'].rejected).toBe(1600 * 300)
    expect(gated.totals['b-user'].failed).toBe(0)

    const always = runDay(scenario({ window: ['11:00', '11:40'], flows }), limited)
    each(always.samples.map(s => s.flows['a-bot'].rps), v => expect(v).toBe(2000))
    // An abuse event only starts a flow that is marked as abuse.
    const unmarked = [write('a-bot', [['11:00', 100]]), read('b-user', [['11:00', 100]])]
    const ignored = runDay(
      scenario({ window: ['11:00', '11:40'], flows: unmarked, events: [event({ id: 'ab', at: '11:20', kind: 'abuse', flow: 'a-bot', for_s: 300 })] }),
      limited,
    )
    each(ignored.samples.map(s => s.flows['a-bot'].rps), v => expect(v).toBe(100))
  })
})

// ----------------------------------------------------------------------------- routes, carried over

test.describe('routes: what Task 3 left for here', () => {
  function shares(step: RouteStep | null): [string, number][] {
    return step === null ? [] : step.calls[0].calls.map(c => [c.part, c.share])
  }

  test('a flow that no part takes is warned about by its name, and fails whole', () => {
    // A cache takes reads only, so a write has nowhere to go.
    const design = graph([['a-users', 'users'], ['b-cache', 'cache']], [['a-users', 'b-cache']])
    const sc = scenario({ window: ['11:00', '11:10'], flows: [read('r', [['11:00', 10]]), write('w', [['11:00', 10]])] })
    const out = routes(design, sc)
    expect(out.warnings).toEqual(['Flow w: no part takes it.'])
    const result = runDay(sc, design)
    expect(result.warnings).toContain('Flow w: no part takes it.')
    expect(result.samples[3].flows.w.fail_share).toBe(1)
    expect(result.totals.w.failed).toBe(10 * 600)
  })

  test('reads are split among read replicas by each part\'s count', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 4 }], ['c-db', 'database'], ['d-r1', 'replica', { count: 1 }],
        ['e-r3', 'replica', { count: 3 }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-db'], ['c-db', 'd-r1'], ['c-db', 'e-r3']],
    )
    const sc = scenario({ window: ['11:00', '11:10'], flows: [read('r', [['11:00', 400]])] })
    expect(shares(routes(design, sc).routes.r)).toEqual([['d-r1', 0.25], ['e-r3', 0.75]])
    const result = runDay(sc, design)
    // 100 and 300 a second, over one and three instances: every instance has the same load.
    closeTo(peak(result, 'd-r1').util, 100 / 2000, 1e-9)
    closeTo(peak(result, 'e-r3').util, 300 / 6000, 1e-9)
  })
})

// ------------------------------------------------------------------------------------ sanity

test.describe('a run with everything going wrong is still a run', () => {
  test('no number is not a number, whatever events hit whatever design', () => {
    const design = graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-lb', 'load_balancer'], ['d-svc', 'service', { instances: 2, autoscale_max: 5, retries: 3, shed: true }],
        ['e-cache', 'cache'], ['f-db', 'database', { standby: true }], ['g-rep', 'replica'], ['h-q', 'queue', { durable: false }],
        ['i-w', 'worker', { instances: 1, autoscale_max: 3 }], ['j-pay', 'outside', {}, { outside: 'brook' }],
      ],
      [
        ['a-users', 'b-cdn'], ['b-cdn', 'c-lb'], ['c-lb', 'd-svc'], ['d-svc', 'e-cache'], ['d-svc', 'f-db'], ['f-db', 'g-rep'],
        ['d-svc', 'h-q'], ['h-q', 'i-w'], ['i-w', 'j-pay'], ['d-svc', 'j-pay'],
      ],
    )
    const sc = scenario({
      window: ['11:00', '12:30'],
      outside: [brook()],
      users: { timeout_ms: 3000, retries: 3, retry_after_ms: 500 },
      cache_warmup_s: 120,
      flows: [
        read('a', [['11:00', 4000], ['11:45', 100]], { cacheable: true, noise: 0.3, hit_by_gb: [[2, 0.6]], fresh_within_s: 1 }),
        write('b', [['11:00', 700], ['11:30', 50]], { noise: 0.3, effect: 'money', repeat_share: 0.1, must_store: true }),
        write('c', [['11:00', 3000]], { abuse: true, callers: 5 }),
      ],
      events: [
        event({ id: 'e1', at: '11:05', kind: 'kill', target: 'service', for_s: 120 }),
        event({ id: 'e2', at: '11:10', kind: 'db_down', for_s: 240 }),
        event({ id: 'e3', at: '11:20', kind: 'cache_flush' }),
        event({ id: 'e4', at: '11:25', kind: 'queue_down', for_s: 300 }),
        event({ id: 'e5', at: '11:30', kind: 'outside_down', outside: 'brook', for_s: 600 }),
        event({ id: 'e6', at: '11:40', kind: 'slow', target: 'service', factor: 8, for_s: 600 }),
        event({ id: 'e7', at: '11:50', kind: 'spike', flow: 'a', factor: 5, for_s: 300 }),
        event({ id: 'e8', at: '11:55', kind: 'abuse', flow: 'c', for_s: 300 }),
      ],
    })
    const result = runDay(sc, design)
    expect(notFinite(result)).toEqual([])
    expect(result.samples.length).toBe(540)
    for (const flow of ['a', 'b', 'c']) {
      const totals = result.totals[flow]
      expect(totals.failed).toBeLessThanOrEqual(totals.requests + 1)
      expect(totals.rejected).toBeLessThanOrEqual(totals.failed + 1)
    }
  })
})
