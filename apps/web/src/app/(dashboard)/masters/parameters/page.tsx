'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, Palette, Plus, Ruler, Settings2, SlidersHorizontal } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { ActiveBadge, MasterTable, type Column } from '@/components/masters/MasterTable'
import { MasterFormDialog, type FormField } from '@/components/masters/MasterFormDialog'

/**
 * The Parameter Master (30 Nov 2026): the colours and sizes items come in,
 * kept once and picked from when an item's variants are made — never typed
 * item by item, so "Black" and "black" never become two colours.
 *
 * Each value has a short code that goes into its variants' codes
 * (BUT-005/BK-24L). Which parameters a category's items take is set on Item
 * Categories; the variants themselves are made on each item.
 *
 * Laid out like every other master (1 Dec 2026): one tile per parameter, and
 * its values in the standard list, searched, sorted and edited in the
 * standard form.
 */

interface Parameter {
  id: string
  name: string
  code: string
  isActive: boolean
  categories: Array<{ id: string; name: string }>
  values: Array<{ id: string; isActive: boolean }>
}
interface Value {
  id: string
  parameterId: string
  name: string
  code: string
  sortOrder: number
  isActive: boolean
  /** How many variants carry it. */
  _count?: { items?: number }
}

const ICON: Record<string, typeof Palette> = { COLOUR: Palette, SIZE: Ruler }
const EXAMPLE: Record<string, { name: string; code: string }> = { COLOUR: { name: 'Black', code: 'BK' }, SIZE: { name: '24L', code: '24L' } }

/** Fabric, Buttons & Fasteners and Trims & Accessories */
const listed = (names: string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
/** Four at most, then how many more: "Fabric, Thread, Buttons & Fasteners, Trims & Accessories and 22 more". */
const SHOWN = 4
const listedShort = (names: string[]) => (names.length <= SHOWN ? listed(names) : `${names.slice(0, SHOWN).join(', ')} and ${names.length - SHOWN} more`)

const parameterFields: FormField[] = [
  { name: 'name', label: 'Name', required: true, placeholder: 'Width', help: 'What items come in: Width, GSM, Count' },
  {
    name: 'code',
    label: 'Code',
    required: true,
    uppercase: true,
    placeholder: 'WIDTH',
    help: 'Letters and numbers, one word',
  },
]

function valueFields(open: Parameter, parameters: Parameter[]): FormField[] {
  const eg = EXAMPLE[open.code] ?? { name: '58 inch', code: '58' }
  return [
    {
      name: 'parameterId',
      label: 'Parameter',
      type: 'select',
      required: true,
      options: parameters.map((p) => ({ value: p.id, label: p.name })),
      valueForNew: open.id,
      help: 'The list it belongs to',
    },
    {
      name: 'name',
      label: `${open.name} Name`,
      required: true,
      placeholder: eg.name,
      help: 'As it reads on items, orders and stickers',
    },
    // Optional (the owner, 1 Dec 2026): left empty, the server makes one from the name.
    {
      name: 'code',
      label: 'Short Code',
      uppercase: true,
      placeholder: eg.code,
      help: `Left empty, made from the name (Sky Blue → SB). Goes into each variant's code: BUT-005/${eg.code}`,
    },
    {
      name: 'sortOrder',
      label: 'Order in Lists',
      type: 'number',
      placeholder: '10',
      help: 'Smaller comes first. Left empty, it goes last',
    },
    {
      name: 'isActive',
      label: 'Active',
      type: 'checkbox',
      placeholder: "Offered when an item's colours and sizes are ticked",
    },
  ]
}

/*
 * Set widths for the short columns (the owner, 1 Dec 2026: "too much space
 * left between columns"): the code, order and status sit together after the
 * name, which takes the room that is over, as on Units of Measure.
 */
function columnsFor(open: Parameter): Column<Value>[] {
  return [
    { key: 'name', header: open.name, sortable: true, className: 'font-medium' },
    {
      key: 'code',
      header: 'Short Code',
      sortable: true,
      width: 160,
      render: (v) => <span className="bg-secondary border-border rounded border px-1.5 py-0.5 font-mono text-xs">{v.code}</span>,
    },
    { key: 'sortOrder', header: 'Order', sortable: true, align: 'right', width: 110, render: (v) => <span className="text-muted-foreground tabular-nums">{v.sortOrder}</span> },
    // No count of the variants carrying it (the owner, 1 Dec 2026): the form has nothing to set it,
    // so it only confused. Deleting one still says how many variants keep it.
    { key: 'isActive', header: 'Status', width: 140, render: (v) => <ActiveBadge isActive={v.isActive} /> },
  ]
}

export default function ParametersPage() {
  const [parameters, setParameters] = useState<Parameter[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    try {
      // A switched-off parameter is no longer offered on items, so it has no tile either.
      const on = (await api.get<{ data: Parameter[] }>('/masters/parameters')).data.filter((p) => p.isActive)
      setParameters(on)
      setOpenId((id) => (id && on.some((p) => p.id === id) ? id : (on[0]?.id ?? null)))
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the parameters. Is the API running?')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const open = parameters.find((p) => p.id === openId) ?? null
  const fields = useMemo(() => (open ? valueFields(open, parameters) : []), [open, parameters])
  const columns = useMemo(() => (open ? columnsFor(open) : []), [open])
  const filters = useMemo(() => ({ parameterId: openId ?? '' }), [openId])

  if (!open) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-5">
        <div className="page-header">
          <h1 className="page-title">Parameters</h1>
        </div>
        {error ? (
          <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3" role="alert">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
            <p className="text-sm text-red-400">{error}</p>
          </div>
        ) : (
          <div className="glass-card text-muted-foreground p-6 text-sm">Loading…</div>
        )}
      </div>
    )
  }

  const tiles = (
    <div className="glass-card space-y-4 p-4">
      {/* One tile per parameter: Colour, Size, and any added. */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="tablist" aria-label="Parameters">
        {parameters.map((p) => {
          const Icon = ICON[p.code] ?? SlidersHorizontal
          const on = p.id === openId
          const names = p.categories.map((c) => c.name)
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setOpenId(p.id)}
              className={cn(
                'flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors',
                on ? 'border-primary bg-primary/10' : 'border-border hover:bg-secondary',
              )}
            >
              <span className={cn('rounded-lg p-2', on ? 'bg-primary/15 text-primary' : 'bg-secondary text-muted-foreground')}>
                <Icon size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn('block text-sm font-semibold', on ? 'text-primary' : 'text-foreground')}>{p.name}</span>
                <span className="text-muted-foreground block truncate text-xs" title={names.join(', ')}>
                  {names.length ? names.join(', ') : 'Not on any category yet'}
                </span>
              </span>
              <span className={cn('text-lg font-semibold tabular-nums', on ? 'text-primary' : 'text-foreground')} title="Active values">
                {p.values.filter((v) => v.isActive).length}
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* The categories named short; every one of them in the tooltip. */}
        <p className="text-muted-foreground min-w-0 flex-1 text-xs" title={open.categories.length > SHOWN ? listed(open.categories.map((c) => c.name)) : undefined}>
          {/* One shared list, not one per category (the owner, 1 Dec 2026). */}
          {`One list for every category: each category set to use ${open.name.toLowerCase()} picks from it (set on Item Categories). `}
          {open.categories.length
            ? `${open.name} is ticked on ${listedShort(open.categories.map((c) => c.name))}. `
            : `No category uses ${open.name.toLowerCase()} yet. `}
          A value on variants is switched off, never deleted, so the variants keep it.
        </p>
        {can('masters', 'create') && (
          <button type="button" onClick={() => setAdding(true)} className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs">
            <Plus size={13} /> Add a parameter
          </button>
        )}
        <Link
          href="/masters/item-categories?group=raw"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
          title="Choose which categories come in which parameters"
        >
          <Settings2 size={13} /> Set on categories
        </Link>
      </div>
    </div>
  )

  // A short list of a few columns: centred at a set width, not stretched across a wide screen (the owner, 1 Dec 2026).
  return (
    <div className="mx-auto w-full max-w-5xl">
      <MasterTable<Value>
        title="Parameters"
        entityName={open.name}
        resource="parameter-values"
        columns={columns}
        filters={filters}
        formFields={fields}
        formColumns={4}
        allowDelete
        deleteRefusedHint="Switch it off instead: it is no longer offered, and the variants made with it keep it."
        defaultSort="sortOrder"
        searchPlaceholder={`Search ${open.name.toLowerCase()} or code...`}
        emptyMessage={`No ${open.name.toLowerCase()} values yet. Add the first with New ${open.name}.`}
        onChanged={() => void load()}
        subHeader={tiles}
        actionsWidth={130}
      />
      <MasterFormDialog
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setAdding(false)
          void load()
        }}
        onCreated={(p: { id: string }) => setOpenId(p.id)}
        resource="parameters"
        fields={parameterFields}
        title="Parameter"
      />
    </div>
  )
}
