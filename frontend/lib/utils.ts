import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge only knows Tailwind's own scale. `rounded-pill` and `ease-spring` come from
// tailwind.config.ts, so without these two lines `cn('rounded-md', 'rounded-pill')` keeps both
// and the stylesheet's order decides which wins.
const twMerge = extendTailwindMerge({
  extend: {
    theme: { borderRadius: ['pill'] },
    classGroups: { ease: [{ ease: ['spring'] }] },
  },
})

/** Joins class names and lets a later Tailwind utility replace an earlier one that sets the same thing. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
