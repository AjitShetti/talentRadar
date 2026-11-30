'use client'

import { useEffect, useRef } from 'react'
import { useDay } from '@/components/DayLine'
import { dotAt, GRID, quietField, type Rect } from '@/lib/dot-ground'

/**
 * The ground behind every signed-in page: a dot matrix in the two inks that
 * thickens and warms with today's load (lib/dot-ground.ts holds the rules).
 *
 * No dot may sit under a word. After layout, and whenever it changes, every line
 * of text, every control and the nav is measured into document coordinates, and
 * the field is cleared around them, and around the day line's band. A word inside something fixed or sticky (the
 * nav, a dialog) moves with the viewport, not the page, so that box is read live
 * on every draw and cleared whole.
 *
 * Without a load (signed out, before the briefing, another account) or without a
 * 2D canvas, the ground stays plain.
 */

const CONTROLS = 'a, button, [role=button], input, select, textarea'
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'])
/** Draws at most this often while drifting: slower on a touch screen, to spare the battery. */
const FRAME_MS = 50
const TOUCH_FRAME_MS = 125
/** A ::before or ::after that writes words, not an empty decoration. */
const writesWords = (content: string) => content !== 'none' && content !== 'normal' && content.replace(/["']/g, '').trim() !== ''

export default function DotGround({ load }: { load?: number }) {
  const dayLoad = useDay().load
  const effective = load ?? dayLoad
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ctx = effective === null ? null : canvas.getContext('2d')
    if (effective === null || !ctx) {
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
      canvas.dataset.load = 'none'
      return
    }

    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    const fine = window.matchMedia('(pointer: fine)')
    let rects: Rect[] = []
    let pinned: Element[] = []
    let inks: [string, string] = ['', '']
    let light = false
    let width = 0, height = 0, cols = 0, rows = 0
    let pointer: [number, number] | null = null
    let measurePending = 0, loop = 0, last = 0
    const start = performance.now() - Math.random() * 60_000

    const readTheme = () => {
      const style = getComputedStyle(document.documentElement)
      inks = [style.getPropertyValue('--accent').trim() || '#2C75FF', style.getPropertyValue('--warm').trim() || '#FFA07A']
      light = document.documentElement.dataset.theme === 'light'
    }

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      cols = Math.ceil(width / GRID)
      rows = Math.ceil(height / GRID)
    }

    /** Rects come back in the viewport's pixels; under a CSS zoom the canvas's own differ. */
    const zoom = () => {
      const box = canvas.getBoundingClientRect().width
      return box ? canvas.clientWidth / box : 1
    }

    const measure = () => {
      const k = zoom(), scrollY = window.scrollY
      const roots = new Map<Element, Element | null>()
      /** The nearest fixed or sticky box holding `el`, or null when it scrolls with the page. */
      const pinnedRoot = (el: Element | null): Element | null => {
        if (!el || el === document.body || el === document.documentElement) return null
        const known = roots.get(el)
        if (known !== undefined) return known
        const position = getComputedStyle(el).position
        const root = position === 'fixed' || position === 'sticky' ? el : pinnedRoot(el.parentElement)
        roots.set(el, root)
        return root
      }
      const next: Rect[] = []
      const boxes = new Set<Element>()
      const add = (el: Element, list: ArrayLike<DOMRect>) => {
        const root = pinnedRoot(el)
        if (root) { boxes.add(root); return }
        for (const r of Array.from(list)) {
          if (r.width <= 0 || r.height <= 0) continue
          next.push({ left: r.left * k, right: r.right * k, top: r.top * k + scrollY, bottom: r.bottom * k + scrollY })
        }
      }
      const range = document.createRange()
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      const seen = new Set<Element>()
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (!parent || SKIP.has(parent.tagName) || !node.textContent?.trim()) continue
        range.selectNodeContents(node)
        const list = range.getClientRects()
        if (list.length) add(parent, list)
        // Words written by CSS have no text node: clear the box of an element that has them.
        if (seen.has(parent)) continue
        seen.add(parent)
        if (writesWords(getComputedStyle(parent, '::before').content) || writesWords(getComputedStyle(parent, '::after').content)) add(parent, parent.getClientRects())
      }
      document.querySelectorAll(CONTROLS).forEach(el => add(el, el.getClientRects()))
      // Nothing but the day's own marks is drawn on the day line, so its whole band stays clear.
      document.querySelectorAll('.day-line').forEach(el => add(el, el.getClientRects()))
      document.querySelectorAll('.topnav').forEach(el => boxes.add(el))
      boxes.delete(canvas)
      rects = next
      pinned = Array.from(boxes)
    }

    const draw = (now: number) => {
      const t = still.matches ? 0 : (now - start) / 1000
      const scrollY = window.scrollY, k = zoom()
      const live = pinned.flatMap(el => Array.from(el.getClientRects())
        .filter(r => r.width > 0 && r.height > 0)
        .map(r => ({ left: r.left * k, right: r.right * k, top: r.top * k + scrollY, bottom: r.bottom * k + scrollY })))
      const quiet = quietField(live.length ? rects.concat(live) : rects, cols, rows, scrollY)
      const reach = still.matches || !fine.matches ? null : pointer
      const shade = light ? 0.62 : 0.8
      ctx.clearRect(0, 0, width, height)
      // Dots far from any word share an alpha, so each ink is one path; the rest are filled one by one.
      for (const ink of [0, 1] as const) {
        ctx.fillStyle = inks[ink]
        ctx.globalAlpha = shade
        ctx.beginPath()
        for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
          const q = quiet[j * cols + i]
          if (q < 1) continue
          const dot = dotAt(i, j, effective, t, q, reach)
          if (!dot || dot.ink !== ink) continue
          ctx.moveTo(dot.x + dot.r, dot.y)
          ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2)
        }
        ctx.fill()
      }
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const q = quiet[j * cols + i]
        if (q <= 0 || q >= 1) continue
        const dot = dotAt(i, j, effective, t, q, reach)
        if (!dot) continue
        ctx.fillStyle = inks[dot.ink]
        ctx.globalAlpha = dot.alpha * shade
        ctx.beginPath()
        ctx.arc(dot.x, dot.y, dot.r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
      last = now
      canvas.dataset.load = String(effective)
    }

    const tick = (now: number) => {
      loop = 0
      if (document.hidden || still.matches) return
      if (now - last >= (fine.matches ? FRAME_MS : TOUCH_FRAME_MS)) draw(now)
      loop = requestAnimationFrame(tick)
    }
    const run = () => {
      if (!loop && !document.hidden && !still.matches) loop = requestAnimationFrame(tick)
    }

    /** Measure and draw before the next paint, once however many changes asked for it. */
    const remeasure = () => {
      if (measurePending) return
      measurePending = requestAnimationFrame(now => {
        measurePending = 0
        measure()
        draw(now)
      })
    }

    const onScroll = (event: Event) => {
      // The window's own scroll moves every rect by the same amount: redraw now, no re-measure.
      if (event.target === document || event.target === document.documentElement) draw(performance.now())
      else remeasure()
    }
    const onPointer = (event: PointerEvent) => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') pointer = [event.clientX, event.clientY] }
    const onLeave = () => { pointer = null }
    const onVisible = () => { if (!document.hidden) { remeasure(); run() } }
    const onMotion = () => { remeasure(); run() }
    /**
     * Layout is clean inside a ResizeObserver callback, so measure and draw now: deferring to the next
     * frame would paint this one blank. Setting the canvas size clears it, so only when it changed.
     */
    const onResize = () => {
      if (canvas.clientWidth !== width || canvas.clientHeight !== height) size()
      measure()
      draw(performance.now())
    }

    const mutations = new MutationObserver(records => {
      if (records.every(record => record.target === canvas)) return
      remeasure()
    })
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'data-state'] })
    const theme = new MutationObserver(() => { readTheme(); draw(performance.now()) })
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] })
    const resize = new ResizeObserver(onResize)
    resize.observe(document.body)
    resize.observe(canvas)

    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    document.addEventListener('transitionend', remeasure, true)
    document.addEventListener('animationend', remeasure, true)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pointermove', onPointer, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)
    still.addEventListener('change', onMotion)
    document.fonts?.ready.then(remeasure).catch(() => {})

    readTheme()
    size()
    measure()
    draw(performance.now())
    run()

    return () => {
      cancelAnimationFrame(loop)
      cancelAnimationFrame(measurePending)
      mutations.disconnect()
      theme.disconnect()
      resize.disconnect()
      document.removeEventListener('scroll', onScroll, { capture: true })
      document.removeEventListener('transitionend', remeasure, true)
      document.removeEventListener('animationend', remeasure, true)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pointermove', onPointer)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      still.removeEventListener('change', onMotion)
    }
  }, [effective])

  return <canvas ref={ref} className="dot-ground" aria-hidden="true" data-load="none" />
}
