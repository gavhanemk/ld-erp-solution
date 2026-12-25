'use client'

import { useEffect, useRef, useState } from 'react'
import { IndianRupee, Landmark, Loader2, MapPin, Paperclip, Percent, Wallet, X } from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, ApiError, apiErrorMessage, currentUser, masterResource } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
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

/** Any active supplier — not only the ones already owed, since an advance is paid before there is a bill. */
interface AdvanceSupplier {
  id: string
  name: string
  code: string
}

/** Read once a supplier is picked: the voucher's address, and the section their bills are usually deducted under. */
type SupplierFacts = SupplierPaymentPayload['payment']['supplier'] & {
  tdsSectionId?: string | null
}

/** That supplier's own purchase order, offered as a reference only — never one cancelled or fully received. */
interface AdvanceOrder {
  id: string
  poNumber: string
  poDate: string
  status: string
}

/** A TDS section with the rate in force on the payment's date — the same list Book Bill reads. */
interface TdsOption {
  id: string
  name: string
}

const MODES = PAYMENT_MODES
/** The same ceiling the API puts on any one document's files. */
const MAX_FILES = 5
/** An order that cannot take any more goods against it is not worth offering as a reference. */
const CLOSED_PO = new Set(['CANCELLED', 'COMPLETED'])
/** To the paisa, as the server checks it: 0.004 would otherwise pass "more than zero". */
const toPaisa = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6

/**
 * Pay advance (Supplier Advances Part A, 23 Dec 2026): money paid to a
 * supplier before there is a bill to pay — a share of a fabric order up
 * front, say. It posts as an advance on the supplier's account until it is
 * set off against their bills later.
 *
 * Built on the shared FormFrame, the way the order and BOM windows are. The
 * fields, the account/location loading and the preview are RecordPaymentDialog's;
 * date, supplier and note come first, as every new window puts them.
 */
export function PayAdvanceDialog({
  supplierId: initialSupplierId,
  onSaved,
  onClose,
}: {
  supplierId?: string
  onSaved: (message: string) => void
  onClose: () => void
}) {
  const [supplierId, setSupplierId] = useState(initialSupplierId ?? '')
  const [paymentDate, setPaymentDate] = useState(todayValue())
  const [notes, setNotes] = useState('')
  const [warehouseId, setWarehouseId] = useState('')
  const [purchaseOrderId, setPurchaseOrderId] = useState('')
  const [amount, setAmount] = useState('')
  const [mode, setMode] = useState<string>('NEFT')
  const [bankAccountId, setBankAccountId] = useState('')
  const [referenceNo, setReferenceNo] = useState('')
  const [chequeNo, setChequeNo] = useState('')
  const [chequeDate, setChequeDate] = useState('')
  const [deductsTax, setDeductsTax] = useState(false)
  const [tdsAmount, setTdsAmount] = useState('')
  const [tdsSectionId, setTdsSectionId] = useState('')
  const [notesFiles, setFiles] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  /** Pay advance was pressed at least once: from then on what is missing shows, live, until it is fixed. */
  const [tried, setTried] = useState(false)

  const [suppliers, setSuppliers] = useState<AdvanceSupplier[]>([])
  const [warehouses, setWarehouses] = useState<PaymentWarehouse[]>([])
  const [accounts, setAccounts] = useState<PaymentBankAccount[]>([])
  const [orders, setOrders] = useState<AdvanceOrder[]>([])
  const [tdsSections, setTdsSections] = useState<TdsOption[]>([])
  const [supplierFacts, setSupplierFacts] = useState<SupplierFacts | null>(null)

  /** Pay advance shows the voucher first; only its Confirm & Save records it. */
  const preview = usePreviewConfirm()

  /** A section picked by hand is never overwritten by the supplier's own default. */
  const tdsChosen = useRef(false)

  // Location and the bank accounts are short lists that rarely change — fetched
  // once so the window opens usable even if one of them fails to load.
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

  // Every active supplier, not only the ones already owed — an advance is paid
  // before there is a bill, so most of this list has nothing outstanding yet.
  useEffect(() => {
    let live = true
    fetchEveryPage<AdvanceSupplier>((page) => `/masters/suppliers?active=true&limit=200&page=${page}`)
      .then((res) => {
        if (live) setSuppliers(res.rows)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  // The sections with the rate in force on the payment's date — refetched if
  // the date changes, since a section's rate can change from one date to another.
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

  // The supplier's address and TDS section for the voucher, and their orders
  // still open — read again whenever the supplier changes. Neither failing is
  // a reason to stop the payment: the voucher prints the name without the
  // address, and the order box simply offers none.
  useEffect(() => {
    setSupplierFacts(null)
    setOrders([])
    if (!supplierId) return
    let live = true
    api
      .get<{ data: SupplierFacts }>(`/masters/suppliers/${supplierId}`)
      .then((res) => {
        if (live) setSupplierFacts(res.data)
      })
      .catch(() => {})
    fetchEveryPage<AdvanceOrder>((page) => `/purchase/orders?supplierId=${supplierId}&view=picker&limit=200&page=${page}`)
      .then((res) => {
        if (live) setOrders(res.rows.filter((o) => !CLOSED_PO.has(o.status)))
      })
      .catch(() => {
        if (live) setOrders([])
      })
    return () => {
      live = false
    }
  }, [supplierId])

  // The supplier's own TDS section, once their record is read — unless
  // somebody has already picked one by hand on this window.
  useEffect(() => {
    if (tdsChosen.current) return
    setTdsSectionId(supplierFacts?.tdsSectionId ?? '')
  }, [supplierFacts])

  const supplier = suppliers.find((s) => s.id === supplierId) ?? null

  /** The order is this payment's own reference only — a new supplier means a clean one. */
  const chooseSupplier = (id: string) => {
    setSupplierId(id)
    setPurchaseOrderId('')
  }

  const isCheque = mode === 'CHEQUE' || mode === 'PDC'
  const isCash = mode === 'CASH'
  const needsReference = !isCheque && !isCash
  const value = Number(amount)
  const tds = deductsTax ? Number(tdsAmount) : 0
  /** What the supplier is credited with: the cash paid, plus whatever was withheld as tax on their behalf. */
  const settles = (Number.isFinite(value) ? value : 0) + (Number.isFinite(tds) ? tds : 0)

  /**
   * What is still outstanding, in the order it appears on the form.
   *
   * Named rather than reduced to one boolean that switches the button off: a
   * dead button answers a press with nothing, and Save stays enabled here —
   * pressing it says what is missing instead.
   */
  const missing: Array<{ what: string; focus: string }> = []
  if (!paymentDate) missing.push({ what: 'the date it was paid', focus: 'adv-date' })
  if (!supplierId) missing.push({ what: 'which supplier this is paid to', focus: 'adv-supplier' })
  if (!amount.trim() || Number.isNaN(value)) missing.push({ what: 'the amount paid', focus: 'adv-amount' })
  else if (value <= 0) missing.push({ what: 'an amount more than zero', focus: 'adv-amount' })
  else if (!toPaisa(value)) missing.push({ what: 'an amount with at most 2 decimals', focus: 'adv-amount' })
  if (!isCash && !bankAccountId) missing.push({ what: 'the account it was paid from', focus: 'adv-account' })
  if (needsReference && !referenceNo.trim()) missing.push({ what: 'the transaction reference', focus: 'adv-reference' })
  if (isCheque && !chequeNo.trim()) missing.push({ what: 'the cheque number', focus: 'adv-cheque-no' })
  if (isCheque && !chequeDate) missing.push({ what: 'the date on the cheque', focus: 'adv-cheque-date' })
  if (deductsTax) {
    if (!tdsAmount.trim() || Number.isNaN(tds)) missing.push({ what: 'the tax deducted', focus: 'adv-tds-amount' })
    else if (tds <= 0) missing.push({ what: 'a tax deducted more than zero', focus: 'adv-tds-amount' })
    else if (!toPaisa(tds)) missing.push({ what: 'a tax deducted with at most 2 decimals', focus: 'adv-tds-amount' })
    if (!tdsSectionId) missing.push({ what: 'the TDS section', focus: 'adv-tds-section' })
  }

  /**
   * What the banner shows, kept live from `missing` once Pay advance has been
   * pressed once — never a fixed string frozen at that press. A box filled in
   * after a refusal drops its line (and the whole banner, once nothing is
   * left) on the very next render, the same way BookPaymentDialog's
   * `shownProblems` does. Server errors (the API down, a refusal from
   * `save()`) are a different thing and stay in `error` of their own.
   */
  const missingText = (() => {
    if (!tried || !missing.length) return null
    const what = missing.map((m) => m.what)
    return what.length === 1
      ? `Still to fill in: ${what[0]}.`
      : `Still to fill in: ${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}.`
  })()

  /** Pay advance: say what is missing (live, every render) or show the voucher to look over before saving. */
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

  /** Files are held until the advance exists, because a file needs something to hang off. */
  function chooseFiles(list: FileList | null) {
    if (!list?.length) return
    const room = MAX_FILES - notesFiles.length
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
   * The voucher as it will print — the same sheet Record a Payment shows,
   * with `invoice: null`: the document already prints "Paid on account, to
   * be set against bills to come" when there is no bill behind a payment.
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
        supplier: supplierFacts ?? { name: supplier?.name ?? '', code: supplier?.code ?? null },
        warehouse: place ? { name: place.name } : null,
        bankAccount: account
          ? { accountName: account.accountName, bankName: account.bankName, accountNumber: account.accountNumber }
          : null,
        invoice: null,
        createdBy: me?.name ? { name: me.name } : null,
      },
    }
  }

  async function save() {
    if (missing.length) return

    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>('/purchase/payments/advance', {
        supplierId,
        purchaseOrderId: purchaseOrderId || null,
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

      // The advance is already recorded by this point. A file that will not go
      // up is worth saying out loud, but it is not a reason to pretend the
      // money was not paid.
      const failed: string[] = []
      for (const file of notesFiles) {
        try {
          await uploadOne(file, res.data.id)
        } catch {
          failed.push(file.name)
        }
      }

      const saved = res.message ?? `Advance recorded for ${supplier?.name ?? 'the supplier'}.`
      onSaved(
        failed.length
          ? `${saved} ${failed.length === 1 ? 'This file' : 'These files'} did not attach: ${failed.join(', ')}.`
          : saved
      )
    } catch (err) {
      setError(err instanceof ApiError ? apiErrorMessage(err) : 'Could not reach the server. Is the API running?')
    }
  }

  return (
    <>
      <FormFrame
        icon={Wallet}
        title="Pay Advance"
        subtitle="Payment made before the supplier's bill"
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
            {preview.busy ? <Loader2 size={15} className="animate-spin" /> : <Wallet size={15} />}
            Pay advance
          </button>
        }
      >
        {/* Date, supplier and note lead the window, as every new window puts them;
          the order and the amount follow. */}
        <Section icon={IndianRupee} title="Payment Details">
          <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
            <div>
              <label className="form-label" htmlFor="adv-date">
                Paid On<span className="ml-0.5 text-red-400">*</span>
              </label>
              <input
                id="adv-date"
                className="form-input"
                type="date"
                max={todayValue()}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
              />
            </div>

            <div className="md:col-span-2">
              <label className="form-label" htmlFor="adv-supplier">
                Supplier<span className="ml-0.5 text-red-400">*</span>
              </label>
              <SmartSelect
                id="adv-supplier"
                className="form-input"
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
            </div>

            <div>
              <label className="form-label" htmlFor="adv-location">
                Location
              </label>
              <div className="relative">
                <MapPin
                  size={15}
                  className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2"
                />
                <SmartSelect
                  id="adv-location"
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
              <label className="form-label" htmlFor="adv-note">
                Note
              </label>
              <input
                id="adv-note"
                className="form-input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Purpose of the advance"
              />
            </div>

            <div className="md:col-span-2">
              <label className="form-label" htmlFor="adv-po">
                Purchase Order
              </label>
              <SmartSelect
                id="adv-po"
                className="form-input"
                value={purchaseOrderId}
                onChange={(e) => setPurchaseOrderId(e.target.value)}
                disabled={!supplierId}
              >
                <option value="">None</option>
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.poNumber} — {formatDate(o.poDate)}
                  </option>
                ))}
              </SmartSelect>
              <span className="form-help">
                {!supplierId
                  ? 'Pick the supplier to see their open orders.'
                  : 'A reference only — it settles nothing by itself.'}
              </span>
            </div>

            <div className="md:col-span-2">
              <label className="form-label" htmlFor="adv-amount">
                Amount<span className="ml-0.5 text-red-400">*</span>
              </label>
              <StepInput
                id="adv-amount"
                className="form-input"
                decimals
                value={amount}
                onValueChange={setAmount}
              />
            </div>
          </div>
        </Section>

        <Section icon={Landmark} title="How the Money Left">
          <div className="grid grid-cols-1 gap-x-5 gap-y-4 md:grid-cols-4">
            <div>
              <label className="form-label" htmlFor="adv-mode">
                Payment Mode<span className="ml-0.5 text-red-400">*</span>
              </label>
              <SmartSelect
                id="adv-mode"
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
              <label className="form-label" htmlFor="adv-account">
                Paid Through
                {!isCash && <span className="ml-0.5 text-red-400">*</span>}
              </label>
              <SmartSelect
                id="adv-account"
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
                  <label className="form-label" htmlFor="adv-cheque-no">
                    Cheque Number<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <input
                    id="adv-cheque-no"
                    className="form-input"
                    value={chequeNo}
                    onChange={(e) => setChequeNo(e.target.value)}
                    placeholder="As written on the cheque"
                  />
                </div>

                <div>
                  <label className="form-label" htmlFor="adv-cheque-date">
                    Cheque Date<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <input
                    id="adv-cheque-date"
                    className="form-input"
                    type="date"
                    value={chequeDate}
                    onChange={(e) => setChequeDate(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className={isCheque ? 'md:col-span-2' : 'md:col-span-4'}>
              <label className="form-label" htmlFor="adv-reference">
                Reference
                {needsReference && <span className="ml-0.5 text-red-400">*</span>}
              </label>
              <input
                id="adv-reference"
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
                TDS we hold back and pay to the government instead of to the supplier. It still
                counts as money given to them, so it is credited the same as the cash.
              </span>
            </span>
          </label>

          {deductsTax && (
            <>
              <div className="mt-4 grid grid-cols-1 gap-x-5 gap-y-4 sm:grid-cols-2 max-w-xl">
                <div>
                  <label className="form-label" htmlFor="adv-tds-amount">
                    Tax Deducted<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <StepInput
                    id="adv-tds-amount"
                    className="form-input"
                    decimals
                    value={tdsAmount}
                    onValueChange={setTdsAmount}
                  />
                </div>
                <div>
                  <label className="form-label" htmlFor="adv-tds-section">
                    TDS Section<span className="ml-0.5 text-red-400">*</span>
                  </label>
                  <SmartSelect
                    id="adv-tds-section"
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
              <p className="form-help mt-3">
                Supplier credited ₹{money(settles || 0)} — ₹{money(Number.isFinite(value) ? value : 0)} paid,
                ₹{money(Number.isFinite(tds) ? tds : 0)} withheld as TDS.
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
              {notesFiles.length === 0 && (
                <span className="text-muted-foreground text-xs">
                  The bank advice, the counterfoil, the UTR screenshot — up to {MAX_FILES}.
                </span>
              )}
              {notesFiles.map((f, i) => (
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
            {notesFiles.length > 0 && (
              <span className="form-help">Sent once the advance is recorded.</span>
            )}
          </div>
        </Section>
      </FormFrame>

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
    </>
  )
}
