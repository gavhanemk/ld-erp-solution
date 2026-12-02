'use client'

import { useState } from 'react'
import { ListPlus, Loader2, X } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import { RETURN_REASON_TYPES, returnReasonFields } from '@/components/purchase/returnReasons'
import { styleListFields } from '@/components/masters/styleFormFields'
import type { FormField } from '@/components/masters/MasterFormDialog'

/**
 * The small lists the mill keeps for itself, on one page, one tab each.
 *
 * Each would otherwise be a Masters menu entry of its own for a handful of
 * values. Return reasons, and since 2 Dec 2026 what a style is picked out by:
 * garment type, collar, sleeve and fit, which the style form offers as
 * dropdowns. Renaming one of those renames it on the styles that have it;
 * switching one off only stops it being offered.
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
}

const LISTS: ListDef[] = [
  {
    key: 'RETURN_REASON',
    label: 'Return reasons',
    entity: 'Return reason',
    note: 'Offered on the return challan and the quality check. Material returned, Material damaged, Rejected on quality and Wrong material sent are always there; add your own here, or with "+ Add new" in those dropdowns.',
    fields: returnReasonFields,
  },
  {
    key: 'GARMENT_TYPE',
    label: 'Garment types',
    entity: 'Garment type',
    note: 'Offered as Garment Type on the style form. The short code goes into new style codes (LD-SH-2606); codes already given never change. Renaming one renames it on its styles.',
    fields: styleListFields('GARMENT_TYPE', 'Garment type', 'Kurta'),
    styles: true,
  },
  {
    key: 'COLLAR_TYPE',
    label: 'Collar types',
    entity: 'Collar type',
    note: 'Offered as Collar Type on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('COLLAR_TYPE', 'Collar type', 'Cutaway'),
    styles: true,
  },
  {
    key: 'SLEEVE_TYPE',
    label: 'Sleeve types',
    entity: 'Sleeve type',
    note: 'Offered as Sleeve Type on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('SLEEVE_TYPE', 'Sleeve type', 'Full sleeve'),
    styles: true,
  },
  {
    key: 'FIT',
    label: 'Fits',
    entity: 'Fit',
    note: 'Offered as Fit on the style form. Renaming one renames it on its styles; switching one off only stops it being offered.',
    fields: styleListFields('FIT', 'Fit', 'Slim'),
    styles: true,
  },
]

const worksLike = (code: string | null) => RETURN_REASON_TYPES.find((t) => t.value === code)?.label ?? '—'

const columnsFor = (l: ListDef): Column<DropdownValue>[] => [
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
      : []),
  { key: 'isActive', header: 'Status', render: (r) => <ActiveBadge isActive={r.isActive} /> },
]

export default function DropdownListsPage() {
  const [tab, setTab] = useState(LISTS[0].key)
  const [refreshKey, setRefreshKey] = useState(0)
  const list = LISTS.find((l) => l.key === tab) ?? LISTS[0]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Lists">
        {LISTS.map((l) => (
          <button
            key={l.key}
            type="button"
            role="tab"
            aria-selected={l.key === tab}
            onClick={() => setTab(l.key)}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              l.key === tab
                ? 'border-primary/30 bg-primary/10 text-primary'
                : 'border-border text-muted-foreground hover:text-foreground'
            }`}
          >
            {l.label}
          </button>
        ))}
        <p className="text-muted-foreground basis-full text-xs">{list.note}</p>
      </div>

      {list.styles && (
        <UsedOnStyles key={`used-${list.key}`} list={list.key} plural={list.label.toLowerCase()} onAdded={() => setRefreshKey((k) => k + 1)} />
      )}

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
        searchPlaceholder={`Search ${list.label.toLowerCase()}...`}
        emptyMessage={
          list.key === 'RETURN_REASON'
            ? 'None of your own yet. The four built-in reasons are always offered; add one here when they are not specific enough.'
            : `No ${list.label.toLowerCase()} yet. Add them here, or bring in the ones your styles already use.`
        }
      />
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
    <div className="glass-card space-y-2 p-3" data-testid="used-on-styles">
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
