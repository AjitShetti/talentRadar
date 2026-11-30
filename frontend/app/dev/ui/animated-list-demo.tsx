'use client'

import { useState } from 'react'
import { AnimatedList } from '@/components/magicui/animated-list'
import { Button } from '@/components/ui/button'

const FIRST = [
  { id: 3, role: 'Platform engineer', company: 'Initech' },
  { id: 2, role: 'Data engineer', company: 'Globex' },
  { id: 1, role: 'Backend engineer', company: 'Acme' },
]

/** AnimatedList needs something to add to, and the gallery page is a server component. */
export default function AnimatedListDemo() {
  const [roles, setRoles] = useState(FIRST)
  const add = () => setRoles(all => [{ id: all[0].id + 1, role: 'Staff engineer', company: `Hooli ${all[0].id + 1}` }, ...all])
  return (
    <div id="gallery-list" className="grid max-w-[560px] gap-4">
      <div>
        <Button size="sm" variant="secondary" onClick={add}>Add a role</Button>
      </div>
      <AnimatedList>
        {roles.map(role => (
          <div key={role.id} data-ui className="rounded-md border border-border px-4 py-3 text-sm">
            {role.role} <span className="text-muted-foreground">{role.company}</span>
          </div>
        ))}
      </AnimatedList>
    </div>
  )
}
