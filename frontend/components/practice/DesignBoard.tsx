'use client'

import { Component, ReactNode, useEffect, useRef, useState } from 'react'
import { CaptureUpdateAction, Excalidraw, MainMenu, newElementWith } from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import '@excalidraw/excalidraw/index.css'
import { isSceneElement } from '@/lib/live/board'

/**
 * What the Live day parts need of the board, and nothing more (spec 8): read the shapes, add some,
 * change what a part carries, select one, and say where the middle of the screen is. Every change
 * goes through `updateScene`, so a shape's version rises and the autosave of `onChange` sees it.
 * The shapes are Excalidraw's elements; they stay `unknown` here so the page's rules (`lib/live`)
 * need no import of the library.
 */
export type BoardHandle = {
  /** The shapes on the board now, deleted ones left out. */
  elements(): readonly unknown[]
  /** Adds shapes to the board. A shape that is not an element, or whose id is already on it, is left out. */
  insert(elements: unknown[]): void
  /** Sets the given keys of a shape's `customData`; the keys not given keep their value. */
  update(id: string, customData: Record<string, unknown>): void
  /** Selects one shape and nothing else. */
  select(id: string): void
  /** The point of the board under the middle of what is on screen, in the board's own coordinates. */
  centre(): { x: number; y: number }
  /** How wide what is on screen is, in the board's own units (`Infinity` when the board is gone). */
  width(): number
}

export type DesignBoardProps = {
  elements: unknown[] | null
  readOnly: boolean
  onChange: (elements: unknown[]) => void
  onLoadFailed: () => void
  /** Called once, when the drawing has loaded, with the handle. It is of no use after the board is gone. */
  onReady?: (board: BoardHandle) => void
  /** The ids of the selected shapes, sorted, whenever they change and only then. */
  onSelect?: (ids: string[]) => void
}

type Scene = NonNullable<NonNullable<React.ComponentProps<typeof Excalidraw>['initialData']>>
type Theme = 'light' | 'dark'

const UI_OPTIONS: React.ComponentProps<typeof Excalidraw>['UIOptions'] = {
  canvasActions: {
    changeViewBackgroundColor: false,
    export: false,
    loadScene: false,
    saveAsImage: false,
    saveToActiveFile: false,
    toggleTheme: false,
  },
  tools: { image: false },
}

const pageTheme = (): Theme => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'

/** Every edit raises an element's version, a deletion included, and nothing else does. */
const versionOf = (elements: readonly { version: number }[]) => elements.reduce((sum, element) => sum + element.version, 0)

function isElement(value: unknown): value is ExcalidrawElement {
  return isSceneElement(value)
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i])
}

/** The handle over whatever instance of the board `api()` says is alive; it does nothing once there is none. */
function handleOf(api: () => ExcalidrawImperativeAPI | null): BoardHandle {
  return {
    elements: () => api()?.getSceneElements() ?? [],
    insert(added) {
      const board = api()
      if (board === null) return
      const there = board.getSceneElementsIncludingDeleted()
      const known = new Set(there.map(element => element.id))
      const fresh = added.filter(isElement).filter(element => !known.has(element.id))
      if (fresh.length === 0) return
      board.updateScene({ elements: [...there, ...fresh], captureUpdate: CaptureUpdateAction.IMMEDIATELY })
    },
    update(id, customData) {
      const board = api()
      if (board === null) return
      const there = board.getSceneElementsIncludingDeleted()
      if (!there.some(element => element.id === id && !element.isDeleted)) return
      board.updateScene({
        elements: there.map(element => (element.id === id ? newElementWith(element, { customData: { ...element.customData, ...customData } }) : element)),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      })
    },
    select(id) {
      const board = api()
      if (board === null || !board.getSceneElements().some(element => element.id === id)) return
      board.updateScene({ appState: { selectedElementIds: { [id]: true } }, captureUpdate: CaptureUpdateAction.NEVER })
    },
    centre() {
      const board = api()
      if (board === null) return { x: 0, y: 0 }
      const { scrollX, scrollY, width, height, zoom } = board.getAppState()
      // A point of the screen is a point of the board shifted by the scroll and scaled by the zoom.
      const scale = zoom.value > 0 ? zoom.value : 1
      return { x: width / 2 / scale - scrollX, y: height / 2 / scale - scrollY }
    },
    width() {
      const board = api()
      if (board === null) return Infinity
      const { width, zoom } = board.getAppState()
      return width / (zoom.value > 0 ? zoom.value : 1)
    },
  }
}

/** A crash inside the whiteboard must leave the problem and the reasoning on the page. */
class Guard extends Component<{ onFailed: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailed() }
  render() { return this.state.failed ? null : this.props.children }
}

/** Excalidraw, with everything that saves elsewhere, opens another site or holds an image taken away. */
export default function DesignBoard({ elements, readOnly, onChange, onLoadFailed, onReady, onSelect }: DesignBoardProps) {
  const [theme, setTheme] = useState<Theme>(pageTheme)
  const [scene] = useState(() => ({ elements: elements ?? [], scrollToContent: true }) as Scene)
  // It fires on mount and on every pan and selection, so the first value stands for what was loaded.
  const hydrated = useRef<number | null>(null)
  // The instance Excalidraw hands over when it is made, and whether this board is still on the page.
  const instance = useRef<ExcalidrawImperativeAPI | null>(null)
  const mounted = useRef(true)
  const [handle] = useState(() => handleOf(() => (mounted.current ? instance.current : null)))
  const told = useRef(false)
  const selected = useRef<string[]>([])

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const watcher = new MutationObserver(() => setTheme(pageTheme()))
    watcher.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => watcher.disconnect()
  }, [])

  return <Guard onFailed={onLoadFailed}>
    <Excalidraw
      initialData={scene}
      theme={theme}
      viewModeEnabled={readOnly}
      UIOptions={UI_OPTIONS}
      validateEmbeddable={false}
      aiEnabled={false}
      excalidrawAPI={api => { instance.current = api }}
      onPaste={(data, event) => {
        const pasted = Array.from(event?.clipboardData?.files ?? [])
        return !Object.keys(data.files ?? {}).length && !pasted.some(file => file.type.startsWith('image/'))
      }}
      onChange={(next, appState) => {
        // The first call is made once the drawing is on the board, which is when it can be worked on.
        if (!told.current && instance.current !== null) {
          told.current = true
          onReady?.(handle)
        }
        const ids = Object.keys(appState.selectedElementIds).filter(id => appState.selectedElementIds[id]).sort()
        if (!sameIds(ids, selected.current)) {
          selected.current = ids
          onSelect?.(ids)
        }
        const version = versionOf(next)
        if (hydrated.current === null) hydrated.current = version
        if (version === hydrated.current) return
        hydrated.current = version
        onChange(next.filter(element => !element.isDeleted))
      }}
    >
      <MainMenu><MainMenu.DefaultItems.ClearCanvas /></MainMenu>
    </Excalidraw>
  </Guard>
}
