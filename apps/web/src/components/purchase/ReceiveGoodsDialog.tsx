'use client'

import { QtyProblem } from '@/components/ui/QtyProblem'
import { useQtyRules } from '@/lib/qtyRules'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  X,
  Loader2,
  AlertCircle,
  Plus,
  Minus,
  PackageCheck,
  Truck,
  MapPin,
  ClipboardList,
  FileText,
  Paperclip,
  Pencil,
  CheckCheck,
  Layers,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import {
  api,
  apiErrorMessage,
  ApiError,
  can,
  currentUser,
  masterResource,
  type Paginated,
  type Single,
} from '@/lib/api'
import { canCloseShort } from '@/lib/access'
import { amountInWords } from '@ld-erp/shared'
import { PREVIEW_NUMBER, PreviewConfirmDialog, usePreviewConfirm, type PrintHeader } from '@/components/print/preview'
import {
  GoodsReceiptDocument,
  type GoodsReceiptLine,
  type GoodsReceiptPayload,
  type GoodsReceiptSupplier,
} from '@/components/print/docs/GoodsReceiptDocument'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { uomFormFields } from '@/components/masters/uomFormFields'
import { warehouseFormFields } from '@/components/masters/warehouseFormFields'
import { addPackUnit, packTypeOfUnit, usePackUnits, type PackUnit } from '@/components/packages/packUnits'
import {
  Section,
  addressLine,
  type SupplierAddressRow,
} from '@/components/purchase/PurchaseOrderDialog'
import { AttachmentsBox, type AttachmentsBoxHandle } from '@/components/purchase/AttachmentsBox'
import { IconField, Readout } from '@/components/purchase/FormBits'
import { shortCloseNoun } from '@/components/purchase/shortClose'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { useEscape } from '@/lib/useEscape'
import { useDialogFocus } from '@/lib/keys'
import { StepInput } from '@/components/ui/StepInput'
import { parseSizes } from '@/components/packages/packageTypes'
import { LotLineCard, MAX_PACKS, emptyRoll, splitEvenly as splitLot, type LotRoll } from '@/components/inventory/CustomerLotConfig'
import type { InwardRef } from '@/components/packages/InwardStickers'
import {
  defaultStoreFor,
  isSampleStore,
  sampleLabelOf,
  storesForLine,
  type SampleMaterialRef,
} from '@/components/purchase/sampleLines'
import { itemShade, type ShadeFields } from '@/lib/items'

/** An item named in a heading: its name, then its design and colour when it has them. */
const nameWithShade = (it: { name: string } & ShadeFields) => [it.name, itemShade(it)].filter(Boolean).join(' · ')

/** An item named in a sentence: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const nameInWords = (it: { name: string } & ShadeFields) => (itemShade(it) ? `${it.name} (${itemShade(it)})` : it.name)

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

interface OrderOption {
  id: string
  poNumber: string
  status: string
  supplier: { id: string; name: string } | null
  deliveryWarehouse: { id: string; name: string; address?: string | null } | null
  /** What the order itself is billed to, snapshotted the day it was raised. */
  supplierAddress?: string | null
}

interface OrderLine {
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

interface OrderDetail extends OrderOption {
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
interface Alloc {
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
   * Work In): each roll's size, design no., shade lot and note, and once saved
   * its number and key. As many as "Packed as" says.
   */
  rows?: LotRoll[]
  /** A row's size was typed by hand: the rows stop following what was received. */
  handTyped?: boolean
  /** Typed in the item's own unit (a loose delivery), not the pack it was ordered in. */
  loose?: boolean
}

/** What one package is, as the receipt asks it. */
const PACK_NOUNS: Array<{ value: string; label: string }> = [
  { value: 'BUNDLE', label: 'Bundles' },
  { value: 'ROLL', label: 'Rolls' },
  { value: 'BOX', label: 'Boxes' },
  { value: 'CARTON', label: 'Cartons' },
  { value: 'BAG', label: 'Bags' },
  { value: 'PACKET', label: 'Packets' },
  { value: 'OTHER', label: 'Packages' },
]

const round3 = (n: number) => Math.round(n * 1000) / 1000
const qtyFmt = (n: number) => String(round3(n))

const PACK_ONE: Record<string, string> = {
  BUNDLE: 'bundle',
  ROLL: 'roll',
  BOX: 'box',
  CARTON: 'carton',
  BAG: 'bag',
  PACKET: 'packet',
  OTHER: 'package',
}
/** "5 rolls", "1 roll". */
const packWord = (type: string, n: number) =>
  `${n} ${n === 1 ? (PACK_ONE[type] ?? 'package') : (PACK_NOUNS.find((x) => x.value === type)?.label ?? 'Packages').toLowerCase()}`
/** A type's name when the Units of Measure master has no unit for it yet: "Bundle". */
const typeName = (type: string) => {
  const one = PACK_ONE[type] ?? 'package'
  return one[0].toUpperCase() + one.slice(1)
}

/**
 * The packages a store row came in, as quantities — a sticker each. "5" of
 * 500 is five of 100, the last taking what does not divide; typed sizes are
 * taken as they are. Nothing said: none, and the item's own rule applies.
 */
/** What one of the order line's pack holds: 20 for a box of 20, 1 in the item's own unit. */
const factorOf = (line: Pick<OrderLine, 'uomId' | 'uomFactor'>) => (line.uomId ? Number(line.uomFactor ?? 1) || 1 : 1)
/** A row's quantity in the item's own unit: 2 boxes of 20 is 40 pcs; loose pieces as typed. */
const stockOf = (line: Pick<OrderLine, 'uomId' | 'uomFactor'>, a: Alloc) => num(a.received) * (a.loose ? 1 : factorOf(line))
/** What a row's quantity is counted in, for its whole-number check: the pack, or the item when loose. */
const typedIn = (line: OrderLine, a: Alloc) =>
  line.uomId && !a.loose ? { uom: { symbol: line.uom?.symbol ?? null, decimalPlaces: line.uom?.decimalPlaces ?? null } } : line.item
/** "= 2 box" beside a quantity in pieces, for a line ordered in packs. */
const inPacks = (line: OrderLine, pcs: number) =>
  line.uomId && factorOf(line) !== 1 ? `= ${Number((pcs / factorOf(line)).toFixed(3)).toLocaleString('en-IN')} ${line.uom?.symbol ?? ''}` : null

/**
 * A row's packages as the Lot Configuration shows them: as many as "Packed
 * as", splitting what was received evenly until a size is typed by hand.
 * Pieces and cartons split whole: 10 in 3 packages is 3, 3 and 4.
 */
function rowsOf(a: Alloc, places = 3): LotRoll[] {
  const n = Math.min(Math.max(0, Math.floor(num(a.packs))), MAX_PACKS)
  if (!n) return []
  const kept = a.rows ?? []
  const rows = kept.length >= n ? kept.slice(0, n) : [...kept, ...Array.from({ length: n - kept.length }, () => emptyRoll())]
  if (a.handTyped) return rows
  return evenRows(rows, num(a.received), places)
}

/**
 * What arrived shared evenly over the rows, the way the card's own "Split
 * received evenly" shares it (one rule, so pressing it changes nothing): a
 * roll already used keeps its size and the others share the rest.
 */
function evenRows(rows: LotRoll[], received: number, places: number): LotRoll[] {
  const lockedTotal = round3(rows.filter((r) => r.locked).reduce((t, r) => t + num(r.meters), 0))
  const each = splitLot(received - lockedTotal, rows.filter((r) => !r.locked).length, places)
  let j = 0
  return rows.map((r) => (r.locked ? r : { ...r, meters: each[j++] ?? '' }))
}

function packQtysOf(a: Alloc, places = 3): number[] {
  return rowsOf(a, places).map((r) => round3(num(r.meters)))
}

/** A roll's key as the server will give it: the material lot with the roll's number before the year (lib/lotNumber). */
function rollKeyOf(materialLot: string, n: number): string {
  const m = materialLot.match(/^(.*)(-\d{2}-\d{2})$/)
  return m ? `${m[1]}-${String(n).padStart(2, '0')}${m[2]}` : `${materialLot}-${String(n).padStart(2, '0')}`
}

/**
 * A packing list pasted in: one size a line, or rows copied from a sheet with
 * tabs between size, design no., shade lot and note.
 */
function parsePackingList(text: string): Array<{ qty: number; designNo: string; shadeLot: string; note: string }> {
  if (!text.includes('\t')) return parseSizes(text).map((qty) => ({ qty, designNo: '', shadeLot: '', note: '' }))
  return text
    .split(/\r?\n/)
    .map((line) => line.split('\t').map((c) => c.trim()))
    .map(([size, designNo = '', shadeLot = '', note = '']) => ({ qty: round3(num((size ?? '').replace(/,/g, ''))), designNo, shadeLot, note }))
    .filter((r) => r.qty > 0)
}

/** The Lot Configuration's own columns on a purchase receipt. */
const ROLL_COLUMNS = [
  { field: 'designNo' as const, label: 'Design no.', placeholder: 'e.g. D-12', maxLength: 60 },
  { field: 'shadeLot' as const, label: 'Shade lot', placeholder: 'e.g. 4471', maxLength: 60 },
  { field: 'note' as const, label: 'Note', placeholder: 'e.g. short width', maxLength: 120 },
]

/** Which rolls share a shade lot: "Shade lots: 4471 × 2 rolls · 4472 × 1 roll". */
function shadeSummary(rows: LotRoll[]): string | null {
  const counts = new Map<string, number>()
  let without = 0
  for (const r of rows) {
    if (!(num(r.meters) > 0)) continue
    const lot = (r.shadeLot ?? '').trim()
    if (lot) counts.set(lot, (counts.get(lot) ?? 0) + 1)
    else without++
  }
  if (!counts.size) return null
  const rolls = (n: number) => `${n} ${n === 1 ? 'roll' : 'rolls'}`
  const parts = [...counts].map(([lot, n]) => `${lot} × ${rolls(n)}`)
  if (without) parts.push(`no shade lot × ${rolls(without)}`)
  return `Shade lots: ${parts.join(' · ')}`
}

/**
 * "Packed as" on a receipt row: how many bundles, rolls or boxes it came in.
 * One sticker is made for each, with its own quantity on it. Left empty, the
 * item's own rule decides, and the line under it says what that will be.
 */
function PackedAs({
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
interface Delivery {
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

const BLANK_DELIVERY: Delivery = {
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

const num = (v: string | number | undefined) => Number(v) || 0

/** Blank rather than 0 or "", so an untouched box is left out of the payload. */
const text = (v: string) => (v.trim() === '' ? null : v.trim())
const when = (v: string) => (v === '' ? null : v)

/** An ISO instant, split for a `<input type="date">` and a `<input type="time">`. */
const toDateInput = (iso?: string | null) => (iso ? iso.slice(0, 10) : '')
const toTimeInput = (iso?: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** What `GET /purchase/grn/:id?view=editing` sends back. */
interface EditingGrn {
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
    rolls?: Array<{ rollNo: number; rollKey?: string | null; designNo: string | null; shadeLot: string | null; note: string | null; locked: string | null }>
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
const OVER_RECEIPT_ALLOWANCE = 0.1

/**
 * Under a received box, for a line ordered in packs: what the figure is in -
 * the order's pack (2 boxes) or, for a loose delivery, pieces - and what it
 * comes to in pieces. Lines ordered in the item's own unit show nothing here.
 */
function ReceivedIn({ line, alloc, disabled, onChange }: { line: OrderLine; alloc: Alloc; disabled: boolean; onChange: (loose: boolean) => void }) {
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
function ShortClaims({ line, unit }: { line: OrderLine; unit: string }) {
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

function wellPastOrder(ordered: number, already: number, taking: number): boolean {
  return ordered > 0 && already + taking > ordered * (1 + OVER_RECEIPT_ALLOWANCE) + 0.0001
}

function OverNote({ extra, unit, wellOver }: { extra: number; unit: string; wellOver: boolean }) {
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
function LotNo({ lot, label }: { lot?: string; label: string }) {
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
function materialLotOf(receiptLot: string, n: number): string {
  return receiptLot.replace(/^(.*-L\d+)(-\d{2}-\d{2})$/, (_, head: string, year: string) => `${head}-${String(n).padStart(2, '0')}${year}`)
}

/** A stable empty list, so a line with no rows yet does not defeat the memo below. */
const NO_ALLOCS: Alloc[] = []

/**
 * Under a sample line's item: which sample it is for, and why its Store box
 * offers only the sample stores. Said, because a store keeper who finds the
 * main godown missing from one line's list will otherwise think it broken.
 */
function SampleNote({ line }: { line: OrderLine }) {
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
const ReceiptLineRows = memo(function ReceiptLineRows({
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
const ReceiptLineCard = memo(function ReceiptLineCard({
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
interface Store {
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
const defaultStoreId = (stores: Store[]) =>
  (stores.find((w) => w.name.trim().toLowerCase() === 'store') ?? stores[0])?.id ?? ''

/** A row the save sends: one store's share of one order line. */
type ReceiptRow = { line: OrderLine; alloc: Alloc }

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
interface SheetFacts {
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

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * The sizes of the stickers made on saving for a line nobody said the packing
 * of: what one holds by the item's rule, the last taking the rest, or one for
 * the lot. The server's `suggestQtys` (services/package.service), which makes
 * them, line for line.
 */
function stickerSizes(total: number, perPack: number | null): number[] {
  const t = round3(total)
  if (!(t > 0)) return []
  if (!perPack || perPack >= t) return [t]
  const n = Math.floor(t / perPack + 1e-9)
  if (n > 500) return [t]
  const rest = round3(t - n * perPack)
  return [...Array.from({ length: n }, () => perPack), ...(rest > 0.0005 ? [rest] : [])]
}

export function ReceiveGoodsDialog({
  onClose,
  onSaved,
  poId: startOn,
  grnId,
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

  const [entries, setEntries] = useState<Record<string, Alloc[]>>({})
  const [vehicleNo, setVehicleNo] = useState('')
  const [grnDate, setGrnDate] = useState('')
  /** The GRN No and receipt lot a new receipt will be given, shown before saving. */
  const [nextNumbers, setNextNumbers] = useState<{ grnNumber: string; receiptLot: string } | null>(null)
  const [grnTime, setGrnTime] = useState('')
  const [notes, setNotes] = useState('')
  const [delivery, setDelivery] = useState<Delivery>(BLANK_DELIVERY)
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
  const [supplierAddresses, setSupplierAddresses] = useState<SupplierAddressRow[]>([])
  const [supplierAddressId, setSupplierAddressId] = useState('')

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
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])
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
  const storeOptions = useMemo(() => {
    const optionsOf = (list: Store[]) =>
      list.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))
    return { general: optionsOf(storesForLine(allStores, false)), sample: optionsOf(storesForLine(allStores, true)) }
  }, [allStores])

  /*
   * One line's list. Nearly always one of the two above, untouched, so the
   * memo on the line's rows holds.
   *
   * The exception is a receipt being corrected whose line already sits in a
   * store of the other kind — booked before the store was made a sample
   * store, or the other way round. That store is added to this one line's
   * list, said for what it is, rather than the box coming up blank over a
   * store the goods are actually in. Saving it there is refused below, with
   * the reason.
   */
  const storeOptionsFor = (line: OrderLine) => {
    const isSample = Boolean(line.sampleMaterialId)
    const base = isSample ? storeOptions.sample : storeOptions.general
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
  }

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
        const [w, sent, partly] = await Promise.all([
          masterResource<Store>('warehouses').list({
            limit: 100,
          }),
          editing
            ? null
            : api.get<Paginated<OrderOption>>('/purchase/orders?status=SENT&limit=100&view=picker'),
          editing
            ? null
            : api.get<Paginated<OrderOption>>(
                '/purchase/orders?status=PARTIALLY_RECEIVED&limit=100&view=picker'
              ),
        ])
        if (cancelled) return
        setOrders([...(sent?.data ?? []), ...(partly?.data ?? [])])
        // Only the stores in use. A store switched off in Masters is not
        // somewhere goods can arrive, and listing it beside the real one is
        // how a delivery ends up booked into a godown that no longer exists.
        setWarehouses(w.data.filter((x) => x.isActive !== false))
        setRetiredStores(w.data.filter((x) => x.isActive === false))
      } catch {
        if (!cancelled) setError('Could not load the open purchase orders.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [editing])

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

        const byPoLine: Record<string, Alloc[]> = {}
        for (const l of g.lines) {
          if (!l.poLineId) continue
          const arr = byPoLine[l.poLineId] ?? (byPoLine[l.poLineId] = [])
          // Saved in pieces. A line ordered in packs reopens in its packs when
          // everything divides (40 pcs, packages of 20: 2 boxes, 1 and 1);
          // otherwise loose, in pieces, as it was received.
          const orderLine = detail.lines.find((x) => x.id === l.poLineId)
          const f = orderLine ? factorOf(orderLine) : 1
          const savedPcs = (l.packQtys ?? []).map((q) => round3(Number(q)))
          const divides = (q: number) => Math.abs(q / f - Math.round(q / f)) < 1e-9
          const loose = f !== 1 && !(divides(Number(l.receivedQty)) && savedPcs.every(divides))
          const per = loose ? 1 : f
          const received = String(round3(Number(l.receivedQty) / per))
          const packQtys = savedPcs.map((q) => round3(q / per))
          // Its rows as saved: each roll's size, details, number and key (a line
          // from before rolls reads its notes off the line instead).
          const rolls = l.rolls?.length === packQtys.length ? l.rolls : []
          const rows: LotRoll[] = packQtys.map((q, i) => ({
            ...emptyRoll(String(q)),
            rollNo: rolls[i]?.rollNo ?? null,
            rollKey: rolls[i]?.rollKey ?? '',
            designNo: rolls[i]?.designNo ?? '',
            shadeLot: rolls[i]?.shadeLot ?? '',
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
            // Saved sizes stand as they are: they do not re-split.
            handTyped: true,
          })
        }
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

  /*
   * The supplier's addresses on file, and which one this receipt starts on.
   *
   * Matched back to the order's own snapshot by its text, the same way the
   * order form itself reopens a saved address — neither document keeps a
   * link to the address row, because an address the master changes tomorrow
   * must not rewrite a receipt already saved today. If nothing matches — a
   * new order, or the supplier's addresses have moved on — the default on
   * file is the honest thing to offer.
   */
  useEffect(() => {
    if (!order?.supplier) {
      setSupplierAddresses([])
      setSupplierAddressId('')
      return
    }
    let cancelled = false
    void api
      .get<{ data: SupplierAddressRow[] }>(`/masters/suppliers/${order.supplier.id}/addresses`)
      .then((res) => {
        if (cancelled) return
        setSupplierAddresses(res.data)
        const snapshot = order.supplierAddress?.trim()
        const same = snapshot ? res.data.find((a) => addressLine(a) === snapshot) : undefined
        setSupplierAddressId(
          same?.id ?? (res.data.find((a) => a.isDefault) ?? res.data[0])?.id ?? ''
        )
      })
      .catch(() => {
        if (!cancelled) setSupplierAddresses([])
      })
    return () => {
      cancelled = true
    }
  }, [order?.supplier?.id, order?.supplierAddress])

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

  /** Each new row's lot, as saving numbers them: one per material, in the order they first appear. */
  const lotPreview = useMemo(() => {
    const out: Record<string, string> = {}
    if (!order || !nextNumbers) return out
    const byItem = new Map<string, string>()
    for (const line of order.lines) {
      for (const a of entries[line.id] ?? []) {
        if (a.lot || num(a.received) <= 0) continue
        let lot = byItem.get(line.item.id)
        if (!lot) {
          lot = materialLotOf(nextNumbers.receiptLot, byItem.size + 1)
          byItem.set(line.item.id, lot)
        }
        out[a.key] = lot
      }
    }
    return out
  }, [order, entries, nextNumbers])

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
  // "Paste a packing list" open under one card, and what was pasted.
  const [pasteFor, setPasteFor] = useState<string | null>(null)
  const [pasted, setPasted] = useState('')

  /*
   * The Lot Configuration's cards (10 Dec 2026): one per receipt row that
   * brings in an item kept in packages, in the order the lines are saved — so
   * one item in two stores numbers on across both, as the server numbers it.
   */
  const lotCards = useMemo(() => {
    const out: Array<{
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
    }> = []
    const before = new Map<string, number>()
    ;(order?.lines ?? []).forEach((line, li) => {
      if (line.pack?.tracked === false) return
      ;(entries[line.id] ?? []).forEach((alloc, ai) => {
        if (!(num(alloc.received) > 0)) return
        const typed = typedIn(line, alloc)
        const places = qtyRules.places(typed)
        const rows = rowsOf(alloc, places)
        const firstNo = 1 + (before.get(line.item.id) ?? 0)
        before.set(line.item.id, firstNo - 1 + rows.length)
        const lot = alloc.lot || lotPreview[alloc.key] || null
        const type = alloc.packType || line.pack?.packType || 'BUNDLE'
        out.push({
          lineId: line.id,
          alloc,
          no: ai === 0 ? String(li + 1) : `${li + 1}.${ai + 1}`,
          title: `${line.item.code} · ${nameWithShade(line.item)}`,
          unit: ('uom' in typed && typed.uom?.symbol) || line.item.uom?.symbol || '',
          places,
          packName: alloc.packUnit || (type === line.pack?.packType ? line.pack?.packUnit : undefined) || typeName(type),
          lot,
          rows,
          firstNo,
          // A new receipt shows each key before saving; a correction's new rows get theirs on saving.
          keyOf: !editing && lot ? (k: number) => rollKeyOf(lot, firstNo + k) : undefined,
        })
      })
    })
    return out
  }, [order, entries, lotPreview, editing, qtyRules])
  const receiptLotShown =
    nextNumbers?.receiptLot && !editing ? nextNumbers.receiptLot : (lotCards.find((c) => c.lot)?.lot?.replace(/-\d{2}(-\d{2}-\d{2})$/, '$1') ?? null)

  const packSummary = useMemo(() => {
    const byType = new Map<string, number>()
    for (const line of order?.lines ?? []) {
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
  }, [order, entries])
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
          ? `${nameInWords(misplaced.line.item)} is bought for a sample and goes into a sample store only. Pick one in its Store box.`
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
      const qtys = packQtysOf(alloc, qtyRules.places(typedIn(line, alloc)))
      return qtys.length > 0 && (qtys.some((q) => !(q > 0)) || Math.abs(round3(qtys.reduce((sum, q) => sum + q, 0)) - num(alloc.received)) > 0.0005)
    })
    if (offPacks) {
      const qtys = packQtysOf(offPacks.alloc, qtyRules.places(typedIn(offPacks.line, offPacks.alloc)))
      const empty = qtys.findIndex((q) => !(q > 0))
      document.querySelector(`[data-lotcard="${offPacks.alloc.key}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      return setError(
        empty >= 0
          ? `${nameInWords(offPacks.line.item)}: package ${empty + 1} has no quantity. Fill it in Lot Configuration.`
          : `${nameInWords(offPacks.line.item)}: the packages add up to ${qtyFmt(qtys.reduce((sum, q) => sum + q, 0))}, but ${qtyFmt(num(offPacks.alloc.received))} arrived. Make them match in Lot Configuration.`
      )
    }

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

      lines: rows.map(({ line, alloc }) => {
        // How it came packed: a sticker for each package, made on saving.
        // Its packages: the Lot Configuration's rows, each a roll whose number a correction keeps (services/purchaseRolls).
        const lotRows = line.pack?.tracked === false ? [] : rowsOf(alloc, qtyRules.places(typedIn(line, alloc)))
        const packQtys = lotRows.map((r) => round3(num(r.meters)))
        const packNotes = lotRows.map((r) => (r.note ?? '').trim())
        const rolls = lotRows.map((r) => ({
          ...(r.rollNo ? { rollNo: r.rollNo } : {}),
          qty: round3(num(r.meters)),
          designNo: r.designNo.trim() || null,
          shadeLot: r.shadeLot?.trim() || null,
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
          ...(overLineIds.has(line.id) && overReasons[line.id]?.trim() ? { overReason: overReasons[line.id].trim() } : {}),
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
      }),
    }
  }

  /*
   * Saving, exactly as before 5 Dec 2026 — but reached only from Confirm &
   * Save in the preview. It runs the checks again: nothing reaches the server
   * that the form would not have sent.
   */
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
            { ...paperwork, poId: order.id }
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
          supplier: g.po.supplier,
          poDate: g.po.poDate,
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

  /** The paperwork boxes, so eleven near-identical labels are written once. */
  const paper = (
    label: string,
    field: keyof Delivery,
    opts: {
      type?: string
      placeholder?: string
      help?: React.ReactNode
      min?: number
      /** Refused on save, and said so before the press rather than after it. */
      required?: boolean
    } = {}
  ) => (
    <label className="block">
      <span className="form-label">
        {label}
        {opts.required && (
          <span className="ml-0.5 text-red-400" aria-hidden>
            *
          </span>
        )}
      </span>
      <input
        type={opts.type ?? 'text'}
        required={opts.required}
        aria-required={opts.required}
        /* Tinted while empty, the same amber the order form's missing
          quantities wear. Not red: nothing has gone wrong yet — the box is
          simply not filled in, and a form that opens shouting is a form
          people stop reading. */
        className={`form-input h-9${
          opts.required && delivery[field].trim() === '' ? 'border-amber-500/70' : ''
        }`}
        value={delivery[field]}
        min={opts.min}
        onChange={(e) => {
          const raw = e.target.value
          // A package count under zero is not a smaller delivery, it is a
          // typo — the box simply will not hold one, the same way it will
          // not hold a letter. "-" alone is let through rather than bounced
          // on the first keystroke of a number that has not been typed yet.
          if (opts.min != null && raw !== '-' && Number(raw) < opts.min) return
          if (field === 'packageCount') setPackagesTyped(raw.trim() !== '')
          setField({ [field]: raw } as Partial<Delivery>)
        }}
        placeholder={opts.placeholder}
      />
      {opts.help && <span className="form-help">{opts.help}</span>}
    </label>
  )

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

  const form = createPortal(
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/60 p-2 backdrop-blur-sm sm:left-[var(--sidebar-current-width)] sm:p-3">
      {/* `h-full`, not a cap. A cap only says how tall the card may not be, so
        a form shorter than the screen hugs its content and the leftover is
        split above and below as centring slack — which is the strip of dimmed
        page that kept showing over the top. Filling the height makes the
        margin the padding and nothing else. */}
      <div
        ref={dialogRef}
        className="glass-card po-form flex h-full max-h-full w-full flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="grn-dialog-title"
      >
        {/* Header — stays put while the body scrolls, so it is always clear
          what is being filled in and Save is always one press away. */}
        <div className="border-border flex shrink-0 items-center justify-between gap-4 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="bg-primary/10 border-primary/20 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border">
              <PackageCheck size={19} className="text-primary" />
            </div>
            <div>
              <h2
                id="grn-dialog-title"
                className="text-foreground truncate text-xl font-semibold tracking-tight"
              >
                {editing ? 'Correct a receipt' : 'Receive goods'}
              </h2>
              <p className="text-muted-foreground mt-0.5 text-[13px]">
                {order
                  ? `${editing ? 'Correcting' : 'Against'} ${order.poNumber} — ${order.supplier?.name ?? 'supplier not named'}`
                  : editing
                    ? 'Opening the receipt…'
                    : 'Book in a delivery against a purchase order'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="hidden md:block">
              <button
                className="btn-primary"
                onClick={() => void review()}
                disabled={saving || !order || loadingOrder}
              >
                {saving ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : editing ? (
                  <Pencil size={15} />
                ) : (
                  <PackageCheck size={15} />
                )}
                {editing ? 'Save correction' : 'Receive goods'}
              </button>
            </div>
            <button onClick={onClose} className="btn-ghost p-2" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Body — the only thing that scrolls */}
        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-2.5">
          {error && (
            <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
              <p className="text-sm text-red-400">{error}</p>
            </div>
          )}

          {editing && (
            <label className="block">
              <span className="form-label">Why this receipt is being corrected (required)</span>
              <input
                className="form-input h-9"
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder="e.g. store keeper mis-typed the quantity that arrived"
              />
            </label>
          )}

          <Section icon={FileText} title="Purchase &amp; Supplier Details">
            {/* Two groups rather than one flat row of five, and each sized
              by `auto-fit` rather than a fixed column count. A fixed
              `grid-cols-3` for order/supplier/vehicle looked right on the
              one phone it was built against and then clipped its own date
              and time boxes to "dd-m" and "--:-" on a narrower one — a
              track that has nowhere left to shrink just cuts the text
              inside it instead of admitting defeat. `minmax` gives every
              column a floor it will not shrink past, so a row that cannot
              fit at that floor drops a column instead of clipping one.
              `sm:contents` dissolves both groups at the tablet width up —
              the five fields fall back into the plain `sm:grid-cols-2
              lg:grid-cols-5` row this section already had, unchanged. */}
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-6">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 sm:contents">
                {/* The receipt's own number, before saving too (owner, 9 Dec 2026). */}
                <label className="block">
                  <span className="form-label">GRN No</span>
                  <input
                    className="form-input text-muted-foreground h-9 font-mono text-xs"
                    value={editing ? (facts?.grnNumber ?? '') : (nextNumbers?.grnNumber ?? '')}
                    placeholder="—"
                    readOnly
                    tabIndex={-1}
                    aria-label="GRN No"
                  />
                  {!editing && nextNumbers && (
                    <span className="text-muted-foreground mt-1 block text-[11px]">Confirmed when you save</span>
                  )}
                </label>
                <label className="block">
                  <span className="form-label">PO No</span>
                  {/* Fixed when the form was opened against an order — Receive
                    on that order's row has already answered this, and a list of
                    every other order is only a chance to receive against the
                    wrong one. Only the page's own "Receive goods" button, which
                    starts from no order, offers the choice. */}
                  {editing || startOn ? (
                    <input
                      className="form-input text-muted-foreground h-9"
                      value={
                        order?.poNumber ?? orders.find((o) => o.id === startOn)?.poNumber ?? ''
                      }
                      placeholder="Loading…"
                      disabled
                    />
                  ) : (
                    <SmartSelect
                      className="form-input h-9"
                      value={poId}
                      onChange={(e) => setPoId(e.target.value)}
                      disabled={loadingLists}
                    >
                      <option value="">Choose…</option>
                      {orders.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.poNumber}
                        </option>
                      ))}
                    </SmartSelect>
                  )}
                </label>
                <label className="block">
                  <span className="form-label">Supplier Name</span>
                  <input
                    className="form-input text-muted-foreground h-9"
                    value={order?.supplier?.name ?? ''}
                    disabled
                    placeholder="—"
                  />
                </label>
              </div>
              <div className="mt-2.5 grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 sm:mt-0 sm:contents">
                <label className="block">
                  <span className="form-label">Vehicle number</span>
                  <input
                    className="form-input h-9"
                    value={vehicleNo}
                    onChange={(e) => setVehicleNo(e.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="form-label">Received on</span>
                  <input
                    type="date"
                    className="form-input h-9"
                    value={grnDate}
                    onChange={(e) => setGrnDate(e.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="form-label">At</span>
                  <input
                    type="time"
                    className="form-input h-9"
                    value={grnTime}
                    onChange={(e) => setGrnTime(e.target.value)}
                    aria-label="Time the goods were received"
                  />
                </label>
              </div>
            </div>

            {/* The supplier's own address, and which of the mill's stores the
              lorry arrived at — the old system's "Billing Address" and
              "Shipping Address", side by side since they are answered
              together. Shown once an order is picked, since that is where
              both defaults come from. */}
            {order && (
              /* Boxed, and captioned above like every other field on the form.
                 These were a bare line of 11px grey riding on a hairline rule:
                 the address the delivery is checked against read as a footnote
                 rather than as one of the two facts the store keeper is meant
                 to confirm before signing for a lorry. A pin and a lorry say
                 which is which without reading either caption. */
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {order.supplier &&
                  (supplierAddresses.length > 1 ? (
                    <IconField label="Supplier Address" icon={MapPin}>
                      <SmartSelect
                        className="form-input pl-9"
                        value={supplierAddressId}
                        onChange={(e) => setSupplierAddressId(e.target.value)}
                        aria-label="Which of the supplier's addresses this delivery is checked against"
                      >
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
                      {supplierAddresses[0]
                        ? addressLine(supplierAddresses[0])
                        : (order.supplierAddress ?? '—')}
                    </Readout>
                  ))}

                {stores.length + keptRetired.length > 1 ? (
                  <IconField label="Shipping Address" icon={Truck}>
                    <SmartSelect
                      className="form-input pl-9"
                      value={shippingWarehouseId}
                      onChange={(e) => setShippingWarehouseId(e.target.value)}
                      aria-label="Which of the mill's locations this delivery arrived at"
                      onCreate={onNewStore ? (typed) => setNewStore({ name: typed, for: 'shipping' }) : undefined}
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
                    {stores[0]
                      ? `${stores[0].name}${stores[0].address ? ` — ${stores[0].address}` : ''}`
                      : '—'}
                  </Readout>
                )}
              </div>
            )}
          </Section>

          {/* —— The delivery's own paperwork ——

            Eleven boxes, none of them required. They are here because the
            mill's old ERP had every one of them, and because they are what
            settles a query about the supplier's bill months later: the gate
            entry is our own independent trace that a lorry came, and the
            challan is the document that physically travelled with the goods.

            Collapsible, and open to start. Somebody standing at the gate with
            the paperwork in hand wants it in front of them; somebody booking
            in a walk-in delivery with no paperwork at all can fold it away.

            Folded to start when correcting, though. The paperwork was filled
            in when the lorry arrived and is almost never what is wrong — a
            correction is nearly always a quantity. Eleven boxes already
            answered stood between the person and the one row they came to
            change, and pushed the lines off the bottom of the screen on a
            laptop. Folded, the whole receipt fits without scrolling, and the
            paperwork is one press away on the days it is the thing that was
            mis-typed. */}
          <Section
            /* Remounted once a receipt being corrected has arrived. `Section`
              reads `openByDefault` when it mounts, and the form mounts before
              the record does — at that moment every box is empty and "is the
              challan missing?" has no answer yet. */
            key={editing && loadingOrder ? 'paperwork-loading' : 'paperwork'}
            icon={ClipboardList}
            title="Delivery Paperwork"
            foldable
            /* Folded when correcting, because a correction is nearly always a
              quantity — unless the challan is what is missing, in which case
              the panel holding it cannot start out of sight. */
            openByDefault={!editing || !delivery.challanNo || !delivery.challanDate}
            summary="Challan number and date needed — gate entry and the supplier's bill optional"
          >
            {/* `auto-fit`, not a fixed two columns — the gate entry pairs
              with its own date and the challan with its on any phone wide
              enough to hold both without clipping either, and drops to one
              column instead of clipping on a phone that is not. */}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(105px,1fr))] gap-2.5 lg:grid-cols-4">
              {paper('Gate entry number', 'gateEntryNo')}
              {paper('Gate entry date', 'gateEntryDate', { type: 'date' })}
              {paper('Challan number', 'challanNo', {
                required: true,
                help: 'A range is fine when one delivery covers several',
              })}
              {paper('Challan date', 'challanDate', { type: 'date', required: true })}

              {paper('Supplier bill number', 'supplierInvoiceNo', {
                help: 'What accounts will book the bill against',
              })}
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

              {paper('Driver name', 'driverName')}
              {paper('Client name', 'clientName')}
              {paper('Ordered by', 'orderedBy')}
              {paper('Reference', 'referenceNo')}
            </div>
          </Section>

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
              <div className="border-border hidden overflow-x-auto rounded-lg border sm:block">
                {/* A floor, so the columns scroll rather than squash. Most of
                them are figures being typed into, and a number box squeezed to
                two characters is one somebody will mis-key.

                `table-fixed`, not auto. Auto layout sizes a column off the
                widest thing that could ever sit in it — and a `<SmartSelect>`'s
                "widest thing" is its longest option, not whatever is currently
                chosen. One warehouse with a long name anywhere in the list was
                enough to push the Store column wide and starve some other
                column of the room this colgroup gives it, which is what was
                actually clipping a name as ordinary as "Fabric Godown". Fixed
                layout makes the colgroup the only vote; content never
                overrides it. The one column without a percentage — the
                add-store button — gets a pixel width instead, because fixed
                layout has no equivalent of auto's "shrink to content" trick. */}
                {/* Nine columns were declared here for a seven-column table.
                    Under `table-fixed` the colgroup is the only vote, so the
                    two spare entries became two empty columns down the right
                    of every row — the whitespace — and every real column was
                    reading a width meant for the one before it. Store was the
                    sixth header taking the sixth col's 8%, which is why a
                    name as ordinary as "Fabric Godown" came out as "Fabric
                    G…" in a box the comment above says was widened to stop
                    exactly that. Seven cols now, one per header, and they add
                    up to 100. */}
                {/* Nine now: the lot and how it came packed, for its stickers. */}
                <table className="data-table table-compact w-full min-w-[1180px] table-fixed">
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
                    {order.lines.map((line) => (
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

              {/* Same lines, one card each, for a screen too narrow for nine
                columns. Every store split for a line sits inside its own
                boxed block underneath, so nothing is typed off the right
                edge of a table nobody can widen. */}
              <div className="space-y-3 sm:hidden">
                {order.lines.map((line) => (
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

              {/* Lot Configuration (10 Dec 2026, like Job Work In): each line's lot,
                and a row a roll with its size, design, shade lot and key. */}
              {lotCards.length > 0 && (
                <div role="region" aria-label="Lot Configuration" className="space-y-3">
                  <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                    <h4 className="text-foreground flex items-center gap-2 text-sm font-semibold">
                      <Layers size={15} className="text-primary" /> Lot Configuration
                    </h4>
                    <span className="text-muted-foreground text-xs">
                      {receiptLotShown ? (
                        <>
                          Receipt lot <span className="text-foreground font-mono">{receiptLotShown}</span>
                          {editing ? '' : ' · confirmed when you save'}
                        </>
                      ) : (
                        'Lots are given when you save'
                      )}
                    </span>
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
                          /*
                           * Sizes that are still the even split keep following what
                           * arrived; a correction's saved sizes never do. Rows past
                           * the count are kept, so a count raised again finds them.
                           */
                          const even = evenRows(next, num(c.alloc.received), c.places)
                          const saved = c.rows.some((r) => r.rollNo)
                          const handTyped = saved || next.some((r, i) => r.meters !== even[i].meters)
                          setAlloc(c.lineId, c.alloc.key, { rows: [...next, ...(c.alloc.rows ?? []).slice(next.length)], handTyped })
                        }}
                        columns={ROLL_COLUMNS}
                        keyOf={c.keyOf}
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
                              {pasteFor === c.alloc.key ? 'Close' : 'Paste a packing list'}
                            </button>
                          )
                        }
                      />
                      {pasteFor === c.alloc.key && (
                        <div className="space-y-1.5">
                          <textarea
                            className="form-input min-h-[5rem] w-full text-sm"
                            placeholder={'One size a line, or rows copied from a sheet:\nsize · design no. · shade lot · note'}
                            value={pasted}
                            onChange={(e) => setPasted(e.target.value)}
                            aria-label={`Packing list for line ${c.no}`}
                          />
                          <button
                            type="button"
                            className="btn-secondary h-8 text-xs"
                            disabled={!parsePackingList(pasted).length}
                            onClick={() => {
                              const list = parsePackingList(pasted)
                              const rows = list.map((x, i) => ({
                                ...(c.rows[i] ?? emptyRoll()),
                                meters: String(x.qty),
                                designNo: x.designNo || c.rows[i]?.designNo || '',
                                shadeLot: x.shadeLot || c.rows[i]?.shadeLot || '',
                                note: x.note || c.rows[i]?.note || '',
                              }))
                              setAlloc(c.lineId, c.alloc.key, { packs: String(rows.length), rows, handTyped: true })
                              setPasteFor(null)
                              setPasted('')
                            }}
                          >
                            Use {parsePackingList(pasted).length || ''} sizes
                          </button>
                        </div>
                      )}
                      {shadeSummary(c.rows) && <p className="text-muted-foreground text-xs">{shadeSummary(c.rows)}</p>}
                    </div>
                  ))}
                </div>
              )}

              {/* More than the order needs, line by line: what is extra, and why —
                each line its own reason, all optional (owner, 9 Dec 2026). */}
              {booksOverOrder && (
                <section aria-label="More than ordered arrived" className="border-border rounded-lg border">
                  <div className="border-border border-b px-3 py-2">
                    <h4 className="text-foreground text-sm font-semibold">More than ordered arrived</h4>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      These lines brought more than the order needs. You can write why for each (optional).
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[34rem] text-sm">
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
                        {overLines.map(({ line, due, taking, extra }) => {
                          const unit = line.item.uom?.symbol ?? ''
                          return (
                            <tr key={line.id} className="border-border border-t">
                              <td className="min-w-0 break-words px-3 py-2">
                                <span className="text-foreground">{line.item.name}</span>
                                {itemShade(line.item) && (
                                  <span className="text-muted-foreground block text-[11px]">{itemShade(line.item)}</span>
                                )}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{due} {unit}</td>
                              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{taking} {unit}</td>
                              <td className="warn-text whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">{extra} {unit}</td>
                              <td className="px-3 py-1.5">
                                <input
                                  className="form-input h-9 w-full"
                                  aria-label={`Reason for the extra on ${line.item.name}`}
                                  value={overReasons[line.id] ?? ''}
                                  onChange={(e) => {
                                    const value = e.target.value
                                    setOverReasons((prev) => ({ ...prev, [line.id]: value }))
                                  }}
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
              )}

              {/* A short delivery, said once and plainly: which lines, how much is
                still to come, a tick to close it, and why (owner, 9 Dec 2026). */}
              {shortLines.length > 0 && (
                <section aria-label="Less than ordered arrived" className="border-border rounded-lg border">
                  <div className="border-border border-b px-3 py-2">
                    <h4 className="text-foreground text-sm font-semibold">Less than ordered arrived</h4>
                    <p className="text-muted-foreground mt-0.5 text-xs">
                      If the balance will not come, tick it to close it. The order will stop waiting for it.
                    </p>
                  </div>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wider">
                        <th className="px-3 py-1.5 text-left">Item</th>
                        <th className="px-3 py-1.5 text-right">Balance</th>
                        <th className="w-28 px-3 py-1.5 text-center">Close balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shortLines.map(({ line, balance }) => {
                        const unit = line.item.uom?.symbol ?? ''
                        return (
                          <tr key={line.id} className="border-border border-t">
                            <td className="min-w-0 break-words px-3 py-2">
                              <span className="text-foreground">{line.item.name}</span>
                              {itemShade(line.item) && (
                                <span className="text-muted-foreground block text-[11px]">{itemShade(line.item)}</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                              {balance} {unit}
                            </td>
                            <td className="px-3 py-2 text-center">
                              <input
                                type="checkbox"
                                className="h-4 w-4 cursor-pointer"
                                aria-label={`Close the balance of ${balance} ${unit} for ${line.item.name}`}
                                checked={closeRest.has(line.id)}
                                onChange={(e) => toggleCloseRest(line.id, e.target.checked)}
                              />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                  {closingRest.length > 0 && (
                    <div className="border-border border-t px-3 py-2.5">
                      <label className="block">
                        <span className="form-label">
                          Reason for closing <span className="text-red-400">*</span>
                        </span>
                        <input
                          id="grn-close-rest-reason"
                          className="form-input h-9"
                          value={closeRestReason}
                          onChange={(e) => setCloseRestReason(e.target.value)}
                          placeholder="e.g. supplier has no more stock"
                        />
                      </label>
                    </div>
                  )}
                </section>
              )}

              {/* Note and attachments, side by side — neither is more than a
                few lines tall on its own, and stacking them just to stack them
                was the extra scroll this row removes. The challan, the
                supplier's invoice, a photo of a damaged carton: never
                required, and kept with the items they belong to rather than
                off with the paperwork boxes above. */}
              <div className="border-border mt-2 grid gap-3 border-t pt-2 sm:grid-cols-2">
                <label className="block">
                  <span className="form-label">Note (optional)</span>
                  <input
                    className="form-input h-9"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Anything worth remembering about this delivery"
                  />
                </label>

                <div>
                  <div className="mb-1.5 flex items-center gap-2">
                    <Paperclip size={14} className="text-muted-foreground" />
                    <span className="form-label mb-0">
                      Attachments{' '}
                      <span className="text-muted-foreground font-normal normal-case">
                        —{' '}
                        {attachmentCount
                          ? `${attachmentCount} file${attachmentCount === 1 ? '' : 's'}`
                          : 'optional'}
                      </span>
                    </span>
                  </div>
                  <AttachmentsBox
                    ref={attachmentsRef}
                    basePath="/purchase/grn"
                    linkBasePath="/purchase/grn-attachments"
                    recordId={grnId}
                    onError={setError}
                    onCountChange={setAttachmentCount}
                  />
                </div>
              </div>
            </Section>
          )}
        </div>

        {/* Footer — pinned, so Save stays one press away no matter how far
          the body has scrolled. Repeated from the header's own button, which
          a phone hides. */}
        <div className="border-border flex shrink-0 flex-wrap items-center justify-end gap-3 border-t px-5 py-3.5">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            className="btn-primary"
            onClick={() => void review()}
            disabled={saving || !order || loadingOrder}
            data-hotkey="save"
            aria-keyshortcuts="Control+S Meta+S"
          >
            {saving ? (
              <Loader2 size={15} className="animate-spin" />
            ) : editing ? (
              <Pencil size={15} />
            ) : (
              <PackageCheck size={15} />
            )}
            {editing ? 'Save correction' : 'Receive goods'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )

  return (
    <>
      {form}
      {/* A location not in the list (10 Dec 2026): the Warehouses form over this
        receipt. Saved, it is in Masters → Warehouses, joins every Location list
        here and is picked where it was asked for — nothing typed is lost. */}
      <MasterFormDialog<Store>
        open={newStore !== null}
        onClose={() => setNewStore(null)}
        onSaved={() => {}}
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
        resource="warehouses"
        fields={warehouseFormFields}
        initialValues={newStore?.name ? { name: newStore.name } : undefined}
        title="Location (warehouse / store)"
        stacked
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
