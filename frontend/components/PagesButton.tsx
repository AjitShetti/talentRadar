import * as React from 'react'
import { Button } from '@/components/ui/button'

/**
 * The `Menu` button in the middle of the bar below 560px, which stands for every page. The bar draws it
 * as a plain button from the first paint; the Sheet (Radix) is loaded the first time it is wanted and
 * takes this same button as its trigger (`asChild`). `data-tour="menu"` is what the tour points at on a
 * phone, where Job hunt and Prep are not in the bar (lib/tour.ts).
 */
const PagesButton = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof Button>>(
  (props, ref) => (
    <Button ref={ref} variant="secondary" size="sm" className="justify-self-center min-[560px]:hidden" data-tour="menu" {...props}>Menu</Button>
  )
)
PagesButton.displayName = 'PagesButton'

export default PagesButton
