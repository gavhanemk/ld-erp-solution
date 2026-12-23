'use client'

import { useCallback, useEffect, useState } from 'react'
import { Factory, FileSpreadsheet, Landmark, ListPlus, Loader2, Maximize2, MapPin, Ruler, Scissors, Shirt, Undo2, WashingMachine, X, type LucideIcon } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import { RETURN_REASON_TYPES, returnReasonFields } from '@/components/purchase/returnReasons'
import { styleListFields } from '@/components/masters/styleFormFields'
import { washCareFields } from '@/components/masters/washCareFields'
import { locationListFields } from '@/components/masters/locationFields'
import { overheadListFields } from '@/components/masters/overheadFields'
import { ImportLocationsDialog } from '@/components/masters/ImportLocationsDialog'
import { WashSymbol } from '@/components/packages/WashCare'
import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * The small lists the mill keeps for itself, on one page, one tab each.
 *
 * Each would otherwise be a Masters menu entry of its own for a handful of
 * values. Return reasons, and since 2 Dec 2026 what a style is picked out by:
 * garment type, collar, sleeve and fit, which the style form offers as
 * dropdowns. Renaming one of those renames it on the styles that have it;
 * switching one off only stops it being offered. Since 5 Dec 2026 also wash
 * care, each with the symbol the retail tag prints for it, or none.
 */

interface DropdownValue {
  id: string
  list: string
  label: string
  behavesAs: string | null
  isActive: boolean
}

interface ListDef {
  key: string
  label: string
  /** One of them, for "New …" and the column heading. */
  entity: string
  note: string
  fields: FormField[]
  /** A list the styles use: offers "Add values already used on styles". */
  styles?: boolean
  /** The tile's icon and its one line: where the list is offered. */
  icon: LucideIcon
  hint: string
}

const LISTS: ListDef[] = [
  {
    key: 'RETURN_REASON',
    label: 'Return reasons',
    entity: 'Return reason',
    note: 'Offered on the return challan and the quality check. Material returned, Material damaged, Rejected on quality and Wrong material sent are always there; add your own here, or with "+ Add new" in those dropdowns.',
    fields: returnReasonFields,
    icon: Undo2,
    hint: 'Return challan and QC',
  },
  {
    key: 'GARMENT_TYPE',
    label: 'Garment types',
    entity: 'Garment type',
    note: 'Offered as Garment Type on the style form. The short code goes into new style codes (LDCM-SH-2706); codes already given never change. Renaming one renames it on its styles.',
    fields: styleListFields('GARMENT_TYPE', 'Garment type', 'Kurta'),
    styles: true,
    icon: Shirt,
    hint: 'Style form · gives the style code',
  },
  {
    key: 'COLLAR_TYPE',
    label: 'Collar types',
    entity: 'Collar type',
    note: 'Offered as Collar Type on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('COLLAR_TYPE', 'Collar type', 'Cutaway'),
    styles: true,
    icon: Scissors,
    hint: 'Style form · construction',
  },
  {
    key: 'SLEEVE_TYPE',
    label: 'Sleeve types',
    entity: 'Sleeve type',
    note: 'Offered as Sleeve Type on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('SLEEVE_TYPE', 'Sleeve type', 'Full sleeve'),
    styles: true,
    icon: Ruler,
    hint: 'Style form · construction',
  },
  {
    key: 'FIT',
    label: 'Fits',
    entity: 'Fit',
    note: 'Offered as Fit on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('FIT', 'Fit', 'Slim'),
    styles: true,
    icon: Maximize2,
    hint: 'Style form · construction',
  },
  {
    key: 'WASH_CARE',
    label: 'Wash care',
    entity: 'Wash care',
    note: 'Ticked on the style form and printed on the retail tag. Renaming one, or changing its symbol, changes it on its styles; one a style has cannot be deleted, only switched off.',
    fields: washCareFields,
    icon: WashingMachine,
    hint: 'Style form · retail tag',
  },
  {
    key: 'CITY',
    label: 'Cities',
    entity: 'City',
    note: 'Offered as City on the supplier, customer and agent forms, so it is picked, not typed afresh each time. Add your own here, or with "+ Add new" in those dropdowns.',
    fields: locationListFields('CITY', 'City', 'Mumbai'),
    icon: MapPin,
    hint: 'Supplier, customer, agent forms',
  },
  {
    key: 'STATE',
    label: 'States',
    entity: 'State',
    note: 'Offered as State on the supplier, customer and agent forms. Every GST state and union territory is here to start; add your own only for somewhere outside India.',
    fields: locationListFields('STATE', 'State', 'Maharashtra'),
    icon: Landmark,
    hint: 'Supplier, customer, agent forms',
  },
  {
    key: 'OVERHEAD',
    label: 'Overheads',
    entity: 'Overhead',
    note: 'Offered as the overhead on a BOM\'s Costing: electricity, rent, transport and the like. Add your own here, or with "+ Add new" in that dropdown.',
    fields: overheadListFields,
    icon: Factory,
    hint: 'BOM costing',
  },
]

const worksLike = (code: string | null) => RETURN_REASON_TYPES.find((t) => t.value === code)?.label ?? '—'

const columnsFor = (l: ListDef): Column<DropdownValue>[] => [
  // Wash care: the symbol it prints, on white as on the tag, before its name.
  ...(l.key === 'WASH_CARE'
    ? [
        {
          key: 'behavesAs',
          header: 'Symbol',
          render: (r: DropdownValue) =>
            r.behavesAs ? (
              <span className="inline-block rounded bg-white p-0.5 align-middle">
                <WashSymbol symbol={r.behavesAs} size="22px" />
              </span>
            ) : (
              <span className="text-muted-foreground text-xs">No symbol — prints the words</span>
            ),
        },
      ]
    : []),
  {
    key: 'label',
    header: l.key === 'RETURN_REASON' ? 'Reason' : l.entity,
    sortable: true,
    render: (r) => <span className="text-foreground font-medium">{r.label}</span>,
  },
  ...(l.key === 'RETURN_REASON'
    ? [{ key: 'behavesAs', header: 'Works like', render: (r: DropdownValue) => <span className="text-muted-foreground">{worksLike(r.behavesAs)}</span> }]
    : l.key === 'GARMENT_TYPE'
      ? [{ key: 'behavesAs', header: 'Short code', render: (r: DropdownValue) => <span className="font-mono text-xs">{r.behavesAs ?? '—'}</span> }]
      : l.key === 'CITY'
        ? [{ key: 'behavesAs', header: 'PIN Code', render: (r: DropdownValue) => <span className="font-mono text-xs">{r.behavesAs ?? '—'}</span> }]
        : l.key === 'STATE'
          ? [{ key: 'behavesAs', header: 'GST Code', render: (r: DropdownValue) => <span className="font-mono text-xs">{r.behavesAs ?? '—'}</span> }]
          : []),
  { key: 'isActive', header: 'Status', render: (r) => <ActiveBadge isActive={r.isActive} /> },
]

export default function DropdownListsPage() {
  const [tab, setTab] = useState(LISTS[0].key)
  const [refreshKey, setRefreshKey] = useState(0)
  // How many switched-on values each list has, for its tile.
  const [counts, setCounts] = useState<Record<string, number>>({})
  const list = LISTS.find((l) => l.key === tab) ?? LISTS[0]
  // Cities and States come in from a sheet too (21 Dec 2026); the other lists are short enough to type.
  const importable = list.key === 'CITY' || list.key === 'STATE' ? list.key : null
  const [importing, setImporting] = useState<'CITY' | 'STATE' | null>(null)

  const loadCounts = useCallback(async () => {
    const pairs = await Promise.all(
      LISTS.map(async (l) => {
        try {
          const r = await api.get<{ pagination: { total: number } }>(`/masters/dropdown-values?list=${l.key}&active=true&limit=1`, { fresh: true })
          return [l.key, r.pagination.total] as const
        } catch {
          return [l.key, -1] as const
        }
      }),
    )
    setCounts(Object.fromEntries(pairs.filter(([, n]) => n >= 0)))
  }, [])
  useEffect(() => {
    void loadCounts()
  }, [loadCounts, refreshKey])

  // One tile per list, as on Parameters; the list picked shows below them.
  const tiles = (
    <div className="glass-card space-y-4 p-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="tablist" aria-label="Lists">
        {LISTS.map((l) => {
          const on = l.key === tab
          const Icon = l.icon
          return (
            <button
              key={l.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(l.key)}
              className={cn(
                'flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors',
                on ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary',
              )}
            >
              <span className={cn('rounded-lg p-2', on ? 'bg-primary/15 text-primary' : 'bg-secondary text-muted-foreground')}>
                <Icon size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('block text-sm font-semibold', on ? 'text-primary' : 'text-foreground')}>{l.label}</span>
                <span className="text-muted-foreground block truncate text-xs">{l.hint}</span>
              </span>
              <span className={cn('text-lg font-semibold tabular-nums', on ? 'text-primary' : 'text-foreground')} title="Values switched on">
                {counts[l.key] ?? '…'}
              </span>
            </button>
          )
        })}
      </div>
      <p className="text-muted-foreground text-xs">{list.note}</p>
      {list.styles && (
        <UsedOnStyles key={`used-${list.key}`} list={list.key} plural={list.label.toLowerCase()} onAdded={() => setRefreshKey((k) => k + 1)} />
      )}
    </div>
  )

  // A short list of a few columns: centred at a set width, as Parameters is.
  return (
    <div className="mx-auto w-full max-w-5xl">
      <MasterTable<DropdownValue>
        key={`table-${list.key}`}
        title="Dropdown Lists"
        entityName={list.entity}
        resource="dropdown-values"
        columns={columnsFor(list)}
        filters={{ list: list.key }}
        formFields={list.fields}
        formColumns={list.key === 'RETURN_REASON' ? 4 : 3}
        defaultSort="label"
        refreshKey={refreshKey}
        onChanged={() => void loadCounts()}
        subHeader={tiles}
        actions={
          importable && (
            <button type="button" className="btn-secondary" onClick={() => setImporting(importable)}>
              <FileSpreadsheet size={16} /> Import
            </button>
          )
        }
        searchPlaceholder={`Search ${list.label.toLowerCase()}...`}
        emptyMessage={
          list.key === 'RETURN_REASON'
            ? 'None of your own yet. The four built-in reasons are always offered; add one here when they are not specific enough.'
            : `No ${list.label.toLowerCase()} yet. Add them here, or bring in the ones your styles already use.`
        }
      />
      {importing && <ImportLocationsDialog list={importing} onClose={() => setImporting(null)} onImported={() => setRefreshKey((k) => k + 1)} />}
    </div>
  )
}

interface Missing {
  label: string
  styles: number
  spellings: string[]
  code?: string
}

/**
 * "Add values already used on styles": first a look at the words the styles
 * have that this list does not, then — only on a press — added to the list.
 */
function UsedOnStyles({ list, plural, onAdded }: { list: string; plural: string; onAdded: () => void }) {
  const [missing, setMissing] = useState<Missing[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const mayAdd = can('masters', 'create')

  const look = async () => {
    setBusy(true)
    setProblem(null)
    setMessage(null)
    try {
      const r = await api.get<{ data: { missing: Missing[] } }>(`/masters/dropdown-values/used-on-styles?list=${list}`, { fresh: true })
      setMissing(r.data.missing)
    } catch (err) {
      setProblem(apiErrorMessage(err, 'Could not read the styles. Is the API running?'))
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    if (!missing?.length) return
    setBusy(true)
    setProblem(null)
    try {
      const r = await api.post<{ message: string }>('/masters/dropdown-values/used-on-styles', { list, labels: missing.map((m) => m.label) })
      setMessage(r.message)
      setMissing(null)
      onAdded()
    } catch (err) {
      setProblem(apiErrorMessage(err, 'Could not add them.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-border space-y-2 border-t pt-3" data-testid="used-on-styles">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={look} disabled={busy}>
          {busy && !missing ? <Loader2 size={14} className="animate-spin" /> : <ListPlus size={14} />}
          Add values already used on styles
        </button>
        <span className="text-muted-foreground text-xs">Shows what would be added first. Nothing changes until you press Add.</span>
      </div>
      {problem && <p className="text-xs text-red-400">{problem}</p>}
      {message && <p className="text-xs text-emerald-500">{message}</p>}
      {missing && (
        <div className="border-border rounded-lg border p-3">
          <div className="flex items-start justify-between gap-2">
            <p className="text-foreground text-sm font-medium">
              {missing.length
                ? `${missing.length} used on styles but not in ${plural}:`
                : `Every value the styles use is already in ${plural}.`}
            </p>
            <button type="button" className="btn-ghost p-1" aria-label="Close" onClick={() => setMissing(null)}>
              <X size={14} />
            </button>
          </div>
          {missing.length > 0 && (
            <>
              <ul className="mt-2 space-y-0.5 text-xs">
                {missing.map((m) => (
                  <li key={m.label} className="text-muted-foreground">
                    <span className="text-foreground font-medium">{m.label}</span>
                    {m.code ? <span className="font-mono"> · {m.code}</span> : null} — on {m.styles} {m.styles === 1 ? 'style' : 'styles'}
                    {m.spellings.length > 1 ? ` (also spelt ${m.spellings.slice(1).map((x) => `"${x}"`).join(', ')})` : ''}
                  </li>
                ))}
              </ul>
              {mayAdd && (
                <button type="button" className="btn-primary mt-3 h-8 px-3 text-xs" onClick={add} disabled={busy}>
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <ListPlus size={14} />}
                  Add {missing.length} to {plural}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
