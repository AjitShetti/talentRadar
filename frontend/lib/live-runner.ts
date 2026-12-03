import { createRunnerWith } from '@/lib/live/runner'
import type { Runner } from '@/lib/live/runner'

export type { Runner }

/**
 * Runs a day without stopping the page. The engine takes about a tenth of a second for a day that
 * ships, and a design of twenty parts over a long window takes several times that, so it runs in a
 * Web Worker (`lib/live/engine.worker.ts`), one worker for the page. This is the only file that
 * names the worker's path; the rest, which is what happens to a job, is `lib/live/runner.ts`.
 */
export function createRunner(): Runner {
  return createRunnerWith(typeof Worker === 'undefined' ? null : () => new Worker(new URL('./live/engine.worker.ts', import.meta.url)))
}
