'use client'

import { lockBodyScroll } from '@/lib/scrollLock'
import { ChargeTaxDetails, taxOverridePayload } from '../purchase/ChargeTaxDetails'
import { chargeConfigOf, savedChargeConfig, type ChargeMasterConfig, type ChargeTaxSnapshot } from '@ld-erp/shared'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  Calculator,
  CalendarDays,
  FileText,
  Hash,
  Info,
  Loader2,
  MapPin,
  Package,
  Plus,
  Receipt,
  ReceiptText,
  StickyNote,
  Trash2,
  Truck,
  X,
} from 'lucide-react'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { GST_STATES } from '@/lib/gstStates'
import { formatDate, formatRupees } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { amountInWords, foldChargesIntoHsn, invoiceLineDescription, priceSaleCharge, type ChargeRow, type ChargeTaxTreatment } from '@ld-erp/shared'
import { chargeNote } from './SaleCharges'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { lineDetails } from './OrderLinesView'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { SalesInvoiceDocument, type SalesInvoicePrint } from '@/components/print/docs/SalesInvoiceDocument'

interface Prepared {
  challan: {
    id: string
    dcNumber: string
    dcDate: string
    deliveryAddress: string | null
    transporter: string | null
    vehicleNumber: string | null
    lrNumber: string | null
    eWayBillNumber: string | null
    cartons: number | null
  }
  order: {
    id: string
    soNumber: string
    orderDate: string
    customerPORef: string | null
    customerPODate: string | null
    isJobWork: boolean
    placeOfSupplyCode: string | null
    placeOfSupplyState: string | null
    billingAddress: string | null
    deliveryAddress: string | null
    terms: string | null
    subtotal: number
    discountAmount: number
    brokeragePercent: number | null
  }
  customer: { id: string; name: string; gstin: string | null; creditDays: number; billingAddress: string }
  /** Who takes the goods, from the customer's shipping details: changed here when another party does. */
  consignee?: { name: string; gstin: string | null; state: string | null; stateCode: string | null; address: string | null }
  /** The cartons on the challan, or null. */
  packages?: { cartons: number | null }
  isIntraState: boolean | null
  placeOfSupplyProblem: string | null
  /** What the invoice prints beyond the form, for the preview before it is saved. */
  print?: {
    placeOfSupplyCode: string | null
    placeOfSupplyState: string | null
    brand: { name: string; type: string } | null
    broker: string | null
    customer: {
      phone: string | null
      billingState: string | null
      billingStateCode: string | null
      shippingGstin: string | null
      shippingState: string | null
      shippingStateCode: string | null
    }
  }
  lines: Array<{
    soLineId: string
    /** The unit the challan line went in. */
    uom?: string | null
    /** The unit is not itself a count of pieces (mtr, kg), so the pieces are asked for beside it. */
    needsPcs?: boolean
    item: { id: string; code: string; name: string; color: string | null; hsnCode: string | null } | null
    styleCode: string | null
    color: string | null
    gender: string | null
    fabric: string | null
    printName: string | null
    description: string | null
    hsnCode: string | null
    taxExempt: boolean
    /** "B" for B-grade pieces, billed at the order line's B-grade rate. */
    grade?: string
    qty: number
    unitPrice: number
    discount: number
    gstRate: number
    sizes: Array<{ code: string; qty: number }>
  }>
  /** What of the order's charges is still to bill, each with how the order priced it. */
  charges: Array<{ inputAmount?: number; amountMode?: 'FIXED' | 'PERCENT'; sourceChargeId?: string; taxSnapshot?: ChargeTaxSnapshot | null; chargeTypeId: string; name: string; amount: number; gstRate: number; taxTreatment?: ChargeTaxTreatment }>
  otherCharges: number
  defaults: { invoiceDate: string; dueDate: string }
  /** India dates: today, and the year's last invoice, which a new one may not be dated before. */
  dateRange?: { today: string; yearStart: string; lastInvoice: { invoiceNumber: string; day: string } | null }
  /** A job-work order that bills our own trims separately: their cost, what is billed, what is left to bill. */
  ownMaterial?: {
    cost: number
    /** Added to our cost (%), as the order agreed; 0 bills at cost. */
    markupPct?: number
    billed: number
    toBill: number
    lines: Array<{ item: { name: string; uom: string | null }; qty: number; value: number }>
    /** The order says whose material it is (31 Dec 2026): the charge is added by itself, still editable. */
    auto?: boolean
  } | null
}

interface ChargeTypeOption extends ChargeMasterConfig {
  id: string
  name: string
  defaultGstRate: string | number
  isActive: boolean
  applyOnSale: boolean
  taxTreatment?: ChargeTaxTreatment
  followsGoodsRate?: boolean
}

interface ChargeDraft {
  sourceChargeId?: string
  config?: ChargeTaxSnapshot
  taxOverride?: ChargeTaxSnapshot
  amountMode?: 'FIXED' | 'PERCENT'
  key: string
  chargeTypeId: string
  amount: string
  gstRate: string
  /** Bills our own trims used on a job-work order that bills them separately. */
  ownMaterial?: boolean
  /**
   * How GST sits on the figure: the order's, for a charge the order
   * carries; else the charge type's own. Not changed here, so the
   * invoice bills a charge the way its order priced it.
   */
  treatment?: ChargeTaxTreatment
}

let chargeKey = 0
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : '')
const round2 = (n: number) => Math.round(n * 100) / 100
const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const pcs = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
/** The value above which goods need an e-way bill to travel. Shown, not enforced. */
const EWAY_LIMIT = 50_000
/** The states as the order's place-of-supply picker lists them: "27 · Maharashtra", by name. */
const STATES = Object.entries(GST_STATES).sort((a, b) => a[1].localeCompare(b[1]))
/** A state's code from its name, for one saved without its code. */
const codeOfState = (name: string | null | undefined) => {
  const n = (name ?? '').trim().toLowerCase()
  return n ? (STATES.find(([, s]) => s.toLowerCase() === n)?.[0] ?? '') : ''
}
/** The same shape the server takes: two digits for the state, then 13 letters and digits. */
const GSTIN_SHAPE = /^[0-9]{2}[A-Z0-9]{13}$/
/** A line by its order line and grade, as the server matches the pieces typed for it. */
const lineKey = (l: { soLineId: string; grade?: string }) => `${l.soLineId}|${l.grade ?? 'A'}`
/** A whole-number box's figure, or null when left empty. */
const wholeOrNull = (v: string) => (v.trim() === '' ? null : Math.max(0, Math.floor(Number(v) || 0)))

function Field({
  label,
  icon: Icon,
  htmlFor,
  className = '',
  children,
}: {
  label: string
  icon?: React.ElementType
  htmlFor?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={`min-w-0 ${className}`}>
      <label className="form-label" htmlFor={htmlFor}>
        {label}
      </label>
      {Icon ? (
        <div className="relative">
          <Icon size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2" />
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  )
}

function TotalRow({ label, value, quiet = false }: { label: string; value: string; quiet?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={`tabular-nums ${quiet ? 'text-muted-foreground' : 'text-foreground'}`}>{value}</span>
    </div>
  )
}

/**
 * The tax invoice for one dispatched challan.
 *
 * Laid out like the other Sales forms. Nothing on the lines is typed: the
 * pieces are what the challan sent, and the rate, discount and GST rate are
 * what the order agreed — to bill at another rate, amend the order first.
 * The order's discount on the whole bill is shared out by this invoice's
 * share of the goods. What is typed is what an invoice carries beyond the
 * goods: its dates, the addresses, the consignee (who takes the goods, apart
 * from the buyer billed), the transport and e-way bill, the packages, the
 * pieces a line in metres or kilos went in, the charges (offered as whatever
 * of the order's no earlier invoice billed), other charges, notes and terms.
 *
 * An invoice is final when saved — there is no draft. A wrong one is
 * cancelled from the list, with a reason, and the challan billed again. So
 * Save shows the invoice as it will print first (15 Dec 2026), and only
 * Confirm & Save there writes it.
 */
export function SalesInvoiceDialog({
  dcId,
  onClose,
  onSaved,
}: {
  /** The challan to bill; null keeps the form closed. */
  dcId: string | null
  onClose: () => void
  onSaved: (message: string, invoiceId: string) => void
}) {
  const open = !!dcId
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const [prep, setPrep] = useState<Prepared | null>(null)
  const [chargeTypes, setChargeTypes] = useState<ChargeTypeOption[]>([])
  const [loading, setLoading] = useState(false)
  const [invoiceDate, setInvoiceDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [billingAddress, setBillingAddress] = useState('')
  const [shippingAddress, setShippingAddress] = useState('')
  const [transporter, setTransporter] = useState('')
  const [vehicleNumber, setVehicleNumber] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [eWayBillNumber, setEWayBillNumber] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [lrDate, setLrDate] = useState('')
  // The consignee, kept apart from the buyer billed; the "Ship to" box is its address.
  const [shipToName, setShipToName] = useState('')
  const [shipToGstin, setShipToGstin] = useState('')
  const [shipToState, setShipToState] = useState('')
  const [shipToStateCode, setShipToStateCode] = useState('')
  const [bales, setBales] = useState('')
  const [rolls, setRolls] = useState('')
  const [cartons, setCartons] = useState('')
  /** Pieces typed beside a quantity in metres or kilos, by lineKey. */
  const [linePcs, setLinePcs] = useState<Record<string, string>>({})
  /** Save was pressed, or the GSTIN box was left: its problem shows from then on. */
  const [gstinChecked, setGstinChecked] = useState(false)
  const gstinRef = useRef<HTMLInputElement>(null)
  const [charges, setCharges] = useState<ChargeDraft[]>([])
  const [otherCharges, setOtherCharges] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preview = usePreviewConfirm()

  // Escape closes this window only — not the ones behind it.
  useEscape(() => {
    if (!saving) onClose()
  }, open)
  useEffect(() => {
    if (!open) return
    return lockBodyScroll()
  }, [open])
  // Tab goes round inside the form, and focus goes back to the button that opened it.
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open)

  useEffect(() => {
    if (!dcId) return
    let alive = true
    setError(null)
    setPrep(null)
    setLoading(true)
    void (async () => {
      try {
        const [p, ct] = await Promise.all([
          api.get<{ data: Prepared }>(`/sales/invoices/prepare?dcId=${dcId}`),
          fetchEveryPage<ChargeTypeOption>((pg) => `/masters/charge-types?limit=200&page=${pg}`).catch(() => ({
            rows: [] as ChargeTypeOption[],
          })),
        ])
        if (!alive) return
        const d = p.data
        setPrep(d)
        const types = ct.rows.filter((x) => x.isActive && x.applyOnSale).sort((a, b) => a.name.localeCompare(b.name))
        setChargeTypes(types)
        setInvoiceDate(d.dateRange?.today ?? day(d.defaults.invoiceDate))
        setDueDate(day(d.defaults.dueDate))
        setBillingAddress(d.order.billingAddress || d.customer.billingAddress)
        // The consignee's address: where the challan or order sent it, else the customer's shipping address.
        setShippingAddress(d.challan.deliveryAddress || d.order.deliveryAddress || d.consignee?.address || '')
        setTransporter(d.challan.transporter ?? '')
        setVehicleNumber(d.challan.vehicleNumber ?? '')
        setLrNumber(d.challan.lrNumber ?? '')
        setEWayBillNumber(d.challan.eWayBillNumber ?? '')
        setEWayBillDate('')
        setLrDate('')
        // The consignee starts as the customer's shipping details; its state's name follows its code.
        const c = d.consignee
        const code = c?.stateCode || codeOfState(c?.state)
        setShipToName(c?.name ?? d.customer.name)
        setShipToGstin(c?.gstin ?? '')
        setShipToStateCode(code)
        setShipToState(code ? (GST_STATES[code] ?? c?.state ?? '') : (c?.state ?? ''))
        setGstinChecked(false)
        setBales('')
        setRolls('')
        setCartons(d.packages?.cartons != null ? String(d.packages.cartons) : '')
        setLinePcs({})
        setCharges(
          d.charges.map((c): ChargeDraft => ({
            key: `c${++chargeKey}`,
            chargeTypeId: c.chargeTypeId,
            amount: String(c.inputAmount ?? c.amount),
            gstRate: String(c.gstRate),
            treatment: c.taxTreatment,
            sourceChargeId: c.sourceChargeId, config: savedChargeConfig(c), amountMode: c.amountMode ?? 'FIXED',
          })).concat(
            // Our material the order bills (Mixed, or billed separately as chosen): on the invoice already, at cost
            // plus the order's markup, under a material charge when there is one. Still editable, or taken off.
            d.ownMaterial?.auto && d.ownMaterial.toBill > 0.005 && types.length > 0
              ? [
                  {
                    key: `c${++chargeKey}`,
                    chargeTypeId: types.find((t) => /material|trim/i.test(t.name) && !d.charges.some((c) => c.chargeTypeId === t.id))?.id ?? '',
                    amount: String(d.ownMaterial.toBill),
                    gstRate: '',
                    ownMaterial: true,
                  } as ChargeDraft,
                ]
              : []
          )
        )
        setOtherCharges(d.otherCharges > 0 ? String(d.otherCharges) : '')
        setNotes('')
        setTerms(d.order.terms ?? '')
      } catch (err) {
        if (alive) setError(err instanceof ApiError ? err.message : 'Could not open the challan.')
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [dcId])

  /** A due date that follows the invoice date by the customer's credit days. */
  const pickInvoiceDate = (v: string) => {
    setInvoiceDate(v)
    if (prep && v) {
      const d = new Date(v)
      d.setDate(d.getDate() + (prep.customer.creditDays ?? 0))
      setDueDate(d.toISOString().slice(0, 10))
    }
  }

  const chargeTypeById = useMemo(() => new Map(chargeTypes.map((c) => [c.id, c])), [chargeTypes])

  // ── The same sums the server does; the server's are the record ─────────
  const totals = useMemo(() => {
    if (!prep) return null
    const intra = prep.isIntraState
    const split = (tax: number) =>
      intra ? { cgst: round2(tax / 2), sgst: round2(tax / 2), igst: 0 } : { cgst: 0, sgst: 0, igst: round2(tax) }
    const gross = prep.lines.map((l) => round2(l.qty * l.unitPrice * (1 - l.discount / 100)))
    const subtotal = round2(gross.reduce((s, n) => s + n, 0))
    const discount =
      prep.order.subtotal > 0 ? round2(Math.min(subtotal, (prep.order.discountAmount * subtotal) / prep.order.subtotal)) : 0
    const taxable = round2(subtotal - discount)
    const factor = subtotal > 0 ? taxable / subtotal : 1
    // The rounding's leftover paisa goes on the biggest line, as the server does.
    const values = gross.map((g) => round2(g * factor))
    const drift = round2(taxable - values.reduce((s, v) => s + v, 0))
    if (drift !== 0) {
      const biggest = values.indexOf(Math.max(...values))
      values[biggest] = round2(values[biggest] + drift)
    }
    const lines = prep.lines.map((l, i) => {
      const value = values[i]
      const t = split((value * l.gstRate) / 100)
      return { ...l, gross: gross[i], value, tax: t.cgst + t.sgst + t.igst, ...t }
    })
    // Each charge priced by the shared sales engine, as the server stores it:
    // at the goods' rate (a share per rate they carry) unless its type has
    // its own, its GST included in the figure, added on top, or none.
    const goods = lines.map((l) => ({ taxable: l.value, gstRate: l.gstRate }))
    const chargeRows = charges.map((c) => {
      const type = chargeTypeById.get(c.chargeTypeId)
      const amount = Number(c.amount) || 0
      // Our own trims are goods of their own, at their own rate, GST added on top like a goods line.
      const base = c.taxOverride ?? c.config ?? chargeConfigOf(type ?? { name: 'Charge', defaultGstRate: 0 }, 'sales')
      const config: ChargeTaxSnapshot = { ...base, amountMode: c.amountMode ?? 'FIXED', inputAmount: amount,
        ...(c.ownMaterial ? { followsGoodsRate: false, treatment: 'EXCLUSIVE' as const } : {}) }
      const treatment = config.treatment
      const p = priceSaleCharge(
        { key: c.key, amount, treatment, followsGoodsRate: config.followsGoodsRate, ownRate: config.ownRate, amountMode: config.amountMode, gstApplicable: config.gstApplicable, taxCategory: config.taxCategory }, goods, !!intra)
      return { ...c, config, type, value: amount, treatment, priced: p, rateText: p.rateText, net: p.net, cgst: p.cgst, sgst: p.sgst, igst: p.igst }
    })
    const live = chargeRows.filter((c) => (c.type || c.sourceChargeId) && c.value > 0)
    // What the charges add before their GST: each one's value without GST.
    const chargeTotal = round2(live.reduce((s, c) => s + c.net, 0))
    const sum = (k: 'cgst' | 'sgst' | 'igst') =>
      round2(lines.reduce((s, l) => s + l[k], 0) + live.reduce((s, c) => s + c[k], 0))
    const cgst = sum('cgst')
    const sgst = sum('sgst')
    const igst = sum('igst')
    const other = round2(Number(otherCharges) || 0)
    const before = taxable + chargeTotal + cgst + sgst + igst + other
    const total = Math.round(before)
    // What went, unit by unit and never added across units: "60 pcs · 238.17 mtr".
    const byUnit = new Map<string, number>()
    for (const l of prep.lines) {
      const unit = l.needsPcs && l.uom ? l.uom : 'pcs'
      byUnit.set(unit, round2((byUnit.get(unit) ?? 0) + l.qty))
    }
    return {
      lines,
      subtotal,
      discount,
      taxable,
      chargeRows,
      chargeTotal,
      cgst,
      sgst,
      igst,
      other,
      roundOff: round2(total - before),
      total,
      quantity: [...byUnit].map(([unit, qty]) => `${pcs(qty)} ${unit}`).join(' · '),
    }
  }, [prep, charges, chargeTypeById, otherCharges])

  const chargeNoType = totals?.chargeRows.find((c) => !c.type && !c.sourceChargeId && c.value > 0)
  // The server checks the same; an earlier year's date is left to it, as that year has its own series.
  const range = prep?.dateRange
  const todayIn = range?.today
  const last = range?.lastInvoice
  const beforeLast =
    range && last && invoiceDate && invoiceDate >= range.yearStart && invoiceDate < last.day
      ? `${last.invoiceNumber} is dated ${formatDate(last.day)}, and invoice numbers run in date order. Date this one ${formatDate(last.day)} or later.`
      : null
  const blocker = !prep
    ? null
    : prep.placeOfSupplyProblem
      ? prep.placeOfSupplyProblem
      : !invoiceDate
        ? 'Give the invoice a date.'
        : todayIn && invoiceDate > todayIn
          ? 'An invoice cannot be dated in the future.'
          : beforeLast
            ? beforeLast
            : dueDate && dueDate < invoiceDate
              ? 'The due date cannot be before the invoice date.'
              : chargeNoType
                ? 'Pick which charge the amount in the totals is for.'
                : null

  // The consignee's GSTIN, checked as the server will. Save stays pressable:
  // pressing it shows the problem under the box and goes there.
  const gstin = shipToGstin.trim().toUpperCase()
  const stateWords = (code: string) => `${GST_STATES[code] ?? 'state'} (${code})`
  const gstinProblem = !gstin
    ? null
    : !GSTIN_SHAPE.test(gstin)
      ? `A GSTIN is 15 characters, starting with the state code${gstin.length !== 15 ? ` (${gstin.length} typed)` : ''}. Leave it empty if there is none.`
      : shipToStateCode && gstin.slice(0, 2) !== shipToStateCode
        ? `This GSTIN is from ${stateWords(gstin.slice(0, 2))}, not ${stateWords(shipToStateCode)}. Pick the state it is from.`
        : null
  const showGstinProblem = gstinChecked && !!gstinProblem
  const totalPackages = (Number(bales) || 0) + (Number(rolls) || 0) + (Number(cartons) || 0)

  /** Save: the form's checks, then the invoice as it will print; Confirm & Save there runs `save`. */
  const attempt = () => {
    if (!prep || !totals || blocker) return
    if (gstinProblem) {
      setGstinChecked(true)
      gstinRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      gstinRef.current?.focus({ preventScroll: true })
      return
    }
    setError(null)
    preview.open()
  }

  /**
   * The invoice as the print page will draw it, from the form as it stands:
   * the same figures the server saves (the sums above are its own), the
   * charges a row a rate as an invoice keeps them, and "Assigned on save"
   * where the number goes.
   */
  const buildPreview = (header: PrintHeader): SalesInvoicePrint => {
    if (!prep || !totals) throw new Error('The invoice is still loading.')
    const t = totals
    const pr = prep.print
    const placeOfSupplyCode = pr?.placeOfSupplyCode ?? prep.order.placeOfSupplyCode
    const live = t.chargeRows.filter((c) => (c.type || c.sourceChargeId) && c.value > 0)
    const charges = live.flatMap((c) => {
      const name = c.config.name || c.type?.name || 'Charge'
      const p = c.priced
      const rows = p.parts.length > 1 ? p.parts : [{ amount: p.amount, net: p.net, gstRate: p.gstRate, cgst: p.cgst, sgst: p.sgst, igst: p.igst }]
      return rows.map((part, i) => ({
        id: `${c.key}-${i}`,
        taxSnapshot: { ...c.config, parts: p.parts },
        amount: String(part.amount),
        netAmount: String(part.net),
        taxTreatment: p.treatment,
        gstRate: String(part.gstRate),
        cgst: String(part.cgst),
        sgst: String(part.sgst),
        igst: String(part.igst),
        chargeType: { name },
      }))
    })
    const chargeRows: ChargeRow[] = charges.map((c) => ({
      taxSnapshot: c.taxSnapshot,
      name: c.chargeType.name,
      gstRate: Number(c.gstRate),
      netAmount: Number(c.netAmount),
      treatment: c.taxTreatment,
      cgst: Number(c.cgst),
      sgst: Number(c.sgst),
      igst: Number(c.igst),
    }))
    const hsnSummary = foldChargesIntoHsn(
      t.lines.map((l) => ({ hsnCode: l.hsnCode, gstRate: l.gstRate, taxable: l.value, cgst: l.cgst, sgst: l.sgst, igst: l.igst })),
      chargeRows,
    ).map(({ charge: _charge, ...r }) => ({ ...r, taxable: round2(r.taxable), cgst: round2(r.cgst), sgst: round2(r.sgst), igst: round2(r.igst) }))
    const me = currentUser() as { name?: string } | null
    const pcsOf = (l: Prepared['lines'][number]) => {
      const typed = (linePcs[lineKey(l)] ?? '').trim()
      return l.needsPcs && typed !== '' ? String(Number(typed) || 0) : null
    }
    return {
      ...header,
      brand: pr?.brand ?? null,
      taxMode: t.igst > 0 ? 'IGST' : t.cgst > 0 ? 'CGST_SGST' : 'NONE',
      placeOfSupplyState: placeOfSupplyCode ? (GST_STATES[placeOfSupplyCode] ?? null) : null,
      totalInWords: amountInWords(t.total),
      taxInWords: amountInWords(round2(t.cgst + t.sgst + t.igst)),
      hsnSummary,
      invoice: {
        invoiceNumber: PREVIEW_NUMBER,
        invoiceDate,
        // Left empty, the invoice falls due after the customer's credit days; its terms are the order's.
        dueDate: dueDate || new Date(Date.parse(invoiceDate) + (prep.customer.creditDays ?? 0) * 86_400_000).toISOString(),
        status: 'UNPAID',
        placeOfSupplyCode,
        // What the server keeps when a box is left empty: the order's, the challan's.
        billingAddress: billingAddress.trim() || prep.order.billingAddress || null,
        shippingAddress: shippingAddress.trim() || prep.challan.deliveryAddress || prep.order.deliveryAddress || null,
        transporter: transporter.trim() || prep.challan.transporter || null,
        vehicleNumber: vehicleNumber.trim().toUpperCase() || prep.challan.vehicleNumber || null,
        lrNumber: lrNumber.trim() || prep.challan.lrNumber || null,
        eWayBillNumber: eWayBillNumber.trim() || prep.challan.eWayBillNumber || null,
        eWayBillDate: eWayBillDate || null,
        lrDate: lrDate || null,
        shipToName: shipToName.trim() || null,
        shipToGstin: gstin || null,
        shipToState: shipToState.trim() || null,
        shipToStateCode: shipToStateCode || null,
        bales: wholeOrNull(bales),
        rolls: wholeOrNull(rolls),
        cartons: wholeOrNull(cartons),
        broker: pr?.broker ? { name: pr.broker } : null,
        subtotal: String(t.subtotal),
        discountAmount: String(t.discount),
        taxableAmount: String(t.taxable),
        cgst: String(t.cgst),
        sgst: String(t.sgst),
        igst: String(t.igst),
        otherCharges: String(t.other),
        roundOff: String(t.roundOff),
        totalAmount: String(t.total),
        notes: notes.trim() || null,
        terms: terms.trim() || prep.order.terms || null,
        cancelledAt: null,
        cancelReason: null,
        customer: {
          name: prep.customer.name,
          gstin: prep.customer.gstin,
          phone: pr?.customer.phone ?? null,
          billingAddress: prep.customer.billingAddress,
          billingCity: null,
          billingState: pr?.customer.billingState ?? null,
          billingStateCode: pr?.customer.billingStateCode ?? null,
          billingPincode: null,
          shippingGstin: pr?.customer.shippingGstin ?? null,
          shippingState: pr?.customer.shippingState ?? null,
          shippingStateCode: pr?.customer.shippingStateCode ?? null,
        },
        so: {
          soNumber: prep.order.soNumber,
          orderDate: prep.order.orderDate,
          customerPORef: prep.order.customerPORef,
          customerPODate: prep.order.customerPODate,
          isJobWork: prep.order.isJobWork,
        },
        dc: {
          dcNumber: prep.challan.dcNumber,
          dcDate: prep.challan.dcDate,
          cartons: prep.challan.cartons,
          lines: prep.lines.map((l) => ({
            soLineId: l.soLineId,
            sizes: l.sizes.map((z, i) => ({ qty: String(z.qty), size: { code: z.code, sequence: i } })),
          })),
        },
        lines: t.lines.map((l) => ({
          id: lineKey(l),
          soLineId: l.soLineId,
          description: invoiceLineDescription(l.grade, l.description),
          hsnCode: l.hsnCode,
          qty: String(l.qty),
          pcs: pcsOf(l),
          unitPrice: String(l.unitPrice),
          discount: String(l.discount),
          taxableValue: String(l.value),
          gstRate: String(l.gstRate),
          cgst: String(l.cgst),
          sgst: String(l.sgst),
          igst: String(l.igst),
          amount: String(round2(l.value + l.cgst + l.sgst + l.igst)),
          item: { code: l.item?.code ?? '', name: l.item?.name ?? l.description ?? '', color: l.item?.color ?? null, uom: l.uom ? { symbol: l.uom } : null },
          soLine: { styleCode: l.styleCode, color: l.color, gender: l.gender, fabric: l.fabric, printName: l.printName },
        })),
        charges,
        createdBy: me?.name ? { name: me.name } : null,
        cancelledBy: null,
      },
    }
  }


  const save = async () => {
    if (!prep || !totals || blocker) return
    // A charge for our material with no type would be dropped from the bill without a word.
    if (charges.some((c) => c.ownMaterial && !c.chargeTypeId && Number(c.amount) > 0)) {
      setError('Pick which charge bills our material, or take it off.')
      return
    }
    if (gstinProblem) {
      setGstinChecked(true)
      gstinRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      gstinRef.current?.focus({ preventScroll: true })
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string; invoiceNumber: string } }>('/sales/invoices', {
        dcId: prep.challan.id,
        invoiceDate,
        dueDate: dueDate || null,
        billingAddress: billingAddress.trim() || null,
        shippingAddress: shippingAddress.trim() || null,
        transporter: transporter.trim() || null,
        vehicleNumber: vehicleNumber.trim().toUpperCase() || null,
        lrNumber: lrNumber.trim() || null,
        eWayBillNumber: eWayBillNumber.trim() || null,
        eWayBillDate: eWayBillDate || null,
        lrDate: lrDate || null,
        // Sent as the form shows them, empty included: empty means none, where
        // leaving a field out would bring back the customer's shipping details.
        shipToName: shipToName.trim(),
        shipToGstin: gstin,
        shipToState: shipToState.trim(),
        shipToStateCode,
        bales: wholeOrNull(bales),
        rolls: wholeOrNull(rolls),
        cartons: wholeOrNull(cartons),
        linePcs: prep.lines
          .filter((l) => l.needsPcs && (linePcs[lineKey(l)] ?? '').trim() !== '')
          .map((l) => ({ soLineId: l.soLineId, grade: l.grade ?? 'A', pcs: Number(linePcs[lineKey(l)]) || 0 })),
        // The charges the preview counts, the order's own included even if its type was switched off since.
        charges: totals.chargeRows
          .filter((c) => (c.type || c.sourceChargeId) && c.value > 0)
          .map((c) => ({
            chargeTypeId: c.chargeTypeId,
            amount: c.value,
            sourceChargeId: c.sourceChargeId, amountMode: c.amountMode ?? 'FIXED', taxOverride: taxOverridePayload(c.taxOverride),
            gstRate: c.ownMaterial && c.gstRate !== '' ? Number(c.gstRate) || 0 : null,
            ownMaterial: !!c.ownMaterial,
            taxTreatment: c.treatment,
          })),
        otherCharges: totals.other,
        notes: notes.trim() || null,
        terms: terms.trim() || null,
      })
      onSaved(res.message ?? `${res.data.invoiceNumber} raised.`, res.data.id)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the invoice.')
    } finally {
      setSaving(false)
    }
  }

  if (!open || !mounted) return null

  const o = prep?.order
  // The units other than pieces that lines went in ("mtr", "mtr or kg"): those lines ask for their pieces.
  const inUnits = [...new Set((prep?.lines ?? []).filter((l) => l.needsPcs).map((l) => l.uom || 'another unit'))].join(' or ')
  const taxLabel = prep?.isIntraState ? 'CGST + SGST' : prep?.isIntraState === false ? 'IGST' : 'GST'
  const setCharge = (key: string, patch: Partial<ChargeDraft>) =>
    setCharges((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)))

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      <div ref={dialogRef} className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="inv-title">
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <ReceiptText size={19} className="text-primary" />
            </div>
            <div className="min-w-0">
              <h2 id="inv-title" className="text-foreground truncate text-xl font-semibold tracking-tight">
                Tax Invoice
              </h2>
              <p className="text-muted-foreground mt-0.5 truncate text-[13px]">
                {prep ? `Billing ${prep.challan.dcNumber} · ${prep.customer.name}` : 'For goods dispatched on a challan'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" className="btn-primary hidden md:inline-flex" onClick={attempt} disabled={saving || loading || !!blocker || !prep}>
              {saving ? <Loader2 size={15} className="animate-spin" /> : <ReceiptText size={15} />} Save invoice
            </button>
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close" disabled={saving}>
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {error && (
            <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
              <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
              <p className="text-destructive text-sm">{error}</p>
            </div>
          )}
          {loading || !prep || !o || !totals ? (
            !error && <div className="skeleton h-72 w-full rounded-xl" />
          ) : (
            <>
              <Section icon={FileText} title="Basic Details">
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
                  <Field label="Invoice no." icon={Hash}>
                    <div className="form-input text-muted-foreground pl-9 font-mono">Given when saved</div>
                  </Field>
                  <Field label="Invoice date" htmlFor="inv-date">
                    <input id="inv-date" type="date" className="form-input" value={invoiceDate} min={day(o.orderDate)} max={prep.dateRange?.today} onChange={(e) => pickInvoiceDate(e.target.value)} />
                  </Field>
                  <Field label={`Due date (${prep.customer.creditDays} days' credit)`} htmlFor="inv-due">
                    <input id="inv-due" type="date" className="form-input" value={dueDate} min={invoiceDate || undefined} onChange={(e) => setDueDate(e.target.value)} />
                  </Field>
                  <Field label="Sales order" icon={Hash}>
                    <div className="form-input pl-9 font-mono" title={`Ordered ${formatDate(o.orderDate)}`}>
                      {o.soNumber}
                    </div>
                  </Field>
                  <Field label="Delivery challan" icon={Truck}>
                    <div className="form-input pl-9 font-mono" title={`Dispatched ${formatDate(prep.challan.dcDate)}`}>
                      {prep.challan.dcNumber}
                    </div>
                  </Field>

                  <Field label="Bill to" icon={Receipt} htmlFor="inv-bill" className="sm:col-span-2 lg:col-span-5">
                    <input id="inv-bill" className="form-input pl-9" maxLength={500} value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} />
                  </Field>
                  <Field label="Ship to" icon={MapPin} htmlFor="inv-ship" className="sm:col-span-2 lg:col-span-5">
                    <input id="inv-ship" className="form-input pl-9" maxLength={500} value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} />
                  </Field>

                  {/* The consignee: who takes the goods, apart from the buyer billed. The box above is its address. */}
                  <Field label="Consignee name" htmlFor="inv-ship-name" className="sm:col-span-2">
                    <input id="inv-ship-name" className="form-input" maxLength={200} value={shipToName} onChange={(e) => setShipToName(e.target.value)} />
                  </Field>
                  <Field label="Consignee GSTIN" htmlFor="inv-ship-gstin">
                    <input
                      id="inv-ship-gstin"
                      ref={gstinRef}
                      className={`form-input font-mono uppercase ${showGstinProblem ? 'border-destructive/60' : ''}`}
                      maxLength={15}
                      placeholder="If registered"
                      value={shipToGstin}
                      aria-invalid={showGstinProblem || undefined}
                      aria-describedby={showGstinProblem ? 'inv-ship-gstin-problem' : undefined}
                      onBlur={() => setGstinChecked(true)}
                      onChange={(e) => {
                        const v = e.target.value.toUpperCase().replace(/\s/g, '')
                        setShipToGstin(v)
                        // A GSTIN starts with its state's code, so the state follows it.
                        const code = v.slice(0, 2)
                        if (/^\d{2}$/.test(code) && GST_STATES[code]) {
                          setShipToStateCode(code)
                          setShipToState(GST_STATES[code])
                        }
                      }}
                    />
                    {showGstinProblem && (
                      <p id="inv-ship-gstin-problem" className="text-destructive mt-1 text-xs">
                        {gstinProblem}
                      </p>
                    )}
                  </Field>
                  <Field label="Consignee state and code" htmlFor="inv-ship-state" className="sm:col-span-2">
                    <SmartSelect
                      id="inv-ship-state"
                      className="form-input"
                      value={shipToStateCode}
                      onChange={(e) => {
                        const v = e.target.value
                        setShipToStateCode(v)
                        setShipToState(v ? (GST_STATES[v] ?? '') : '')
                      }}
                    >
                      <option value="">{shipToState && !shipToStateCode ? shipToState : 'Pick the state'}</option>
                      {STATES.map(([code, name]) => (
                        <option key={code} value={code}>
                          {code} · {name}
                        </option>
                      ))}
                    </SmartSelect>
                    {shipToStateCode && o.placeOfSupplyCode && shipToStateCode !== o.placeOfSupplyCode && (
                      <p className="text-muted-foreground mt-1 text-xs">
                        The tax still follows the order&apos;s place of supply, {o.placeOfSupplyCode} {o.placeOfSupplyState} ({taxLabel}).
                      </p>
                    )}
                  </Field>
                </div>
                <div className="border-border bg-secondary/30 mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border px-3 py-2 text-xs">
                  <span className="text-foreground font-medium">{prep.customer.name}</span>
                  <span className="text-muted-foreground">
                    {prep.customer.gstin ? (
                      <>
                        GSTIN <span className="font-mono">{prep.customer.gstin}</span>
                      </>
                    ) : (
                      'Not registered for GST'
                    )}
                  </span>
                  {o.placeOfSupplyCode && (
                    <span className="badge-info">
                      Place of supply {o.placeOfSupplyCode} {o.placeOfSupplyState} · {taxLabel}
                    </span>
                  )}
                  {o.customerPORef && (
                    <span className="text-muted-foreground">
                      Buyer PO {o.customerPORef}
                      {o.customerPODate ? `, ${formatDate(o.customerPODate)}` : ''}
                    </span>
                  )}
                  {o.isJobWork && <span className="badge-purple">Job work · job charges only</span>}
                </div>
              </Section>

              <Section icon={Truck} title="Transport, packages and e-way bill">
                {/* In pairs at every width: LR no. beside its date, the e-way bill beside its date. */}
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6">
                  <Field label="Transporter" htmlFor="inv-transporter">
                    <input id="inv-transporter" className="form-input" maxLength={120} value={transporter} onChange={(e) => setTransporter(e.target.value)} />
                  </Field>
                  <Field label="Vehicle no." htmlFor="inv-vehicle">
                    <input id="inv-vehicle" className="form-input font-mono uppercase" maxLength={30} value={vehicleNumber} onChange={(e) => setVehicleNumber(e.target.value)} />
                  </Field>
                  <Field label="LR no." htmlFor="inv-lr">
                    <input id="inv-lr" className="form-input font-mono" maxLength={60} value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
                  </Field>
                  <Field label="LR date" icon={CalendarDays} htmlFor="inv-lr-date">
                    <input id="inv-lr-date" type="date" className="form-input pl-9" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
                  </Field>
                  <Field label="E-way bill no." htmlFor="inv-ewb">
                    <input id="inv-ewb" className="form-input font-mono" maxLength={30} value={eWayBillNumber} onChange={(e) => setEWayBillNumber(e.target.value)} />
                  </Field>
                  <Field label="E-way bill date" icon={CalendarDays} htmlFor="inv-ewb-date">
                    <input id="inv-ewb-date" type="date" className="form-input pl-9" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
                  </Field>
                </div>
                <p className={`mt-2 flex items-start gap-1.5 text-xs ${totals.total > EWAY_LIMIT && !eWayBillNumber.trim() ? 'warn-text' : 'text-muted-foreground'}`}>
                  <Info size={13} className="mt-px shrink-0" />
                  {totals.total > EWAY_LIMIT
                    ? `Worth ${formatRupees(totals.total)}: above ₹50,000, so the goods need an e-way bill. Its number goes onto the challan too.`
                    : 'Under ₹50,000: no e-way bill needed.'}
                </p>
                {/* What the goods went in, as the old invoice listed it. Cartons start from the challan. */}
                <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4 2xl:grid-cols-6">
                  <Field label="Bales" htmlFor="inv-bales">
                    <StepInput id="inv-bales" className="form-input text-right tabular-nums" max={100000} placeholder="0" value={bales} onValueChange={setBales} />
                  </Field>
                  <Field label="Rolls" htmlFor="inv-rolls">
                    <StepInput id="inv-rolls" className="form-input text-right tabular-nums" max={100000} placeholder="0" value={rolls} onValueChange={setRolls} />
                  </Field>
                  <Field label="Cartons" htmlFor="inv-cartons">
                    <StepInput
                      id="inv-cartons"
                      className="form-input text-right tabular-nums"
                      max={100000}
                      placeholder="0"
                      value={cartons}
                      onValueChange={setCartons}
                      title={prep.packages?.cartons != null ? `${prep.packages.cartons} on ${prep.challan.dcNumber}` : undefined}
                    />
                  </Field>
                  <Field label="Total packages">
                    <div className="form-input text-muted-foreground text-right tabular-nums" aria-live="polite">
                      {totalPackages > 0 ? pcs(totalPackages) : '—'}
                    </div>
                  </Field>
                </div>
              </Section>

              <Section
                icon={Package}
                title="Items"
                actions={<span className="text-muted-foreground text-xs tabular-nums">{totals.quantity}</span>}
              >
                <p className="text-muted-foreground mb-2 text-xs">
                  {inUnits ? 'What' : 'The pieces'} the challan sent, at the order&apos;s rates. To bill at another rate, amend the order first.
                  {inUnits && ` Beside a quantity in ${inUnits}, type how many pieces it went in.`}
                </p>
                <div className="border-border overflow-x-auto rounded-lg border">
                  <table className="data-table w-full min-w-[920px]">
                    <thead>
                      <tr className="bg-secondary">
                        <th>Item</th>
                        <th>HSN</th>
                        <th style={{ textAlign: 'right' }}>{inUnits ? 'Quantity' : 'Pieces'}</th>
                        <th style={{ textAlign: 'right' }}>Rate</th>
                        <th style={{ textAlign: 'right' }}>Disc</th>
                        <th style={{ textAlign: 'right' }}>Taxable</th>
                        <th style={{ textAlign: 'right' }}>GST</th>
                        <th style={{ textAlign: 'right' }}>Amount</th>
                      </tr>
                    </thead>
                    <tbody data-grid>
                      {totals.lines.map((l) => (
                        <tr key={`${l.soLineId}|${l.grade ?? 'A'}`} data-grid-row>
                          <td>
                            <div className="text-foreground text-sm font-medium">
                              {l.grade === 'B' && <span className="badge-warning mr-1.5">B-grade</span>}
                              {l.item?.name}
                              {(l.color || l.item?.color) && <span className="text-muted-foreground font-normal"> · {l.color || l.item?.color}</span>}
                            </div>
                            <div className="text-muted-foreground text-[11px]">
                              <span className="font-mono">{l.item?.code}</span>
                              {l.styleCode ? ` · Style ${l.styleCode}` : ''}
                              {lineDetails(l) ? ` · ${lineDetails(l)}` : ''}
                            </div>
                            {l.sizes.length > 0 && (
                              <div className="text-muted-foreground text-[11px] tabular-nums">{l.sizes.map((s) => `${s.code} ${pcs(s.qty)}`).join(' · ')}</div>
                            )}
                          </td>
                          <td className="font-mono text-xs">{l.hsnCode ?? '—'}</td>
                          <td className="text-right tabular-nums">
                            {pcs(l.qty)}
                            {l.needsPcs && l.uom && <span className="text-muted-foreground text-xs"> {l.uom}</span>}
                            {/* A quantity in metres or kilos, and the pieces (rolls) it went in: 238.17 mtr in 11 pcs. */}
                            {l.needsPcs && (
                              <div className="text-muted-foreground mt-1 flex items-center justify-end gap-1 text-[11px]">
                                in
                                <StepInput
                                  className="form-input h-7 w-16 px-2 text-right text-xs tabular-nums"
                                  max={1000000}
                                  placeholder="0"
                                  value={linePcs[lineKey(l)] ?? ''}
                                  onValueChange={(v) => setLinePcs((m) => ({ ...m, [lineKey(l)]: v }))}
                                  aria-label={`Pieces in the ${pcs(l.qty)} ${l.uom ?? ''} of ${l.item?.name ?? 'this line'}`.replace(/\s+/g, ' ')}
                                />
                                pcs
                              </div>
                            )}
                          </td>
                          <td className="text-right tabular-nums">{inr(l.unitPrice)}</td>
                          <td className="text-right text-xs tabular-nums">{l.discount > 0 ? `${l.discount}%` : '—'}</td>
                          <td className="text-right tabular-nums">{inr(l.value)}</td>
                          <td className="text-right text-xs tabular-nums">
                            {l.taxExempt ? 'Nil' : `${l.gstRate}%`}
                            {l.tax > 0 && <div className="text-muted-foreground text-[11px]">{inr(l.tax)}</div>}
                          </td>
                          <td className="text-right font-semibold tabular-nums">{inr(l.value + l.tax)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_440px]">
                <Section icon={StickyNote} title="Notes and terms">
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className="form-label">Notes (printed on the invoice)</span>
                      <textarea className="form-input min-h-[6rem]" rows={4} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
                    </label>
                    <label className="block">
                      <span className="form-label">Terms and conditions</span>
                      <textarea
                        className="form-input min-h-[6rem]"
                        rows={4}
                        maxLength={2000}
                        value={terms}
                        placeholder="Leave empty to print the standard terms"
                        onChange={(e) => setTerms(e.target.value)}
                      />
                    </label>
                  </div>
                </Section>

                <Section icon={Calculator} title="Totals">
                  <div className="space-y-1.5 text-sm">
                    <TotalRow label={`Value of ${totals.quantity}`} value={inr(totals.subtotal)} />
                    {totals.discount > 0 && (
                      <TotalRow label="This invoice's share of the order discount" value={`− ${inr(totals.discount)}`} />
                    )}
                    <TotalRow label="Taxable value" value={inr(totals.taxable)} />

                    {/* The order bills our own trims separately: what is still to bill, offered as a charge. */}
                    {prep.ownMaterial && prep.ownMaterial.toBill > 0.005 && !charges.some((c) => c.ownMaterial) && (
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
                        Our own material on {prep.order.soNumber} is billed separately: ₹{inr(prep.ownMaterial.toBill)} still to bill at cost
                        {(prep.ownMaterial.markupPct ?? 0) > 0 ? ` + ${prep.ownMaterial.markupPct}%` : ''}
                        {prep.ownMaterial.billed > 0 ? ` (₹${inr(prep.ownMaterial.billed)} billed already)` : ''} —{' '}
                        {prep.ownMaterial.lines.map((l) => `${pcs(l.qty)} ${l.item.uom ?? ''} ${l.item.name}`.replace(/\s+/g, ' ')).join(', ')}.{' '}
                        <button
                          type="button"
                          className="text-primary font-semibold hover:underline"
                          onClick={() => setCharges((cs) => [...cs, { key: `c${++chargeKey}`, chargeTypeId: '', amount: String(prep.ownMaterial!.toBill), gstRate: '', ownMaterial: true }])}
                        >
                          Add it as a charge
                        </button>
                      </div>
                    )}

                    {chargeTypes.length > 0 && (
                      <div className="space-y-1.5 py-0.5">
                        {totals.chargeRows.map((c, i) => {
                          const taken = new Set(charges.filter((x) => x.key !== c.key).map((x) => x.chargeTypeId))
                          return (
                            <div key={c.key} className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              {c.ownMaterial && (
                                <span className="badge-neutral shrink-0 text-[10px]" title="Bills our own material used on this job-work order" data-own-material-charge>
                                  our material
                                </span>
                              )}
                              <SmartSelect
                                className="form-input h-8 min-w-0 flex-1 text-xs"
                                value={c.chargeTypeId}
                                onChange={(e) => setCharge(c.key, { chargeTypeId: e.target.value, gstRate: '', config: undefined, sourceChargeId: undefined, taxOverride: undefined })}
                                aria-label={`Charge ${i + 1}`}
                              >
                                <option value="">{c.ownMaterial ? 'Which charge bills our material…' : 'Charge…'}</option>
                                {chargeTypes
                                  .filter((ct) => !taken.has(ct.id))
                                  .map((ct) => (
                                    <option key={ct.id} value={ct.id}>
                                      {ct.name}
                                    </option>
                                  ))}
                              </SmartSelect>
                              <StepInput
                                decimals
                                className="form-input h-8 w-24 shrink-0 text-right text-xs tabular-nums"
                                placeholder="Amount"
                                value={c.amount}
                                onValueChange={(v) => setCharge(c.key, { amount: v })}
                                aria-label={`Charge ${i + 1} amount`}
                              />

                              <button
                                type="button"
                                onClick={() => setCharges((cs) => cs.filter((x) => x.key !== c.key))}
                                className="btn-ghost text-muted-foreground hover:text-destructive shrink-0 p-1"
                                aria-label={`Remove charge ${i + 1}`}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                            {/* What the figure does to the bill, as the order priced the charge. */}
                            {c.type && <>
                              <div className="flex justify-end" role="group" aria-label={`Charge ${i + 1} amount type`}>
                                {(['FIXED', 'PERCENT'] as const).map(mode => <button key={mode} type="button" className="btn-ghost px-2 text-xs" aria-pressed={(c.amountMode ?? 'FIXED') === mode} onClick={() => setCharge(c.key, { amountMode: mode })}>{mode === 'FIXED' ? '₹' : '%'}</button>)}
                              </div>
                              <ChargeTaxDetails mayOverride={can('sales.charge-gst', 'edit')} requireReason config={c.config} priced={{ ...c.priced, amount: c.priced.net }} onOverride={value => setCharge(c.key, { taxOverride: value })} />
                            </>}
                            </div>
                          )
                        })}
                        {charges.length < chargeTypes.length && (
                          <button
                            type="button"
                            onClick={() => setCharges((cs) => [...cs, { key: `c${++chargeKey}`, chargeTypeId: '', amount: '', gstRate: '' }])}
                            className="text-muted-foreground hover:text-primary flex items-center gap-1 text-xs transition-colors"
                          >
                            <Plus size={12} /> Add charge
                          </button>
                        )}
                      </div>
                    )}

                    {prep.isIntraState ? (
                      <>
                        <TotalRow label="CGST" value={inr(totals.cgst)} />
                        <TotalRow label="SGST" value={inr(totals.sgst)} />
                      </>
                    ) : (
                      <TotalRow label="IGST" value={inr(totals.igst)} />
                    )}
                    <div className="flex items-center justify-between gap-3">
                      <label htmlFor="inv-other" className="text-muted-foreground">
                        Other charges (no GST)
                      </label>
                      <StepInput
                        id="inv-other"
                        decimals
                        className="form-input h-8 w-28 text-right tabular-nums"
                        value={otherCharges}
                        placeholder="0.00"
                        onValueChange={setOtherCharges}
                      />
                    </div>
                    {Math.abs(totals.roundOff) >= 0.005 && <TotalRow label="Rounding" value={inr(totals.roundOff)} quiet />}
                    <div className="border-primary/20 bg-primary/5 mt-2 flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
                      <span className="text-foreground font-semibold">Invoice total</span>
                      <span className="text-foreground whitespace-nowrap text-lg font-semibold tabular-nums">{formatRupees(totals.total)}</span>
                    </div>
                    <p className="text-muted-foreground pt-1 text-xs">
                      Due {dueDate ? formatDate(dueDate) : '—'}. Charges are offered as whatever of the order&apos;s no earlier invoice
                      has billed.
                    </p>
                  </div>
                </Section>
              </div>
            </>
          )}
        </div>

        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-3 py-2.5 sm:gap-3 sm:px-5 sm:py-3.5">
          {blocker && !loading && (
            <p className="warn-text mr-auto flex max-w-xl basis-full items-start gap-1.5 text-xs sm:basis-auto">
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{blocker}</span>
            </p>
          )}
          <button type="button" onClick={onClose} className="btn-secondary hidden sm:inline-flex" disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={attempt}
            disabled={saving || loading || !!blocker || !prep}
            data-hotkey="save"
            aria-keyshortcuts="Control+S Meta+S"
          >
            {saving ? <Loader2 size={15} className="animate-spin" /> : <ReceiptText size={15} />} Save invoice
          </button>
        </div>
      </div>
      <PreviewConfirmDialog
        preview={preview}
        docName="Tax Invoice"
        docType="INV"
        actionNote="Raises the invoice; its number is given when you save."
        onConfirm={() => save()}
      >
        {(header) => <SalesInvoiceDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </div>,
    document.body
  )
}
