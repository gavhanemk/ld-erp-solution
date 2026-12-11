'use client'

import Link from 'next/link'

/*
 * The numbers-first dashboard parts (owner, 9 Dec 2026), shared by the home
 * dashboard and the Purchase dashboard (11 Dec 2026) so both read the same:
 * a key figure, a small table, a change against the period before, and a tag
 * for what needs doing.
 */

/**
 * Up or down on the period before, as a small tag. `good` says which way is
 * good news: more sales is, more buying is neither. Ten times or more reads
 * "12×" rather than a four-figure percentage; nothing before, a dash.
 */
export function ChangeTag({ change, good = 'up' }: { change: number | null; good?: 'up' | 'none' }) {
  if (change == null) return <span className="text-muted-foreground">—</span>
  const pct = Math.round(Math.abs(change) * 100)
  const up = change >= 0
  const tone =
    good === 'none' || pct === 0 ? 'bg-secondary text-muted-foreground' : up ? 'bg-emerald-500/10 text-emerald-500' : 'bg-rose-500/10 text-rose-500'
  const text = pct === 0 ? '±0%' : `${up ? '▲' : '▼'} ${pct >= 1000 ? `${Math.round(change + 1)}×` : `${pct}%`}`
  return <span className={`inline-flex rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold tabular-nums ${tone}`}>{text}</span>
}

/** What needs doing, as a small tag: red when late, amber when due. */
export function ActionTag({ text, tone }: { text: string; tone: 'rose' | 'amber' }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium ${
        tone === 'rose' ? 'bg-rose-500/10 text-rose-500' : 'bg-amber-500/10 text-amber-600'
      }`}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
      {text}
    </span>
  )
}

/** One key figure: what it is, the number, a line under it, and against the period before. */
export function Figure({
  icon: Icon,
  tone,
  label,
  value,
  sub,
  foot,
  href,
  onClick,
  alert = false,
}: {
  icon: React.ElementType
  tone: string
  label: string
  value: string
  sub: React.ReactNode
  foot: React.ReactNode
  /** The screen behind the figure; or `onClick`, for a figure that acts on the page itself. */
  href?: string
  onClick?: () => void
  alert?: boolean
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${tone}18`, color: tone }}>
          <Icon size={15} />
        </span>
      </div>
      <p className={`mt-1 truncate text-2xl font-semibold tabular-nums tracking-tight ${alert ? 'text-rose-500' : 'text-foreground'}`}>{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
      <div className="mt-auto flex items-center gap-1.5 truncate border-t border-border/60 pt-2 text-[11px] text-muted-foreground" style={{ marginTop: 10 }}>
        {foot}
      </div>
    </>
  )
  const box = 'glass-card group flex min-w-0 flex-col rounded-xl p-4 text-left transition-all hover:border-primary/40 hover:shadow-md'
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={box}>
        {body}
      </button>
    )
  if (href)
    return (
      <Link href={href} className={box}>
        {body}
      </Link>
    )
  return <div className={box}>{body}</div>
}

/** A small table: a heading band, a line under every row, figures on one line, an optional total. */
export function MiniTable({
  heads,
  rows,
  total,
  empty,
}: {
  heads: Array<{ label: React.ReactNode; right?: boolean }>
  rows: React.ReactNode[][]
  total?: React.ReactNode[]
  empty: string
}) {
  if (!rows.length) return <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">{empty}</p>
  const cell = (i: number) => `px-3 py-2 ${heads[i]?.right ? 'whitespace-nowrap text-right tabular-nums' : 'text-left'} ${i === 0 ? 'w-full max-w-0' : ''}`
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <thead>
          <tr className="bg-secondary/70 text-[10.5px] uppercase tracking-wider text-muted-foreground">
            {heads.map((h, i) => (
              <th key={i} className={`${cell(i)} border-b border-border font-semibold`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="text-foreground transition-colors hover:bg-secondary/40">
              {r.map((c, i) => (
                <td key={i} className={`${cell(i)} ${ri < rows.length - 1 || total ? 'border-b border-border/60' : ''}`}>
                  {i === 0 ? <div className="truncate">{c}</div> : c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot>
            <tr className="bg-secondary/50 font-semibold text-foreground">
              {total.map((c, i) => (
                <td key={i} className={cell(i)}>
                  {c}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
