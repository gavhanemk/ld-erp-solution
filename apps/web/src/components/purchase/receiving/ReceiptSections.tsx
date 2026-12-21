'use client'

/*
 * The parts of a goods receipt window — its frame, the order and supplier
 * facts, the delivery paperwork, the lines, the lots, over and short lines, the
 * note and attachments — shared by Receive goods (one PO) and Book GRN (several
 * POs). The owner asked on 12 Dec 2026 for the two windows to look the same,
 * the only difference being the several POs, so both are drawn by these pieces
 * and cannot drift apart. Moved here unchanged from ReceiveGoodsDialog.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, CheckCircle2, ClipboardList, ClipboardPaste, FileText, Layers, Loader2, MapPin, PackageCheck, Paperclip, Pencil, Receipt, Truck, User, X } from 'lucide-react'
import { api } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { Section } from '@/components/purchase/Section'
import { addressLine, type SupplierAddressRow } from '@/components/purchase/PurchaseOrderDialog'
import { AttachmentsBox, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { IconField, Readout } from '@/components/purchase/FormBits'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { SupplierVehicleInput } from '@/components/purchase/SupplierVehicleInput'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { warehouseFormFields } from '@/components/masters/warehouseFormFields'
import { LotLineCard, emptyRoll } from '@/components/inventory/CustomerLotConfig'
import { isSampleStore, storesForLine } from '@/components/purchase/sampleLines'
import {
  NO_ALLOCS,
  ROLL_COLUMNS,
  ReceiptLineCard,
  ReceiptLineRows,
  num,
  packQtysOf,
  packWord,
  parsePackingList,
  stockOf,
  type Alloc,
  type Delivery,
  type LotCard,
  type OrderLine,
  type Store,
} from '@/components/purchase/receiving/receiptLines'

type SetAlloc = (lineId: string, key: string, patch: Partial<Alloc>) => void

// ── The frame ──────────────────────────────────────────────────────────────────

/**
 * The window: full height beside the sidebar, a header that stays put with the
 * main button (a phone hides it, so the footer repeats it), a body that is the
 * only thing that scrolls, and a pinned footer. The page behind does not scroll.
 */
export function ReceiptWindow({
  dialogRef,
  titleId,
  title,
  subtitle,
  saveLabel,
  editing,
  saving,
  saveDisabled,
  onSave,
  onClose,
  children,
  draftAction,
}: {
  dialogRef: RefObject<HTMLDivElement | null>
  titleId: string
  title: string
  subtitle: string
  saveLabel: string
  editing: boolean
  saving: boolean
  saveDisabled: boolean
  onSave: () => void
  onClose: () => void
  children: ReactNode
  /** "Save draft" (14 Dec 2026), drawn before the main button in the header and the footer. */
  draftAction?: ReactNode
}) {
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])
  const icon = saving ? <Loader2 size={15} className="animate-spin" /> : editing ? <Pencil size={15} /> : <PackageCheck size={15} />

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      {/* `h-full`, not a cap: filling the height makes the margin the padding and nothing else. */}
      <div ref={dialogRef} className="glass-card po-form purchase-sheet flex h-full max-h-full w-full flex-col overflow-hidden" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {/* Header — stays put while the body scrolls, so it is always clear
          what is being filled in. Only the ✕ up here, as on the order (21 Dec
          2026, the owner's reference): the ways to save are at the foot. */}
        <div className="sheet-head border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <PackageCheck size={19} className="text-primary" />
            </div>
            <div>
              <h2 id={titleId} className="text-foreground truncate text-xl font-semibold tracking-tight">
                {title}
              </h2>
              <p className="text-muted-foreground mt-0.5 text-[13px]">{subtitle}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body — the only thing that scrolls */}
        <div className="sheet-body flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>

        {/* Footer — pinned, so Save stays one press away no matter how far
          the body has scrolled. */}
        <div className="sheet-foot border-border flex shrink-0 flex-wrap items-center justify-end gap-3 border-t px-5 py-3.5">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          {draftAction}
          <button className="btn-primary" onClick={onSave} disabled={saveDisabled} data-hotkey="save" aria-keyshortcuts="Control+S Meta+S">
            {icon}
            {saveLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** A refusal or a failure, at the top of the body. */
export function ReceiptError({ error, id }: { error: string | null; id?: string }) {
  if (!error) return null
  return (
    <div id={id} role="alert" className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
      <p className="text-sm text-red-400">{error}</p>
    </div>
  )
}

/** Everything still missing, listed together before the preview (never a Save that does nothing). */
export function ReceiptProblems({ problems, id }: { problems: string[]; id?: string }) {
  if (!problems.length) return null
  return (
    <div id={id} role="alert" tabIndex={-1} className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
      <div className="text-sm text-red-400">
        <p className="font-medium">Still to do before the preview:</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** Why a receipt already on the books is being corrected — required on every edit. */
export function EditReasonBox({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  return (
    <label className="block">
      <span className="form-label">Why this receipt is being corrected (required)</span>
      <input id={id} className="form-input h-9" value={value} onChange={(e) => onChange(e.target.value)} placeholder="e.g. store keeper mis-typed the quantity that arrived" />
    </label>
  )
}

// ── Purchase & Supplier Details ────────────────────────────────────────────────

/**
 * GRN No, PO No, Supplier Name, then Vehicle number, Received on, At — or, with
 * `supplierFirst` (Book GRN, owner 14 Dec 2026, where the supplier drives
 * everything): Supplier Name, GRN No, PO No, then Received on, At, Vehicle
 * number. Two groups sized by `auto-fit` with a floor, so a phone drops a
 * column instead of clipping a date to "dd-m"; `sm:contents` dissolves both
 * groups into one row from the tablet width up. The PO and supplier boxes
 * differ per window (one PO picked, or several ticked), so each window hands in
 * its own.
 */
export function ReceiptFacts({
  grnNumber,
  confirmNote,
  poField,
  supplierField,
  supplierId,
  supplierName,
  vehicleNo,
  onVehicleNo,
  grnDate,
  onGrnDate,
  grnTime,
  onGrnTime,
  idPrefix,
  supplierFirst = false,
  poLabelFor,
}: {
  grnNumber: string
  confirmNote: boolean
  poField: ReactNode
  supplierField: ReactNode
  supplierId?: string
  supplierName?: string
  vehicleNo: string
  onVehicleNo: (v: string) => void
  grnDate: string
  onGrnDate: (v: string) => void
  grnTime: string
  onGrnTime: (v: string) => void
  idPrefix?: string
  /** Book GRN: the supplier box first, and the vehicle box last (owner, 14 Dec 2026). */
  supplierFirst?: boolean
  /**
   * The PO box's id, when it is a control of its own with a list inside (Book GRN's PO
   * dropdown, 14 Dec 2026): labelled by id, since a list of checkboxes cannot sit inside a label.
   */
  poLabelFor?: string
}) {
  const grn = (
    <label key="grn" className="block">
      {/* The receipt's own number, before saving too (owner, 9 Dec 2026). */}
      <span className="form-label">GRN No</span>
      <input className="form-input text-muted-foreground h-9 font-mono text-xs" value={grnNumber} placeholder="—" readOnly tabIndex={-1} aria-label="GRN No" />
      {confirmNote && <span className="text-muted-foreground mt-1 block text-[11px]">Confirmed when you save</span>}
    </label>
  )
  const po = poLabelFor ? (
    <div key="po" className="block">
      <label htmlFor={poLabelFor} className="form-label">
        PO No
      </label>
      {poField}
    </div>
  ) : (
    <label key="po" className="block">
      <span className="form-label">PO No</span>
      {poField}
    </label>
  )
  const supplier = (
    <label key="supplier" className="block">
      <span className="form-label">Supplier Name</span>
      <IconField icon={User}>{supplierField}</IconField>
    </label>
  )
  const vehicle = (
    <label key="vehicle" className="block">
      <span className="form-label">Vehicle number</span>
      {/* This supplier's vehicles from before, or a new one typed (owner, 10 Dec 2026). */}
      <IconField icon={Truck}>
        <SupplierVehicleInput
          className="form-input h-9"
          supplierId={supplierId}
          supplierName={supplierName}
          value={vehicleNo}
          onChange={onVehicleNo}
          emptyHint={supplierFirst ? 'Pick the supplier first' : undefined}
        />
      </IconField>
    </label>
  )
  const date = (
    <label key="date" className="block">
      <span className="form-label">Received on</span>
      <input id={idPrefix ? `${idPrefix}-date` : undefined} type="date" className="form-input h-9" value={grnDate} onChange={(e) => onGrnDate(e.target.value)} />
    </label>
  )
  const time = (
    <label key="time" className="block">
      <span className="form-label">At</span>
      <input id={idPrefix ? `${idPrefix}-time` : undefined} type="time" className="form-input h-9" value={grnTime} onChange={(e) => onGrnTime(e.target.value)} aria-label="Time the goods were received" />
    </label>
  )
  return (
    <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 sm:contents">
        {supplierFirst ? [supplier, grn, po] : [grn, po, supplier]}
      </div>
      <div className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 sm:mt-0 sm:contents">
        {supplierFirst ? [date, time, vehicle] : [vehicle, date, time]}
      </div>
    </div>
  )
}

/**
 * The supplier's addresses on file, and which one this receipt starts on:
 * matched back to the order's own snapshot by its text (no link is kept, so an
 * address changed tomorrow does not rewrite a receipt saved today), else the
 * default on file.
 */
export function useSupplierAddresses(supplierId: string | null | undefined, snapshot: string | null | undefined, preferId?: string | null) {
  const [addresses, setAddresses] = useState<SupplierAddressRow[]>([])
  const [addressId, setAddressId] = useState('')
  useEffect(() => {
    if (!supplierId) {
      setAddresses([])
      setAddressId('')
      return
    }
    let cancelled = false
    void api
      .get<{ data: SupplierAddressRow[] }>(`/masters/suppliers/${supplierId}/addresses`)
      .then((res) => {
        if (cancelled) return
        setAddresses(res.data)
        const shot = snapshot?.trim()
        const same = shot ? res.data.find((a) => addressLine(a) === shot) : undefined
        const preferred = preferId ? res.data.find((a) => a.id === preferId) : undefined
        setAddressId(preferred?.id ?? same?.id ?? (res.data.find((a) => a.isDefault) ?? res.data[0])?.id ?? '')
      })
      .catch(() => {
        if (!cancelled) setAddresses([])
      })
    return () => {
      cancelled = true
    }
  }, [supplierId, snapshot, preferId])
  return { addresses, addressId, setAddressId }
}

/**
 * The supplier's address and which of the mill's locations the lorry came to —
 * the old system's "Billing Address" and "Shipping Address", side by side.
 */
export function AddressesRow({
  showSupplier,
  supplierAddresses,
  supplierAddressId,
  onSupplierAddress,
  fallbackAddress,
  stores,
  allStores,
  retiredCount,
  shippingWarehouseId,
  onShipping,
  onNewShipping,
}: {
  showSupplier: boolean
  supplierAddresses: SupplierAddressRow[]
  supplierAddressId: string
  onSupplierAddress: (id: string) => void
  fallbackAddress?: string | null
  stores: Store[]
  allStores: Store[]
  retiredCount: number
  shippingWarehouseId: string
  onShipping: (id: string) => void
  onNewShipping?: (typed: string) => void
}) {
  return (
    <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
      {showSupplier &&
        (supplierAddresses.length > 1 ? (
          <IconField label="Supplier Address" icon={MapPin}>
            <SmartSelect className="form-input pl-9" value={supplierAddressId} onChange={(e) => onSupplierAddress(e.target.value)} aria-label="Which of the supplier's addresses this delivery is checked against">
              {supplierAddresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label ? `${a.label} — ` : ''}
                  {addressLine(a)}
                </option>
              ))}
            </SmartSelect>
          </IconField>
        ) : (
          <Readout label="Supplier Address" icon={MapPin}>
            {supplierAddresses[0] ? addressLine(supplierAddresses[0]) : (fallbackAddress ?? '—')}
          </Readout>
        ))}

      {stores.length + retiredCount > 1 ? (
        <IconField label="Shipping Address" icon={Truck}>
          <SmartSelect
            className="form-input pl-9"
            value={shippingWarehouseId}
            onChange={(e) => onShipping(e.target.value)}
            aria-label="Which of the mill's locations this delivery arrived at"
            onCreate={onNewShipping}
            createNoun="location"
          >
            {allStores.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.address ? ` — ${w.address}` : ''}
              </option>
            ))}
          </SmartSelect>
        </IconField>
      ) : (
        <Readout label="Shipping Address" icon={Truck}>
          {stores[0] ? `${stores[0].name}${stores[0].address ? ` — ${stores[0].address}` : ''}` : '—'}
        </Readout>
      )}
    </div>
  )
}

// ── Delivery Paperwork ─────────────────────────────────────────────────────────

/**
 * How many packages came off the vehicle, counted from the rows' "Packed as" —
 * a sticker each. The Packages box follows it until somebody types a number.
 */
export function packSummaryOf(lines: OrderLine[], entries: Record<string, Alloc[]>) {
  const byType = new Map<string, number>()
  for (const line of lines) {
    if (line.pack?.tracked === false) continue
    for (const alloc of entries[line.id] ?? []) {
      const received = stockOf(line, alloc)
      if (received <= 0) continue
      const n = packQtysOf(alloc).length || (line.pack?.perPack ? Math.ceil(received / line.pack.perPack) : 1)
      const type = alloc.packType || line.pack?.packType || 'BUNDLE'
      byType.set(type, (byType.get(type) ?? 0) + n)
    }
  }
  return {
    total: [...byType.values()].reduce((t, n) => t + n, 0),
    text: [...byType.entries()].map(([t, n]) => packWord(t, n)).join(', '),
  }
}

/**
 * The delivery's own paperwork: the old ERP's boxes, the challan required.
 * Foldable and open to start; folded when correcting (a correction is nearly
 * always a quantity) unless the challan is what is missing. Remounted once a
 * receipt being corrected has arrived, because the panel reads `openByDefault`
 * when it mounts.
 */
export function PaperworkSection({
  editing,
  loading,
  delivery,
  setField,
  onPackagesTyped,
  packagesTyped,
  packSummary,
  challanTaken,
  idPrefix,
}: {
  editing: boolean
  loading: boolean
  delivery: Delivery
  setField: (patch: Partial<Delivery>) => void
  onPackagesTyped: (typed: boolean) => void
  packagesTyped: boolean
  packSummary: { total: number; text: string }
  challanTaken: string | null
  /** Gives each box an id, `<prefix>-<field>`. */
  idPrefix?: string
}) {
  /** The paperwork boxes, so eleven near-identical labels are written once. */
  const paper = (
    label: string,
    field: keyof Delivery,
    opts: { type?: string; placeholder?: string; help?: ReactNode; min?: number; required?: boolean; icon?: typeof User } = {},
  ) => {
    const box = (
      <input
        id={idPrefix ? `${idPrefix}-${field}` : undefined}
        type={opts.type ?? 'text'}
        required={opts.required}
        aria-required={opts.required}
        /* Tinted amber while a required box is empty: not red, nothing has gone wrong yet. */
        className={`form-input h-9${opts.required && delivery[field].trim() === '' ? ' border-amber-500/70' : ''}`}
        value={delivery[field]}
        min={opts.min}
        onChange={(e) => {
          const raw = e.target.value
          // A package count under zero is a typo; "-" alone is let through for the number still being typed.
          if (opts.min != null && raw !== '-' && Number(raw) < opts.min) return
          if (field === 'packageCount') onPackagesTyped(raw.trim() !== '')
          setField({ [field]: raw } as Partial<Delivery>)
        }}
        placeholder={opts.placeholder}
      />
    )
    return (
      <label className="block">
        <span className="form-label">
          {label}
          {opts.required && (
            <span className="ml-0.5 text-red-400" aria-hidden>
              *
            </span>
          )}
        </span>
        {/* An icon in the boxes that hold a name or a number, as on the order (21 Dec 2026). */}
        {opts.icon ? <IconField icon={opts.icon}>{box}</IconField> : box}
        {opts.help && <span className="form-help">{opts.help}</span>}
      </label>
    )
  }

  return (
    <Section
      key={editing && loading ? 'paperwork-loading' : 'paperwork'}
      icon={ClipboardList}
      title="Delivery Paperwork"
      foldable
      openByDefault={!editing || !delivery.challanNo || !delivery.challanDate}
      summary="Challan number and date needed — gate entry and the supplier's bill optional"
    >
      {/* `auto-fit`, not a fixed two columns: one column on a phone too narrow for two. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-x-6 gap-y-4 lg:grid-cols-4">
        {paper('Gate entry number', 'gateEntryNo')}
        {paper('Gate entry date', 'gateEntryDate', { type: 'date' })}
        {paper('Challan number', 'challanNo', {
          required: true,
          icon: FileText,
          help: challanTaken ? <span className="text-destructive">{challanTaken}</span> : 'A range is fine when one delivery covers several',
        })}
        {paper('Challan date', 'challanDate', { type: 'date', required: true })}

        {paper('Supplier bill number', 'supplierInvoiceNo', { help: 'What accounts will book the bill against', icon: Receipt })}
        {paper('Supplier bill date', 'supplierInvoiceDate', { type: 'date' })}
        {paper('Packages', 'packageCount', {
          type: 'number',
          placeholder: '0',
          help: packSummary.total
            ? packagesTyped && num(delivery.packageCount) !== packSummary.total
              ? `Packed as below says ${packSummary.text}`
              : `From Packed as below: ${packSummary.text}`
            : 'Bales, cartons or rolls off the vehicle',
          min: 0,
        })}

        {paper('Driver name', 'driverName', { icon: User })}
        {paper('Client name', 'clientName', { icon: User })}
        {paper('Ordered by', 'orderedBy', { icon: User })}
        {paper('Reference', 'referenceNo', { icon: FileText })}
      </div>
    </Section>
  )
}

// ── What Arrived ───────────────────────────────────────────────────────────────

/**
 * The locations a line may go into: the sample stores for a sample's line,
 * every other store for the rest. A receipt being corrected whose line already
 * sits in a store of the other kind gets that store added, said for what it is,
 * rather than a blank box over a store the goods are in.
 */
export function useStoreOptions(allStores: Store[], entries: Record<string, Alloc[]>) {
  const lists = useMemo(() => {
    const optionsOf = (list: Store[]) =>
      list.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))
    return { general: optionsOf(storesForLine(allStores, false)), sample: optionsOf(storesForLine(allStores, true)) }
  }, [allStores])
  return useCallback(
    (line: OrderLine): ReactNode => {
      const isSample = Boolean(line.sampleMaterialId)
      const base = isSample ? lists.sample : lists.general
      const rows = entries[line.id] ?? NO_ALLOCS
      const misfits = allStores.filter((w) => isSampleStore(w) !== isSample && rows.some((a) => a.warehouseId === w.id))
      if (!misfits.length) return base
      return [
        ...base,
        ...misfits.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name} {isSample ? '(not a sample store)' : '(sample store)'}
          </option>
        )),
      ]
    },
    [lists, allStores, entries],
  )
}

/**
 * The lines: a table on a wide screen (a floor, so columns scroll rather than
 * squash; `table-fixed`, so the colgroup alone sets the widths), one card each
 * on a phone.
 */
export function ArrivedLines({
  lines,
  entries,
  storeOptionsFor,
  setAlloc,
  addAlloc,
  removeAlloc,
  lotPreview,
  onNewStore,
}: {
  lines: OrderLine[]
  entries: Record<string, Alloc[]>
  storeOptionsFor: (line: OrderLine) => ReactNode
  setAlloc: SetAlloc
  addAlloc: (lineId: string) => void
  removeAlloc: (lineId: string, key: string) => void
  lotPreview: Record<string, string>
  onNewStore?: (lineId: string, key: string, typed: string) => void
}) {
  return (
    <>
      <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
        <table className="sheet-table data-table table-compact w-full min-w-[1180px] table-fixed">
          <colgroup>
            <col style={{ width: '19%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '10%' }} />
            {/* Wide enough for a material lot: P018-G042-L001-01-26-27. */}
            <col style={{ width: '15%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '14%' }} />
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
            {lines.map((line) => (
              <ReceiptLineRows
                key={line.id}
                line={line}
                allocs={entries[line.id] ?? NO_ALLOCS}
                storeOptions={storeOptionsFor(line)}
                setAlloc={setAlloc}
                addAlloc={addAlloc}
                removeAlloc={removeAlloc}
                lotPreview={lotPreview}
                onNewStore={onNewStore}
              />
            ))}
          </tbody>
        </table>
      </div>

      {/* Same lines, one card each, for a screen too narrow for nine columns. */}
      <div className="space-y-3 sm:hidden">
        {lines.map((line) => (
          <ReceiptLineCard
            key={line.id}
            line={line}
            allocs={entries[line.id] ?? NO_ALLOCS}
            storeOptions={storeOptionsFor(line)}
            setAlloc={setAlloc}
            addAlloc={addAlloc}
            removeAlloc={removeAlloc}
            lotPreview={lotPreview}
            onNewStore={onNewStore}
          />
        ))}
      </div>
    </>
  )
}

/**
 * Lot Configuration (10 Dec 2026, like Job Work In): each line's lot, and a row
 * a box or roll: Box · Lot No · Qty · Note, its Unique Key on hovering the box;
 * a packing list can be pasted in.
 */
export function LotConfiguration({
  lotCards,
  lotNote,
  setAlloc,
  forWhat,
}: {
  lotCards: LotCard[]
  lotNote: ReactNode
  setAlloc: SetAlloc
  /** Whose lots these are, when a receipt has several (Book GRN: the PO number). */
  forWhat?: string
}) {
  // "Paste a packing list" open under one card, and what was pasted.
  const [pasteFor, setPasteFor] = useState<string | null>(null)
  const [pasted, setPasted] = useState('')
  if (!lotCards.length) return null
  const title = forWhat ? `Lot Configuration — ${forWhat}` : 'Lot Configuration'
  return (
    <div role="region" aria-label={title} className="space-y-3">
      <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <h4 className="text-foreground flex items-center gap-2 text-sm font-semibold">
          <Layers size={15} className="text-primary" /> {title}
        </h4>
        <span className="text-muted-foreground text-xs">{lotNote}</span>
      </div>
      {lotCards.map((c) => (
        <div key={c.alloc.key} data-lotcard={c.alloc.key} className="space-y-1.5">
          <LotLineCard
            no={c.no}
            title={c.title}
            unit={c.unit}
            places={c.places}
            received={num(c.alloc.received)}
            packName={c.packName}
            lot={{ packUomId: '', lotNumber: c.lot ?? '', rolls: c.rows }}
            onChange={(patch) => {
              const next = patch.rolls ?? c.rows
              // Rows past the count are kept, so a count raised again finds them.
              setAlloc(c.lineId, c.alloc.key, { rows: [...next, ...(c.alloc.rows ?? []).slice(next.length)] })
            }}
            columns={ROLL_COLUMNS}
            keyOf={c.keyOf}
            lotLabel="Lot No"
            hideKey
            firstNo={c.firstNo}
            emptyText="Stickers by the item's own rule; numbered when saved."
            toolbar={
              c.rows.length > 0 && (
                <button
                  type="button"
                  className="text-primary text-xs font-medium hover:underline disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline"
                  onClick={() => setPasteFor(pasteFor === c.alloc.key ? null : c.alloc.key)}
                  // A list pasted over a used roll would change its size, which is refused on saving.
                  disabled={c.rows.some((r) => r.locked)}
                  title={c.rows.some((r) => r.locked) ? 'A used roll is on this line: change the other rows one by one.' : undefined}
                >
                  <span className="inline-flex items-center gap-1">
                    <ClipboardPaste size={13} />
                    {pasteFor === c.alloc.key ? 'Close the paste box' : 'Paste sizes from packing list'}
                  </span>
                </button>
              )
            }
          />
          {pasteFor === c.alloc.key && (
            <PastePackingList
              card={c}
              text={pasted}
              onText={setPasted}
              onCancel={() => {
                setPasteFor(null)
                setPasted('')
              }}
              onFill={(list) => {
                const rows = list.map((x, i) => ({ ...(c.rows[i] ?? emptyRoll()), meters: String(x.qty), note: x.note || c.rows[i]?.note || '' }))
                setAlloc(c.lineId, c.alloc.key, { packs: String(rows.length), rows })
                setPasteFor(null)
                setPasted('')
              }}
            />
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * The supplier's packing list pasted in (21 Dec 2026, the owner: "users getting
 * confused … not able to understand how to use this option"): what to copy and
 * where from, an example, and each roll as it will be filled — its size, its
 * note, and whether the rolls add up to what was received — before anything
 * changes. Nothing is filled until "Fill N rolls" is pressed.
 */
function PastePackingList({
  card,
  text,
  onText,
  onCancel,
  onFill,
}: {
  card: LotCard
  text: string
  onText: (v: string) => void
  onCancel: () => void
  onFill: (list: Array<{ qty: number; note: string }>) => void
}) {
  const list = parsePackingList(text)
  const unit = card.unit || 'qty'
  const mark = (card.packName ?? 'R').trim().charAt(0).toUpperCase() || 'R'
  const total = Math.round(list.reduce((sum, r) => sum + r.qty, 0) * 1000) / 1000
  const received = num(card.alloc.received)
  const fmt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: card.places ?? 3 })
  // Lines with something on them that were not read as a size, said rather than dropped quietly.
  const written = text.split(/\r?\n/).filter((l) => l.trim() !== '').length
  const skipped = text.includes('\t') ? Math.max(0, written - list.length) : 0
  return (
    <div className="border-primary/40 bg-primary/5 space-y-3 rounded-xl border p-4" role="group" aria-label={`Paste sizes for line ${card.no}`}>
      <div className="flex items-start gap-3">
        <span className="bg-primary/15 text-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
          <ClipboardPaste size={17} />
        </span>
        <div className="min-w-0">
          <p className="text-foreground text-sm font-semibold">Paste each roll&apos;s size from the supplier&apos;s packing list</p>
          <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
            Copy the sizes from the packing list (Excel, WhatsApp or PDF) and paste them in the box — <b className="text-foreground font-medium">one roll on each line</b>.
            Copied two columns from Excel? The second one becomes the roll&apos;s note. Check the rolls on the right, then press Fill.
          </p>
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="block">
          <span className="form-label">1. Paste the sizes here</span>
          <textarea
            className="form-input min-h-[9rem] w-full font-mono text-sm"
            placeholder={`For example:\n52.5\n48\n50.25`}
            value={text}
            onChange={(e) => onText(e.target.value)}
            aria-label={`Packing list for line ${card.no}`}
            autoFocus
          />
        </label>
        <div>
          <span className="form-label">2. Check the rolls</span>
          {list.length === 0 ? (
            <div className="border-border text-muted-foreground flex min-h-[9rem] items-center justify-center rounded-lg border border-dashed bg-card px-4 text-center text-xs">
              Nothing to fill yet. Paste the sizes on the left and each roll shows here with its size.
            </div>
          ) : (
            <div className="border-border bg-card overflow-hidden rounded-lg border">
              <div className="max-h-48 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-secondary sticky top-0">
                    <tr className="text-muted-foreground text-left text-[11px] font-semibold uppercase tracking-wide">
                      <th className="px-3 py-1.5">{card.packName || 'Roll'}</th>
                      <th className="px-3 py-1.5 text-right">Size ({unit})</th>
                      <th className="px-3 py-1.5">Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((r, i) => (
                      <tr key={i} className="border-border/60 border-t">
                        <td className="px-3 py-1.5 font-mono text-xs">
                          {mark}-{String(card.firstNo + i).padStart(2, '0')}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{fmt(r.qty)}</td>
                        <td className="text-muted-foreground px-3 py-1.5 text-xs">{r.note || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-xs">
                <span className="text-foreground font-medium">
                  {list.length} {list.length === 1 ? 'roll' : 'rolls'} · {fmt(total)} {unit}
                </span>
                {received > 0 && Math.abs(total - received) < 0.0005 ? (
                  <span className="text-primary inline-flex items-center gap-1 font-medium">
                    <CheckCircle2 size={13} /> Matches the {fmt(received)} {unit} received
                  </span>
                ) : received > 0 ? (
                  <span className="warn-text">
                    Received is {fmt(received)} {unit} — the rolls come to {total > received ? `${fmt(total - received)} more` : `${fmt(received - total)} less`}
                  </span>
                ) : null}
              </div>
            </div>
          )}
          {skipped > 0 && (
            <p className="warn-text mt-1 text-xs">
              {skipped} {skipped === 1 ? 'line was' : 'lines were'} left out: no size could be read on {skipped === 1 ? 'it' : 'them'}.
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-muted-foreground mr-auto text-xs">
          {card.rows.length !== list.length && list.length > 0
            ? `Packed as changes from ${card.rows.length} to ${list.length} ${list.length === 1 ? 'roll' : 'rolls'}.`
            : ''}
        </span>
        <button type="button" className="btn-secondary h-9 text-sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn-primary h-9 text-sm" disabled={!list.length} onClick={() => onFill(list)}>
          {list.length ? `Fill ${list.length} ${list.length === 1 ? 'roll' : 'rolls'}` : 'Fill the rolls'}
        </button>
      </div>
    </div>
  )
}

/** An item named in a row, with its design and colour, and its PO when the receipt has several. */
function ItemCell({ line, poNumber }: { line: OrderLine; poNumber?: string }) {
  return (
    <td className="min-w-0 break-words px-3 py-2">
      <span className="text-foreground">{line.item.name}</span>
      {itemShade(line.item) && <span className="text-muted-foreground block text-[11px]">{itemShade(line.item)}</span>}
      {poNumber && <span className="text-muted-foreground block font-mono text-[11px]">{poNumber}</span>}
    </td>
  )
}

export type OverLine = { line: OrderLine; due: number; taking: number; extra: number; poNumber?: string }

/** More than the order needs, line by line: what is extra, and why — each line its own reason, all optional (owner, 9 Dec 2026). */
export function OverOrderSection({ overLines, reasons, onReason }: { overLines: OverLine[]; reasons: Record<string, string>; onReason: (lineId: string, value: string) => void }) {
  if (!overLines.length) return null
  return (
    <section aria-label="More than ordered arrived" className="border-border rounded-lg border">
      <div className="border-border border-b px-3 py-2">
        <h4 className="text-foreground text-sm font-semibold">More than ordered arrived</h4>
        <p className="text-muted-foreground mt-0.5 text-xs">These lines brought more than the order needs. You can write why for each (optional).</p>
      </div>
      <div className="overflow-x-auto">
        <table className="sheet-table w-full min-w-[34rem] text-sm">
          <thead>
            <tr className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
              <th className="px-3 py-1.5 text-left">Item</th>
              <th className="px-3 py-1.5 text-right">Still due</th>
              <th className="px-3 py-1.5 text-right">Receiving</th>
              <th className="px-3 py-1.5 text-right">Extra</th>
              <th className="w-[40%] px-3 py-1.5 text-left">Reason (optional)</th>
            </tr>
          </thead>
          <tbody>
            {overLines.map(({ line, due, taking, extra, poNumber }) => {
              const unit = line.item.uom?.symbol ?? ''
              return (
                <tr key={line.id} className="border-border border-t">
                  <ItemCell line={line} poNumber={poNumber} />
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {due} {unit}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    {taking} {unit}
                  </td>
                  <td className="warn-text whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">
                    {extra} {unit}
                  </td>
                  <td className="px-3 py-1.5">
                    <input
                      className="form-input h-9 w-full"
                      aria-label={`Reason for the extra on ${line.item.name}`}
                      value={reasons[line.id] ?? ''}
                      onChange={(e) => onReason(line.id, e.target.value)}
                      placeholder="e.g. supplier sent the full roll"
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export type ShortLine = { line: OrderLine; balance: number; poNumber?: string }

/** A short delivery, said once and plainly: which lines, how much is still to come, a tick to close it, and why (owner, 9 Dec 2026). */
export function ShortLinesSection({
  shortLines,
  closeRest,
  onToggle,
  reason,
  onReason,
}: {
  shortLines: ShortLine[]
  closeRest: Set<string>
  onToggle: (lineId: string, on: boolean) => void
  reason: string
  onReason: (v: string) => void
}) {
  if (!shortLines.length) return null
  const closing = shortLines.some((s) => closeRest.has(s.line.id))
  return (
    <section aria-label="Less than ordered arrived" className="border-border rounded-lg border">
      <div className="border-border border-b px-3 py-2">
        <h4 className="text-foreground text-sm font-semibold">Less than ordered arrived</h4>
        <p className="text-muted-foreground mt-0.5 text-xs">If the balance will not come, tick it to close it. The order will stop waiting for it.</p>
      </div>
      <table className="sheet-table w-full text-sm">
        <thead>
          <tr className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
            <th className="px-3 py-1.5 text-left">Item</th>
            <th className="px-3 py-1.5 text-right">Balance</th>
            <th className="w-28 px-3 py-1.5 text-center">Close balance</th>
          </tr>
        </thead>
        <tbody>
          {shortLines.map(({ line, balance, poNumber }) => {
            const unit = line.item.uom?.symbol ?? ''
            return (
              <tr key={line.id} className="border-border border-t">
                <ItemCell line={line} poNumber={poNumber} />
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  {balance} {unit}
                </td>
                <td className="px-3 py-2 text-center">
                  <input
                    type="checkbox"
                    className="h-4 w-4 cursor-pointer"
                    aria-label={`Close the balance of ${balance} ${unit} for ${line.item.name}`}
                    checked={closeRest.has(line.id)}
                    onChange={(e) => onToggle(line.id, e.target.checked)}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {closing && (
        <div className="border-border border-t px-3 py-2.5">
          <label className="block">
            <span className="form-label">
              Reason for closing <span className="text-red-400">*</span>
            </span>
            <input id="grn-close-rest-reason" className="form-input h-9" value={reason} onChange={(e) => onReason(e.target.value)} placeholder="e.g. supplier has no more stock" />
          </label>
        </div>
      )}
    </section>
  )
}

/**
 * Note and attachments, side by side under the lines. Both optional (owner,
 * 12 Dec 2026 — a file is no longer needed to save a receipt).
 */
export function NoteAndAttachments({
  notes,
  onNotes,
  editing,
  attachmentsRef,
  attachmentCount,
  recordId,
  onError,
  onCountChange,
  notesId,
  fileNote,
}: {
  notes: string
  onNotes: (v: string) => void
  editing: boolean
  attachmentsRef: RefObject<AttachmentsBoxHandle | null>
  attachmentCount: number
  recordId?: string
  onError: (message: string) => void
  onCountChange: (n: number) => void
  notesId?: string
  /** Said under Attachments, e.g. that a draft keeps no files (14 Dec 2026). */
  fileNote?: string
}) {
  return (
    <div className="border-border mt-2 grid gap-3 border-t pt-2 sm:grid-cols-2">
      <label className="block">
        <span className="form-label">Note (optional)</span>
        <input id={notesId} className="form-input h-9" value={notes} onChange={(e) => onNotes(e.target.value)} placeholder="Anything worth remembering about this delivery" />
      </label>

      <div data-attachments>
        <div className="mb-1.5 flex items-center gap-2">
          <Paperclip size={14} className="text-muted-foreground" />
          <span className="form-label mb-0">
            Attachments{' '}
            <span className="text-muted-foreground font-normal normal-case">
              — {attachmentCount ? `${attachmentCount} file${attachmentCount === 1 ? '' : 's'}` : 'optional'}
            </span>
          </span>
        </div>
        {fileNote && <p className="warn-text mb-1.5 text-xs font-medium">{fileNote}</p>}
        <AttachmentsBox ref={attachmentsRef} basePath="/purchase/grn" linkBasePath="/purchase/grn-attachments" recordId={recordId} onError={onError} onCountChange={onCountChange} />
      </div>
    </div>
  )
}

/**
 * A location not in the list (10 Dec 2026): the Warehouses form over the
 * receipt. Saved, it is in Masters → Warehouses and joins every Location list.
 */
export function NewLocationDialog({ ask, onClose, onCreated }: { ask: { name: string } | null; onClose: () => void; onCreated: (row: Store) => void }) {
  return (
    <MasterFormDialog<Store>
      open={ask !== null}
      onClose={onClose}
      onSaved={() => {}}
      onCreated={onCreated}
      resource="warehouses"
      fields={warehouseFormFields}
      initialValues={ask?.name ? { name: ask.name } : undefined}
      title="Location (warehouse / store)"
      stacked
    />
  )
}
