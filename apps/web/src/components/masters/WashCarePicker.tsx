'use client'

import { useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { WASH_SYMBOLS, builtInSymbol, washCareName, washKey } from '@ld-erp/shared'
import { api, apiErrorMessage, can } from '@/lib/api'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { washCareFields } from '@/components/masters/washCareFields'
import { WashSymbol } from '@/components/packages/WashCare'

/**
 * A style's wash care, ticked from Masters → Dropdown Lists → Wash care (5 Dec
 * 2026), each with the symbol its retail tag prints, or none: then it prints
 * as words. Saved as the names.
 *
 *   - "+ New wash care" opens that list's form over the style's and ticks the
 *     new one; the style form keeps what was typed in it.
 *   - One switched off in the list shows only on a style that has it, marked.
 *   - A style from before may hold a name, or an old code (WASH_30), the list
 *     does not have: shown ticked, marked, and can be unticked. One of the 14
 *     built in (a database not yet migrated) shows its own symbol, unmarked.
 */

interface Option {
  id: string
  label: string
  behavesAs: string | null
  isActive: boolean
}

const SYMBOL_ORDER = new Map(WASH_SYMBOLS.map((s, i) => [s.key, i]))
// Those with a symbol in the order they print, then the words-only ones by name.
const byPrintOrder = (a: Option, b: Option) => {
  const sa = a.behavesAs ? (SYMBOL_ORDER.get(a.behavesAs) ?? 999) : 1000
  const sb = b.behavesAs ? (SYMBOL_ORDER.get(b.behavesAs) ?? 999) : 1000
  return sa - sb || a.label.localeCompare(b.label)
}

export function WashCarePicker({ value, onChange }: { value: unknown; onChange: (v: string[]) => void }) {
  const ticked = useMemo(() => (Array.isArray(value) ? (value as string[]) : []).map(washCareName), [value])
  const tickedKeys = useMemo(() => new Set(ticked.map(washKey)), [ticked])
  const [options, setOptions] = useState<Option[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const mayAdd = can('masters', 'create')

  useEffect(() => {
    let live = true
    api
      .get<{ data: Option[] }>('/masters/dropdown-values?list=WASH_CARE&limit=200', { fresh: true })
      .then((r) => live && setOptions(r.data))
      .catch((err) => live && setProblem(apiErrorMessage(err, 'Could not load the wash care list. Is the API running?')))
    return () => {
      live = false
    }
  }, [])

  const toggle = (label: string) => {
    const key = washKey(label)
    onChange(tickedKeys.has(key) ? ticked.filter((t) => washKey(t) !== key) : [...ticked, label])
  }

  const listed = [...(options ?? [])].sort(byPrintOrder).filter((o) => o.isActive || tickedKeys.has(washKey(o.label)))
  const listedKeys = new Set((options ?? []).map((o) => washKey(o.label)))
  const unlisted = options ? ticked.filter((t) => !listedKeys.has(washKey(t))) : []

  const chip = (key: string, label: string, on: boolean, symbol: string | null, mark?: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={on}
      title={mark ? `${label} — ${mark}` : label}
      onClick={() => toggle(label)}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-medium transition-colors ${
        on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'
      }`}
    >
      {symbol && (
        <span className="rounded-sm bg-white p-px">
          <WashSymbol symbol={symbol} size="16px" />
        </span>
      )}
      {label}
      {mark && <span className="warn-text text-[10px] font-normal">({mark})</span>}
    </button>
  )

  return (
    <>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Wash care" data-testid="wash-care-picker">
        {!options && !problem && <span className="text-muted-foreground text-xs">Loading wash care...</span>}
        {listed.map((o) => chip(o.id, o.label, tickedKeys.has(washKey(o.label)), o.behavesAs, o.isActive ? undefined : 'switched off'))}
        {unlisted.map((t) => {
          const builtIn = builtInSymbol(t)
          return chip(`unlisted-${t}`, t, true, builtIn, builtIn ? undefined : 'not in Wash care list')
        })}
        {options && mayAdd && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="border-border text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-lg border border-dashed px-2 py-1 text-xs font-medium"
          >
            <Plus size={12} />
            New wash care
          </button>
        )}
      </div>
      {problem && <p className="form-help !text-red-400">{problem}</p>}

      {adding && (
        <MasterFormDialog<Option>
          open
          stacked
          onClose={() => setAdding(false)}
          onSaved={() => {}}
          onCreated={(row) => {
            const made: Option = { id: String(row.id), label: String(row.label), behavesAs: row.behavesAs ?? null, isActive: row.isActive !== false }
            setOptions((o) => [...(o ?? []).filter((x) => x.id !== made.id), made])
            if (!tickedKeys.has(washKey(made.label))) onChange([...ticked, made.label])
          }}
          resource="dropdown-values"
          fields={washCareFields}
          initialValues={{ isActive: true }}
          title="Wash care"
          columns={3}
        />
      )}
    </>
  )
}
