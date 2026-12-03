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

// ------------------------------------------------------------------------------------- the design

/** Every setting a part can carry. Which of them a kind has is `KNOBS` in `parts.ts`. */
export type Knobs = {
  instances?: number
  /** Autoscale up to this many; `null` is off. */
  autoscale_max?: number | null
  timeout_ms?: number
  retries?: number
  shed?: boolean
  dedupe?: boolean
  size_gb?: number
  size?: 'S' | 'M' | 'L'
  standby?: boolean
  /** Read replicas of a database. */
  count?: number
  durable?: boolean
  max_backlog?: number
  limit_per_caller?: number
}

/** What a part carries in `element.customData.tr` (spec 9.1). */
export type PartData = { v: 1; kind: PartKind; knobs: Knobs; outside?: string }

type KnobSet<K extends keyof Knobs> = Required<Pick<Knobs, K>>

/** The whole set of settings of each kind, every one present: what a `DesignPart` holds. */
export type KnobsOf = {
  users: Record<string, never>
  outside: Record<string, never>
  load_balancer: Record<string, never>
  rate_limiter: KnobSet<'limit_per_caller'>
  cdn: Record<string, never>
  service: KnobSet<'instances' | 'autoscale_max' | 'timeout_ms' | 'retries' | 'shed' | 'dedupe'>
  cache: KnobSet<'size_gb'>
  database: KnobSet<'size' | 'standby'>
  replica: KnobSet<'count'>
  queue: KnobSet<'durable' | 'max_backlog'>
  worker: KnobSet<'instances' | 'autoscale_max' | 'retries' | 'dedupe'>
}

/**
 * A part of a design: its drawing's element id, what it is, the name written on it and its
 * settings, all of them present and inside their ranges. Narrow on `kind` to read the settings.
 */
export type DesignPart = {
  [K in PartKind]: { id: string; kind: K; label: string; knobs: KnobsOf[K]; outside?: string }
}[PartKind]

/** A drawing read as a design: the parts, who calls whom (caller, called), and what could not be read. */
export type DesignGraph = {
  parts: DesignPart[]
  calls: [string, string][]
  warnings: string[]
}

// ------------------------------------------------------------------------------- routes and runs

/**
 * One part on the way of a flow (spec 6.2). `calls` run one after another, and the children of one
 * kind of part are alternatives that split the request: two services behind a load balancer each
 * carry half, while a service that calls a database and a queue calls both. `share` is the
 * fraction of the flow's requests that reach the part by the split alone, so a cache's or a CDN's
 * hits, which the engine takes off at run time, are not in it: whatever sits under a cache or a
 * CDN is reached by the misses. `async` marks the work behind a queue, the workers and what they
 * call, which the request does not wait for.
 */
export type RouteStep = { part: string; share: number; calls: RouteStep[]; async?: boolean }

/**
 * One moment of the day, as the page charts it. The numbers of a flow are that second's own, except
 * the four counts at the end, which are sums over the ten seconds from `t`: what the checks need
 * to judge a stretch of the day (an event's span) that the totals of the whole window cannot say.
 */
export type Sample = {
  /** Seconds of the IST day. */
  t: number
  flows: Record<
    string,
    {
      rps: number
      p99_ms: number
      fail_share: number
      delay_s: number
      stale_share: number
      /** The flow's own requests, writes lost, repeats that reached the point of effect, and duplicate effects. */
      requests: number
      lost: number
      repeats: number
      duplicates: number
    }
  >
  /**
   * `instances` are the ones that can answer in that second: none when the part is down, one fewer while one is dead.
   * `speed` is how many instances' worth of its catalogue rate the part could do: those instances, less what a
   * service's or a worker's in-flight limit takes while its requests are held for long (a slow outside service
   * behind it, a `slow` event). Nothing can be done by a part that is down, so its speed is 0. Output only: what
   * the engine divided the load by that second, and no verdict reads it.
   */
  parts: Record<string, { util: number; backlog: number; instances: number; speed: number }>
}

/**
 * What one check came to (`checks.ts`). Times are seconds of the IST day. `worst_value` is in the unit
 * of the check: milliseconds for latency, a share 0 to 1 for errors and fresh, a count of writes lost
 * for stored and of duplicate effects for duplicates, seconds for delay, rupees for budget. `from` and
 * `to` are the first and last sample at which the check was breaking, null when it held. `of` is what
 * `worst_value` is out of (writes, repeats), never below it, or null.
 */
export type CheckVerdict = {
  id: string
  held: boolean
  worst_at: number | null
  worst_value: number
  from: number | null
  to: number | null
  of: number | null
}

/** The whole day, run: series every 10 s, the verdicts, the cost and what could not be read. */
export type RunResult = {
  engine_version: string
  scenario_version: number
  seed: number
  samples: Sample[]
  checks: CheckVerdict[]
  first_to_give_way: {
    part: string
    reason: 'saturated' | 'down' | 'outside_down' | 'retry_storm'
    at: number
  } | null
  cost_inr: number
  budget_inr: number | null
  /** Every part but Users, with its highest utilisation, when, and its backlog then. */
  peaks: { part: string; util: number; at: number; backlog: number }[]
  warnings: string[]
  /**
   * Per flow, over the window: `requests` the flow's own, `failed` those that ended in failure for the
   * person after the users' retries, `rejected` the part of those refused at once (the rest timed out),
   * `lost` writes acknowledged and then dropped (never in `failed`), `duplicates` second effects of a
   * money flow, `repeats` the repeats and retries of a money flow that reached the point of effect and
   * could have been applied twice (dedupe or not), `stale` reads a lagging replica answered past the
   * flow's freshness window (never more than `requests`, retries of a read counting once).
   */
  totals: Record<
    string,
    {
      requests: number
      failed: number
      lost: number
      rejected: number
      duplicates: number
      repeats: number
      stale: number
    }
  >
}
