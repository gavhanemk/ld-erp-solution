'use client'

import { createContext, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import {
  AlertCircle,
  Boxes,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Factory,
  FileSpreadsheet,
  LayoutGrid,
  ListChecks,
  Loader2,
  Package,
  PackagePlus,
  Printer,
  RefreshCw,
  Search,
  Shirt,
  Upload,
  Wrench,
  X,
} from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { MultiFilter, type FilterOption } from '@/components/ui/MultiFilter'
import { useQtyRules } from '@/lib/qtyRules'
import { newPack, PackagingDialog, type PackValue } from '@/components/packages/PackagingEditor'
import { ChangeStickers, type StickerLine } from '@/components/packages/ChangeStickers'
import { openPrintTab, printLabels, qtyText } from '@/components/packages/packageTypes'
import { EntryControls, RateCell } from '@/components/inventory/opening/EntryControls'
import { itemShadeCols, type ShadeFields } from '@/lib/items'
import { asDate, asNumber, downloadRows, type Cell, type ExportColumn } from '@/lib/export'

/*
 * Inventory → Stock → Opening Stock: what the mill had on the day it started
 * on the ERP, entered by hand or imported from the 19-column sheet.
 *
 * Compact, for long lists: the kinds as slim cards (picking one shows only
 * it), then search and a filter for each column worth filtering by — several
 * values each, all working together, shown as chips — and the lines in a
 * table that fills the rest of the screen, its headings and the item kept in
 * view while it scrolls.
 */

interface Line {
  id: string
  rowNo: number
  openingDate: string
  processText: string | null
  department: { name: string } | null
  warehouse: { id: string; name: string }
  orderNo: string | null
  styleText: string | null
  description: string | null
  categoryText: string | null
  fabricText: string | null
  colour: string | null
  size: { code: string } | null
  sizeText: string | null
  lotNo: string | null
  /** The lot as typed (an old ERP's, the supplier's), kept beside the system's lot since 22 Dec 2026. */
  supplierLot?: string | null
  bundleNo: string | null
  uomText: string | null
  qty: string | number
  unitRate: string | number
  value: string | number
  status: string
  remarks: string | null
  /** How many packages it came in, when the sizes were to follow. */
  packCount: number | null
  packType: string | null
  openingStock: { id: string; number: string; fileName: string | null; reversedAt?: string | null }
  /** Came in without a rate: valued at nought until its rate is set. */
  valuationPending?: boolean
  /** Taken back, on its own row or with its whole entry. */
  takenBack?: boolean
  /** Whose (1 Dec 2026): a customer's material is named; ours has none. */
  ownership?: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomer?: { id: string; name: string } | null
  item: ShadeFields & {
    code: string
    name: string
    type: string
    color: string | null
    packType: string | null
    packQty: string | number | null
    uom: { symbol: string } | null
    style: { code: string } | null
    /** Its sub-category, and the main category above it. */
    category: { name: string; parent?: { name: string } | null } | null
  }
  /** Its stickers: none for stock not labelled by package. */
  stickers: { tracked: boolean; made: number; qty: number; waiting: number } | null
}
interface LinesData {
  lines: Line[]
  total: number
  value: number
  page: number
  limit: number
  kinds: Partial<Record<Kind, { lines: number; value: number }>>
}
interface Entry {
  id: string
  number: string
  fileName: string | null
  notes: string | null
  /** FG, SFG or RM as entered; none for the 19-column sheet, which holds all three. */
  kind: 'FG' | 'SFG' | 'RM' | 'FA' | null
  createdAt: string
  createdBy: { name: string } | null
  lines: number
  value: number
  openingDate: string | null
  /** Taken back by an approved reversal. */
  reversedAt?: string | null
  /** A correction or reversal waiting for approval. */
  changes?: Array<{ number: string; kind: string }>
}

type Kind = 'FG' | 'SFG' | 'RM' | 'FA'
type FilterKey = 'item' | 'code' | 'category' | 'style' | 'colour' | 'size' | 'process' | 'place' | 'order' | 'lot' | 'customer'
type Options = Record<FilterKey, FilterOption[]>
interface Dates {
  of: 'opening' | 'entered'
  from: string
  to: string
}

const TILES: Array<{ key: Kind | ''; label: string; icon: typeof Package; note: string }> = [
  { key: '', label: 'All', icon: LayoutGrid, note: 'Every line' },
  { key: 'FG', label: 'Finished Goods', icon: Shirt, note: 'Ready, by size' },
  { key: 'SFG', label: 'Semi Finished Goods', icon: Factory, note: 'At the processes' },
  { key: 'RM', label: 'Raw Materials', icon: Package, note: 'In the stores' },
  { key: 'FA', label: 'Fixed Assets', icon: Wrench, note: 'Tagged one by one' },
]
const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'item', label: 'Item Name' },
  { key: 'code', label: 'Item Code' },
  { key: 'category', label: 'Item Category' },
  { key: 'style', label: 'Style / Article No.' },
  { key: 'colour', label: 'Colour' },
  { key: 'size', label: 'Size' },
  { key: 'process', label: 'Process' },
  { key: 'place', label: 'Department / Location' },
  { key: 'order', label: 'Order No.' },
  { key: 'lot', label: 'Lot / Batch / Roll No.' },
  // Our own stock, or a customer's material kept in our store (1 Dec 2026).
  { key: 'customer', label: 'Whose: ours or a customer' },
]
const NO_FILTERS: Record<FilterKey, string[]> = { item: [], code: [], category: [], style: [], colour: [], size: [], process: [], place: [], order: [], lot: [], customer: [] }
const NO_DATES: Dates = { of: 'opening', from: '', to: '' }

const money = (v: number) => `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const num = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
const shortDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const count = (k: number, one: string, many: string) => `${k.toLocaleString('en-IN')} ${k === 1 ? one : many}`
const STATUS: Record<string, { label: string; cls: string }> = {
  OK: { label: 'OK', cls: 'badge-success' },
  HOLD: { label: 'Hold', cls: 'badge-warning' },
  REJECTED: { label: 'Rejected', cls: 'badge-danger' },
  B_GRADE: { label: 'B-Grade', cls: 'badge-purple' },
}
const muted = <span className="text-muted-foreground">—</span>
const how = (fileName: string | null) => (fileName ? `Excel · ${fileName}` : 'Entered by hand')

/**
 * The sheet's 19 columns, plus the entry each line came from. The item stays
 * at the left while the table scrolls sideways; what is looked at most —
 * style, colour, size, where, how many — comes next, then the rest.
 */
const styleKey = (l: Line) => l.styleText ?? l.item.style?.code ?? ''
/** An item's main category (Raw Materials, Finished Goods…) and the sub-category it is filed under. */
const mainCategory = (l: Line) => l.item.category?.parent?.name ?? l.item.category?.name ?? null
const subCategory = (l: Line) => (l.item.category?.parent ? l.item.category.name : null)
const entryText = (l: Line) => `${l.openingStock.number} · ${l.openingStock.fileName ? `Excel row ${l.rowNo}` : `by hand, line ${l.rowNo}`}`
/** A line's stickers in words, for the export. */
const stickersText = (l: Line) => {
  const s = l.stickers
  if (!s?.tracked) return ''
  const unit = l.item.uom?.symbol ?? l.uomText ?? ''
  return [s.made > 0 && `${s.made} ${s.made === 1 ? 'sticker' : 'stickers'}`, s.waiting > 0 && `Packaging pending · ${qtyText(s.waiting)} ${unit}`].filter(Boolean).join('; ')
}
/**
 * Each column on screen, and what it puts in the Excel export (1 Dec 2026):
 * the same columns in the same order, numbers as numbers — a customer's
 * line with no rate or value, as on screen.
 */
const COLUMNS: Array<{ head: string; right?: boolean; pin?: 'style' | 'code' | 'name'; cell: (l: Line) => ReactNode; out: (l: Line) => Cell; also?: ExportColumn<Line>[] }> = [
  { head: 'Style / Article No.', pin: 'style', cell: (l) => <span className="text-foreground">{styleKey(l) || muted}</span>, out: styleKey },
  { head: 'Item Code', pin: 'code', cell: (l) => <span className="font-mono text-teal-400">{l.item.code}</span>, out: (l) => l.item.code },
  {
    head: 'Item Description',
    pin: 'name',
    cell: (l) => (
      <span className="text-foreground block truncate" title={l.description ?? l.item.name}>
        {l.description ?? l.item.name}
      </span>
    ),
    out: (l) => l.description ?? l.item.name,
  },
  // A fabric's own design number, exactly as in Items, beside its colour.
  { head: 'Design No.', cell: (l) => itemShadeCols(l.item).designNo || muted, out: (l) => itemShadeCols(l.item).designNo },
  { head: 'Colour', cell: (l) => l.colour ?? l.item.color ?? muted, out: (l) => l.colour ?? l.item.color },
  // A garment's size from its run, else what the line said, else a variant's own size.
  { head: 'Size', cell: (l) => <span className="font-semibold">{l.size?.code ?? l.sizeText ?? l.item.size ?? muted}</span>, out: (l) => l.size?.code ?? l.sizeText ?? l.item.size },
  { head: 'Process', cell: (l) => l.department?.name ?? l.processText ?? 'Store', out: (l) => l.department?.name ?? l.processText ?? 'Store' },
  { head: 'Department / Location', cell: (l) => l.warehouse.name, out: (l) => l.warehouse.name },
  // Whose: a customer's material, kept apart from ours and never valued.
  {
    head: 'Whose',
    cell: (l) => (l.ownerCustomer ? <span className="badge-info whitespace-nowrap">{l.ownerCustomer.name}</span> : <span className="text-muted-foreground">Ours</span>),
    out: (l) => (l.ownerCustomer ? 'Customer' : 'Ours'),
    also: [{ header: 'Customer', value: (l) => l.ownerCustomer?.name ?? '' }],
  },
  { head: 'Opening Qty', right: true, cell: (l) => <span className="text-foreground font-semibold">{num(Number(l.qty))}</span>, out: (l) => asNumber(l.qty) },
  { head: 'UOM', cell: (l) => l.item.uom?.symbol ?? l.uomText ?? muted, out: (l) => l.item.uom?.symbol ?? l.uomText },
  { head: 'Unit Rate', right: true, cell: (l) => (l.ownerCustomer ? <span className="text-muted-foreground text-xs">Not valued</span> : <LineRate line={l} />), out: (l) => (l.ownerCustomer ? null : asNumber(l.unitRate)) },
  {
    head: 'Opening Value',
    right: true,
    cell: (l) => (l.ownerCustomer ? muted : <span className="text-foreground font-semibold">{money(Number(l.value))}</span>),
    out: (l) => (l.ownerCustomer ? null : asNumber(l.value)),
  },
  {
    head: 'Stock Status',
    cell: (l) => {
      const s = STATUS[l.status] ?? { label: l.status, cls: 'badge-neutral' }
      return (
        <>
          <span className={s.cls}>{s.label}</span>
          {/* A row taken back on its own (spec §9) — or with its entry — is history now. */}
          {l.takenBack && <span className="badge-neutral ml-1">Taken back</span>}
        </>
      )
    },
    out: (l) => [STATUS[l.status]?.label ?? l.status, l.takenBack ? 'Taken back' : null].filter(Boolean).join(' · '),
  },
  { head: 'Stickers', cell: (l) => <StickersCell line={l} />, out: stickersText },
  { head: 'Order No.', cell: (l) => l.orderNo ?? muted, out: (l) => l.orderNo },
  { head: 'Category', cell: (l) => mainCategory(l) ?? muted, out: mainCategory },
  { head: 'Sub-category', cell: (l) => subCategory(l) ?? muted, out: subCategory },
  { head: 'Fabric / Material', cell: (l) => l.fabricText ?? muted, out: (l) => l.fabricText },
  // The system's lot (OPLOT-2627-00001-01 since 22 Dec 2026), and the one typed, kept as the supplier lot.
  { head: 'Lot No.', cell: (l) => l.lotNo ?? muted, out: (l) => l.lotNo },
  { head: 'Supplier Lot', cell: (l) => l.supplierLot ?? muted, out: (l) => l.supplierLot ?? null },
  { head: 'Bundle / Barcode No.', cell: (l) => l.bundleNo ?? muted, out: (l) => l.bundleNo },
  { head: 'Opening Date', cell: (l) => day(l.openingDate), out: (l) => asDate(l.openingDate) },
  {
    head: 'Entry',
    cell: (l) => (
      <span title={how(l.openingStock.fileName)}>
        <span className="font-mono text-teal-400">{l.openingStock.number}</span>
        <span className="text-muted-foreground"> · {l.openingStock.fileName ? `Excel row ${l.rowNo}` : `by hand, line ${l.rowNo}`}</span>
      </span>
    ),
    out: entryText,
  },
  { head: 'Remarks', cell: (l) => <span className="text-muted-foreground">{l.remarks ?? ''}</span>, out: (l) => l.remarks },
]
/** The export's columns: the table's, and the customer's name beside Whose. */
const EXPORT_COLUMNS: ExportColumn<Line>[] = COLUMNS.flatMap((c) => [{ header: c.head, value: c.out }, ...(c.also ?? [])])
// The three frozen columns: each starts where the widths before it end (9rem, then 9 + 7 = 16rem).
const PIN = {
  style: 'sticky left-0 w-36 min-w-36 max-w-36 pl-3',
  code: 'sticky left-36 w-28 min-w-28 max-w-28',
  name: 'sticky left-64 w-60 min-w-60 max-w-60 shadow-[1px_0_0_hsl(var(--border))]',
}

const KIND_NAME: Record<Kind, string> = { FG: 'Finished Goods', SFG: 'Semi Finished Goods', RM: 'Raw Materials', FA: 'Fixed Assets' }

/** What a line's Stickers cell can do on the page: load the lines again, say what happened. */
const LineActions = createContext<{ reload: () => void; say: (message: string) => void }>({ reload: () => undefined, say: () => undefined })

/** A line's rate; one that came in without a rate says its valuation is pending, with Set rate for an approver. */
function LineRate({ line }: { line: Line }) {
  const { reload, say } = useContext(LineActions)
  return (
    <RateCell
      line={line}
      onDone={(message) => {
        say(message)
        reload()
      }}
    />
  )
}

/**
 * A line's stickers: how many it has, and what of it still waits for its
 * sizes — "Make stickers" for that, print for the ones there are.
 */
function StickersCell({ line }: { line: Line }) {
  const { reload, say } = useContext(LineActions)
  const qtyRules = useQtyRules()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Its stickers being packed another way: those still whole as they were made.
  const [changing, setChanging] = useState<StickerLine | null>(null)
  const s = line.stickers
  if (!s?.tracked) return muted
  const unit = line.item.uom?.symbol ?? line.uomText ?? ''
  const type = line.packType ?? line.item.packType ?? 'OTHER'
  const perPack = Number(line.item.packQty) || 0
  // A count given, sizes to follow: a row for each package, to be typed in. Never equal sizes assumed.
  const initial: PackValue =
    line.packCount && line.packCount > 1 && !s.made
      ? { ...newPack(type, 'LIST'), rows: Array.from({ length: Math.min(line.packCount, 1000) }, () => ({ qty: '', note: '' })) }
      : perPack
        ? { ...newPack(type, 'EACH'), each: String(perPack) }
        : newPack(type, 'ONE')

  const print = async () => {
    // Opened on the click itself, so the browser does not block it as a pop-up.
    const tab = openPrintTab()
    try {
      const got = (await api.get<{ data: { ids: string[] } }>(`/inventory/opening-stock/lines/${line.id}/packages`)).data.ids
      if (!got.length) {
        tab?.close()
        return say('None of its stickers is in stock any more: nothing to print.')
      }
      printLabels(got, tab)
    } catch (err) {
      tab?.close()
      say(err instanceof ApiError ? err.message : 'Could not open the stickers.')
    }
  }
  const change = async () => {
    try {
      const res = await api.get<{ data: { change: { ids: string[]; qty: number; packType: string } | null } }>(`/inventory/opening-stock/lines/${line.id}/packages`)
      const c = res.data.change
      if (!c) return say('Its stickers have been issued from, moved or split already: change them one at a time from Stickers.')
      setChanging({ ids: c.ids, item: line.description ?? line.item.name, unit, qty: c.qty, store: line.warehouse.name, sourceRef: line.openingStock.number, packType: c.packType })
    } catch (err) {
      say(err instanceof ApiError ? err.message : 'Could not open its stickers.')
    }
  }
  const make = async (qtys: number[], notes: string[], value: PackValue, andPrint: boolean) => {
    const tab = andPrint ? openPrintTab() : null
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: { ids: string[] } }>(`/inventory/opening-stock/lines/${line.id}/packages`, {
        pack: { type: value.type, qtys, ...(notes.some(Boolean) ? { refs: notes.map((n) => n || null) } : {}) },
      })
      setOpen(false)
      say(res.message)
      if (andPrint) printLabels(res.data.ids, tab)
      reload()
    } catch (err) {
      tab?.close()
      setError(err instanceof ApiError ? err.message : 'Could not make the stickers.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="flex items-center gap-2">
      {s.made > 0 && (
        <button type="button" className="text-foreground inline-flex items-center gap-1 hover:underline" onClick={() => void print()} title="Print its stickers" aria-label={`Print the stickers of ${line.item.code}`}>
          <Printer size={12} className="text-muted-foreground" /> {s.made} {s.made === 1 ? 'sticker' : 'stickers'}
        </button>
      )}
      {s.made > 0 && can('inventory', 'create') && (
        <button type="button" className="text-primary text-[11px] font-medium hover:underline" onClick={() => void change()} title="Pack it another way: the stock stays as it is">
          Change
        </button>
      )}
      {s.waiting > 0 && (
        <>
          <span className="badge-warning" title="In stock, its packages not yet configured">
            Packaging pending · {qtyText(s.waiting)} {unit}
            {line.packCount && !s.made ? ` · ${line.packCount} ${line.packCount === 1 ? 'package' : 'packages'}` : ''}
          </span>
          {can('inventory', 'create') && (
            <button type="button" className="btn-secondary h-6 px-2 text-[11px]" onClick={() => setOpen(true)}>
              Make stickers
            </button>
          )}
        </>
      )}
      {open && (
        <PackagingDialog
          title="Make stickers"
          subtitle={`${line.item.code} ${line.description ?? line.item.name}${line.lotNo ? ` · lot ${line.lotNo}` : ''} · ${qtyText(s.waiting)} ${unit} with packaging pending${line.packCount ? ` · came in ${line.packCount} packages` : ''}`}
          initial={initial}
          total={s.waiting}
          unit={unit}
          places={qtyRules.places({ uom: { symbol: unit } })}
          part={false}
          allowLater={false}
          noteLabel="Roll no. / reference (optional)"
          busy={busy}
          error={error}
          saveLabel={(plan) => (plan.qtys.length ? `Make ${plan.qtys.length} ${plan.qtys.length === 1 ? 'sticker' : 'stickers'}` : 'Make stickers')}
          onSave={(plan, v) => void make(plan.qtys, plan.notes, v, false)}
          onSaveAndPrint={(plan, v) => void make(plan.qtys, plan.notes, v, true)}
          onClose={() => setOpen(false)}
        />
      )}
      {changing && (
        <ChangeStickers
          line={changing}
          part={false}
          onClose={() => setChanging(null)}
          onDone={(message) => {
            setChanging(null)
            say(message)
            reload()
          }}
        />
      )}
    </span>
  )
}

export default function OpeningStockPage() {
  return (
    <Suspense fallback={null}>
      <OpeningStock />
    </Suspense>
  )
}

function OpeningStock() {
  const params = useSearchParams()
  const [view, setView] = useState<'lines' | 'entries'>('lines')
  const [kind, setKind] = useState<Kind | ''>('')
  const [entry, setEntry] = useState<Entry | null>(null)
  const [filters, setFilters] = useState(NO_FILTERS)
  const [dates, setDates] = useState(NO_DATES)
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<LinesData | null>(null)
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const mayAdd = can('inventory', 'create')

  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])
  useEffect(() => setPage(1), [kind, entry, filters, dates, term])

  const query = useMemo(() => {
    const qs = new URLSearchParams({ page: String(page), limit: '100' })
    if (kind) qs.set('group', kind)
    if (entry) qs.set('entry', entry.id)
    if (term) qs.set('q', term)
    for (const f of FILTERS) for (const v of filters[f.key]) qs.append(f.key, v)
    if (dates.from || dates.to) {
      qs.set('dateOf', dates.of)
      if (dates.from) qs.set('from', dates.from)
      if (dates.to) qs.set('to', dates.to)
    }
    return qs.toString()
  }, [page, kind, entry, term, filters, dates])

  // Only the latest answer is shown: an earlier, slower one (all lines, before
  // the entry asked for was known) must not land on top of it.
  const latest = useRef(0)
  const load = useCallback(async () => {
    const id = ++latest.current
    setLoading(true)
    try {
      const l = await api.get<{ data: LinesData }>(`/inventory/opening-stock/lines?${query}`)
      if (id !== latest.current) return
      setData(l.data)
      setError(null)
    } catch (err) {
      if (id !== latest.current) return
      setError(err instanceof ApiError ? err.message : 'Could not load the opening stock. Is the API running?')
    } finally {
      if (id === latest.current) setLoading(false)
    }
  }, [query])
  const lineActions = useMemo(() => ({ reload: () => void load(), say: (m: string) => setNotice(m) }), [load])
  const wanted = params.get('entry')
  const loadLists = useCallback(async () => {
    try {
      const [e, o] = await Promise.all([api.get<{ data: Entry[] }>('/inventory/opening-stock'), api.get<{ data: Options }>('/inventory/opening-stock/filters')])
      setEntries(e.data)
      setOptions(o.data)
      const asked = wanted ? e.data.find((x) => x.id === wanted) : undefined
      if (asked) setEntry((cur) => cur ?? asked)
    } catch {
      // The lines say what went wrong.
    }
  }, [wanted])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    void loadLists()
  }, [loadLists])
  const refresh = () => {
    void load()
    void loadLists()
  }

  // Every line the filters leave — every page, not only the one in view — as a spreadsheet.
  const [exporting, setExporting] = useState(false)
  const exportLines = async () => {
    setExporting(true)
    try {
      const rows: Line[] = []
      for (let p = 1; p <= 100; p++) {
        const qs = new URLSearchParams(query)
        qs.set('page', String(p))
        qs.set('limit', '200')
        const got = (await api.get<{ data: LinesData }>(`/inventory/opening-stock/lines?${qs}`)).data
        rows.push(...got.lines)
        if (!got.lines.length || rows.length >= got.total) break
      }
      await downloadRows({ rows, columns: EXPORT_COLUMNS, name: `opening-stock${kind ? `-${kind.toLowerCase()}` : ''}`, sheet: 'Opening Stock', format: 'xlsx' })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The export could not be made.')
    } finally {
      setExporting(false)
    }
  }

  // The table fills the screen below the filters; the page itself does not scroll.
  const tableBox = useRef<HTMLDivElement>(null)
  const [tableHeight, setTableHeight] = useState<number>()
  const chipCount = FILTERS.reduce((n, f) => n + filters[f.key].length, 0) + (dates.from || dates.to ? 1 : 0) + (term ? 1 : 0) + (entry ? 1 : 0)
  useLayoutEffect(() => {
    const fit = () => {
      const el = tableBox.current
      if (!el) return
      const top = el.getBoundingClientRect().top + window.scrollY
      setTableHeight(Math.max(320, window.innerHeight - top - 60))
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [view, chipCount, notice, error, data === null])

  const kinds = data?.kinds ?? {}
  const sums = Object.values(kinds) as Array<{ lines: number; value: number }>
  const all = { lines: sums.reduce((n, k) => n + k.lines, 0), value: sums.reduce((n, k) => n + k.value, 0) }
  const tileFigures = (k: Kind | '') => (k ? (kinds[k] ?? { lines: 0, value: 0 }) : all)
  const nothingYet = !!data && all.lines === 0 && !entries?.length
  const from = data && data.total ? (data.page - 1) * data.limit + 1 : 0
  const to = data ? Math.min(data.page * data.limit, data.total) : 0

  const labelOf = (key: FilterKey, value: string) => options?.[key].find((o) => o.value === value)?.label ?? value
  const setFilter = (key: FilterKey, values: string[]) => setFilters((f) => ({ ...f, [key]: values }))
  const clearAll = () => {
    setFilters(NO_FILTERS)
    setDates(NO_DATES)
    setSearch('')
    setEntry(null)
    setKind('')
  }
  const openEntry = (e: Entry) => {
    clearAll()
    setEntry(e)
    setView('lines')
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">Opening Stock</h1>
          <p className="text-muted-foreground text-sm">Manage and import opening inventory across items, styles, sizes and processes.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button onClick={refresh} className="btn-secondary" title="Refresh" aria-label="Refresh">
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void exportLines()}
            disabled={exporting || !data?.total}
            title={chipCount > 0 || kind ? 'Export the lines the filters leave, every page' : 'Export every line'}
          >
            {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} Export
          </button>
          {mayAdd && (
            <>
              <Link href="/inventory/opening-stock/import" className="btn-secondary">
                <Upload size={16} /> Import from Excel
              </Link>
              <Link href="/inventory/opening-stock/new" className="btn-primary" data-hotkey="new" aria-keyshortcuts="Alt+N">
                <PackagePlus size={16} /> Add Opening Stock
              </Link>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
          <AlertCircle size={15} /> {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-sm text-emerald-500" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      {nothingYet ? (
        // Nothing yet: the two ways in, side by side.
        <div className="grid gap-4 md:grid-cols-2">
          <WayIn
            icon={PackagePlus}
            title="Add by hand"
            text="Pick what you are entering — Finished Goods, Semi Finished Goods or Raw Materials — and the screen leads you: a style to its colours and sizes (and, at a process, its route), a category to its items, lots and rolls."
            action="Add Opening Stock"
            href={mayAdd ? '/inventory/opening-stock/new' : undefined}
          />
          <WayIn
            icon={FileSpreadsheet}
            title="Import from Excel"
            text="A template for each kind (or your 19-column sheet): fill it in, upload it. Every row is checked against the masters first, with an error report to fix; nothing goes in until every row is right."
            action="Import from Excel"
            href={mayAdd ? '/inventory/opening-stock/import' : undefined}
          />
        </div>
      ) : (
        <>
          {/* The kinds as slim cards: picking one shows only it; All shows everything. */}
          <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-5" role="tablist" aria-label="Kinds of stock">
            {TILES.map((t) => {
              const f = tileFigures(t.key)
              const on = kind === t.key
              return (
                <button
                  key={t.label}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => {
                    setKind(t.key)
                    setView('lines')
                  }}
                  className={cn('flex items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors', on ? 'border-primary bg-primary/10' : 'border-border bg-card hover:bg-secondary')}
                >
                  <span className={cn('rounded-lg p-1.5', on ? 'bg-primary/15 text-primary' : 'bg-secondary text-muted-foreground')}>
                    <t.icon size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={cn('truncate text-xs font-semibold', on ? 'text-primary' : 'text-muted-foreground')}>{t.label}</span>
                      <span className="text-muted-foreground shrink-0 text-[11px]">
                        {count(f.lines, 'line', 'lines')}
                        {!t.key && entries ? ` · ${count(entries.length, 'entry', 'entries')}` : ''}
                      </span>
                    </span>
                    <span className="text-foreground block text-base font-semibold tabular-nums">{money(f.value)}</span>
                  </span>
                </button>
              )
            })}
          </div>

          {/* Lines or entries; search; what is showing. */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="border-border bg-secondary flex rounded-lg border p-0.5" role="tablist" aria-label="Show">
              {(
                [
                  { key: 'lines', label: 'Stock lines', icon: ListChecks },
                  { key: 'entries', label: `Entries${entries ? ` (${entries.length})` : ''}`, icon: ClipboardList },
                ] as const
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={view === t.key}
                  onClick={() => setView(t.key)}
                  className={cn(
                    'flex h-8 items-center gap-1.5 rounded-md px-3 text-sm transition-colors',
                    view === t.key ? 'bg-card text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <t.icon size={14} /> {t.label}
                </button>
              ))}
            </div>
            {view === 'lines' && (
              <>
                <div className="border-border bg-card flex h-9 min-w-60 flex-1 items-center gap-2 rounded-lg border px-3">
                  <Search size={15} className="text-muted-foreground" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search item, style, colour, order, lot or bundle..."
                    className="text-foreground placeholder:text-muted-foreground flex-1 bg-transparent text-sm focus:outline-none"
                    data-hotkey="search"
                    aria-label="Search opening stock"
                  />
                  {search && (
                    <button type="button" onClick={() => setSearch('')} className="text-muted-foreground hover:text-foreground" aria-label="Clear search">
                      <X size={14} />
                    </button>
                  )}
                </div>
                {data && (
                  <p className="text-muted-foreground whitespace-nowrap text-sm">
                    <span className="text-foreground font-semibold">{count(data.total, 'line', 'lines')}</span> ·{' '}
                    <span className="text-foreground font-semibold">{money(data.value)}</span>
                  </p>
                )}
              </>
            )}
          </div>

          {view === 'lines' ? (
            <>
              {/* A filter for each column worth filtering by; they all work together. */}
              <div className="relative z-30 flex flex-wrap items-center gap-1" aria-label="Filters">
                {FILTERS.map((f) => (
                  <MultiFilter key={f.key} label={f.label} options={options?.[f.key] ?? []} selected={filters[f.key]} onChange={(v) => setFilter(f.key, v)} />
                ))}
                <DateFilter dates={dates} onChange={setDates} />
                {chipCount > 0 && (
                  <button type="button" className="text-primary ml-1 h-8 px-1 text-xs font-medium hover:underline" onClick={clearAll}>
                    Clear filters
                  </button>
                )}
              </div>

              {/* What is filtered, each removable. */}
              {chipCount > 0 && (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
                  {entry && <Chip label={`Entry: ${entry.number} · ${how(entry.fileName)}`} onRemove={() => setEntry(null)} />}
                  {term && <Chip label={`Search: ${term}`} onRemove={() => setSearch('')} />}
                  {FILTERS.flatMap((f) =>
                    filters[f.key].map((v) => (
                      <Chip key={`${f.key}:${v}`} label={`${f.label}: ${labelOf(f.key, v)}`} onRemove={() => setFilter(f.key, filters[f.key].filter((x) => x !== v))} />
                    )),
                  )}
                  {(dates.from || dates.to) && (
                    <Chip
                      label={`${dates.of === 'entered' ? 'Entered' : 'Opening date'}: ${dates.from ? shortDay(dates.from) : '…'} – ${dates.to ? shortDay(dates.to) : '…'}`}
                      onRemove={() => setDates(NO_DATES)}
                    />
                  )}
                </div>
              )}

              {/* One entry shown: its state, and correcting it or taking it back. */}
              {entry && <EntryControls key={entry.id} entryId={entry.id} onChanged={refresh} say={setNotice} />}

              <div className="glass-card overflow-hidden p-0">
                {data && data.lines.length === 0 ? (
                  <div className="text-muted-foreground flex flex-col items-center gap-2 p-10 text-center text-sm">
                    <Boxes size={28} />
                    <p>No opening stock matches.</p>
                    {chipCount > 0 && (
                      <button type="button" className="text-primary text-sm hover:underline" onClick={clearAll}>
                        Clear filters
                      </button>
                    )}
                  </div>
                ) : (
                  <div ref={tableBox} className="overflow-auto" style={{ maxHeight: tableHeight }}>
                    <table className="w-full border-separate border-spacing-0 text-xs">
                      {/* The header row is held at the top by the app's table rule (z 5);
                          above the frozen cells (z 10) it must sit higher still. */}
                      <thead style={{ zIndex: 30 }}>
                        <tr className="text-muted-foreground text-left text-[10px] font-semibold uppercase tracking-wide">
                          {COLUMNS.map((c) => (
                            <th
                              key={c.head}
                              className={cn('bg-secondary border-border whitespace-nowrap border-b px-2 py-2', c.right && 'text-right', c.pin && cn(PIN[c.pin], 'z-10'))}
                            >
                              {c.head}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <LineActions.Provider value={lineActions}>
                      <tbody>
                        {(data?.lines ?? []).map((l) => (
                          <tr key={l.id} className="group" data-line={l.id}>
                            {COLUMNS.map((c) => (
                              <td
                                key={c.head}
                                className={cn(
                                  'border-border group-hover:bg-secondary whitespace-nowrap border-b px-2 py-1.5',
                                  c.right && 'text-right tabular-nums',
                                  c.pin && cn(PIN[c.pin], 'bg-card z-10'),
                                )}
                              >
                                {c.cell(l)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                      </LineActions.Provider>
                    </table>
                  </div>
                )}
                {data && data.total > data.limit && (
                  <div className="border-border flex items-center justify-end gap-2 border-t px-3 py-1.5 text-sm">
                    <span className="text-muted-foreground">
                      {from.toLocaleString('en-IN')}–{to.toLocaleString('en-IN')} of {data.total.toLocaleString('en-IN')}
                    </span>
                    <button type="button" className="btn-ghost p-1" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                      <ChevronLeft size={16} />
                    </button>
                    <button type="button" className="btn-ghost p-1" disabled={to >= data.total} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                      <ChevronRight size={16} />
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="glass-card overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-foreground bg-secondary text-left text-[11px] font-semibold uppercase tracking-wide">
                    <th className="px-4 py-2">Number</th>
                    <th className="px-2 py-2">Opening date</th>
                    <th className="px-2 py-2">Kind</th>
                    <th className="px-2 py-2">How</th>
                    <th className="px-2 py-2 text-right">Lines</th>
                    <th className="px-2 py-2 text-right">Value</th>
                    <th className="px-2 py-2">Remarks</th>
                    <th className="px-4 py-2">Saved</th>
                  </tr>
                </thead>
                <tbody>
                  {(entries ?? []).map((e) => (
                    <tr key={e.id} className="border-border hover:bg-secondary/40 cursor-pointer border-t" onClick={() => openEntry(e)} title="Show its lines">
                      <td className="px-4 py-2">
                        <span className="font-mono text-xs font-semibold text-teal-400">{e.number}</span>
                        {e.reversedAt && <span className="badge-danger ml-2 text-[10px]">Reversed</span>}
                        {!e.reversedAt && (e.changes?.length ?? 0) > 0 && <span className="badge-warning ml-2 text-[10px]">{e.changes![0].kind === 'REVERSAL' ? 'Reversal' : 'Correction'} waiting</span>}
                      </td>
                      <td className="px-2 py-2">{day(e.openingDate)}</td>
                      <td className="text-foreground px-2 py-2 text-xs">{e.kind ? KIND_NAME[e.kind] : e.fileName ? 'All kinds (19 columns)' : 'Mixed'}</td>
                      <td className="px-2 py-2">
                        <span className={e.fileName ? 'badge-info' : 'badge-neutral'}>{e.fileName ? 'Excel' : 'By hand'}</span>
                        {e.fileName && <span className="text-muted-foreground ml-2 text-xs">{e.fileName}</span>}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{e.lines}</td>
                      <td className="px-2 py-2 text-right font-semibold tabular-nums">{money(e.value)}</td>
                      <td className="text-muted-foreground px-2 py-2 text-xs">{e.notes ?? ''}</td>
                      <td className="text-muted-foreground px-4 py-2 text-xs">
                        {day(e.createdAt)}
                        {e.createdBy && ` · ${e.createdBy.name}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

    </div>
  )
}

/** An active filter, removable. */
function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="border-primary/40 bg-primary/10 text-primary flex h-7 items-center gap-1 rounded-full border pl-2.5 pr-1 text-xs">
      <span className="max-w-72 truncate">{label}</span>
      <button type="button" onClick={onRemove} className="hover:bg-primary/20 rounded-full p-0.5" aria-label={`Remove ${label}`}>
        <X size={12} />
      </button>
    </span>
  )
}

/**
 * Entry Date: a from–to range, on the opening date (the day the stock was
 * counted) or the day the entry was saved in the ERP.
 */
function DateFilter({ dates, onChange }: { dates: Dates; onChange: (d: Dates) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  const on = Boolean(dates.from || dates.to)
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border px-2 text-xs font-medium transition-colors',
          on ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-secondary text-foreground hover:border-primary/50',
        )}
      >
        Entry Date <ChevronDown size={12} className="opacity-70" />
      </button>
      {open && (
        <div className="bg-popover border-border absolute right-0 top-9 z-50 w-72 space-y-3 rounded-lg border p-3 shadow-lg" role="dialog" aria-label="Entry Date">
          <div className="border-border bg-secondary flex rounded-lg border p-0.5 text-xs">
            {(
              [
                { key: 'opening', label: 'Opening date' },
                { key: 'entered', label: 'Day entered' },
              ] as const
            ).map((o) => (
              <button
                key={o.key}
                type="button"
                onClick={() => onChange({ ...dates, of: o.key })}
                className={cn('flex-1 rounded-md px-2 py-1', dates.of === o.key ? 'bg-card text-foreground font-medium shadow-sm' : 'text-muted-foreground')}
                aria-pressed={dates.of === o.key}
              >
                {o.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">From</span>
              <input type="date" className="form-input h-8 text-xs" value={dates.from} onChange={(e) => onChange({ ...dates, from: e.target.value })} aria-label="From date" />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-muted-foreground">To</span>
              <input type="date" className="form-input h-8 text-xs" value={dates.to} onChange={(e) => onChange({ ...dates, to: e.target.value })} aria-label="To date" />
            </label>
          </div>
          {on && (
            <button type="button" className="text-muted-foreground hover:text-foreground text-xs font-medium" onClick={() => onChange({ ...dates, from: '', to: '' })}>
              Clear dates
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** One way to bring opening stock in, as a card with its button. */
function WayIn({ icon: Icon, title, text, action, href }: { icon: typeof Package; title: string; text: string; action: string; href?: string }) {
  return (
    <div className="glass-card flex flex-col gap-3 p-6">
      <span className="bg-primary/10 text-primary w-fit rounded-xl p-3">
        <Icon size={22} />
      </span>
      <h2 className="text-foreground text-lg font-semibold">{title}</h2>
      <p className="text-muted-foreground flex-1 text-sm">{text}</p>
      {href && (
        <Link href={href} className="btn-primary w-fit">
          {action}
        </Link>
      )}
    </div>
  )
}
