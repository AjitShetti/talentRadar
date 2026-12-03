import type { RunCheck, RunSummary } from '../api'
import type { CheckVerdict, LiveScenario, RunResult } from './types'

/**
 * The run summary the page posts to `POST /practice/design/{slug}/run` (spec 9.2): what a run came
 * to, and nothing the server could not check. The engine runs in the browser, so the server takes
 * no score from it; it reads this, checks every field again in words (`parse_run` in
 * `domain/practice_live.py`) and stores it. This module is the other half of that contract.
 *
 * What `parse_run` takes, and so what is made here:
 *
 *  - The check ids are exactly the scenario's, in the scenario's order, one result each. The page
 *    holds the engine's verdicts by id, so a result that is not of this scenario is a mistake and
 *    throws a `RangeError`: the server would only refuse it.
 *  - Times (`worst_at`, `from`, `to`, and when the part gave way) are whole seconds of the IST day,
 *    0 to 86,399. The engine's are already whole; they are rounded and held inside the day anyway.
 *    A time that is not a number is `null`.
 *  - `worst_value` is a number from 0 to 10^12 and is not rounded (a share is 0.13, a latency
 *    1204.6 ms). `of` is a whole number from 0 to 10^12 and never below `worst_value`, because the
 *    server refuses a total smaller than what it is the total of; the engine's `of` is a sum of
 *    fractions of a request and is rounded to a whole one.
 *  - `cost_inr` is whole rupees from 0 to 10,000,000 (the engine's is an average over the day).
 *  - What a check has no value for is `null`, never absent: the server's schema has no default for
 *    those fields, and `NaN` or `Infinity` would reach it as `null` by way of `JSON.stringify`.
 *  - The part that gave way is named by its element id, never by its label: the server reads the
 *    label from the drawing it holds. An id longer than the server's 200 characters (a saved
 *    drawing anyone can edit may hold one) cannot be sent, and it is not left out either: a summary
 *    with no part that gave way tells the model nothing gave way. It throws a `RangeError`, so that
 *    the run is not posted and the page says it was not saved.
 *
 * The server's fields are `int`, so a fraction would come back as a list-shaped 422 and not as a
 * sentence. `frontend/e2e/live-summary.rules.spec.ts` pins what this gives for each launch scenario
 * (`live-run-summaries.json`), and `tests/test_practice_live_summaries.py` has `parse_run` accept
 * every one of them. Pure: no DOM, no clock, no random numbers.
 */

/** The last second of the IST day; `domain.practice_live.LAST_SECOND`. */
const LAST_SECOND = 86_399
/** The most a check's worst value or total may be; `MAX_NUMBER`. */
const MAX_NUMBER = 1e12
/** The most a month may cost; `MAX_COST_INR`. */
const MAX_COST_INR = 10_000_000
/** The longest element id the server takes (`RunGiveWaySchema.element_id`), in characters as pydantic counts them. */
const MAX_ELEMENT_ID = 200

/** `0` for minus zero: JSON writes both as `0`, and a test that compares must not tell them apart. */
function zero(value: number): number {
  return value === 0 ? 0 : value
}

/** A number inside `[0, high]` that is whole when `whole` says so; `NaN` is 0 and an infinity is the nearest bound. */
function within(value: number, high: number, whole: boolean): number {
  if (Number.isNaN(value)) return 0
  const rounded = whole ? Math.round(value) : value
  return zero(Math.min(Math.max(rounded, 0), high))
}

/** A second of the day, or `null` when the engine gave none (or something that is not a number). */
function second(value: number | null): number | null {
  if (value === null || Number.isNaN(value)) return null
  return within(value, LAST_SECOND, true)
}

function readVerdict(verdict: CheckVerdict): RunCheck {
  const worst = within(verdict.worst_value, MAX_NUMBER, false)
  const of = verdict.of === null || Number.isNaN(verdict.of)
    ? null
    // Never below the worst value, which is not rounded: a worst of 12.4 out of 12.4 is 13.
    : Math.min(Math.max(within(verdict.of, MAX_NUMBER, true), Math.ceil(worst)), MAX_NUMBER)
  return {
    id: verdict.id,
    held: verdict.held,
    worst_at: second(verdict.worst_at),
    worst_value: worst,
    from: second(verdict.from),
    to: second(verdict.to),
    of,
  }
}

/**
 * What `result` came to, as the server takes it. `scenario` says which checks and which version:
 * a result of another scenario, or of a part with an id too long to send, throws a `RangeError`.
 */
export function toRunSummary(result: RunResult, scenario: LiveScenario): RunSummary {
  if (result.scenario_version !== scenario.version) {
    throw new RangeError(`The run is of version ${result.scenario_version} of the scenario, not ${scenario.version}`)
  }
  if (result.checks.length !== scenario.checks.length) {
    throw new RangeError(`The run has ${result.checks.length} checks, the scenario ${scenario.checks.length}`)
  }
  const verdicts = new Map<string, CheckVerdict>()
  for (const verdict of result.checks) verdicts.set(verdict.id, verdict)
  const checks = scenario.checks.map(check => {
    const verdict = verdicts.get(check.id)
    if (verdict === undefined) throw new RangeError(`The run has no result for the check "${check.id}"`)
    return readVerdict(verdict)
  })

  const way = result.first_to_give_way
  if (way !== null && Array.from(way.part).length > MAX_ELEMENT_ID) {
    throw new RangeError(`The part that gave way has an id of more than ${MAX_ELEMENT_ID} characters`)
  }
  return {
    engine_version: result.engine_version,
    scenario_version: result.scenario_version,
    checks,
    cost_inr: within(result.cost_inr, MAX_COST_INR, true),
    first_to_give_way: way === null ? null : { element_id: way.part, reason: way.reason, at: second(way.at) ?? 0 },
  }
}
