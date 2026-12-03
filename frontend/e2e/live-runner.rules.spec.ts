import { expect, test } from '@playwright/test'
import { RUN_ENDED, createRunnerWith } from '../lib/live/runner'
import type { RunReply, RunRequest } from '../lib/live/engine.worker'
import type { DesignGraph, LiveScenario } from '../lib/live/types'
import { plain, read, scenario } from './live-test-kit'

/**
 * The runner that keeps the engine's Web Worker for the page (`lib/live/runner.ts`; the page's own
 * `lib/live-runner.ts` only names the worker's file). Each test hands it a stand-in that answers
 * when the test says: what is tested is what the runner does with a job in flight, which is what a
 * page leaving the route depends on.
 */

class StandIn {
  static made: StandIn[] = []
  onmessage: ((event: MessageEvent<RunReply>) => void) | null = null
  onerror: ((event: { preventDefault(): void }) => void) | null = null
  sent: RunRequest[] = []
  ended = false
  constructor() { StandIn.made.push(this) }
  postMessage(request: RunRequest) { this.sent.push(request) }
  terminate() { this.ended = true }
  reply(reply: RunReply) { this.onmessage?.({ data: reply } as MessageEvent<RunReply>) }
}

const SCENARIO: LiveScenario = scenario({ flows: [read('look', [['11:00', 20]])] })
const DESIGN: DesignGraph = plain()

const spawn = () => new StandIn() as unknown as Worker

test.beforeEach(() => {
  StandIn.made = []
})

test('a run in flight is rejected, with a message that says it ended, when the runner is stopped', async () => {
  const runner = createRunnerWith(spawn)
  const first = runner.run(SCENARIO, DESIGN)
  const second = runner.run(SCENARIO, DESIGN)
  const outcomes = Promise.allSettled([first, second])
  expect(StandIn.made).toHaveLength(1)
  expect(StandIn.made[0].sent).toHaveLength(2)

  runner.stop()

  const [a, b] = await outcomes
  for (const outcome of [a, b]) {
    expect(outcome.status).toBe('rejected')
    expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(Error)
    expect(((outcome as PromiseRejectedResult).reason as Error).message).toBe(RUN_ENDED)
    expect(RUN_ENDED).toMatch(/ended/)
  }
  expect(StandIn.made[0].ended).toBe(true)
})

test('a reply that arrives after the runner stopped is ignored', async () => {
  const runner = createRunnerWith(spawn)
  const run = runner.run(SCENARIO, DESIGN)
  const settled = run.then(() => 'resolved', () => 'rejected')
  const worker = StandIn.made[0]
  runner.stop()
  worker.reply({ id: worker.sent[0].id, error: 'late' })
  expect(await settled).toBe('rejected')
})

test('stopping a runner with nothing in flight changes nothing, and it runs on the page after', async () => {
  const runner = createRunnerWith(spawn)
  runner.stop()
  const result = await runner.run(SCENARIO, DESIGN)
  expect(result.samples.length).toBeGreaterThan(0)
  // It did not make a second worker: a stopped runner does not start again.
  expect(StandIn.made).toHaveLength(0)
})

test('a reply resolves the run it answers, and an error reply rejects with its message', async () => {
  const runner = createRunnerWith(spawn)
  const ok = runner.run(SCENARIO, DESIGN)
  const bad = runner.run(SCENARIO, DESIGN)
  const worker = StandIn.made[0]
  worker.reply({ id: worker.sent[1].id, error: 'Refused.' })
  await expect(bad).rejects.toThrow('Refused.')
  const result = { samples: [] } as unknown as Extract<RunReply, { result: unknown }>['result']
  worker.reply({ id: worker.sent[0].id, result })
  await expect(ok).resolves.toBe(result)
})
