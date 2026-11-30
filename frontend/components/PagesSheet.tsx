'use client'

import Link from 'next/link'
import PagesButton from '@/components/PagesButton'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { NAV } from '@/lib/nav'

/** A row of the Menu sheet: one word, 44px tall. */
const sheetLink = 'flex min-h-11 items-center rounded-md px-3 text-[15px] font-medium text-foreground transition-colors hover:bg-accent focus-visible:rounded-md focus-visible:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-azure aria-[current=page]:text-azure-dark'

/**
 * The pages, below 560px: a Sheet (from the bottom on a phone) that lists every page, grouped as the
 * desktop bar groups them, opened by the `Menu` button. A page followed from it closes it. AppShell
 * loads this file when the button is first wanted, so a desktop never carries Radix's dialog for it.
 */
export default function PagesSheet({ current, open, setOpen }: { current: string | null; open: boolean; setOpen: (open: boolean) => void }) {
  const row = (href: string, label: string) => <li key={href}>
    <SheetClose asChild>
      <Link href={href} className={sheetLink} aria-current={href === current ? 'page' : undefined}>{label}</Link>
    </SheetClose>
  </li>
  return <Sheet open={open} onOpenChange={setOpen}>
    <SheetTrigger asChild>
      <PagesButton />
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
