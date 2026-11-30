import type { TourTarget } from '@/lib/tour'

/** Where the shell's pages are, and which one the path belongs to. Pure data and rules, so the bar and the Menu sheet read one list. */

export type NavLink = { label: string; href: string }
export type NavEntry = { label: string; href: string; items?: undefined } | { label: string; href?: undefined; items: NavLink[]; tour?: TourTarget }

/**
 * The bar holds four things. Everything that gets someone hired sits under
 * "Job hunt"; everything that gets them ready sits under "Prep". Profile and
 * Resume Studio are about the user, not the search, so they live in the
 * account menu.
 */
export const NAV: NavEntry[] = [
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
export function activeHref(path: string): string | null {
  const alias = ALIASES.find(([prefix]) => under(path, prefix))
  if (alias) return alias[1]
  const hrefs = NAV.flatMap(entry => entry.items ? entry.items.map(item => item.href) : [entry.href])
  return hrefs.filter(href => under(path, href)).sort((a, b) => b.length - a.length)[0] ?? null
}

export const entryHas = (entry: NavEntry, href: string | null) => href !== null && (entry.items ? entry.items.some(item => item.href === href) : entry.href === href)
