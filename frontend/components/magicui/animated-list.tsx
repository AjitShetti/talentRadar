"use client"

import * as React from "react"
import { AnimatePresence, domAnimation, LazyMotion, m, useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

export interface AnimatedListProps {
  /** Give each child a stable `key`: that is how a new one is told from one that was already there. */
  children: React.ReactNode
  className?: string
}

/**
 * A list whose new children slide in. The ones there when it mounts are simply shown, and a child
 * that goes away goes at once. From Magic UI's AnimatedList (MIT, THIRD_PARTY_NOTICES.md), which
 * instead reveals its children one by one on a timer.
 *
 * Under reduced motion a new child is as still as the rest. The row keeps the same markup either
 * way, so what the server sent is what the browser hydrates.
 */
export function AnimatedList({ children, className }: AnimatedListProps) {
  const reduce = useReducedMotion()
  return (
    <div role="list" data-ui className={cn("flex flex-col gap-3", className)}>
      <LazyMotion features={domAnimation}>
        {/* initial={false}: the rows already there are in their final state with no entrance. */}
        <AnimatePresence initial={false}>
          {React.Children.toArray(children).map((child, index) => (
            <m.div
              key={React.isValidElement(child) && child.key !== null ? child.key : index}
              role="listitem"
              initial={reduce ? false : { opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", stiffness: 350, damping: 40 }}
            >
              {child}
            </m.div>
          ))}
        </AnimatePresence>
      </LazyMotion>
    </div>
  )
}
