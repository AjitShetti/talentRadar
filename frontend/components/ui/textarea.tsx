import * as React from "react"

import { cn } from "@/lib/utils"

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea
      data-ui
      className={cn(
        // :focus-visible in globals.css squares every focused element to --r-sm, so the radius is repeated.
        "flex min-h-[96px] w-full rounded-md border border-field-border bg-input px-3.5 py-2.5 font-sans text-sm leading-relaxed tracking-[-.01em] text-foreground transition-[background-color,border-color,box-shadow] duration-200 ease-out placeholder:text-placeholder hover:bg-field-hover focus-visible:rounded-md focus-visible:border-azure focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className
      )}
      ref={ref}
      {...props}
    />
  )
})
Textarea.displayName = "Textarea"

export { Textarea }
