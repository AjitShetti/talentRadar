'use client'

import { useEffect, useState } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DEFAULT_THEME, readChoice, saveChoice, THEME_EVENT, THEME_KEY, type ThemeChoice } from '@/lib/theme'

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * System / Light / Dark as one row of three pills: the choice is saved per browser and applied to
 * <html data-theme> at once (lib/theme.ts).
 *
 * A ToggleGroup (`type="single"`: a `radiogroup` of `radio` items, one tab stop). Radix moves only
 * focus on an arrow key, but this switch has always chosen the item it reaches, as any radio group
 * does, so ArrowLeft and ArrowRight are caught first and choose (as Segmented does).
 */
export default function ThemeSwitch() {
  const [choice, setChoice] = useState<ThemeChoice>(DEFAULT_THEME)

  useEffect(() => {
    setChoice(readChoice())
    const onChange = (e: Event) => setChoice((e as CustomEvent<ThemeChoice>).detail)
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY) setChoice(readChoice()) }
    window.addEventListener(THEME_EVENT, onChange)
    window.addEventListener('storage', onStorage)
    return () => { window.removeEventListener(THEME_EVENT, onChange); window.removeEventListener('storage', onStorage) }
  }, [])

  const pick = (value: ThemeChoice) => { setChoice(value); saveChoice(value) }

  // Capture phase: Radix's own handler, on the item, would move focus and stop there.
  const choose = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const radios = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'))
    const from = radios.findIndex(radio => radio.contains(e.target as Node))
    if (from < 0) return
    e.preventDefault()
    e.stopPropagation()
    const next = (from + (e.key === 'ArrowRight' ? 1 : -1) + radios.length) % radios.length
    pick(OPTIONS[next].value)
    radios[next].focus()
  }

  return <ToggleGroup
    type="single"
    size="sm"
    aria-label="Appearance"
    orientation="horizontal"
    // The row is a track the three pills sit in; one pill (on) is lit.
    className="grid w-full grid-cols-3 gap-0.5 rounded-pill bg-hi/[.06] p-[3px] shadow-hairline"
    value={choice}
    // Pressing the chosen item again reports an empty value, and the choice stays.
    onValueChange={value => { if (value) pick(value as ThemeChoice) }}
    onKeyDownCapture={choose}
  >
    {OPTIONS.map(({ value, label }) => <ToggleGroupItem
      key={value}
      value={value}
      className="w-full text-muted-foreground data-[state=on]:bg-glider data-[state=on]:text-foreground data-[state=on]:shadow-glider"
    >{label}</ToggleGroupItem>)}
  </ToggleGroup>
}
