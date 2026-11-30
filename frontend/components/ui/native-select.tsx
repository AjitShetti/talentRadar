import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A plain list of options is a native <select>: the phone opens its own picker, the keyboard
 * and screen readers already know it, and there is nothing to trap focus in. This styles it
 * like Input and draws the house `.caret` after it, which is a CSS triangle and not an icon.
 *
 * `className` goes on the wrapper, so it is the place to give the field a width. Every other
 * prop (id, name, value, onChange, aria-*) reaches the <select> itself.
 */
const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...props }, ref) => (
  <span data-ui className={cn("relative inline-flex w-full min-w-0", className)}>
    <select
      data-ui
      ref={ref}
      className="peer h-9 w-full min-w-0 cursor-pointer appearance-none rounded-md border border-field-border bg-input pl-3.5 pr-9 font-sans text-sm tracking-[-.01em] text-foreground transition-[background-color,border-color,box-shadow] duration-200 ease-out hover:bg-field-hover focus-visible:rounded-md focus-visible:border-azure focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 max-[699px]:h-11"
      {...props}
    >
      {children}
    </select>
    <i
      className="caret pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-faint peer-disabled:opacity-50"
      aria-hidden="true"
    />
  </span>
))
NativeSelect.displayName = "NativeSelect"

export { NativeSelect }
