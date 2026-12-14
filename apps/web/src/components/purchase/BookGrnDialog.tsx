'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCheck, FileText, Loader2, PackageCheck, Save } from 'lucide-react'
import { amountInWords } from '@ld-erp/shared'
import { api, apiErrorMessage, ApiError, can, currentUser, type Paginated, type Single } from '@/lib/api'
import { canCloseShort } from '@/lib/access'
import { fetchEveryPage } from '@/lib/export'
import { newRequestId } from '@/lib/utils'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { useQtyRules } from '@/lib/qtyRules'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { GoodsReceiptDocument, type GoodsReceiptPayload, type GoodsReceiptSupplier } from '@/components/print/docs/GoodsReceiptDocument'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { defaultStoreFor, isSampleStore } from '@/components/purchase/sampleLines'
import type { ShadeFields } from '@/lib/items'
import {
  BLANK_DELIVERY,
  allocsFromSaved,
  defaultStoreId,
  factorOf,
  lotCardsOf,
  lotPreviewOf,
  nameInWords,
  num,
  qtyFmt,
  receiptLinesOf,
  receiptRowProblems,
  round2,
  round3,
  stockOf,
  text,
  typedIn,
  useChallanCheck,
  when,
  type Alloc,
  type Delivery,
  type EditingGrn,
  type LotCard,
  type OrderDetail,
  type OrderOption,
  type ReceiptRow,
  type Store,
} from '@/components/purchase/receiving/receiptLines'
import {
  AddressesRow,
  ArrivedLines,
  EditReasonBox,
  LotConfiguration,
  NewLocationDialog,
  NoteAndAttachments,
  OverOrderSection,
  PaperworkSection,
  ReceiptError,
  ReceiptFacts,
  ReceiptProblems,
  ReceiptWindow,
  ShortLinesSection,
  packSummaryOf,
  useStoreOptions,
  useSupplierAddresses,
  type OverLine,
  type ShortLine,
} from '@/components/purchase/receiving/ReceiptSections'
import {
  DRAFT_FILE_NOTE,
  DRAFT_FILES_NOT_KEPT,
  DRAFT_SAVED_MESSAGE,
  loadGrnDraft,
  restoreEntries,
  saveGrnDraft,
  stillWaiting,
  type GrnDraftPayload,
} from '@/components/purchase/receiving/grnDrafts'

/** A PO in the picker, with each line's item and how much of it is still due. */
type PickerLine = {
  pendingQty: string | number
  shortClosed: boolean
  item: { code?: string | null; name: string; uom?: { symbol: string } | null } & ShadeFields
}
type PickerOrder = OrderOption & { poDate?: string; lines?: PickerLine[] }
/**
 * What a PO is still waiting for: each item not closed short with something
 * still due (owner, 12 Dec 2026 — a bare count of lines told the store keeper
 * nothing; the items are what the challan in their hand lists).
 */
const dueLinesOf = (o: PickerOrder) => (o.lines ?? []).filter((l) => !l.shortClosed && Number(l.pendingQty) > 0)
/** A PO loaded in full, as the picker lists it: for a draft's PO older than the picker's newest 200. */
const pickerOf = (d: OrderDetail): PickerOrder => ({
  ...d,
  lines: d.lines.map((l) => ({ pendingQty: num(l.qty) - num(l.receivedQty), shortClosed: Boolean(l.shortClosed), item: { ...l.item, uom: l.uom } })),
})
/** Items shown in a PO's row before "+ N more". */
const DUE_SHOWN = 3

/*
 * Book GRN (owner, 11 Dec 2026): one supplier challan that covers several POs,
 * booked as ONE goods receipt. Each line keeps the PO line it receives, so every
 * PO's pending stays its own.
 *
 * It looks and works like Receive goods (owner, 12 Dec 2026: "only change is we
 * are making GRN for multiple POs, rest is same"): the same window, sections,
 * boxes, lines, lots, over and short lines, note and attachments — drawn by the
 * same pieces (receiving/ReceiptSections, receiving/receiptLines), so the two
 * cannot drift apart. The one difference: the supplier is picked and that
 * supplier's POs are ticked by hand (nothing is ticked for you), and What
 * Arrived lists each ticked PO's lines under its number.
 *
 * With `grnId` it corrects a receipt booked here: its POs are fixed.
 *
 * "Save draft" (owner, 14 Dec 2026) keeps what is typed on the server to finish
 * later; with `draftId` the window opens filled in from that draft, and booking
 * it removes the draft.
 */

/** At most this many POs on one GRN (the server says the same). */
const MAX_POS = 20
/** India Standard Time, for the date and time a saved receipt is shown at. */
const IST_MS = 330 * 60_000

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
  draftId,
  onDraftSaved,
}: {
  onClose: () => void
  onSaved: (message: string, stickers?: InwardRef, receipt?: { id: string; grnNumber: string }) => void
  /** A Book GRN receipt being corrected: its POs are fixed. */
  grnId?: string
  /** A saved draft to open filled in (Goods Receipt → Drafts → Open). */
  draftId?: string
  /** "Save draft" pressed and saved: the window closes and the page says where the draft is. */
  onDraftSaved?: (message: string) => void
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

  const [warehouses, setWarehouses] = useState<Store[]>([])
  /** Stores switched off in Masters: kept only so a correction can name the store its goods are already in. */
  const [retiredStores, setRetiredStores] = useState<Store[]>([])
  /** Locations added from this window, saved in Masters → Warehouses. */
  const [addedStores, setAddedStores] = useState<Store[]>([])
  const [newStore, setNewStore] = useState<{ name: string; for: { lineId: string; key: string } | 'shipping' } | null>(null)
  const [waiting, setWaiting] = useState<OrderOption[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [ticked, setTicked] = useState<string[]>([])
  const [poFilter, setPoFilter] = useState('')
  const [details, setDetails] = useState<Record<string, OrderDetail>>({})
  const [entries, setEntries] = useState<Record<string, Alloc[]>>({})
  const [vehicleNo, setVehicleNo] = useState('')
  const [grnDate, setGrnDate] = useState('')
  const [grnTime, setGrnTime] = useState('')
  const [notes, setNotes] = useState('')
  const [delivery, setDelivery] = useState<Delivery>(BLANK_DELIVERY)
  /** Somebody typed the Packages box, so it no longer follows the rows. */
  const [packagesTyped, setPackagesTyped] = useState(false)
  /** Which of the mill's locations the lorry arrived at — the old system's "Shipping Address". */
  const [shippingWarehouseId, setShippingWarehouseId] = useState('')
  /** Why each over line brought more than it needed, by order line (optional). */
  const [overReasons, setOverReasons] = useState<Record<string, string>>({})
  /** "Close the rest": the four closing roles, on a new receipt only. */
  const mayCloseRest = !editing && canCloseShort(currentUser()?.role)
  const [closeRest, setCloseRest] = useState<Set<string>>(() => new Set())
  const [closeRestReason, setCloseRestReason] = useState('')
  const toggleCloseRest = useCallback((lineId: string, on: boolean) => {
    setCloseRest((prev) => {
      const next = new Set(prev)
      if (on) next.add(lineId)
      else next.delete(lineId)
      return next
    })
  }, [])
  const [attachmentCount, setAttachmentCount] = useState(0)
  const [nextNumbers, setNextNumbers] = useState<{ grnNumber: string; lots: Array<{ poId: string; receiptLot: string }> } | null>(null)
  const [editReason, setEditReason] = useState('')
  const [editingGrn, setEditingGrn] = useState<EditingMulti | null>(null)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [draftSaving, setDraftSaving] = useState(false)
  /** The draft this window saves to: cleared when it was deleted meanwhile, so the next save makes a new one. */
  const [savedDraftId, setSavedDraftId] = useState(draftId)
  /** The supplier address a draft was saved with, chosen again when the addresses load. */
  const [preferAddressId, setPreferAddressId] = useState<string | null>(null)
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

  // ── Locations ──────────────────────────────────────────────────────────────

  const usedStoreIds = [...Object.values(entries).flatMap((rows) => rows.map((a) => a.warehouseId)), shippingWarehouseId].join(',')
  const keptRetired = useMemo(() => retiredStores.filter((w) => usedStoreIds.split(',').includes(w.id)), [retiredStores, usedStoreIds])
  const stores = useMemo(() => [...warehouses, ...addedStores.filter((a) => !warehouses.some((w) => w.id === a.id))], [warehouses, addedStores])
  const allStores = useMemo(() => [...stores, ...keptRetired], [stores, keptRetired])
  const storeOptionsFor = useStoreOptions(allStores, entries)
  const askNewStore = useCallback((lineId: string, key: string, typed: string) => setNewStore({ name: typed, for: { lineId, key } }), [])
  const onNewStore = can('masters', 'create') ? askNewStore : undefined

  // ── Loading ────────────────────────────────────────────────────────────────

  /** One PO's lines as Receive goods shows them, each starting with one empty row. */
  const loadOrder = useCallback(
    async (poId: string, list: Store[]) => {
      const res = await api.get<Single<OrderDetail>>(`/purchase/orders/${poId}?view=receiving`)
      const detail = res.data
      setDetails((prev) => ({ ...prev, [poId]: detail }))
      // The first PO ticked gives the delivery its defaults: where it arrived, and who ordered it.
      setShippingWarehouseId((prev) => prev || detail.deliveryWarehouse?.id || defaultStoreId(list))
      const asked = detail.orderedBy?.trim() ?? ''
      if (asked) setDelivery((d) => (d.orderedBy.trim() === '' ? { ...d, orderedBy: asked } : d))
      setEntries((prev) => {
        const next = { ...prev }
        for (const l of detail.lines) {
          if (next[l.id]) continue
          next[l.id] = [
            {
              key: makeKey(),
              warehouseId: defaultStoreFor(list, Boolean(l.sampleMaterialId), detail.deliveryWarehouse?.id ?? null, defaultStoreId),
              // Blank, never the quantity due: what arrived is counted, not assumed.
              received: '',
            },
          ]
        }
        return next
      })
      return detail
    },
    [makeKey],
  )

  useEffect(() => {
    let gone = false
    ;(async () => {
      try {
        const [w, sent, partly] = await Promise.all([
          // Every page of stores: a PO's delivery store (and a saved receipt's) must not go
          // missing past the first page, or the line quietly starts in another store (capped-lists audit, High).
          fetchEveryPage<Store>((page) => `/masters/warehouses?limit=200&page=${page}`).then((r) => ({ data: r.rows })),
          editing ? null : api.get<Paginated<OrderOption>>('/purchase/orders?status=SENT&limit=200&view=picker'),
          editing ? null : api.get<Paginated<OrderOption>>('/purchase/orders?status=PARTIALLY_RECEIVED&limit=200&view=picker'),
        ])
        if (gone) return
        const live = w.data.filter((s) => s.isActive !== false)
        setWarehouses(live)
        setRetiredStores(w.data.filter((s) => s.isActive === false))
        const open = [...(sent?.data ?? []), ...(partly?.data ?? [])]
        setWaiting(open)
        if (!editing && draftId) {
          // A draft: its supplier, what was typed, and each of its POs still waiting, ticked again.
          const d = await loadGrnDraft(draftId)
          if (gone) return
          const p: Partial<GrnDraftPayload> = d.payload ?? {}
          // Still waiting by the PO's own status: the picker lists hold only the newest 200 of each.
          const keep = d.poIds.filter((id) => stillWaiting(d.orders.find((o) => o.id === id)?.status))
          // Received in full, closed, or deleted since: named, so nobody wonders where it went.
          const dropped = d.poIds.filter((id) => !keep.includes(id)).map((id) => d.orders.find((o) => o.id === id)?.poNumber ?? 'A PO deleted since')
          setSupplierId(d.supplier.id)
          setVehicleNo(p.vehicleNo ?? '')
          setGrnDate(p.grnDate ?? '')
          setGrnTime(p.grnTime ?? '')
          setNotes(p.notes ?? '')
          // Set before the POs load: a PO fills only what is still blank.
          setDelivery({ ...BLANK_DELIVERY, ...(p.delivery ?? {}), challanNo: p.delivery?.challanNo ?? d.challanNo ?? '' })
          setPackagesTyped(Boolean(p.packagesTyped))
          if (p.shippingWarehouseId && live.some((s) => s.id === p.shippingWarehouseId)) setShippingWarehouseId(p.shippingWarehouseId)
          setPreferAddressId(p.supplierAddressId || null)
          setOverReasons(p.overReasons ?? {})
          setCloseRest(new Set(p.closeRest ?? []))
          setCloseRestReason(p.closeRestReason ?? '')
          const loaded = await Promise.all(keep.map((id) => loadOrder(id, live)))
          if (gone) return
          // A PO too old for the picker joins its list, so it can be seen and unticked.
          const openIds = new Set(open.map((o) => o.id))
          const missing = loaded.filter((o) => !openIds.has(o.id))
          if (missing.length) setWaiting((prev) => [...prev, ...missing.map(pickerOf)])
          const lineIds = new Set(loaded.flatMap((o) => o.lines.map((l) => l.id)))
          setEntries((prev) => ({ ...prev, ...restoreEntries(p.entries, lineIds, makeKey) }))
          setTicked(keep)
          if (dropped.length) {
            setError(`${dropped.join(', ')} ${dropped.length === 1 ? 'is' : 'are'} no longer waiting for goods — left out of this draft.`)
          }
        }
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
          const day = g.grnDate ? new Date(new Date(g.grnDate).getTime() + IST_MS).toISOString() : ''
          setGrnDate(day.slice(0, 10))
          setGrnTime(day.slice(11, 16))
          setVehicleNo(g.vehicleNo ?? '')
          setNotes(g.notes ?? '')
          setPackagesTyped(g.packageCount != null)
          setOverReasons(Object.fromEntries(g.lines.filter((l) => l.poLineId && l.overReceiptReason).map((l) => [l.poLineId as string, l.overReceiptReason as string])))
          setDelivery({
            gateEntryNo: g.gateEntryNo ?? '',
            gateEntryDate: g.gateEntryDate?.slice(0, 10) ?? '',
            challanNo: g.challanNo ?? '',
            challanDate: g.challanDate?.slice(0, 10) ?? '',
            supplierBillNo: g.supplierBillNo ?? '',
            supplierInvoiceNo: g.supplierInvoiceNo ?? '',
            supplierInvoiceDate: g.supplierInvoiceDate?.slice(0, 10) ?? '',
            packageCount: g.packageCount == null ? '' : String(g.packageCount),
            driverName: g.driverName ?? '',
            formNo: g.formNo ?? '',
            clientName: g.clientName ?? '',
            orderedBy: g.orderedBy ?? '',
            referenceNo: g.referenceNo ?? '',
          })
          // Matched back to a location by its address text: the receipt keeps only the frozen text.
          const shipSnapshot = g.shippingAddress?.trim()
          const shipMatch = shipSnapshot ? w.data.find((x) => (x.address ?? '').trim() === shipSnapshot) : undefined
          setShippingWarehouseId(shipMatch?.id ?? orders[0]?.deliveryWarehouse?.id ?? defaultStoreId(live))
        }
      } catch (err) {
        // A draft gone before it opened: what is typed here saves as a new receipt.
        if (draftId) setSavedDraftId(undefined)
        if (!gone) setError(apiErrorMessage(err, 'Could not load the purchase orders. Close and try again.'))
      } finally {
        if (!gone) setLoading(false)
      }
    })()
    return () => {
      gone = true
    }
  }, [editing, grnId, draftId, loadOrder, makeKey])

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
  /** The ones matching what is typed in the PO box — its number, or an item still due on it; ticked ones stay in view. */
  const shownPos = useMemo(() => {
    const q = poFilter.trim().toLowerCase()
    const matches = (o: PickerOrder) =>
      o.poNumber.toLowerCase().includes(q) || dueLinesOf(o).some((l) => `${l.item.code ?? ''} ${nameInWords(l.item)}`.toLowerCase().includes(q))
    return q ? pos.filter((o) => matches(o) || ticked.includes(o.id)) : pos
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

  /** The tick-all box over the tick column (owner, 12 Dec 2026): every PO shown, or none of them. */
  const allShownTicked = shownPos.length > 0 && shownPos.every((o) => ticked.includes(o.id))
  const someShownTicked = shownPos.some((o) => ticked.includes(o.id))
  const tickAllShown = () => {
    setError(null)
    if (allShownTicked) {
      const shownIds = new Set(shownPos.map((o) => o.id))
      setTicked((prev) => prev.filter((id) => !shownIds.has(id)))
      return
    }
    const adding = shownPos.filter((o) => !ticked.includes(o.id))
    const taking = adding.slice(0, Math.max(0, MAX_POS - ticked.length))
    if (taking.length < adding.length) setError(`One GRN holds at most ${MAX_POS} POs, so only the first ${MAX_POS} are ticked.`)
    if (!taking.length) return
    setTicked((prev) => [...prev, ...taking.map((o) => o.id)])
    for (const o of taking) if (!details[o.id]) loadOrder(o.id, stores).catch((err) => setError(apiErrorMessage(err, 'Could not load that PO.')))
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
  const allLines = useMemo(() => orders.flatMap((o) => o.lines), [orders])

  // The supplier's addresses: the receipt's own when correcting, else the first PO's.
  const {
    addresses: supplierAddresses,
    addressId: supplierAddressId,
    setAddressId: setSupplierAddressId,
  } = useSupplierAddresses(supplierId || null, editing ? editingGrn?.supplierAddress : orders[0]?.supplierAddress, preferAddressId)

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
  const canFillAsOrdered = (order: OrderDetail) =>
    !editing && order.lines.some((line) => !line.shortClosed && num(line.qty) - num(line.receivedQty) > 0 && (entries[line.id] ?? []).every((a) => String(a.received).trim() === ''))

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
    const date = grnDate || new Date().toISOString().slice(0, 10)
    api
      .get<{ data: { grnNumber: string; lots: Array<{ poId: string; receiptLot: string }> } | null }>(
        `/purchase/grn/next-numbers?poIds=${orders.map((o) => o.id).join(',')}&date=${date}`,
      )
      .then((res) => !gone && setNextNumbers(res.data))
      .catch(() => !gone && setNextNumbers(null))
    return () => {
      gone = true
    }
  }, [editing, orders, grnDate])

  /** Each new row's lot: its own PO's receipt lot, materials -01, -02 under it. */
  const lotPreview = useMemo(() => {
    const out: Record<string, string> = {}
    for (const o of orders) Object.assign(out, lotPreviewOf(o.lines, entries, nextNumbers?.lots.find((l) => l.poId === o.id)?.receiptLot))
    return out
  }, [orders, entries, nextNumbers])

  /** Each PO's Lot Configuration cards, numbered like its lines (1, 2…) and shown in that PO's own panel. */
  const lotCardsByPo = useMemo(() => {
    const out: Record<string, LotCard[]> = {}
    for (const o of orders) out[o.id] = lotCardsOf(o.lines, entries, lotPreview, { editing, places: (typed) => qtyRules.places(typed) })
    return out
  }, [orders, entries, lotPreview, editing, qtyRules])
  /** A PO's receipt lot: the one a new receipt will be given, or the saved receipt's. */
  const receiptLotOf = (poId: string) =>
    (!editing && nextNumbers?.lots.find((l) => l.poId === poId)?.receiptLot) ||
    lotCardsByPo[poId]?.find((c) => c.lot)?.lot?.replace(/-\d{2}(-\d{2}-\d{2})$/, '$1') ||
    null

  // How many packages came off the vehicle, from the rows' "Packed as", until somebody types a number.
  const packSummary = useMemo(() => packSummaryOf(allLines, entries), [allLines, entries])
  useEffect(() => {
    if (packagesTyped) return
    const v = packSummary.total > 0 ? String(packSummary.total) : ''
    setDelivery((d) => (d.packageCount === v ? d : { ...d, packageCount: v }))
  }, [packSummary.total, packagesTyped])

  /** Lines bringing more than they still need: what is extra, with its PO. */
  const overLines = useMemo(
    (): OverLine[] =>
      orders.flatMap((o) =>
        o.lines.flatMap((line) => {
          const pending = Math.max(0, num(line.qty) - num(line.receivedQty))
          const taking = (entries[line.id] ?? []).reduce((sum, a) => sum + stockOf(line, a), 0)
          return taking > pending + 0.0005
            ? [{ line, due: Number(pending.toFixed(3)), taking: Number(taking.toFixed(3)), extra: Number((taking - pending).toFixed(3)), poNumber: o.poNumber }]
            : []
        }),
      ),
    [orders, entries],
  )
  const overLineIds = useMemo(() => new Set(overLines.map((o) => o.line.id)), [overLines])

  /** Lines this receipt leaves short — something arrived, less than is due — for the four closing roles. */
  const shortLines = useMemo(
    (): ShortLine[] =>
      mayCloseRest
        ? orders.flatMap((o) =>
            o.lines.flatMap((line) => {
              if (line.shortClosed) return []
              const taking = (entries[line.id] ?? []).reduce((sum, a) => sum + stockOf(line, a), 0)
              const balance = num(line.qty) - num(line.receivedQty) - taking
              return taking > 0 && balance > 0.0005 ? [{ line, balance: Number(balance.toFixed(3)), poNumber: o.poNumber }] : []
            }),
          )
        : [],
    [mayCloseRest, orders, entries],
  )
  const closingRest = shortLines.filter((s) => closeRest.has(s.line.id)).map((s) => s.line)

  // ── The challan: one challan = one GRN (owner, 11 Dec 2026), said before Preview ──

  const { taken: challanTaken } = useChallanCheck({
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
      for (const p of receiptRowProblems(orderRows, allStores)) out.push(`${o.poNumber}: ${p}`)
    }
    if (!delivery.challanNo.trim()) out.push('Write the supplier\'s challan number')
    if (!delivery.challanDate) out.push('Pick the challan date')
    if (challanTaken) out.push(challanTaken)
    if (closingRest.length && !closeRestReason.trim()) out.push('Write the reason for closing the balance')
    if (editing && editReason.trim().length < 5) out.push('Say why this receipt is being corrected')
    return out
  }, [supplierId, ticked, orders, entries, allStores, delivery, challanTaken, closingRest.length, closeRestReason, attachmentCount, editing, editReason, qtyRules])
  const shown = tried ? problems : []

  // ── Saving ───────────────────────────────────────────────────────────────────

  const payload = () => {
    // The date and the time are typed separately and sent as one instant.
    const stamp = grnDate ? (grnTime ? `${grnDate}T${grnTime}` : grnDate) : undefined
    return {
      grnDate: stamp,
      vehicleNo: text(vehicleNo),
      notes: text(notes),
      supplierAddressId: supplierAddressId || null,
      shippingWarehouseId: shippingWarehouseId || null,
      ...(closingRest.length ? { closeRest: closingRest.map((l) => l.id), closeRestReason: closeRestReason.trim() } : {}),
      gateEntryNo: text(delivery.gateEntryNo),
      gateEntryDate: when(delivery.gateEntryDate),
      challanNo: text(delivery.challanNo),
      challanDate: when(delivery.challanDate),
      supplierBillNo: text(delivery.supplierBillNo),
      supplierInvoiceNo: text(delivery.supplierInvoiceNo),
      supplierInvoiceDate: when(delivery.supplierInvoiceDate),
      packageCount: delivery.packageCount.trim() === '' ? null : num(delivery.packageCount),
      driverName: text(delivery.driverName),
      formNo: text(delivery.formNo),
      clientName: text(delivery.clientName),
      orderedBy: text(delivery.orderedBy),
      referenceNo: text(delivery.referenceNo),
      lines: receiptLinesOf(rows, { lineIds: overLineIds, reasons: overReasons }),
    }
  }

  /** "Save draft" (owner, 14 Dec 2026): what is typed, kept to finish later. Needs only the supplier and a PO. */
  const saveDraft = async () => {
    if (!supplierId || !ticked.length) {
      setError('Pick the supplier and tick at least one PO to save a draft.')
      jumpTo('bookgrn-error')
      return
    }
    setDraftSaving(true)
    setError(null)
    try {
      const lineIds = new Set(allLines.map((l) => l.id))
      await saveGrnDraft({
        id: savedDraftId,
        kind: 'BOOK',
        supplierId,
        poIds: ticked,
        challanNo: delivery.challanNo,
        payload: {
          v: 1,
          entries: Object.fromEntries(Object.entries(entries).filter(([id]) => lineIds.has(id))),
          vehicleNo,
          grnDate,
          grnTime,
          notes,
          delivery,
          packagesTyped,
          supplierAddressId,
          shippingWarehouseId,
          overReasons,
          closeRest: [...closeRest],
          closeRestReason,
        },
      })
      onDraftSaved?.(DRAFT_SAVED_MESSAGE)
    } catch (err) {
      // Deleted meanwhile: the next press saves it as a new draft.
      if (err instanceof ApiError && err.code === 'DRAFT_NOT_FOUND') setSavedDraftId(undefined)
      setError(apiErrorMessage(err, 'Could not save the draft. Try again.'))
      jumpTo('bookgrn-error')
    } finally {
      setDraftSaving(false)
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
        : await api.post<{ message?: string; data: { id: string; grnNumber: string } }>('/purchase/grn', {
            ...body,
            poIds: orders.map((o) => o.id),
            requestId,
            ...(savedDraftId ? { draftId: savedDraftId } : {}),
          })
      const { failed } = (await attachmentsRef.current?.uploadPending(res.data.id)) ?? { failed: [] as string[] }
      const note = failed.length ? ` ${failed.length === 1 ? 'One file' : `${failed.length} files`} did not attach — add ${failed.length === 1 ? 'it' : 'them'} from the receipt.` : ''
      onSaved(`${res.message ?? `${res.data.grnNumber} saved.`}${note}`, { type: 'GRN', id: res.data.id }, { id: res.data.id, grnNumber: res.data.grnNumber })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : apiErrorMessage(err, 'Could not be sure the receipt was saved — check Goods Receipt before saving again.'))
      // The draft was booked or deleted meanwhile: the next press saves a new receipt (the challan rule still refuses a second one).
      if (err instanceof ApiError && err.code === 'DRAFT_GONE') setSavedDraftId(undefined)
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
      const store = allStores.find((w) => w.id === alloc.warehouseId)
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
    const reason = editReason.trim()
    return {
      company: header.company,
      template: header.template,
      grn: {
        grnNumber: (editing && editingGrn?.grnNumber) || nextNumbers?.grnNumber || PREVIEW_NUMBER,
        grnDate: sent.grnDate ?? new Date().toISOString(),
        vehicleNo: sent.vehicleNo,
        // A correction says so under its note, as saving writes it.
        notes: editing ? (sent.notes ? `${sent.notes}\n(corrected: ${reason})` : `(corrected: ${reason})`) : sent.notes,
        gateEntryNo: sent.gateEntryNo,
        gateEntryDate: sent.gateEntryDate,
        challanNo: sent.challanNo,
        challanDate: sent.challanDate,
        supplierBillNo: sent.supplierBillNo,
        supplierInvoiceNo: sent.supplierInvoiceNo,
        supplierInvoiceDate: sent.supplierInvoiceDate,
        packageCount: sent.packageCount,
        driverName: sent.driverName,
        formNo: sent.formNo,
        clientName: sent.clientName,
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

  // ── Layout: Receive goods' own, the POs ticked instead of one picked ───────────

  const poNumbers = orders.map((o) => o.poNumber).join(', ')

  return (
    <>
      <ReceiptWindow
        dialogRef={dialogRef}
        titleId="bookgrn-title"
        title={editing ? 'Correct a receipt' : 'Book GRN'}
        subtitle={
          editing
            ? editingGrn
              ? `Correcting ${editingGrn.grnNumber} — ${poNumbers} — ${supplierName || 'supplier not named'}`
              : 'Opening the receipt…'
            : orders.length
              ? `${draftId ? 'Draft · ' : ''}Against ${poNumbers} — ${supplierName}`
              : draftId
                ? loading
                  ? 'Opening the draft…'
                  : 'A saved draft — tick the POs this challan covers'
                : 'One supplier challan covering several POs, booked as one goods receipt'
        }
        saveLabel={editing ? 'Save correction' : 'Book GRN'}
        editing={editing}
        saving={saving}
        saveDisabled={saving || loading}
        onSave={() => void review()}
        onClose={onClose}
        draftAction={
          editing ? undefined : (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void saveDraft()}
              disabled={draftSaving || saving || loading}
              title="Keep what is typed here and finish it later — nothing is received until it is booked"
            >
              {draftSaving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save draft
            </button>
          )
        }
      >
        <ReceiptError id="bookgrn-error" error={error} />
        <ReceiptProblems id="bookgrn-problems" problems={shown} />

        {editing && <EditReasonBox id="bookgrn-edit-reason" value={editReason} onChange={setEditReason} />}

        {loading ? (
          <div className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
            <Loader2 size={16} className="animate-spin" /> Loading the POs waiting for goods…
          </div>
        ) : (
          <>
            <Section icon={FileText} title="Purchase &amp; Supplier Details">
              <ReceiptFacts
                supplierFirst
                idPrefix="bookgrn"
                grnNumber={editing ? (editingGrn?.grnNumber ?? '') : (nextNumbers?.grnNumber ?? '')}
                confirmNote={!editing && Boolean(nextNumbers)}
                poField={
                  editing ? (
                    <input className="form-input text-muted-foreground h-9" value={poNumbers} placeholder="Loading…" disabled title={poNumbers || undefined} />
                  ) : (
                    // One box (owner, 12 Dec 2026): typing a PO number here narrows the list below.
                    <input
                      id="bookgrn-po-filter"
                      type="search"
                      className="form-input h-9"
                      value={poFilter}
                      onChange={(e) => setPoFilter(e.target.value)}
                      placeholder={supplierId ? 'Find a PO or item' : 'Pick the supplier first'}
                      disabled={!supplierId}
                      autoComplete="off"
                    />
                  )
                }
                supplierField={
                  editing ? (
                    <input className="form-input text-muted-foreground h-9" value={supplierName} disabled placeholder="—" />
                  ) : (
                    <SmartSelect id="bookgrn-supplier" className="form-input h-9" value={supplierId} onChange={(e) => chooseSupplier(e.target.value)}>
                      <option value="">Choose…</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </SmartSelect>
                  )
                }
                supplierId={supplierId || undefined}
                supplierName={supplierName || undefined}
                vehicleNo={vehicleNo}
                onVehicleNo={setVehicleNo}
                grnDate={grnDate}
                onGrnDate={setGrnDate}
                grnTime={grnTime}
                onGrnTime={setGrnTime}
              />

              {/* The one thing Receive goods does not have: this supplier's POs, ticked by hand. */}
              {!editing && supplierId && (
                <div className="mt-3 space-y-2">
                  <div className="flex justify-end">
                    <span className="text-muted-foreground text-xs">
                      {pos.length} PO{pos.length === 1 ? '' : 's'} waiting · {ticked.length} ticked · tick the ones this challan covers
                    </span>
                  </div>
                  <div className="border-border overflow-x-auto rounded-lg border">
                    <table className="data-table table-compact w-full">
                      <thead>
                        <tr className="divide-border/60 divide-x">
                          <th style={{ width: 36 }}>
                            <input
                              type="checkbox"
                              data-po-all
                              checked={allShownTicked}
                              ref={(el) => {
                                if (el) el.indeterminate = someShownTicked && !allShownTicked
                              }}
                              onChange={tickAllShown}
                              disabled={!shownPos.length}
                              aria-label="Tick all POs shown"
                              title="Tick all POs shown"
                            />
                          </th>
                          <th>PO No</th>
                          <th>PO Date</th>
                          <th title="Each item this PO is still waiting for, and how much">Items still due</th>
                          <th>Location</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shownPos.length === 0 && (
                          <tr>
                            <td colSpan={5} className="text-muted-foreground py-4 text-center text-sm">
                              {pos.length === 0 ? 'No PO of this supplier is waiting for goods.' : `No PO or item matches "${poFilter.trim()}".`}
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
                            <td>
                              {(() => {
                                const due = dueLinesOf(o)
                                if (!due.length) return <span className="text-muted-foreground text-xs">Nothing due</span>
                                const line = (l: PickerLine) => `${nameInWords(l.item)} — ${qtyFmt(Number(l.pendingQty))} ${l.item.uom?.symbol ?? ''}`.trim()
                                return (
                                  <ul className="space-y-0.5 text-xs" title={due.length > DUE_SHOWN ? due.map(line).join('\n') : undefined}>
                                    {due.slice(0, DUE_SHOWN).map((l, i) => (
                                      <li key={i}>
                                        <span className="text-foreground">{nameInWords(l.item)}</span>
                                        <span className="text-muted-foreground tabular-nums">
                                          {' '}
                                          — {qtyFmt(Number(l.pendingQty))} {l.item.uom?.symbol ?? ''}
                                        </span>
                                      </li>
                                    ))}
                                    {due.length > DUE_SHOWN && <li className="text-muted-foreground">+ {due.length - DUE_SHOWN} more</li>}
                                  </ul>
                                )
                              })()}
                            </td>
                            <td className="text-xs">{o.deliveryWarehouse?.name ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {supplierId && (
                <AddressesRow
                  showSupplier
                  supplierAddresses={supplierAddresses}
                  supplierAddressId={supplierAddressId}
                  onSupplierAddress={setSupplierAddressId}
                  fallbackAddress={editing ? editingGrn?.supplierAddress : orders[0]?.supplierAddress}
                  stores={stores}
                  allStores={allStores}
                  retiredCount={keptRetired.length}
                  shippingWarehouseId={shippingWarehouseId}
                  onShipping={setShippingWarehouseId}
                  onNewShipping={onNewStore ? (typed) => setNewStore({ name: typed, for: 'shipping' }) : undefined}
                />
              )}
            </Section>

            <PaperworkSection
              idPrefix="bookgrn"
              editing={editing}
              loading={loading}
              delivery={delivery}
              setField={setField}
              onPackagesTyped={setPackagesTyped}
              packagesTyped={packagesTyped}
              packSummary={packSummary}
              challanTaken={challanTaken}
            />

            {!supplierId && !editing && (
              <p className="text-muted-foreground py-10 text-center text-sm">Pick the supplier above, then tick the POs this challan covers.</p>
            )}

            {supplierId && (
              <Section icon={PackageCheck} title="What Arrived">
                {orders.length === 0 && <p className="text-muted-foreground py-6 text-center text-sm">Tick the POs above to see what&rsquo;s due.</p>}
                {/* One panel a PO (owner, 12 Dec 2026): its number on top, then its lines, then its
                  own Lot Configuration — so every lot card sits under the PO and line it belongs to. */}
                {orders.map((o) => {
                  const lot = receiptLotOf(o.id)
                  const poDate = (o as OrderDetail & { poDate?: string }).poDate
                  return (
                    <section key={o.id} data-po-block={o.id} aria-label={`What arrived on ${o.poNumber}`} className="border-border overflow-hidden rounded-xl border">
                      <div className="bg-secondary/40 border-border flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                          <h4 className="text-foreground font-mono text-sm font-semibold">{o.poNumber}</h4>
                          <span className="text-muted-foreground text-xs">
                            {poDate ? `${new Date(poDate).toLocaleDateString('en-GB')} · ` : ''}
                            {o.lines.length} line{o.lines.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        {canFillAsOrdered(o) && (
                          <button
                            type="button"
                            className="btn-secondary h-8 px-3 text-xs"
                            onClick={() => fillAsOrdered(o)}
                            title="Put each line's still-due quantity in the blank Received boxes"
                          >
                            <CheckCheck size={14} /> Received as ordered
                          </button>
                        )}
                      </div>
                      <div className="space-y-3 p-3">
                        <ArrivedLines
                          lines={o.lines}
                          entries={entries}
                          storeOptionsFor={storeOptionsFor}
                          setAlloc={setAlloc}
                          addAlloc={addAlloc}
                          removeAlloc={removeAlloc}
                          lotPreview={lotPreview}
                          onNewStore={onNewStore}
                        />
                        <LotConfiguration
                          forWhat={o.poNumber}
                          lotCards={lotCardsByPo[o.id] ?? []}
                          setAlloc={setAlloc}
                          lotNote={
                            lot ? (
                              <>
                                Receipt lot <span className="text-foreground font-mono">{lot}</span>
                                {editing ? '' : ' · confirmed when you save'}
                              </>
                            ) : (
                              'Lots are given when you save'
                            )
                          }
                        />
                      </div>
                    </section>
                  )
                })}
                <OverOrderSection overLines={overLines} reasons={overReasons} onReason={(id, value) => setOverReasons((prev) => ({ ...prev, [id]: value }))} />
                <ShortLinesSection shortLines={shortLines} closeRest={closeRest} onToggle={toggleCloseRest} reason={closeRestReason} onReason={setCloseRestReason} />
                <NoteAndAttachments
                  notesId="bookgrn-notes"
                  notes={notes}
                  onNotes={setNotes}
                  editing={editing}
                  attachmentsRef={attachmentsRef}
                  attachmentCount={attachmentCount}
                  recordId={grnId}
                  onError={setError}
                  onCountChange={setAttachmentCount}
                  fileNote={draftId ? DRAFT_FILE_NOTE : !editing && attachmentCount > 0 ? DRAFT_FILES_NOT_KEPT : undefined}
                />
              </Section>
            )}
          </>
        )}
      </ReceiptWindow>
      <NewLocationDialog
        ask={newStore}
        onClose={() => setNewStore(null)}
        onCreated={(row) => {
          const asked = newStore?.for
          // One saved switched off is in the master, but not somewhere goods can arrive.
          if (row.isActive === false) return
          setAddedStores((prev) => [...prev.filter((w) => w.id !== row.id), row])
          if (asked === 'shipping') setShippingWarehouseId(row.id)
          else if (asked) {
            // Into the row only when it is the right kind: a sample's goods go only to a sample store.
            const sample = Boolean(allLines.find((l) => l.id === asked.lineId)?.sampleMaterialId)
            if (isSampleStore(row) === sample) setAlloc(asked.lineId, asked.key, { warehouseId: row.id })
          }
        }}
      />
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
