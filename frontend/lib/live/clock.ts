/**
 * Times of the IST day. Inside the engine and in stored summaries a time is seconds of the day
 * (0 to 86,399); "HH:MM" appears only in scenario files and on screen.
 */

const DAY = 86400
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Seconds between two samples of a run. */
export const SAMPLE_EVERY_S = 10

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** Seconds of the day for "HH:MM" (two digits each, 00:00 to 23:59), or `null` for anything else. */
export function parseClock(text: string): number | null {
  const match = CLOCK.exec(text)
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 : null
}

/** Seconds of the day for "HH:MM". Throws for a string that is not a time of day. */
export function toSeconds(clock: string): number {
  const seconds = parseClock(clock)
  if (seconds === null) throw new RangeError(`Not a time of day: ${JSON.stringify(clock)}`)
  return seconds
}

/** "12:54" for a second of the day. A time of day, so it wraps past midnight; seconds are cut. */
export function clockOf(seconds: number): string {
  if (!Number.isFinite(seconds)) throw new RangeError(`Not a time of day: ${seconds}`)
  const minutes = Math.floor((((seconds % DAY) + DAY) % DAY) / 60)
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/**
 * "38 s", "5 min 19 s", "1 h 2 min". Under 10 s one decimal is kept ("0.8 s"); from 10 s on it is
 * whole seconds, and seconds are dropped once the time is an hour or more.
 */
export function durationText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s'
  if (seconds < 10) {
    const tenths = Math.round(seconds * 10) / 10
    if (tenths < 10) return `${tenths} s`
  }
  const whole = Math.round(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = whole % 60
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`
  if (minutes > 0) return rest > 0 ? `${minutes} min ${rest} s` : `${minutes} min`
  return `${rest} s`
}
