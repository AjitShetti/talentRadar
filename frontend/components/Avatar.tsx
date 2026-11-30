import { cn } from '@/lib/utils'

/** How big the disc is: 28px in the bar (36px below 700px, as a control is), 40px in the account panel. */
const AVATAR_SIZE = {
  trigger: 'h-7 w-7 max-[699px]:h-9 max-[699px]:w-9',
  panel: 'h-10 w-10',
} as const

/** The disc with someone's initials, 12px in either size. */
export default function Avatar({ initials, size }: { initials: string; size: keyof typeof AVATAR_SIZE }) {
  return <span
    className={cn('grid shrink-0 place-items-center rounded-full bg-[image:var(--avatar-bg)] font-sans text-xs font-semibold leading-none tracking-normal text-foreground shadow-[inset_0_0_0_1.5px_rgb(var(--hi)/.14)]', AVATAR_SIZE[size])}
    aria-hidden="true"
  >{initials}</span>
}
