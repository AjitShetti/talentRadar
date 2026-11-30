'use client'

import { useCallback, useRef, useState, type ComponentType } from 'react'

/**
 * A component that lives in a chunk of its own. `preload` starts fetching it (on hover or focus, so
 * it is there by the time it is wanted), and `mount` fetches it if need be and then makes it
 * `Component` for good. A fetch that fails is forgotten, so the next try starts again (and a failed
 * `mount` while online reloads the page, see below). The loader
 * must be one function for the life of the page (`() => import('...')` at module level).
 */
export function useLazyComponent<P>(load: () => Promise<{ default: ComponentType<P> }>) {
  const [Component, setComponent] = useState<ComponentType<P> | null>(null)
  const request = useRef<Promise<ComponentType<P>> | null>(null)

  const fetchIt = useCallback(() => {
    if (!request.current) {
      request.current = load().then(module => module.default)
      request.current.catch(() => { request.current = null })
    }
    return request.current
  }, [load])

  const preload = useCallback(() => { fetchIt().catch(() => {}) }, [fetchIt])
  // A press whose chunk will not load is almost always a tab opened before a deploy (its chunks are gone):
  // reload, as Next does for a route chunk. Offline, reloading would only show the browser's error page,
  // so the press does nothing and the next one tries again.
  const mount = useCallback(() => fetchIt().then(
    found => setComponent(() => found),
    () => { if (navigator.onLine) window.location.reload() },
  ), [fetchIt])

  return { Component, preload, mount }
}
