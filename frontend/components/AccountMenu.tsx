'use client'

import Link from 'next/link'
import { useEffect, useRef } from 'react'
import AccountTrigger from '@/components/AccountTrigger'
import Avatar from '@/components/Avatar'
import ThemeSwitch from '@/components/ThemeSwitch'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { TOUR_EVENT } from '@/lib/tour'

/** How the menu was asked for, when it is mounted open because of that ask (see AppShell's UserMenu). */
export type OpenedBy = 'pointer' | 'keyboard'

type Props = {
  display: string
  email: string
  initials: string
  onLeave: () => void
  /** Open on mount: the menu is loaded when someone first asks for it, and that ask is what opens it. */
  openedBy?: OpenedBy
}

/**
 * Up from the first row lands on the Appearance switch, and Down from the switch lands on the first row.
 * The switch is a radio group inside the menu, which Radix's roving focus does not see.
 */
const bridge = (e: React.KeyboardEvent<HTMLDivElement>) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const menu = e.currentTarget
  const radios = Array.from(menu.querySelectorAll<HTMLElement>('[role="radiogroup"] [role="radio"]'))
  const stop = radios.find(radio => radio.getAttribute('aria-checked') === 'true') ?? radios[0]
  const first = menu.querySelector<HTMLElement>('[role="menuitem"]')
  if (!stop || !first) return
  const target = e.target as HTMLElement
  if (e.key === 'ArrowDown' && radios.includes(target)) { e.preventDefault(); first.focus() }
  else if (e.key === 'ArrowUp' && target === first) { e.preventDefault(); stop.focus() }
}

/**
 * The account menu: who is signed in, the theme, settings and the resume studio, the tour and sign out.
 * A DropdownMenu, so Radix owns Escape (focus returns to the trigger), the arrow keys and the outside
 * click. AppShell loads this file when the menu is first wanted (hover, focus or an ask), so a page
 * that never opens it does not carry Radix's menu, the theme switch or the rows.
 */
export default function AccountMenu({ display, email, initials, onLeave, openedBy }: Props) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // What to do once the menu has closed and given focus back: the tour wants the page, not a vanishing menu item.
  const afterClose = useRef<'tour' | null>(null)

  // Radix puts focus on the first row only for a menu opened with the keyboard, and it learns that from
  // the key press it saw. This menu was mounted after that press, so the first row is focused here, a
  // frame after Radix has put focus on the panel. A later open is Radix's own and needs no help.
  useEffect(() => {
    if (openedBy !== 'keyboard') return
    let frame = 0
    let tries = 0
    const focusFirst = () => {
      const first = contentRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
      if (first) first.focus({ preventScroll: true })
      else if (++tries < 10) frame = requestAnimationFrame(focusFirst)
    }
    frame = requestAnimationFrame(focusFirst)
    return () => cancelAnimationFrame(frame)
  }, [openedBy])

  return <DropdownMenu defaultOpen={openedBy !== undefined}>
    <DropdownMenuTrigger asChild>
      <AccountTrigger ref={triggerRef} display={display} initials={initials} />
    </DropdownMenuTrigger>
    <DropdownMenuContent
      ref={contentRef}
      align="end"
      collisionPadding={12}
      className="w-[264px] max-w-[calc(100vw-24px)]"
      onKeyDown={bridge}
      onCloseAutoFocus={event => {
        if (afterClose.current !== 'tour') return
        afterClose.current = null
        event.preventDefault()
        triggerRef.current?.focus({ preventScroll: true })
        window.dispatchEvent(new Event(TOUR_EVENT))
      }}
    >
      <div className="flex items-center gap-3 px-2 pb-3 pt-2">
        <Avatar initials={initials} size="panel" />
        <div className="min-w-0">
          <strong className="block truncate text-sm font-semibold">{display}</strong>
          <small className="mt-0.5 block truncate text-xs text-faint">{email}</small>
        </div>
      </div>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Appearance</DropdownMenuLabel>
      <div className="px-2 pb-2"><ThemeSwitch /></div>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild><Link href="/settings">Settings</Link></DropdownMenuItem>
      <DropdownMenuItem asChild><Link href="/resume-studio">Resume studio</Link></DropdownMenuItem>
      <DropdownMenuItem onSelect={() => { afterClose.current = 'tour' }}>Take the tour</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={onLeave}>Sign out</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}
