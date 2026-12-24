'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Eye, IndianRupee, Landmark, Loader2, Paperclip, ReceiptText, X } from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, ApiError, apiErrorMessage, currentUser, masterResource } from '@/lib/api'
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
import { oldBillAgeing, oldBillPaid, sameNumberText, type OldBill } from '@/components/purchase/PayOldBillDialog'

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
      /** The PO this receipt line came on: a Book GRN receipt has several (11 Dec 2026). */
      poLine?: { po?: { id: string; poNumber: string } | null } | null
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
    const po = l.grnLine?.poLine?.po ?? l.grnLine?.grn?.po
    if (po) seen.set(po.id, po.poNumber)
  }
  return [...seen].map(([id, label]) => ({ id, label }))
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.005

/** The same ceiling the API puts on any one document's files. */
const MAX_FILES = 5

/** The most bills one payment run may hold — the server's ceiling (bulkPaymentSchema). */
const MAX_BILLS = 100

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
  /**
   * Bills still unpaid from the old books (Supplier Old Bills Part B, 24 Dec
   * 2026), listed with the supplier's purchase bills and paid in the same run.
   * Empty until old bills are brought in — the window is then as it always was.
   */
  const [oldAll, setOldAll] = useState<OldBill[]>([])
  /** The ticked old bills, by number, and their Pay now as typed. */
  const [tickedOld, setTickedOld] = useState<Map<string, string>>(new Map())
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
  /** Preview, then Confirm & Save — the window every purchase form uses. */
  const preview = usePreviewConfirm()
  const sending = preview.busy
  /** The payment proof: sent once the payments exist, onto each of them. */
  const [files, setFiles] = useState<File[]>([])
  /** The supplier's address and GSTIN, for the voucher in the preview. */
  const [supplierFacts, setSupplierFacts] = useState<SupplierPaymentPayload['payment']['supplier'] | null>(null)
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

  // For the voucher only: if it fails, the preview prints the name without the address.
  useEffect(() => {
    setSupplierFacts(null)
    if (!supplierId) return
    let live = true
    api
      .get<{ data: SupplierPaymentPayload['payment']['supplier'] }>(`/masters/suppliers/${supplierId}`)
      .then((res) => live && setSupplierFacts(res.data))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [supplierId])

  useEffect(() => {
    let live = true
    api
      .get<{ data: PayableRow[]; oldBills?: OldBill[] }>('/purchase/payments/outstanding')
      .then((res) => {
        if (!live) return
        setAll(res.data ?? [])
        setOldAll(res.oldBills ?? [])
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the unpaid bills.'))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [])

  /*
   * The unpaid bills read again after a refusal (11 Dec 2026): a bill paid
   * elsewhere a moment ago shows what is owed now, without reopening the form
   * and losing what was typed. Ticks stay; a bill no longer owed drops off.
   */
  const reloadBills = async () => {
    try {
      const res = await api.get<{ data: PayableRow[]; oldBills?: OldBill[] }>('/purchase/payments/outstanding')
      const fresh = res.data ?? []
      setAll(fresh)
      const still = new Set(fresh.map((b) => b.id))
      setTicked((prev) => {
        const next = new Map([...prev].filter(([id]) => still.has(id)))
        return next.size === prev.size ? prev : next
      })
      // Old bills the same way: what is owed now, and an old bill no longer owed drops off.
      const freshOld = res.oldBills ?? []
      setOldAll(freshOld)
      const stillOld = new Set(freshOld.filter((o) => o.supplierId === supplierId).map((o) => o.billNo))
      setTickedOld((prev) => {
        const next = new Map([...prev].filter(([no]) => stillOld.has(no)))
        return next.size === prev.size ? prev : next
      })
    } catch {
      // The list as it was: the refusal itself is already on screen.
    }
  }

  // "Untick the bills before changing the supplier" goes once they are unticked.
  useEffect(() => {
    if (ticked.size + tickedOld.size === 0)
      setError((e) => (e?.startsWith('Untick the bills before changing the supplier') ? null : e))
  }, [ticked.size, tickedOld.size])

  /** Only suppliers something is owed to — on a purchase bill, or on an old bill only. */
  const suppliers = useMemo(() => {
    const seen = new Map<string, PayableRow['supplier']>()
    for (const b of all) seen.set(b.supplier.id, b.supplier)
    for (const o of oldAll) if (!seen.has(o.supplierId)) seen.set(o.supplierId, { id: o.supplierId, name: o.supplierName })
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [all, oldAll])
  const supplier = suppliers.find((s) => s.id === supplierId) ?? null

  /** This supplier's unpaid bills, oldest due first as the server sends them. */
  const theirs = useMemo(() => all.filter((b) => b.supplier.id === supplierId), [all, supplierId])
  /** This supplier's old bills, oldest first as the server sends them. */
  const theirsOld = useMemo(() => oldAll.filter((o) => o.supplierId === supplierId), [oldAll, supplierId])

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

  /** The old bills on screen: they have no order, receipt or supplier bill number, so any of those filters hides them. */
  const rowsOld = filterPo || filterGrn || filterBill ? [] : theirsOld
  /** The ones that can be ticked: never one that carries a purchase bill's number (paid from Accounts). */
  const shownOldPayable = rowsOld.filter((o) => !o.sameAsBill)

  const tickedBills = useMemo(() => theirs.filter((b) => ticked.has(b.id)), [theirs, ticked])
  const tickedOldBills = useMemo(() => theirsOld.filter((o) => tickedOld.has(o.billNo)), [theirsOld, tickedOld])
  const total =
    tickedBills.reduce((s, b) => s + (Number(ticked.get(b.id)) || 0), 0) +
    tickedOldBills.reduce((s, o) => s + (Number(tickedOld.get(o.billNo)) || 0), 0)
  /** Every bill this run pays: purchase bills and old bills. */
  const tickedCount = tickedBills.length + tickedOldBills.length
  const shownTicked = rows.filter((b) => ticked.has(b.id)).length
  const shownTickedOld = shownOldPayable.filter((o) => tickedOld.has(o.billNo)).length
  const shownCount = rows.length + shownOldPayable.length
  const allShownTicked = shownCount > 0 && shownTicked + shownTickedOld === shownCount

  /** What is wrong with a ticked bill's Pay now, or null. */
  const rowProblem = (billId: string): string | null => {
    const b = theirs.find((x) => x.id === billId)
    const typed = ticked.get(billId)
    if (!b || typed === undefined) return null
    const amount = Number(typed)
    if (!typed.trim() || !(amount > 0)) return 'Put the amount'
    // To the paisa, as the server checks (11 Dec 2026): 0.004 would have saved a ₹0.00 payment.
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return 'At most 2 decimals'
    if (amount > Number(b.balanceAmount) && !near(amount, Number(b.balanceAmount))) return 'More than is owed'
    return null
  }

  /** The same for a ticked old bill. */
  const oldRowProblem = (billNo: string): string | null => {
    const o = theirsOld.find((x) => x.billNo === billNo)
    const typed = tickedOld.get(billNo)
    if (!o || typed === undefined) return null
    const amount = Number(typed)
    if (!typed.trim() || !(amount > 0)) return 'Put the amount'
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-6) return 'At most 2 decimals'
    if (amount > o.owed && !near(amount, o.owed)) return 'More than is owed'
    return null
  }

  const tickOld = (o: OldBill, on: boolean) => {
    if (o.sameAsBill) return
    setTickedOld((prev) => {
      const next = new Map(prev)
      // Ticking starts at what is owed, as for a purchase bill.
      if (on) next.set(o.billNo, String(o.owed))
      else next.delete(o.billNo)
      return next
    })
  }
  const setPayNowOld = (billNo: string, value: string) => setTickedOld((prev) => new Map(prev).set(billNo, value))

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
    if (ticked.size + tickedOld.size > 0) {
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
    if (ticked.size + tickedOld.size === 0) setSupplierId('')
  }

  /** Ticks every bill shown, or unticks them all when they all are — old bills with them. */
  const selectAll = () => {
    setTicked((prev) => {
      const next = new Map(prev)
      if (allShownTicked) for (const b of rows) next.delete(b.id)
      else for (const b of rows) if (!next.has(b.id)) next.set(b.id, String(Number(b.balanceAmount)))
      return next
    })
    if (shownOldPayable.length)
      setTickedOld((prev) => {
        const next = new Map(prev)
        if (allShownTicked) for (const o of shownOldPayable) next.delete(o.billNo)
        else for (const o of shownOldPayable) if (!next.has(o.billNo)) next.set(o.billNo, String(o.owed))
        return next
      })
  }

  /** Everything that stops the payment, in plain words — the same rules the server applies. */
  const problems = useMemo(() => {
    const out: string[] = []
    if (tickedBills.length === 0 && tickedOldBills.length === 0) out.push('Tick at least one bill')
    // The server's own ceiling, said here rather than as its bare "Validation error".
    if (tickedBills.length > MAX_BILLS) out.push(`Pay at most ${MAX_BILLS} bills at a time — ${tickedBills.length} are ticked`)
    if (tickedOldBills.length > MAX_BILLS)
      out.push(`Pay at most ${MAX_BILLS} old bills at a time — ${tickedOldBills.length} are ticked`)
    for (const b of tickedBills) {
      const p = rowProblem(b.id)
      if (p) out.push(`${b.billNumber}: ${p}`)
    }
    for (const o of tickedOldBills) {
      const p = oldRowProblem(o.billNo)
      if (p) out.push(`Old bill ${o.billNo}: ${p}`)
    }
    if (!paymentDate) out.push('Put the date it was paid')
    else if (paymentDate > todayValue()) out.push('A payment cannot be dated in the future')
    else {
      for (const b of tickedBills)
        if (paymentDate < dayOf(b.billDate)) out.push(`${b.billNumber} is dated after this payment. Check the date.`)
      // An old bill's date is already the 'YYYY-MM-DD' a date box holds.
      for (const o of tickedOldBills)
        if (paymentDate < o.billDate) out.push(`Old bill ${o.billNo} is dated after this payment. Check the date.`)
    }
    if (NEEDS_REFERENCE.has(mode) && !referenceNo.trim()) out.push('Put the transaction reference in')
    if (isCheque && !chequeNo.trim()) out.push('Put the cheque number in')
    if (isCheque && !chequeDate) out.push('Put the date written on the cheque')
    if (!isCash && !bankAccountId) out.push('Say which account it was paid from')
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickedBills, ticked, tickedOldBills, tickedOld, paymentDate, mode, referenceNo, chequeNo, chequeDate, bankAccountId])
  const shownProblems = tried ? problems : []

  /** Preview & Confirm Payment: says what is missing, or shows the voucher (the PO / GRN / Book Bill preview). */
  const review = () => {
    setTried(true)
    if (problems.length) {
      jumpTo('book-pay-problems')
      return
    }
    setError(null)
    preview.open()
  }

  /** The proof, held until the payments exist: a file needs something to hang off (as on the Pay form). */
  const chooseFiles = (list: FileList | null) => {
    if (!list?.length) return
    const room = MAX_FILES - files.length
    const chosen = Array.from(list).slice(0, Math.max(0, room))
    if (chosen.length < list.length) setError(`Only ${MAX_FILES} files can go with one payment.`)
    setFiles((prev) => [...prev, ...chosen])
  }

  /** One file onto one payment: a link to send it to, the file, then the record (as the Pay form). */
  const uploadOne = async (file: File, paymentId: string) => {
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
   * The proof goes up once, onto the first bill's payment, and the server copies
   * it onto the run's other payments — every bill's payment carries it. The
   * payments are already recorded: a file that will not go is said, not hidden.
   */
  const attachFiles = async (paymentIds: string[]): Promise<string> => {
    if (!files.length || !paymentIds.length) return ''
    const [first, ...rest] = paymentIds
    const failed: string[] = []
    let why = ''
    for (const file of files) {
      try {
        await uploadOne(file, first)
      } catch (err) {
        failed.push(file.name)
        why ||= err instanceof ApiError ? err.message : ''
      }
    }
    if (rest.length && failed.length < files.length) {
      try {
        const copy = await api.post<{ fileFailures?: Array<{ name: string }> }>(
          `/purchase/payments/${first}/attachments/copy`,
          { paymentIds: rest }
        )
        for (const f of copy.fileFailures ?? []) if (!failed.includes(f.name)) failed.push(f.name)
      } catch {
        for (const f of files) if (!failed.includes(f.name)) failed.push(f.name)
      }
    }
    if (failed.length) {
      return ` ${failed.length === 1 ? 'This file' : 'These files'} did not attach: ${failed.join(', ')}${
        why ? ` (${why})` : ''
      } — add ${failed.length === 1 ? 'it' : 'them'} from Payment History.`
    }
    return ` ${files.length === 1 ? 'The file is' : 'The files are'} saved with each payment.`
  }

  /** Confirm & Save: every ticked bill paid, together — or none, with the server's reason. */
  const save = async () => {
    try {
      const res = await api.post<{ message?: string; data: Array<{ id: string }> }>('/purchase/payments/bulk', {
        warehouseId: warehouseId || null,
        bankAccountId: bankAccountId || null,
        paymentDate,
        mode,
        referenceNo: referenceNo.trim() || null,
        chequeNo: isCheque ? chequeNo.trim() : null,
        chequeDate: isCheque ? chequeDate : null,
        notes: notes.trim() || null,
        bills: tickedBills.map((b) => ({ billId: b.id, amount: Number(ticked.get(b.id)) })),
        // Old bills (Part B) only when one is ticked, with the supplier they are owed to — nothing
        // else names whose they are when no purchase bill is ticked. Without them the request is as before.
        ...(tickedOldBills.length
          ? {
              supplierId,
              oldBills: tickedOldBills.map((o) => ({ billNo: o.billNo, amount: Number(tickedOld.get(o.billNo)) })),
            }
          : {}),
      })
      const fileNote = await attachFiles((res.data ?? []).map((p) => p.id))
      onSaved(`${res.message ?? `${tickedCount} payments recorded.`}${fileNote}`)
    } catch (err) {
      // A refusal (4xx) or our timeout (nothing saved) can be shown as said. Anything else —
      // the connection dropping, the server failing — may have come after the save.
      const known = err instanceof ApiError && (err.status < 500 || err.code === 'TIMEOUT')
      // The server's own reasons, field by field, rather than a bare "Validation error".
      setError(
        known
          ? apiErrorMessage(err)
          : 'Could not be sure the payments were saved — check Payment History before trying again.'
      )
      jumpTo('book-pay-error')
      void reloadBills()
    }
  }

  /**
   * The voucher as it will print — the same sheet the Pay form previews, one
   * row per bill. The numbers are the series' to give when Confirm & Save
   * records the payments, one per bill.
   */
  const buildPreview = (header: PrintHeader): SupplierPaymentPayload => {
    const account = accounts.find((a) => a.id === bankAccountId) ?? null
    const place = warehouses.find((w) => w.id === warehouseId) ?? null
    const me = currentUser() as { name?: string } | null
    return {
      ...header,
      amountInWords: amountInWords(Math.round(total * 100) / 100),
      payment: {
        paymentNumber: PREVIEW_NUMBER,
        paymentDate,
        amount: Math.round(total * 100) / 100,
        tdsAmount: 0,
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
        bills: [
          ...tickedBills.map((b) => ({
            billNumber: b.billNumber,
            supplierInvoiceNo: b.supplierInvoiceNo ?? null,
            billDate: b.billDate,
            totalAmount: b.totalAmount,
            balanceBefore: b.balanceAmount,
            amount: Number(ticked.get(b.id)),
          })),
          ...tickedOldBills.map((o) => ({
            billNumber: `Old bill ${o.billNo}`,
            supplierInvoiceNo: null,
            billDate: o.billDate,
            totalAmount: o.billAmount,
            balanceBefore: o.owed,
            amount: Number(tickedOld.get(o.billNo)),
          })),
        ],
        createdBy: me?.name ? { name: me.name } : null,
      },
    }
  }

  const afterText = (b: PayableRow) => {
    const typed = ticked.get(b.id)
    if (typed === undefined) return '—'
    const problem = rowProblem(b.id)
    if (problem) return problem
    const left = Number(b.balanceAmount) - Number(typed)
    return near(left, 0) ? 'Fully paid' : `Partly paid · ₹${money(left)} left`
  }

  const afterTextOld = (o: OldBill) => {
    const typed = tickedOld.get(o.billNo)
    if (typed === undefined) return '—'
    const problem = oldRowProblem(o.billNo)
    if (problem) return problem
    const left = o.owed - Number(typed)
    return near(left, 0) ? 'Fully paid' : `Partly paid · Balance ₹${money(left)}`
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div
        className="glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="book-pay-title"
      >
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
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
            {/* Preview & Confirm Payment is at the bottom, beside the total (owner, 10 Dec 2026). */}
            <button type="button" onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="sheet-body flex-1 space-y-4 overflow-y-auto px-5 py-4">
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
                        ticked.size + tickedOld.size > 0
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
                      className="form-input h-9 text-sm"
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
                        <SmartSelect className="form-input h-9 text-sm" value={filterPo} onChange={(e) => setFilterPo(e.target.value)}>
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
                        <SmartSelect className="form-input h-9 text-sm" value={filterGrn} onChange={(e) => setFilterGrn(e.target.value)}>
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
                        <SmartSelect className="form-input h-9 text-sm" value={filterBill} onChange={(e) => setFilterBill(e.target.value)}>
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
                    {/* Counted with the old bills once the supplier has any; the same figures as before when not. */}
                    <p className="text-muted-foreground mt-2 text-[11px] tabular-nums">
                      Showing {rows.length + rowsOld.length} of {theirs.length + theirsOld.length}{' '}
                      {theirs.length + theirsOld.length === 1 ? 'bill' : 'bills'} ·{' '}
                      <span className={ticked.size + tickedOld.size ? 'text-foreground font-medium' : ''}>
                        {ticked.size + tickedOld.size} ticked
                      </span>
                      {ticked.size + tickedOld.size > shownTicked + shownTickedOld && (
                        <span className="warn-text font-medium">
                          {' '}
                          ({ticked.size + tickedOld.size - shownTicked - shownTickedOld} hidden by the filters — still being
                          paid)
                        </span>
                      )}
                    </p>
                    <div className="border-border bg-card mt-1 max-h-[50vh] overflow-auto rounded-lg border">
                      <table className="sheet-table w-full min-w-[1080px] border-collapse text-xs">
                        <thead className="sticky top-0 z-10">
                          <tr className="bg-secondary">
                            <th className="bg-secondary border-border text-muted-foreground w-14 border-b px-2 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider">
                              <label className="flex cursor-pointer items-center gap-1" title={allShownTicked ? 'Untick every bill shown' : 'Tick every bill shown'}>
                                <input
                                  type="checkbox"
                                  className="accent-primary size-3.5"
                                  checked={allShownTicked}
                                  ref={(el) => {
                                    if (el) el.indeterminate = shownTicked + shownTickedOld > 0 && !allShownTicked
                                  }}
                                  disabled={shownCount === 0}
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
                          {rows.length === 0 && rowsOld.length === 0 ? (
                            <tr>
                              <td colSpan={12} className="text-muted-foreground px-2 py-6 text-center text-xs">
                                Nothing matches those filters. Change one, or press Clear filters.
                              </td>
                            </tr>
                          ) : (
                            <>
                            {rows.map((b, n) => {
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
                            })}
                            {/* The supplier's old bills (Part B), after their purchase bills. One that carries a
                              purchase bill's number is shown, with the reason, but cannot be ticked. */}
                            {rowsOld.map((o, i) => {
                              const on = tickedOld.has(o.billNo)
                              const problem = on ? oldRowProblem(o.billNo) : null
                              const why = sameNumberText(o)
                              const { daysOverdue } = oldBillAgeing(o)
                              return (
                                <tr
                                  key={`old-${o.billNo}`}
                                  onClick={() => tickOld(o, !on)}
                                  className={`border-border/50 border-b last:border-0 ${why ? '' : 'cursor-pointer'} ${
                                    on ? 'bg-primary/5' : (rows.length + i) % 2 === 1 ? 'zebra-row' : ''
                                  }`}
                                >
                                  <td className="px-2 py-1.5">
                                    <input
                                      type="checkbox"
                                      className="accent-primary size-3.5 align-middle"
                                      checked={on}
                                      disabled={Boolean(why)}
                                      onChange={() => tickOld(o, !on)}
                                      onClick={(e) => e.stopPropagation()}
                                      aria-label={`Pay old bill ${o.billNo}`}
                                    />
                                  </td>
                                  <td className="text-foreground px-2 py-1.5">
                                    <span className="whitespace-nowrap font-mono">{o.billNo}</span>
                                    <span className="badge-purple ml-1.5 whitespace-nowrap align-middle text-[10px]">Old Bill</span>
                                    {why && <span className="warn-text mt-0.5 block text-[10px] leading-snug">{why}</span>}
                                  </td>
                                  <td className="text-muted-foreground px-2 py-1.5 font-mono">—</td>
                                  <td className="text-muted-foreground px-2 py-1.5 font-mono">—</td>
                                  <td className="text-muted-foreground px-2 py-1.5 font-mono">—</td>
                                  <td className="text-muted-foreground whitespace-nowrap px-2 py-1.5">{formatDate(o.billDate)}</td>
                                  <td className="whitespace-nowrap px-2 py-1.5">
                                    {o.dueDate ? formatDate(o.dueDate) : 'No terms'}
                                    {daysOverdue > 0 && <span className="warn-text block text-[10px]">{daysOverdue} days overdue</span>}
                                  </td>
                                  <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">₹{money(o.billAmount)}</td>
                                  {/* "—" for one with a purchase bill's number: the books' sum counts both (Ruling T4c). */}
                                  <td className="text-muted-foreground px-2 py-1.5 text-right tabular-nums">
                                    {why ? '—' : `₹${money(oldBillPaid(o))}`}
                                  </td>
                                  <td className="text-foreground px-2 py-1.5 text-right font-medium tabular-nums">
                                    {why ? <span className="text-muted-foreground">—</span> : `₹${money(o.owed)}`}
                                  </td>
                                  <td className="w-32 px-2 py-1" onClick={(e) => e.stopPropagation()}>
                                    <StepInput
                                      value={on ? tickedOld.get(o.billNo) ?? '' : ''}
                                      onValueChange={(v) => setPayNowOld(o.billNo, v)}
                                      decimals
                                      disabled={!on}
                                      aria-label={`Pay now on old bill ${o.billNo}`}
                                      aria-invalid={problem ? true : undefined}
                                      className={`form-input h-7 text-right tabular-nums ${problem ? 'border-red-500/60' : ''}`}
                                    />
                                  </td>
                                  <td
                                    className={`whitespace-nowrap px-2 py-1.5 ${
                                      problem ? 'font-medium text-red-500' : on ? 'text-foreground' : 'text-muted-foreground'
                                    }`}
                                  >
                                    {afterTextOld(o)}
                                  </td>
                                </tr>
                              )
                            })}
                            </>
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
                      maxLength={40}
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
                  maxLength={60}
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
                <input id="book-pay-notes" className="form-input" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
              {/* Payment proof, optional (owner, 10 Dec 2026): sent only after Confirm & Save, onto every bill's payment. */}
              <div className="sm:col-span-2 lg:col-span-4">
                <span className="form-label">Attachment</span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="btn-secondary cursor-pointer text-xs">
                    <Paperclip size={14} />
                    Attach
                    <input
                      id="book-pay-files"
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
                      Payment proof — the bank advice, cheque copy or UTR screenshot. Optional, up to {MAX_FILES}.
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
                {files.length > 0 && (
                  <span className="form-help">Saved with each bill&apos;s payment once you confirm.</span>
                )}
              </div>
            </div>
          </Section>
        </div>

        {/* The total and the buttons, always in view at the bottom (owner, 10 Dec 2026). Ctrl+S presses Preview. */}
        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-5 py-3.5">
          <div className="flex items-baseline gap-3">
            <span className="text-muted-foreground text-sm">Total payment</span>
            <span className="text-foreground text-lg font-semibold tabular-nums">
              {tickedCount} {tickedCount === 1 ? 'bill' : 'bills'} · ₹{money(total)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={sending}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={review}
              disabled={sending}
              data-hotkey="save"
              aria-keyshortcuts="Control+S Meta+S"
            >
              {sending ? <Loader2 size={15} className="animate-spin" /> : <Eye size={15} />}
              Preview & Confirm Payment
            </button>
          </div>
        </div>
      </div>

      {/* The same preview as PO, GRN and Book Bill: the voucher as it will print, over the form, which stays
        as typed behind it. Back to Edit returns to every field; Confirm & Save runs the save above once. */}
      <PreviewConfirmDialog
        preview={preview}
        docName="Supplier Payment"
        docType="SPAY"
        actionNote={
          <>
            Saves one payment per bill — {tickedCount} {tickedCount === 1 ? 'payment' : 'payments'}, numbered
            when you save.
            {files.length > 0 && <> Attached to each: {files.map((f) => f.name).join(', ')}.</>}
          </>
        }
        onConfirm={() => save()}
      >
        {(header) => <SupplierPaymentDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
