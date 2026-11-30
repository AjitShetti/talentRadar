'use client'

import Link from 'next/link'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

/**
 * A segmented control: a recessed track with one raised pill that slides to the
 * chosen segment. Adapted from Opensource UI's Segmented Control (MIT, see
 * THIRD_PARTY_NOTICES.md). Pass `options` + `onChange` for a value picker, or
 * `links` for navigation between sibling pages.
 *
 * A value picker is a ToggleGroup (`type="single"`: a `radiogroup` of `radio` items, one tab stop).
 * Radix moves only focus on an arrow key, but a segmented control has always chosen the segment it
 * reaches, and its callers rely on that, so ArrowLeft and ArrowRight are caught first and select.
 * `links` is a `nav` of links, the current one marked `aria-current="page"`.
 */
type Props<T extends string> =
  | { label: string; options: { value: T; label: string }[]; value: T; onChange: (value: T) => void; links?: undefined }
  | { label: string; links: { href: string; label: string }[]; value: string; options?: undefined; onChange?: undefined }

export default function Segmented<T extends string>(props: Props<T>) {
  const trackRef = useRef<HTMLElement | null>(null)
  const pillRef = useRef<HTMLSpanElement>(null)
  // A callback ref, because the track is a div for a picker and a nav for links.
  const setTrack = useCallback((el: HTMLElement | null) => { trackRef.current = el }, [])
  const items = props.links ? props.links.map(link => ({ key: link.href, label: link.label })) : props.options.map(option => ({ key: option.value, label: option.label }))
  const index = Math.max(0, items.findIndex(item => item.key === props.value))

  useLayoutEffect(() => {
    const place = () => {
      const pill = pillRef.current
      const el = trackRef.current?.querySelectorAll<HTMLElement>('.seg-item')[index]
      if (!pill || !el) return
      pill.style.width = `${el.offsetWidth}px`
      pill.style.transform = `translateX(${el.offsetLeft}px)`
    }
    place()
    window.addEventListener('resize', place)
    document.fonts?.ready.then(place).catch(() => {})
    return () => window.removeEventListener('resize', place)
  }, [index, items.length])

  if (props.links) {
    return <nav className="seg" ref={setTrack} aria-label={props.label}>
      <span className="seg-pill" ref={pillRef} aria-hidden="true" />
      {props.links.map((link, i) => <Link key={link.href} href={link.href} className="seg-item" data-on={i === index ? 'true' : undefined} aria-current={i === index ? 'page' : undefined}>{link.label}</Link>)}
    </nav>
  }

  const { options, onChange } = props
  // Capture phase: Radix's own handler, on the item, would move focus and stop there.
  const choose = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const radios = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('.seg-item'))
    const from = radios.findIndex(radio => radio.contains(e.target as Node))
    if (from < 0) return
    e.preventDefault()
    e.stopPropagation()
    const next = (from + (e.key === 'ArrowRight' ? 1 : -1) + radios.length) % radios.length
    onChange(options[next].value)
    radios[next].focus()
  }

  return <ToggleGroup
    ref={setTrack}
    type="single"
    variant="bare"
    size="bare"
    className="seg gap-0.5"
    aria-label={props.label}
    orientation="horizontal"
    value={props.value}
    onValueChange={value => { if (value) onChange(value as T) }}
    onKeyDownCapture={choose}
  >
    <span className="seg-pill" ref={pillRef} aria-hidden="true" />
    {options.map((option, i) => <ToggleGroupItem
      key={option.value}
      value={option.value}
      className="seg-item"
      data-on={i === index ? 'true' : undefined}
    >{option.label}</ToggleGroupItem>)}
  </ToggleGroup>
}
