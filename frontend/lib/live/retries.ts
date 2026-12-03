/**
 * The numbers and small rules behind failures (spec 6.3, 6.4): the tail factor, timeouts,
 * back-off, shedding, a restart, a failover, autoscaling and replica lag. Pure, with no DOM and no
 * random numbers. Constants of the engine version; every one is my call where the spec gives none.
 */

/** The p99 of a flow is its path's latency times this (spec 6.3: a fixed tail factor). */
export const TAIL_FACTOR = 2.5

/** Back-off before a retry of a service or a worker: 200 ms times 2 to the attempt (0.2 s, 0.4 s, 0.8 s ...). */
export const BACKOFF_FIRST_S = 0.2
export const BACKOFF_GROWTH = 2

/** A worker has no timeout setting; a job that waits this long on what it calls has failed. */
export const WORKER_TIMEOUT_S = 30

/** Shedding turns away what would wait more than this (spec 6.3). */
export const SHED_WAIT_S = 0.5

/** A killed instance is back after this long, and a balancer's health checks drop it after 10 s. */
export const KILL_RESTART_S = 120
export const HEALTH_CHECK_S = 10

/** A database with a standby is back after this long (spec 6.4). */
export const FAILOVER_S = 30

/** A flushed cache climbs back over `cache_warmup_s`, this many seconds unless the scenario says. */
export const DEFAULT_WARMUP_S = 300

/** Autoscaling (spec 6.3): above 70% over 60 s add one, ready 90 s later; below 30% for 10 minutes remove one. */
export const SCALE_UP_ABOVE = 0.7
export const SCALE_DOWN_BELOW = 0.3
export const SCALE_WINDOW_S = 60
export const SCALE_READY_S = 90
export const SCALE_DOWN_AFTER_S = 600

/** Replica lag: 0.2 s, and growing once the database's write load passes 60% (spec 6.3). */
export const LAG_BASE_S = 0.2
export const LAG_FROM_WRITE_UTIL = 0.6

/**
 * How likely a call is to take longer than its timeout when it takes `d` seconds on average. The
 * flow's p99 is `TAIL_FACTOR` times its path, so one call in a hundred takes that many times as
 * long: nothing times out while 2.5 times `d` is under the limit, one in a hundred does while only
 * the tail is over it, and all do when `d` itself is over. No limit (`Infinity`) never times out.
 */
export function timeoutProb(d: number, limit: number): number {
  if (d > limit) return 1
  return d * TAIL_FACTOR > limit ? 0.01 : 0
}

/**
 * How far behind a read replica is, in seconds. 0.2 s while the database's writes use no more than
 * 60% of what it can do; past that it grows as `3 x^2 / (1 - x)` with `x` the way from 60% to
 * 100% (0.45 s at 70%, 1.7 s at 80%, 6.9 s at 90%, 19 s at 95%), stopping at `x = 0.99`. The
 * database's own backlog of work, in seconds, is added: a database that has fallen behind has
 * not written what the replicas are waiting for.
 */
export function replicaLag(writeUtil: number, backlogWait: number): number {
  let lag = LAG_BASE_S
  if (writeUtil > LAG_FROM_WRITE_UTIL) {
    const x = Math.min((writeUtil - LAG_FROM_WRITE_UTIL) / (1 - LAG_FROM_WRITE_UTIL), 0.99)
    lag += (3 * x * x) / (1 - x)
  }
  return lag + backlogWait
}
