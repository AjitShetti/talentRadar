import type { RunReply, RunRequest } from './engine.worker'
import type { DesignGraph, LiveScenario, RunResult } from './types'

/**
 * What `lib/live-runner.ts` makes: a run kept off the page's thread, with the worker handed in so
 * that this file can be tested in Node. One worker is kept so that the
 * engine stays warm for "Run again". Where a worker cannot be made or cannot load, the same engine
 * runs in the page instead (fetched only then), which is slower to answer and nothing else.
 *
 * A run that throws, which the engine does for a scenario it refuses, rejects with that message.
 * A run still waiting when the runner is stopped rejects with `RUN_ENDED`, so nothing waits for ever.
 */

/** What a run still in flight rejects with when its runner is stopped. */
export const RUN_ENDED = 'The run ended before it finished.'

export type Runner = {
  run: (scenario: LiveScenario, design: DesignGraph) => Promise<RunResult>
  /** Ends the worker and rejects what is still waiting on it. The runner runs on the page from then on. */
  stop: () => void
}

type Waiting = { request: RunRequest; resolve: (result: RunResult) => void; reject: (error: Error) => void }

async function onThePage(request: RunRequest): Promise<RunResult> {
  const { runDay } = await import('./engine')
  return runDay(request.scenario, request.design)
}

/** `spawn` makes the worker, or is `null` where there can be none. */
export function createRunnerWith(spawn: (() => Worker) | null): Runner {
  let worker: Worker | null = null
  let broken = spawn === null
  let counter = 0
  const waiting: Record<number, Waiting> = {}

  function fallBack() {
    broken = true
    if (worker !== null) worker.terminate()
    worker = null
    // What was waiting on the worker is run on the page, in the order it was asked.
    Object.keys(waiting).map(Number).sort((a, b) => a - b).forEach(id => {
      const job = waiting[id]
      delete waiting[id]
      onThePage(job.request).then(job.resolve, job.reject)
    })
  }

  function start(): Worker | null {
    if (worker !== null || broken) return worker
    try {
      const made = (spawn as () => Worker)()
      made.onmessage = (event: MessageEvent<RunReply>) => {
        const reply = event.data
        const job = waiting[reply.id]
        if (job === undefined) return
        delete waiting[reply.id]
        if ('error' in reply) job.reject(new Error(reply.error))
        else job.resolve(reply.result)
      }
      made.onerror = event => {
        event.preventDefault()
        fallBack()
      }
      worker = made
    } catch {
      broken = true
    }
    return worker
  }

  return {
    run(scenario, design) {
      counter += 1
      const request: RunRequest = { id: counter, scenario, design }
      const made = start()
      if (made === null) return onThePage(request)
      return new Promise<RunResult>((resolve, reject) => {
        waiting[request.id] = { request, resolve, reject }
        try {
          made.postMessage(request)
        } catch {
          fallBack()
        }
      })
    },
    stop() {
      if (worker !== null) worker.terminate()
      worker = null
      broken = true
      // Not left pending: the page that asked is told, and decides whether it is still there to hear it.
      Object.keys(waiting).map(Number).sort((a, b) => a - b).forEach(id => {
        const job = waiting[id]
        delete waiting[id]
        job.reject(new Error(RUN_ENDED))
      })
    },
  }
}
