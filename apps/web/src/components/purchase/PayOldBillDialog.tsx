'use client'

import { useEffect, useRef, useState } from 'react'
import { History, IndianRupee, Landmark, Loader2, MapPin, Paperclip, Percent, X } from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, ApiError, apiErrorMessage, currentUser, masterResource } from '@/lib/api'
import { formatDate } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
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

/**
 * A supplier's bill still unpaid from the old books (Supplier Old Bills Part B,
 * 24 Dec 2026), as GET /purchase/payments/outstanding gives it in `oldBills`:
 * brought in through Accounts → Opening, so there is no purchase bill behind
 * it — it is known by its number. Dates are India days, 'YYYY-MM-DD'.
 */
export interface OldBill {
  supplierId: string
  supplierName: string
  ledgerId: string
  /** The number exactly as the books keep it. */
  billNo: string
  billDate: string
  dueDate: string | null
  /** The bill's own amount, as brought in. */
  billAmount: number
  /** What the books show still owed on it. */
  owed: number
  /** A purchase bill of the same supplier with the same number: this old bill is then paid from Accounts. */
  sameAsBill: { id: string; billNumber: string } | null
}

/** Paid so far on an old bill: its amount less what is owed, never below nothing. */
export const oldBillPaid = (b: OldBill) => Math.max(0, Math.round((b.billAmount - b.owed) * 100) / 100)

/** The reason an old bill cannot be paid here, or null when it can. */
export const sameNumberText = (b: OldBill) =>
  b.sameAsBill ? `Same number as ${b.sameAsBill.billNumber} — pay from Accounts` : null

/**
 * How far past its date an old bill is, counted the way the outstanding list
 * counts a purchase bill: from the due date where there is one, else from the
 * bill date, in whole days, into the same five bands.
 */
export function oldBillAgeing(b: OldBill, today: string = todayValue()): { daysOverdue: number; bucket: string } {
  const day = (ymd: string) => {
    const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  const days = Math.floor((day(today) - day(b.dueDate ?? b.billDate)) / 86_400_000)
  const bucket =
    days <= 0
      ? 'Not yet due'
      : days <= 30
        ? '1-30 days'
        : days <= 60
          ? '31-60 days'
          : days <= 90
            ? '61-90 days'
            : 'Over 90 days'
  return { daysOverdue: days > 0 ? days : 0, bucket }
}

/** Read once the window opens: the voucher's address, and the section the supplier's tax is usually deducted under. */
type SupplierFacts = SupplierPaymentPayload['payment']['supplier'] & {
  tdsSectionId?: string | null
}

/** A TDS section with the rate in force on the payment's date — the same list Pay Advance reads. */
interface TdsOption {
  id: string
  name: string
}

/** The same ceiling the API puts on any one document's files. */
const MAX_FILES = 5
/** To the paisa, as the server checks it: 0.004 would otherwise pass "more than zero". */
const toPaisa = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6
const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Pay Old Bill (Supplier Old Bills Part B, 24 Dec 2026): a payment of one bill
 * still unpaid from the old books, from Purchase → Supplier Payments. It posts
 * against that bill's number in the books, exactly as a payment from Accounts
 * would, so the old bill comes down by it.
 *
 * Pay Advance's window, section for section — date, location and note at the
 * top, then the amount (what is owed, to start with), How the Money Left, Tax
 * Deducted at Source with its section, and Papers — with the old bill in
 * place of the supplier and order boxes, since the bill already says whose.
 */
export function PayOldBillDialog({
  bill,
  onSaved,
  onClose,
}: {
  bill: OldBill
  onSaved: (message: string) => void
  onClose: () => void
}) {
  const [paymentDate, setPaymentDate] = useState(todayValue())
  const [notes, setNotes] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [amount, setAmount] = useState(String(round2(bill.owed)))
  const [mode, setMode] = useState<string>('NEFT')
  const [bankAccountId, setBankAccountId] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [chequeNo, setChequeNo] = useState('')
  const [chequeDate, setChequeDate] = useState('')
  const [deductsTax, setDeductsTax] = useState(false)
  const [tdsAmount, setTdsAmount] = useState('')
  const [tdsSectionId, setTdsSectionId] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  /** Pay was pressed at least once: from then on what is missing shows, live, until it is fixed. */
  const [tried, setTried] = useState(false)
  /** What the books show owed on the bill — read again after a refusal, so it is today's figure. */
  const [owed, setOwed] = useState(bill.owed)

  const [warehouses, setWarehouses] = useState<PaymentWarehouse[]>([])
  const [accounts, setAccounts] = useState<PaymentBankAccount[]>([])
  const [tdsSections, setTdsSections] = useState<TdsOption[]>([])
  const [supplierFacts, setSupplierFacts] = useState<SupplierFacts | null>(null)

  /** Pay shows the voucher first; only its Confirm & Save records it. */
  const preview = usePreviewConfirm()

  /** A section picked by hand is never overwritten by the supplier's own default. */
  const tdsChosen = useRef(false)

  // Location and the bank accounts: short lists, fetched once, either failing on its own.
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

  // The sections with the rate in force on the payment's date.
  useEffect(() => {
    let live = true
    api
      .get<{ data: TdsOption[] }>(`/purchase/tds/sections?date=${paymentDate}`)
      .then((res) => {
        if (live) setTdsSections(res.data)
      })
      .catch(() => {
        if (live) setTdsSections([])
      })
    return () => {
      live = false
    }
  }, [paymentDate])

  // The supplier's address for the voucher and their usual TDS section. Failing
  // is no reason to stop: the voucher prints the name without the address.
  useEffect(() => {
    let live = true
    api
      .get<{ data: SupplierFacts }>(`/masters/suppliers/${bill.supplierId}`)
      .then((res) => {
        if (live) setSupplierFacts(res.data)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [bill.supplierId])

  useEffect(() => {
    if (tdsChosen.current) return
    setTdsSectionId(supplierFacts?.tdsSectionId ?? '')
  }, [supplierFacts])

  const isCheque = mode === 'CHEQUE' || mode === 'PDC'
  const isCash = mode === 'CASH'
  const needsReference = !isCheque && !isCash
  const value = Number(amount)
  const tds = deductsTax ? Number(tdsAmount) : 0
  /** What comes off the old bill: the cash paid, plus whatever was withheld as tax on the supplier's behalf. */
  const settles = round2((Number.isFinite(value) ? value : 0) + (Number.isFinite(tds) ? tds : 0))

  /**
   * What is still outstanding, in the order it appears on the form. Save stays
   * enabled: pressing it says what is missing instead of doing nothing.
   */
  const missing: Array<{ what: string; focus: string }> = []
  if (!paymentDate) missing.push({ what: 'the date it was paid', focus: 'ob-date' })
  else if (paymentDate > todayValue()) missing.push({ what: 'a date not in the future', focus: 'ob-date' })
  else if (paymentDate < bill.billDate) {
    missing.push({
      what: `old bill ${bill.billNo} is dated ${formatDate(bill.billDate)} — the payment cannot be dated before that`,
      focus: 'ob-date',
    })
  }
  if (!amount.trim() || Number.isNaN(value)) missing.push({ what: 'the amount paid', focus: 'ob-amount' })
  else if (value <= 0) missing.push({ what: 'an amount more than zero', focus: 'ob-amount' })
  else if (!toPaisa(value)) missing.push({ what: 'an amount with at most 2 decimals', focus: 'ob-amount' })
  else if (settles > owed + 0.005) {
    missing.push({
      what: `${tds > 0 ? 'an amount and tax deducted' : 'an amount'} up to ₹${money(owed)}${
        tds > 0 ? ' together' : ''
      }, owed on old bill ${bill.billNo}`,
      focus: 'ob-amount',
    })
  }
  if (!isCash && !bankAccountId) missing.push({ what: 'the account it was paid from', focus: 'ob-account' })
  if (needsReference && !referenceNo.trim()) missing.push({ what: 'the transaction reference', focus: 'ob-reference' })
  if (isCheque && !chequeNo.trim()) missing.push({ what: 'the cheque number', focus: 'ob-cheque-no' })
  if (isCheque && !chequeDate) missing.push({ what: 'the date on the cheque', focus: 'ob-cheque-date' })
  if (deductsTax) {
    if (!tdsAmount.trim() || Number.isNaN(tds)) missing.push({ what: 'the tax deducted', focus: 'ob-tds-amount' })
    else if (tds <= 0) missing.push({ what: 'a tax deducted more than zero', focus: 'ob-tds-amount' })
    else if (!toPaisa(tds)) missing.push({ what: 'a tax deducted with at most 2 decimals', focus: 'ob-tds-amount' })
    if (!tdsSectionId) missing.push({ what: 'the TDS section', focus: 'ob-tds-section' })
  }

  /** The banner, kept live from `missing` once Pay has been pressed: a box filled in drops its line at once. */
  const missingText = (() => {
    if (!tried || !missing.length) return null
    const what = missing.map((m) => m.what)
    return what.length === 1
      ? `Still to fill in: ${what[0]}.`
      : `Still to fill in: ${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}.`
  })()

  /** Pay: say what is missing, or show the voucher to look over before saving. */
  function review() {
    setTried(true)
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

  /** Files are held until the payment exists, because a file needs something to hang off. */
  function chooseFiles(list: FileList | null) {
    if (!list?.length) return
    const room = MAX_FILES - files.length
    const chosen = Array.from(list).slice(0, Math.max(0, room))
    if (chosen.length < list.length) setError(`Only ${MAX_FILES} files can go on one payment.`)
    setFiles((prev) => [...prev, ...chosen])
  }

  async function uploadOne(file: File, paymentId: string) {
    const signed = await api.post<{ data: { uploadUrl: string; storagePath: string } }>(
      `/purchase/payments/${paymentId}/attachments/upload-url`,
      { fileName: file.name, sizeBytes: file.size }
    )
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

  /** The voucher as it will print: the old bill in the place a purchase bill takes. */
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
        supplier: supplierFacts ?? { name: bill.supplierName, code: null },
        warehouse: place ? { name: place.name } : null,
        bankAccount: account
          ? { accountName: account.accountName, bankName: account.bankName, accountNumber: account.accountNumber }
          : null,
        invoice: null,
        oldBill: { billNo: bill.billNo, billDate: bill.billDate, balanceBefore: owed },
        createdBy: me?.name ? { name: me.name } : null,
      },
    }
  }

  /** What the books show owed now, after a refusal — the bill may have been paid elsewhere meanwhile. */
  async function readOwed() {
    try {
      const res = await api.get<{ oldBills?: OldBill[] }>(
        `/purchase/payments/outstanding?supplierId=${bill.supplierId}`,
        { fresh: true }
      )
      const now = (res.oldBills ?? []).find((b) => b.billNo === bill.billNo)
      setOwed(now ? now.owed : 0)
    } catch {
      // The figure as it was: the refusal itself is already on screen.
    }
  }

  async function save() {
    if (missing.length) return

    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>('/purchase/payments/old-bill', {
        supplierId: bill.supplierId,
        billNo: bill.billNo,
        warehouseId: warehouseId || null,
        bankAccountId: bankAccountId || null,
        paymentDate,
        amount: value,
        tdsAmount: tds || undefined,
        tdsSectionId: deductsTax ? tdsSectionId || null : null,
        mode,
        referenceNo: referenceNo.trim() || null,
        chequeNo: isCheque ? chequeNo.trim() : null,
        chequeDate: isCheque ? chequeDate : null,
        notes: notes.trim() || null,
      })

      // The payment is recorded by now. A file that will not go up is said, not hidden.
      const failed: string[] = []
      for (const file of files) {
        try {
          await uploadOne(file, res.data.id)
        } catch {
          failed.push(file.name)
        }
      }

      const saved = res.message ?? `Payment recorded against old bill ${bill.billNo}.`
      onSaved(
        failed.length
          ? `${saved} ${failed.length === 1 ? 'This file' : 'These files'} did not attach: ${failed.join(', ')}.`
          : saved
      )
    } catch (err) {
      setError(err instanceof ApiError ? apiErrorMessage(err) : 'Could not reach the server. Is the API running?')
      if (err instanceof ApiError) void readOwed()
    }
  }

  return (
    <>
      <FormFrame
        icon={History}
        title="Pay Old Bill"
        subtitle={`${bill.supplierName} · Old bill ${bill.billNo} · ${formatDate(bill.billDate)}`}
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
            {preview.busy ? <Loader2 size={15} className="animate-spin" /> : <IndianRupee size={15} />}
            Pay
          </button>
        }
      >
        {/* Date, location and note lead the window, as every new window puts them;
          the old bill and the amount follow. */}
        <Section icon={IndianRupee} title="Payment Details">
          <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
            <div>
              <label className="form-label" htmlFor="ob-date">
                Paid On<span className="ml-0.5 text-red-400">*</span>
              </label>
              <input
                id="ob-date"
                className="form-input"
                type="date"
                max={todayValue()}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>

            <div className="md:col-span-3">
              <label className="form-label" htmlFor="ob-location">
                Location
              </label>
              <div className="relative">
                <MapPin
                  size={15}
                  className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                />
                <SmartSelect
                  id="ob-location"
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

            <div className="md:col-span-4">
              <label className="form-label" htmlFor="ob-note">
                Note
              </label>
              <input
                id="ob-note"
                className="form-input"
                maxLength={1000}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="What this payment is for"
              />
            </div>

            <div className="md:col-span-2">
              <span className="form-label">Old Bill</span>
              <div className="border-border bg-secondary/40 text-foreground flex min-h-[2.5rem] flex-wrap items-center gap-x-2 rounded-lg border px-3 py-1.5 text-sm">
                <span className="font-mono font-medium">{bill.billNo}</span>
                <span className="text-muted-foreground text-xs">
                  dated {formatDate(bill.billDate)}
                  {bill.dueDate ? ` · due ${formatDate(bill.dueDate)}` : ''}
                </span>
              </div>
              <span className="form-help tabular-nums">
                Bill amount ₹{money(bill.billAmount)} · ₹{money(owed)} owed
              </span>
            </div>

            <div className="md:col-span-2">
              <label className="form-label" htmlFor="ob-amount">
                Amount<span className="ml-0.5 text-red-400">*</span>
              </label>
              <StepInput
                id="ob-amount"
                className="form-input"
                decimals
                value={amount}
                onValueChange={setAmount}
              />
              {Number.isFinite(value) && value > 0 && settles <= owed + 0.005 && (
                <span className="form-help tabular-nums">
                  {Math.abs(owed - settles) < 0.005
                    ? 'Pays the old bill in full.'
                    : `₹${money(round2(owed - settles))} still owed after this.`}
                </span>
              )}
            </div>
          </div>
        </Section>

        <Section icon={Landmark} title="How the Money Left">
          <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
            <div>
              <label className="form-label" htmlFor="ob-mode">
                Payment Mode<span className="ml-0.5 text-red-400">*</span>
              </label>
              <SmartSelect
                id="ob-mode"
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
                {PAYMENT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </SmartSelect>
            </div>

            <div className="md:col-span-3">
              <label className="form-label" htmlFor="ob-account">
                Paid Through
                {!isCash && <span className="ml-0.5 text-red-400">*</span>}
              </label>
              <SmartSelect
                id="ob-account"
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
              {!isCash && !bankAccountId && accounts.length === 0 && (
                <span className="form-help">No accounts set up yet — add one under Masters → Bank Accounts.</span>
              )}
            </div>

            {isCheque && (
              <>
                <div>
                  <label className="form-label" htmlFor="ob-cheque-no">
                    Cheque Number<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <input
                    id="ob-cheque-no"
                    className="form-input"
                    maxLength={40}
                    value={chequeNo}
                    onChange={(e) => setChequeNo(e.target.value)}
                    placeholder="As written on the cheque"
                  />
                </div>

                <div>
                  <label className="form-label" htmlFor="ob-cheque-date">
                    Cheque Date<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <input
                    id="ob-cheque-date"
                    className="form-input"
                    type="date"
                    value={chequeDate}
                    onChange={(e) => setChequeDate(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className={isCheque ? 'md:col-span-2' : 'md:col-span-4'}>
              <label className="form-label" htmlFor="ob-reference">
                Reference
                {needsReference && <span className="ml-0.5 text-red-400">*</span>}
              </label>
              <input
                id="ob-reference"
                className="form-input"
                maxLength={60}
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

        <Section icon={Percent} title="Tax Deducted at Source">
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
              Tax deducted (TDS)
              <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">
                Tax held back and paid to the government. It comes off the old bill the same as the cash.
              </span>
            </span>
          </label>

          {deductsTax && (
            <>
              <div className="mt-4 grid max-w-xl grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2">
                <div>
                  <label className="form-label" htmlFor="ob-tds-amount">
                    Tax Deducted<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <StepInput
                    id="ob-tds-amount"
                    className="form-input"
                    decimals
                    value={tdsAmount}
                    onValueChange={setTdsAmount}
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="ob-tds-section">
                    TDS Section<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <SmartSelect
                    id="ob-tds-section"
                    className="form-input"
                    value={tdsSectionId}
                    onChange={(e) => {
                      tdsChosen.current = true
                      setTdsSectionId(e.target.value)
                    }}
                  >
                    <option value="">Pick a section…</option>
                    {tdsSections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SmartSelect>
                </div>
              </div>
              <p className="form-help mt-3 tabular-nums">
                ₹{money(settles)} comes off the old bill — ₹{money(Number.isFinite(value) ? value : 0)} paid and ₹
                {money(Number.isFinite(tds) ? tds : 0)} TDS.
              </p>
            </>
          )}
        </Section>

        <Section icon={Paperclip} title="Notes & Papers">
          <div className="space-y-2">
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
                  The bank advice, cheque copy or UTR screenshot — up to {MAX_FILES}.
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
            {files.length > 0 && <span className="form-help">Sent once the payment is recorded.</span>}
          </div>
        </Section>
      </FormFrame>

      {/* Over the form, which stays as typed behind it: Back to Edit returns
        to every field, Confirm & Save runs the save above once. */}
      <PreviewConfirmDialog preview={preview} docName="Supplier Payment" docType="SPAY" onConfirm={() => save()}>
        {(header) => <SupplierPaymentDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </>
  )
}
