import type { Metadata } from 'next'
import ApiWarmup from '@/components/ApiWarmup'
import { THEME_SCRIPT } from '@/lib/theme'
import './tailwind.css'
import './globals.css'

export const metadata: Metadata = { title: 'TalentRadar — Your next move, clearer', description: 'AI-powered career intelligence for modern job seekers.' }

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // The theme script sets <html data-theme> before first paint, so React must not
  // complain that the attribute was not in the server's HTML.
  return <html lang="en" suppressHydrationWarning><head>
    <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
  </head><body>
    {children}
    <ApiWarmup />
  </body></html>
}
