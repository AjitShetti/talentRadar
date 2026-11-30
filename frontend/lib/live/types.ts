/**
 * Every shared type of the Live day feature (spec 6 to 8). Pure types: no DOM, no React.
 *
 * A scenario describes the world a design is run through, never a solution. Times in a scenario
 * are "HH:MM" strings; the engine converts them to seconds of the IST day (0 to 86,399).
 */

/** Every kind of part. One list, so a type and a validator cannot drift apart. */
export const PART_KINDS = [
  'users', 'outside', 'load_balancer', 'rate_limiter', 'cdn', 'service', 'cache', 'database',
  'replica', 'queue', 'worker',
] as const

export type PartKind = (typeof PART_KINDS)[number]

/** One kind of request, and how much of it arrives when. */
export type Flow = {
  id: string
  label: string
  op: 'read' | 'write'
  cacheable?: boolean
  /** Requests a second at a time of day, in time order; between two points it moves in a line. */
  rate: [string, number][]
  /** Wobble around the rate, as a share of it. */
  noise?: number
  /** Cache hit rate by cache size in GB, in size order. */
  hit_by_gb?: [number, number][]
  /** A read is stale when its answer is older than this. */
  fresh_within_s?: number
  must_store?: boolean
  effect?: 'money'
  /** Share of requests that arrive twice by themselves. */
  repeat_share?: number
  /** How many callers send the flow (default many). */
  callers?: number
  abuse?: boolean
  /** Units of work one request costs at a kind of part (default 1). */
  work?: Partial<Record<PartKind, number>>
}

/** A service the problem places outside the design. */
export type Outside = {
  id: string
  label: string
  takes: ('reads' | 'writes')[]
  capacity: number
  latency_ms: number
}

/** Something that happens during the day. */
export type LiveEvent = {
  id: string
  at: string
  kind: 'spike' | 'kill' | 'db_down' | 'slow' | 'cache_flush' | 'queue_down' | 'outside_down' | 'abuse'
  for_s: number
  label: string
  flow?: string
  factor?: number
  target?: PartKind
  outside?: string
}

/** What "held" means, one line of the verdict. */
export type Check = {
  id: string
  kind: 'latency' | 'errors' | 'stored' | 'duplicates' | 'fresh' | 'delay' | 'budget'
  label: string
  flow?: string
  /** Judged only inside this event's span. */
  during?: string
  /** The index of the problem's `must_handle` line this check proves. */
  must_handle?: number
  p99_ms?: number
  max_share?: number
  within_s?: number
  of_window?: number
  inr?: number
}

export type LiveScenario = {
  version: number
  seed: number
  window: [string, string]
  users: { timeout_ms: number; retries: number; retry_after_ms: number }
  /** 60 to 3,600, default 300: how long a flushed cache takes to climb back to its hit rate. */
  cache_warmup_s?: number
  outside: Outside[]
  flows: Flow[]
  events: LiveEvent[]
  checks: Check[]
}
