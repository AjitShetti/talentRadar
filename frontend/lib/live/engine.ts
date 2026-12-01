import { toSeconds } from './clock'
import { modelOf } from './model'
import { monthlyCost } from './parts'
import { buildPlan } from './plan'
import { mulberry32 } from './rng'
import type { DesignGraph, Flow, LiveScenario, RunResult, Sample } from './types'

/**
 * Live day's engine (spec 6.3, 8): `runDay(scenario, design)` runs a design through a simulated day
 * in one-second steps and returns what happened, every ten seconds. Pure TypeScript with no DOM,
 * no React and no network. It is deterministic: the same `ENGINE_VERSION`, scenario version and
 * design give the same result bit for bit, on any machine. Nothing here draws on the platform's
 * random numbers or clock (a flow's noise comes from `mulberry32(seed)`), nothing iterates an
 * object whose order is not fixed, and arithmetic is only `+ - * /`, `min`, `max` and `floor`, which
 * every machine does the same way. Parts and flows are walked in the order of their ids.
 * A scenario is expected to have been through `validateScenario`; the engine does not check it again.
 *
 * ## The model, one step at a time
 *
 * Each flow is a rate of requests a second: its points, joined by straight lines, flat before the
 * first and after the last, times `1 + noise * (2r - 1)` where `r` is the next number of the
 * seeded stream (one draw a flow a step, in flow-id order, noise or none). The flow's requests are
 * handed to the parts Users calls, by the route (`route.ts`), and from part to part:
 *
 *  - **Load.** A part's arrivals are requests a second times the work a request costs at its kind
 *    (`flow.work[kind] ?? 1`). Capacity is what one instance takes (spec 6.1) times its healthy
 *    instances. A database has a capacity for reads and another for writes, so a request costs a
 *    part `work / rate` of its time, and the load is the sum of those, which is the same thing as
 *    arrivals over capacity when a part does one kind of work. **Utilisation** is that load.
 *  - **In flight.** A service instance holds at most 64 requests at once and a worker instance 8
 *    jobs, each for as long as the request spends there: the part's own base latency and the time
 *    of everything it waits on behind it (each of those with its load's slowing, not its
 *    backlog). One instance then does at most `inFlight / hold` requests a second, and a part's
 *    capacity is the lower of that and the catalogue's: `250 * instances` for a service, `50 *
 *    instances` for a worker. A 2-second outside service leaves a worker instance 8 / 2.02 = 3.96
 *    jobs a second. The hold of a part is smoothed over a few seconds (`HOLD_SMOOTHING`) and read a
 *    step late, so that a part and the ones it waits on cannot trade blows with each other.
 *  - **Backlog.** What arrives and what was left over wait to be served. The part serves up to its
 *    capacity (the same share of each flow's demand) and keeps the rest, so
 *    `backlog = backlog + arrivals - served`. Nothing is dropped: an overloaded part just builds
 *    backlog (timeouts, shedding and the limit of a queue are Task 4's). A part passes on only what
 *    it served, to each of the parts behind it, so a saturated service shields its database and
 *    workers shield theirs. The backlog behind a queue is the jobs its workers have not yet taken
 *    up, and it is kept at the worker (and shown at the queue as well, spec 6.3). A queue that
 *    calls no worker keeps what it takes in.
 *  - **Cache, CDN, rate limiter.** A cache answers a share of the reads of a flow that is the
 *    flow's `hit_by_gb` at the cache's size: between two listed sizes in a line, from zero in a
 *    line up to the first, flat after the last, and none for a flow that lists none. A CDN answers
 *    95% of the cacheable reads it is given (`CDN_HIT`). The misses go on, to whatever sits behind
 *    the cache or the CDN. A rate limiter passes at most `limit * callers` requests a second of a
 *    flow (many callers, no limit, when the flow lists none) and drops the rest: those fail.
 *
 * ## Latency
 *
 * A part's latency is `base * congestion(utilisation) + backlog time`, where the backlog time is
 * what the backlog costs to clear, `backlog_work / capacity` seconds (none for a queue's
 * acknowledgement). The congestion curve is the builder's, within the spec's rules (steep above
 * 80%, a function of its input, a saturated part's wait growing with its backlog):
 *
 *     congestion(u) = 1 + x^6 / (1 - x)    with x = min(u, 0.97)
 *
 * It is 1 for an idle part, 1.03 at 50%, 1.4 at 70%, 2.3 at 80%, 6.3 at 90%, 16 at 95%, and stops
 * at 29 from 97% on, so that the saturated part's latency grows by its backlog and nothing else.
 *
 * A request's latency is the sum along the path it takes. A flow has several paths (a hit and a
 * miss, a read that goes to this replica or that one), each with a probability; the **p99** of the
 * flow is the 99th percentile of the paths' latencies, the sum over the nodes the request waits
 * for, **times `TAIL_FACTOR` (2.5)**: a fixed multiple that stands for the bad luck of one request
 * in a hundred (the result page says the numbers are a model). The **delay** of a flow is the
 * same percentile of the sum over everything the request sets off, the work behind a queue
 * included, as seconds with no tail factor: a wait in a queue is not bad luck. For a flow that
 * has no queue the delay is how long the person waits.
 *
 * The CDN's 20 ms is an edge hop that every request through it pays, a miss as well as a hit.
 *
 * ## Cost
 *
 * `monthlyCost` of each part, with the average number of instances over the window for a part with
 * instances, and the size of the database a read replica follows.
 *
 * ## Where Task 4 and Task 5 hook in
 *
 * One second of `runDay` goes in this order, and each state array (by part, by node or by flow)
 * is written in one place: the flows' rates (`rate`: spikes and abuse multiply it here, and retries
 * add to the nodes Users calls); what reaches each node (`inReq`, and `carry` for a back arrow);
 * the cache and CDN hit rates of the second (`hitNow`: a flush lowers them); then `servePart` for
 * each part in `plan.order`, which does the capacity (`speedOf`: kills and autoscaling change
 * `instances` before it, a down part has no speed), the backlog (shedding, a queue's limit and a
 * non-durable queue's loss go here, on `back`) and `passOn` (timeouts and retries add to what a
 * node hands its kids; the rate limiter's drops are counted in `rejected`); then the part's
 * latency, `sumBelow` and `holdOf` (a caller's timeout caps what it waits on in `sumBelow`),
 * `flowLatency` (`p99`, `delay`) and `record`, where `fail_share`, `stale_share`, the totals and
 * the peaks are written. `writeUtil` is each part's share of its load that is writes, kept for the
 * replicas' lag. Task 5 reads `samples` and fills `checks` and `first_to_give_way`.
 */

export const ENGINE_VERSION = '1'

/** The p99 of a flow is its path's latency times this (spec 6.3: a fixed tail factor). */
export const TAIL_FACTOR = 2.5

/** Seconds between two samples. */
export const SAMPLE_EVERY_S = 10

/** The share of cacheable reads a CDN answers. My call: the spec gives it no hit rate. */
export const CDN_HIT = 0.95

/** Past this load a part's service time stops growing; its backlog is what grows then. */
const SATURATION = 0.97

/** How much of the change in a part's hold time one step takes up. */
const HOLD_SMOOTHING = 0.2

/** A part with no instances left still divides by something. */
const MIN_SPEED = 1e-6

// ------------------------------------------------------------------------------------ curves

/** How much slower a part is at utilisation `u` than idle (the header has the numbers). */
export function congestion(u: number): number {
  const x = u > 0 ? (u < SATURATION ? u : SATURATION) : 0
  const x2 = x * x
  return 1 + (x2 * x2 * x2) / (1 - x)
}

/** The hit rate of a cache of `gb` GB from the flow's listed `[GB, rate]` points, in size order. */
export function cacheHitRate(points: [number, number][] | undefined, gb: number): number {
  if (points === undefined || points.length === 0) return 0
  const first = points[0]
  if (gb <= first[0]) return first[1] * (gb > 0 ? gb / first[0] : 0)
  for (let i = 1; i < points.length; i += 1) {
    const [lowGb, lowRate] = points[i - 1]
    const [highGb, highRate] = points[i]
    if (gb <= highGb) return lowRate + ((gb - lowGb) / (highGb - lowGb)) * (highRate - lowRate)
  }
  return points[points.length - 1][1]
}

interface RateLine {
  at: number[]
  level: number[]
}

function rateLine(flow: Flow): RateLine {
  return { at: flow.rate.map(p => toSeconds(p[0])), level: flow.rate.map(p => p[1]) }
}

function lineAt(line: RateLine, t: number): number {
  const n = line.at.length
  if (n === 0) return 0
  if (t <= line.at[0]) return line.level[0]
  for (let i = 1; i < n; i += 1) {
    if (t <= line.at[i]) {
      const span = line.at[i] - line.at[i - 1]
      if (span <= 0) return line.level[i]
      return line.level[i - 1] + ((t - line.at[i - 1]) / span) * (line.level[i] - line.level[i - 1])
    }
  }
  return line.level[n - 1]
}

/** A flow's requests a second at a second of the day, before noise. */
export function flowRateAt(flow: Flow, seconds: number): number {
  return lineAt(rateLine(flow), seconds)
}

// ---------------------------------------------------------------------------------- the run

/** Insertion sort of `count` indexes by `key`, smallest first; the scratch arrays are reused. */
function sortBy(order: Int32Array, count: number, key: Float64Array): void {
  for (let i = 0; i < count; i += 1) order[i] = i
  for (let i = 1; i < count; i += 1) {
    const at = order[i]
    let j = i - 1
    while (j >= 0 && key[order[j]] > key[at]) {
      order[j + 1] = order[j]
      j -= 1
    }
    order[j + 1] = at
  }
}

/** The 99th percentile of what `key` says about each of `count` ways, weighted by `weight`. */
function percentile99(order: Int32Array, count: number, key: Float64Array, weight: Float64Array): number {
  sortBy(order, count, key)
  let total = 0
  for (let i = 0; i < count; i += 1) total += weight[i]
  const wanted = 0.99 * total
  let seen = 0
  for (let i = 0; i < count; i += 1) {
    seen += weight[order[i]]
    if (seen >= wanted - 1e-12) return key[order[i]]
  }
  return count > 0 ? key[order[count - 1]] : 0
}


export function runDay(scenario: LiveScenario, design: DesignGraph): RunResult {
  const plan = buildPlan(design, scenario)
  const { parts, flows, nodePart, nodeFlow, nodeRel, nodeAbs, kids, roots, partNodes, partFlows } = plan
  const { deferred, ways, feeds, fedBy, noRoute } = plan
  const P = parts.length
  const F = flows.length
  const N = plan.nodeCount
  const start = toSeconds(scenario.window[0])
  const end = toSeconds(scenario.window[1])
  const steps = Math.max(0, end - start)
  const rng = mulberry32(scenario.seed)
  const model = modelOf(plan, scenario)

  // ---- what does not change from step to step
  const lines = flows.map(rateLine)
  const noise = flows.map(flow => flow.noise ?? 0)
  const isWrite = flows.map(flow => flow.op === 'write')
  const callers = flows.map(flow => flow.callers ?? Infinity)
  const isQueue = parts.map(part => part.kind === 'queue')
  const isFront = parts.map(part => part.kind === 'cache' || part.kind === 'cdn')
  const isLimiter = parts.map(part => part.kind === 'rate_limiter')
  const limits = parts.map(part => (part.kind === 'rate_limiter' ? part.knobs.limit_per_caller : 0))
  // A queue that calls no worker keeps what it takes in.
  const keeps = parts.map((part, p) => part.kind === 'queue' && feeds.start[p] === feeds.start[p + 1])
  // Seconds of a part's time one request of a flow takes at speed 1, and the shares of a flow its nodes have.
  const cost = new Float64Array(P * F)
  const absSum = new Float64Array(P * F)
  for (let p = 0; p < P; p += 1) {
    for (let i = partFlows.start[p]; i < partFlows.start[p + 1]; i += 1) {
      const f = partFlows.list[i]
      const rate = flows[f].op === 'read' ? model[p].readRate : model[p].writeRate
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

  // ---- state, by part, by node and by flow
  const instances = new Float64Array(P)
  for (let p = 0; p < P; p += 1) instances[p] = model[p].instances
  const util = new Float64Array(P)
  const writeUtil = new Float64Array(P)
  const wait = new Float64Array(P)
  const service = new Float64Array(P)
  const latency = new Float64Array(P)
  const hold = new Float64Array(P)
  const back = new Float64Array(P * F)
  const inReq = new Float64Array(N)
  const carry = new Float64Array(N)
  const hitNow = new Float64Array(N)
  const below = new Float64Array(N)
  const rate = new Float64Array(F)
  const rejected = new Float64Array(F)
  const inFlow = new Float64Array(F)
  const served = new Float64Array(F)
  const p99 = new Float64Array(F)
  const delay = new Float64Array(F)

  let widest = 1
  // A flow with no work behind a queue takes as long to finish as the person waits for it.
  const hasAsync = new Uint8Array(F)
  for (let f = 0; f < F; f += 1) {
    widest = Math.max(widest, ways.byFlow[f + 1] - ways.byFlow[f])
    for (let w = ways.byFlow[f]; w < ways.byFlow[f + 1]; w += 1) {
      const syncLength = ways.sync.start[w + 1] - ways.sync.start[w]
      if (ways.all.start[w + 1] - ways.all.start[w] !== syncLength) hasAsync[f] = 1
    }
  }
  const chance = new Float64Array(widest)
  const syncLat = new Float64Array(widest)
  const fullLat = new Float64Array(widest)
  const rank = new Int32Array(widest)

  // ---- what is written at the end
  const peakUtil = new Float64Array(P).fill(-1)
  const peakAt = new Float64Array(P)
  const peakBack = new Float64Array(P)
  const instanceSum = new Float64Array(P)
  const requests = new Float64Array(F)
  const rejectedSum = new Float64Array(F)
  const failedSum = new Float64Array(F)
  const samples: Sample[] = []

  // A part's speed: healthy instances, times how much of each instance's catalogue rate its
  // in-flight limit leaves (spec 6.3). Kills and autoscaling change `instances` before this runs.
  const speedOf = (p: number): number => {
    let speed = instances[p]
    if (model[p].inFlight > 0) {
      const one = model[p].readRate
      const byHold = model[p].inFlight / hold[p]
      if (byHold < one) speed *= byHold / one
    }
    return speed > MIN_SPEED ? speed : MIN_SPEED
  }

  // The time one request takes under each node, the node's own service time and everything it
  // waits on, summed from the leaves up (a parent has the smaller number). Backlog is not in it.
  const sumBelow = (): void => {
    for (let n = N - 1; n >= 0; n -= 1) {
      const p = nodePart[n]
      let sum = service[p]
      if (!isQueue[p]) {
        const miss = isFront[p] ? 1 - hitNow[n] : 1
        for (let i = kids.start[n]; i < kids.start[n + 1]; i += 1) {
          const kid = kids.list[i]
          sum += nodeRel[kid] * miss * below[kid]
        }
      }
      below[n] = sum
    }
  }
  // How long a request holds a thread of a service or a worker, as a smoothed average over its nodes.
  const holdOf = (p: number, initial: boolean): void => {
    if (model[p].inFlight <= 0) return
    let weights = 0
    let held = 0
    for (let i = partNodes.start[p]; i < partNodes.start[p + 1]; i += 1) {
      const n = partNodes.list[i]
      const w = initial ? nodeAbs[n] : inReq[n]
      weights += w
      held += w * (model[p].baseS + below[n] - service[p])
    }
    if (weights <= 0) {
      for (let i = partNodes.start[p]; i < partNodes.start[p + 1]; i += 1) {
        const n = partNodes.list[i]
        weights += nodeAbs[n]
        held += nodeAbs[n] * (model[p].baseS + below[n] - service[p])
      }
    }
    const now = weights > 0 ? held / weights : model[p].baseS
    hold[p] = initial ? now : hold[p] + HOLD_SMOOTHING * (now - hold[p])
  }

  // Before the first step every part is idle: its service time is its base, and so is its hold.
  for (let p = 0; p < P; p += 1) {
    service[p] = model[p].baseS
    latency[p] = model[p].baseS
    hold[p] = model[p].baseS
  }
  for (let n = 0; n < N; n += 1) hitNow[n] = hitBase[n]
  sumBelow()
  for (let p = 0; p < P; p += 1) holdOf(p, true)

  /** What a part served, shared among its nodes, goes on to the nodes behind them. */
  const passOn = (p: number): void => {
    for (let i = partNodes.start[p]; i < partNodes.start[p + 1]; i += 1) {
      const n = partNodes.list[i]
      const f = nodeFlow[n]
      let out =
        inFlow[f] > 0
          ? served[f] * (inReq[n] / inFlow[f])
          : served[f] * (nodeAbs[n] / absSum[p * F + f])
      if (isFront[p]) {
        out *= 1 - hitNow[n]
      } else if (isLimiter[p]) {
        const allowed = limits[p] * callers[f] * nodeAbs[n]
        if (out > allowed) {
          rejected[f] += out - allowed
          out = allowed
        }
      }
      for (let j = kids.start[n]; j < kids.start[n + 1]; j += 1) {
        const kid = kids.list[j]
        if (deferred[kid] === 1) carry[kid] += out * nodeRel[kid]
        else inReq[kid] += out * nodeRel[kid]
      }
    }
  }

  /** One part: serve what is asked of it, keep the rest, and pass on what it served. */
  const servePart = (p: number): void => {
    const first = partFlows.start[p]
    const last = partFlows.start[p + 1]
    if (first === last) {
      util[p] = 0
      writeUtil[p] = 0
      wait[p] = 0
      return
    }
    for (let i = first; i < last; i += 1) inFlow[partFlows.list[i]] = 0
    for (let i = partNodes.start[p]; i < partNodes.start[p + 1]; i += 1) {
      const n = partNodes.list[i]
      inFlow[nodeFlow[n]] += inReq[n]
    }
    const speed = speedOf(p)
    const keep = keeps[p]
    let load = 0
    let writes = 0
    let demand = 0
    for (let i = first; i < last; i += 1) {
      const f = partFlows.list[i]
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
    const share = demand > 1 ? 1 / demand : 1
    let waiting = 0
    for (let i = first; i < last; i += 1) {
      const f = partFlows.list[i]
      const at = p * F + f
      const have = inFlow[f] + (keep ? 0 : back[at])
      const done = have * share
      served[f] = done
      back[at] = keep ? back[at] + done : have - done
      waiting += back[at] * cost[at]
    }
    wait[p] = isQueue[p] ? 0 : waiting / speed
    if (!keep) passOn(p)
  }

  /** How long a flow takes this second, from the ways through its tree (the header says how). */
  const flowLatency = (f: number): void => {
    const first = ways.byFlow[f]
    const count = ways.byFlow[f + 1] - first
    for (let w = 0; w < count; w += 1) {
      const way = first + w
      let odds = ways.stat[way]
      for (let i = ways.hits.start[way]; i < ways.hits.start[way + 1]; i += 1) odds *= hitNow[ways.hits.list[i]]
      for (let i = ways.misses.start[way]; i < ways.misses.start[way + 1]; i += 1) {
        odds *= 1 - hitNow[ways.misses.list[i]]
      }
      let sync = 0
      for (let i = ways.sync.start[way]; i < ways.sync.start[way + 1]; i += 1) sync += latency[ways.sync.list[i]]
      let full = 0
      for (let i = ways.all.start[way]; i < ways.all.start[way + 1]; i += 1) full += latency[ways.all.list[i]]
      chance[w] = odds
      syncLat[w] = sync
      fullLat[w] = full
    }
    const slowest = percentile99(rank, count, syncLat, chance)
    p99[f] = slowest * TAIL_FACTOR * 1000
    delay[f] = hasAsync[f] === 1 ? percentile99(rank, count, fullLat, chance) : slowest
  }

  /** The requests a part holds back, all flows together. A queue's are the jobs its workers have not taken up. */
  const held = (p: number): number => {
    let sum = 0
    for (let i = partFlows.start[p]; i < partFlows.start[p + 1]; i += 1) sum += back[p * F + partFlows.list[i]]
    return sum
  }
  const backlogOf = (p: number): number => {
    let sum = held(p)
    if (isQueue[p]) {
      for (let i = feeds.start[p]; i < feeds.start[p + 1]; i += 1) {
        const worker = feeds.list[i]
        sum += held(worker) / fedBy[worker]
      }
    }
    return sum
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
      requests[f] += rate[f]
      rejectedSum[f] += rejected[f]
      failedSum[f] += noRoute[f] === 1 ? rate[f] : rejected[f]
    }
    if (k % SAMPLE_EVERY_S !== 0) return
    const sampleFlows: Sample['flows'] = {}
    flows.forEach((flow, f) => {
      const lost = noRoute[f] === 1
      sampleFlows[flow.id] = {
        rps: rate[f],
        p99_ms: lost ? 0 : p99[f],
        fail_share: lost ? 1 : rate[f] > 0 ? rejected[f] / rate[f] : 0,
        delay_s: lost ? 0 : delay[f],
        stale_share: 0,
      }
    })
    const sampleParts: Sample['parts'] = {}
    parts.forEach((part, p) => {
      sampleParts[part.id] = { util: util[p], backlog: backlogOf(p), instances: instances[p] }
    })
    samples.push({ t, flows: sampleFlows, parts: sampleParts })
  }

  // ---- one second
  for (let k = 0; k < steps; k += 1) {
    const t = start + k
    // The rate of each flow, one draw each in flow order. (Task 4: spikes multiply `rate`.)
    for (let f = 0; f < F; f += 1) {
      const r = rng()
      rate[f] = lineAt(lines[f], t) * (1 + noise[f] * (2 * r - 1))
      rejected[f] = 0
    }
    // What reaches each node: what was carried over, and what Users hands the first parts.
    if (anyDeferred) {
      for (let n = 0; n < N; n += 1) {
        inReq[n] = carry[n]
        carry[n] = 0
      }
    } else {
      inReq.fill(0)
    }
    for (let f = 0; f < F; f += 1) {
      for (let i = roots.start[f]; i < roots.start[f + 1]; i += 1) {
        const n = roots.list[i]
        inReq[n] += rate[f] * nodeRel[n]
      }
    }
    // (Task 4: a flush lowers `hitNow` and a warm-up raises it again.)
    for (let n = 0; n < N; n += 1) hitNow[n] = hitBase[n]

    for (let i = 0; i < P; i += 1) servePart(plan.order[i])

    for (let p = 0; p < P; p += 1) {
      service[p] = model[p].baseS * congestion(util[p])
      latency[p] = service[p] + wait[p]
    }
    sumBelow()
    for (let p = 0; p < P; p += 1) holdOf(p, false)
    for (let f = 0; f < F; f += 1) flowLatency(f)
    record(t, k)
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
      lost: 0,
      rejected: Math.round(rejectedSum[f]),
      duplicates: 0,
      stale: 0,
    }
  })
  return {
    engine_version: ENGINE_VERSION,
    scenario_version: scenario.version,
    seed: scenario.seed,
    samples,
    checks: [],
    first_to_give_way: null,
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
