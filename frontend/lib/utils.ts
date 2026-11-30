import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// tailwind-merge only knows Tailwind's own scale. `rounded-pill`, `ease-spring` and the shadows named
// in tailwind.config.ts come from that file, so without these lines `cn('rounded-md', 'rounded-pill')`
// keeps both and the stylesheet's order decides which wins. An unknown `shadow-<name>` is worse: it is
// read as a shadow colour, so `shadow-pop` sat beside `shadow-md` and `shadow-azure/20` replaced
// `shadow-hairline`. ui-kit.rules.spec.ts checks every shadow the config names against this list.
const twMerge = extendTailwindMerge({
  extend: {
    theme: { borderRadius: ['pill'] },
    classGroups: {
      ease: [{ ease: ['spring'] }],
      shadow: [{ shadow: ['hairline', 'hairline-strong', 'glider', 'shine', 'shine-hover', 'pop', 'card', 'seg-track', 'seg-pill'] }],
    },
  },
})

/** Joins class names and lets a later Tailwind utility replace an earlier one that sets the same thing. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
