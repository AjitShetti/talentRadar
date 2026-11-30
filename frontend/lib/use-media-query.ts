'use client'

import { useCallback, useSyncExternalStore } from 'react'

/**
 * Whether a media query matches right now, and again whenever it starts or stops matching.
 *
 * The server and the first client render answer `false`, so a component that changes its markup
 * with this (a Sheet that comes from the bottom on a phone) hydrates to the same HTML the server
 * sent and then settles on the real answer. Nothing here runs until the page is in a browser.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    },
    [query]
  )
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false
  )
}
