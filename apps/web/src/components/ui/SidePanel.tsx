'use client'

import { X, type LucideIcon } from 'lucide-react'
import { useEscape } from '@/lib/useEscape'

/**
 * A panel of reference beside the work in a window (29 Dec 2026, the owner: the requisition's details opened at the
 * top pushed the materials down — "design ui thoughtfully"). On a very wide screen (1800 px and more) it docks on the right of the window's
 * body, held in view as the work scrolls, and the work keeps its place beside it; on an office screen or a laptop it slides over the
 * right edge instead. Nothing behind it is blocked: the work goes on while it is open. Escape, ✕ or the button that
 * opened it closes it.
 *
 * Put it as the last child of a `flex` row whose first child is the work (`min-w-0 flex-1`).
 */
export function SidePanel({
  icon: Icon,
  title,
  subtitle,
  onClose,
  children,
  ...rest
}: {
  icon: LucideIcon
  title: string
  subtitle?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
} & { [data: `data-${string}`]: string | boolean | undefined }) {
  useEscape(onClose)
  return (
    <aside
      className="border-border bg-card animate-in slide-in-from-right fixed inset-y-3 right-3 z-[55] flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border shadow-2xl duration-200 min-[1800px]:sticky min-[1800px]:inset-auto min-[1800px]:top-0 min-[1800px]:z-auto min-[1800px]:max-h-[calc(100vh-13rem)] min-[1800px]:w-[23rem] min-[1800px]:shrink-0 min-[1800px]:shadow-sm"
      aria-label={title}
      {...rest}
    >
      <div className="border-border flex shrink-0 items-center gap-3 border-b px-4 py-3">
        <span className="bg-primary/10 border-primary/20 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
          <Icon size={16} className="text-primary" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-foreground truncate text-[15px] font-semibold">{title}</h3>
          {subtitle && <p className="text-muted-foreground truncate text-xs">{subtitle}</p>}
        </div>
        <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label={`Close ${title.toLowerCase()}`}>
          <X size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </aside>
  )
}
