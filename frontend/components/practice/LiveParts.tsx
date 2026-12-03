'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { ExcalidrawElementSkeleton } from '@excalidraw/excalidraw/data/transform'
import Segmented from '@/components/Segmented'
import type { BoardHandle } from '@/components/practice/DesignBoard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'
import {
  PART_HEIGHT, PART_WIDTH, asPart, clearSpot, isPlainShape, missingParts, partFor, partSkeleton,
  sameKnobs, startingParts, withKnobs,
} from '@/lib/live/board'
import type { PartView, StartingPart } from '@/lib/live/board'
import { inNumber } from '@/lib/live/checks'
import { DB_SIZES, KNOBS, PART_KINDS_ON_BAR, PART_LABEL, clampKnobs } from '@/lib/live/parts'
import type { DbSize, KnobSpec } from '@/lib/live/parts'
import type { Knobs, LiveScenario, PartKind } from '@/lib/live/types'

/**
 * The Parts bar and the knob panel of the Live day board (spec 5, 9.1). The bar drops a labelled
 * box on the board; one selected part shows its settings and what it costs a month; one selected
 * plain shape offers "Make it a part". The rules (what a part is, how a setting is written back,
 * which parts the problem places) are `lib/live/board.ts`; this file is the controls.
 *
 *  - A blank board on an editable answer gets Users and the outside services placed, once, on the
 *    board's first `onReady`. On a board with content, whichever of those is missing comes first
 *    in the bar instead, so nothing moves under someone's drawing.
 *  - A number is committed, clamped, when the field loses focus or Enter is pressed, and not on
 *    every key: a half-typed "2" of "2000" is not a timeout, and each change is a step of undo.
 *    While typing the field shows what was typed; Escape puts the stored value back.
 *  - A missing part (Users, an outside service) is dropped once however fast the button is pressed:
 *    a second press while the first is landing, or after it has, finds the part there and does nothing.
 *  - A read-only answer shows the settings, disabled, and no bar.
 */

type Props = {
  scenario: LiveScenario
  /** The board's handle, once the drawing has loaded. */
  board: BoardHandle | null
  /** The ids of the selected shapes, sorted. */
  selected: string[]
  readOnly: boolean
}

type Setting = number | boolean | string | null

/** The same hairline as the whiteboard's frame: white at 8% on dark, black at 8% on light. */
const PANEL = 'rounded-lg bg-card p-4 shadow-[inset_0_0_0_.5px_rgb(var(--hi)/.08)]'

function elementById(elements: readonly unknown[], id: string): unknown {
  return elements.find(element => typeof element === 'object' && element !== null && (element as { id?: unknown }).id === id)
}

/**
 * Puts shapes on the board and says the id of the first box. The library is the one the board has
 * already loaded, so this costs nothing; it is imported here, not at the top, because this file is
 * part of the page and the library is for the browser alone.
 */
async function put(board: BoardHandle, skeletons: unknown[]): Promise<string | null> {
  try {
    const { convertToExcalidrawElements } = await import('@excalidraw/excalidraw')
    const made = convertToExcalidrawElements(skeletons as ExcalidrawElementSkeleton[])
    board.insert(made)
    const box = made.find(element => element.type !== 'text')
    return box === undefined ? null : box.id
  } catch {
    return null
  }
}

export default function LiveParts({ scenario, board, selected, readOnly }: Props) {
  // Bumped by what this file changes on the board, which the board does not announce to the page.
  const [, setTick] = useState(0)
  const refresh = () => setTick(n => n + 1)
  const [settled, setSettled] = useState(false)
  const started = useRef(false)
  /** The missing parts being dropped now, by outside service id or kind. */
  const dropping = useRef(new Set<string>())
  const [kind, setKind] = useState<PartKind>('service')
  const barLabel = useId()

  // Users and the outside services, placed once on a blank board nobody has drawn on.
  useEffect(() => {
    if (board === null || readOnly || started.current) return
    started.current = true
    if (board.elements().length > 0) {
      setSettled(true)
      return
    }
    const middle = board.centre()
    const skeletons = startingParts(scenario, board.width()).flatMap(p =>
      partSkeleton(p.kind, { x: middle.x + p.at.x, y: middle.y + p.at.y }, p.label, p.outside),
    )
    void put(board, skeletons).then(() => setSettled(true))
  }, [board, readOnly, scenario])

  const elements = board === null ? [] : board.elements()

  /** Drops a part at the middle of what is on screen, steps off whatever is there, and selects it. */
  async function drop(partKind: PartKind, label: string, outside?: string): Promise<void> {
    if (board === null || readOnly) return
    const middle = board.centre()
    const at = clearSpot({ x: middle.x - PART_WIDTH / 2, y: middle.y - PART_HEIGHT / 2 }, board.elements())
    const id = await put(board, partSkeleton(partKind, at, label, outside))
    if (id !== null) board.select(id)
    refresh()
  }

  /**
   * Drops Users or an outside service the board lacks. The board is read again at the press, because
   * the bar was drawn from an earlier read; a part already on it, or already on its way, is not added again.
   */
  function dropMissing(p: StartingPart) {
    const key = p.outside ?? p.kind
    if (board === null || readOnly || dropping.current.has(key)) return
    if (!missingParts(scenario, board.elements()).some(m => (m.outside ?? m.kind) === key)) {
      refresh()
      return
    }
    dropping.current.add(key)
    void drop(p.kind, p.label, p.outside).finally(() => dropping.current.delete(key))
  }

  const one = selected.length === 1 ? selected[0] : null
  const shape = one === null ? undefined : elementById(elements, one)
  const view = one === null || board === null ? null : partFor(elements, scenario, one)

  function change(of: PartView, key: keyof Knobs, value: Setting) {
    if (board === null || readOnly) return
    const element = elementById(board.elements(), of.part.id)
    const next = clampKnobs(of.part.kind, { ...of.part.knobs, [key]: value }).knobs
    if (!sameKnobs(of.part.kind, next, of.part.knobs)) board.update(of.part.id, withKnobs(element, next))
    refresh()
  }

  function make() {
    if (board === null || readOnly || one === null) return
    board.update(one, asPart(shape, kind))
    refresh()
  }

  // Until the first look at the board is done the bar does not guess which of Users and the outside services are missing.
  const missing = board !== null && settled ? missingParts(scenario, elements) : []

  return <>
    {!readOnly && <div>
      <div className="pr-label" id={barLabel}>Parts</div>
      <div className="flex flex-wrap gap-2" role="group" aria-labelledby={barLabel}>
        {missing.map(p => <Button
          key={p.outside ?? p.kind}
          type="button"
          variant="secondary"
          size="sm"
          disabled={board === null}
          onClick={() => dropMissing(p)}
        >{p.label}</Button>)}
        {PART_KINDS_ON_BAR.map(k => <Button
          key={k}
          type="button"
          variant="secondary"
          size="sm"
          disabled={board === null}
          onClick={() => void drop(k, PART_LABEL[k])}
        >{PART_LABEL[k]}</Button>)}
      </div>
    </div>}

    {view !== null && <KnobPanel view={view} readOnly={readOnly} onChange={(key, value) => change(view, key, value)} />}

    {view === null && !readOnly && shape !== undefined && isPlainShape(shape) && <div className={`flex flex-wrap items-center gap-2 ${PANEL}`} role="group" aria-label="Make it a part">
      <NativeSelect className="w-44" aria-label="Kind of part" value={kind} onChange={e => setKind(e.target.value as PartKind)}>
        {PART_KINDS_ON_BAR.map(k => <option key={k} value={k}>{PART_LABEL[k]}</option>)}
      </NativeSelect>
      <Button type="button" variant="secondary" size="sm" onClick={make}>Make it a part</Button>
    </div>}
  </>
}

// ------------------------------------------------------------------------------------ the panel

function monthlyText(view: PartView): string {
  const { part, monthly } = view
  if (part.kind === 'users' || part.kind === 'outside') return 'Set by the problem'
  // An instance count that autoscaling may raise is only the least it costs.
  const grows = (part.kind === 'service' || part.kind === 'worker')
    && part.knobs.autoscale_max !== null && part.knobs.autoscale_max > part.knobs.instances
  return `${grows ? 'from ' : ''}₹${inNumber(monthly)} a month`
}

function KnobPanel({ view, readOnly, onChange }: {
  view: PartView
  readOnly: boolean
  onChange: (key: keyof Knobs, value: Setting) => void
}) {
  const { part } = view
  const knobs = part.knobs as Knobs
  const kindName = PART_LABEL[part.kind]
  return <section className={`grid gap-4 ${PANEL}`} aria-label={`${part.label} settings`}>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="font-display text-[15px] font-semibold tracking-[-.01em] text-foreground">{part.label}</span>
      {kindName !== part.label && <span className="text-xs text-muted-foreground">{kindName}</span>}
      <span className="ml-auto text-xs tabular-nums text-ink-2">{monthlyText(view)}</span>
    </div>
    {KNOBS[part.kind].length > 0 && <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-wrap items-end gap-x-6 gap-y-4 border-0 p-0">
      {KNOBS[part.kind].map(spec => {
        const value = knobs[spec.key] ?? null
        if (spec.type === 'bool') {
          return <Label key={spec.key} className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm text-foreground">
            <Switch checked={value === true} onCheckedChange={checked => onChange(spec.key, checked)} />
            {spec.label}
          </Label>
        }
        if (spec.type === 'size') {
          return <div key={spec.key} className={`grid justify-items-start gap-2 max-[699px]:[&_.seg-item]:min-h-11${readOnly ? ' opacity-50' : ''}`}>
            <Label asChild><span>{spec.label}</span></Label>
            <Segmented<DbSize>
              label={spec.label}
              options={DB_SIZES.map(size => ({ value: size, label: size }))}
              value={DB_SIZES.indexOf(value as DbSize) >= 0 ? (value as DbSize) : 'M'}
              onChange={size => onChange(spec.key, size)}
            />
          </div>
        }
        return <NumberKnob
          key={`${part.id}:${spec.key}`}
          spec={spec}
          value={typeof value === 'number' ? value : null}
          floor={spec.min_from === undefined ? undefined : Number(knobs[spec.min_from])}
          disabled={readOnly}
          onCommit={next => onChange(spec.key, next)}
        />
      })}
    </fieldset>}
  </section>
}

function noop() {}

/**
 * A whole-number setting. It shows what was typed while it is typed and hands over a number, to be
 * clamped, when the field loses focus or Enter is pressed; Escape puts the stored value back. An
 * empty field is "Off" for a setting that can be off (autoscale), and is put back for one that cannot.
 */
function NumberKnob({ spec, value, floor, disabled, onCommit }: {
  spec: KnobSpec
  value: number | null
  /** Another setting this one may not go below, as the part has it now. */
  floor?: number
  disabled: boolean
  onCommit: (value: number | null) => void
}) {
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : String(value))
  const min = Math.max(spec.min ?? -Infinity, floor !== undefined && Number.isFinite(floor) ? floor : -Infinity)

  function commit() {
    if (draft === null) return
    setDraft(null)
    const typed = draft.trim()
    if (typed === '') {
      if (spec.nullable === true) onCommit(null)
      return
    }
    const number = Number(typed)
    if (!Number.isNaN(number)) onCommit(number)
  }

  // Pressing on the board selects something else before this field can lose focus, and the panel
  // is gone by then, so a number typed and not yet committed is committed as the panel goes.
  const pending = useRef<() => void>(commit)
  pending.current = draft === null ? noop : commit
  useEffect(() => () => pending.current(), [])

  return <div className="grid content-start gap-2">
    <Label htmlFor={id}>{spec.label}</Label>
    <Input
      id={id}
      className="w-28"
      type="number"
      inputMode="numeric"
      autoComplete="off"
      min={Number.isFinite(min) ? min : undefined}
      max={spec.max}
      step={1}
      value={shown}
      placeholder={spec.nullable === true ? 'Off' : undefined}
      disabled={disabled}
      onChange={e => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          setDraft(null)
        }
      }}
    />
  </div>
}
