import { ReactNode } from 'react'
import { Separator } from '@/components/ui/separator'

/**
 * A section of a long page, as Settings is built: a hairline, then the heading (20px, w600:
 * DESIGN.md rule 5) and what the section holds. The hairline is the section's own first row, and
 * sections sit 24px apart in a `grid gap-6`, so from one section's last row to the next heading is
 * 24 + 1 + 20 = 45px (rule 9 says 40 to 48). The first section follows the page title and has no
 * hairline: pass `first`.
 */
export default function PageSection({ id, title, first = false, children }: { id: string; title: string; first?: boolean; children: ReactNode }) {
  return <section aria-labelledby={id} className="grid gap-5">
    {!first && <Separator className="bg-line-soft" />}
    <h2 id={id} className="m-0 font-display text-xl font-semibold leading-6">{title}</h2>
    {children}
  </section>
}
