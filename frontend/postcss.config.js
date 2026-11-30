module.exports = {
  plugins: {
    // Inlines app/globals.css's `@import './tailwind.css'` before Tailwind runs, so both are one
    // stylesheet and the order of their rules is the order they are written in. Left to the
    // bundler, `next dev` and `next build` put the two files in a different order.
    'postcss-import': {},
    tailwindcss: {},
    autoprefixer: {},
  },
}
