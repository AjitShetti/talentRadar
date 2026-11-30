import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import AppShell from '@/components/AppShell'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'

export const metadata: Metadata = { title: 'Ground bench', robots: { index: false, follow: false } }

/**
 * The dot ground at a fixed load, behind a mock Overview: `?load=0`…`6` (6 when absent),
 * or `?load=none` for today's load from the store, which is nothing without a briefing.
 * e2e/dot-ground.spec.ts checks it in pixels. A 404 in a production build.
 */

const ROWS = [
  ['Interview, Northwind', 'Today 16:00 · bring the system design notes', 'Prepare'],
  ['Take-home due', 'Payments ledger · 18:00 tonight', 'Open'],
  ['Three follow-ups', 'Asha, Ravi and Meera wrote back a week ago', 'Write'],
  ['Today\'s problem', 'Design a rate limiter · system design', 'Start'],
  ['Meetup tonight', 'Bengaluru Rust · Koramangala · 19:00', 'Details'],
  ['Outreach pack', 'Five companies, ten messages ready', 'Review'],
] as const

export default function GroundBench({ searchParams }: { searchParams: { load?: string } }) {
  if (process.env.NODE_ENV === 'production') notFound()
  const raw = searchParams.load ?? '6'
  const parsed = Number.parseInt(raw, 10)
  const load = raw === 'none' || Number.isNaN(parsed) ? undefined : Math.max(0, Math.min(6, parsed))

  return <AppShell groundLoad={load}>
    <header className="day-title">
      <div className="day-head">
        <h1 className="day-h1">Six things need you today.</h1>
        <span className="ov2-date">Load {load ?? 'from the briefing'}</span>
      </div>
      <p className="ov2-lead">The ground thickens and warms with the day. Nothing here should ever sit on a dot.</p>
    </header>

    <ul className="m-0 grid list-none gap-2 p-0">
      {ROWS.map(([title, detail, action]) =>
        <li key={title} className="flex items-center justify-between gap-4 rounded-xl px-4 py-3 shadow-hairline">
          <div><strong className="block">{title}</strong><span className="text-sm text-muted-foreground">{detail}</span></div>
          <Button size="sm">{action}</Button>
        </li>)}
    </ul>

    <section className="mt-10 grid gap-3">
      <h2 className="m-0 text-lg font-semibold">A scroller inside the page</h2>
      <div data-bench="scroller">
        <ScrollArea className="h-48 w-full max-w-md rounded-xl shadow-hairline">
          <div className="p-4">
            {Array.from({ length: 20 }, (_, n) => <p key={n} className="my-2 text-sm">Line {n + 1} of a list that scrolls on its own.</p>)}
          </div>
        </ScrollArea>
      </div>
    </section>

    <section className="mt-10">
      <Dialog>
        <DialogTrigger asChild><Button variant="secondary">Open a dialog</Button></DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>A dialog over the ground</DialogTitle>
            <DialogDescription>Its words are cleared like any other, because the dialog box itself is kept clear.</DialogDescription>
          </DialogHeader>
          <p className="text-sm">A paragraph inside the dialog, long enough to wrap onto a second line at a phone&apos;s width.</p>
          <DialogFooter><DialogClose asChild><Button>Done</Button></DialogClose></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>

    <section className="mt-10 grid gap-4">
      {Array.from({ length: 24 }, (_, n) =>
        <p key={n} className="m-0 max-w-2xl">Paragraph {n + 1}. A longer page, so the window scrolls and the field stays put while the clear zones follow the words.</p>)}
    </section>
  </AppShell>
}
