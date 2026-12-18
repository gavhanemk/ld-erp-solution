import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Scan to issue',
  robots: 'noindex, nofollow',
}

/**
 * A phone session's own pages (18 Dec 2026, "Scan using Mobile"), outside the
 * dashboard shell — no sidebar or top bar to fit on a phone, and a link
 * opened from a QR never needs to be logged in to the rest of the app first.
 * Always light: a phone scanning a sticker in daylight on the floor should
 * never be guessing at a dark screen.
 */
export default function MobileLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="light min-h-screen bg-secondary">
      <div className="mx-auto max-w-lg px-3 py-4 sm:px-4">{children}</div>
    </div>
  )
}
