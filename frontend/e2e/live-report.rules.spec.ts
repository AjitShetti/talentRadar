import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { LiveRun } from '../lib/api'
import { toSeconds } from '../lib/live/clock'
import { readDesign } from '../lib/live/design'
import { runDay } from '../lib/live/engine'
import {
  NO_USERS, axisTimes, beforeRun, buildCharts, designKey, niceScale, partRows, plannedOutage, settingsText, shownRun,
  shownStored, untestedLines, wayText,
} from '../lib/live/report'
import { validateScenario } from '../lib/live/scenario'
import type { DesignGraph, LiveScenario } from '../lib/live/types'
import { drawingOf, graph, liveEvent, plain, read, scenario, write } from './live-test-kit'

/**
 * What the Live day result says and draws (`lib/live/report.ts`, spec 10): the box before a run,
 * the words of a part's settings, the line about the part that gave way (and not wording an outage
 * the day plans as a failure), the lines no check proves, the table of parts and the charts. Pure,
 * with no `page`: each rule is checked on a run the engine made.
 */

const SHIPPED = join(__dirname, '..', '..', 'data', 'practice', 'system_design')

type Fixture = { reference: Pick<DesignGraph, 'parts' | 'calls'>; naive: Pick<DesignGraph, 'parts' | 'calls'> }

/** A shipped problem's scenario and its two proven designs. */
function lunch(): { scenario: LiveScenario; mustHandle: string[]; reference: DesignGraph; naive: DesignGraph } {
  const problem = JSON.parse(readFileSync(join(SHIPPED, '01-lunch-rush-order-status.json'), 'utf8')) as { must_handle: string[]; live: unknown }
  const checked = validateScenario(problem.live, problem.must_handle.length)
  if ('error' in checked) throw new Error(checked.error)
  const fixture = JSON.parse(readFileSync(join(__dirname, 'live-designs', 'lunch-rush-order-status.json'), 'utf8')) as Fixture
  const design = (of: Fixture['reference']): DesignGraph => ({ parts: of.parts, calls: of.calls, warnings: [] })
  return { scenario: checked.scenario, mustHandle: problem.must_handle, reference: design(fixture.reference), naive: design(fixture.naive) }
}

// ----------------------------------------------------------------------------- before it runs

test.describe('the box before a run', () => {
  test('a blank board says only to add the users, not every flow and part it then cannot place', () => {
    const sc = lunch().scenario
    const blank = readDesign([], sc)
    expect(blank.warnings).toContain(NO_USERS)
    expect(beforeRun(blank, sc)).toEqual([NO_USERS])
    // Parts without Users: the same one line.
    const some = readDesign(drawingOf(graph([['a', 'service'], ['b', 'database']], [['a', 'b']])), sc)
    expect(beforeRun(some, sc)).toEqual([NO_USERS])
  })

  test('with Users, it is what readDesign could not read and what the routing could not place, each once', () => {
    const { scenario: sc, reference } = lunch()
    expect(beforeRun(reference, sc)).toEqual([])
    const users = readDesign(drawingOf(graph([['a-users', 'users']], [])), sc)
    const lines = beforeRun(users, sc)
    expect(lines).toContain('Customers check where their lunch is: no part takes it.')
    expect(lines).toContain('Kitchens and riders tap a new status: nothing stores it.')
    expect(new Set(lines).size).toBe(lines.length)
    expect(lines).not.toContain(NO_USERS)
  })

  test('arrows that go round in a circle are named', () => {
    const sc = scenario({ flows: [read('f', [['11:00', 10]])] })
    const loop = readDesign(drawingOf(graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-svc', 'service']],
      [['a-users', 'b-svc'], ['b-svc', 'c-svc'], ['c-svc', 'b-svc']],
    )), sc)
    expect(beforeRun(loop, sc).some(line => line.startsWith('Arrows go round in a circle at '))).toBe(true)
  })
})

test('a drawing has one key whatever its names or the order of its elements, and a changed setting changes it', () => {
  const sc = scenario({ flows: [read('f', [['11:00', 10]])] })
  const design = plain()
  const key = designKey(readDesign(drawingOf(design), sc))
  const renamed = { ...design, parts: design.parts.map(part => ({ ...part, label: `${part.label} 2` })) }
  expect(designKey(readDesign(drawingOf(renamed), sc))).toBe(key)
  expect(designKey(readDesign(drawingOf(design).slice().reverse(), sc))).toBe(key)
  const bigger = plain({ instances: 3 })
  expect(designKey(readDesign(drawingOf(bigger), sc))).not.toBe(key)
  expect(designKey(readDesign(drawingOf({ ...design, calls: [] }), sc))).not.toBe(key)
})

// ------------------------------------------------------------------------------------ settings

test.describe('settings in words', () => {
  const part = (kind: Parameters<typeof graph>[0][number][1], knobs = {}) => graph([['p', kind, knobs]], []).parts[0]

  test('a service, with its switches named only when they are on', () => {
    expect(settingsText(part('service', { instances: 3, autoscale_max: 8, retries: 2, dedupe: true }))).toBe('×3, autoscale to 8, timeout 2000 ms, retries 2, dedupe on')
    expect(settingsText(part('service'))).toBe('×2, timeout 2000 ms, retries 0')
    expect(settingsText(part('service', { shed: true }))).toBe('×2, timeout 2000 ms, retries 0, shed on')
  })

  test('a database, a worker, a cache, a replica, a queue and a limiter', () => {
    expect(settingsText(part('database', { size: 'M', standby: true }))).toBe('size M, standby on')
    expect(settingsText(part('database', { size: 'L' }))).toBe('size L')
    expect(settingsText(part('worker', { autoscale_max: 6 }))).toBe('×2, autoscale to 6, retries 3')
    expect(settingsText(part('cache', { size_gb: 4 }))).toBe('4 GB')
    expect(settingsText(part('replica', { count: 3 }))).toBe('×3')
    expect(settingsText(part('queue'))).toBe('durable, max backlog 1,00,000')
    expect(settingsText(part('queue', { durable: false }))).toBe('not durable, max backlog 1,00,000')
    expect(settingsText(part('rate_limiter'))).toBe('20 per caller each second')
  })

  test('a part with no settings of its own says nothing', () => {
    for (const kind of ['users', 'load_balancer', 'cdn', 'outside'] as const) expect(settingsText(part(kind))).toBe('')
  })
})

// ----------------------------------------------------------------------------- the untested lines

test('the lines of the problem no check proves, without their closing full stop', () => {
  const sc = scenario({
    flows: [read('f', [['11:00', 10]])],
    checks: [
      { id: 'a', kind: 'errors', flow: 'f', max_share: 1, label: 'A', must_handle: 0 },
      { id: 'b', kind: 'errors', flow: 'f', max_share: 1, label: 'B', must_handle: 2 },
      { id: 'c', kind: 'errors', flow: 'f', max_share: 1, label: 'C' },
    ],
  })
  expect(untestedLines(sc, ['First.', 'Second.', 'Third.', 'Fourth!', 'Fifth']))
    .toEqual(['Second', 'Fourth!', 'Fifth'])
  expect(untestedLines(sc, ['One.', 'Two.', 'Three.'])).toEqual(['Two'])
  expect(untestedLines(sc, [])).toEqual([])
  const lunchRush = lunch()
  expect(untestedLines(lunchRush.scenario, lunchRush.mustHandle)).toEqual(['Support can see the full history of one order'])
})

// ------------------------------------------------------------------------- the first to give way

test.describe('the line about the part that gave way', () => {
  const db = plain({ instances: 4 }, { standby: false })
  const day = (events = [liveEvent({ id: 'out', at: '11:30', kind: 'db_down', for_s: 300 })], rate = 100) => scenario({
    window: ['11:00', '12:00'],
    flows: [read('f', [['11:00', rate]])],
    events,
  })

  test('a part down for an outage the day plans is said plainly, not as giving way', () => {
    const sc = day()
    const run = runDay(sc, db)
    expect(run.first_to_give_way).toMatchObject({ part: 'c-db', reason: 'down', at: toSeconds('11:30') })
    const named = { ...db, parts: db.parts.map(part => (part.id === 'c-db' ? { ...part, label: 'Orders DB' } : part)) }
    const text = wayText(shownRun(run, sc, named).way, sc, named)
    expect(text).toEqual({ lead: '', strong: 'Orders DB was down at 11:30', tail: '. The day plans that outage.', planned: true })
    expect(`${text.lead}${text.strong}${text.tail}`).not.toMatch(/give way|saturated|failed/)
  })

  test('an outside service that the day takes down, and a queue, are planned the same way', () => {
    const sc = scenario({
      window: ['11:00', '11:30'],
      outside: [{ id: 'brook', label: 'Brookpay', takes: ['writes'], capacity: 400, latency_ms: 100 }],
      flows: [write('w', [['11:00', 20]])],
      events: [liveEvent({ id: 'out', at: '11:10', kind: 'outside_down', outside: 'brook', for_s: 120 })],
    })
    const design = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-pay', 'outside', {}, { outside: 'brook', label: 'Brookpay' }]],
      [['a-users', 'b-svc'], ['b-svc', 'c-pay']],
    )
    const run = runDay(sc, design)
    expect(run.first_to_give_way).toMatchObject({ part: 'c-pay', reason: 'outside_down' })
    expect(wayText(shownRun(run, sc, design).way, sc, design)).toMatchObject({ planned: true, strong: 'Brookpay was down at 11:10' })
    // A queue the day takes down is planned too, and an outage of a kind that is not this part's is not.
    const qs = scenario({
      window: ['11:00', '11:30'],
      flows: [write('w', [['11:00', 20]])],
      events: [liveEvent({ id: 'qd', at: '11:10', kind: 'queue_down', for_s: 120 })],
    })
    const queued = graph(
      [['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', {}, { label: 'Updates' }], ['d-w', 'worker'], ['e-db', 'database']],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-db']],
    )
    const queueRun = runDay(qs, queued)
    expect(queueRun.first_to_give_way).toMatchObject({ part: 'c-q', reason: 'down' })
    expect(wayText(shownRun(queueRun, qs, queued).way, qs, queued)).toMatchObject({ planned: true, strong: 'Updates was down at 11:10' })
    expect(plannedOutage(qs, { kind: 'database' }, toSeconds('11:10'))).toBeNull()
    // The same outage on another outside service of this problem is not this one's.
    expect(plannedOutage(sc, { kind: 'outside', outside: 'other' }, toSeconds('11:10'))).toBeNull()
    expect(plannedOutage(sc, { kind: 'outside', outside: 'brook' }, toSeconds('11:09'))).toBeNull()
    expect(plannedOutage(sc, { kind: 'outside', outside: 'brook' }, toSeconds('11:10'))).not.toBeNull()
  })

  test('a part that saturates, or has no instance left after a kill, is given as giving way', () => {
    const overloaded = scenario({ window: ['11:00', '11:30'], flows: [read('f', [['11:00', 900]])] })
    const run = runDay(overloaded, plain({ instances: 1 }))
    const way = shownRun(run, overloaded, plain({ instances: 1 })).way
    expect(way).not.toBeNull()
    const text = wayText(way, overloaded, plain({ instances: 1 }))
    expect(text.planned).toBe(false)
    expect(text.lead).toBe('First to give way: ')
    expect(text.strong).toMatch(/^Service at 11:\d\d$/)
    expect(text.tail).toBe(', saturated. More arrived than it could take.')

    // A kill is not an outage the day takes a part down for: a service with one instance is down because of the design.
    const killed = scenario({ window: ['11:00', '11:30'], flows: [read('f', [['11:00', 10]])], events: [liveEvent({ id: 'k', at: '11:10', kind: 'kill', target: 'service' })] })
    const single = plain({ instances: 1 })
    const killRun = runDay(killed, single)
    expect(killRun.first_to_give_way).toMatchObject({ part: 'b-svc', reason: 'down' })
    expect(wayText(shownRun(killRun, killed, single).way, killed, single)).toMatchObject({ planned: false, lead: 'First to give way: ' })
  })

  test('nothing gave way, and a part the drawing no longer has is not called planned', () => {
    expect(wayText(null, scenario({ flows: [read('f', [['11:00', 1]])] }), plain())).toEqual({ lead: '', strong: '', tail: 'Nothing gave way.', planned: false })
    const sc = day()
    const way = { id: 'gone', label: 'Orders DB', reason: 'down' as const, at: toSeconds('11:30') }
    expect(wayText(way, sc, plain()).planned).toBe(false)
  })

  test('when every check held, the part that came closest is not said to have failed', () => {
    const sc = scenario({ flows: [read('f', [['11:00', 1]])] })
    const way = (reason: 'saturated' | 'down' | 'outside_down' | 'retry_storm') =>
      ({ id: 'b-svc', label: 'Status worker', reason, at: toSeconds('12:24') })
    const text = wayText(way('saturated'), sc, plain(), true)
    expect(text).toEqual({ lead: 'Closest to giving way: ', strong: 'Status worker at 12:24', tail: ', saturated.', planned: false })
    expect(`${text.lead}${text.strong}${text.tail}`).toBe('Closest to giving way: Status worker at 12:24, saturated.')
    for (const reason of ['saturated', 'down', 'outside_down', 'retry_storm'] as const) {
      const said = wayText(way(reason), sc, plain(), true)
      expect(said.lead).toBe('Closest to giving way: ')
      expect(said.tail).not.toMatch(/More arrived|Nothing was left|outside your design|Over half/)
    }
    // Any check that broke keeps the plain words, and the default is that something broke.
    expect(wayText(way('saturated'), sc, plain(), false).tail).toBe(', saturated. More arrived than it could take.')
    expect(wayText(way('saturated'), sc, plain()).lead).toBe('First to give way: ')
    // A part down for an outage the day plans is said as before.
    const outage = scenario({
      window: ['11:00', '12:00'],
      flows: [read('f', [['11:00', 100]])],
      events: [liveEvent({ id: 'out', at: '11:30', kind: 'db_down', for_s: 300 })],
    })
    const db = plain({ instances: 4 })
    const planned = wayText({ id: 'c-db', label: 'Orders DB', reason: 'down', at: toSeconds('11:30') }, outage, db, true)
    expect(planned).toMatchObject({ planned: true, strong: 'Orders DB was down at 11:30' })
    // Nothing gave way is the same either way.
    expect(wayText(null, sc, plain(), true).tail).toBe('Nothing gave way.')
  })

  test('each reason has its own sentence', () => {
    const sc = scenario({ flows: [read('f', [['11:00', 1]])] })
    const say = (reason: 'saturated' | 'down' | 'outside_down' | 'retry_storm') =>
      wayText({ id: 'b-svc', label: 'Service', reason, at: toSeconds('11:05') }, sc, plain()).tail
    expect(say('saturated')).toBe(', saturated. More arrived than it could take.')
    expect(say('down')).toBe(', down. Nothing was left to answer.')
    expect(say('outside_down')).toBe(', down. It is outside your design.')
    expect(say('retry_storm')).toBe(', saturated by retries. Over half of what it was asked was a retry.')
  })
})

// ---------------------------------------------------------------------------------- the results

test('a stored run gives the rows of this scenario only, and the label the server read from the drawing', () => {
  const { scenario: sc } = lunch()
  const stored: LiveRun = {
    at: '2026-11-01T11:12:00Z', runs: 2, held: 3, total: 5, cost_inr: 40000, budget_inr: 45000, current: true,
    checks: [
      { id: 'once', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: 10 },
      { id: 'cost', held: false, worst_at: null, worst_value: 46000, from: null, to: null, of: null },
      { id: 'not-in-this-scenario', held: true, worst_at: null, worst_value: 0, from: null, to: null, of: null },
    ],
    first_to_give_way: { element_id: 'p1', label: '', reason: 'saturated', at: 44640 },
  }
  const shown = shownStored(stored, sc)
  expect(shown.rows.map(row => row.check.id)).toEqual(['once', 'cost'])
  expect(shown.held).toBe(3)
  expect(shown.total).toBe(5)
  // A label the server could not read is the element's id, not nothing.
  expect(shown.way).toEqual({ id: 'p1', label: 'p1', reason: 'saturated', at: 44640 })
  expect(shownStored({ ...stored, first_to_give_way: null }, sc).way).toBeNull()
})

test('the parts table: no Users, the first to give way first, the rest by how busy they got', () => {
  const { scenario: sc, naive } = lunch()
  const run = runDay(sc, naive)
  const rows = partRows(run, naive, sc)
  expect(rows.map(row => row.id)).not.toContain('users')
  expect(rows).toHaveLength(naive.parts.length - 1)
  const way = run.first_to_give_way
  expect(way).not.toBeNull()
  expect(rows[0]).toMatchObject({ id: way?.part, first: true })
  expect(rows[0].note).toMatch(/^First to give way at \d\d:\d\d$/)
  expect(rows.filter(row => row.first)).toHaveLength(1)
  // Each carries what a read-only answer cannot show by selecting it.
  expect(rows.find(row => row.id === 'orders-api')?.settings).toBe(settingsText(naive.parts.find(part => part.id === 'orders-api')!))
  const utils = rows.slice(1).map(row => run.peaks.find(peak => peak.part === row.id)?.util ?? 0)
  expect([...utils].sort((a, b) => b - a)).toEqual(utils)
})

test('a part down for a planned outage is first in no table and red in none', () => {
  const sc = scenario({
    window: ['11:00', '12:00'],
    flows: [read('f', [['11:00', 100]])],
    events: [liveEvent({ id: 'out', at: '11:30', kind: 'db_down', for_s: 300 })],
  })
  const design = plain({ instances: 4 })
  const rows = partRows(runDay(sc, design), design, sc)
  const database = rows.find(row => row.id === 'c-db')!
  expect(database.first).toBe(false)
  expect(database.note).toBe('Down at 11:30, planned')
})

// ------------------------------------------------------------------------------------ the charts

test.describe('the charts', () => {
  const { scenario: sc, reference, naive } = lunch()

  test('the busiest flow first, then a chart for each measure the scenario checks, then each part that autoscaled', () => {
    const run = runDay(sc, reference)
    const charts = buildCharts(run, reference, sc)
    // `status` peaks at 1,100 a second; `tap` at 118.
    expect(charts[0]).toMatchObject({ id: 'load', title: 'Customers check where their lunch is' })
    expect(charts.map(chart => chart.id)).toEqual([
      'load', 'check-new-status', 'check-taps-fast', 'check-status-fast', 'count-orders-api', 'count-status-worker',
    ])
    // No chart for `duplicates` or `budget`: their row says it.
    expect(charts.map(chart => chart.id)).not.toContain('check-once')
    expect(charts.map(chart => chart.id)).not.toContain('check-cost')
  })

  test('every chart is on the time axis of the window and has the events of the day', () => {
    const charts = buildCharts(runDay(sc, reference), reference, sc)
    for (const chart of charts) {
      expect([chart.start, chart.end]).toEqual([toSeconds('11:00'), toSeconds('15:00')])
      expect(chart.events.map(event => event.label)).toEqual(['Pingly slows down', 'An API server dies'])
      expect(chart.times.length).toBe(chart.values.length)
      expect(chart.top).toBeGreaterThan(0)
      expect(chart.ticks[0]).toBe(0)
      expect(chart.ticks[chart.ticks.length - 1]).toBe(chart.top)
    }
  })

  test('the top chart holds what the part draining the flow can take, as a second line', () => {
    const run = runDay(sc, naive)
    const top = buildCharts(run, naive, sc)[0]
    // The naive design has two Orders API servers, 2 x 250 a second, and one of them is dead for two minutes of the day.
    expect(top.ref).not.toBeNull()
    expect(Math.max(...(top.ref ?? []))).toBe(500)
    expect(Math.min(...(top.ref ?? []))).toBe(250)
    expect((top.ref ?? []).every(value => value === 500 || value === 250)).toBe(true)
    expect(top.note).toContain('Dotted: what Orders API can take')
    expect(top.values.length).toBe(top.ref?.length)
  })

  test('the dotted line is what the engine said the part could do: the in-flight limit and the weight of a request are in it', () => {
    // Workers behind a 2-second outside service hold a job each for two seconds, so two of them take about
    // 8 a second, not the 2 x 50 the catalogue lists.
    const slow = graph(
      [
        ['a-users', 'users'], ['b-svc', 'service'], ['c-q', 'queue', { max_backlog: 10000000 }], ['d-w', 'worker'],
        ['e-pay', 'outside', {}, { outside: 'slowpay' }],
      ],
      [['a-users', 'b-svc'], ['b-svc', 'c-q'], ['c-q', 'd-w'], ['d-w', 'e-pay']],
    )
    const waiting = scenario({
      outside: [{ id: 'slowpay', label: 'Slowpay', takes: ['writes'], capacity: 400, latency_ms: 2000 }],
      flows: [write('w', [['11:00', 100]])],
    })
    const slowChart = buildCharts(runDay(waiting, slow), slow, waiting)[0]
    expect(slowChart.note).toContain('Dotted: what Worker can take')
    expect(slowChart.ref).not.toBeNull()
    expect(Math.max(...(slowChart.ref ?? []))).toBeLessThan(10)
    expect(Math.max(...(slowChart.ref ?? []))).toBeGreaterThan(6)

    // A request that costs two units of a service takes half of what the service could do of plain ones.
    const heavy = scenario({ flows: [read('f', [['11:00', 200]], { work: { service: 2 } })] })
    const two = plain({ instances: 2 })
    const heavyChart = buildCharts(runDay(heavy, two), two, heavy)[0]
    expect(heavyChart.note).toContain('Dotted: what Service can take')
    expect(Math.max(...(heavyChart.ref ?? []))).toBe(250)
    // Hovering says the same number.
    expect(heavyChart.hover(0)).toContain('can take 250')
  })

  test('a check chart has its limit, and the span of the event it is judged during', () => {
    const run = runDay(sc, reference)
    const charts = buildCharts(run, reference, sc)
    const fast = charts.find(chart => chart.id === 'check-status-fast')
    expect(fast?.limit).toMatchObject({ value: 500, label: 'limit 500 ms', span: null })
    const during = scenario({
      window: ['11:00', '12:00'],
      flows: [read('f', [['11:00', 100]])],
      events: [liveEvent({ id: 'out', at: '11:30', kind: 'db_down', for_s: 300 })],
      checks: [{ id: 'few', kind: 'errors', flow: 'f', max_share: 0.05, during: 'out', label: 'Few errors while down' }],
    })
    const design = plain({ instances: 4 })
    const chart = buildCharts(runDay(during, design), design, during).find(c => c.id === 'check-few')
    expect(chart?.limit).toMatchObject({ value: 0.05, span: [toSeconds('11:30'), toSeconds('11:35')] })
  })

  test('a design that falls over is drawn to six times the limit, not to the hours it reached', () => {
    const run = runDay(sc, naive)
    const charts = buildCharts(run, naive, sc)
    const fast = charts.find(chart => chart.id === 'check-status-fast')!
    expect(Math.max(...fast.values)).toBeGreaterThan(500 * 6)
    expect(fast.top).toBeLessThanOrEqual(500 * 6 * 1.5)
    // The line is held at the top of the chart, but the real number is what hovering says.
    expect(fast.hover(fast.values.indexOf(Math.max(...fast.values)))).toMatch(/h|min/)
    // A chart that broke names its worst moment.
    expect(fast.note).toMatch(/^over the limit \d\d:\d\d to \d\d:\d\d$/)
    expect(fast.worst).not.toBeNull()
  })

  test('a chart of a check that held says its worst, and has no worst dot', () => {
    const fast = buildCharts(runDay(sc, reference), reference, sc).find(chart => chart.id === 'check-status-fast')!
    expect(fast.note).toMatch(/^worst \d+ ms at \d\d:\d\d$/)
    expect(fast.worst).toBeNull()
  })

  test('a part that autoscales but never changes has no chart of its instances', () => {
    const calm = scenario({ window: ['11:00', '11:30'], flows: [read('f', [['11:00', 10]])] })
    const design = plain({ autoscale_max: 6 })
    expect(buildCharts(runDay(calm, design), design, calm).map(chart => chart.id)).toEqual(['load', 'check-watch'])
  })

  test('a long window is thinned, and keeps its highest points', () => {
    const wide = scenario({
      window: ['00:00', '23:59'],
      flows: [read('f', [['00:00', 50], ['12:00', 100]])],
    })
    const run = runDay(wide, plain())
    const chart = buildCharts(run, plain(), wide)[0]
    expect(run.samples.length).toBeGreaterThan(8000)
    expect(chart.times.length).toBeLessThanOrEqual(1500)
    expect(Math.max(...chart.values)).toBeCloseTo(Math.max(...run.samples.map(s => s.flows.f.rps)), 9)
  })

  test('a design with no Users has a run to draw and no chart that throws', () => {
    const none = graph([['b-svc', 'service']], [])
    const run = runDay(sc, none)
    expect(() => buildCharts(run, none, sc)).not.toThrow()
  })
})

// ---------------------------------------------------------------------------------------- scales

test('round gridlines: about three steps, the top at or over the largest value, in the units of the thing', () => {
  expect(niceScale(1210)).toEqual({ top: 1500, ticks: [0, 500, 1000, 1500] })
  expect(niceScale(130).ticks).toEqual([0, 50, 100, 150])
  // Nothing to draw, or something that is not a number, still gets a scale to stand on.
  expect(niceScale(0)).toEqual({ top: 1, ticks: [0, 0.5, 1] })
  expect(niceScale(Number.NaN).top).toBe(1)
  // Time is in steps a clock can say: 319 s reaches 6 min in steps of 2.
  expect(niceScale(319, [1, 2, 5, 10, 15, 30, 60, 120, 300, 600])).toEqual({ top: 360, ticks: [0, 120, 240, 360] })
  const share = niceScale(0.3, [0.001, 0.01, 0.05, 0.1, 0.2, 0.25, 0.5, 1])
  expect(share.top).toBeGreaterThanOrEqual(0.3)
  expect(share.ticks.length).toBeLessThanOrEqual(5)
  // Ticks carry no floating point dust.
  expect(niceScale(0.03, [0.01, 0.02, 0.05]).ticks).toEqual([0, 0.01, 0.02, 0.03])
})

test('the time axis is labelled at round times inside the window, at most six', () => {
  expect(axisTimes(toSeconds('11:00'), toSeconds('15:00'))).toEqual([39600, 43200, 46800, 50400, 54000])
  expect(axisTimes(toSeconds('11:00'), toSeconds('11:30')).length).toBeLessThanOrEqual(6)
  expect(axisTimes(toSeconds('00:00'), toSeconds('23:59')).length).toBeLessThanOrEqual(6)
  expect(axisTimes(toSeconds('11:10'), toSeconds('12:20'))).toEqual([toSeconds('11:15'), toSeconds('11:30'), toSeconds('11:45'), toSeconds('12:00'), toSeconds('12:15')])
})
