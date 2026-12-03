import { expect, test } from '@playwright/test'
import { readDesign } from '../lib/live/design'
import {
  CAPACITY,
  KNOBS,
  PART_KINDS_ON_BAR,
  PART_LABEL,
  clampKnobs,
  defaultKnobs,
  monthlyCost,
} from '../lib/live/parts'
import { PART_KINDS } from '../lib/live/types'
import type { DesignPart, LiveScenario, PartKind } from '../lib/live/types'

/**
 * Reading a drawing as a design (spec 8, 9.1) and the part catalogue (spec 6.1), run on
 * `lib/live/` itself. It imports the pure rules and uses no `page`. The warning texts are pinned on
 * purpose: they are what the box above Go live says. The knob ranges and the clamping rule are
 * pinned too, because `domain/practice_live.py` copies them.
 */

// ------------------------------------------------------------------------------------ builders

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
    {
      id: 'status', label: 'Check order status', op: 'read', cacheable: true,
      rate: [['11:00', 300], ['13:30', 600]],
    },
    {
      id: 'place', label: 'Place an order', op: 'write', must_store: true,
      rate: [['11:00', 20], ['13:30', 40]],
    },
  ],
  events: [],
  checks: [],
}

type El = Record<string, unknown>

interface PartOpts {
  label?: string
  knobs?: unknown
  outside?: string
  deleted?: boolean
  labelDeleted?: boolean
}

/** A part as the board draws it: a rectangle carrying `customData.tr`, plus its bound text. */
function part(id: string, kind: string, opts: PartOpts = {}): El[] {
  const rect: El = {
    id,
    type: 'rectangle',
    isDeleted: opts.deleted === true,
    boundElements: opts.label === undefined ? [] : [{ id: `${id}-text`, type: 'text' }],
    customData: {
      tr: {
        v: 1,
        kind,
        ...(opts.knobs === undefined ? {} : { knobs: opts.knobs }),
        ...(opts.outside === undefined ? {} : { outside: opts.outside }),
      },
    },
  }
  if (opts.label === undefined) return [rect]
  return [rect, text(`${id}-text`, opts.label, id, opts.labelDeleted === true)]
}

function text(id: string, value: string, containerId: string | null, deleted = false): El {
  return { id, type: 'text', text: value, originalText: value, containerId, isDeleted: deleted }
}

function arrow(id: string, from: unknown, to: unknown, extra: El = {}): El {
  return {
    id,
    type: 'arrow',
    isDeleted: false,
    startBinding: from === null ? null : { elementId: from, focus: 0, gap: 4 },
    endBinding: to === null ? null : { elementId: to, focus: 0, gap: 4 },
    ...extra,
  }
}

function plain(id: string, type = 'rectangle'): El {
  return { id, type, isDeleted: false, boundElements: [] }
}

function flat(...groups: (El | El[])[]): El[] {
  const out: El[] = []
  for (const g of groups) {
    if (Array.isArray(g)) out.push(...g)
    else out.push(g)
  }
  return out
}

/** Users -> service -> database: stores every write, calls everything, no warning. */
function healthy(): El[] {
  return flat(
    part('a-users', 'users', { label: 'Customers' }),
    part('b-service', 'service', { label: 'Orders API' }),
    part('c-db', 'database', { label: 'Orders DB' }),
    arrow('x1', 'a-users', 'b-service'),
    arrow('x2', 'b-service', 'c-db'),
  )
}

// ------------------------------------------------------------------------------ reading a design

test.describe('readDesign: parts and calls', () => {
  test('returns the parts with their labels and knobs, and the calls, in sorted order', () => {
    const graph = readDesign(healthy(), SCENARIO)
    expect(graph.warnings).toEqual([])
    expect(graph.parts.map(p => [p.id, p.kind, p.label])).toEqual([
      ['a-users', 'users', 'Customers'],
      ['b-service', 'service', 'Orders API'],
      ['c-db', 'database', 'Orders DB'],
    ])
    expect(graph.parts[1].knobs).toEqual({
      instances: 2, autoscale_max: null, timeout_ms: 2000, retries: 0, shed: false, dedupe: false,
    })
    expect(graph.parts[2].knobs).toEqual({ size: 'M', standby: false })
    expect(graph.parts[0].knobs).toEqual({})
    expect(graph.calls).toEqual([['a-users', 'b-service'], ['b-service', 'c-db']])
  })

  test('the order of the elements changes nothing', () => {
    const forward = healthy()
    const backward = [...forward].reverse()
    expect(readDesign(backward, SCENARIO)).toEqual(readDesign(forward, SCENARIO))
    const sorted = readDesign(forward, SCENARIO)
    expect(sorted.calls).toEqual([...sorted.calls].sort())
  })

  test('calls come out sorted by caller and then by called, and a repeated arrow is one call', () => {
    const els = flat(
      part('z-users', 'users'),
      part('m-lb', 'load_balancer'),
      part('b-service', 'service'),
      part('a-service', 'service'),
      arrow('r3', 'm-lb', 'b-service'),
      arrow('r2', 'm-lb', 'a-service'),
      arrow('r1', 'z-users', 'm-lb'),
      arrow('r4', 'z-users', 'm-lb'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.calls).toEqual([
      ['m-lb', 'a-service'], ['m-lb', 'b-service'], ['z-users', 'm-lb'],
    ])
  })

  test('reads the bound text, trims and flattens it, and cuts it at 80 characters', () => {
    const long = 'x'.repeat(100)
    const els = flat(
      part('a', 'service', { label: '  Orders \n  API\t ' }),
      part('b', 'service', { label: long }),
      part('c', 'cache', { label: '   ' }),
    )
    const graph = readDesign(els, SCENARIO)
    const byId = (id: string) => graph.parts.find(p => p.id === id)
    expect(byId('a')?.label).toBe('Orders API')
    expect(byId('b')?.label).toBe('x'.repeat(80))
    expect(byId('c')?.label).toBe('Cache')
  })

  test('an unlabelled part is named for its kind', () => {
    const els = flat(
      part('a', 'service'), part('b', 'database'), part('c', 'users'), part('d', 'replica'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.label)).toEqual(['Service', 'Database', 'Users', 'Read replica'])
  })

  test('prefers the wrapped text, falls back to the original text, and ignores deleted text', () => {
    const els = flat(
      part('a', 'service'),
      { ...text('a-t', '', 'a'), text: 'Wrapped', originalText: 'Original' },
      part('b', 'service'),
      { ...text('b-t', '', 'b'), text: '', originalText: 'Only original' },
      part('c', 'service', { label: 'Gone', labelDeleted: true }),
      part('d', 'service'),
      text('d-free', 'free note', null),
    )
    const byId = (id: string) => readDesign(els, SCENARIO).parts.find(p => p.id === id)
    expect(byId('a')?.label).toBe('Wrapped')
    expect(byId('b')?.label).toBe('Only original')
    expect(byId('c')?.label).toBe('Service')
    expect(byId('d')?.label).toBe('Service')
  })

  test('ignores everything deleted: parts, arrows and their warnings', () => {
    const els = flat(
      healthy(),
      part('d-cache', 'cache', { label: 'Cache', deleted: true }),
      arrow('x3', 'b-service', 'd-cache', { isDeleted: true }),
      arrow('x4', 'b-service', 'c-db', { isDeleted: true }),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.id)).toEqual(['a-users', 'b-service', 'c-db'])
    expect(graph.calls).toEqual([['a-users', 'b-service'], ['b-service', 'c-db']])
    expect(graph.warnings).toEqual([])
  })

  test('a plain shape is not a part and says nothing', () => {
    const els = flat(
      healthy(),
      plain('p1'), plain('p2', 'ellipse'), plain('p3', 'diamond'),
      text('note', 'a note to self', null),
      { id: 'p4', type: 'rectangle', isDeleted: false, customData: {} },
      { id: 'p5', type: 'rectangle', isDeleted: false, customData: { other: { kind: 'service' } } },
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts).toHaveLength(3)
    expect(graph.warnings).toEqual([])
  })

  test('an ellipse or a diamond made a part is a part; an arrow or a text carrying one is not', () => {
    const tr = { v: 1, kind: 'cache', knobs: { size_gb: 4 } }
    const els = flat(
      { id: 'e', type: 'ellipse', isDeleted: false, customData: { tr } },
      { id: 'd', type: 'diamond', isDeleted: false, customData: { tr } },
      { id: 'ar', type: 'arrow', isDeleted: false, customData: { tr } },
      { id: 'tx', type: 'text', text: 'hi', isDeleted: false, customData: { tr } },
    )
    expect(readDesign(els, SCENARIO).parts.map(p => p.id)).toEqual(['d', 'e'])
  })

  test('a part of a kind this version does not know is not a part', () => {
    const els = flat(part('a', 'quantum_database'), part('b', 'service'))
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.id)).toEqual(['b'])
  })

  test('is a pure read: the elements are not touched', () => {
    const els = flat(
      healthy(), part('k', 'cache', { knobs: { size_gb: 1e9 } }), arrow('bad', null, 'k'),
    )
    const before = JSON.stringify(els)
    readDesign(els, SCENARIO)
    expect(JSON.stringify(els)).toBe(before)
  })
})

test.describe('readDesign: arrows', () => {
  test('an arrow whose end is missing, deleted or not a part is skipped, with one warning', () => {
    const els = flat(
      healthy(),
      plain('plain-box'),
      part('gone', 'cache', { deleted: true }),
      arrow('m1', 'a-users', null),
      arrow('m2', null, 'c-db'),
      arrow('m3', 'b-service', 'gone'),
      arrow('m4', 'b-service', 'plain-box'),
      arrow('m5', 'does-not-exist', 'c-db'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.calls).toEqual([['a-users', 'b-service'], ['b-service', 'c-db']])
    expect(graph.warnings).toEqual(['An arrow is not joined to a part at both ends.'])
  })

  test('a part deleted while its arrows stay: the dangling arrows are skipped and warned', () => {
    const kept = flat(
      part('a-users', 'users'), part('b-service', 'service'), part('c-db', 'database'),
      arrow('x1', 'a-users', 'b-service'), arrow('x2', 'b-service', 'c-db'),
    )
    const withoutDb = kept.filter(e => e.id !== 'c-db')
    const graph = readDesign(withoutDb, SCENARIO)
    expect(graph.calls).toEqual([['a-users', 'b-service']])
    expect(graph.warnings).toContain('An arrow is not joined to a part at both ends.')
  })

  test('an arrow with junk bindings is skipped, not trusted', () => {
    const els = flat(
      healthy(),
      { id: 'j1', type: 'arrow', isDeleted: false, startBinding: 'a-users', endBinding: 'c-db' },
      { id: 'j2', type: 'arrow', isDeleted: false, startBinding: { elementId: 7 }, endBinding: {} },
      { id: 'j3', type: 'arrow', isDeleted: false },
      { id: 'j4', type: 'line', isDeleted: false, startBinding: { elementId: 'a-users' } },
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.calls).toEqual([['a-users', 'b-service'], ['b-service', 'c-db']])
    // A line is not an arrow: it is not a call and not a broken one.
    expect(graph.warnings).toEqual(['An arrow is not joined to a part at both ends.'])
  })

  test('an arrow from a part to itself is kept as a call: the route finds the circle', () => {
    const els = flat(healthy(), arrow('loop', 'b-service', 'b-service'))
    expect(readDesign(els, SCENARIO).calls).toContainEqual(['b-service', 'b-service'])
  })
})

test.describe('readDesign: parts a problem does not allow', () => {
  test('two Users parts: the first by element id is kept, with a warning', () => {
    const els = flat(
      part('u-2', 'users', { label: 'Second' }),
      part('u-1', 'users', { label: 'First' }),
      part('s', 'service'),
      part('db', 'database'),
      arrow('x1', 'u-1', 's'), arrow('x2', 's', 'db'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.filter(p => p.kind === 'users').map(p => p.id)).toEqual(['u-1'])
    expect(graph.warnings).toContain('Only one Users part counts.')
    expect(graph.warnings.filter(w => w.startsWith('Only one'))).toHaveLength(1)
  })

  test('an arrow to a part that does not count is skipped without a second complaint', () => {
    const els = flat(
      part('u-1', 'users'), part('u-2', 'users'), part('s', 'service'),
      arrow('x1', 'u-1', 's'), arrow('x2', 'u-2', 's'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.calls).toEqual([['u-1', 's']])
    expect(graph.warnings).not.toContain('An arrow is not joined to a part at both ends.')
    expect(graph.warnings).toContain('Only one Users part counts.')
  })

  test('two parts for one outside service: the first is kept, named for the service', () => {
    const els = flat(
      part('o-2', 'outside', { label: 'Pay again', outside: 'brookpay' }),
      part('o-1', 'outside', { label: 'Brookpay', outside: 'brookpay' }),
    )
    const graph = readDesign(els, SCENARIO)
    const outside = graph.parts.filter(p => p.kind === 'outside')
    expect(outside.map(p => [p.id, p.outside, p.label])).toEqual([['o-1', 'brookpay', 'Brookpay']])
    expect(graph.warnings).toContain('Only one Brookpay part counts.')
  })

  test('different outside services are each allowed once', () => {
    const els = flat(
      part('o-1', 'outside', { label: 'Brookpay', outside: 'brookpay' }),
      part('o-2', 'outside', { label: 'Texto', outside: 'texto' }),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.outside)).toEqual(['brookpay', 'texto'])
    expect(graph.warnings.filter(w => w.startsWith('Only one'))).toEqual([])
  })

  test('an outside part the scenario lacks is ignored, with a warning, and its arrows with it', () => {
    const els = flat(
      part('u', 'users'), part('s', 'service'),
      part('o-1', 'outside', { label: 'Stripe', outside: 'stripe' }),
      part('o-2', 'outside', { label: 'No id here' }),
      part('o-3', 'outside', { outside: 'gone', knobs: {} }),
      arrow('x1', 'u', 's'), arrow('x2', 's', 'o-1'),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.id)).toEqual(['s', 'u'])
    expect(graph.calls).toEqual([['u', 's']])
    expect(graph.warnings).toContain('Stripe is not part of this problem.')
    expect(graph.warnings).toContain('No id here is not part of this problem.')
    expect(graph.warnings).toContain('Outside service is not part of this problem.')
  })

  test('an unlabelled outside part is named for the service the problem calls it', () => {
    const els = flat(part('o', 'outside', { outside: 'texto' }))
    expect(readDesign(els, SCENARIO).parts[0].label).toBe('Texto')
  })

  test('an outside id on a part that is not an outside part is dropped', () => {
    const els = flat(part('s', 'service', { outside: 'brookpay' }))
    expect(readDesign(els, SCENARIO).parts[0].outside).toBeUndefined()
  })
})

test.describe('readDesign: knobs are never trusted', () => {
  function service(knobs: unknown, label = 'Orders') {
    return readDesign(flat(part('s', 'service', { label, knobs })), SCENARIO)
  }
  const MESSAGE = 'Orders: a setting was out of range and was changed.'

  test('a negative count goes to the minimum, a huge one to the maximum', () => {
    expect(service({ instances: -3 }).parts[0].knobs).toMatchObject({ instances: 1 })
    expect(service({ instances: 1e9 }).parts[0].knobs).toMatchObject({ instances: 50 })
    expect(service({ instances: -3 }).warnings).toContain(MESSAGE)
    expect(service({ instances: 1e9 }).warnings).toContain(MESSAGE)
  })

  test('a fraction is rounded, a string is not a number', () => {
    expect(service({ instances: 2.7 }).parts[0].knobs).toMatchObject({ instances: 3 })
    expect(service({ instances: 2.7 }).warnings).toContain(MESSAGE)
    expect(service({ instances: '4' }).parts[0].knobs).toMatchObject({ instances: 2 })
    expect(service({ instances: '4' }).warnings).toContain(MESSAGE)
  })

  test('a setting inside its range raises no warning, and a missing one takes the default quietly', () => {
    const graph = service({ instances: 7, retries: 5, timeout_ms: 100 })
    expect(graph.parts[0].knobs).toEqual({
      instances: 7, autoscale_max: null, timeout_ms: 100, retries: 5, shed: false, dedupe: false,
    })
    expect(graph.warnings.filter(w => w.includes('out of range'))).toEqual([])
    expect(service(undefined).warnings.filter(w => w.includes('out of range'))).toEqual([])
  })

  test('one warning a part, however many of its settings were changed', () => {
    const graph = service({ instances: -1, retries: 99, timeout_ms: 'slow', shed: 'yes' })
    expect(graph.warnings.filter(w => w === MESSAGE)).toHaveLength(1)
    expect(graph.parts[0].knobs).toEqual({
      instances: 1, autoscale_max: null, timeout_ms: 2000, retries: 5, shed: false, dedupe: false,
    })
  })

  test('knobs on Users and on an outside service are ignored, and not complained about', () => {
    const els = flat(
      part('u', 'users', { knobs: { instances: 9, shed: true } }),
      part('o', 'outside', { outside: 'brookpay', knobs: 'junk' }),
    )
    const graph = readDesign(els, SCENARIO)
    expect(graph.parts.map(p => p.knobs)).toEqual([{}, {}])
    expect(graph.warnings.filter(w => w.includes('out of range'))).toEqual([])
  })

  test('settings of another kind are dropped', () => {
    const graph = readDesign(flat(part('c', 'cache', { knobs: { size_gb: 4, instances: 9 } })), SCENARIO)
    expect(graph.parts[0].knobs).toEqual({ size_gb: 4 })
  })
})

test.describe('readDesign: what it cannot read', () => {
  test('no Users part: "Add the users."', () => {
    const els = flat(part('s', 'service'), part('db', 'database'), arrow('x', 's', 'db'))
    expect(readDesign(els, SCENARIO).warnings).toContain('Add the users.')
    expect(readDesign(healthy(), SCENARIO).warnings).not.toContain('Add the users.')
  })

  test('a part nothing calls: "Nothing calls <label>."', () => {
    const els = flat(healthy(), part('d-cache', 'cache', { label: 'Orders cache' }))
    const graph = readDesign(els, SCENARIO)
    expect(graph.warnings).toContain('Nothing calls Orders cache.')
    expect(graph.warnings.filter(w => w.startsWith('Nothing calls'))).toHaveLength(1)
  })

  test('Users is never called, and a part called only by itself is not called', () => {
    const els = flat(
      part('u', 'users'), part('s', 'service', { label: 'Loop' }), arrow('x', 'u', 's'),
      part('t', 'service', { label: 'Alone' }), arrow('y', 't', 't'),
    )
    const warnings = readDesign(els, SCENARIO).warnings
    expect(warnings).not.toContain('Nothing calls Users.')
    expect(warnings).not.toContain('Nothing calls Loop.')
    expect(warnings).toContain('Nothing calls Alone.')
  })

  test('a must-store write with no part that stores it: "<Flow>: nothing stores it."', () => {
    const els = flat(
      part('u', 'users'), part('lb', 'load_balancer'), part('s', 'service'),
      arrow('x1', 'u', 'lb'), arrow('x2', 'lb', 's'),
    )
    expect(readDesign(els, SCENARIO).warnings).toContain('Place an order: nothing stores it.')
  })

  test('a database that nothing in the route reaches does not store it', () => {
    const els = flat(
      part('u', 'users'), part('s', 'service'), part('db', 'database'), arrow('x1', 'u', 's'),
    )
    const warnings = readDesign(els, SCENARIO).warnings
    expect(warnings).toContain('Place an order: nothing stores it.')
    expect(warnings).toContain('Nothing calls Database.')
  })

  test('a database, a queue and an outside service that takes writes each store it', () => {
    const route = (kind: string, opts: PartOpts = {}) => readDesign(flat(
      part('u', 'users'), part('s', 'service'), part('t', kind, opts),
      arrow('x1', 'u', 's'), arrow('x2', 's', 't'),
    ), SCENARIO).warnings
    expect(route('database')).not.toContain('Place an order: nothing stores it.')
    expect(route('queue')).not.toContain('Place an order: nothing stores it.')
    expect(route('outside', { outside: 'brookpay' })).not.toContain('Place an order: nothing stores it.')
  })

  test('a store reached down a chain of parts counts', () => {
    const els = flat(
      part('u', 'users'), part('lb', 'load_balancer'), part('s', 'service'), part('q', 'queue'),
      part('w', 'worker'), part('db', 'database'),
      arrow('x1', 'u', 'lb'), arrow('x2', 'lb', 's'), arrow('x3', 's', 'q'),
      arrow('x4', 'q', 'w'), arrow('x5', 'w', 'db'),
    )
    expect(readDesign(els, SCENARIO).warnings).toEqual([])
  })

  test('an outside service that takes only reads, a cache and a replica do not store a write', () => {
    for (const [kind, opts] of [
      ['outside', { outside: 'texto' }], ['cache', {}], ['replica', {}], ['cdn', {}], ['worker', {}],
    ] as [string, PartOpts][]) {
      const els = flat(
        part('u', 'users'), part('s', 'service'), part('t', kind, opts),
        arrow('x1', 'u', 's'), arrow('x2', 's', 't'),
      )
      expect(readDesign(els, SCENARIO).warnings).toContain('Place an order: nothing stores it.')
    }
  })

  test('only a write flow that must be stored is checked', () => {
    const relaxed: LiveScenario = {
      ...SCENARIO,
      flows: [
        { id: 'status', label: 'Check order status', op: 'read', rate: [['11:00', 5]] },
        { id: 'log', label: 'Log a click', op: 'write', rate: [['11:00', 5]] },
        { id: 'pay', label: 'Pay', op: 'write', must_store: false, rate: [['11:00', 5]] },
      ],
    }
    const els = flat(part('u', 'users'), part('s', 'service'), arrow('x', 'u', 's'))
    expect(readDesign(els, relaxed).warnings).toEqual([])
  })

  test('each message appears once', () => {
    const els = flat(part('s1', 'service'), part('s2', 'service'), part('s3', 'service'))
    const warnings = readDesign(els, SCENARIO).warnings
    expect(warnings.filter(w => w === 'Nothing calls Service.')).toHaveLength(1)
    expect(new Set(warnings).size).toBe(warnings.length)
  })

  test('a blank board says what to add', () => {
    const graph = readDesign([], SCENARIO)
    expect(graph.parts).toEqual([])
    expect(graph.calls).toEqual([])
    expect(graph.warnings).toEqual(['Add the users.', 'Place an order: nothing stores it.'])
  })
})

test.describe('readDesign: junk', () => {
  test('never throws on what it is given', () => {
    const junk: unknown[] = [
      null, undefined, 0, 'x', true, [], [[]], {}, { type: 'rectangle' }, { id: 5, type: 'rectangle' },
      { id: '', type: 'rectangle', customData: { tr: { kind: 'service' } } },
      { id: 'a', type: 'rectangle', customData: 'x' },
      { id: 'b', type: 'rectangle', customData: { tr: 'x' } },
      { id: 'c', type: 'rectangle', customData: { tr: null } },
      { id: 'd', type: 'rectangle', customData: { tr: { kind: 7 } } },
      { id: 'e', type: 'rectangle', customData: { tr: { kind: 'service', knobs: null } } },
      { id: 'f', type: 'rectangle', customData: { tr: { kind: 'service', knobs: [1, 2] } } },
      { id: 'g', type: 'rectangle', customData: { tr: { kind: 'database', knobs: { size: {}, standby: [] } } } },
      { id: 'h', type: 'text', containerId: 7, text: 9 },
      { id: 'i', type: 'text', containerId: 'f', text: { not: 'a string' }, originalText: null },
      { id: 'j', type: 'arrow', startBinding: { elementId: 'e' }, endBinding: { elementId: 'f' } },
      { id: 'k', type: 'arrow', startBinding: [], endBinding: 'x' },
    ]
    expect(() => readDesign(junk, SCENARIO)).not.toThrow()
    const graph = readDesign(junk, SCENARIO)
    expect(graph.parts.map(p => p.id)).toEqual(['e', 'f', 'g'])
    expect(graph.calls).toEqual([['e', 'f']])
    expect(graph.parts[2].knobs).toEqual({ size: 'M', standby: false })
  })

  test('something that is not a list of elements is an empty drawing', () => {
    const graph = readDesign('nope' as unknown as unknown[], SCENARIO)
    expect(graph.parts).toEqual([])
    expect(graph.warnings).toContain('Add the users.')
  })
})

// --------------------------------------------------------------------------------- the catalogue

test.describe('the part catalogue', () => {
  test('the Parts bar lists nine kinds in order; every kind has a name', () => {
    expect(PART_KINDS_ON_BAR).toEqual([
      'load_balancer', 'rate_limiter', 'cdn', 'service', 'cache', 'database', 'replica', 'queue',
      'worker',
    ])
    expect(PART_LABEL).toEqual({
      users: 'Users', outside: 'Outside service', load_balancer: 'Load balancer',
      rate_limiter: 'Rate limiter', cdn: 'CDN', service: 'Service', cache: 'Cache',
      database: 'Database', replica: 'Read replica', queue: 'Queue', worker: 'Worker',
    })
    expect(Object.keys(PART_LABEL).sort()).toEqual([...PART_KINDS].sort())
    expect(Object.keys(KNOBS).sort()).toEqual([...PART_KINDS].sort())
  })

  test('the defaults are the spec table, and the table lists exactly the keys it defaults', () => {
    expect(defaultKnobs('service')).toEqual({
      instances: 2, autoscale_max: null, timeout_ms: 2000, retries: 0, shed: false, dedupe: false,
    })
    expect(defaultKnobs('worker')).toEqual({
      instances: 2, autoscale_max: null, retries: 3, dedupe: false,
    })
    expect(defaultKnobs('cache')).toEqual({ size_gb: 2 })
    expect(defaultKnobs('database')).toEqual({ size: 'M', standby: false })
    expect(defaultKnobs('replica')).toEqual({ count: 1 })
    expect(defaultKnobs('queue')).toEqual({ durable: true, max_backlog: 100000 })
    expect(defaultKnobs('rate_limiter')).toEqual({ limit_per_caller: 20 })
    for (const kind of ['users', 'outside', 'load_balancer', 'cdn'] as PartKind[]) {
      expect(defaultKnobs(kind)).toEqual({})
    }
    for (const kind of PART_KINDS) {
      expect(KNOBS[kind].map(k => k.key).sort()).toEqual(Object.keys(defaultKnobs(kind)).sort())
      for (const spec of KNOBS[kind]) {
        expect(defaultKnobs(kind)[spec.key]).toBe(spec.default)
      }
    }
  })

  test('a fresh copy of the defaults each time', () => {
    const a = defaultKnobs('service')
    a.instances = 40
    expect(defaultKnobs('service').instances).toBe(2)
  })

  test('the ranges are the ones the Python side copies', () => {
    const range = (kind: PartKind, key: string) => {
      const spec = KNOBS[kind].find(k => k.key === key)
      return [spec?.min, spec?.max]
    }
    expect(range('service', 'instances')).toEqual([1, 50])
    expect(range('worker', 'instances')).toEqual([1, 50])
    expect(range('service', 'autoscale_max')).toEqual([1, 50])
    expect(range('worker', 'autoscale_max')).toEqual([1, 50])
    expect(range('service', 'timeout_ms')).toEqual([100, 30000])
    expect(range('service', 'retries')).toEqual([0, 5])
    expect(range('worker', 'retries')).toEqual([0, 5])
    expect(range('cache', 'size_gb')).toEqual([1, 64])
    expect(range('replica', 'count')).toEqual([1, 10])
    expect(range('queue', 'max_backlog')).toEqual([1000, 10000000])
    expect(range('rate_limiter', 'limit_per_caller')).toEqual([1, 1000])
  })

  test('the capacities are the spec table', () => {
    expect(CAPACITY.load_balancer).toEqual({ per_s: 50000, latency_ms: 1 })
    expect(CAPACITY.rate_limiter).toEqual({ per_s: 50000, latency_ms: 1 })
    expect(CAPACITY.cdn.per_s).toBe(Infinity)
    expect(CAPACITY.cdn.latency_ms).toBe(20)
    expect(CAPACITY.service).toEqual({ per_s: 250, latency_ms: 15, in_flight: 64 })
    expect(CAPACITY.cache).toEqual({ per_s: 30000, latency_ms: 1 })
    expect(CAPACITY.database.reads_per_s).toEqual({ S: 800, M: 2000, L: 5000 })
    expect(CAPACITY.database.writes_per_s).toEqual({ S: 250, M: 600, L: 1500 })
    expect(CAPACITY.database.latency_ms).toBe(4)
    expect(CAPACITY.replica.latency_ms).toBe(4)
    expect(CAPACITY.queue).toEqual({ per_s: 20000, latency_ms: 2 })
    expect(CAPACITY.worker).toEqual({ per_s: 50, latency_ms: 20, in_flight: 8 })
  })
})

test.describe('clampKnobs', () => {
  test('rounds half up, clamps to the nearest bound, and flags a change', () => {
    expect(clampKnobs('service', { instances: 2.5 })).toMatchObject({
      knobs: { instances: 3 }, changed: true,
    })
    expect(clampKnobs('service', { instances: 2.4999 }).knobs.instances).toBe(2)
    expect(clampKnobs('service', { instances: 0.4 }).knobs.instances).toBe(1)
    expect(clampKnobs('service', { instances: 50.4 }).knobs.instances).toBe(50)
    expect(clampKnobs('service', { instances: Infinity }).knobs.instances).toBe(50)
    expect(clampKnobs('service', { instances: -Infinity }).knobs.instances).toBe(1)
    expect(clampKnobs('service', { instances: 4 }).changed).toBe(false)
  })

  test('a number that is not a number takes the default', () => {
    for (const bad of ['4', null, true, [4], {}, NaN]) {
      const r = clampKnobs('service', { instances: bad })
      expect(r.knobs.instances).toBe(2)
      expect(r.changed).toBe(true)
    }
  })

  test('zero is zero, never minus zero', () => {
    const r = clampKnobs('service', { retries: -0.4 })
    expect(Object.is(r.knobs.retries, 0)).toBe(true)
    expect(r.changed).toBe(true)
    expect(Object.is(clampKnobs('service', { retries: -0 }).knobs.retries, 0)).toBe(true)
  })

  test('a flag is a boolean, a size is S, M or L, anything else takes the default', () => {
    expect(clampKnobs('service', { shed: true }).knobs.shed).toBe(true)
    expect(clampKnobs('service', { shed: 1 })).toMatchObject({ knobs: { shed: false }, changed: true })
    expect(clampKnobs('queue', { durable: 'no' })).toMatchObject({ knobs: { durable: true }, changed: true })
    expect(clampKnobs('queue', { durable: false }).knobs.durable).toBe(false)
    expect(clampKnobs('database', { size: 'L', standby: true })).toEqual({
      knobs: { size: 'L', standby: true }, changed: false,
    })
    for (const bad of ['XL', 'm', 'l', '', 2, null]) {
      expect(clampKnobs('database', { size: bad })).toMatchObject({ knobs: { size: 'M' }, changed: true })
    }
  })

  test('autoscale is off (null) or a number from the instances up to 50', () => {
    expect(clampKnobs('service', {}).knobs.autoscale_max).toBeNull()
    expect(clampKnobs('service', { autoscale_max: null })).toMatchObject({
      knobs: { autoscale_max: null }, changed: false,
    })
    expect(clampKnobs('service', { instances: 4, autoscale_max: 9 }).knobs.autoscale_max).toBe(9)
    expect(clampKnobs('service', { instances: 4, autoscale_max: 4 })).toMatchObject({
      knobs: { autoscale_max: 4 }, changed: false,
    })
    // Below the instances it is the instances; the instances are clamped first.
    expect(clampKnobs('service', { instances: 4, autoscale_max: 2 })).toMatchObject({
      knobs: { instances: 4, autoscale_max: 4 }, changed: true,
    })
    expect(clampKnobs('service', { instances: 1e9, autoscale_max: 30 })).toMatchObject({
      knobs: { instances: 50, autoscale_max: 50 }, changed: true,
    })
    expect(clampKnobs('worker', { autoscale_max: 1e9 }).knobs.autoscale_max).toBe(50)
    expect(clampKnobs('worker', { autoscale_max: 0 }).knobs.autoscale_max).toBe(2)
    expect(clampKnobs('worker', { autoscale_max: 6.6 }).knobs.autoscale_max).toBe(7)
    // Anything that is neither null nor a number is off.
    for (const bad of ['10', true, [], {}, NaN]) {
      expect(clampKnobs('service', { autoscale_max: bad })).toMatchObject({
        knobs: { autoscale_max: null }, changed: true,
      })
    }
  })

  test('no knobs, a missing set, and a set that is not an object', () => {
    expect(clampKnobs('service', undefined)).toEqual({ knobs: defaultKnobs('service'), changed: false })
    expect(clampKnobs('service', {})).toEqual({ knobs: defaultKnobs('service'), changed: false })
    for (const bad of [null, 'x', 4, [1], true]) {
      expect(clampKnobs('service', bad)).toEqual({ knobs: defaultKnobs('service'), changed: true })
    }
    expect(clampKnobs('users', { instances: 3 })).toEqual({ knobs: {}, changed: false })
    expect(clampKnobs('cdn', 'junk')).toEqual({ knobs: {}, changed: false })
  })

  test('does not read what is not its own', () => {
    const inherited = Object.create({ instances: 9 }) as Record<string, unknown>
    expect(clampKnobs('service', inherited).knobs.instances).toBe(2)
  })

  test('the ranges of the rest', () => {
    expect(clampKnobs('cache', { size_gb: 0 }).knobs.size_gb).toBe(1)
    expect(clampKnobs('cache', { size_gb: 1000 }).knobs.size_gb).toBe(64)
    expect(clampKnobs('service', { timeout_ms: 5 }).knobs.timeout_ms).toBe(100)
    expect(clampKnobs('service', { timeout_ms: 31000 }).knobs.timeout_ms).toBe(30000)
    expect(clampKnobs('service', { retries: 9 }).knobs.retries).toBe(5)
    expect(clampKnobs('replica', { count: 11 }).knobs.count).toBe(10)
    expect(clampKnobs('replica', { count: 0 }).knobs.count).toBe(1)
    expect(clampKnobs('queue', { max_backlog: 5 }).knobs.max_backlog).toBe(1000)
    expect(clampKnobs('queue', { max_backlog: 1e12 }).knobs.max_backlog).toBe(10000000)
    expect(clampKnobs('rate_limiter', { limit_per_caller: 0 }).knobs.limit_per_caller).toBe(1)
    expect(clampKnobs('rate_limiter', { limit_per_caller: 5000 }).knobs.limit_per_caller).toBe(1000)
  })
})

// ---------------------------------------------------------------------------------------- cost

test.describe('monthlyCost', () => {
  function made(kind: PartKind, knobs: unknown, label = 'x'): DesignPart {
    const graph = readDesign(flat(part('p', kind, { knobs, label, outside: 'brookpay' })), SCENARIO)
    return graph.parts[0]
  }

  test('matches the table in the spec', () => {
    expect(monthlyCost(made('service', { instances: 3 }))).toBe(7500)
    expect(monthlyCost(made('database', { size: 'M', standby: true }))).toBe(24000)
    expect(monthlyCost(made('replica', { count: 2 }), undefined, 'S')).toBe(12000)
    expect(monthlyCost(made('cache', { size_gb: 4 }))).toBe(6000)
    expect(monthlyCost(made('queue', { durable: true }))).toBe(3000)
  })

  test('the rest of the table', () => {
    expect(monthlyCost(made('users', {}))).toBe(0)
    expect(monthlyCost(made('outside', {}))).toBe(0)
    expect(monthlyCost(made('load_balancer', {}))).toBe(1500)
    expect(monthlyCost(made('rate_limiter', {}))).toBe(1000)
    expect(monthlyCost(made('cdn', {}))).toBe(3000)
    expect(monthlyCost(made('queue', { durable: false }))).toBe(2000)
    expect(monthlyCost(made('worker', { instances: 2 }))).toBe(4000)
    expect(monthlyCost(made('service', {}))).toBe(5000)
    expect(monthlyCost(made('cache', {}))).toBe(3000)
    expect(monthlyCost(made('database', { size: 'S' }))).toBe(6000)
    expect(monthlyCost(made('database', { size: 'M' }))).toBe(12000)
    expect(monthlyCost(made('database', { size: 'L' }))).toBe(24000)
    expect(monthlyCost(made('database', { size: 'L', standby: true }))).toBe(48000)
    expect(monthlyCost(made('replica', { count: 1 }), undefined, 'L')).toBe(24000)
  })

  test('a replica with no database to follow is priced as the default size', () => {
    expect(monthlyCost(made('replica', { count: 2 }))).toBe(24000)
  })

  test('the average instances over the window replace the setting, in whole rupees', () => {
    expect(monthlyCost(made('service', { instances: 2, autoscale_max: 6 }), 3.5)).toBe(8750)
    expect(monthlyCost(made('worker', { instances: 2 }), 2.3333)).toBe(4667)
    expect(monthlyCost(made('service', { instances: 3 }), 2)).toBe(5000)
    // It means nothing to a part that has no instances.
    expect(monthlyCost(made('cache', { size_gb: 4 }), 9)).toBe(6000)
    // A number that cannot be an average is not used.
    expect(monthlyCost(made('service', { instances: 3 }), NaN)).toBe(7500)
    expect(monthlyCost(made('service', { instances: 3 }), -1)).toBe(7500)
  })
})
