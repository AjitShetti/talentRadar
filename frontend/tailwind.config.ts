import type { Config } from 'tailwindcss'
import animate from 'tailwindcss-animate'

/**
 * Tailwind sits beside the hand-written CSS, not over it. Colours, radii and easings are the
 * tokens in app/globals.css (dark in :root, light in :root[data-theme="light"]), so a component
 * written with `bg-card` follows the theme with no `dark:` variant.
 *
 * The tokens are hex and rgba, so a colour cannot be `hsl(var(...))`. It is a colour-mix of the
 * token instead: `<alpha-value>` is what Tailwind puts the modifier in (`bg-card/50` is 50% of
 * the token, and plain `bg-card` is 100%), so shadcn's `hover:bg-primary/90` works, and a token
 * that carries its own alpha (--line) keeps it.
 */
const token = (name: string) => `color-mix(in srgb, var(--${name}) calc(<alpha-value> * 100%), transparent)`

/** The overlay channel (--hi): white on the dark theme, black on the light one, at `alpha`. */
const overlay = (alpha: number) => `rgb(var(--hi) / calc(${alpha} * <alpha-value>))`

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
    './lib/**/*.{ts,tsx}',
  ],
  corePlugins: {
    // Permanent. Preflight resets every element on the page and the existing CSS was written without it.
    preflight: false,
  },
  theme: {
    extend: {
      colors: {
        background: token('paper'),
        foreground: token('ink'),
        card: token('surface'),
        'card-foreground': token('ink'),
        popover: token('glass-strong'),
        'popover-foreground': token('ink'),
        primary: token('ink'),
        'primary-foreground': token('on-ink'),
        secondary: token('surface-3'),
        'secondary-foreground': token('ink'),
        muted: token('surface-2'),
        'muted-foreground': token('muted'),
        // shadcn's `accent` is the quiet hover fill of a menu item or a ghost button, not a
        // brand colour. Our --accent is azure, the one interactive colour, and is named `azure`.
        accent: overlay(0.08),
        'accent-foreground': token('ink'),
        azure: token('accent'),
        'azure-foreground': token('white'),
        'azure-dark': token('accent-dark'),
        'azure-light': token('accent-light'),
        'azure-soft': token('accent-soft'),
        'azure-border': token('accent-border'),
        destructive: token('danger'),
        'destructive-foreground': token('white'),
        border: token('line'),
        'line-soft': token('line-soft'),
        'line-strong': token('line-strong'),
        input: token('field'),
        'field-hover': token('field-hover'),
        'field-border': token('field-border'),
        placeholder: token('placeholder'),
        ring: token('accent-ring'),
        // The translucent overlay itself: bg-hi/[.08] is white at 8% on dark and black at 8% on light.
        hi: 'rgb(var(--hi) / <alpha-value>)',
        // What a sheet or dialog dims the page with. Dark-tinted in both themes, lighter on the light one.
        scrim: token('scrim'),
        // The recessed track, the raised pill and the chosen label of a segmented control or a tab list.
        'seg-track': token('seg-track'),
        'seg-pill': token('seg-pill'),
        'seg-on': token('seg-on'),
        // The lit pill in the nav bar and in the theme switch: white at 14% on dark, white with a shadow on light.
        glider: token('glider'),
        'ink-2': token('ink-2'),
        faint: token('faint'),
        'on-shine': token('on-shine'),
        // Salmon says "this needs you" and is never a button.
        warm: token('warm'),
        'warm-ink': token('warm-ink'),
        'warm-soft': token('warm-soft'),
        success: token('success'),
        'success-dark': token('success-dark'),
        'success-soft': token('success-soft'),
        warning: token('warning'),
        'warning-dark': token('warning-dark'),
        'warning-soft': token('warning-soft'),
        danger: token('danger'),
        'danger-dark': token('danger-dark'),
        'danger-soft': token('danger-soft'),
        'danger-border': token('danger-border'),
      },
      backgroundImage: {
        // The shiny white of the one primary control (ink on the light theme).
        shine: 'var(--shine)',
      },
      boxShadow: {
        shine: 'var(--shine-shadow)',
        'shine-hover': 'var(--shine-shadow-hover)',
        pop: 'var(--shadow-pop)',
        card: 'var(--card-shadow)',
        hairline: 'inset 0 0 0 .5px rgb(var(--hi) / .16)',
        'hairline-strong': 'inset 0 0 0 .5px rgb(var(--hi) / .24)',
        // The same two shadows as .seg and .seg-pill in globals.css.
        glider: 'var(--glider-shadow)',
        'seg-track': 'inset 0 1px 2px rgb(0 0 0 / calc(.35 * var(--shade)))',
        'seg-pill': 'inset 0 .5px 0 rgba(255,255,255,.18), 0 3px 8px rgb(0 0 0 / calc(.35 * var(--shade)))',
      },
      borderRadius: {
        sm: 'var(--r-sm)',
        md: 'var(--r-md)',
        lg: 'var(--r-lg)',
        xl: 'var(--r-xl)',
        pill: 'var(--r-pill)',
      },
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        spring: 'var(--ease-spring)',
      },
      fontFamily: {
        sans: 'var(--font-text)',
        display: 'var(--font-display)',
      },
      // Radix measures the open panel and puts its height in --radix-accordion-content-height.
      keyframes: {
        'accordion-down': { from: { height: '0' }, to: { height: 'var(--radix-accordion-content-height)' } },
        'accordion-up': { from: { height: 'var(--radix-accordion-content-height)' }, to: { height: '0' } },
      },
      animation: {
        'accordion-down': 'accordion-down .25s var(--ease-out)',
        'accordion-up': 'accordion-up .2s var(--ease-out)',
      },
    },
  },
  plugins: [animate],
}

export default config
