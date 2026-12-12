'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, ClipboardList, Layers, Loader2, PackageCheck, Paperclip, Truck, X } from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, apiErrorMessage, ApiError, currentUser, masterResource, type Paginated, type Single } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { useQtyRules } from '@/lib/qtyRules'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { AttachmentsBox, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { LotLineCard } from '@/components/inventory/CustomerLotConfig'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { GoodsReceiptDocument, type GoodsReceiptPayload, type GoodsReceiptSupplier } from '@/components/print/docs/GoodsReceiptDocument'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { defaultStoreFor, storesForLine } from '@/components/purchase/sampleLines'
import {
  NO_ALLOCS,
  ROLL_COLUMNS,
  ReceiptLineCard,
  ReceiptLineRows,
  allocsFromSaved,
  defaultStoreId,
  factorOf,
  lotCardsOf,
  lotPreviewOf,
  num,
  receiptLinesOf,
  receiptRowProblems,
  round3,
  stockOf,
  text,
  typedIn,
  useChallanCheck,
  when,
  type Alloc,
  type EditingGrn,
  type OrderDetail,
  type OrderOption,
  type ReceiptRow,
  type Store,
} from '@/components/purchase/receiving/receiptLines'

/** A PO in the picker, with its lines' figures (how many, how many still due). */
type PickerOrder = OrderOption & { poDate?: string; lines?: Array<{ pendingQty: string | number; shortClosed: boolean }> }
/** Lines of a picker PO still waiting for goods: not closed short, something still due. */
const stillDueOf = (o: PickerOrder) => (o.lines ?? []).filter((l) => !l.shortClosed && Number(l.pendingQty) > 0).length

/*
 * Book GRN (owner, 11 Dec 2026): one supplier challan that covers several POs,
 * booked as ONE goods receipt. Laid out like Book Bill and Book Payment — the
 * supplier first, then that supplier's POs ticked by hand (nothing is ticked for
 * you), what arrived against each, the delivery's paperwork once, Preview &
 * Confirm. Each line keeps the PO line it receives, so every PO's pending stays
 * its own. The rows, lots and what is sent are Receive goods' own pieces
 * (receiving/receiptLines), so the two windows cannot drift apart.
 *
 * With `grnId` it corrects a receipt booked here: its POs are fixed.
 */

const round2 = (n: number) => Math.round(n * 100) / 100
/** At most this many POs on one GRN (the server says the same). */
const MAX_POS = 20

interface Delivery {
  grnDate: string
  grnTime: string
  vehicleNo: string
  challanNo: string
  challanDate: string
  gateEntryNo: string
  gateEntryDate: string
  supplierBillNo: string
  supplierInvoiceDate: string
  packageCount: string
  driverName: string
  orderedBy: string
  referenceNo: string
  notes: string
}
const NO_DELIVERY: Delivery = {
  grnDate: '',
  grnTime: '',
  vehicleNo: '',
  challanNo: '',
  challanDate: '',
  gateEntryNo: '',
  gateEntryDate: '',
  supplierBillNo: '',
  supplierInvoiceDate: '',
  packageCount: '',
  driverName: '',
  orderedBy: '',
  referenceNo: '',
  notes: '',
}

type EditingMulti = EditingGrn & {
  id: string
  grnNumber: string
  supplierId: string
  orders?: Array<Omit<NonNullable<EditingGrn['po']>, 'lines'> & { lines: OrderDetail['lines'] }>
}

export function BookGrnDialog({
  onClose,
  onSaved,
  grnId,
}: {
  onClose: () => void
  onSaved: (message: string, stickers?: InwardRef, receipt?: { id: string; grnNumber: string }) => void
  /** A Book GRN receipt being corrected: its POs are fixed. */
  grnId?: string
}) {
  const editing = Boolean(grnId)
  const qtyRules = useQtyRules()
  const preview = usePreviewConfirm()
  // One per open window: a double press or a retry saves one receipt.
  const requestId = useRef(newRequestId()).current
  const nextKey = useRef(1)
  const makeKey = useCallback(() => `b${nextKey.current++}`, [])
  const attachmentsRef = useRef<AttachmentsBoxHandle>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)

  const [stores, setStores] = useState<Store[]>([])
  const [waiting, setWaiting] = useState<OrderOption[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [ticked, setTicked] = useState<string[]>([])
  const [details, setDetails] = useState<Record<string, OrderDetail>>({})
  const [entries, setEntries] = useState<Record<string, Alloc[]>>({})
  const [delivery, setDelivery] = useState<Delivery>(NO_DELIVERY)
  const [attachmentCount, setAttachmentCount] = useState(0)
  const [nextNumbers, setNextNumbers] = useState<{ grnNumber: string; lots: Array<{ poId: string; receiptLot: string }> } | null>(null)
  const [poFilter, setPoFilter] = useState('')
  const [editReason, setEditReason] = useState('')
  const [editingGrn, setEditingGrn] = useState<EditingMulti | null>(null)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [facts, setFacts] = useState<{ supplier: GoodsReceiptSupplier | null; taxMode: GoodsReceiptPayload['taxMode'] } | null>(null)

  useEscape(() => {
    if (!saving && !preview.isOpen) onClose()
  })

  const setField = (patch: Partial<Delivery>) => setDelivery((prev) => ({ ...prev, ...patch }))
  const jumpTo = (id: string) =>
    requestAnimationFrame(() => {
      const el = document.getElementById(id)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.focus?.()
    })

  // ── Loading ────────────────────────────────────────────────────────────────

  /** One PO's lines as Receive goods shows them, each starting with one empty row. */
  const loadOrder = useCallback(
    async (poId: string, warehouses: Store[]) => {
      const res = await api.get<Single<OrderDetail>>(`/purchase/orders/${poId}?view=receiving`)
      const detail = res.data
      setDetails((prev) => ({ ...prev, [poId]: detail }))
      setEntries((prev) => {
        const next = { ...prev }
        for (const l of detail.lines) {
          if (next[l.id]) continue
          next[l.id] = [
            {
              key: makeKey(),
              warehouseId: defaultStoreFor(warehouses, Boolean(l.sampleMaterialId), detail.deliveryWarehouse?.id ?? null, defaultStoreId),
              // Blank, never the quantity due: what arrived is counted, not assumed.
              received: '',
            },
          ]
        }
        return next
      })
    },
    [makeKey],
  )

  useEffect(() => {
    let gone = false
    ;(async () => {
      try {
        const [w, sent, partly] = await Promise.all([
          masterResource<Store>('warehouses').list({ limit: 100 }),
          editing ? null : api.get<Paginated<OrderOption>>('/purchase/orders?status=SENT&limit=200&view=picker'),
          editing ? null : api.get<Paginated<OrderOption>>('/purchase/orders?status=PARTIALLY_RECEIVED&limit=200&view=picker'),
        ])
        if (gone) return
        const live = w.data.filter((s) => (s as Store & { isActive?: boolean }).isActive !== false)
        setStores(live)
        setWaiting([...(sent?.data ?? []), ...(partly?.data ?? [])])
        if (editing && grnId) {
          const res = await api.get<Single<EditingMulti>>(`/purchase/grn/${grnId}?view=editing`)
          if (gone) return
          const g = res.data
          const orders = g.orders ?? []
          const byId: Record<string, OrderDetail> = {}
          for (const o of orders) {
            byId[o.id] = {
              ...o,
              lines: o.lines.map((l) => ({ ...l, receivedQty: g.otherReceived[l.id] ?? 0, pendingQty: 0 })),
            } as OrderDetail
          }
          setDetails(byId)
          setTicked(orders.map((o) => o.id))
          setSupplierId(orders[0]?.supplier?.id ?? g.supplierId)
          const allLines = Object.values(byId).flatMap((d) => d.lines)
          const fromSaved = allocsFromSaved(g.lines, allLines, makeKey)
          for (const d of Object.values(byId)) {
            for (const l of d.lines) {
              if (!fromSaved[l.id]) {
                fromSaved[l.id] = [{ key: makeKey(), warehouseId: defaultStoreFor(live, Boolean(l.sampleMaterialId), d.deliveryWarehouse?.id ?? null, defaultStoreId), received: '' }]
              }
            }
          }
          setEntries(fromSaved)
          setEditingGrn(g)
          const day = g.grnDate ? new Date(g.grnDate) : null
          setDelivery({
            grnDate: day ? new Date(day.getTime() + 330 * 60_000).toISOString().slice(0, 10) : '',
            grnTime: day ? new Date(day.getTime() + 330 * 60_000).toISOString().slice(11, 16) : '',
            vehicleNo: g.vehicleNo ?? '',
            challanNo: g.challanNo ?? '',
            challanDate: g.challanDate?.slice(0, 10) ?? '',
            gateEntryNo: g.gateEntryNo ?? '',
            gateEntryDate: g.gateEntryDate?.slice(0, 10) ?? '',
            supplierBillNo: g.supplierBillNo ?? '',
            supplierInvoiceDate: g.supplierInvoiceDate?.slice(0, 10) ?? '',
            packageCount: g.packageCount == null ? '' : String(g.packageCount),
            driverName: g.driverName ?? '',
            orderedBy: g.orderedBy ?? '',
            referenceNo: g.referenceNo ?? '',
            notes: g.notes ?? '',
          })
        }
      } catch (err) {
        if (!gone) setError(apiErrorMessage(err, 'Could not load the purchase orders. Close and try again.'))
      } finally {
        if (!gone) setLoading(false)
      }
    })()
    return () => {
      gone = true
    }
  }, [editing, grnId, makeKey])

  // ── Supplier and POs ─────────────────────────────────────────────────────────

  /** Suppliers with goods POs waiting. */
  const suppliers = useMemo(() => {
    const seen = new Map<string, string>()
    for (const o of waiting) if (o.supplier) seen.set(o.supplier.id, o.supplier.name)
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [waiting])
  const supplierName = suppliers.find((s) => s.id === supplierId)?.name ?? details[ticked[0]]?.supplier?.name ?? ''

  /** This supplier's POs, newest first. */
  const pos = useMemo(
    () =>
      waiting
        .filter((o) => o.supplier?.id === supplierId)
        .sort((a, b) => b.poNumber.localeCompare(a.poNumber, 'en', { numeric: true })) as PickerOrder[],
    [waiting, supplierId],
  )
  /** The ones whose number matches what is typed in the PO box; ticked ones stay in view. */
  const shownPos = useMemo(() => {
    const q = poFilter.trim().toLowerCase()
    return q ? pos.filter((o) => o.poNumber.toLowerCase().includes(q) || ticked.includes(o.id)) : pos
  }, [pos, poFilter, ticked])

  const chooseSupplier = (id: string) => {
    if (ticked.length && id !== supplierId) {
      setError('Untick the POs first: one GRN holds one supplier\'s goods.')
      return
    }
    setError(null)
    setSupplierId(id)
  }

  const togglePo = (poId: string) => {
    setError(null)
    if (ticked.includes(poId)) {
      setTicked((prev) => prev.filter((x) => x !== poId))
      return
    }
    if (ticked.length >= MAX_POS) {
      setError(`One GRN holds at most ${MAX_POS} POs.`)
      return
    }
    setTicked((prev) => [...prev, poId])
    if (!details[poId]) loadOrder(poId, stores).catch((err) => setError(apiErrorMessage(err, 'Could not load that PO.')))
  }

  /** The ticked POs in PO-number order, as the receipt and its lots number them. */
  const orders = useMemo(
    () =>
      ticked
        .map((id) => details[id])
        .filter((d): d is OrderDetail => Boolean(d))
        .sort((a, b) => a.poNumber.localeCompare(b.poNumber, 'en', { numeric: true })),
    [ticked, details],
  )

  // ── Rows ─────────────────────────────────────────────────────────────────────

  const setAlloc = useCallback(
    (lineId: string, key: string, patch: Partial<Alloc>) =>
      setEntries((prev) => ({ ...prev, [lineId]: (prev[lineId] ?? []).map((a) => (a.key === key ? { ...a, ...patch } : a)) })),
    [],
  )
  const addAlloc = useCallback(
    (lineId: string) => setEntries((prev) => ({ ...prev, [lineId]: [...(prev[lineId] ?? []), { key: makeKey(), warehouseId: '', received: '' }] })),
    [makeKey],
  )
  const removeAlloc = useCallback(
    (lineId: string, key: string) => setEntries((prev) => ({ ...prev, [lineId]: (prev[lineId] ?? []).filter((a) => a.key !== key) })),
    [],
  )

  /** "Received as ordered" for one PO: what is still due in each line's first row, where nothing is typed. */
  const fillAsOrdered = (order: OrderDetail) =>
    setEntries((prev) => {
      const next = { ...prev }
      for (const line of order.lines) {
        const due = num(line.qty) - num(line.receivedQty)
        const rows = next[line.id] ?? []
        if (due <= 0 || line.shortClosed || !rows.length || rows.some((a) => String(a.received).trim() !== '')) continue
        const f = factorOf(line)
        const whole = f !== 1 && Math.abs(due / f - Math.round(due / f)) < 1e-9
        next[line.id] = rows.map((a, i) => (i === 0 ? { ...a, received: String(f !== 1 && whole ? Math.round(due / f) : due), loose: f !== 1 && !whole } : a))
      }
      return next
    })

  const storeOptions = useMemo(() => {
    const optionsOf = (list: Store[]) =>
      list.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))
    return { general: optionsOf(storesForLine(stores, false)), sample: optionsOf(storesForLine(stores, true)) }
  }, [stores])

  /** What this receipt brings, PO by PO: every row with a quantity. */
  const rows = useMemo((): ReceiptRow[] => {
    const out: ReceiptRow[] = []
    for (const o of orders) for (const line of o.lines) for (const alloc of entries[line.id] ?? []) if (num(alloc.received) > 0) out.push({ line, alloc })
    return out
  }, [orders, entries])

  // The GRN No and each PO's lot, shown before saving (a receipt saved in between takes them).
  useEffect(() => {
    if (editing || !orders.length) {
      setNextNumbers(null)
      return
    }
    let gone = false
    const date = delivery.grnDate || new Date().toISOString().slice(0, 10)
    api
      .get<{ data: { grnNumber: string; lots: Array<{ poId: string; receiptLot: string }> } | null }>(
        `/purchase/grn/next-numbers?poIds=${orders.map((o) => o.id).join(',')}&date=${date}`,
      )
      .then((res) => !gone && setNextNumbers(res.data))
      .catch(() => !gone && setNextNumbers(null))
    return () => {
      gone = true
    }
  }, [editing, orders, delivery.grnDate])

  /** Each new row's lot: its own PO's receipt lot, materials -01, -02 under it. */
  const lotPreview = useMemo(() => {
    const out: Record<string, string> = {}
    for (const o of orders) Object.assign(out, lotPreviewOf(o.lines, entries, nextNumbers?.lots.find((l) => l.poId === o.id)?.receiptLot))
    return out
  }, [orders, entries, nextNumbers])

  const lotCards = useMemo(
    () => orders.flatMap((o, oi) => lotCardsOf(o.lines, entries, lotPreview, { editing, places: (typed) => qtyRules.places(typed), noPrefix: `${oi + 1}·` })),
    [orders, entries, lotPreview, editing, qtyRules],
  )

  // ── The challan: one challan = one GRN (owner, 11 Dec 2026), said before Preview ──

  const { taken: challanTaken, check: checkChallan } = useChallanCheck({
    challanNo: delivery.challanNo,
    supplierId,
    grnId,
    savedChallan: editingGrn?.challanNo,
  })

  // ── What is missing, in plain words ──────────────────────────────────────────

  const problems = useMemo(() => {
    const out: string[] = []
    if (!supplierId) out.push('Pick the supplier')
    if (!ticked.length) out.push('Tick the POs this challan covers')
    for (const o of orders) {
      const brought = o.lines.reduce((sum, line) => sum + (entries[line.id] ?? []).reduce((s, a) => s + stockOf(line, a), 0), 0)
      if (!(brought > 0)) out.push(`${o.poNumber} has nothing received — untick it or enter a quantity`)
      for (const line of o.lines) {
        for (const a of entries[line.id] ?? []) {
          if (num(a.received) > 0 && !a.warehouseId) out.push(`${o.poNumber}: pick the location for ${line.item.name}`)
          const problem = num(a.received) > 0 ? qtyRules.placesProblem(a.received, typedIn(line, a)) : null
          if (problem) out.push(`${o.poNumber}, ${line.item.name}: ${problem}`)
        }
      }
      // Wrong kind of store, one location twice, packages that do not add up — before Preview, not after the save.
      const orderRows = o.lines.flatMap((line) => (entries[line.id] ?? []).filter((alloc) => num(alloc.received) > 0).map((alloc) => ({ line, alloc })))
      for (const p of receiptRowProblems(orderRows, stores)) out.push(`${o.poNumber}: ${p}`)
    }
    if (!delivery.challanNo.trim()) out.push('Write the supplier\'s challan number')
    if (!delivery.challanDate) out.push('Pick the challan date')
    if (challanTaken) out.push(challanTaken)
    if (!editing && attachmentCount === 0) out.push('Attach the challan or delivery paperwork')
    if (editing && editReason.trim().length < 5) out.push('Say why this receipt is being corrected')
    return out
  }, [supplierId, ticked, orders, entries, stores, delivery, challanTaken, attachmentCount, editing, editReason, qtyRules])
  const shown = tried ? problems : []

  // ── Saving ───────────────────────────────────────────────────────────────────

  const payload = () => {
    const stamp = delivery.grnDate ? (delivery.grnTime ? `${delivery.grnDate}T${delivery.grnTime}` : delivery.grnDate) : undefined
    return {
      grnDate: stamp,
      vehicleNo: text(delivery.vehicleNo),
      notes: text(delivery.notes),
      gateEntryNo: text(delivery.gateEntryNo),
      gateEntryDate: when(delivery.gateEntryDate),
      challanNo: text(delivery.challanNo),
      challanDate: when(delivery.challanDate),
      supplierBillNo: text(delivery.supplierBillNo),
      supplierInvoiceDate: when(delivery.supplierInvoiceDate),
      packageCount: delivery.packageCount.trim() === '' ? null : num(delivery.packageCount),
      driverName: text(delivery.driverName),
      orderedBy: text(delivery.orderedBy),
      referenceNo: text(delivery.referenceNo),
      lines: receiptLinesOf(rows, { lineIds: new Set(), reasons: {} }),
    }
  }

  const review = async () => {
    setTried(true)
    if (problems.length) {
      jumpTo('bookgrn-problems')
      return
    }
    setError(null)
    try {
      // The supplier as the sheet prints it, and the tax split the POs carry (all the same).
      const res = await api.get<Single<{ igst: string | number; cgst: string | number; supplier: GoodsReceiptSupplier | null }>>(`/purchase/orders/${orders[0].id}`)
      setFacts({ supplier: res.data.supplier, taxMode: Number(res.data.igst) > 0 ? 'IGST' : Number(res.data.cgst) > 0 ? 'CGST_SGST' : 'NONE' })
      preview.open()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not prepare the preview. Try again.'))
      jumpTo('bookgrn-error')
    }
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const body = payload()
      const res = editing
        ? await api.patch<{ message?: string; data: { id: string; grnNumber: string } }>(`/purchase/grn/${grnId}`, { ...body, editReason: editReason.trim() })
        : await api.post<{ message?: string; data: { id: string; grnNumber: string } }>('/purchase/grn', { ...body, poIds: orders.map((o) => o.id), requestId })
      const { failed } = (await attachmentsRef.current?.uploadPending(res.data.id)) ?? { failed: [] as string[] }
      const note = failed.length ? ` ${failed.length === 1 ? 'One file' : `${failed.length} files`} did not attach — add ${failed.length === 1 ? 'it' : 'them'} from the receipt.` : ''
      onSaved(`${res.message ?? `${res.data.grnNumber} saved.`}${note}`, { type: 'GRN', id: res.data.id }, { id: res.data.id, grnNumber: res.data.grnNumber })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : apiErrorMessage(err, 'Could not be sure the receipt was saved — check Goods Receipt before saving again.'))
      jumpTo('bookgrn-error')
      // A PO that changed meanwhile: its figures are read again.
      for (const id of ticked) loadOrder(id, stores).catch(() => {})
    } finally {
      setSaving(false)
    }
  }

  const buildPreview = (header: PrintHeader): GoodsReceiptPayload => {
    const sent = payload()
    const taxMode = facts?.taxMode ?? 'NONE'
    const lines = rows.map(({ line, alloc }, i) => {
      const l = sent.lines[i]
      const factor = l.inStockUnit || !line.uom ? 1 : Number(line.uomFactor) || 1
      const pieces = (q: number) => round3(Math.round(q * factor * 1000) / 1000)
      const received = pieces(l.receivedQty)
      const rate = Number(line.unitRate)
      const uomFactor = Number(line.uomFactor ?? 1) || 1
      const discountPct = Number(line.discount ?? 0)
      const gstPct = taxMode === 'NONE' ? 0 : Number(line.gstRate ?? 0)
      const gross = (received / uomFactor) * rate
      const discount = gross * (discountPct / 100)
      const taxable = gross - discount
      const sizes = (l.packQtys ?? []).map(pieces)
      const order = orders.find((o) => o.lines.some((x) => x.id === line.id))
      const store = stores.find((w) => w.id === alloc.warehouseId)
      return {
        id: `${line.id}:${alloc.key}`,
        poNumber: order?.poNumber ?? null,
        orderedQty: String(Number(line.qty)),
        receivedQty: String(received),
        rejectedQty: '0',
        acceptedQty: String(received),
        unitRate: String(rate),
        discountPct,
        gstPct,
        gross: round2(gross),
        discountAmount: round2(discount),
        taxable: round2(taxable),
        tax: round2(taxable * (gstPct / 100)),
        item: { ...line.item, hsnCode: line.item.hsnCode ?? null },
        uomFactor,
        uom: line.uom ? { symbol: line.uom.symbol } : null,
        warehouse: store ? { name: store.name } : null,
        poLine: { description: line.description ?? null, hsnCode: line.hsnCode ?? null },
        lot: lotPreview[alloc.key] ?? (alloc.lot || null),
        packs: sizes.length ? { count: sizes.length, packType: l.packType ?? 'BUNDLE', packUnit: l.packUnit ?? null, sizes } : null,
      }
    })
    const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((t, l) => t + pick(l), 0)
    const taxable = round2(sum((l) => l.taxable))
    const tax = round2(sum((l) => l.tax))
    const total = Math.round(taxable + tax)
    const me = currentUser() as { name?: string } | null
    return {
      company: header.company,
      template: header.template,
      grn: {
        grnNumber: (editing && editingGrn?.grnNumber) || nextNumbers?.grnNumber || PREVIEW_NUMBER,
        grnDate: sent.grnDate ?? new Date().toISOString(),
        vehicleNo: sent.vehicleNo,
        notes: sent.notes,
        gateEntryNo: sent.gateEntryNo,
        gateEntryDate: sent.gateEntryDate,
        challanNo: sent.challanNo,
        challanDate: sent.challanDate,
        supplierBillNo: sent.supplierBillNo,
        supplierInvoiceNo: null,
        supplierInvoiceDate: sent.supplierInvoiceDate,
        packageCount: sent.packageCount,
        driverName: sent.driverName,
        formNo: null,
        clientName: null,
        orderedBy: sent.orderedBy,
        referenceNo: sent.referenceNo,
        createdBy: me?.name ? { name: me.name } : null,
        po: null,
        orders: orders.map((o) => ({ id: o.id, poNumber: o.poNumber, poDate: (o as OrderDetail & { poDate?: string }).poDate ?? null })),
        supplier: facts?.supplier ?? null,
        lines,
      },
      totals: {
        subtotal: round2(sum((l) => l.gross)),
        discount: round2(sum((l) => l.discountAmount)),
        taxable,
        cgst: taxMode === 'CGST_SGST' ? round2(tax / 2) : 0,
        sgst: taxMode === 'CGST_SGST' ? round2(tax / 2) : 0,
        igst: taxMode === 'IGST' ? tax : 0,
        tax,
        roundOff: round2(total - (taxable + tax)),
        total,
        rejectedQty: 0,
      },
      totalInWords: amountInWords(total),
      taxMode,
    }
  }

  // ── Layout ───────────────────────────────────────────────────────────────────

  const input = (id: string, label: string, value: string, onChange: (v: string) => void, opts: { type?: string; required?: boolean; placeholder?: string; onBlur?: () => void } = {}) => (
    <div>
      <label className="form-label" htmlFor={id}>
        {label}
        {opts.required && <span className="text-destructive"> *</span>}
      </label>
      <input
        id={id}
        type={opts.type ?? 'text'}
        className="form-input"
        value={value}
        placeholder={opts.placeholder}
        onChange={(e) => onChange(e.target.value)}
        onBlur={opts.onBlur}
        aria-invalid={tried && opts.required && !value.trim() ? true : undefined}
      />
    </div>
  )

  return (
    <>
      {createPortal(
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-2 sm:p-6">
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Book GRN"
            className="glass-card po-form flex max-h-[calc(100vh-1rem)] w-full max-w-6xl flex-col overflow-hidden sm:max-h-[calc(100vh-3rem)]"
          >
            <div className="border-border flex items-start justify-between gap-3 border-b px-4 py-3 sm:px-5">
              <div className="flex items-start gap-3">
                <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
                  <PackageCheck size={18} className="text-primary" />
                </div>
                <div>
                  <h2 className="text-foreground text-lg font-semibold">{editing ? `Correct ${editingGrn?.grnNumber ?? 'GRN'}` : 'Book GRN'}</h2>
                  <p className="text-muted-foreground text-xs">One supplier challan covering several POs, booked as one goods receipt</p>
                </div>
              </div>
              <button type="button" className="btn-ghost h-8 w-8 p-0" onClick={onClose} aria-label="Close" disabled={saving}>
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-5">
              {error && (
                <div id="bookgrn-error" role="alert" className="border-destructive/40 bg-destructive/10 text-destructive flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
                  <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
                </div>
              )}
              {shown.length > 0 && (
                <div id="bookgrn-problems" role="alert" tabIndex={-1} className="border-destructive/40 bg-destructive/10 text-destructive rounded-lg border px-3 py-2 text-sm">
                  <p className="font-medium">Still to do before the preview:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {shown.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}

              {loading ? (
                <div className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
                  <Loader2 size={16} className="animate-spin" /> Loading the POs waiting for goods…
                </div>
              ) : (
                <>
                  <Section icon={ClipboardList} title="Supplier & POs">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <label className="form-label" htmlFor="bookgrn-supplier">
                          Supplier Name<span className="text-destructive"> *</span>
                        </label>
                        {editing ? (
                          <div className="form-input bg-muted/40">{supplierName || '—'}</div>
                        ) : (
                          <SmartSelect id="bookgrn-supplier" className="form-input" value={supplierId} onChange={(e) => chooseSupplier(e.target.value)} aria-invalid={tried && !supplierId ? true : undefined}>
                            <option value="">Pick the supplier</option>
                            {suppliers.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </SmartSelect>
                        )}
                      </div>
                      <div className="text-muted-foreground self-end pb-2 text-xs lg:col-span-2">
                        {editing
                          ? 'The POs of a receipt being corrected are fixed.'
                          : supplierId
                            ? `${pos.length} PO${pos.length === 1 ? '' : 's'} waiting · ${ticked.length} ticked · tick the ones this challan covers`
                            : 'Only suppliers with POs waiting for goods are listed.'}
                      </div>
                    </div>

                    {!editing && supplierId && pos.length > 0 && (
                      <div className="mt-3 max-w-xs">
                        <input
                          id="bookgrn-po-filter"
                          type="search"
                          className="form-input h-9"
                          value={poFilter}
                          onChange={(e) => setPoFilter(e.target.value)}
                          placeholder="Find a PO number"
                          aria-label="Find a PO number"
                        />
                      </div>
                    )}
                    {!editing && supplierId && (
                      <div className="border-border mt-3 overflow-x-auto rounded-lg border">
                        <table className="data-table w-full">
                          <thead>
                            <tr className="bg-secondary">
                              <th style={{ width: 36 }}>
                                <span className="sr-only">Tick</span>
                              </th>
                              <th>PO No</th>
                              <th>PO Date</th>
                              <th className="text-right">Lines</th>
                              <th className="text-right" title="Lines still waiting for goods">Still due</th>
                              <th>Location</th>
                            </tr>
                          </thead>
                          <tbody>
                            {shownPos.length === 0 && (
                              <tr>
                                <td colSpan={6} className="text-muted-foreground py-4 text-center text-sm">
                                  {pos.length === 0 ? 'No PO of this supplier is waiting for goods.' : `No PO number has "${poFilter.trim()}" in it.`}
                                </td>
                              </tr>
                            )}
                            {shownPos.map((o) => (
                              <tr key={o.id} className="cursor-pointer" onClick={() => togglePo(o.id)}>
                                <td onClick={(e) => e.stopPropagation()}>
                                  <input type="checkbox" data-po={o.id} checked={ticked.includes(o.id)} onChange={() => togglePo(o.id)} aria-label={`Tick ${o.poNumber}`} />
                                </td>
                                <td className="font-mono text-xs">{o.poNumber}</td>
                                <td className="text-xs">{o.poDate ? new Date(o.poDate).toLocaleDateString('en-GB') : '—'}</td>
                                <td className="text-right tabular-nums">{o.lines?.length ?? '—'}</td>
                                <td className="text-right tabular-nums">{o.lines ? `${stillDueOf(o)} line${stillDueOf(o) === 1 ? '' : 's'}` : '—'}</td>
                                <td className="text-xs">{o.deliveryWarehouse?.name ?? '—'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </Section>

                  <Section icon={Truck} title="Delivery Details">
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {input('bookgrn-date', 'Received on', delivery.grnDate, (v) => setField({ grnDate: v }), { type: 'date' })}
                      {input('bookgrn-time', 'At', delivery.grnTime, (v) => setField({ grnTime: v }), { type: 'time' })}
                      {input('bookgrn-vehicle', 'Vehicle number', delivery.vehicleNo, (v) => setField({ vehicleNo: v.toUpperCase() }), { placeholder: 'MH 04 AB 1234' })}
                      <div>
                        {input('bookgrn-challan', 'Challan number', delivery.challanNo, (v) => setField({ challanNo: v }), { required: true, onBlur: checkChallan })}
                        {challanTaken && <p className="text-destructive mt-1 text-xs">{challanTaken}</p>}
                      </div>
                      {input('bookgrn-challan-date', 'Challan date', delivery.challanDate, (v) => setField({ challanDate: v }), { type: 'date', required: true })}
                      {input('bookgrn-gate', 'Gate entry number', delivery.gateEntryNo, (v) => setField({ gateEntryNo: v }))}
                      {input('bookgrn-gate-date', 'Gate entry date', delivery.gateEntryDate, (v) => setField({ gateEntryDate: v }), { type: 'date' })}
                      {input('bookgrn-bill', 'Supplier bill number', delivery.supplierBillNo, (v) => setField({ supplierBillNo: v }))}
                      {input('bookgrn-bill-date', 'Supplier bill date', delivery.supplierInvoiceDate, (v) => setField({ supplierInvoiceDate: v }), { type: 'date' })}
                      <div>
                        <label className="form-label" htmlFor="bookgrn-packages">
                          Packages
                        </label>
                        <StepInput id="bookgrn-packages" className="form-input" value={delivery.packageCount} onValueChange={(v) => setField({ packageCount: v })} placeholder="0" />
                      </div>
                      {input('bookgrn-driver', 'Driver name', delivery.driverName, (v) => setField({ driverName: v }))}
                      {input('bookgrn-ordered-by', 'Ordered by', delivery.orderedBy, (v) => setField({ orderedBy: v }))}
                      {input('bookgrn-reference', 'Reference', delivery.referenceNo, (v) => setField({ referenceNo: v }))}
                      <div className="sm:col-span-2 lg:col-span-3">{input('bookgrn-notes', 'Note', delivery.notes, (v) => setField({ notes: v }))}</div>
                      {editing && (
                        <div className="sm:col-span-2 lg:col-span-4">
                          {input('bookgrn-edit-reason', 'Why is it being corrected?', editReason, setEditReason, { required: true })}
                        </div>
                      )}
                    </div>
                  </Section>

                  <Section icon={PackageCheck} title="What Arrived">
                    {orders.length === 0 ? (
                      <p className="text-muted-foreground py-4 text-center text-sm">Tick the POs above to enter what arrived against each.</p>
                    ) : (
                      <div className="space-y-5">
                        {orders.map((o) => (
                          <div key={o.id} data-po-block={o.id} className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h4 className="text-foreground font-mono text-sm font-semibold">{o.poNumber}</h4>
                              {!editing && (
                                <button type="button" className="btn-secondary h-8 text-xs" onClick={() => fillAsOrdered(o)}>
                                  Received as ordered
                                </button>
                              )}
                            </div>
                            <div className="hidden overflow-x-auto sm:block">
                              <table className="data-table w-full table-fixed">
                                <colgroup>
                                  <col style={{ width: '25%' }} />
                                  <col style={{ width: '8%' }} />
                                  <col style={{ width: '8%' }} />
                                  <col style={{ width: '8%' }} />
                                  <col style={{ width: '10%' }} />
                                  <col style={{ width: '15%' }} />
                                  <col style={{ width: '11%' }} />
                                  <col style={{ width: '11%' }} />
                                  <col style={{ width: '4%' }} />
                                </colgroup>
                                <thead>
                                  <tr className="divide-border/60 divide-x">
                                    <th>Item</th>
                                    <th className="text-right">Ordered</th>
                                    <th className="text-right">Received till now</th>
                                    <th className="text-right">Still due</th>
                                    <th className="text-right">Received qty</th>
                                    <th>Lot no</th>
                                    <th title="How many bundles, rolls or boxes it came in: a sticker for each">Packed as</th>
                                    <th>Location</th>
                                    <th>
                                      <span className="sr-only">Split across locations</span>
                                    </th>
                                  </tr>
                                </thead>
                                <tbody data-grid>
                                  {o.lines.map((line) => (
                                    <ReceiptLineRows
                                      key={line.id}
                                      line={line}
                                      allocs={entries[line.id] ?? NO_ALLOCS}
                                      storeOptions={line.sampleMaterialId ? storeOptions.sample : storeOptions.general}
                                      setAlloc={setAlloc}
                                      addAlloc={addAlloc}
                                      removeAlloc={removeAlloc}
                                      lotPreview={lotPreview}
                                    />
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            <div className="space-y-3 sm:hidden">
                              {o.lines.map((line) => (
                                <ReceiptLineCard
                                  key={line.id}
                                  line={line}
                                  allocs={entries[line.id] ?? NO_ALLOCS}
                                  storeOptions={line.sampleMaterialId ? storeOptions.sample : storeOptions.general}
                                  setAlloc={setAlloc}
                                  addAlloc={addAlloc}
                                  removeAlloc={removeAlloc}
                                  lotPreview={lotPreview}
                                />
                              ))}
                            </div>
                          </div>
                        ))}

                        {lotCards.length > 0 && (
                          <div role="region" aria-label="Lot Configuration" className="space-y-3">
                            <h4 className="text-foreground border-border flex items-center gap-2 border-t pt-3 text-sm font-semibold">
                              <Layers size={15} className="text-primary" /> Lot Configuration
                              <span className="text-muted-foreground text-xs font-normal">· each PO&rsquo;s goods get their own lot</span>
                            </h4>
                            {lotCards.map((c) => (
                              <LotLineCard
                                key={c.alloc.key}
                                no={c.no}
                                title={c.title}
                                unit={c.unit}
                                places={c.places}
                                received={num(c.alloc.received)}
                                packName={c.packName}
                                lot={{ packUomId: '', lotNumber: c.lot ?? '', rolls: c.rows }}
                                onChange={(patch) => {
                                  const next = patch.rolls ?? c.rows
                                  setAlloc(c.lineId, c.alloc.key, { rows: [...next, ...(c.alloc.rows ?? []).slice(next.length)] })
                                }}
                                columns={ROLL_COLUMNS}
                                keyOf={c.keyOf}
                                lotLabel="Lot No"
                                hideKey
                                firstNo={c.firstNo}
                                emptyText="Stickers by the item's own rule; numbered when saved."
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </Section>

                  <Section icon={Paperclip} title={editing ? 'Attachments' : 'Attachments *'}>
                    <div data-attachments>
                      <AttachmentsBox
                        ref={attachmentsRef}
                        basePath="/purchase/grn"
                        linkBasePath="/purchase/grn-attachments"
                        recordId={grnId}
                        onError={setError}
                        onCountChange={setAttachmentCount}
                      />
                    </div>
                  </Section>
                </>
              )}
            </div>

            <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 sm:px-5">
              <span className="text-muted-foreground text-xs">
                {orders.length ? `${orders.length} PO${orders.length === 1 ? '' : 's'} · ${rows.length} row${rows.length === 1 ? '' : 's'} arriving` : 'Nothing ticked yet'}
              </span>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
                  Cancel
                </button>
                <button type="button" className="btn-primary" onClick={() => void review()} disabled={saving} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S">
                  {saving ? <Loader2 size={15} className="animate-spin" /> : <PackageCheck size={15} />} Preview &amp; Confirm GRN
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
      <PreviewConfirmDialog
        preview={preview}
        docName="Goods Receipt"
        docType="GRN"
        number={editing ? editingGrn?.grnNumber : undefined}
        actionNote={editing ? 'Saving corrects the receipt and its stock.' : 'The GRN and each PO’s lot are given when you save, and the goods go into stock.'}
        onConfirm={() => save()}
      >
        {(header) => <GoodsReceiptDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </>
  )
}
