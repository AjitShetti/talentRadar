import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * DESIGN.md rule 7: controls are translucent pills and there is one white `--shine` primary per
 * view. `sm` is 30px, `default` 36px and `lg` 44px. Below 700px `sm` and `default` grow to 44px
 * (rule 10: tap targets), so a phone never gets a thin control.
 */
const buttonVariants = cva(
  // :focus-visible in globals.css squares every focused element to --r-sm, so the pill says so again.
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-pill font-sans font-semibold tracking-[-.01em] transition-[background-color,box-shadow,filter,transform,color] duration-200 ease-spring focus-visible:rounded-pill focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-azure active:scale-[.96] active:duration-100 disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "bg-shine text-on-shine shadow-shine hover:shadow-shine-hover hover:brightness-[1.04]",
        secondary:
          "bg-accent text-foreground shadow-hairline hover:bg-hi/[.12] hover:shadow-hairline-strong",
        ghost: "text-foreground hover:bg-accent",
        link: "text-azure-dark hover:text-azure-light",
        destructive: "bg-danger-soft text-danger hover:bg-danger/[.22]",
      },
      size: {
        sm: "h-[30px] px-3.5 text-xs max-[699px]:h-11",
        default: "h-9 px-[18px] text-[13.5px] max-[699px]:h-11",
        lg: "h-11 px-6 text-sm",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant = "default", size = "default", asChild = false, ...props },
    ref
  ) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        data-ui
        data-variant={variant}
        data-size={size}
        className={cn(buttonVariants({ variant, size }), className)}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
