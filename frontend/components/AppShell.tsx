'use client'

import Link from 'next/link'
import BrandLockup from '@/components/BrandLockup'
import DayLine from '@/components/DayLine'
import ThemeSwitch from '@/components/ThemeSwitch'
import Tour from '@/components/Tour'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { NavigationMenu, NavigationMenuContent, NavigationMenuItem, NavigationMenuLink, NavigationMenuList, NavigationMenuTrigger, navigationMenuTriggerStyle } from '@/components/ui/navigation-menu'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { api, currentEmail, PROFILE_NAME_EVENT, signOut } from '@/lib/api'
import { TOUR_EVENT, type TourTarget } from '@/lib/tour'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'

type NavLink = { label: string; href: string }
type NavEntry = { label: string; href: string; items?: undefined } | { label: string; href?: undefined; items: NavLink[]; tour?: TourTarget }

/**
 * The bar holds four things. Everything that gets someone hired sits under
 * "Job hunt"; everything that gets them ready sits under "Prep". Profile and
 * Resume Studio are about the user, not the search, so they live in the
 * account menu.
 */
const NAV: NavEntry[] = [
  { label: 'Overview', href: '/dashboard' },
  {
    label: 'Job hunt', tour: 'jobs', items: [
      { label: 'Find roles', href: '/search' },
      { label: 'Applications', href: '/applications' },
      { label: 'Outreach', href: '/outreach' },
      { label: 'Companies', href: '/company-intel' },
    ],
  },
  {
    label: 'Prep', tour: 'prep', items: [
      { label: 'Practice', href: '/practice' },
      { label: 'Mock interviews', href: '/interview' },
    ],
  },
  { label: 'Events', href: '/events' },
]

/** Routes that belong to a group without being one of its menu items. */
const ALIASES: [string, string][] = [['/roles', '/search']]

const under = (path: string, href: string) => path === href || path.startsWith(href + '/')

/** The menu link the path belongs to: the longest matching href wins. */
function activeHref(path: string): string | null {
  const alias = ALIASES.find(([prefix]) => under(path, prefix))
  if (alias) return alias[1]
  const hrefs = NAV.flatMap(entry => entry.items ? entry.items.map(item => item.href) : [entry.href])
  return hrefs.filter(href => under(path, href)).sort((a, b) => b.length - a.length)[0] ?? null
}

const entryHas = (entry: NavEntry, href: string | null) => href !== null && (entry.items ? entry.items.some(item => item.href === href) : entry.href === href)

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
export default function AppShell({ children, narrow = false, bleed = false }: { children: React.ReactNode; narrow?: boolean; bleed?: boolean }) {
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
    <header className={`topnav ${navHidden ? 'topnav-hidden' : ''}`}>
      <Link className="brand" href="/dashboard"><BrandLockup /></Link>
      <NavBar current={current} group={group} setGroup={setGroup} />
      <PagesSheet current={current} open={pagesOpen} setOpen={setPagesOpen} />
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

/** Below this width the pages are one Menu button. The tour points at it instead of at the groups it hides. */
const PHONE = '(max-width: 559px)'

/** The page the user is on, lit in the track. The pill and its shadow are the theme's glider (--glider). */
const lit = 'data-[active]:bg-glider data-[active]:shadow-glider'

/** A row of a group's panel: the page's name, at least 36px tall (44px below 700px, as the kit's controls are). */
const panelLink = 'flex min-h-9 items-center rounded-md px-3 text-[13.5px] font-medium tracking-[-.01em] text-foreground transition-colors hover:bg-accent focus-visible:rounded-md focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-azure data-[active]:text-azure-dark max-[699px]:min-h-11'

/**
 * The pages, from 560px up: a pill track holding Overview and Events as links and Job hunt and Prep as
 * groups. A group opens on hover (a fine pointer only, which Radix decides) and on click, and its panel
 * lists the pages, a name each. Radix keeps the arrow keys, Escape and the focus. The panel's
 * holder is as wide as the track (`[&>div:last-child]:w-full`) so that the panel centres under it.
 */
function NavBar({ current, group, setGroup }: { current: string | null; group: string; setGroup: (value: string) => void }) {
  const phone = useMediaQuery(PHONE)
  return <NavigationMenu value={group} onValueChange={setGroup} delayDuration={90} skipDelayDuration={250} className="justify-self-center max-[559px]:hidden [&>div:last-child]:w-full">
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
          <NavigationMenuTrigger className={lit} data-active={active ? '' : undefined} data-tour={phone ? undefined : entry.tour}>{entry.label}</NavigationMenuTrigger>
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

/** A row of the Menu sheet: one word, 44px tall. */
const sheetLink = 'flex min-h-11 items-center rounded-md px-3 text-[15px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:rounded-md focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-azure aria-[current=page]:text-azure-dark'

/**
 * The pages, below 560px: one secondary `Menu` button in the middle of the bar, and a Sheet (from the
 * bottom on a phone) that lists every page, grouped as the desktop bar groups them. A page followed
 * from it closes it.
 */
function PagesSheet({ current, open, setOpen }: { current: string | null; open: boolean; setOpen: (open: boolean) => void }) {
  const phone = useMediaQuery(PHONE)
  const row = (href: string, label: string) => <li key={href}>
    <SheetClose asChild>
      <Link href={href} className={sheetLink} aria-current={href === current ? 'page' : undefined}>{label}</Link>
    </SheetClose>
  </li>
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger asChild>
      <Button variant="secondary" size="sm" className="justify-self-center min-[560px]:hidden" data-tour={phone ? 'jobs' : undefined}>Menu</Button>
    </SheetTrigger>
    <SheetContent aria-describedby={undefined}>
      <SheetHeader><SheetTitle>Menu</SheetTitle></SheetHeader>
      <nav aria-label="Pages" className="-mx-3 flex flex-col gap-3">
        {NAV.map(entry => entry.items
          ? <section key={entry.label} aria-labelledby={`pages-${entry.label}`}>
              <h3 id={`pages-${entry.label}`} className="m-0 px-3 pb-1 text-xs font-semibold text-faint">{entry.label}</h3>
              <ul className="m-0 grid list-none gap-0.5 p-0">{entry.items.map(item => row(item.href, item.label))}</ul>
            </section>
          : <ul key={entry.label} className="m-0 grid list-none gap-0.5 p-0">{row(entry.href, entry.label)}</ul>)}
      </nav>
    </SheetContent>
  </Sheet>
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
 * The account menu: who is signed in, the theme, settings and the resume studio, the tour and sign out. A
 * DropdownMenu, so Radix owns Escape (focus returns to the trigger), the arrow keys and the outside click.
 * The Appearance switch is a radio group inside it, which Radix's roving focus does not see, so Up and Down
 * hand over to it and back (`bridge`).
 */
function UserMenu({ email }: { email: string }) {
  const router = useRouter()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // What to do once the menu has closed and given focus back: the tour wants the page, not a vanishing menu item.
  const afterClose = useRef<'tour' | null>(null)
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

  /** Up from the first row lands on the Appearance switch, and Down from the switch lands on the first row. */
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

  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      {/* `user-trigger` carries no style: it is the name the e2e specs find the avatar button by. */}
      <Button ref={triggerRef} variant="secondary" className="user-trigger gap-2 pl-1 pr-3" aria-label={`Account menu for ${display}`}>
        <Avatar initials={initials} size="trigger" />
        <span className="max-w-[120px] truncate font-medium max-[900px]:hidden">{display.split(' ')[0]}</span>
        <i className="caret text-faint" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      collisionPadding={12}
      className="w-[264px] max-w-[calc(100vw-24px)]"
      onKeyDown={bridge}
      onCloseAutoFocus={e => {
        if (afterClose.current !== 'tour') return
        afterClose.current = null
        e.preventDefault()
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
      <DropdownMenuItem onSelect={leave}>Sign out</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}
