'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import {
  Plus,
  Pencil,
  History,
  Printer,
  Search,
  RefreshCw,
  AlertCircle,
  Ban,
  Trash2,
  ChevronDown,
  ChevronRight,
  CalendarDays,
  FileText,
  Info,
  PackageCheck,
  Paperclip,
  LayoutDashboard,
  Loader2,
  Scissors,
} from 'lucide-react'
import Link from 'next/link'
import { api, ApiError, currentUser, masterResource, type Paginated } from '@/lib/api'
import { canCloseShort, isAdminRole } from '@/lib/access'
import {
  neverSentDraft,
  PurchaseOrderDialog,
  type PurchaseOrder,
  type PoLine,
} from '@/components/purchase/PurchaseOrderDialog'
import type { EnquiryQuote, EnquiryRecord } from '@/components/purchase/enquiryTypes'
import { takeHandedEnquiry } from '@/components/purchase/enquiryHandoff'
import { OrderAttachmentsDialog } from '@/components/purchase/OrderAttachmentsDialog'
import { GoodsReceiptHistoryDialog } from '@/components/purchase/GoodsReceiptHistoryDialog'
import { DeleteOrderDialog, type DeleteChoice } from '@/components/purchase/DeleteOrderDialog'
import { Pagination } from '@/components/tables/Pagination'
import { ExportButton } from '@/components/tables/ExportButton'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { describeReport, downloadReport } from '@/lib/reportDownload'
import {
  asDate,
  asNumber,
  downloadRows,
  fetchEveryPage,
  type ExportColumn,
  type ExportFormat,
} from '@/lib/export'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { FilesCell } from '@/components/tables/FilesCell'
import { RowPanel } from '@/components/tables/RowPanel'
import { useAppSettings } from '@/lib/appSettings'
import { formatDate, itemsPreview } from '@/lib/utils'
import { shortCloseNoun, shortCloseVerb, wasNeverReceived } from '@/components/purchase/shortClose'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { viewRows } from '@/lib/poGroups'

/** An item in a list of names: its name, then its design and colour when it has them. */
const nameWithShade = (it: ({ name: string } & ShadeFields) | null | undefined) =>
  it ? [it.name, itemShade(it)].filter(Boolean).join(' · ') : undefined

/** An item named in a sentence: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const nameInWords = (it: ({ name: string } & ShadeFields) | null | undefined) =>
  it ? (itemShade(it) ? `${it.name} (${itemShade(it)})` : it.name) : undefined

const qty = (v: string | number) =>
  Number(v).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })

/**
 * A line-by-line total is only honest when every line shares a unit.
 * Fabric in metres next to buttons in pieces cannot be added into one
 * number, so each unit gets its own running total — grouped and truncated
 * the same way the item list is, in the order its first line was seen.
 */
function totalQtyByUnit(lines: PoLine[]): { shown: string; extra: string; full: string } {
  const groups = new Map<string, number>()
  for (const l of lines) {
    const unit = l.item?.uom?.symbol ?? ''
    groups.set(unit, (groups.get(unit) ?? 0) + Number(l.qty))
  }
  const parts = [...groups.entries()].map(([unit, sum]) => `${qty(sum)}${unit ? ` ${unit}` : ''}`)
  const shown = parts.slice(0, 2).join(', ')
  const extra = parts.length > 2 ? ` +${parts.length - 2} more` : ''
  return { shown, extra, full: parts.join(', ') }
}

/*
 * The columns of the panel that opens under an order.
 *
 * Shares, so seven columns of short values spread across a wide card
 * instead of three of them taking three hundred and seventy pixels each
 * while the quantity, rate and amount were squeezed into the last third.
 */
const INNER_COLS: Array<{ label: string; width: string }> = [
  { label: 'Item code', width: '10%' },
  { label: 'Item', width: '24%' },
  /* The style the item was bought for. Typed as free text on the form and
     matched against the style master where it can be, so a line can carry a
     style number that is not a style yet — which is the ordinary case when the
     buying runs ahead of the master. */
  { label: 'Style no', width: '10%' },
  /* Category and subcategory in one column, the subcategory underneath — an
     item filed with no parent has nothing to put there and the column would
     otherwise sit empty as often as the category column has something in it. */
  { label: 'Category', width: '18%' },
  { label: 'Qty', width: '9%' },
  { label: 'Rate', width: '8%' },
  { label: 'Disc', width: '6%' },
  { label: 'GST', width: '5%' },
  { label: 'Amount', width: '10%' },
]

/**
 * A fabric bought in colours on the order (8 Dec 2026): its colour count, the
 * line's note, its quantity when every colour is in one unit, and its amount.
 */
function groupFigures(rows: Array<{ qty: string | number; amount?: string | number | null; lineNote?: string | null; itemId: string; item?: { uom?: { symbol: string } | null } | null }>) {
  const units = new Set(rows.map((r) => r.item?.uom?.symbol ?? ''))
  const colours = new Set(rows.map((r) => r.itemId)).size
  return {
    colours: `${colours} colour${colours === 1 ? '' : 's'}`,
    note: rows.find((r) => r.lineNote)?.lineNote ?? null,
    qty: units.size === 1 ? `${Math.round(rows.reduce((s, r) => s + Number(r.qty), 0) * 1000) / 1000} ${[...units][0]}`.trim() : '',
    amount: rows.reduce((s, r) => s + Number(r.amount ?? 0), 0),
  }
}

/** The inner columns whose figures line up on the right. */
const INNER_NUMERIC = ['Qty', 'Rate', 'Disc', 'GST', 'Amount']

const STATUS: Record<string, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: 'badge-neutral' },
  SENT: { label: 'Sent', cls: 'badge-info' },
  PARTIALLY_RECEIVED: { label: 'Part received', cls: 'badge-warning' },
  COMPLETED: { label: 'Completed', cls: 'badge-success' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-danger' },
}

/**
 * Every column the order list can draw, in the order they sit (10 Dec 2026,
 * the owner). One list read by the header and by each row, so the two can
 * never fall a cell apart — the same arrangement as the Goods receipts table.
 *
 * `locked` columns say which order a row is and what it is worth, and are
 * always shown; the rest come and go from the Columns button, a choice kept
 * in this browser. Reference waits to be asked for: it is somebody else's
 * paperwork and empty on most orders. The table scrolls sideways when the
 * screen is narrow rather than dropping columns by itself, so a column turned
 * on stays on.
 */
interface OrderColumn {
  key: string
  label: string
  locked?: boolean
  headClass?: string
  cellClass?: string
}

const ORDER_COLUMNS: OrderColumn[] = [
  { key: 'number', label: 'PO No', locked: true, cellClass: 'whitespace-nowrap' },
  { key: 'supplier', label: 'Supplier Name', locked: true },
  { key: 'date', label: 'PO Date', cellClass: 'whitespace-nowrap tabular-nums' },
  { key: 'reference', label: 'Reference' },
  // Takes the width the others leave, its item names cut to fit (whole on hover):
  // a laptop sees every column without scrolling, a wide screen more of the names.
  { key: 'items', label: 'Items', headClass: 'w-full', cellClass: 'w-full max-w-0' },
  { key: 'totalQty', label: 'Total Qty', headClass: 'text-right', cellClass: 'whitespace-nowrap text-right tabular-nums' },
  { key: 'total', label: 'Total Amount', locked: true, headClass: 'text-right', cellClass: 'whitespace-nowrap text-right font-semibold tabular-nums' },
  { key: 'status', label: 'Status', locked: true, cellClass: 'whitespace-nowrap' },
  { key: 'files', label: 'Files', cellClass: 'whitespace-nowrap' },
]

/** The picker only offers what can be turned off. */
const ORDER_TOGGLEABLE = ORDER_COLUMNS.filter((c) => !c.locked)
/** On until turned off — all but Reference. */
const ORDER_DEFAULT_COLS = ORDER_TOGGLEABLE.filter((c) => c.key !== 'reference').map((c) => c.key)
const ORDER_COLUMNS_STORAGE_KEY = 'po-list-columns-v1'
/**
 * Status and Actions stay at the right edge however far the table scrolls
 * (as on Goods Receipt), so a laptop sees what an order is and can act on it.
 * Actions is a fixed width, so Status is pinned just left of it.
 */
const ACTIONS_WIDTH = 120
const PINNED_STATUS = 'border-border sticky z-10 border-l'

export default function PurchaseOrdersPage() {
  const { rowsPerPage } = useAppSettings()

  const [rows, setRows] = useState<PurchaseOrder[]>([])
  const [total, setTotal] = useState(0)
  // The totals line under the list: every order the search and filters match (owner, 11 Dec 2026).
  const [summary, setSummary] = useState<{ orders: number; cancelled: number; amount: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [status, setStatus] = useState('')
  const [supplierId, setSupplierId] = useState('')
  const [itemId, setItemId] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  // Which order has its items open. One at a time, as on the receipt screen.
  const [open, setOpen] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ open: boolean; record: PurchaseOrder | null }>({
    open: false,
    record: null,
  })
  /*
   * The enquiry an order is being raised from, arrived at by ?fromEnquiry=.
   *
   * A link rather than a dialog handing over an object, because the Order
   * button lives on a different screen. The enquiry screen leaves its freshly
   * loaded copy in session storage (see enquiryHandoff) so the form opens at
   * once; without it — a refresh, an old link — it is fetched here.
   */
  const [fromEnquiry, setFromEnquiry] = useState<{
    enquiry: EnquiryRecord
    quote: EnquiryQuote
  } | null>(null)
  /** True while an enquiry is being fetched to prefill the order form. */
  const [openingEnquiry, setOpeningEnquiry] = useState(false)
  /** Which order's files are open in the read-only viewer, or null when closed. */
  const [filesFor, setFilesFor] = useState<PurchaseOrder | null>(null)
  const [historyFor, setHistoryFor] = useState<PurchaseOrder | null>(null)
  const [deleting, setDeleting] = useState<PurchaseOrder | null>(null)

  /*
   * The optional columns this browser shows, remembered across visits. Starts
   * at the default so the server's page and the first paint agree; a saved
   * choice is applied straight after (reading storage during render is what
   * hydration cannot forgive).
   */
  const [visibleCols, setVisibleCols] = useState<Set<string>>(new Set(ORDER_DEFAULT_COLS))
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ORDER_COLUMNS_STORAGE_KEY)
      if (!saved) return
      const known = new Set(ORDER_TOGGLEABLE.map((c) => c.key))
      setVisibleCols(new Set((JSON.parse(saved) as string[]).filter((k) => known.has(k))))
    } catch {
      // A corrupt or blocked store keeps the default columns.
    }
  }, [])
  const toggleColumn = (key: string) => {
    setVisibleCols((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try {
        window.localStorage.setItem(ORDER_COLUMNS_STORAGE_KEY, JSON.stringify([...next]))
      } catch {
        // The choice still holds for the rest of this visit.
      }
      return next
    })
  }
  const resetColumns = () => {
    setVisibleCols(new Set(ORDER_DEFAULT_COLS))
    try {
      window.localStorage.removeItem(ORDER_COLUMNS_STORAGE_KEY)
    } catch {
      // Same as above.
    }
  }
  const shownCols = ORDER_COLUMNS.filter((c) => c.locked || visibleCols.has(c.key))

  /*
   * Arriving from an enquiry's Order button.
   *
   * Read straight off `window.location` rather than through `useSearchParams`,
   * which would opt this whole page into a Suspense boundary for one optional
   * parameter. Runs once: the dialog's own close handler clears both the state
   * and the query string.
   *
   * A failure opens the blank order form and says why, rather than leaving the
   * buyer on a list with nothing having happened — they can still raise the
   * order by hand, which is what they would have done before any of this.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    // Arriving from the dashboard, which links to one order by its number.
    const q = params.get('q')
    if (q) {
      setSearch(q)
      setDebounced(q)
    }
    const id = params.get('fromEnquiry')
    const quoteId = params.get('fromQuote')
    if (!id || !quoteId) return
    let alive = true
    const openWith = (enquiry: EnquiryRecord) => {
      const quote = enquiry.quotes.find((q) => q.id === quoteId)
      if (!quote) {
        setError('That supplier is no longer on the enquiry.')
        setDialog({ open: true, record: null })
        return
      }
      setFromEnquiry({ enquiry, quote })
      setDialog({ open: true, record: null })
    }
    const handed = takeHandedEnquiry(id)
    if (handed) {
      openWith(handed)
      return
    }
    setOpeningEnquiry(true)
    void api
      .get<{ data: EnquiryRecord }>(`/purchase/enquiries/${id}`)
      .then((res) => {
        if (alive) openWith(res.data)
      })
      .catch((err) => {
        if (!alive) return
        setError(
          err instanceof ApiError
            ? `That enquiry could not be opened: ${err.message}`
            : 'That enquiry could not be opened.'
        )
        setDialog({ open: true, record: null })
      })
      .finally(() => {
        if (alive) setOpeningEnquiry(false)
      })
    return () => {
      alive = false
    }
  }, [])

  /*
   * Every supplier and every item, for the two filter dropdowns.
   *
   * The receipt screen scopes these to what is actually on a waiting order,
   * because that list was already sitting in the browser fully loaded. This
   * list is paginated at the server, so there is no free set of "suppliers on
   * this page" worth building — the master list is what a filter needs here,
   * fetched once rather than on every keystroke.
   */
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([])
  const [items, setItems] = useState<Array<{ id: string; name: string } & ShadeFields>>([])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, i] = await Promise.all([
          masterResource<{ id: string; name: string }>('suppliers').list({ limit: 500 }),
          // Every item, not the first 200 — switched-off ones too, as before,
          // since an old order can still be looked up by them.
          everyItem<{ id: string; name: string } & ShadeFields>(),
        ])
        if (cancelled) return
        setSuppliers([...s.data].sort((a, b) => a.name.localeCompare(b.name)))
        setItems([...i].sort((a, b) => a.name.localeCompare(b.name) || itemShade(a).localeCompare(itemShade(b))))
      } catch {
        // The filters just come up empty — the list itself still loads and
        // still works without them.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])

  /*
   * Only the newest request may fill the list. Two loads can be in flight at
   * once — the page's first, unfiltered one and the one a search starts — and
   * whichever answered last used to win, so a slow first reply could paint the
   * whole list over a search that had already narrowed it.
   */
  const latestLoad = useRef(0)

  const load = useCallback(async () => {
    const ticket = ++latestLoad.current
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<Paginated<PurchaseOrder>>(query(page, rowsPerPage))
      if (ticket !== latestLoad.current) return
      setRows(res.data)
      setTotal(res.pagination.total)
      setSummary((res as { summary?: { orders: number; cancelled: number; amount: number } }).summary ?? null)
    } catch (err) {
      if (ticket !== latestLoad.current) return
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing purchase orders.'
            : err.message
          : 'Could not reach the server. Is the API running?'
      )
      setRows([])
    } finally {
      if (ticket === latestLoad.current) setLoading(false)
    }
  }, [debounced, status, supplierId, itemId, fromDate, toDate, page, rowsPerPage])

  useEffect(() => {
    void load()
  }, [load])

  // Narrowing a filter while on page 3 would show an empty page 3 of a
  // shorter list, which reads as "nothing found" rather than "you moved".
  useEffect(() => {
    setPage(1)
  }, [debounced, status, supplierId, itemId, fromDate, toDate])

  const anyFilter = Boolean(search || status || supplierId || itemId || fromDate || toDate)

  /**
   * The list's query string, built once.
   *
   * The export calls this too. An exporter that assembled its own filters
   * would be one `if` away from handing somebody a spreadsheet of a different
   * list than the one on their screen, and nothing about the file would say so.
   */
  const query = (p: number, limit: number) => {
    const qs = new URLSearchParams({ page: String(p), limit: String(limit) })
    if (debounced) qs.set('q', debounced)
    if (status) qs.set('status', status)
    if (supplierId) qs.set('supplierId', supplierId)
    if (itemId) qs.set('itemId', itemId)
    if (fromDate) qs.set('from', fromDate)
    if (toDate) qs.set('to', toDate)
    return `/purchase/orders?${qs}`
  }

  const clearFilters = () => {
    setSearch('')
    setStatus('')
    setSupplierId('')
    setItemId('')
    setFromDate('')
    setToDate('')
  }

  /**
   * What goes in the spreadsheet.
   *
   * The eight columns on screen, plus the five that are on the order but not
   * on the row — the tax split, the discount and the delivery date. A list is
   * read; a spreadsheet is worked on, and the figures somebody is going to
   * total are exactly the ones the row had no width for.
   */
  const EXPORT_COLUMNS: ExportColumn<PurchaseOrder>[] = [
    { header: 'PO No', value: (po) => po.poNumber },
    { header: 'PO Date', value: (po) => asDate(po.poDate) },
    { header: 'Status', value: (po) => STATUS[po.status]?.label ?? po.status },
    { header: 'Supplier Name', value: (po) => po.supplier?.name ?? '' },
    { header: 'Supplier Code', value: (po) => po.supplier?.code ?? '' },
    { header: 'GSTIN', value: (po) => po.supplier?.gstin ?? '' },
    { header: 'Reference', value: (po) => po.reference ?? '' },
    { header: 'Purchase Enquiry No', value: (po) => po.enquiryNo ?? '' },
    { header: 'Delivery Date', value: (po) => asDate(po.deliveryDate) },
    { header: 'Items', value: (po) => (po.lines ?? []).length },
    { header: 'Subtotal', value: (po) => asNumber(po.subtotal) },
    { header: 'Discount', value: (po) => asNumber(po.discountAmount) },
    { header: 'Taxable', value: (po) => asNumber(po.taxableAmount) },
    { header: 'CGST', value: (po) => asNumber(po.cgst) },
    { header: 'SGST', value: (po) => asNumber(po.sgst) },
    { header: 'IGST', value: (po) => asNumber(po.igst) },
    { header: 'Other Charges', value: (po) => asNumber(po.otherCharges) },
    { header: 'Total Amount', value: (po) => asNumber(po.totalAmount) },
    { header: 'Files', value: (po) => po._count?.attachments ?? 0 },
    { header: 'Remark', value: (po) => po.remark ?? '' },
  ]

  /**
   * Every order the filters allow, not the twenty-five on this page.
   *
   * The API caps a request at 200, so this walks the pages. Somebody who has
   * filtered to a supplier and a month wants that month, and a file holding
   * only its first page would be wrong in the quietest possible way.
   */
  const exportList = async (format: ExportFormat) => {
    setError(null)
    try {
      const {
        rows: all,
        total,
        truncated,
      } = await fetchEveryPage<PurchaseOrder>((p) => query(p, 200))
      if (all.length === 0) {
        setMessage('Nothing to export — no orders match these filters.')
        return
      }
      await downloadRows({
        rows: all,
        columns: EXPORT_COLUMNS,
        name: 'purchase-orders',
        sheet: 'Purchase Orders',
        format,
      })
      setMessage(
        truncated
          ? `Exported the first ${all.length} of ${total} orders. Narrow the filters to get the rest.`
          : `Exported ${all.length} ${all.length === 1 ? 'order' : 'orders'}.`
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the export.')
    }
  }

  /**
   * The same filters, built as a report rather than as a grid.
   *
   * Every filter on this screen goes up with it — the search box and the item
   * picker included, which the report learned to take for exactly this. A
   * report that answered a different question from the one on screen, and
   * said nothing about it, would be worse than no button.
   *
   * The server does the work: it reads inside one transaction, so the file is
   * one moment rather than a stitch of several, and it is the only thing that
   * can count the charts in the finished file.
   */
  const exportReport = async () => {
    setError(null)
    try {
      const params: Record<string, string> = {}
      if (debounced) params.q = debounced
      if (status) params.status = status
      if (supplierId) params.supplierId = supplierId
      if (itemId) params.itemId = itemId
      if (fromDate) params.from = fromDate
      if (toDate) params.to = toDate
      setMessage(describeReport(await downloadReport('purchase-order-status', 'xlsx', params)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The report could not be built.')
    }
  }

  /*
   * Closing one line short, from the order it belongs to.
   *
   * The same two endpoints the goods-receipt screen has always called, the
   * same dialog, the same required reason — nothing about what happens is
   * different here. Only where it can be reached from is: this decision is
   * about an order, and a buyer chasing a supplier is looking at the order,
   * not at the receipts screen where it used to live alone.
   *
   * `pendingQty` is pinned to zero on the server and `receivedQty` is left
   * exactly as it was, so this never touches stock, a bill, or anything
   * already received. Reversible by the same reopen it always was.
   */
  const [lineConfirm, setLineConfirm] = useState<{
    type: 'close' | 'reopen'
    po: PurchaseOrder
    lineId: string
    itemName: string
    /** Decides whether the word is "Cancel" or "Close short". */
    receivedQty: string | number | null | undefined
  } | null>(null)

  const lineAction = async (
    po: PurchaseOrder,
    lineId: string,
    what: 'short-close' | 'reopen',
    reason?: string
  ) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(
        `/purchase/orders/${po.id}/lines/${lineId}/${what}`,
        what === 'short-close' ? { reason } : {}
      )
      setLineConfirm(null)
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that.')
    } finally {
      setBusy(false)
    }
  }

  /** Closing, reopening and "Close remaining" are for Super Admin, Admin, MD and Store Manager. */
  const mayClose = canCloseShort(currentUser()?.role)
  /** The lines "Close remaining" would close: still due and not already closed. */
  const openBalance = (po: PurchaseOrder) => (po.lines ?? []).filter((l) => !l.shortClosed && Number(l.pendingQty) > 0)
  const [closingRest, setClosingRest] = useState<PurchaseOrder | null>(null)
  const closeRemaining = async (po: PurchaseOrder, reason: string) => {
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const res = await api.patch<{ message?: string }>(`/purchase/orders/${po.id}/short-close`, { reason })
      setClosingRest(null)
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save that.')
    } finally {
      setBusy(false)
    }
  }

  const act = async (po: PurchaseOrder, what: 'cancel') => {
    if (!confirm(`Cancel ${po.poNumber}?`)) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/purchase/orders/${po.id}/${what}`, {})
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  /*
   * Deleting is not cancelling, and the wording says so.
   *
   * Cancelling keeps the order and records that it was called off, which is
   * what the file should show for a real order that fell through — and the
   * only way for one the supplier has had. Deleting is for a draft that should
   * never have been raised: a duplicate, a slip. The window asks which way
   * (27 Nov 2026): to the recycle bin, where it keeps its number, or for good,
   * which frees the number.
   */
  const remove = async (po: PurchaseOrder, choice: DeleteChoice) => {
    setDeleting(null)
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.delete<{ message?: string }>(
        `/purchase/orders/${po.id}${choice === 'permanent' ? '?permanent=1' : ''}`
      )
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete.')
    } finally {
      setBusy(false)
    }
  }

  /*
   * What can be done to one order — five things, in the order somebody
   * reaches for them.
   *
   * Shared by the table and the phone cards. Written once because these
   * conditions are the rules, and a second copy would eventually disagree
   * with this one about a live document.
   *
   * "Reopen as a draft" is gone. Correcting an order the supplier already had
   * used to mean pulling it back to a draft first, then editing, then sending
   * it again — three decisions for one intention, and it left the order
   * sitting as a draft if the buyer was interrupted halfway. Edit is offered
   * straight away now and the order stays sent; the note after saving is what
   * reminds them to send the new copy.
   *
   * "Mark as sent to supplier" is gone because saving the form already does
   * it, and "Goods receipt history" because it belongs on the goods receipt
   * screen, which is where it only ever led.
   */
  const rowActions = (po: PurchaseOrder): RowAction[] => {
    const items: RowAction[] = [
      {
        key: 'print',
        label: 'Print order',
        icon: <Printer size={15} />,
        href: `/print/purchase-order/${po.id}`,
        newTab: true,
      },
    ]

    // Correctable right up until the first delivery. After that the receipts
    // reconcile against these very lines, and the server refuses — replacing
    // a line that a receipt points at would cut the receipt loose.
    if (po.status === 'DRAFT' || po.status === 'SENT') {
      items.push({
        key: 'edit',
        label: 'Edit order',
        icon: <Pencil size={15} />,
        onClick: () => setDialog({ open: true, record: po }),
      })
    }

    // Leads to the receipt screen rather than opening a form here, so the
    // store keeper lands where the rest of the receiving work is.
    if (po.status === 'SENT' || po.status === 'PARTIALLY_RECEIVED') {
      items.push({
        key: 'receive',
        label: 'Receive goods',
        icon: <PackageCheck size={15} />,
        href: `/purchase/grn?receive=${po.id}`,
      })
    }

    // A draft cannot have had anything arrive against it, so it is the one
    // status with nothing to show.
    if (po.status !== 'DRAFT') {
      items.push({
        key: 'history',
        label: 'Goods receipt history',
        icon: <History size={15} />,
        onClick: () => setHistoryFor(po),
      })
    }

    // Every balance still due, closed in one go (an order nothing arrived on is cancelled instead).
    if (
      mayClose &&
      po.status === 'PARTIALLY_RECEIVED' &&
      openBalance(po).length > 0
    ) {
      items.push({
        key: 'close-remaining',
        label: 'Close remaining',
        icon: <Scissors size={15} />,
        onClick: () => setClosingRest(po),
      })
    }

    if (po.status !== 'CANCELLED' && po.status !== 'COMPLETED') {
      items.push({
        key: 'cancel',
        label: 'Cancel order',
        icon: <Ban size={15} />,
        onClick: () => void act(po, 'cancel'),
        danger: true,
      })
    }

    // Only a draft never sent to the supplier can be deleted — to the recycle
    // bin or for good (27 Nov 2026). An order the supplier has had is
    // cancelled instead, so it stays on record and keeps its number. Once
    // cancelled, an admin may delete it too (30 Nov 2026); the server still
    // refuses one with a receipt, bill or note against it.
    if (neverSentDraft(po) || (po.status === 'CANCELLED' && isAdminRole(currentUser()?.role))) {
      items.push({
        key: 'delete',
        label: 'Delete order',
        icon: <Trash2 size={15} />,
        onClick: () => setDeleting(po),
        danger: true,
      })
    }

    return items
  }

  const money = (v: string | number) =>
    Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

  const pages = Math.ceil(total / rowsPerPage) || 1

  return (
    <div className="space-y-5">
      {/* `gap-3` without `flex-wrap` — refresh, Export and the primary
        button sit beside the title on every width instead of dropping to
        a row of their own under it. The title takes a size down and the
        primary button loses its words below `sm`, which between them is
        what leaves the row enough space to still fit. */}
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Purchase Orders</h1>
          {/* Desk only. On a phone the screen is short and the heading
            already says what this is — the sentence under it cost a line of
            a list somebody is scrolling. */}
          <p className="page-subtitle hidden sm:block">What you have ordered from your suppliers</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <Link href="/purchase/dashboard" className="btn-secondary" aria-label="Dashboard">
            <LayoutDashboard size={15} /> <span className="hidden md:inline">Dashboard</span>
          </Link>
          <ColumnsButton columns={ORDER_TOGGLEABLE} visible={visibleCols} onToggle={toggleColumn} onReset={resetColumns} />
          <ExportButton onExport={exportList} onReport={exportReport} disabled={loading} />
          <button
            className="btn-primary"
            onClick={() => setDialog({ open: true, record: null })}
            aria-label="New Purchase Order"
            data-hotkey="new"
            aria-keyshortcuts="Alt+N"
          >
            <Plus size={15} /> <span className="hidden sm:inline">New Purchase Order</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}
      {message && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3">
          <p className="text-sm text-emerald-400">{message}</p>
        </div>
      )}

      <div className="glass-card overflow-hidden p-0">
        {/* ── Two rows on a phone, one flowing row at a desk ─────────────

          Five full-width controls stacked five deep took a third of a phone
          screen before a single order showed. Grouped, they take two rows:
          what you type and when, then the three things you pick.

          The grouping wrappers are `sm:contents`, so above a phone they stop
          existing and their children rejoin the one wrapping row they were
          always in. That keeps a single set of controls rather than one set
          per layout, which is how these bars end up disagreeing with
          themselves. */}
        <div className="border-border flex flex-col gap-2 border-b px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center">
          {/* Search on its own line at a phone width, the two dates on the
            one under it — sharing a row with a fixed-width date pair left
            the search box too narrow to read what was typed into it. See
            the same fix on Supplier Payments. `sm:contents` still
            dissolves both back into the one row a tablet or a desk has
            the width for. */}
          <div className="flex flex-col gap-2 sm:contents">
            {/* One box for words. It reaches the supplier as well as the order
              number, so typing "ambika" finds every order raised against them
              just as typing "PO-0006" finds the one order. */}
            <div className="border-field-edge bg-field flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 sm:min-w-[150px] sm:max-w-[190px] sm:basis-0 sm:px-2.5">
              {/* The glass costs 22px of a row that has two date boxes in it
                already, and a box you type into needs no icon to explain
                itself. Desk only. */}
              <Search size={14} className="text-muted-foreground hidden shrink-0 sm:block" />
              <input
                className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                placeholder="Search..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search purchase orders"
                title="Reaches the supplier as well as the order number"
                data-hotkey="search"
              />
            </div>

            {/* Two dates, not a preset list — the order date, so "what did we
              place between the 3rd and the 11th" is answered directly. The
              word between them is a desk luxury; on a phone the two boxes
              sitting against each other say the same thing for 18px less. */}
            <div className="flex shrink-0 items-center gap-1">
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[7.75rem] sm:flex-none sm:px-3 sm:text-xs"
                value={fromDate}
                max={toDate || undefined}
                onChange={(e) => setFromDate(e.target.value)}
                aria-label="From date"
              />
              <span className="text-muted-foreground hidden text-xs sm:inline">to</span>
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[7.75rem] sm:flex-none sm:px-3 sm:text-xs"
                value={toDate}
                min={fromDate || undefined}
                onChange={(e) => setToDate(e.target.value)}
                aria-label="To date"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 sm:contents">
            <SmartSelect
              className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-32 sm:flex-none sm:px-3 sm:text-xs"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              aria-label="Filter by supplier"
            >
              <option value="">All suppliers</option>
              {suppliers.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                </option>
              ))}
            </SmartSelect>

            <SmartSelect
              className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-36 sm:flex-none sm:px-3 sm:text-xs"
              value={itemId}
              onChange={(e) => setItemId(e.target.value)}
              aria-label="Filter by item"
            >
              <option value="">All items</option>
              {items.map((it) => (
                <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                  {it.name}
                </option>
              ))}
            </SmartSelect>

            <SmartSelect
              className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-36 sm:flex-none sm:px-3 sm:text-xs"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              {Object.entries(STATUS).map(([v, s]) => (
                <option key={v} value={v}>
                  {s.label}
                </option>
              ))}
            </SmartSelect>
          </div>

          <div className="flex items-center gap-2 sm:contents">
            {/* Only when it is doing something. A permanent Clear is a control
              that does nothing on the screen somebody usually sees. */}
            {anyFilter && (
              <button className="btn-ghost h-8 shrink-0 px-2 text-xs" onClick={clearFilters}>
                Clear
              </button>
            )}

            <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
              {total} {total === 1 ? 'order' : 'orders'}
            </span>
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-sm">Loading...</p>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-muted-foreground text-sm">
              No purchase orders yet. Create one to order fabric, buttons or trims.
            </p>
          </div>
        ) : (
          <div className="list-scope">
            {/* ── On a phone, not a table ──────────────────────────────────

              Ten columns cannot be made to fit 360px, and the honest options
              are a table you drag sideways or no table. Dragging lost: you
              cannot see the number and the total at the same time, the
              buttons are always off the edge you are not looking at, and
              every read costs two gestures.

              So on a narrow list each order is a block instead: the number
              and the status on the first line, the supplier under it, the
              money hard right, and the rest as label-and-value pairs that
              wrap. Nothing scrolls sideways at any width.

              Where it switches is decided by how wide the list is, not how
              wide the window is — those are two different numbers, and the
              sidebar between them is 260px and collapsible. See
              `.list-scope` in globals.css. */}
            <div className="list-cards divide-border divide-y">
              {rows.map((po) => {
                const s = STATUS[po.status] ?? { label: po.status, cls: 'badge-neutral' }
                const lines = po.lines ?? []
                const expanded = open === po.id
                const facts: { label: string; value: React.ReactNode }[] = [
                  { label: 'PO Date', value: formatDate(po.poDate) },
                  ...(po.enquiryNo
                    ? [
                        {
                          label: 'Enquiry',
                          value: <span className="font-mono">{po.enquiryNo}</span>,
                        },
                      ]
                    : []),
                  ...(po.reference ? [{ label: 'Reference', value: po.reference }] : []),
                ]

                return (
                  <div key={po.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {/* The number is the way to the printed order. The
                            goods receipt screen already puts this link on the
                            order it names, so one habit covers both screens. */}
                          <a
                            href={`/print/purchase-order/${po.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-xs teal-ink hover:underline"
                            title={`Open the printed sheet for ${po.poNumber}`}
                          >
                            {po.poNumber}
                          </a>
                          <span className={s.cls}>{s.label}</span>
                          {po._count?.attachments ? (
                            <button
                              type="button"
                              className="text-primary inline-flex items-center gap-0.5 text-[10px] underline"
                              onClick={() => setFilesFor(po)}
                            >
                              <Paperclip size={10} />
                              {po._count.attachments}
                            </button>
                          ) : null}
                        </div>
                        <p className="text-foreground mt-1 font-medium leading-snug">
                          {po.supplier?.name ?? '—'}
                        </p>
                        {po.supplier?.gstin && (
                          <p className="text-muted-foreground mt-0.5 font-mono text-[10px]">
                            {po.supplier.gstin}
                          </p>
                        )}
                      </div>
                      {/* The total goes top right rather than into the list of
                        pairs below. It is the figure somebody is scanning a
                        list of orders for. */}
                      <span className="text-foreground shrink-0 text-right font-semibold tabular-nums">
                        ₹{money(po.totalAmount)}
                      </span>
                    </div>

                    <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      {facts.map((f) => (
                        <Fragment key={f.label}>
                          <dt className="text-muted-foreground">{f.label}</dt>
                          <dd className="text-foreground min-w-0 break-words">{f.value}</dd>
                        </Fragment>
                      ))}
                      <dt className="text-muted-foreground">Items</dt>
                      <dd className="text-foreground min-w-0">
                        {lines.length === 0 ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <>
                            {lines.length} {lines.length === 1 ? 'item' : 'items'}
                            {(() => {
                              const p = itemsPreview(lines.map((l) => nameWithShade(l.item)))
                              return (
                                p.shown && (
                                  <span className="text-muted-foreground" title={p.full}>
                                    {' '}
                                    · {p.shown}
                                    {p.extra}
                                  </span>
                                )
                              )
                            })()}
                          </>
                        )}
                      </dd>
                      {lines.length > 0 && (
                        <>
                          <dt className="text-muted-foreground">Total qty</dt>
                          <dd className="text-foreground min-w-0">
                            {(() => {
                              const p = totalQtyByUnit(lines)
                              return (
                                <span title={p.full}>
                                  {p.shown}
                                  {p.extra}
                                </span>
                              )
                            })()}
                          </dd>
                        </>
                      )}
                    </dl>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      {/* A worded button, not a chevron. On a phone there is
                        room to say what it opens, and a 12px arrow is a poor
                        target for a thumb. */}
                      <button
                        onClick={() => setOpen(expanded ? null : po.id)}
                        disabled={lines.length === 0}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          lines.length === 0
                            ? 'text-muted-foreground cursor-not-allowed opacity-50'
                            : 'bg-primary/10 text-primary hover:bg-primary/20'
                        }`}
                        aria-expanded={expanded}
                      >
                        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {expanded ? 'Hide items' : 'Item details'}
                      </button>
                      <ActionMenu label={`Actions for ${po.poNumber}`} items={rowActions(po)} />
                    </div>

                    {expanded && lines.length > 0 && (
                      <div className="border-border bg-secondary/40 mt-2.5 max-h-[22rem] space-y-2 overflow-y-auto rounded-lg border p-2">
                        {viewRows(lines).map((v, i) => {
                          // A fabric bought in colours: its name, its colours under it, its total.
                          if (v.kind !== 'line') {
                            const f = groupFigures(v.block.rows)
                            return v.kind === 'head' ? (
                              <div key={`head-${i}`} className="px-1 pt-1">
                                <p className="text-foreground text-sm font-semibold leading-snug">
                                  {v.block.no}. {v.block.parent.name}
                                </p>
                                <p className="text-muted-foreground text-[11px]">
                                  <span className="font-mono">{v.block.parent.code}</span> · {f.colours}
                                  {f.note ? ` · ${f.note}` : ''}
                                </p>
                              </div>
                            ) : (
                              <p key={`total-${i}`} className="text-foreground ml-3 flex justify-between px-1 text-xs font-semibold">
                                <span>Line {v.block.no} total</span>
                                <span className="tabular-nums">{[f.qty, `₹${money(f.amount)}`].filter(Boolean).join(' · ')}</span>
                              </p>
                            )
                          }
                          const line = v.line
                          const cat = line.item?.category
                          const parent = cat?.parent
                          return (
                            <div
                              key={line.itemId + i}
                              className={`border-border bg-card rounded-lg border p-2.5 ${v.inGroup ? 'border-l-primary/40 ml-3 border-l-2' : ''}`}
                            >
                              <p className="text-foreground text-sm font-medium leading-snug">
                                {line.item?.name ?? '—'}
                              </p>
                              {itemShade(line.item) && (
                                <p className="text-muted-foreground mt-0.5 text-[11px]">{itemShade(line.item)}</p>
                              )}
                              <p className="text-muted-foreground mt-0.5 truncate text-[10px]">
                                <span className="font-mono">{line.item?.code ?? '—'}</span>
                                {parent?.name || cat?.name ? (
                                  <> · {parent?.name ?? cat?.name}</>
                                ) : null}
                                {line.item?.hsnCode && (
                                  <>
                                    {' '}
                                    · <span className="font-mono">HSN: {line.item.hsnCode}</span>
                                  </>
                                )}
                              </p>
                              {/* Three figures across, because they are read
                                together: how many, at what, to what. */}
                              <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                                {[
                                  [
                                    'Qty',
                                    `${Number(line.qty)} ${line.item?.uom?.symbol ?? ''}`.trim(),
                                  ],
                                  ['Rate', `₹${money(line.unitRate)}`],
                                  ['Amount', `₹${money(line.amount ?? 0)}`],
                                ].map(([label, value], n) => (
                                  <div key={label} className={n === 2 ? 'text-right' : ''}>
                                    <dt className="text-muted-foreground text-[10px] uppercase tracking-wider">
                                      {label}
                                    </dt>
                                    <dd
                                      className={`text-foreground tabular-nums ${
                                        n === 2 ? 'font-medium' : ''
                                      }`}
                                    >
                                      {value}
                                    </dd>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="list-rows w-full">
              {/* Columns from ORDER_COLUMNS: the ones always there, and the ones
                  this browser chose (Columns button). Sized by their content,
                  long names and item lists cut short with the whole of them on
                  hover, so the spare width is shared out evenly rather than all
                  landing beside the items. Narrower than the columns need, the
                  table scrolls sideways instead of hiding any. */}
              <ScrollableTable>
              <table className="data-table table-compact min-w-full">
                <thead>
                  {/* Filled, not just underlined: a tint says where the list starts. */}
                  <tr className="bg-secondary">
                    <th style={{ width: 44 }} />
                    {shownCols.map((c) => (
                      <th
                        key={c.key}
                        className={`whitespace-nowrap ${c.headClass ?? ''} ${c.key === 'status' ? PINNED_STATUS : ''} ${c.key === 'status' ? 'bg-secondary' : ''}`}
                        style={c.key === 'status' ? { right: ACTIONS_WIDTH } : undefined}
                      >
                        {c.label}
                      </th>
                    ))}
                    {/* Pinned to the right edge, as on Goods Receipt: a row can be acted on however far the table is scrolled. */}
                    <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ width: ACTIONS_WIDTH }} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((po, ri) => {
                    const s = STATUS[po.status] ?? { label: po.status, cls: 'badge-neutral' }
                    const lines = po.lines ?? []
                    const expanded = open === po.id
                    return (
                      <Fragment key={po.id}>
                        <tr data-row tabIndex={ri === 0 ? 0 : -1}>
                          <td>
                            {/* Item code, category and quantity belong to a line, not
                            to the order — a four-item order has four of each — so
                            they open underneath rather than being flattened into
                            a column that could only ever show the first one. */}
                            <button
                              className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                                lines.length === 0
                                  ? 'text-muted-foreground cursor-not-allowed opacity-50'
                                  : 'bg-primary/10 text-primary hover:bg-primary/20'
                              }`}
                              onClick={() => setOpen(expanded ? null : po.id)}
                              disabled={lines.length === 0}
                              title={expanded ? 'Hide items' : 'Show items'}
                              aria-label={`${expanded ? 'Hide' : 'Show'} items on ${po.poNumber}`}
                              aria-expanded={expanded}
                              data-row-open
                            >
                              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </button>
                          </td>
                          {shownCols.map((c) => {
                            let cell: React.ReactNode
                            switch (c.key) {
                              case 'number':
                                cell = (
                                  <a
                                    href={`/print/purchase-order/${po.id}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="teal-ink font-mono text-[12.5px] font-semibold hover:underline"
                                    title={`Open the printed sheet for ${po.poNumber}`}
                                  >
                                    {po.poNumber}
                                  </a>
                                )
                                break
                              case 'supplier':
                                cell = (
                                  <>
                                    {/* Capped: one long trading name must not push the figures off the edge. */}
                                    <div className="text-foreground max-w-[16rem] truncate text-[13px] font-medium" title={po.supplier?.name}>
                                      {po.supplier?.name}
                                    </div>
                                    {po.supplier?.gstin && (
                                      <div className="text-muted-foreground font-mono text-[10.5px] leading-tight">{po.supplier.gstin}</div>
                                    )}
                                  </>
                                )
                                break
                              case 'date':
                                cell = <span className="text-[13px]">{formatDate(po.poDate)}</span>
                                break
                              case 'reference':
                                // Reference and enquiry are both somebody else's paperwork: one column, the enquiry under it.
                                cell =
                                  po.reference || po.enquiryNo ? (
                                    <>
                                      <div className="text-foreground max-w-[12rem] truncate text-[13px]" title={po.reference ?? undefined}>
                                        {po.reference || <span className="font-mono">{po.enquiryNo}</span>}
                                      </div>
                                      {po.reference && po.enquiryNo && (
                                        <div className="text-muted-foreground max-w-[12rem] truncate font-mono text-[10.5px] leading-tight">
                                          Enq: {po.enquiryNo}
                                        </div>
                                      )}
                                    </>
                                  ) : (
                                    <span className="text-muted-foreground">—</span>
                                  )
                                break
                              case 'items':
                                if (lines.length === 0) cell = <span className="text-muted-foreground">—</span>
                                else {
                                  const p = itemsPreview(lines.map((l) => nameWithShade(l.item)))
                                  cell = (
                                    <>
                                      <div className="text-foreground truncate text-[13px]">
                                        {lines.length} {lines.length === 1 ? 'item' : 'items'}
                                      </div>
                                      <div className="text-muted-foreground truncate text-[10.5px] leading-tight" title={p.full}>
                                        {p.shown}
                                        {p.extra}
                                      </div>
                                    </>
                                  )
                                }
                                break
                              case 'totalQty':
                                if (lines.length === 0) cell = <span className="text-muted-foreground">—</span>
                                else {
                                  // Grouped by unit: metres of fabric and pieces of button do not add up.
                                  const p = totalQtyByUnit(lines)
                                  cell = (
                                    <span className="text-[13px]" title={p.full}>
                                      {p.shown}
                                      {p.extra}
                                    </span>
                                  )
                                }
                                break
                              case 'total':
                                cell = <span className="text-[13.5px]">₹{money(po.totalAmount)}</span>
                                break
                              case 'status':
                                cell = <span className={s.cls}>{s.label}</span>
                                break
                              case 'files':
                                cell = (
                                  <FilesCell
                                    count={po._count?.attachments ?? 0}
                                    onOpen={() => setFilesFor(po)}
                                    what={`attached to ${po.poNumber}`}
                                  />
                                )
                                break
                            }
                            return (
                              <td
                                key={c.key}
                                className={`align-middle ${c.cellClass ?? ''} ${c.key === 'status' ? `${PINNED_STATUS} bg-card` : ''}`}
                                style={c.key === 'status' ? { right: ACTIONS_WIDTH } : undefined}
                              >
                                {cell}
                              </td>
                            )
                          })}
                          <td className="border-border bg-card sticky right-0 z-10 whitespace-nowrap border-l text-right">
                            <div className="flex justify-end">
                              <ActionMenu
                                label={`Actions for ${po.poNumber}`}
                                items={rowActions(po)}
                              />
                            </div>
                          </td>
                        </tr>

                        {expanded && lines.length > 0 && (
                          <tr>
                            {/* The lines, in a panel of their own on a tinted
                            strip rather than loose under the row. Without the
                            inset the inner table's first row sat flush
                            against the order above it and read as a tenth
                            column of that row. */}
                            <td colSpan={shownCols.length + 2} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                              <RowPanel
                                icon={FileText}
                                title="Item Details"
                                note={`${lines.length} ${
                                  lines.length === 1 ? 'line' : 'lines'
                                } on ${po.poNumber}`}
                              >
                                <table className="subtable w-full table-fixed">
                                  <thead className="sticky top-0 z-10">
                                    <tr>
                                      {INNER_COLS.map(({ label: h, width }) => (
                                        <th
                                          key={h}
                                          style={width ? { width } : undefined}
                                          className={
                                            INNER_NUMERIC.includes(h) ? 'text-right' : undefined
                                          }
                                        >
                                          {h}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {viewRows(lines).map((v, i) => {
                                      // A fabric bought in colours: a heading row, its
                                      // colour rows set in under it, and its total.
                                      if (v.kind !== 'line') {
                                        const f = groupFigures(v.block.rows)
                                        return v.kind === 'head' ? (
                                          <tr key={`head-${i}`} className="bg-secondary/40 border-border/40 border-b">
                                            <td className="text-muted-foreground whitespace-nowrap px-3 py-1.5 font-mono text-xs">
                                              {v.block.parent.code}
                                            </td>
                                            <td colSpan={INNER_COLS.length - 1} className="px-3 py-1.5 text-xs">
                                              <span className="text-foreground font-semibold">
                                                {v.block.no}. {v.block.parent.name}
                                              </span>
                                              <span className="text-muted-foreground text-[10px]">
                                                {' · '}
                                                {f.colours}
                                                {f.note ? ` · ${f.note}` : ''}
                                              </span>
                                            </td>
                                          </tr>
                                        ) : (
                                          <tr key={`total-${i}`} className="border-border/40 border-b font-semibold">
                                            <td />
                                            <td colSpan={3} className="px-3 py-1.5 text-xs">
                                              Line {v.block.no} total
                                            </td>
                                            <td className="whitespace-nowrap px-3 py-1.5 text-right text-xs tabular-nums">{f.qty}</td>
                                            <td colSpan={3} />
                                            <td className="text-right tabular-nums">₹{money(f.amount)}</td>
                                          </tr>
                                        )
                                      }
                                      const line = v.line
                                      // An item is filed under one category, which may
                                      // itself sit under a parent. Where it does, the
                                      // parent is the category and the item's own is the
                                      // subcategory; where it does not, there is no
                                      // subcategory to show.
                                      const cat = line.item?.category
                                      const parent = cat?.parent
                                      return (
                                        <tr
                                          key={line.itemId + i}
                                          className="border-border/40 border-b last:border-0"
                                        >
                                          <td className="text-muted-foreground whitespace-nowrap px-3 py-1.5 font-mono text-xs">
                                            {line.item?.code ?? '—'}
                                          </td>
                                          <td className={`px-3 py-1.5 ${v.inGroup ? 'border-l-primary/40 border-l-2 !pl-5' : ''}`}>
                                            <div className="text-foreground truncate text-xs">
                                              {line.item?.name ?? '—'}
                                            </div>
                                            {itemShade(line.item) && (
                                              <div className="text-muted-foreground truncate text-[10px] leading-tight">
                                                {itemShade(line.item)}
                                              </div>
                                            )}
                                            {(line.description || line.item?.hsnCode) && (
                                              <div className="text-muted-foreground truncate text-[10px] leading-tight">
                                                {line.description}
                                                {line.description && line.item?.hsnCode
                                                  ? ' · '
                                                  : ''}
                                                {line.item?.hsnCode
                                                  ? `HSN: ${line.item.hsnCode}`
                                                  : ''}
                                              </div>
                                            )}
                                          </td>
                                          <td>
                                            {line.style?.code || line.styleNo ? (
                                              <>
                                                <div className="text-foreground truncate font-mono text-xs">
                                                  {line.style?.code ?? line.styleNo}
                                                </div>
                                                {line.style?.name && (
                                                  <div className="text-muted-foreground truncate text-[10px] leading-tight">
                                                    {line.style.name}
                                                  </div>
                                                )}
                                              </>
                                            ) : (
                                              <span className="text-muted-foreground">—</span>
                                            )}
                                          </td>
                                          <td>
                                            {(parent?.name ?? cat?.name) ? (
                                              <>
                                                <div className="text-foreground truncate">
                                                  {parent?.name ?? cat?.name}
                                                </div>
                                                {parent && cat?.name && (
                                                  <div className="text-muted-foreground truncate text-[10px] leading-tight">
                                                    {cat.name}
                                                  </div>
                                                )}
                                              </>
                                            ) : (
                                              <span className="text-muted-foreground">—</span>
                                            )}
                                          </td>
                                          <td className="whitespace-nowrap px-3 py-1.5 text-right text-xs tabular-nums">
                                            {Number(line.qty)} {line.item?.uom?.symbol ?? ''}
                                            {line.shortClosed ? (
                                              <div
                                                className="mt-0.5 whitespace-normal text-[10px] font-normal normal-case text-amber-500"
                                                title={line.shortCloseReason ?? undefined}
                                              >
                                                {shortCloseNoun(line.receivedQty)}
                                                {line.id &&
                                                  mayClose &&
                                                  (po.status === 'SENT' ||
                                                    po.status === 'PARTIALLY_RECEIVED') && (
                                                    <button
                                                      type="button"
                                                      className="text-muted-foreground hover:text-foreground ml-1.5 underline underline-offset-2"
                                                      onClick={() =>
                                                        setLineConfirm({
                                                          type: 'reopen',
                                                          po,
                                                          lineId: line.id!,
                                                          itemName: nameInWords(line.item) ?? 'this line',
                                                          receivedQty: line.receivedQty,
                                                        })
                                                      }
                                                    >
                                                      Reopen
                                                    </button>
                                                  )}
                                              </div>
                                            ) : (
                                              (po.status === 'SENT' ||
                                                po.status === 'PARTIALLY_RECEIVED') &&
                                              Number(line.pendingQty) > 0 && (
                                                <div className="text-muted-foreground mt-0.5 whitespace-normal text-[10px] font-normal normal-case">
                                                  {Number(line.pendingQty)} pending
                                                  {/* Beside the number it acts on, rather
                                                    than in a menu at the end of the row —
                                                    the decision is about this line's
                                                    balance and nothing else on the row. */}
                                                  {line.id && mayClose && (
                                                    <button
                                                      type="button"
                                                      className="text-muted-foreground hover:text-foreground ml-1.5 underline underline-offset-2"
                                                      onClick={() =>
                                                        setLineConfirm({
                                                          type: 'close',
                                                          po,
                                                          lineId: line.id!,
                                                          itemName: nameInWords(line.item) ?? 'this line',
                                                          receivedQty: line.receivedQty,
                                                        })
                                                      }
                                                      title={`Say the rest of ${nameInWords(line.item) ?? 'this line'} is not coming`}
                                                    >
                                                      {shortCloseVerb(line.receivedQty)}
                                                    </button>
                                                  )}
                                                </div>
                                              )
                                            )}
                                          </td>
                                          <td className="text-right tabular-nums">
                                            ₹{money(line.unitRate)}
                                          </td>
                                          {/* A discount is stored as a percentage
                                            whatever was typed into the form, so it
                                            is shown as one. A dash rather than 0%,
                                            because nothing was taken off. */}
                                          <td className="text-right tabular-nums">
                                            {Number(line.discount) > 0 ? (
                                              `${Number(line.discount)}%`
                                            ) : (
                                              <span className="text-muted-foreground">—</span>
                                            )}
                                          </td>
                                          <td className="text-right tabular-nums">
                                            {Number(line.gstRate) > 0 ? (
                                              `${Number(line.gstRate)}%`
                                            ) : (
                                              <span className="text-muted-foreground">—</span>
                                            )}
                                          </td>
                                          <td className="text-right font-medium tabular-nums">
                                            ₹{money(line.amount ?? 0)}
                                          </td>
                                        </tr>
                                      )
                                    })}
                                  </tbody>
                                </table>
                              </RowPanel>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
                {/* The totals line (owner, 11 Dec 2026, the ledger grid): the value of every order
                    the search and filters match — not only this page — under its own column. */}
                {summary && shownCols.some((c) => c.key === 'total') && (() => {
                  const at = shownCols.findIndex((c) => c.key === 'total')
                  return (
                    <tfoot>
                      <tr className="bg-secondary/70 text-foreground font-semibold">
                        <td colSpan={1 + at} className="whitespace-nowrap px-3 py-2.5">
                          Total · {summary.orders.toLocaleString('en-IN')} {summary.orders === 1 ? 'order' : 'orders'}
                          {summary.cancelled ? <span className="text-muted-foreground font-normal"> · {summary.cancelled} cancelled left out</span> : null}
                        </td>
                        <td data-total="amount" className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                          ₹{money(summary.amount)}
                        </td>
                        <td colSpan={shownCols.length - at} />
                      </tr>
                    </tfoot>
                  )
                })()}
              </table>
              </ScrollableTable>
            </div>
          </div>
        )}

        <Pagination page={page} pages={pages} onPageChange={setPage} busy={loading} />

        {/* Inside the card, against the list it is about.

          Loose underneath it sat on the page background as a grey sentence
          with nothing to attach it to, and read as a caption for the whole
          screen rather than the rule that decides which of those buttons a
          row gets. */}
        <div className="border-border bg-secondary/40 flex items-start gap-2 border-t px-4 py-2">
          <Info size={14} className="text-primary mt-0.5 shrink-0" />
          <p className="text-muted-foreground text-xs">
            An order can be changed until the first delivery arrives against it. Change one the
            supplier already has, and send them the new print — they are working from the old paper
            until you do.
          </p>
        </div>
      </div>

      {/* Fetching the enquiry behind an Order click. Without this the list sat
      empty for seconds with nothing to say the form was on its way. */}
      {openingEnquiry && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 backdrop-blur-[1px]"
        >
          <div className="bg-card border-border flex items-center gap-3 rounded-xl border px-5 py-4 shadow-lg">
            <Loader2 size={18} className="text-primary animate-spin" />
            <div>
              <p className="text-foreground text-sm font-medium">Opening the purchase order…</p>
              <p className="text-muted-foreground text-xs">
                Bringing over the supplier, items and rates from his PI.
              </p>
            </div>
          </div>
        </div>
      )}

      <PurchaseOrderDialog
        open={dialog.open}
        record={dialog.record}
        fromEnquiry={fromEnquiry}
        onClose={() => {
          setDialog({ open: false, record: null })
          // Dropped on close, and the query string with it, or coming back to
          // this screen later would silently reopen against the same enquiry.
          setFromEnquiry(null)
          window.history.replaceState(null, '', '/purchase/orders')
        }}
        onSaved={() => {
          // Correcting an order the supplier already holds makes their copy
          // wrong, and nothing else in the system will tell them. This does.
          if (dialog.record?.status === 'SENT') {
            setMessage(
              `${dialog.record.poNumber} has been changed. The supplier is holding the old paper — send them the new print.`
            )
          }
          void load()
        }}
      />

      {historyFor && (
        <GoodsReceiptHistoryDialog
          poId={historyFor.id}
          poNumber={historyFor.poNumber}
          supplierName={historyFor.supplier?.name}
          onClose={() => setHistoryFor(null)}
        />
      )}

      {deleting && (
        <DeleteOrderDialog
          number={deleting.poNumber}
          sent={!neverSentDraft(deleting)}
          onChoose={(choice) => void remove(deleting, choice)}
          onCancel={() => setDeleting(null)}
        />
      )}

      {filesFor && (
        <OrderAttachmentsDialog
          docId={filesFor.id}
          docNumber={filesFor.poNumber}
          onClose={() => setFilesFor(null)}
        />
      )}

      {/* The same dialog and the same words as the receipts screen, because it
        is the same decision being taken from a different desk. */}
      {lineConfirm && (
        <ReasonDialog
          title={
            lineConfirm.type === 'close'
              ? `${shortCloseVerb(lineConfirm.receivedQty)} ${lineConfirm.itemName}?`
              : `Reopen ${lineConfirm.itemName}?`
          }
          description={
            lineConfirm.type === 'close'
              ? wasNeverReceived(lineConfirm.receivedQty)
                ? `Nothing has ever been received against this line on ${lineConfirm.po.poNumber} — it will be marked as never coming.`
                : `This says the rest of it is not coming — it does not touch what has already ` +
                  `been received against ${lineConfirm.po.poNumber}.`
              : `It will count as pending again on ${lineConfirm.po.poNumber}.`
          }
          confirmLabel={
            lineConfirm.type === 'close' ? shortCloseVerb(lineConfirm.receivedQty) : 'Reopen'
          }
          danger={lineConfirm.type === 'close'}
          requireReason={lineConfirm.type === 'close'}
          minLength={1}
          busy={busy}
          onCancel={() => setLineConfirm(null)}
          onConfirm={(reason) =>
            void lineAction(
              lineConfirm.po,
              lineConfirm.lineId,
              lineConfirm.type === 'close' ? 'short-close' : 'reopen',
              reason
            )
          }
        />
      )}

      {/* Every balance still due on the order, closed with one reason. */}
      {closingRest && (
        <ReasonDialog
          title={`Close what remains of ${closingRest.poNumber}?`}
          description="These lines will stop counting as pending. What has already arrived is not touched, and each line can be reopened if the goods turn up after all."
          confirmLabel="Close remaining"
          danger
          requireReason
          minLength={1}
          busy={busy}
          onCancel={() => setClosingRest(null)}
          onConfirm={(reason) => void closeRemaining(closingRest, reason)}
        >
          <ul className="border-border divide-border max-h-56 divide-y overflow-y-auto rounded-md border text-sm">
            {openBalance(closingRest).map((l) => (
              <li key={l.id ?? nameInWords(l.item)} className="flex items-start justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 break-words">{nameInWords(l.item) ?? 'A line'}</span>
                <span className="shrink-0 tabular-nums">
                  {Number(l.pendingQty)} {l.item?.uom?.symbol ?? ''}
                </span>
              </li>
            ))}
          </ul>
        </ReasonDialog>
      )}
    </div>
  )
}
