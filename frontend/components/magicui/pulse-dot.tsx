"use client"

import * as React from "react"
import { useReducedMotion } from "motion/react"

import { cn } from "@/lib/utils"

/** Green is live and fine, salmon is "this needs you", red is down. The class names are written out for Tailwind to find. */
const TONES = {
  success: "bg-success",
  warm: "bg-warm",
  danger: "bg-danger",
} as const

export interface PulseDotProps {
  tone: keyof typeof TONES
  /** The word that says what the dot means, such as "Live" or "Now". The dot alone says nothing. */
  label: string
  className?: string
}

/**
 * An 8px dot with a ring that spreads from it, then its label. The ring is the only thing that
 * moves, and only for a visitor who allows motion: otherwise it is not rendered at all and the
 * dot is the whole state. Not in Magic UI's list: a small pulse in its style.
 *
 * The ring waits for the first effect so that the server's markup (which cannot know the
 * visitor's setting) and the browser's first render are the same.
 */
export function PulseDot({ tone, label, className }: PulseDotProps) {
  const reduce = useReducedMotion()
  const [mounted, setMounted] = React.useState(false)
  React.useEffect(() => setMounted(true), [])

  return (
    <span
      data-ui
      data-tone={tone}
      className={cn("inline-flex items-center gap-2 text-[13px] font-medium leading-none text-foreground", className)}
    >
      <span aria-hidden="true" className="relative inline-flex size-2 shrink-0">
        {mounted && !reduce ? (
          <span
            data-pulse-ring=""
            className={cn("absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping", TONES[tone])}
          />
        ) : null}
        <span data-pulse-dot="" className={cn("relative size-2 rounded-full", TONES[tone])} />
      </span>
      {label}
    </span>
  )
}
