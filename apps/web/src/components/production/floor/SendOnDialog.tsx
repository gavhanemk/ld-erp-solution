'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, Boxes, Factory, Loader2, MapPin, Printer, Send, Truck } from 'lucide-react'
import { bundleTail } from '@ld-erp/shared'
import { api, ApiError, can, masterResource, type Paginated } from '@/lib/api'
import { fetchEveryPage } from '@/lib/export'
import { FormFrame } from '@/components/ui/FormFrame'
import { ProblemNote, useSaveAttempt } from './saveAttempt'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { allScanned, BundleQtyTable, capturedNow, overRows, type BundleRow, type QtyValues } from './BundleQtyTable'
import { joinFor, moveFigures, SizeChangePanel, SizeMoveLines, SizeTable, useSizeMoves, type JoinOpt, type MoveFrom, type SizeMove } from './SizeMoves'
import { ContractorField } from './FloorPicks'
import { addedHowFor, useAddedHow, type UnavailableBundle } from './BundlePicker'
import { EmployeeField } from './EmployeeField'
import { MaterialGate, materialRoom, SendMaterialWarning, useMaterial } from './StageMaterial'
import { ProcessFieldsForm } from './ProcessFieldsForm'
import { bundleRows, sendsFromHand } from './useFlow'
import { newClientKey, pcs, type Flow } from './types'
import { fieldData, fieldProblem, fieldsAt, type FieldValues } from '@/lib/processFields'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'
import { ProcessTransferDocument, type ProcessTransferPrint } from '@/components/print/docs/ProcessTransferDocument'
import { WORKER_PROCESSES_URL, workerRateWords, type WorkerProcess } from '@/components/inventory/jobWorkOrders/orderTypes'

/**
 * The process transfer: bundles from one step sent on to the next step of the
 * order's route. Nobody picks where they go — the route's order decides, so no
 * stage is passed by; the form says plainly where they are going and who takes
 * them there. The receiving desk counts them in. To an outside unit it goes on
 * the step's job work order (made the first time, at the rate card's rate) as a
 * job-work challan carrying a value per piece, and the unit holds the pieces
 * until they come back.
 */

/** Where pieces at a step go next, with how many of each bundle. */
interface Destination {
  stepId: string
  name: string
  last: boolean
  next: boolean
  caps: Record<string, number>
  missing: Record<string, string[]>
}

interface Unit {
  id: string
  name: string
  departmentId: string
  type: 'IN_HOUSE' | 'JOB_WORK'
  supplierId: string | null
}
interface Supplier {
  id: string
  name: string
}

/**
 * What a send to a unit goes at: the order it joins, its rate (from the card),
 * and the challan's value per piece — from the BOM, or, with no approved BOM,
 * typed and approved by someone else before the pieces go (`asked`).
 */
interface Terms {
  order: { id: string; orderNumber: string; stitchesPerPiece?: number | null } | null
  rate: { rate: number | null; basis: string; source: string | null } | null
  /** What Send out's e-way check is asked with, beside the value: the unit's store and the goods. */
  eWay?: { toWarehouseId: string | null; itemIds: string[] } | null
  value: { perPiece: number; source: string } | null
  asked: { id: string; perPiece: number; note: string | null; askedBy: string; mine: boolean; approved: boolean; approvedBy: string | null } | null
  /** To a stage done outside (job work Part 6): the BOM's material for it, and what the unit has been given. */
  material?: {
    piecesSent: number
    items: Array<{ itemId: string; code: string; name: string; unit: string | null; perPiece: number; given: number; mustIssue: boolean }>
    /** The order's Job Work Out sends this stage's material (an outside process of the order). */
    onJobWorkOut: boolean
  } | null
}

const qtyWords = (v: number, unit: string | null) => `${v.toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`

/** Whether a consignment needs an e-way bill (R12), as Send out works it out. */
interface EWayCheck {
  required: boolean
  blocks: boolean
  reason: string
}

const RATE_WORDS: Record<string, string> = { PER_DOZEN: 'a dozen', PER_KG: 'a kg', PER_1000_STITCHES: 'per 1,000 stitches' }

/** A trim a send can take (POST /orders/:id/trims-suggest). */
interface TrimRow {
  itemId: string
  code: string
  name: string
  unit: string | null
  places: number
  suggested: number
  available: number
  mrLineId: string | null
  mrNumber: string | null
  /** Its value a unit on a job-work challan: the rate it left the store at. */
  rate?: number | null
}

export function SendOnDialog({
  flow,
  fromStepId,
  scannedBundleId = null,
  onClose,
  onSaved,
}: {
  flow: Flow
  fromStepId: string
  /** Opened from a scanned bundle (New transfer's scan box): it starts on the card, all it has. */
  scannedBundleId?: string | null
  onClose: () => void
  onSaved: (message: string, transferId: string) => void
}) {
  const from = flow.steps.find((s) => s.id === fromStepId)!
  // Who sends (R37) and the bundles scanned onto the card (R20–R23). It starts with who took the bundles in here — the
  // contractor named on the newest card received at this stage, else the one it was given to — else the stage's
  // routing contractor; changed here if somebody else did the work (28 Dec 2026, the owner).
  const cameIn = flow.transfers.find((t) => t.toStep.id === from.id && !t.vendor && t.status !== 'CANCELLED' && t.status !== 'DISPATCHED')
  const [contractorId, setContractorId] = useState(
    cameIn?.wipEvents?.find((e) => e.type === 'RECEIVE')?.contractor?.id ?? cameIn?.contractor?.id ?? from.contractor?.id ?? '',
  )
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  // How each bundle was added — scanned, picked on the screen, typed — saved with it (24 Dec 2026).
  const added = useAddedHow()
  const [dests, setDests] = useState<Destination[] | null>(null)
  // The next stage of the route: the only place they can go.
  const dest = dests?.[0] ?? null
  const toId = dest?.stepId ?? ''
  const to = toId ? (flow.steps.find((s) => s.id === toId) ?? null) : null
  // The next stage's material (26 Dec 2026): a warning when this send brings more pieces than it covers.
  const material = useMaterial(to ? flow.mo.id : null)
  const [outside, setOutside] = useState(false)
  // On our floor, the contractor the bundles are given to: the step's planned one unless changed (docs/16 §22.3).
  const [givenTo, setGivenTo] = useState('')
  useEffect(() => setGivenTo(to?.contractor?.id ?? ''), [to?.id, to?.contractor?.id])
  const [vendorId, setVendorId] = useState('')
  const [terms, setTerms] = useState<Terms | null>(null)
  const [typedValue, setTypedValue] = useState('')
  const [valueBusy, setValueBusy] = useState(false)
  // Read again after the value is asked for, approved or rejected.
  const [termsKey, setTermsKey] = useState(0)
  const [expectedBy, setExpectedBy] = useState('')
  // The due date as the person set it; until then it follows the sent date and the process's normal days.
  const [dueTouched, setDueTouched] = useState(false)
  const [partsSent, setPartsSent] = useState('')
  // "Parts sent" is for cut panels sent on their own — the front panel to printing, the collar to embroidery. After
  // stitching a piece is one garment, so the box is not shown (28 Dec 2026, the owner: "make its usage clear").
  const stitchAt = flow.steps.find((s) => s.kind === 'STITCHING')?.sequence
  const asPanels = stitchAt == null || from.sequence < stitchAt
  // Trims with the bundles (Step 3): from the BOM for the pieces going, out of what the store issued to the next
  // department; our own floor only (to an outside unit they go on a store job-work challan, for GST).
  const [trims, setTrims] = useState<TrimRow[]>([])
  const [trimQty, setTrimQty] = useState<Record<string, string>>({})
  const [trimTouched, setTrimTouched] = useState<Set<string>>(new Set())
  // Who hands them over, from Masters → Employees (24 Dec 2026).
  const [issuedById, setIssuedById] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [eWayBillNo, setEWayBillNo] = useState('')
  const [eWayBillDate, setEWayBillDate] = useState('')
  const [eWay, setEWay] = useState<EWayCheck | null>(null)
  // Embroidery per 1,000 stitches: the stitches in one piece (one design per order).
  const [stitches, setStitches] = useState('')
  const [notes, setNotes] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [values, setValues] = useState<QtyValues>({})
  const [units, setUnits] = useState<Unit[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [cards, setCards] = useState<WorkerProcess[]>([])
  const [saving, setSaving] = useState(false)
  const saveTry = useSaveAttempt()
  /** The card (or challan) is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // What the sending process asks when its pieces go on (docs/16 R31).
  const closeFields = fieldsAt(from.captureFields, 'close')
  const [fieldValues, setFieldValues] = useState<FieldValues>({})
  // Within one department nothing changes hands: no count-in, no card.
  const sameDept = !!to && !outside && to.departmentId === from.departmentId

  // A working step sends straight from in hand; a check or cutting what it has done or passed.
  const fromHand = sendsFromHand(from)
  // A bundle whose sticker is not confirmed yet says so on its row, and is added by a scan only (Step 1, 24 Dec 2026).
  const unconfirmed = useMemo(() => new Set(flow.bundles.filter((b) => !b.cancelled && !b.confirmed).map((b) => b.id)), [flow])
  const ready = useMemo(
    () =>
      bundleRows(flow.bundles, { stepId: from.id, bucket: fromHand ? ['DONE', 'WIP'] : 'DONE' }).map((r) => (unconfirmed.has(r.id) ? { ...r, note: 'Sticker not confirmed: scan it' } : r)),
    [flow, from.id, fromHand, unconfirmed],
  )
  const columns = [{ key: 'qty', label: 'Send pcs' }]
  // No more of a bundle than the next step still takes.
  const capRows = useMemo(() => (dest ? ready.map((r) => ({ ...r, available: Math.min(r.available, dest.caps[r.id] ?? 0) })).filter((r) => r.available > 0) : []), [ready, dest])

  // ─── Size changes, sending on from stitching (26 Dec 2026, the owner: "often the change is known only after the
  // pieces are stitched"): the same panel as the Receive window; saved with the send, in the same go. ───
  const bundleOf = useMemo(() => new Map(flow.bundles.map((b) => [b.id, b])), [flow])
  const offerSizes = from.kind === 'STITCHING' && from.execution === 'IN_HOUSE' && can('production', 'create')
  const manager = can('production', 'approve')
  // Pieces sent from in hand were worked here: beyond this stage's material, a manager's reason (28 Dec 2026).
  const [materialReason, setMaterialReason] = useState('')
  const sz = useSizeMoves()
  const [seeSizes, setSeeSizes] = useState(false)
  const capOf = useMemo(() => new Map(capRows.map((r) => [r.id, r.available])), [capRows])
  const baseOf = (rowId: string) => capOf.get(rowId) ?? 0
  const sizesOf = (bundleId: string) => {
    const lineId = bundleOf.get(bundleId)?.line?.id
    return (flow.lines.find((l) => l.id === lineId)?.sizes ?? []).map((z) => ({ id: z.id, code: z.code, qty: z.qty }))
  }
  const rowsOfSize = (size: string) => capRows.filter((r) => r.size === size).map((r) => r.id)
  const editing = sz.open?.editing ?? null
  const fig = moveFigures(sz.moves, baseOf, rowsOfSize)
  const others = editing ? sz.moves.filter((m) => m.key !== editing.key) : sz.moves
  const figOthers = moveFigures(others, baseOf, rowsOfSize)
  // The bundles here with the changes so far: pieces moved out of one are sent with the one they joined.
  const rows = useMemo(
    () => capRows.map((r) => ({ ...r, available: fig.now(r.id) })).filter((r) => r.available > 0 || sz.moves.some((m) => m.fromRowId === r.id)),
    // fig follows the changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [capRows, sz.moves],
  )
  // A bundle being sent whole goes on being sent whole as changes move pieces in or out of it.
  const lastAvail = useRef<Map<string, number>>(new Map())
  useEffect(() => {
    const before = lastAvail.current
    const now = new Map(rows.map((r) => [r.id, r.available]))
    setValues((x) => {
      let next: QtyValues | null = null
      for (const [id, was] of before) {
        const is = now.get(id) ?? 0
        if (is !== was && Number(x[id]?.qty) === was) (next ??= { ...x })[id] = { ...x[id], qty: is ? String(is) : '' }
      }
      return next ?? x
    })
    lastAvail.current = now
  }, [rows])
  const mayChange = (r: BundleRow) => offerSizes && !!r.size && !bundleOf.get(r.id)?.parent && sizesOf(r.id).length > 1
  const moveFrom = (r: BundleRow): MoveFrom => ({
    rowId: r.id,
    bundleId: r.id,
    code: r.code,
    size: r.size ?? '',
    sizeId: bundleOf.get(r.id)?.size?.id ?? null,
    lot: bundleOf.get(r.id)?.lotNo ?? null,
    holderId: null,
    max: Math.max(0, baseOf(r.id) - figOthers.out(r.id)),
    pieces: figOthers.now(r.id),
  })
  const joinOptions = (toSizeId: string, from: MoveFrom[]): JoinOpt[] => {
    const lineId = bundleOf.get(from[0]?.bundleId ?? '')?.line?.id
    const list: JoinOpt[] = capRows
      .filter((r) => bundleOf.get(r.id)?.line?.id === lineId && bundleOf.get(r.id)?.size?.id === toSizeId)
      .map((r) => ({ bundleId: r.id, code: r.code, sizeId: toSizeId, lot: bundleOf.get(r.id)?.lotNo ?? null, holderId: null, holder: null, rowId: r.id, pieces: figOthers.now(r.id) }))
    return joinFor(from, toSizeId, list)
  }
  const panelFor = (from: MoveFrom[]) => (
    <SizeChangePanel
      from={from}
      sizes={sizesOf(from[0]?.bundleId ?? '')}
      join={(toSizeId) => joinOptions(toSizeId, from)}
      editing={editing}
      mayMake={manager}
      onSave={sz.save}
      onCancel={() => sz.setOpen(null)}
    />
  )
  const rowBelow = (r: BundleRow) => {
    const openHere = sz.open && (sz.open.rowId === r.id || sz.open.editing?.fromRowId === r.id)
    const lines = (
      <SizeMoveLines
        rowId={r.id}
        size={r.size}
        moves={sz.moves}
        now={fig.now(r.id)}
        onEdit={(m: SizeMove) => sz.setOpen({ editing: m })}
        onUndo={sz.undo}
        onAnother={sz.open ? undefined : () => sz.setOpen({ rowId: r.id })}
      />
    )
    if (!openHere) return lines
    return (
      <>
        {lines}
        {panelFor([moveFrom(r)])}
      </>
    )
  }
  const rowAction = (r: BundleRow) =>
    mayChange(r) && baseOf(r.id) > 0 && !sz.moves.some((m) => m.fromRowId === r.id) && !sz.open ? (
      <button type="button" className="text-primary inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium hover:underline" onClick={() => sz.setOpen({ rowId: r.id })}>
        <ArrowLeftRight size={12} /> Change size
      </button>
    ) : null
  const groupAction = (size: string, list: BundleRow[]) =>
    list.filter(mayChange).length > 1 && !sz.open ? (
      <button
        type="button"
        className="text-primary hover:bg-primary/10 ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded-md"
        onClick={() => sz.setOpen({ size })}
        aria-label={`Change size of size ${size} bundles`}
        title={`Change size of several size ${size} bundles together`}
      >
        <ArrowLeftRight size={13} />
      </button>
    ) : null
  const groupBelow = (size: string, list: BundleRow[]) => (sz.open?.size === size ? panelFor(list.filter(mayChange).map(moveFrom).filter((x) => x.max > 0)) : null)
  const sizeTableRows = (() => {
    const first = capRows[0]
    if (!first) return []
    return sizesOf(first.id)
      .map((z) => ({ code: z.code, cut: capRows.filter((r) => r.size === z.code).reduce((s, r) => s + baseOf(r.id), 0), now: fig.sizeNow(z.code), order: z.qty ?? null }))
      .filter((z) => z.cut || z.now || z.order)
  })()
  // The order's bundles that cannot go from here, and why (24 Dec 2026): under the sizes, closed.
  const unavailable = useMemo<UnavailableBundle[]>(() => {
    const here = new Set(rows.map((r) => r.id))
    const stepOf = new Map(flow.steps.map((s) => [s.id, s]))
    return flow.bundles
      .filter((b) => !here.has(b.id))
      .map((b) => {
        const live = b.places.filter((p) => p.qty > 0 && !['PACKED', 'PACKED_B', 'SCRAPPED'].includes(p.bucket))
        const steps = live.map((p) => stepOf.get(p.stepId)).filter((s): s is NonNullable<typeof s> => !!s)
        const ahead = steps.filter((s) => s.sequence > from.sequence).sort((x, y) => y.sequence - x.sequence)[0]
        const behind = steps.some((s) => s.sequence < from.sequence)
        const reason = b.cancelled
          ? 'Cancelled'
          : ahead
            ? `Already at ${ahead.name}`
            : behind
              ? `Not at ${from.name} yet`
              : live.length
                ? `Not ready at ${from.name}`
                : b.places.some((p) => p.bucket === 'PACKED' || p.bucket === 'PACKED_B')
                  ? 'Packed'
                  : 'Nothing left on the floor'
        return { id: b.id, code: b.code, size: b.size?.code ?? null, reason }
      })
  }, [rows, flow, from])
  const heldBack = dest ? ready.length - rows.length : 0

  // The next stage, read fresh from the route and what has been sent already.
  useEffect(() => {
    let alive = true
    api
      .get<{ data: Destination[] }>(`/production/orders/${flow.mo.id}/destinations?fromStepId=${from.id}`)
      .then((r) => alive && setDests(r.data))
      .catch(() => alive && setError('Could not work out where these bundles go next.'))
    return () => {
      alive = false
    }
  }, [flow.mo.id, from.id])

  // The due date starts from the next process's normal days, counted from the sent date (24 Dec 2026, the owner):
  // optional, changed or cleared at will; with none, the work is never late, only "Out for N days".
  const normalDays = to?.normalDays ?? null
  useEffect(() => {
    if (dueTouched) return
    if (!normalDays || !date) return setExpectedBy('')
    const d = new Date(`${date}T00:00:00`)
    d.setDate(d.getDate() + normalDays)
    setExpectedBy(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)
  }, [date, normalDays, dueTouched])
  const dueBad = !!expectedBy && !!date && expectedBy < date

  // The next stage's own way of working, unit and rate.
  useEffect(() => {
    if (!to) return
    setOutside(to.execution === 'OUTSOURCED')
    setDueTouched(false)
    // The job worker the order names for this stage (job work design Part 2), else the routing's unit.
    setVendorId(to.jobWorkerId ?? to.workstation?.supplier?.id ?? '')
    setValues({})
    // Only when the destination changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toId])

  // The bundle scanned in New transfer: on the card with all it has, once the card's rows are known.
  const presetDone = useRef(false)
  useEffect(() => {
    if (!scannedBundleId || presetDone.current || !rows.length) return
    const row = rows.find((r) => r.id === scannedBundleId)
    presetDone.current = true
    if (!row) return
    setValues((x) => ({ ...x, [row.id]: { qty: String(row.available) } }))
    setScanned((s) => new Set(s).add(row.id))
  }, [rows, scannedBundleId])

  useEffect(() => {
    if (!outside) return
    let alive = true
    // Job workers only (the order needs one), every page of them.
    void Promise.all([
      masterResource<Unit>('workstations').list({ limit: 300, active: true }),
      fetchEveryPage<Supplier>((page) => `/masters/suppliers?active=true&isJobWorker=true&limit=200&page=${page}`),
      // Who does which process, off the rate card. Only orders the list, so it never stops the form.
      api
        .get<{ data: WorkerProcess[] }>(WORKER_PROCESSES_URL)
        .then((r) => r.data)
        .catch(() => [] as WorkerProcess[]),
    ])
      .then(([w, s, c]) => {
        if (!alive) return
        setUnits((w as Paginated<Unit>).data)
        setSuppliers(s.rows)
        setCards(c)
      })
      .catch(() => alive && setError('Could not load the outside units.'))
    return () => {
      alive = false
    }
  }, [outside])

  // Job workers with a rate for this process (Masters → Job Work Rates) come first, then the
  // units set up for this department; everyone else under "Other job workers" (owner, 15 Dec 2026).
  const carded = new Map(cards.filter((c) => c.operationId === to?.operationId).map((c) => [c.jobWorkerId, c]))
  const theirs = new Set(units.filter((u) => u.type === 'JOB_WORK' && u.departmentId === to?.departmentId && u.supplierId).map((u) => u.supplierId!))
  // The route's own unit is offered even when the supplier list (its first 200) does not reach it.
  const preset = to?.workstation?.supplier
  const listed = preset && !suppliers.some((s) => s.id === preset.id) ? [...suppliers, preset] : suppliers
  const vendorOptions = [...listed].sort(
    (a, b) => Number(carded.has(b.id)) - Number(carded.has(a.id)) || Number(theirs.has(b.id)) - Number(theirs.has(a.id)) || a.name.localeCompare(b.name),
  )
  const doesThis = (id: string) => carded.has(id) || theirs.has(id)
  const vendorOption = (v: Supplier) => {
    const card = carded.get(v.id)
    return (
      <option key={v.id} value={v.id} data-sub={card ? workerRateWords(card) : theirs.has(v.id) ? `Does ${to?.department.name.toLowerCase()} for us` : undefined}>
        {v.name}
      </option>
    )
  }

  // The rate and the challan's value, read fresh for this unit and these bundles.
  const firstBundle = rows[0]?.id ?? ''
  useEffect(() => {
    setTerms(null)
    if (!outside || !to || !vendorId) return
    let alive = true
    api
      .get<{ data: Terms }>(`/production/orders/${flow.mo.id}/transfer-terms?fromStepId=${from.id}&toStepId=${to.id}&vendorId=${vendorId}${firstBundle ? `&bundleId=${firstBundle}` : ''}`)
      .then((r) => alive && setTerms(r.data))
      .catch(() => alive && setError('Could not read the rate and value for this unit.'))
    return () => {
      alive = false
    }
  }, [outside, to, vendorId, flow.mo.id, from.id, firstBundle, termsKey])
  // No approved BOM: the value must be typed and approved by someone else before the pieces go.
  const needsValue = outside && !!terms && !terms.value
  const valueReady = !needsValue || !!terms?.asked?.approved
  const mayApproveValue = can('inventory', 'approve') && !!terms?.asked && !terms.asked.mine && !terms.asked.approved
  const valueAction = async (path: string, body: unknown) => {
    setValueBusy(true)
    setError(null)
    try {
      await api.post(path, body)
      setTermsKey((k) => k + 1)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the value.')
    } finally {
      setValueBusy(false)
    }
  }
  const askValue = () => void valueAction(`/production/orders/${flow.mo.id}/challan-values`, { bundleId: firstBundle, fromStepId: from.id, valuePerPiece: Number(typedValue) })

  const chosen = rows.map((r) => ({ bundleId: r.id, qty: Number(values[r.id]?.qty) || 0 })).filter((l) => l.qty > 0)
  const chosenKey = chosen.map((l) => `${l.bundleId}:${l.qty}`).join(',')
  useEffect(() => {
    if (!to || !chosen.length) {
      setTrims([])
      return
    }
    let live = true
    const t = setTimeout(() => {
      api
        .post<{ data: TrimRow[] }>(`/production/orders/${flow.mo.id}/trims-suggest`, { toStepId: to.id, lines: chosen })
        .then((r) => {
          if (!live) return
          setTrims(r.data)
          setTrimQty((q) => {
            const next = { ...q }
            for (const x of r.data) if (!trimTouched.has(x.itemId)) next[x.itemId] = x.available > 0 ? String(Math.min(x.suggested, x.available)) : ''
            return next
          })
        })
        .catch(() => live && setTrims([]))
    }, 400)
    return () => {
      live = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey, to?.id, flow.mo.id])
  // To our own contractors and to outside units alike (24 Dec 2026): to a unit they go on the job-work challan.
  const trimsGoing = trims.filter((x) => x.mrLineId && Number(trimQty[x.itemId]) > 0).map((x) => ({ mrLineId: x.mrLineId!, qty: Number(trimQty[x.itemId]), suggested: x.suggested }))
  const trimOver = trims.find((x) => Number(trimQty[x.itemId]) > x.available + 1e-9)
  const trimsValue = Math.round(trims.reduce((s, x) => s + (x.mrLineId ? (Number(trimQty[x.itemId]) || 0) * (x.rate ?? 0) : 0), 0) * 100) / 100
  const total = chosen.reduce((s, l) => s + l.qty, 0)
  const over = overRows(rows, values, columns)

  // Their material for this stage (job work Part 6): the BOM's need for the pieces with them and
  // these, against what they have been given — on floor cards, on Job Work Out, and with this send.
  const vendorName = listed.find((v) => v.id === vendorId)?.name ?? 'the unit'
  const owedFor = (terms?.material?.piecesSent ?? 0) + total
  const r3 = (v: number) => Math.round(v * 1000) / 1000
  const owed = (terms?.material?.items ?? []).map((x) => {
    const needed = r3(x.perPiece * owedFor)
    const given = r3(x.given + (Number(trimQty[x.itemId]) || 0))
    return { ...x, needed, given, owed: r3(Math.max(0, needed - given)) }
  })
  const sentBefore = terms?.material?.piecesSent ?? 0
  const forWhat = sentBefore > 0 ? `For these ${pcs(total)} pcs and the ${pcs(sentBefore)} pcs sent before` : `For these ${pcs(total)} pcs`
  const owedWords = !owed.some((x) => x.owed > 0)
    ? `${forWhat}, ${vendorName} has been given all of it.`
    : terms?.material?.onJobWorkOut
      ? `${forWhat}. Send what is still owed to ${vendorName} with Request Job Work Out on the order's Job work tab.`
      : `${forWhat}. What is still owed has not been given to ${vendorName} yet.`

  // Charged per 1,000 stitches: the stitches in one piece — the order's own once it has them.
  const byStitches = outside && terms?.rate?.basis === 'PER_1000_STITCHES'
  const orderStitches = terms?.order?.stitchesPerPiece ?? null
  useEffect(() => {
    if (orderStitches) setStitches(String(orderStitches))
  }, [orderStitches])
  const stitchesNo = Number(stitches)
  const stitchesBad = byStitches && !(Number.isInteger(stitchesNo) && stitchesNo > 0)

  // Whether the consignment needs an e-way bill, asked of Send out's own check a moment after the pieces stop changing.
  const perPiece = terms?.value?.perPiece ?? (terms?.asked?.approved ? terms.asked.perPiece : null)
  // The trims on the same challan count too.
  const consignment = perPiece != null ? Math.round((perPiece * total + trimsValue) * 100) / 100 : 0
  const eWayStore = terms?.eWay?.toWarehouseId ?? ''
  const eWayItems = terms?.eWay?.itemIds.join(',') ?? ''
  const eWayKnown = !!terms?.eWay
  useEffect(() => {
    if (!outside || !vendorId || !eWayKnown || consignment <= 0) {
      setEWay(null)
      return
    }
    let live = true
    const t = setTimeout(() => {
      const q = new URLSearchParams({ jobWorkerId: vendorId, value: String(consignment), itemIds: eWayItems, ...(eWayStore ? { toWarehouseId: eWayStore } : {}) })
      api
        .get<{ data: EWayCheck }>(`/inventory/job-work/e-way-check?${q}`, { fresh: true })
        .then((r) => live && setEWay(r.data))
        .catch(() => live && setEWay(null))
    }, 400)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [outside, vendorId, eWayKnown, consignment, eWayStore, eWayItems])
  const eWayNo = eWayBillNo.replace(/\s+/g, '')
  const eWayNoBad = eWayNo !== '' && !/^\d{12}$/.test(eWayNo)
  const eWayStops = !!eWay?.required && eWay.blocks && !eWayNo
  const ownMaterial = material?.stages.find((m) => m.stepId === from.id)
  const gatePieces = total > 0 ? Math.max(0, total - (from.figures?.waiting ?? 0)) : (from.figures?.inHand ?? 0)
  const gateRoom = materialRoom(ownMaterial)
  const materialShort = fromHand && gateRoom != null && total > 0 && gatePieces > gateRoom
  // Who did the work here and who takes it next: both picked (28 Dec 2026, the owner).
  const needFromContractor = !contractorId
  const needToContractor = !!to && !outside && !givenTo
  const blocker = from.last
    ? `${from.name} is the last step: its pieces go to Finished Goods In.`
    : !dests
      ? 'Working out where they go next…'
      : sz.open
        ? 'Save or cancel the size change first.'
      : !to
        ? 'There is no stage after this one on the route.'
        : !chosen.length
      ? 'Enter how many pieces of each bundle are going.'
      : over.length
        ? `Only ${pcs(over[0].available)} pcs available for ${bundleTail(over[0].code)}`
        : needFromContractor
          ? `Pick the contractor at ${from.name}.`
        : needToContractor
          ? `Pick the contractor at ${to?.name ?? 'the next stage'}.`
        : materialShort && !manager
          ? `${from.name}'s material is not issued yet: ask the store to issue it, or a production manager to allow it.`
        : materialShort && materialReason.trim().length < 3
          ? 'Type the reason to go ahead without the material (at the top).'
        : outside && !vendorId
          ? 'Say which unit they go to.'
          : outside && !terms
            ? 'Reading the rate and value for this unit…'
            : !valueReady
              ? terms?.asked
                ? `The value of ₹${terms.asked.perPiece} a piece waits for approval by someone other than ${terms.asked.mine ? 'you' : terms.asked.askedBy}.`
                : 'The style has no approved BOM: type the value of one piece and ask for it to be approved.'
              : stitchesBad
                ? `${to?.name ?? 'This stage'} is charged per 1,000 stitches: say how many stitches one piece has.`
                : eWayNoBad
                  ? 'The e-way bill number is 12 digits.'
                  : eWayStops
                    ? `${eWay!.reason}. Type the e-way bill number to send it out.`
                    : dueBad
                      ? 'The due date is before the sent date.'
                      : trimOver
                        ? `${trimOver.name}: only ${trimOver.available} ${trimOver.unit ?? ''} issued to ${to?.name ?? 'the next stage'} is left to give.`
                      : fieldProblem(closeFields, fieldValues, true)

  /** The send as the server is sent it: by the preview, and by the save. */
  const bodyOf = () => ({
    fromStepId: from.id,
    toStepId: to?.id ?? null,
    vendorId: outside ? vendorId : null,
    toContractorId: outside ? null : givenTo || null,
    expectedBy: expectedBy || null,
    partsSent: partsSent.trim() || null,
    trims: trimsGoing,
    lines: chosen,
    ...(sz.moves.length
      ? {
          sizeChanges: {
            lines: sz.moves.map((m) => ({ bundleId: m.fromBundleId, toSizeId: m.toSizeId, qty: m.qty, intoBundleId: m.intoBundleId, newBundle: m.newBundle || undefined, reason: m.reason })),
          },
        }
      : {}),
    issuedById: issuedById || null,
    vehicleNo: outside ? vehicleNo.trim() || null : null,
    transporter: outside ? transporter.trim() || null : null,
    lrNumber: outside ? lrNumber.trim() || null : null,
    lrDate: outside && lrDate ? lrDate : null,
    eWayBillNo: outside ? eWayNo || null : null,
    eWayBillDate: outside && eWayBillDate ? eWayBillDate : null,
    stitchesPerPiece: byStitches ? stitchesNo : null,
    notes: notes.trim() || null,
    dispatchDate: date,
    data: fieldData(closeFields, fieldValues),
    clientKey,
    materialReason: manager && materialReason.trim().length >= 3 ? materialReason.trim() : undefined,
    contractorId: contractorId || undefined,
    scanned: allScanned(chosen, scanned),
    addedHow: addedHowFor(chosen.map((l) => l.bundleId), added.how),
    capturedAt: capturedNow(),
  })
  const preview = usePreviewConfirm<{ sheet: ProcessTransferPrint; body: ReturnType<typeof bodyOf> }>()
  // Sent, with part of some bundles left here: the question whether to print a copy of their stickers.
  const [leftHere, setLeftHere] = useState<{ ids: string[]; done: () => void } | null>(null)

  /**
   * Send: the card — to a unit, the job-work challan — as it will print (16
   * Dec 2026). The server runs this very send and rolls it back to draw it —
   * nothing moves — so what it would refuse is said here, before any
   * preview. Confirm & Save sends exactly what was previewed. Two steps of one
   * department print no card: those pieces go straight on, as before.
   */
  const attempt = async () => {
    if (blocker || !to || saving || drawing) return
    if (sameDept) return void save()
    setError(null)
    setDrawing(true)
    const body = bodyOf()
    try {
      const res = await api.post<{ data: ProcessTransferPrint | null }>(`/production/orders/${flow.mo.id}/transfers/preview`, body)
      if (res.data) preview.open({ sheet: res.data, body })
      else await save(body)
    } catch (err) {
      // Sent already — its answer got lost on the way back: the send itself answers with it.
      if (err instanceof ApiError && err.code === 'ALREADY_SAVED') {
        await save(body)
        return
      }
      setError(err instanceof ApiError ? err.message : 'Could not prepare the preview.')
    } finally {
      setDrawing(false)
    }
  }

  /** `previewed`: exactly what the preview showed. */
  const save = async (previewed?: ReturnType<typeof bodyOf>) => {
    if (blocker || !to) return
    setSaving(true)
    setError(null)
    try {
      const sent = previewed ?? bodyOf()
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/orders/${flow.mo.id}/transfers`, sent)
      const done = () => onSaved(res.message ?? 'Sent.', sameDept ? '' : res.data.id)
      // Part of a bundle sent: the rest stays here under the same number (24 Dec 2026, the owner) — a copy of its sticker for it.
      const partly = sent.lines.filter((l) => l.qty < (rows.find((r) => r.id === l.bundleId)?.available ?? 0)).map((l) => l.bundleId)
      if (partly.length) setLeftHere({ ids: partly, done })
      else done()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send them.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormFrame
      // The main button once, in the footer (24 Dec 2026, the owner).
      primaryInHeader={false}
      icon={Send}
      title={`Send from ${from.name}`}
      subtitle={
        // The order alone: the route is the first section's heading (24 Dec 2026, the owner: "remove unnecessary text").
        from.last ? `${flow.mo.moNumber}: ${from.name} is the last step` : flow.mo.moNumber
      }
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={(e) => saveTry.run(e, blocker, () => void attempt())} disabled={saving || drawing}>
          {saving || drawing ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {outside ? 'Send out' : sameDept ? 'Move' : 'Send'}{total ? ` · ${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={
        blocker ? (
          <ProblemNote problem={blocker} tried={saveTry.tried} />
        ) : sameDept ? (
          `${chosen.length} ${chosen.length === 1 ? 'bundle' : 'bundles'} — the same department does both, so nothing to receive and no card to print`
        ) : (
          `${chosen.length} ${chosen.length === 1 ? 'bundle' : 'bundles'} on one card`
        )
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* This stage's own material, for the pieces leaving straight from in hand (done ones were recorded already). */}
      {fromHand && <MaterialGate st={ownMaterial} pieces={gatePieces} reason={materialReason} onReason={setMaterialReason} verb="sent on" />}
      {to && !outside && (
        <SendMaterialWarning st={material?.stages.find((m) => m.stepId === to.id)} already={(to.figures?.received ?? 0) + (to.figures?.inTransit ?? 0)} sending={total} />
      )}
      {!from.last && !to && (
        <Section icon={MapPin} title="Where they go">
          {!dests ? (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={14} className="animate-spin" /> Working out where they go next…
            </p>
          ) : (
            <p className="warn-text text-sm">There is no stage after {from.name} on this order&apos;s route.</p>
          )}
        </Section>
      )}
      {to && (
        <Section
          icon={outside ? Truck : Factory}
          title={`${from.name} → ${to.name}${outside ? ' · at an outside unit, on a job-work challan' : sameDept ? ' · same department, they go straight in' : to.department.name !== to.name ? ` · ${to.department.name}` : ' · next on the route'}`}
        >
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            {/* In-house or an outside contractor: from the stage, changed here for this lot (24 Dec 2026, the owner). */}
            <div className="sm:col-span-2 lg:col-span-4">
              <span className="form-label">Done by</span>
              <div className="border-border inline-flex rounded-lg border p-0.5" role="radiogroup" aria-label="Done by">
                {([
                  [false, 'In-house'],
                  [true, 'Outside contractor'],
                ] as const).map(([out, label]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={outside === out}
                    disabled={!out && to.execution === 'OUTSOURCED'}
                    title={!out && to.execution === 'OUTSOURCED' ? `${to.name} is done outside on this order's route` : undefined}
                    className={`h-8 rounded-md px-3 text-sm font-medium transition ${outside === out ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground disabled:opacity-40'}`}
                    onClick={() => setOutside(out)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {outside && (
              <>
                <label className="block sm:col-span-2">
                  <span className="form-label">Unit</span>
                  <SmartSelect className="form-input" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                    <option value="">Pick the unit…</option>
                    {vendorOptions.some((v) => doesThis(v.id)) && vendorOptions.some((v) => !doesThis(v.id)) ? (
                      <>
                        <optgroup label={`Do ${to.name.toLowerCase()} for us`}>{vendorOptions.filter((v) => doesThis(v.id)).map(vendorOption)}</optgroup>
                        <optgroup label="Other job workers">{vendorOptions.filter((v) => !doesThis(v.id)).map(vendorOption)}</optgroup>
                      </>
                    ) : (
                      vendorOptions.map(vendorOption)
                    )}
                  </SmartSelect>
                </label>
                <div className="block">
                  <span className="form-label">Rate</span>
                  <div className="form-input text-muted-foreground tabular-nums" title={terms?.rate?.source ?? undefined}>
                    {!vendorId ? '—' : !terms ? 'Reading…' : terms.rate?.rate != null ? `₹${terms.rate.rate} ${RATE_WORDS[terms.rate.basis] ?? 'a piece'}` : 'Not set yet'}
                  </div>
                </div>
                {byStitches && (
                  <label className="block">
                    <span className="form-label">Stitches per piece</span>
                    <StepInput
                      className={`form-input text-right tabular-nums ${stitchesBad ? 'border-destructive/60' : ''}`}
                      value={stitches}
                      step={100}
                      min={0}
                      placeholder="8000"
                      onValueChange={setStitches}
                      aria-label="Stitches per piece"
                    />
                    {orderStitches ? <span className="text-muted-foreground mt-1 block text-[11px]">As on {terms?.order?.orderNumber}: one design per order.</span> : null}
                  </label>
                )}
                <label className="block">
                  <span className="form-label">Vehicle no.</span>
                  <input className="form-input" value={vehicleNo} maxLength={30} placeholder="MH 04 AB 1234" onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} />
                </label>
                <label className="block">
                  <span className="form-label">Transporter</span>
                  <input className="form-input" value={transporter} maxLength={120} placeholder="Own vehicle / none" onChange={(e) => setTransporter(e.target.value)} />
                </label>
                <label className="block">
                  <span className="form-label">LR number</span>
                  <input className="form-input" value={lrNumber} maxLength={60} placeholder="From the transporter's slip" onChange={(e) => setLrNumber(e.target.value)} />
                </label>
                <label className="block">
                  <span className="form-label">LR date</span>
                  <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
                </label>
                {eWay && (
                  <p className={`text-xs sm:col-span-2 lg:col-span-4 ${eWayStops ? 'text-destructive' : eWay.required ? 'warn-text' : 'text-muted-foreground'}`}>
                    <span className="font-medium">E-way bill</span> ·{' '}
                    {eWay.required && eWay.blocks ? `${eWay.reason}. Send out is stopped without the number.` : eWay.required ? `${eWay.reason}. Add the number before the pieces leave.` : eWay.reason}
                  </p>
                )}
                <label className="block">
                  <span className="form-label">E-way bill no.</span>
                  <input
                    className={`form-input ${eWayNoBad || eWayStops ? 'border-destructive/60' : ''}`}
                    value={eWayBillNo}
                    maxLength={30}
                    placeholder="12 digits"
                    onChange={(e) => setEWayBillNo(e.target.value)}
                  />
                </label>
                <label className="block">
                  <span className="form-label">E-way bill date</span>
                  <input type="date" className="form-input" value={eWayBillDate} onChange={(e) => setEWayBillDate(e.target.value)} />
                </label>
              </>
            )}
            <label className="block">
              <span className="form-label">Sent on</span>
              <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <EmployeeField label="Issued by" value={issuedById} onChange={setIssuedById} placeholder="Who hands them over" />
            <ContractorField
              operationId={from.operationId}
              planned={from.contractor}
              value={contractorId}
              onChange={setContractorId}
              label={`Contractor at ${from.name}`}
              ariaLabel={`Contractor at ${from.name}`}
              required
              invalid={saveTry.tried && needFromContractor}
            />
            {!outside && (
              <ContractorField
                operationId={to.operationId}
                planned={to.contractor}
                value={givenTo}
                onChange={setGivenTo}
                label={`Contractor at ${to.name}`}
                ariaLabel={`Contractor at ${to.name}`}
                required
                invalid={saveTry.tried && needToContractor}
              />
            )}
            <label className="block">
              <span className="form-label">Due date</span>
              <input
                type="date"
                className={`form-input ${dueBad ? 'border-red-500' : ''}`}
                value={expectedBy}
                min={date}
                onChange={(e) => {
                  setDueTouched(true)
                  setExpectedBy(e.target.value)
                }}
                aria-invalid={dueBad || undefined}
              />
              {dueBad ? (
                <span className="mt-1 block text-[11px] text-red-400">Before the sent date.</span>
              ) : (
                <span className="text-muted-foreground mt-1 block text-[11px]">{normalDays ? `${normalDays} normal days for ${to.name}; optional` : 'Optional'}</span>
              )}
            </label>
            {asPanels && (
              <label className="block">
                <span className="form-label">Parts sent</span>
                <input className="form-input" value={partsSent} maxLength={200} placeholder="Whole pieces" onChange={(e) => setPartsSent(e.target.value)} />
                <span className="text-muted-foreground mt-1 block text-[11px]">Only if some panels go, e.g. front panel for print</span>
              </label>
            )}
            <label className={`block sm:col-span-2 ${asPanels ? 'lg:col-span-2' : 'lg:col-span-3'}`}>
              <span className="form-label">Note</span>
              <input className="form-input" value={notes} maxLength={1000} placeholder="Optional" onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          {outside && terms && (
            <div className="mt-3 space-y-2 text-xs">
              <p className="text-muted-foreground">
                {terms.order ? `Goes on ${terms.order.orderNumber}. ` : 'A new job work order is made for this unit. '}
                {terms.rate?.source ?? ''}
                {terms.rate?.rate == null ? ' — the pieces are charged once a rate is set under Job Work Out.' : ''}
              </p>
              {terms.value ? (
                <p className="text-muted-foreground">
                  Value on the challan: <span className="text-foreground tabular-nums font-medium">₹{terms.value.perPiece}</span> a piece — {terms.value.source}
                </p>
              ) : terms.asked?.approved ? (
                <p className="text-muted-foreground">
                  Value on the challan: <span className="text-foreground tabular-nums font-medium">₹{terms.asked.perPiece}</span> a piece — typed by {terms.asked.askedBy}, approved by{' '}
                  {terms.asked.approvedBy}: the style has no approved BOM.
                </p>
              ) : terms.asked ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="warn-text">
                    ₹{terms.asked.perPiece} a piece, asked for by {terms.asked.mine ? 'you' : terms.asked.askedBy}, waits for approval by someone with inventory approval other than{' '}
                    {terms.asked.mine ? 'you' : terms.asked.askedBy}. It decides the e-way bill and the challan&apos;s GST value, so the pieces go once it is approved.
                  </span>
                  {mayApproveValue && (
                    <>
                      <button type="button" className="btn-primary h-7 px-2.5 text-xs" disabled={valueBusy} onClick={() => void valueAction(`/production/challan-values/${terms.asked!.id}/approve`, {})}>
                        Approve ₹{terms.asked.perPiece}
                      </button>
                      <button
                        type="button"
                        className="btn-ghost h-7 px-2 text-xs"
                        disabled={valueBusy}
                        onClick={() => void valueAction(`/production/challan-values/${terms.asked!.id}/reject`, { reason: 'Not the value of one piece as it leaves' })}
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-4">
                  <label className="block">
                    <span className="form-label">Value per piece (₹)</span>
                    <StepInput decimals className="form-input text-right tabular-nums" value={typedValue} placeholder="0" onValueChange={setTypedValue} aria-label="Value per piece" />
                  </label>
                  <div className="self-end sm:col-span-3">
                    <button type="button" className="btn-secondary h-9 px-3 text-xs" disabled={valueBusy || !(Number(typedValue) > 0) || !firstBundle} onClick={askValue}>
                      Ask for approval
                    </button>
                    <p className="warn-text mt-1">
                      The style has no approved BOM: type the value of one piece as it leaves. Someone with inventory approval, other than you, approves it before the pieces go — it
                      decides the e-way bill and the challan&apos;s GST value.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
          {to.instructions && <p className="text-muted-foreground mt-2 text-xs">For {to.name}: {to.instructions}</p>}
        </Section>
      )}
      {closeFields.length > 0 && (
        <Section icon={Boxes} title={`${from.name} records`}>
          <ProcessFieldsForm fields={closeFields} values={fieldValues} onChange={(k, x) => setFieldValues((f) => ({ ...f, [k]: x }))} idPrefix="close" />
        </Section>
      )}
      <Section icon={Boxes} title={`Bundles at ${from.name}`}>
        {heldBack > 0 && to && (
          <p className="warn-text mb-2 text-xs">
            {heldBack} more {heldBack === 1 ? 'bundle is' : 'bundles are'} here but cannot go to {to.name}
            {dest?.last
              ? `: ${[...new Set(ready.flatMap((r) => dest.missing[r.id] ?? []))].join(', ') || 'other stages'} still to go through first.`
              : ': they have already been sent there.'}
          </p>
        )}
        <BundleQtyTable
          rows={rows}
          columns={columns}
          values={values}
          onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
          availableLabel="Available pcs"
          fill={{ label: 'Send all', column: 'qty' }}
          scan={{
            moId: flow.mo.id,
            scanned,
            onScanned: (id) => setScanned((s) => new Set(s).add(id)),
            what: 'this card',
            unavailable,
            onAdded: added.onAdded,
            onRemoved: (id) => {
              added.onRemoved(id)
              setScanned((s) => {
                const next = new Set(s)
                next.delete(id)
                return next
              })
            },
            stepName: from.name,
            check: (row, how) => (how !== 'SCANNED' && how !== 'MANUAL' && unconfirmed.has(row.id) ? `Scan ${bundleTail(row.code)}'s sticker: it has not been confirmed yet, and a scan confirms it.` : null),
            extras: offerSizes ? { rowBelow, rowAction, groupWords: (size: string) => `${pcs(fig.sizeNow(size))} pcs`, groupAction, groupBelow, saveWord: 'Send' } : { saveWord: 'Send' },
          }}
          empty={fromHand ? `Nothing is at ${from.name} to send. Receive what was sent here first.` : from.kind === 'CUTTING' ? `Nothing is cut at ${from.name} yet.` : `Nothing at ${from.name} is ready to send yet.`}
        />
        {/* One line for the size changes, the size table behind it, closed until asked for. */}
        {sz.moves.length > 0 && (
          <div className="mt-2 space-y-2" data-size-summary>
            <p className="text-foreground text-sm">
              {sz.moves.length} {sz.moves.length === 1 ? 'size change' : 'size changes'} · {pcs(fig.moved)} pcs ·{' '}
              <button type="button" className="text-primary font-medium hover:underline" onClick={() => setSeeSizes((v) => !v)} aria-expanded={seeSizes}>
                {seeSizes ? 'Hide sizes' : 'See sizes'}
              </button>
            </p>
            {seeSizes && <SizeTable rows={sizeTableRows} />}
          </div>
        )}
      </Section>
      {outside && to && owed.length > 0 && total > 0 && (
        <Section icon={Boxes} title={`Their material for ${to.name}`}>
          <div className="border-border overflow-x-auto rounded-lg border" data-owed-material>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-xs">
                  <th className="px-2 py-1.5 font-medium">Item</th>
                  <th className="px-2 py-1.5 text-right font-medium">Needed, {pcs(owedFor)} pcs</th>
                  <th className="px-2 py-1.5 text-right font-medium">Given to them</th>
                  <th className="px-2 py-1.5 text-right font-medium">Still owed</th>
                </tr>
              </thead>
              <tbody>
                {owed.map((x) => (
                  <tr key={x.itemId} className="border-border h-9 border-b last:border-b-0">
                    <td className="px-2 py-1">
                      {x.name} <span className="text-muted-foreground text-xs">{x.code}</span>
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{qtyWords(x.needed, x.unit)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{qtyWords(x.given, x.unit)}</td>
                    <td className={`px-2 py-1 text-right font-medium tabular-nums ${x.owed > 0 ? 'warn-text' : 'text-emerald-600'}`}>{x.owed > 0 ? qtyWords(x.owed, x.unit) : 'None'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-muted-foreground border-border border-t px-2 py-1.5 text-xs">
              {owedWords}
            </p>
          </div>
        </Section>
      )}
      {to && trims.length > 0 && (
        <Section icon={Boxes} title="Trims going with it">
          {(
            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="text-muted-foreground border-border border-b text-left text-xs">
                    <th className="px-2 py-1.5 font-medium">Item</th>
                    <th className="px-2 py-1.5 text-right font-medium">From the BOM</th>
                    <th className="px-2 py-1.5 text-right font-medium">Issued, left to give</th>
                    <th className="w-28 px-2 py-1.5 text-right font-medium">Giving</th>
                    {outside && <th className="px-2 py-1.5 text-right font-medium">Value (₹)</th>}
                  </tr>
                </thead>
                <tbody>
                  {trims.map((x) => {
                    const over = Number(trimQty[x.itemId]) > x.available + 1e-9
                    return (
                      <tr key={x.itemId} className="border-border h-9 border-b last:border-b-0">
                        <td className="px-2 py-1">
                          {x.name} <span className="text-muted-foreground text-xs">{x.code}</span>
                          {x.available <= 0 && (
                            <span className="text-muted-foreground block text-[11px]">
                              Nothing issued to {to.name} yet{x.mrNumber ? ` — issue ${x.mrNumber} from the store` : ''}, or send without it.
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {x.suggested} {x.unit ?? ''}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {x.available} {x.unit ?? ''}
                        </td>
                        <td className="px-2 py-1 text-right">
                          <StepInput
                            wheel={false}
                            decimals={x.places > 0}
                            disabled={x.available <= 0}
                            className={`form-input ml-auto h-8 w-24 text-right tabular-nums ${over ? 'border-red-500 text-red-400' : ''}`}
                            value={trimQty[x.itemId] ?? ''}
                            onValueChange={(v) => {
                              setTrimTouched((s) => new Set(s).add(x.itemId))
                              setTrimQty((q) => ({ ...q, [x.itemId]: v }))
                            }}
                            aria-label={`${x.name} giving`}
                          />
                          {over && <span className="mt-0.5 block text-[11px] text-red-400">Only {x.available} left</span>}
                        </td>
                        {outside && (
                          <td className="px-2 py-1 text-right tabular-nums" title={x.rate != null ? `₹${x.rate} a ${x.unit ?? 'unit'}, the rate it left the store at` : undefined}>
                            {x.rate != null && Number(trimQty[x.itemId]) > 0 ? (Number(trimQty[x.itemId]) * x.rate).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—'}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {outside && (
                <p className="text-muted-foreground border-border border-t px-2 py-1.5 text-xs" data-trims-on-challan>
                  On the job-work challan with the bundles, at the rate they left the store at{trimsValue ? ` — ₹${trimsValue.toLocaleString('en-IN', { maximumFractionDigits: 2 })}, counted in the challan's value` : ''}. Settle them on the challan's page when the unit sends back what is left.
                </p>
              )}
            </div>
          )}
        </Section>
      )}
      <PreviewConfirmDialog
        preview={preview}
        docName={outside ? 'Job Work Challan' : 'Process Transfer'}
        docType={outside ? 'JW' : 'PTC'}
        actionNote={
          outside
            ? 'Sends the pieces out to the unit on this challan.'
            : `Sends the pieces on to ${to?.name ?? 'the next step'}, to be counted in there.`
        }
        onConfirm={(a) => save(a.body)}
      >
        {(_header, a) => <ProcessTransferDocument data={a.sheet} />}
      </PreviewConfirmDialog>
      {leftHere && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-label="Pieces left here">
          <div className="bg-card border-border w-full max-w-md rounded-xl border p-5 shadow-xl">
            <h3 className="text-base font-semibold">
              {leftHere.ids.length} {leftHere.ids.length === 1 ? 'bundle has' : 'bundles have'} pieces left here
            </h3>
            <p className="text-muted-foreground mt-1 text-sm">
              Print a copy sticker for {leftHere.ids.length === 1 ? 'it' : 'them'}? The copy has the same number and QR, so both lots can be scanned.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  const done = leftHere.done
                  setLeftHere(null)
                  done()
                }}
              >
                Not now
              </button>
              <button
                type="button"
                className="btn-primary"
                autoFocus
                onClick={() => {
                  window.open(`/print/bundles?mo=${encodeURIComponent(flow.mo.id)}&ids=${encodeURIComponent(leftHere.ids.join(','))}`, '_blank', 'noopener')
                  const done = leftHere.done
                  setLeftHere(null)
                  done()
                }}
              >
                <Printer size={15} /> Print copy {leftHere.ids.length === 1 ? 'sticker' : 'stickers'}
              </button>
            </div>
          </div>
        </div>
      )}
    </FormFrame>
  )
}
