'use client'

import { WASH_SYMBOLS, type WashSymbolGroup } from '@ld-erp/shared'
import { cn } from '@/lib/utils'
import { WashSymbol } from '@/components/packages/WashCare'

/**
 * The symbol a Wash care option prints on the retail tag, picked from the set
 * of 31 under their headings, or none: then the tag prints its name as words.
 * Each is drawn on white, as it prints.
 */
const GROUPS = [...new Set(WASH_SYMBOLS.map((s) => s.group))] as WashSymbolGroup[]

export function WashSymbolPicker({ value, onChange }: { value: unknown; onChange: (v: string) => void }) {
  const picked = typeof value === 'string' ? value : ''
  const pickedLabel = WASH_SYMBOLS.find((s) => s.key === picked)?.label
  return (
    <div className="space-y-3" data-testid="wash-symbol-picker">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={!picked}
          onClick={() => onChange('')}
          className={cn(
            'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors',
            !picked ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-secondary',
          )}
        >
          No symbol — print the words
        </button>
        <span className="text-muted-foreground text-xs">{pickedLabel ? `Picked: ${pickedLabel}` : 'No symbol picked'}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {GROUPS.map((group) => (
          <div key={group}>
            <div className="text-muted-foreground mb-1 text-[11px] font-semibold tracking-wide uppercase">{group}</div>
            <div className="flex flex-wrap gap-1.5">
              {WASH_SYMBOLS.filter((s) => s.group === group).map((s) => {
                const on = s.key === picked
                return (
                  <button
                    key={s.key}
                    type="button"
                    title={s.label}
                    aria-label={s.label}
                    aria-pressed={on}
                    onClick={() => onChange(s.key)}
                    className={cn(
                      'rounded-lg border p-1 transition-colors',
                      on ? 'border-primary ring-primary/40 ring-2' : 'border-border hover:border-primary/60',
                    )}
                  >
                    <span className="block rounded bg-white p-0.5">
                      <WashSymbol symbol={s.key} size="28px" />
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
