'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { navItems } from './Sidebar'
import { wordsOf } from './trailWords'

type Crumb = { label: string; href?: string }

const under = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + '/')

/**
 * Where a page sits, from the sidebar's own menu, so it never goes out of
 * date: Home › Purchase › Goods Receipt (GRN). The module links to its own
 * dashboard when it has one; a page deeper than its menu entry (a new opening
 * stock, a record) adds one more step. `back` is where ← goes when there is
 * no page to go back to: the module's dashboard, else home.
 */
export function trailOf(pathname: string): { crumbs: Crumb[]; back: string } | null {
  if (pathname === '/dashboard' || pathname === '/') return null
  // A sticker's page (/s/<code>): where it was scanned from, and the code as printed.
  if (pathname.startsWith('/s/')) {
    let code = pathname.slice(3)
    try {
      code = decodeURIComponent(code)
    } catch {
      // Shown as it came.
    }
    return { crumbs: [{ label: 'Home', href: '/dashboard' }, { label: 'Scan', href: '/inventory/scan' }, { label: code }], back: '/inventory/scan' }
  }
  let best: { module?: (typeof navItems)[number]; label: string; href: string; length: number } | null = null
  for (const item of navItems) {
    if (item.href && under(pathname, item.href) && (!best || item.href.length > best.length)) {
      best = { label: item.label, href: item.href, length: item.href.length }
    }
    for (const child of item.children ?? []) {
      for (const href of [child.href, ...(child.also ?? [])]) {
        if (under(pathname, href) && (!best || href.length > best.length)) {
          // A short menu line under a heading ("In" under Job Work) names itself in full here.
          best = { module: item, label: child.title ?? child.label, href, length: href.length }
        }
      }
    }
  }
  const crumbs: Crumb[] = [{ label: 'Home', href: '/dashboard' }]
  let back = '/dashboard'
  if (!best) {
    // A page the menu does not list: its path, in words.
    const parts = pathname.split('/').filter(Boolean)
    parts.forEach((p, i) => crumbs.push({ label: wordsOf(p), href: i < parts.length - 1 ? '/' + parts.slice(0, i + 1).join('/') : undefined }))
    return { crumbs, back }
  }
  if (best.module) {
    const home = best.module.children?.find((c) => c.label === 'Dashboard' && !c.planned)?.href
    if (home) back = home
    crumbs.push({ label: best.module.label, href: home && home !== pathname ? home : undefined })
  }
  const rest = pathname.slice(best.href.length).split('/').filter(Boolean)
  crumbs.push({ label: best.label, href: rest.length ? best.href : undefined })
  if (rest.length) crumbs.push({ label: wordsOf(rest[rest.length - 1]) })
  return { crumbs, back }
}

/**
 * The page trail above every page's title (owner, 11 Dec 2026): ← and where
 * the page sits. ← goes back to the page you came from, or — opened straight
 * from a link or a bookmark, with nothing to go back to — the module's
 * dashboard.
 */
const VISITED = 'ld-visited'
/** The pages this tab has been on, oldest first (a tab's own storage: a new tab starts with none). */
function visited(): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(VISITED) ?? '[]') as string[]
  } catch {
    return []
  }
}
function remember(list: string[]) {
  try {
    sessionStorage.setItem(VISITED, JSON.stringify(list.slice(-50)))
  } catch {
    /* private window: ← then goes to the module's dashboard */
  }
}

/**
 * A tab of the same screen opened in place of the one showing (Stickers ↔
 * Scan, 18 Dec 2026, the owner: ← went back to the other tab, not to where
 * they came from). The tab replaces the browser's step rather than adding one,
 * so the record of pages is put right the same way before it lands.
 */
export function replaceVisited(pathname: string) {
  const list = visited()
  if (list.length) list[list.length - 1] = pathname
  else list.push(pathname)
  remember(list)
}

export function Breadcrumb() {
  const pathname = usePathname()
  const router = useRouter()
  // Each page this tab lands on; landing on the one before the last is going back.
  useEffect(() => {
    if (!pathname) return
    const list = visited()
    if (list[list.length - 1] === pathname) return
    if (list[list.length - 2] === pathname) remember(list.slice(0, -1))
    else remember([...list, pathname])
  }, [pathname])
  const trail = trailOf(pathname ?? '')
  if (!trail) return null
  const goBack = () => {
    if (visited().length > 1) router.back()
    else router.push(trail.back)
  }
  return (
    <nav aria-label="Breadcrumb" className="mb-3 flex min-w-0 items-center gap-2 text-xs">
      <button
        type="button"
        onClick={goBack}
        className="border-border text-muted-foreground hover:text-foreground hover:bg-secondary flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border"
        aria-label="Go back"
        title="Back"
      >
        <ArrowLeft size={14} />
      </button>
      <ol className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
        {trail.crumbs.map((c, i) => {
          const last = i === trail.crumbs.length - 1
          return (
            <li key={`${c.label}-${i}`} className={`flex items-center gap-1.5 ${last ? 'min-w-0' : 'shrink-0'}`}>
              {i > 0 && (
                <span className="text-muted-foreground/70 shrink-0" aria-hidden>
                  ›
                </span>
              )}
              {last ? (
                <span aria-current="page" className="text-foreground truncate font-medium">
                  {c.label}
                </span>
              ) : c.href ? (
                <Link href={c.href} className="text-muted-foreground hover:text-primary hover:underline">
                  {c.label}
                </Link>
              ) : (
                <span className="text-muted-foreground">{c.label}</span>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
