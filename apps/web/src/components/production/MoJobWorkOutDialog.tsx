'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CheckCircle2, Clock, Factory, Loader2, Printer, Send, Smartphone, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { formatRupees, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SupplierVehicleInput } from '@/components/purchase/SupplierVehicleInput'
import { TransporterSelect } from '@/components/inventory/TransporterSelect'
import { useIssueCart, type IssueWay } from '@/components/inventory/issueCart'
import { IssueChoose, IssueLoading, IssueStepper, goingRows, type IssueStep } from '@/components/inventory/IssueSteps'
import { planRows, type FulfilData, type ProcessLine } from '@/components/inventory/processPlan'
import { IssuePhoneQr } from '@/components/inventory/IssuePhoneQr'
import { sendLinkFor, type SendListResult } from '@/components/inventory/issuePickLink'
import type { ScreenSticker } from '@/components/inventory/StickerScreenQr'

/*
 * An order's Job Work Out (job work design Part 3, 31 Dec 2026, the owner: "no internal requisition for outsourced
 * processes"). The materials of an outside process — or of the complete outsource — go to the job worker on the
 * existing Job Work Out challan, picked exactly as the requisition issue window picks them (the same list, scanning,
 * Issue now, first in first out, Add without scanning):
 *
 *   1 Choose material — what goes out and to whom, then its materials, scanned or typed
 *   2 Check challan   — each store's challan as it will go, run and rolled back on the server; transport, e-way bill
 *   3 Sent            — the challans, to print
 *
 * It sends on the order's approved Job Work Out request (31 Dec 2026, the owner: the MO asks, the store approves,
 * then scans and sends), opened from that request's page; each send is its own challan, one per store it leaves from.
 * Or from the store phone (One QR for all, 31 Dec 2026): at Check challan, Send from phone keeps the send as a list
 * and shows its QR; the phone checks each box at the racks and sends it, and this window shows the challans.
 */

interface Target {
  key: string
  complete: boolean
  operationId: string
  process: string
  stages: string[]
  jobWorker: { id: string; name: string } | null
  rate: number | null
}
interface OutData {
  mo: { id: string; moNumber: string; status: string; totalPlannedQty: number; so: { soNumber: string; customer: { name: string } } | null } | null
  mode: string | null
  targets: Target[]
  target: Target | null
  lines: ProcessLine[]
  fulfil: FulfilData | null
  jobWorkers: Array<{ id: string; name: string }>
  maySend: boolean
}
interface PreviewChallan {
  warehouseId: string
  from: string
  to: string
  waitsForApproval: boolean
  value: number
  eWay: { required: boolean; blocks: boolean; reason: string; typed: boolean }
  lines: Array<{ code: string; item: string; qty: number; unit: string; stickers: number; theirs: boolean }>
}
interface Preview {
  moNumber: string
  process: string
  jobWorker: string
  order: { number: string | null; isNew: boolean }
  challans: PreviewChallan[]
}
/** What goes, as the server takes it: the stickers, and the typed quantities store by store. */
interface SendBody {
  target: string
  jobWorkerId: string
  stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason?: string | null; unscanned?: boolean; unscannedReason?: string | null }>
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number; unscannedReason?: string | null }>
  /** A value per unit typed for a material with none known: the challan then waits for a manager's approval. */
  values?: Array<{ lineId: string; unitValue: number }>
}
interface Sent {
  id: string
  order: { id: string; orderNumber: string; vendor: { name: string } }
  challans: Array<{ id: string; challanNumber: string; status: string; from: string | null; lines: number }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const materials = (n: number) => `${n} ${n === 1 ? 'material' : 'materials'}`
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const twelveDigits = (v: string) => /^\d{12}$/.test(v.replace(/\s/g, ''))

export function MoJobWorkOutDialog({
  moId,
  startTarget,
  request,
  onClose,
  onDone,
}: {
  moId: string
  /** The process to open on (`op:<id>` or `complete`); else the first. */
  startTarget?: string | null
  /** The approved request it sends on: its process and job worker are fixed. */
  request?: { orderNumber: string; jobWorker: { id: string; name: string } } | null
  onClose: () => void
  /** After a send, so the order behind reads again. The window stays open on Sent. */
  onDone: (message: string) => void
}) {
  const [data, setData] = useState<OutData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [targetKey, setTargetKey] = useState<string | null>(startTarget ?? null)
  const [jobWorkerId, setJobWorkerId] = useState('')
  const [step, setStep] = useState<IssueStep>('choose')
  /** unchecked: stickers picked on the screen and not scanned, which only the phone may send (it checks each box). */
  const [preview, setPreview] = useState<{ data: Preview; body: SendBody; unchecked: number; phone: boolean } | null>(null)
  const [phoneQr, setPhoneQr] = useState<{ id: string; url: string; listRef: string; packages: number; materials: number; stickers: ScreenSticker[]; loose: Array<{ item: string; qty: number; unit: string }> } | null>(null)
  const [makingList, setMakingList] = useState(false)
  const [sent, setSent] = useState<{ message: string; doc: Sent } | null>(null)
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const [phoneItem, setPhoneItem] = useState(false)
  const [skipped, setSkipped] = useState<Set<string>>(new Set())
  // A material with no value known (a customer's receipt gave none, or ours is carried at nothing): its value is typed
  // here, once Check challan has said so (31 Dec 2026).
  const [askValue, setAskValue] = useState<string[]>([])
  const [valueOf, setValueOf] = useState<Record<string, string>>({})
  // Dispatch, as Send out asks it.
  const [expectedBackOn, setExpectedBackOn] = useState('')
  const [vehicleNo, setVehicleNo] = useState('')
  const [transporter, setTransporter] = useState('')
  const [lrNumber, setLrNumber] = useState('')
  const [lrDate, setLrDate] = useState('')
  const [notes, setNotes] = useState('')
  /** Each store's challan is a consignment of its own: its e-way bill, where one is needed. */
  const [eWay, setEWay] = useState<Record<string, { no: string; date: string }>>({})
  /** One id until it saves: a double click or a retry sends once. */
  const requestId = useRef(newRequestId())

  const read = useCallback(
    async (key: string | null, opts: { keepWorker?: boolean } = {}) => {
      setLoading(true)
      setError(null)
      try {
        // For a send: what the approved request still lets go, not all the order needs.
        const res = await api.get<{ data: OutData }>(`/production/orders/${moId}/job-work-out?for=send${key ? `&target=${encodeURIComponent(key)}` : ''}`, { fresh: true })
        setData(res.data)
        setTargetKey(res.data.target?.key ?? null)
        if (!opts.keepWorker) setJobWorkerId(request?.jobWorker.id ?? res.data.target?.jobWorker?.id ?? '')
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not open the Job Work Out for this order.')
      } finally {
        setLoading(false)
      }
    },
    [moId, request?.jobWorker.id],
  )
  useEffect(() => {
    void read(startTarget ?? null)
  }, [read, startTarget])

  const rows = useMemo(() => (data?.fulfil ? planRows(data.lines, data.fulfil) : []), [data])
  const bySticker = useMemo(() => new Set(data?.fulfil?.stickers?.bySticker ?? []), [data])
  const byQuantity = useMemo(() => new Set(data?.fulfil?.stickers?.byQuantity ?? []), [data])
  type Row = (typeof rows)[number]
  // The same ways as the issue window: fabric and tagged items by their stickers; an item with stickers any way; else typed.
  const waysOf = (r: Row): IssueWay[] => {
    const stickers = r.stores.some((s) => s.packN > 0 && s.free > 0)
    if (bySticker.has(r.l.id)) return stickers ? ['sticker', 'multi'] : ['sticker']
    // Stickers in store: by them only, never a typed quantity that would take them unscanned (31 Dec 2026, the owner).
    return stickers ? ['sticker', 'multi'] : ['qty']
  }
  const wayOf = (r: Row): IssueWay => (r.stores.some((s) => s.packN > 0 && s.free > 0) || bySticker.has(r.l.id) ? 'sticker' : 'qty')

  // Each sticker checked by the order's own rules, against what is still to send of each material.
  const cart = useIssueCart(moId, {
    one: `/production/orders/${moId}/job-work-out/check-sticker`,
    many: `/production/orders/${moId}/job-work-out/check-stickers`,
    extra: () => ({
      lines: rows.map((r) => ({ id: r.l.id, itemId: r.l.item.id, ownership: r.theirs ? 'CUSTOMER_OWNED' : 'OWNED', ownerCustomerId: r.theirs ? (r.l.ownerCustomer?.id ?? null) : null, owed: r.owed })),
    }),
  })
  // A refusal said before is old once the person changes what goes: a scan, a pick, a quantity or a reason.
  useEffect(() => {
    if (step === 'choose') setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.picks, cart.typed, cart.typedWhy])
  const skip = (lineId: string, on: boolean) =>
    setSkipped((x) => {
      if (x.has(lineId) === on) return x
      const next = new Set(x)
      if (on) next.add(lineId)
      else next.delete(lineId)
      return next
    })

  const mo = data?.mo ?? null
  const target = data?.target ?? null
  const worker = data?.jobWorkers.find((w) => w.id === jobWorkerId) ?? null
  const going = goingRows(cart, rows, wayOf)
  const pending = rows.filter((r) => r.owed > 0).length
  const blockedWhy = !data?.maySend
    ? 'Sending material out is the store’s work: it needs Inventory’s create right.'
    : mo?.status === 'DRAFT'
      ? `Release ${mo.moNumber} first: nothing goes out for a draft order.`
      : !jobWorkerId
        ? 'Pick the job worker it goes to, above.'
        : ''
  const canSend = !!data && !blockedWhy

  const switchTarget = (key: string) => {
    if (key === targetKey) return
    cart.reset()
    setSkipped(new Set())
    setAskValue([])
    setValueOf({})
    setActive(null)
    setPreview(null)
    void read(key)
  }

  const dispatch = () => ({
    expectedBackOn: expectedBackOn || null,
    vehicleNo: vehicleNo.trim() || null,
    transporter: transporter.trim() || null,
    lrNumber: lrNumber.trim() || null,
    lrDate: lrDate || null,
    notes: notes.trim() || null,
    eWayBills: Object.entries(eWay)
      .filter(([, w]) => w.no.trim())
      .map(([warehouseId, w]) => ({ warehouseId, eWayBillNo: w.no.replace(/\s/g, ''), eWayBillDate: w.date || null })),
  })

  /**
   * Choose → Check challan: the list checked here, then the send run and rolled back on the server. phone: on its way
   * to the store phone (One QR for all), so a sticker picked on the screen may wait for the phone to check it.
   */
  const check = async (opts: { phone?: boolean } = {}) => {
    if (busy || !target) return
    setError(null)
    const wrong =
      blockedWhy ||
      (!going.length ? 'Nothing added yet: type a quantity, or scan or add a sticker, for at least one material.' : cart.problemOf(going, wayOf, { typedNeedsWhy: (r) => byQuantity.has(r.l.id), phone: opts.phone })?.text)
    if (wrong) return setError(wrong)
    const untyped = going.find((r) => askValue.includes(r.l.id) && !(Number(valueOf[r.l.id]) > 0))
    if (untyped) return setError(`Type the value per unit of ${untyped.l.item.name}, under What goes out.`)
    const b = cart.body(going, wayOf)
    const unchecked = cart.picks.filter((p) => p.via === 'pick' && b.stickers.some((s) => s.packageId === p.packageId)).length
    const body: SendBody = {
      target: target.key,
      jobWorkerId,
      // Added without scanning, and why: kept on the challan's note.
      stickers: b.stickers.map((s) => ({ packageId: s.packageId, lineId: s.lineId, qty: s.qty, fifoReason: s.fifoReason ?? null, ...(s.unscanned ? { unscanned: true, unscannedReason: s.unscannedReason ?? null } : {}) })),
      lines: b.lines,
      values: going.filter((r) => askValue.includes(r.l.id) && Number(valueOf[r.l.id]) > 0).map((r) => ({ lineId: r.l.id, unitValue: Number(valueOf[r.l.id]) })),
    }
    setBusy(true)
    try {
      const res = await api.post<{ data: Preview }>(`/production/orders/${moId}/job-work-out/preview`, { ...body, ...dispatch() })
      setPreview({ data: res.data, body, unchecked, phone: !!opts.phone })
      setStep('check')
    } catch (err) {
      // No value known for a material: its box opens under What goes out, for the value to be typed.
      const missing = err instanceof ApiError && err.code === 'VALUE_MISSING' ? (err.data as { itemId?: string; theirs?: boolean } | undefined) : undefined
      const asked = missing?.itemId ? going.filter((r) => r.l.item.id === missing.itemId && (r.l.ownership === 'CUSTOMER_OWNED') === !!missing.theirs) : []
      if (asked.length) {
        setAskValue((xs) => [...new Set([...xs, ...asked.map((r) => r.l.id)])])
        setError(`${err instanceof ApiError ? err.message : ''} Type it under What goes out, then press Check challan again.`.trim())
        return
      }
      setError(err instanceof ApiError ? err.message : 'Could not prepare the challan.')
      // The stock may have moved since the window read it.
      void read(target.key, { keepWorker: true })
    } finally {
      setBusy(false)
    }
  }

  /** What stops Send out at Check challan, in words. */
  const eWayProblem = (() => {
    if (!preview) return null
    for (const c of preview.data.challans) {
      const typed = eWay[c.warehouseId]?.no.replace(/\s/g, '') ?? ''
      if (typed && !twelveDigits(typed)) return `${c.from}: an e-way bill number is 12 digits.`
      if (c.eWay.required && c.eWay.blocks && !typed) return `${c.from}: ${c.eWay.reason}. Type its e-way bill number to send it.`
    }
    return null
  })()

  const send = async () => {
    if (!preview || busy) return
    if (eWayProblem) return setError(eWayProblem)
    if (preview.unchecked) return setError(`${preview.unchecked} picked on the screen ${preview.unchecked === 1 ? 'is' : 'are'} not scanned yet: Send from phone checks each box there, or go back and scan them.`)
    setError(null)
    setBusy(true)
    try {
      const res = await api.post<{ message: string; data: Sent }>(`/production/orders/${moId}/job-work-out`, { ...preview.body, ...dispatch(), requestId: requestId.current })
      requestId.current = newRequestId()
      setSent({ message: res.message, doc: res.data })
      setStep('done')
      cart.reset()
      setSkipped(new Set())
      onDone(res.message)
      void read(preview.body.target, { keepWorker: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send it out. Nothing left the store.')
    } finally {
      setBusy(false)
    }
  }

  /** Check challan → the store phone: the send kept as a list, and its one QR shown (One QR for all, 31 Dec 2026). */
  const sendFromPhone = async () => {
    if (!preview || busy || makingList) return
    if (eWayProblem) return setError(eWayProblem)
    setError(null)
    setMakingList(true)
    try {
      const res = await api.post<{ data: { id: string; ref: string; qr: Record<string, string> } }>(`/production/orders/${moId}/job-work-out/pick-lists`, { ...preview.body, ...dispatch() })
      const stickers = preview.body.stickers.flatMap((s) => {
        const p = cart.picks.find((x) => x.packageId === s.packageId)
        return p ? [{ code: p.code, qr: res.data.qr?.[s.packageId], number: p.code.match(/\d{4}-\d{5}$/)?.[0] ?? p.code, item: p.item.trim(), qty: s.qty, unit: p.unit, scanned: p.via === 'scan', store: p.store }] : []
      })
      const loose = preview.body.lines.map((l) => {
        const r = rows.find((x) => x.l.id === l.lineId)
        return { item: r?.l.item.name.trim() ?? '', qty: l.issueQty, unit: r?.unit ?? '' }
      })
      const materialsN = new Set([...preview.body.stickers.map((s) => s.lineId), ...preview.body.lines.map((l) => l.lineId)]).size
      setPhoneQr({ id: res.data.id, url: sendLinkFor(moId, res.data.id), listRef: res.data.ref, packages: preview.body.stickers.length + preview.body.lines.length, materials: materialsN, stickers, loose })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not make the list for the phone. Try again.')
    } finally {
      setMakingList(false)
    }
  }
  /** The phone sent it: its challans, read off the list. */
  const sentFromPhone = async (listId: string) => {
    setPhoneQr(null)
    try {
      const res = await api.get<{ data: { result: SendListResult | null } }>(`/production/orders/${moId}/job-work-out/pick-lists/${listId}/state`, { fresh: true })
      const r = res.data.result
      if (r) {
        const message = `Sent from the phone: ${r.challans.map((c) => c.challanNumber).join(', ')} to ${r.order.vendor.name} on ${r.order.orderNumber}.`
        setSent({ message, doc: { id: r.order.id, order: r.order, challans: r.challans } })
        setStep('done')
        onDone(message)
      }
    } catch {
      setError('Sent from the phone. Close this window to see its challans on the order.')
    }
    requestId.current = newRequestId()
    cart.reset()
    setSkipped(new Set())
    void read(preview?.body.target ?? target?.key ?? null, { keepWorker: true })
  }
  const sendOutButton = (main: boolean) => (
    <button type="button" className={main ? 'btn-primary' : 'btn-secondary'} onClick={() => void send()} disabled={busy || !preview} data-jwo-send>
      {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Send out
    </button>
  )
  const phoneButton = (main: boolean) => (
    <button
      type="button"
      className={main ? 'btn-primary' : 'btn-secondary'}
      onClick={() => void sendFromPhone()}
      disabled={busy || makingList || !preview}
      title="Take this send to the racks on the store phone: one QR for the whole list; check each box there and press Send on the phone"
      data-jwo-phone
    >
      {makingList ? <Loader2 size={15} className="animate-spin" /> : <Smartphone size={15} />} Send from phone
    </button>
  )

  // ─── What goes out, and to whom ───
  const header = data && target && (
    <Section icon={Factory} title="What goes out">
      <div className="space-y-3" data-jwo-target>
        {data.targets.length > 1 && !request && (
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Outside process">
            {data.targets.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={t.key === target.key}
                className={`rounded-lg border px-3 py-2 text-left text-sm transition-colors ${t.key === target.key ? 'border-primary bg-primary/10 text-foreground' : 'border-border hover:bg-secondary/60 text-muted-foreground'}`}
                onClick={() => switchTarget(t.key)}
                disabled={busy || step !== 'choose'}
                data-jwo-target-key={t.key}
              >
                <span className="block font-semibold">{t.process}</span>
                <span className="block text-xs">{t.jobWorker?.name ?? 'Job worker not named'}</span>
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="border-border bg-secondary/40 rounded-lg border px-3 py-2">
            <div className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{target.complete ? 'Complete outsource' : 'Outside process'}</div>
            <div className="text-foreground mt-0.5 font-semibold">{target.complete ? target.stages.join(' → ') : target.process}</div>
            <div className="text-muted-foreground text-xs">
              {target.complete ? 'At the job worker. Final QC and packing are done here when the garments come back.' : `Only the materials for ${target.process} go; the rest is issued to our floor on requisitions.`}
              {target.rate != null && mo ? ` · ${formatRupees(target.rate)}/pc × ${fmt(mo.totalPlannedQty)} pcs` : ''}
            </div>
          </div>
          <label className="block min-w-0">
            <span className="form-label">Job worker</span>
            <select className="form-input" value={jobWorkerId} onChange={(e) => setJobWorkerId(e.target.value)} disabled={step !== 'choose' || !!request} aria-label="Job worker" data-jwo-worker>
              <option value="">Pick the job worker</option>
              {data.jobWorkers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                  {w.id === target.jobWorker?.id ? ' (on the order)' : ''}
                </option>
              ))}
            </select>
            {request && <span className="text-muted-foreground mt-1 block text-[11px]">As {request.orderNumber} asks.</span>}
            {!request && target.jobWorker && jobWorkerId && jobWorkerId !== target.jobWorker.id && (
              <span className="warn-text mt-1 block text-[11px] leading-snug">
                The order names {target.jobWorker.name}. Sending to {worker?.name ?? 'another'} splits the work: their job work order carries no rate until one is set.
              </span>
            )}
          </label>
        </div>
        {askValue.length > 0 && (
          <div className="border-border space-y-2 border-t pt-3" data-jwo-values>
            <p className="text-muted-foreground text-xs">
              No value is known for {askValue.length === 1 ? 'this material' : 'these materials'}. Type its value per unit for the challan: the challan then waits for a manager to approve it before the goods leave.
            </p>
            {rows
              .filter((r) => askValue.includes(r.l.id))
              .map((r) => (
                <label key={r.l.id} className="flex flex-wrap items-center gap-3">
                  <span className="text-foreground min-w-0 flex-1 text-sm">
                    {r.l.item.name}{' '}
                    <span className="text-muted-foreground text-xs">
                      {r.l.item.code}
                      {r.l.ownership === 'CUSTOMER_OWNED' ? ` · ${r.l.ownerCustomer?.name ?? 'the customer'}'s` : ''}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="text-muted-foreground text-sm">₹</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      inputMode="decimal"
                      className="form-input h-9 w-32 text-right tabular-nums"
                      value={valueOf[r.l.id] ?? ''}
                      onChange={(e) => setValueOf((v) => ({ ...v, [r.l.id]: e.target.value }))}
                      disabled={step !== 'choose'}
                      aria-label={`Value per ${r.l.item.uom.symbol} of ${r.l.item.name}`}
                      data-jwo-value={r.l.item.code}
                    />
                    <span className="text-muted-foreground text-sm">per {r.l.item.uom.symbol}</span>
                  </span>
                </label>
              ))}
          </div>
        )}
      </div>
    </Section>
  )

  // ─── Check challan ───
  const checkView = preview && (
    <div className="space-y-4" data-jwo-check>
      <div className="border-border bg-card flex flex-wrap items-start gap-3 rounded-xl border px-4 py-3">
        <Truck size={18} className="text-primary mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="text-foreground font-semibold">
            {preview.data.challans.length === 1 ? 'One challan' : `${preview.data.challans.length} challans, one for each store`} to {preview.data.jobWorker}, for {preview.data.process} of {preview.data.moNumber}
          </p>
          <p className="text-muted-foreground">
            On {preview.data.order.number ?? request?.orderNumber}, the approved request: this send is a challan of its own. Nothing has left the store yet.
          </p>
        </div>
      </div>
      {preview.data.challans.map((c) => (
        <Section key={c.warehouseId} icon={Send} title={`From ${c.from}`}>
          <div className="space-y-3" data-jwo-challan={c.from}>
            <table className="w-full text-sm">
              <thead className="text-muted-foreground text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="py-1.5 text-left font-semibold">Material</th>
                  <th className="py-1.5 text-right font-semibold">Quantity</th>
                  <th className="py-1.5 text-right font-semibold">Stickers</th>
                </tr>
              </thead>
              <tbody>
                {c.lines.map((l) => (
                  <tr key={l.code} className="border-border border-t">
                    <td className="py-1.5">
                      <span className="text-foreground font-medium">{l.item}</span> <span className="text-muted-foreground font-mono text-xs">{l.code}</span>
                      {l.theirs && <span className="ml-1.5 text-xs text-sky-600">customer&apos;s own</span>}
                    </td>
                    <td className="py-1.5 text-right font-semibold tabular-nums">
                      {fmt(l.qty)} <span className="font-normal">{l.unit}</span>
                    </td>
                    <td className="text-muted-foreground py-1.5 text-right tabular-nums">{l.stickers || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-muted-foreground text-xs">
              To {c.to} · value {formatRupees(c.value)}
              {c.waitsForApproval && (
                <span className="warn-text ml-1.5 inline-flex items-center gap-1">
                  <Clock size={12} /> waits for a manager to approve it before it leaves
                </span>
              )}
            </p>
            <div className={`rounded-md border px-3 py-2 text-xs ${c.eWay.required && c.eWay.blocks ? 'border-red-500/40 bg-red-500/5 text-red-500' : c.eWay.required ? 'border-amber-500/40 bg-amber-500/5 text-amber-600' : 'border-border bg-muted/30 text-muted-foreground'}`}>
              <span className="font-medium">E-way bill</span> · {c.eWay.reason}
            </div>
            {c.eWay.required && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block min-w-0">
                  <span className="form-label">E-way bill no.</span>
                  <input
                    className="form-input"
                    value={eWay[c.warehouseId]?.no ?? ''}
                    onChange={(e) => setEWay((m) => ({ ...m, [c.warehouseId]: { no: e.target.value, date: m[c.warehouseId]?.date ?? localDay() } }))}
                    placeholder="12 digits"
                    data-jwo-eway={c.from}
                  />
                </label>
                <label className="block min-w-0">
                  <span className="form-label">E-way bill date</span>
                  <input type="date" className="form-input" value={eWay[c.warehouseId]?.date ?? ''} onChange={(e) => setEWay((m) => ({ ...m, [c.warehouseId]: { no: m[c.warehouseId]?.no ?? '', date: e.target.value } }))} />
                </label>
              </div>
            )}
          </div>
        </Section>
      ))}
      <Section icon={Truck} title="Dispatch">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block min-w-0">
            <span className="form-label">Expected back</span>
            <input type="date" className="form-input" value={expectedBackOn} min={localDay()} onChange={(e) => setExpectedBackOn(e.target.value)} />
          </label>
          <div className="block min-w-0">
            <span className="form-label">Vehicle number</span>
            <SupplierVehicleInput
              supplierId={jobWorkerId || null}
              supplierName={worker?.name ?? null}
              value={vehicleNo}
              onChange={setVehicleNo}
              className="form-input placeholder:text-muted-foreground/60"
              emptyHint="Pick the job worker first"
              listUrl={(id) => `/inventory/job-work/vehicles/${id}`}
            />
          </div>
          <div className="block min-w-0">
            <span className="form-label">Transporter</span>
            {/* Masters → Transporters, as Send out and Job Work In have it (owner, 2 Jan 2027). */}
            <TransporterSelect value={transporter} onChange={setTransporter} />
          </div>
          <label className="block min-w-0">
            <span className="form-label">LR number</span>
            <input className="form-input" value={lrNumber} onChange={(e) => setLrNumber(e.target.value)} placeholder="From the transporter's receipt" maxLength={50} />
          </label>
          <label className="block min-w-0">
            <span className="form-label">LR date</span>
            <input type="date" className="form-input" value={lrDate} onChange={(e) => setLrDate(e.target.value)} />
          </label>
          <label className="block min-w-0 sm:col-span-2 lg:col-span-3">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything the job worker should know" maxLength={1000} />
          </label>
        </div>
      </Section>
      <button type="button" className="text-primary flex items-center gap-1.5 text-sm font-medium hover:underline" onClick={() => (setStep('choose'), setError(null))} disabled={busy}>
        <ArrowLeft size={14} /> Back to the materials
      </button>
    </div>
  )

  // ─── Sent ───
  const doneView = sent && (
    <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-border bg-card px-6 py-6" data-jwo-done>
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
          <CheckCircle2 size={22} />
        </span>
        <div className="min-w-0">
          <h3 className="text-foreground text-lg font-semibold">Sent to {sent.doc.order.vendor.name}</h3>
          <p className="text-muted-foreground text-sm">{sent.message}</p>
        </div>
      </div>
      <ul className="divide-border border-border divide-y overflow-hidden rounded-lg border">
        {sent.doc.challans.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5" data-jwo-sent={c.challanNumber}>
            <span className="min-w-0 flex-1">
              <span className="text-foreground block font-mono font-semibold">{c.challanNumber}</span>
              <span className="text-muted-foreground block text-xs">
                {c.from ? `From ${c.from} · ` : ''}
                {materials(c.lines)}
                {c.status === 'PENDING_APPROVAL' ? ' · waiting for approval' : ''}
              </span>
            </span>
            <a href={`/print/job-work/${c.id}`} target="_blank" rel="noreferrer" className="btn-secondary h-8 px-3 text-xs">
              <Printer size={13} /> Print challan
            </a>
          </li>
        ))}
      </ul>
      {!request && (
        <p className="text-sm">
          <Link href={`/inventory/job-work/orders/${sent.doc.order.id}`} className="text-primary font-medium hover:underline">
            Open {sent.doc.order.orderNumber}
          </Link>
          <span className="text-muted-foreground"> — receiving back, QC and settling are done there.</span>
        </p>
      )}
    </div>
  )

  const primary =
    step === 'done' ? (
      pending > 0 ? (
        <button type="button" className="btn-primary" onClick={() => (setSent(null), setPreview(null), setStep('choose'))} data-jwo-more>
          <Send size={15} /> Send more
        </button>
      ) : (
        <button type="button" className="btn-primary" onClick={onClose}>
          Done
        </button>
      )
    ) : step === 'check' ? (
      preview?.unchecked || preview?.phone ? (
        phoneButton(true)
      ) : (
        sendOutButton(true)
      )
    ) : (
      <button type="button" className="btn-primary" onClick={() => void check()} disabled={busy || loading || !data || !target} data-jwo-check-challan>
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />}
        Check challan{going.length ? ` · ${materials(going.length)}` : ''}
      </button>
    )

  return (
    <FormFrame
      icon={Truck}
      title="Job Work Out"
      subtitle={mo ? `${mo.moNumber}${target ? ` · ${target.process}` : ''}${mo.so ? ` · ${mo.so.customer.name}` : ''}` : 'Sending an order’s materials to the job worker'}
      width="max-w-none"
      sheet
      headerExtra={<IssueStepper step={step} send className="mr-3 hidden lg:flex" />}
      primary={primary}
      primaryInHeader={false}
      footer={
        step === 'check' && preview && !preview.unchecked ? (
          preview.phone ? sendOutButton(false) : phoneButton(false)
        ) : step === 'choose' && canSend && going.length ? (
          // One QR for all: Check challan first (each store's challan, its e-way bill), then the QR for the phone.
          <button type="button" className="btn-secondary" onClick={() => void check({ phone: true })} disabled={busy || loading} title="One QR for the whole send: check the challan here, then the store phone checks each box and sends it" data-jwo-phone-choose>
            <Smartphone size={15} /> Send from phone
          </button>
        ) : null
      }
      footerNote={
        step === 'check'
          ? (eWayProblem ??
            (preview?.unchecked
              ? `${preview.unchecked} picked on the screen ${preview.unchecked === 1 ? 'is' : 'are'} not scanned yet: Send from phone, and check each box at the racks.`
              : 'Check each challan, then press Send out, or Send from phone. Nothing has left the store yet.'))
          : step === 'choose' && going.length
            ? `${materials(going.length)} ready to send`
            : null
      }
      error={error}
      onClose={onClose}
      busy={busy}
    >
      <div className="space-y-4" data-mo-job-work-out>
        <IssueStepper step={step} send className="lg:hidden" />
        {phoneQr && mo && (
          <IssuePhoneQr
            send
            mrId={moId}
            mrNumber={mo.moNumber}
            url={phoneQr.url}
            listRef={phoneQr.listRef}
            packages={phoneQr.packages}
            materials={phoneQr.materials}
            stickers={phoneQr.stickers}
            loose={phoneQr.loose}
            watch={async () => {
              const r = await api.get<{ data: { issuedAt: string | null } }>(`/production/orders/${moId}/job-work-out/pick-lists/${phoneQr.id}/state`, { fresh: true })
              return !!r.data.issuedAt
            }}
            onClose={() => setPhoneQr(null)}
            onIssued={() => void sentFromPhone(phoneQr.id)}
          />
        )}
        {loading && !data ? (
          <IssueLoading />
        ) : !data ? null : !target ? (
          <div className="border-border bg-card rounded-xl border px-5 py-6 text-sm" data-jwo-nothing>
            <p className="text-foreground font-semibold">Nothing on {mo?.moNumber ?? 'this order'} is done outside.</p>
            <p className="text-muted-foreground mt-1">Its materials go to our floor on requisitions, from the Materials tab. Choose Some processes outside or Complete outsource on the order to send work out.</p>
          </div>
        ) : step === 'done' ? (
          doneView
        ) : (
          <>
            {step === 'choose' && header}
            {step === 'check' ? (
              checkView
            ) : !rows.length ? (
              <div className="border-border bg-card flex items-start gap-3 rounded-xl border px-5 py-4 text-sm">
                <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" />
                <span>No material of {mo?.moNumber} is for {target.process}. Check the BOM, or each material&apos;s process on the Materials tab.</span>
              </div>
            ) : (
              <IssueChoose
                mrId={moId}
                pickScope={{ moId }}
                send
                rows={rows}
                cart={cart}
                byQuantity={byQuantity}
                wayOf={wayOf}
                waysOf={waysOf}
                loose={[]}
                canIssue={canSend}
                blockedWhy={blockedWhy}
                active={active ?? rows.find((r) => r.owed > 0 && r.free > 0)?.l.id ?? rows.find((r) => r.owed > 0)?.l.id ?? null}
                onActive={setActive}
                phoneItem={phoneItem}
                onPhoneItem={setPhoneItem}
                // One QR for all: on to Check challan, where the whole send goes to the store phone.
                onAllAtOnce={canSend && going.length ? () => void check({ phone: true }) : undefined}
                skipped={skipped}
                onSkip={skip}
              />
            )}
          </>
        )}
      </div>
    </FormFrame>
  )
}
