'use client'

import { ListChecks, type LucideIcon } from 'lucide-react'

/**
 * "What to do now" at the top of a sheet: each thing waiting at the stage in
 * plain words, with the button that does it beside it. When nothing waits,
 * a line saying what the stage is waiting for.
 */
export interface NextStep {
  key: string
  text: React.ReactNode
  tone?: 'act' | 'warn' | 'info'
  actions?: Array<{ label: string; icon: LucideIcon; onClick: () => void; primary?: boolean; disabled?: boolean }>
}

export function NextSteps({ items, idle }: { items: NextStep[]; idle: string }) {
  // One bar with a coloured edge (19 Dec 2026, the owner): each thing to do on its own row, its button at the right.
  return (
    <div className="border-border border-l-primary bg-card rounded-lg border border-l-4 px-3 py-2.5">
      <p className="text-primary mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
        <ListChecks size={14} /> Next action
      </p>
      {!items.length ? (
        <p className="text-muted-foreground text-sm">{idle}</p>
      ) : (
        <ul className="divide-border divide-y">
          {items.map((it) => (
            <li key={it.key} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0.5 last:pb-0.5">
              <span className={`flex min-w-0 items-start gap-2 text-sm ${it.tone === 'warn' ? 'text-destructive' : it.tone === 'info' ? 'text-muted-foreground' : 'text-foreground'}`}>
                <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${it.tone === 'warn' ? 'bg-destructive' : it.tone === 'info' ? 'bg-muted-foreground/50' : 'bg-primary'}`} aria-hidden />
                <span className="min-w-0">{it.text}</span>
              </span>
              {it.actions?.length ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  {it.actions.map((a) => (
                    <button key={a.label} type="button" className={`${a.primary ? 'btn-primary' : 'btn-secondary'} h-8 px-3 text-xs`} onClick={a.onClick} disabled={a.disabled}>
                      <a.icon size={14} /> {a.label}
                    </button>
                  ))}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
