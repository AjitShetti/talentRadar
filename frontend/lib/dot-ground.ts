import { MAX_LOAD } from '@/lib/day-line'

/**
 * The dot ground's rules, kept apart from the canvas so they can be tested
 * without a browser: an ordered dither of value noise whose coverage and warmth
 * follow today's load, and the clear zones that keep every dot off a word.
 */

/** The grid, in CSS pixels. */
export const GRID = 11
/** No dot this close to a word, a button or the nav. */
export const PAD = 10
/** Beyond the pad, dots thin out over this distance. */
export const FADE = 28

/** A box the dots keep clear of, in document coordinates. */
export type Rect = { left: number; top: number; right: number; bottom: number }

/** One dot. Ink 0 is azure and 1 is salmon, never a mix; alpha is before the theme's multiplier. */
export type Dot = { x: number; y: number; r: number; ink: 0 | 1; alpha: number }

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]
const REACH = PAD + FADE

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
const hash2 = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s) }
const valueNoise = (x: number, y: number) => {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf)
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/**
 * How far each viewport cell may show, row-major: 0 within PAD of any rect,
 * rising to 1 by PAD + FADE. Each rect touches only the cells within reach of
 * it, so a long page costs what its words cost, not words times cells.
 */
export function quietField(rects: Rect[], cols: number, rows: number, scrollY: number): Float32Array {
  const q = new Float32Array(cols * rows).fill(1)
  for (const rect of rects) {
    const top = rect.top - scrollY, bottom = rect.bottom - scrollY
    if (bottom < -REACH || top > rows * GRID + REACH || rect.right < -REACH || rect.left > cols * GRID + REACH) continue
    const i0 = Math.max(0, Math.floor((rect.left - REACH) / GRID)), i1 = Math.min(cols - 1, Math.ceil((rect.right + REACH) / GRID))
    const j0 = Math.max(0, Math.floor((top - REACH) / GRID)), j1 = Math.min(rows - 1, Math.ceil((bottom + REACH) / GRID))
    for (let j = j0; j <= j1; j++) {
      const y = j * GRID + GRID / 2
      const dy = Math.max(top - y, 0, y - bottom)
      for (let i = i0; i <= i1; i++) {
        const n = j * cols + i
        if (q[n] === 0) continue
        const x = i * GRID + GRID / 2
        const dx = Math.max(rect.left - x, 0, x - rect.right)
        const value = smooth(PAD, REACH, Math.hypot(dx, dy))
        if (value < q[n]) q[n] = value
      }
    }
  }
  return q
}

/**
 * The dot at cell (i, j), or null. `t` is seconds of drift, `quiet` the cell's
 * value from quietField, `pointer` the fine pointer in viewport pixels.
 */
export function dotAt(i: number, j: number, load: number, t: number, quiet: number, pointer: [number, number] | null): Dot | null {
  if (quiet <= 0) return null
  const L = clamp(load / MAX_LOAD, 0, 1)
  const x = i * GRID + GRID / 2, y = j * GRID + GRID / 2
  const drift = t * 0.04
  let v = valueNoise(x * 0.006 + drift, y * 0.006 - drift * 0.6) * 0.7 + valueNoise(x * 0.018 - drift, y * 0.018) * 0.3
  v = (v - 0.5) * 1.9 + 0.5
  // A clear day is about 3% dots, the heaviest about 40%.
  v = v * (0.3 + L * 0.5) - 0.12 + L * 0.12
  let px = x, py = y
  if (pointer) {
    const dx = x - pointer[0], dy = y - pointer[1], d2 = dx * dx + dy * dy
    const push = Math.exp(-d2 / (2 * 70 * 70)), d = Math.sqrt(d2) || 1
    // Scaled by quiet: a dot beside a word does not get pushed onto it.
    px += (dx / d) * push * 9 * quiet
    py += (dy / d) * push * 9 * quiet
    v += push * 0.2
  }
  v *= quiet
  const threshold = (BAYER[(j % 4) * 4 + (i % 4)] + 0.5) / 16
  if (v <= threshold) return null
  const r = Math.min(2.4, 1 + (v - threshold) * 3) * (0.55 + 0.45 * quiet)
  const warmth = clamp(L * 1.05 - 0.12 + (valueNoise(x * 0.012 + drift, y * 0.012) - 0.5) * 0.55, 0, 1)
  return { x: px, y: py, r, ink: hash2(i, j) < warmth ? 1 : 0, alpha: 0.5 + 0.5 * quiet }
}
