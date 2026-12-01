import type { DesignGraph, LiveScenario } from '../lib/live/types'
import { graph, heavyDesign, heavyScenario, liveEvent as event, plain, read, scenario, write } from './live-test-kit'

/**
 * The days `live-golden.rules.spec.ts` pins. Between them they use every kind of event, retries (a
 * service's, a worker's and the users'), dedupe, autoscaling of services and workers, replicas and
 * stale reads, queues that lose a backlog and queues that drop at their limit, shedding, a rate
 * limiter with abuse, a CDN and caches, an outside service, a design with warnings, and every kind
 * of check. Designs are the ones the other specs build through `live-test-kit.ts`, larger.
 */

export interface GoldenCase {
  name: string
  scenario: LiveScenario
  design: DesignGraph
}

const brook = (latency_ms = 180) => ({ id: 'brook', label: 'Brookpay', takes: ['writes' as const], capacity: 400, latency_ms })

/** Users -> load balancer -> service -> database. */
function behindBalancer(serviceKnobs = {}): DesignGraph {
  return graph(
    [['a-users', 'users'], ['b-lb', 'load_balancer'], ['c-svc', 'service', serviceKnobs], ['d-db', 'database']],
    [['a-users', 'b-lb'], ['b-lb', 'c-svc'], ['c-svc', 'd-db']],
  )
}

/** Users -> service -> queue -> worker -> outside service `brook`. */
function payQueued(queueKnobs = {}, workerKnobs = {}): DesignGraph {
  return graph(
    [
      ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', queueKnobs], ['d-w', 'worker', workerKnobs],
      ['e-pay', 'outside', {}, { outside: 'brook' }],
    ],
    [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-pay']],
  )
}

function everythingWrong(): GoldenCase {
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
  return {
    name: 'everything-wrong',
    design,
    scenario: scenario({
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
      checks: [
        { id: 'c1', kind: 'latency', flow: 'a', p99_ms: 800, label: 'Fast' },
        { id: 'c2', kind: 'errors', flow: 'a', max_share: 0.02, label: 'Few errors', during: 'e7' },
        { id: 'c3', kind: 'stored', flow: 'b', label: 'Kept' },
        { id: 'c4', kind: 'duplicates', flow: 'b', label: 'Once' },
        { id: 'c5', kind: 'fresh', flow: 'a', max_share: 0.1, label: 'Fresh' },
        { id: 'c6', kind: 'delay', flow: 'b', within_s: 60, label: 'Quick' },
        { id: 'c7', kind: 'budget', inr: 100000, label: 'Cheap' },
      ],
    }),
  }
}

export function goldenCases(): GoldenCase[] {
  const heavy: GoldenCase = { name: 'heavy-day', scenario: heavyScenario(), design: heavyDesign() }

  const heavyTrouble: GoldenCase = {
    name: 'heavy-trouble',
    design: heavyDesign(),
    scenario: scenario({
      seed: 99,
      window: ['06:00', '18:00'],
      outside: [brook(400)],
      users: { timeout_ms: 4000, retries: 2, retry_after_ms: 800 },
      cache_warmup_s: 600,
      flows: [
        read('page', [['06:00', 300], ['09:00', 3500], ['12:00', 6000], ['16:00', 900]], { cacheable: true, noise: 0.2, hit_by_gb: [[1, 0.4], [4, 0.8]], fresh_within_s: 5 }),
        read('feed', [['06:00', 150], ['12:00', 2500]], { noise: 0.15, callers: 400 }),
        write('order', [['06:00', 20], ['12:00', 380]], { noise: 0.15, effect: 'money', repeat_share: 0.04, must_store: true }),
        write('bot', [['06:00', 4000]], { abuse: true, callers: 8, noise: 0.1 }),
      ],
      events: [
        event({ id: 'slow', at: '07:30', kind: 'slow', target: 'service', factor: 4, for_s: 1200 }),
        event({ id: 'q', at: '09:15', kind: 'queue_down', for_s: 420 }),
        event({ id: 'pay', at: '10:40', kind: 'outside_down', outside: 'brook', for_s: 900 }),
        event({ id: 'abuse', at: '12:05', kind: 'abuse', flow: 'bot', for_s: 600 }),
        event({ id: 'wk', at: '13:00', kind: 'kill', target: 'worker' }),
        event({ id: 'db', at: '14:30', kind: 'db_down', for_s: 90 }),
        event({ id: 'rush', at: '15:00', kind: 'spike', flow: 'feed', factor: 3, for_s: 600 }),
      ],
      checks: [
        { id: 'fast', kind: 'latency', flow: 'page', p99_ms: 500, label: 'Fast', of_window: 0.9 },
        { id: 'during', kind: 'latency', flow: 'feed', p99_ms: 900, label: 'Fast in the rush', during: 'rush' },
        { id: 'few', kind: 'errors', flow: 'feed', max_share: 0.02, label: 'Few errors' },
        { id: 'fresh', kind: 'fresh', flow: 'page', max_share: 0.05, label: 'Fresh' },
        { id: 'late', kind: 'delay', flow: 'order', within_s: 120, label: 'Quick', during: 'pay' },
        { id: 'kept', kind: 'stored', flow: 'order', label: 'Kept' },
        { id: 'once', kind: 'duplicates', flow: 'order', label: 'Once', during: 'pay' },
        { id: 'cost', kind: 'budget', inr: 300000, label: 'Cheap' },
      ],
    }),
  }

  const allChecks: GoldenCase = {
    name: 'plain-all-checks',
    design: plain({ instances: 5 }, { size: 'L' }),
    scenario: scenario({
      window: ['11:00', '12:30'],
      flows: [
        read('r', [['11:00', 300], ['11:30', 900], ['12:00', 200]], { noise: 0.1, fresh_within_s: 2 }),
        write('w', [['11:00', 40], ['11:45', 160]], { noise: 0.1, effect: 'money', repeat_share: 0.03, must_store: true }),
      ],
      events: [event({ id: 'spike', at: '11:20', kind: 'spike', flow: 'r', factor: 2, for_s: 300 })],
      checks: [
        { id: 'a', kind: 'latency', flow: 'r', p99_ms: 400, label: 'Fast' },
        { id: 'b', kind: 'errors', flow: 'w', max_share: 0.01, label: 'Few errors' },
        { id: 'c', kind: 'fresh', flow: 'r', max_share: 0.01, label: 'Fresh' },
        { id: 'd', kind: 'stored', flow: 'w', label: 'Kept' },
        { id: 'e', kind: 'duplicates', flow: 'w', label: 'Once' },
        { id: 'f', kind: 'delay', flow: 'w', within_s: 30, label: 'Quick' },
        { id: 'g', kind: 'budget', inr: 50000, label: 'Cheap' },
        { id: 'h', kind: 'latency', flow: 'r', p99_ms: 300, label: 'Fast in the spike', during: 'spike' },
      ],
    }),
  }

  const storm: GoldenCase = {
    name: 'retry-storm',
    design: behindBalancer({ retries: 3, timeout_ms: 800, instances: 3 }),
    scenario: scenario({
      window: ['11:00', '12:00'],
      users: { timeout_ms: 2000, retries: 4, retry_after_ms: 400 },
      flows: [
        read('r', [['11:00', 300], ['11:15', 600], ['11:35', 300]], { noise: 0.2 }),
        write('w', [['11:00', 100]], { noise: 0.2 }),
      ],
      events: [
        event({ id: 'slow', at: '11:10', kind: 'slow', target: 'service', factor: 6, for_s: 600 }),
        event({ id: 'rush', at: '11:40', kind: 'spike', flow: 'w', factor: 6, for_s: 300 }),
      ],
      checks: [
        { id: 'a', kind: 'latency', flow: 'r', p99_ms: 800, label: 'Fast' },
        { id: 'b', kind: 'errors', flow: 'w', max_share: 0.05, label: 'Few errors' },
      ],
    }),
  }

  const shed: GoldenCase = {
    name: 'shed-and-abuse',
    design: graph(
      [['a-users', 'users'], ['b-rl', 'rate_limiter', { limit_per_caller: 10 }], ['c-svc', 'service', { instances: 3, shed: true, retries: 1 }], ['d-db', 'database']],
      [['a-users', 'b-rl'], ['b-rl', 'c-svc'], ['c-svc', 'd-db']],
    ),
    scenario: scenario({
      window: ['11:00', '11:40'],
      flows: [
        write('a-bot', [['11:00', 2000]], { callers: 20, abuse: true, must_store: true }),
        read('b-user', [['11:00', 400], ['11:20', 1200]], { noise: 0.1, callers: 5000 }),
      ],
      events: [event({ id: 'ab', at: '11:10', kind: 'abuse', flow: 'a-bot', for_s: 600 })],
      checks: [
        { id: 'a', kind: 'errors', flow: 'b-user', max_share: 0.02, label: 'Few errors' },
        { id: 'b', kind: 'stored', flow: 'a-bot', label: 'Kept' },
      ],
    }),
  }

  const queued: GoldenCase = {
    name: 'queue-dedupe',
    design: payQueued({ durable: false, max_backlog: 3000 }, { dedupe: true, retries: 3, instances: 2 }),
    scenario: scenario({
      window: ['11:00', '12:30'],
      outside: [brook(250)],
      flows: [
        write('pay', [['11:00', 60], ['11:30', 200], ['12:00', 60]], { effect: 'money', must_store: true, repeat_share: 0.05, noise: 0.15 }),
      ],
      events: [
        event({ id: 'q', at: '11:20', kind: 'queue_down', for_s: 300 }),
        event({ id: 'pay', at: '11:40', kind: 'outside_down', outside: 'brook', for_s: 600 }),
        event({ id: 'k', at: '12:05', kind: 'kill', target: 'queue' }),
      ],
      checks: [
        { id: 'a', kind: 'stored', flow: 'pay', label: 'Kept' },
        { id: 'b', kind: 'stored', flow: 'pay', label: 'Kept in the outage', during: 'pay' },
        { id: 'c', kind: 'duplicates', flow: 'pay', label: 'Once' },
        { id: 'd', kind: 'delay', flow: 'pay', within_s: 60, label: 'Quick' },
      ],
    }),
  }

  const queuedNoDedupe: GoldenCase = {
    name: 'queue-no-dedupe',
    design: payQueued({ max_backlog: 100000 }, { retries: 3, instances: 1 }),
    scenario: scenario({
      window: ['11:00', '12:00'],
      outside: [brook(900)],
      flows: [write('pay', [['11:00', 90]], { effect: 'money', must_store: true, repeat_share: 0.1 })],
      events: [event({ id: 'pay', at: '11:15', kind: 'outside_down', outside: 'brook', for_s: 900 })],
      checks: [
        { id: 'a', kind: 'duplicates', flow: 'pay', label: 'Once' },
        { id: 'b', kind: 'delay', flow: 'pay', within_s: 30, label: 'Quick' },
      ],
    }),
  }

  const autoscale: GoldenCase = {
    name: 'autoscale-ramp',
    design: graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 2, autoscale_max: 6 }], ['c-q', 'queue'],
        ['d-w', 'worker', { instances: 2, autoscale_max: 5 }], ['e-db', 'database', { size: 'L' }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db'], ['b-svc', 'e-db']],
    ),
    scenario: scenario({
      window: ['11:00', '14:00'],
      flows: [
        read('r', [['11:00', 100], ['11:10', 1000], ['12:00', 1000], ['12:01', 100]], { noise: 0.05 }),
        write('w', [['11:00', 20], ['11:30', 140], ['12:30', 20]], { noise: 0.05 }),
      ],
      events: [event({ id: 'k', at: '11:45', kind: 'kill', target: 'service' })],
      checks: [
        { id: 'a', kind: 'latency', flow: 'r', p99_ms: 600, label: 'Fast' },
        { id: 'b', kind: 'delay', flow: 'w', within_s: 20, label: 'Quick', during: 'k' },
        { id: 'c', kind: 'budget', inr: 80000, label: 'Cheap' },
      ],
    }),
  }

  const replicas: GoldenCase = {
    name: 'replica-stale-flush',
    design: graph(
      [
        ['a-users', 'users'], ['b-svc', 'service', { instances: 8 }], ['c-cache', 'cache', { size_gb: 2 }],
        ['d-db', 'database', { standby: true }], ['e-rep', 'replica', { count: 2 }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['c-cache', 'e-rep'], ['b-svc', 'd-db'], ['d-db', 'e-rep']],
    ),
    scenario: scenario({
      window: ['11:00', '12:30'],
      cache_warmup_s: 240,
      flows: [
        read('r', [['11:00', 700]], { cacheable: true, hit_by_gb: [[1, 0.3], [4, 0.9]], fresh_within_s: 1, noise: 0.1 }),
        write('w', [['11:00', 520]], { noise: 0.05 }),
      ],
      events: [
        event({ id: 'flush', at: '11:20', kind: 'cache_flush' }),
        event({ id: 'db', at: '11:50', kind: 'db_down', for_s: 120 }),
        event({ id: 'rush', at: '12:00', kind: 'spike', flow: 'r', factor: 2.5, for_s: 400 }),
      ],
      checks: [
        { id: 'a', kind: 'fresh', flow: 'r', max_share: 0.05, label: 'Fresh' },
        { id: 'b', kind: 'errors', flow: 'w', max_share: 0.01, label: 'Few errors', during: 'db' },
        { id: 'c', kind: 'latency', flow: 'r', p99_ms: 300, label: 'Fast after the flush', during: 'flush' },
      ],
    }),
  }

  const edge: GoldenCase = {
    name: 'cdn-limiter-callers',
    design: graph(
      [
        ['a-users', 'users'], ['b-cdn', 'cdn'], ['c-rl', 'rate_limiter', { limit_per_caller: 5 }], ['d-lb', 'load_balancer'],
        ['e-svc1', 'service', { instances: 3 }], ['e-svc2', 'service', { instances: 3, timeout_ms: 500, retries: 2 }], ['f-db', 'database'],
      ],
      [['a-users', 'b-cdn'], ['b-cdn', 'c-rl'], ['c-rl', 'd-lb'], ['d-lb', 'e-svc1'], ['d-lb', 'e-svc2'], ['e-svc1', 'f-db'], ['e-svc2', 'f-db']],
    ),
    scenario: scenario({
      window: ['11:00', '12:00'],
      flows: [
        read('page', [['11:00', 4000]], { cacheable: true, hit_by_gb: [[1, 0.8]], callers: 100, noise: 0.1, work: { service: 2 } }),
        write('post', [['11:00', 150]], { callers: 20, noise: 0.1, must_store: true }),
      ],
      events: [event({ id: 'k', at: '11:30', kind: 'kill', target: 'service' })],
      checks: [
        { id: 'a', kind: 'errors', flow: 'post', max_share: 0.5, label: 'Few errors' },
        { id: 'b', kind: 'stored', flow: 'post', label: 'Kept' },
      ],
    }),
  }

  const warned: GoldenCase = {
    name: 'warnings-and-no-route',
    design: graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-cache', 'cache'], ['d-q', 'queue']],
      [['a-users', 'b-svc'], ['b-svc', 'c-cache'], ['c-cache', 'b-svc']],
      ['Arrows go round in a circle at Service'],
    ),
    scenario: scenario({
      window: ['11:00', '11:30'],
      flows: [
        read('r', [['11:00', 50]], { cacheable: true, hit_by_gb: [[2, 0.5]] }),
        write('w', [['11:00', 10]]),
      ],
      checks: [
        { id: 'a', kind: 'errors', flow: 'r', max_share: 0.1, label: 'Few errors' },
        { id: 'b', kind: 'stored', flow: 'w', label: 'Kept' },
      ],
    }),
  }

  const usersOnly: GoldenCase = {
    name: 'users-only',
    design: graph([['a-users', 'users']], []),
    scenario: scenario({ window: ['11:00', '11:20'], flows: [read('r', [['11:00', 20]])] }),
  }

  return [heavy, heavyTrouble, allChecks, storm, shed, queued, queuedNoDedupe, autoscale, replicas, edge, everythingWrong(), warned, usersOnly]
}
