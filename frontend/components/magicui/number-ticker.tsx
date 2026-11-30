"use client"

import * as React from "react"
import { animate, useInView, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

// Rupee figures are grouped the Indian way (1,21,28,855), not in thousands and millions.
const INDIAN = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 })

const indian = (n: number) => INDIAN.format(n)

/** A tween, not Magic UI's spring: a spring takes ten seconds to settle on a seven-digit figure. */
const COUNT_SECONDS = 1.4

export interface NumberTickerProps {
  value: number
  /**
   * How a number is written. The default groups in lakh and crore and shows no decimals, so a
   * figure with decimals (a rating, a percentage) passes its own.
   */
  format?: (n: number) => string
  className?: string
}

/**
 * Counts up from 0 to `value` once it is in view, and counts on from what it shows when `value`
 * changes. From Magic UI's NumberTicker (MIT, THIRD_PARTY_NOTICES.md).
 *
 * The server sends the final figure, so with no script, with reduced motion, or in a browser that
 * cannot say what is in view, it is the figure from the first paint and never a 0 that is wrong.
 * Only a browser that allows motion drops to 0 before its first paint, to count from there.
 */
export function NumberTicker({ value, format = indian, className }: NumberTickerProps) {
  const ref = React.useRef<HTMLSpanElement>(null)
  const reduce = useReducedMotion()
  const inView = useInView(ref, { once: true })
  const [shown, setShown] = React.useState(value)
  // What is on screen right now, so a new value counts on from it rather than from 0.
  const current = React.useRef(value)

  const show = React.useCallback((n: number) => {
    current.current = n
    setShown(n)
  }, [])

  React.useLayoutEffect(() => {
    if (reduce || typeof IntersectionObserver === "undefined") {
      show(value)
      return
    }
    if (!inView) {
      show(0)
      return
    }
    const count = animate(current.current, value, {
      duration: COUNT_SECONDS,
      ease: "easeOut",
      onUpdate: show,
      onComplete: () => show(value),
    })
    return () => count.stop()
  }, [reduce, inView, value, show])

  return (
    <span ref={ref} data-ui className={cn("inline-block tabular-nums", className)}>
      {format(shown)}
    </span>
  )
}
