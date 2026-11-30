import { expect, test } from '@playwright/test'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { cn } from '../lib/utils'

/**
 * The rules the shadcn/ui migration keeps, checked on the files themselves with no browser.
 * Design: docs/superpowers/specs/2026-11-30-shadcn-magic-ui-design.md. Each test names the mistake it stops.
 */

const ROOT = join(__dirname, '..')
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')

/** Every `.tsx` file under a directory of the frontend, as paths relative to the frontend. */
function tsxFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(ROOT, dir))) {
    const path = join(dir, entry)
    if (statSync(join(ROOT, path)).isDirectory()) found.push(...tsxFiles(path))
    else if (entry.endsWith('.tsx')) found.push(path)
  }
  return found
}

test('no icon package', () => {
  const pkg = JSON.parse(read('package.json')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  const installed = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
  for (const banned of ['lucide-react', '@radix-ui/react-icons']) {
    expect(installed, `${banned} must not be installed: a control says what it does in a word`).not.toContain(banned)
  }
})

test('preflight stays off', () => {
  // Preflight resets every element on the page, and the 3,500 lines of CSS written without it
  // would all move. shadcn elements get their border defaults from [data-ui] instead.
  expect(read('tailwind.config.ts')).toMatch(/preflight:\s*false/)
})

test('tailwind loads before globals', () => {
  const layout = read('app/layout.tsx')
  const tailwind = layout.indexOf('./tailwind.css')
  const globals = layout.indexOf('./globals.css')
  expect(tailwind, 'app/layout.tsx imports ./tailwind.css').toBeGreaterThanOrEqual(0)
  expect(globals, 'app/layout.tsx imports ./globals.css').toBeGreaterThanOrEqual(0)
  expect(tailwind, 'tailwind.css comes first, so globals.css wins a tie').toBeLessThan(globals)
})

test('no dark: classes and no raw palette', () => {
  // Themes are the tokens in globals.css: a colour is a token-backed name (bg-card, text-muted-foreground),
  // never a `dark:` variant and never a raw palette colour that would ignore the theme.
  const offenders: string[] = []
  for (const file of [...tsxFiles('app'), ...tsxFiles('components')]) {
    const text = read(file)
    if (/\bdark:/.test(text) || /\b(bg|text|border)-(zinc|slate|gray|neutral|white|black)\b/.test(text)) {
      offenders.push(file.replace(/\\/g, '/'))
    }
  }
  expect(offenders).toEqual([])
})

test('no bare hidden class meant as faded', () => {
  // Tailwind's `hidden` is display:none. The resume editor's faded section card is `is-hidden`.
  expect(read('app/resume-studio/page.tsx')).not.toContain(' hidden')
})

test('cn lets the pill radius and the spring easing replace their neighbours', () => {
  expect(cn('rounded-md', 'rounded-pill')).toBe('rounded-pill')
  expect(cn('ease-out', 'ease-spring')).toBe('ease-spring')
  expect(cn('bg-card p-2', 'bg-muted')).toBe('p-2 bg-muted')
})
