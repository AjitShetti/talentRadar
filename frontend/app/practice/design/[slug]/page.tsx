'use client'

import { ComponentType, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import AppShell from '@/components/AppShell'
import FlapText from '@/components/FlapText'
import PrepTabs from '@/components/PrepTabs'
import type { BoardHandle, DesignBoardProps } from '@/components/practice/DesignBoard'
import LiveParts from '@/components/practice/LiveParts'
import LiveResult from '@/components/practice/LiveResult'
import RequireAuth from '@/components/RequireAuth'
import { Button } from '@/components/ui/button'
import { api, ApiError, DesignPage, LiveRun } from '@/lib/api'
import { createRunner } from '@/lib/live-runner'
import type { Runner } from '@/lib/live-runner'
import { inNumber } from '@/lib/live/checks'
import { readDesign } from '@/lib/live/design'
import { beforeRun, designKey } from '@/lib/live/report'
import { dayItRuns, validateScenario } from '@/lib/live/scenario'
import { toRunSummary } from '@/lib/live/summary'
import type { DesignGraph, LiveScenario, RunResult } from '@/lib/live/types'
import { clock } from '@/lib/practice-time'

const AUTOSAVE_MS = 5_000
const REASONING_MAX = 4_000
const RE_READ_MS = 5_000
const RE_READS = 6
/** How long the knob panel waits after the drawing stops changing before it reads it again. */
const PANEL_REFRESH_MS = 200
/** Browsers refuse a keepalive request over 64 KB; a bigger drawing goes as an ordinary one. */
const KEEPALIVE_MAX_CHARS = 60_000

const CRITERIA = [
  { key: 'requirements', label: 'Requirements' },
  { key: 'components', label: 'Components' },
  { key: 'data_flow', label: 'Data flow' },
  { key: 'scale', label: 'Scale' },
  { key: 'failure_handling', label: 'Failure handling' },
  { key: 'tradeoffs', label: 'Trade-offs' },
]

const NOT_SAVED = 'Not saved. It will try again on your next change.'
const NOT_SAVED_CLOSED = 'Your last changes were not saved.'
const SAVES_ITSELF = 'Saved automatically. Your drawing stays private.'
const RUN_NOT_SAVED = 'This run was not saved, so feedback will not read it.'
const RUN_NOT_RUN = 'The day could not be run. Change the drawing and try again.'
const FEEDBACK_PROBLEMS = {
  limit: "You have used today's feedback. Your drawing is saved and the day is counted.",
  busy: 'Feedback is busy right now. Try again in a minute. Your drawing is saved and the day is counted.',
}

/** Stands in for the board when its code could not be fetched, so the page can say so. */
function BoardMissing({ onLoadFailed }: DesignBoardProps) {
  useEffect(onLoadFailed, [onLoadFailed])
  return null
}

const DesignBoard = dynamic<DesignBoardProps>(() => {
  // Excalidraw reads this for its fonts, which we serve; otherwise it asks a public CDN for them.
  (window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = '/excalidraw/'
  return import('@/components/practice/DesignBoard').catch(() => ({ default: BoardMissing as ComponentType<DesignBoardProps> }))
}, { ssr: false, loading: () => <div className="loading-state">Loading the whiteboard…</div> })

/**
 * A run made on this page: what it came to, the design it ran, and the number and time it carries.
 * `index` is the server's count and no other: `null` for a run it did not keep (read-only, or a post
 * that did not go), which a number from here would make wrong the moment the next one is kept.
 */
type Ran = { id: number; result: RunResult; design: DesignGraph; key: string; index: number | null; at: string }

/** The scenario a problem carries, or `null` for one with none or one the page cannot read: such a problem looks as it did before Live day. */
function liveScenarioOf(page: DesignPage): LiveScenario | null {
  if (!page.problem.live) return null
  const checked = validateScenario(page.problem.live, page.problem.must_handle.length)
  return 'scenario' in checked ? checked.scenario : null
}

/** "up to 1,100 a second": a rate with its decimals only when it has some. */
const rateText = (n: number) => (Number.isInteger(n) ? inNumber(n) : String(Math.round(n * 10) / 10))
/** A label from a scenario as a sentence: its own full stop, or none to add. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

export default function DesignProblemPage({ params, searchParams }: { params: { slug: string }; searchParams: { day?: string } }) {
  // Its own instance per answer: leaving one flushes it and ends whatever was still on its way to it.
  return <RequireAuth><AppShell><PrepTabs /><DesignView key={`${params.slug}:${searchParams.day ?? ''}`} slug={params.slug} day={searchParams.day} /></AppShell></RequireAuth>
}

function DesignView({ slug, day }: { slug: string; day?: string }) {
  const [page, setPage] = useState<DesignPage | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [closed, setClosed] = useState('')
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [notSaved, setNotSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [boardFailed, setBoardFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [feedbackError, setFeedbackError] = useState('')
  // What the Parts bar and the knobs need of the board: its handle, what is selected, and a count
  // that rises when the drawing changes (an undo, a rename) so the panel reads it again.
  const [board, setBoard] = useState<BoardHandle | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  // The newest run made on this page, the one the server kept (what the page opened with, or the last post), and where a run is.
  const [ran, setRan] = useState<Ran | null>(null)
  const [storedRun, setStoredRun] = useState<LiveRun | null>(null)
  const [running, setRunning] = useState(false)
  const [posting, setPosting] = useState(false)
  const [warned, setWarned] = useState(false)
  const [runError, setRunError] = useState('')

  // What the timer, the page-hidden flush and the unmount flush all save: never a stale render's.
  const latest = useRef<{ elements: unknown[]; reasoning: string }>({ elements: [], reasoning: '' })
  const dirty = useRef(false)
  const locked = useRef(true)
  const timer = useRef<number | undefined>(undefined)
  const live = useRef(true)
  const panelTimer = useRef<number | undefined>(undefined)
  const runsLive = useRef(false)
  const runner = useRef<Runner | null>(null)
  // The save that is on its way, so that a run pressed right after an autosave began waits for it.
  const inflight = useRef<Promise<boolean> | null>(null)
  // How many runs the answer has had, as the server counts them; this page adds its own to it.
  // Each run made here has its own, so that its charts draw once whatever number the server then gives it.
  const runId = useRef(0)
  // The drawing as the page opened with it, which a run the server kept is a run of unless it has changed since.
  const openedKey = useRef('')

  const readOnly = !!closed || !page?.editable
  locked.current = readOnly
  // The same scenario for as long as it is this problem's and this version of it, so that a page the server
  // sends again (after feedback) does not draw the charts of a run again.
  const scenarioKey = page === null ? '' : `${page.problem.slug}:${page.problem.live === null ? 0 : page.problem.live.version}`
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const scenario = useMemo(() => (page === null ? null : liveScenarioOf(page)), [scenarioKey])
  runsLive.current = scenario !== null
  // The drawing as a design, read again whenever the board has changed (`revision`). It is what the box
  // above the buttons says, and what tells a run on the screen from one of a drawing since changed.
  const drawing = useMemo(
    () => (scenario === null ? null : readDesign(latest.current.elements, scenario)),
    // `latest` is a ref: the board's changes arrive as `revision`, and a loaded answer as `scenario`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scenario, revision],
  )
  const warnings = useMemo(() => (warned && scenario !== null && drawing !== null ? beforeRun(drawing, scenario) : []), [warned, scenario, drawing])

  async function save(keepalive = false): Promise<boolean> {
    window.clearTimeout(timer.current)
    if (!dirty.current || locked.current) return inflight.current ?? true
    dirty.current = false
    const body = latest.current
    const request = (async () => {
      try {
        const saved = await api.practice.saveAnswer(slug, body, { keepalive: keepalive && JSON.stringify(body).length < KEEPALIVE_MAX_CHARS })
        if (!live.current) return true
        setSavedAt(saved.saved_at)
        setNotSaved(false)
        setSaveError('')
        return true
      } catch (err) {
        dirty.current = true
        if (!live.current) return false
        setNotSaved(true)
        if (err instanceof ApiError && err.status === 409) {
          locked.current = true
          setClosed(err.message)
        } else if (err instanceof ApiError && err.status === 422) {
          setSaveError(err.message)
        }
        return false
      }
    })()
    inflight.current = request
    const saved = await request
    if (inflight.current === request) inflight.current = null
    return saved
  }

  // The flush handlers outlive the render that added them, so they always reach the newest save.
  const saveNow = useRef(save)
  saveNow.current = save

  function changed() {
    dirty.current = true
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void saveNow.current(), AUTOSAVE_MS)
  }

  const onBoardChange = useRef((elements: unknown[]) => {
    latest.current = { ...latest.current, elements }
    changed()
    if (!runsLive.current) return
    window.clearTimeout(panelTimer.current)
    panelTimer.current = window.setTimeout(() => setRevision(n => n + 1), PANEL_REFRESH_MS)
  })
  const onBoardFailed = useRef(() => setBoardFailed(true))

  useEffect(() => {
    live.current = true
    let current = true
    api.practice.design(slug, day).then(next => {
      if (!current) return
      latest.current = { elements: next.answer?.elements ?? [], reasoning: next.answer?.reasoning ?? '' }
      dirty.current = false
      setReasoning(latest.current.reasoning)
      setSavedAt(next.answer?.saved_at ?? null)
      const opened = liveScenarioOf(next)
      openedKey.current = opened === null ? '' : designKey(readDesign(latest.current.elements, opened))
      setStoredRun(next.answer?.live_run ?? null)
      setPage(next)
    }).catch(err => {
      if (!current) return
      if (err instanceof ApiError && err.status === 404) setMissing(true)
      else setError(err instanceof Error ? err.message : 'Could not load this problem.')
    })
    return () => { current = false }
  }, [slug, day])

  useEffect(() => {
    function flush() { if (document.visibilityState === 'hidden') void saveNow.current(true) }
    document.addEventListener('visibilitychange', flush)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      void saveNow.current(true)
      window.clearTimeout(panelTimer.current)
      if (runner.current !== null) runner.current.stop()
      live.current = false
    }
  }, [])

  async function getFeedback() {
    setSending(true)
    setFeedbackError('')
    setSaveError('')
    const saved = await save()
    if (!saved) { setSending(false); return }
    try {
      setPage(await api.practice.feedback(slug))
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Either the answer has closed, or one is on its way from another tab or an earlier press.
        const before = page?.feedback?.at
        for (let read = 0; read < RE_READS && live.current; read += 1) {
          const next = await api.practice.design(slug).catch(() => null)
          if (next && !next.editable) { locked.current = true; setClosed(err.message); return }
          if (next?.feedback && next.feedback.at !== before) { setPage(next); return }
          await new Promise(resolve => window.setTimeout(resolve, RE_READ_MS))
        }
        // That one ended without a result; the first press to end does not always get one.
        setFeedbackError(FEEDBACK_PROBLEMS.busy)
        return
      }
      setFeedbackError(err instanceof Error ? err.message : 'Could not get feedback.')
    } finally {
      setSending(false)
    }
  }

  /**
   * Runs the day against the drawing as it is now (spec 5). The warnings are shown first and the run
   * goes ahead anyway. The day runs in the page, never after a network call: the drawing is saved at
   * the same time, and only the post waits for that, because the server checks the part that gave
   * way against the drawing it holds. A read-only answer runs and shows and posts nothing.
   */
  async function goLive() {
    if (scenario === null || running || posting) return
    setRunning(true)
    setRunError('')
    setWarned(true)
    const design = readDesign(latest.current.elements, scenario)
    const saving = readOnly ? Promise.resolve(false) : save()
    let result: RunResult
    try {
      if (runner.current === null) runner.current = createRunner()
      result = await runner.current.run(scenario, design)
    } catch {
      if (live.current) {
        setRunError(RUN_NOT_RUN)
        setRunning(false)
      }
      return
    }
    if (!live.current) return
    runId.current += 1
    const made: Ran = { id: runId.current, result, design, key: designKey(design), index: null, at: new Date().toISOString() }
    setRan(made)
    setRunning(false)
    if (readOnly) return

    setPosting(true)
    try {
      if (!(await saving)) throw new Error('The drawing was not saved.')
      const kept = await api.practice.run(slug, toRunSummary(result, scenario))
      if (!live.current) return
      setStoredRun(kept)
      setRan({ ...made, index: kept.runs, at: kept.at })
    } catch (err) {
      if (!live.current) return
      // A result that is not of this scenario (a RangeError), a drawing or a post that did not go: the run stays on screen.
      setRunError(RUN_NOT_SAVED)
      if (err instanceof ApiError && err.status === 409) {
        locked.current = true
        setClosed(err.message)
      }
    } finally {
      if (live.current) setPosting(false)
    }
  }

  if (missing) return <div className="empty-state">
    <h2>We could not find that problem.</h2>
    <p><Link href="/practice">Back to Practice</Link></p>
  </div>
  if (error) return <p className="form-error" role="alert">{error}</p>
  if (!page) return <div className="loading-state">Loading the problem…</div>

  const { problem, answer, feedback } = page
  const cleared = !!answer && answer.elements === null
  const count = reasoning.length
  const low = feedback ? CRITERIA.reduce((lowest, item) => (feedback.scores[item.key] < feedback.scores[lowest.key] ? item : lowest), CRITERIA[0]).key : null
  const level = !!feedback && CRITERIA.every(item => feedback.scores[item.key] === feedback.scores[CRITERIA[0].key])
  const lastAnswer = !day && page.last_answer_day
  const dayRuns = scenario === null ? null : dayItRuns(scenario)
  const dayLines = dayRuns === null ? [] : [
    `Runs ${dayRuns.window}.`,
    ...dayRuns.peaks.map(peak => `${peak.label}: up to ${rateText(peak.perSecond)} a second.`),
    ...dayRuns.goesWrong.map(sentence),
    ...(dayRuns.budgetInr === null ? [] : [`Budget: ₹${inNumber(dayRuns.budgetInr)} a month.`]),
  ]
  // What the section under the board shows: a run made here, else the one the server kept.
  const hasRun = ran !== null || storedRun !== null
  const earlier = ran !== null
    ? drawing !== null && designKey(drawing) !== ran.key
    : storedRun !== null && (!storedRun.current || (drawing !== null && designKey(drawing) !== openedKey.current))
  const runLabel = running ? 'Running…' : posting ? 'Saving…' : hasRun ? 'Run again' : 'Go live'

  return <>
    <header className="day-title">
      <div className="day-head">
        <h1 className="day-h1 day-h1-name">{problem.title}.</h1>
      </div>
      <p className="ov2-lead">{problem.summary}</p>
      <p className="day-note">System design · about {problem.minutes} min{scenario !== null && ' · runs live'}</p>
    </header>

    <div className="pr-solve">
      <div className="pr-prose">
        {problem.context.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
        <div className="pr-label">Must handle</div>
        <ul className="pr-list">{problem.must_handle.map((item, i) => <li key={i}>{item}</li>)}</ul>
        <div className="pr-label">Show in your answer</div>
        <ul className="pr-list">{problem.show_in_answer.map((item, i) => <li key={i}>{item}</li>)}</ul>
        {dayLines.length > 0 && <>
          <div className="pr-label">The day it runs</div>
          <ul className="pr-list">{dayLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </>}
        {lastAnswer && <p className="pr-help"><Link href={`/practice/design/${encodeURIComponent(problem.slug)}?day=${encodeURIComponent(lastAnswer)}`}>See your last answer</Link></p>}
      </div>

      <section className="pr-solve-work" aria-label="Your answer">
        {closed && <p className="form-error" role="alert">{closed}</p>}
        {!closed && !page.editable && <p className="pr-help">This answer is read-only.</p>}
        {cleared
          ? <p className="muted-copy">This drawing was cleared after 180 days.</p>
          : boardFailed
            ? <p className="form-error" role="alert">The whiteboard could not load. Reload the page to try again; your reasoning below still saves.</p>
            : <>
              {scenario !== null && <LiveParts scenario={scenario} board={board} selected={selected} readOnly={readOnly} />}
              <p className="pr-help">{scenario !== null ? 'Arrows go from the caller to what it calls. Feedback reads labels and arrows, not freehand drawing.' : 'Feedback reads your labels and arrows, not freehand drawing.'}</p>
              <div className="pr-whiteboard">
                <DesignBoard key={page.day} elements={answer?.elements ?? []} readOnly={readOnly} onChange={onBoardChange.current} onLoadFailed={onBoardFailed.current} onReady={setBoard} onSelect={setSelected} />
              </div>
            </>}

        <div className="pr-field" data-short={count > REASONING_MAX ? '' : undefined}>
          <label htmlFor="pr-reasoning">Your reasoning and trade-offs<small>{count.toLocaleString('en-US')} / {REASONING_MAX.toLocaleString('en-US')}</small></label>
          <textarea id="pr-reasoning" rows={5} value={reasoning} readOnly={readOnly} aria-invalid={count > REASONING_MAX || undefined}
            onChange={e => {
              setReasoning(e.target.value)
              latest.current = { ...latest.current, reasoning: e.target.value }
              changed()
            }} />
        </div>

        {saveError && <p className="form-error" role="alert">{saveError}</p>}
        {feedbackError && <p className="form-error" role="alert">{feedbackError}</p>}
        {page.feedback_problem && <p className="form-error" role="alert">{FEEDBACK_PROBLEMS[page.feedback_problem]}</p>}
        {runError && <p className="form-error" role="alert">{runError}</p>}
        {warnings.length > 0 && <div className="lv-warn" role="status">
          <b>Before it runs</b>
          <ul>{warnings.map(line => <li key={line}>{line}</li>)}</ul>
        </div>}
        <div className="pr-saved">
          {scenario !== null
            ? <>
              {!cleared && <Button type="button" disabled={running || posting || sending} onClick={goLive}>{runLabel}</Button>}
              {!readOnly && <Button type="button" variant="secondary" disabled={sending || running || posting} onClick={getFeedback}>{sending ? 'Reading it…' : 'Get feedback'}</Button>}
            </>
            : !readOnly && <button type="button" className="primary-button" disabled={sending} onClick={getFeedback}>{sending ? 'Reading it…' : 'Get feedback'}</button>}
          <span>{notSaved ? (closed ? NOT_SAVED_CLOSED : NOT_SAVED) : savedAt ? `Saved ${clock(savedAt)}` : SAVES_ITSELF}</span>
        </div>
      </section>
    </div>

    {scenario !== null && <div aria-live="polite">
      {drawing !== null && hasRun && <LiveResult
        scenario={scenario}
        mustHandle={problem.must_handle}
        result={ran === null ? null : ran.result}
        design={ran === null ? drawing : ran.design}
        stored={storedRun}
        runIndex={ran !== null ? ran.index : storedRun !== null ? storedRun.runs : null}
        runId={ran !== null ? ran.id : 0}
        at={ran !== null ? ran.at : storedRun !== null ? storedRun.at : null}
        earlier={earlier}
      />}
    </div>}

    {feedback && <section className="pr-section" aria-live="polite">
      <div className="pr-section-head"><h2>Feedback</h2><span>{clock(feedback.at)}</span></div>
      <div className="results-head">
        <div className="results-total">
          <strong><FlapText value={feedback.total.toFixed(1)} /></strong>
          <span>of 100</span>
        </div>
        <div className="results-dims">
          {CRITERIA.map(item => <div key={item.key} className={!level && low === item.key ? 'weakest' : undefined}>
            <span>{item.label}</span>
            <i><b style={{ width: `${Math.max(0, Math.min(10, feedback.scores[item.key])) * 10}%` }} /></i>
            <em>{feedback.scores[item.key]}</em>
          </div>)}
        </div>
      </div>
      <ul className="pr-notes">
        {CRITERIA.map(item => <li key={item.key}><span>{item.label}</span><p>{feedback.notes[item.key]}</p><em>{feedback.scores[item.key]}</em></li>)}
      </ul>
      <div className="pr-prose">
        <div className="pr-label">Work on next</div>
        <p>{feedback.work_on_next}</p>
      </div>
    </section>}
  </>
}
