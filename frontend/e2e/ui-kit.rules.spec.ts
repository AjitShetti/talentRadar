import { expect, test } from '@playwright/test'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import config from '../tailwind.config'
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

test('components/ui imports no icon and marks every control with data-ui', () => {
  // `npx shadcn add` writes lucide-react (or Radix icon) imports and leaves out the border
  // defaults [data-ui] gives, so a component added later has to be edited before it is kept.
  const offenders: string[] = []
  for (const file of tsxFiles('components/ui')) {
    const text = read(file)
    if (/lucide-react|@radix-ui\/react-icons|<svg\b/.test(text)) offenders.push(`${file}: icon`)
    if (!text.includes('data-ui')) offenders.push(`${file}: no data-ui`)
    if (!text.includes('forwardRef')) offenders.push(`${file}: no forwardRef`)
  }
  expect(offenders.map(o => o.replace(/\\/g, '/'))).toEqual([])
})

/** The CSS Tailwind writes for these class names, built from the real tailwind.config.ts. */
async function cssFor(classes: string): Promise<string> {
  const result = await postcss([tailwindcss({ ...config, content: [{ raw: classes }] })])
    .process('@tailwind utilities', { from: undefined })
  return result.css
}

test('a token colour takes an opacity modifier', async () => {
  // The tokens are hex and rgba, so a plain var() colour makes `bg-primary/90` write nothing and
  // every shadcn hover state vanish. A colour-mix keeps the modifier working and the full colour without one.
  const css = await cssFor('bg-card/50 bg-card text-foreground/80 border-border/60')
  expect(css).toContain('.bg-card\\/50')
  expect(css).toMatch(/background-color:\s*color-mix\(in srgb, var\(--surface\) calc\(0\.5 \* 100%\), transparent\)/)
  expect(css).toMatch(/color-mix\(in srgb, var\(--ink\) calc\(0\.8 \* 100%\), transparent\)/)
  expect(css).toMatch(/color-mix\(in srgb, var\(--line\) calc\(0\.6 \* 100%\), transparent\)/)
  // No modifier: the token at full strength, through Tailwind's opacity variable.
  expect(css).toMatch(/\.bg-card\s*\{[^}]*color-mix\(in srgb, var\(--surface\) calc\(var\(--tw-bg-opacity, 1\) \* 100%\), transparent\)/)
})

test('accent is the quiet hover fill and azure is the interactive colour', async () => {
  // shadcn's `accent` is a neutral hover fill. Ours (--accent) is azure, so they are two names.
  const css = await cssFor('bg-accent bg-azure')
  expect(css).toMatch(/\.bg-accent\s*\{[^}]*rgb\(var\(--hi\) \/ calc\(0\.08 \* var\(--tw-bg-opacity, 1\)\)\)/)
  expect(css).toMatch(/\.bg-azure\s*\{[^}]*var\(--accent\)/)
})
