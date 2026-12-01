import { BACKOFF_FIRST_S, BACKOFF_GROWTH, TAIL_FACTOR, WORKER_TIMEOUT_S, timeoutProb } from './retries'
import type { Plan } from './plan'
import type { LiveScenario } from './types'

/**
 * How each call comes out (spec 6.3, "Timeouts and retries"), worked out bottom-up once a second
 * from what the parts just did. Pure, with no DOM and no random numbers; every array is made once.
 *
 * A caller makes each call to a part it calls with a **timeout** and a number of **retries**: a
 * service has its own settings, a worker has retries and a fixed 30 s timeout, Users have the
 * scenario's, and every other part passes calls on as they come. Take one call of node `k`, with
 * `r` the chance `k` refuses it at once (it is down, the instance is dead, it shed or dropped it):
 *
 *     d    = the time k takes on average, its own latency and what it waits on, backlog included
 *     late = timeoutProb(d, timeout)              what k accepts runs past the caller's timeout
 *     s    = (1 - r) * (1 - late) * inner[k]      the attempt worked (inner: k and what it calls work)
 *     tau  = (1 - r) * late                       the caller gave up and the work stays queued
 *     q    = 1 - s                                the attempt failed
 *     slow = tau + (1 - r) * (1 - late) * (1 - inner[k]) * (the share of k's own failures that were timeouts)
 *     h    = q - slow                             the attempt was refused, or failed because something was
 *
 * A caller with `R` retries makes `1 + q + q^2 ... q^R` attempts a call, so what it calls is asked
 * that many times as often (`mul`, applied the next second); the call as a whole works with
 * probability `1 - q^(R+1)`. A retry made after a timeout, here or further in, is a **redundant
 * copy** of work the callee still does (spec: the called part still does what it queued), and
 * `sum(q^i - h^i)` of them are made a call (`rDup`); a retry after a refusal is not, because that
 * attempt did nothing. Waiting for back-off is 200 ms times 2^attempt for a service or a worker,
 * `retry_after_ms` for Users. The time a call takes is `min(d, timeout)` for the attempts a part
 * accepted, times the attempts made, plus the back-offs: that is what holds a service's thread
 * (`kidsNo`, no backlog) and what a caller waits (`dW`).
 *
 * A node works when it is up (`1 - ownFail`) and each kind of call it makes works: the calls of
 * one kind are alternatives and share the request (`sum rel * callOk`), the kinds are made one
 * after another (their product), and a cache or a CDN only makes them on a miss. Behind a queue
 * the request ends at the queue, which only has to take it in. A worker's jobs that do not work
 * after its retries go back to the queue (`kidsOk`).
 *
 * At Users the same is done for each flow: `userFail` is the share of the flow's requests that
 * end in failure after the users' own retries, and `errShare` how much of it was refused at once
 * (a limiter, shedding, a part down or dead) and not left waiting until a timeout ran out.
 */
export interface Outcomes {
  /** Per node: the time it takes without any backlog, and with it, and the part of that spent on what it calls. */
  dNo: Float64Array
  dW: Float64Array
  kidsNo: Float64Array
  /** Per node: the chance an attempt works, and the chance everything it calls works after retries. */
  succ: Float64Array
  kidsOk: Float64Array
  /** Per node: attempts its caller makes a call, and redundant copies among the retries. Read the second after. */
  mul: Float64Array
  rDup: Float64Array
  /** Per flow: the share of requests that fail for the person, and of those the share that were refused at once. */
  userFail: Float64Array
  errShare: Float64Array
  run(): void
}

export interface OutcomeInputs {
  plan: Plan
  users: LiveScenario['users']
  /** Per part: the time a request takes in it without backlog, and with it. */
  service: Float64Array
  latency: Float64Array
  /** Per node: the hit rate of the second, and the chance a part refused the attempt. */
  hitNow: Float64Array
  ownFail: Float64Array
}

export function createOutcomes(inputs: OutcomeInputs): Outcomes {
  const { plan, users, service, latency, hitNow, ownFail } = inputs
  const { parts, nodePart, nodeParent, nodeRel, newGroup, kids, roots, noRoute } = plan
  const N = plan.nodeCount
  const F = plan.flows.length
  // An imported constant read in the hot loop is a property read of the module; a local one is not.
  const tail = TAIL_FACTOR

  // The settings of the call that reaches each node: its caller's.
  const edgeT = new Float64Array(N).fill(Infinity)
  const edgeR = new Int32Array(N)
  const edgeFirst = new Float64Array(N)
  const edgeGrow = new Float64Array(N).fill(1)
  for (let n = 0; n < N; n += 1) {
    if (nodeParent[n] < 0) {
      edgeT[n] = users.timeout_ms / 1000
      edgeR[n] = users.retries
      edgeFirst[n] = users.retry_after_ms / 1000
      continue
    }
    const caller = parts[nodePart[nodeParent[n]]]
    if (caller.kind === 'service' || caller.kind === 'worker') {
      edgeT[n] = caller.kind === 'service' ? caller.knobs.timeout_ms / 1000 : WORKER_TIMEOUT_S
      edgeR[n] = caller.knobs.retries
      edgeFirst[n] = BACKOFF_FIRST_S
      edgeGrow[n] = BACKOFF_GROWTH
    }
  }
  const isQueue = Uint8Array.from(parts.map(part => (part.kind === 'queue' ? 1 : 0)))
  const isFront = Uint8Array.from(parts.map(part => (part.kind === 'cache' || part.kind === 'cdn' ? 1 : 0)))
  // A call with no timeout and no retries asks for nothing twice and cannot run late.
  const plain = new Uint8Array(N)
  for (let n = 0; n < N; n += 1) plain[n] = edgeR[n] === 0 && edgeT[n] === Infinity ? 1 : 0

  const dNo = new Float64Array(N)
  const dW = new Float64Array(N)
  const kidsNo = new Float64Array(N)
  const succ = new Float64Array(N)
  /** Per node: the chance an attempt it accepted works, `succ` without its own refusals. */
  const inner = new Float64Array(N)
  const kidsOk = new Float64Array(N).fill(1)
  const mul = new Float64Array(N).fill(1)
  const rDup = new Float64Array(N)
  /** Per node: the share of what fails at it, as a call or inside, that is a timeout and not a refusal. */
  const edgeSlow = new Float64Array(N)
  const innerSlow = new Float64Array(N)
  const userFail = new Float64Array(F)
  const errShare = new Float64Array(F)

  // The result of `edge` and `combine`, read straight after. (A typed array, not variables the
  // closures share: a number kept in a shared variable is a new object every time it is set.)
  const out = new Float64Array(8)
  const OK = 0
  const NO = 1
  const W = 2
  const PROD = 3
  const FAIL = 4
  const SLOW = 5

  /**
   * One call to node `k` that is not the usual second (see `combine`): whether it works, how long it
   * takes, and what it asks of `k` next second.
   */
  const edge = (k: number): void => {
    if (plain[k] === 1) {
      const accepted = 1 - ownFail[k]
      const s = accepted * inner[k]
      out[OK] = s
      out[W] = accepted * dW[k]
      out[NO] = accepted * dNo[k]
      edgeSlow[k] = s < 1 ? (accepted * (1 - inner[k]) * innerSlow[k]) / (1 - s) : 0
      return
    }
    const limit = edgeT[k]
    const retries = edgeR[k]
    // A part that refuses answers at once; only what it accepts waits on the part and what it calls.
    const accepted = 1 - ownFail[k]
    const late = limit === Infinity ? 0 : timeoutProb(dW[k], limit)
    const s = accepted * (1 - late) * inner[k]
    const tau = accepted * late
    const q = 1 - s
    // What fails is a refusal, answered at once, or a timeout, where the person is left waiting;
    // an error from inside is one or the other, as what failed in there was.
    const slow = tau + accepted * (1 - late) * (1 - inner[k]) * innerSlow[k]
    const h = q - slow
    edgeSlow[k] = q > 0 ? slow / q : 0
    const wait = accepted * (dW[k] < limit ? dW[k] : limit)
    const hold = accepted * (dNo[k] < limit ? dNo[k] : limit)
    if (retries === 0) {
      mul[k] = 1
      rDup[k] = 0
      out[OK] = s
      out[W] = wait
      out[NO] = hold
      return
    }
    let qi = 1
    let hi = 1
    let attempts = 1
    let copies = 0
    let backoff = 0
    let pause = edgeFirst[k]
    for (let i = 0; i < retries; i += 1) {
      qi *= q
      hi *= h
      attempts += qi
      copies += qi - hi
      backoff += qi * pause
      pause *= edgeGrow[k]
    }
    mul[k] = attempts
    rDup[k] = copies
    out[OK] = 1 - qi * q
    out[W] = wait * attempts + backoff
    out[NO] = hold * attempts + backoff
  }

  /** The calls in `list[first..last)`: all of them working, the time they take one after another, what fails and how. */
  const combine = (list: Int32Array, first: number, last: number): void => {
    let prod = 1
    let group = 0
    let no = 0
    let w = 0
    let fail = 0
    let slow = 0
    for (let i = first; i < last; i += 1) {
      const k = list[i]
      if (i > first && newGroup[k] === 1) {
        prod *= group
        group = 0
      }
      let ok: number
      let callNo: number
      let callW: number
      if (ownFail[k] === 0 && inner[k] === 1 && dW[k] * tail <= edgeT[k]) {
        // Nothing wrong with this call: it works, in time, the first time (the usual second).
        mul[k] = 1
        rDup[k] = 0
        edgeSlow[k] = 0
        ok = 1
        callNo = dNo[k]
        callW = dW[k]
      } else {
        edge(k)
        ok = out[OK]
        callNo = out[NO]
        callW = out[W]
      }
      const rel = nodeRel[k]
      group += rel * ok
      no += rel * callNo
      w += rel * callW
      if (ok < 1) {
        const failing = rel * (1 - ok)
        fail += failing
        slow += failing * edgeSlow[k]
      }
    }
    if (last > first) prod *= group
    out[PROD] = prod
    out[NO] = no
    out[W] = w
    out[FAIL] = fail
    out[SLOW] = slow
  }

  const run = (): void => {
    for (let n = N - 1; n >= 0; n -= 1) {
      const p = nodePart[n]
      let prod = 1
      let no = 0
      let w = 0
      let slow = 0
      if (isQueue[p] === 0 && kids.start[n + 1] > kids.start[n]) {
        combine(kids.list, kids.start[n], kids.start[n + 1])
        prod = out[PROD]
        no = out[NO]
        w = out[W]
        slow = out[FAIL] > 0 ? out[SLOW] / out[FAIL] : 0
      }
      const miss = isFront[p] === 1 ? 1 - hitNow[n] : 1
      const own = 1 - ownFail[n]
      kidsNo[n] = miss * no
      dNo[n] = service[p] + kidsNo[n]
      dW[n] = latency[p] + miss * w
      kidsOk[n] = prod
      inner[n] = isFront[p] === 1 ? 1 - miss + miss * prod : prod
      innerSlow[n] = slow
      succ[n] = own * inner[n]
    }
    for (let f = 0; f < F; f += 1) {
      if (noRoute[f] === 1) {
        userFail[f] = 1
        errShare[f] = 0
        continue
      }
      combine(roots.list, roots.start[f], roots.start[f + 1])
      const fail = 1 - out[PROD]
      userFail[f] = fail < 1e-9 ? 0 : fail > 1 ? 1 : fail
      errShare[f] = out[FAIL] > 0 ? 1 - out[SLOW] / out[FAIL] : 0
    }
  }

  return { dNo, dW, kidsNo, succ, kidsOk, mul, rDup, userFail, errShare, run }
}
