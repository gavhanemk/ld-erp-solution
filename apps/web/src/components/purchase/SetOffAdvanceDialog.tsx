'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeftRight, CalendarDays, Loader2, ReceiptText } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { money, todayValue } from '@/components/purchase/paymentFields'
import { ordersOf, type PayableRow } from '@/components/purchase/BookPaymentDialog'
import { sameNumberText, type OldBill } from '@/components/purchase/PayOldBillDialog'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'

/** An advance with money left on it, as GET /purchase/payments/advances gives it. */
export interface OpenAdvance {
  id: string
  paymentNumber: string
  paymentDate: string
  supplier: { id: string; name: string }
  /** The order it was paid against, as a reference only. */
  purchaseOrder: { id: string; poNumber: string } | null
  amount: number
  tdsAmount: number
  setOff: number
  elsewhere: number
  left: number
}

/** An unpaid or part-paid bill, as GET /purchase/payments/outstanding gives it. */
type SetOffBill = PayableRow & { tdsAmount?: string | number | null }

/** The server's own ceiling on one set-off (setOffSchema). */
const MAX_BILLS = 100
/** To the paisa, as the server checks it. */
const toPaisa = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6
const round2 = (n: number) => Math.round(n * 100) / 100
/** A date as the yyyy-mm-dd a date box holds, in local (India) time. */
const dayOf = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const amountId = (billId: string) => `so-amount-${billId}`
/** An old bill's box, by its place in the list: a bill number can hold characters an id should not. */
const oldAmountId = (n: number) => `so-old-amount-${n}`

/** The bill's order is the advance's order: the advance was paid towards exactly these goods. */
const onOrder = (b: SetOffBill, advance: OpenAdvance | null) =>
  Boolean(advance?.purchaseOrder) && ordersOf(b).some((o) => o.id === advance!.purchaseOrder!.id)

/**
 * Set off an advance (Supplier Advances Part A, 23 Dec 2026): money already
 * paid to a supplier ahead of the bill, now set against their bills. No money
 * moves — the bills are cleared by what was paid before, and the advance's
 * voucher is rewritten to show them.
 *
 * Opened three ways: from the advance on Payments made (`advanceId`, pick the
 * bills), from a bill's Pay window (`billId`, the advance is chosen — a pick
 * when the supplier has more than one), or from Outstanding (`supplierId` only).
 */
export function SetOffAdvanceDialog({
  advanceId,
  billId,
  supplierId,
  onSaved,
  onClose,
}: {
  advanceId?: string
  billId?: string
  supplierId: string
  onSaved: (message: string) => void
  onClose: () => void
}) {
  const [setOffDate, setSetOffDate] = useState(todayValue())
  const [note, setNote] = useState('')
  const [chosenId, setChosenId] = useState(advanceId ?? '')
  /** What is set off on each bill, as typed. An empty box is a bill left alone. */
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [advances, setAdvances] = useState<OpenAdvance[]>([])
  const [bills, setBills] = useState<SetOffBill[]>([])
  /** The supplier's bills still unpaid from the old books (Part B, 24 Dec 2026), listed after their purchase bills. */
  const [oldBills, setOldBills] = useState<OldBill[]>([])
  /** What is set off on each old bill, by its number, as typed. */
  const [oldAmounts, setOldAmounts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** Set off was pressed at least once: from then on what is missing shows, live, until it is fixed. */
  const [tried, setTried] = useState(false)

  /** Set off shows the summary first; only its Confirm & Save records it. */
  const preview = usePreviewConfirm()

  /** The supplier's open advances and unpaid bills, read fresh — again after a refusal, so the figures are today's. */
  const load = useCallback(async () => {
    const [a, o] = await Promise.all([
      api.get<{ data: OpenAdvance[] }>(`/purchase/payments/advances?supplierId=${supplierId}`, { fresh: true }),
      api.get<{ data: SetOffBill[]; oldBills?: OldBill[] }>(`/purchase/payments/outstanding?supplierId=${supplierId}`, {
        fresh: true,
      }),
    ])
    setAdvances(a.data ?? [])
    setBills(o.data ?? [])
    setOldBills(o.oldBills ?? [])
    return { advances: a.data ?? [], bills: o.data ?? [] }
  }, [supplierId])

  // First read: which advance, and — opened from a bill — that bill's box filled in.
  useEffect(() => {
    let live = true
    load()
      .then(({ advances: open, bills: owed }) => {
        if (!live) return
        if (advanceId) {
          if (!open.some((a) => a.id === advanceId)) {
            setError('This advance has nothing left to set off — it is used up, or it was reversed.')
          }
          return
        }
        const bill = billId ? owed.find((b) => b.id === billId) ?? null : null
        // The advance paid on this bill's order, if there is one; else the oldest — the list comes oldest first.
        const pick = (bill && open.find((a) => onOrder(bill, a))) ?? open[0] ?? null
        if (!pick) return
        setChosenId(pick.id)
        if (bill && !(pick.tdsAmount > 0 && Number(bill.tdsAmount ?? 0) > 0)) {
          setAmounts({ [bill.id]: String(round2(Math.min(Number(bill.balanceAmount), pick.left))) })
        }
      })
      .catch((err) => live && setError(apiErrorMessage(err, 'Could not load the advance and the bills. Is the API running?')))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [load, advanceId, billId])

  const chosen = advances.find((a) => a.id === chosenId) ?? null
  const left = chosen?.left ?? 0
  const supplierName =
    chosen?.supplier.name ?? advances[0]?.supplier.name ?? bills[0]?.supplier.name ?? oldBills[0]?.supplierName ?? ''

  /** Tax is taken once: an advance with TDS on it cannot clear a bill that already has TDS (the server refuses it too). */
  const blocked = (b: SetOffBill) => (chosen?.tdsAmount ?? 0) > 0 && Number(b.tdsAmount ?? 0) > 0

  /** The advance's own order first, then oldest bill first — the order money is usually set off in. */
  const rows = useMemo(
    () =>
      [...bills].sort(
        (x, y) =>
          Number(onOrder(y, chosen)) - Number(onOrder(x, chosen)) ||
          dayOf(x.billDate).localeCompare(dayOf(y.billDate)) ||
          x.billNumber.localeCompare(y.billNumber, 'en', { numeric: true })
      ),
    [bills, chosen]
  )

  /** The bills with something typed against them, and what. */
  const lines = rows
    .filter((b) => !blocked(b) && Number(amounts[b.id]) > 0)
    .map((b) => ({ bill: b, amount: Number(amounts[b.id]) }))
  /** The old bills with something typed against them — never one that carries a purchase bill's number. */
  const oldLines = oldBills
    .filter((o) => !o.sameAsBill && Number(oldAmounts[o.billNo]) > 0)
    .map((o) => ({ bill: o, amount: Number(oldAmounts[o.billNo]) }))
  const total = round2(lines.reduce((s, l) => s + l.amount, 0) + oldLines.reduce((s, l) => s + l.amount, 0))
  const over = chosen ? round2(total - left) : 0

  /** What is wrong with one bill's box, or null. */
  const rowProblem = (b: SetOffBill): string | null => {
    const typed = amounts[b.id]
    if (!typed?.trim() || blocked(b)) return null
    const n = Number(typed)
    if (Number.isNaN(n)) return 'not a number'
    if (n > 0 && !toPaisa(n)) return 'at most 2 decimals'
    if (n > Number(b.balanceAmount) + 0.005) return `only ₹${money(b.balanceAmount)} is owed`
    if (n > 0 && setOffDate && setOffDate < dayOf(b.billDate)) return 'dated after the set-off'
    return null
  }

  /** What is wrong with one old bill's box, or null. Its date is already the 'YYYY-MM-DD' a date box holds. */
  const oldRowProblem = (o: OldBill): string | null => {
    const typed = oldAmounts[o.billNo]
    if (!typed?.trim() || o.sameAsBill) return null
    const n = Number(typed)
    if (Number.isNaN(n)) return 'not a number'
    if (n > 0 && !toPaisa(n)) return 'at most 2 decimals'
    if (n > o.owed + 0.005) return `only ₹${money(o.owed)} is owed`
    if (n > 0 && setOffDate && setOffDate < o.billDate) return 'dated after the set-off'
    return null
  }

  /**
   * What is still outstanding, in the order it appears on the form.
   *
   * Named rather than reduced to one boolean that switches the button off:
   * Save stays enabled, and pressing it says what is missing instead.
   */
  const missing: Array<{ what: string; focus: string }> = []
  if (!setOffDate) missing.push({ what: 'put the set-off date', focus: 'so-date' })
  else if (setOffDate > todayValue()) missing.push({ what: 'a set-off cannot be dated in the future', focus: 'so-date' })
  else if (chosen && setOffDate < dayOf(chosen.paymentDate)) {
    missing.push({
      what: `${chosen.paymentNumber} was paid on ${formatDate(chosen.paymentDate)} — the set-off cannot be dated before that`,
      focus: 'so-date',
    })
  }
  if (!chosen) missing.push({ what: 'pick the advance to set off', focus: 'so-advance' })
  /** The first old bill that can take an amount, for the cursor when nothing is typed and there is no purchase bill. */
  const firstOld = oldBills.findIndex((o) => !o.sameAsBill)
  if (!lines.length && !oldLines.length) {
    missing.push({
      what: 'put an amount against at least one bill',
      focus: rows[0] ? amountId(rows[0].id) : firstOld >= 0 ? oldAmountId(firstOld) : 'so-bills',
    })
  }
  for (const b of rows) {
    const p = rowProblem(b)
    if (p) missing.push({ what: `${b.billNumber}: ${p}`, focus: p === 'dated after the set-off' ? 'so-date' : amountId(b.id) })
  }
  oldBills.forEach((o, n) => {
    const p = oldRowProblem(o)
    if (p) missing.push({ what: `Old bill ${o.billNo}: ${p}`, focus: p === 'dated after the set-off' ? 'so-date' : oldAmountId(n) })
  })
  if (chosen && over > 0.005) {
    missing.push({
      what: `₹${money(total)} is more than the ₹${money(left)} left on ${chosen.paymentNumber}`,
      focus: oldLines.length
        ? oldAmountId(oldBills.indexOf(oldLines[oldLines.length - 1].bill))
        : lines[lines.length - 1]
          ? amountId(lines[lines.length - 1].bill.id)
          : 'so-bills',
    })
  }
  if (lines.length > MAX_BILLS) missing.push({ what: `set off against at most ${MAX_BILLS} bills at a time`, focus: 'so-bills' })
  if (oldLines.length > MAX_BILLS) {
    missing.push({ what: `set off against at most ${MAX_BILLS} old bills at a time`, focus: 'so-bills' })
  }

  /**
   * What the banner shows, kept live from `missing` once Set off has been
   * pressed once — never a fixed string frozen at that press. A box fixed
   * after a refusal drops its line (and the whole banner, once nothing is
   * left) on the very next render, the same way BookPaymentDialog's
   * `shownProblems` does. Server errors (the API down, a refusal from
   * `save()`) are a different thing and stay in `error` of their own.
   */
  const missingText =
    tried && missing.length ? `Before it can be set off: ${missing.map((m) => m.what).join('; ')}.` : null

  /** Set off: say what is missing (live, every render) or show the summary to look over before saving. */
  function review() {
    setTried(true)
    if (loading) {
      setError('Still reading the advance and the bills — press Set off again in a moment.')
      return
    }
    setError(null)
    if (missing.length) {
      const id = missing[0].focus
      requestAnimationFrame(() => {
        const el = document.getElementById(id)
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el?.focus({ preventScroll: true })
      })
      return
    }
    preview.open()
  }

  async function save() {
    if (!chosen || missing.length) return
    try {
      const res = await api.post<{ message?: string }>(`/purchase/payments/${chosen.id}/set-offs`, {
        setOffDate,
        bills: lines.map((l) => ({ billId: l.bill.id, amount: l.amount })),
        note: note.trim() || null,
        // Old bills only when one has an amount: without them the request is exactly as before.
        ...(oldLines.length ? { oldBills: oldLines.map((l) => ({ billNo: l.bill.billNo, amount: l.amount })) } : {}),
      })
      const against = [...lines.map((l) => l.bill.billNumber), ...oldLines.map((l) => `old bill ${l.bill.billNo}`)]
      onSaved(res.message ?? `${chosen.paymentNumber} set off against ${against.join(', ')}.`)
    } catch (err) {
      // The server's reasons are already plain words (more than is left, tax twice, the dates) — shown as given.
      setError(apiErrorMessage(err, 'Could not reach the server. Is the API running?'))
      // What is owed and what is left as they are now, without losing what was typed.
      void load().catch(() => {})
    }
  }

  /** A new advance means a new limit and a new TDS rule: boxes it now blocks are emptied. */
  function chooseAdvance(id: string) {
    setChosenId(id)
    const next = advances.find((a) => a.id === id)
    if (next && next.tdsAmount > 0) {
      setAmounts((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([bid]) => !(Number(bills.find((b) => b.id === bid)?.tdsAmount ?? 0) > 0)))
      )
    }
  }

  const advanceLabel = (a: OpenAdvance) => `${a.paymentNumber} · ₹${money(a.left)} left`

  return (
    <>
      <FormFrame
        icon={ArrowLeftRight}
        title="Set off advance"
        subtitle={
          supplierName ? `${supplierName} · money already paid, set against their bills` : 'Money already paid, set against bills'
        }
        sheet
        error={error ?? missingText}
        busy={preview.busy}
        onClose={onClose}
        footer={
          <button type="button" className="btn-secondary" onClick={onClose} disabled={preview.busy}>
            Cancel
          </button>
        }
        primary={
          <button type="button" className="btn-primary" onClick={review} disabled={preview.busy}>
            {preview.busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowLeftRight size={15} />}
            Set off
          </button>
        }
      >
        {/* Date, the advance and the note lead the window, as every new window puts them. */}
        <Section icon={CalendarDays} title="Set-off Details">
          <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
            <div>
              <label className="form-label" htmlFor="so-date">
                Set Off On<span className="ml-0.5 text-red-400">*</span>
              </label>
              <input
                id="so-date"
                className="form-input"
                type="date"
                max={todayValue()}
                value={setOffDate}
                onChange={(e) => setSetOffDate(e.target.value)}
              />
            </div>

            <div className="md:col-span-3">
              <label className="form-label" htmlFor="so-advance">
                Advance<span className="ml-0.5 text-red-400">*</span>
              </label>
              {/* A pick only when opened from a bill or from Outstanding and there is more than one. */}
              {!advanceId && advances.length > 1 ? (
                <SmartSelect
                  id="so-advance"
                  className="form-input"
                  value={chosenId}
                  onChange={(e) => chooseAdvance(e.target.value)}
                >
                  <option value="">Pick the advance</option>
                  {advances.map((a) => (
                    <option key={a.id} value={a.id}>
                      {advanceLabel(a)} · paid {formatDate(a.paymentDate)}
                      {a.purchaseOrder ? ` · ${a.purchaseOrder.poNumber}` : ''}
                    </option>
                  ))}
                </SmartSelect>
              ) : (
                <div
                  id="so-advance"
                  tabIndex={-1}
                  className="border-border bg-secondary/40 text-foreground flex min-h-[2.5rem] items-center rounded-lg border px-3 text-sm font-medium tabular-nums outline-none"
                >
                  {loading ? (
                    <span className="text-muted-foreground flex items-center gap-1.5 font-normal">
                      <Loader2 size={13} className="animate-spin" /> Reading the advance…
                    </span>
                  ) : chosen ? (
                    advanceLabel(chosen)
                  ) : (
                    <span className="text-muted-foreground font-normal">No advance with money left</span>
                  )}
                </div>
              )}
              {chosen && (
                <span className="form-help">
                  Paid {formatDate(chosen.paymentDate)}
                  {chosen.purchaseOrder ? ` against ${chosen.purchaseOrder.poNumber}` : ''} · ₹{money(chosen.amount)}
                  {chosen.tdsAmount > 0 ? ` and ₹${money(chosen.tdsAmount)} TDS` : ''}
                  {chosen.setOff > 0 ? ` · ₹${money(chosen.setOff)} already set off` : ''}
                  {!advanceId && advances.length > 1 ? ` · ${advances.length} advances with this supplier` : ''}
                </span>
              )}
            </div>

            <div className="md:col-span-4">
              <label className="form-label" htmlFor="so-note">
                Note
              </label>
              <input
                id="so-note"
                className="form-input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Why these bills, if it needs saying"
              />
            </div>
          </div>
        </Section>

        <Section icon={ReceiptText} title="Bills to Set Off">
          {loading ? (
            <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Loader2 size={12} className="animate-spin" /> Looking for unpaid bills…
            </p>
          ) : rows.length === 0 && oldBills.length === 0 ? (
            <p id="so-bills" tabIndex={-1} className="text-muted-foreground text-sm outline-none">
              Nothing is owed to {supplierName || 'this supplier'} right now — there is no bill to set this advance against.
            </p>
          ) : (
            <>
              <p className="text-muted-foreground mb-2 text-[11px] leading-snug">
                Put how much of the advance goes against each bill. A bill left empty is not touched.
              </p>
              <div id="so-bills" tabIndex={-1} className="border-border bg-card overflow-x-auto rounded-lg border outline-none">
                <table className="sheet-table w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-secondary">
                      {[
                        ['Bill No', 'text-left', ''],
                        ['Supplier Bill No', 'text-left', 'hidden sm:table-cell'],
                        ['Bill Date', 'text-left', 'hidden sm:table-cell'],
                        ['Owed', 'text-right', 'hidden sm:table-cell'],
                        ['Set Off', 'text-right', ''],
                      ].map(([h, align, show]) => (
                        <th
                          key={h}
                          className={`bg-secondary border-border text-muted-foreground border-b px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${align} ${show}`}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((b, n) => {
                      const stop = blocked(b)
                      const problem = rowProblem(b)
                      const cap = round2(Math.min(Number(b.balanceAmount), left))
                      return (
                        <tr
                          key={b.id}
                          className={`border-border/50 border-b last:border-0 ${
                            b.id === billId ? 'bg-primary/5' : n % 2 === 1 ? 'zebra-row' : ''
                          }`}
                        >
                          <td className="px-2 py-1.5 align-top">
                            <span className="text-foreground whitespace-nowrap font-mono">{b.billNumber}</span>
                            {onOrder(b, chosen) && (
                              <span
                                className="badge-success ml-1.5 whitespace-nowrap align-middle text-[10px]"
                                title={`The bill is for ${chosen?.purchaseOrder?.poNumber}, the order this advance was paid against`}
                              >
                                This advance&apos;s PO
                              </span>
                            )}
                            {/* On a phone the hidden columns — Supplier Bill No, Bill Date, Owed —
                              read here instead, so the Set Off column keeps the room an amount
                              needs (24 Dec 2026 review: a box too narrow clipped the digits). */}
                            <span className="text-muted-foreground block text-[10px] sm:hidden">
                              {b.supplierInvoiceNo ? `Theirs: ${b.supplierInvoiceNo} · ` : ''}
                              {formatDate(b.billDate)}
                            </span>
                            <span className="text-muted-foreground block text-[10px] sm:hidden">
                              Owed ₹{money(b.balanceAmount)}
                            </span>
                            {stop && (
                              <span className="warn-text mt-0.5 block text-[10px] leading-snug">
                                TDS already on this bill — can&apos;t be set off against an advance with TDS
                              </span>
                            )}
                          </td>
                          <td className="hidden whitespace-nowrap px-2 py-1.5 align-top font-mono sm:table-cell">
                            {b.supplierInvoiceNo || '—'}
                          </td>
                          <td className="text-muted-foreground hidden whitespace-nowrap px-2 py-1.5 align-top sm:table-cell">
                            {formatDate(b.billDate)}
                          </td>
                          <td className="text-foreground hidden whitespace-nowrap px-2 py-1.5 text-right align-top font-medium tabular-nums sm:table-cell">
                            ₹{money(b.balanceAmount)}
                          </td>
                          <td className="w-28 min-w-[6rem] px-2 py-1 align-top sm:w-32 sm:min-w-[6.5rem]">
                            <StepInput
                              id={amountId(b.id)}
                              value={stop ? '' : amounts[b.id] ?? ''}
                              onValueChange={(v) => setAmounts((prev) => ({ ...prev, [b.id]: v }))}
                              decimals
                              max={cap > 0 ? cap : undefined}
                              disabled={stop || !chosen}
                              aria-label={`Set off against ${b.billNumber}`}
                              aria-invalid={problem ? true : undefined}
                              className={`form-input h-7 w-full min-w-[6rem] text-right tabular-nums ${problem ? 'border-red-500/60' : ''}`}
                            />
                            {problem && <span className="mt-0.5 block text-right text-[10px] text-red-500">{problem}</span>}
                          </td>
                        </tr>
                      )
                    })}
                    {/* The supplier's old bills (Part B), after their purchase bills. One that carries a
                      purchase bill's number is shown, with the reason, but takes no amount. */}
                    {oldBills.map((o, i) => {
                      const why = sameNumberText(o)
                      const problem = oldRowProblem(o)
                      const cap = round2(Math.min(o.owed, left))
                      return (
                        <tr
                          key={`old-${o.billNo}`}
                          className={`border-border/50 border-b last:border-0 ${(rows.length + i) % 2 === 1 ? 'zebra-row' : ''}`}
                        >
                          <td className="px-2 py-1.5 align-top">
                            <span className="text-foreground whitespace-nowrap font-mono">{o.billNo}</span>
                            <span className="badge-purple ml-1.5 whitespace-nowrap align-middle text-[10px]">Old Bill</span>
                            <span className="text-muted-foreground block text-[10px] sm:hidden">{formatDate(o.billDate)}</span>
                            {/* "—" for one with a purchase bill's number: the books' sum counts both (Ruling T4c). */}
                            <span className="text-muted-foreground block text-[10px] sm:hidden">
                              Owed {why ? '—' : `₹${money(o.owed)}`}
                            </span>
                            {why && <span className="warn-text mt-0.5 block text-[10px] leading-snug">{why}</span>}
                          </td>
                          <td className="text-muted-foreground hidden whitespace-nowrap px-2 py-1.5 align-top font-mono sm:table-cell">
                            —
                          </td>
                          <td className="text-muted-foreground hidden whitespace-nowrap px-2 py-1.5 align-top sm:table-cell">
                            {formatDate(o.billDate)}
                          </td>
                          <td className="text-foreground hidden whitespace-nowrap px-2 py-1.5 text-right align-top font-medium tabular-nums sm:table-cell">
                            {why ? <span className="text-muted-foreground">—</span> : `₹${money(o.owed)}`}
                          </td>
                          <td className="w-28 min-w-[6rem] px-2 py-1 align-top sm:w-32 sm:min-w-[6.5rem]">
                            <StepInput
                              id={oldAmountId(i)}
                              value={why ? '' : oldAmounts[o.billNo] ?? ''}
                              onValueChange={(v) => setOldAmounts((prev) => ({ ...prev, [o.billNo]: v }))}
                              decimals
                              max={cap > 0 ? cap : undefined}
                              disabled={Boolean(why) || !chosen}
                              aria-label={`Set off against old bill ${o.billNo}`}
                              aria-invalid={problem ? true : undefined}
                              className={`form-input h-7 w-full min-w-[6rem] text-right tabular-nums ${problem ? 'border-red-500/60' : ''}`}
                            />
                            {problem && <span className="mt-0.5 block text-right text-[10px] text-red-500">{problem}</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-secondary/60 border-border border-t">
                      <td colSpan={5} className="px-2 py-2 text-right text-xs">
                        <span className={`font-semibold tabular-nums ${over > 0.005 ? 'text-red-500' : 'text-foreground'}`}>
                          Setting off ₹{money(total)} of ₹{money(left)}
                        </span>
                        {chosen && (
                          <span className="text-muted-foreground block text-[11px]">
                            {over > 0.005
                              ? `₹${money(over)} more than is left on ${chosen.paymentNumber}`
                              : `₹${money(round2(left - total))} stays as advance on ${chosen.paymentNumber}`}
                          </span>
                        )}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </Section>
      </FormFrame>

      {/* Not a payment, so no voucher to print: a plain summary of what Confirm & Save will record. */}
      <PreviewConfirmDialog
        preview={preview}
        docName="Advance set-off"
        docType="SPAY"
        plain
        actionNote="Clears these bills with the advance. No money is paid out; the advance's voucher is updated to show the bills."
        onConfirm={() => save()}
      >
        {() =>
          chosen && (
            <div className="bg-card border-border text-foreground space-y-4 rounded-xl border p-5 text-sm">
              <div>
                <p className="text-muted-foreground text-xs">Advance</p>
                <p className="mt-0.5 font-semibold">
                  {chosen.paymentNumber} · {chosen.supplier.name}
                </p>
                <p className="text-muted-foreground text-xs">
                  Paid {formatDate(chosen.paymentDate)}
                  {chosen.purchaseOrder ? ` against ${chosen.purchaseOrder.poNumber}` : ''} · ₹{money(left)} left before this
                </p>
              </div>
              <div>
                <p className="text-muted-foreground text-xs">Set off against</p>
                <table className="mt-1 w-full text-sm">
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.bill.id} className="border-border/60 border-b last:border-0">
                        <td className="py-1.5 pr-3 font-mono">
                          {l.bill.billNumber}
                          {l.bill.supplierInvoiceNo && (
                            <span className="text-muted-foreground ml-1.5 font-sans text-xs">theirs {l.bill.supplierInvoiceNo}</span>
                          )}
                        </td>
                        <td className="text-muted-foreground py-1.5 pr-3 text-xs">owed ₹{money(l.bill.balanceAmount)}</td>
                        <td className="py-1.5 text-right font-medium tabular-nums">₹{money(l.amount)}</td>
                      </tr>
                    ))}
                    {oldLines.map((l) => (
                      <tr key={`old-${l.bill.billNo}`} className="border-border/60 border-b last:border-0">
                        <td className="py-1.5 pr-3">
                          Old bill <span className="font-mono">{l.bill.billNo}</span>
                        </td>
                        <td className="text-muted-foreground py-1.5 pr-3 text-xs">owed ₹{money(l.bill.owed)}</td>
                        <td className="py-1.5 text-right font-medium tabular-nums">₹{money(l.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Set off on</dt>
                <dd>{formatDate(setOffDate)}</dd>
                <dt className="text-muted-foreground">Total set off</dt>
                <dd className="font-semibold tabular-nums">₹{money(total)}</dd>
                <dt className="text-muted-foreground">Left after</dt>
                <dd className="tabular-nums">₹{money(round2(left - total))}</dd>
                {note.trim() && (
                  <>
                    <dt className="text-muted-foreground">Note</dt>
                    <dd className="min-w-0 break-words">{note.trim()}</dd>
                  </>
                )}
              </dl>
            </div>
          )
        }
      </PreviewConfirmDialog>
    </>
  )
}
