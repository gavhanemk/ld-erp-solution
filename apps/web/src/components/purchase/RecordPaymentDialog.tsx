'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  IndianRupee,
  Landmark,
  Loader2,
  MapPin,
  Paperclip,
  Percent,
  X,
} from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, ApiError, currentUser, masterResource } from '@/lib/api'
import { useEscape } from '@/lib/useEscape'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import {
  PAYMENT_MODES,
  accountLabel,
  money,
  todayValue,
  type PaymentBankAccount,
  type PaymentWarehouse,
} from '@/components/purchase/paymentFields'
import {
  PREVIEW_NUMBER,
  PreviewConfirmDialog,
  usePreviewConfirm,
  type PrintHeader,
} from '@/components/print/preview'
import {
  SupplierPaymentDocument,
  type SupplierPaymentPayload,
} from '@/components/print/docs/SupplierPaymentDocument'

export interface PayableBill {
  id: string
  billNumber: string
  supplierInvoiceNo?: string | null
  balanceAmount: string | number
  /** Tax already withheld on the bill itself. Where it is set, the payment cannot withhold again. */
  tdsAmount?: string | number | null
  supplier: { id: string; name: string }
}

type Warehouse = PaymentWarehouse
type BankAccount = PaymentBankAccount

/** What the voucher prints about the bill and the supplier, from GET /purchase/bills/:id. */
interface BillFacts {
  billDate: string
  supplierInvoiceDate: string | null
  totalAmount: string | number
  supplier: SupplierPaymentPayload['payment']['supplier']
}

const MODES = PAYMENT_MODES

/** The same ceiling the API puts on any one document's files. */
const MAX_FILES = 5

/**
 * Records money paid against one bill.
 *
 * Deliberately one bill at a time. A cheque covering four bills is entered
 * four times against the same cheque number, which is how the accounts team
 * already writes it in the book — the cheque is the reference, the bill is
 * what is being settled.
 */
export function RecordPaymentDialog({
  bill,
  onSaved,
  onClose,
  onSetOffInstead,
}: {
  bill: PayableBill
  onSaved: (message: string) => void
  onClose: () => void
  /**
   * Supplier Advances (23 Dec 2026): given by a page that can open the set-off
   * window. Only then is the supplier's advance read, and only when they have
   * one does a line under the amount offer to set it off instead.
   */
  onSetOffInstead?: () => void
}) {
  const owing = Number(bill.balanceAmount)
  /** What the bill already withholds. Non-zero means this payment must not withhold again. */
  const billTds = Number(bill.tdsAmount ?? 0)

  const [amount, setAmount] = useState(String(owing))
  const [mode, setMode] = useState<string>('NEFT')
  const [warehouseId, setWarehouseId] = useState('')
  const [bankAccountId, setBankAccountId] = useState('')
  const [paymentDate, setPaymentDate] = useState(todayValue())
  const [deductsTax, setDeductsTax] = useState(false)
  const [tdsAmount, setTdsAmount] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [chequeNo, setChequeNo] = useState('')
  const [chequeDate, setChequeDate] = useState('')
  const [notes, setNotes] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [accounts, setAccounts] = useState<BankAccount[]>([])
  const [billFacts, setBillFacts] = useState<BillFacts | null>(null)

  /** Record payment shows the voucher first; only its Confirm & Save records it (5 Dec 2026). */
  const preview = usePreviewConfirm()

  // Both lists are short and rarely change, so they are fetched once and the
  // dialog opens usable even if one of them fails — a payment that cannot be
  // recorded because a dropdown would not load helps nobody.
  useEffect(() => {
    void (async () => {
      const [w, a] = await Promise.allSettled([
        masterResource<Warehouse>('warehouses').list({ limit: 100, active: true }),
        masterResource<BankAccount>('bank-accounts').list({ limit: 100, active: true }),
      ])
      if (w.status === 'fulfilled') setWarehouses(w.value.data)
      if (a.status === 'fulfilled') setAccounts(a.value.data)
    })()
  }, [])

  // The voucher shown before saving prints the supplier's address and the
  // bill's date and total, which the row this was opened from does not carry
  // (5 Dec 2026). Read for the paper only: nothing on the form depends on it,
  // and if it fails the voucher prints dashes there rather than stopping a
  // payment.
  useEffect(() => {
    let live = true
    api
      .get<{ data: BillFacts }>(`/purchase/bills/${bill.id}`)
      .then((res) => {
        if (live) setBillFacts(res.data)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [bill.id])

  // What the supplier still has with them as advance, for "Set off instead" —
  // read only when the page offers it. Failing, the line simply does not show.
  const offersSetOff = Boolean(onSetOffInstead)
  const [advanceLeft, setAdvanceLeft] = useState(0)
  useEffect(() => {
    if (!offersSetOff) return
    let live = true
    api
      .get<{ data: Array<{ left: number | string }> }>(`/purchase/payments/advances?supplierId=${bill.supplier.id}`)
      .then((res) => {
        if (live) setAdvanceLeft(Math.round(res.data.reduce((s, a) => s + Number(a.left), 0) * 100) / 100)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [offersSetOff, bill.supplier.id])

  // Escape closes this window only — not the ones behind it.
  useEscape(onClose)

  const isCheque = mode === 'CHEQUE' || mode === 'PDC'
  const isCash = mode === 'CASH'
  const needsReference = !isCheque && !isCash
  const value = Number(amount)
  const tds = deductsTax ? Number(tdsAmount) : 0
  /** Cash and the deduction together are what actually clears the bill. */
  const settles = (Number.isFinite(value) ? value : 0) + (Number.isFinite(tds) ? tds : 0)

  const amountProblem =
    !amount.trim() || Number.isNaN(value)
      ? 'Put an amount in'
      : value <= 0
        ? 'An amount has to be more than zero'
        : settles > owing + 0.005
          ? tds > 0
            ? `That and the tax deducted come to ₹${money(settles)} — only ₹${money(owing)} is left`
            : `Only ₹${money(owing)} is left on this bill`
          : null

  const tdsProblem = !deductsTax
    ? null
    : !tdsAmount.trim() || Number.isNaN(tds)
      ? 'Put the tax deducted in'
      : tds <= 0
        ? 'A deduction has to be more than zero'
        : null

  /**
   * What is still outstanding, in the order it appears on the form.
   *
   * Named rather than reduced to one boolean that switches the button off: a
   * dead button answers a press with nothing, and half of these fields show
   * only a grey hint until they are asked for.
   */
  const missing: Array<{ what: string; focus: string }> = []
  if (amountProblem) missing.push({ what: amountProblem.toLowerCase(), focus: 'pay-amount' })
  if (tdsProblem) missing.push({ what: tdsProblem.toLowerCase(), focus: 'pay-tds' })
  if (!isCash && !bankAccountId)
    missing.push({ what: 'which account it was paid from', focus: 'pay-account' })
  if (needsReference && !referenceNo.trim())
    missing.push({ what: 'the transaction reference', focus: 'pay-reference' })
  if (isCheque && !chequeNo.trim())
    missing.push({ what: 'the cheque number', focus: 'pay-cheque-no' })
  if (isCheque && !chequeDate)
    missing.push({ what: 'the date on the cheque', focus: 'pay-cheque-date' })

  /** Files are held until the payment exists, because a file needs something to hang off. */
  function chooseFiles(list: FileList | null) {
    if (!list?.length) return
    const room = MAX_FILES - files.length
    const chosen = Array.from(list).slice(0, Math.max(0, room))
    if (chosen.length < list.length) {
      setError(`Only ${MAX_FILES} files can go on one payment.`)
    }
    setFiles((prev) => [...prev, ...chosen])
  }

  async function uploadOne(file: File, paymentId: string) {
    const signed = await api.post<{ data: { uploadUrl: string; storagePath: string } }>(
      `/purchase/payments/${paymentId}/attachments/upload-url`,
      { fileName: file.name, sizeBytes: file.size }
    )
    // The token is in the URL's query string, which is the whole
    // authorisation. No header, and deliberately not our own API token.
    const put = await fetch(signed.data.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    if (!put.ok) throw new Error('could not be sent')
    await api.post(`/purchase/payments/${paymentId}/attachments`, {
      fileName: file.name,
      storagePath: signed.data.storagePath,
    })
  }

  /**
   * The form's own checks, said out loud. True when nothing is missing.
   * Run by Record payment before the voucher is shown, and again by the save.
   */
  function check(): boolean {
    // A press always answers. The notice is at the top of a form that by this
    // point is usually scrolled past it, so it is said and then jumped to.
    if (missing.length) {
      const what = missing.map((m) => m.what)
      setError(
        what.length === 1
          ? `Still to fill in: ${what[0]}.`
          : `Still to fill in: ${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}.`
      )
      const id = missing[0].focus
      requestAnimationFrame(() => {
        const el = document.getElementById(id) ?? document.getElementById('pay-form-error')
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        el?.focus({ preventScroll: true })
      })
      return false
    }
    return true
  }

  /** Record payment: the checks, then the voucher to look over before anything is saved. */
  function review() {
    if (check()) preview.open()
  }

  /**
   * The voucher as it will print, from the form as it stands — the figures
   * the form already shows and the save sends: the amount, the deduction,
   * and what was outstanding on the bill. The number is the series' to give
   * when Confirm & Save records it.
   */
  function buildPreview(header: PrintHeader): SupplierPaymentPayload {
    const account = accounts.find((a) => a.id === bankAccountId) ?? null
    const place = warehouses.find((w) => w.id === warehouseId) ?? null
    const me = currentUser() as { name?: string } | null
    return {
      ...header,
      amountInWords: amountInWords(value),
      payment: {
        paymentNumber: PREVIEW_NUMBER,
        paymentDate,
        amount: value,
        tdsAmount: tds,
        mode,
        referenceNo: referenceNo.trim() || null,
        chequeNo: isCheque ? chequeNo.trim() : null,
        chequeDate: isCheque ? chequeDate : null,
        notes: notes.trim() || null,
        supplier: billFacts?.supplier ?? { name: bill.supplier.name },
        warehouse: place ? { name: place.name } : null,
        bankAccount: account
          ? { accountName: account.accountName, bankName: account.bankName, accountNumber: account.accountNumber }
          : null,
        invoice: {
          billNumber: bill.billNumber,
          supplierInvoiceNo: bill.supplierInvoiceNo ?? null,
          supplierInvoiceDate: billFacts?.supplierInvoiceDate ?? null,
          billDate: billFacts?.billDate ?? null,
          totalAmount: billFacts?.totalAmount ?? null,
          tdsAmount: billTds,
          balanceBefore: owing,
        },
        createdBy: me?.name ? { name: me.name } : null,
      },
    }
  }

  async function save() {
    if (!check()) return

    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>('/purchase/payments', {
        billId: bill.id,
        warehouseId: warehouseId || null,
        bankAccountId: bankAccountId || null,
        amount: value,
        tdsAmount: tds || undefined,
        mode,
        paymentDate,
        referenceNo: referenceNo.trim() || null,
        chequeNo: isCheque ? chequeNo.trim() : null,
        chequeDate: isCheque ? chequeDate : null,
        notes: notes.trim() || null,
      })

      // The payment is already recorded by this point. A file that will not go
      // up is worth saying out loud, but it is not a reason to pretend the
      // money was not paid.
      const failed: string[] = []
      for (const file of files) {
        try {
          await uploadOne(file, res.data.id)
        } catch {
          failed.push(file.name)
        }
      }

      const saved = res.message ?? `Payment recorded against ${bill.billNumber}.`
      onSaved(
        failed.length
          ? `${saved} ${failed.length === 1 ? 'This file' : 'These files'} did not attach: ${failed.join(', ')}.`
          : saved
      )
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not reach the server. Is the API running?'
      )
      setBusy(false)
    }
  }

  return createPortal(
    /*
     * The backdrop does not close this.
     *
     * It used to, and a form with eleven boxes on it vanished whenever a click
     * landed an inch wide of the card. Escape and the two close controls still
     * work, because those are things a person means to do.
     */
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        className="glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pay-dialog-title"
      >
        {/* The same chrome the order, receipt and bill forms wear. */}
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <IndianRupee size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2
                id="pay-dialog-title"
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                Record a Payment
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {bill.supplier.name} · {bill.billNumber}
                {bill.supplierInvoiceNo ? ` · their invoice ${bill.supplierInvoiceNo}` : ''}
              </p>
            </div>
          </div>
          {/* Only the ✕ up here, as on the order (21 Dec 2026): Record payment is at the foot. */}
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="sheet-body flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div
              id="pay-form-error"
              className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {/* What is owed leads, because every figure below is measured
            against it. */}
          <div className="border-primary/25 bg-primary/5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl border px-4 py-3">
            <span className="text-muted-foreground text-sm">Outstanding on {bill.billNumber}</span>
            <span className="text-foreground text-xl font-semibold tabular-nums">
              ₹{money(owing)}
            </span>
          </div>

          <Section icon={IndianRupee} title="Payment Details">
            <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
              <div className="md:col-span-2">
                <label className="form-label" htmlFor="pay-location">
                  Location
                </label>
                {/* Drawn over the control and the control padded to clear it,
                  as on the order form — outside the border it would push this
                  field a different distance from its label than its
                  neighbours. */}
                <div className="relative">
                  <MapPin
                    size={15}
                    className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                  />
                  <SmartSelect
                    id="pay-location"
                    className="form-input pl-9"
                    value={warehouseId}
                    onChange={(e) => setWarehouseId(e.target.value)}
                  >
                    <option value="">Head office</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </SmartSelect>
                </div>
              </div>

              <div>
                <label className="form-label" htmlFor="pay-date">
                  Paid On
                </label>
                <input
                  id="pay-date"
                  className="form-input"
                  type="date"
                  max={todayValue()}
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" htmlFor="pay-amount">
                  Amount<span className="ml-0.5 text-red-400">*</span>
                </label>
                <input
                  id="pay-amount"
                  className="form-input"
                  type="number"
                  step="0.01"
                  min="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  autoFocus
                />
                {amountProblem ? (
                  <span className="mt-1.5 block text-xs text-red-400">{amountProblem}</span>
                ) : (
                  settles < owing - 0.005 && (
                    <span className="form-help">
                      ₹{money(owing - settles)} would still be owed.
                    </span>
                  )
                )}
                {onSetOffInstead && advanceLeft > 0 && (
                  <span className="form-help">
                    ₹{money(advanceLeft)} advance with this supplier —{' '}
                    <button
                      type="button"
                      className="text-primary font-medium hover:underline"
                      onClick={onSetOffInstead}
                    >
                      Set off instead
                    </button>
                  </span>
                )}
              </div>
            </div>
          </Section>

          <Section icon={Landmark} title="How the Money Left">
            <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
              <div>
                <label className="form-label" htmlFor="pay-mode">
                  Payment Mode<span className="ml-0.5 text-red-400">*</span>
                </label>
                <SmartSelect
                  id="pay-mode"
                  className="form-input"
                  value={mode}
                  onChange={(e) => {
                    const next = e.target.value
                    setMode(next)
                    if (next !== 'CHEQUE' && next !== 'PDC') {
                      setChequeNo('')
                      setChequeDate('')
                    }
                  }}
                >
                  {MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </SmartSelect>
              </div>

              <div className="md:col-span-3">
                <label className="form-label" htmlFor="pay-account">
                  Paid Through
                  {!isCash && <span className="ml-0.5 text-red-400">*</span>}
                </label>
                <SmartSelect
                  id="pay-account"
                  className="form-input"
                  value={bankAccountId}
                  onChange={(e) => setBankAccountId(e.target.value)}
                >
                  <option value="">{isCash ? 'Cash in hand' : 'Select an account...'}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </SmartSelect>
                {!isCash && !bankAccountId && (
                  <span className="form-help">
                    {accounts.length === 0
                      ? 'No accounts set up yet — add one under Masters → Bank Accounts.'
                      : 'What the bank statement is reconciled against.'}
                  </span>
                )}
              </div>

              {isCheque && (
                <>
                  <div>
                    <label className="form-label" htmlFor="pay-cheque-no">
                      Cheque Number<span className="ml-0.5 text-red-400">*</span>
                    </label>
                    <input
                      id="pay-cheque-no"
                      className="form-input"
                      value={chequeNo}
                      onChange={(e) => setChequeNo(e.target.value)}
                      placeholder="As written on the cheque"
                    />
                  </div>

                  <div>
                    <label className="form-label" htmlFor="pay-cheque-date">
                      Cheque Date<span className="ml-0.5 text-red-400">*</span>
                    </label>
                    <input
                      id="pay-cheque-date"
                      className="form-input"
                      type="date"
                      value={chequeDate}
                      onChange={(e) => setChequeDate(e.target.value)}
                    />
                  </div>
                </>
              )}

              <div className={isCheque ? 'md:col-span-2' : 'md:col-span-4'}>
                <label className="form-label" htmlFor="pay-reference">
                  Reference
                  {needsReference && <span className="ml-0.5 text-red-400">*</span>}
                </label>
                <input
                  id="pay-reference"
                  className="form-input"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder={
                    isCheque
                      ? 'Anything else that finds it at the bank'
                      : isCash
                        ? 'Voucher number, or who took the cash'
                        : 'UTR or transaction reference'
                  }
                />
              </div>
            </div>
          </Section>

          {/* Tax is deducted once. Where the bill already recorded it there is
            nothing to decide here, and offering the tick would invite somebody
            to take it off the supplier twice. */}
          <Section icon={Percent} title="Tax Deducted at Source">
            {billTds > 0 ? (
              <p className="text-muted-foreground text-sm leading-relaxed">
                <span className="text-foreground font-medium">
                  ₹{money(billTds)} is already deducted on {bill.billNumber}
                </span>{' '}
                — which is why only ₹{money(owing)} is outstanding. It comes off once, so there is
                nothing to deduct here.
              </p>
            ) : (
              <>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={deductsTax}
                    onChange={(e) => {
                      setDeductsTax(e.target.checked)
                      if (!e.target.checked) setTdsAmount('')
                    }}
                  />
                  <span className="text-foreground text-sm">
                    Tax deducted from this payment
                    <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
                      TDS we hold back and pay to the government instead of to the supplier. It
                      settles the bill just as the cash does.
                    </span>
                  </span>
                </label>

                {deductsTax && (
                  <div className="mt-4 max-w-[15rem]">
                    <label className="form-label" htmlFor="pay-tds">
                      Tax Deducted
                    </label>
                    <input
                      id="pay-tds"
                      className="form-input"
                      type="number"
                      step="0.01"
                      min="0"
                      value={tdsAmount}
                      onChange={(e) => setTdsAmount(e.target.value)}
                      placeholder="0.00"
                    />
                    {tdsProblem ? (
                      <span className="mt-1.5 block text-xs text-red-400">{tdsProblem}</span>
                    ) : (
                      <span className="form-help">
                        ₹{money(settles)} comes off {bill.billNumber} in all.
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
          </Section>

          <Section icon={Paperclip} title="Notes &amp; Papers">
            <div className="space-y-4">
              <div>
                <label className="form-label" htmlFor="pay-notes">
                  Notes
                </label>
                <input
                  id="pay-notes"
                  className="form-input"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Anything worth remembering about this payment"
                />
              </div>

              <div>
                <span className="form-label">Files</span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="btn-secondary cursor-pointer text-xs">
                    <Paperclip size={14} />
                    Attach
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        chooseFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  {files.length === 0 && (
                    <span className="text-muted-foreground text-xs">
                      The bank advice, the counterfoil, the UTR screenshot — up to {MAX_FILES}.
                    </span>
                  )}
                  {files.map((f, i) => (
                    <span
                      key={`${f.name}-${i}`}
                      className="border-border bg-secondary/50 flex items-center gap-1 rounded-md border px-2 py-1 text-xs"
                    >
                      {f.name}
                      <button
                        type="button"
                        aria-label={`Remove ${f.name}`}
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => setFiles((prev) => prev.filter((_, n) => n !== i))}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
                {/* Said here rather than after the save fails: the payment goes
                  in either way, and the file is the part that would be lost. */}
                {files.length > 0 && (
                  <span className="form-help">Sent once the payment is recorded.</span>
                )}
              </div>
            </div>
          </Section>
        </div>

        {/* Footer — stays put, so Record payment is always one press away. */}
        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-3 border-t px-5 py-3.5">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={review} disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />}
            Record payment
          </button>
        </div>
      </div>

      {/* Over the form, which stays as typed behind it: Back to Edit returns
        to every field, Confirm & Save runs the save above once. */}
      <PreviewConfirmDialog
        preview={preview}
        docName="Supplier Payment"
        docType="SPAY"
        onConfirm={() => save()}
      >
        {(header) => <SupplierPaymentDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
