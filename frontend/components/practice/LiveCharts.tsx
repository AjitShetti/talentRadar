'use client'

import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clockOf } from '@/lib/live/clock'
import { axisTimes, buildCharts } from '@/lib/live/report'
import type { ChartSpec } from '@/lib/live/report'
import type { DesignGraph, LiveScenario, RunResult } from '@/lib/live/types'

/**
 * The day of a run, drawn (spec 10): small charts on one time axis, one series each. Hand-drawn SVG
 * (the kit has no chart, and a chart library is a spec non-goal). What each shows, and the numbers
 * on its axis, is `buildCharts` in `lib/live/report.ts`; this file lays them out.
 *
 *  - The line is `--ink-2` over a faint area, the limit is dashed, the part of the line over the
 *    limit is `--danger`, and the worst moment of a check that broke is a dot with its label.
 *    Events are lines across every chart and are named once, on the first.
 *  - Hovering a chart puts that minute's value in the header of every chart, in place of its note.
 *  - On a run the lines draw left to right over about three seconds while the run's clock counts
 *    beside the heading; under `prefers-reduced-motion` they are drawn at once. The drawing is done
 *    on the DOM, a frame at a time, so that React does not render six charts sixty times a second.
 *  - The charts are hidden from a screen reader: the check rows above them say the same in words.
 */

const DRAW_MS = 3000

// The geometry of one chart, in pixels of its own box.
const LEFT = 52
const RIGHT = 10
const PLOT = 66
const BOTTOM = 6
const BOTTOM_AXIS = 22
const BASE_TOP = 8
const LABEL_ROW = 14
const LABEL_ROWS = 3

type Frame = { width: number; top: number; height: number; labels: Label[]; axis: boolean }
type Label = { text: string; x: number; y: number; end: boolean }

/** Whether the window is drawn at once: nothing moves for a reader who asked for that. */
function reducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function useWidth(ref: React.RefObject<HTMLElement>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (element === null) return
    setWidth(Math.round(element.clientWidth))
    if (typeof ResizeObserver === 'undefined') return
    const watcher = new ResizeObserver(() => setWidth(Math.round(element.clientWidth)))
    watcher.observe(element)
    return () => watcher.disconnect()
  }, [ref])
  return width
}

/** The x of a time of the day in a chart of this width. */
function xOf(spec: ChartSpec, width: number, t: number): number {
  const span = Math.max(1, spec.end - spec.start)
  return LEFT + (width - LEFT - RIGHT) * (t - spec.start) / span
}

function yOf(spec: ChartSpec, top: number, value: number): number {
  const reach = spec.top > 0 ? spec.top : 1
  return top + PLOT - PLOT * Math.min(Math.max(value, 0), reach) / reach
}

/**
 * Where each event's name goes: the first row it fits on, to the right of its line (to the left
 * where the right would run off the chart), and none when no row is free. The event's line is
 * drawn either way.
 */
function placeLabels(spec: ChartSpec, width: number): { labels: Label[]; rows: number } {
  const taken: [number, number][][] = []
  for (let r = 0; r < LABEL_ROWS; r += 1) taken.push([])
  const labels: Label[] = []
  let rows = 0
  for (const event of spec.events) {
    const x = xOf(spec, width, event.time)
    const size = event.label.length * 6.2 + 6
    const end = x + 5 + size > width - RIGHT
    const from = end ? x - 5 - size : x + 5
    const to = from + size
    for (let r = 0; r < LABEL_ROWS; r += 1) {
      if (taken[r].some(([a, b]) => from < b + 6 && to > a - 6)) continue
      taken[r].push([from, to])
      labels.push({ text: event.label, x: end ? x - 5 : x + 5, y: BASE_TOP + 3 + r * LABEL_ROW, end })
      rows = Math.max(rows, r + 1)
      break
    }
  }
  return { labels, rows }
}

function frameOf(spec: ChartSpec, width: number, named: boolean, axis: boolean): Frame {
  const placed = named ? placeLabels(spec, width) : { labels: [], rows: 0 }
  const top = BASE_TOP + (placed.rows > 0 ? placed.rows * LABEL_ROW + 2 : 0)
  return { width, top, height: top + PLOT + (axis ? BOTTOM_AXIS : BOTTOM), labels: placed.labels, axis }
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

/** A series as a path: straight between points, or as steps (a count changes at a sample and holds). */
function pathOf(spec: ChartSpec, frame: Frame, values: number[], steps: boolean): string {
  let d = ''
  for (let i = 0; i < values.length; i += 1) {
    const px = round(xOf(spec, frame.width, spec.times[i]))
    const py = round(yOf(spec, frame.top, values[i]))
    if (i === 0) d += `M${px} ${py}`
    else if (steps) d += `L${px} ${round(yOf(spec, frame.top, values[i - 1]))}L${px} ${py}`
    else d += `L${px} ${py}`
  }
  return d
}

/** The index of the point nearest a time. The times are in order. */
function nearest(times: number[], t: number): number {
  let low = 0
  let high = times.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (times[mid] < t) low = mid + 1
    else high = mid
  }
  if (low > 0 && Math.abs(times[low - 1] - t) <= Math.abs(times[low] - t)) return low - 1
  return low
}

type PlotProps = { spec: ChartSpec; frame: Frame; drawn: boolean }

/** The drawing of one chart: all of it that does not move with the pointer, so that hovering does not draw it again. */
const Plot = memo(function Plot({ spec, frame, drawn }: PlotProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const { width, top, height } = frame
  const reach = width - RIGHT
  const line = pathOf(spec, frame, spec.values, spec.steps)
  const floor = round(yOf(spec, top, 0))
  const area = spec.values.length === 0 ? '' : `${line}L${round(xOf(spec, width, spec.times[spec.times.length - 1]))} ${floor}L${round(xOf(spec, width, spec.times[0]))} ${floor}Z`
  const reference = spec.ref === null ? '' : pathOf(spec, frame, spec.ref, true)
  const limit = spec.limit
  const limitY = limit === null ? 0 : round(yOf(spec, top, limit.value))
  const from = limit === null || limit.span === null ? LEFT : xOf(spec, width, Math.max(limit.span[0], spec.start))
  const to = limit === null || limit.span === null ? reach : xOf(spec, width, Math.min(limit.span[1], spec.end))
  const worst = spec.worst
  const worstX = worst === null ? 0 : xOf(spec, width, worst.time)
  const flip = worst !== null && worstX > width - 150
  const labelAbove = limit !== null && limitY - top < 14

  return <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
    <defs>
      <clipPath id={`${uid}r`}><rect className="lv-reveal-rect" x={LEFT} y={0} width={drawn ? reach - LEFT : 0} height={height} data-full={reach - LEFT} /></clipPath>
      {limit !== null && <clipPath id={`${uid}b`}><rect x={from} y={0} width={Math.max(0, to - from)} height={limitY} /></clipPath>}
    </defs>
    {spec.ticks.map(tick => <g key={tick}>
      <line className="c-grid" x1={LEFT} x2={reach} y1={yOf(spec, top, tick)} y2={yOf(spec, top, tick)} />
      <text className="c-tick" x={LEFT - 8} y={yOf(spec, top, tick) + 3.5} textAnchor="end">{spec.format(tick)}</text>
    </g>)}
    {spec.events.map(event => <line key={`${event.time}${event.label}`} className="c-event" x1={xOf(spec, width, event.time)} x2={xOf(spec, width, event.time)} y1={frame.labels.length > 0 ? BASE_TOP : top} y2={top + PLOT} />)}
    {frame.labels.map(label => <text key={`${label.x}${label.text}`} className="c-event-label" x={label.x} y={label.y + 8} textAnchor={label.end ? 'end' : 'start'}>{label.text}</text>)}
    {limit !== null && <>
      <line className="c-limit" x1={from} x2={to} y1={limitY} y2={limitY} />
      <text className="c-limit-label" x={to - 2} y={labelAbove ? limitY + 12 : limitY - 5} textAnchor="end">{limit.label}</text>
    </>}
    <g clipPath={`url(#${uid}r)`}>
      <path className="c-area" d={area} />
      {reference !== '' && <path className="c-ref" d={reference} />}
      <path className="c-line" d={line} />
      {limit !== null && <path className="c-breach" d={line} clipPath={`url(#${uid}b)`} />}
      {worst !== null && <>
        <circle className="c-worst" cx={worstX} cy={yOf(spec, top, worst.value)} r={4.5} />
        <text className="c-worst-label" x={flip ? worstX - 9 : worstX + 9} y={yOf(spec, top, worst.value) + (yOf(spec, top, worst.value) - top < 14 ? 18 : 4)} textAnchor={flip ? 'end' : 'start'}>{worst.label}</text>
      </>}
    </g>
    {frame.axis && axisTimes(spec.start, spec.end).map(t => <text key={t} className="c-tick" x={xOf(spec, width, t)} y={height - 6} textAnchor={t === spec.start ? 'start' : t === spec.end ? 'end' : 'middle'}>{clockOf(t)}</text>)}
  </svg>
})

type ChartProps = {
  spec: ChartSpec
  width: number
  named: boolean
  axis: boolean
  drawn: boolean
  hover: number | null
  onHover: (time: number | null) => void
}

function Chart({ spec, width, named, axis, drawn, hover, onHover }: ChartProps) {
  const frame = useMemo(() => frameOf(spec, width, named, axis), [spec, width, named, axis])
  const at = hover === null || spec.times.length === 0 ? -1 : nearest(spec.times, hover)

  function point(event: React.PointerEvent<HTMLDivElement>) {
    if (spec.times.length === 0) return
    const box = event.currentTarget.getBoundingClientRect()
    const px = event.clientX - box.left
    if (px < LEFT || px > width - RIGHT) {
      onHover(null)
      return
    }
    const t = spec.start + (px - LEFT) / Math.max(1, width - LEFT - RIGHT) * (spec.end - spec.start)
    onHover(spec.times[nearest(spec.times, t)])
  }

  return <div className="lv-chart">
    <div className="lv-chart-head"><b>{spec.title}</b><span>{at >= 0 ? spec.hover(at) : spec.note}</span></div>
    <div className="lv-plot" style={{ height: frame.height }} onPointerMove={point} onPointerDown={point} onPointerLeave={() => onHover(null)}>
      <Plot spec={spec} frame={frame} drawn={drawn} />
      {at >= 0 && <i className="lv-cursor" style={{ left: xOf(spec, width, spec.times[at]), top: frame.top, height: PLOT }} />}
      {at >= 0 && <i className="lv-dot" style={{ left: xOf(spec, width, spec.times[at]), top: yOf(spec, frame.top, spec.values[at]) }} />}
    </div>
  </div>
}

type Props = { scenario: LiveScenario; result: RunResult; design: DesignGraph }

export default function LiveCharts({ scenario, result, design }: Props) {
  const specs = useMemo(() => buildCharts(result, design, scenario), [result, design, scenario])
  const box = useRef<HTMLDivElement>(null)
  const clock = useRef<HTMLSpanElement>(null)
  const width = useWidth(box)
  // A reader who asked for less motion gets the whole day at once; so does one whose charts are over.
  const [drawn, setDrawn] = useState(reducedMotion)
  const [hover, setHover] = useState<number | null>(null)
  const first = specs.length > 0 ? specs[0] : null

  // A run draws left to right over three seconds with its clock counting. The page gives a new run
  // new charts (a key), so this runs once for each. The clock is written here and not rendered, so
  // that a frame can change its text without React's copy of it going out of step.
  useEffect(() => {
    if (first === null) return
    const say = (text: string) => { if (clock.current !== null) clock.current.textContent = text }
    if (drawn) {
      say(`${clockOf(first.start)} to ${clockOf(first.end)}`)
      return
    }
    say(clockOf(first.start))
    const began = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const root = box.current
      if (root === null) return
      const progress = Math.min(1, Math.max(0, (now - began) / DRAW_MS))
      root.querySelectorAll<SVGRectElement>('.lv-reveal-rect').forEach(rect => {
        rect.setAttribute('width', String(Number(rect.getAttribute('data-full')) * progress))
      })
      say(clockOf(first.start + (first.end - first.start) * progress))
      if (progress < 1) frame = requestAnimationFrame(tick)
      else setDrawn(true)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [first, drawn])

  if (first === null) return null
  return <div className="lv-day" aria-hidden="true">
    <div className="pr-label lv-day-head"><span>The day</span><span className="lv-clock" ref={clock} /></div>
    <div className="lv-charts" ref={box}>
      {width > 0 && specs.map((spec, i) => <Chart
        key={spec.id}
        spec={spec}
        width={width}
        named={i === 0}
        axis={i === specs.length - 1}
        drawn={drawn}
        hover={hover}
        onHover={setHover}
      />)}
    </div>
  </div>
}
