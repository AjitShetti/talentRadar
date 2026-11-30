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

test('the Radix packages are pinned, and each layer internal installs once', () => {
  // A menu in a sheet only works when both read one copy of react-dismissable-layer (the stack of open
  // layers: Escape closes the top one, a click inside the menu is not "outside" the sheet), of
  // react-focus-scope (the stack of focus traps) and of react-focus-guards. @excalidraw/excalidraw
  // pins react-popover 1.1.6 and its exact-version internals, so a newer kit package nested its own
  // copies and the layers stopped seeing each other. The kit follows Excalidraw's batch, by exact
  // version, until Excalidraw moves: then bump both together and let `npm ls` say one copy again.
  const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string> }
  const loose = Object.entries(pkg.dependencies)
    .filter(([name, range]) => name.startsWith('@radix-ui/') && !/^\d+\.\d+\.\d+$/.test(range))
    .map(([name, range]) => `${name}@${range}`)
  expect(loose, 'a range lets npm install a newer Radix next to the one Excalidraw needs').toEqual([])

  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version: string }> }
  const layered = [
    '@radix-ui/react-dismissable-layer',
    '@radix-ui/react-focus-scope',
    '@radix-ui/react-focus-guards',
    '@radix-ui/react-popper',
    '@radix-ui/react-portal',
    'react-remove-scroll',
    'aria-hidden',
  ]
  const copies = layered.map(name => {
    const found = Object.entries(lock.packages)
      .filter(([path]) => path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`))
      .map(([path, entry]) => `${path}@${entry.version}`)
    return { name, found }
  })
  expect(copies.filter(c => c.found.length !== 1), 'each is installed exactly once').toEqual([])
})

test('the shell draws its trigger buttons plain and loads the account menu and the Menu sheet on demand', () => {
  // Radix's dropdown menu and dialog are ~25 kB of first-load JavaScript on every page, for two things
  // closed on nearly every view. A closed menu ships only its button: the menu (AccountMenu) and the sheet
  // (PagesSheet) are fetched when the button is first pointed at, focused or pressed. A static import of
  // either kit file from the eagerly loaded shell pulls them back into the first load.
  const eager = ['components/AppShell.tsx', 'components/AccountTrigger.tsx', 'components/PagesButton.tsx', 'components/Avatar.tsx', 'lib/nav.ts']
  // `import type` is erased by the compiler and costs nothing, so it is not counted.
  const imports = (file: string) => read(file).split('\n').filter(line => /^import /.test(line) && !/^import type /.test(line))
  const heavy = /@\/components\/(ui\/(dropdown-menu|sheet|dialog)|AccountMenu|PagesSheet|ThemeSwitch)'/
  const offenders = eager.filter(file => imports(file).some(line => heavy.test(line)))
  expect(offenders, 'these import the menu or the sheet at the top').toEqual([])
  const shell = read('components/AppShell.tsx')
  expect(shell).toContain("import('@/components/AccountMenu')")
  expect(shell).toContain("import('@/components/PagesSheet')")
})

test('preflight stays off', () => {
  // Preflight resets every element on the page, and the 3,500 lines of CSS written without it
  // would all move. shadcn elements get their border defaults from [data-ui] instead.
  expect(read('tailwind.config.ts')).toMatch(/preflight:\s*false/)
})

test('tailwind.css is imported by globals.css, so its place in the cascade is the same in dev and build', () => {
  // Two files imported from layout.tsx are ordered by the bundler: `next dev` put tailwind.css after
  // globals.css while `next build` put it before, so a tie between a utility and a hand-written
  // rule went one way on a developer's machine and the other in production. An @import that the
  // bundler resolves (css-loader) is no better: in `next dev` it still came out after its importer.
  // postcss-import inlines it before Tailwind runs, so the two are one stylesheet in the order they
  // are written. ui-kit.spec.ts reads a real tie in the browser, in dev and (by hand) in a build.
  expect(read('app/layout.tsx'), 'layout.tsx must not import tailwind.css itself').not.toContain('tailwind.css')
  const plugins = Object.keys((require(join(ROOT, 'postcss.config.js')) as { plugins: Record<string, unknown> }).plugins)
  expect(plugins.slice(0, 2), 'postcss-import runs first, so Tailwind sees one stylesheet').toEqual(['postcss-import', 'tailwindcss'])
  const pkg = JSON.parse(read('package.json')) as { devDependencies?: Record<string, string> }
  expect(Object.keys(pkg.devDependencies ?? {}), 'postcss-import is a declared dependency, not Tailwind\'s').toContain('postcss-import')
  const imports = [...read('app/globals.css').matchAll(/^@import\s+(.+);$/gm)].map(match => match[1].trim())
  expect(imports.length, 'globals.css opens with the font import and then the tailwind.css one').toBe(2)
  // A CSS @import after any rule is ignored, so the web font stays first and tailwind.css second.
  expect(imports[0]).toContain('fonts.googleapis.com')
  expect(imports[1]).toBe("'./tailwind.css'")
  // The two imports are the only statements before the first rule.
  const body = read('app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^@import .+;$/gm, '').trim()
  expect(body.startsWith(':root'), 'no rule comes before the @import lines').toBe(true)
  // tailwind.css is imported once, by globals.css, and by nothing else.
  const importers = [...tsxFiles('app'), ...tsxFiles('components')].filter(file => /tailwind\.css/.test(read(file)))
  expect(importers).toEqual([])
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

test('cn knows the custom shadows, and a shadow colour is not taken for one', () => {
  // tailwind-merge reads `shadow-<anything it does not know>` as a shadow colour, so an unregistered
  // `shadow-pop` lived beside `shadow-md`, and `shadow-azure/20` replaced `shadow-hairline`.
  expect(cn('shadow-shine', 'shadow-hairline')).toBe('shadow-hairline')
  expect(cn('shadow-md', 'shadow-pop')).toBe('shadow-pop')
  expect(cn('shadow-pop', 'shadow-md')).toBe('shadow-md')
  expect(cn('shadow-hairline', 'shadow-azure/20')).toBe('shadow-hairline shadow-azure/20')
  const named = Object.keys((config.theme?.extend as { boxShadow: Record<string, string> }).boxShadow)
  expect(named.length, 'tailwind.config.ts names its shadows').toBeGreaterThan(0)
  for (const name of named) {
    expect(cn('shadow-md', `shadow-${name}`), `shadow-${name} replaces a size`).toBe(`shadow-${name}`)
    expect(cn(`shadow-${name}`, 'shadow-azure/20'), `shadow-${name} keeps a colour beside it`).toBe(`shadow-${name} shadow-azure/20`)
  }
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

test('components/magicui reads useReducedMotion, imports no icon and marks every root with data-ui', () => {
  // Motion is for what is live, a number that changes, a new row and a first arrival, and under
  // prefers-reduced-motion it is for nothing: each piece reads the setting and shows its final state.
  const files = tsxFiles('components/magicui')
  expect(files.length, 'the four Magic UI details live here').toBeGreaterThan(0)
  const offenders: string[] = []
  for (const file of files) {
    const text = read(file)
    if (!/\buseReducedMotion\b/.test(text) || !text.includes('from "motion/react"')) offenders.push(`${file}: no useReducedMotion from motion/react`)
    if (/lucide-react|@radix-ui\/react-icons|<svg\b/.test(text)) offenders.push(`${file}: icon`)
    if (!text.includes('data-ui')) offenders.push(`${file}: no data-ui`)
  }
  expect(offenders.map(o => o.replace(/\\/g, '/'))).toEqual([])
})

test('components/ui removes an outline only behind a focus variant', () => {
  // globals.css gives every :focus-visible element an azure outline, and it comes after tailwind.css,
  // so a bare `outline-none` (one class, the same weight) loses to it and the ring shows anyway.
  // `focus:outline-none` and `focus-visible:outline-none` carry a pseudo-class and win in any order.
  const offenders = tsxFiles('components/ui').filter(file => /(^|[\s"'`])outline-none\b/.test(read(file)))
  expect(offenders.map(file => file.replace(/\\/g, '/'))).toEqual([])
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
