"use client"

import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import { cn } from "@/lib/utils"

const Tabs = TabsPrimitive.Root

/** The recessed track of a segmented control (.seg in globals.css): `--seg-track` with an inset shadow. */
const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    data-ui
    className={cn(
      "inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md bg-seg-track p-[3px] shadow-seg-track [scrollbar-width:none]",
      className
    )}
    {...props}
  />
))
TabsList.displayName = TabsPrimitive.List.displayName

/** The raised pill is the active tab itself (`--seg-pill`), as the sliding pill is in Segmented. */
const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    data-ui
    className={cn(
      // :focus-visible in globals.css squares every focused element to --r-sm, so the radius is repeated.
      "inline-flex h-8 items-center justify-center whitespace-nowrap rounded-[9px] px-4 text-[13px] font-medium tracking-[-.01em] text-ink-2 transition-[color,background-color,box-shadow] duration-300 ease-out hover:text-foreground focus-visible:rounded-[9px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure disabled:pointer-events-none disabled:opacity-45 data-[state=active]:bg-seg-pill data-[state=active]:font-semibold data-[state=active]:text-seg-on data-[state=active]:shadow-seg-pill motion-reduce:transition-none max-[699px]:h-11",
      className
    )}
    {...props}
  />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    data-ui
    className={cn(
      "mt-4 focus-visible:rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure",
      className
    )}
    {...props}
  />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, TabsTrigger, TabsContent }
