'use client'

/**
 * The "check before saving" step of the carton windows (preview before save): what will happen, as a row of facts,
 * a line under them when it needs one, and the way back to change it. In the purchase windows' look (24 Dec 2026).
 */
export function CheckPanel({
  title = 'Check before saving',
  facts,
  children,
  onBack,
  backLabel = 'Back',
  busy = false,
}: {
  title?: string
  facts: Array<[string, React.ReactNode]>
  children?: React.ReactNode
  onBack: () => void
  backLabel?: string
  busy?: boolean
}) {
  return (
    <div className="border-primary/40 bg-primary/5 rounded-xl border px-4 py-3" role="status">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-foreground mr-auto text-sm font-semibold">{title}</p>
        <button type="button" className="btn-ghost h-8" onClick={onBack} disabled={busy}>
          {backLabel}
        </button>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{k}</dt>
            <dd className="text-foreground truncate font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {children && <div className="text-muted-foreground mt-2 text-[13px]">{children}</div>}
    </div>
  )
}
