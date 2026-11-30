'use client'

import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
  navigationMenuTriggerStyle,
} from '@/components/ui/navigation-menu'

/** `navigationMenuTriggerStyle()` is called while rendering, so the gallery page (a server component) cannot call it and this is a client file. */
export default function NavigationDemo() {
  return (
    <NavigationMenu>
      <NavigationMenuList>
        <NavigationMenuItem>
          <NavigationMenuTrigger>Job hunt</NavigationMenuTrigger>
          <NavigationMenuContent>
            <ul className="m-0 grid w-[260px] list-none gap-1 p-0">
              <li>
                <NavigationMenuLink href="#search" className={navigationMenuTriggerStyle()}>Search</NavigationMenuLink>
              </li>
              <li>
                <NavigationMenuLink href="#applications" className={navigationMenuTriggerStyle()}>Applications</NavigationMenuLink>
              </li>
            </ul>
          </NavigationMenuContent>
        </NavigationMenuItem>
        <NavigationMenuItem>
          <NavigationMenuLink href="#practice" className={navigationMenuTriggerStyle()}>Practice</NavigationMenuLink>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  )
}
