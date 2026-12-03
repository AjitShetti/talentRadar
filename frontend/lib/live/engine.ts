import { createAutoscaler } from './autoscale'
import { createWatch, firstToGiveWay, judge } from './checks'
import type { Span } from './checks'
import { SAMPLE_EVERY_S, toSeconds } from './clock'
import { CDN_HIT, cacheHitRate, congestion, lineAt, rateLine } from './curves'
import { createEvents, createPicker } from './events'
import { modelOf } from './model'
import { createOutcomes } from './outcomes'
import { createPaths } from './paths'
import { monthlyCost } from './parts'
import { buildPlan } from './plan'
import { DEFAULT_WARMUP_S, SHED_WAIT_S, replicaLag } from './retries'
import { mulberry32 } from './rng'
import { validateScenario } from './scenario'
import type { DesignGraph, LiveEvent, LiveScenario, RunResult, Sample } from './types'

export { CDN_HIT, cacheHitRate, congestion, flowRateAt } from './curves'
export { TAIL_FACTOR } from './retries'

/**
 * Live day's engine (spec 6.3, 8): `runDay(scenario, design)` runs a design through a simulated day
 * in one-second steps and returns what happened, every ten seconds. Pure TypeScript with no DOM,
 * no React and no network. It is deterministic: the same `ENGINE_VERSION`, scenario version and
 * design give the same result bit for bit, on any machine. Nothing here draws on the platform's
 * random numbers or clock (a flow's noise comes from `mulberry32(seed)`, one draw a flow a second
 * whatever else happens), nothing iterates an object whose order is not fixed, and arithmetic is
 * only `+ - * /`, `min`, `max`, `floor` and, for the totals at the end, `round`, which every
 * machine does the same way. Parts and flows are walked in the order of their ids. The scenario is
 * checked first by `validateScenario`: an invalid one is refused with its message, as an `Error`.
 *
 * ## The model, one step at a time
 *
 * Each flow is a rate of requests a second: its points, joined by straight lines, flat before the
 * first and after the last, times `1 + noise * (2r - 1)` where `r` is the next number of the
 * seeded stream, times the spikes on it (`events.ts`); a flow marked as abuse sends only while an
 * abuse event names it. The flow's requests are handed to the parts Users calls, by the route
 * (`route.ts`), and from part to part:
 *
 *  - **Load.** A part's arrivals are requests a second times the work a request costs at its kind
 *    (`flow.work[kind] ?? 1`). Capacity is what one instance takes (spec 6.1) times its healthy
 *    instances. A database has a capacity for reads and another for writes, so a request costs a
 *    part `work / rate` of its time, and the load is the sum of those, which is the same thing as
 *    arrivals over capacity when a part does one kind of work. **Utilisation** is that load.
 *  - **In flight.** A service instance holds at most 64 requests at once and a worker instance 8
 *    jobs, each for as long as the request spends there: the part's own base latency and the time
 *    of everything it waits on behind it (each of those with its load's slowing, not its
 *    backlog, and no longer than the timeout it waits with, retries and back-off included). One
 *    instance then does at most `inFlight / hold` requests a second, and a part's capacity is the
 *    lower of that and the catalogue's: `250 * instances` for a service, `50 * instances` for a
 *    worker. A 2-second outside service leaves a worker instance 8 / 2.02 = 3.96 jobs a second.
 *    The hold of a part is smoothed over a few seconds (`HOLD_SMOOTHING`) and read a step late, so
 *    that a part and the ones it waits on cannot trade blows with each other.
 *  - **Backlog.** What arrives and what was left over wait to be served. The part serves up to its
 *    capacity (the same share of each flow's demand) and keeps the rest, so
 *    `backlog = backlog + arrivals - served`. A part passes on only what it served, to each of
 *    the parts behind it, so a saturated service shields its database and workers shield theirs.
 *    The backlog behind a queue is the jobs its workers have not yet taken up, and it is kept at
 *    the worker (and shown at the queue as well, spec 6.3). A queue that calls no worker keeps what
 *    it takes in.
 *  - **Cache, CDN, rate limiter.** A cache answers a share of the reads of a flow that is the
 *    flow's `hit_by_gb` at the cache's size, and a CDN 95% of the cacheable reads it is given
 *    (`curves.ts`); after a flush that is times the way back up. The misses go on, to whatever sits
 *    behind. A rate limiter passes at most `limit * callers` requests a second of a flow (many
 *    callers, no limit, when the flow lists none) and refuses the rest.
 *
 * ## What goes wrong, and how a design copes
 *
 * Every part has a chance of refusing an attempt (`ownFail`): the dead instances a balancer still
 * sends to (all of them when the part is called directly, for the 120 s; the first 10 s when a
 * load balancer is its caller, or is above it through limiters, caches and CDNs only), everything
 * when it is down (`db_down`, `queue_down`, `outside_down`, a killed single instance), what a rate
 * limiter drops, and what shedding turns away. A refused request is not served, so it is never
 * passed on. The rest, in the module that does it:
 *
 *  - **Events** (`events.ts`): spikes, abuse, kills, outages, slowness, a flush.
 *  - **Timeouts and retries, and who fails** (`outcomes.ts`): a call that runs past its timeout
 *    fails and is made again, with back-off; what the first attempt queued stays queued at the
 *    callee, so retries are load on it (`mul`) and a storm needs nothing more. A person sees a
 *    request fail after the users' own retries (`userFail`). A worker's jobs that do not work go
 *    back in the queue.
 *  - **Shedding** (a service with `shed`): a part that would keep more than half a second of work
 *    queued refuses at once what would not fit, the new arrivals first, in proportion for every flow.
 *  - **Duplicates** (a flow with `effect: "money"`, a write): a redundant copy of a request, a
 *    repeat (`repeat_share`) or a retry after a timeout, that reaches the database or outside
 *    service where the write ends and is served there is a duplicate effect, unless a part before
 *    it has dedupe on.
 *  - **Lost writes**: a queue over its max backlog drops what arrives, and a queue that is not
 *    durable drops its backlog when `queue_down` or a `kill` takes it. Both were acknowledged, so both are
 *    `lost`, not `failed`. A queue that is down refuses what arrives, which is `failed`.
 *  - **Autoscaling** (`autoscale.ts`) adds and removes instances of a service or a worker.
 *  - **Replica lag** (`replicaLag`): from the database's write utilisation and backlog of the
 *    second before. A read of a flow with `fresh_within_s`, served by a replica whose lag is over
 *    it, is stale.
 *
 * ## Latency
 *
 * A part's latency is `base * slow * congestion(utilisation) + backlog time`, where the backlog
 * time is what the backlog costs to clear, `backlog_work / capacity` seconds (none for a queue's
 * acknowledgement) and `slow` is what an event made of it. The congestion curve and the p99 are
 * in `curves.ts` and `paths.ts`: the p99 of a flow is the 99th percentile of the times of the ways
 * through its tree, times `TAIL_FACTOR` (2.5). The CDN's 20 ms is an edge hop that every request
 * through it pays, a miss as well as a hit. Neither p99 nor delay counts retries: they are what a
 * request that worked took the once.
 *
 * ## The totals
 *
 * Per flow: `requests` (the flow's own, without retries or repeats), `failed` (requests that
 * ended in failure for the person, after the users' retries), of which `rejected` are the ones
 * refused at once (a rate limiter, shedding, a part that was down, a dead instance, a queue that
 * was down) and the rest the ones that failed on a timeout, however far in; `lost` (acknowledged,
 * then dropped), `duplicates`, `repeats` (the redundant copies of a money flow that reached the
 * point of effect, whether or not something deduped them: what a duplicate is out of) and
 * `stale`. `fail_share` and `stale_share` of a sample are those of the second; its `requests`,
 * `lost`, `repeats` and `duplicates` are sums over the ten seconds from it, so that the checks can
 * judge an event's span. The cost is `monthlyCost` of each part, with the average number of
 * instances over the window for a part with instances (autoscaled ones included, a dead one still
 * paid for).
 *
 * ## The checks and the first to give way
 *
 * One second goes in this order: the flows' rates; autoscaling's new instances and `events.partsAt`
 * (dead, down, slow, warm-up); what reaches each node (`inReq`, the retries of the second before
 * in it); the hit rates; `servePart` for each part in `plan.order` (what was asked of it and the
 * retries among that, kills, shedding, a queue's limit, a worker that cannot pull, `passOn` with
 * duplicates, stale reads and a worker's jobs that go back); the parts' latency; `outcomes.run`
 * (who works, `userFail`, next second's `mul`); `holdOf`; `paths.run` (only in the seconds a sample
 * is taken: the p99 and the delay go into a sample and nowhere else, and nothing carries over from
 * the second before); `record` (peaks, totals, the sample and its ten-second counts); the watch
 * for the first part to give way (`giveway.ts`); and autoscaling's decision. At the end `judge` (`checks.ts`) reads the samples and totals for the
 * verdicts, over the spans the events ran (`events.starts` and `ends`), and `firstToGiveWay` names
 * the part. Neither adds a clock or a random number: they read what the loop wrote.
 */

export const ENGINE_VERSION = '1'

/** Seconds between two samples (defined with the clock, which `checks` also reads). */
export { SAMPLE_EVERY_S }

/** How much of the change in a part's hold time one step takes up. */
const HOLD_SMOOTHING = 0.2

/** A part with no instances left still divides by something. */
const MIN_SPEED = 1e-6

export function runDay(given: LiveScenario, design: DesignGraph): RunResult {
  // A `must_handle` index is the problem's to check; any index is fine here.
  const checked = validateScenario(given, Number.MAX_SAFE_INTEGER)
  if ('error' in checked) throw new Error(checked.error)
  const scenario = checked.scenario
  const plan = buildPlan(design, scenario)
  const { parts, flows, nodePart, nodeFlow, nodeParent, nodeRel, nodeAbs, kids, roots, partNodes, partFlows } = plan
  const { deferred, feeds, fedBy, noRoute, order, replicaOf } = plan
  // The lists the loop walks, by name: a property read of `partNodes.start` in a hot loop is slower than the array.
  const { start: pnStart, list: pnList } = partNodes
  const { start: pfStart, list: pfList } = partFlows
  const { start: kidStart, list: kidList } = kids
  const { start: rootStart, list: rootList } = roots
  const { start: feedStart, list: feedList } = feeds
  const P = parts.length
  const F = flows.length
  const N = plan.nodeCount
  const start = toSeconds(scenario.window[0])
  const end = toSeconds(scenario.window[1])
  const steps = Math.max(0, end - start)
  const rng = mulberry32(scenario.seed)
  // Imported constants, as locals: in the loop a name from another module is a property read.
  const every = SAMPLE_EVERY_S
  const shedWait = SHED_WAIT_S
  const model = modelOf(plan, scenario)
  const inFlightOf = Float64Array.from(model, m => m.inFlight)
  const readRateOf = Float64Array.from(model, m => m.readRate)
  const baseOf = Float64Array.from(model, m => m.baseS)

  // ---- what does not change from step to step
  const lines = flows.map(rateLine)
  const noise = flows.map(flow => flow.noise ?? 0)
  const isWrite = flows.map(flow => flow.op === 'write')
  const callers = flows.map(flow => flow.callers ?? Infinity)
  const repeat = flows.map(flow => flow.repeat_share ?? 0)
  const isMoney = flows.map(flow => flow.effect === 'money' && flow.op === 'write')
  const anyMoney = isMoney.some(m => m)
  const staleAfter = flows.map(flow => (flow.op === 'read' && flow.fresh_within_s !== undefined ? flow.fresh_within_s : Infinity))
  const anyFresh = staleAfter.some(limit => limit !== Infinity)
  const flags = (test: (part: (typeof parts)[number], p: number) => boolean): Uint8Array =>
    Uint8Array.from(parts.map((part, p) => (test(part, p) ? 1 : 0)))
  const isQueue = flags(part => part.kind === 'queue')
  const isFront = flags(part => part.kind === 'cache' || part.kind === 'cdn')
  const isLimiter = flags(part => part.kind === 'rate_limiter')
  const isWorker = flags(part => part.kind === 'worker')
  const isReplica = flags(part => part.kind === 'replica')
  const sheds = flags(part => part.kind === 'service' && part.knobs.shed)
  const dedupes = flags(part => (part.kind === 'service' || part.kind === 'worker') && part.knobs.dedupe)
  const durable = flags(part => part.kind === 'queue' && part.knobs.durable)
  const limits = parts.map(part => (part.kind === 'rate_limiter' ? part.knobs.limit_per_caller : 0))
  const maxBacklog = parts.map(part => (part.kind === 'queue' ? part.knobs.max_backlog : Infinity))
  // A queue that calls no worker keeps what it takes in.
  const keeps = flags((part, p) => part.kind === 'queue' && feedStart[p] === feedStart[p + 1])
  // The queues that feed each worker.
  const feeders: number[][] = parts.map(() => [])
  for (let q = 0; q < P; q += 1) {
    for (let i = feedStart[q]; i < feedStart[q + 1]; i += 1) feeders[feedList[i]].push(q)
  }
  // Seconds of a part's time one request of a flow takes at speed 1, and the shares of a flow its nodes have.
  const cost = new Float64Array(P * F)
  const absSum = new Float64Array(P * F)
  for (let p = 0; p < P; p += 1) {
    for (let i = pfStart[p]; i < pfStart[p + 1]; i += 1) {
      const f = pfList[i]
      const rate = flows[f].op === 'read' ? readRateOf[p] : model[p].writeRate
      const work = flows[f].work
      const units = work !== undefined && work[parts[p].kind] !== undefined ? (work[parts[p].kind] as number) : 1
      cost[p * F + f] = rate > 0 && rate !== Infinity ? units / rate : 0
    }
  }
  for (let n = 0; n < N; n += 1) absSum[nodePart[n] * F + nodeFlow[n]] += nodeAbs[n]
  let anyDeferred = false
  for (let n = 0; n < N; n += 1) if (deferred[n] === 1) anyDeferred = true
  // The hit rate of each cache and CDN node before anything flushes it.
  const hitBase = new Float64Array(N)
  for (let n = 0; n < N; n += 1) {
    const part = parts[nodePart[n]]
    if (part.kind === 'cdn') hitBase[n] = CDN_HIT
    else if (part.kind === 'cache') hitBase[n] = cacheHitRate(flows[nodeFlow[n]].hit_by_gb, part.knobs.size_gb)
  }
  // A node is behind a balancer when the part that calls it is one, or is a limiter, a cache, a CDN or
  // another balancer that is itself behind one: those pass the balancer's traffic on, so its health
  // checks still drop a dead instance. A service or a worker in between breaks the chain, because the
  // checks never reach past it. And a write that ends at a node can be a duplicate effect.
  const viaBalancer = new Uint8Array(N)
  const dedupedBefore = new Uint8Array(N)
  const isEffect = new Uint8Array(N)
  const isReach = new Uint8Array(N)
  for (let n = 0; n < N; n += 1) {
    const parent = nodeParent[n]
    if (parent >= 0) {
      const above = parts[nodePart[parent]].kind
      viaBalancer[n] = above === 'load_balancer' || (viaBalancer[parent] === 1 && (above === 'rate_limiter' || above === 'cache' || above === 'cdn')) ? 1 : 0
      dedupedBefore[n] = dedupedBefore[parent] === 1 || dedupes[nodePart[parent]] === 1 ? 1 : 0
    }
    const kind = parts[nodePart[n]].kind
    // Where a money write ends: a copy served there is a duplicate effect unless something before it dedupes.
    isReach[n] = isMoney[nodeFlow[n]] && (kind === 'database' || kind === 'outside') ? 1 : 0
    isEffect[n] = isReach[n] === 1 && dedupedBefore[n] === 0 ? 1 : 0
  }

  // ---- state, by part, by node and by flow
  const instances = new Float64Array(P)
  for (let p = 0; p < P; p += 1) instances[p] = model[p].instances
  const util = new Float64Array(P)
  // What each part could do in the second, for the sample: `speedOf`'s, or none when nothing could answer.
  const speedNow = new Float64Array(P)
  const writeUtil = new Float64Array(P)
  const wait = new Float64Array(P)
  const service = new Float64Array(P)
  const latency = new Float64Array(P)
  const hold = new Float64Array(P)
  const lag = new Float64Array(P)
  const back = new Float64Array(P * F)
  const inReq = new Float64Array(N)
  const carry = new Float64Array(N)
  const dupIn = new Float64Array(N)
  const dupCarry = new Float64Array(N)
  const hitNow = new Float64Array(N)
  const ownFail = new Float64Array(N)
  const rate = new Float64Array(F)
  const inFlow = new Float64Array(F)
  const served = new Float64Array(F)
  const lostNow = new Float64Array(F)
  const dupNow = new Float64Array(F)
  const copyNow = new Float64Array(F)
  const staleNow = new Float64Array(F)

  const events = createEvents(
    scenario,
    flows,
    P,
    p => {
      const part = parts[p]
      return part.kind === 'database' && part.knobs.standby
    },
    scenario.cache_warmup_s ?? DEFAULT_WARMUP_S,
  )
  const { down: evDown, dead: evDead, undetected: evUndetected, slow: evSlow, warm: evWarm } = events
  const { spike: evSpike, gated: evGated, abuseOn: evAbuseOn } = events
  const scaleLimit = parts.map(part => ((part.kind === 'service' || part.kind === 'worker') && part.knobs.autoscale_max !== null ? part.knobs.autoscale_max : 0))
  const autoscaler = createAutoscaler(scaleLimit, parts.map((_, p) => model[p].instances), instances, util)
  const outcomes = createOutcomes({ plan, users: scenario.users, service, latency, hitNow, ownFail })
  const paths = createPaths(plan, latency, hitNow)
  const { kidsNo, kidsOk, mul, rDup, userFail, errShare } = outcomes

  // ---- what is written at the end
  // For the first to give way: what each part was asked this second, and the retries among that.
  const asked = new Float64Array(P)
  const retried = new Float64Array(P)
  const holds = new Float64Array(P)
  const full = new Uint8Array(P)
  const anyQueue = isQueue.some(q => q === 1)
  // The counts a sample carries: a flow's sums over the ten seconds from it, flushed at the end of the block.
  const blockRequests = new Float64Array(F)
  const blockLost = new Float64Array(F)
  const blockRepeats = new Float64Array(F)
  const blockDuplicates = new Float64Array(F)
  const blockOpen = new Array<Sample['flows'][string]>(F)
  const peakUtil = new Float64Array(P).fill(-1)
  const peakAt = new Float64Array(P)
  const peakBack = new Float64Array(P)
  const instanceSum = new Float64Array(P)
  const requests = new Float64Array(F)
  const failedSum = new Float64Array(F)
  const rejectedSum = new Float64Array(F)
  const lostSum = new Float64Array(F)
  const dupSum = new Float64Array(F)
  const repeatSum = new Float64Array(F)
  const staleSum = new Float64Array(F)
  const samples: Sample[] = []
  const flowIds = flows.map(flow => flow.id)
  const partIds = parts.map(part => part.id)

  /** Instances that can answer right now: none when the part is down. */
  const healthyOf = (p: number): number => {
    if (evDown[p] === 1) return 0
    return instances[p] - Math.min(evDead[p], instances[p])
  }

  // A part's speed: healthy instances, times how much of each instance's catalogue rate its
  // in-flight limit leaves (spec 6.3). Kills and autoscaling change the instances before this runs.
  const speedOf = (p: number, whole: boolean): number => {
    let speed = whole ? instances[p] : instances[p] - Math.min(evDead[p], instances[p])
    if (inFlightOf[p] > 0) {
      const one = readRateOf[p]
      const byHold = inFlightOf[p] / hold[p]
      if (byHold < one) speed *= byHold / one
    }
    return speed > MIN_SPEED ? speed : MIN_SPEED
  }

  // How long a request holds a thread of a service or a worker, as a smoothed average over its nodes.
  const holdOf = (p: number, initial: boolean): void => {
    if (inFlightOf[p] <= 0) return
    const own = baseOf[p] * evSlow[p]
    let weights = 0
    let held = 0
    for (let i = pnStart[p]; i < pnStart[p + 1]; i += 1) {
      const n = pnList[i]
      const w = initial ? nodeAbs[n] : inReq[n]
      weights += w
      held += w * (own + kidsNo[n])
    }
    if (weights <= 0) {
      for (let i = pnStart[p]; i < pnStart[p + 1]; i += 1) {
        const n = pnList[i]
        weights += nodeAbs[n]
        held += nodeAbs[n] * (own + kidsNo[n])
      }
    }
    const now = weights > 0 ? held / weights : own
    hold[p] = initial ? now : hold[p] + HOLD_SMOOTHING * (now - hold[p])
  }

  // Before the first step every part is idle: its service time is its base, and so is its hold.
  for (let p = 0; p < P; p += 1) {
    service[p] = baseOf[p]
    latency[p] = baseOf[p]
    hold[p] = baseOf[p]
  }
  for (let n = 0; n < N; n += 1) hitNow[n] = hitBase[n]
  outcomes.run()
  for (let p = 0; p < P; p += 1) holdOf(p, true)

  /** The requests a part holds back, all flows together. A queue's are the jobs its workers have not taken up. */
  const held = (p: number): number => {
    let sum = 0
    for (let i = pfStart[p]; i < pfStart[p + 1]; i += 1) sum += back[p * F + pfList[i]]
    return sum
  }
  const backlogOf = (p: number): number => {
    let sum = held(p)
    if (isQueue[p] === 1) {
      for (let i = feedStart[p]; i < feedStart[p + 1]; i += 1) {
        const worker = feedList[i]
        sum += held(worker) / fedBy[worker]
      }
    }
    return sum
  }

  const watch = createWatch(parts, { backlog: holds, healthy: healthyOf, asked, retried, full, canFail: events.count > 0 })
  let watching = true

  /** What a part served, shared among its nodes, goes on to the nodes behind them. */
  const passOn = (p: number): void => {
    const worker = isWorker[p] === 1
    const replica = isReplica[p] === 1
    for (let i = pnStart[p]; i < pnStart[p + 1]; i += 1) {
      const n = pnList[i]
      const f = nodeFlow[n]
      let out =
        inFlow[f] > 0
          ? served[f] * (inReq[n] / inFlow[f])
          : served[f] * (nodeAbs[n] / absSum[p * F + f])
      // The part of what arrived that is a redundant copy: a repeat, or a retry after a timeout.
      const copy = anyMoney && isMoney[f] && inReq[n] > 0 ? dupIn[n] / inReq[n] : 0
      if (isFront[p] === 1) {
        out *= 1 - hitNow[n]
      } else if (isLimiter[p] === 1) {
        const allowed = limits[p] * callers[f] * nodeAbs[n]
        if (out > allowed) {
          ownFail[n] = 1 - (1 - ownFail[n]) * (allowed / out)
          out = allowed
        }
      }
      if (isReach[n] === 1) copyNow[f] += out * copy
      if (isEffect[n] === 1) dupNow[f] += out * copy
      if (replica && staleAfter[f] < lag[p]) staleNow[f] += out
      if (worker) back[p * F + f] += out * (1 - kidsOk[n])
      const money = anyMoney && isMoney[f]
      for (let j = kidStart[n]; j < kidStart[n + 1]; j += 1) {
        const kid = kidList[j]
        const asked = out * nodeRel[kid]
        if (deferred[kid] === 1) carry[kid] += asked * mul[kid]
        else inReq[kid] += asked * mul[kid]
        if (money) {
          const copies = asked * (copy * mul[kid] + (1 - copy) * rDup[kid])
          if (deferred[kid] === 1) dupCarry[kid] += copies
          else dupIn[kid] += copies
        }
      }
    }
  }

  /** One part: serve what is asked of it, keep the rest, and pass on what it served. */
  const servePart = (p: number): void => {
    const first = pfStart[p]
    const last = pfStart[p + 1]
    const nodeFirst = pnStart[p]
    const nodeLast = pnStart[p + 1]
    if (first === last) {
      util[p] = 0
      writeUtil[p] = 0
      wait[p] = 0
      speedNow[p] = healthyOf(p)
      return
    }
    const worker = isWorker[p] === 1
    if (watching) {
      // What was asked of the part, before it refuses or drops any of it, and the retries among that.
      let sum = 0
      let again = 0
      for (let i = nodeFirst; i < nodeLast; i += 1) {
        const n = pnList[i]
        sum += inReq[n]
        if (mul[n] !== 1) again += inReq[n] - inReq[n] / mul[n]
      }
      asked[p] = sum
      retried[p] = again
    }
    const dead = Math.min(evDead[p], instances[p])
    // A part nothing can answer from turns away everything it is asked. (A worker's jobs wait in the queue.)
    if (!worker && (evDown[p] === 1 || instances[p] - dead <= 0)) {
      for (let i = nodeFirst; i < nodeLast; i += 1) {
        const n = pnList[i]
        ownFail[n] = 1
        inReq[n] = 0
        dupIn[n] = 0
      }
      util[p] = 0
      writeUtil[p] = 0
      wait[p] = 0
      speedNow[p] = 0
      return
    }
    for (let i = first; i < last; i += 1) inFlow[pfList[i]] = 0
    // Requests that go to a dead instance fail: all of those behind a part called directly, and
    // only the first seconds' of those behind a balancer.
    for (let i = nodeFirst; i < nodeLast; i += 1) {
      const n = pnList[i]
      let fr = 0
      if (!worker && dead > 0) fr = (viaBalancer[n] === 1 ? Math.min(evUndetected[p], dead) : dead) / instances[p]
      ownFail[n] = fr
      if (fr > 0) {
        inReq[n] *= 1 - fr
        if (anyMoney) dupIn[n] *= 1 - fr
      }
      inFlow[nodeFlow[n]] += inReq[n]
    }
    // A queue over its max backlog drops what arrives: it was acknowledged, so it is lost.
    if (isQueue[p] === 1) {
      let arriving = 0
      for (let i = first; i < last; i += 1) arriving += inFlow[pfList[i]]
      const room = maxBacklog[p] - backlogOf(p)
      if (arriving > room && arriving > 0) {
        full[p] = 1
        const drop = room > 0 ? (arriving - room) / arriving : 1
        for (let i = first; i < last; i += 1) {
          const f = pfList[i]
          lostNow[f] += inFlow[f] * drop
          inFlow[f] *= 1 - drop
        }
        for (let i = nodeFirst; i < nodeLast; i += 1) {
          const n = pnList[i]
          inReq[n] *= 1 - drop
          if (anyMoney) dupIn[n] *= 1 - drop
        }
      }
    }
    const speed = speedOf(p, worker && instances[p] - dead <= 0)
    speedNow[p] = speed
    const keep = keeps[p] === 1
    let load = 0
    let writes = 0
    let demand = 0
    for (let i = first; i < last; i += 1) {
      const f = pfList[i]
      const c = cost[p * F + f]
      load += inFlow[f] * c
      if (isWrite[f]) writes += inFlow[f] * c
      demand += (inFlow[f] + (keep ? 0 : back[p * F + f])) * c
    }
    load /= speed
    writes /= speed
    demand /= speed
    util[p] = load
    writeUtil[p] = writes
    // Shedding: what would have to wait more than half a second is turned away at once.
    if (sheds[p] === 1 && load > 0 && demand - 1 > shedWait) {
      const refused = Math.min(1, (demand - 1 - shedWait) / load)
      for (let i = first; i < last; i += 1) inFlow[pfList[i]] *= 1 - refused
      for (let i = nodeFirst; i < nodeLast; i += 1) {
        const n = pnList[i]
        ownFail[n] = 1 - (1 - ownFail[n]) * (1 - refused)
        inReq[n] *= 1 - refused
        if (anyMoney) dupIn[n] *= 1 - refused
      }
      demand -= refused * load
    }
    // A worker takes no job while every queue that feeds it is gone (down, or killed), or when none of it is alive.
    let frozen = worker && instances[p] - dead <= 0
    if (worker && !frozen && feeders[p].length > 0) {
      frozen = true
      for (const q of feeders[p]) if (evDown[q] === 0 && instances[q] - Math.min(evDead[q], instances[q]) > 0) frozen = false
    }
    const share = frozen ? 0 : demand > 1 ? 1 / demand : 1
    let waiting = 0
    let holding = 0
    for (let i = first; i < last; i += 1) {
      const f = pfList[i]
      const at = p * F + f
      const have = inFlow[f] + (keep ? 0 : back[at])
      const done = have * share
      served[f] = done
      back[at] = keep ? back[at] + done : have - done
      waiting += back[at] * cost[at]
      holding += back[at]
    }
    if (!keep) passOn(p)
    if (worker) {
      // The jobs that did not work are back in the queue by now.
      waiting = 0
      holding = 0
      for (let i = first; i < last; i += 1) {
        const at = p * F + pfList[i]
        waiting += back[at] * cost[at]
        holding += back[at]
      }
    }
    holds[p] = holding
    wait[p] = isQueue[p] === 1 ? 0 : waiting / speed
  }

  const record = (t: number, k: number): void => {
    for (let p = 0; p < P; p += 1) {
      instanceSum[p] += instances[p]
      if (util[p] > peakUtil[p]) {
        peakUtil[p] = util[p]
        peakAt[p] = t
        peakBack[p] = backlogOf(p)
      }
    }
    for (let f = 0; f < F; f += 1) {
      const failing = noRoute[f] === 1 ? rate[f] : rate[f] * userFail[f]
      requests[f] += rate[f]
      failedSum[f] += failing
      if (noRoute[f] === 0) rejectedSum[f] += failing * errShare[f]
      lostSum[f] += lostNow[f]
      dupSum[f] += dupNow[f]
      repeatSum[f] += copyNow[f]
      staleSum[f] += staleNow[f] < rate[f] ? staleNow[f] : rate[f]
      blockRequests[f] += rate[f]
      blockLost[f] += lostNow[f]
      blockRepeats[f] += copyNow[f]
      blockDuplicates[f] += dupNow[f]
    }
    if (k % every === 0) {
      const sampleFlows: Sample['flows'] = {}
      for (let f = 0; f < F; f += 1) {
        const lost = noRoute[f] === 1
        const entry = {
          rps: rate[f],
          p99_ms: lost ? 0 : paths.p99[f],
          fail_share: lost ? 1 : rate[f] > 0 ? userFail[f] : 0,
          delay_s: lost ? 0 : paths.delay[f],
          stale_share: rate[f] > 0 ? Math.min(1, staleNow[f] / rate[f]) : 0,
          requests: 0,
          lost: 0,
          repeats: 0,
          duplicates: 0,
        }
        sampleFlows[flowIds[f]] = entry
        blockOpen[f] = entry
      }
      const sampleParts: Sample['parts'] = {}
      for (let p = 0; p < P; p += 1) {
        sampleParts[partIds[p]] = { util: util[p], backlog: backlogOf(p), instances: healthyOf(p), speed: speedNow[p] }
      }
      samples.push({ t, flows: sampleFlows, parts: sampleParts })
    }
    // The ten seconds from a sample are added up into it when they are over, or when the window is.
    if (k % every === every - 1 || k === steps - 1) {
      for (let f = 0; f < F; f += 1) {
        const entry = blockOpen[f]
        entry.requests = blockRequests[f]
        entry.lost = blockLost[f]
        entry.repeats = blockRepeats[f]
        entry.duplicates = blockDuplicates[f]
        blockRequests[f] = 0
        blockLost[f] = 0
        blockRepeats[f] = 0
        blockDuplicates[f] = 0
      }
    }
  }

  // ---- events that need the design: a non-durable queue that goes down loses what it held, and
  // an event hits the part of its kind with the most arrivals, estimated from this second's rates.
  const loseBacklog = (q: number): void => {
    for (let i = pfStart[q]; i < pfStart[q + 1]; i += 1) {
      const f = pfList[i]
      lostNow[f] += back[q * F + f]
      back[q * F + f] = 0
    }
    for (let i = feedStart[q]; i < feedStart[q + 1]; i += 1) {
      const w = feedList[i]
      for (let j = pfStart[w]; j < pfStart[w + 1]; j += 1) {
        const f = pfList[j]
        const mine = back[w * F + f] / fedBy[w]
        lostNow[f] += mine
        back[w * F + f] -= mine
      }
    }
  }
  const started = (kind: LiveEvent['kind'], p: number): void => {
    if ((kind === 'queue_down' || kind === 'kill') && isQueue[p] === 1 && durable[p] === 0) loseBacklog(p)
  }
  const pick = createPicker(plan, rate, hitBase)

  // ---- one second
  let wasCold = false
  for (let k = 0; k < steps; k += 1) {
    const t = start + k
    // The rate of each flow, one draw each in flow order whatever happens to it.
    if (events.count > 0) events.flowsAt(t)
    for (let f = 0; f < F; f += 1) {
      const r = rng()
      const sent = evGated[f] === 1 && evAbuseOn[f] === 0 ? 0 : 1
      rate[f] = lineAt(lines[f], t) * (1 + noise[f] * (2 * r - 1)) * evSpike[f] * sent
      lostNow[f] = 0
      dupNow[f] = 0
      copyNow[f] = 0
      staleNow[f] = 0
    }
    if (watching && anyQueue) full.fill(0)
    if (autoscaler.count > 0) autoscaler.begin(t)
    if (events.count > 0) events.partsAt(t, pick, started)
    ownFail.fill(0)
    // What reaches each node: what was carried over, and what Users hands the first parts, with
    // the retries and repeats that go with it.
    if (anyDeferred) {
      for (let n = 0; n < N; n += 1) {
        inReq[n] = carry[n]
        carry[n] = 0
        dupIn[n] = dupCarry[n]
        dupCarry[n] = 0
      }
    } else {
      inReq.fill(0)
      if (anyMoney) dupIn.fill(0)
    }
    for (let f = 0; f < F; f += 1) {
      for (let i = rootStart[f]; i < rootStart[f + 1]; i += 1) {
        const n = rootList[i]
        inReq[n] += rate[f] * (1 + repeat[f]) * nodeRel[n] * mul[n]
        if (isMoney[f]) dupIn[n] += rate[f] * nodeRel[n] * (repeat[f] * mul[n] + rDup[n])
      }
    }
    // The hit rates are the base ones, times how warm a flushed cache is: only while one is, and once more after.
    if (events.hasFlush) {
      let cold = false
      for (let p = 0; p < P; p += 1) if (evWarm[p] !== 1) cold = true
      if (cold || wasCold) for (let n = 0; n < N; n += 1) hitNow[n] = hitBase[n] * evWarm[nodePart[n]]
      wasCold = cold
    }
    // A replica is as far behind as its database's writes of the second before make it.
    if (anyFresh) {
      for (let p = 0; p < P; p += 1) {
        const owner = replicaOf[p]
        if (owner >= 0) lag[p] = replicaLag(writeUtil[owner], wait[owner])
      }
    }

    for (let i = 0; i < P; i += 1) servePart(order[i])

    for (let p = 0; p < P; p += 1) {
      service[p] = baseOf[p] * evSlow[p] * congestion(util[p])
      latency[p] = service[p] + wait[p]
    }
    outcomes.run()
    for (let p = 0; p < P; p += 1) holdOf(p, false)
    // The p99 and the delay are read only into a sample, and do not depend on the seconds before.
    if (k % every === 0) paths.run()
    record(t, k)
    if (watching) {
      watch.second(t)
      watching = watch.active
    }
    if (autoscaler.count > 0) autoscaler.end(t)
  }

  // ---- the day, summed up
  let cost_inr = 0
  parts.forEach((part, p) => {
    const average = steps > 0 ? instanceSum[p] / steps : instances[p]
    cost_inr += monthlyCost(part, average, model[p].dbSize)
  })
  const budget = scenario.checks.filter(check => check.kind === 'budget' && check.inr !== undefined)[0]
  const totals: RunResult['totals'] = {}
  flows.forEach((flow, f) => {
    totals[flow.id] = {
      requests: Math.round(requests[f]),
      failed: Math.round(failedSum[f]),
      lost: Math.round(lostSum[f]),
      rejected: Math.round(rejectedSum[f]),
      duplicates: Math.round(dupSum[f]),
      repeats: Math.round(repeatSum[f]),
      stale: Math.round(staleSum[f]),
    }
  })
  // What each event lasted as it ran, for the checks that are judged during one.
  const spans: Record<string, Span> = Object.create(null) as Record<string, Span>
  scenario.events.forEach((event, e) => {
    spans[event.id] = [events.starts[e], events.ends[e]]
  })
  return {
    engine_version: ENGINE_VERSION,
    scenario_version: scenario.version,
    seed: scenario.seed,
    samples,
    checks: judge(scenario, samples, totals, cost_inr, spans),
    first_to_give_way: firstToGiveWay(watch),
    cost_inr,
    budget_inr: budget === undefined || budget.inr === undefined ? null : budget.inr,
    peaks: parts.map((part, p) => ({
      part: part.id,
      util: peakUtil[p] < 0 ? 0 : peakUtil[p],
      at: peakAt[p],
      backlog: peakBack[p],
    })),
    warnings: plan.warnings,
    totals,
  }
}
