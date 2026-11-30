import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * A small tint at --*-soft with the --*-dark text on it. State is told by the word and by this
 * tint, never by a fill behind a whole row (DESIGN.md rule 6). `warm` is salmon and means only
 * "this needs you": it is never a button and never decoration.
 */
const badgeVariants = cva(
  "inline-flex items-center gap-1 whitespace-nowrap rounded-pill px-2.5 py-[3px] font-sans text-[11px] font-semibold leading-4 tracking-[0]",
  {
    variants: {
      variant: {
        neutral: "bg-hi/[.08] text-muted-foreground",
        accent: "bg-azure-soft text-azure-dark",
        success: "bg-success-soft text-success-dark",
        warning: "bg-warning-soft text-warning-dark",
        danger: "bg-danger-soft text-danger-dark",
        warm: "bg-warm-soft text-warm-ink",
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = "neutral", ...props }, ref) => (
    <span
      ref={ref}
      data-ui
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
)
Badge.displayName = "Badge"

export { Badge, badgeVariants }
