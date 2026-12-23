'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  Plus,
  RefreshCw,
  AlertCircle,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Layers,
  Search,
  Ban,
  Copy,
  CheckCircle2,
  Pencil,
  X,
  Loader2,
  Equal,
  PencilLine,
  Archive,
  Trash2,
  RotateCcw,
  Printer,
  Split,
} from 'lucide-react'
import { api, ApiError, can, currentUser, type Paginated } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { cn, formatDate, formatRupees } from '@/lib/utils'
import { useAppSettings } from '@/lib/appSettings'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { BomFormDialog, type Bom } from '@/components/masters/BomFormDialog'
import { BomSeparateDialog } from '@/components/masters/BomSeparateDialog'
import { nextBomVersion } from '@/components/masters/bomVersion'
import { BomDetail } from '@/components/masters/BomDetail'
import { BomReviewDialog } from '@/components/masters/BomReviewDialog'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { KpiTile, TONE } from '@/components/dashboard/DashKit'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { FilterMenu, type FilterChoice } from '@/components/masters/FilterMenu'
import { ExportButton } from '@/components/tables/ExportButton'
import { asDate, asNumber, downloadRows, fetchEveryPage, type ExportColumn, type ExportFormat } from '@/lib/export'
import { describeReport, downloadReport, openRegisterPrint } from '@/lib/reportDownload'

/** The six status colours are fixed; a BOM uses three of them. */
const STATUS: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'badge-info' },
  APPROVED: { label: 'Approved', cls: 'badge-success' },
  OBSOLETE: { label: 'Obsolete', cls: 'badge-neutral' },
}

/** What a status means for using the BOM, beside its badge. */
const MEANS: Record<string, string> = {
  APPROVED: 'In use',
  DRAFT: 'Not in use yet',
  OBSOLETE: 'Not in use',
}

/** What the list shows: what is in use and on the way, one status, or everything. */
type View = 'live' | 'APPROVED' | 'DRAFT' | 'OBSOLETE' | 'all'
const VIEW_STATUS: Record<View, string> = { live: 'DRAFT,APPROVED', APPROVED: 'APPROVED', DRAFT: 'DRAFT', OBSOLETE: 'OBSOLETE', all: '' }

/** The dropdowns over the list: the main things a BOM is about. */
type Facet = 'styles' | 'colours' | 'brands' | 'items' | 'priced'
const FACETS: Array<{ key: Facet; label: string }> = [
  { key: 'styles', label: 'Style' },
  { key: 'colours', label: 'Colour' },
  { key: 'brands', label: 'Brand' },
  { key: 'items', label: 'Item used' },
  { key: 'priced', label: 'Price' },
]
const NO_PICKS: Record<Facet, string[]> = { styles: [], colours: [], brands: [], items: [], priced: [] }

const num = (v: unknown) => Number(v ?? 0)

/** Every colour a BOM is for (8 Dec 2026: one BOM may cover several); its one colour on a BOM from before. */
const coloursOf = (bom: Bom) => (bom.colors?.length ? bom.colors : bom.color ? [bom.color] : [])

/** "LD-SH-2601 in Dusty Blue v1.0" — the colours are part of which BOM it is. */
const bomLabel = (bom: Bom) =>
  `${bom.style?.code}${coloursOf(bom).length ? ` in ${coloursOf(bom).join(', ')}` : ''} v${bom.version}`

/**
 * Quantities to four places at most — the precision a BOM stores — and never
 * fewer than two, so a column of them lines up on the decimal point.
 */
const qty = (v: unknown) =>
  Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

const percent = (v: unknown) =>
  `${Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`

/*
 * Cells for the tables in an expanded BOM. The same header type and row dividers
 * as .data-table, with tighter cells: its reading-table padding does not leave
 * ten columns room to line up.
 */
const th = 'px-3 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground'
const td = 'px-3 py-2.5 align-middle'
const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground'

export default function BomPage() {
  const { rowsPerPage } = useAppSettings()

  const [boms, setBoms] = useState<Bom[] | null>(null)
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, pages: 1 })
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  // Retired BOMs are kept for the record, out of the way until asked for.
  const [view, setView] = useState<View>('live')
  const [page, setPage] = useState(1)
  /** What each dropdown has picked, and what each offers (with how many BOMs a choice leaves). */
  const [picked, setPicked] = useState<Record<Facet, string[]>>(NO_PICKS)
  const [facets, setFacets] = useState<Record<Facet, FilterChoice[]> | null>(null)
  /** How many BOMs are approved, drafts and retired, over the whole list. */
  const [counts, setCounts] = useState<{ APPROVED: number; DRAFT: number; OBSOLETE: number } | null>(null)

  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<Bom | null>(null)
  const [copying, setCopying] = useState<Bom | null>(null)
  /** A draft being looked over before it is approved. */
  const [reviewing, setReviewing] = useState<Bom | null>(null)
  /** A BOM some of whose colours get a BOM of their own: the colours being picked (23 Dec 2026). */
  const [separatingFrom, setSeparatingFrom] = useState<Bom | null>(null)
  /** The new BOM for them, its copy window opened on the BOM they come from. */
  const [separate, setSeparate] = useState<{ styleId: string; colours: string[]; fromId: string; fromVersion: string } | null>(null)
  const maySeparate = can('masters', 'create')
  // A BOM's colours: its own, or its style's for one made for every colour.
  const separableColours = (bom: Bom) => (coloursOf(bom).length ? coloursOf(bom) : (bom.style?.colors ?? []))
  const startSeparate = (from: Bom, colours: string[]) =>
    setSeparate({ styleId: from.styleId, colours, fromId: from.id, fromVersion: from.version })

  // The same 350ms the master screens use, so typing does not fire a request
  // per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])
  // A message about what was just done goes by itself after a while.
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 12_000)
    return () => clearTimeout(t)
  }, [notice])

  useEffect(() => {
    setPage(1)
  }, [debounced, view, picked])

  // Costs, margins and the BOM Register: "See costs & margins" in Role access.
  const canCost = can('masters.costing', 'view')

  /** The search, status and dropdowns as the list asks for them: the export and the report ask the same. */
  const filterParams = useCallback(() => {
    const params = new URLSearchParams()
    if (debounced) params.set('q', debounced)
    if (VIEW_STATUS[view]) params.set('status', VIEW_STATUS[view])
    for (const f of FACETS) if (picked[f.key].length) params.set(f.key, picked[f.key].join(','))
    return params
  }, [debounced, view, picked])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      // A style's BOMs together, colour by colour, newest first.
      const params = new URLSearchParams({ page: String(page), limit: String(rowsPerPage), sort: 'style', order: 'asc' })
      for (const [k, v] of filterParams()) params.set(k, v)
      // The dropdowns' choices for the same search, status and picks.
      const facetParams = new URLSearchParams(params)
      for (const k of ['page', 'limit', 'sort', 'order']) facetParams.delete(k)

      const count = (st: string) => api.get<Paginated<Bom>>(`/masters/bom?status=${st}&limit=1`).then((r) => r.pagination.total)
      const [res, approved, draft, retired, choices] = await Promise.all([
        api.get<Paginated<Bom>>(`/masters/bom?${params.toString()}`),
        count('APPROVED'),
        count('DRAFT'),
        count('OBSOLETE'),
        api.get<{ data: Record<Facet, FilterChoice[]> }>(`/masters/bom/facets?${facetParams.toString()}`).then((r) => r.data),
      ])
      setFacets(choices)
      setBoms(res.data)
      setPagination(res.pagination)
      setCounts({ APPROVED: approved, DRAFT: draft, OBSOLETE: retired })
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?',
      )
      setBoms(null)
    } finally {
      setLoading(false)
    }
  }, [page, rowsPerPage, filterParams])

  useEffect(() => {
    void load()
  }, [load])

  /** The BOM Register's filters: the list's, with "In use and drafts" its default and "all" said out loud. */
  const reportParams = () => {
    const out = Object.fromEntries(filterParams()) as Record<string, string>
    if (view === 'live') delete out.status
    else if (view === 'all') out.status = 'all'
    return out
  }

  /** The list as it is on screen, every page of it, as a spreadsheet. */
  const exportList = async (format: ExportFormat) => {
    setError(null)
    try {
      const base = filterParams()
      base.set('sort', 'style')
      base.set('order', 'asc')
      const { rows, total, truncated } = await fetchEveryPage<Bom>((pg) => {
        const q = new URLSearchParams(base)
        q.set('page', String(pg))
        q.set('limit', '200')
        return `/masters/bom?${q}`
      })
      if (!rows.length) {
        setNotice('Nothing to export — no BOM matches these filters.')
        return
      }
      const costOf = (b: Bom) => (b.costPerPiece != null ? num(b.costPerPiece) : num(b.totalCost) + num(b.labourCost) + num(b.jobWorkCost) + num(b.overheadCost))
      const columns: ExportColumn<Bom>[] = [
        { header: 'Style Code', value: (b) => b.style?.code ?? '' },
        { header: 'Style Name', value: (b) => b.style?.name ?? '' },
        { header: 'Brand', value: (b) => b.style?.brand?.name ?? '' },
        { header: 'Colours', value: (b) => coloursOf(b).join(', ') || 'All colours' },
        { header: 'Status', value: (b) => STATUS[b.status]?.label ?? b.status },
        { header: 'Base Size', value: (b) => b.baseSize?.label ?? '' },
        { header: 'Routing', value: (b) => (b.routing ? `${b.routing.code} — ${b.routing.name}` : '') },
        { header: 'Components', value: (b) => b.lines?.length ?? 0 },
        { header: 'Material / Pc', value: (b) => asNumber(b.totalCost as string | number | null) },
        ...(canCost
          ? ([
              { header: 'Labour / Pc', value: (b) => asNumber(b.labourCost ?? null) },
              { header: 'Job Work / Pc', value: (b) => asNumber(b.jobWorkCost ?? null) },
              { header: 'Overhead / Pc', value: (b) => asNumber(b.overheadCost ?? null) },
              { header: 'Cost / Pc', value: (b) => costOf(b) },
              { header: 'Selling Price', value: (b) => asNumber(b.sellingPrice ?? null) },
              { header: 'Margin %', value: (b) => asNumber(b.marginPercent ?? null) },
            ] as ExportColumn<Bom>[])
          : []),
        { header: 'Approved By', value: (b) => b.approvedBy?.name ?? '' },
        { header: 'Approved On', value: (b) => asDate(b.approvedAt) },
        { header: 'Note', value: (b) => b.notes ?? '' },
      ]
      await downloadRows({ rows, columns, name: 'bill-of-materials', sheet: 'Bill of Materials', format })
      setNotice(truncated ? `Exported the first ${rows.length} of ${total} BOMs. Narrow the filters for the rest.` : `Exported ${rows.length} ${rows.length === 1 ? 'BOM' : 'BOMs'}.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the export.')
    }
  }

  /** The BOM Register: every BOM listed with every line, Summary and Data. */
  const exportReport = async () => {
    setError(null)
    try {
      setNotice(describeReport(await downloadReport('bom-register', 'xlsx', reportParams())))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The report could not be built.')
    }
  }

  const act = async (run: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = (await run()) as { message?: string }
      if (res?.message) setNotice(res.message)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save. Is the API running?')
    } finally {
      setBusy(false)
    }
  }

  // Approving goes through the review: what it changes, and the whole BOM, first.
  const approve = (bom: Bom) => setReviewing(bom)

  const copy = (bom: Bom) => setCopying(bom)

  const retire = (bom: Bom) => {
    const label = bomLabel(bom)
    if (
      !confirm(
        `Make ${label} obsolete?\n\nIt stays on past orders and costings, and is not offered on new ones. To use it again later, choose Restore as new version.`,
      )
    )
      return
    void act(() => api.delete(`/masters/bom/${bom.id}`))
  }

  // An obsolete BOM comes back only as a new draft version, copied from it, to check and approve again.
  const mayRestore = can('masters', 'create')
  const restore = (bom: Bom) => {
    const label = bomLabel(bom)
    if (!confirm(`Restore ${label} as a new version?\n\nA new draft is made from it, to check and approve. The obsolete one stays as it was, for the record.`)) return
    void act(async () => {
      const res = await api.post<{ data: Bom; message?: string }>(`/masters/bom/${bom.id}/copy`, { version: await nextBomVersion(bom) })
      setEditing(res.data)
      setDialogOpen(true)
      return { message: `Restored as ${bomLabel(res.data)}, a draft. Check it and approve it to use it.` }
    })
  }

  // Delete for good: an Admin's or Super Admin's, and only a BOM nothing uses (the server checks and says what does).
  const mayDeleteForGood = can('masters', 'delete') && isAdminRole(currentUser()?.role)
  const removeBom = (bom: Bom) => {
    const label = bomLabel(bom)
    if (!confirm(`Delete ${label} for good?\n\nIts lines go with it. A BOM an order or MO uses can't be deleted — make it obsolete instead.`)) return
    void act(() => api.delete(`/masters/bom/${bom.id}?permanent=true`))
  }

  const empty = !error && boms && boms.length === 0
  // Cost per piece and selling price: for those with "See costs & margins" (Role access).
  const COLS = canCost ? 9 : 7
  /** The picks as chips under the dropdowns, each with its own ×. */
  const chips = FACETS.flatMap((f) =>
    picked[f.key].map((v) => ({ key: f.key, value: v, text: `${f.label}: ${facets?.[f.key]?.find((c) => c.value === v)?.label ?? '…'}` })),
  )
  const narrowed = chips.length > 0 || !!debounced
  const clearAll = () => {
    setPicked(NO_PICKS)
    setSearch('')
  }
  /** A tile filters the list to its BOMs; pressed again, back to what is in use. */
  const pick = (v: View) => setView((cur) => (cur === v ? 'live' : v))

  // The page's BOMs under their style, each style where its first BOM falls.
  const styleOf = (b: Bom) => b.styleId ?? b.style?.code ?? b.id
  const rows = boms ?? []
  const perStyle = new Map<string, Bom[]>()
  for (const b of rows) {
    const k = styleOf(b)
    if (!perStyle.has(k)) perStyle.set(k, [])
    perStyle.get(k)!.push(b)
  }

  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title">Bill of Materials</h1>
          <p className="page-subtitle">
            What goes into one piece of each style and colour, and what it costs. The approved BOM is the one orders use.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ExportButton
            onExport={exportList}
            onReport={canCost ? exportReport : undefined}
            reportLabel="BOM Register (.xlsx)"
            reportHint="Summary, costing per BOM, and every BOM's materials"
            onPdf={canCost ? () => openRegisterPrint('bom-register', reportParams()) : undefined}
            disabled={loading}
          />
          <button onClick={() => void load()} className="btn-secondary" disabled={busy}>
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            className="btn-primary"
            disabled={busy}
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
            data-hotkey="new"
            aria-keyshortcuts="Alt+N"
          >
            <Plus size={16} />
            New BOM
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <KpiTile
          icon={CheckCircle2}
          tone={TONE.emerald}
          label="Approved"
          value={counts ? String(counts.APPROVED) : '…'}
          sub={view === 'APPROVED' ? 'showing only these · click to show all' : 'in use: orders and MOs take these'}
          onClick={() => pick('APPROVED')}
          active={view === 'APPROVED'}
          compact
        />
        <KpiTile
          icon={PencilLine}
          tone={TONE.amber}
          label="Drafts"
          value={counts ? String(counts.DRAFT) : '…'}
          valueClass={counts?.DRAFT ? 'text-amber-500' : 'text-foreground'}
          sub={view === 'DRAFT' ? 'showing only these · click to show all' : 'to check and approve'}
          onClick={() => pick('DRAFT')}
          active={view === 'DRAFT'}
          compact
        />
        <KpiTile
          icon={Archive}
          tone={TONE.sky}
          label="Obsolete"
          value={counts ? String(counts.OBSOLETE) : '…'}
          sub={view === 'OBSOLETE' ? 'showing only these · click to show all' : 'no longer in use · kept for the record'}
          onClick={() => pick('OBSOLETE')}
          active={view === 'OBSOLETE'}
          compact
        />
      </div>

      <div className="glass-card relative z-20 flex flex-wrap items-center gap-2.5 p-3">
        <div className="flex min-w-60 flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3 py-2">
          <Search size={15} className="text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search style code, style name, colour or version..."
            className="flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            aria-label="Search BOMs"
            data-hotkey="search"
          />
        </div>
        <SmartSelect className="form-input w-auto" value={view} onChange={(e) => setView(e.target.value as View)} aria-label="Show">
          <option value="live">In use and drafts</option>
          <option value="APPROVED">Approved only</option>
          <option value="DRAFT">Drafts only</option>
          <option value="OBSOLETE">Obsolete only</option>
          <option value="all">All, obsolete too</option>
        </SmartSelect>
        {FACETS.map((f) => (
          <FilterMenu
            key={f.key}
            label={f.label}
            choices={facets?.[f.key]}
            selected={picked[f.key]}
            onChange={(next) => setPicked((p) => ({ ...p, [f.key]: next }))}
          />
        ))}
        {/* The count beside the filters; a second row only for the filters picked (22 Dec 2026: the table starts high). */}
        {!chips.length && !narrowed && (
          <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
            {loading && !boms ? 'Loading…' : `${pagination.total} ${pagination.total === 1 ? 'BOM' : 'BOMs'}`}
          </span>
        )}
        <div className={cn('w-full flex-wrap items-center gap-1.5', chips.length || narrowed ? 'flex' : 'hidden')}>
          {chips.map((c) => (
            <button
              key={`${c.key}-${c.value}`}
              type="button"
              onClick={() => setPicked((p) => ({ ...p, [c.key]: p[c.key].filter((v) => v !== c.value) }))}
              className="flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-foreground"
            >
              {c.text} <X size={11} />
            </button>
          ))}
          {narrowed && (
            <button type="button" onClick={clearAll} className="text-xs text-teal-500 hover:underline">
              Clear all
            </button>
          )}
          <span className="ml-auto text-xs text-muted-foreground">
            {loading && !boms ? 'Loading…' : `${pagination.total} ${pagination.total === 1 ? 'BOM' : 'BOMs'}`}
          </span>
        </div>
      </div>

      {/* What just happened, slim, with a close; it goes by itself after a while. */}
      {notice && (
        <div className="flex items-center gap-2.5 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
          <AlertCircle size={15} className="shrink-0 text-primary" />
          <p className="min-w-0 flex-1 text-sm text-foreground">{notice}</p>
          <button type="button" className="btn-ghost h-7 w-7 shrink-0 p-0" aria-label="Close the message" onClick={() => setNotice(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {error && (
        <div className="glass-card flex items-start gap-3 border-red-500/40 p-4">
          <AlertCircle size={18} className="mt-0.5 shrink-0 text-red-400" />
          {/* One error box serves every action on this page (load, save, copy, retire,
              delete...), not just loading the list — a fixed "Could not load" title said
              that even when the list loaded fine and an action was refused for a real
              reason, like a BOM still used by live MOs (the owner, 22 Dec 2026). Each
              message below is already specific enough to stand on its own. */}
          <p className="text-sm font-semibold text-red-400">{error}</p>
        </div>
      )}

      {loading && !boms && <div className="skeleton h-40 w-full rounded-xl" />}

      {empty && (
        <div className="glass-card p-10 text-center">
          <Layers size={22} className="mx-auto mb-3 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">
            {narrowed || view !== 'live' ? 'Nothing matches that' : 'No bills of materials yet'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {narrowed || view !== 'live'
              ? 'Try fewer filters, or show all.'
              : 'Pick a style and list what goes into one piece — fabric, trims, buttons, packing. The cost per garment comes out of it.'}
          </p>
        </div>
      )}

      {rows.length > 0 && (
        <div className={cn('glass-card list-scope overflow-hidden p-0 transition-opacity', loading && 'opacity-60')}>
          <ScrollableTable>
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  {/*
                   * Text first, figures together at the right (23 Dec 2026, the owner: headings left and right in
                   * turn looked untidy). Each heading sits over its figures, as asked on 28 Nov; the count is
                   * centred; figure columns are as wide as their figures (width 1%), the text ones take the rest.
                   */}
                  <th style={{ width: 44 }} />
                  <th className="whitespace-nowrap">Colour · version</th>
                  <th className="whitespace-nowrap">Status</th>
                  <th className="whitespace-nowrap">Approved</th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'center', width: '1%' }}>
                    Components
                  </th>
                  <th className="whitespace-nowrap" style={{ textAlign: 'right', width: '1%' }}>
                    Material / pc
                  </th>
                  {canCost && (
                    <th className="whitespace-nowrap" style={{ textAlign: 'right', width: '1%' }}>
                      Cost / pc
                    </th>
                  )}
                  {canCost && (
                    <th className="whitespace-nowrap" style={{ textAlign: 'right', width: '1%' }}>
                      Selling price
                    </th>
                  )}
                  <th style={{ width: '1%' }} />
                </tr>
              </thead>
              <tbody>
                {rows.map((bom, i) => {
                  const k = styleOf(bom)
                  const head = i === 0 || styleOf(rows[i - 1]) !== k
                  const mine = perStyle.get(k) ?? []
                  const colours = [...new Set(mine.flatMap(coloursOf))]
                  return (
                    <Fragment key={bom.id}>
                      {head && (
                        <tr className="border-t border-t-border bg-secondary/60">
                          <td colSpan={COLS} className="!p-0">
                            <div className="sticky left-0 flex w-[100cqw] flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2">
                              <Layers size={15} className="shrink-0 text-primary" />
                              <span className="font-mono text-sm font-semibold text-primary">{bom.style?.code}</span>
                              <span className="text-sm font-medium text-foreground">{bom.style?.name}</span>
                              {bom.style?.stage === 'DEVELOPMENT' && (
                                <span className="badge-warning" title="A sample's BOM: approved after the sample is handed over">
                                  In sampling
                                </span>
                              )}
                              {/* The BOM's brand is its style's; the VHAGAR mark already says that one. */}
                              {bom.style?.brand && !(bom.style.brandType === 'VHAGAR' && /^vhagar$/i.test(bom.style.brand.name.trim())) && (
                                <span className="text-xs text-muted-foreground">
                                  Brand: <span className="text-foreground">{bom.style.brand.name}</span>
                                </span>
                              )}
                              {bom.style?.brandType === 'VHAGAR' && <span className="vhagar-accent text-xs font-bold">VHAGAR</span>}
                              <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground tabular-nums">
                                {mine.length} {mine.length === 1 ? 'BOM' : 'BOMs'}
                                {colours.length > 0 ? ` · ${colours.length} ${colours.length === 1 ? 'colour' : 'colours'}` : ''}
                              </span>
                            </div>
                          </td>
                        </tr>
                      )}
                      <BomLine
                        bom={bom}
                        first={i === 0}
                        cols={COLS}
                        canCost={canCost}
                        open={expanded === bom.id}
                        busy={busy}
                        onToggle={() => setExpanded(expanded === bom.id ? null : bom.id)}
                        onEdit={() => {
                          setEditing(bom)
                          setDialogOpen(true)
                        }}
                        onApprove={() => approve(bom)}
                        onCopy={() => copy(bom)}
                        onRetire={() => retire(bom)}
                        onRestore={mayRestore ? () => restore(bom) : undefined}
                        onDelete={mayDeleteForGood ? () => removeBom(bom) : undefined}
                        onSeparate={maySeparate && bom.status !== 'OBSOLETE' && separableColours(bom).length > 1 ? () => setSeparatingFrom(bom) : undefined}
                      />
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </ScrollableTable>
        </div>
      )}

      {pagination.pages > 1 && (
        <div className="glass-card p-4 flex items-center justify-between">
          <p className="text-xs text-muted-foreground">
            Page {pagination.page} of {pagination.pages}
          </p>
          <div className="flex items-center gap-2">
            <button
              className="btn-ghost"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft size={16} />
              Previous
            </button>
            <button
              className="btn-ghost"
              disabled={page >= pagination.pages || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      <BomFormDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSaved={(message) => {
          if (message) setNotice(message)
          void load()
        }}
        record={editing}
        // From a saved BOM: this window closes and a new one opens for the colours picked.
        onSeparate={(from, colours) => {
          setDialogOpen(false)
          setEditing(null)
          startSeparate(from, colours)
        }}
      />

      {separatingFrom && (
        <BomSeparateDialog
          bom={separatingFrom}
          colours={separableColours(separatingFrom)}
          onClose={() => setSeparatingFrom(null)}
          onPick={(colours) => {
            const from = separatingFrom
            setSeparatingFrom(null)
            startSeparate(from, colours)
          }}
        />
      )}
      {/* A window of its own, opened fresh for the separate BOM: new, for the colours picked, copying from the one they leave. */}
      {separate && (
        <BomFormDialog
          open
          onClose={() => setSeparate(null)}
          onSaved={(message) => {
            if (message) setNotice(message)
            void load()
          }}
          record={null}
          forStyleId={separate.styleId}
          presetColours={separate.colours}
          copyFromId={separate.fromId}
          copyFromVersion={separate.fromVersion}
        />
      )}

      {reviewing && (
        <BomReviewDialog
          bomId={reviewing.id}
          onClose={() => setReviewing(null)}
          onEdit={() => {
            setEditing(reviewing)
            setReviewing(null)
            setDialogOpen(true)
          }}
          onApproved={(message) => {
            setReviewing(null)
            setNotice(message)
            void load()
          }}
        />
      )}

      <CopyBomDialog
        source={copying}
        onClose={() => setCopying(null)}
        onCopied={(message) => {
          if (message) setNotice(message)
          void load()
        }}
      />
    </div>
  )
}

interface LineProps {
  bom: Bom
  open: boolean
  busy: boolean
  canCost: boolean
  /** Columns in the table, for the detail row under a line. */
  cols: number
  onToggle: () => void
  onEdit: () => void
  onApprove: () => void
  onCopy: () => void
  onRetire: () => void
  /** Restore an obsolete BOM as a new draft version; left out for anyone who may not create one. */
  onRestore?: () => void
  /** Delete for good; left out for anyone but an Admin or Super Admin. */
  onDelete?: () => void
  /** Some of its colours onto a BOM of their own (23 Dec 2026); left out where it cannot be offered. */
  onSeparate?: () => void
  /** The first line in the list: the one Tab lands on. */
  first?: boolean
}

/**
 * One BOM as a line of the table: its colour and version, what its status
 * means, its figures, who approved it, and what can be done to it. Opened,
 * the full detail sits under it.
 */
function BomLine({ bom, open, busy, canCost, cols, onToggle, onEdit, onApprove, onCopy, onRetire, onRestore, onDelete, onSeparate, first }: LineProps) {
  const status = STATUS[bom.status] ?? STATUS.DRAFT
  const material = num(bom.totalCost)
  const cost = bom.costPerPiece != null ? num(bom.costPerPiece) : material + num(bom.labourCost) + num(bom.jobWorkCost) + num(bom.overheadCost)
  const price = bom.sellingPrice != null ? num(bom.sellingPrice) : null
  const n = bom.lines?.length ?? 0
  const mayApprove = bom.status === 'DRAFT' && can('masters', 'approve')
  // A BOM whose lines differ by colour (21 Dec 2026): its material and cost run from its cheapest colour to its dearest.
  const byColour = (bom.colourCosts ?? []).length > 0
  const spread = (pick: (c: NonNullable<Bom['colourCosts']>[number]) => unknown) => {
    const vs = (bom.colourCosts ?? []).map((c) => pick(c)).filter((v) => v != null).map((v) => num(v as string | number))
    if (!vs.length) return null
    const lo = Math.min(...vs)
    const hi = Math.max(...vs)
    return lo === hi ? formatRupees(lo) : `${formatRupees(lo)}–${formatRupees(hi)}`
  }
  const materialShown = byColour ? (spread((c) => c.materialCost) ?? formatRupees(material)) : formatRupees(material)
  const costShown = byColour ? (spread((c) => c.costPerPiece) ?? formatRupees(cost)) : formatRupees(cost)
  // Priced by colour: each colour's own price, cheapest to dearest.
  const pricedByColour = byColour && (bom.colourCosts ?? []).some((c) => c.sellingPrice != null)
  const priceShown = pricedByColour ? spread((c) => c.sellingPrice) : price !== null ? formatRupees(price) : null

  const actions: RowAction[] = [
    { key: 'edit', label: bom.status === 'APPROVED' ? 'Edit (a change makes a new version)' : 'Edit', icon: <Pencil size={14} />, onClick: onEdit },
    // The BOM on paper, in a new tab: print it or save it as a PDF.
    { key: 'print', label: 'Print BOM sheet', icon: <Printer size={14} />, onClick: () => window.open(`/print/bom/${bom.id}`, '_blank', 'noopener') },
    ...(mayApprove ? [{ key: 'approve', label: 'Approve', icon: <CheckCircle2 size={14} />, onClick: onApprove }] : []),
    { key: 'copy', label: 'Copy to a new version or colour', icon: <Copy size={14} />, onClick: onCopy },
    ...(onSeparate ? [{ key: 'separate', label: 'Make a separate BOM for some colours…', icon: <Split size={14} />, onClick: onSeparate }] : []),
    ...(bom.status === 'OBSOLETE' && onRestore ? [{ key: 'restore', label: 'Restore as new version', icon: <RotateCcw size={14} />, onClick: onRestore }] : []),
    // Only a BOM still in use can be made obsolete; an obsolete one is offered Restore instead (22 Dec 2026).
    ...(bom.status !== 'OBSOLETE' ? [{ key: 'retire', label: 'Make obsolete', icon: <Ban size={14} />, onClick: onRetire, danger: true }] : []),
    ...(onDelete ? [{ key: 'delete', label: 'Delete for good', icon: <Trash2 size={14} />, onClick: onDelete, danger: true }] : []),
  ]

  return (
    <>
      <tr data-row tabIndex={first ? 0 : -1} className={cn(bom.status === 'OBSOLETE' && 'opacity-70')}>
        <td>
          <button
            onClick={onToggle}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors hover:bg-primary/20"
            aria-label={`${open ? 'Hide' : 'Show'} the components and costing of ${bomLabel(bom)}`}
            aria-expanded={open}
            title={open ? 'Hide details' : 'Show components and costing'}
            data-row-open
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </td>
        <td className="whitespace-nowrap">
          <div className="text-sm font-medium text-foreground">
            {coloursOf(bom).length ? (
              <span title={coloursOf(bom).join(', ')}>
                {coloursOf(bom).length > 3
                  ? `${coloursOf(bom).slice(0, 3).join(', ')} +${coloursOf(bom).length - 3}`
                  : coloursOf(bom).join(', ')}
              </span>
            ) : (
              (bom.style?.colors?.length ?? 0) > 0 ? (
                // Made before BOMs were per colour. Copying it to each colour is
                // how it gets one, so it is flagged rather than left to look normal.
                <span className="badge-warning">Colour not set</span>
              ) : (
                <span className="text-muted-foreground">All colours</span>
              )
            )}
          </div>
          <div className="font-mono text-[11px] text-muted-foreground">
            v{bom.version}
            {bom.baseSize && ` · sized on ${bom.baseSize.label}`}
          </div>
        </td>
        <td className="whitespace-nowrap">
          <span className={status.cls}>{status.label}</span>
          {!bom.isActive && <span className="badge-danger ml-1.5">Not offered</span>}
          <div className="mt-0.5 text-[11px] text-muted-foreground">{MEANS[bom.status] ?? ''}</div>
        </td>
        {/* Who approved it, with the text columns; the figures follow together. */}
        <td className="whitespace-nowrap text-xs">
          {bom.approvedBy ? (
            <>
              <div className="text-foreground">{bom.approvedBy.name}</div>
              {bom.approvedAt && <div className="text-muted-foreground">{formatDate(bom.approvedAt)}</div>}
            </>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </td>
        <td className="whitespace-nowrap text-center tabular-nums">{n}</td>
        <td className="whitespace-nowrap text-right font-mono text-sm">
          {materialShown}
          {byColour && <div className="font-sans text-[11px] text-muted-foreground">by colour</div>}
        </td>
        {canCost && (
          <td className="whitespace-nowrap text-right font-mono text-sm font-semibold text-foreground">
            {costShown}
            {byColour && <div className="font-sans text-[11px] font-normal text-muted-foreground">by colour</div>}
          </td>
        )}
        {canCost && (
          <td className="whitespace-nowrap text-right">
            {priceShown !== null ? (
              <>
                <div className="font-mono text-sm font-semibold text-primary">{priceShown}</div>
                {pricedByColour ? (
                  <div className="text-[11px] text-muted-foreground">by colour</div>
                ) : (
                  bom.marginPercent != null && <div className="text-[11px] text-muted-foreground">{percent(bom.marginPercent)} margin</div>
                )}
              </>
            ) : (
              <span className="text-xs text-muted-foreground">Not priced</span>
            )}
          </td>
        )}
        <td className="whitespace-nowrap text-right">
          <div className="flex justify-end gap-1.5">
            {mayApprove ? (
              <button className="btn-primary h-7 px-2.5 text-xs" onClick={onApprove} disabled={busy} title="Review it, then approve">
                <CheckCircle2 size={13} /> Review & approve
              </button>
            ) : (
              <button className="btn-secondary h-7 px-2.5 text-xs" onClick={onEdit} disabled={busy}>
                <Pencil size={13} /> Edit
              </button>
            )}
            <ActionMenu label={`Actions for ${bomLabel(bom)}`} items={actions} />
          </div>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={cols} className="!p-0 bg-secondary/30">
            {/* Sized to the visible list, not the scrolling table. */}
            <div className="sticky left-0 w-[100cqw]">
              <BomDetail bom={bom} />
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

interface CopyProps {
  source: Bom | null
  onClose: () => void
  onCopied: (message?: string) => void
}

/**
 * Copying makes both a new version and a new colour's BOM, so one dialog asks
 * for both. Picking another colour keeps the version, because White v1.0 copied
 * to Dusty Blue is naturally Dusty Blue v1.0 — the version only needs typing
 * when the colour stays the same.
 */
function CopyBomDialog({ source, onClose, onCopied }: CopyProps) {
  const [colour, setColour] = useState('')
  const [version, setVersion] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!source) return
    setColour(source.color ?? '')
    setVersion('')
    setError(null)
  }, [source])

  if (!source) return null

  const colours = source.style?.colors ?? []
  const sameColour = (colour || null) === (source.color ?? null)

  const submit = async () => {
    setError(null)

    if (sameColour && !version.trim()) {
      setError('Pick another colour, or give the copy a new version.')
      return
    }

    setSaving(true)
    try {
      const res = await api.post<{ message?: string }>(`/masters/bom/${source.id}/copy`, {
        ...(sameColour ? {} : { color: colour || null }),
        ...(version.trim() ? { version: version.trim() } : {}),
      })
      onCopied(res?.message)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not copy. Is the API running?')
    } finally {
      setSaving(false)
    }
  }

  // The frame and section every form wears (3 Dec 2026), the New Item form's.
  return (
    <FormFrame
      icon={Copy}
      title="Copy BOM"
      subtitle={`From ${bomLabel(source)}. Every component, rate and size quantity is carried over, and the copy starts as a draft.`}
      width="max-w-2xl"
      error={error}
      busy={saving}
      onClose={onClose}
      footer={
        <button type="button" onClick={onClose} className="btn-secondary" disabled={saving}>
          Cancel
        </button>
      }
      primary={
        <button type="button" className="btn-primary" disabled={saving} onClick={() => void submit()}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Copy size={15} />}
          Copy BOM
        </button>
      }
    >
      <Section icon={Copy} title="Copy to">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label className="form-label" htmlFor="copy-colour">
              Colour
            </label>
            <SmartSelect id="copy-colour" className="form-input" value={colour} onChange={(e) => setColour(e.target.value)}>
              {!source.color && <option value="">Colour not set</option>}
              {colours.map((c) => (
                <option key={c} value={c}>
                  {c === source.color ? `${c} (same colour)` : c}
                </option>
              ))}
            </SmartSelect>
            <p className="form-help">
              {colours.length === 0
                ? 'This style has no colours listed, so the copy can only be a new version.'
                : 'For another colour, usually only the fabric needs changing afterwards.'}
            </p>
          </div>
          <div className="min-w-0">
            <label className="form-label" htmlFor="copy-version">
              Version
            </label>
            <input
              id="copy-version"
              className="form-input"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder={sameColour ? 'For example 1.1' : `Blank keeps v${source.version}`}
            />
          </div>
        </div>
      </Section>
    </FormFrame>
  )
}
