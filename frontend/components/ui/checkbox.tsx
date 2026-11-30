"use client"

import * as React from "react"
import * as CheckboxPrimitive from "@radix-ui/react-checkbox"

import { cn } from "@/lib/utils"

/**
 * Azure when on (the one interactive colour). The tick is a CSS check: the right and bottom
 * borders of a small box turned 45 degrees, so there is no icon to import. Below 700px an
 * invisible `before:` box makes the tap area about 44px without moving anything.
 */
const Checkbox = React.forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    data-ui
    className={cn(
      // :focus-visible in globals.css squares every focused element to --r-sm, so the radius is repeated.
      "peer relative h-[18px] w-[18px] shrink-0 rounded-[6px] border border-hi/[.32] bg-input transition-[background-color,border-color] duration-200 ease-out hover:border-hi/50 focus-visible:rounded-[6px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-azure data-[state=checked]:bg-azure max-[699px]:before:absolute max-[699px]:before:-inset-3 max-[699px]:before:content-['']",
      className
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator className="absolute inset-0 block after:absolute after:left-1/2 after:top-1/2 after:h-[9px] after:w-[5px] after:-translate-x-1/2 after:-translate-y-[62%] after:rotate-45 after:border-0 after:border-b-2 after:border-r-2 after:border-solid after:border-azure-foreground after:content-['']" />
  </CheckboxPrimitive.Root>
))
Checkbox.displayName = CheckboxPrimitive.Root.displayName

export { Checkbox }
