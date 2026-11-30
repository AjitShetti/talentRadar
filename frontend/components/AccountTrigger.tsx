import * as React from 'react'
import Avatar from '@/components/Avatar'
import { Button } from '@/components/ui/button'

/**
 * The avatar button of the account menu. The bar draws it from the first paint, as a plain button;
 * the menu itself (Radix) is loaded the first time it is wanted and takes this same button as its
 * trigger (`asChild`), so the two look and read alike.
 */
const AccountTrigger = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof Button> & { display: string; initials: string }>(
  ({ display, initials, ...props }, ref) => (
    // `user-trigger` carries no style: it is the name the e2e specs find the avatar button by.
    <Button ref={ref} variant="secondary" className="user-trigger gap-2 pl-1 pr-3" aria-label={`Account menu for ${display}`} {...props}>
      <Avatar initials={initials} size="trigger" />
      <span className="max-w-[120px] truncate font-medium max-[900px]:hidden">{display.split(' ')[0]}</span>
      <i className="caret text-faint" aria-hidden="true" />
    </Button>
  )
)
AccountTrigger.displayName = 'AccountTrigger'

export default AccountTrigger
