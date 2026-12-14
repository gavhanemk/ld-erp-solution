'use client'

import { newRequestId } from '@/lib/utils'
import { useQtyRules } from '@/lib/qtyRules'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PackageCheck, ClipboardList, FileText, CheckCheck, Loader2, Save } from 'lucide-react'
import { api, apiErrorMessage, ApiError, can, currentUser, type Paginated, type Single } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { canCloseShort } from '@/lib/access'
import { amountInWords } from '@ld-erp/shared'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import { GoodsReceiptDocument, type GoodsReceiptLine, type GoodsReceiptPayload, type GoodsReceiptSupplier } from '@/components/print/docs/GoodsReceiptDocument'
import { Section } from '@/components/purchase/PurchaseOrderDialog'
import type { AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import type { InwardRef } from '@/components/packages/InwardStickers'
import { defaultStoreFor, isSampleStore } from '@/components/purchase/sampleLines'
import {
  OrderOption,
  OrderLine,
  OrderDetail,
  Alloc,
  round3,
  qtyFmt,
  factorOf,
  stockOf,
  typedIn,
  packQtysOf,
  Delivery,
  BLANK_DELIVERY,
  num,
  text,
  when,
  toDateInput,
  toTimeInput,
  EditingGrn,
  Store,
  defaultStoreId,
  ReceiptRow,
  SheetFacts,
  round2,
  stickerSizes,
  nameInWords,
  lotPreviewOf,
  lotCardsOf,
  receiptLinesOf,
  allocsFromSaved,
  useChallanCheck,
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
  ReceiptWindow,
  ShortLinesSection,
  packSummaryOf,
  useStoreOptions,
  useSupplierAddresses,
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

export function ReceiveGoodsDialog({
  onClose,
  onSaved,
  poId: startOn,
  grnId,
  draftId,
  onDraftSaved,
}: {
  onClose: () => void
  /**
   * `stickers`: a new receipt, for its sticker window. `receipt`: a new
   * receipt's id and number, for the quality-check prompt. A correction has
   * neither.
   */
  onSaved: (
    message: string,
    stickers?: InwardRef,
    receipt?: { id: string; grnNumber: string }
  ) => void
  /**
   * The order to open on, when the screen already knows which one.
   *
   * Pressing "Receive goods" against a row on a list has already answered the
   * first question the form asks. Making somebody answer it again in a dropdown
   * is a chance to pick the wrong order, not a confirmation.
   */
  poId?: string
  /**
   * A receipt already on the books, to correct rather than raise fresh.
   *
   * Its own order is fixed — that cannot be changed here — but everything
   * else, quantities included, can be. Takes over from `poId` entirely: the
   * two are never both passed.
   */
  grnId?: string
  /** A saved draft to open filled in (Goods Receipt → Drafts → Open, 14 Dec 2026): its PO is fixed. */
  draftId?: string
  /** "Save draft" pressed and saved: the window closes and the page says where the draft is. */
  onDraftSaved?: (message: string) => void
}) {
  const editing = Boolean(grnId)
  const [orders, setOrders] = useState<OrderOption[]>([])
  const qtyRules = useQtyRules()
  const [warehouses, setWarehouses] = useState<Store[]>([])
  /*
   * Locations added from this form (10 Dec 2026), saved in Masters →
   * Warehouses. Kept apart from `warehouses` on purpose: the order loads
   * again whenever that list changes, which would wipe every quantity typed.
   */
  const [addedStores, setAddedStores] = useState<Store[]>([])
  /** The "Add new location" window: the name typed, and the row (or the shipping box) that asked. */
  const [newStore, setNewStore] = useState<{ name: string; for: { lineId: string; key: string } | 'shipping' } | null>(null)
  /*
   * Stores switched off in Masters. Never offered for new goods — they are
   * kept only so a receipt being corrected can still name the store it
   * already put its goods in, rather than coming up blank.
   */
  const [retiredStores, setRetiredStores] = useState<Store[]>([])
  const [loadingLists, setLoadingLists] = useState(true)

  const [poId, setPoId] = useState(startOn ?? '')
  const [order, setOrder] = useState<OrderDetail | null>(null)
  const [loadingOrder, setLoadingOrder] = useState(false)

  /** A draft being opened: what it kept, put back once its PO has drawn its lines. */
  const draftToRestore = useRef<Partial<GrnDraftPayload> | null>(null)
  /** The draft this window saves to: cleared when it was deleted meanwhile, so the next save makes a new one. */
  const [savedDraftId, setSavedDraftId] = useState(draftId)
  const [draftSaving, setDraftSaving] = useState(false)
  /** The supplier address a draft was saved with, chosen again when the addresses load. */
  const [preferAddressId, setPreferAddressId] = useState<string | null>(null)

  const [entries, setEntries] = useState<Record<string, Alloc[]>>({})
  const [vehicleNo, setVehicleNo] = useState('')
  const [grnDate, setGrnDate] = useState('')
  /** The GRN No and receipt lot a new receipt will be given, shown before saving. */
  const [nextNumbers, setNextNumbers] = useState<{ grnNumber: string; receiptLot: string } | null>(null)
  const [grnTime, setGrnTime] = useState('')
  const [notes, setNotes] = useState('')
  const [delivery, setDelivery] = useState<Delivery>(BLANK_DELIVERY)
  /** The challan a receipt being corrected was saved with: keeping it is not asked about again. */
  const [savedChallan, setSavedChallan] = useState<string | null>(null)
  // The "Ordered by" the order last filled in, so picking another order replaces it.
  const filledOrderedBy = useRef('')
  /** Somebody typed the Packages box, so it no longer follows the rows. */
  const [packagesTyped, setPackagesTyped] = useState(false)

  /*
   * Which of the supplier's addresses this delivery's own paperwork names.
   *
   * Defaults to the order's own billing address — that is where it was
   * ordered from, and is right most of the time. Offered as a change rather
   * than fixed, because a supplier with more than one branch routinely ships
   * from whichever one has the stock, and the bill that follows has to be
   * checked against the address that is actually on it.
   */
  const {
    addresses: supplierAddresses,
    addressId: supplierAddressId,
    setAddressId: setSupplierAddressId,
  } = useSupplierAddresses(order?.supplier?.id, order?.supplierAddress, preferAddressId)

  /*
   * Which of the mill's own stores this delivery actually arrived at — the
   * old system's "Shipping Address". Defaults to the order's own delivery
   * warehouse, and can be changed when the lorry turned up somewhere else.
   */
  const [shippingWarehouseId, setShippingWarehouseId] = useState('')

  const attachmentsRef = useRef<AttachmentsBoxHandle>(null)
  const [attachmentCount, setAttachmentCount] = useState(0)

  const [saving, setSaving] = useState(false)

  // Escape closes this window only (not one behind it, nor while saving); the
  // page behind does not scroll; Tab goes round inside, and focus goes back
  // to the button that opened it.
  useEscape(() => {
    if (!saving) onClose()
  })
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)
  const [error, setError] = useState<string | null>(null)

  /*
   * A note on why this receipt books in more than the order asked for.
   *
   * Never required and never demanded — a delivery can run over or short by
   * any amount and still save. The box appears on its own once the numbers
   * typed exceed the order, as somewhere to put the explanation if there is
   * one worth keeping.
   */
  const [overReceiptReason, setOverReceiptReason] = useState('')
  /** Why each over line brought more than it needed, by order line (optional; 9 Dec 2026). */
  const [overReasons, setOverReasons] = useState<Record<string, string>>({})

  /**
   * "Close the rest": lines whose balance after this receipt is not coming,
   * with one reason. Super Admin, Admin, MD and Store Manager only, and on a
   * new receipt only (a saved one is closed from the order instead).
   */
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

  /** Why an already-booked receipt is being corrected. Required on every edit. */
  const [editReason, setEditReason] = useState('')

  /*
   * Preview, then Confirm & Save (5 Dec 2026): the buttons that used to save
   * open the note as it will print, and only its Confirm & Save saves.
   * `facts` are what the note names that the form never loads (SheetFacts),
   * asked for once an order is open so the preview is ready when Save is.
   */
  const preview = usePreviewConfirm()
  // One per open window: a double press or a retry saves one receipt (owner, 11 Dec 2026).
  const requestId = useRef(newRequestId()).current
  const [facts, setFacts] = useState<SheetFacts | null>(null)
  const factsAsked = useRef<{ key: string; promise: Promise<SheetFacts> } | null>(null)

  /** Rows need a stable key of their own — two rows can hold the same store. */
  const nextKey = useRef(0)
  const makeKey = () => `a${nextKey.current++}`

  /*
   * The store lists, built once per set of warehouses.
   *
   * There is one of these dropdowns on every allocation row, and every
   * keystroke in a quantity box re-renders the whole table — so the full
   * option list was being rebuilt for each dropdown on each character typed.
   * Elements are immutable, so the one array is safe to hand to all of them.
   *
   * Two of them now: the sample stores, for a line bought for a sample, and
   * every other store, for every other line. The server refuses a line in the
   * wrong kind either way round, so neither list offers a store the save
   * would only throw back.
   */
  const usedStoreIds = [
    ...Object.values(entries).flatMap((rows) => rows.map((a) => a.warehouseId)),
    shippingWarehouseId,
  ].join(',')
  const keptRetired = useMemo(
    () => retiredStores.filter((w) => usedStoreIds.split(',').includes(w.id)),
    [retiredStores, usedStoreIds]
  )
  const stores = useMemo(
    () => [...warehouses, ...addedStores.filter((a) => !warehouses.some((w) => w.id === a.id))],
    [warehouses, addedStores]
  )
  const allStores = useMemo(() => [...stores, ...keptRetired], [stores, keptRetired])
  const storeOptionsFor = useStoreOptions(allStores, entries)

  // Only orders that have actually been sent can be received against, so those
  // are the only ones offered. A draft in this list would be a door the server
  // is certain to shut.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        /*
         * Correcting a receipt does not need the picker.
         *
         * The order is already decided — the dropdown is replaced by a
         * disabled box showing its number — so the two hundred-row order
         * queries behind it were fetched, waited for, and thrown away every
         * time somebody opened a correction. They were also the slowest part
         * of opening it: the receipt's own lines cannot be drawn until this
         * resolves, because the Store dropdowns need the warehouses.
         *
         * The stores are still wanted either way. Asking for one list instead
         * of three is most of the wait gone.
         */
        let draftFailed: string | null = null
        const [w, sent, partly, draft] = await Promise.all([
          // Every page of stores: the PO's delivery store (and a saved receipt's) must not go
          // missing past the first page, or the line quietly starts in another store (capped-lists audit, High).
          fetchEveryPage<Store>((page) => `/masters/warehouses?limit=200&page=${page}`).then((r) => ({ data: r.rows })),
          editing
            ? null
            : fetchEveryPage<OrderOption>((page) => `/purchase/orders?status=SENT&limit=100&view=picker&page=${page}`).then((r) => ({ data: r.rows })),
          editing
            ? null
            : fetchEveryPage<OrderOption>((page) => `/purchase/orders?status=PARTIALLY_RECEIVED&limit=100&view=picker&page=${page}`).then((r) => ({ data: r.rows })),
          !editing && draftId
            ? loadGrnDraft(draftId).catch((err) => {
                draftFailed = apiErrorMessage(err, 'Could not open the draft.')
                return null
              })
            : null,
        ])
        if (cancelled) return
        const open = [...(sent?.data ?? []), ...(partly?.data ?? [])]
        setOrders(open)
        // Only the stores in use. A store switched off in Masters is not
        // somewhere goods can arrive, and listing it beside the real one is
        // how a delivery ends up booked into a godown that no longer exists.
        setWarehouses(w.data.filter((x) => x.isActive !== false))
        setRetiredStores(w.data.filter((x) => x.isActive === false))
        if (draft) {
          // The paperwork now; the rows once the PO below has drawn its lines.
          const p: Partial<GrnDraftPayload> = draft.payload ?? {}
          setVehicleNo(p.vehicleNo ?? '')
          setGrnDate(p.grnDate ?? '')
          setGrnTime(p.grnTime ?? '')
          setNotes(p.notes ?? '')
          setDelivery({ ...BLANK_DELIVERY, ...(p.delivery ?? {}), challanNo: p.delivery?.challanNo ?? draft.challanNo ?? '' })
          setPackagesTyped(Boolean(p.packagesTyped))
          setPreferAddressId(p.supplierAddressId || null)
          const po = draft.poIds[0]
          // Still waiting by the PO's own status: the picker lists hold only the newest 100 of each.
          if (po && stillWaiting(draft.orders.find((o) => o.id === po)?.status)) {
            draftToRestore.current = p
            setPoId(po)
          } else {
            const number = draft.orders[0]?.poNumber ?? 'Its PO'
            setError(`${number} is no longer waiting for goods — this draft cannot be booked. Delete it from Drafts.`)
          }
        } else if (draftFailed) {
          // Booked or deleted before it opened: nothing here is tied to it any more.
          setSavedDraftId(undefined)
          setError(draftFailed)
        }
      } catch {
        if (!cancelled) setError('Could not load the open purchase orders.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [editing, draftId])

  useEffect(() => {
    // A receipt being corrected loads through the effect below instead —
    // this one exists to turn a freshly-picked order into a blank receipt,
    // which is not what an edit is. That includes its note: clearing it here
    // too would wipe the reason the correction loaded, whenever the store
    // list arrived after the receipt did.
    if (editing) return

    // A fresh order starts with a blank note — carrying one over from
    // whatever order was open before would attach it to the wrong receipt.
    setOverReceiptReason('')
    setOverReasons({})
    setCloseRest(new Set())
    setCloseRestReason('')

    if (!poId) {
      setOrder(null)
      setEntries({})
      return
    }

    let cancelled = false
    setLoadingOrder(true)
    setError(null)

    void (async () => {
      try {
        const res = await api.get<Single<OrderDetail>>(`/purchase/orders/${poId}?view=receiving`)
        if (cancelled) return

        const detail = res.data
        setOrder(detail)

        // "Ordered by" comes from the order (10 Dec 2026): into an empty box,
        // or one still holding the last order's, never over a name typed here.
        const asked = detail.orderedBy?.trim() ?? ''
        const previous = filledOrderedBy.current
        setDelivery((d) => (d.orderedBy.trim() === '' || d.orderedBy === previous ? { ...d, orderedBy: asked } : d))
        filledOrderedBy.current = asked

        // Where the supplier was told to deliver is the sensible default —
        // and "Store" when the order names no store (Location "Head office").
        // The store keeper can move any line somewhere else.
        const fallback = detail.deliveryWarehouse?.id ?? defaultStoreId(warehouses)
        setShippingWarehouseId(fallback)

        setEntries(
          Object.fromEntries(
            detail.lines.map((l) => {
              return [
                l.id,
                [
                  {
                    key: makeKey(),
                    // Per line, not the one store for all: a sample's line
                    // starts in a sample store, and an ordinary line on an
                    // order delivered to the sample store starts in "Store".
                    warehouseId: defaultStoreFor(
                      warehouses,
                      Boolean(l.sampleMaterialId),
                      detail.deliveryWarehouse?.id ?? null,
                      defaultStoreId
                    ),
                    // Blank, not the quantity still due. Pre-filling the full
                    // amount reads as a confirmation that everything ordered
                    // has arrived — the one thing a store keeper is here to
                    // check, not assume.
                    received: '',
                  },
                ],
              ]
            })
          )
        )

        const saved = draftToRestore.current
        if (saved) {
          draftToRestore.current = null
          const lineIds = new Set(detail.lines.map((l) => l.id))
          setEntries((prev) => ({ ...prev, ...restoreEntries(saved.entries, lineIds, makeKey) }))
          if (saved.shippingWarehouseId && warehouses.some((x) => x.id === saved.shippingWarehouseId)) setShippingWarehouseId(saved.shippingWarehouseId)
          setOverReasons(saved.overReasons ?? {})
          setCloseRest(new Set(saved.closeRest ?? []))
          setCloseRestReason(saved.closeRestReason ?? '')
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Could not open that order.')
          setOrder(null)
        }
      } finally {
        if (!cancelled) setLoadingOrder(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [poId, warehouses, editing])

  /*
   * Loads a receipt already on the books, for correcting rather than raising
   * fresh. Everything the create path builds from a freshly-picked order —
   * `order`, the per-line rows, the paperwork, both addresses — is built here
   * instead from the receipt itself and the order it was raised against.
   */
  useEffect(() => {
    if (!grnId) return

    let cancelled = false
    setLoadingOrder(true)
    setError(null)

    void (async () => {
      try {
        const res = await api.get<Single<EditingGrn>>(`/purchase/grn/${grnId}?view=editing`)
        if (cancelled) return

        const g = res.data
        const po = g.po
        if (!po) throw new Error('The order this receipt was raised against no longer exists.')

        const detail: OrderDetail = {
          id: po.id,
          poNumber: po.poNumber,
          status: po.status,
          supplier: po.supplier,
          deliveryWarehouse: po.deliveryWarehouse,
          supplierAddress: po.supplierAddress,
          lines: po.lines.map((l) => ({
            ...l,
            // What every other receipt against this line already accounts
            // for — this receipt's own lines are left out on purpose, the
            // same way saving the correction leaves them out.
            receivedQty: g.otherReceived[l.id] ?? 0,
            pendingQty: 0,
          })),
        }
        setOrder(detail)

        const byPoLine = allocsFromSaved(g.lines, detail.lines, makeKey)
        // A line this receipt never touched still gets a row — empty, same
        // as a fresh receipt, in the same store a fresh receipt would start
        // it in — so it can be added without reopening later.
        const fallback = po.deliveryWarehouse?.id ?? defaultStoreId(warehouses)
        for (const l of po.lines) {
          if (!byPoLine[l.id]) {
            byPoLine[l.id] = [
              {
                key: makeKey(),
                warehouseId: defaultStoreFor(
                  warehouses,
                  Boolean(l.sampleMaterialId),
                  po.deliveryWarehouse?.id ?? null,
                  defaultStoreId
                ),
                received: '',
              },
            ]
          }
        }
        setEntries(byPoLine)

        setVehicleNo(g.vehicleNo ?? '')
        setNotes(g.notes ?? '')
        // Saving the correction writes the note back, so a receipt already
        // explained keeps its explanation rather than losing it to a blank.
        setOverReceiptReason(g.overReceiptReason ?? '')
        setOverReasons(
          Object.fromEntries(
            g.lines.filter((l) => l.poLineId && l.overReceiptReason).map((l) => [l.poLineId as string, l.overReceiptReason as string])
          )
        )
        setGrnDate(toDateInput(g.grnDate))
        setGrnTime(toTimeInput(g.grnDate))
        setPackagesTyped(g.packageCount != null)
        setSavedChallan(g.challanNo ?? '')
        setDelivery({
          gateEntryNo: g.gateEntryNo ?? '',
          gateEntryDate: toDateInput(g.gateEntryDate),
          challanNo: g.challanNo ?? '',
          challanDate: toDateInput(g.challanDate),
          supplierBillNo: g.supplierBillNo ?? '',
          supplierInvoiceNo: g.supplierInvoiceNo ?? '',
          supplierInvoiceDate: toDateInput(g.supplierInvoiceDate),
          packageCount: g.packageCount != null ? String(g.packageCount) : '',
          driverName: g.driverName ?? '',
          formNo: g.formNo ?? '',
          clientName: g.clientName ?? '',
          orderedBy: g.orderedBy ?? '',
          referenceNo: g.referenceNo ?? '',
        })

        // Matched back to a warehouse by its address text, the same way the
        // supplier address below is matched — the receipt keeps only the
        // frozen text, never a link to the row that made it.
        const shipSnapshot = g.shippingAddress?.trim()
        const shipMatch = shipSnapshot
          ? [...warehouses, ...retiredStores].find(
              (w) => (w.address ?? '').trim() === shipSnapshot
            )
          : undefined
        setShippingWarehouseId(shipMatch?.id ?? fallback)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Could not open that receipt.')
          setOrder(null)
        }
      } finally {
        if (!cancelled) setLoadingOrder(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [grnId, warehouses, retiredStores])

  /* These three keep one identity for the life of the dialog, which is what
     lets the memo on `ReceiptLineRows` above actually hold. A fresh function
     every render would be a changed prop on every line, every keystroke. */
  const setAlloc = useCallback(
    (lineId: string, key: string, patch: Partial<Alloc>) =>
      setEntries((prev) => ({
        ...prev,
        [lineId]: (prev[lineId] ?? []).map((a) => (a.key === key ? { ...a, ...patch } : a)),
      })),
    []
  )

  /*
   * A second store for a line starts empty, not with the quantity still due.
   * The first row already offered that, and splitting a delivery means moving
   * some of it — an offer here would have to be deleted before it could be
   * corrected.
   */
  const addAlloc = useCallback(
    (lineId: string) =>
      setEntries((prev) => ({
        ...prev,
        [lineId]: [
          ...(prev[lineId] ?? []),
          { key: `a${nextKey.current++}`, warehouseId: '', received: '' },
        ],
      })),
    []
  )

  const removeAlloc = useCallback(
    (lineId: string, key: string) =>
      setEntries((prev) => ({
        ...prev,
        [lineId]: (prev[lineId] ?? []).filter((a) => a.key !== key),
      })),
    []
  )

  /** "Add new location" from a row's Location list: the Warehouses form over this one. */
  const askNewStore = useCallback(
    (lineId: string, key: string, typed: string) => setNewStore({ name: typed, for: { lineId, key } }),
    []
  )
  const onNewStore = can('masters', 'create') ? askNewStore : undefined

  /*
   * "All of it came": one press puts each line's still-due quantity in its
   * first store, instead of retyping figures the challan already matches.
   * Lines start blank so nothing is assumed; this is the store keeper saying
   * so. A quantity already typed is what was counted, and stays as it is.
   */
  const fillAsOrdered = () =>
    setEntries((prev) => {
      const next = { ...prev }
      for (const line of order?.lines ?? []) {
        const due = num(line.qty) - num(line.receivedQty)
        const rows = next[line.id] ?? []
        if (due <= 0 || line.shortClosed || !rows.length || rows.some((a) => String(a.received).trim() !== '')) continue
        // In the order's pack when what is due is whole packs (2 boxes), else loose pieces.
        const f = factorOf(line)
        const whole = f !== 1 && Math.abs(due / f - Math.round(due / f)) < 1e-9
        next[line.id] = rows.map((a, i) =>
          i === 0 ? { ...a, received: String(f !== 1 && whole ? Math.round(due / f) : due), loose: f !== 1 && !whole } : a,
        )
      }
      return next
    })
  const canFillAsOrdered = !editing && (order?.lines ?? []).some((line) => !line.shortClosed && num(line.qty) - num(line.receivedQty) > 0 && (entries[line.id] ?? []).every((a) => String(a.received).trim() === ''))
  /*
   * The GRN No and lot this receipt will be given, asked for whenever the
   * order or the date changes (the year is in both). Only a look: a receipt
   * saved elsewhere in between takes them, and saving then gives the next.
   */
  useEffect(() => {
    if (editing || !order?.id) {
      setNextNumbers(null)
      return
    }
    let gone = false
    const date = grnDate || new Date().toISOString().slice(0, 10)
    api
      .get<{ data: { grnNumber: string; receiptLot: string } | null }>(`/purchase/grn/next-numbers?poId=${order.id}&date=${date}`)
      .then((res) => !gone && setNextNumbers(res.data))
      .catch(() => !gone && setNextNumbers(null))
    return () => {
      gone = true
    }
  }, [editing, order?.id, grnDate])

  /** Each new row's lot, as saving numbers them (receiving/receiptLines). */
  const lotPreview = useMemo(
    () => (order && nextNumbers ? lotPreviewOf(order.lines, entries, nextNumbers.receiptLot) : {}),
    [order, entries, nextNumbers],
  )

  /**
   * The lines this receipt leaves short — something arrived, less than is
   * still due — each with its balance. Offered to the four closing roles on a
   * new receipt, in the "Less than ordered arrived" section under the lines.
   */
  const shortLines = mayCloseRest
    ? (order?.lines ?? []).flatMap((line) => {
        if (line.shortClosed) return []
        const taking = (entries[line.id] ?? []).reduce((sum, a) => sum + stockOf(line, a), 0)
        const balance = num(line.qty) - num(line.receivedQty) - taking
        return taking > 0 && balance > 0.0005 ? [{ line, balance: Number(balance.toFixed(3)) }] : []
      })
    : []
  /** Of those, the ones ticked "Close balance" — what is sent, and what needs the reason. */
  const closingRest = shortLines.filter((s) => closeRest.has(s.line.id)).map((s) => s.line)

  const setField = (patch: Partial<Delivery>) => setDelivery((prev) => ({ ...prev, ...patch }))

  /*
   * How many packages came off the vehicle, counted from the rows' "Packed
   * as" — a sticker each. The Packages box follows it until somebody types a
   * number of their own; clearing the box hands it back.
   */

  /*
   * The Lot Configuration's cards (10 Dec 2026): one per receipt row that
   * brings in an item kept in packages, in the order the lines are saved — so
   * one item in two stores numbers on across both, as the server numbers it.
   */
  const lotCards = useMemo(
    () => lotCardsOf(order?.lines ?? [], entries, lotPreview, { editing, places: (typed) => qtyRules.places(typed) }),
    [order, entries, lotPreview, editing, qtyRules],
  )
  const receiptLotShown =
    nextNumbers?.receiptLot && !editing ? nextNumbers.receiptLot : (lotCards.find((c) => c.lot)?.lot?.replace(/-\d{2}(-\d{2}-\d{2})$/, '$1') ?? null)

  const packSummary = useMemo(() => packSummaryOf(order?.lines ?? [], entries), [order, entries])
  useEffect(() => {
    if (packagesTyped) return
    const v = packSummary.total > 0 ? String(packSummary.total) : ''
    setDelivery((d) => (d.packageCount === v ? d : { ...d, packageCount: v }))
  }, [packSummary.total, packagesTyped])

  /** The rows saving sends: every store's share that has a quantity in it. */
  const receiptRows = (o: OrderDetail): ReceiptRow[] =>
    o.lines.flatMap((line) =>
      (entries[line.id] ?? []).filter((a) => num(a.received) > 0).map((a) => ({ line, alloc: a }))
    )

  /*
   * The form's own checks, lifted out of `save` on 5 Dec 2026 so the receipt
   * is checked before its preview opens; `save` still runs them first. Each
   * says what is wrong in the form's error line; all passing, it gives the
   * rows that will be saved.
   */
  /** A challan this supplier already booked on another GRN, said under its box before Preview. */
  const { taken: challanTaken } = useChallanCheck({ challanNo: delivery.challanNo, supplierId: order?.supplier?.id, grnId, savedChallan })

  const checkReceipt = (): ReceiptRow[] | void => {
    setError(null)
    if (!order) return setError('Choose the order these goods came against.')

    const rows = receiptRows(order)

    if (rows.length === 0) {
      return setError('Enter what arrived on at least one line.')
    }
    const storeless = rows.find(({ alloc }) => !alloc.warehouseId)
    if (storeless) {
      // A sample's line with an empty list has nowhere it could go yet —
      // telling the store keeper to pick a store would send them hunting
      // through a dropdown with nothing in it.
      if (storeless.line.sampleMaterialId && !stores.some(isSampleStore)) {
        return setError(
          `${nameInWords(storeless.line.item)} is bought for a sample and can only go into a sample store, and none is set up. Mark one as a sample store under Masters → Warehouses, then receive it.`
        )
      }
      return setError('Every row needs a location to go into.')
    }

    /*
     * A row in a store of the wrong kind. Only a receipt being corrected can
     * hold one — the lists offer nothing else — and the server refuses it
     * either way round, so it is named here before the round trip.
     */
    const misplaced = rows.find(({ line, alloc }) => {
      const store = allStores.find((w) => w.id === alloc.warehouseId)
      return store != null && isSampleStore(store) !== Boolean(line.sampleMaterialId)
    })
    if (misplaced) {
      const store = allStores.find((w) => w.id === misplaced.alloc.warehouseId)
      return setError(
        misplaced.line.sampleMaterialId
          ? `${nameInWords(misplaced.line.item)} is bought for a sample and goes into a sample store only. Pick one in its Location box.`
          : `${nameInWords(misplaced.line.item)} cannot go into ${store?.name ?? 'that store'} — it is a sample store, kept for samples' material. Pick another store.`
      )
    }

    /*
     * The challan, refused here as well as on the server.
     *
     * It is the one piece of the delivery's paperwork the receipt cannot do
     * without: it is the paper that travelled with the goods, and it is what
     * a query about the supplier's bill is settled against months later. A
     * receipt that cannot name one cannot be checked against anything.
     *
     * Named separately rather than as one message about "the challan", so the
     * store keeper is not told to look at a box they have already filled in.
     */
    if (!delivery.challanNo.trim()) {
      return setError(
        "Enter the challan number, under Delivery Paperwork — it is on the supplier's delivery note."
      )
    }
    if (!delivery.challanDate) {
      return setError('Enter the challan date, under Delivery Paperwork.')
    }
    // One challan = one GRN (owner, 11 Dec 2026): already said under the box, refused here before the round trip.
    if (challanTaken) return setError(challanTaken)

    // Well past the order is usually a slipped zero; the line's own note warns
    // of it. Saying why is optional (owner, 9 Dec 2026), so nothing stops here.
    if (closingRest.length && !closeRestReason.trim()) {
      document.getElementById('grn-close-rest-reason')?.focus()
      return setError('Write the reason for closing the balance.')
    }

    /*
     * Caught here as well as on the server. The server's message names the
     * item and is the one that counts, but a store keeper who has just split a
     * line across two stores should be told before the round trip.
     */
    const doubled = rows.find(
      ({ line, alloc }, i) =>
        rows.findIndex(
          (r, j) => j < i && r.line.id === line.id && r.alloc.warehouseId === alloc.warehouseId
        ) !== -1
    )
    if (doubled) {
      return setError(
        `${nameInWords(doubled.line.item)} is going into the same location on two rows. Put the whole quantity on one row, or pick another location.`
      )
    }

    // 2.5 cartons received: said under its box, and again here.
    const halfReceived = rows.find(({ line, alloc }) => qtyRules.placesProblem(alloc.received, typedIn(line, alloc)))
    if (halfReceived) return setError(`${nameInWords(halfReceived.line.item)}: ${qtyRules.placesProblem(halfReceived.alloc.received, typedIn(halfReceived.line, halfReceived.alloc))}`)
    // The Lot Configuration's rows have to be filled and add up to what arrived.
    const offPacks = rows.find(({ line, alloc }) => {
      if (line.pack?.tracked === false) return false
      const qtys = packQtysOf(alloc)
      return qtys.length > 0 && (qtys.some((q) => !(q > 0)) || Math.abs(round3(qtys.reduce((sum, q) => sum + q, 0)) - num(alloc.received)) > 0.0005)
    })
    if (offPacks) {
      const qtys = packQtysOf(offPacks.alloc)
      const empty = qtys.findIndex((q) => !(q > 0))
      document.querySelector(`[data-lotcard="${offPacks.alloc.key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      return setError(
        empty >= 0
          ? `${nameInWords(offPacks.line.item)}: package ${empty + 1} has no quantity. Fill it in Lot Configuration.`
          : `${nameInWords(offPacks.line.item)}: the packages add up to ${qtyFmt(qtys.reduce((sum, q) => sum + q, 0))}, but ${qtyFmt(num(offPacks.alloc.received))} arrived. Make them match in Lot Configuration.`
      )
    }

    // Attachments are optional (owner, 12 Dec 2026 — the 11 Dec rule asking for one file is dropped).

    if (editing && !editReason.trim()) {
      return setError('Say why this receipt is being corrected — one line is enough.')
    }

    return rows
  }

  /**
   * What saving sends for these rows (the order, or the reason for a
   * correction, added on top). The preview is built from it too, so the two
   * cannot differ.
   */
  const paperworkOf = (rows: ReceiptRow[]) => {
    // The date and the time are typed separately and sent as one instant. Two
    // deliveries from the same supplier on one day are told apart by nothing
    // else.
    const stamp = grnDate ? (grnTime ? `${grnDate}T${grnTime}` : grnDate) : undefined

    return {
      grnDate: stamp,
      vehicleNo: text(vehicleNo),
      notes: text(notes),
      supplierAddressId: supplierAddressId || null,
      shippingWarehouseId: shippingWarehouseId || null,
      overReceiptReason: text(overReceiptReason),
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

  /*
   * Saving, exactly as before 5 Dec 2026 — but reached only from Confirm &
   * Save in the preview. It runs the checks again: nothing reaches the server
   * that the form would not have sent.
   */
  /** The error box sits at the top; Save draft is pressed at the bottom. */
  const showError = () =>
    requestAnimationFrame(() => dialogRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))

  /** "Save draft" (owner, 14 Dec 2026): what is typed, kept to finish later. Needs only the PO. */
  const saveDraft = async () => {
    if (!order?.supplier?.id) {
      setError('Pick the purchase order to save a draft.')
      showError()
      return
    }
    setDraftSaving(true)
    setError(null)
    try {
      const lineIds = new Set(order.lines.map((l) => l.id))
      await saveGrnDraft({
        id: savedDraftId,
        kind: 'RECEIVE',
        supplierId: order.supplier.id,
        poIds: [order.id],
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
      showError()
    } finally {
      setDraftSaving(false)
    }
  }

  const save = async () => {
    const rows = checkReceipt()
    if (!rows || !order) return
    const paperwork = paperworkOf(rows)

    setSaving(true)
    try {
      const res = editing
        ? await api.patch<{ message?: string; data: { id: string; grnNumber: string } }>(
            `/purchase/grn/${grnId}`,
            { ...paperwork, editReason: editReason.trim() }
          )
        : await api.post<{ message?: string; data: { id: string; grnNumber: string } }>(
            '/purchase/grn',
            { ...paperwork, poId: order.id, requestId, ...(savedDraftId ? { draftId: savedDraftId } : {}) }
          )

      /*
       * Files chosen before the receipt existed. It has a number now, so they
       * have something to belong to.
       *
       * A failure here does not undo the receipt — the stock is already on the
       * rack, and throwing that away over an attachment would be the worse
       * outcome. Whatever did not make it is named instead, and can be added
       * by reopening the receipt. Correcting an existing receipt has nothing
       * pending — its files were already sent the moment they were chosen.
       */
      const { failed } = (await attachmentsRef.current?.uploadPending(res.data.id)) ?? {
        failed: [],
      }
      const moved =
        !editing && nextNumbers && nextNumbers.grnNumber !== res.data.grnNumber
          ? ` ${nextNumbers.grnNumber} was taken by a receipt saved a moment earlier, so this one is ${res.data.grnNumber}.`
          : ''
      const base = (res.message ?? `${res.data.grnNumber} saved and the stock is in.`) + moved
      onSaved(
        failed.length
          ? `${base} ${failed.length === 1 ? 'A file' : `${failed.length} files`} did not attach: ${failed.join(', ')}.`
          : base,
        editing ? undefined : { type: 'GRN', id: res.data.id },
        editing ? undefined : { id: res.data.id, grnNumber: res.data.grnNumber }
      )
    } catch (err) {
      setError(apiErrorMessage(err))
      // The draft was booked or deleted meanwhile: the next press saves a new receipt (the challan rule still refuses a second one).
      if (err instanceof ApiError && err.code === 'DRAFT_GONE') setSavedDraftId(undefined)
      showError()
    } finally {
      setSaving(false)
    }
  }

  // A correction reads its own printed note; a new receipt, the order it answers.
  const factsKey = editing ? `grn:${grnId}` : order ? `po:${order.id}` : null

  const loadFacts = useCallback((key: string): Promise<SheetFacts> => {
    if (factsAsked.current?.key === key) return factsAsked.current.promise
    const promise = (async (): Promise<SheetFacts> => {
      if (key.startsWith('grn:')) {
        // The print payload's lines carry the whole saved line, these among it.
        type SavedLine = GoodsReceiptLine & {
          poLineId: string | null
          warehouseId: string
          packQtys?: Array<string | number>
          packType?: string | null
        }
        const res = await api.get<Single<GoodsReceiptPayload>>(`/purchase/grn/${key.slice(4)}/print`)
        const g = res.data.grn
        return {
          key,
          // The receipt's own supplier (the same for one PO or several, 11 Dec 2026).
          supplier: g.supplier ?? g.po?.supplier ?? null,
          poDate: g.po?.poDate ?? g.orders?.[0]?.poDate ?? '',
          taxMode: res.data.taxMode,
          // Correcting a receipt leaves who prepared it as it was.
          createdBy: g.createdBy,
          grnNumber: g.grnNumber,
          before: (g.lines as SavedLine[]).map((l) => ({
            poLineId: l.poLineId,
            warehouseId: l.warehouseId,
            packQtys: (l.packQtys ?? []).map((q) => round3(Number(q))),
            packType: l.packType ?? null,
            packs: l.packs,
          })),
        }
      }
      const res = await api.get<
        Single<{ poDate: string; igst: string | number; cgst: string | number; supplier: GoodsReceiptSupplier | null }>
      >(`/purchase/orders/${key.slice(3)}`)
      const po = res.data
      // Saving records whoever is signed in as Prepared By.
      const me = currentUser() as { name?: string } | null
      return {
        key,
        supplier: po.supplier,
        poDate: po.poDate,
        // The order decides the tax split, read as the print route reads it.
        taxMode: Number(po.igst) > 0 ? 'IGST' : Number(po.cgst) > 0 ? 'CGST_SGST' : 'NONE',
        createdBy: me?.name ? { name: me.name } : null,
        grnNumber: null,
        before: [],
      }
    })()
    factsAsked.current = { key, promise }
    // A failure is not kept, so the next Save asks again.
    promise.catch(() => {
      if (factsAsked.current?.promise === promise) factsAsked.current = null
    })
    return promise
  }, [])

  useEffect(() => {
    if (factsKey) loadFacts(factsKey).catch(() => {})
  }, [factsKey, loadFacts])

  /*
   * Receive goods / Save correction, and Ctrl+S (5 Dec 2026): the form's own
   * checks, then the note as it will print. Nothing is saved from here.
   */
  const review = async () => {
    if (!checkReceipt() || !factsKey) return
    try {
      setFacts(await loadFacts(factsKey))
    } catch (err) {
      setError(
        err instanceof ApiError
          ? `The preview could not be prepared: ${err.message}`
          : 'The preview could not be prepared. Try again.'
      )
      return
    }
    preview.open()
  }

  /*
   * The receipt as `GET /purchase/grn/:id/print` will give it once saved,
   * from the form as it stands (5 Dec 2026). It starts from exactly what
   * saving sends (`paperworkOf`) and does to it what the server does:
   * quantities into pieces as grnLinesToStock does, all of it into stock as
   * prepareGrnLines has it, each line valued from its order line as the print
   * route values it, and the stickers counted as saving makes them
   * (planStickers). What only saving gives — a new receipt's GRN number —
   * reads "Assigned on save". Lot numbers are given on saving too, but the
   * note does not print them.
   */
  const buildPreview = (header: PrintHeader): GoodsReceiptPayload => {
    if (!order || !facts || facts.key !== factsKey) throw new Error('The receipt is not ready to show yet.')
    const rows = receiptRows(order)
    const sent = paperworkOf(rows)
    const { taxMode } = facts
    // A correction's saved lines, each matched once, as saving matches them.
    const before = [...facts.before]

    const lines = rows.map(({ line, alloc }, i) => {
      const l = sent.lines[i]
      // Typed in the order's pack, or loose; kept in the item's own unit.
      const factor = l.inStockUnit || !line.uom ? 1 : Number(line.uomFactor) || 1
      const pieces = (q: number) => round3(Math.round(q * factor * 1000) / 1000)
      const received = pieces(l.receivedQty)
      const packQtys = (l.packQtys ?? []).map(pieces)
      // Nothing is rejected at the gate any more: all that came goes into stock.
      const accepted = received
      const rate = Number(line.unitRate)
      const uomFactor = Number(line.uomFactor ?? 1) || 1
      const discountPct = Number(line.discount ?? 0)
      const gstPct = taxMode === 'NONE' ? 0 : Number(line.gstRate ?? 0)
      // At the rate per the order's pack: 40 pcs in boxes of 20 at ₹99 is ₹198.
      const gross = (accepted / uomFactor) * rate
      const discount = gross * (discountPct / 100)
      const taxable = gross - discount

      /*
       * Its stickers, as saving leaves them (planStickers, trimGrnStickers).
       * A new line: one a package when the sizes given add up to what came,
       * else by the item's rule; none for an item not kept in packages. A
       * line a correction keeps — same order line and store, packing not
       * changed — keeps its stickers: cut down, the newest go; more came, one
       * more is made for the rest by the item's rule.
       */
      const old = (() => {
        const at = before.findIndex((o) => o.poLineId === line.id && o.warehouseId === alloc.warehouseId)
        return at >= 0 ? before.splice(at, 1)[0] : null
      })()
      const rule = line.pack
      const linePackType = packQtys.length ? (l.packType ?? null) : null
      const linePackUnit = packQtys.length && l.packType ? l.packUnit?.trim() || null : null
      const repacked =
        old != null && packQtys.length > 0 && (old.packQtys.join(',') !== packQtys.join(',') || old.packType !== linePackType)
      const kept = old && !repacked ? [...(old.packs?.sizes ?? [])] : []
      while (kept.length && round3(kept.reduce((s, q) => s + q, 0)) > accepted + 1e-9) kept.pop()
      const left = round3(accepted - kept.reduce((s, q) => s + q, 0))
      let typed: number[] | null = null
      let added: number[] = []
      if (rule?.tracked && left > 0.0005) {
        typed =
          !kept.length && packQtys.length && Math.abs(round3(packQtys.reduce((s, q) => s + q, 0)) - left) <= 0.0005
            ? packQtys
            : null
        added = typed ?? stickerSizes(left, rule.perPack)
      }
      const sizes = [...kept, ...added]
      let packs: GoodsReceiptLine['packs'] = null
      if (kept.length && old?.packs) {
        packs = { count: sizes.length, packType: old.packs.packType, packUnit: old.packs.packUnit ?? null, sizes }
      } else if (sizes.length && rule) {
        const packType = (typed && linePackType) || rule.packType
        const packUnit =
          (linePackType === packType ? linePackUnit : null) || (rule.packType === packType ? (rule.packUnit ?? null) : null)
        packs = { count: sizes.length, packType, packUnit, sizes }
      }

      const store = allStores.find((w) => w.id === alloc.warehouseId)
      return {
        id: `${line.id}:${alloc.key}`,
        orderedQty: String(Number(line.qty)),
        receivedQty: String(received),
        rejectedQty: '0',
        acceptedQty: String(accepted),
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
        packs,
      }
    })

    const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((t, l) => t + pick(l), 0)
    const taxable = round2(sum((l) => l.taxable))
    const tax = round2(sum((l) => l.tax))
    // Rounded to the rupee, the difference shown, as the print route does.
    const beforeRound = taxable + tax
    const total = Math.round(beforeRound)
    const reason = editReason.trim()

    return {
      company: header.company,
      template: header.template,
      grn: {
        grnNumber: (editing && facts.grnNumber) || nextNumbers?.grnNumber || PREVIEW_NUMBER,
        // No date given: the receipt is dated the moment it is saved.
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
        createdBy: facts.createdBy,
        po: { poNumber: order.poNumber, poDate: facts.poDate, supplier: facts.supplier },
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
        roundOff: round2(total - beforeRound),
        total,
        rejectedQty: 0,
      },
      totalInWords: amountInWords(total),
      taxMode,
    }
  }

  /*
   * Whether anything on this receipt books in more than the order still has
   * outstanding. Nothing is refused on the strength of it — it only decides
   * whether to offer the note box, so a delivery that ran over has somewhere
   * to say why while an ordinary one stays out of the way.
   */
  const overLines = (order?.lines ?? []).flatMap((line) => {
    const pending = Math.max(0, num(line.qty) - num(line.receivedQty))
    const taking = (entries[line.id] ?? []).reduce((sum, a) => sum + stockOf(line, a), 0)
    return taking > pending + 0.0005
      ? [{ line, due: Number(pending.toFixed(3)), taking: Number(taking.toFixed(3)), extra: Number((taking - pending).toFixed(3)) }]
      : []
  })
  const booksOverOrder = overLines.length > 0
  const overLineIds = new Set(overLines.map((o) => o.line.id))

  const form = (
    <ReceiptWindow
      dialogRef={dialogRef}
      titleId="grn-dialog-title"
      title={editing ? 'Correct a receipt' : 'Receive goods'}
      subtitle={
        order
          ? `${editing ? 'Correcting' : draftId ? 'Draft · Against' : 'Against'} ${order.poNumber} — ${order.supplier?.name ?? 'supplier not named'}`
          : editing
            ? 'Opening the receipt…'
            : draftId
              ? loadingLists || loadingOrder
                ? 'Opening the draft…'
                : 'A saved draft'
              : 'Book in a delivery against a purchase order'
      }
      saveLabel={editing ? 'Save correction' : 'Receive goods'}
      editing={editing}
      saving={saving}
      saveDisabled={saving || !order || loadingOrder}
      onSave={() => void review()}
      onClose={onClose}
      draftAction={
        editing ? undefined : (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void saveDraft()}
            disabled={draftSaving || saving || loadingLists || loadingOrder}
            title="Keep what is typed here and finish it later — nothing is received until it is booked"
          >
            {draftSaving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save draft
          </button>
        )
      }
    >
          <ReceiptError error={error} />

          {editing && <EditReasonBox value={editReason} onChange={setEditReason} />}

          <Section icon={FileText} title="Purchase &amp; Supplier Details">
            <ReceiptFacts
              grnNumber={editing ? (facts?.grnNumber ?? '') : (nextNumbers?.grnNumber ?? '')}
              confirmNote={!editing && Boolean(nextNumbers)}
              poField={
            /* Fixed when the form was opened against an order — Receive on that
              order's row has already answered this. Only the page's own
              "Receive goods" button, which starts from no order, offers the choice. */
                editing || startOn || draftId ? (
                  <input
                    className="form-input text-muted-foreground h-9"
                    value={order?.poNumber ?? orders.find((o) => o.id === (startOn ?? poId))?.poNumber ?? ''}
                    placeholder="Loading…"
                    disabled
                  />
                ) : (
                  <SmartSelect className="form-input h-9" value={poId} onChange={(e) => setPoId(e.target.value)} disabled={loadingLists}>
                    <option value="">Choose…</option>
                    {orders.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.poNumber}
                      </option>
                    ))}
                  </SmartSelect>
                )
              }
              supplierField={<input className="form-input text-muted-foreground h-9" value={order?.supplier?.name ?? ''} disabled placeholder="—" />}
              supplierId={order?.supplier?.id}
              supplierName={order?.supplier?.name}
              vehicleNo={vehicleNo}
              onVehicleNo={setVehicleNo}
              grnDate={grnDate}
              onGrnDate={setGrnDate}
              grnTime={grnTime}
              onGrnTime={setGrnTime}
            />

            {/* Shown once an order is picked, since that is where both defaults come from. */}
            {order && (
              <AddressesRow
                showSupplier={Boolean(order.supplier)}
                supplierAddresses={supplierAddresses}
                supplierAddressId={supplierAddressId}
                onSupplierAddress={setSupplierAddressId}
                fallbackAddress={order.supplierAddress}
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
            editing={editing}
            loading={loadingOrder}
            delivery={delivery}
            setField={setField}
            onPackagesTyped={setPackagesTyped}
            packagesTyped={packagesTyped}
            packSummary={packSummary}
            challanTaken={challanTaken}
          />

          {/* Only while picking an order, and only as a banner.

              Correcting a receipt has its order already — and a completed
              order is not in the picker's list, which is how "No orders are
              waiting for goods" came to sit in the middle of a form that was
              plainly showing PO-0001's four lines underneath it. Floating
              grey text between two boxed sections read as a stray line
              anyway; a banner says it is a notice about the empty picker
              above, which is the only thing it was ever about. */}
          {!loadingLists && !editing && orders.length === 0 && (
            <div className="border-border bg-secondary/40 text-muted-foreground flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm">
              <ClipboardList size={16} className="mt-px shrink-0" />
              <span>
                No orders are waiting for goods. An order has to be sent to the supplier before
                anything can be received against it.
              </span>
            </div>
          )}

          {/* Otherwise the form ends after two short boxes and leaves the rest
              of the card empty — reading as broken rather than as waiting on
              a choice only the store keeper can make. */}
          {!loadingLists && !editing && orders.length > 0 && !poId && (
            <p className="text-muted-foreground py-10 text-center text-sm">
              Pick a purchase order above to see what&rsquo;s due.
            </p>
          )}

          {/* The shape of what is coming, rather than a line of text.

              The dialog itself has always opened at once — it is this part,
              the lines, that waits on the order. A single grey sentence where
              the table belongs makes that wait read as a stall; a table-shaped
              placeholder makes it read as loading, and the panel does not jump
              when the real rows land on top of it. */}
          {loadingOrder && (
            <Section icon={PackageCheck} title="What Arrived">
              <div
                className="border-border overflow-hidden rounded-lg border"
                role="status"
                aria-label="Opening the order"
              >
                <div className="border-border bg-secondary/40 border-b px-3 py-2.5">
                  <div className="bg-muted-foreground/20 h-3 w-28 animate-pulse rounded" />
                </div>
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="border-border/50 flex items-center gap-3 border-b px-3 py-3 last:border-b-0"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="bg-muted-foreground/20 h-3.5 w-2/5 animate-pulse rounded" />
                      <div className="bg-muted-foreground/10 h-2.5 w-3/5 animate-pulse rounded" />
                    </div>
                    <div className="bg-muted-foreground/10 h-3 w-12 animate-pulse rounded" />
                    <div className="bg-muted-foreground/10 h-3 w-12 animate-pulse rounded" />
                    <div className="bg-muted-foreground/20 h-9 w-24 animate-pulse rounded-lg" />
                    <div className="bg-muted-foreground/20 h-9 w-32 animate-pulse rounded-lg" />
                  </div>
                ))}
              </div>
              <span className="sr-only">Opening the order…</span>
            </Section>
          )}

          {order && !loadingOrder && (
            <Section
              icon={PackageCheck}
              title="What Arrived"
              actions={
                canFillAsOrdered ? (
                  <button
                    type="button"
                    className="btn-secondary h-8 px-3 text-xs"
                    onClick={fillAsOrdered}
                    title="Put each line's still-due quantity in the blank Received boxes"
                  >
                    <CheckCheck size={14} /> Received as ordered
                  </button>
                ) : undefined
              }
            >
              <ArrivedLines
                lines={order.lines}
                entries={entries}
                storeOptionsFor={storeOptionsFor}
                setAlloc={setAlloc}
                addAlloc={addAlloc}
                removeAlloc={removeAlloc}
                lotPreview={lotPreview}
                onNewStore={onNewStore}
              />
              <LotConfiguration
                lotCards={lotCards}
                setAlloc={setAlloc}
                lotNote={
                  receiptLotShown ? (
                    <>
                      Receipt lot <span className="text-foreground font-mono">{receiptLotShown}</span>
                      {editing ? '' : ' · confirmed when you save'}
                    </>
                  ) : (
                    'Lots are given when you save'
                  )
                }
              />
              <OverOrderSection overLines={overLines} reasons={overReasons} onReason={(id, value) => setOverReasons((prev) => ({ ...prev, [id]: value }))} />
              <ShortLinesSection shortLines={shortLines} closeRest={closeRest} onToggle={toggleCloseRest} reason={closeRestReason} onReason={setCloseRestReason} />
              <NoteAndAttachments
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
    </ReceiptWindow>
  )

  return (
    <>
      {form}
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
            const sample = Boolean(order?.lines.find((l) => l.id === asked.lineId)?.sampleMaterialId)
            if (isSampleStore(row) === sample) setAlloc(asked.lineId, asked.key, { warehouseId: row.id })
          }
        }}
      />
      {/* The note as it will print, over the form; Confirm & Save runs `save` once. */}
      <PreviewConfirmDialog
        preview={preview}
        docName="Goods Receipt"
        docType="GRN"
        number={editing ? facts?.grnNumber : undefined}
        actionNote={
          editing ? (
            <>
              Saving corrects <span className="text-foreground font-medium">{facts?.grnNumber ?? 'the receipt'}</span> and
              its stock.
            </>
          ) : (
            'The GRN and lot numbers are given when you save, and the goods go into stock.'
          )
        }
        onConfirm={() => save()}
      >
        {(header) => <GoodsReceiptDocument data={buildPreview(header)} />}
      </PreviewConfirmDialog>
    </>
  )
}
