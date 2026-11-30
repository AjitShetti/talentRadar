import type { Config } from 'tailwindcss'
import animate from 'tailwindcss-animate'

/**
 * Tailwind sits beside the hand-written CSS, not over it. Colours, radii and easings are the
 * tokens in app/globals.css (dark in :root, light in :root[data-theme="light"]), so a component
 * written with `bg-card` follows the theme with no `dark:` variant. The tokens are hex and rgba,
 * which is why a colour is a plain `var(...)` and not `hsl(var(...))`; for the same reason a
 * colour takes no opacity modifier (`bg-card/50`): use a token that already carries its alpha.
 */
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
        background: 'var(--paper)',
        foreground: 'var(--ink)',
        card: 'var(--surface)',
        'card-foreground': 'var(--ink)',
        popover: 'var(--glass-strong)',
        'popover-foreground': 'var(--ink)',
        primary: 'var(--ink)',
        'primary-foreground': 'var(--on-ink)',
        secondary: 'var(--surface-3)',
        'secondary-foreground': 'var(--ink)',
        muted: 'var(--surface-2)',
        'muted-foreground': 'var(--muted)',
        accent: 'var(--accent)',
        'accent-foreground': 'var(--white)',
        destructive: 'var(--danger)',
        'destructive-foreground': 'var(--white)',
        border: 'var(--line)',
        input: 'var(--field)',
        ring: 'var(--accent-ring)',
        warm: 'var(--warm)',
        success: 'var(--success)',
        warning: 'var(--warning)',
        danger: 'var(--danger)',
        faint: 'var(--faint)',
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
    },
  },
  plugins: [animate],
}

export default config
