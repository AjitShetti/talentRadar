import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A filled field: --field with a quiet border, an azure border and ring on focus (the house look
 * in globals.css). 36px, 44px below 700px like Button, so a field and its button line up.
 */
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        data-ui
        type={type}
        className={cn(
          // :focus-visible in globals.css squares every focused element to --r-sm, so the radius is repeated.
          "flex h-9 w-full min-w-0 rounded-md border border-field-border bg-input px-3.5 font-sans text-sm tracking-[-.01em] text-foreground transition-[background-color,border-color,box-shadow] duration-200 ease-out placeholder:text-placeholder hover:bg-field-hover focus-visible:rounded-md focus-visible:border-azure focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-[699px]:h-11",
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
