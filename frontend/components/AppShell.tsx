'use client'

import Link from 'next/link'
import AccountTrigger from '@/components/AccountTrigger'
import BrandLockup from '@/components/BrandLockup'
import DayLine from '@/components/DayLine'
import DotGround from '@/components/DotGround'
import PagesButton from '@/components/PagesButton'
import Tour from '@/components/Tour'
import { NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuLink, NavigationMenuList, NavigationMenuTrigger, navigationMenuTriggerStyle } from '@/components/ui/navigation-menu'
import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { api, currentEmail, PROFILE_NAME_EVENT, signOut } from '@/lib/api'
import { activeHref, entryHas, NAV } from '@/lib/nav'
import type { OpenedBy } from '@/components/AccountMenu'
import { useLazyComponent } from '@/lib/use-lazy-component'
import { cn } from '@/lib/utils'

const loadPagesSheet = () => import('@/components/PagesSheet')
const loadAccountMenu = () => import('@/components/AccountMenu')

/**
 * `narrow` puts the page on a single measured column instead of the full
 * 1260px board width. Form-shaped routes (profile, interview setup) have
 * content that tops out around 700px, so on the wide wrap their heading rule
 * ran the full width while the fields hugged the left edge — all the leftover
 * space piled up on one side. Narrowing the wrap itself keeps the heading and
 * the content on the same left and right edges, and centres the pair.
 *
 * The bar is the mark, the pages and the account. From 560px up the pages are a
 * NavigationMenu (the groups open on hover and on click); below it they are one
 * `Menu` button that opens a Sheet listing every page, grouped the same way.
 */
export default function AppShell({ children, narrow = false, bleed = false, groundLoad }: {
  children: React.ReactNode
  narrow?: boolean
  bleed?: boolean
  /** Draws the ground at this load instead of today's: the /dev/ground bench only. */
  groundLoad?: number
}) {
  const path = usePathname()
  const current = activeHref(path)

  // currentEmail() reads localStorage, which is absent during server render.
  // Reading it inline made the server emit "Guest user" while the client's
  // first render emitted the real address, desyncing hydration. Resolve it
  // after mount so both passes start from the same markup.
  const [email, setEmail] = useState<string | null>(null)
  useEffect(() => { setEmail(currentEmail()) }, [])

  // The label of the open group ('' when none), and whether the Menu sheet is open.
  const [group, setGroup] = useState('')
  const [pagesOpen, setPagesOpen] = useState(false)

  // Hide the top nav on scroll-down, bring it back on scroll-up (a few
  // pixels of slack so it doesn't flicker on tiny/trackpad jitter), and
  // always keep it visible near the top of the page.
  const [navHidden, setNavHidden] = useState(false)
  useEffect(() => {
    let lastY = window.scrollY
    let ticking = false
    const onScroll = () => {
      if (ticking) return
      ticking = true
      requestAnimationFrame(() => {
        const y = window.scrollY
        const delta = y - lastY
        if (y < 80) setNavHidden(false)
        else if (delta > 4) { setNavHidden(true); setGroup('') }
        else if (delta < -4) setNavHidden(false)
        lastY = y
        ticking = false
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // A route change closes whatever menu took the user there.
  useEffect(() => { setGroup(''); setPagesOpen(false) }, [path])

  return <div className="app-shell">
    {/* Today's load as a dot matrix behind the page; a bleed page (the map) fills the viewport itself. */}
    {!bleed && <DotGround load={groundLoad} />}
    <header className={`topnav ${navHidden ? 'topnav-hidden' : ''}`}>
      <Link className="brand" href="/dashboard"><BrandLockup /></Link>
      <NavBar current={current} group={group} setGroup={setGroup} />
      <PagesMenu current={current} open={pagesOpen} setOpen={setPagesOpen} />
      <div className="top-actions">
        {email
          ? <UserMenu email={email} />
          : <Link className="small-link" href="/login">Sign in</Link>}
      </div>
    </header>
    {/* The map fills the viewport under the nav, so the line stays off a bleed page. */}
    {!bleed && <DayLine />}
    <main className="main-content"><div className={`page-wrap ${narrow ? 'page-wrap-narrow' : ''} ${bleed ? 'page-wrap-bleed' : ''}`}>{children}</div></main>
    {email && <Tour />}
  </div>
}

/** The page the user is on, lit in the track. The pill and its shadow are the theme's glider (--glider). */
const lit = 'data-[active]:bg-glider data-[active]:shadow-glider'

/** A row of a group's panel: the page's name, at least 36px tall (44px below 700px, as the kit's controls are). */
const panelLink = 'flex min-h-9 items-center rounded-md px-3 text-[13.5px] font-medium tracking-[-.01em] text-foreground transition-colors hover:bg-accent focus-visible:rounded-md focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-azure data-[active]:text-azure-dark max-[699px]:min-h-11'

/**
 * The pages, from 560px up: a pill track holding Overview and Events as links and Job hunt and Prep as
 * groups. A group opens on hover (a fine pointer only, which Radix decides) and on click, and its panel
 * lists the pages, a name each. Radix keeps the arrow keys, Escape and the focus. The panel's
 * holder is as wide as the track (`viewportClassName`) so that the panel centres under it.
 */
function NavBar({ current, group, setGroup }: { current: string | null; group: string; setGroup: (value: string) => void }) {
  return <NavigationMenu value={group} onValueChange={setGroup} delayDuration={90} skipDelayDuration={250} className="justify-self-center max-[559px]:hidden" viewportClassName="w-full">
    <NavigationMenuList className="gap-0.5 rounded-pill bg-hi/[.06] p-1 shadow-hairline">
      {NAV.map(entry => {
        const active = entryHas(entry, current)
        if (!entry.items) {
          return <NavigationMenuItem key={entry.label}>
            <NavigationMenuLink asChild active={active}>
              <Link href={entry.href} className={cn(navigationMenuTriggerStyle(), lit)}>{entry.label}</Link>
            </NavigationMenuLink>
          </NavigationMenuItem>
        }
        return <NavigationMenuItem key={entry.label} value={entry.label}>
          <NavigationMenuTrigger className={lit} data-active={active ? '' : undefined} data-tour={entry.tour}>{entry.label}</NavigationMenuTrigger>
          <NavigationMenuContent>
            <ul className="m-0 grid w-[208px] list-none gap-0.5 p-0">
              {entry.items.map(item => <li key={item.href}>
                <NavigationMenuLink asChild active={item.href === current}>
                  <Link href={item.href} className={panelLink}>{item.label}</Link>
                </NavigationMenuLink>
              </li>)}
            </ul>
          </NavigationMenuContent>
        </NavigationMenuItem>
      })}
    </NavigationMenuList>
  </NavigationMenu>
}

/**
 * The pages, below 560px: one secondary `Menu` button in the middle of the bar. It is drawn plain; the
 * Sheet behind it (a dialog from the bottom on a phone, listing every page grouped as the desktop bar
 * groups them, components/PagesSheet.tsx) is fetched when the button is first pointed at or focused, and
 * mounted, open, when it is pressed. A desktop never fetches it.
 */
function PagesMenu({ current, open, setOpen }: { current: string | null; open: boolean; setOpen: (open: boolean) => void }) {
  const { Component: PagesSheet, preload, mount } = useLazyComponent(loadPagesSheet)
  if (PagesSheet) return <PagesSheet current={current} open={open} setOpen={setOpen} />
  return <PagesButton aria-haspopup="dialog" aria-expanded="false" onPointerEnter={preload} onFocus={preload} onClick={() => { setOpen(true); void mount() }} />
}

const nameKey = (email: string) => `tr.name:${email}`

/** How big the disc is: 28px in the bar (36px below 700px, as a control is), 40px in the account panel. */
const AVATAR_SIZE = {
  trigger: 'h-7 w-7 max-[699px]:h-9 max-[699px]:w-9',
  panel: 'h-10 w-10',
} as const

/** The disc with someone's initials, 12px in either size. */
function Avatar({ initials, size }: { initials: string; size: keyof typeof AVATAR_SIZE }) {
  return <span
    className={cn('grid shrink-0 place-items-center rounded-full bg-[image:var(--avatar-bg)] font-sans text-xs font-semibold leading-none tracking-normal text-foreground shadow-[inset_0_0_0_1.5px_rgb(var(--hi)/.14)]', AVATAR_SIZE[size])}
    aria-hidden="true"
  >{initials}</span>
}

/**
 * The account menu: the avatar button, drawn plain, and behind it a DropdownMenu (components/AccountMenu.tsx,
 * Radix) fetched when the avatar is first pointed at or focused, and mounted, open, when it is pressed.
 * Until then Escape, the arrows and the focus are not Radix's, because there is no menu to keep them for.
 */
function UserMenu({ email }: { email: string }) {
  const router = useRouter()
  const [name, setName] = useState<string | null>(null)

  // The name is one profile read, remembered per address so it is not refetched on every route.
  useEffect(() => {
    let cached: string | null = null
    try { cached = localStorage.getItem(nameKey(email)) } catch { /* storage blocked */ }
    if (cached) { setName(cached); return }
    api.profile.get().then(result => {
      const full = typeof result.profile?.full_name === 'string' ? result.profile.full_name.trim() : ''
      if (!full) return
      setName(full)
      try { localStorage.setItem(nameKey(email), full) } catch { /* storage blocked */ }
    }).catch(() => {})
  }, [email])

  // A name saved in Settings or onboarding replaces the cached one.
  useEffect(() => {
    const onName = (e: Event) => {
      const next = (e as CustomEvent<string>).detail || null
      setName(next)
      try { if (next) localStorage.setItem(nameKey(email), next); else localStorage.removeItem(nameKey(email)) } catch { /* storage blocked */ }
    }
    window.addEventListener(PROFILE_NAME_EVENT, onName)
    return () => window.removeEventListener(PROFILE_NAME_EVENT, onName)
  }, [email])

  const display = name || email.split('@')[0]
  const initials = (name ? name.split(/\s+/).map(part => part[0]).join('') : email.slice(0, 2)).slice(0, 2).toUpperCase()
  const leave = () => {
    try { localStorage.removeItem(nameKey(email)) } catch { /* storage blocked */ }
    signOut(); router.push('/login')
  }

  const { Component: AccountMenu, preload, mount } = useLazyComponent(loadAccountMenu)
  // How the first press was made: the menu opens on mount, and a keyboard press also takes focus to the first row.
  const [openedBy, setOpenedBy] = useState<OpenedBy | undefined>(undefined)
  const ask = (by: OpenedBy) => { setOpenedBy(by); void mount() }

  if (AccountMenu) return <AccountMenu display={display} email={email} initials={initials} onLeave={leave} openedBy={openedBy} />
  return <AccountTrigger
    display={display}
    initials={initials}
    aria-haspopup="menu"
    aria-expanded="false"
    onPointerEnter={preload}
    onFocus={preload}
    // Enter and Space arrive as a click with no pointer (detail 0), and ArrowDown opens the menu as Radix's does.
    onClick={e => ask(e.detail === 0 ? 'keyboard' : 'pointer')}
    onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); ask('keyboard') } }}
  />
}
