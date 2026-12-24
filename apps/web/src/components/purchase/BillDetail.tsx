'use client'

import { chargeSnapshot } from '@ld-erp/shared'

import { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Building2,
  Calculator,
  Download,
  FileText,
  Loader2,
  MessageSquare,
  Package,
  Paperclip,
  Percent,
  Receipt,
  Undo2,
  Wallet,
  X,
} from 'lucide-react'
import { Section } from './PurchaseOrderDialog'
import type { BillAttachment, PurchaseBill } from './PurchaseBillDialog'
import { api, ApiError } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { itemShade } from '@/lib/items'
import { DOC_WORDS, NOTE_STATUS, REASON_WORDS, type NoteStatus } from './noteTypes'

const inr = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const qtyFmt = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })

const MODE_LABEL: Record<string, string> = {
  CASH: 'Cash',
  CHEQUE: 'Cheque',
  NEFT: 'NEFT',
  RTGS: 'RTGS',
  UPI: 'UPI',
  PDC: 'Post-dated cheque',
}

/*
 * The status words come from `noteTypes` now.
 *
 * This file used to keep its own map, and it had drifted: it carried ISSUED
 * and SETTLED, of which SETTLED has never been a value the database can hold —
 * the old enum's third state was ADJUSTED. A settled note therefore fell
 * through to the bare enum name and printed as a grey "ADJUSTED" badge. One
 * map, shared with the notes screens, is what stops that happening again.
 */

// Kept in step with the same map on the bills list, so a bill reads the same
// badge whether it is glanced at in the table or opened in full.
const STATUS: Record<string, { label: string; cls: string }> = {
  UNPAID: { label: 'Unpaid', cls: 'badge-warning' },
  PARTIAL: { label: 'Part paid', cls: 'badge-info' },
  PAID: { label: 'Paid', cls: 'badge-success' },
  CANCELLED: { label: 'Cancelled', cls: 'badge-neutral' },
}

/** The PO a bill line is on: its receipt line's, or its service order line's (owner, 14 Dec 2026). */
export const poOfBillLine = (l: NonNullable<PurchaseBill['lines']>[number]): string | null =>
  l.grnLine?.poLine?.po?.poNumber ?? l.poLine?.po?.poNumber ?? null

/** Every PO a bill covers — a Book GRN receipt holds several — without repeats, in number order. */
export const posOnBill = (bill: PurchaseBill): string[] =>
  [...new Set([bill.po?.poNumber, ...(bill.lines ?? []).map(poOfBillLine)].filter((n): n is string => Boolean(n)))].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true }),
  )

/**
 * The goods on a bill, as a table.
 *
 * This is what opens under a row in the list, and it is deliberately only the
 * items — the question somebody asks of a list is "what was on this one", and
 * answering it with six more panels of money and payment history turns a list
 * into a report. The rest lives behind View details.
 */
export function BillItems({ bill }: { bill: PurchaseBill }) {
  const lines = bill.lines ?? []

  return (
    <table className="subtable w-full">
      <thead className="sticky top-0 z-10">
        <tr>
          <th className="col-roomy">Item code</th>
          <th>Item</th>
          <th className="col-full">HSN</th>
          <th className="col-wide">From GRN</th>
          <th className="col-wide">PO No</th>
          <th className="text-right">Qty</th>
          <th className="text-right">Rate</th>
          <th className="col-wide text-right">Taxable</th>
          <th className="text-right">GST</th>
          <th className="text-right">Amount</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => {
          const orderRate = l.grnLine?.unitRate != null ? Number(l.grnLine.unitRate) : null
          const billed = Number(l.unitPrice ?? 0)
          // The rate booked is not always the rate the supplier asked for.
          const heldToOrder = orderRate != null && Math.abs(billed - orderRate) < 0.005

          return (
            <tr key={l.id}>
              <td className="text-muted-foreground col-roomy font-mono">{l.item?.code ?? '—'}</td>
              <td className="text-foreground">
                {l.item?.name ?? '—'}
                {itemShade(l.item) && (
                  <div className="text-muted-foreground text-[10px]">{itemShade(l.item)}</div>
                )}
                {l.description && (
                  <div className="text-muted-foreground text-[10px]">{l.description}</div>
                )}
              </td>
              <td className="text-muted-foreground col-full font-mono">
                {l.hsnCode ?? l.item?.hsnCode ?? '—'}
              </td>
              <td className="text-muted-foreground col-wide font-mono">
                {l.grnLine?.grn?.grnNumber ?? 'Direct'}
                {/* The bill claims the whole delivery, rejected part
                  included — said here so it stays visible after the bill is
                  saved, not only while it is being pulled in. Amber only for
                  what is still unclaimed: a rejection already noted straight
                  off the receipt, before this bill existed, is not still
                  waiting on one. */}
                {(() => {
                  const rejected = Number(l.grnLine?.rejectedQty ?? 0)
                  if (!rejected) return null
                  const noted = Number(l.grnLine?.rejectedNotedQty ?? 0)
                  const remaining = Math.max(0, rejected - noted)
                  return remaining > 0 ? (
                    <div className="text-amber-500">{qtyFmt(remaining)} rejected</div>
                  ) : (
                    <div className="text-muted-foreground">{qtyFmt(rejected)} rejected · noted</div>
                  )
                })()}
              </td>
              <td className="text-muted-foreground col-wide font-mono">{poOfBillLine(l) ?? '—'}</td>
              <td className="text-foreground text-right tabular-nums">
                {qtyFmt(l.qty)}
                {l.item?.uom?.symbol && (
                  <span className="text-muted-foreground ml-1">{l.item.uom.symbol}</span>
                )}
              </td>
              <td className="text-right tabular-nums">
                <span className="text-foreground">₹{inr(billed)}</span>
                {orderRate != null && !heldToOrder && (
                  <div className="text-muted-foreground text-[10px]">order ₹{inr(orderRate)}</div>
                )}
              </td>
              <td className="text-muted-foreground col-wide text-right tabular-nums">
                ₹{inr(l.taxableValue)}
              </td>
              <td className="text-muted-foreground text-right tabular-nums">
                {Number(l.gstRate ?? 0)}%
              </td>
              <td className="text-foreground text-right font-medium tabular-nums">
                ₹{inr(l.amount)}
              </td>
            </tr>
          )
        })}
      </tbody>
      {/* One cell per column, each carrying its column's tier, rather than a
        colSpan across the first six. A colSpan counts columns that are no
        longer there once a tier drops out, and the totals then sit under
        whichever heading happens to be in that place — which is worse than
        no total at all. */}
      <tfoot>
        <tr>
          <td className="col-roomy" />
          <td className="text-muted-foreground">Total</td>
          <td className="col-full" />
          <td className="col-wide" />
          <td className="col-wide" />
          <td />
          <td />
          <td className="col-wide text-right tabular-nums">₹{inr(bill.taxableAmount)}</td>
          <td />
          <td className="text-right tabular-nums">₹{inr(bill.totalAmount)}</td>
        </tr>
      </tfoot>
    </table>
  )
}

/** A file behind a bill, tagged with which document it actually hangs off. */
export type BillFile = BillAttachment & { kind: FileKind; source: string }

/**
 * Which table a file lives in, and so which route signs its download link.
 *
 * `payment` is the one that hangs off the money rather than the goods — the
 * bank advice or the cheque counterfoil, attached when the payment was
 * recorded. It only ever appears on a payment's own row.
 */
export type FileKind = 'order' | 'receipt' | 'payment'

const FILE_ROUTES: Record<FileKind, string> = {
  order: 'attachments',
  receipt: 'grn-attachments',
  payment: 'payment-attachments',
}

/**
 * Every file behind a bill, from its order and from each of its receipts.
 *
 * A bill carries no files of its own — the quotation was agreed on the order
 * and the challan came in on the receipt, and both stay where they were
 * attached. A receipt reached through several bill lines would otherwise
 * contribute its files once per line, so they are gathered by id.
 */
export interface FileTrail {
  po?: { poNumber: string; attachments?: BillAttachment[] } | null
  lines?: Array<{
    grnLine?: { grn: { grnNumber: string; attachments?: BillAttachment[] } } | null
  }>
  /** Set only when the trail is being shown for one payment. */
  payment?: { paymentNumber: string; attachments?: BillAttachment[] } | null
}

export function billFiles(bill: FileTrail): BillFile[] {
  const seen = new Map<string, BillFile>()

  // The payment's own files lead, where there are any: somebody opening this
  // from a payment row came for the advice or the counterfoil, not for the
  // quotation that was agreed two months earlier.
  for (const f of bill.payment?.attachments ?? []) {
    seen.set(f.id, { ...f, kind: 'payment', source: bill.payment!.paymentNumber })
  }
  for (const f of bill.po?.attachments ?? []) {
    if (!seen.has(f.id)) seen.set(f.id, { ...f, kind: 'order', source: bill.po!.poNumber })
  }
  for (const line of bill.lines ?? []) {
    const grn = line.grnLine?.grn
    if (!grn) continue
    for (const f of grn.attachments ?? []) {
      if (!seen.has(f.id)) seen.set(f.id, { ...f, kind: 'receipt', source: grn.grnNumber })
    }
  }

  return [...seen.values()]
}

const fileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * The papers hanging off a bill's order and its receipts.
 *
 * A bill carries no files of its own — the quotation was agreed on the order
 * and the challan came in on the receipt, and both stay where they were
 * attached. Gathering them here is what saves opening two more screens to
 * check a bill against what was promised and what arrived.
 *
 * `kind` decides which endpoint signs the link: an order's files and a
 * receipt's files are different tables and different routes.
 */
function Attachments({ files }: { files: BillFile[] }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const open = async (file: { id: string; kind: FileKind }) => {
    setBusy(file.id)
    setError(null)
    try {
      // The link is signed and short-lived, so it is fetched at the moment it
      // is wanted rather than put in the page and left to go stale.
      const path = FILE_ROUTES[file.kind]
      const res = await api.get<{ data: { url: string } }>(`/purchase/${path}/${file.id}/link`)
      window.open(res.data.url, '_blank', 'noopener')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open that file. Try again.')
    } finally {
      setBusy(null)
    }
  }

  if (!files.length) {
    return <p className="text-muted-foreground text-sm">No files on the order or its receipts.</p>
  }

  return (
    <>
      {error && (
        <div className="mb-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-border text-muted-foreground border-b text-left">
              <th className="py-2 pr-3 font-medium">File</th>
              <th className="py-2 pr-3 font-medium">On</th>
              <th className="py-2 pr-3 font-medium">Added</th>
              <th className="py-2 pr-3 text-right font-medium">Size</th>
              <th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.id} className="border-border/50 border-b last:border-0">
                <td className="text-foreground py-2 pr-3">
                  <span className="inline-flex items-center gap-1.5">
                    <Paperclip size={12} className="text-muted-foreground shrink-0" />
                    {f.fileName}
                  </span>
                </td>
                <td className="text-muted-foreground py-2 pr-3 font-mono">{f.source}</td>
                <td className="text-muted-foreground py-2 pr-3">{formatDate(f.createdAt)}</td>
                <td className="text-muted-foreground py-2 pr-3 text-right tabular-nums">
                  {fileSize(f.sizeBytes)}
                </td>
                <td className="py-2 text-right">
                  <button
                    className="btn-ghost p-1"
                    onClick={() => void open(f)}
                    disabled={busy === f.id}
                    title={`Open ${f.fileName}`}
                    aria-label={`Open ${f.fileName}`}
                  >
                    {busy === f.id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Download size={14} />
                    )}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function Field({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-[11px]">{label}</dt>
      <dd className="text-foreground mt-0.5 text-sm">{value}</dd>
    </div>
  )
}

/**
 * Everything a bill is, in one read-only window.
 *
 * Opened from the row's actions rather than from the row itself, because this
 * is the answer to "tell me everything about this one" and not the answer to
 * "what is on this list". Nothing in here is a control — somebody who came to
 * check a figure should not be one slip away from changing it.
 */
export function BillDetailDialog({ bill, onClose }: { bill: PurchaseBill; onClose: () => void }) {
  const receipts = [
    ...new Set((bill.lines ?? []).map((l) => l.grnLine?.grn?.grnNumber).filter(Boolean)),
  ] as string[]

  const paid = Number(bill.paidAmount ?? 0)
  const balance = Number(bill.balanceAmount ?? 0)
  const tds = Number(bill.tdsAmount ?? 0)
  const payments = bill.payments ?? []
  // Advances set off against the bill count in "Paid so far" just as payments
  // do (Supplier Advances, 24 Dec 2026), so they are rows of the same history,
  // newest first with the payments. A bill never set off against has none and
  // its history is exactly the payments, as before.
  const setOffs = bill.advanceSetOffs ?? []
  type HistoryRow =
    | { kind: 'payment'; p: (typeof payments)[number] }
    | { kind: 'setOff'; s: (typeof setOffs)[number] }
  const history: HistoryRow[] = setOffs.length
    ? [
        ...payments.map((p) => ({ kind: 'payment' as const, p, at: new Date(p.paymentDate).getTime() })),
        ...setOffs.map((s) => ({ kind: 'setOff' as const, s, at: new Date(s.setOffDate).getTime() })),
      ].sort((a, b) => b.at - a.at)
    : payments.map((p) => ({ kind: 'payment' as const, p }))
  const notes = bill.adjustments ?? []
  const adjusted = Number(bill.noteAdjustment ?? 0)

  const files = billFiles(bill)
  // Escape closes this window only — not the ones behind it.
  useEscape(onClose)

  return createPortal(
    // The same shell the order, receipt and bill forms use: offset past the
    // sidebar, filling the height, header and footer fixed with only the
    // middle scrolling. This was a centred 5xl card with its own 75vh cap,
    // which is a fourth idea of a dialog in a module that already had three.
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3"
      onClick={onClose}
    >
      <div
        className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bill-detail-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-border flex shrink-0 items-start justify-between gap-4 border-b px-4 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="bg-primary/10 border-primary/20 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
              <Receipt size={16} className="text-primary" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="bill-detail-title" className="text-foreground text-base font-semibold">
                  {bill.supplierInvoiceNo || bill.billNumber}
                </h2>
                <span className={(STATUS[bill.status] ?? { cls: 'badge-neutral' }).cls}>
                  {STATUS[bill.status]?.label ?? bill.status}
                </span>
                {bill.isReverseCharge && <span className="badge-purple">RCM</span>}
              </div>
              <p className="text-muted-foreground mt-0.5 text-xs">
                {bill.supplier?.name} · our reference {bill.billNumber}
              </p>
            </div>
          </div>
          <button className="btn-ghost shrink-0 p-1.5" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-2.5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { label: 'Bill total', value: `₹${inr(bill.totalAmount)}`, color: 'text-foreground' },
              { label: 'Paid so far', value: `₹${inr(paid)}`, color: 'text-emerald-400' },
              /* What notes have already taken off, beside what was paid —
                 these are the two things that move the balance, and a reader
                 seeing only one of them cannot make the third add up. */
              ...(adjusted !== 0
                ? [
                    {
                      label: adjusted > 0 ? 'Adjusted off' : 'Added by notes',
                      value: `₹${inr(Math.abs(adjusted))}`,
                      color: 'text-sky-400',
                    },
                  ]
                : [
                    {
                      label: 'Items',
                      value: String(bill.lines?.length ?? 0),
                      color: 'teal-ink',
                    },
                  ]),
              {
                label: 'Still owed',
                value: `₹${inr(balance)}`,
                color: balance > 0 ? 'text-amber-400' : 'text-emerald-400',
              },
            ].map((s) => (
              <div
                key={s.label}
                className="border-border bg-card rounded-xl border p-3 text-center"
              >
                <p className={`text-lg font-bold tabular-nums ${s.color}`}>{s.value}</p>
                <p className="text-muted-foreground mt-0.5 text-[11px] uppercase tracking-wide">
                  {s.label}
                </p>
              </div>
            ))}
          </div>

          {/* The paperwork, and the trail behind it. */}
          <Section icon={FileText} title="Bill Details">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <Field
                label="Bill no. (the supplier's)"
                value={
                  <span className="font-mono teal-ink">
                    {bill.supplierInvoiceNo || bill.billNumber}
                  </span>
                }
              />
              <Field
                label="Bill date"
                value={
                  bill.supplierInvoiceDate ? (
                    formatDate(bill.supplierInvoiceDate)
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )
                }
              />
              <Field
                label="Our reference"
                value={<span className="font-mono">{bill.billNumber}</span>}
              />
              <Field label="ERP entry date" value={formatDate(bill.billDate)} />
              <Field
                label="Payment due"
                value={
                  bill.dueDate ? (
                    formatDate(bill.dueDate)
                  ) : (
                    <span className="text-muted-foreground">No terms given</span>
                  )
                }
              />
              <Field
                label="Against order"
                value={
                  bill.po ? (
                    <span className="font-mono">{bill.po.poNumber}</span>
                  ) : (
                    <span
                      className="text-muted-foreground"
                      title="Typed by hand, or it gathers receipts from more than one order — the header cannot honestly name one then"
                    >
                      Not one order
                    </span>
                  )
                }
              />
              <Field
                label="GRN No"
                value={
                  receipts.length ? (
                    <span className="font-mono">{receipts.join(', ')}</span>
                  ) : (
                    <span className="text-muted-foreground">Direct, no receipt</span>
                  )
                }
              />
              <Field label="Entered by" value={bill.createdBy?.name ?? '—'} />
            </dl>
          </Section>

          <Section icon={Building2} title="Supplier Details">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <Field label="Name" value={bill.supplier?.name ?? '—'} />
              <Field
                label="GSTIN"
                value={
                  bill.supplier?.gstin ? (
                    <span className="font-mono text-xs">{bill.supplier.gstin}</span>
                  ) : (
                    <span
                      className="text-muted-foreground"
                      title="An unregistered supplier — there is no tax split to make and none is charged"
                    >
                      Unregistered
                    </span>
                  )
                }
              />
              <Field
                label="Tax"
                value={
                  bill.isReverseCharge ? (
                    <span className="text-amber-400">Reverse charge — we pay the GST</span>
                  ) : Number(bill.igst ?? 0) > 0 ? (
                    'IGST — across states'
                  ) : Number(bill.cgst ?? 0) > 0 ? (
                    'CGST + SGST — inside the state'
                  ) : (
                    <span className="text-muted-foreground">No tax on this bill</span>
                  )
                }
              />
              <Field
                label="TDS"
                value={
                  bill.tdsSection ? (
                    `${bill.tdsSection} at ${Number(bill.tdsRate ?? 0)}% — ₹${inr(tds)} withheld`
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )
                }
              />
            </dl>
          </Section>

          <Section icon={Package} title={`Item Details (${bill.lines?.length ?? 0})`}>
            <BillItems bill={bill} />
          </Section>

          {bill.charges && bill.charges.length > 0 && (
            <Section icon={Percent} title="Other Charges">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-border text-muted-foreground border-b text-left">
                      <th className="py-2 pr-3 font-medium">Charge</th>
                      <th className="py-2 pr-3 text-right font-medium">GST</th>
                      <th className="py-2 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bill.charges.map((c) => (
                      <tr key={c.id} className="border-border/50 border-b last:border-0">
                        <td className="text-foreground py-2 pr-3">
                          {chargeSnapshot(c.taxSnapshot)?.name ?? c.chargeType?.name ?? 'Charge'}
                        </td>
                        <td className="text-muted-foreground py-2 pr-3 text-right tabular-nums">
                          {Number(c.gstRate ?? 0)}%
                        </td>
                        <td className="text-foreground py-2 text-right tabular-nums">
                          ₹{inr(c.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Section icon={Calculator} title="Totals">
              <dl className="space-y-1.5 text-sm">
                {[
                  ['Goods', inr(bill.subtotal)],
                  ...(Number(bill.discountAmount ?? 0) > 0
                    ? [['Less discount', `−${inr(bill.discountAmount)}`]]
                    : []),
                  ['Taxable value', inr(bill.taxableAmount)],
                  ...(Number(bill.cgst ?? 0) > 0
                    ? [
                        ['CGST', inr(bill.cgst)],
                        ['SGST', inr(bill.sgst)],
                      ]
                    : []),
                  ...(Number(bill.igst ?? 0) > 0 ? [['IGST', inr(bill.igst)]] : []),
                  ...(Number(bill.roundOff ?? 0) !== 0 ? [['Round off', inr(bill.roundOff)]] : []),
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="text-foreground tabular-nums">₹{value}</dd>
                  </div>
                ))}

                <div className="border-border flex justify-between gap-4 border-t pt-1.5">
                  <dt className="text-foreground font-semibold">Bill total</dt>
                  <dd className="text-foreground font-semibold tabular-nums">
                    ₹{inr(bill.totalAmount)}
                  </dd>
                </div>

                {tds > 0 && (
                  <div className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">Less TDS withheld</dt>
                    <dd className="text-foreground tabular-nums">−₹{inr(tds)}</dd>
                  </div>
                )}

                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">Paid so far</dt>
                  <dd className="text-foreground tabular-nums">₹{inr(paid)}</dd>
                </div>

                <div className="border-border flex justify-between gap-4 border-t pt-1.5">
                  <dt className="text-foreground font-semibold">Still owed</dt>
                  <dd
                    className={`font-semibold tabular-nums ${
                      balance > 0 ? 'text-amber-400' : 'text-emerald-400'
                    }`}
                  >
                    ₹{inr(balance)}
                  </dd>
                </div>
              </dl>
            </Section>

            <Section icon={Wallet} title={`Payment History (${history.length})`}>
              {history.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-border text-muted-foreground border-b text-left">
                        <th className="py-2 pr-3 font-medium">Payment</th>
                        <th className="py-2 pr-3 font-medium">Date</th>
                        <th className="py-2 pr-3 font-medium">Mode</th>
                        <th className="py-2 pr-3 font-medium">Reference</th>
                        <th className="py-2 pr-3 font-medium">By</th>
                        <th className="py-2 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((row) =>
                        row.kind === 'setOff' ? (
                          <tr key={`set-off-${row.s.id}`} className="border-border/50 border-b last:border-0">
                            <td className="py-2 pr-3">
                              <span className="font-mono teal-ink">{row.s.payment.paymentNumber}</span>
                              <div className="text-muted-foreground text-[10px]">(advance set off)</div>
                            </td>
                            <td className="text-muted-foreground py-2 pr-3">
                              {formatDate(row.s.setOffDate)}
                            </td>
                            <td className="text-foreground py-2 pr-3">Advance</td>
                            <td className="text-muted-foreground py-2 pr-3 font-mono">—</td>
                            <td className="text-muted-foreground py-2 pr-3">—</td>
                            <td className="text-foreground py-2 text-right font-medium tabular-nums">
                              ₹{inr(row.s.amount)}
                            </td>
                          </tr>
                        ) : (
                          <tr key={row.p.id} className="border-border/50 border-b last:border-0">
                            <td className="py-2 pr-3 font-mono teal-ink">{row.p.paymentNumber}</td>
                            <td className="text-muted-foreground py-2 pr-3">
                              {formatDate(row.p.paymentDate)}
                            </td>
                            <td className="text-foreground py-2 pr-3">
                              {MODE_LABEL[row.p.mode] ?? row.p.mode}
                              {row.p.chequeDate && (
                                <div className="text-muted-foreground text-[10px]">
                                  dated {formatDate(row.p.chequeDate)}
                                </div>
                              )}
                            </td>
                            <td className="text-muted-foreground py-2 pr-3 font-mono">
                              {row.p.referenceNo ?? '—'}
                            </td>
                            <td className="text-muted-foreground py-2 pr-3">
                              {row.p.createdBy?.name ?? '—'}
                            </td>
                            <td className="text-foreground py-2 text-right font-medium tabular-nums">
                              ₹{inr(row.p.amount)}
                            </td>
                          </tr>
                        )
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="border-border border-t">
                        <td colSpan={5} className="text-muted-foreground py-2 pr-3">
                          Paid against this bill
                        </td>
                        <td className="text-foreground py-2 text-right font-semibold tabular-nums">
                          ₹{inr(paid)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">
                  Nothing has been paid against this bill yet.
                </p>
              )}
            </Section>
          </div>

          {notes.length > 0 && (
            <Section icon={Undo2} title={`Adjustments (${notes.length})`}>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-border text-muted-foreground border-b text-left">
                      <th className="py-2 pr-3 font-medium">Note</th>
                      <th className="py-2 pr-3 font-medium">Date</th>
                      <th className="py-2 pr-3 font-medium">Why</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Amount</th>
                      <th className="py-2 pl-3 text-right font-medium">Effect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {notes.map((n) => {
                      const st = NOTE_STATUS[n.status as NoteStatus] ?? {
                        label: n.status,
                        cls: 'badge-neutral',
                        hint: '',
                      }
                      return (
                        <tr key={n.id} className="border-border/50 border-b last:border-0">
                          <td className="py-2 pr-3">
                            <span className="font-mono text-amber-400">{n.noteNumber}</span>
                            <div className="text-muted-foreground text-[10px]">
                              {DOC_WORDS[n.docType]?.short.toLowerCase() ?? n.docType}
                              {n.supplierDocNo ? ` ${n.supplierDocNo}` : ''}
                            </div>
                          </td>
                          <td className="text-muted-foreground py-2 pr-3">
                            {formatDate(n.noteDate)}
                          </td>
                          <td className="text-foreground py-2 pr-3">
                            {REASON_WORDS[n.reason] ?? n.reason}
                            {n.reasonNote && (
                              <div className="text-muted-foreground max-w-[14rem] truncate text-[10px]">
                                {n.reasonNote}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            <span className={st.cls} title={st.hint}>
                              {st.label}
                            </span>
                            {n.status !== 'POSTED' && (
                              <div className="text-muted-foreground mt-0.5 text-[10px]">
                                not off the bill yet
                              </div>
                            )}
                          </td>
                          <td className="text-foreground py-2 text-right font-medium tabular-nums">
                            ₹{inr(n.totalAmount)}
                          </td>
                          <td className="py-2 pl-3 text-right text-[10px]">
                            {n.status === 'POSTED' ? (
                              <span
                                className={
                                  n.effect === 'REDUCES_PAYABLE'
                                    ? 'text-emerald-400'
                                    : 'text-amber-400'
                                }
                              >
                                {n.effect === 'REDUCES_PAYABLE' ? '− off payable' : '+ on payable'}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Section>
          )}

          <Section icon={Paperclip} title={`Attachments (${files.length})`}>
            <Attachments files={files} />
          </Section>

          {bill.notes && (
            <Section icon={MessageSquare} title="Notes">
              <p className="text-foreground whitespace-pre-wrap text-sm">{bill.notes}</p>
            </Section>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-3 border-t px-4 py-3">
          <button className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

/**
 * Just the papers behind a bill, and nothing else.
 *
 * The paperclip in the list used to open the whole detail window scrolled to
 * its attachments panel. That answers "tell me everything about this bill"
 * when the question asked was "let me see the challan" — eight panels of
 * figures to scroll past, and the window it opened is the one the Actions
 * menu already opens. A paperclip should open the files.
 *
 * Shaped like the order and receipt file viewers rather than like the four
 * purchase forms: a centred card, because a list of two or three files does
 * not need the full height of the screen. Wider than those two by one step,
 * since a bill's files come from more than one document and so carry a
 * column saying which.
 */
export function BillFilesDialog({
  trail,
  label,
  onClose,
}: {
  trail: FileTrail
  /** The document number this is shown under — a bill number, usually. */
  label: string
  onClose: () => void
}) {
  const files = billFiles(trail)
  // Escape closes this window only — not the ones behind it.
  useEscape(onClose)

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="glass-card flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bill-files-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-border flex shrink-0 items-start justify-between gap-4 border-b px-4 py-2.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="bg-primary/10 border-primary/20 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border">
              <Paperclip size={16} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="bill-files-title" className="text-foreground text-base font-semibold">
                Attachments
              </h2>
              <p className="text-muted-foreground mt-0.5 text-xs">
                {files.length === 0
                  ? 'Nothing scanned onto this bill’s order or its receipts'
                  : `${files.length} ${
                      files.length === 1 ? 'file' : 'files'
                    } on ${label} — from its order and its receipts`}
              </p>
            </div>
          </div>
          <button className="btn-ghost shrink-0 p-1.5" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          <Attachments files={files} />
        </div>
      </div>
    </div>,
    document.body
  )
}
