"use client"

import * as React from "react"
import * as TogglePrimitive from "@radix-ui/react-toggle"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// :focus-visible in globals.css squares every focused element to --r-sm, so the pill says so again.
const pill =
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-pill font-sans font-medium text-foreground transition-[background-color,box-shadow,color] duration-200 ease-out hover:bg-accent focus-visible:rounded-pill focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-azure disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none data-[state=on]:bg-hi/[.12]"

/**
 * A pill that is pressed or not. `sm` is 30px, `default` 36px and `lg` 44px, and below 700px
 * `sm` and `default` are 44px, as in Button. The `bare` variant and size add nothing at all: the
 * caller supplies the whole look (Segmented gives its items `.seg-item`).
 */
const toggleVariants = cva("", {
  variants: {
    variant: {
      default: pill,
      outline: cn(pill, "shadow-hairline hover:shadow-hairline-strong data-[state=on]:shadow-hairline-strong"),
      bare: "",
    },
    size: {
      sm: "h-[30px] min-w-[30px] px-3.5 text-xs max-[699px]:h-11",
      default: "h-9 min-w-9 px-[18px] text-[13.5px] max-[699px]:h-11",
      lg: "h-11 min-w-11 px-6 text-sm",
      bare: "",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
})

const Toggle = React.forwardRef<
  React.ElementRef<typeof TogglePrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TogglePrimitive.Root> &
    VariantProps<typeof toggleVariants>
>(({ className, variant, size, ...props }, ref) => (
  <TogglePrimitive.Root
    ref={ref}
    data-ui
    className={cn(toggleVariants({ variant, size }), className)}
    {...props}
  />
))

Toggle.displayName = TogglePrimitive.Root.displayName

export { Toggle, toggleVariants }
