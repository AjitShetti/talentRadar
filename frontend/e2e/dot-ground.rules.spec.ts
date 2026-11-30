import { expect, test } from '@playwright/test'
import { dotAt, GRID, PAD, quietField, type Rect } from '../lib/dot-ground'

/**
 * The dot ground's rules, run on `lib/dot-ground.ts` itself with no browser:
 * no dot near a word, coverage and warmth follow today's load, and each dot is
 * one of two inks.
 */

const COLS = 40
const ROWS = 30
const RECT: Rect = { left: 100, top: 100, right: 300, bottom: 140 }
/** The cell whose centre is nearest to viewport (x, y). */
const cell = (x: number, y: number) => Math.round((y - GRID / 2) / GRID) * COLS + Math.round((x - GRID / 2) / GRID)
const centre = (n: number) => n * GRID + GRID / 2

test('a cell inside a rect, or within PAD of one, is fully quiet', () => {
  const q = quietField([RECT], COLS, ROWS, 0)
  // Column 17 is centred at x 192.5; row 10 at y 115.5, inside the rect.
  expect(q[10 * COLS + 17]).toBe(0)
  // Row 8 is centred at y 93.5, 6.5 px above the top edge: inside the pad.
  expect(RECT.top - centre(8)).toBeLessThan(PAD)
  expect(q[8 * COLS + 17]).toBe(0)
})

test('a cell PAD + FADE away or further is not quiet at all', () => {
  const q = quietField([RECT], COLS, ROWS, 0)
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    const x = centre(i), y = centre(j)
    const dx = Math.max(RECT.left - x, 0, x - RECT.right), dy = Math.max(RECT.top - y, 0, y - RECT.bottom)
    if (Math.hypot(dx, dy) >= 40) expect(q[j * COLS + i]).toBe(1)
  }
  expect(q[cell(20, 300)]).toBe(1)
})

test('rects are in document coordinates, so scrolling moves the quiet zone', () => {
  const q = quietField([RECT], COLS, ROWS, 100)
  // Viewport row 1 is centred at y 16.5: document y 116.5, inside the rect.
  expect(q[1 * COLS + 17]).toBe(0)
  // Viewport y 115.5 is document y 215.5, 75 px below the rect.
  expect(q[10 * COLS + 17]).toBe(1)
  // Unscrolled, the same cells swap.
  const still = quietField([RECT], COLS, ROWS, 0)
  expect(still[1 * COLS + 17]).toBe(1)
  expect(still[10 * COLS + 17]).toBe(0)
})

test('a rect wholly off screen changes nothing', () => {
  const q = quietField([{ left: 100, top: 2000, right: 300, bottom: 2040 }, { left: -900, top: 10, right: -500, bottom: 30 }], COLS, ROWS, 0)
  expect(q.every(v => v === 1)).toBe(true)
})

test('a quiet cell never has a dot, at any load or time', () => {
  for (const t of [0, 7.3, 100]) for (let j = 0; j < 30; j++) for (let i = 0; i < 40; i++) {
    expect(dotAt(i, j, 6, t, 0, null)).toBeNull()
    expect(dotAt(i, j, 6, t, 0, [centre(i), centre(j)])).toBeNull()
  }
})

const share = (load: number, t = 0) => {
  let dots = 0, salmon = 0, n = 0
  const inks = new Set<number>()
  for (let j = 0; j < 80; j++) for (let i = 0; i < 120; i++) {
    n++
    const dot = dotAt(i, j, load, t, 1, null)
    if (!dot) continue
    dots++
    inks.add(dot.ink)
    if (dot.ink === 1) salmon++
  }
  return { coverage: dots / n, salmon: dots ? salmon / dots : 0, inks }
}

test('coverage follows the load', () => {
  const [none, half, full] = [share(0), share(3), share(6)]
  expect(none.coverage).toBeLessThan(0.08)
  expect(full.coverage).toBeGreaterThan(0.3)
  expect(full.coverage).toBeLessThan(0.5)
  expect(half.coverage).toBeGreaterThan(none.coverage)
  expect(full.coverage).toBeGreaterThan(half.coverage)
})

test('every dot is one of two inks, and salmon grows with the load', () => {
  const [none, full] = [share(0), share(6)]
  for (const ink of [...none.inks, ...full.inks]) expect([0, 1]).toContain(ink)
  expect(full.salmon - none.salmon).toBeGreaterThanOrEqual(0.3)
})
