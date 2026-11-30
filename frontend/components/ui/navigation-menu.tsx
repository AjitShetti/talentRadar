"use client"

import * as React from "react"
import * as NavigationMenuPrimitive from "@radix-ui/react-navigation-menu"
import { cva } from "class-variance-authority"

import { cn } from "@/lib/utils"

const NavigationMenu = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Root> & {
    /** The holder that places the open panel under the list: `w-full` makes it as wide as the list, so the panel centres under it. */
    viewportClassName?: string
  }
>(({ className, viewportClassName, children, ...props }, ref) => (
  <NavigationMenuPrimitive.Root
    ref={ref}
    data-ui
    className={cn(
      "relative z-10 flex max-w-max flex-1 items-center justify-center",
      className
    )}
    {...props}
  >
    {children}
    <NavigationMenuViewport holderClassName={viewportClassName} />
  </NavigationMenuPrimitive.Root>
))
NavigationMenu.displayName = NavigationMenuPrimitive.Root.displayName

const NavigationMenuList = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.List>
>(({ className, ...props }, ref) => (
  <NavigationMenuPrimitive.List
    ref={ref}
    data-ui
    className={cn(
      "group m-0 flex flex-1 list-none items-center justify-center gap-1 p-0",
      className
    )}
    {...props}
  />
))
NavigationMenuList.displayName = NavigationMenuPrimitive.List.displayName

const NavigationMenuItem = NavigationMenuPrimitive.Item

/** A pill in the nav's own idiom: quiet until hovered, `bg-accent` while its panel is open. Also what a plain link in the list wears. */
const navigationMenuTriggerStyle = cva(
  // :focus-visible in globals.css squares every focused element to --r-sm, so the pill says so again.
  "group inline-flex h-9 w-max items-center justify-center gap-1.5 rounded-pill px-4 text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:rounded-pill focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-azure disabled:pointer-events-none disabled:opacity-45 data-[active]:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground max-[699px]:h-11"
)

const NavigationMenuTrigger = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Trigger>
>(({ className, children, ...props }, ref) => (
  <NavigationMenuPrimitive.Trigger
    ref={ref}
    data-ui
    className={cn(navigationMenuTriggerStyle(), "group", className)}
    {...props}
  >
    {children}
    <i
      className="caret transition-transform duration-300 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
      aria-hidden="true"
    />
  </NavigationMenuPrimitive.Trigger>
))
NavigationMenuTrigger.displayName = NavigationMenuPrimitive.Trigger.displayName

const NavigationMenuContent = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Content>
>(({ className, ...props }, ref) => (
  <NavigationMenuPrimitive.Content
    ref={ref}
    data-ui
    className={cn(
      "left-0 top-0 w-full p-1.5 data-[motion=from-end]:slide-in-from-right-52 data-[motion=from-start]:slide-in-from-left-52 data-[motion=to-end]:slide-out-to-right-52 data-[motion=to-start]:slide-out-to-left-52 data-[motion^=from-]:fade-in data-[motion^=to-]:fade-out motion-safe:data-[motion^=from-]:animate-in motion-safe:data-[motion^=to-]:animate-out min-[700px]:absolute min-[700px]:w-auto",
      className
    )}
    {...props}
  />
))
NavigationMenuContent.displayName = NavigationMenuPrimitive.Content.displayName

const NavigationMenuLink = NavigationMenuPrimitive.Link

const NavigationMenuViewport = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.Viewport>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Viewport> & {
    /** The div around the viewport, which sits under the list and centres the panel. */
    holderClassName?: string
  }
>(({ className, holderClassName, ...props }, ref) => (
  <div className={cn("absolute left-0 top-full z-[70] flex justify-center", holderClassName)}>
    <NavigationMenuPrimitive.Viewport
      data-ui
      className={cn(
        "origin-top relative mt-2 h-[var(--radix-navigation-menu-viewport-height)] w-full overflow-hidden rounded-lg border border-line-strong bg-popover text-popover-foreground shadow-pop backdrop-blur-xl data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=open]:animate-in min-[700px]:w-[var(--radix-navigation-menu-viewport-width)]",
        className
      )}
      ref={ref}
      {...props}
    />
  </div>
))
NavigationMenuViewport.displayName =
  NavigationMenuPrimitive.Viewport.displayName

const NavigationMenuIndicator = React.forwardRef<
  React.ElementRef<typeof NavigationMenuPrimitive.Indicator>,
  React.ComponentPropsWithoutRef<typeof NavigationMenuPrimitive.Indicator>
>(({ className, ...props }, ref) => (
  <NavigationMenuPrimitive.Indicator
    ref={ref}
    data-ui
    className={cn(
      "top-full z-[1] flex h-1.5 items-end justify-center overflow-hidden data-[state=hidden]:fade-out data-[state=visible]:fade-in motion-safe:data-[state=hidden]:animate-out motion-safe:data-[state=visible]:animate-in",
      className
    )}
    {...props}
  >
    <div className="relative top-[60%] h-2 w-2 rotate-45 rounded-tl-sm bg-line-strong shadow-pop" />
  </NavigationMenuPrimitive.Indicator>
))
NavigationMenuIndicator.displayName =
  NavigationMenuPrimitive.Indicator.displayName

export {
  navigationMenuTriggerStyle,
  NavigationMenu,
  NavigationMenuList,
  NavigationMenuItem,
  NavigationMenuContent,
  NavigationMenuTrigger,
  NavigationMenuLink,
  NavigationMenuIndicator,
  NavigationMenuViewport,
}
