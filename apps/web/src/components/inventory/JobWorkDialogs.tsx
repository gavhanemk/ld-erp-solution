'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { newRequestId } from '@/lib/utils'
import { Loader2, Plus, Trash2, Copy, Send, Undo2, Factory, Truck, Boxes, FileText, ScanLine, ChevronDown, ChevronUp, ClipboardCheck, Printer } from 'lucide-react'
import { fetchEveryPage } from '@/lib/export'
import { api, ApiError, apiErrorMessage, can, currentUser, masterResource } from '@/lib/api'
import { everyItem, isExpenseItem, itemShade, type ShadeFields } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import type { InwardRef } from '@/components/packages/InwardStickers'
import type { OutwardRef } from '@/components/packages/packageTypes'
import {
  ORDER_STATUS,
  WORKER_PROCESSES_URL,
  itemLabel,
  workerRateWords,
  type JobWorkMode,
  type JobWorkOrder,
  type LossReason,
  type PendingLine,
  type Sending,
  type WorkerProcess,
} from './jobWorkOrders/orderTypes'
import { settleFigures } from './jobWorkOrders/settle'
import { InspectDialog, ReasonSelect } from './jobWorkOrders/InspectDialog'
import { BY_COUNT_REASONS, ScanBox, StickersBackBlock, emptyStickers, findSticker, onStickers, rollRow, stickerPayload, stickerProblem, stickerTotals, type StickerState } from './jobWorkOrders/StickersBack'
import { SupplierVehicleInput } from '@/components/purchase/SupplierVehicleInput'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { transporterFormFields } from '@/components/masters/transporterFormFields'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'
import { JobWorkChallanDocument, type JobWorkChallanPrint } from '@/components/print/docs/JobWorkChallanDocument'
import { JobWorkReceiveDocument, type JobWorkReceivePrint } from '@/components/print/docs/JobWorkReceiveDocument'
import { MoMaterialWarning, useMoMaterialOut } from './MoMaterialWarning'
import { NoScanWhy, noWhy, whyOf, whyProblem, type Why } from './NoScanWhy'
import { ReasonDialog } from '@/components/ui/ReasonDialog'

/**
 * Sending material out to a job worker, and receiving it back.
 *
 * Every challan goes out on a job work order (docs/15, Phase 2): one already
 * released, its lines listed with what each still has to send, or a Quick
 * order made with the challan for a one-off job. The goods go only to the job
 * worker's own store.
 *
 * The material may be ours, or a customer's — cut panels from their fabric
 * going out for embroidery. Each line says whose it is; a customer's stays
 * theirs at the unit and comes back as theirs. Coming back (Phase 3), each
 * order line still out takes what was counted, what their challan says, the
 * process loss and the store it comes into, checked live the way the server
 * settles it.
 *
 * Two dialogs rather than one screen doing both, because they happen weeks
 * apart and to different people: the store sends the cloth, and whoever is on
 * the gate when the lorry returns books it back.
 *
 * Both sit in the same frame as every other form — the title bar with its
 * icon and main button, white titled sections, a footer that stays in reach.
 */

interface Option {
  id: string
  name: string
}

interface Category {
  id: string
  name: string
  parentId?: string | null
  parent?: { id: string; name: string } | null
}

interface ItemOption extends Option, ShadeFields {
  code?: string
  uom?: { symbol: string } | null
  category?: Category | null
}

/** One balance the store it leaves from holds: an item, whose it is, its size. */
interface Held {
  itemId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  ownerName: string | null
  sizeId: string | null
  sizeCode: string | null
  qty: number
}

const OURS = 'OWNED||'
const heldKey = (h: Pick<Held, 'ownership' | 'ownerCustomerId' | 'sizeId'>) => `${h.ownership}|${h.ownerCustomerId ?? ''}|${h.sizeId ?? ''}`
const parseWhose = (k: string) => {
  const [ownership, ownerCustomerId, sizeId] = k.split('|')
  return {
    ownership: (ownership || 'OWNED') as 'OWNED' | 'CUSTOMER_OWNED',
    ownerCustomerId: ownerCustomerId || null,
    sizeId: sizeId || null,
  }
}

/** A sales order, for what a Quick order is for. */
interface OrderOption {
  id: string
  soNumber: string
  customerId: string
  isJobWork?: boolean
  customer?: { name: string } | null
}

/** A manufacturing order, for what a Quick order is for. */
interface MoOption {
  id: string
  moNumber: string
  status: string
  isJobWork: boolean
  soId: string | null
  soNumber: string | null
  customerId: string | null
  customer: string | null
}

/**
 * What an MO can send to the job worker picked (owner, 2 Jan 2027, option C): its outside processes, and per material
 * what is left on this job worker's request (approved or waiting), what nobody has asked for, and what can go.
 */
interface MoSendNeed {
  mo: { id: string; moNumber: string } | null
  target: { key: string; process: string; operationId: string; stages: string[]; jobWorker: { id: string; name: string } | null }
  targets: Array<{ key: string; process: string; operationId: string; stages: string[]; jobWorker: { id: string; name: string } | null }>
  request: { id: string; orderNumber: string; status: string } | null
  lines: Array<{
    key: string
    itemId: string
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    item: { code: string; name: string; unit: string; places: number }
    owner: string | null
    owed: number
    onRequest: number
    approved: number
    toRequest: number
    canGo: number
  }>
  mayApprove: boolean
}

/** A process from Masters → Processes: one that makes something else needs its order made first. */
interface ProcessOption {
  id: string
  code?: string
  name: string
  jobWorkMode: JobWorkMode
}

/** Whether the consignment needs an e-way bill, as the server works it out (R12). */
interface EWayCheck {
  required: boolean
  /** Send out is refused without the number. */
  blocks: boolean
  reason: string
}

/** The order picker's "make one now": a Quick order, made with the challan (R1). */
/**
 * Every store in use, all pages: a screen that looks a saved or default store up in the list
 * must not miss one past the first page (docs/16 §16.5 #8). Stores are few; this reads them all.
 */
const everyStore = <T,>() => fetchEveryPage<T>((page) => `/masters/warehouses?limit=200&active=true&page=${page}`).then((r) => ({ data: r.rows }))

const QUICK = 'QUICK'
/** The Transporter box's choice for a name typed, not in Masters → Transporters. */
const TYPED = '__typed__'

const num = (v: string) => Number(v) || 0
/** An item in a sentence, with its design and colour: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (i: { name: string } & ShadeFields) => (itemShade(i) ? `${i.name} (${itemShade(i)})` : i.name)
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const round3 = (n: number) => Math.round(n * 1000) / 1000
const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '')

/** What an order is for: its MO and sales order, or stock. */
const forOf = (o: Pick<JobWorkOrder, 'mo' | 'so'>) => [o.mo?.moNumber, o.so?.soNumber].filter(Boolean).join(' / ') || 'Stock'

/** Why the order the window was opened from takes nothing out now; null when it would. */
const notOpen = (o: JobWorkOrder) =>
  o.source === 'FLOOR'
    ? `${o.orderNumber} is the Production Floor's. Send it on from the MO's stage on the Production Floor.`
    : o.status === 'DRAFT'
      ? `${o.orderNumber} is still a draft. Release it first, then send on it.`
      : o.status === 'RELEASED' || o.status === 'IN_PROGRESS'
        ? null
        : `${o.orderNumber} is ${ORDER_STATUS[o.status].label.toLowerCase()}, so nothing more goes out on it.`

/** The main category and sub-category of an item: a category with a parent is a sub-category. */
const placeOf = (it: ItemOption) => {
  const c = it.category
  if (!c) return { main: '', sub: '' }
  return c.parentId || c.parent ? { main: c.parent?.id ?? c.parentId ?? '', sub: c.id } : { main: c.id, sub: '' }
}

/** A roll (sticker) in the store it leaves, as the job-work picker lists it. */
interface RollOption {
  id: string
  code: string
  barcode: string
  qty: number
  lotNo: string | null
  designNo: string | null
  receiptNumber: string | null
  partyChallanNo: string | null
  partyChallanDate: string | null
  receivedOn: string
  /** Per unit, as the customer's receipt declared it. */
  value: number | null
  /** Rolls off the same receipt are the same age. */
  receipt: string
}

interface RollsInfo {
  rolls: RollOption[]
  /** The value a line takes when no rolls are picked. */
  value: { value: number | null; source: 'STOCK' | 'RECEIPT' | null }
  /** The stock here with no sticker: what a quantity typed without rolls can take unscanned. */
  loose?: number | null
}

interface PickedRoll {
  packageId: string
  qty: string
  baleNo: string
  /** Picked by scanning its sticker; ticked, Select all and Pick oldest are not (1 Jan 2027). */
  scanned: boolean
}

interface OutLine {
  categoryId: string
  subCategoryId: string
  itemId: string
  qty: string
  /** Whose stock and which size: "OWNED||" for our own, unsized. */
  whose: string
  /** Rolls going out, picked by sticker: a customer's always (29 Nov 2026), ours when it has stickers. */
  rolls: PickedRoll[]
  /** The material unit value as typed: only when none is known, or to change it. */
  value: string
  changeValue: boolean
  /** The order line it sends; none on a Quick order's lines. */
  orderLineId?: string
  /** Sent on from a job worker without picking its rolls: why (docs/15 §24 B12-1). */
  byCountReason?: string
  /** Why rolls go ticked, not scanned, or stock on stickers goes by quantity typed (1 Jan 2027). */
  why?: Why
}

const emptyOut = (): OutLine => ({ categoryId: '', subCategoryId: '', itemId: '', qty: '', whose: OURS, rolls: [], value: '', changeValue: false })
const money = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dmy = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB') : '')

/**
 * The rolls of a line in the store, to tick (or scan) the ones going out:
 * barcode, quantity, lot and design, and — for a customer's — the receipt and
 * their own challan each came in on. Oldest first, as first-in-first-out
 * takes them. Three ways to pick (owner, 15 Dec 2026: every control says what
 * it does): scan or type a roll's sticker barcode; tick rolls, or Select all;
 * or type the line's Send now and press Pick oldest, which ticks whole rolls,
 * oldest first, until that much is covered. Clear unticks them all. Only a
 * scan counts as scanned: a roll ticked first is confirmed by scanning it
 * after, and ticked ones go with a reason (1 Jan 2027).
 */
function RollPicker({
  info,
  picked,
  onChange,
  uom,
  wanted = '',
  lookUp,
}: {
  info: RollsInfo
  picked: PickedRoll[]
  onChange: (next: PickedRoll[]) => void
  uom: string
  /** The line's Send now: what "Pick oldest" covers. */
  wanted?: string
  /** A scanned roll not among those listed (the oldest 500): read on its own, and added to the list. */
  lookUp?: (code: string) => Promise<RollOption | null>
}) {
  const [scan, setScan] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const pickedOf = new Map(picked.map((p) => [p.packageId, p]))
  const add = (r: RollOption, scanned: boolean) => [...picked, { packageId: r.id, qty: String(r.qty), baleNo: '', scanned }]
  const toggle = (r: RollOption) => onChange(pickedOf.has(r.id) ? picked.filter((p) => p.packageId !== r.id) : add(r, false))
  const total = picked.reduce((t, p) => t + num(p.qty), 0)
  const scannedCount = picked.filter((p) => p.scanned).length
  // Select all: every roll listed, whole; ticking it again clears them.
  const allPicked = info.rolls.length > 0 && info.rolls.every((r) => pickedOf.has(r.id))
  const somePicked = picked.length > 0 && !allPicked
  const selectAll = () =>
    onChange(allPicked ? [] : info.rolls.map((r) => pickedOf.get(r.id) ?? { packageId: r.id, qty: String(r.qty), baleNo: '', scanned: false }))

  const onScan = async () => {
    const code = scan.trim()
    if (!code) return
    setScan('')
    // Listed, or past the list's first 500: read on its own before saying no.
    const r = info.rolls.find((x) => x.barcode === code || x.code === code) ?? (lookUp ? await lookUp(code).catch(() => null) : null)
    if (!r) setNote(`${code} is not one of these rolls in this store.`)
    else if (pickedOf.get(r.id)?.scanned) setNote(`${r.barcode} is already scanned.`)
    else if (pickedOf.has(r.id)) {
      // Ticked before: the scan confirms it.
      onChange(picked.map((p) => (p.packageId === r.id ? { ...p, scanned: true } : p)))
      setNote(null)
    } else {
      onChange(add(r, true))
      setNote(null)
    }
    setScan('')
  }
  // Oldest receipt first, whole rolls, until the line's Send now is covered.
  const pickOldest = () => {
    const target = num(wanted)
    if (target <= 0) return
    const next: PickedRoll[] = []
    let got = 0
    for (const r of info.rolls) {
      if (got >= target - 1e-9) break
      next.push({ packageId: r.id, qty: String(r.qty), baleNo: pickedOf.get(r.id)?.baleNo ?? '', scanned: pickedOf.get(r.id)?.scanned ?? false })
      got += r.qty
    }
    onChange(next)
  }

  return (
    <div className="rounded-md border border-border bg-muted/30 p-2.5">
      <div className="mb-2 flex flex-wrap items-end gap-2">
        <div className="text-xs font-medium text-foreground">
          Rolls going out — {picked.length} of {info.rolls.length} picked · {fmt(total)} {uom}
          {picked.length > 0 && (
            <span className="ml-1 font-normal text-muted-foreground">
              · {scannedCount} scanned{picked.length > scannedCount ? `, ${picked.length - scannedCount} ticked` : ''}
            </span>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="relative">
            <ScanLine size={14} className="text-muted-foreground pointer-events-none absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              className="form-input h-8 w-48 pl-7 text-xs"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  onScan()
                }
              }}
              placeholder="Scan or type a barcode"
              aria-label="Scan a roll"
            />
          </div>
          <button
            type="button"
            className="btn-secondary h-8 text-xs"
            onClick={pickOldest}
            disabled={num(wanted) <= 0}
            title={num(wanted) > 0 ? `Tick whole rolls, oldest first, until ${fmt(num(wanted))} ${uom} is covered` : 'Type Send now on the line first'}
          >
            {num(wanted) > 0 ? `Pick oldest for ${fmt(num(wanted))} ${uom}` : 'Pick oldest'}
          </button>
          <button type="button" className="btn-ghost h-8 text-xs" onClick={() => onChange([])} disabled={!picked.length}>
            Clear
          </button>
        </div>
      </div>
      <p className="mb-1.5 text-[11px] text-muted-foreground">
        Scan a roll's sticker, tick the rolls going out, or type Send now on the line and press Pick oldest. Rolls are listed oldest first. Ticked rolls go with a reason; scan a ticked roll to confirm it.
      </p>
      {note && <p className="mb-1.5 text-[11px] text-red-500">{note}</p>}
      <div className="max-h-64 overflow-auto">
        <table className="w-full text-xs [&_td]:px-2 [&_th]:px-2 [&_th]:font-medium">
          <thead className="text-muted-foreground text-left">
            <tr>
              <th className="w-7 py-1">
                <input
                  type="checkbox"
                  checked={allPicked}
                  ref={(el) => {
                    if (el) el.indeterminate = somePicked
                  }}
                  onChange={selectAll}
                  disabled={!info.rolls.length}
                  aria-label={allPicked ? 'Untick every roll' : 'Select all rolls'}
                  title={allPicked ? 'Untick every roll' : 'Select all rolls'}
                />
              </th>
              <th className="py-1">Barcode</th>
              <th className="py-1 text-right">{uom || 'Qty'}</th>
              <th className="py-1">Lot</th>
              <th className="py-1">Design</th>
              <th className="py-1">Their challan</th>
              <th className="py-1">Receipt</th>
              <th className="py-1">Bale No</th>
              <th className="py-1 text-right">Sending</th>
            </tr>
          </thead>
          <tbody>
            {info.rolls.map((r) => {
              const pick = pickedOf.get(r.id)
              return (
                <tr key={r.id} className={`border-t border-border/60 ${pick ? 'bg-primary/5' : ''}`}>
                  <td className="py-1">
                    <input type="checkbox" checked={Boolean(pick)} onChange={() => toggle(r)} aria-label={`Send roll ${r.barcode}`} />
                  </td>
                  <td className="py-1">
                    <span className="font-mono">{r.barcode}</span>
                    {pick && (
                      <span className={`ml-1.5 text-[10px] ${pick.scanned ? 'text-emerald-600' : 'text-amber-600'}`} data-roll-way={pick.scanned ? 'scanned' : 'ticked'}>
                        {pick.scanned ? 'Scanned' : 'Ticked'}
                      </span>
                    )}
                  </td>
                  <td className="py-1 text-right tabular-nums">{fmt(r.qty)}</td>
                  <td className="py-1">{r.lotNo ?? '—'}</td>
                  <td className="py-1">{r.designNo ?? '—'}</td>
                  <td className="py-1">{r.partyChallanNo ? `${r.partyChallanNo}${r.partyChallanDate ? ` · ${dmy(r.partyChallanDate)}` : ''}` : '—'}</td>
                  <td className="py-1">{r.receiptNumber ?? '—'}</td>
                  <td className="py-1">
                    {pick && (
                      <input
                        className="form-input h-7 w-20 text-xs"
                        value={pick.baleNo}
                        onChange={(e) => onChange(picked.map((p) => (p.packageId === r.id ? { ...p, baleNo: e.target.value } : p)))}
                        aria-label={`Bale for roll ${r.barcode}`}
                      />
                    )}
                  </td>
                  <td className="py-1 text-right">
                    {pick && (
                      <StepInput
                        decimals
                        className={`form-input h-7 w-24 text-right text-xs ${num(pick.qty) > r.qty + 1e-9 ? 'border-red-500/60' : ''}`}
                        value={pick.qty}
                        onValueChange={(v) => onChange(picked.map((p) => (p.packageId === r.id ? { ...p, qty: v } : p)))}
                        aria-label={`Quantity sent from roll ${r.barcode}`}
                      />
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** A required field's label, with the red star the other forms use. */
const Req = ({ children }: { children: React.ReactNode }) => (
  <span className="form-label">
    {children}
    <span className="ml-0.5 text-red-500">*</span>
  </span>
)

/** A value shown, not typed: the order's, or the job worker's store. */
const shownCls = 'form-input block cursor-default truncate bg-muted/30'

export function SendJobWorkDialog({
  orderId: openedOn,
  onClose,
  onSaved,
}: {
  /** Opened from an order's page: that order, and its job worker, come picked. */
  orderId?: string
  onClose: () => void
  /** `outward`: the challan just saved, for its labels. */
  onSaved: (message: string, outward?: OutwardRef) => void
}) {
  const [workers, setWorkers] = useState<Option[]>([])
  const [items, setItems] = useState<ItemOption[]>([])
  const [warehouses, setWarehouses] = useState<Option[]>([])
  const [processes, setProcesses] = useState<ProcessOption[]>([])
  const [cards, setCards] = useState<WorkerProcess[]>([])
  const [mos, setMos] = useState<MoOption[]>([])
  const [sos, setSos] = useState<OrderOption[]>([])
  const [held, setHeld] = useState<Held[]>([])
  const [loadingLists, setLoadingLists] = useState(true)
  // The order the window was opened from, to say why it cannot be sent on when it cannot.
  const [opened, setOpened] = useState<JobWorkOrder | null>(null)
  const checkOpened = useRef(Boolean(openedOn))

  const [jobWorkerId, setJobWorkerId] = useState('')
  // Once the job worker is picked: their store, their open orders, what they hold already.
  const [sending, setSending] = useState<Sending | null>(null)
  const [sendingTick, setSendingTick] = useState(0)
  const [makingStore, setMakingStore] = useState(false)
  // The challan number the send will take, shown before saving (owner, 15 Dec 2026). A preview:
  // the number is still given on save, so a challan saved in between takes it and this one the next.
  const [nextChallan, setNextChallan] = useState('')
  useEffect(() => {
    let live = true
    api
      .get<{ data: { number: string | null } }>('/inventory/job-work/next-number', { fresh: true })
      .then((res) => live && setNextChallan(res.data.number ?? ''))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  /** An open order's id, QUICK for a Quick order, or '' while none is picked. */
  const [orderPick, setOrderPick] = useState(openedOn ?? '')
  // A Quick order's process and what it is for; its due back is the challan's expected back.
  const [operationId, setOperationId] = useState('')
  const [forKind, setForKind] = useState<'STOCK' | 'MO' | 'SO'>('STOCK')
  const [moId, setMoId] = useState('')
  const [soId, setSoId] = useState('')
  // Sent for an MO (owner, 2 Jan 2027, option C): the sales order's MO, the outside process picked, what the MO can
  // send to this job worker, and a job worker other than the MO's (from its BOM), confirmed.
  const [soMoId, setSoMoId] = useState('')
  const [pickedTarget, setPickedTarget] = useState({ mo: '', key: '' })
  const [moNeed, setMoNeed] = useState<MoSendNeed | null>(null)
  const [moNeedState, setMoNeedState] = useState<'idle' | 'loading' | 'none'>('idle')
  const [workerOk, setWorkerOk] = useState('')
  const [fromWarehouseId, setFromWarehouseId] = useState('')
  const [expectedBackOn, setExpectedBackOn] = useState('')
  // How the new order will be priced (the rate card's basis), and the stitches in one piece when it is per 1,000 stitches.
  const [basisNow, setBasisNow] = useState<string | null>(null)
  const [stitches, setStitches] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  // Masters → Transporters (owner, 15 Dec 2026), as on Job Work In: picked, added there from
  // here, or — for someone who may not add to the master — kept as typed on the challan.
  const [transporters, setTransporters] = useState<Array<{ id: string; name: string; code?: string | null }>>([])
  const [newTransporter, setNewTransporter] = useState<string | null>(null)
  useEffect(() => {
    masterResource<{ id: string; name: string; code?: string | null }>('transporters')
      .list({ limit: 500, active: true })
      .then((r) => setTransporters(r.data))
      .catch(() => setTransporters([]))
  }, [])
  const transporterPick = transporters.find((t) => t.name.toLowerCase() === transporter.trim().toLowerCase())?.id ?? (transporter.trim() ? TYPED : '')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [notes, setNotes] = useState('')
  // A Quick order's lines, picked freely; an order's, one row per order line.
  const [lines, setLines] = useState<OutLine[]>([emptyOut()])
  const [orderRows, setOrderRows] = useState<OutLine[]>([])
  // Each line's rolls and known value, by store, item, owner and sales order.
  const [rollInfo, setRollInfo] = useState<Record<string, RollsInfo>>({})
  const [fifoReason, setFifoReason] = useState('')
  // A store standing for job workers' floors: the units with material out in it.
  const [atStore, setAtStore] = useState<Array<{ id: string; name: string; challans: number }>>([])
  const [fromJobWorkerId, setFromJobWorkerId] = useState('')
  // Sent on with no rolls picked from a line that went on stickers: the server asks why (B12-1).
  const [askByCount, setAskByCount] = useState(false)
  const [eWay, setEWay] = useState<EWayCheck | null>(null)

  const [saving, setSaving] = useState(false)
  /** The challan is being drawn on the server for the preview. */
  const [previewing, setPreviewing] = useState(false)
  const preview = usePreviewConfirm<{ sheet: JobWorkChallanPrint; body: ReturnType<typeof bodyOf> }>()
  const [error, setError] = useState<string | null>(null)
  // One id for this form until it saves: a double click or a retry reaches
  // the server as the same request and sends the goods out once.
  const requestId = useRef(newRequestId())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, i, w, p, m, o, opening, c] = await Promise.all([
          // Job workers only, and active: a switched-off unit, item or store is not offered for anything new.
          api.get<{ data: Option[] }>('/masters/suppliers?limit=200&active=true&isJobWorker=true'),
          // Every item, not the first 200: one fabric item a design and colour reaches that soon.
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }),
          everyStore<Option>(),
          // For a Quick order: its process, and the MO or sales order it is for. Without the rights, none.
          api.get<{ data: ProcessOption[] }>('/masters/operations?limit=500&active=true').catch(() => ({ data: [] as ProcessOption[] })),
          api.get<{ data: MoOption[] }>('/production/orders?open=1&limit=200').catch(() => ({ data: [] as MoOption[] })),
          api.get<{ data: OrderOption[] }>('/sales/orders/options?open=1').catch(() => ({ data: [] as OrderOption[] })),
          openedOn ? api.get<{ data: JobWorkOrder }>(`/inventory/job-work/orders/${openedOn}`, { fresh: true }).catch(() => null) : null,
          // Who does which process, off the rate card: only orders the lists, so it never stops the form.
          api.get<{ data: WorkerProcess[] }>(WORKER_PROCESSES_URL).catch(() => ({ data: [] as WorkerProcess[] })),
        ])
        if (cancelled) return
        const own = opening?.data ?? null
        // Opened from an order: its job worker stays on the list even if no longer marked one.
        setWorkers(own && !s.data.some((x) => x.id === own.jobWorker.id) ? [...s.data, own.jobWorker] : s.data)
        // Material only: an expense head (labour, repairs) is never stock.
        setItems(i.filter((it) => !isExpenseItem(it)))
        setWarehouses(w.data)
        setProcesses(p.data)
        setCards(c.data)
        // A finished or closed MO takes no more work.
        setMos(m.data.filter((x) => !['COMPLETED', 'CLOSED'].includes(x.status)))
        setSos(o.data)
        if (own) {
          setOpened(own)
          setJobWorkerId(own.jobWorker.id)
        }
      } catch {
        if (!cancelled) setError('Could not load job workers, items and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [openedOn])

  // The job worker's store, open orders and what they hold; again once their store is made.
  useEffect(() => {
    if (!jobWorkerId) return
    let cancelled = false
    api
      // The order it was opened from (or picked) comes along even when it is not among the newest.
      .get<{ data: Sending }>(`/inventory/job-work/orders/sending?jobWorkerId=${jobWorkerId}${opened?.id || (orderPick && orderPick !== QUICK) ? `&orderId=${opened?.id ?? orderPick}` : ''}`, { fresh: true })
      .then((res) => {
        if (cancelled) return
        const open = res.data.orders
        setSending(res.data)
        // The order picked stays if it is theirs and open; otherwise a new order is made with the
        // challan (owner, 15 Dec 2026: staff only press Send out, the order is made for them).
        setOrderPick((was) => (open.some((o) => o.id === was) ? was : QUICK))
        if (checkOpened.current && opened) {
          checkOpened.current = false
          const why = open.some((o) => o.id === opened.id) ? null : notOpen(opened)
          if (why) setError(why)
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the job worker's orders and store.")
      })
    return () => {
      cancelled = true
    }
    // `opened` is set with the job worker, in the same render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobWorkerId, sendingTick])

  // Leaving a job worker's floor: it is sent on from that unit (section 143(1)(a)).
  useEffect(() => {
    if (!fromWarehouseId) {
      setAtStore([])
      setFromJobWorkerId('')
      return
    }
    let cancelled = false
    api
      .get<{ data: Array<{ id: string; name: string; challans: number }> }>(`/inventory/job-work/at-store?warehouseId=${fromWarehouseId}`)
      .then((res) => {
        if (cancelled) return
        setAtStore(res.data)
        setFromJobWorkerId((was) => (res.data.some((w) => w.id === was) ? was : res.data.length === 1 ? res.data[0].id : ''))
      })
      .catch(() => {
        if (!cancelled) setAtStore([])
      })
    return () => {
      cancelled = true
    }
  }, [fromWarehouseId])

  // What the store it leaves from holds, by item, owner and size.
  useEffect(() => {
    if (!fromWarehouseId) {
      setHeld([])
      return
    }
    let cancelled = false
    api
      .get<{ data: Held[] }>(`/inventory/held?warehouseId=${fromWarehouseId}`)
      .then((res) => {
        if (cancelled) return
        setHeld(res.data)
        setLines((ls) =>
          ls.map((l) => {
            const choices = res.data.filter((h) => h.itemId === l.itemId)
            if (!l.itemId || choices.some((h) => heldKey(h) === l.whose)) return l
            return { ...l, whose: choices.length === 1 ? heldKey(choices[0]) : OURS }
          })
        )
      })
      .catch(() => {
        if (!cancelled) setHeld([])
      })
    return () => {
      cancelled = true
    }
  }, [fromWarehouseId])

  const order = (orderPick && orderPick !== QUICK ? sending?.orders.find((o) => o.id === orderPick) : null) ?? null
  const quick = orderPick === QUICK && Boolean(sending)
  // The only store their goods may go to (R8).
  const store = sending?.stores[0] ?? null
  const toWarehouseId = store?.id ?? ''
  const workerName = workers.find((w) => w.id === jobWorkerId)?.name ?? 'The job worker'
  // The rate card says who does which process (owner, 15 Dec 2026): shown under each job
  // worker, and the picked one's processes come first in the Process list.
  const cardsOf = (id: string) => cards.filter((c) => c.jobWorkerId === id)
  const processesOf = (id: string) => {
    const names = cardsOf(id).map((c) => c.process)
    return names.length > 3 ? `${names.slice(0, 3).join(' · ')} +${names.length - 3} more` : names.join(' · ') || undefined
  }
  const workerCards = new Map(cardsOf(jobWorkerId).map((c) => [c.operationId, c]))
  const processOption = (p: ProcessOption) => {
    const card = workerCards.get(p.id)
    return (
      <option key={p.id} value={p.id} data-sub={card ? `${p.code} · ${workerRateWords(card)}` : p.code}>
        {p.name}
      </option>
    )
  }

  // It never leaves from the store it is going to.
  useEffect(() => {
    if (toWarehouseId && fromWarehouseId === toWarehouseId) setFromWarehouseId('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toWarehouseId])

  // The order's lines, each with what it still has to send — never more than the store holds.
  // Filled again when the order changes or the store's stock comes in (it follows the store).
  useEffect(() => {
    if (!order) {
      setOrderRows([])
      return
    }
    setOrderRows(
      order.lines.map((ol) => {
        const whose = heldKey({ ownership: ol.ownership, ownerCustomerId: ol.ownerCustomer?.id ?? null, sizeId: ol.inputSize?.id ?? null })
        const have = held.find((h) => h.itemId === ol.inputItem.id && heldKey(h) === whose)?.qty ?? 0
        const fill = round3(Math.max(0, fromWarehouseId ? Math.min(ol.toSendQty, have) : ol.toSendQty))
        return { ...emptyOut(), orderLineId: ol.id, itemId: ol.inputItem.id, whose, qty: fill > 0 ? String(fill) : '' }
      }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, held])

  // The challan is expected back when its order is due back, unless changed.
  useEffect(() => {
    if (order) setExpectedBackOn(day(order.expectedBy))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id])

  const operation = processes.find((p) => p.id === operationId)
  // A process that makes something else needs its order made first, saying what comes back.
  const converts = quick && operation?.jobWorkMode === 'CONVERTS'
  const mo = mos.find((m) => m.id === moId)
  const so = sos.find((s) => s.id === soId)
  // The MO it goes for: picked, or the sales order's own (the only one, else picked). Its materials then fill from it.
  const soMos = forKind === 'SO' && soId ? mos.filter((m) => m.soId === soId) : []
  const sendMoId = quick ? (forKind === 'MO' ? moId : forKind === 'SO' ? soMoId : '') : ''
  const targetKey = pickedTarget.mo === sendMoId ? pickedTarget.key : ''
  const moMode = Boolean(sendMoId && moNeed && moNeed.mo?.id === sendMoId)
  const mayApproveSend = !!moNeed?.mayApprove
  // The job worker the MO names for the process (from its BOM), and another one picked: asked about, once.
  const bomWorker = moMode ? (moNeed!.target.jobWorker ?? null) : null
  const workerKey = `${sendMoId}|${moNeed?.target.key ?? ''}|${jobWorkerId}`
  const otherWorker = Boolean(bomWorker && jobWorkerId && bomWorker.id !== jobWorkerId)
  const overridden = otherWorker && workerOk === workerKey
  const moLineOf = (l: OutLine) =>
    moMode ? moNeed!.lines.find((n) => n.itemId === l.itemId && heldKey({ ownership: n.ownership, ownerCustomerId: n.ownerCustomerId, sizeId: null }) === l.whose) : undefined

  useEffect(() => {
    setSoMoId(soMos.length === 1 ? soMos[0].id : '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soId, forKind, mos])

  // What the MO can send to this job worker: read again when the MO, its process or the job worker changes.
  useEffect(() => {
    if (!sendMoId) {
      setMoNeed(null)
      setMoNeedState('idle')
      return
    }
    let cancelled = false
    setMoNeedState('loading')
    const qs = new URLSearchParams({ ...(targetKey ? { target: targetKey } : {}), ...(jobWorkerId ? { jobWorkerId } : {}) })
    api
      .get<{ data: MoSendNeed }>(`/production/orders/${sendMoId}/job-work-out/for-send?${qs}`, { fresh: true })
      .then((res) => {
        if (cancelled) return
        setMoNeed(res.data)
        setMoNeedState('idle')
        setOperationId(res.data.target.operationId)
        if (res.data.target.key !== targetKey) setPickedTarget({ mo: sendMoId, key: res.data.target.key })
      })
      .catch((err) => {
        if (cancelled) return
        setMoNeed(null)
        // Nothing of it goes outside: the window stays as it was, its items picked by hand.
        const none = err instanceof ApiError && err.code === 'NOT_OUTSIDE'
        setMoNeedState(none ? 'none' : 'idle')
        if (!none) setError(err instanceof ApiError ? err.message : 'Could not read what the MO still has to send.')
      })
    return () => {
      cancelled = true
    }
  }, [sendMoId, targetKey, jobWorkerId])

  // Its materials, filled (owner, 2 Jan 2027: "prefill all materials linked to that order as per its BOM"): each at
  // what may go now — for an approver all that can go, for anyone else what is approved (else what can be asked) —
  // and no more than the store holds. Filled again when the MO, process, job worker or store changes.
  useEffect(() => {
    if (!moMode) return
    setLines(
      moNeed!.lines.map((n) => {
        const whose = heldKey({ ownership: n.ownership, ownerCustomerId: n.ownerCustomerId, sizeId: null })
        const start = mayApproveSend || n.approved <= 0 ? n.canGo : n.approved
        const have = held.find((h) => h.itemId === n.itemId && heldKey(h) === whose)?.qty ?? 0
        const fill = round3(Math.max(0, fromWarehouseId ? Math.min(start, have) : start))
        return { ...emptyOut(), itemId: n.itemId, whose, qty: fill > 0 ? String(fill) : '' }
      }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moNeed, held])
  // The MO this send is for, and what of its material already went out on a requisition:
  // the same fabric issued to the floor and sent to a job worker is sent twice (owner, 15 Dec 2026).
  const forMo = order ? order.mo : quick && forKind === 'MO' && mo && !moMode ? { id: mo.id, moNumber: mo.moNumber } : null
  const moOut = useMoMaterialOut(forMo?.id, (order ? orderRows : lines).map((l) => l.itemId))
  // Whose material a Quick order may carry: a customer's only for one of their own orders.
  const forCustomer =
    forKind === 'MO' && mo?.customerId
      ? { id: mo.customerId, name: mo.customer ?? 'the customer', doc: mo.moNumber }
      : forKind === 'SO' && so
        ? { id: so.customerId, name: so.customer?.name ?? 'the customer', doc: so.soNumber }
        : null
  // The sales order the goods go for: a customer's receipt values are read against it.
  const forSoId = order ? (order.so?.id ?? '') : quick ? (forKind === 'SO' ? soId : forKind === 'MO' ? (mo?.soId ?? '') : '') : ''

  // The lines on screen: the order's, or the Quick order's.
  const active = order ? orderRows : quick ? lines : []
  const setActive = order ? setOrderRows : setLines

  const infoKey = (l: OutLine) => (l.itemId && fromWarehouseId ? `${fromWarehouseId}|${l.itemId}|${l.whose}|${forSoId}` : '')
  useEffect(() => {
    const wanted = [...new Set(active.map(infoKey).filter((k) => k && !(k in rollInfo)))]
    if (!wanted.length) return
    let cancelled = false
    void Promise.all(
      wanted.map(async (k) => {
        const [warehouseId, itemId, ownership, ownerCustomerId, sizeId, forSo] = k.split('|')
        const qs = new URLSearchParams({ warehouseId, itemId, ownership: ownership || 'OWNED', ...(ownerCustomerId ? { ownerCustomerId } : {}), ...(sizeId ? { sizeId } : {}), ...(forSo ? { soId: forSo } : {}) })
        const res = await api.get<{ data: RollsInfo }>(`/inventory/job-work/rolls?${qs}`).catch(() => ({ data: { rolls: [], value: { value: null, source: null } } as RollsInfo }))
        return [k, res.data] as const
      }),
    ).then((got) => {
      if (!cancelled) setRollInfo((prev) => ({ ...prev, ...Object.fromEntries(got) }))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, fromWarehouseId, forSoId])

  /** A line with stickered rolls in the store: a customer's go roll by roll; ours may. */
  const rollsOf = (l: OutLine) => {
    const info = rollInfo[infoKey(l)]
    return info?.rolls.length ? info : null
  }
  const theirs = (l: OutLine) => parseWhose(l.whose).ownership === 'CUSTOMER_OWNED'
  const qtyOf = (l: OutLine) => (l.rolls.length ? round3(l.rolls.reduce((t, r) => t + num(r.qty), 0)) : num(l.qty))
  /** The value per unit the line takes: from a customer's rolls' receipts, the store's value, or none known. */
  const knownValue = (l: OutLine): { value: number | null; from: string } => {
    const info = rollInfo[infoKey(l)]
    if (!info) return { value: null, from: '' }
    // Ours goes at what it is carried at, rolls or not; a customer's at what their receipts gave.
    if (l.rolls.length && theirs(l)) {
      const picked = l.rolls.map((p) => ({ p, r: info.rolls.find((x) => x.id === p.packageId) }))
      if (picked.some((x) => x.r?.value == null)) return { value: null, from: "a roll's receipt gives no value" }
      const q = qtyOf(l)
      return { value: q > 0 ? Math.round((picked.reduce((t, x) => t + x.r!.value! * num(x.p.qty), 0) / q) * 10000) / 10000 : null, from: "the customer's receipt" }
    }
    return info.value.value != null
      ? { value: info.value.value, from: info.value.source === 'STOCK' ? 'its stock value' : "the customer's receipt" }
      : { value: null, from: '' }
  }
  /** The value per unit it goes at: typed where none is known or it is changed, else the known one. */
  const unitValueOf = (l: OutLine) => {
    const known = knownValue(l).value
    const typed = num(l.value)
    return (known == null || l.changeValue) && typed > 0 ? typed : (known ?? 0)
  }
  /** A value typed that differs from the known one: the challan waits for a manager. */
  const typedValue = (l: OutLine) => {
    const known = knownValue(l).value
    const typed = num(l.value)
    return (known == null || l.changeValue) && typed > 0 && (known == null || Math.abs(typed - known) > 0.00005)
  }
  /** Newer rolls picked while older ones stay on the rack: first-in-first-out needs a reason. */
  const outOfOrder = active.some((l) => {
    const info = rollsOf(l)
    if (!info || !l.rolls.length) return false
    const picked = new Set(l.rolls.map((r) => r.packageId))
    const lastPicked = Math.max(...info.rolls.map((r, i) => (picked.has(r.id) ? i : -1)))
    return info.rolls.some((r, i) => i < lastPicked && !picked.has(r.id) && r.receipt !== info.rolls[lastPicked].receipt)
  })

  /**
   * What goes without scanning on a line, as Send out checks it (1 Jan 2027, the issue's rule — the owner, 31 Dec
   * 2026: "no material should be issued without valid scanning or authorised manual issue with a selected reason"):
   * rolls ticked rather than scanned, or stock kept on stickers typed by quantity past what has no sticker. Lines sent
   * on from a job worker keep their own by-count reason; garments by size are traced by their tags.
   */
  const unscannedOf = (l: OutLine): { ticked: number; typed: boolean } | null => {
    if (atStore.length && fromJobWorkerId) return null
    if (l.rolls.length) {
      const ticked = l.rolls.filter((r) => !r.scanned).length
      return ticked ? { ticked, typed: false } : null
    }
    const loose = rollInfo[infoKey(l)]?.loose
    if (parseWhose(l.whose).sizeId || loose == null || num(l.qty) <= loose + 0.0005) return null
    return { ticked: 0, typed: true }
  }

  const setLine = (index: number, patch: Partial<OutLine>) =>
    setActive((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  /** A copy of a line, put just under it. */
  const copyLine = (index: number) =>
    setLines((prev) => (prev[index] ? [...prev.slice(0, index + 1), { ...prev[index] }, ...prev.slice(index + 1)] : prev))

  // Lines with nothing going now are left off the challan.
  const filled = active.filter((l) => l.itemId && qtyOf(l) > 0)
  const forApproval = filled.some(typedValue)
  // More than this job worker's approved request still has to send: an approver approves it with the send, anyone
  // else asks for approval and sends nothing (owner, 2 Jan 2027, option C).
  const unapproved = moMode ? filled.filter((l) => qtyOf(l) > (moLineOf(l)?.approved ?? 0) + 1e-9) : []
  const askOnly = unapproved.length > 0 && !mayApproveSend
  // The consignment's value, every line: what the e-way bill check and the footer read.
  const consignment = Math.round(filled.reduce((t, l) => t + qtyOf(l) * unitValueOf(l), 0) * 100) / 100
  const eWayItems = [...new Set(filled.map((l) => l.itemId))].sort().join(',')

  // Whether an e-way bill is needed, asked again a moment after the value stops changing.
  useEffect(() => {
    if (!jobWorkerId || !toWarehouseId || consignment <= 0) {
      setEWay(null)
      return
    }
    let live = true
    const t = setTimeout(() => {
      const q = new URLSearchParams({ jobWorkerId, toWarehouseId, value: String(consignment), itemIds: eWayItems })
      api
        .get<{ data: EWayCheck }>(`/inventory/job-work/e-way-check?${q}`, { fresh: true })
        .then((r) => {
          if (live) setEWay(r.data)
        })
        .catch(() => {
          if (live) setEWay(null)
        })
    }, 400)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [jobWorkerId, toWarehouseId, consignment, eWayItems])

  // The rate the new order takes, asked only for its basis: embroidery per 1,000 stitches needs the stitch count.
  useEffect(() => {
    if (!quick || !jobWorkerId || !operationId) {
      setBasisNow(null)
      return
    }
    let live = true
    const q = new URLSearchParams({ jobWorkerId, operationId, ...(moId ? { moId } : {}), ...(eWayItems ? { itemIds: eWayItems } : {}) })
    api
      .get<{ data: { basis: string } }>(`/inventory/job-work/orders/rate-preview?${q}`, { fresh: true })
      .then((r) => live && setBasisNow(r.data.basis))
      .catch(() => live && setBasisNow(null))
    return () => {
      live = false
    }
  }, [quick, jobWorkerId, operationId, moId, eWayItems])
  const perStitches = quick && basisNow === 'PER_1000_STITCHES'

  /** Main categories that have at least one item. */
  const mainCategories = useMemo(() => {
    const m = new Map<string, string>()
    for (const it of items) {
      const c = it.category
      if (!c) continue
      const main = c.parent ?? (c.parentId ? null : c)
      if (main) m.set(main.id, main.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [items])

  const subCategoriesOf = (mainId: string) => {
    const m = new Map<string, string>()
    for (const it of items) {
      const c = it.category
      if (c && (c.parent?.id ?? c.parentId) === mainId) m.set(c.id, c.name)
    }
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  const itemsFor = (l: OutLine) =>
    items.filter((it) => {
      const p = placeOf(it)
      return (!l.categoryId || p.main === l.categoryId) && (!l.subCategoryId || p.sub === l.subCategoryId)
    })

  /** What the store it leaves from holds of an item, for the owner and size the line chose. */
  const onHand = (l: OutLine) => held.find((h) => h.itemId === l.itemId && heldKey(h) === l.whose)?.qty ?? 0

  const fromName = warehouses.find((w) => w.id === fromWarehouseId)?.name
  const lineOf = (l: OutLine) => order?.lines.find((x) => x.id === l.orderLineId)
  /** An item in a sentence: from the item list, or the order's own (switched off since). */
  const nameOf = (l: OutLine) => {
    const it = items.find((x) => x.id === l.itemId)
    if (it) return named(it)
    const ol = lineOf(l)
    return ol ? itemLabel(ol.inputItem) : 'that item'
  }
  const uomOf = (l: OutLine) => items.find((x) => x.id === l.itemId)?.uom?.symbol ?? lineOf(l)?.inputItem.uom?.symbol ?? ''

  /** "Create store": the store standing for the job worker's floor, made in one step (R8). */
  const createStore = async () => {
    setError(null)
    setMakingStore(true)
    try {
      await api.post(`/masters/suppliers/${jobWorkerId}/job-work-store`, { distanceKm: null })
      setSendingTick((n) => n + 1)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not make the store. Try again.')
    } finally {
      setMakingStore(false)
    }
  }

  const eWayNo = eWayBillNo.replace(/\s+/g, '')
  const eWayNoBad = eWayNo !== '' && !/^\d{12}$/.test(eWayNo)

  /** For an MO: the job worker confirmed, and no line above what can go to them. */
  const moProblem = (): string | null => {
    if (!moMode) return null
    const moNo = moNeed!.mo?.moNumber ?? 'The MO'
    if (otherWorker && !overridden) return `${moNo} gives ${moNeed!.target.process} to ${bomWorker!.name} (from its BOM). Pick them, or confirm ${workerName}.`
    if (!filled.length) return 'Type how much goes on at least one line.'
    const over = filled.find((l) => qtyOf(l) > (moLineOf(l)?.canGo ?? 0) + 1e-9)
    if (over) return `${nameOf(over)}: only ${fmt(moLineOf(over)?.canGo ?? 0)} ${uomOf(over)} can go to ${workerName} for ${moNo}.`
    return null
  }

  /** What stops the send, said in words; null when it can go. */
  const problem = (): string | null => {
    if (!jobWorkerId) return 'Pick the job worker.'
    if (!sending) return `Still loading ${workerName}'s orders and store. Try again in a moment.`
    if (!order && !quick) return 'Pick the job work order, or leave it as a new order made with this challan.'
    if (quick) {
      if (sendMoId && moNeedState === 'loading') return 'Reading what the MO still has to send. Try again in a moment.'
      if (forKind === 'SO' && soId && soMos.length > 1 && !soMoId) return 'Pick which of its MOs it is for.'
      if (!operation) return 'Pick the process.'
      if (converts) return `${operation.name} makes something else from what is sent (fabric into cut sets, say), which Send out does not handle yet. Ask your ERP administrator.`
      if (forKind === 'MO' && !moId) return 'Pick the manufacturing order it is for.'
      if (forKind === 'SO' && !soId) return 'Pick the sales order it is for.'
    }
    if (!fromWarehouseId) return 'Which store does it leave?'
    // No store yet: the server makes theirs as it sends (owner, 14 Dec 2026).
    if (toWarehouseId && fromWarehouseId === toWarehouseId) return 'It has to leave from a different store from the one it goes to.'
    if (atStore.length && !fromJobWorkerId) return `${fromName} is a job worker's floor. Say which job worker it is being sent on from.`
    if (fromJobWorkerId && fromJobWorkerId === jobWorkerId) return 'It is already with that job worker. Pick the one it goes on to.'
    if (filled.length === 0) return (order ? 'Type how much goes now on at least one line.' : 'Add at least one item with a quantity.')
    const moWrong = moProblem()
    if (moWrong) return moWrong
    const over = filled.find((l) => qtyOf(l) > onHand(l) + 1e-9)
    if (over) return `${fromName} has only ${fmt(onHand(over))} ${uomOf(over)} of ${nameOf(over)} for that owner.`
    // A customer's material goes out only for one of their own orders; an order's lines already say whose.
    if (quick) {
      const wrong = filled.find((l) => theirs(l) && parseWhose(l.whose).ownerCustomerId !== forCustomer?.id)
      if (wrong) {
        return (
          forCustomer
            ? `${forCustomer.doc} is ${forCustomer.name}'s order; another customer's material cannot go out against it.`
            : "A customer's material goes out only for one of their orders. Under For, pick the MO or sales order it is for."
        )
      }
    }
    // A customer's fabric in stickered rolls goes out roll by roll.
    const unpicked = active.find((l) => l.itemId && theirs(l) && rollsOf(l) && !l.rolls.length && num(l.qty) > 0)
    if (unpicked) return `Pick the rolls of ${nameOf(unpicked)} going out — tick them or scan their barcodes.`
    // Nothing leaves unscanned without its reason.
    const whyMissing = filled.find((l) => unscannedOf(l) && whyProblem(l.why))
    if (whyMissing) {
      const u = unscannedOf(whyMissing)!
      return u.typed
        ? `${nameOf(whyMissing)} is kept on stickers: scan or tick the rolls going out, or pick why it goes by quantity without scanning.`
        : `${nameOf(whyMissing)}: ${u.ticked} ${u.ticked === 1 ? 'roll is' : 'rolls are'} ticked, not scanned. Scan ${u.ticked === 1 ? 'it' : 'them'}, or pick why ${u.ticked === 1 ? 'it goes' : 'they go'} without scanning.`
    }
    // Never sent without a value: type one where none is known.
    const noValue = filled.find((l) => knownValue(l).value == null && num(l.value) <= 0)
    if (noValue) return `No value is known for ${nameOf(noValue)}. Type its material unit value — a manager approves it before the goods leave.`
    if (eWayNoBad) return `${eWayNo} is not an e-way bill number: it is 12 digits.`
    if (eWay?.required && eWay.blocks && !eWayNo) return `${eWay.reason}. Type the e-way bill number to send it out.`
    if (perStitches && !(Number.isInteger(num(stitches)) && num(stitches) > 0)) return 'This process is priced per 1,000 stitches: type the stitches in one piece, as a whole number.'

    return null
  }

  /** The challan as the server is sent it: by the preview, and by the save. */
  const bodyOf = () => ({
    jobWorkerId,
    // On an order, or a Quick order made with the challan: its process and what it is for.
    orderId: order ? order.id : null,
    operationId: quick ? operationId : null,
    // For an MO (picked, or the sales order's): it goes on the MO's request, the server decides which.
    moId: quick ? (moMode ? sendMoId : forKind === 'MO' ? moId : null) : null,
    soId: quick && forKind === 'SO' && !moMode ? soId : null,
    ...(moMode && overridden ? { jobWorkerOverride: true } : {}),
    fromWarehouseId,
    toWarehouseId: toWarehouseId || null,
    fromJobWorkerId: atStore.length ? fromJobWorkerId || null : null,
    fifoReason: fifoReason.trim() || null,
    expectedBackOn: expectedBackOn || null,
    vehicleNo: vehicleNo || null,
    transporter: transporter.trim() || null,
    lrNumber: lrNumber || null,
    lrDate: lrDate || null,
    eWayBillNo: eWayNo || null,
    eWayBillDate: eWayBillDate || null,
    notes: notes || null,
    ...(perStitches && num(stitches) > 0 ? { stitchesPerPiece: num(stitches) } : {}),
    lines: filled.map((l) => {
      const known = knownValue(l).value
      const typed = num(l.value)
      const unscanned = unscannedOf(l)
      const why = unscanned ? whyOf(l.why) || null : null
      return {
        itemId: l.itemId,
        qty: qtyOf(l),
        ...parseWhose(l.whose),
        ...(l.orderLineId ? { orderLineId: l.orderLineId } : {}),
        // Sent only when typed: where none is known, or to change it — a manager then approves.
        ...((known == null || l.changeValue) && typed > 0 ? { declaredUnitValue: typed } : {}),
        ...(l.rolls.length
          ? { rolls: l.rolls.map((r) => ({ packageId: r.packageId, qty: num(r.qty), baleNo: r.baleNo.trim() || null, scanned: r.scanned, manualReason: r.scanned ? null : why })) }
          : {}),
        ...(!l.rolls.length && l.byCountReason ? { byCountReason: l.byCountReason } : {}),
        ...(unscanned?.typed && why ? { manualReason: why } : {}),
      }
    }),
  })

  /**
   * Send out / Save for approval: the form's checks, then the challan as it
   * will print (16 Dec 2026). The server runs this very save and rolls it back
   * to draw it — nothing is kept, nothing leaves — so what it would refuse is
   * said here, before any preview. Confirm & Save there sends exactly what
   * was previewed.
   */
  const attempt = async () => {
    if (saving || previewing) return
    setError(null)
    const wrong = problem()
    if (wrong) return setError(wrong)
    setPreviewing(true)
    const body = bodyOf()
    try {
      const res = await api.post<{ data: JobWorkChallanPrint }>('/inventory/job-work/preview', { ...body, requestId: requestId.current })
      preview.open({ sheet: res.data, body })
    } catch (err) {
      // Saved already — its answer got lost on the way back (16 Dec 2026): the save itself answers with it.
      if (err instanceof ApiError && err.code === 'ALREADY_SAVED') {
        await save(body)
        return
      }
      if (err instanceof ApiError && err.code === 'PICK_ROLLS_OR_BY_COUNT') setAskByCount(true)
      setError(err instanceof ApiError ? err.message : 'Could not prepare the preview.')
    } finally {
      setPreviewing(false)
    }
  }

  /** Sends it: `previewed`, exactly what the preview showed. */
  const save = async (previewed?: ReturnType<typeof bodyOf>) => {
    setError(null)
    const wrong = previewed ? null : problem()
    if (wrong) return setError(wrong)
    setSaving(true)
    try {
      const res = await api.post<{ message?: string; data: { id: string; challanNumber: string; status: string } }>('/inventory/job-work', {
        ...(previewed ?? bodyOf()),
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      // The picked rolls' stickers moved with the goods on the server.
      onSaved(res.message ?? `${res.data.challanNumber} saved.`, { type: 'JOB_WORK', id: res.data.id })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'PICK_ROLLS_OR_BY_COUNT') setAskByCount(true)
      setError(err instanceof ApiError ? err.message : 'Could not save. Try again.')
    } finally {
      setSaving(false)
    }
  }

  /** Request approval (no Inventory approve right): the MO's request raised or topped up for it; nothing is sent. */
  const requestApproval = async () => {
    if (saving || !moNeed) return
    setError(null)
    const wrong = !jobWorkerId ? 'Pick the job worker.' : moProblem()
    if (wrong) return setError(wrong)
    const asks = filled
      .map((l) => ({ key: moLineOf(l)?.key ?? '', qty: round3(qtyOf(l) - (moLineOf(l)?.onRequest ?? 0)) }))
      .filter((a) => a.key && a.qty > 0.0005)
    if (!asks.length) return setError(`${moNeed.request?.orderNumber ?? 'Its request'} already asks for this and waits for approval. Once it is approved, send it.`)
    setSaving(true)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${sendMoId}/job-work-out/request`, {
        target: moNeed.target.key,
        jobWorkerId,
        notes: overridden && bomWorker ? `Job worker changed from ${bomWorker.name} (the MO's, from its BOM) to ${workerName}.` : notes.trim() || null,
        lines: asks,
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      onSaved(res.message ?? 'Sent for approval.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not raise the request.')
    } finally {
      setSaving(false)
    }
  }

  const sendButton = askOnly ? (
    <button
      type="button"
      className="btn-primary"
      onClick={() => void requestApproval()}
      disabled={saving || loadingLists}
      title="More than is approved for this job worker: the approver signs it off, then it can be sent"
      data-jw-request-approval
    >
      {saving ? <Loader2 size={15} className="animate-spin" /> : <ClipboardCheck size={15} />} Request approval
    </button>
  ) : (
    <button type="button" className="btn-primary" onClick={() => void attempt()} disabled={saving || previewing || loadingLists} data-jw-send>
      {saving || previewing ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
      {forApproval ? 'Save for approval' : unapproved.length ? 'Approve & send out' : 'Send out'}
    </button>
  )

  const storeSelect = (value: string, onChange: (v: string) => void, other: string, label: string) => (
    <SmartSelect className="form-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={loadingLists} aria-label={label}>
      <option value="">{loadingLists ? 'Loading...' : 'Choose a store...'}</option>
      {warehouses
        .filter((w) => w.id !== other)
        .map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
    </SmartSelect>
  )

  /** How much goes on a line: typed, or the rolls picked under it. */
  const qtyCell = (line: OutLine, i: number, uom: string, label: string, max?: number) => {
    const have = line.itemId && fromWarehouseId ? onHand(line) : null
    const over = have !== null && qtyOf(line) > have + 1e-9
    return (
      <>
        {line.rolls.length ? (
          // Rolls picked: the quantity is theirs.
          <div className="pt-2.5 text-right text-sm tabular-nums">
            <span className="font-medium text-foreground">
              {fmt(qtyOf(line))} {uom}
            </span>
            <div className="text-muted-foreground text-[11px]">
              from {line.rolls.length} {line.rolls.length === 1 ? 'roll' : 'rolls'}
            </div>
          </div>
        ) : (
          <div className="relative">
            <StepInput
              decimals
              className={`form-input h-9 pr-10 text-right ${over ? 'border-red-500/60' : ''}`}
              value={line.qty}
              onValueChange={(v) => setLine(i, { qty: v })}
              max={max}
              aria-label={label}
            />
            {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
          </div>
        )}
        {rollsOf(line) && !line.rolls.length && (
          <p className="text-muted-foreground mt-1 text-right text-[11px]">{theirs(line) ? 'pick the rolls below' : 'or pick its rolls below'}</p>
        )}
        {!fromWarehouseId && line.itemId && !line.rolls.length && (
          <p className="text-muted-foreground mt-1 text-right text-[11px]">pick "Leaves from" to see its rolls, if this item is tracked that way</p>
        )}
        {over && <p className="mt-1 text-right text-[11px] text-red-500">More than the store has</p>}
      </>
    )
  }

  /** The value printed on the challan: never assumed zero. Typed, it waits for a manager. */
  const valueCell = (line: OutLine, i: number) => {
    const known = knownValue(line)
    const typing = known.value == null || line.changeValue
    if (!line.itemId) return <span className="text-muted-foreground block pt-2.5 text-right text-sm">—</span>
    return typing ? (
      <>
        <div className="relative">
          <span className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs">₹</span>
          <StepInput
            decimals
            className={`form-input h-9 pl-6 text-right ${known.value == null && num(line.value) <= 0 ? 'border-amber-500/60' : ''}`}
            value={line.value}
            onValueChange={(v) => setLine(i, { value: v })}
            aria-label={`Material unit value on line ${i + 1}`}
          />
        </div>
        <p className="mt-1 text-right text-[11px] leading-snug text-amber-600">
          {known.value == null ? `Not known${known.from ? ` (${known.from})` : ''} — ` : ''}a manager approves it before the goods leave
        </p>
        {line.changeValue && (
          <button type="button" className="btn-ghost h-6 w-full justify-end px-0 text-[11px]" onClick={() => setLine(i, { changeValue: false, value: '' })}>
            Keep ₹{money(known.value ?? 0)}
          </button>
        )}
      </>
    ) : (
      <div className="pt-1.5 text-right">
        <div className="text-sm font-medium tabular-nums text-foreground">₹{money(known.value!)}</div>
        <div className="text-muted-foreground text-[11px]">from {known.from}</div>
        <button type="button" className="btn-ghost h-6 px-0 text-[11px]" onClick={() => setLine(i, { changeValue: true, value: String(known.value) })}>
          Change
        </button>
      </div>
    )
  }

  /** The line's rolls in the store, under it: required for a customer's, a choice for ours. */
  const rollRow = (line: OutLine, i: number, uom: string, span: number) => {
    const info = rollsOf(line)
    // Sent on from a job worker with no rolls picked: by count, with a reason, once the server asks (B12-1).
    const why = askByCount && atStore.length > 0 && Boolean(fromJobWorkerId) && !line.rolls.length && num(line.qty) > 0
    const unscanned = unscannedOf(line)
    if (!info && !why && !unscanned) return null
    // Ticked rolls, or stock on stickers typed by quantity: the one reason for the line (the issue's list).
    const noScanBox = unscanned ? (
      <div className="mt-2 flex flex-wrap items-end gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2" data-no-scan-line={i}>
        <p className="w-full text-[11px] text-amber-700 dark:text-amber-400">
          {unscanned.typed
            ? `${fmt(num(line.qty))} ${uom} typed, but only ${fmt(rollInfo[infoKey(line)]?.loose ?? 0)} ${uom} here has no sticker. Pick the rolls going out, or say why it goes by quantity without scanning.`
            : `${unscanned.ticked} ${unscanned.ticked === 1 ? 'roll is' : 'rolls are'} ticked, not scanned. Scan ${unscanned.ticked === 1 ? 'it' : 'them'} to confirm, or say why ${unscanned.ticked === 1 ? 'it goes' : 'they go'} without scanning. The challan prints it.`}
        </p>
        <NoScanWhy compact name={`send-${i}`} value={line.why ?? noWhy} onChange={(w) => setLine(i, { why: w })} />
      </div>
    ) : null
    const reasonBox = why ? (
      <label className="mt-2 block max-w-sm">
        <span className="form-label">No rolls picked: sent on by count, because…</span>
        <SmartSelect className={`form-input h-9 ${!line.byCountReason ? 'border-amber-500/60' : ''}`} value={line.byCountReason ?? ''} onChange={(e) => setLine(i, { byCountReason: e.target.value })} aria-label={`${nameOf(line)}: why sent on by count`}>
          <option value="">Pick the reason, or pick the rolls…</option>
          {BY_COUNT_REASONS.map((x) => (
            <option key={x.value} value={x.value} data-sub={x.sub}>
              {x.label}
            </option>
          ))}
        </SmartSelect>
      </label>
    ) : null
    if (!info) {
      return (
        <tr>
          <td />
          <td colSpan={span} className="pb-3 pt-0">
            {reasonBox}
            {noScanBox}
          </td>
        </tr>
      )
    }
    return (
      <tr>
        <td />
        <td colSpan={span} className="pb-3 pt-0">
          {reasonBox}
          <RollPicker
            info={info}
            picked={line.rolls}
            wanted={line.qty}
            onChange={(next) => setLine(i, { rolls: next })}
            uom={uom}
            lookUp={async (code) => {
              const k = infoKey(line)
              const [warehouseId, itemId, ownership, ownerCustomerId, sizeId, forSo] = k.split('|')
              const qs = new URLSearchParams({ warehouseId, itemId, ownership: ownership || 'OWNED', code, ...(ownerCustomerId ? { ownerCustomerId } : {}), ...(sizeId ? { sizeId } : {}), ...(forSo ? { soId: forSo } : {}) })
              const res = await api.get<{ data: RollsInfo }>(`/inventory/job-work/rolls?${qs}`)
              const r = res.data.rolls.find((x) => x.barcode === code || x.code === code) ?? null
              if (r) setRollInfo((prev) => (prev[k] && !prev[k].rolls.some((x) => x.id === r.id) ? { ...prev, [k]: { ...prev[k], rolls: [...prev[k].rolls, r] } } : prev))
              return r
            }}
          />
          {noScanBox}
        </td>
      </tr>
    )
  }

  const eWayBox = eWay
    ? eWay.required && eWay.blocks
      ? { cls: 'border-red-500/40 bg-red-500/5 text-red-500', text: `${eWay.reason}. Send out is stopped without the number.` }
      : eWay.required
        ? { cls: 'border-amber-500/40 bg-amber-500/5 text-amber-600', text: `${eWay.reason}. Add the number before the goods leave.` }
        : { cls: 'border-border bg-muted/30 text-muted-foreground', text: eWay.reason }
    : null

  // What the job worker holds already, by unit — never one total of different units.
  const pending = sending?.pending
  const footerNote = (
    <>
      {filled.length} {filled.length === 1 ? 'item' : 'items'} · ₹{Math.round(consignment).toLocaleString('en-IN')}
      {pending?.perUnit.length ? (
        <span className={pending.oldestDays != null && pending.oldestDays > 30 ? 'text-amber-600' : undefined}>
          {` · ${workerName} already has ${pending.perUnit.map((p) => `${fmt(p.qty)} ${p.unit}`.trim()).join(' · ')} out`}
          {pending.oldestDays != null ? `, oldest ${pending.oldestDays} ${pending.oldestDays === 1 ? 'day' : 'days'}` : ''}
        </span>
      ) : null}
    </>
  )

  return (
    <FormFrame
      icon={Send}
      title="Send out for job work"
      width="max-w-none"
      subtitle="Goods go out on a job work order, to the job worker's own store. They stay whoever's they are — ours, or the customer's — so the stock screen still shows them, just somewhere else."
      primary={sendButton}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={footerNote}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {otherWorker && !overridden && bomWorker && (
        // Not the MO's job worker for this process (owner, 2 Jan 2027): which one, said once, before anything goes.
        <ReasonDialog
          title="Not the BOM's job worker"
          description={
            <span className="block space-y-1.5" data-jw-worker-check>
              <span className="block">
                {moNeed!.mo?.moNumber}&apos;s BOM gives {moNeed!.target.process} to <b className="text-foreground">{bomWorker.name}</b>.
              </span>
              <span className="block">
                You picked <b className="text-foreground">{workerName}</b>. Continuing is written on the challan, with your name.
              </span>
            </span>
          }
          requireReason={false}
          confirmLabel={`Continue with ${workerName}`}
          cancelLabel={`Use ${bomWorker.name}`}
          onConfirm={() => setWorkerOk(workerKey)}
          onCancel={() => {
            setJobWorkerId(bomWorker.id)
            setSending(null)
          }}
        />
      )}
      <Section icon={Factory} title="Order and job worker">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block min-w-0">
            <span className="form-label">Challan No.</span>
            <input
              className="form-input font-mono"
              value={nextChallan}
              placeholder="Given when you send"
              title="Our delivery challan number. It is given when you send: if another challan is sent first, this one takes the next."
              aria-label="Challan No."
              readOnly
              // Shown, not typed: the cursor starts on the job worker, and Tab passes over it.
              tabIndex={-1}
            />
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">Our challan, given automatically</span>
          </label>
          <label className="block min-w-0">
            <Req>Job worker</Req>
            <SmartSelect
              className="form-input"
              value={jobWorkerId}
              onChange={(e) => {
                setJobWorkerId(e.target.value)
                setSending(null)
              }}
              disabled={loadingLists}
              autoFocus
              aria-label="Job worker"
            >
              <option value="">{loadingLists ? 'Loading...' : 'Choose a job worker...'}</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id} data-sub={processesOf(w.id)}>
                  {w.name}
                </option>
              ))}
            </SmartSelect>
            {!loadingLists && !workers.length && (
              <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">No job workers yet: switch on “Job worker” on a supplier in Masters → Suppliers.</span>
            )}
          </label>
          <div className="block min-w-0">
            <span className="form-label">Job work order</span>
            {/* One Send out, one order, always — no mid-form choice to attach to something already
                open (owner, 17 Dec 2026). The one exception, opening this dialog already pointed at
                a specific order from its own row on the Orders tab, is a separate, unambiguous
                entry point (`openedOn`/`order`) and is shown read-only here, not a picker. */}
            {moMode ? (
              <>
                <span className={shownCls} data-jw-mo-request>
                  {moNeed!.request ? moNeed!.request.orderNumber : `A request for ${moNeed!.mo?.moNumber ?? 'the MO'}`}
                </span>
                <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                  {moNeed!.request
                    ? moNeed!.request.status === 'DRAFT'
                      ? "The MO's request to this job worker, waiting for approval."
                      : "The MO's approved request: the challan goes on it."
                    : mayApproveSend
                      ? 'Made and approved as you send, in your name.'
                      : 'Made when you press Request approval.'}
                </span>
              </>
            ) : (
              <>
                <span className={shownCls}>{order ? order.orderNumber : !sending ? (jobWorkerId ? 'Loading...' : 'Pick the job worker first') : 'New order, made with this challan'}</span>
                <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                  {order ? `Opened from the Orders tab, for ${workerName}.` : 'A new one is made automatically every time you send.'}
                </span>
              </>
            )}
          </div>
          <label className="block min-w-0">
            <Req>Leaves from</Req>
            {storeSelect(fromWarehouseId, setFromWarehouseId, toWarehouseId, 'Leaves from')}
          </label>
          <div className="block min-w-0">
            <span className="form-label">Goes to</span>
            {store ? (
              <>
                <span className={shownCls}>{store.name}</span>
                <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">{workerName}&apos;s store: their goods go only here.</span>
              </>
            ) : sending ? (
              // No store yet: made as the goods are sent, or here first to set it up.
              <div className="rounded-md border border-amber-500/40 bg-amber-500/5 px-2.5 py-2">
                <p className="text-xs text-amber-600">{workerName} has no store yet. It is made for them when you send.</p>
                <button type="button" className="btn-secondary mt-1.5 h-7 text-xs" onClick={() => void createStore()} disabled={makingStore}>
                  {makingStore ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Create store
                </button>
              </div>
            ) : (
              <span className={`${shownCls} text-muted-foreground`}>{jobWorkerId ? 'Loading...' : "The job worker's store"}</span>
            )}
          </div>
          {atStore.length > 0 && (
            // Material at a job worker sent straight on to another (section 143(1)(a)):
            // their challans count it as settled, and it keeps its GST date.
            <label className="block min-w-0 sm:col-span-2">
              <Req>Sent on from (the unit it is with now)</Req>
              <SmartSelect className="form-input" value={fromJobWorkerId} onChange={(e) => setFromJobWorkerId(e.target.value)} aria-label="Sent on from">
                <option value="">Choose the job worker…</option>
                {atStore.map((w) => (
                  <option key={w.id} value={w.id} data-sub={`${w.challans} open ${w.challans === 1 ? 'challan' : 'challans'}`}>
                    {w.name}
                  </option>
                ))}
              </SmartSelect>
              <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                {fromName} is a job worker&apos;s floor: this sends it straight on to the next unit, settled on their challans, its GST date unchanged.
              </span>
            </label>
          )}
        </div>

        {order && (
          // The order's own: who, what process, for what and by when are settled on it.
          <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="block min-w-0">
              <span className="form-label">Process</span>
              <span className={shownCls}>{order.process?.name ?? '—'}</span>
              <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">From order {order.orderNumber}</span>
            </div>
            <div className="block min-w-0">
              <span className="form-label">Purpose</span>
              <span className={shownCls}>
                {forOf(order)}
                {order.so ? ` · ${order.so.customer}` : ''}
              </span>
            </div>
            <div className="block min-w-0">
              <span className="form-label">Due back</span>
              <span className={shownCls}>{order.expectedBy ? dmy(order.expectedBy) : 'Not set'}</span>
            </div>
          </div>
        )}

        {quick && (
          <>
            <div className="mt-3 grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              {moMode ? (
                <label className="block min-w-0">
                  <Req>Process</Req>
                  <SmartSelect className="form-input" value={moNeed!.target.key} onChange={(e) => setPickedTarget({ mo: sendMoId, key: e.target.value })} aria-label="Process" data-jw-mo-target>
                    {moNeed!.targets.map((t) => (
                      <option key={t.key} value={t.key} data-sub={[t.stages.join(' → '), t.jobWorker ? `${t.jobWorker.name} on its BOM` : null].filter(Boolean).join(' · ')}>
                        {t.process}
                      </option>
                    ))}
                  </SmartSelect>
                  <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                    {moNeed!.mo?.moNumber}&apos;s work done outside{bomWorker ? `, given to ${bomWorker.name} on its BOM` : ''}
                  </span>
                </label>
              ) : (
              <label className="block min-w-0">
                <Req>Process</Req>
                <SmartSelect className="form-input" value={operationId} onChange={(e) => setOperationId(e.target.value)} disabled={loadingLists} aria-label="Process">
                  <option value="">{loadingLists ? 'Loading...' : 'Pick the process'}</option>
                  {workerCards.size > 0 && processes.some((p) => !workerCards.has(p.id)) ? (
                    <>
                      <optgroup label={`${workerName} does`}>{processes.filter((p) => workerCards.has(p.id)).map(processOption)}</optgroup>
                      <optgroup label="Other processes">{processes.filter((p) => !workerCards.has(p.id)).map(processOption)}</optgroup>
                    </>
                  ) : (
                    processes.map(processOption)
                  )}
                </SmartSelect>
                <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
                  {workerCards.size ? `${workerName}'s processes first, from Masters → Job Work Rates` : 'From Masters → Processes'}
                </span>
              </label>
              )}
              <label className="block min-w-0">
                <span className="form-label">Purpose</span>
                <SmartSelect
                  className="form-input"
                  value={forKind}
                  onChange={(e) => {
                    setForKind(e.target.value as typeof forKind)
                    setMoId('')
                    setSoId('')
                    setLines([emptyOut()])
                  }}
                  aria-label="Purpose"
                >
                  <option value="STOCK">Stock (no order)</option>
                  <option value="MO">A manufacturing order</option>
                  <option value="SO">A sales order</option>
                </SmartSelect>
              </label>
              {forKind === 'MO' && (
                <label className="block min-w-0">
                  <Req>Manufacturing order</Req>
                  <SmartSelect
                    className="form-input"
                    value={moId}
                    onChange={(e) => {
                      setMoId(e.target.value)
                      setLines([emptyOut()])
                    }}
                    aria-label="Manufacturing order"
                  >
                    <option value="">Pick the MO</option>
                    {mos.map((m) => (
                      <option key={m.id} value={m.id} data-sub={[m.soNumber, m.customer, m.isJobWork ? 'job work' : null].filter(Boolean).join(' · ')}>
                        {m.moNumber}
                      </option>
                    ))}
                  </SmartSelect>
                </label>
              )}
              {forKind === 'SO' && (
                <label className="block min-w-0">
                  <Req>Sales order</Req>
                  <SmartSelect
                    className="form-input"
                    value={soId}
                    onChange={(e) => {
                      setSoId(e.target.value)
                      setLines([emptyOut()])
                    }}
                    aria-label="Sales order"
                  >
                    <option value="">Pick the sales order</option>
                    {sos.map((s) => (
                      <option key={s.id} value={s.id} data-sub={[s.customer?.name, s.isJobWork ? 'job work' : null].filter(Boolean).join(' · ')}>
                        {s.soNumber}
                      </option>
                    ))}
                  </SmartSelect>
                  {soId && soMos.length === 0 && (
                    <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">No MO yet: raise its MO and its materials fill in here. Until then, pick the items by hand.</span>
                  )}
                </label>
              )}
              {forKind === 'SO' && soMos.length > 1 && (
                <label className="block min-w-0">
                  <Req>Its MO</Req>
                  <SmartSelect className="form-input" value={soMoId} onChange={(e) => setSoMoId(e.target.value)} aria-label="Its MO">
                    <option value="">Pick which MO</option>
                    {soMos.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.moNumber}
                      </option>
                    ))}
                  </SmartSelect>
                </label>
              )}
              <label className="block min-w-0">
                <span className="form-label">Due back</span>
                <input type="date" className="form-input" value={expectedBackOn} min={localDay()} onChange={(e) => setExpectedBackOn(e.target.value)} />
                <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">As agreed with the job worker. The GST date is worked out by itself.</span>
              </label>
              {perStitches && (
                <label className="block min-w-0">
                  <Req>Stitches per piece</Req>
                  <StepInput className={`form-input text-right ${num(stitches) > 0 ? '' : 'border-amber-500/60'}`} value={stitches} onValueChange={setStitches} placeholder="0" aria-label="Stitches per piece" />
                  <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">Priced per 1,000 stitches: the stitches in one piece&apos;s design</span>
                </label>
              )}
            </div>
            {moNeedState === 'none' && (
              <p className="mt-2 text-xs text-muted-foreground" data-jw-mo-none>
                Nothing of this order is set to go to a job worker, so its materials are not filled in: pick the items by hand.
              </p>
            )}
            {converts && operation && (
              <p className="mt-2 text-xs text-amber-600">
                {operation.name} makes something else from what is sent (fabric into cut sets, say), which Send out does not handle yet. Ask your ERP administrator.
              </p>
            )}
          </>
        )}
      </Section>

      {forMo && <MoMaterialWarning moNumber={forMo.moNumber} out={moOut} about="requisition" />}

      <Section
        icon={Boxes}
        title="Items"
        actions={
          quick && !moMode ? (
            <button
              type="button"
              className="btn-secondary h-8 text-xs"
              onClick={() => setLines((prev) => [...prev, emptyOut()])}
              data-grid-add
              aria-keyshortcuts="Alt+A"
              title="Add item (Alt+A)"
            >
              <Plus size={14} /> Add item
            </button>
          ) : undefined
        }
      >
        {order ? (
          // One row per order line: what it still has to send, and how much goes now.
          <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
            <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
              <thead>
                <tr>
                  <th style={{ width: 36 }}>#</th>
                  <th>Item</th>
                  <th>Whose stock</th>
                  <th style={{ textAlign: 'right' }}>{fromName ? `In ${fromName}` : 'In the store'}</th>
                  <th style={{ textAlign: 'right' }}>Still to send</th>
                  <th style={{ textAlign: 'right' }}>Send now</th>
                  <th style={{ textAlign: 'right' }}>Material unit value</th>
                  <th style={{ textAlign: 'right' }}>Line value</th>
                </tr>
              </thead>
              <tbody data-grid data-grid-end="next">
                {orderRows.map((line, i) => {
                  const ol = lineOf(line)
                  if (!ol) return null
                  const uom = ol.inputItem.uom?.symbol ?? ''
                  const have = fromWarehouseId ? onHand(line) : null
                  const q = qtyOf(line)
                  const v = unitValueOf(line)
                  const shade = [ol.inputItem.color, ol.inputSize ? `size ${ol.inputSize.code}` : null].filter(Boolean).join(' · ')
                  return (
                    <Fragment key={ol.id}>
                      <tr data-grid-row className="align-top">
                        <td className="text-muted-foreground pt-2.5 text-xs tabular-nums">{i + 1}</td>
                        <td className="min-w-[220px] pt-2">
                          <div className="text-sm font-medium text-foreground">
                            {ol.inputItem.code} · {ol.inputItem.name}
                          </div>
                          {shade && <div className="text-muted-foreground text-xs">{shade}</div>}
                        </td>
                        <td className="whitespace-nowrap pt-2.5 text-sm">{ol.ownership === 'CUSTOMER_OWNED' ? `${ol.ownerCustomer?.name ?? 'Customer'}'s` : 'Ours'}</td>
                        <td className="whitespace-nowrap pt-2.5 text-right text-sm tabular-nums">
                          {have === null ? (
                            <span className="text-muted-foreground">pick the store</span>
                          ) : (
                            <span className={have > 0 ? 'text-foreground' : 'text-red-500'}>
                              {fmt(have)} {uom}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap pt-2 text-right text-sm tabular-nums">
                          <span className="font-medium text-foreground">
                            {fmt(ol.toSendQty)} {uom}
                          </span>
                          <div className="text-muted-foreground text-[11px]">
                            Planned {fmt(ol.plannedQty)} · sent {fmt(ol.sentQty)}
                          </div>
                        </td>
                        <td className="min-w-[130px]">
                          {qtyCell(line, i, uom, `Send now on line ${i + 1}`, have ?? undefined)}
                          {q > ol.toSendQty + 1e-9 && <p className="mt-1 text-right text-[11px] text-amber-600">More than still to send</p>}
                        </td>
                        <td className="min-w-[150px]">{valueCell(line, i)}</td>
                        <td className="whitespace-nowrap pt-2.5 text-right text-sm tabular-nums">
                          {q > 0 && v > 0 ? `₹${money(q * v)}` : <span className="text-muted-foreground">—</span>}
                        </td>
                      </tr>
                      {rollRow(line, i, uom, 7)}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : quick && moMode ? (
          // The MO's materials for the process, as its BOM gives them (owner, 2 Jan 2027): lowered or taken off, never more.
          <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
            <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3" data-jw-mo-lines>
              <thead>
                <tr>
                  <th style={{ width: 36 }}>#</th>
                  <th>Item</th>
                  <th>Whose stock</th>
                  <th style={{ textAlign: 'right' }}>{fromName ? `In ${fromName}` : 'In the store'}</th>
                  <th style={{ textAlign: 'right' }} title="What the MO still needs sent, less what another job worker's request asks">
                    Can go
                  </th>
                  <th style={{ textAlign: 'right' }}>Send now</th>
                  <th style={{ textAlign: 'right' }}>Material unit value</th>
                  <th style={{ width: 44 }} />
                </tr>
              </thead>
              <tbody data-grid data-grid-end="next">
                {lines.map((line, i) => {
                  const n = moLineOf(line)
                  if (!n) return null
                  const uom = n.item.unit
                  const have = fromWarehouseId ? onHand(line) : null
                  const q = qtyOf(line)
                  const over = q > n.canGo + 1e-9
                  const beyond = !over && q > n.approved + 1e-9
                  return (
                    <Fragment key={n.key}>
                      <tr data-grid-row className="align-top" data-jw-mo-line={n.item.code}>
                        <td className="text-muted-foreground pt-2.5 text-xs tabular-nums">{i + 1}</td>
                        <td className="min-w-[220px] pt-2">
                          <div className="text-sm font-medium text-foreground">
                            {n.item.code} · {n.item.name}
                          </div>
                        </td>
                        <td className="whitespace-nowrap pt-2.5 text-sm">{n.ownership === 'CUSTOMER_OWNED' ? `${n.owner ?? 'Customer'}'s` : 'Ours'}</td>
                        <td className="whitespace-nowrap pt-2.5 text-right text-sm tabular-nums">
                          {have === null ? (
                            <span className="text-muted-foreground">pick the store</span>
                          ) : (
                            <span className={have > 0 ? 'text-foreground' : 'text-red-500'}>
                              {fmt(have)} {uom}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap pt-2 text-right text-sm tabular-nums" data-jw-mo-cango={n.item.code}>
                          <span className="font-medium text-foreground">
                            {fmt(n.canGo)} {uom}
                          </span>
                          <div className="text-muted-foreground text-[11px]">
                            {n.approved > 0 ? `${fmt(n.approved)} approved` : 'none approved'}
                            {n.canGo - n.approved > 0.0005 ? ` · ${fmt(round3(n.canGo - n.approved))} needs approval` : ''}
                          </div>
                        </td>
                        <td className="min-w-[130px]">
                          {qtyCell(line, i, uom, `Send now on line ${i + 1}`, Math.min(n.canGo, have ?? n.canGo))}
                          {over ? (
                            <p className="mt-1 text-right text-[11px] text-red-500">More than can go</p>
                          ) : beyond ? (
                            <p className="mt-1 text-right text-[11px] text-amber-600">{mayApproveSend ? 'Approved with the send' : 'Needs approval'}</p>
                          ) : null}
                        </td>
                        <td className="min-w-[150px]">{valueCell(line, i)}</td>
                        <td className="pt-1.5 text-right">
                          <button
                            type="button"
                            className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                            onClick={() => setLines((prev) => prev.filter((_, x) => x !== i))}
                            aria-label={`Take ${n.item.name} off`}
                            title="Not this time"
                            data-grid-remove
                          >
                            <Trash2 size={15} />
                          </button>
                        </td>
                      </tr>
                      {rollRow(line, i, uom, 7)}
                    </Fragment>
                  )
                })}
                {!lines.some((l) => moLineOf(l)) && (
                  <tr>
                    <td colSpan={8} className="text-muted-foreground py-4 text-center text-sm">
                      {moNeed!.lines.length ? 'Every line taken off.' : `Nothing of ${moNeed!.mo?.moNumber} is left to send for ${moNeed!.target.process}.`}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : quick ? (
          <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
            <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
              <thead>
                <tr>
                  <th style={{ width: 36 }}>#</th>
                  <th>Category · Sub-category · Item</th>
                  <th>Whose stock</th>
                  <th style={{ textAlign: 'right' }}>{fromName ? `In ${fromName}` : 'In the store'}</th>
                  <th style={{ textAlign: 'right' }}>Quantity to send</th>
                  <th style={{ textAlign: 'right' }}>Material unit value</th>
                  <th style={{ width: 80 }} />
                </tr>
              </thead>
              <tbody data-grid>
                {lines.map((line, i) => {
                  const item = items.find((x) => x.id === line.itemId)
                  const uom = item?.uom?.symbol ?? ''
                  const subs = line.categoryId ? subCategoriesOf(line.categoryId) : []
                  const choices = itemsFor(line)
                  const have = line.itemId && fromWarehouseId ? onHand(line) : null
                  const owners = held.filter((h) => h.itemId === line.itemId)
                  return (
                    <Fragment key={i}>
                      <tr data-grid-row className="align-top">
                        <td className="text-muted-foreground pt-4 text-xs tabular-nums">{i + 1}</td>
                        {/* Category and sub-category narrow the item list, as on the other forms. */}
                        <td className="min-w-[320px]">
                          <div className="grid grid-cols-2 gap-1.5">
                            <SmartSelect
                              className="form-input h-9"
                              value={line.categoryId}
                              onChange={(e) => {
                                const categoryId = e.target.value
                                const keep = item && (!categoryId || placeOf(item).main === categoryId)
                                setLine(i, { categoryId, subCategoryId: '', itemId: keep ? line.itemId : '' })
                              }}
                              disabled={loadingLists}
                              aria-label={`Category on line ${i + 1}`}
                            >
                              <option value="">All categories</option>
                              {mainCategories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                            <SmartSelect
                              className="form-input h-9"
                              value={line.subCategoryId}
                              onChange={(e) => {
                                const subCategoryId = e.target.value
                                const keep = item && (!subCategoryId || placeOf(item).sub === subCategoryId)
                                setLine(i, { subCategoryId, itemId: keep ? line.itemId : '' })
                              }}
                              disabled={!line.categoryId || subs.length === 0}
                              aria-label={`Sub-category on line ${i + 1}`}
                            >
                              <option value="">{!line.categoryId ? 'Sub-category' : subs.length ? 'All sub-categories' : 'No sub-categories'}</option>
                              {subs.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </div>
                          <SmartSelect
                            className="form-input mt-1.5 h-9"
                            value={line.itemId}
                            onChange={(e) => {
                              const picked = items.find((x) => x.id === e.target.value)
                              // Picking an item fills in its category and sub-category.
                              const place = picked ? placeOf(picked) : null
                              const offered = held.filter((h) => h.itemId === e.target.value)
                              setLine(i, {
                                itemId: e.target.value,
                                rolls: [],
                                whose: offered.length === 1 ? heldKey(offered[0]) : OURS,
                                ...(place ? { categoryId: place.main, subCategoryId: place.sub } : {}),
                              })
                            }}
                            disabled={loadingLists}
                            aria-label={`Item on line ${i + 1}`}
                          >
                            <option value="">Choose an item… ({choices.length})</option>
                            {choices.map((it) => (
                              <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                                {it.code ? `${it.code} · ` : ''}
                                {it.name}
                              </option>
                            ))}
                          </SmartSelect>
                        </td>
                        <td className="min-w-[200px] pt-1.5">
                          <SmartSelect
                            className="form-input h-9"
                            value={line.whose}
                            onChange={(e) => setLine(i, { whose: e.target.value, rolls: [] })}
                            disabled={!line.itemId}
                            aria-label={`Whose stock on line ${i + 1}`}
                          >
                            {!owners.some((h) => heldKey(h) === OURS) && <option value={OURS}>Ours</option>}
                            {owners.map((h) => (
                              <option key={heldKey(h)} value={heldKey(h)}>
                                {h.ownership === 'CUSTOMER_OWNED' ? `${h.ownerName ?? 'Customer'}'s` : 'Ours'}
                                {h.sizeCode ? ` · size ${h.sizeCode}` : ''}
                              </option>
                            ))}
                          </SmartSelect>
                        </td>
                        <td className="whitespace-nowrap pt-4 text-right text-sm tabular-nums">
                          {have === null ? (
                            <span className="text-muted-foreground">{line.itemId ? 'pick the store' : '—'}</span>
                          ) : (
                            <span className={have > 0 ? 'text-foreground' : 'text-red-500'}>
                              {fmt(have)} {uom}
                            </span>
                          )}
                        </td>
                        <td className="min-w-[130px]">{qtyCell(line, i, uom, `Quantity on line ${i + 1}`)}</td>
                        <td className="min-w-[150px]">{valueCell(line, i)}</td>
                        <td className="pt-1.5 text-right">
                          <div className="flex items-center justify-end">
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-red-400"
                              onClick={() => setLines((prev) => (prev.length === 1 ? [emptyOut()] : prev.filter((_, x) => x !== i)))}
                              aria-label={`Remove line ${i + 1}`}
                              aria-keyshortcuts="Alt+Delete"
                              data-grid-remove
                            >
                              <Trash2 size={15} />
                            </button>
                            <button
                              type="button"
                              className="btn-ghost text-muted-foreground p-1.5 hover:text-primary"
                              onClick={() => copyLine(i)}
                              aria-label={`Copy row ${i + 1}`}
                              title="Copy this line (Alt+C)"
                              aria-keyshortcuts="Alt+C"
                              data-grid-copy
                            >
                              <Copy size={15} />
                            </button>
                          </div>
                        </td>
                      </tr>
                      {rollRow(line, i, uom, 6)}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            {jobWorkerId ? `Loading ${workerName}'s orders…` : 'Pick the job worker: what goes is listed here.'}
          </p>
        )}
        {outOfOrder && (
          <label className="mt-4 block">
            <span className="form-label">Why newer rolls first?</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={fifoReason}
              onChange={(e) => setFifoReason(e.target.value)}
              placeholder="Older rolls are still on the rack — matching lot or shade, the customer's choice… (store manager)"
            />
          </label>
        )}
      </Section>

      <Section icon={Truck} title="Dispatch">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* On a Quick order this is its "Due back", above. */}
          {order && (
            <label className="block min-w-0">
              <span className="form-label">Expected back</span>
              <input type="date" className="form-input" value={expectedBackOn} onChange={(e) => setExpectedBackOn(e.target.value)} />
              <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">From the order&apos;s due back. The GST date is worked out by itself.</span>
            </label>
          )}
          <div className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            {/* The vehicles used for this job worker before, newest first; a new one is typed and kept on save. */}
            <SupplierVehicleInput
              supplierId={jobWorkerId || null}
              supplierName={workerName}
              value={vehicleNo}
              onChange={setVehicleNo}
              className="form-input placeholder:text-muted-foreground/60"
              emptyHint="Pick the job worker first"
              listUrl={(id) => `/inventory/job-work/vehicles/${id}`}
            />
          </div>
          <label className="block min-w-0">
            <span className="form-label">Transporter</span>
            <SmartSelect
              className="form-input"
              value={transporterPick}
              onChange={(e) => {
                const id = e.target.value
                if (id === TYPED) return
                setTransporter(id ? (transporters.find((t) => t.id === id)?.name ?? '') : '')
              }}
              onCreate={(typed) => (can('masters', 'create') ? setNewTransporter(typed) : setTransporter(typed.trim()))}
              createNoun="transporter"
              aria-label="Transporter"
            >
              <option value="">Own vehicle / none</option>
              {/* A name typed by someone who may not add to the master: kept on this challan as typed. */}
              {transporterPick === TYPED && (
                <option value={TYPED} data-sub="As typed, not in Masters → Transporters">
                  {transporter}
                </option>
              )}
              {transporters.map((t) => (
                <option key={t.id} value={t.id} data-sub={t.code || undefined}>
                  {t.name}
                </option>
              ))}
            </SmartSelect>
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">From Masters → Transporters; type a new name to add it.</span>
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} placeholder="From the transporter's receipt" />
            <span className="mt-1 block text-[11px] leading-snug text-muted-foreground">
              The lorry receipt the transporter gives when they take the goods. Typed from their slip; none for our own vehicle.
            </span>
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          {eWayBox && (
            // Worked out again when the challan is saved, and kept on it (R12).
            <div className={`rounded-md border px-3 py-2 text-xs sm:col-span-2 lg:col-span-4 ${eWayBox.cls}`}>
              <span className="font-medium">E-way bill</span> · {eWayBox.text}
            </div>
          )}
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className={`form-input ${eWayNoBad ? 'border-red-500/60' : ''}`} value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} placeholder="12 digits" />
            {eWayNoBad && <span className="mt-1 block text-[11px] leading-snug text-red-500">12 digits</span>}
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill date</span>
            <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
          </label>
          <label className="block min-w-0 sm:col-span-2 lg:col-span-4">
            <span className="form-label">Note</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything the job worker should know"
            />
          </label>
        </div>
      </Section>

      {/* A transporter not in the list, added to Masters → Transporters as typed, and picked (as Job Work In). */}
      <MasterFormDialog<{ id: string; name: string; code?: string | null; isActive?: boolean }>
        open={newTransporter !== null}
        onClose={() => setNewTransporter(null)}
        onSaved={() => {}}
        onCreated={(row) => {
          if (row.isActive === false) return
          setTransporters((prev) => [...prev.filter((t) => t.id !== row.id), row].sort((a, b) => a.name.localeCompare(b.name)))
          setTransporter(row.name)
        }}
        resource="transporters"
        fields={transporterFormFields}
        initialValues={newTransporter ? { name: newTransporter } : undefined}
        title="Transporter"
        stacked
      />
      <PreviewConfirmDialog
        preview={preview}
        docName="Job Work Challan"
        docType="JW"
        actionNote={
          // The server's word, not only the form's (16 Dec 2026): it also holds a challan that sends more than the order plans.
          forApproval || preview.value?.sheet.challan.status === 'PENDING_APPROVAL'
            ? 'Saves the challan for a manager to approve; nothing leaves until then.'
            : 'Saves the challan and sends the goods out to the job worker.'
        }
        onConfirm={(a) => save(a.body)}
      >
        {(_header, a) => <JobWorkChallanDocument data={a.sheet} />}
      </PreviewConfirmDialog>
    </FormFrame>
  )
}

interface ChallanLine {
  id: string
  qty: string | number
  outstanding: number
  item: { id: string; name: string; uom: { symbol: string } | null } & ShadeFields
}

/** A challan opened from its row on the challans list: its job worker, and its lines for the old form. */
export interface ReceiveChallan {
  id: string
  challanNumber: string
  process: string
  jobWorker: { id: string; name: string }
  fromWarehouse: { id: string; name: string }
  lines: ChallanLine[]
}

/** A store for Into store: ours only, never a job worker's. */
interface StoreOption extends Option {
  kind?: string
}

/** One order line on Receive back, as typed. */
interface BackRow {
  /** Counted at our gate, in what comes back. */
  received: string
  /** Their challan's count; null follows Received until changed. */
  their: string | null
  /** Process loss, declared by the unit, in what went out. */
  loss: string
  /** Input back as itself, in what went out (a process that makes something else). */
  unworked: string
  /** Spoiled there and not returned, in what comes back. */
  damaged: string
  /** Why damaged: a loss reason's id (Masters → Loss Reasons). */
  damagedReason: string
  /** Came back but not good, on an order with no inspection: held apart, with a loss reason. */
  rejected: string
  rejectedReason: string
  /** What the pieces weighed, on an order priced per kg of pieces. */
  weight: string
  /** '' is the store it went out from, else the first general store. */
  warehouseId: string
  more: boolean
  /** Input used, typed instead of worked out from the yield — with a reason. */
  actualUse: string
  actualUseReason: string
  /** '' settles the oldest challan first. */
  challanLineId: string
  /** A line that went out on stickers comes back by them (docs/15 §24). */
  st: StickerState
  /** Counted in a pack of the item (job work Part 4): its unit ('' = the item's own) and how many. Received follows it. */
  packUomId: string
  packQty: string
  /** Their challan says more than was counted: why, a loss reason (Part 4). */
  shortReason: string
}

/** Out on more than one round (first time, rework 1, rework 2…): each line names its challan (R32). */
const mixedRounds = (p: PendingLine) => new Set(p.challanLines.map((c) => c.reworkRound)).size > 1

const emptyBack = (): BackRow => ({ received: '', their: null, loss: '', unworked: '', damaged: '', damagedReason: '', rejected: '', rejectedReason: '', weight: '', warehouseId: '', more: false, actualUse: '', actualUseReason: '', challanLineId: '', st: emptyStickers(), packUomId: '', packQty: '', shortReason: '' })

/** The pack a row is counted in, when it is one of the item's (job work Part 4). */
const packOfRow = (p: PendingLine, r: BackRow) => (r.packUomId ? (p.packs ?? []).find((u) => u.uomId === r.packUomId) : undefined)

/**
 * Under Received, for an item that has packs (a box of 20): count in packs, and Received
 * fills itself in the item's own unit. The receipt keeps the pack for its print.
 */
function PackCount({ p, r, own, label, onRow }: { p: PendingLine; r: BackRow; own: string; label: string; onRow: (patch: Partial<BackRow>) => void }) {
  const pack = packOfRow(p, r)
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-pack-count>
      <span>Counted in</span>
      <select className="form-input h-7 w-auto px-1 py-0 text-xs" value={r.packUomId} onChange={(e) => onRow({ packUomId: e.target.value, packQty: '' })} aria-label={`Counted in: ${label}`}>
        <option value="">{own || 'its own unit'}</option>
        {(p.packs ?? []).map((u) => (
          <option key={u.uomId} value={u.uomId}>
            {u.symbol} of {fmt(u.factor)} {own}
          </option>
        ))}
      </select>
      {pack && (
        <>
          <input
            className="form-input h-7 w-20 px-1 py-0 text-right text-xs tabular-nums"
            inputMode="decimal"
            value={r.packQty}
            onChange={(e) => {
              const v = e.target.value
              onRow({ packQty: v, received: v.trim() === '' ? '' : String(round3(num(v) * pack.factor)) })
            }}
            aria-label={`${pack.symbol} received: ${label}`}
          />
          {num(r.packQty) > 0 && (
            <span className="text-foreground">
              = {fmt(round3(num(r.packQty) * pack.factor))} {own}
            </span>
          )}
        </>
      )}
    </div>
  )
}
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** What Receive back saved: the receipts (one per challan settled), and how much waits for inspection. */
interface Received {
  message: string
  /** One number for every receipt it made: one print, cancelled together. */
  receiveNumber: string
  receipts: Array<{ id: string; returnNumber: string; challanNumber: string; challanStatus: string }>
  toInspect: number
  stickers?: InwardRef
  /** Rolls picked from the list (their sticker torn): reprint each (docs/15 §24 B12-3). */
  reprint: Array<{ id: string; code: string }>
}

/**
 * Receive back, by job worker (docs/15 Phase 3, R20–R26): every order line
 * still out with them, and what came back on each in four boxes — Received,
 * Their challan says, Process loss, Into store. A line that makes something
 * else (fabric into cut sets) also shows Unworked back and Damaged, not
 * returned; the rest sits under More. Under each line the live check adds it
 * up the way the server will. One save may settle several challans; each gets
 * its own receipt. What comes back on an order that is inspected waits as
 * "To inspect", and the window offers to inspect it straight away.
 *
 * A challan with no order (made before orders, very old) is taken back on its
 * own form, as it always was.
 */
export function ReceiveJobWorkDialog({
  jobWorker: openedFor,
  orderId,
  challan,
  sentFrom,
  onClose,
  onSaved,
}: {
  /** Opened for a job worker (an order's page): they come picked. */
  jobWorker?: { id: string; name: string }
  /** Opened from an order's page: that order's lines come first. */
  orderId?: string
  /** Opened from a challan's row: its job worker comes picked and its lines come first. */
  challan?: ReceiveChallan
  /** The store each challan left from, by challan number: Into store starts there. */
  sentFrom?: Record<string, { id?: string; name: string }>
  onClose: () => void
  /** `stickers`: the first receipt just saved, for its sticker window. */
  onSaved: (message: string, stickers?: InwardRef) => void
}) {
  const own = openedFor ?? challan?.jobWorker ?? null
  const [workers, setWorkers] = useState<Option[]>(own ? [own] : [])
  const [stores, setStores] = useState<StoreOption[]>([])
  // Better yield allowed (Settings → Preferences → Job work): read where the rights allow, else its default.
  const [overPct, setOverPct] = useState<{ pct: number; known: boolean }>({ pct: 2, known: false })
  const [loadingLists, setLoadingLists] = useState(true)
  // Masters → Loss Reasons, active: why pieces were damaged and not returned, and who pays.
  const [reasons, setReasons] = useState<LossReason[]>([])
  useEffect(() => {
    let cancelled = false
    api
      .get<{ data: LossReason[] }>('/inventory/job-work/receipts/loss-reasons', { fresh: true })
      .then((res) => {
        if (!cancelled) setReasons(res.data)
      })
      .catch(() => {
        if (!cancelled) setReasons([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const [jobWorkerId, setJobWorkerId] = useState(own?.id ?? '')
  const [pending, setPending] = useState<PendingLine[] | null>(null)
  const [pendingFailed, setPendingFailed] = useState(false)
  const [rows, setRows] = useState<Record<string, BackRow>>({})
  const [returnDate, setReturnDate] = useState(localDay())
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const [theirChallanDate, setTheirChallanDate] = useState('')
  const [noDocument, setNoDocument] = useState(false)
  const [noDocumentReason, setNoDocumentReason] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [notes, setNotes] = useState('')

  const [saving, setSaving] = useState(false)
  /** The receive is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)
  const receivePreview = usePreviewConfirm<{ sheet: JobWorkReceivePrint; body: ReturnType<typeof receiveBody> }>()
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Received | null>(null)
  const [inspecting, setInspecting] = useState(false)
  // By sticker (docs/15 §24): the scan box, and a refusal naming stickers still open on a line it settles.
  const [scan, setScan] = useState('')
  const [scanNote, setScanNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [stillOpen, setStillOpen] = useState<{ challanLineId: string; stickers: Array<{ id: string; code: string; qty: number }> } | null>(null)
  // One id until it saves: a double click or a retry is the same receipt, made once (D11).
  const requestId = useRef(newRequestId())
  const receiver = (currentUser() as { name?: string } | null)?.name ?? 'You'

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [s, w, prefs] = await Promise.all([
          api.get<{ data: Option[] }>('/masters/suppliers?limit=200&active=true&isJobWorker=true'),
          everyStore<StoreOption>(),
          can('settings', 'view') ? api.get<{ data: Record<string, unknown> }>('/settings/preferences').catch(() => null) : null,
        ])
        if (cancelled) return
        // The job worker it was opened for stays on the list even if no longer marked one.
        setWorkers(own && !s.data.some((x) => x.id === own.id) ? [...s.data, own] : s.data)
        setStores(w.data.filter((x) => x.kind !== 'JOB_WORK' && x.kind !== 'TRANSIT'))
        const pct = Number(prefs?.data?.jobWorkOverReceiptPct)
        if (prefs && Number.isFinite(pct)) setOverPct({ pct, known: true })
      } catch {
        if (!cancelled) setError('Could not load job workers and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
    // Read once when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // What is still out with the job worker, by order line.
  useEffect(() => {
    setPending(null)
    setPendingFailed(false)
    if (!jobWorkerId) return
    let cancelled = false
    api
      .get<{ data: PendingLine[] }>(`/inventory/job-work/receipts/pending?jobWorkerId=${jobWorkerId}`, { fresh: true })
      .then((res) => {
        if (cancelled) return
        setPending(res.data)
        setRows((prev) => Object.fromEntries(res.data.map((p) => [p.orderLineId, prev[p.orderLineId] ?? emptyBack()])))
      })
      .catch((err) => {
        if (cancelled) return
        setPendingFailed(true)
        setError(apiErrorMessage(err, 'Could not load what is out with the job worker.'))
      })
    return () => {
      cancelled = true
    }
  }, [jobWorkerId])

  const workerName = workers.find((w) => w.id === jobWorkerId)?.name ?? 'the job worker'
  const fromChallan = useMemo(() => new Set(challan?.lines.map((l) => l.id) ?? []), [challan])
  const onOpened = (p: PendingLine) => p.order.id === orderId || p.challanLines.some((c) => fromChallan.has(c.id))
  // The opened order's or challan's lines first, then order by order.
  const sorted = useMemo(
    () =>
      [...(pending ?? [])].sort(
        (a, b) =>
          Number(onOpened(b)) - Number(onOpened(a)) || a.order.orderNumber.localeCompare(b.order.orderNumber) || a.inputItem.name.localeCompare(b.inputItem.name),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pending, fromChallan, orderId],
  )
  const groups = useMemo(() => {
    const m = new Map<string, { order: PendingLine['order']; lines: PendingLine[] }>()
    for (const p of sorted) {
      const g = m.get(p.order.id) ?? { order: p.order, lines: [] }
      g.lines.push(p)
      m.set(p.order.id, g)
    }
    return [...m.values()]
  }, [sorted])

  const rowOf = (p: PendingLine) => rows[p.orderLineId] ?? emptyBack()
  const setRow = (id: string, patch: Partial<BackRow>) => setRows((prev) => ({ ...prev, [id]: { ...(prev[id] ?? emptyBack()), ...patch } }))
  const converts = (p: PendingLine) => p.order.mode === 'CONVERTS'
  const inUom = (p: PendingLine) => p.inputItem.uom?.symbol ?? ''
  const outUom = (p: PendingLine) => (converts(p) ? p.outputItem : p.inputItem).uom?.symbol ?? ''
  const backName = (p: PendingLine) => (converts(p) ? p.outputItem : p.inputItem).name
  const filledRow = (r: BackRow) => [r.received, r.rejected, r.unworked, r.loss, r.damaged].some((v) => num(v) > 0) || r.st.rolls.length > 0 || r.st.byCount.on || r.st.shorts.length > 0
  /** Counted in at the gate: good and rejected together. */
  const countedIn = (r: BackRow) => round3(num(r.received) + num(r.rejected))
  /** Charged by the kg, and the pieces aren't counted in kg: what they weighed is needed. */
  const byWeight = (p: PendingLine) => p.order.rateBasis === 'PER_KG' && !/^kgs?$/i.test(outUom(p))
  /** Each code to the line it is on: still there, or closed by count earlier. */
  const scanIn = () => {
    const code = scan.trim()
    if (!code) return
    for (const p of sorted) {
      const found = findSticker(p, code)
      if (!found) continue
      const r = rowOf(p)
      if (r.st.rolls.some((x) => x.packageId === found.sticker.id)) {
        setScanNote({ ok: false, text: `${found.sticker.code} is counted already.` })
      } else {
        setRow(p.orderLineId, { st: { ...r.st, rolls: [...r.st.rolls, rollRow(found, true, converts(p))] } })
        // The line may be far down a long list: brought into view, scan box kept in reach.
        setTimeout(() => document.getElementById(`back-${p.orderLineId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50)
        setScanNote({ ok: true, text: `${found.sticker.code} on ${found.line.stickers.label} (${p.order.orderNumber})${found.sticker.wasClosed ? ': closed by count earlier, it opens again' : ''}.` })
      }
      setScan('')
      return
    }
    setScanNote({ ok: false, text: `${code} is not out with ${workerName} on a sticker.` })
  }

  /** Still out on the challan picked, or on the whole order line. */
  const outOf = (p: PendingLine, r: BackRow) => (r.challanLineId ? (p.challanLines.find((c) => c.id === r.challanLineId)?.out ?? 0) : p.pending)
  const figuresOf = (p: PendingLine, r: BackRow) =>
    settleFigures({
      mode: p.order.mode,
      yieldPerInput: p.yieldPerInput,
      pending: outOf(p, r),
      received: countedIn(r),
      unworked: converts(p) ? num(r.unworked) : 0,
      processLoss: num(r.loss),
      damagedNotReturned: num(r.damaged),
      actualUse: converts(p) && num(r.actualUse) > 0 ? num(r.actualUse) : null,
      overReceiptPct: overPct.pct,
    })

  /** Into store: the store the goods went out from, else the first general store — never a job worker's. */
  const storeOf = (p: PendingLine, r: BackRow) => {
    if (r.warehouseId) return r.warehouseId
    const cl = r.challanLineId ? p.challanLines.find((c) => c.id === r.challanLineId) : p.challanLines[0]
    const from = cl ? sentFrom?.[cl.challanNumber] : undefined
    const hit = from ? (stores.find((s) => s.id === from.id) ?? stores.find((s) => s.name === from.name)) : undefined
    return hit?.id ?? stores.find((s) => (s.kind ?? 'GENERAL') === 'GENERAL')?.id ?? stores[0]?.id ?? ''
  }

  const filled = sorted.filter((p) => filledRow(rowOf(p)))
  const legacy = Boolean(challan && pending && jobWorkerId === challan.jobWorker.id && !pending.some(onOpened) && challan.lines.some((l) => l.outstanding > 0))

  /** What stops the receive, said in words; null when it can go. */
  const problem = (): string | null => {
    if (!jobWorkerId) return 'Pick the job worker.'
    if (!pending) return `Still loading what is out with ${workerName}. Try again in a moment.`
    if (noDocument ? noDocumentReason.trim().length < 5 : !theirChallanNo.trim())
      return (noDocument ? 'Say why there is no challan — an unregistered unit with no paper. One line is enough.' : 'Type their challan number — or tick No document and say why there is none.')
    if (!filled.length) return 'Type what came back on at least one line.'
    for (const p of filled) {
      const r = rowOf(p)
      const name = `${backName(p)} on ${p.order.orderNumber}`
      if (!storeOf(p, r)) return `${name}: pick the store it comes into.`
      if (onStickers(p)) {
        const problem = stickerProblem(r.st, p, converts(p))
        if (problem) return `${name}: ${problem}`
        continue
      }
      const f = figuresOf(p, r)
      // Better yield rests on a setting not every role can read: when it is not known here, the server decides.
      if (f.problem && (f.problem.code !== 'OVER_YIELD' || overPct.known)) return `${name}: ${f.problem.message}`
      if (converts(p) && num(r.actualUse) > 0 && r.actualUseReason.trim().length < 5) return `${name}: say why the input used differs from the yield — one line is enough.`
      if (num(r.damaged) > 0 && !r.damagedReason) return `${name}: say why ${fmt(num(r.damaged))} were damaged and not returned — pick a loss reason.`
      if (num(r.rejected) > 0 && !r.rejectedReason) return `${name}: say why ${fmt(num(r.rejected))} were rejected — pick a loss reason.`
      if (byWeight(p) && countedIn(r) > 0 && !(num(r.weight) > 0)) return `${name}: this order is charged per kg — type what the pieces that came back weighed.`
      if (mixedRounds(p) && !r.challanLineId) return `${name}: it is out on a rework challan and another one. Pick which challan these came back on, under Against challan.`
    }

    return null
  }

  /** The receive as the server is sent it: by the preview, and by the save. */
  const receiveBody = () => ({
    jobWorkerId,
    returnDate: returnDate || undefined,
    theirChallanNo: noDocument ? null : theirChallanNo.trim(),
    theirChallanDate: noDocument ? null : theirChallanDate || null,
    noDocumentReason: noDocument ? noDocumentReason.trim() : null,
    vehicleNo: vehicleNo.trim() || null,
    lrNumber: lrNumber.trim() || null,
    eWayBillNo: eWayBillNo.trim() || null,
    notes: notes.trim() || null,
    lines: filled.map((p) => {
      const r = rowOf(p)
      // By sticker: the server works the quantities out from the rolls (docs/15 §24).
      if (onStickers(p)) {
        const t = stickerTotals(r.st, converts(p))
        const came = converts(p) ? t.madeInto : t.back
        return {
          orderLineId: p.orderLineId,
          receivedQty: 0,
          ...(r.their != null || came > 0 ? { theirQty: num(r.their ?? String(came)) } : {}),
          warehouseId: storeOf(p, r),
          stickers: stickerPayload(r.st, converts(p)),
        }
      }
      return {
        orderLineId: p.orderLineId,
        ...(r.challanLineId ? { challanLineId: r.challanLineId } : {}),
        receivedQty: num(r.received),
        // Their count, kept as it is: a difference is held against the job worker, never written over.
        ...(r.their != null || countedIn(r) > 0 ? { theirQty: r.their != null ? num(r.their) : countedIn(r) } : {}),
        // Counted in a pack, when Received is still what the packs make (Part 4): kept for the print.
        ...(() => {
          const pack = packOfRow(p, r)
          return pack && num(r.received) > 0 && Math.abs(round3(num(r.packQty) * pack.factor) - num(r.received)) < 0.0005 ? { uomId: pack.uomId } : {}
        })(),
        // Short in transit, and why (Part 4).
        ...(r.their != null && num(r.their) - countedIn(r) > 0.0005 && r.shortReason ? { shortReasonId: r.shortReason } : {}),
        ...(converts(p) ? { unworkedQty: num(r.unworked) } : {}),
        processLossQty: num(r.loss),
        damagedNotReturnedQty: num(r.damaged),
        damagedReasonId: num(r.damaged) > 0 ? r.damagedReason : null,
        ...(num(r.rejected) > 0 ? { rejectedQty: num(r.rejected), rejectedReasonId: r.rejectedReason } : {}),
        ...(byWeight(p) && num(r.weight) > 0 ? { weightKg: num(r.weight) } : {}),
        ...(converts(p) && num(r.actualUse) > 0 ? { actualUseQty: num(r.actualUse), actualUseReason: r.actualUseReason.trim() } : {}),
        warehouseId: storeOf(p, r),
      }
    }),
  })

  /**
   * Receive back: the form's checks, then the receive note as it will print
   * (16 Dec 2026). The server runs this very save and rolls it back to draw it
   * — nothing is kept, no stickers made — so what it would refuse is said here,
   * before any preview. Confirm & Save sends exactly what was previewed.
   */
  const attempt = async () => {
    if (saving || drawing) return
    setError(null)
    const wrong = problem()
    if (wrong) return setError(wrong)
    setDrawing(true)
    const body = receiveBody()
    try {
      const res = await api.post<{ data: JobWorkReceivePrint }>('/inventory/job-work/receipts/preview', { ...body, requestId: requestId.current })
      receivePreview.open({ sheet: res.data, body })
    } catch (err) {
      // Saved already — its answer got lost on the way back (16 Dec 2026): the save itself answers with it.
      if (err instanceof ApiError && err.code === 'ALREADY_SAVED') {
        await save(body)
        return
      }
      setError(apiErrorMessage(err))
    } finally {
      setDrawing(false)
    }
  }

  /** Receives it: `previewed`, exactly what the preview showed. */
  const save = async (previewed?: ReturnType<typeof receiveBody>) => {
    setError(null)
    const wrong = previewed ? null : problem()
    if (wrong) return setError(wrong)
    setSaving(true)
    try {
      const res = await api.post<{ message: string; data: { jobWorker: string; receiveNumber: string; receipts: Received['receipts']; flags: string[]; toInspect: number } }>('/inventory/job-work/receipts', {
        ...(previewed ?? receiveBody()),
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      // Each receipt has its stickers made; the window opens on the first, the rest wait in Ready to print.
      const first = res.data.receipts[0]
      const stickers: InwardRef | undefined = first ? { type: 'JOB_WORK_RETURN', id: first.id } : undefined
      const reprint = filled.flatMap((p) => (onStickers(p) ? rowOf(p).st.rolls.filter((x) => !x.scanned && num(x.back) > 0).map((x) => ({ id: x.packageId, code: x.code })) : []))
      if (res.data.toInspect > 0 || reprint.length) setDone({ message: res.message, receiveNumber: res.data.receiveNumber, receipts: res.data.receipts, toInspect: res.data.toInspect, stickers, reprint })
      else onSaved(res.message, stickers)
    } catch (err) {
      // A line it settles still has a sticker open there: say which, and offer the three ways out (B12-5).
      if (err instanceof ApiError && err.code === 'STICKER_STILL_OPEN' && err.data && typeof err.data === 'object') {
        const d = err.data as { challanLineId: string; stickers: Array<{ id: string; code: string; qty: number }> }
        if (d.challanLineId && Array.isArray(d.stickers)) setStillOpen({ challanLineId: d.challanLineId, stickers: d.stickers })
      }
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  // A challan from before orders: its own form, as before.
  if (legacy && challan) return <ReceiveChallanDialog challan={challan} onClose={onClose} onSaved={onSaved} />

  if (done) {
    const later = () => onSaved(done.message, done.stickers)
    if (inspecting) {
      return (
        <InspectDialog
          returnIds={done.receipts.map((r) => r.id)}
          jobWorkerId={jobWorkerId}
          onClose={later}
          onSaved={(m) => onSaved(`${done.message} ${m}`, done.stickers)}
        />
      )
    }
    const reprintLink = done.reprint.length ? `/print/packages?ids=${done.reprint.map((x) => x.id).join(',')}` : null
    return (
      <FormFrame
        icon={done.toInspect > 0 ? ClipboardCheck : Printer}
        title={done.toInspect > 0 ? 'Inspect now?' : 'Reprint the torn stickers'}
        subtitle={done.message}
        width="max-w-xl"
        primary={
          done.toInspect > 0 ? (
            <button type="button" className="btn-primary" onClick={() => setInspecting(true)}>
              <ClipboardCheck size={15} /> Inspect now
            </button>
          ) : (
            <a className="btn-primary" href={reprintLink!} target="_blank" rel="noreferrer">
              <Printer size={15} /> Reprint {done.reprint.length} {done.reprint.length === 1 ? 'sticker' : 'stickers'}
            </a>
          )
        }
        footer={
          <>
            {done.toInspect > 0 && reprintLink && (
              <a className="btn-secondary" href={reprintLink} target="_blank" rel="noreferrer">
                <Printer size={15} /> Reprint {done.reprint.length} {done.reprint.length === 1 ? 'sticker' : 'stickers'}
              </a>
            )}
            <a className="btn-secondary" href={`/print/job-work-receive/${done.receiveNumber}`} target="_blank" rel="noreferrer">
              <Printer size={15} /> Print {done.receiveNumber}
            </a>
            <button type="button" className="btn-secondary" onClick={later}>
              {done.toInspect > 0 ? 'Later' : 'Done'}
            </button>
          </>
        }
        onClose={later}
      >
        {done.toInspect > 0 && (
          <>
            <p className="text-sm text-foreground">
              {done.toInspect} {done.toInspect === 1 ? 'line waits' : 'lines wait'} in the store as <b>To inspect</b>: not used, sent or sold until inspected.
            </p>
            <p className="text-muted-foreground mt-1 text-xs">Later puts {done.toInspect === 1 ? 'it' : 'them'} on the To inspect tab of Job Work Out.</p>
          </>
        )}
        {done.reprint.length > 0 && (
          <p className={`text-sm text-foreground ${done.toInspect > 0 ? 'mt-3' : ''}`}>
            Picked from the list, not scanned: {done.reprint.map((x) => x.code).join(', ')}. Print {done.reprint.length === 1 ? 'its sticker' : 'their stickers'} again and put {done.reprint.length === 1 ? 'it' : 'them'} on the {done.reprint.length === 1 ? 'roll' : 'rolls'}.
          </p>
        )}
      </FormFrame>
    )
  }

  const saveButton = (
    <button type="button" className="btn-primary" onClick={() => void attempt()} disabled={saving || drawing || loadingLists}>
      {saving || drawing ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />}
      Receive back
    </button>
  )

  const qtyBox = (value: string, onChange: (v: string) => void, label: string, uom: string, bad = false) => (
    <div className="relative">
      <StepInput decimals className={`form-input pr-10 text-right ${bad ? 'border-red-500/60' : ''}`} value={value} onValueChange={onChange} placeholder="0" aria-label={label} />
      {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
    </div>
  )

  /** The live check under a line: what it settles, worked out as the server will. */
  const checkLine = (p: PendingLine, r: BackRow) => {
    if (!filledRow(r)) return null
    const f = figuresOf(p, r)
    if (f.problem) return <p className="mt-2 text-xs text-red-500">{f.problem.message}</p>
    let text: string
    if (!converts(p)) {
      const parts = [`${fmt(num(r.received))} received`, num(r.rejected) > 0 && `${fmt(num(r.rejected))} rejected`, num(r.loss) > 0 && `${fmt(num(r.loss))} process loss`, num(r.damaged) > 0 && `${fmt(num(r.damaged))} damaged`].filter(Boolean)
      text = `Settled ${fmt(f.settled)} = ${parts.join(' + ')} ✓`
    } else {
      const used = `${fmt(f.inputUsed)} ${inUom(p)} (${num(r.actualUse) > 0 ? 'typed' : `${fmt(num(r.received))} ÷ ${fmt(p.yieldPerInput)}`})`
      const rest = [num(r.unworked) > 0 && `${fmt(num(r.unworked))} unworked`, num(r.loss) > 0 && `${fmt(num(r.loss))} loss`, f.damagedInput > 0 && `${fmt(f.damagedInput)} damaged`].filter(Boolean)
      text = `Uses ${[used, ...rest].join(' + ')} = ${fmt(f.settled)} ✓`
    }
    const left = round3(outOf(p, r) - f.settled)
    return (
      <p className="mt-2 text-xs tabular-nums text-emerald-600">
        {text}
        <span className="text-muted-foreground">
          {' '}
          · {fmt(left)} {inUom(p)} still out after this
        </span>
        {f.betterYield && <span className="text-amber-600"> · better yield</span>}
      </p>
    )
  }

  /** Their challan's count against ours: the difference is held against the job worker. */
  const transitNote = (p: PendingLine, r: BackRow) => {
    if (r.their == null) return null
    const theirs = num(r.their)
    const ours = countedIn(r)
    if (Math.abs(theirs - ours) <= 0.0005) return null
    return (
      <p className="text-muted-foreground mt-1 text-xs">
        {theirs > ours ? 'Short' : 'Excess'} in transit: their challan says {fmt(theirs)}, {fmt(ours)} counted — held against {workerName}.
      </p>
    )
  }

  return (
    <FormFrame
      icon={Undo2}
      title="Receive back"
      subtitle="What came back from a job worker, against what is still out with them. Type what you counted; their challan's count stays as they wrote it. Lines left empty are not touched."
      width="max-w-6xl"
      primary={saveButton}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={pending ? `${filled.length} of ${pending.length} ${pending.length === 1 ? 'line' : 'lines'} being received` : undefined}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Factory} title="Receipt">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <Req>Job worker</Req>
            <SmartSelect
              className="form-input"
              value={jobWorkerId}
              onChange={(e) => setJobWorkerId(e.target.value)}
              disabled={loadingLists && !own}
              autoFocus={!own}
              aria-label="Job worker"
            >
              <option value="">{loadingLists ? 'Loading...' : 'Choose a job worker...'}</option>
              {workers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block min-w-0">
            <span className="form-label">Receipt date</span>
            <input type="date" className="form-input" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
          </label>
          <div className="block min-w-0">
            <span className="form-label">Received by</span>
            <span className={shownCls}>{receiver}</span>
          </div>
          <label className="block min-w-0">
            <span className="form-label">Note</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything worth remembering" />
          </label>
        </div>
      </Section>

      <Section icon={FileText} title="Their paperwork">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          {noDocument ? (
            <label className="block min-w-0 sm:col-span-2">
              <Req>Why there is no challan</Req>
              <input
                className="form-input placeholder:text-muted-foreground/60"
                value={noDocumentReason}
                onChange={(e) => setNoDocumentReason(e.target.value)}
                placeholder="Unregistered unit, gives no paper"
                autoFocus
              />
            </label>
          ) : (
            <>
              <label className="block min-w-0">
                <Req>Their challan no.</Req>
                <input
                  className="form-input placeholder:text-muted-foreground/60"
                  value={theirChallanNo}
                  onChange={(e) => setTheirChallanNo(e.target.value)}
                  placeholder="As on their paperwork"
                  autoFocus={Boolean(own)}
                />
              </label>
              <label className="block min-w-0">
                <span className="form-label">Their challan date</span>
                <input type="date" className="form-input" value={theirChallanDate} onChange={(e) => setTheirChallanDate(e.target.value)} />
              </label>
            </>
          )}
          <label className="flex min-w-0 items-center gap-2 self-end pb-2 text-sm text-foreground">
            <input type="checkbox" checked={noDocument} onChange={(e) => setNoDocument(e.target.checked)} />
            No document — an unregistered unit
          </label>
          <span className="hidden lg:block" />
          <label className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <input className="form-input placeholder:text-muted-foreground/60" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} placeholder="e.g. MH04AB1234" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Their e-way bill no.</span>
            <input className="form-input" value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} placeholder="When they needed one" />
          </label>
        </div>
      </Section>

      <Section icon={Boxes} title="What came back">
        {!jobWorkerId ? (
          <p className="text-muted-foreground text-sm">Pick the job worker: what is still out with them is listed here.</p>
        ) : !pending ? (
          <p className="text-muted-foreground text-sm">{pendingFailed ? `Could not load what is out with ${workerName}. Close the window and open it again.` : `Loading what is out with ${workerName}...`}</p>
        ) : pending.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing is out with {workerName} on a job work order.</p>
        ) : (
          <div className="space-y-4">
            {sorted.some(onStickers) && <ScanBox value={scan} onChange={setScan} onScan={scanIn} note={scanNote} />}
            {groups.map((g) => (
              <div key={g.order.id}>
                <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className="font-mono font-semibold text-teal-400">{g.order.orderNumber}</span>
                  <span className="text-foreground">{g.order.process ?? 'No process'}</span>
                  {g.order.inspectionRequired && <span className="badge-warning">Inspected — waits as To inspect</span>}
                  {g.order.lossNormPct > 0 && <span className="text-muted-foreground">· process loss allowed {fmt(g.order.lossNormPct)}%</span>}
                </div>
                <div className="space-y-2">
                  {g.lines.map((p) => {
                    const r = rowOf(p)
                    const conv = converts(p)
                    const f = filledRow(r) ? figuresOf(p, r) : null
                    const bad = Boolean(f?.problem)
                    const mixed = mixedRounds(p)
                    const hiddenSet = !r.more && ((!conv && num(r.damaged) > 0) || num(r.rejected) > 0 || num(r.actualUse) > 0 || (!mixed && Boolean(r.challanLineId)))
                    // Rejecting here only where nothing is inspected after: an inspected order rejects at inspection.
                    const rejectedBox = !p.order.inspectionRequired && (
                      <div className="block min-w-0">
                        <label className="block min-w-0">
                          <span className="form-label">Rejected</span>
                          {qtyBox(r.rejected, (v) => setRow(p.orderLineId, { rejected: v }), `Rejected: ${backName(p)}`, outUom(p))}
                        </label>
                        {num(r.rejected) > 0 && (
                          <div className="mt-1.5">
                            <ReasonSelect reasons={reasons} kind={p.kind} value={r.rejectedReason} onChange={(v) => setRow(p.orderLineId, { rejectedReason: v })} label={`Why ${backName(p)} was rejected`} />
                            <span className="text-muted-foreground mt-1 block text-[11px]">Kept apart in the store; counted in, not good.</span>
                          </div>
                        )}
                      </div>
                    )
                    const challanPick = (
                      <label className="block min-w-0">
                        {mixed ? <Req>Against challan</Req> : <span className="form-label">Against challan</span>}
                        <SmartSelect
                          className={`form-input ${mixed && !r.challanLineId ? 'border-amber-500/60' : ''}`}
                          value={r.challanLineId}
                          onChange={(e) => setRow(p.orderLineId, { challanLineId: e.target.value })}
                          aria-label={`Against challan: ${backName(p)}`}
                        >
                          <option value="" data-sub={mixed ? 'Rework and first-time goods are kept apart' : 'The oldest challan is settled first'}>
                            {mixed ? 'Pick the challan…' : 'Oldest first'}
                          </option>
                          {p.challanLines.map((c) => (
                            <option key={c.id} value={c.id} data-sub={`${dmy(c.challanDate)} · ${fmt(c.out)} ${inUom(p)} out`}>
                              {c.purpose === 'REWORK' ? `${c.challanNumber} — rework round ${c.reworkRound}` : c.challanNumber}
                            </option>
                          ))}
                        </SmartSelect>
                        {mixed && <span className="mt-1 block text-[11px] leading-snug text-amber-600">Out on a rework challan too: say which these are</span>}
                      </label>
                    )
                    const damagedBox = (
                      <div className="block min-w-0">
                        <label className="block min-w-0">
                          <span className="form-label">Damaged, not returned</span>
                          {qtyBox(r.damaged, (v) => setRow(p.orderLineId, { damaged: v }), `Damaged, not returned: ${backName(p)}`, outUom(p))}
                        </label>
                        {num(r.damaged) > 0 && (
                          <div className="mt-1.5">
                            <ReasonSelect
                              reasons={reasons}
                              kind={p.kind}
                              value={r.damagedReason}
                              onChange={(v) => setRow(p.orderLineId, { damagedReason: v })}
                              label={`Why ${backName(p)} was damaged and not returned`}
                            />
                          </div>
                        )}
                      </div>
                    )
                    return (
                      <div key={p.orderLineId} id={`back-${p.orderLineId}`} className={`rounded-lg border p-3 ${bad ? 'border-red-500/40' : 'border-border'}`}>
                        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                          <div className="min-w-0 text-sm">
                            <span className="font-medium text-foreground">{itemLabel(p.inputItem)}</span>
                            {conv ? (
                              <span className="text-foreground"> → {itemLabel(p.outputItem)}</span>
                            ) : (
                              <span className="text-muted-foreground"> · comes back as itself</span>
                            )}
                            <span className="text-muted-foreground"> · {p.whose}</span>
                            {onOpened(p) && challan && <span className="badge-info ml-2">on {challan.challanNumber}</span>}
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right text-xs tabular-nums">
                              <span className="text-muted-foreground">Still out </span>
                              <span className="font-semibold text-amber-500">
                                {fmt(p.pending)} {inUom(p)}
                              </span>
                              {conv && (
                                <div className="text-muted-foreground text-[11px]">
                                  makes about {fmt(p.expectedBack)} {outUom(p)}
                                </div>
                              )}
                            </div>
                            {!onStickers(p) && (
                            <button
                              type="button"
                              className="btn-ghost h-7 px-2 text-xs"
                              onClick={() => setRow(p.orderLineId, { more: !r.more })}
                              aria-expanded={r.more}
                              title={hiddenSet ? 'Something is filled in under More' : undefined}
                            >
                              More{hiddenSet ? ' •' : ''} {r.more ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                            </button>
                            )}
                          </div>
                        </div>

                        {onStickers(p) ? (
                          <StickerLineBody
                            p={p}
                            r={r}
                            conv={conv}
                            stores={stores}
                            loadingLists={loadingLists}
                            storeId={storeOf(p, r)}
                            reasons={reasons}
                            workerName={workerName}
                            inUom={inUom(p)}
                            outUom={outUom(p)}
                            onRow={(patch) => setRow(p.orderLineId, patch)}
                            stillOpen={stillOpen && p.challanLines.some((c) => c.id === stillOpen.challanLineId) ? stillOpen.stickers : null}
                            onStillOpenDone={() => setStillOpen(null)}
                          />
                        ) : (
                        <>
                        <div className={`mt-2 grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 ${conv ? 'lg:grid-cols-6' : 'lg:grid-cols-4'}`}>
                          <div className="block min-w-0">
                            <label className="block min-w-0">
                              <span className="form-label">Received</span>
                              {qtyBox(
                                r.received,
                                (v) => {
                                  // Typed in the item's own unit while counting in packs: the packs follow it.
                                  const pack = packOfRow(p, r)
                                  setRow(p.orderLineId, { received: v, ...(pack ? { packQty: v.trim() === '' ? '' : String(round3(num(v) / pack.factor)) } : {}) })
                                },
                                `Received: ${backName(p)}`,
                                outUom(p),
                                bad,
                              )}
                            </label>
                            {(p.packs?.length ?? 0) > 0 && <PackCount p={p} r={r} own={outUom(p)} label={backName(p)} onRow={(patch) => setRow(p.orderLineId, patch)} />}
                          </div>
                          <div className="block min-w-0">
                            <label className="block min-w-0">
                              <span className="form-label">Their challan says</span>
                              {qtyBox(r.their ?? (num(r.rejected) > 0 ? String(countedIn(r)) : r.received), (v) => setRow(p.orderLineId, { their: v }), `Their challan says: ${backName(p)}`, outUom(p))}
                            </label>
                            {r.their != null && (
                              <button type="button" className="btn-ghost h-6 w-full justify-end px-0 text-[11px]" onClick={() => setRow(p.orderLineId, { their: null, shortReason: '' })}>
                                Same as received
                              </button>
                            )}
                            {r.their != null && num(r.their) - countedIn(r) > 0.0005 && (
                              <div className="mt-1" title="Short in transit: still held against the job worker. Say why, if you know.">
                                <ReasonSelect reasons={reasons} kind={p.kind} value={r.shortReason} onChange={(v) => setRow(p.orderLineId, { shortReason: v })} label={`Why short: ${backName(p)}`} />
                              </div>
                            )}
                          </div>
                          <label className="block min-w-0">
                            <span className="form-label">Process loss</span>
                            {qtyBox(r.loss, (v) => setRow(p.orderLineId, { loss: v }), `Process loss: ${p.inputItem.name}`, inUom(p))}
                          </label>
                          <label className="block min-w-0">
                            <span className="form-label">Into store</span>
                            <SmartSelect
                              className="form-input"
                              value={storeOf(p, r)}
                              onChange={(e) => setRow(p.orderLineId, { warehouseId: e.target.value })}
                              disabled={loadingLists}
                              aria-label={`Into store: ${backName(p)}`}
                            >
                              <option value="">{loadingLists ? 'Loading...' : 'Choose a store...'}</option>
                              {stores.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                            </SmartSelect>
                          </label>
                          {conv && (
                            <>
                              <label className="block min-w-0">
                                <span className="form-label">Unworked back</span>
                                {qtyBox(r.unworked, (v) => setRow(p.orderLineId, { unworked: v }), `Unworked back: ${p.inputItem.name}`, inUom(p))}
                              </label>
                            </>
                          )}
                          {byWeight(p) && (
                            <label className="block min-w-0">
                              {countedIn(r) > 0 ? <Req>Weight</Req> : <span className="form-label">Weight</span>}
                              {qtyBox(r.weight, (v) => setRow(p.orderLineId, { weight: v }), `Weight: ${backName(p)}`, 'kg', countedIn(r) > 0 && !(num(r.weight) > 0))}
                              <span className="text-muted-foreground mt-1 block text-[11px]">Charged per kg: what came back weighed</span>
                            </label>
                          )}
                          {mixed && challanPick}
                        </div>

                        {r.more && (
                          <div className="mt-2 grid grid-cols-1 gap-x-3 gap-y-2 border-t border-border/60 pt-2 sm:grid-cols-2 lg:grid-cols-4">
                            {rejectedBox}
                            {damagedBox}
                            {conv && (
                              <>
                                <label className="block min-w-0">
                                  <span className="form-label">Input actually used</span>
                                  {qtyBox(r.actualUse, (v) => setRow(p.orderLineId, { actualUse: v }), `Input actually used: ${p.inputItem.name}`, inUom(p))}
                                  <span className="text-muted-foreground mt-1 block text-[11px]">Empty: worked out from the yield</span>
                                </label>
                                <label className="block min-w-0">
                                  {num(r.actualUse) > 0 ? <Req>Why</Req> : <span className="form-label">Why</span>}
                                  <input
                                    className={`form-input ${num(r.actualUse) > 0 && r.actualUseReason.trim().length < 5 ? 'border-amber-500/60' : ''}`}
                                    value={r.actualUseReason}
                                    onChange={(e) => setRow(p.orderLineId, { actualUseReason: e.target.value })}
                                    placeholder="Weighed at the gate"
                                    disabled={!(num(r.actualUse) > 0)}
                                  />
                                </label>
                              </>
                            )}
                            {!mixed && challanPick}
                          </div>
                        )}

                        {checkLine(p, r)}
                        {transitNote(p, r)}
                        </>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
      <PreviewConfirmDialog
        preview={receivePreview}
        docName="Receive Note"
        docType="JWB"
        actionNote="Receives the goods back into the store; its numbers are given when you save."
        onConfirm={(a) => save(a.body)}
      >
        {(_header, a) => <JobWorkReceiveDocument data={a.sheet} />}
      </PreviewConfirmDialog>
    </FormFrame>
  )
}

/**
 * One order line on Receive back that went out on stickers (docs/15 §24): their
 * challan's count and the store it comes into, the sticker table, and what the
 * stickers add up to.
 */
function StickerLineBody({
  p,
  r,
  conv,
  stores,
  loadingLists,
  storeId,
  reasons,
  workerName,
  inUom,
  outUom,
  onRow,
  stillOpen,
  onStillOpenDone,
}: {
  p: PendingLine
  r: BackRow
  conv: boolean
  stores: StoreOption[]
  loadingLists: boolean
  storeId: string
  reasons: LossReason[]
  workerName: string
  inUom: string
  outUom: string
  onRow: (patch: Partial<BackRow>) => void
  stillOpen: Array<{ id: string; code: string; qty: number }> | null
  onStillOpenDone: () => void
}) {
  const t = stickerTotals(r.st, conv)
  const came = conv ? t.madeInto : t.back
  const name = (conv ? p.outputItem : p.inputItem).name
  const parts = [
    !conv && t.back > 0 && `${fmt(t.back)} ${inUom} back processed`,
    conv && t.madeInto > 0 && `${fmt(t.madeInto)} ${outUom} made from ${fmt(t.used)} ${inUom}`,
    t.unused > 0 && `${fmt(t.unused)} ${inUom} back unused`,
    t.byCount > 0 && `${fmt(t.byCount)} of it by count`,
    t.loss > 0 && `${fmt(t.loss)} ${inUom} process loss`,
    t.damaged > 0 && `${fmt(t.damaged)} ${inUom} damaged there`,
    t.short > 0 && `${fmt(t.short)} ${inUom} short, held against ${workerName}`,
  ].filter(Boolean)
  return (
    <div className="mt-2 space-y-2.5">
      <div className="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="block min-w-0">
          <span className="form-label">Their challan says</span>
          <div className="relative">
            <StepInput decimals className="form-input pr-10 text-right" value={r.their ?? (came > 0 ? String(came) : '')} onValueChange={(v) => onRow({ their: v })} placeholder="0" aria-label={`Their challan says: ${name}`} />
            <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{conv ? outUom : inUom}</span>
          </div>
          {r.their != null && (
            <button type="button" className="btn-ghost h-6 w-full justify-end px-0 text-[11px]" onClick={() => onRow({ their: null })}>
              Same as counted
            </button>
          )}
        </label>
        <label className="block min-w-0">
          <span className="form-label">Into store</span>
          <SmartSelect className="form-input" value={storeId} onChange={(e) => onRow({ warehouseId: e.target.value })} disabled={loadingLists} aria-label={`Into store: ${name}`}>
            <option value="">{loadingLists ? 'Loading...' : 'Choose a store...'}</option>
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SmartSelect>
        </label>
      </div>
      <StickersBackBlock
        p={p}
        st={r.st}
        onChange={(st) => onRow({ st })}
        reasons={reasons}
        workerName={workerName}
        converts={conv}
        inUom={inUom}
        outUom={outUom}
        stillOpen={stillOpen}
        onStillOpenDone={onStillOpenDone}
      />
      {parts.length > 0 && <p className="text-xs tabular-nums text-emerald-600">{parts.join(' · ')}</p>}
      {r.their != null && Math.abs(num(r.their) - came) > 0.0005 && (
        <p className="text-muted-foreground text-xs">
          {num(r.their) > came ? 'Short' : 'Excess'} in transit: their challan says {fmt(num(r.their))}, {fmt(came)} counted — held against {workerName}.
        </p>
      )}
    </div>
  )
}

interface ReturnEntry {
  consumed: string
  itemId: string
  received: string
  /** Came back but not passed: into the store held, apart from the good. */
  rejected: string
  damaged: string
  wasted: string
  warehouseId: string
}

/** Good + rejected + damaged + wasted against what is being settled, when the same thing came back. */
const balanceOf = (e: ReturnEntry | undefined, sentItemId: string) => {
  if (!e || e.itemId !== sentItemId || num(e.consumed) <= 0) return null
  const accounted = Math.round((num(e.received) + num(e.rejected) + num(e.damaged) + num(e.wasted)) * 1000) / 1000
  return { accounted, ok: Math.abs(accounted - num(e.consumed)) < 1e-9 }
}

/**
 * The old per-challan form, kept for a challan made before job work orders:
 * Receive back works by order line, and such a challan has none.
 */
function ReceiveChallanDialog({
  challan,
  onClose,
  onSaved,
}: {
  challan: ReceiveChallan
  onClose: () => void
  /** `stickers`: the return just saved, for its sticker window. */
  onSaved: (message: string, stickers?: InwardRef) => void
}) {
  const [items, setItems] = useState<ItemOption[]>([])
  const [warehouses, setWarehouses] = useState<Option[]>([])
  /** A line's starting values: all that is still out comes back good, into the store it left. */
  const startOf = (l: ChallanLine): ReturnEntry => ({
    consumed: l.outstanding > 0 ? String(l.outstanding) : '',
    itemId: l.item.id,
    received: l.outstanding > 0 ? String(l.outstanding) : '',
    rejected: '',
    damaged: '',
    wasted: '',
    warehouseId: challan.fromWarehouse.id,
  })
  // Filled the moment the form opens, from the challan itself (1 Dec 2026). They used to be filled
  // only once the item and store lists had loaded, which wiped out anything typed in that moment.
  const [entries, setEntries] = useState<Record<string, ReturnEntry>>(() => Object.fromEntries(challan.lines.map((l) => [l.id, startOf(l)])))
  // A line new to the challan gets its starting values; a line already there keeps what was typed.
  useEffect(() => {
    setEntries((prev) => Object.fromEntries(challan.lines.map((l) => [l.id, prev[l.id] ?? startOf(l)])))
    // startOf reads only the challan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challan])
  const [theirChallanNo, setTheirChallanNo] = useState('')
  const [theirChallanDate, setTheirChallanDate] = useState('')
  const [returnDate, setReturnDate] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [notes, setNotes] = useState('')
  const [loadingLists, setLoadingLists] = useState(true)
  const [saving, setSaving] = useState(false)
  /** The receipt is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)
  const receivePreview = usePreviewConfirm<{ sheet: JobWorkReceivePrint; body: ReturnType<typeof returnBody> }>()
  const [error, setError] = useState<string | null>(null)
  // A double click or a retry is the same return, saved once.
  const requestId = useRef(newRequestId())

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [i, w] = await Promise.all([
          everyItem<ItemOption>({ active: true, sort: 'name', order: 'asc' }),
          everyStore<Option>(),
        ])
        if (cancelled) return
        // The items sent are always offered, even if one has since been switched off.
        const sent = challan.lines.map((l) => l.item).filter((s) => !i.some((x) => x.id === s.id))
        setItems([...sent, ...i.filter((it) => !isExpenseItem(it))])
        setWarehouses(w.data)
        // The quantities are not touched here: they were filled when the form opened, and may have been changed since.
      } catch {
        if (!cancelled) setError('Could not load items and stores.')
      } finally {
        if (!cancelled) setLoadingLists(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [challan])

  const setEntry = (id: string, patch: Partial<ReturnEntry>) => setEntries((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))

  const settling = challan.lines.filter((l) => num(entries[l.id]?.consumed ?? '') > 0)

  /** The lines being received: those with something settled on them. */
  const receiving = () => challan.lines.map((l) => ({ line: l, e: entries[l.id] })).filter(({ e }) => e && num(e.consumed) > 0)

  /** What stops the receipt, said in words; null when it can go. */
  const problem = (): string | null => {
    const lines = receiving()

    if (lines.length === 0) return 'Enter what came back on at least one line.'
    if (lines.some(({ e }) => !e.warehouseId)) return 'Every line needs a store to go into.'
    const over = lines.find(({ line, e }) => num(e.consumed) > line.outstanding + 1e-9)
    if (over) return `Only ${fmt(over.line.outstanding)} ${over.line.item.uom?.symbol ?? ''} of ${named(over.line.item)} is still out.`
    const unbalanced = lines.find(({ line, e }) => balanceOf(e, line.item.id)?.ok === false)
    if (unbalanced) {
      const e = unbalanced.e
      return (
        `${named(unbalanced.line.item)}: ${fmt(num(e.received))} good + ${fmt(num(e.rejected))} rejected + ${fmt(num(e.damaged))} damaged + ${fmt(num(e.wasted))} wasted has to come to the ${fmt(num(e.consumed))} being settled.`
      )
    }

    return null
  }

  /** The receipt as the server is sent it: by the preview, and by the save. */
  const returnBody = () => {
    const lines = receiving()
    return {
      theirChallanNo: theirChallanNo || null,
      theirChallanDate: theirChallanDate || null,
      ...(returnDate ? { returnDate } : {}),
      vehicleNo: vehicleNo.trim() || null,
      lrNumber: lrNumber.trim() || null,
      eWayBillNo: eWayBillNo.trim() || null,
      notes: notes || null,
      lines: lines.map(({ line, e }) => ({
        challanLineId: line.id,
        consumedQty: num(e.consumed),
        itemId: e.itemId,
        receivedQty: num(e.received),
        rejectedQty: num(e.rejected),
        damagedQty: num(e.damaged),
        wastedQty: num(e.wasted),
        warehouseId: e.warehouseId,
      })),
    }
  }

  /**
   * Receive back on one challan: the form's checks, then the receipt as it
   * will print (16 Dec 2026), drawn by the server running this very save and
   * rolling it back. Confirm & Save sends exactly what was previewed.
   */
  const attempt = async () => {
    if (saving || drawing) return
    setError(null)
    const wrong = problem()
    if (wrong) return setError(wrong)
    setDrawing(true)
    const body = returnBody()
    try {
      const res = await api.post<{ data: JobWorkReceivePrint }>(`/inventory/job-work/${challan.id}/returns/preview`, { ...body, requestId: requestId.current })
      receivePreview.open({ sheet: res.data, body })
    } catch (err) {
      // Saved already — its answer got lost on the way back (16 Dec 2026): the save itself answers with it.
      if (err instanceof ApiError && err.code === 'ALREADY_SAVED') {
        await save(body)
        return
      }
      setError(apiErrorMessage(err))
    } finally {
      setDrawing(false)
    }
  }

  /** Receives it: `previewed`, exactly what the preview showed. */
  const save = async (previewed?: ReturnType<typeof returnBody>) => {
    setError(null)
    const wrong = previewed ? null : problem()
    if (wrong) return setError(wrong)
    setSaving(true)
    try {
      const res = await api.post<{ message?: string; data: { challanNumber: string }; returnId?: string }>(`/inventory/job-work/${challan.id}/returns`, {
        ...(previewed ?? returnBody()),
        requestId: requestId.current,
      })
      requestId.current = newRequestId()
      onSaved(res.message ?? 'Return saved.', res.returnId ? { type: 'JOB_WORK_RETURN', id: res.returnId } : undefined)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const takeButton = (
    <button type="button" className="btn-primary" onClick={() => void attempt()} disabled={saving || drawing || loadingLists}>
      {saving || drawing ? <Loader2 size={15} className="animate-spin" /> : <Undo2 size={15} />}
      Receive back
    </button>
  )

  const qtyInput = (value: string, onChange: (v: string) => void, label: string, uom: string, disabled: boolean, bad = false) => (
    <div className="relative">
      <StepInput
        decimals
        className={`form-input h-9 pr-10 text-right ${bad ? 'border-red-500/60' : ''}`}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        placeholder="0"
        aria-label={label}
      />
      {uom && <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{uom}</span>}
    </div>
  )

  return (
    <FormFrame
      icon={Undo2}
      title={`Receive back ${challan.challanNumber}`}
      subtitle={`${challan.process} at ${challan.jobWorker.name} — from before job work orders, so it is taken back on its own. Good, rejected, damaged and wasted must add up to what is being settled. Rejected goods come in held, apart from the good ones. Damaged pieces can be charged to the unit on a debit note. If the unit made something different from what went out, change the item here.`}
      width="max-w-6xl"
      primary={takeButton}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={`${settling.length} of ${challan.lines.length} ${challan.lines.length === 1 ? 'line' : 'lines'} being settled.`}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={FileText} title="Their paperwork">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
          <label className="block min-w-0">
            <span className="form-label">Their challan no.</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={theirChallanNo}
              onChange={(e) => setTheirChallanNo(e.target.value)}
              placeholder="As on their paperwork"
              autoFocus
            />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Their challan date</span>
            <input type="date" className="form-input" value={theirChallanDate} onChange={(e) => setTheirChallanDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Came back on</span>
            <input type="date" className="form-input" value={returnDate} onChange={(e) => setReturnDate(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <input className="form-input" value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">E-way bill no.</span>
            <input className="form-input" value={eWayBillNo} onChange={(e) => setEWayBillNo(e.target.value)} />
          </label>
          <label className="block min-w-0 sm:col-span-3 lg:col-span-6">
            <span className="form-label">Note</span>
            <input
              className="form-input placeholder:text-muted-foreground/60"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything worth remembering about this lot"
            />
          </label>
        </div>
      </Section>

      <Section icon={Boxes} title="Items">
        <div className="-mx-4 -mb-3.5 -mt-3 overflow-x-auto">
          <table className="data-table w-full [&>tbody>tr>td]:px-3 [&>thead>tr>th]:px-3">
            <thead>
              <tr>
                <th style={{ width: 36 }}>#</th>
                <th>Sent</th>
                <th className="text-right">Still out</th>
                <th className="text-right">Settling</th>
                <th>Came back as</th>
                <th className="text-right">Good back</th>
                <th className="text-right">Rejected</th>
                <th className="text-right">Damaged</th>
                <th className="text-right">Wasted</th>
                <th>Into store</th>
              </tr>
            </thead>
            <tbody data-grid>
              {challan.lines.map((l, i) => {
                const e = entries[l.id]
                const done = l.outstanding <= 0
                const sentUom = l.item.uom?.symbol ?? ''
                const backUom = items.find((x) => x.id === e?.itemId)?.uom?.symbol ?? sentUom
                return (
                  <tr key={l.id} data-grid-row className={done ? 'opacity-60' : undefined}>
                    <td className="text-muted-foreground text-xs tabular-nums">{i + 1}</td>
                    <td className="min-w-[180px]">
                      <div className="text-sm font-medium text-foreground">{l.item.name}</div>
                      {itemShade(l.item) && <div className="text-muted-foreground text-xs">{itemShade(l.item)}</div>}
                      <div className="text-muted-foreground text-[11px]">
                        {fmt(Number(l.qty))} {sentUom} sent
                      </div>
                    </td>
                    <td className="whitespace-nowrap text-right text-sm tabular-nums">
                      {done ? (
                        <span className="badge-success">all back</span>
                      ) : (
                        <span className="font-medium text-amber-500">
                          {fmt(l.outstanding)} {sentUom}
                        </span>
                      )}
                    </td>
                    <td className="min-w-[120px]">
                      {qtyInput(
                        e?.consumed ?? '',
                        (v) => setEntry(l.id, { consumed: v }),
                        `Quantity of ${l.item.name} being settled`,
                        sentUom,
                        done,
                        num(e?.consumed ?? '') > l.outstanding + 1e-9,
                      )}
                    </td>
                    <td className="min-w-[200px]">
                      <SmartSelect
                        className="form-input h-9"
                        value={e?.itemId ?? ''}
                        onChange={(ev) => setEntry(l.id, { itemId: ev.target.value })}
                        disabled={done || loadingLists}
                        aria-label={`What came back for ${l.item.name}`}
                      >
                        {items.map((it) => (
                          <option key={it.id} value={it.id} data-sub={itemShade(it) || undefined}>
                            {it.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                    <td className="min-w-[120px]">
                      {qtyInput(e?.received ?? '', (v) => setEntry(l.id, { received: v }), `Good quantity back for ${l.item.name}`, backUom, done, balanceOf(e, l.item.id)?.ok === false)}
                      {balanceOf(e, l.item.id)?.ok === false && (
                        <p className="mt-1 text-right text-[11px] text-red-500">
                          adds up to {fmt(balanceOf(e, l.item.id)!.accounted)}, not {fmt(num(e!.consumed))}
                        </p>
                      )}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.rejected ?? '', (v) => setEntry(l.id, { rejected: v }), `Came back rejected for ${l.item.name}`, backUom, done)}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.damaged ?? '', (v) => setEntry(l.id, { damaged: v }), `Damaged at the unit for ${l.item.name}`, backUom, done)}
                    </td>
                    <td className="min-w-[110px]">
                      {qtyInput(e?.wasted ?? '', (v) => setEntry(l.id, { wasted: v }), `Wasted for ${l.item.name}`, sentUom, done)}
                    </td>
                    <td className="min-w-[160px]">
                      <SmartSelect
                        className="form-input h-9"
                        value={e?.warehouseId ?? ''}
                        onChange={(ev) => setEntry(l.id, { warehouseId: ev.target.value })}
                        disabled={done || loadingLists}
                        aria-label={`Store for ${l.item.name}`}
                      >
                        <option value="">Choose a store...</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </SmartSelect>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </Section>
      <PreviewConfirmDialog
        preview={receivePreview}
        docName="Receive Note"
        docType="JWB"
        actionNote="Receives the goods back into the store; its number is given when you save."
        onConfirm={(a) => save(a.body)}
      >
        {(_header, a) => <JobWorkReceiveDocument data={a.sheet} />}
      </PreviewConfirmDialog>
    </FormFrame>
  )
}
