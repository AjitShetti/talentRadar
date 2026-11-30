'use client'

import { FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { api } from '@/lib/api'
import { KINDS, LABEL_MAX, MAX_BLOCKS, newBlockId, nextBlockTime, routineProblem, type Routine, type RoutineBlock, type RoutineKind } from '@/lib/routine'

const KIND_KEYS = Object.keys(KINDS) as RoutineKind[]

/**
 * The routine's blocks as a form: a time, what the block is for, an optional name and a way
 * to remove it. It edits in place, as the interview time on /applications does. Saving sends
 * the whole routine; what the server answers is what is shown and what `onSaved` is given.
 * A refused save shows the server's own sentence, which `routineProblem` has usually said first.
 */
export default function RoutineEditor({ initial, onSaved, onCancel, saveLabel = 'Save routine' }: {
  initial: RoutineBlock[]
  onSaved: (routine: Routine) => void
  onCancel?: () => void
  saveLabel?: string
}) {
  const [blocks, setBlocks] = useState<RoutineBlock[]>(initial)
  // Counts every edit, so a reply to a save is not laid over what was typed while it was on its way.
  const edits = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // "Saved." stays until the next edit makes it untrue.
  const [saved, setSaved] = useState(false)
  // A block added here takes the keyboard; the ones that were already there do not.
  const [added, setAdded] = useState<string | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  // Removing a row takes the keyboard's place with it; it goes to the button that adds one, once that is enabled again.
  const [removals, setRemovals] = useState(0)
  useEffect(() => { if (removals > 0) addButton.current?.focus() }, [removals])

  const update = (next: (current: RoutineBlock[]) => RoutineBlock[]) => { edits.current += 1; setSaved(false); setBlocks(next) }
  const change = (id: string, patch: Partial<RoutineBlock>) => update(current => current.map(block => block.id === id ? { ...block, ...patch } : block))
  // A name left at its kind's default follows the kind; one the user wrote stays.
  const changeKind = (block: RoutineBlock, kind: RoutineKind) =>
    change(block.id, { kind, label: block.label === KINDS[block.kind]?.label ? '' : block.label })
  const add = () => {
    const block: RoutineBlock = { id: newBlockId(), at: nextBlockTime(blocks), kind: 'apply', label: '' }
    setAdded(block.id)
    update(current => [...current, block])
  }
  const remove = (id: string) => {
    update(current => current.filter(block => block.id !== id))
    setRemovals(count => count + 1)
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const problem = routineProblem(blocks)
    if (problem) { setError(problem); return }
    setError('')
    setSaved(false)
    setBusy(true)
    const sent = edits.current
    try {
      const reply = await api.routine.save(blocks)
      // The server's blocks are in clock order, each with its name. They replace the form's unless it has been edited since.
      if (edits.current === sent) setBlocks(reply.blocks)
      setSaved(true)
      onSaved(reply)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the routine.')
    } finally {
      setBusy(false)
    }
  }

  // The fieldset is only there to switch every field and button off while a save is on its way, so nothing typed then is dropped.
  // `yd-edit` carries no style: Your day on the Overview looks for the form by it to give it the keyboard.
  return <form className="yd-edit flex flex-col gap-4" onSubmit={submit} aria-label="Daily routine">
    <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0" disabled={busy}>
      {blocks.length > 0 && <>
        <p className="ov2-quiet">Times are in IST.</p>
        {/* A row is time, kind, name and Remove. Up to 560px the name takes a line under the time and kind, Remove beside it,
            and blocks sit 20px apart where a block's own two lines are 8px, so they read as blocks. */}
        <ul className="m-0 grid list-none gap-3 p-0 max-[560px]:gap-5">
          {blocks.map((block, i) => <li
            className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 max-[560px]:grid-cols-[auto_minmax(0,1fr)_auto]"
            key={block.id}
          >
            <Input
              className="w-[7.5rem] max-[560px]:col-start-1 max-[560px]:row-start-1"
              type="time"
              autoFocus={block.id === added}
              aria-label={`Time of block ${i + 1}`}
              value={block.at}
              onChange={e => change(block.id, { at: e.target.value })}
            />
            <NativeSelect
              className="max-[560px]:col-[2/4] max-[560px]:row-start-1"
              aria-label={`What block ${i + 1} is for`}
              value={block.kind}
              onChange={e => changeKind(block, e.target.value as RoutineKind)}
            >
              {KIND_KEYS.map(kind => <option key={kind} value={kind}>{KINDS[kind].name}</option>)}
            </NativeSelect>
            <Input
              className="max-[560px]:col-[1/3] max-[560px]:row-start-2"
              maxLength={LABEL_MAX}
              aria-label={`Name of block ${i + 1}`}
              placeholder={KINDS[block.kind]?.label || 'Name it'}
              value={block.label}
              onChange={e => change(block.id, { label: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-[560px]:col-start-3 max-[560px]:row-start-2"
              aria-label={`Remove block ${i + 1}`}
              onClick={() => remove(block.id)}
            >Remove</Button>
          </li>)}
        </ul>
      </>}
      {error && <p className="form-error m-0" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" ref={addButton} disabled={blocks.length >= MAX_BLOCKS} onClick={add}>Add a block</Button>
        <Button type="submit" variant="secondary" disabled={busy}>{busy ? 'Saving…' : saveLabel}</Button>
        {saved && <p className="success-message m-0" role="status">Saved.</p>}
        {onCancel && <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
      </div>
    </fieldset>
  </form>
}
