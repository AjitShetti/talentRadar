import * as React from "react"

import { cn } from "@/lib/utils"

/** A placeholder block. It pulses, except for a viewer who asked for less motion. */
const Skeleton = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    data-ui
    className={cn(
      "animate-pulse rounded-md bg-hi/[.08] motion-reduce:animate-none",
      className
    )}
    {...props}
  />
))
Skeleton.displayName = "Skeleton"

export { Skeleton }
