'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, IndianRupee, Loader2, ReceiptText, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { money } from '@/components/purchase/paymentFields'

/**
 * Book Payment (owner, 10 Dec 2026): several bills of one supplier paid at
 * once, like Book Bill on Purchase Bills. Pick the supplier, narrow the bills
 * by PO No, Receipt No or Supplier Bill No, tick the ones being paid and say
 * how much on each. The filters only filter — only a checkbox ticks a bill.
 * Each bill gets its own payment when saved (POST /purchase/payments/bulk).
 */

/** An unpaid bill as GET /purchase/payments/outstanding gives it. */
export interface PayableRow {
  id: string
  billNumber: string
  supplierInvoiceNo?: string | null
  billDate: string
  dueDate?: string | null
  totalAmount: string | number
  paidAmount: string | number
  balanceAmount: string | number
  daysOverdue: number
  supplier: { id: string; code?: string | null; name: string }
  po?: { id: string; poNumber: string } | null
  lines?: Array<{
    grnLine?: {
      grn: { id: string; grnNumber: string; po?: { id: string; poNumber: string } | null }
    } | null
  }>
}

type Ref = { id: string; label: string }

/** The receipts a bill was made from, each once. */
export function receiptsOf(b: PayableRow): Ref[] {
  const seen = new Map<string, string>()
  for (const l of b.lines ?? []) if (l.grnLine?.grn) seen.set(l.grnLine.grn.id, l.grnLine.grn.grnNumber)
  return [...seen].map(([id, label]) => ({ id, label }))
}

/** The order(s) a bill is for: its own, else the ones its receipts were against. */
export function ordersOf(b: PayableRow): Ref[] {
  if (b.po) return [{ id: b.po.id, label: b.po.poNumber }]
  const seen = new Map<string, string>()
  for (const l of b.lines ?? []) {
    const po = l.grnLine?.grn?.po
    if (po) seen.set(po.id, po.poNumber)
  }
  return [...seen].map(([id, label]) => ({ id, label }))
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.005

export function BookPaymentDialog({
  onSaved,
  onClose,
}: {
  onSaved: (message: string) => void
  onClose: () => void
}) {
  const [all, setAll] = useState<PayableRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [supplierId, setSupplierId] = useState('')
  const [filterPo, setFilterPo] = useState('')
  const [filterGrn, setFilterGrn] = useState('')
  const [filterBill, setFilterBill] = useState('')
  /** The ticked bills and their Pay now, as typed. */
  const [ticked, setTicked] = useState<Map<string, string>>(new Map())

  useEscape(onClose)

  useEffect(() => {
    let live = true
    api
      .get<{ data: PayableRow[] }>('/purchase/payments/outstanding')
      .then((res) => live && setAll(res.data ?? []))
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the unpaid bills.'))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [])

  /** Only suppliers something is owed to. */
  const suppliers = useMemo(() => {
    const seen = new Map<string, PayableRow['supplier']>()
    for (const b of all) seen.set(b.supplier.id, b.supplier)
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [all])
  const supplier = suppliers.find((s) => s.id === supplierId) ?? null

  /** This supplier's unpaid bills, oldest due first as the server sends them. */
  const theirs = useMemo(() => all.filter((b) => b.supplier.id === supplierId), [all, supplierId])

  const matchesPo = (b: PayableRow) => !filterPo || ordersOf(b).some((o) => o.id === filterPo)
  const matchesGrn = (b: PayableRow) => !filterGrn || receiptsOf(b).some((r) => r.id === filterGrn)
  const matchesBill = (b: PayableRow) => !filterBill || (b.supplierInvoiceNo ?? '') === filterBill

  // Each box offers what the other two leave, so no choice empties the list.
  const poChoices = useMemo(() => {
    const seen = new Map<string, string>()
    for (const b of theirs) if (matchesGrn(b) && matchesBill(b)) for (const o of ordersOf(b)) seen.set(o.id, o.label)
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theirs, filterGrn, filterBill])
  const grnChoices = useMemo(() => {
    const seen = new Map<string, string>()
    for (const b of theirs) if (matchesPo(b) && matchesBill(b)) for (const r of receiptsOf(b)) seen.set(r.id, r.label)
    return [...seen].sort((a, b) => a[1].localeCompare(b[1]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theirs, filterPo, filterBill])
  const billChoices = useMemo(() => {
    const seen = new Set<string>()
    for (const b of theirs) if (b.supplierInvoiceNo && matchesPo(b) && matchesGrn(b)) seen.add(b.supplierInvoiceNo)
    return [...seen].sort((a, b) => a.localeCompare(b))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theirs, filterPo, filterGrn])

  /** The rows on screen: everything all three boxes allow. */
  const rows = useMemo(
    () => theirs.filter((b) => matchesPo(b) && matchesGrn(b) && matchesBill(b)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theirs, filterPo, filterGrn, filterBill]
  )

  const tickedBills = useMemo(() => theirs.filter((b) => ticked.has(b.id)), [theirs, ticked])
  const total = tickedBills.reduce((s, b) => s + (Number(ticked.get(b.id)) || 0), 0)
  const shownTicked = rows.filter((b) => ticked.has(b.id)).length
  const allShownTicked = rows.length > 0 && shownTicked === rows.length

  /** What is wrong with a ticked bill's Pay now, or null. */
  const rowProblem = (billId: string): string | null => {
    const b = theirs.find((x) => x.id === billId)
    const typed = ticked.get(billId)
    if (!b || typed === undefined) return null
    const amount = Number(typed)
    if (!typed.trim() || !(amount > 0)) return 'Put the amount'
    if (amount > Number(b.balanceAmount) && !near(amount, Number(b.balanceAmount))) return 'More than is owed'
    return null
  }

  const tick = (b: PayableRow, on: boolean) =>
    setTicked((prev) => {
      const next = new Map(prev)
      // Ticking starts at the whole outstanding: most bills are paid in full.
      if (on) next.set(b.id, String(Number(b.balanceAmount)))
      else next.delete(b.id)
      return next
    })
  const setPayNow = (billId: string, value: string) =>
    setTicked((prev) => new Map(prev).set(billId, value))

  /** The supplier is the payment's own — refused while their bills are ticked. */
  const chooseSupplier = (id: string) => {
    if (id === supplierId) return
    if (ticked.size > 0) {
      setError(
        `Untick the bills before changing the supplier — the ticked ones are ${supplier?.name ?? 'another supplier'}'s.`
      )
      return
    }
    setError(null)
    setSupplierId(id)
    setFilterPo('')
    setFilterGrn('')
    setFilterBill('')
  }

  /** PO No, Receipt No and Supplier Bill No back to all — and the supplier while nothing is ticked. */
  const clearFilters = () => {
    setFilterPo('')
    setFilterGrn('')
    setFilterBill('')
    if (ticked.size === 0) setSupplierId('')
  }

  /** Ticks every bill shown, or unticks them all when they all are. */
  const selectAll = () =>
    setTicked((prev) => {
      const next = new Map(prev)
      if (allShownTicked) for (const b of rows) next.delete(b.id)
      else for (const b of rows) if (!next.has(b.id)) next.set(b.id, String(Number(b.balanceAmount)))
      return next
    })

  const afterText = (b: PayableRow) => {
    const typed = ticked.get(b.id)
    if (typed === undefined) return '—'
    const problem = rowProblem(b.id)
    if (problem) return problem
    const left = Number(b.balanceAmount) - Number(typed)
    return near(left, 0) ? 'Fully paid' : `Partly paid · ₹${money(left)} left`
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-pay-title"
      >
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <IndianRupee size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="book-pay-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Book Payment
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {supplier ? supplier.name : 'Pay several bills of one supplier at once'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {error && (
            <div id="book-pay-error" className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          <Section icon={ReceiptText} title="Bills to Pay">
            {loading ? (
              <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                <Loader2 size={12} className="animate-spin" /> Looking for unpaid bills...
              </p>
            ) : suppliers.length === 0 ? (
              <p className="text-muted-foreground text-xs">Nothing is owed to any supplier.</p>
            ) : (
              <>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <p className="text-muted-foreground text-[11px] leading-snug">
                    Tick every bill this payment covers and put how much on each. The boxes only filter the
                    list; they never tick anything.
                  </p>
                  {supplierId && (
                    <button
                      type="button"
                      className="btn-secondary h-7 shrink-0 gap-1 px-2.5 text-xs"
                      onClick={clearFilters}
                      title={
                        ticked.size > 0
                          ? 'Clears PO No, Receipt No and Supplier Bill No. The supplier stays while bills are ticked.'
                          : 'Clears Supplier Name, PO No, Receipt No and Supplier Bill No.'
                      }
                    >
                      <X size={13} aria-hidden />
                      Clear filters
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block">
                    <span className="form-label">
                      Supplier Name<span className="ml-0.5 text-red-400">*</span>
                    </span>
                    <SmartSelect
                      className="form-input h-8 text-xs"
                      value={supplierId}
                      onChange={(e) => chooseSupplier(e.target.value)}
                    >
                      <option value="">Pick the supplier</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.code ? `${s.code} — ${s.name}` : s.name}
                        </option>
                      ))}
                    </SmartSelect>
                  </label>
                  {supplierId && (
                    <>
                      <label className="block">
                        <span className="form-label">PO No</span>
                        <SmartSelect className="form-input h-8 text-xs" value={filterPo} onChange={(e) => setFilterPo(e.target.value)}>
                          <option value="">All orders</option>
                          {poChoices.map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                      <label className="block">
                        <span className="form-label">Receipt No (GRN)</span>
                        <SmartSelect className="form-input h-8 text-xs" value={filterGrn} onChange={(e) => setFilterGrn(e.target.value)}>
                          <option value="">All receipts</option>
                          {grnChoices.map(([id, label]) => (
                            <option key={id} value={id}>
                              {label}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                      <label className="block">
                        <span className="form-label">Supplier Bill No</span>
                        <SmartSelect className="form-input h-8 text-xs" value={filterBill} onChange={(e) => setFilterBill(e.target.value)}>
                          <option value="">All bill numbers</option>
                          {billChoices.map((no) => (
                            <option key={no} value={no}>
                              {no}
                            </option>
                          ))}
                        </SmartSelect>
                      </label>
                    </>
                  )}
                </div>

                {!supplierId ? (
                  <p className="border-border/70 text-muted-foreground mt-2 rounded-lg border border-dashed px-3 py-2.5 text-xs">
                    Pick the supplier to see their unpaid bills. One payment is for one supplier.
                  </p>
                ) : (
                  <>
                    <p className="text-muted-foreground mt-2 text-[11px] tabular-nums">
                      Showing {rows.length} of {theirs.length} {theirs.length === 1 ? 'bill' : 'bills'} ·{' '}
                      <span className={ticked.size ? 'text-foreground font-medium' : ''}>{ticked.size} ticked</span>
                      {ticked.size > shownTicked && (
                        <span className="warn-text font-medium">
                          {' '}
                          ({ticked.size - shownTicked} hidden by the filters — still being paid)
                        </span>
                      )}
                    </p>
                    <div className="border-border bg-card mt-1 max-h-[50vh] overflow-auto rounded-lg border">
                      <table className="w-full min-w-[1080px] border-collapse text-xs">
                        <thead className="sticky top-0 z-10">
                          <tr className="bg-secondary">
                            <th className="bg-secondary border-border text-muted-foreground w-14 border-b px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider">
                              <label className="flex cursor-pointer items-center gap-1" title={allShownTicked ? 'Untick every bill shown' : 'Tick every bill shown'}>
                                <input
                                  type="checkbox"
                                  className="accent-primary size-3.5"
                                  checked={allShownTicked}
                                  ref={(el) => {
                                    if (el) el.indeterminate = shownTicked > 0 && !allShownTicked
                                  }}
                                  disabled={rows.length === 0}
                                  onChange={selectAll}
                                  aria-label="Select all bills shown"
                                />
                                All
                              </label>
                            </th>
                            {[
                              ['Bill No', 'left'],
                              ['Supplier Bill No', 'left'],
                              ['PO No', 'left'],
                              ['Receipt', 'left'],
                              ['Bill date', 'left'],
                              ['Due date', 'left'],
                              ['Bill amount', 'right'],
                              ['Paid so far', 'right'],
                              ['Outstanding', 'right'],
                              ['Pay now', 'right'],
                              ['After', 'left'],
                            ].map(([h, align]) => (
                              <th
                                key={h}
                                className={`bg-secondary border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
                                  align === 'right' ? 'text-right' : 'text-left'
                                }`}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.length === 0 ? (
                            <tr>
                              <td colSpan={12} className="text-muted-foreground px-2 py-6 text-center text-xs">
                                Nothing matches those filters. Change one, or press Clear filters.
                              </td>
                            </tr>
                          ) : (
                            rows.map((b, n) => {
                              const on = ticked.has(b.id)
                              const problem = on ? rowProblem(b.id) : null
                              return (
                                <tr
                                  key={b.id}
                                  onClick={() => tick(b, !on)}
                                  className={`border-border/50 cursor-pointer border-b last:border-0 ${
                                    on ? 'bg-primary/5' : n % 2 === 1 ? 'zebra-row' : ''
                                  }`}
                                >
                                  <td className="px-2 py-1.5">
                                    <input
                                      type="checkbox"
                                      className="accent-primary size-3.5 align-middle"
                                      checked={on}
                                      onChange={() => tick(b, !on)}
                                      onClick={(e) => e.stopPropagation()}
                                      aria-label={`Pay ${b.billNumber}`}
                                    />
                                  </td>
                                  <td className="text-foreground whitespace-nowrap px-2 py-1.5 font-mono">{b.billNumber}</td>
                                  <td className="whitespace-nowrap px-2 py-1.5 font-mono">{b.supplierInvoiceNo || '—'}</td>
                                  <td className="text-muted-foreground px-2 py-1.5 font-mono">
                                    {ordersOf(b).map((o) => o.label).join(', ') || '—'}
                                  </td>
                                  <td className="text-muted-foreground px-2 py-1.5 font-mono">
                                    {receiptsOf(b).map((r) => r.label).join(', ') || '—'}
                                  </td>
                                  <td className="text-muted-foreground whitespace-nowrap px-2 py-1.5">{formatDate(b.billDate)}</td>
                                  <td className="whitespace-nowrap px-2 py-1.5">
                                    {/* No terms: due from the bill date, as the outstanding list counts it. */}
                                    {b.dueDate ? formatDate(b.dueDate) : 'No terms'}
                                    {b.daysOverdue > 0 && (
                                      <span className="warn-text block text-[10px]">{b.daysOverdue} days overdue</span>
                                    )}
                                  </td>
                                  <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">₹{money(b.totalAmount)}</td>
                                  <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">₹{money(b.paidAmount)}</td>
                                  <td className="text-foreground px-2 py-1.5 text-right font-medium tabular-nums">₹{money(b.balanceAmount)}</td>
                                  <td className="w-32 px-2 py-1" onClick={(e) => e.stopPropagation()}>
                                    <StepInput
                                      value={on ? ticked.get(b.id) ?? '' : ''}
                                      onValueChange={(v) => setPayNow(b.id, v)}
                                      decimals
                                      disabled={!on}
                                      aria-label={`Pay now on ${b.billNumber}`}
                                      aria-invalid={problem ? true : undefined}
                                      className={`form-input h-7 text-right tabular-nums ${problem ? 'border-red-500/60' : ''}`}
                                    />
                                  </td>
                                  <td
                                    className={`whitespace-nowrap px-2 py-1.5 ${
                                      problem ? 'font-medium text-red-500' : on ? 'text-foreground' : 'text-muted-foreground'
                                    }`}
                                  >
                                    {afterText(b)}
                                  </td>
                                </tr>
                              )
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </>
            )}
          </Section>
        </div>

        {/* The total, always in view. */}
        <div className="border-border bg-secondary/40 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-muted-foreground text-sm">Total payment</span>
          <span className="text-foreground text-lg font-semibold tabular-nums">
            {tickedBills.length} {tickedBills.length === 1 ? 'bill' : 'bills'} · ₹{money(total)}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}
