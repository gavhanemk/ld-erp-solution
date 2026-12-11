'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { can } from '@/lib/api'
import {
  activeSamplingTab,
  COST_SHEETS_HREF,
  isSamplePage,
  samplingSectionOf,
} from '@/components/layout/samplingSections'

/**
 * The tabs across the top of a sampling screen: the other screens of the same
 * section, as Inventory's layout draws them. A sample's own page has its own
 * steps bar, so no section tabs are drawn over it.
 */
export default function SamplingLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  if (process.env.NEXT_PUBLIC_SAMPLING_ENABLED !== 'true')
    return <div className="glass-card p-5">Sampling is not switched on here.</div>
  const section = samplingSectionOf(pathname)
  const active = section && activeSamplingTab(pathname, section)
  // What samples cost is for those who see costs, as on the sample itself.
  const seesCosts = can('sampling', 'approve') || can('accounts', 'view')
  const tabs = (section?.tabs ?? []).filter((t) => t.href !== COST_SHEETS_HREF || seesCosts)

  return (
    <>
      {section && tabs.length > 1 && !isSamplePage(pathname) && (
        <nav className="-mt-1 mb-4 flex gap-1 overflow-x-auto border-b border-border" aria-label={section.label}>
          {tabs.map((t) => {
            const on = t.href === active
            return (
              <Link
                key={t.href}
                href={t.href}
                aria-current={on ? 'page' : undefined}
                // On a phone the row scrolls: the tab you are on is the one to see.
                ref={on ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'center' }) : undefined}
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${
                  on ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {t.label}
              </Link>
            )
          })}
        </nav>
      )}
      {children}
    </>
  )
}
