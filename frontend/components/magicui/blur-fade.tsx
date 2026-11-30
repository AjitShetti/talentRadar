"use client"

import * as React from "react"
import { animate, domAnimation, LazyMotion, m, useInView, useMotionValue, useReducedMotion, useTransform } from "motion/react"

/** Where it waits until it is first in view. */
const WAITING = { opacity: 0, y: 6, blur: 6 }

export interface BlurFadeProps {
  children: React.ReactNode
  /** Seconds to hold back once it is in view, to stagger a few of them. */
  delay?: number
  className?: string
}

/**
 * Fades in and comes into focus, once, the first time it is in view. From Magic UI's BlurFade
 * (MIT, THIRD_PARTY_NOTICES.md).
 *
 * It starts as plain, visible content: that is what the server sends, what reduced motion keeps
 * and what a browser with no way to say what is in view gets. Only a browser that allows motion
 * hides it before its first paint, then shows it when it scrolls into view.
 *
 * The blur is a number that is written as `none` at 0, so a block that has come into focus has no
 * filter at all, and so no stacking context of its own, rather than `blur(0px)`.
 */
export function BlurFade({ children, delay = 0, className }: BlurFadeProps) {
  const ref = React.useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()
  const inView = useInView(ref, { once: true })
  const opacity = useMotionValue(1)
  const y = useMotionValue(0)
  const blur = useMotionValue(0)
  const filter = useTransform(blur, (px) => (px === 0 ? "none" : `blur(${px}px)`))

  React.useLayoutEffect(() => {
    if (reduce || typeof IntersectionObserver === "undefined") return
    if (!inView) {
      opacity.set(WAITING.opacity)
      y.set(WAITING.y)
      blur.set(WAITING.blur)
      return
    }
    const transition = { delay: 0.04 + delay, duration: 0.4, ease: "easeOut" } as const
    const runs = [animate(opacity, 1, transition), animate(y, 0, transition), animate(blur, 0, transition)]
    return () => runs.forEach((run) => run.stop())
  }, [reduce, inView, delay, opacity, y, blur])

  return (
    // `m` has no renderer of its own: LazyMotion is what writes a motion value to the element's style.
    <LazyMotion features={domAnimation}>
      <m.div ref={ref} data-ui style={{ opacity, y, filter }} className={className}>
        {children}
      </m.div>
    </LazyMotion>
  )
}
