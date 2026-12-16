import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
})

export const metadata: Metadata = {
  title: {
    template: '%s | LD ERP Solution',
    default: 'LD ERP Solution — AI-Powered Garment ERP',
  },
  description:
    'LD ERP Solution — Complete AI-powered ERP system for LD Cotton Mills. Manage Sales, Purchase, Production, Inventory, Accounts and HR in one platform.',
  keywords: ['ERP', 'Garment Manufacturing', 'LD Cotton Mills', 'VHAGAR', 'AI ERP'],
  authors: [{ name: 'LD Cotton Mills' }],
  creator: 'LD Cotton Mills',
  robots: 'noindex, nofollow', // private app
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      {/* The favicon is the LD crest: favicon.ico and apple-icon.png beside
        this file, which Next.js links in by itself. The tab sizes in
        favicon.ico are the crown and shield only, so the badge is big enough
        to read; no large icon.png, or the browser shrinks that for the tab.
        icon.png is that same 32px crest, linked as /icon.png?<hash>: Chrome
        never asks again for an icon address that once failed (the old
        /favicon.ico was missing until 5 Dec 2026), and a new address it
        has not seen is fetched straight away (5 Dec 2026). */}
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* The light theme before the page paints, so the ERP's screens never
          flash dark first: light unless dark was picked. The sign-in page and
          the printouts keep their own look. */}
        <script
          dangerouslySetInnerHTML={{
            __html: "try{var p=location.pathname;if(!/^\\/(login|print)(\\/|$)/.test(p)&&localStorage.getItem('theme')!=='dark')document.documentElement.classList.add('light')}catch(e){}",
          }}
        />
      </head>
      <body className={`${inter.variable} font-sans antialiased`}>
        {children}
      </body>
    </html>
  )
}
