'use client'

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  Plus,
  Pencil,
  Printer,
  Search,
  RefreshCw,
  AlertCircle,
  Ban,
  ChevronDown,
  ChevronRight,
  Eye,
  Paperclip,
  FileText,
  Undo2,
  PackageMinus,
  Trash2,
} from 'lucide-react'
import { api, ApiError, masterResource, type Paginated } from '@/lib/api'
import { PurchaseBillDialog, type PurchaseBill } from '@/components/purchase/PurchaseBillDialog'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { BillItems, BillDetailDialog, BillFilesDialog, posOnBill } from '@/components/purchase/BillDetail'
import { Pagination } from '@/components/tables/Pagination'
import { ExportButton } from '@/components/tables/ExportButton'
import { describeReport, downloadReport, openRegisterPrint } from '@/lib/reportDownload'
import {
  asDate,
  asNumber,
  downloadRows,
  fetchEveryPage,
  type ExportColumn,
  type ExportFormat,
} from '@/lib/export'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { PurchaseNoteDialog } from '@/components/purchase/PurchaseNoteDialog'
import { ReturnChallanDialog } from '@/components/purchase/ReturnChallanDialog'
import { PurchaseDeleteDialog, useCanDeletePurchase, type DeleteTarget } from '@/components/purchase/PurchaseDeleteDialog'
import { FilesCell } from '@/components/tables/FilesCell'
import { RowPanel } from '@/components/tables/RowPanel'
import { useAppSettings } from '@/lib/appSettings'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { OutwardStickers } from '@/components/packages/OutwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'

const STATUS: Record<string, { label: string; cls: string }> = {
  UNPAID: { label: 'Unpaid', cls: 'badge-warning' },
  PARTIAL: { label: 'Part paid', cls: 'badge-info' },
  PAID: { label: 'Paid', cls: 'badge-success' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-neutral' },
}

const money = (v: string | number) =>
  Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * The goods receipts a bill was raised from, without repeats.
 *
 * One bill routinely settles several — a supplier ships through the week and
 * invoices once — so this is a list, not a field. A bill with none behind it
 * was typed by hand, which is legitimate for a service or a transporter.
 */
const receiptsOn = (bill: PurchaseBill): string[] => [
  ...new Set(
    (bill.lines ?? []).map((l) => l.grnLine?.grn?.grnNumber).filter((n): n is string => Boolean(n))
  ),
]

/**
 * How many files sit behind a bill, counting the order's and each receipt's.
 *
 * A bill holds no files of its own — the quotation is on the order and the
 * challan on the receipt — so this counts by id across both, or a receipt
 * reached through two lines would be counted twice.
 */
const fileCountOn = (bill: PurchaseBill): number => {
  const ids = new Set<string>()
  for (const f of bill.po?.attachments ?? []) ids.add(f.id)
  for (const l of bill.lines ?? []) {
    for (const f of l.grnLine?.grn?.attachments ?? []) ids.add(f.id)
  }
  return ids.size
}

function PurchaseBillsTable() {
  const { rowsPerPage } = useAppSettings()

  const [rows, setRows] = useState<PurchaseBill[]>([])
  const [total, setTotal] = useState(0)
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
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [page, setPage] = useState(1)

  /*
   * Every supplier and every item, for the filter dropdowns.
   *
   * This list is paginated at the server, so there is no free set of
   * "suppliers on this page" worth building — the master list is what a
   * filter needs here, fetched once rather than on every keystroke.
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
          // since an old bill can still be looked up by them.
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
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<{
    open: boolean
    record: PurchaseBill | null
    expense?: boolean
  }>({
    open: false,
    record: null,
  })
  /** The one bill whose items are showing. One at a time, so the list stays a list. */
  const [expanded, setExpanded] = useState<string | null>(null)
  /** The bill open in the full detail window. */
  const [detail, setDetail] = useState<PurchaseBill | null>(null)
  /** The bill whose files are open on their own, from the paperclip. */
  const [filesFor, setFilesFor] = useState<PurchaseBill | null>(null)

  /*
   * Arriving from "Book a bill for this" on a goods receipt.
   *
   * The receipt's id travels in the address rather than in shared state so the
   * link is an ordinary link — it survives a new tab, a refresh and the back
   * button, none of which a click handler would.
   */
  const router = useRouter()
  const searchParams = useSearchParams()
  const fromGrn = searchParams.get('fromGrn')
  /** The last save came back with something to say: stay on this list to say it. */
  const savedSaid = useRef(false)

  /*
   * A search handed over in the address — the link from a return challan to
   * the document next to it in the chain. Without it the link lands on the
   * whole list and the clerk types the number they just clicked.
   */
  useEffect(() => {
    const q = searchParams.get('q')
    if (q) {
      setSearch(q)
      setDebounced(q)
    }
  }, [searchParams])

  /**
   * One receipt, or several separated by commas.
   *
   * A row's own "Add bill" sends one. "Bill together" on the receipts screen
   * sends the whole ticked set, because a supplier's one invoice routinely
   * covers a week of deliveries. Memoised because the dialog gathers on the
   * identity of this array, and a fresh one every render would gather twice.
   */
  const fromGrnIds = useMemo(() => (fromGrn ? fromGrn.split(',').filter(Boolean) : null), [fromGrn])

  useEffect(() => {
    if (fromGrn) setDialog({ open: true, record: null })
  }, [fromGrn])

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 350)
    return () => clearTimeout(t)
  }, [search])

  /**
   * The list's query string, built once, so the export and the screen can
   * never describe two different lists.
   */
  const query = (p: number, limit: number) => {
    // Goods bills only. Expense and service bills have their own screen under
    // Services & Expenses, with the TDS columns they need.
    const qs = new URLSearchParams({ page: String(p), limit: String(limit), kind: 'goods' })
    if (debounced) qs.set('q', debounced)
    if (status) qs.set('status', status)
    if (supplierId) qs.set('supplierId', supplierId)
    if (itemId) qs.set('itemId', itemId)
    if (fromDate) qs.set('from', fromDate)
    if (toDate) qs.set('to', toDate)
    if (overdueOnly) qs.set('overdue', 'true')
    return `/purchase/bills?${qs}`
  }

  /**
   * One row per bill.
   *
   * Every column here is money or a date belonging to the bill as a whole, so
   * repeating it down the bill's lines would double-count the first time
   * anybody put a sum under Total — which is the first thing anybody does.
   * The item detail lives on the goods receipt export, where there is no money
   * to double.
   */
  const EXPORT_COLUMNS: ExportColumn<PurchaseBill>[] = [
    // The list's own order and names first (owner, 14 Dec 2026), then the rest.
    { header: 'Purchase Bill No.', value: (b) => b.billNumber },
    { header: 'Supplier Name', value: (b) => b.supplier?.name ?? '' },
    { header: 'Supplier Bill No.', value: (b) => b.supplierInvoiceNo ?? '' },
    { header: 'Supplier Bill Date', value: (b) => asDate(b.supplierInvoiceDate) },
    { header: 'Bill Date', value: (b) => asDate(b.billDate) },
    { header: 'GRN No.', value: (b) => receiptsOn(b).join(', ') },
    { header: 'PO No.', value: (b) => posOnBill(b).join(', ') },
    { header: 'Due Date', value: (b) => asDate(b.dueDate) },
    { header: 'Bill Amount', value: (b) => asNumber(b.totalAmount) },
    { header: 'Paid Amount', value: (b) => asNumber(b.paidAmount) },
    { header: 'Outstanding Amount', value: (b) => asNumber(b.balanceAmount) },
    { header: 'Payment Status', value: (b) => STATUS[b.status]?.label ?? b.status },
    { header: 'Supplier Code', value: (b) => b.supplier?.code ?? '' },
    { header: 'GSTIN', value: (b) => b.supplier?.gstin ?? '' },
    { header: 'Subtotal', value: (b) => asNumber(b.subtotal) },
    { header: 'Discount', value: (b) => asNumber(b.discountAmount) },
    { header: 'Taxable', value: (b) => asNumber(b.taxableAmount) },
    { header: 'CGST', value: (b) => asNumber(b.cgst) },
    { header: 'SGST', value: (b) => asNumber(b.sgst) },
    { header: 'IGST', value: (b) => asNumber(b.igst) },
    { header: 'Round Off', value: (b) => asNumber(b.roundOff) },
    { header: 'TDS Section', value: (b) => b.tdsSection ?? '' },
    { header: 'TDS', value: (b) => asNumber(b.tdsAmount) },
    { header: 'Reverse Charge', value: (b) => (b.isReverseCharge ? 'Yes' : 'No') },
    { header: 'Booked By', value: (b) => b.createdBy?.name ?? '' },
    { header: 'Notes', value: (b) => b.notes ?? '' },
  ]

  /**
   * The same filters, built as a report rather than as a grid.
   *
   * Every filter on this screen goes up with it, the search box and the
   * overdue switch included — the purchase register learned to take both for
   * exactly this. A report answering a different question from the one on
   * screen, and saying nothing about it, would be worse than no button.
   */
  const reportParams = () => {
    // Goods bills, as this list is: without it the report also listed the expense bills (audit 14 Dec 2026).
    const params: Record<string, string> = { kind: 'GOODS' }
    if (debounced) params.q = debounced
    if (status) params.status = status
    if (supplierId) params.supplierId = supplierId
    if (itemId) params.itemId = itemId
    if (fromDate) params.from = fromDate
    if (toDate) params.to = toDate
    if (overdueOnly) params.overdue = 'true'
    return params
  }

  const exportReport = async () => {
    setError(null)
    try {
      setMessage(describeReport(await downloadReport('purchase-register', 'xlsx', reportParams())))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The report could not be built.')
    }
  }

  const exportList = async (format: ExportFormat) => {
    setError(null)
    try {
      const {
        rows: all,
        total,
        truncated,
      } = await fetchEveryPage<PurchaseBill>((p) => query(p, 100))
      if (all.length === 0) {
        setMessage('Nothing to export — no bills match these filters.')
        return
      }
      await downloadRows({
        rows: all,
        columns: EXPORT_COLUMNS,
        name: 'purchase-bills',
        sheet: 'Purchase Bills',
        format,
      })
      setMessage(
        truncated
          ? `Exported the first ${all.length} of ${total} bills. Narrow the filters to get the rest.`
          : `Exported ${all.length} ${all.length === 1 ? 'bill' : 'bills'}.`
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the export.')
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<Paginated<PurchaseBill>>(query(page, rowsPerPage))
      setRows(res.data)
      setTotal(res.pagination.total)
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing purchase bills.'
            : err.message
          : 'Could not reach the server. Is the API running?'
      )
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [debounced, status, supplierId, itemId, fromDate, toDate, overdueOnly, page, rowsPerPage])

  useEffect(() => {
    void load()
  }, [load])

  // Narrowing a filter while on page 3 would show an empty page 3 of a shorter
  // list, which reads as "nothing found" rather than "you moved".
  useEffect(() => {
    setPage(1)
  }, [debounced, status, supplierId, itemId, fromDate, toDate, overdueOnly])

  const cancel = async (bill: PurchaseBill) => {
    const reason = prompt(
      `Cancel ${bill.billNumber}?\n\nThe bill and its number stay on the record. Say why:`
    )
    if (reason === null) return
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.patch<{ message?: string }>(`/purchase/bills/${bill.id}/cancel`, {
        reason: reason.trim() || undefined,
      })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel that bill.')
    } finally {
      setBusy(false)
    }
  }

  const pages = Math.ceil(total / rowsPerPage) || 1

  const isOverdue = (b: PurchaseBill) =>
    b.dueDate != null &&
    new Date(b.dueDate) < new Date() &&
    (b.status === 'UNPAID' || b.status === 'PARTIAL')

  /** What can be done to one bill, in words, behind a single Actions button. */
  /** The bill a note is being raised against, if any. */
  const [adjusting, setAdjusting] = useState<PurchaseBill | null>(null)
  /** The bill goods are being sent back against, on a return challan. */
  const [returning, setReturning] = useState<PurchaseBill | null>(null)
  /** Stock that just went out: its labels, and the packages it came from. */
  const [outward, setOutward] = useState<OutwardRef | null>(null)
  const canDelete = useCanDeletePurchase()
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)

  const billActions = (bill: PurchaseBill): RowAction[] => {
    const items: RowAction[] = [
      {
        key: 'view',
        label: 'View full detail',
        icon: <Eye size={14} />,
        onClick: () => setDetail(bill),
      },
      {
        key: 'print',
        label: 'Print',
        icon: <Printer size={14} />,
        href: `/print/purchase-bill/${bill.id}`,
        newTab: true,
      },
    ]

    /*
     * Two ways to take something back off a bill, because they are two
     * different events signed by two different people.
     *
     * Goods physically going back leave on a return challan — the gate pass
     * the godown loads the vehicle against. Saving it takes the stock out and
     * writes the debit note for accounts, so the chain reads Bill → Challan →
     * Note and nothing leaves the gate without paper.
     *
     * A rate difference or a discount agreed after the bill moves nothing, and
     * goes straight onto a debit note against the bill. That form only offers
     * the reasons where nothing leaves the godown, so a material return cannot
     * slip through it without a challan.
     *
     * Raised from the bill because that is where the desk is standing when the
     * problem is found — the invoice is open in front of them.
     */
    if (bill.status !== 'CANCELLED') {
      items.push(
        {
          key: 'return',
          label: 'Create return challan (material return)',
          icon: <PackageMinus size={14} />,
          onClick: () => setReturning(bill),
        },
        {
          key: 'adjust',
          label: 'Raise direct debit note (rate / financial difference only)',
          icon: <Undo2 size={14} />,
          onClick: () => setAdjusting(bill),
        }
      )
    }
    // A bill can be corrected right up until a payment lands against it —
    // after that it is part of the payment record, and cancelling or a debit
    // note is how it is undone instead.
    if (bill.status !== 'CANCELLED' && Number(bill.paidAmount) === 0) {
      items.push(
        {
          key: 'edit',
          label: 'Edit',
          icon: <Pencil size={14} />,
          onClick: () => setDialog({ open: true, record: bill }),
        },
        {
          key: 'cancel',
          label: 'Cancel',
          icon: <Ban size={14} />,
          onClick: () => void cancel(bill),
          danger: true,
        }
      )
    }
    if (canDelete) {
      items.push({
        key: 'delete',
        label: 'Delete',
        icon: <Trash2 size={14} />,
        onClick: () => setDeleting({ kind: 'bill', id: bill.id, number: bill.billNumber }),
        danger: true,
      })
    }
    return items
  }

  return (
    <div className="space-y-5">
      {/* One row at every width, title included. It used to carry
        `flex-wrap`, which on a phone put refresh and Book Bill on a line
        of their own underneath the title. Letting the heading itself wrap
        to two short lines instead was tried next and read just as
        oddly — "Purchase" over "Bills" is not how the title is read
        anywhere else in the module. What actually buys the row enough
        width is the title taking a size down and Book Bill losing its
        words below `sm`, matching Purchase Orders and Goods Receipt. */}
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Purchase Bills</h1>
          {/* Desk only. On a phone the heading already says what this is —
            the sentence under it cost a line of a list somebody is
            scrolling. */}
          <p className="page-subtitle hidden sm:block">
            What your suppliers have charged you, and what is still owed
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <ExportButton
            onExport={exportList}
            onReport={exportReport}
            reportLabel="Purchase Register (.xlsx)"
            reportHint="Summary, and every bill line with its tax split"
            onPdf={() => openRegisterPrint('purchase-register', reportParams())}
            disabled={loading}
          />
          {/* No Expenses button: expense and service bills are booked on their
            own screen, from the menu, and a way there beside Book Bill had
            people booking one kind of bill on the other's screen. */}
          <button
            className="btn-primary"
            onClick={() => setDialog({ open: true, record: null })}
            aria-label="Book Bill"
            data-hotkey="new"
            aria-keyshortcuts="Alt+N"
          >
            <Plus size={15} /> <span className="hidden sm:inline">Book Bill</span>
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
        {/* Two rows on a phone, one flowing row at a desk — see the same
          grouping on Purchase Orders. The wrappers are `sm:contents` above a
          phone, so their children rejoin the one wrapping row they were
          always in rather than keeping a second, disagreeing layout. */}
        <div className="border-border flex flex-col gap-2 border-b px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center">
          {/* Search on its own line at a phone width, the two dates on the
            one under it — sharing a row with a fixed-width date pair left
            the search box too narrow to read what was typed into it. See
            the same fix on Supplier Payments. `sm:contents` still
            dissolves both back into the one row a tablet or a desk has
            the width for. */}
          <div className="flex flex-col gap-2 sm:contents">
            <div className="border-field-edge bg-field flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 sm:min-w-[150px] sm:max-w-[190px] sm:basis-0 sm:px-2.5">
              <Search size={14} className="text-muted-foreground hidden shrink-0 sm:block" />
              <input
                className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                placeholder="Search..."
                title="Reaches our number, theirs, and the supplier"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search purchase bills"
                data-hotkey="search"
              />
            </div>

            {/* Two dates, not a preset list — the mill asks "what did we book
              between the 3rd and the 11th" far more often than "last month",
              and either end alone is a valid question. */}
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
            <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={overdueOnly}
                onChange={(e) => setOverdueOnly(e.target.checked)}
              />
              Overdue only
            </label>

            {/* Only when it is doing something. A permanent Clear is a
              control that does nothing on the screen somebody usually
              sees. */}
            {(search || status || supplierId || itemId || fromDate || toDate || overdueOnly) && (
              <button
                className="btn-ghost h-8 shrink-0 px-2 text-xs"
                onClick={() => {
                  setSearch('')
                  setStatus('')
                  setSupplierId('')
                  setItemId('')
                  setFromDate('')
                  setToDate('')
                  setOverdueOnly(false)
                }}
              >
                Clear
              </button>
            )}

            <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
              {total} {total === 1 ? 'bill' : 'bills'}
            </span>
          </div>
        </div>

        {loading && rows.length === 0 ? (
          <p className="text-muted-foreground px-4 py-8 text-sm">Loading...</p>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-muted-foreground text-sm">
              {debounced || status || supplierId || itemId || fromDate || toDate || overdueOnly
                ? 'No bills match what you are looking for. Clear the filters to see them all.'
                : 'No supplier bills booked yet. Book one straight from the supplier’s invoice — no purchase order or goods receipt is needed — or start from a goods receipt and it fills itself in.'}
            </p>
          </div>
        ) : (
          <div className="list-scope">
            {/* ── On a phone, not a table ──────────────────────────────────

              Eleven columns cannot be made to fit a phone, and a table you
              drag sideways costs two gestures for every read and keeps the
              buttons off whichever edge you are not looking at. Under 700px
              of list each row is a block instead.

              Measured on the list rather than the window, so collapsing the
              sidebar widens it — see `.list-scope` in globals.css. */}
            <div className="list-cards divide-border divide-y">
              {rows.map((bill) => {
                const s = STATUS[bill.status] ?? { label: bill.status, cls: 'badge-neutral' }
                const overdue =
                  bill.dueDate &&
                  bill.status !== 'PAID' &&
                  bill.status !== 'CANCELLED' &&
                  new Date(bill.dueDate) < new Date()
                const open = expanded === bill.id
                return (
                  <div key={bill.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/print/purchase-bill/${bill.id}`}
                            target="_blank"
                            className="font-mono text-xs teal-ink underline-offset-2 hover:underline"
                            title="Open this bill to print or save"
                          >
                            {bill.billNumber}
                          </Link>
                          <span className={s.cls}>{s.label}</span>
                          {bill.isReverseCharge && <span className="badge-purple">RCM</span>}
                        </div>
                        <p className="text-foreground mt-1 font-medium leading-snug">
                          {bill.supplier?.name ?? '—'}
                        </p>
                        {bill.supplier?.gstin && (
                          <p className="text-muted-foreground mt-0.5 font-mono text-[10px]">
                            {bill.supplier.gstin}
                          </p>
                        )}
                      </div>
                      <span className="text-foreground shrink-0 text-right font-semibold tabular-nums">
                        ₹{money(bill.totalAmount)}
                      </span>
                    </div>

                    <dl className="mt-2.5 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">Supplier Bill No.</dt>
                      <dd className="text-foreground min-w-0">
                        {bill.supplierInvoiceNo ? (
                          <>
                            <span className="font-mono">{bill.supplierInvoiceNo}</span>
                            {bill.supplierInvoiceDate && (
                              <span className="text-muted-foreground">
                                {' '}
                                · {formatDate(bill.supplierInvoiceDate)}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Bill Date</dt>
                      <dd className="text-foreground min-w-0">{formatDate(bill.billDate)}</dd>
                      <dt className="text-muted-foreground">GRN No.</dt>
                      <dd className="text-foreground min-w-0">
                        {receiptsOn(bill).length ? (
                          <span className="font-mono">{receiptsOn(bill).join(', ')}</span>
                        ) : (
                          <span className="text-muted-foreground">Direct (no receipt)</span>
                        )}
                        {fileCountOn(bill) > 0 && (
                          // Pressable here too. On the card this was a count
                          // and nothing else, so the same paperclip opened
                          // the files in the table and did nothing at all on
                          // a phone.
                          <button
                            type="button"
                            className="text-primary hover:text-primary/80 ml-1.5 inline-flex items-center gap-0.5 underline transition"
                            onClick={() => setFilesFor(bill)}
                            title={`Open the ${fileCountOn(bill)} file${
                              fileCountOn(bill) === 1 ? '' : 's'
                            } on this bill's order and receipts`}
                          >
                            <Paperclip size={10} />
                            {fileCountOn(bill)}
                          </button>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">PO No.</dt>
                      <dd className="text-foreground min-w-0 font-mono">
                        {posOnBill(bill).length ? posOnBill(bill).join(', ') : <span className="text-muted-foreground font-sans">—</span>}
                      </dd>
                      <dt className="text-muted-foreground">Due Date</dt>
                      <dd className="min-w-0">
                        {bill.dueDate ? (
                          <span
                            className={overdue ? 'font-medium text-red-400' : 'text-foreground'}
                          >
                            {formatDate(bill.dueDate)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Paid Amount</dt>
                      <dd className="text-foreground min-w-0 tabular-nums">
                        {bill.status === 'CANCELLED' ? <span className="text-muted-foreground">—</span> : <>₹{money(bill.paidAmount)}</>}
                      </dd>
                      <dt className="text-muted-foreground">Outstanding Amount</dt>
                      <dd className="text-foreground min-w-0 tabular-nums">
                        {bill.status === 'CANCELLED' ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <>₹{money(bill.balanceAmount)}</>
                        )}
                      </dd>
                    </dl>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <button
                        onClick={() => setExpanded(open ? null : bill.id)}
                        disabled={!bill.lines?.length}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          !bill.lines?.length
                            ? 'text-muted-foreground cursor-not-allowed opacity-50'
                            : 'bg-primary/10 text-primary hover:bg-primary/20'
                        }`}
                        aria-expanded={open}
                      >
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {open ? 'Hide items' : 'Bill items'}
                      </button>
                      <ActionMenu
                        label={`Actions for ${bill.billNumber}`}
                        items={billActions(bill)}
                      />
                    </div>

                    {open && (
                      <div className="border-border bg-secondary/40 mt-2.5 max-h-[22rem] overflow-y-auto rounded-lg border p-2">
                        <BillItems bill={bill} />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="list-rows w-full">
              {/* What goes when the list narrows, in the order it goes:

                  under "full"   our own reference and the booking date — the
                              supplier's number is the one both sides quote
                              and ours is on the card and in the detail
                              window, and nobody scans a list for the day a
                              bill was keyed in
                  under "wide"   the receipts it settles, and the due date
                  under "roomy"  what is outstanding

                  Never dropped: the bill number, the supplier, the total, the
                  status and the actions. That is enough to find a row and do
                  something to it, which is the floor.

                  Sized by content, not by a table of percentages. Percentages
                  only ever add to 100% with every column showing — with five
                  of them gone the other half of the table went to whichever
                  column the browser felt like, which here was the 30px expand
                  toggle: 345px of empty first column and a bill number
                  spilling out of 79px beside it. Content sizing redistributes
                  on its own, and the two columns that can run long are capped
                  below so one supplier with a long name cannot push the
                  figures off the end. */}
              <table className="data-table w-full">
                <thead>
                  <tr className="bg-secondary">
                    <th style={{ width: 30 }} />
                    {/* The owner's order and names (14 Dec 2026): our number first, then who and
                      their number, the dates, the receipts and orders it settles, the money, status. */}
                    <th title="Our number for the bill, given when it was booked">Purchase Bill No.</th>
                    <th>Supplier Name</th>
                    <th title="The supplier's own number on their bill, and its date">Supplier Bill No.</th>
                    <th className="col-full" title="The date the bill was booked">
                      Bill Date
                    </th>
                    <th className="col-wide">GRN No.</th>
                    {/* Every PO the bill covers — a Book GRN receipt holds several. */}
                    <th className="col-wide">PO No.</th>
                    <th className="col-full">Due Date</th>
                    <th style={{ textAlign: 'right' }}>Bill Amount</th>
                    <th className="col-wide" style={{ textAlign: 'right' }}>
                      Paid Amount
                    </th>
                    <th className="col-roomy" style={{ textAlign: 'right' }}>
                      Outstanding Amount
                    </th>
                    <th>Payment Status</th>
                    <th className="col-roomy">Attachments</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((bill, i) => {
                    const s = STATUS[bill.status] ?? { label: bill.status, cls: 'badge-neutral' }
                    const overdue = isOverdue(bill)
                    const open = expanded === bill.id
                    const lines = bill.lines ?? []
                    return (
                      <Fragment key={bill.id}>
                        <tr data-row tabIndex={i === 0 ? 0 : -1}>
                          <td>
                            <button
                              className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                                lines.length === 0
                                  ? 'text-muted-foreground cursor-not-allowed opacity-50'
                                  : 'bg-primary/10 text-primary hover:bg-primary/20'
                              }`}
                              onClick={() => setExpanded(open ? null : bill.id)}
                              disabled={lines.length === 0}
                              title={open ? 'Hide items' : 'Show items'}
                              aria-label={`${open ? 'Hide' : 'Show'} items on ${bill.billNumber}`}
                              aria-expanded={open}
                              data-row-open
                            >
                              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </button>
                          </td>
                          <td className="whitespace-nowrap font-mono text-xs">
                            {/* Our number leads and opens the printable bill (owner, 14 Dec 2026). */}
                            <Link
                              href={`/print/purchase-bill/${bill.id}`}
                              target="_blank"
                              className="teal-ink underline-offset-2 hover:underline"
                              title="Open this bill to print or save"
                            >
                              {bill.billNumber}
                            </Link>
                          </td>
                          <td>
                            {/* Capped, because nothing else caps it. Under
                            content sizing the column grows to whatever the
                            longest name on the page is, and one
                            "Shree Balaji Textiles Private Limited" would push
                            the figures off the end of the screen. */}
                            <div className="text-foreground max-w-[15rem] truncate font-medium">
                              {bill.supplier?.name}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              {bill.supplier?.gstin && (
                                <span className="text-muted-foreground font-mono text-[10px]">
                                  {bill.supplier.gstin}
                                </span>
                              )}
                              {bill.isReverseCharge && <span className="badge-purple">RCM</span>}
                            </div>
                          </td>
                          <td className="whitespace-nowrap font-mono text-xs">
                            {bill.supplierInvoiceNo ? (
                              <span className="text-foreground">{bill.supplierInvoiceNo}</span>
                            ) : (
                              <span className="text-muted-foreground font-sans">—</span>
                            )}
                            {bill.supplierInvoiceDate && (
                              <div className="text-muted-foreground text-[10px]">{formatDate(bill.supplierInvoiceDate)}</div>
                            )}
                          </td>
                          <td className="col-full whitespace-nowrap text-xs">
                            {formatDate(bill.billDate)}
                          </td>
                          <td className="col-wide text-xs">
                            <div className="flex items-center gap-2">
                              {receiptsOn(bill).length ? (
                                <span className="text-foreground max-w-[11rem] truncate font-mono">
                                  {receiptsOn(bill).join(', ')}
                                </span>
                              ) : (
                                <span
                                  className="text-muted-foreground"
                                  title="Booked straight from the supplier’s invoice, with no goods receipt behind it"
                                >
                                  Direct (no receipt)
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="col-wide whitespace-nowrap text-xs">
                            {posOnBill(bill).length ? (
                              posOnBill(bill).map((po) => (
                                <span key={po} className="text-foreground block font-mono">
                                  {po}
                                </span>
                              ))
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="col-full whitespace-nowrap text-xs">
                            {bill.dueDate ? (
                              <span className={overdue ? 'font-medium text-red-400' : undefined}>
                                {formatDate(bill.dueDate)}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap text-right font-semibold tabular-nums">
                            ₹{money(bill.totalAmount)}
                          </td>
                          <td className="col-wide whitespace-nowrap text-right tabular-nums">
                            {bill.status === 'CANCELLED' ? (
                              <span className="text-muted-foreground">—</span>
                            ) : (
                              <>₹{money(bill.paidAmount)}</>
                            )}
                          </td>
                          <td className="col-roomy whitespace-nowrap text-right tabular-nums">
                            {bill.status === 'CANCELLED' ? (
                              <span className="text-muted-foreground">—</span>
                            ) : (
                              <>
                                ₹{money(bill.balanceAmount)}
                                {Number(bill.tdsAmount) > 0 && (
                                  <div className="text-muted-foreground text-[10px]">
                                    after ₹{money(bill.tdsAmount)} TDS
                                  </div>
                                )}
                              </>
                            )}
                          </td>
                          <td>
                            <span className={s.cls}>{s.label}</span>
                          </td>
                          <td className="col-roomy whitespace-nowrap">
                            {/* A paperclip opens the files, and only the
                              files. It used to open the whole detail window
                              scrolled down to its attachments panel — which
                              answers "tell me everything about this bill"
                              when the question asked was "let me see the
                              challan". */}
                            <FilesCell
                              count={fileCountOn(bill)}
                              onOpen={() => setFilesFor(bill)}
                              what="on this bill's order and receipts"
                            />
                          </td>
                          <td className="whitespace-nowrap text-right">
                            <div className="flex justify-end">
                              <ActionMenu
                                label={`Actions for ${bill.billNumber}`}
                                items={billActions(bill)}
                              />
                            </div>
                          </td>
                        </tr>
                        {open && lines.length > 0 && (
                          <tr>
                            <td colSpan={14} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                              <RowPanel
                                icon={FileText}
                                title="Bill Items"
                                note={`${lines.length} ${
                                  lines.length === 1 ? 'line' : 'lines'
                                } on ${bill.billNumber}`}
                              >
                                <BillItems bill={bill} />
                              </RowPanel>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <Pagination page={page} pages={pages} onPageChange={setPage} busy={loading} />
      </div>

      <p className="text-muted-foreground text-xs">
        Purchases are booked here — from a goods receipt, or straight from the supplier’s invoice
        with no order or receipt. Expenses and services are booked under Expenses. A bill can be
        changed until a payment is made against it; after that, cancel it or raise a debit note. A
        bill booked against a receipt cannot be for more than was accepted at the gate.
      </p>

      <PurchaseBillDialog
        open={dialog.open}
        record={dialog.record}
        expense={dialog.expense}
        initialGrnIds={fromGrnIds}
        onClose={() => {
          setDialog({ open: false, record: null })
          // Arriving here was "Add bill" on a receipt, not a visit to this
          // list in its own right — so closing the form, saved or not,
          // goes back to the Goods Receipt screen it was raised from rather
          // than stranding the user on the bill list they never asked for.
          // Except when the save had something to say (a debit note raised
          // for a rate or a shortage): that is said here, beside the bill.
          if (fromGrn) router.replace(savedSaid.current ? '/purchase/bills' : '/purchase/grn')
          savedSaid.current = false
        }}
        onSaved={(msg) => {
          if (msg) {
            savedSaid.current = true
            setMessage(msg)
          }
          void load()
        }}
      />

      {filesFor && (
        <BillFilesDialog
          trail={filesFor}
          label={filesFor.supplierInvoiceNo || filesFor.billNumber}
          onClose={() => setFilesFor(null)}
        />
      )}

      {detail && <BillDetailDialog bill={detail} onClose={() => setDetail(null)} />}

      {/* Opens straight onto the bill it was raised from, so the lines and
        what is left of each are already on the screen. */}
      <PurchaseNoteDialog
        open={Boolean(adjusting)}
        moduleType="OUR_DEBIT_NOTE"
        initialBillId={adjusting?.id ?? null}
        financialOnly
        onClose={() => setAdjusting(null)}
        onSaved={() => void load()}
      />

      {returning && (
        <ReturnChallanDialog
          billId={returning.id}
          onClose={() => setReturning(null)}
          onSaved={(msg, id) => {
            setReturning(null)
            setMessage(msg)
            void load()
            // The gate pass is what the vehicle leaves with, so it opens now
            // rather than being something to go and find afterwards.
            window.open('/print/purchase-return/' + id, '_blank', 'noopener')
            // And the labels for what is going back, with the rolls it came from.
            setOutward({ type: 'PURCHASE_RETURN', id })
          }}
        />
      )}
      {outward && (
        <OutwardStickers
          source={outward}
          onClose={() => setOutward(null)}
          onDone={(m) => {
            setOutward(null)
            setMessage(m)
          }}
        />
      )}
      <PurchaseDeleteDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={(m) => {
          setDeleting(null)
          setError(null)
          setMessage(m)
          void load()
        }}
      />
    </div>
  )
}

export default function PurchaseBillsPage() {
  // useSearchParams needs a Suspense boundary or the whole route opts out of
  // static rendering and Next refuses to build.
  return (
    <Suspense fallback={<p className="text-muted-foreground text-sm">Loading...</p>}>
      <PurchaseBillsTable />
    </Suspense>
  )
}
