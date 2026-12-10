'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Eye, IndianRupee, Landmark, Loader2, ReceiptText, X } from 'lucide-react'
import { api, ApiError, masterResource } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { formatDate } from '@/lib/utils'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import {
  PAYMENT_MODES,
  accountLabel,
  money,
  todayValue,
  type PaymentBankAccount,
  type PaymentWarehouse,
} from '@/components/purchase/paymentFields'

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

/** A date as the yyyy-mm-dd a date box holds, in local (India) time. */
const dayOf = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// The same rules as one payment (payment.schemas.ts on the API).
const NEEDS_REFERENCE = new Set(['NEFT', 'RTGS', 'UPI'])
const IS_CHEQUE = new Set(['CHEQUE', 'PDC'])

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

  // How the money left — given once, copied onto every bill's payment.
  const [warehouseId, setWarehouseId] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayValue())
  const [mode, setMode] = useState<string>('NEFT')
  const [bankAccountId, setBankAccountId] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [chequeNo, setChequeNo] = useState('')
  const [chequeDate, setChequeDate] = useState('')
  const [notes, setNotes] = useState('')
  const [warehouses, setWarehouses] = useState<PaymentWarehouse[]>([])
  const [accounts, setAccounts] = useState<PaymentBankAccount[]>([])
  /** Preview was pressed: from then on what is missing is shown, kept up to date. */
  const [tried, setTried] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  /** A message to bring into view once it is on the page (the box may not exist yet when asked). */
  const [jump, setJump] = useState<{ id: string; n: number } | null>(null)
  useEffect(() => {
    if (!jump) return
    // After the frame, and after the confirm window hands focus back to the box it came from
    // (which would scroll that box into view instead): the message takes the focus itself.
    const t = window.setTimeout(() => {
      const el = document.getElementById(jump.id)
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'start' })
    }, 60)
    return () => window.clearTimeout(t)
  }, [jump])
  const jumpTo = (id: string) => setJump((j) => ({ id, n: (j?.n ?? 0) + 1 }))

  const isCheque = IS_CHEQUE.has(mode)
  const isCash = mode === 'CASH'

  useEscape(onClose)

  useEffect(() => {
    void (async () => {
      const [w, a] = await Promise.allSettled([
        masterResource<PaymentWarehouse>('warehouses').list({ limit: 100, active: true }),
        masterResource<PaymentBankAccount>('bank-accounts').list({ limit: 100, active: true }),
      ])
      if (w.status === 'fulfilled') setWarehouses(w.value.data)
      if (a.status === 'fulfilled') setAccounts(a.value.data)
    })()
  }, [])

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

  /** Everything that stops the payment, in plain words — the same rules the server applies. */
  const problems = useMemo(() => {
    const out: string[] = []
    if (tickedBills.length === 0) out.push('Tick at least one bill')
    for (const b of tickedBills) {
      const p = rowProblem(b.id)
      if (p) out.push(`${b.billNumber}: ${p}`)
    }
    if (!paymentDate) out.push('Put the date it was paid')
    else if (paymentDate > todayValue()) out.push('A payment cannot be dated in the future')
    else
      for (const b of tickedBills)
        if (paymentDate < dayOf(b.billDate)) out.push(`${b.billNumber} is dated after this payment. Check the date.`)
    if (NEEDS_REFERENCE.has(mode) && !referenceNo.trim()) out.push('Put the transaction reference in')
    if (isCheque && !chequeNo.trim()) out.push('Put the cheque number in')
    if (isCheque && !chequeDate) out.push('Put the date written on the cheque')
    if (!isCash && !bankAccountId) out.push('Say which account it was paid from')
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickedBills, ticked, paymentDate, mode, referenceNo, chequeNo, chequeDate, bankAccountId])
  const shownProblems = tried ? problems : []

  /** Preview & Confirm Payment: says what is missing, or opens the confirm window. */
  const preview = () => {
    setTried(true)
    if (problems.length) {
      jumpTo('book-pay-problems')
      return
    }
    setError(null)
    setConfirming(true)
  }

  /** Confirm: every ticked bill paid, together — or none, with the server's reason. */
  const save = async () => {
    setSending(true)
    try {
      const res = await api.post<{ message?: string }>('/purchase/payments/bulk', {
        warehouseId: warehouseId || null,
        bankAccountId: bankAccountId || null,
        paymentDate,
        mode,
        referenceNo: referenceNo.trim() || null,
        chequeNo: isCheque ? chequeNo.trim() : null,
        chequeDate: isCheque ? chequeDate : null,
        notes: notes.trim() || null,
        bills: tickedBills.map((b) => ({ billId: b.id, amount: Number(ticked.get(b.id)) })),
      })
      onSaved(res.message ?? `${tickedBills.length} payments recorded.`)
    } catch (err) {
      setConfirming(false)
      // A refusal (4xx) or our timeout (nothing saved) can be shown as said. Anything else —
      // the connection dropping, the server failing — may have come after the save.
      const known = err instanceof ApiError && (err.status < 500 || err.code === 'TIMEOUT')
      setError(
        known
          ? (err as ApiError).message
          : 'Could not be sure the payments were saved — check Payment History before trying again.'
      )
      jumpTo('book-pay-error')
    } finally {
      setSending(false)
    }
  }

  const modeLabel = PAYMENT_MODES.find((m) => m.value === mode)?.label ?? mode
  const account = accounts.find((a) => a.id === bankAccountId)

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
            {/* Desktop only; on a phone the footer has it. Ctrl+S presses it. */}
            <button
              type="button"
              className="btn-primary hidden md:inline-flex"
              onClick={preview}
              disabled={sending}
              data-hotkey="save"
              aria-keyshortcuts="Control+S Meta+S"
            >
              <Eye size={15} />
              Preview & Confirm Payment
            </button>
            <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {error && (
            <div id="book-pay-error" tabIndex={-1} role="alert" className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3 outline-none">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}
          {/* What stops the payment, kept up to date once Preview was pressed — never a silently dead button. */}
          {shownProblems.length > 0 && (
            <div id="book-pay-problems" tabIndex={-1} role="alert" className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3 outline-none">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <ul className="space-y-0.5 text-sm text-red-400">
                {shownProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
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

          {/* Given once for the whole payment — the same boxes and rules as the Pay form. */}
          <Section icon={Landmark} title="Payment Details">
            <div className="grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="form-label" htmlFor="book-pay-location">
                  Location
                </label>
                <SmartSelect id="book-pay-location" className="form-input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  <option value="">Head office</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </div>
              <div>
                <label className="form-label" htmlFor="book-pay-date">
                  Paid On<span className="ml-0.5 text-red-400">*</span>
                </label>
                <input
                  id="book-pay-date"
                  className="form-input"
                  type="date"
                  value={paymentDate}
                  max={todayValue()}
                  onChange={(e) => setPaymentDate(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" htmlFor="book-pay-mode">
                  Payment Mode<span className="ml-0.5 text-red-400">*</span>
                </label>
                <SmartSelect
                  id="book-pay-mode"
                  className="form-input"
                  value={mode}
                  onChange={(e) => {
                    const next = e.target.value
                    setMode(next)
                    if (!IS_CHEQUE.has(next)) {
                      setChequeNo('')
                      setChequeDate('')
                    }
                  }}
                >
                  {PAYMENT_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </SmartSelect>
              </div>
              <div>
                <label className="form-label" htmlFor="book-pay-account">
                  Paid Through
                  {!isCash && <span className="ml-0.5 text-red-400">*</span>}
                </label>
                <SmartSelect
                  id="book-pay-account"
                  className="form-input"
                  value={bankAccountId}
                  onChange={(e) => setBankAccountId(e.target.value)}
                  aria-invalid={tried && !isCash && !bankAccountId ? true : undefined}
                >
                  <option value="">{isCash ? 'Cash in hand' : 'Select an account...'}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </SmartSelect>
              </div>
              {isCheque && (
                <>
                  <div>
                    <label className="form-label" htmlFor="book-pay-cheque-no">
                      Cheque Number<span className="ml-0.5 text-red-400">*</span>
                    </label>
                    <input
                      id="book-pay-cheque-no"
                      className="form-input"
                      value={chequeNo}
                      onChange={(e) => setChequeNo(e.target.value)}
                      placeholder="As written on the cheque"
                    />
                  </div>
                  <div>
                    <label className="form-label" htmlFor="book-pay-cheque-date">
                      Cheque Date<span className="ml-0.5 text-red-400">*</span>
                    </label>
                    <input
                      id="book-pay-cheque-date"
                      className="form-input"
                      type="date"
                      value={chequeDate}
                      onChange={(e) => setChequeDate(e.target.value)}
                    />
                  </div>
                </>
              )}
              <div className={isCheque ? 'sm:col-span-2' : 'sm:col-span-2 lg:col-span-2'}>
                <label className="form-label" htmlFor="book-pay-reference">
                  Reference
                  {NEEDS_REFERENCE.has(mode) && <span className="ml-0.5 text-red-400">*</span>}
                </label>
                <input
                  id="book-pay-reference"
                  className="form-input"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  aria-invalid={tried && NEEDS_REFERENCE.has(mode) && !referenceNo.trim() ? true : undefined}
                  placeholder={
                    isCheque ? 'Anything else that finds it at the bank' : isCash ? 'Voucher number, or who took the cash' : 'UTR or transaction reference'
                  }
                />
              </div>
              <div className="sm:col-span-2">
                <label className="form-label" htmlFor="book-pay-notes">
                  Notes
                </label>
                <input id="book-pay-notes" className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </div>
          </Section>
        </div>

        {/* The total, always in view; on a phone the button too. */}
        <div className="border-border bg-secondary/40 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-muted-foreground text-sm">Total payment</span>
          <div className="flex items-center gap-3">
            <span className="text-foreground text-lg font-semibold tabular-nums">
              {tickedBills.length} {tickedBills.length === 1 ? 'bill' : 'bills'} · ₹{money(total)}
            </span>
            <button type="button" className="btn-primary md:hidden" onClick={preview} disabled={sending} data-hotkey="save">
              <Eye size={15} />
              Preview & Confirm
            </button>
          </div>
        </div>
      </div>

      {confirming && (
        <ConfirmPaymentWindow
          supplierName={supplier?.name ?? ''}
          bills={tickedBills.map((b) => ({ bill: b, paying: Number(ticked.get(b.id)) }))}
          total={total}
          details={[
            ['Paid On', formatDate(paymentDate)],
            ['Payment Mode', modeLabel],
            ['Paid Through', isCash && !account ? 'Cash in hand' : account ? accountLabel(account) : '—'],
            ...(isCheque ? ([['Cheque', `${chequeNo} · ${formatDate(chequeDate)}`]] as Array<[string, string]>) : []),
            ...(referenceNo.trim() ? ([['Reference', referenceNo.trim()]] as Array<[string, string]>) : []),
            ['Location', warehouses.find((w) => w.id === warehouseId)?.name ?? 'Head office'],
            ...(notes.trim() ? ([['Notes', notes.trim()]] as Array<[string, string]>) : []),
          ]}
          sending={sending}
          onBack={() => setConfirming(false)}
          onConfirm={() => void save()}
        />
      )}
    </div>,
    document.body
  )
}

/**
 * The last look before saving: each bill, what it is paid and what it is
 * left owing, the payment details and the total. Back keeps everything;
 * Confirm saves all of them together.
 */
function ConfirmPaymentWindow({
  supplierName,
  bills,
  total,
  details,
  sending,
  onBack,
  onConfirm,
}: {
  supplierName: string
  bills: Array<{ bill: PayableRow; paying: number }>
  total: number
  details: Array<[string, string]>
  sending: boolean
  onBack: () => void
  onConfirm: () => void
}) {
  useEscape(() => !sending && onBack())
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-3">
      <div
        className="glass-card flex max-h-full w-full max-w-3xl flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-pay-title"
      >
        <div className="border-border border-b px-5 py-3.5">
          <h3 id="confirm-pay-title" className="text-foreground text-lg font-semibold">
            Confirm Payment
          </h3>
          <p className="text-muted-foreground text-[13px]">
            {supplierName} · one payment per bill, saved together
          </p>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[560px] border-collapse text-xs">
              <thead>
                <tr className="bg-secondary">
                  {['Bill No', 'Supplier Bill No', 'Outstanding', 'Paying', 'Balance after', ''].map((h, i) => (
                    <th
                      key={`${h}-${i}`}
                      className={`border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
                        i >= 2 && i <= 4 ? 'text-right' : 'text-left'
                      }`}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bills.map(({ bill, paying }) => {
                  const left = Number(bill.balanceAmount) - paying
                  return (
                    <tr key={bill.id} className="border-border/50 border-b last:border-0">
                      <td className="text-foreground px-2 py-1.5 font-mono">{bill.billNumber}</td>
                      <td className="px-2 py-1.5 font-mono">{bill.supplierInvoiceNo || '—'}</td>
                      <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">₹{money(bill.balanceAmount)}</td>
                      <td className="text-foreground px-2 py-1.5 text-right font-medium tabular-nums">₹{money(paying)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">₹{money(Math.max(0, left))}</td>
                      <td className="whitespace-nowrap px-2 py-1.5">{near(left, 0) ? 'Fully paid' : 'Partly paid'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {details.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <dt className="text-muted-foreground w-28 shrink-0">{k}</dt>
                <dd className="text-foreground min-w-0 break-words">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="border-border flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-foreground text-lg font-semibold tabular-nums">
            {bills.length} {bills.length === 1 ? 'bill' : 'bills'} · ₹{money(total)}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" onClick={onBack} disabled={sending}>
              Back
            </button>
            <button type="button" className="btn-primary" onClick={onConfirm} disabled={sending} data-hotkey="save">
              {sending ? <Loader2 size={15} className="animate-spin" /> : <IndianRupee size={15} />}
              Confirm
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
