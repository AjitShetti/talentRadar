'use client'

import { useState } from 'react'
import Segmented from '@/components/Segmented'

const STAGES = [
  { value: 'student', label: 'Student' },
  { value: 'working', label: 'Working' },
  { value: 'switching', label: 'Switching' },
]

/** Segmented needs state, and the gallery page is a server component, so its two modes live here. */
export default function SegmentedDemo() {
  const [stage, setStage] = useState('student')
  return (
    <div className="flex flex-col items-start gap-4">
      <Segmented label="Gallery stage" options={STAGES} value={stage} onChange={setStage} />
      <p className="text-sm text-muted-foreground" aria-live="polite">Chosen: {stage}</p>
      <Segmented
        label="Gallery pages"
        links={[{ href: '/dev/ui', label: 'Kit' }, { href: '/login', label: 'Login' }]}
        value="/dev/ui"
      />
    </div>
  )
}
