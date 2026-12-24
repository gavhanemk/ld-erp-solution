'use client'

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  FileText,
  IndianRupee,
  Paperclip,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Printer,
  Wallet,
} from 'lucide-react'
import { api, ApiError, apiErrorMessage } from '@/lib/api'
import { RecordPaymentDialog, type PayableBill } from '@/components/purchase/RecordPaymentDialog'
import { BookPaymentDialog } from '@/components/purchase/BookPaymentDialog'
import { PayAdvanceDialog } from '@/components/purchase/PayAdvanceDialog'
import {
  PayOldBillDialog,
  oldBillAgeing,
  oldBillPaid,
  sameNumberText,
  type OldBill,
} from '@/components/purchase/PayOldBillDialog'
import { SetOffAdvanceDialog } from '@/components/purchase/SetOffAdvanceDialog'
import {
  AdvanceBillText,
  AdvanceSetOffsPanel,
  AdvancesWithSuppliers,
  setOffAgainst,
  type AdvanceSetOff,
} from '@/components/purchase/AdvanceSetOffs'
import { BillFilesDialog, billFiles } from '@/components/purchase/BillDetail'
import { FilesCell } from '@/components/tables/FilesCell'
import { RowPanel } from '@/components/tables/RowPanel'
import { ExportButton } from '@/components/tables/ExportButton'
import { describeReport, downloadReport } from '@/lib/reportDownload'
import { asDate, asNumber, downloadRows, type ExportColumn, type ExportFormat } from '@/lib/export'
import { formatDate } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { PurchaseDeleteDialog, useCanDeletePurchase, type DeleteTarget } from '@/components/purchase/PurchaseDeleteDialog'
import { ColumnsButton } from '@/components/tables/ColumnsButton'
import { ScrollableTable } from '@/components/tables/ScrollableTable'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'

/** A file hanging off an order or a receipt — a bill and a payment hold none of their own. */
interface BillFile {
  id: string
  fileName: string
  mimeType: string | null
  sizeBytes: number
  createdAt: string
}

/**
 * The paper trail behind a bill: the order it was raised from, and the
 * receipts it was matched against — each carrying whatever was scanned onto
 * it. Shared by the outstanding list and the payment history, since both are
 * one hop from the same bill.
 */
interface BillTrail {
  payment?: { paymentNumber: string; attachments?: BillFile[] } | null
  po?: { id: string; poNumber: string; attachments?: BillFile[] } | null
  lines?: Array<{
    id: string
    grnLine?: {
      id: string
      grn: {
        id: string
        grnNumber: string
        grnDate: string
        attachments?: BillFile[]
        /** The order the receipt was against: a bill made from receipts reaches its PO through them. */
        po?: { id: string; poNumber: string } | null
      }
      /** The PO this receipt line came on: a Book GRN receipt has several (11 Dec 2026). */
      poLine?: { po?: { id: string; poNumber: string } | null } | null
    } | null
  }>
}

interface OutstandingBill extends PayableBill, BillTrail {
  billDate: string
  dueDate?: string | null
  totalAmount: string | number
  paidAmount: string | number
  status: string
  daysOverdue: number
  bucket: string
}

interface Payment {
  id: string
  paymentNumber: string
  paymentDate: string
  amount: string | number
  /** Tax withheld here rather than paid to the supplier. Usually zero. */
  tdsAmount?: string | number | null
  mode: string
  referenceNo?: string | null
  chequeNo?: string | null
  chequeDate?: string | null
  supplier: { id: string; name: string }
  /** Where it was booked. Absent means head office. */
  warehouse?: { id: string; name: string } | null
  /** The account the money left. Absent on a cash payment. */
  bankAccount?: { id: string; accountName: string; bankName: string } | null
  /** The advice, the counterfoil — attached when the payment was recorded. */
  attachments?: BillFile[]
  notes?: string | null
  /** A reversed payment settles nothing, but stays on the record. */
  status?: 'POSTED' | 'REVERSED'
  reversedAt?: string | null
  reversalReason?: string | null
  reversedBy?: { id: string; name: string } | null
  invoice?: ({ id: string; billNumber: string; supplierInvoiceNo?: string | null } & BillTrail) | null
  createdBy?: { id: string; name: string } | null
  /** An advance — a payment with no bill: what is left of it, and the bills it is set off against (23 Dec 2026). */
  advanceLeft?: number
  advanceSetOffs?: AdvanceSetOff[]
  /** A payment of an old bill from the old books (Part B, 24 Dec 2026): that bill's number. Never an advance. */
  openingBillNo?: string | null
}

/** A payment with neither a purchase bill nor an old bill: an advance. */
const isAdvancePayment = (p: Payment) => !p.invoice && !p.openingBillNo
/** The old bill a payment paid, when it paid one. */
const oldBillOf = (p: Payment) => (!p.invoice && p.openingBillNo ? p.openingBillNo : null)

/** A supplier's advance still with them, from GET /purchase/payments/outstanding. */
interface SupplierAdvance {
  supplierId: string
  supplierName: string
  left: number
}

/**
 * Everything behind one payment: the bill's own trail, plus the files that
 * hang off the payment itself. Gathered here so the row's file button opens
 * both instead of pretending the payment's own papers do not exist.
 */
const paymentTrail = (p: Payment): BillTrail => ({
  ...(p.invoice ?? {}),
  payment: { paymentNumber: p.paymentNumber, attachments: p.attachments },
})

interface Summary {
  billCount: number
  totalOutstanding: number
  overdueCount: number
  overdueAmount: number
}

const money = (v: string | number) =>
  Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const MODE_LABEL: Record<string, string> = {
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  NEFT: 'NEFT',
  RTGS: 'RTGS',
  UPI: 'UPI',
  PDC: 'Post-dated cheque',
}

/**
 * The ageing buckets, in the order money comes due.
 *
 * Listed here rather than gathered from the rows on screen: an empty bucket
 * is worth offering — picking "Over 90 days" and getting nothing is an answer,
 * and a dropdown whose options change as the data does cannot be learnt.
 */
const BUCKETS = ['Not yet due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days'] as const

/** Anything past its date reads red; the rest stays quiet. */
function bucketClass(bucket: string) {
  if (bucket === 'Not yet due') return 'badge-neutral'
  if (bucket === '1-30 days') return 'badge-warning'
  return 'badge-danger'
}

/**
 * The receipts a bill was raised from, without repeats — one bill routinely
 * settles several, and a bill with none behind it was typed by hand.
 */
function grnsOn(trail: BillTrail) {
  const seen = new Map<
    string,
    { id: string; grnNumber: string; grnDate: string; files: BillFile[] }
  >()
  for (const l of trail.lines ?? []) {
    const grn = l.grnLine?.grn
    if (!grn || seen.has(grn.id)) continue
    seen.set(grn.id, {
      id: grn.id,
      grnNumber: grn.grnNumber,
      grnDate: grn.grnDate,
      files: grn.attachments ?? [],
    })
  }
  return [...seen.values()]
}

/**
 * The order(s) a bill is for: its own when it was raised from one, else the
 * ones its receipts were against (owner, 10 Dec 2026 — "why is the PO number
 * not shown"). A bill made from receipts carries no order of its own.
 */
function ordersOn(trail: BillTrail): Array<{ id: string; poNumber: string }> {
  if (trail.po) return [{ id: trail.po.id, poNumber: trail.po.poNumber }]
  const seen = new Map<string, string>()
  for (const l of trail.lines ?? []) {
    const po = l.grnLine?.poLine?.po ?? l.grnLine?.grn?.po
    if (po) seen.set(po.id, po.poNumber)
  }
  return [...seen].map(([id, poNumber]) => ({ id, poNumber }))
}

/** PO numbers as links that open the order to print, or a dash. */
function PoLinks({ trail }: { trail: BillTrail | null | undefined }) {
  const orders = trail ? ordersOn(trail) : []
  if (!orders.length) return <span className="text-muted-foreground">—</span>
  return (
    <>
      {orders.map((o, i) => (
        <Fragment key={o.id}>
          {i > 0 && ', '}
          <a
            href={`/print/purchase-order/${o.id}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono teal-ink hover:underline"
            title="Open this order to print or save"
          >
            {o.poNumber}
          </a>
        </Fragment>
      ))}
    </>
  )
}

/*
 * Payments made: one fact per column (owner, 10 Dec 2026), the owner's
 * headings, and a Columns button to hide what is not wanted — as on Purchase
 * Orders, Goods Receipt and Purchase Enquiries. Status and Actions stay pinned
 * at the right while the table scrolls sideways.
 */
interface PaymentColumn {
  key: string
  label: string
  locked?: boolean
  numeric?: boolean
  cellClass?: string
}
const PAYMENT_COLUMNS: PaymentColumn[] = [
  { key: 'number', label: 'Payment No', locked: true, cellClass: 'whitespace-nowrap' },
  { key: 'date', label: 'Payment Date', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'supplier', label: 'Supplier Name', locked: true },
  { key: 'bill', label: 'Against Bill', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'supplierBill', label: 'Supplier Bill No', cellClass: 'whitespace-nowrap font-mono text-xs' },
  { key: 'po', label: 'PO No', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'grn', label: 'Receipt No', cellClass: 'whitespace-nowrap font-mono text-xs' },
  { key: 'mode', label: 'Payment Mode', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'reference', label: 'Reference', cellClass: 'whitespace-nowrap font-mono text-xs' },
  { key: 'chequeNo', label: 'Cheque No', cellClass: 'whitespace-nowrap font-mono text-xs' },
  { key: 'chequeDate', label: 'Cheque Date', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'paidThrough', label: 'Paid Through', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'location', label: 'Location', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'amount', label: 'Amount', locked: true, numeric: true, cellClass: 'whitespace-nowrap font-medium tabular-nums' },
  { key: 'tds', label: 'TDS', numeric: true, cellClass: 'whitespace-nowrap text-xs tabular-nums' },
  { key: 'notes', label: 'Notes', cellClass: 'max-w-[12rem] truncate text-xs' },
  { key: 'recordedBy', label: 'Recorded By', cellClass: 'whitespace-nowrap text-xs' },
  { key: 'files', label: 'Files', cellClass: 'whitespace-nowrap' },
  { key: 'status', label: 'Status', locked: true, cellClass: 'whitespace-nowrap' },
]
const PAYMENT_TOGGLEABLE = PAYMENT_COLUMNS.filter((c) => !c.locked)
/** Every detail on until turned off: the owner asked for all of them. */
const PAYMENT_DEFAULT_COLS = PAYMENT_TOGGLEABLE.map((c) => c.key)
const PAYMENT_COLUMNS_STORAGE_KEY = 'payment-list-columns-v1'
/** Actions is a fixed width, so Status can be pinned just left of it. */
const ACTIONS_WIDTH = 120
const PINNED_STATUS = 'border-border sticky z-10 border-l'
/** The sideways bar, easy to find and grab, as on Goods Receipt. */
const EASY_SIDEWAYS_BAR = '[&::-webkit-scrollbar]:h-3 [&::-webkit-scrollbar-track]:bg-secondary [&::-webkit-scrollbar-track]:rounded-full'

/** The link is signed and short-lived, so it is fetched at the moment it is wanted. */
async function openFile(id: string, kind: 'order' | 'receipt') {
  try {
    const path = kind === 'order' ? 'attachments' : 'grn-attachments'
    const res = await api.get<{ data: { url: string } }>(`/purchase/${path}/${id}/link`)
    window.open(res.data.url, '_blank', 'noopener')
  } catch {
    // A failed link is not worth a page-level error banner — the file is
    // still there, this click just did not open it.
  }
}

/**
 * What opens under a bill row, on both the outstanding list and the payment
 * history — the receipts it was matched against, and whatever was scanned
 * onto the order or any of them.
 */
function BillTrailPanel({ billNumber, po, lines }: { billNumber: string } & BillTrail) {
  const grns = grnsOn({ lines })
  const orderFiles = po?.attachments ?? []

  return (
    <RowPanel
      icon={FileText}
      title="Receipts & Files"
      note={`${grns.length} ${grns.length === 1 ? 'receipt' : 'receipts'} on ${billNumber}`}
    >
      <>
        {orderFiles.length > 0 && (
          <div className="border-border flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2 text-xs">
            <span className="text-muted-foreground shrink-0">Order {po?.poNumber}:</span>
            {orderFiles.map((f) => (
              <button
                key={f.id}
                type="button"
                className="text-primary inline-flex items-center gap-1 truncate underline"
                onClick={() => void openFile(f.id, 'order')}
                title={`Open ${f.fileName}`}
              >
                <Paperclip size={11} className="shrink-0" />
                {f.fileName}
              </button>
            ))}
          </div>
        )}

        {grns.length === 0 ? (
          <p className="text-muted-foreground px-3 py-3 text-xs">
            Entered by hand — no goods receipt behind this bill.
          </p>
        ) : (
          <table className="subtable w-full table-fixed">
            <thead className="sticky top-0 z-10">
              <tr>
                <th style={{ width: '18%' }}>GRN No.</th>
                <th style={{ width: '18%' }}>Date</th>
                <th>Files</th>
              </tr>
            </thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="whitespace-nowrap">
                    <a
                      href={`/print/goods-receipt/${g.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono teal-ink hover:underline"
                      title="Open this receipt's PDF"
                    >
                      {g.grnNumber}
                    </a>
                  </td>
                  <td className="whitespace-nowrap">{formatDate(g.grnDate)}</td>
                  <td>
                    {g.files.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        {g.files.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            className="text-primary inline-flex items-center gap-1 truncate underline"
                            onClick={() => void openFile(f.id, 'receipt')}
                            title={`Open ${f.fileName}`}
                          >
                            <Paperclip size={11} className="shrink-0" />
                            {f.fileName}
                          </button>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </>
    </RowPanel>
  )
}

export default function SupplierPaymentsPage() {
  const [tab, setTab] = useState<'outstanding' | 'history'>('outstanding')
  /** The trail whose files are open, and the number to show them under. */
  const [filesFor, setFilesFor] = useState<{ trail: BillTrail; label: string } | null>(null)

  const [bills, setBills] = useState<OutstandingBill[]>([])
  /**
   * Bills still unpaid from the old books (Supplier Old Bills Part B, 24 Dec
   * 2026), listed after the purchase bills. Empty until old bills are brought
   * in through Accounts → Opening — every part of the page is then as before.
   */
  const [oldBills, setOldBills] = useState<OldBill[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [payments, setPayments] = useState<Payment[]>([])

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [supplierId, setSupplierId] = useState('')
  /** Outstanding tab only — which ageing bucket. */
  const [bucket, setBucket] = useState('')
  /** History tab only — how the money left. */
  const [payMode, setPayMode] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [paying, setPaying] = useState<OutstandingBill | null>(null)
  /** The old bill whose Pay window is open. */
  const [payingOld, setPayingOld] = useState<OldBill | null>(null)
  const [booking, setBooking] = useState(false)
  const [payingAdvance, setPayingAdvance] = useState(false)
  /** Advances still with each supplier, for Outstanding (Supplier Advances, 23 Dec 2026). */
  const [advances, setAdvances] = useState<SupplierAdvance[]>([])
  /** The Set off window: from an advance, from a bill's Pay window, or from Outstanding. */
  const [settingOff, setSettingOff] = useState<{ advanceId?: string; billId?: string; supplierId: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const canDelete = useCanDeletePurchase()

  /*
   * The optional Payments made columns this browser shows, remembered across
   * visits. Starts at the default so the server's page and the first paint
   * agree; a saved choice is applied straight after.
   */
  const [visibleCols, setVisibleCols] = useState<Set<string>>(new Set(PAYMENT_DEFAULT_COLS))
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(PAYMENT_COLUMNS_STORAGE_KEY)
      if (!saved) return
      const known = new Set(PAYMENT_TOGGLEABLE.map((c) => c.key))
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
        window.localStorage.setItem(PAYMENT_COLUMNS_STORAGE_KEY, JSON.stringify([...next]))
      } catch {
        // The choice still holds for the rest of this visit.
      }
      return next
    })
  }
  const resetColumns = () => {
    setVisibleCols(new Set(PAYMENT_DEFAULT_COLS))
    try {
      window.localStorage.removeItem(PAYMENT_COLUMNS_STORAGE_KEY)
    } catch {
      // Same as above.
    }
  }
  const shownCols = PAYMENT_COLUMNS.filter((c) => c.locked || visibleCols.has(c.key))
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)

  /**
   * Reverses a payment rather than deleting it.
   *
   * A bounced cheque is a thing that happened. Removing the row would remove
   * the evidence that the mill ever tried to pay, so the payment stays, stops
   * settling its bill, and the bill reopens for the amount.
   */
  const reverse = async (p: Payment) => {
    const owed = `₹${money(p.amount)}`
    if (
      !confirm(
        `Reverse ${p.paymentNumber}?

` +
          `${owed} goes back on ${
            p.invoice?.billNumber ?? (oldBillOf(p) ? `old bill ${oldBillOf(p)}` : 'the supplier account')
          }. ` +
          `The payment stays on the record, marked reversed — it is not deleted.`
      )
    ) {
      return
    }
    const reason = prompt('Why is it being reversed? (cheque bounced, wrong account, duplicate)')
    if (!reason?.trim()) return

    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/purchase/payments/${p.id}/reverse`, {
        reason: reason.trim(),
      })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reverse that payment.')
    } finally {
      setBusy(false)
    }
  }
  /** Which set-off Remove is asking about, and its own reason window (ReasonDialog, review fix 24 Dec 2026). */
  const [removingSetOff, setRemovingSetOff] = useState<{ payment: Payment; setOff: AdvanceSetOff } | null>(null)

  /**
   * Undoes one set-off of an advance (Supplier Advances, 23 Dec 2026), with a
   * reason, as Reverse asks for one: the bill is owed that amount again and
   * the advance has it back.
   */
  const removeSetOff = async (p: Payment, s: AdvanceSetOff, reason: string) => {
    setRemovingSetOff(null)
    setBusy(true)
    setError(null)
    try {
      const res = await api.delete<{ message?: string }>(`/purchase/payments/${p.id}/set-offs/${s.id}`, {
        reason,
      })
      await load()
      if (res.message) setMessage(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? apiErrorMessage(err) : 'Could not remove that set-off.')
    } finally {
      setBusy(false)
    }
  }

  /** An advance with money left can be set off; one against a bill, reversed or used up cannot. */
  const canSetOff = (p: Payment) => isAdvancePayment(p) && p.status !== 'REVERSED' && Number(p.advanceLeft ?? 0) > 0

  /** The Actions menu of a payment: View / Print its voucher, Set off (an advance), Reverse, Delete. */
  const paymentActions = (p: Payment): RowAction[] => [
    {
      key: 'print',
      label: 'View / Print',
      icon: <Printer size={14} />,
      href: `/print/supplier-payment/${p.id}`,
      newTab: true,
    },
    ...(canSetOff(p)
      ? [
          {
            key: 'set-off',
            label: 'Set Off',
            icon: <ArrowLeftRight size={14} />,
            onClick: () => setSettingOff({ advanceId: p.id, supplierId: p.supplier.id }),
          },
        ]
      : []),
    ...(p.status !== 'REVERSED'
      ? [{ key: 'reverse', label: 'Reverse', icon: <Undo2 size={14} />, onClick: () => void reverse(p) }]
      : []),
    ...(canDelete
      ? [
          {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2 size={14} />,
            danger: true,
            onClick: () => setDeleting({ kind: 'payment', id: p.id, number: p.paymentNumber, advance: isAdvancePayment(p) }),
          },
        ]
      : []),
  ]

  /** Which row's receipts and files are showing. One at a time, on whichever tab is open. */
  const [expanded, setExpanded] = useState<string | null>(null)

  /**
   * Both lists, every time. The tab badges count what is on each, so a payment
   * nobody has opened the history tab to see still has to be counted — a badge
   * reading nought beside two real payments is a lie about the books.
   */
  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [owed, paid] = await Promise.all([
        api.get<{ data: OutstandingBill[]; summary: Summary; advances?: SupplierAdvance[]; oldBills?: OldBill[] }>(
          '/purchase/payments/outstanding'
        ),
        api.get<{ data: Payment[] }>('/purchase/payments'),
      ])
      setBills(owed.data)
      setOldBills(owed.oldBills ?? [])
      setSummary(owed.summary)
      setAdvances(owed.advances ?? [])
      setPayments(paid.data)
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing supplier payments.'
            : err.message
          : 'Could not reach the server. Is the API running?'
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const term = search.trim().toLowerCase()

  /**
   * Every supplier on either list, not only the tab in front of you.
   *
   * A dropdown that emptied and refilled on each tab would leave the chosen
   * supplier selected but absent from its own options, which renders as blank
   * — the control would look broken at the moment it was working.
   */
  const supplierOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const b of bills) seen.set(b.supplier.id, b.supplier.name)
    for (const p of payments) seen.set(p.supplier.id, p.supplier.name)
    for (const o of oldBills) seen.set(o.supplierId, o.supplierName)
    return [...seen]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [bills, payments, oldBills])

  /**
   * Whether a timestamp falls inside the chosen range.
   *
   * Compared as `yyyy-mm-dd` text rather than as Date objects: that is exactly
   * what a date input holds, the format sorts correctly as a string, and it
   * sidesteps the midnight-boundary bugs that come of building a Date in the
   * browser's timezone from a UTC stamp.
   */
  const inRange = (iso?: string | null) => {
    if (!from && !to) return true
    if (!iso) return false
    const day = iso.slice(0, 10)
    if (from && day < from) return false
    if (to && day > to) return false
    return true
  }

  const filtersOn = Boolean(search || supplierId || bucket || payMode || from || to)
  const clearFilters = () => {
    setSearch('')
    setSupplierId('')
    setBucket('')
    setPayMode('')
    setFrom('')
    setTo('')
  }

  // Latest bills on top (owner, 12 Dec 2026): by due date a bill just booked sat far down the list,
  // under older ones, and was taken for missing. Book Payment still offers a supplier's oldest due first.
  const visibleBills = bills
    .filter(
      (b) =>
        (!term ||
          b.supplier.name.toLowerCase().includes(term) ||
          b.billNumber.toLowerCase().includes(term) ||
          (b.supplierInvoiceNo ?? '').toLowerCase().includes(term)) &&
        (!supplierId || b.supplier.id === supplierId) &&
        (!bucket || b.bucket === bucket) &&
        inRange(b.billDate)
    )
    .sort(
      (a, b) =>
        new Date(b.billDate ?? 0).getTime() - new Date(a.billDate ?? 0).getTime() ||
        b.billNumber.localeCompare(a.billNumber, 'en', { numeric: true })
    )

  /**
   * The old bills the same filters leave, after the purchase bills and latest
   * first like them, each with its ageing worked out as the server does a
   * bill's. None while there are no old bills.
   */
  const visibleOld = oldBills
    .map((o) => ({ ...o, ...oldBillAgeing(o) }))
    .filter(
      (o) =>
        (!term || o.supplierName.toLowerCase().includes(term) || o.billNo.toLowerCase().includes(term)) &&
        (!supplierId || o.supplierId === supplierId) &&
        (!bucket || o.bucket === bucket) &&
        inRange(o.billDate)
    )
    .sort(
      (a, b) =>
        b.billDate.localeCompare(a.billDate) ||
        a.supplierName.localeCompare(b.supplierName) ||
        b.billNo.localeCompare(a.billNo, 'en', { numeric: true })
    )
  /**
   * Old bills owed, for their own tile: shown only when there are any. One with
   * a purchase bill's number is left out of the count and the amount (Ruling
   * T4c): the books add the two under that number, so its figure would count
   * the purchase bill a second time. Such bills are named apart, "to pay from Accounts".
   */
  const payableOld = oldBills.filter((o) => !o.sameAsBill)
  const sameNumberCount = oldBills.length - payableOld.length
  const oldTotal = Math.round(payableOld.reduce((s, o) => s + o.owed, 0) * 100) / 100

  const visiblePayments = payments.filter(
    (p) =>
      (!term ||
        p.supplier.name.toLowerCase().includes(term) ||
        p.paymentNumber.toLowerCase().includes(term) ||
        (p.invoice?.billNumber ?? p.openingBillNo ?? '').toLowerCase().includes(term) ||
        (p.referenceNo ?? '').toLowerCase().includes(term) ||
        (p.chequeNo ?? '').toLowerCase().includes(term)) &&
      (!supplierId || p.supplier.id === supplierId) &&
      (!payMode || p.mode === payMode) &&
      inRange(p.paymentDate)
  )

  /**
   * Two lists, two shapes, one button.
   *
   * What is owed and what has been paid share a screen but not a single
   * column, so the export follows the open tab. One combined sheet would have
   * half its cells empty on every row.
   */
  const OWED_COLUMNS: ExportColumn<OutstandingBill>[] = [
    { header: 'Supplier Name', value: (b) => b.supplier.name },
    { header: 'Purchase Bill No', value: (b) => b.billNumber },
    { header: 'Their Bill No.', value: (b) => b.supplierInvoiceNo ?? '' },
    { header: 'PO No', value: (b) => b.po?.poNumber ?? '' },
    { header: 'Bill Date', value: (b) => asDate(b.billDate) },
    { header: 'Due Date', value: (b) => asDate(b.dueDate) },
    { header: 'Ageing', value: (b) => b.bucket },
    { header: 'Days Overdue', value: (b) => b.daysOverdue },
    { header: 'Bill Total', value: (b) => asNumber(b.totalAmount) },
    { header: 'TDS on Bill', value: (b) => asNumber(b.tdsAmount) },
    { header: 'Paid', value: (b) => asNumber(b.paidAmount) },
    { header: 'Outstanding', value: (b) => asNumber(b.balanceAmount) },
    { header: 'Status', value: (b) => b.status },
  ]

  /**
   * An old bill's cell under each of the outstanding sheet's headings (Part
   * B), so the export holds what the list shows. Used only when old bills are
   * on screen; without them the sheet is built exactly as before.
   */
  const OLD_CELL: Record<string, (o: (typeof visibleOld)[number]) => ReturnType<ExportColumn<OldBill>['value']>> = {
    'Supplier Name': (o) => o.supplierName,
    'Purchase Bill No': (o) => `Old bill ${o.billNo}`,
    'Their Bill No.': () => '',
    'PO No': () => '',
    'Bill Date': (o) => asDate(o.billDate),
    'Due Date': (o) => asDate(o.dueDate),
    Ageing: (o) => o.bucket,
    'Days Overdue': (o) => o.daysOverdue,
    'Bill Total': (o) => o.billAmount,
    'TDS on Bill': () => null,
    // Left empty for an old bill with a purchase bill's number: the books' figure counts both (Ruling T4c).
    Paid: (o) => (o.sameAsBill ? null : oldBillPaid(o)),
    Outstanding: (o) => (o.sameAsBill ? null : o.owed),
    Status: (o) => (o.sameAsBill ? `Old bill — same number as ${o.sameAsBill.billNumber}` : 'Old bill'),
  }

  const PAID_COLUMNS: ExportColumn<Payment>[] = [
    { header: 'Payment No.', value: (p) => p.paymentNumber },
    { header: 'Paid On', value: (p) => asDate(p.paymentDate) },
    { header: 'Supplier', value: (p) => p.supplier.name },
    { header: 'Against Bill', value: (p) => p.invoice?.billNumber ?? (oldBillOf(p) ? `Old bill ${oldBillOf(p)}` : '') },
    { header: 'Order No.', value: (p) => p.invoice?.po?.poNumber ?? '' },
    { header: 'Location', value: (p) => p.warehouse?.name ?? 'Head office' },
    { header: 'How Paid', value: (p) => MODE_LABEL[p.mode] ?? p.mode },
    { header: 'Paid Through', value: (p) => p.bankAccount?.accountName ?? '' },
    { header: 'Bank', value: (p) => p.bankAccount?.bankName ?? '' },
    { header: 'Reference', value: (p) => p.referenceNo ?? '' },
    { header: 'Cheque No.', value: (p) => p.chequeNo ?? '' },
    { header: 'Cheque Date', value: (p) => asDate(p.chequeDate) },
    { header: 'Amount', value: (p) => asNumber(p.amount) },
    { header: 'Tax Deducted', value: (p) => asNumber(p.tdsAmount) ?? 0 },
    { header: 'Files', value: (p) => (p.attachments ?? []).length },
    { header: 'Recorded By', value: (p) => p.createdBy?.name ?? '' },
    { header: 'Notes', value: (p) => p.notes ?? '' },
  ]

  /**
   * Exports exactly what the filters have left on screen.
   *
   * No second fetch, unlike the three paginated lists: this screen already
   * holds both lists whole, and the filtering happens in the browser. Asking
   * the server again would only risk handing over a different set than the one
   * being looked at.
   */
  /**
   * The outstanding tab, built as a report rather than as a grid.
   *
   * Offered on that tab only. The history tab lists payments that have gone
   * out, which is a different subject with no report behind it yet — and one
   * button that quietly changed what it reported on between two tabs would be
   * the least findable mistake on this screen.
   *
   * Every filter goes up with it. The search box, the ageing band and the
   * dates are all things the outstanding report learned to take for exactly
   * this, so the file answers the question the screen is showing.
   */
  const exportReport = async () => {
    setError(null)
    try {
      const params: Record<string, string> = {}
      if (search.trim()) params.q = search.trim()
      if (supplierId) params.supplierId = supplierId
      if (bucket) params.bucket = bucket
      if (from) params.from = from
      if (to) params.to = to
      setMessage(describeReport(await downloadReport('supplier-outstanding', 'xlsx', params)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The report could not be built.')
    }
  }

  const exportList = async (format: ExportFormat) => {
    setError(null)
    try {
      const owed = tab === 'outstanding'
      const count = owed ? visibleBills.length + visibleOld.length : visiblePayments.length
      if (count === 0) {
        setMessage(`Nothing to export — ${owed ? 'no bills' : 'no payments'} match these filters.`)
        return
      }
      // Two calls rather than one with a ternary inside it: the generic
      // binds to whichever branch TypeScript reads first, and the other list
      // is then the wrong type for its own columns.
      if (owed && visibleOld.length) {
        // Old bills on screen (Part B): one sheet, the purchase bills then the old bills, under the same headings.
        type Row = { bill: OutstandingBill; old?: undefined } | { bill?: undefined; old: (typeof visibleOld)[number] }
        await downloadRows<Row>({
          rows: [...visibleBills.map((bill) => ({ bill })), ...visibleOld.map((old) => ({ old }))],
          columns: OWED_COLUMNS.map((c) => ({
            header: c.header,
            value: (r: Row) => (r.bill ? c.value(r.bill) : OLD_CELL[c.header]?.(r.old) ?? ''),
          })),
          name: 'supplier-outstanding',
          sheet: 'Outstanding',
          format,
        })
      } else if (owed) {
        await downloadRows({
          rows: visibleBills,
          columns: OWED_COLUMNS,
          name: 'supplier-outstanding',
          sheet: 'Outstanding',
          format,
        })
      } else {
        await downloadRows({
          rows: visiblePayments,
          columns: PAID_COLUMNS,
          name: 'supplier-payments',
          sheet: 'Payments Made',
          format,
        })
      }
      setMessage(
        owed
          ? `Exported ${count} outstanding ${count === 1 ? 'bill' : 'bills'}.`
          : `Exported ${count} ${count === 1 ? 'payment' : 'payments'}.`
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not build the export.')
    }
  }

  return (
    <div className="space-y-5">
      {/* `gap-3` without `flex-wrap` — refresh and Export sit beside the
        title on every width instead of dropping to a row of their own
        under it, which on a phone was most of a screen's height spent on
        a heading before a single bill was in view. The title takes a
        size down below `sm` to leave the two buttons room. */}
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Supplier Payments</h1>
          {/* Desk only — on a phone the heading already says what this is,
            and the sentence under it cost a line of a list somebody is
            scrolling. */}
          <p className="page-subtitle hidden sm:block">
            What is owed, and what has been paid against it
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          <ExportButton
            onExport={exportList}
            onReport={tab === 'outstanding' ? exportReport : undefined}
            disabled={loading}
          />
          {/* Money paid before there is a bill to pay (Supplier Advances, 23 Dec 2026) —
            secondary, and no hotkey of its own: Book Payment keeps Alt+N. */}
          <button className="btn-secondary" onClick={() => setPayingAdvance(true)}>
            <Wallet size={15} />
            Pay Advance
          </button>
          {/* Several bills of one supplier at once (owner, 10 Dec 2026). */}
          <button className="btn-primary" onClick={() => setBooking(true)} data-hotkey="new">
            <IndianRupee size={15} />
            Book Payment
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

      {tab === 'outstanding' && summary && (
        <div className={`grid grid-cols-2 gap-3 ${oldBills.length ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
          <div className="glass-card p-3">
            <p className="text-muted-foreground text-xs">Bills outstanding</p>
            <p className="text-foreground mt-1 text-lg font-semibold">{summary.billCount}</p>
          </div>
          <div className="glass-card p-3">
            <p className="text-muted-foreground text-xs">Total outstanding</p>
            <p className="text-foreground mt-1 text-lg font-semibold">
              ₹{money(summary.totalOutstanding)}
            </p>
          </div>
          <div className="glass-card p-3">
            <p className="text-muted-foreground text-xs">Overdue bills</p>
            <p className="mt-1 text-lg font-semibold text-amber-400">{summary.overdueCount}</p>
          </div>
          <div className="glass-card p-3">
            <p className="text-muted-foreground text-xs">Overdue amount</p>
            <p className="mt-1 text-lg font-semibold text-amber-400">
              ₹{money(summary.overdueAmount)}
            </p>
          </div>
          {/* Bills still unpaid from the old books (Part B): a tile of their own, only when there are
            any — the four above stay purchase bills only. The full width on a phone. */}
          {oldBills.length > 0 && (
            <div className="glass-card col-span-2 p-3 lg:col-span-1">
              <p className="text-muted-foreground text-xs">Old Bills</p>
              {payableOld.length > 0 ? (
                <>
                  <p className="text-foreground mt-1 text-lg font-semibold tabular-nums">
                    {payableOld.length}
                    <span className="text-muted-foreground mx-1.5 text-sm font-normal">
                      {payableOld.length === 1 ? 'bill' : 'bills'} ·
                    </span>
                    ₹{money(oldTotal)}
                  </p>
                  {sameNumberCount > 0 && (
                    <p className="warn-text mt-0.5 text-[11px]">+{sameNumberCount} to pay from Accounts</p>
                  )}
                </>
              ) : (
                <p className="warn-text mt-1 text-sm font-medium">{sameNumberCount} to pay from Accounts</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Advances still with a supplier who is owed something here, with Set off beside each
        (Supplier Advances, 23 Dec 2026) — a line of its own; the tiles above are as they were. */}
      {tab === 'outstanding' && (
        <AdvancesWithSuppliers
          advances={advances.filter(
            (a) =>
              (!supplierId || a.supplierId === supplierId) &&
              (bills.some((b) => b.supplier.id === a.supplierId) ||
                oldBills.some((o) => o.supplierId === a.supplierId && !o.sameAsBill))
          )}
          onSetOff={(id) => setSettingOff({ supplierId: id })}
        />
      )}

      <div className="glass-card overflow-hidden p-0">
        {/* Paired rows on a phone, one flowing row at a desk. The grouping
          wrappers are `sm:contents` above a phone, so their children rejoin
          the one wrapping row they were always in — see the same technique
          on Purchase Orders and Purchase Bills. */}
        <div className="border-border flex flex-col gap-2 border-b px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="bg-secondary/60 flex shrink-0 gap-1 rounded-lg p-0.5" role="tablist">
            {(
              [
                ['outstanding', 'Outstanding', bills.length + oldBills.length],
                ['history', 'Payments made', payments.length],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  tab === key
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
                <span
                  className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${
                    tab === key ? 'bg-primary/20' : 'bg-secondary'
                  }`}
                >
                  {count}
                </span>
              </button>
            ))}
          </div>

          <span className="bg-border hidden h-6 w-px shrink-0 lg:block" />

          {/* Search on its own line at a phone width, the two dates on the
            one under it — the row they used to share left the search box
            about 70px wide once the date pair took its fixed share, which
            is not room enough to read what was typed into it, only to
            guess. `sm:contents` still dissolves both back into the one
            flowing row a tablet or a desk has the width for. */}
          <div className="flex flex-col gap-2 sm:contents">
            <div className="border-field-edge bg-field flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 sm:min-w-[150px] sm:max-w-[260px] sm:basis-0 sm:px-2.5">
              <Search size={14} className="text-muted-foreground hidden shrink-0 sm:block" />
              <input
                className="text-foreground placeholder:text-muted-foreground min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
                placeholder={
                  tab === 'outstanding' ? 'Supplier, bill no...' : 'Supplier, payment...'
                }
                title={
                  tab === 'outstanding'
                    ? 'Supplier, our bill number, or theirs'
                    : 'Supplier, payment number, bill, or reference'
                }
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search"
                data-hotkey="search"
              />
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <span className="text-muted-foreground hidden shrink-0 text-xs sm:inline">
                {tab === 'outstanding' ? 'Billed' : 'Paid'}
              </span>
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[8.5rem] sm:flex-none sm:px-3 sm:text-xs"
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
                aria-label={tab === 'outstanding' ? 'Billed on or after' : 'Paid on or after'}
              />
              <span className="text-muted-foreground hidden text-xs sm:inline">to</span>
              <input
                type="date"
                className="form-input h-8 min-w-0 flex-1 px-1 py-0 text-[10px] sm:w-[8.5rem] sm:flex-none sm:px-3 sm:text-xs"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
                aria-label={tab === 'outstanding' ? 'Billed on or before' : 'Paid on or before'}
              />
            </div>
          </div>

          {/* Row: the two things you pick. */}
          <div className="flex items-center gap-2 sm:contents">
            <SmartSelect
              className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-44 sm:flex-none sm:px-3 sm:text-xs"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              aria-label="Filter by supplier"
            >
              <option value="">All suppliers</option>
              {supplierOptions.map((sup) => (
                <option key={sup.id} value={sup.id}>
                  {sup.name}
                </option>
              ))}
            </SmartSelect>

            {/* One dropdown, two meanings — an ageing bucket is nothing on
              the history tab, and how the money left is nothing on a bill
              nobody has paid. Rendering both at once would put a permanently
              useless control in front of somebody on every tab. */}
            {tab === 'outstanding' ? (
              <SmartSelect
                className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-36 sm:flex-none sm:px-3 sm:text-xs"
                value={bucket}
                onChange={(e) => setBucket(e.target.value)}
                aria-label="Filter by ageing"
              >
                <option value="">Any ageing</option>
                {BUCKETS.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </SmartSelect>
            ) : (
              <SmartSelect
                className="form-input h-8 min-w-0 flex-1 px-1.5 py-0 text-[11px] sm:w-36 sm:flex-none sm:px-3 sm:text-xs"
                value={payMode}
                onChange={(e) => setPayMode(e.target.value)}
                aria-label="Filter by how it was paid"
              >
                <option value="">Any way paid</option>
                {Object.entries(MODE_LABEL).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </SmartSelect>
            )}
          </div>

          <div className="flex items-center gap-2 sm:contents">
            {filtersOn && (
              <button className="btn-ghost h-8 shrink-0 px-2 text-xs" onClick={clearFilters}>
                Clear
              </button>
            )}

            <span className="text-muted-foreground ml-auto shrink-0 text-xs tabular-nums">
              {tab === 'outstanding'
                ? `${visibleBills.length + visibleOld.length} ${visibleBills.length + visibleOld.length === 1 ? 'bill' : 'bills'}`
                : `${visiblePayments.length} ${visiblePayments.length === 1 ? 'payment' : 'payments'}`}
            </span>
            {tab === 'history' && (
              <ColumnsButton
                columns={PAYMENT_TOGGLEABLE}
                visible={visibleCols}
                onToggle={toggleColumn}
                onReset={resetColumns}
              />
            )}
          </div>
        </div>

        {loading ? (
          <p className="text-muted-foreground px-4 py-8 text-sm">Loading...</p>
        ) : tab === 'outstanding' ? (
          visibleBills.length === 0 && visibleOld.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <IndianRupee size={22} className="text-muted-foreground mx-auto" />
              <p className="text-foreground mt-2 text-sm font-medium">
                {bills.length === 0 && oldBills.length === 0 ? 'Nothing is outstanding' : 'Nothing matches that'}
              </p>
              <p className="text-muted-foreground mt-1 text-sm">
                {bills.length === 0 && oldBills.length === 0
                  ? 'Every purchase bill on the system is paid in full.'
                  : 'Clear the filters to see every bill that is still owed.'}
              </p>
            </div>
          ) : (
            <div className="list-scope">
              <div className="list-cards divide-border divide-y">
                {visibleBills.map((b) => {
                  const grns = grnsOn(b)
                  const bOpen = expanded === b.id
                  return (
                    <div key={b.id} className="p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-foreground font-medium leading-snug">
                            {b.supplier.name}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <a
                              href={`/print/purchase-bill/${b.id}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-mono text-xs teal-ink underline-offset-2 hover:underline"
                              title="Open this bill to print or save"
                            >
                              {b.billNumber}
                            </a>
                            <span className={bucketClass(b.bucket)}>
                              {b.bucket}
                              {b.daysOverdue > 0 ? ` · ${b.daysOverdue}d` : ''}
                            </span>
                          </div>
                          {b.supplierInvoiceNo && (
                            <p className="text-muted-foreground mt-0.5 text-[10px]">
                              Theirs: {b.supplierInvoiceNo}
                            </p>
                          )}
                        </div>
                        <span className="text-foreground shrink-0 text-right font-semibold tabular-nums">
                          ₹{money(b.balanceAmount)}
                        </span>
                      </div>

                      <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                        <dt className="text-muted-foreground">PO No</dt>
                        <dd className="text-foreground min-w-0">
                          <PoLinks trail={b} />
                        </dd>
                        <dt className="text-muted-foreground">Bill Date</dt>
                        <dd className="text-foreground min-w-0">{formatDate(b.billDate)}</dd>
                        <dt className="text-muted-foreground">Due Date</dt>
                        <dd className="text-foreground min-w-0">
                          {b.dueDate ? (
                            formatDate(b.dueDate)
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </dd>
                        <dt className="text-muted-foreground">Bill total</dt>
                        <dd className="text-foreground min-w-0 tabular-nums">
                          ₹{money(b.totalAmount)}
                        </dd>
                        <dt className="text-muted-foreground">Paid</dt>
                        <dd className="text-foreground min-w-0 tabular-nums">
                          ₹{money(b.paidAmount)}
                        </dd>
                      </dl>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <button
                          onClick={() => setExpanded(bOpen ? null : b.id)}
                          disabled={grns.length === 0 && !b.po?.attachments?.length}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                            grns.length === 0 && !b.po?.attachments?.length
                              ? 'text-muted-foreground cursor-not-allowed opacity-50'
                              : 'bg-primary/10 text-primary hover:bg-primary/20'
                          }`}
                          aria-expanded={bOpen}
                        >
                          {bOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          {bOpen ? 'Hide receipts' : 'Receipts & files'}
                        </button>
                        <button
                          type="button"
                          className="btn-primary h-7 px-2.5 text-xs"
                          onClick={() => setPaying(b)}
                        >
                          Pay
                        </button>
                      </div>

                      {bOpen && (
                        <div className="mt-2.5">
                          <BillTrailPanel billNumber={b.billNumber} po={b.po} lines={b.lines} />
                        </div>
                      )}
                    </div>
                  )
                })}
                {/* Old bills from the old books (Part B), after the purchase bills: no order, no receipts. */}
                {visibleOld.map((o) => {
                  const why = sameNumberText(o)
                  return (
                    <div key={`old-${o.supplierId}-${o.billNo}`} className="p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-foreground font-medium leading-snug">{o.supplierName}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <span className="text-foreground font-mono text-xs">{o.billNo}</span>
                            <span className="badge-purple">Old Bill</span>
                            <span className={bucketClass(o.bucket)}>
                              {o.bucket}
                              {o.daysOverdue > 0 ? ` · ${o.daysOverdue}d` : ''}
                            </span>
                          </div>
                        </div>
                        {/* No figure for one with a purchase bill's number: the books' sum counts both (Ruling T4c). */}
                        <span className="text-foreground shrink-0 text-right font-semibold tabular-nums">
                          {o.sameAsBill ? <span className="text-muted-foreground">—</span> : `₹${money(o.owed)}`}
                        </span>
                      </div>

                      <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                        <dt className="text-muted-foreground">PO No</dt>
                        <dd className="text-muted-foreground min-w-0">—</dd>
                        <dt className="text-muted-foreground">Bill Date</dt>
                        <dd className="text-foreground min-w-0">{formatDate(o.billDate)}</dd>
                        <dt className="text-muted-foreground">Due Date</dt>
                        <dd className="text-foreground min-w-0">
                          {o.dueDate ? formatDate(o.dueDate) : <span className="text-muted-foreground">—</span>}
                        </dd>
                        <dt className="text-muted-foreground">Bill total</dt>
                        <dd className="text-foreground min-w-0 tabular-nums">₹{money(o.billAmount)}</dd>
                        <dt className="text-muted-foreground">Paid</dt>
                        <dd className="text-foreground min-w-0 tabular-nums">
                          {o.sameAsBill ? <span className="text-muted-foreground">—</span> : `₹${money(oldBillPaid(o))}`}
                        </dd>
                      </dl>

                      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                        {why ? (
                          <span className="warn-text text-right text-xs leading-snug">{why}</span>
                        ) : (
                          <button
                            type="button"
                            className="btn-primary h-7 px-2.5 text-xs"
                            onClick={() => setPayingOld(o)}
                          >
                            Pay
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="list-rows w-full">
                <table className="data-table w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th style={{ width: 30 }} />
                      <th>Supplier Name</th>
                      <th>Purchase Bill No</th>
                      <th className="col-full">PO No</th>
                      <th className="col-roomy" title="The date the bill was booked — the list runs latest first">
                        Bill Date
                      </th>
                      <th className="col-roomy">Due Date</th>
                      <th className="col-wide" style={{ textAlign: 'right' }}>
                        Bill total
                      </th>
                      <th className="col-wide" style={{ textAlign: 'right' }}>
                        Paid
                      </th>
                      <th style={{ textAlign: 'right' }}>Outstanding</th>
                      <th>Ageing</th>
                      <th className="col-roomy">Files</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleBills.map((b, i) => {
                      const grns = grnsOn(b)
                      const bOpen = expanded === b.id
                      const canExpand = grns.length > 0 || Boolean(b.po?.attachments?.length)
                      return (
                        <Fragment key={b.id}>
                          <tr data-row tabIndex={i === 0 ? 0 : -1}>
                            <td>
                              <button
                                className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                                  !canExpand
                                    ? 'text-muted-foreground cursor-not-allowed opacity-50'
                                    : 'bg-primary/10 text-primary hover:bg-primary/20'
                                }`}
                                onClick={() => setExpanded(bOpen ? null : b.id)}
                                disabled={!canExpand}
                                title={bOpen ? 'Hide receipts' : 'Show receipts and files'}
                                aria-label={`${bOpen ? 'Hide' : 'Show'} receipts on ${b.billNumber}`}
                                aria-expanded={bOpen}
                              >
                                {bOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </td>
                            <td>
                              <div className="text-foreground max-w-[14rem] truncate">
                                {b.supplier.name}
                              </div>
                            </td>
                            <td className="whitespace-nowrap">
                              <a
                                href={`/print/purchase-bill/${b.id}`}
                                target="_blank"
                                rel="noreferrer"
                                data-row-open
                                className="font-mono text-xs teal-ink hover:underline"
                                title="Open this bill to print or save"
                              >
                                {b.billNumber}
                              </a>
                              {b.supplierInvoiceNo && (
                                <div className="text-muted-foreground text-[10px]">
                                  Theirs: {b.supplierInvoiceNo}
                                </div>
                              )}
                            </td>
                            <td className="col-full whitespace-nowrap text-xs">
                              <PoLinks trail={b} />
                            </td>
                            <td className="col-roomy whitespace-nowrap text-xs">{formatDate(b.billDate)}</td>
                            <td className="col-roomy text-xs">
                              {b.dueDate ? (
                                formatDate(b.dueDate)
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="col-wide text-right tabular-nums">
                              ₹{money(b.totalAmount)}
                            </td>
                            <td className="col-wide text-right tabular-nums">
                              ₹{money(b.paidAmount)}
                            </td>
                            <td className="text-foreground text-right font-medium tabular-nums">
                              ₹{money(b.balanceAmount)}
                            </td>
                            <td>
                              <span className={bucketClass(b.bucket)}>
                                {b.bucket}
                                {b.daysOverdue > 0 ? ` · ${b.daysOverdue}d` : ''}
                              </span>
                            </td>
                            <td className="col-roomy whitespace-nowrap">
                              <FilesCell
                                count={billFiles(b).length}
                                onOpen={() => setFilesFor({ trail: b, label: b.billNumber })}
                                what="on this bill's order and receipts"
                              />
                            </td>
                            <td className="whitespace-nowrap text-right">
                              <button
                                type="button"
                                className="btn-primary h-7 px-2.5 text-xs"
                                onClick={() => setPaying(b)}
                              >
                                Pay
                              </button>
                            </td>
                          </tr>
                          {bOpen && canExpand && (
                            <tr>
                              <td colSpan={12} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                                <BillTrailPanel
                                  billNumber={b.billNumber}
                                  po={b.po}
                                  lines={b.lines}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                    {/* Old bills from the old books (Part B), after the purchase bills, in the same columns:
                      no order and no receipts behind them, ageing from the due date or the bill date. */}
                    {visibleOld.map((o, i) => {
                      const why = sameNumberText(o)
                      return (
                        <tr
                          key={`old-${o.supplierId}-${o.billNo}`}
                          data-row
                          tabIndex={visibleBills.length === 0 && i === 0 ? 0 : -1}
                        >
                          <td />
                          <td>
                            <div className="text-foreground max-w-[14rem] truncate" title={o.supplierName}>
                              {o.supplierName}
                            </div>
                          </td>
                          <td>
                            <div className="whitespace-nowrap">
                              <span className="text-foreground font-mono text-xs">{o.billNo}</span>
                              <span className="badge-purple ml-1.5 align-middle">Old Bill</span>
                            </div>
                            {/* Why there is no Pay, where "Theirs:" sits on a purchase bill — held narrow so
                              the columns keep the widths they have without old bills. */}
                            {why && <div className="warn-text mt-0.5 max-w-[10rem] text-[10px] leading-snug">{why}</div>}
                          </td>
                          <td className="col-full whitespace-nowrap text-xs">
                            <span className="text-muted-foreground">—</span>
                          </td>
                          <td className="col-roomy whitespace-nowrap text-xs">{formatDate(o.billDate)}</td>
                          <td className="col-roomy text-xs">
                            {o.dueDate ? formatDate(o.dueDate) : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className="col-wide text-right tabular-nums">₹{money(o.billAmount)}</td>
                          {/* Paid and Outstanding stay blank ("—") for one with a purchase bill's number:
                            the books add the two bills under that number (Ruling T4c). */}
                          <td className="col-wide text-right tabular-nums">
                            {o.sameAsBill ? <span className="text-muted-foreground">—</span> : `₹${money(oldBillPaid(o))}`}
                          </td>
                          <td className="text-foreground text-right font-medium tabular-nums">
                            {o.sameAsBill ? <span className="text-muted-foreground">—</span> : `₹${money(o.owed)}`}
                          </td>
                          <td>
                            <span className={bucketClass(o.bucket)}>
                              {o.bucket}
                              {o.daysOverdue > 0 ? ` · ${o.daysOverdue}d` : ''}
                            </span>
                          </td>
                          <td className="col-roomy whitespace-nowrap">
                            <span className="text-muted-foreground">—</span>
                          </td>
                          <td className="whitespace-nowrap text-right">
                            {why ? null : (
                              <button
                                type="button"
                                className="btn-primary h-7 px-2.5 text-xs"
                                onClick={() => setPayingOld(o)}
                                data-row-open
                              >
                                Pay
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )
        ) : visiblePayments.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <IndianRupee size={22} className="text-muted-foreground mx-auto" />
            <p className="text-foreground mt-2 text-sm font-medium">
              {payments.length === 0 ? 'No payments yet' : 'Nothing matches that'}
            </p>
            <p className="text-muted-foreground mt-1 text-sm">
              {payments.length === 0
                ? 'Payments recorded against a purchase bill will appear here.'
                : 'Clear the filters to see every payment made.'}
            </p>
          </div>
        ) : (
          <div className="list-scope">
            <div className="list-cards divide-border divide-y">
              {visiblePayments.map((p) => {
                const grns = p.invoice ? grnsOn(p.invoice) : []
                /** An advance's set-offs open under it instead of a bill's receipts; a bill's (or an old bill's) payment has none. */
                const setOffs = isAdvancePayment(p) ? p.advanceSetOffs ?? [] : []
                const canExpand = grns.length > 0 || Boolean(p.invoice?.po?.attachments?.length) || setOffs.length > 0
                const pOpen = expanded === p.id
                return (
                  <div key={p.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="text-foreground font-mono text-xs font-semibold">
                          {p.paymentNumber}
                        </span>
                        <p className="text-foreground mt-1 font-medium leading-snug">
                          {p.supplier.name}
                        </p>
                      </div>
                      <span className="text-foreground shrink-0 text-right font-semibold tabular-nums">
                        ₹{money(p.amount)}
                      </span>
                    </div>

                    <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                      <dt className="text-muted-foreground">Payment Date</dt>
                      <dd className="text-foreground min-w-0">{formatDate(p.paymentDate)}</dd>
                      <dt className="text-muted-foreground">Against Bill</dt>
                      <dd className="text-foreground min-w-0">
                        {p.invoice ? (
                          <a
                            href={`/print/purchase-bill/${p.invoice.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono teal-ink underline-offset-2 hover:underline"
                            title="Open this bill to print or save"
                          >
                            {p.invoice.billNumber}
                          </a>
                        ) : oldBillOf(p) ? (
                          <span className="text-foreground">
                            Old bill <span className="font-mono">{oldBillOf(p)}</span>
                          </span>
                        ) : (
                          <AdvanceBillText left={Number(p.advanceLeft ?? 0)} reversed={p.status === 'REVERSED'} />
                        )}
                      </dd>
                      <dt className="text-muted-foreground">PO No</dt>
                      <dd className="text-foreground min-w-0">
                        <PoLinks trail={p.invoice} />
                      </dd>
                      <dt className="text-muted-foreground">Payment Mode</dt>
                      <dd className="text-foreground min-w-0">
                        {MODE_LABEL[p.mode] ?? p.mode}
                        {(p.chequeNo || p.referenceNo) && (
                          <span className="text-muted-foreground">
                            {' '}
                            · {p.chequeNo || p.referenceNo}
                          </span>
                        )}
                      </dd>
                      <dt className="text-muted-foreground">Paid Through</dt>
                      <dd className="text-foreground min-w-0">
                        {p.bankAccount ? (
                          p.bankAccount.accountName
                        ) : (
                          <span className="text-muted-foreground">
                            {p.mode === 'CASH' ? 'Cash in hand' : '—'}
                          </span>
                        )}
                      </dd>
                      {Number(p.tdsAmount ?? 0) > 0 && (
                        <>
                          <dt className="text-muted-foreground">Tax deducted</dt>
                          <dd className="text-foreground min-w-0 tabular-nums">
                            ₹{money(p.tdsAmount ?? 0)}
                          </dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Recorded By</dt>
                      <dd className="text-foreground min-w-0">{p.createdBy?.name ?? '—'}</dd>
                      {p.status === 'REVERSED' && (
                        <>
                          <dt className="text-muted-foreground">Reversed</dt>
                          <dd className="min-w-0 text-amber-400">
                            {p.reversalReason ?? 'no reason recorded'}
                          </dd>
                        </>
                      )}
                    </dl>

                    <a
                      href={`/print/supplier-payment/${p.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-ghost mt-2 h-7 px-2 text-xs"
                    >
                      <Printer size={13} /> View / Print
                    </a>
                    {canSetOff(p) && (
                      <button
                        className="btn-ghost mt-2 h-7 px-2 text-xs"
                        onClick={() => setSettingOff({ advanceId: p.id, supplierId: p.supplier.id })}
                        disabled={busy}
                      >
                        <ArrowLeftRight size={13} /> Set off
                      </button>
                    )}
                    {p.status !== 'REVERSED' && (
                      <button
                        className="btn-ghost mt-2 h-7 px-2 text-xs"
                        onClick={() => void reverse(p)}
                        disabled={busy}
                      >
                        <Undo2 size={13} /> Reverse this payment
                      </button>
                    )}
                    {canDelete && (
                      <button
                        className="btn-ghost mt-2 h-7 px-2 text-xs text-red-400"
                        onClick={() => setDeleting({ kind: 'payment', id: p.id, number: p.paymentNumber, advance: isAdvancePayment(p) })}
                        disabled={busy}
                      >
                        <Trash2 size={13} /> Delete
                      </button>
                    )}

                    {canExpand && (
                      <div className="mt-3">
                        <button
                          onClick={() => setExpanded(pOpen ? null : p.id)}
                          className="bg-primary/10 text-primary hover:bg-primary/20 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
                          aria-expanded={pOpen}
                        >
                          {pOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          {p.invoice
                            ? pOpen ? 'Hide receipts' : 'Receipts & files'
                            : pOpen ? 'Hide set-offs' : 'Set-offs'}
                        </button>
                        {pOpen && p.invoice && (
                          <div className="mt-2.5">
                            <BillTrailPanel
                              billNumber={p.invoice.billNumber}
                              po={p.invoice.po}
                              lines={p.invoice.lines}
                            />
                          </div>
                        )}
                        {pOpen && !p.invoice && (
                          <div className="mt-2.5">
                            <AdvanceSetOffsPanel
                              paymentNumber={p.paymentNumber}
                              setOffs={setOffs}
                              onRemove={(s) => setRemovingSetOff({ payment: p, setOff: s })}
                              busy={busy}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="list-rows w-full">
              {/* One fact per column, from PAYMENT_COLUMNS (owner, 10 Dec 2026); Status and Actions
                pinned at the right while the rest scrolls sideways. */}
              <ScrollableTable fitScreen={72} className={EASY_SIDEWAYS_BAR}>
                <table className="data-table w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th style={{ width: 30 }} />
                      {shownCols.map((c) => (
                        <th
                          key={c.key}
                          className={`whitespace-nowrap ${c.key === 'status' ? `${PINNED_STATUS} bg-secondary` : ''}`}
                          style={{
                            ...(c.numeric ? { textAlign: 'right' as const } : {}),
                            ...(c.key === 'status' ? { right: ACTIONS_WIDTH } : {}),
                          }}
                        >
                          {c.label}
                        </th>
                      ))}
                      <th
                        className="border-border bg-secondary sticky right-0 z-10 border-l"
                        style={{ width: ACTIONS_WIDTH, minWidth: ACTIONS_WIDTH, maxWidth: ACTIONS_WIDTH }}
                      />
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePayments.map((p, i) => {
                      const grns = p.invoice ? grnsOn(p.invoice) : []
                      /** An advance's set-offs open under it instead of a bill's receipts; a bill's (or an old bill's) payment has none. */
                      const setOffs = isAdvancePayment(p) ? p.advanceSetOffs ?? [] : []
                      const canExpand = grns.length > 0 || Boolean(p.invoice?.po?.attachments?.length) || setOffs.length > 0
                      const pOpen = expanded === p.id
                      /** A payment of an old bill: nothing opens under it — no order, no receipts, no set-offs. */
                      const oldNo = oldBillOf(p)
                      const isCheque = p.mode === 'CHEQUE' || p.mode === 'PDC'
                      const dash = <span className="text-muted-foreground">—</span>
                      const cell = (key: string) => {
                        switch (key) {
                          case 'number':
                            return <span className="font-mono text-xs teal-ink">{p.paymentNumber}</span>
                          case 'date':
                            return formatDate(p.paymentDate)
                          case 'supplier':
                            return (
                              <div className="text-foreground max-w-[14rem] truncate" title={p.supplier.name}>
                                {p.supplier.name}
                              </div>
                            )
                          case 'bill':
                            return p.invoice ? (
                              <a
                                href={`/print/purchase-bill/${p.invoice.id}`}
                                target="_blank"
                                rel="noreferrer"
                                className="font-mono teal-ink hover:underline"
                                title="Open this bill to print or save"
                              >
                                {p.invoice.billNumber}
                              </a>
                            ) : oldNo ? (
                              <span className="text-foreground">
                                Old bill <span className="font-mono">{oldNo}</span>
                              </span>
                            ) : (
                              <AdvanceBillText left={Number(p.advanceLeft ?? 0)} reversed={p.status === 'REVERSED'} />
                            )
                          case 'supplierBill':
                            return p.invoice?.supplierInvoiceNo || dash
                          case 'po':
                            return <PoLinks trail={p.invoice} />
                          case 'grn':
                            return grns.length ? grns.map((g) => g.grnNumber).join(', ') : dash
                          case 'mode':
                            return MODE_LABEL[p.mode] ?? p.mode
                          case 'reference':
                            return p.referenceNo || dash
                          case 'chequeNo':
                            return isCheque && p.chequeNo ? p.chequeNo : dash
                          case 'chequeDate':
                            return isCheque && p.chequeDate ? formatDate(p.chequeDate) : dash
                          case 'paidThrough':
                            return p.bankAccount ? (
                              <span title={p.bankAccount.bankName}>{p.bankAccount.accountName}</span>
                            ) : p.mode === 'CASH' ? (
                              'Cash in hand'
                            ) : (
                              dash
                            )
                          case 'location':
                            return p.warehouse?.name ?? 'Head office'
                          case 'amount':
                            return `₹${money(p.amount)}`
                          case 'tds':
                            return Number(p.tdsAmount ?? 0) > 0 ? `₹${money(p.tdsAmount ?? 0)}` : dash
                          case 'notes':
                            return p.notes ? <span title={p.notes}>{p.notes}</span> : dash
                          case 'recordedBy':
                            return p.createdBy?.name ?? '—'
                          case 'files':
                            /* The payment's own papers count here too, with its bill's order and receipts. */
                            return (
                              <FilesCell
                                count={billFiles(paymentTrail(p)).length}
                                onOpen={() =>
                                  setFilesFor({
                                    trail: paymentTrail(p),
                                    label: p.invoice?.billNumber ?? p.paymentNumber,
                                  })
                                }
                                what="on this payment, and on its bill's order and receipts"
                              />
                            )
                          case 'status':
                            return p.status === 'REVERSED' ? (
                              <span
                                className="badge-neutral"
                                title={p.reversalReason ? `Reversed: ${p.reversalReason}` : 'Reversed'}
                              >
                                Reversed
                              </span>
                            ) : (
                              <span className="badge-success">Posted</span>
                            )
                          default:
                            return null
                        }
                      }
                      return (
                        <Fragment key={p.id}>
                          <tr data-row tabIndex={i === 0 ? 0 : -1}>
                            <td>
                              <button
                                className={`flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                                  !canExpand
                                    ? 'text-muted-foreground cursor-not-allowed opacity-50'
                                    : 'bg-primary/10 text-primary hover:bg-primary/20'
                                }`}
                                onClick={() => setExpanded(pOpen ? null : p.id)}
                                disabled={!canExpand}
                                title={
                                  p.invoice
                                    ? pOpen ? 'Hide receipts' : 'Show receipts and files'
                                    : oldNo
                                      ? 'An old bill from the old books has no receipts or files'
                                      : pOpen ? 'Hide set-offs' : 'Show the bills this advance is set off against'
                                }
                                aria-label={
                                  oldNo
                                    ? `Nothing to show on ${p.paymentNumber}`
                                    : `${pOpen ? 'Hide' : 'Show'} ${p.invoice ? 'receipts' : 'set-offs'} on ${p.paymentNumber}`
                                }
                                aria-expanded={pOpen}
                                data-row-open
                              >
                                {pOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              </button>
                            </td>
                            {shownCols.map((c) => (
                              <td
                                key={c.key}
                                className={`${c.cellClass ?? ''} ${c.key === 'status' ? `${PINNED_STATUS} bg-card` : ''}`}
                                style={{
                                  ...(c.numeric ? { textAlign: 'right' as const } : {}),
                                  ...(c.key === 'status' ? { right: ACTIONS_WIDTH } : {}),
                                }}
                              >
                                {cell(c.key)}
                              </td>
                            ))}
                            <td
                              className="border-border bg-card sticky right-0 z-10 border-l"
                              style={{ width: ACTIONS_WIDTH, minWidth: ACTIONS_WIDTH, maxWidth: ACTIONS_WIDTH }}
                            >
                              <ActionMenu label={`Actions for ${p.paymentNumber}`} items={paymentActions(p)} />
                            </td>
                          </tr>
                          {pOpen && canExpand && p.invoice && (
                            <tr>
                              <td colSpan={shownCols.length + 2} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                                <BillTrailPanel
                                  billNumber={p.invoice.billNumber}
                                  po={p.invoice.po}
                                  lines={p.invoice.lines}
                                />
                              </td>
                            </tr>
                          )}
                          {pOpen && canExpand && !p.invoice && (
                            <tr>
                              <td colSpan={shownCols.length + 2} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                                <AdvanceSetOffsPanel
                                  paymentNumber={p.paymentNumber}
                                  setOffs={setOffs}
                                  onRemove={(s) => setRemovingSetOff({ payment: p, setOff: s })}
                                  busy={busy}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </ScrollableTable>
            </div>
          </div>
        )}
      </div>

      {filesFor && (
        <BillFilesDialog
          trail={filesFor.trail}
          label={filesFor.label}
          onClose={() => setFilesFor(null)}
        />
      )}

      {booking && (
        <BookPaymentDialog
          onClose={() => setBooking(false)}
          onSaved={(msg) => {
            setBooking(false)
            setError(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {payingAdvance && (
        <PayAdvanceDialog
          onClose={() => setPayingAdvance(false)}
          onSaved={(msg) => {
            setPayingAdvance(false)
            setError(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {payingOld && (
        <PayOldBillDialog
          bill={payingOld}
          onClose={() => setPayingOld(null)}
          onSaved={(msg) => {
            setPayingOld(null)
            setError(null)
            setMessage(msg)
            void load()
          }}
        />
      )}

      {paying && (
        <RecordPaymentDialog
          bill={paying}
          onClose={() => setPaying(null)}
          onSaved={(msg) => {
            setPaying(null)
            setMessage(msg)
            void load()
          }}
          onSetOffInstead={() => {
            setPaying(null)
            setSettingOff({ billId: paying.id, supplierId: paying.supplier.id })
          }}
        />
      )}

      {settingOff && (
        <SetOffAdvanceDialog
          advanceId={settingOff.advanceId}
          billId={settingOff.billId}
          supplierId={settingOff.supplierId}
          onClose={() => setSettingOff(null)}
          onSaved={(msg) => {
            setSettingOff(null)
            setError(null)
            setMessage(msg)
            void load()
          }}
        />
      )}
      {removingSetOff && (
        <ReasonDialog
          title={`Remove the set-off of ₹${money(removingSetOff.setOff.amount)} against ${
            removingSetOff.setOff.invoice?.billNumber ??
            (removingSetOff.setOff.openingBillNo ? `old bill ${removingSetOff.setOff.openingBillNo}` : 'the bill')
          }?`}
          description={`${setOffAgainst(removingSetOff.setOff) ?? 'The bill'} is owed that amount again, and ${
            removingSetOff.payment.paymentNumber
          } has it back to set off.`}
          confirmLabel="Remove"
          minLength={3}
          placeholder="e.g. set against the wrong bill, wrong amount"
          busy={busy}
          onCancel={() => setRemovingSetOff(null)}
          onConfirm={(reason) => void removeSetOff(removingSetOff.payment, removingSetOff.setOff, reason)}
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
