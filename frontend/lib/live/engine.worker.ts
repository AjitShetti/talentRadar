import { runDay } from './engine'
import type { DesignGraph, LiveScenario, RunResult } from './types'

/**
 * The engine in a Web Worker: the page hands over a scenario and a design and gets the run back, so
 * a day that takes a tenth of a second or more never stops the page. Only the engine is imported
 * here (it has no DOM, no React and no network), and a run that throws, as the engine does for a
 * scenario it refuses, is answered with the message instead of being left to the worker's error event.
 * `lib/live-runner.ts` is the other end.
 */

export type RunRequest = { id: number; scenario: LiveScenario; design: DesignGraph }
export type RunReply = { id: number; result: RunResult } | { id: number; error: string }

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<RunRequest>) => void) | null
  postMessage: (reply: RunReply) => void
}

scope.onmessage = event => {
  const { id, scenario, design } = event.data
  try {
    scope.postMessage({ id, result: runDay(scenario, design) })
  } catch (caught) {
    scope.postMessage({ id, error: caught instanceof Error ? caught.message : 'The day could not be run.' })
  }
}
