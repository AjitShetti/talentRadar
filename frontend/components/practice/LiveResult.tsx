'use client'

import LiveCharts from '@/components/practice/LiveCharts'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { LiveRun } from '@/lib/api'
import { checkDetail, inNumber } from '@/lib/live/checks'
import { partRows, shownRun, shownStored, untestedLines, wayText } from '@/lib/live/report'
import type { DesignGraph, LiveScenario, RunResult } from '@/lib/live/types'
import { clock } from '@/lib/practice-time'

/**
 * The Live day section: what the newest run came to (spec 10). Its summary, one row for each check,
 * the lines of the problem the run did not test, and, for a run made on this page, the charts of the
 * day and a table of the parts. A run the server kept (what the page shows when it opens) has the
 * summary and the rows and nothing more, because the server keeps no series; it says so, and
 * "Run again" is what shows the rest.
 *
 *  - `result` and `design` are a run made here and the design it ran, or `result` is null and
 *    `stored` is what the server kept. `design` is also what names the part that gave way, so for a
 *    stored run it is the drawing as it is now.
 *  - `earlier` says the drawing is not the one that was run, which is the server's `current` for a
 *    stored run and a comparison made here for one run on this page.
 *  - Words are short, the verdict is a dot and a word in the state colours and nothing else is
 *    coloured, and the number is a numeral over a unit (DESIGN.md rules 2, 4, 6 and 12).
 */

type Props = {
  scenario: LiveScenario
  mustHandle: string[]
  result: RunResult | null
  design: DesignGraph
  stored: LiveRun | null
  /** The number of the run, as "Run 3": the server's count, `null` for a run it did not keep, which says "Run". */
  runIndex: number | null
  /** What tells this run from the last one made on the page: a new one draws its charts again. */
  runId: number
  /** When it was run, as an ISO time; shown in IST. */
  at: string | null
  earlier: boolean
}

export default function LiveResult({ scenario, mustHandle, result, design, stored, runIndex, runId, at, earlier }: Props) {
  const shown = result !== null ? shownRun(result, scenario, design) : stored !== null ? shownStored(stored, scenario) : null
  if (shown === null) return null
  const way = wayText(shown.way, scenario, design, shown.held === shown.total)
  const untested = untestedLines(scenario, mustHandle)
  const rows = result === null ? [] : partRows(result, design, scenario)
  const over = shown.budget !== null && shown.cost > shown.budget

  return <section className="pr-section lv-result">
    <div className="pr-section-head"><h2>Live day</h2><span>{runIndex === null ? 'Run' : `Run ${runIndex}`}{at ? ` · ${clock(at)}` : ''}</span></div>
    {earlier && <p className="lv-earlier">This run was of an earlier drawing or an earlier version of the day. Feedback will not read it.</p>}

    <div className="lv-summary">
      <div className="lv-held"><strong>{shown.held}<small> of {shown.total}</small></strong><span>checks held</span></div>
      <div className="lv-facts">
        <p>{way.lead}{way.strong !== '' && <b>{way.strong}</b>}{way.tail}</p>
        <p>Costs <b data-over={over ? '' : undefined}>₹{inNumber(shown.cost)} a month</b>{shown.budget !== null && ` of ₹${inNumber(shown.budget)}`}.</p>
        <p className="lv-model">Simulated, not measured. Everyone runs the same day.</p>
      </div>
    </div>

    <ul className="lv-checks">
      {shown.rows.map(({ check, verdict }) => <li key={check.id}>
        <p>{check.label}</p>
        <span className="lv-verdict" data-held={verdict.held ? 'true' : 'false'}>{verdict.held ? 'Held' : 'Broke'}</span>
        <small>{checkDetail(check, verdict)}</small>
      </li>)}
    </ul>
    {untested.length > 0 && <ul className="lv-untested">
      {untested.map(line => <li key={line}>Not tested by the run: {line}. Say how you handle it in your reasoning.</li>)}
    </ul>}

    {result === null
      ? <p className="pr-help">Run again to see the day and the parts.</p>
      : <>
        <LiveCharts key={runId} scenario={scenario} result={result} design={design} />
        <div className="pr-label">Parts</div>
        <Table className="lv-parts-table">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="px-2">Part</TableHead>
              <TableHead scope="col" className="px-2">Settings</TableHead>
              <TableHead scope="col" className="px-2">Busiest</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(row => <TableRow key={row.id}>
              <TableCell className="px-2 py-2.5 align-top">
                <span className="lv-part-name">{row.name}</span>
                <span className="lv-part-kind">{row.kind}</span>
                {row.note !== null && <span className="lv-part-note" data-first={row.first ? '' : undefined}>{row.note}</span>}
              </TableCell>
              <TableCell className="px-2 py-2.5 align-top lv-part-settings">{row.settings === '' ? '—' : row.settings}</TableCell>
              <TableCell className="px-2 py-2.5 align-top">
                <span className="lv-part-busiest" data-first={row.first ? '' : undefined}>{row.busiest}</span>
                {row.at !== '' && <span className="lv-part-kind">at {row.at}</span>}
                {row.waiting !== null && <span className="lv-part-kind" data-first={row.first ? '' : undefined}>{row.waiting}</span>}
              </TableCell>
            </TableRow>)}
          </TableBody>
        </Table>
      </>}
  </section>
}
