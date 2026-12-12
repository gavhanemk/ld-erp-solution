'use client'

/*
 * The rows of a goods receipt — one order line each, with where it went, how it
 * was packed and its lot — shared by Receive goods (one PO) and Book GRN (several
 * POs, owner 11 Dec 2026), so the two windows cannot drift apart. Moved here
 * unchanged from ReceiveGoodsDialog.
 */
import { QtyProblem } from '@/components/ui/QtyProblem'
import { useQtyRules } from '@/lib/qtyRules'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Plus, Minus } from 'lucide-react'
import { api, can } from '@/lib/api'
import { type GoodsReceiptLine, type GoodsReceiptPayload, type GoodsReceiptSupplier } from '@/components/print/docs/GoodsReceiptDocument'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { uomFormFields } from '@/components/masters/uomFormFields'
import { addPackUnit, packTypeOfUnit, usePackUnits, type PackUnit } from '@/components/packages/packUnits'
import { shortCloseNoun } from '@/components/purchase/shortClose'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { parseSizes } from '@/components/packages/packageTypes'
import { MAX_PACKS, emptyRoll, type LotRoll } from '@/components/inventory/CustomerLotConfig'
import { isSampleStore, sampleLabelOf, type SampleMaterialRef } from '@/components/purchase/sampleLines'
import { itemShade, type ShadeFields } from '@/lib/items'

/** An item named in a heading: its name, then its design and colour when it has them. */
export const nameWithShade = (it: { name: string } & ShadeFields) => [it.name, itemShade(it)].filter(Boolean).join(' · ')
/** An item named in a sentence: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
export const nameInWords = (it: { name: string } & ShadeFields) => (itemShade(it) ? `${it.name} (${itemShade(it)})` : it.name)

/**
 * Booking in what arrived against an order.
 *
 * The order is chosen first and its lines fill themselves in, because the store
 * keeper is checking a delivery against a document that already exists — asking
 * them to pick items again would be asking them to re-type an order somebody
 * else raised, and to get it wrong occasionally.
 *
 * Each line offers the quantity still due, which is right most of the time and
 * wrong visibly rather than silently when a delivery is short.
 *
 * Receiving and inspecting happen on this one screen. The mill's old ERP split
 * them — a store keeper recorded the arrival, and the receipt then sat in a
 * "Pending GRN for QC" list until somebody else entered approve and reject
 * quantities. Mahesh chose one screen on 18 Sep 2026: at this mill the same
 * person does both, and a second screen would be a queue that only ever had
 * one name in it.
 */

export interface OrderOption {
  id: string
  poNumber: string
  status: string
  supplier: { id: string; name: string } | null
  deliveryWarehouse: { id: string; name: string; address?: string | null } | null
  /** What the order itself is billed to, snapshotted the day it was raised. */
  supplierAddress?: string | null
}

export interface OrderLine {
  id: string
  qty: string | number
  receivedQty: string | number
  pendingQty: string | number
  unitRate: string | number
  /**
   * The pack it was ordered in (a box of 20 pcs) and what one holds. The
   * quantities above are in the item's own unit; a receipt is typed in the
   * pack, or loose in pieces.
   */
  uomId?: string | null
  uomFactor?: string | number
  uom?: { id: string; symbol: string; decimalPlaces?: number } | null
  /** Set once the balance of this line has been written off as not coming. */
  shortClosed?: boolean
  /** Shortage debit notes that still claim part of this line back (the receiving view lists them). */
  shortClaims?: Array<{ noteNumber: string; qty: number }>
  shortCloseReason?: string | null
  shortClosedBy?: { id: string; name: string } | null
  /**
   * The sample this line buys for, when it does. Such a line is received into
   * a sample store and nowhere else — the server refuses it anywhere else,
   * and refuses every other line in a sample store.
   */
  sampleMaterialId?: string | null
  sampleMaterial?: SampleMaterialRef | null
  /** The order line's own terms and wording, read only by the preview of the printed receipt. */
  discount?: string | number | null
  gstRate?: string | number | null
  description?: string | null
  hsnCode?: string | null
  item: {
    id: string
    code: string
    name: string
    hsnCode?: string | null
    uom: { symbol: string } | null
    category?: { id: string; name: string; parent?: { id: string; name: string } | null } | null
  } & ShadeFields
  /** Its stickers by the item's rule: whether it gets any, what one package is, how much one holds. */
  /** packUnit: the unit's name its item or category picked for that package ("Lump"). */
  pack?: { tracked: boolean; packType: string; packUnit?: string | null; perPack: number | null } | null
}

export interface OrderDetail extends OrderOption {
  lines: OrderLine[]
  /** Who in the mill asked for the goods, typed on the order; fills this receipt's "Ordered by". */
  orderedBy?: string | null
}

/**
 * One store's share of one line, kept as text so a half-typed number is not a
 * zero.
 *
 * A list rather than a single figure because a delivery of 800kg routinely
 * goes 500 to the fabric godown and 300 to the works. That is one delivery and
 * one receipt, and the old ERP had a row per location for exactly this.
 */
export interface Alloc {
  key: string
  warehouseId: string
  received: string
  /** The row's material lot, given by the server on save (never typed), printed on the stickers. */
  lot?: string
  /** How it came packed: "5" bundles, split evenly — or each one's size typed. */
  packs?: string
  packType?: string
  /** The unit picked from Units of Measure: "Lump". Its rules are packType's. */
  packUnit?: string
  /**
   * Its packages as the rows of the Lot Configuration (10 Dec 2026, like Job
   * Work In): each roll's size and note, and once saved its number and key
   * (its Unique Key). As many as "Packed as" says.
   */
  rows?: LotRoll[]
  /** Typed in the item's own unit (a loose delivery), not the pack it was ordered in. */
  loose?: boolean
}

/** What one package is, as the receipt asks it. */
export const PACK_NOUNS: Array<{ value: string; label: string }> = [
  { value: 'BUNDLE', label: 'Bundles' },
  { value: 'ROLL', label: 'Rolls' },
  { value: 'BOX', label: 'Boxes' },
  { value: 'CARTON', label: 'Cartons' },
  { value: 'BAG', label: 'Bags' },
  { value: 'PACKET', label: 'Packets' },
  { value: 'OTHER', label: 'Packages' },
]

export const round3 = (n: number) => Math.round(n * 1000) / 1000
export const qtyFmt = (n: number) => String(round3(n))

export const PACK_ONE: Record<string, string> = {
  BUNDLE: 'bundle',
  ROLL: 'roll',
  BOX: 'box',
  CARTON: 'carton',
  BAG: 'bag',
  PACKET: 'packet',
  OTHER: 'package',
}
/** "5 rolls", "1 roll". */
export const packWord = (type: string, n: number) =>
  `${n} ${n === 1 ? (PACK_ONE[type] ?? 'package') : (PACK_NOUNS.find((x) => x.value === type)?.label ?? 'Packages').toLowerCase()}`
/** A type's name when the Units of Measure master has no unit for it yet: "Bundle". */
export const typeName = (type: string) => {
  const one = PACK_ONE[type] ?? 'package'
  return one[0].toUpperCase() + one.slice(1)
}

/**
 * The packages a store row came in, as quantities — a sticker each. "5" of
 * 500 is five of 100, the last taking what does not divide; typed sizes are
 * taken as they are. Nothing said: none, and the item's own rule applies.
 */
/** What one of the order line's pack holds: 20 for a box of 20, 1 in the item's own unit. */
export const factorOf = (line: Pick<OrderLine, 'uomId' | 'uomFactor'>) => (line.uomId ? Number(line.uomFactor ?? 1) || 1 : 1)
/** A row's quantity in the item's own unit: 2 boxes of 20 is 40 pcs; loose pieces as typed. */
export const stockOf = (line: Pick<OrderLine, 'uomId' | 'uomFactor'>, a: Alloc) => num(a.received) * (a.loose ? 1 : factorOf(line))
/** What a row's quantity is counted in, for its whole-number check: the pack, or the item when loose. */
export const typedIn = (line: OrderLine, a: Alloc) =>
  line.uomId && !a.loose ? { uom: { symbol: line.uom?.symbol ?? null, decimalPlaces: line.uom?.decimalPlaces ?? null } } : line.item
/** "= 2 box" beside a quantity in pieces, for a line ordered in packs. */
export const inPacks = (line: OrderLine, pcs: number) =>
  line.uomId && factorOf(line) !== 1 ? `= ${Number((pcs / factorOf(line)).toFixed(3)).toLocaleString('en-IN')} ${line.uom?.symbol ?? ''}` : null

/**
 * A row's packages as the Lot Configuration shows them: as many as "Packed
 * as". A new row starts empty; nothing is shared out by itself (owner, 11 Dec
 * 2026): the store keeper types each quantity, or presses "Split received
 * evenly", and the rows must add up to what arrived before it saves.
 */
export function rowsOf(a: Alloc): LotRoll[] {
  const n = Math.min(Math.max(0, Math.floor(num(a.packs))), MAX_PACKS)
  if (!n) return []
  const kept = a.rows ?? []
  return kept.length >= n ? kept.slice(0, n) : [...kept, ...Array.from({ length: n - kept.length }, () => emptyRoll())]
}

export function packQtysOf(a: Alloc): number[] {
  return rowsOf(a).map((r) => round3(num(r.meters)))
}

/** A roll's key as the server will give it: the material lot with the roll's number before the year (lib/lotNumber). */
export function rollKeyOf(materialLot: string, n: number): string {
  const m = materialLot.match(/^(.*)(-\d{2}-\d{2})$/)
  return m ? `${m[1]}-${String(n).padStart(2, '0')}${m[2]}` : `${materialLot}-${String(n).padStart(2, '0')}`
}

/**
 * A packing list pasted in: one size a line, or rows copied from a sheet with
 * a tab between size and note.
 */
export function parsePackingList(text: string): Array<{ qty: number; note: string }> {
  if (!text.includes('\t')) return parseSizes(text).map((qty) => ({ qty, note: '' }))
  return text
    .split(/\r?\n/)
    .map((line) => line.split('\t').map((c) => c.trim()))
    .map(([size, note = '']) => ({ qty: round3(num((size ?? '').replace(/,/g, ''))), note }))
    .filter((r) => r.qty > 0)
}

/** The Lot Configuration's own column on a purchase receipt: a note (owner, 10 Dec 2026: no design no. or shade lot). */
export const ROLL_COLUMNS = [{ field: 'note' as const, label: 'Note', placeholder: 'e.g. short width', maxLength: 120 }]

/**
 * "Packed as" on a receipt row: how many bundles, rolls or boxes it came in.
 * One sticker is made for each, with its own quantity on it. Left empty, the
 * item's own rule decides, and the line under it says what that will be.
 */
export function PackedAs({
  line,
  alloc,
  row = 1,
  disabled,
  onChange,
}: {
  line: OrderLine
  alloc: Alloc
  /** Its place among the line's location rows: the second one's boxes say so. */
  row?: number
  disabled: boolean
  onChange: (patch: Partial<Alloc>) => void
}) {
  // "Add new unit" typed here: the Unit of Measure form, open over the receipt.
  const [newUnit, setNewUnit] = useState<string | null>(null)
  const units = usePackUnits()
  const pack = line.pack
  if (pack && !pack.tracked) {
    return <span className="text-muted-foreground text-xs">No stickers</span>
  }
  const received = num(alloc.received)
  const n = Math.max(0, Math.floor(num(alloc.packs)))
  const type = alloc.packType || pack?.packType || 'BUNDLE'
  // The unit shown: the one picked, else the item's usual one, else the master's unit for the type, else the type's own name.
  const packUnit =
    alloc.packUnit ||
    (type === pack?.packType ? pack?.packUnit : undefined) ||
    (type !== 'OTHER' ? units.find((u) => packTypeOfUnit(u.name) === type)?.name : undefined) ||
    typeName(type)
  const unitChoices = units.some((u) => u.name === packUnit) ? units.map((u) => u.name) : [packUnit, ...units.map((u) => u.name)]
  const pickUnit = (name: string) => onChange({ packUnit: name, packType: packTypeOfUnit(name) })
  /*
   * The count sets how many of the Lot Configuration's rows show; the rows
   * themselves are only ever added to, so retyping the count (3, backspace,
   * 3) loses nothing — not a typed size, nor a correction's roll numbers.
   * At most MAX_PACKS, as on Job Work In.
   */
  const setCount = (v: string) => {
    const n = Math.min(Math.max(0, Math.floor(num(v))), MAX_PACKS)
    const stored = alloc.rows ?? []
    onChange({
      packs: num(v) > MAX_PACKS ? String(MAX_PACKS) : v,
      rows: n > stored.length ? [...stored, ...Array.from({ length: n - stored.length }, () => emptyRoll())] : stored,
    })
  }

  return (
    <div>
      <div className="flex gap-1">
        <StepInput
          className="form-input h-9 w-14 shrink-0 text-right"
          value={alloc.packs ?? ''}
          onValueChange={setCount}
          max={MAX_PACKS}
          disabled={disabled}
          placeholder="—"
          aria-label={`How many packages of ${line.item.name}${row > 1 ? `, row ${row}` : ''}`}
        />
        <SmartSelect
          className="form-input h-9 min-w-0 flex-1"
          value={packUnit}
          onChange={(e) => pickUnit(e.target.value)}
          disabled={disabled}
          aria-label={`What one package of ${line.item.name} is${row > 1 ? `, row ${row}` : ''}`}
          onCreate={can('masters', 'create') ? (typed) => setNewUnit(typed) : undefined}
          createNoun="unit"
        >
          {unitChoices.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </SmartSelect>
      </div>
      <div className="text-muted-foreground mt-1 text-[11px]">
        {n > 0 ? (
          <>
            <b className="text-foreground font-semibold">{packWord(type, n)}</b> · sizes in Lot Configuration
          </>
        ) : received > 0 ? (
          pack?.perPack ? `Empty: ${Math.ceil(stockOf(line, alloc) / pack.perPack)} stickers` : 'Empty: 1 sticker for all'
        ) : null}
      </div>
      {/* A unit not in the list, added to Masters → Units of Measure and picked here. */}
      <MasterFormDialog<PackUnit>
        open={newUnit !== null}
        onClose={() => setNewUnit(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          addPackUnit(row)
          pickUnit(row.name)
        }}
        resource="uoms"
        fields={uomFormFields}
        initialValues={newUnit ? { name: newUnit } : undefined}
        title="Unit of measure"
        stacked
      />
    </div>
  )
}

/** The delivery's own paperwork, all of it optional. */
export interface Delivery {
  gateEntryNo: string
  gateEntryDate: string
  challanNo: string
  challanDate: string
  supplierBillNo: string
  supplierInvoiceNo: string
  supplierInvoiceDate: string
  packageCount: string
  driverName: string
  formNo: string
  clientName: string
  orderedBy: string
  referenceNo: string
}

export const BLANK_DELIVERY: Delivery = {
  // The gate keeps its own running count starting at 1 each day, so this is
  // right far more often than it is wrong — and it is one box fewer to type
  // on a delivery that is the first of the day, which is most of them.
  gateEntryNo: '01',
  gateEntryDate: '',
  challanNo: '',
  challanDate: '',
  supplierBillNo: '',
  supplierInvoiceNo: '',
  supplierInvoiceDate: '',
  packageCount: '',
  driverName: '',
  formNo: '',
  clientName: '',
  orderedBy: '',
  referenceNo: '',
}

export const num = (v: string | number | undefined) => Number(v) || 0

/** Blank rather than 0 or "", so an untouched box is left out of the payload. */
export const text = (v: string) => (v.trim() === '' ? null : v.trim())
export const when = (v: string) => (v === '' ? null : v)

/** An ISO instant, split for a `<input type="date">` and a `<input type="time">`. */
export const toDateInput = (iso?: string | null) => (iso ? iso.slice(0, 10) : '')
export const toTimeInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** What `GET /purchase/grn/:id?view=editing` sends back. */
export interface EditingGrn {
  vehicleNo: string | null
  notes: string | null
  grnDate: string
  gateEntryNo: string | null
  gateEntryDate: string | null
  challanNo: string | null
  challanDate: string | null
  supplierBillNo: string | null
  supplierInvoiceNo: string | null
  supplierInvoiceDate: string | null
  packageCount: number | null
  driverName: string | null
  formNo: string | null
  clientName: string | null
  orderedBy: string | null
  referenceNo: string | null
  overReceiptReason?: string | null
  supplierAddress: string | null
  shippingAddress: string | null
  lines: Array<{
    poLineId: string | null
    warehouseId: string
    receivedQty: string | number
    rejectedQty: string | number
    batchNumber?: string | null
    packType?: string | null
    packUnit?: string | null
    packQtys?: Array<string | number>
    packNotes?: string[]
    overReceiptReason?: string | null
    /** Its rolls with their numbers (10 Dec 2026); `locked` when one has been used. */
    rolls?: Array<{ rollNo: number; rollKey?: string | null; note: string | null; locked: string | null }>
  }>
  po: {
    id: string
    poNumber: string
    status: string
    supplier: OrderOption['supplier']
    deliveryWarehouse: OrderOption['deliveryWarehouse']
    supplierAddress?: string | null
    lines: Array<Omit<OrderLine, 'receivedQty' | 'pendingQty'>>
  } | null
  /** Received-elsewhere per order line — this receipt's own lines already left out. */
  otherReceived: Record<string, number>
}

/**
 * How far past its order a line may be booked before the receipt has to say
 * why. The server refuses at the same figure (`OVER_RECEIPT_ALLOWANCE` in the
 * purchase routes) — change both together.
 *
 * A little over is ordinary and needs nothing. Well over is usually a slipped
 * zero, so the line turns amber and the reason becomes required.
 */
export const OVER_RECEIPT_ALLOWANCE = 0.1

/**
 * Under a received box, for a line ordered in packs: what the figure is in -
 * the order's pack (2 boxes) or, for a loose delivery, pieces - and what it
 * comes to in pieces. Lines ordered in the item's own unit show nothing here.
 */
export function ReceivedIn({ line, alloc, disabled, onChange }: { line: OrderLine; alloc: Alloc; disabled: boolean; onChange: (loose: boolean) => void }) {
  if (!line.uomId || factorOf(line) === 1) return null
  const own = line.item.uom?.symbol ?? ''
  const pack = line.uom?.symbol ?? ''
  const pcs = stockOf(line, alloc)
  return (
    <div className="text-muted-foreground mt-0.5 text-right text-[10px]">
      <select
        className="form-input h-6 w-full px-1 py-0 text-[10px]"
        value={alloc.loose ? 'loose' : 'pack'}
        onChange={(e) => onChange(e.target.value === 'loose')}
        disabled={disabled}
        aria-label={`${line.item.name} received in`}
        title="Counted in the order's pack, or loose in pieces"
      >
        <option value="pack">
          {pack} ({factorOf(line).toLocaleString('en-IN')})
        </option>
        <option value="loose">{own} (loose)</option>
      </select>
      {!alloc.loose && pcs > 0 && (
        <p className="whitespace-nowrap">
          = {Number(pcs.toFixed(3)).toLocaleString('en-IN')} {own}
        </p>
      )}
    </div>
  )
}

/** Under a line: any shortage debit note that still claims part of it back. */
export function ShortClaims({ line, unit }: { line: OrderLine; unit: string }) {
  return (
    <>
      {(line.shortClaims ?? []).map((c) => (
        <div key={c.noteNumber} className="warn-text mt-1 break-words text-[11px]">
          {c.noteNumber} claims {Number(c.qty.toFixed(3))} {unit} of this back — if these are those goods, cancel that
          note after saving.
        </div>
      ))}
    </>
  )
}

export function wellPastOrder(ordered: number, already: number, taking: number): boolean {
  return ordered > 0 && already + taking > ordered * (1 + OVER_RECEIPT_ALLOWANCE) + 0.0001
}

export function OverNote({ extra, unit, wellOver }: { extra: number; unit: string; wellOver: boolean }) {
  const qty = `${Number(extra.toFixed(3))} ${unit}`.trim()
  // Everyday words for the store (9 Dec 2026): "the order needs" is what is
  // still due, so a part already received is not counted twice.
  return wellOver ? (
    <div className="warn-text mt-1 text-[11px] font-medium">
      This is {qty} more than the order needs. Please check the quantity. You can write the reason
      below.
    </div>
  ) : (
    <div className="text-muted-foreground mt-1 text-[11px]">This is {qty} more than the order needs.</div>
  )
}

/**
 * A row's lot number: never typed. The server gives it when the receipt is
 * saved and never changes it (lib/lotNumber on the API): the receipt gets a
 * lot, P015-G042-L001-26-27, and each material on it one under that,
 * P015-G042-L001-01-26-27. A new row shows "Auto on save"; a saved one its lot.
 */
export function LotNo({ lot, label }: { lot?: string; label: string }) {
  return (
    <input
      className="form-input text-muted-foreground h-9 w-full cursor-default px-2 font-mono text-[11px]"
      value={lot ?? ''}
      readOnly
      tabIndex={-1}
      placeholder="—"
      title={lot ? `${lot} — confirmed when the receipt is saved` : 'Shown once a quantity is typed'}
      aria-label={label}
    />
  )
}

/** A material's lot under its receipt's, as the server numbers it (lib/lotNumber materialLot). */
export function materialLotOf(receiptLot: string, n: number): string {
  return receiptLot.replace(/^(.*-L\d+)(-\d{2}-\d{2})$/, (_, head: string, year: string) => `${head}-${String(n).padStart(2, '0')}${year}`)
}

/** A stable empty list, so a line with no rows yet does not defeat the memo below. */
export const NO_ALLOCS: Alloc[] = []

/**
 * Under a sample line's item: which sample it is for, and why its Store box
 * offers only the sample stores. Said, because a store keeper who finds the
 * main godown missing from one line's list will otherwise think it broken.
 */
export function SampleNote({ line }: { line: OrderLine }) {
  if (!line.sampleMaterialId) return null
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
      {line.sampleMaterial && (
        <span className="teal-ink font-mono" title="Bought for this sample">
          {sampleLabelOf(line.sampleMaterial, line.item.name)}
        </span>
      )}
      <span className="text-muted-foreground">Received into a sample store only</span>
    </div>
  )
}

/**
 * One order line's rows in the What Arrived table.
 *
 * Its own component so it can be memoised: `setAlloc` replaces only the array
 * of the line that changed, so every other line's `allocs` keeps its identity
 * and skips re-rendering. That stops working the moment something rebuilds
 * `entries` wholesale.
 *
 * ── What the measurement actually showed ───────────────────────────────────
 *
 * Read this before assuming the memo is load-bearing. On a production build,
 * measured inside the page with the test runner's round trip removed, one
 * keystroke in a quantity box costs 67ms against 34ms for the note box outside
 * the table. Extracting and memoising this component, and the card below it,
 * took the DOM changes per keystroke from about 40 to 27 — and moved the
 * wall-clock not at all. 67ms before, 67ms after.
 *
 * So React's render work is NOT what those 33ms are. The figure is quantised
 * to frames (34ms is two, 67ms is four), which points at a second render-and-
 * paint cycle on the quantity path that nothing here has yet identified.
 * Whatever it is, it is not the number of lines being reconciled.
 *
 * These two components are kept anyway, on the ordinary grounds that 300 lines
 * of JSX inline in a map is worse than two named components, and that the work
 * they skip will matter on a twenty-line order in a way it does not on a
 * four-line one. They are not kept because they made typing faster, because
 * they did not.
 *
 * Also worth recording: measured on the dev server the two boxes came out at
 * 127ms and 128ms — indistinguishable — because dev-mode React renders
 * everything twice and buries the very difference being looked for. The
 * production build is the only one worth measuring.
 */
export const ReceiptLineRows = memo(function ReceiptLineRows({
  line,
  allocs,
  storeOptions,
  setAlloc,
  addAlloc,
  removeAlloc,
  lotPreview,
  onNewStore,
}: {
  line: OrderLine
  allocs: Alloc[]
  storeOptions: React.ReactNode
  setAlloc: (lineId: string, key: string, patch: Partial<Alloc>) => void
  addAlloc: (lineId: string) => void
  removeAlloc: (lineId: string, key: string) => void
  /** The lot each new row will be given (by row key), shown before saving. */
  lotPreview?: Record<string, string>
  /** "Add new location" in a row's Location list; absent without Masters → create. */
  onNewStore?: (lineId: string, key: string, typed: string) => void
}) {
  const ordered = num(line.qty)
  const already = num(line.receivedQty)
  const pending = ordered - already
  const unit = line.item.uom?.symbol ?? ''
  const qtyRules = useQtyRules()
  const done = pending <= 0 || Boolean(line.shortClosed)
  const category = line.item.category
  const categoryLabel = category
    ? category.parent
      ? `${category.parent.name} / ${category.name}`
      : category.name
    : null

  /* The whole line's share of this delivery, added across its stores — the
     figure that has to fit inside what is still due, and the one the server
     checks. */
  const lineAccepted = allocs.reduce((sum, a) => sum + stockOf(line, a), 0)
  const over = lineAccepted > pending + 0.0001

  return (
    <>
      {allocs.map((alloc, i) => {
        const first = i === 0

        return (
          <tr key={alloc.key} data-grid-row className="divide-border/60 divide-x [&>td]:align-top">
            {first && (
              <>
                <td rowSpan={allocs.length} className="align-top">
                  <div className="text-foreground text-sm font-medium">{line.item.name}</div>
                  {itemShade(line.item) && (
                    <div className="text-muted-foreground mt-0.5 text-[11px]">{itemShade(line.item)}</div>
                  )}
                  <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
                    <span className="font-mono">{line.item.code}</span>
                    {categoryLabel && (
                      <>
                        <span>·</span>
                        <span>{categoryLabel}</span>
                      </>
                    )}
                    {line.item.hsnCode && (
                      <>
                        <span>·</span>
                        <span>HSN {line.item.hsnCode}</span>
                      </>
                    )}
                  </div>
                  <SampleNote line={line} />
                  {over && (
                    <OverNote
                      extra={lineAccepted - pending}
                      unit={unit}
                      wellOver={wellPastOrder(ordered, already, lineAccepted)}
                    />
                  )}
                  {line.shortClosed && (
                    <div
                      className="warn-text mt-1 text-[11px]"
                      title={line.shortCloseReason ?? undefined}
                    >
                      {shortCloseNoun(line.receivedQty)}
                      {line.shortClosedBy ? ` by ${line.shortClosedBy.name}` : ''} — no more
                      expected
                    </div>
                  )}
                  <ShortClaims line={line} unit={unit} />
                </td>
                <td rowSpan={allocs.length} className="text-right align-top text-sm tabular-nums">
                  {ordered} {unit}
                  {inPacks(line, ordered) && <div className="text-muted-foreground text-[10px]">{inPacks(line, ordered)}</div>}
                </td>
                <td
                  rowSpan={allocs.length}
                  className="text-muted-foreground text-right align-top text-sm tabular-nums"
                >
                  {already > 0 ? `${already} ${unit}` : '—'}
                </td>
                <td rowSpan={allocs.length} className="text-right align-top text-sm tabular-nums">
                  {pending > 0 ? (
                    <span>
                      {Number(pending.toFixed(3))} {unit}
                      {inPacks(line, pending) && <span className="text-muted-foreground block text-[10px]">{inPacks(line, pending)}</span>}
                    </span>
                  ) : (
                    <span className="badge-success">complete</span>
                  )}
                </td>
              </>
            )}

            <td>
              <StepInput
                decimals
                className="form-input h-9 text-right"
                value={alloc.received}
                onValueChange={(v) => setAlloc(line.id, alloc.key, { received: v })}
                disabled={done}
                placeholder="Qty"
                aria-label={`Quantity of ${line.item.name} received on this receipt${
                  first ? '' : `, row ${i + 1}`
                }`}
                aria-invalid={!!qtyRules.placesProblem(alloc.received, typedIn(line, alloc))}
              />
              <ReceivedIn line={line} alloc={alloc} disabled={done} onChange={(loose) => setAlloc(line.id, alloc.key, { loose })} />
              <QtyProblem className="text-right" text={qtyRules.placesProblem(alloc.received, typedIn(line, alloc))} />
            </td>
            <td>
              <LotNo lot={alloc.lot ?? lotPreview?.[alloc.key]} label={`Lot number of ${line.item.name}${first ? '' : `, row ${i + 1}`}`} />
            </td>
            <td>
              <PackedAs line={line} alloc={alloc} row={i + 1} disabled={done} onChange={(patch) => setAlloc(line.id, alloc.key, patch)} />
            </td>
            <td>
              <SmartSelect
                className="form-input h-9"
                value={alloc.warehouseId}
                onChange={(e) => setAlloc(line.id, alloc.key, { warehouseId: e.target.value })}
                disabled={done}
                aria-label={`Location for ${line.item.name}${first ? '' : `, row ${i + 1}`}`}
                onCreate={onNewStore ? (typed) => onNewStore(line.id, alloc.key, typed) : undefined}
                createNoun="location"
              >
                <option value="">Choose…</option>
                {storeOptions}
              </SmartSelect>
            </td>
            <td>
              {/* One delivery can go to more than one store. The first row
                keeps the add button; the rest can be taken away again. */}
              <div className="flex gap-1">
                {first ? (
                  <button
                    type="button"
                    className="border-border text-muted-foreground hover:text-foreground hover:bg-secondary inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                    onClick={() => addAlloc(line.id)}
                    disabled={done}
                    title={`Send some of ${line.item.name} to another location (Alt+A)`}
                    aria-label={`Add another location for ${line.item.name}`}
                    aria-keyshortcuts="Alt+A"
                    data-grid-add="row"
                  >
                    <Plus size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="border-border text-muted-foreground inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors hover:text-red-400"
                    onClick={() => removeAlloc(line.id, alloc.key)}
                    title="Remove this location (Alt+Delete)"
                    aria-label={`Remove location row ${i + 1} for ${line.item.name}`}
                    aria-keyshortcuts="Alt+Delete"
                    data-grid-remove
                  >
                    <Minus size={14} />
                  </button>
                )}
              </div>
            </td>
          </tr>
        )
      })}
    </>
  )
})

/**
 * The same line as a card, for a screen too narrow for the table.
 *
 * `sm:hidden` hides it in CSS; React still renders every one of these on every
 * keystroke, on a desktop where not one of them is visible. That is why it is
 * memoised alongside the table rows — half the reconciliation was over here,
 * and memoising only the table would have left it doing the same work.
 *
 * See the note on `ReceiptLineRows` for what this did and did not buy.
 */
export const ReceiptLineCard = memo(function ReceiptLineCard({
  line,
  allocs,
  storeOptions,
  setAlloc,
  addAlloc,
  removeAlloc,
  lotPreview,
  onNewStore,
}: {
  line: OrderLine
  allocs: Alloc[]
  storeOptions: React.ReactNode
  setAlloc: (lineId: string, key: string, patch: Partial<Alloc>) => void
  addAlloc: (lineId: string) => void
  removeAlloc: (lineId: string, key: string) => void
  /** The lot each new row will be given (by row key), shown before saving. */
  lotPreview?: Record<string, string>
  /** "Add new location" in a row's Location list; absent without Masters → create. */
  onNewStore?: (lineId: string, key: string, typed: string) => void
}) {
  const ordered = num(line.qty)
  const already = num(line.receivedQty)
  const pending = ordered - already
  const unit = line.item.uom?.symbol ?? ''
  const qtyRules = useQtyRules()
  const done = pending <= 0 || Boolean(line.shortClosed)
  const category = line.item.category
  const categoryLabel = category
    ? category.parent
      ? `${category.parent.name} / ${category.name}`
      : category.name
    : null
  const lineAccepted = allocs.reduce((sum, a) => sum + stockOf(line, a), 0)
  const over = lineAccepted > pending + 0.0001
  const fieldLabel = 'text-muted-foreground text-[10px] font-semibold uppercase tracking-wider'

  return (
    <div key={line.id} className="border-border bg-card rounded-lg border p-3">
      <div className="text-foreground text-sm font-medium">{line.item.name}</div>
      {itemShade(line.item) && (
        <div className="text-muted-foreground mt-0.5 text-[11px]">{itemShade(line.item)}</div>
      )}
      <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
        <span className="font-mono">{line.item.code}</span>
        {categoryLabel && (
          <>
            <span>·</span>
            <span>{categoryLabel}</span>
          </>
        )}
        {line.item.hsnCode && (
          <>
            <span>·</span>
            <span>HSN {line.item.hsnCode}</span>
          </>
        )}
      </div>
      <SampleNote line={line} />
      {over && (
        <OverNote
          extra={lineAccepted - pending}
          unit={unit}
          wellOver={wellPastOrder(ordered, already, lineAccepted)}
        />
      )}
      {line.shortClosed && (
        <div className="warn-text mt-1 text-[11px]" title={line.shortCloseReason ?? undefined}>
          {shortCloseNoun(line.receivedQty)}
          {line.shortClosedBy ? ` by ${line.shortClosedBy.name}` : ''} — no more expected
        </div>
      )}
      <ShortClaims line={line} unit={unit} />

      <div className="border-border/70 mt-2 grid grid-cols-3 gap-2 border-t pt-2">
        <div>
          <p className={fieldLabel}>Ordered</p>
          <p className="text-sm tabular-nums">
            {ordered} {unit}
          </p>
          {inPacks(line, ordered) && <p className="text-muted-foreground text-[10px]">{inPacks(line, ordered)}</p>}
        </div>
        <div>
          <p className={fieldLabel}>Received</p>
          <p className="text-muted-foreground text-sm tabular-nums">
            {already > 0 ? `${already} ${unit}` : '—'}
          </p>
        </div>
        <div>
          <p className={fieldLabel}>Still due</p>
          {pending > 0 ? (
            <p className="text-sm tabular-nums">
              {Number(pending.toFixed(3))} {unit}
            </p>
          ) : (
            <span className="badge-success">complete</span>
          )}
        </div>
      </div>

      {allocs.map((alloc, i) => {
        const accepted = num(alloc.received)
        const first = i === 0

        return (
          <div key={alloc.key} className="border-border/70 mt-2 space-y-2 rounded-md border p-2">
            <div className="flex items-center justify-between">
              <span className={fieldLabel}>{allocs.length > 1 ? `Location ${i + 1}` : 'Location'}</span>
              {first ? (
                <button
                  type="button"
                  className="border-border text-muted-foreground hover:text-foreground hover:bg-secondary inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  onClick={() => addAlloc(line.id)}
                  disabled={done}
                  title={`Send some of ${line.item.name} to another location`}
                  aria-label={`Add another location for ${line.item.name}`}
                >
                  <Plus size={13} />
                </button>
              ) : (
                <button
                  type="button"
                  className="border-border text-muted-foreground inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors hover:text-red-400"
                  onClick={() => removeAlloc(line.id, alloc.key)}
                  title="Remove this location"
                  aria-label={`Remove location row ${i + 1} for ${line.item.name}`}
                >
                  <Minus size={13} />
                </button>
              )}
            </div>

            {/* Where this share goes — the table's Location column; the card
              had no picker of its own, so a phone could only book the default. */}
            <SmartSelect
              className="form-input h-9 w-full"
              value={alloc.warehouseId}
              onChange={(e) => setAlloc(line.id, alloc.key, { warehouseId: e.target.value })}
              disabled={done}
              aria-label={`Location for ${line.item.name}${first ? '' : `, row ${i + 1}`}`}
              onCreate={onNewStore ? (typed) => onNewStore(line.id, alloc.key, typed) : undefined}
              createNoun="location"
            >
              <option value="">Choose…</option>
              {storeOptions}
            </SmartSelect>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className={fieldLabel}>Received qty</label>
                <StepInput
                  decimals
                  className="form-input h-9 w-full text-right"
                  value={alloc.received}
                  onValueChange={(v) => setAlloc(line.id, alloc.key, { received: v })}
                  disabled={done}
                  placeholder="Qty"
                  aria-label={`Quantity of ${line.item.name} received on this receipt${
                    first ? '' : `, row ${i + 1}`
                  }`}
                  aria-invalid={!!qtyRules.placesProblem(alloc.received, typedIn(line, alloc))}
                />
                <ReceivedIn line={line} alloc={alloc} disabled={done} onChange={(loose) => setAlloc(line.id, alloc.key, { loose })} />
                <QtyProblem className="text-right" text={qtyRules.placesProblem(alloc.received, typedIn(line, alloc))} />
              </div>
              <div className="space-y-1">
                <label className={fieldLabel}>Lot no</label>
                <LotNo lot={alloc.lot ?? lotPreview?.[alloc.key]} label={`Lot number of ${line.item.name}${first ? '' : `, row ${i + 1}`}`} />
              </div>
            </div>
            <div className="space-y-1">
              <label className={fieldLabel}>Packed as</label>
              <PackedAs line={line} alloc={alloc} row={i + 1} disabled={done} onChange={(patch) => setAlloc(line.id, alloc.key, patch)} />
            </div>
          </div>
        )
      })}
    </div>
  )
})

/** One of the mill's stores, as the warehouse master lists it. */
export interface Store {
  id: string
  name: string
  address?: string | null
  isActive?: boolean
  /** SAMPLING for a sample store, GENERAL (or nothing) for any other. */
  purpose?: string | null
}

/**
 * The store a delivery starts in when its order names none: the one called
 * "Store", where the mill receives goods. Picked by name because the
 * warehouse master has no default flag; failing that, the first store in the
 * list, as before. The store keeper can still move any line elsewhere.
 */
export const defaultStoreId = (stores: Store[]) =>
  (stores.find((w) => w.name.trim().toLowerCase() === 'store') ?? stores[0])?.id ?? ''

/** A row the save sends: one store's share of one order line. */
export type ReceiptRow = { line: OrderLine; alloc: Alloc }

/*
 * The preview of the printed receipt (5 Dec 2026).
 *
 * Receive goods shows the note it is about to save, drawn by the print page's
 * own component from a payload shaped like `GET /purchase/grn/:id/print`. The
 * form holds nearly all of it; these are the facts it never loaded: the
 * supplier's address, GSTIN and phone, the order's date and tax split, and
 * who the note says prepared it. Asked of the purchase endpoints the order and
 * the receipt themselves print from, once an order is open.
 */
export interface SheetFacts {
  /** Which order (new) or receipt (correction) they were read for. */
  key: string
  supplier: GoodsReceiptSupplier | null
  poDate: string
  taxMode: GoodsReceiptPayload['taxMode']
  /** Prepared By: whoever records it now, or on a correction whoever first did. */
  createdBy: { name: string } | null
  /** A correction's own number. */
  grnNumber: string | null
  /**
   * A correction's lines as saved, with the stickers each has now. Saving
   * keeps a line's stickers unless its packing changes, so the note goes on
   * counting them. None for a new receipt.
   */
  before: Array<{
    poLineId: string | null
    warehouseId: string
    packQtys: number[]
    packType: string | null
    packs: GoodsReceiptLine['packs']
  }>
}

export const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * The sizes of the stickers made on saving for a line nobody said the packing
 * of: what one holds by the item's rule, the last taking the rest, or one for
 * the lot. The server's `suggestQtys` (services/package.service), which makes
 * them, line for line.
 */
export function stickerSizes(total: number, perPack: number | null): number[] {
  const t = round3(total)
  if (!(t > 0)) return []
  if (!perPack || perPack >= t) return [t]
  const n = Math.floor(t / perPack + 1e-9)
  if (n > 500) return [t]
  const rest = round3(t - n * perPack)
  return [...Array.from({ length: n }, () => perPack), ...(rest > 0.0005 ? [rest] : [])]
}

/** Each new row's lot, as saving numbers them: one per material under the receipt lot, in the order they first appear. */
export function lotPreviewOf(lines: OrderLine[], entries: Record<string, Alloc[]>, receiptLot: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!receiptLot) return out
  const byItem = new Map<string, string>()
  for (const line of lines) {
    for (const a of entries[line.id] ?? []) {
      if (a.lot || num(a.received) <= 0) continue
      let lot = byItem.get(line.item.id)
      if (!lot) {
        lot = materialLotOf(receiptLot, byItem.size + 1)
        byItem.set(line.item.id, lot)
      }
      out[a.key] = lot
    }
  }
  return out
}

/** A Lot Configuration card: one per receipt row that brings in an item kept in packages. */
export type LotCard = {
  lineId: string
  alloc: Alloc
  no: string
  title: string
  unit: string
  places: number
  packName: string
  lot: string | null
  rows: LotRoll[]
  firstNo: number
  keyOf?: (k: number) => string | null
}

/**
 * The Lot Configuration's cards (10 Dec 2026), in the order the lines are saved —
 * so one item in two stores numbers on across both, as the server numbers it.
 * `noPrefix` names the PO block on a Book GRN receipt ("2." for its second PO).
 */
export function lotCardsOf(
  lines: OrderLine[],
  entries: Record<string, Alloc[]>,
  lotPreview: Record<string, string>,
  opts: { editing: boolean; places: (typed: ReturnType<typeof typedIn>) => number; noPrefix?: string },
): LotCard[] {
  const out: LotCard[] = []
  const before = new Map<string, number>()
  lines.forEach((line, li) => {
    if (line.pack?.tracked === false) return
    ;(entries[line.id] ?? []).forEach((alloc, ai) => {
      if (!(num(alloc.received) > 0)) return
      const typed = typedIn(line, alloc)
      const places = opts.places(typed)
      const rows = rowsOf(alloc)
      const firstNo = 1 + (before.get(line.item.id) ?? 0)
      before.set(line.item.id, firstNo - 1 + rows.length)
      const lot = alloc.lot || lotPreview[alloc.key] || null
      const type = alloc.packType || line.pack?.packType || 'BUNDLE'
      out.push({
        lineId: line.id,
        alloc,
        no: `${opts.noPrefix ?? ''}${ai === 0 ? String(li + 1) : `${li + 1}.${ai + 1}`}`,
        title: `${line.item.code} · ${nameWithShade(line.item)}`,
        unit: ('uom' in typed && typed.uom?.symbol) || line.item.uom?.symbol || '',
        places,
        packName: alloc.packUnit || (type === line.pack?.packType ? line.pack?.packUnit : undefined) || typeName(type),
        lot,
        rows,
        firstNo,
        // A new receipt shows each key before saving; a correction's new rows get theirs on saving.
        keyOf: !opts.editing && lot ? (k: number) => rollKeyOf(lot, firstNo + k) : undefined,
      })
    })
  })
  return out
}

/** What a receipt sends for its rows — the same from Receive goods and Book GRN. */
export function receiptLinesOf(rows: ReceiptRow[], over: { lineIds: Set<string>; reasons: Record<string, string> }) {
  return rows.map(({ line, alloc }) => {
    // How it came packed: a sticker for each package, made on saving.
    // Its packages: the Lot Configuration's rows, each a roll whose number a correction keeps (services/purchaseRolls).
    const lotRows = line.pack?.tracked === false ? [] : rowsOf(alloc)
    const packQtys = lotRows.map((r) => round3(num(r.meters)))
    const packNotes = lotRows.map((r) => (r.note ?? '').trim())
    const rolls = lotRows.map((r) => ({
      ...(r.rollNo ? { rollNo: r.rollNo } : {}),
      qty: round3(num(r.meters)),
      note: r.note?.trim() || null,
    }))
    const packType = alloc.packType || line.pack?.packType || 'BUNDLE'
    // The unit picked, else the item's usual one when it came packed that way.
    const packUnit = alloc.packUnit || (packType === line.pack?.packType ? line.pack?.packUnit : null)
    return {
      poLineId: line.id,
      warehouseId: alloc.warehouseId,
      // In the order's pack, or loose in pieces; the server turns it into pieces.
      receivedQty: num(alloc.received),
      // Its own reason for the extra, on every row of an over line.
      ...(over.lineIds.has(line.id) && over.reasons[line.id]?.trim() ? { overReason: over.reasons[line.id].trim() } : {}),
      ...(line.uomId ? { inStockUnit: !!alloc.loose } : {}),
      // No lot sent: the server numbers each lot itself (lib/lotNumber).
      ...(packQtys.length
        ? {
            packType,
            ...(packUnit ? { packUnit } : {}),
            packQtys,
            ...(packNotes.some(Boolean) ? { packNotes } : {}),
            rolls,
          }
        : {}),
    }
  })
}

/**
 * A saved receipt's lines as editable rows, for a correction (Receive goods and
 * Book GRN alike). Saved in pieces: a line ordered in packs reopens in its packs
 * when everything divides (40 pcs, packages of 20: 2 boxes, 1 and 1), otherwise
 * loose, in pieces, as it was received. Its rows keep each roll's size, details,
 * number and key (a line from before rolls reads its notes off the line instead).
 */
export function allocsFromSaved(saved: EditingGrn['lines'], orderLines: OrderLine[], makeKey: () => string): Record<string, Alloc[]> {
  const byPoLine: Record<string, Alloc[]> = {}
  for (const l of saved) {
    if (!l.poLineId) continue
    const arr = byPoLine[l.poLineId] ?? (byPoLine[l.poLineId] = [])
    const orderLine = orderLines.find((x) => x.id === l.poLineId)
    const f = orderLine ? factorOf(orderLine) : 1
    const savedPcs = (l.packQtys ?? []).map((q) => round3(Number(q)))
    const divides = (q: number) => Math.abs(q / f - Math.round(q / f)) < 1e-9
    const loose = f !== 1 && !(divides(Number(l.receivedQty)) && savedPcs.every(divides))
    const per = loose ? 1 : f
    const received = String(round3(Number(l.receivedQty) / per))
    const packQtys = savedPcs.map((q) => round3(q / per))
    const rolls = l.rolls?.length === packQtys.length ? l.rolls : []
    const rows: LotRoll[] = packQtys.map((q, i) => ({
      ...emptyRoll(String(q)),
      rollNo: rolls[i]?.rollNo ?? null,
      rollKey: rolls[i]?.rollKey ?? '',
      note: (rolls.length ? rolls[i]?.note : l.packNotes?.[i]) ?? '',
      locked: rolls[i]?.locked ?? null,
    }))
    arr.push({
      key: makeKey(),
      warehouseId: l.warehouseId,
      received,
      loose,
      lot: l.batchNumber ?? '',
      packType: l.packType ?? '',
      packUnit: l.packUnit ?? '',
      packs: packQtys.length ? String(packQtys.length) : '',
      rows,
    })
  }
  return byPoLine
}

/** A challan number as the server compares them: case and spaces ignored. */
export const challanKey = (no: string) => no.toLowerCase().replace(/\s+/g, '')

/**
 * One challan = one GRN (owner, 11 Dec 2026), said under the challan box and in the
 * list before Preview rather than after the save is refused. A correction keeping its
 * own challan is not asked again: the server checks only a changed one.
 */
export function useChallanCheck({
  challanNo,
  supplierId,
  grnId,
  savedChallan,
}: {
  challanNo: string
  supplierId: string | null | undefined
  grnId?: string
  savedChallan?: string | null
}) {
  const [taken, setTaken] = useState<string | null>(null)
  const asked = useRef(0)
  const check = useCallback(async () => {
    const no = challanNo.trim()
    const ask = ++asked.current
    if (!no || !supplierId || (grnId && savedChallan != null && challanKey(no) === challanKey(savedChallan))) {
      setTaken(null)
      return
    }
    try {
      const res = await api.get<{ data: { grnNumber: string; grnDate: string } | null }>(
        `/purchase/grn/challan-check?supplierId=${supplierId}&challanNo=${encodeURIComponent(no)}${grnId ? `&exceptGrnId=${grnId}` : ''}`,
      )
      // Only the answer to the latest number typed.
      if (ask !== asked.current) return
      const on = res.data
      setTaken(
        on
          ? `Challan ${no} from this supplier is already booked on ${on.grnNumber} (${new Date(on.grnDate).toLocaleDateString('en-GB').replace(/\//g, '-')}). One challan is booked on one GRN — if it covers more POs, cancel ${on.grnNumber} (while unbilled) and book the whole challan with Book GRN.`
          : null,
      )
    } catch {
      if (ask === asked.current) setTaken(null)
    }
  }, [challanNo, supplierId, grnId, savedChallan])
  useEffect(() => {
    const t = setTimeout(check, 400)
    return () => clearTimeout(t)
  }, [check])
  return { taken, check }
}

/**
 * What Receive goods refuses one at a time, listed together for Book GRN before
 * Preview: a row in a store of the wrong kind, one line going into one location
 * twice, and packages that do not add up to what arrived.
 */
export function receiptRowProblems(rows: ReceiptRow[], stores: Store[]): string[] {
  const out: string[] = []
  rows.forEach(({ line, alloc }, i) => {
    const name = nameInWords(line.item)
    const store = stores.find((w) => w.id === alloc.warehouseId)
    if (!alloc.warehouseId && line.sampleMaterialId && !stores.some(isSampleStore)) {
      out.push(`${name} is bought for a sample and can only go into a sample store, and none is set up — mark one as a sample store under Masters → Warehouses`)
    }
    if (store && isSampleStore(store) !== Boolean(line.sampleMaterialId)) {
      out.push(
        line.sampleMaterialId
          ? `${name} is bought for a sample and goes into a sample store only — pick one in its Location box`
          : `${name} cannot go into ${store.name} — it is a sample store, kept for samples' material`,
      )
    }
    if (alloc.warehouseId && rows.findIndex((r, j) => j < i && r.line.id === line.id && r.alloc.warehouseId === alloc.warehouseId) !== -1) {
      out.push(`${name} goes into the same location twice — put it all on one row, or pick another location`)
    }
    if (line.pack?.tracked !== false) {
      const qtys = packQtysOf(alloc)
      const total = round3(qtys.reduce((sum, q) => sum + q, 0))
      const empty = qtys.findIndex((q) => !(q > 0))
      if (empty >= 0) out.push(`${name}: package ${empty + 1} has no quantity — fill it in Lot Configuration`)
      else if (qtys.length && Math.abs(total - num(alloc.received)) > 0.0005) {
        out.push(`${name}: the packages add up to ${qtyFmt(total)}, but ${qtyFmt(num(alloc.received))} arrived — make them match in Lot Configuration`)
      }
    }
  })
  return out
}
