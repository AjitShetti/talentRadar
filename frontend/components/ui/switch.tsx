"use client"

import * as React from "react"
import * as SwitchPrimitives from "@radix-ui/react-switch"

import { cn } from "@/lib/utils"

/**
 * On is azure, off is a quiet overlay, and the knob is always the white that sits on azure.
 * Below 700px an invisible `before:` box makes the tap area about 44px without moving anything.
 */
const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitives.Root
    data-ui
    className={cn(
      // :focus-visible in globals.css squares every focused element to --r-sm, so the pill says so again.
      "peer relative inline-flex h-6 w-[42px] shrink-0 cursor-pointer items-center rounded-pill p-0.5 transition-colors duration-200 ease-out focus-visible:rounded-pill focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-azure data-[state=unchecked]:bg-hi/[.2] max-[699px]:before:absolute max-[699px]:before:-inset-2.5 max-[699px]:before:content-['']",
      className
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className="pointer-events-none block h-5 w-5 rounded-full bg-azure-foreground shadow-[0_1px_3px_rgb(0_0_0/.4)] transition-transform duration-300 ease-spring data-[state=checked]:translate-x-[18px] data-[state=unchecked]:translate-x-0 motion-reduce:transition-none"
    />
  </SwitchPrimitives.Root>
))
Switch.displayName = SwitchPrimitives.Root.displayName

export { Switch }
