import type { RunReply, RunRequest } from '@/lib/live/engine.worker'
import type { DesignGraph, LiveScenario, RunResult } from '@/lib/live/types'

/**
 * Runs a day without stopping the page. The engine takes about a tenth of a second for a day that
 * ships, and a design of twenty parts over a long window takes several times that, so it runs in a
 * Web Worker (`lib/live/engine.worker.ts`), one worker for the page that is kept so that the engine
 * stays warm for "Run again". Where a worker cannot be made or cannot load, the same engine runs
 * in the page instead (fetched only then), which is slower to answer and nothing else.
 *
 * A run that throws, which the engine does for a scenario it refuses, rejects with that message.
 */

export type Runner = {
  run: (scenario: LiveScenario, design: DesignGraph) => Promise<RunResult>
  /** Ends the worker. The runner runs on the page from then on. */
  stop: () => void
}

type Waiting = { request: RunRequest; resolve: (result: RunResult) => void; reject: (error: Error) => void }

async function onThePage(request: RunRequest): Promise<RunResult> {
  const { runDay } = await import('@/lib/live/engine')
  return runDay(request.scenario, request.design)
}

export function createRunner(): Runner {
  let worker: Worker | null = null
  let broken = typeof Worker === 'undefined'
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
      const made = new Worker(new URL('./live/engine.worker.ts', import.meta.url))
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
      Object.keys(waiting).forEach(id => { delete waiting[Number(id)] })
    },
  }
}
