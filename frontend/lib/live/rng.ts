/**
 * A small seeded generator (mulberry32). The same seed gives the same numbers on every machine,
 * which is what lets a run be repeated bit for bit. Nothing in `lib/live/` draws on the platform's
 * own random numbers or clock.
 */

/** A function that returns the next number in [0, 1) of the stream the seed starts. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
