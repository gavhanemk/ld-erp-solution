'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardList, Loader2, Plus, Shirt, Trash2 } from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { everyItem } from '@/lib/items'
import { newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { itemLabel, qty, rateText, type JobWorkMode, type JobWorkOrder, type JobWorkType, type RateBasis } from './orderTypes'
import { JOB_WORK_TYPE_HINTS, JOB_WORK_TYPE_WORDS } from './MustComeBack'
import { PreviewConfirmDialog, usePreviewConfirm } from '@/components/print/preview'
import { JobWorkOrderDocument, type JobWorkOrderPrint } from '@/components/print/docs/JobWorkOrderDocument'

/*
 * Create a job work order, or change one still a draft (docs/15 §8.3).
 *
 * The clerk picks the job worker and the process; the rate comes from the rate
 * card (or the process) and is shown, never typed — changing it is an approved
 * amendment on the order. The loss allowed and whether what comes back is
 * inspected start from the card and the process, and may be changed while the
 * order is a draft. What goes out is a line per item; on a process that makes
 * something else (fabric → cut sets) each line also says what comes back.
 */

type ItemRow = { id: string; code: string; name: string; color?: string | null; uom?: { symbol: string } | null; category?: { name: string } | null }
type Supplier = { id: string; code: string; name: string; isJobWorker?: boolean; isActive?: boolean }
type Process = { id: string; code: string; name: string; isActive?: boolean }
type MoOption = { id: string; moNumber: string; customer: string | null; customerId: string | null; isJobWork: boolean; soNumber: string | null; status: string }
type SoOption = { id: string; soNumber: string; isJobWork: boolean; customerId: string; customer: { name: string } }
type Preview = {
  rate: number | null
  basis: RateBasis
  rateSource: string | null
  needsRate: boolean
  lossNormPct: number
  inspectionRequired: boolean
  mode: JobWorkMode
  dueBack: string | null
}

type Line = {
  key: string
  inputItemId: string
  plannedQty: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  outputItemId: string
  /** Output per one unit of input; blank = from the MO's BOM. */
  yieldPerInput: string
  notes: string
}

const newLine = (ownership: Line['ownership'] = 'OWNED'): Line => ({
  key: Math.random().toString(36).slice(2),
  inputItemId: '',
  plannedQty: '',
  ownership,
  outputItemId: '',
  yieldPerInput: '',
  notes: '',
})

const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : '')

/** One row of what must come back (Part A, 2 Jan 2027): the item, its colour and size, how many; a fabric process's rolls. */
type OutRow = { key: string; itemId: string; color: string; sizeId: string; qty: string; rolls: string }
const newOut = (): OutRow => ({ key: Math.random().toString(36).slice(2), itemId: '', color: '', sizeId: '', qty: '', rolls: '' })
type SizeOption = { id: string; code: string; sizeGroup?: { name: string } | null }

export function JobWorkOrderDialog({
  order,
  startWorkerId,
  onClose,
  onSaved,
}: {
  /** A draft to change; left out for a new order. */
  order?: JobWorkOrder
  /** A new order from Send out: its job worker picked already. */
  startWorkerId?: string
  onClose: () => void
  onSaved: (order: JobWorkOrder, message: string) => void
}) {
  const editing = !!order
  const [workers, setWorkers] = useState<Supplier[]>([])
  const [processes, setProcesses] = useState<Process[]>([])
  const [items, setItems] = useState<ItemRow[]>([])
  const [mos, setMos] = useState<MoOption[]>([])
  const [sos, setSos] = useState<SoOption[]>([])
  const [loading, setLoading] = useState(true)

  const [jobWorkerId, setJobWorkerId] = useState(order?.jobWorker.id ?? startWorkerId ?? '')
  // What kind of job work, and what must come back (Part A): both needed before the order is confirmed.
  const [workType, setWorkType] = useState<JobWorkType | ''>(order?.workType ?? '')
  const [outRows, setOutRows] = useState<OutRow[]>(
    order?.outputs?.length
      ? order.outputs.map((x) => ({ key: x.id, itemId: x.item?.id ?? '', color: x.color ?? '', sizeId: x.size?.id ?? '', qty: String(x.qty), rolls: x.rolls != null ? String(x.rolls) : '' }))
      : [newOut()],
  )
  const [sizes, setSizes] = useState<SizeOption[]>([])
  const [operationId, setOperationId] = useState(order?.process?.id ?? '')
  const [forKind, setForKind] = useState<'STOCK' | 'MO' | 'SO'>(order?.mo ? 'MO' : order?.so ? 'SO' : 'STOCK')
  const [moId, setMoId] = useState(order?.mo?.id ?? '')
  const [soId, setSoId] = useState(order?.mo ? '' : (order?.so?.id ?? ''))
  const [expectedBy, setExpectedBy] = useState(day(order?.expectedBy))
  const [notes, setNotes] = useState(order?.notes ?? '')
  const [lossNorm, setLossNorm] = useState(order ? String(order.lossNormPct) : '')
  const [lossTouched, setLossTouched] = useState(editing)
  const [inspect, setInspect] = useState(order?.inspectionRequired ?? true)
  const [inspectTouched, setInspectTouched] = useState(editing)
  const [lines, setLines] = useState<Line[]>(
    order?.lines.length
      ? order.lines.map((l) => ({
          key: l.id,
          inputItemId: l.inputItem.id,
          plannedQty: String(l.plannedQty),
          ownership: l.ownership,
          outputItemId: l.outputItem.id,
          yieldPerInput: order.mode === 'CONVERTS' ? String(l.yieldPerInput) : '',
          notes: l.notes ?? '',
        }))
      : [newLine()],
  )
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [missing, setMissing] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<null | 'draft' | 'release'>(null)
  /** The order is being drawn on the server for the preview. */
  const [drawing, setDrawing] = useState(false)
  const sheetPreview = usePreviewConfirm<{ release: boolean; sheet: JobWorkOrderPrint; body: ReturnType<typeof bodyOf> }>()
  const requestId = useRef(newRequestId())
  const missingRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    void Promise.all([
      api.get<{ data: Supplier[] }>('/masters/suppliers?limit=200&active=true&isJobWorker=true').catch(() => ({ data: [] as Supplier[] })),
      api.get<{ data: Process[] }>('/masters/operations?limit=500&active=true').catch(() => ({ data: [] as Process[] })),
      everyItem<ItemRow>({ active: true }).catch(() => [] as ItemRow[]),
      api.get<{ data: MoOption[] }>('/production/orders?open=1&limit=200').catch(() => ({ data: [] as MoOption[] })),
      api.get<{ data: SoOption[] }>('/sales/orders/options?open=1').catch(() => ({ data: [] as SoOption[] })),
      api.get<{ data: SizeOption[] }>('/masters/sizes?limit=500&sort=sequence&order=asc').catch(() => ({ data: [] as SizeOption[] })),
    ]).then(async ([s, p, i, m, o, z]) => {
      // The draft's own MO or sales order, read by its id when it is not on the lists' first page:
      // without it "whose" is lost and the save would turn the customer's material into ours.
      const moOwn = order?.mo?.id && !m.data.some((x) => x.id === order.mo!.id)
        ? (await api.get<{ data: MoOption[] }>(`/production/orders?id=${order.mo.id}&limit=1`).catch(() => ({ data: [] as MoOption[] }))).data
        : []
      const soOwn = order?.so?.id && !order.mo && !o.data.some((x) => x.id === order.so!.id)
        ? (await api.get<{ data: SoOption[] }>(`/sales/orders/options?id=${order.so.id}`).catch(() => ({ data: [] as SoOption[] }))).data
        : []
      m = { data: [...m.data, ...moOwn] }
      o = { data: [...o.data, ...soOwn] }
      if (!live) return
      // A draft keeps its job worker on the list even if they are no longer marked one.
      setWorkers(order && !s.data.some((x) => x.id === order.jobWorker.id) ? [...s.data, order.jobWorker] : s.data)
      setProcesses(p.data)
      setItems(i)
      // A finished or closed order takes no more work.
      setMos(m.data.filter((x) => !['COMPLETED', 'CLOSED'].includes(x.status) || x.id === order?.mo?.id))
      setSos(o.data)
      setSizes(z.data)
      setLoading(false)
    })
    return () => {
      live = false
    }
  }, [order])

  const itemOf = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const mo = mos.find((m) => m.id === moId)
  const so = sos.find((s) => s.id === soId)
  // Whose material may go out: on a job-work order, the customer's as well as ours.
  const jobWorkFor =
    forKind === 'MO' && mo?.isJobWork && mo.customerId
      ? { id: mo.customerId, name: mo.customer ?? 'the customer' }
      : forKind === 'SO' && so?.isJobWork
        ? { id: so.customerId, name: so.customer.name }
        : null

  // The rate, loss norm, inspection and due back a new order would start with.
  const itemIds = [...new Set(lines.map((l) => l.inputItemId).filter(Boolean))]
  const lookupKey = [jobWorkerId, operationId, forKind === 'MO' ? moId : '', itemIds.sort().join(',')].join('|')
  const savedKey = order
    ? [order.jobWorker.id, order.process?.id ?? '', order.mo?.id ?? '', [...new Set(order.lines.map((l) => l.inputItem.id))].sort().join(',')].join('|')
    : null
  useEffect(() => {
    if (!jobWorkerId || !operationId) {
      setPreview(null)
      return
    }
    let live = true
    setPreviewing(true)
    const q = new URLSearchParams({ jobWorkerId, operationId })
    if (forKind === 'MO' && moId) q.set('moId', moId)
    if (itemIds.length) q.set('itemIds', itemIds.join(','))
    const t = setTimeout(() => {
      api
        .get<{ data: Preview }>(`/inventory/job-work/orders/rate-preview?${q.toString()}`)
        .then((r) => {
          if (!live) return
          setPreview(r.data)
          // A new order starts from what the card and the process say, until the clerk changes it.
          if (!lossTouched) setLossNorm(String(r.data.lossNormPct))
          if (!inspectTouched) setInspect(r.data.inspectionRequired)
          if (!editing && !expectedBy && r.data.dueBack) setExpectedBy(day(r.data.dueBack))
        })
        .catch(() => live && setPreview(null))
        .finally(() => live && setPreviewing(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupKey])

  const mode: JobWorkMode = preview?.mode ?? order?.mode ?? 'SAME_ITEM'
  const converts = mode === 'CONVERTS'
  // What the order will carry: a changed draft keeps its rate unless what it was looked up by changed.
  const keepsSaved = !!order && (order.rateByHand || savedKey === lookupKey)
  const shownRate = keepsSaved
    ? { rate: order!.rate, basis: order!.rateBasis, source: order!.rateSource, needsRate: order!.needsRate }
    : preview
      ? { rate: preview.rate, basis: preview.basis, source: preview.rateSource, needsRate: preview.needsRate }
      : null

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))

  const fabricProcess = workType === 'FABRIC_PROCESS'
  const outsFilled = outRows.filter((r) => r.itemId || r.qty)
  const setOut = (key: string, patch: Partial<OutRow>) => setOutRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  /** What comes back, from what goes out: the same items and quantities (a piece or fabric process). */
  const outsFromLines = () =>
    setOutRows(
      lines
        .filter((l) => l.inputItemId && Number(l.plannedQty) > 0)
        .map((l) => ({ ...newOut(), itemId: converts && l.outputItemId ? l.outputItemId : l.inputItemId, qty: String(converts && Number(l.yieldPerInput) > 0 ? Math.round(Number(l.plannedQty) * Number(l.yieldPerInput) * 1000) / 1000 : l.plannedQty) })),
    )

  const check = (release = false) => {
    const gaps: string[] = []
    if (!jobWorkerId) gaps.push('the job worker')
    // Confirmed only with its type and what must come back (owner, 2 Jan 2027); a draft may wait for them.
    if (release && !workType) gaps.push('the job work type')
    outsFilled.forEach((r, i) => {
      if (!r.itemId) gaps.push(`what must come back, row ${i + 1}: the item`)
      if (!(Number(r.qty) > 0)) gaps.push(`what must come back, row ${i + 1}: how many`)
    })
    if (release && !outsFilled.length) gaps.push('what must come back')
    if (!operationId) gaps.push('the process')
    if (forKind === 'MO' && !moId) gaps.push('the manufacturing order it is for')
    if (forKind === 'SO' && !soId) gaps.push('the sales order it is for')
    const used = lines.filter((l) => l.inputItemId || l.plannedQty)
    if (!used.length) gaps.push('what goes out')
    used.forEach((l, i) => {
      if (!l.inputItemId) gaps.push(`line ${i + 1}: the item`)
      if (!(Number(l.plannedQty) > 0)) gaps.push(`line ${i + 1}: how much`)
      if (converts && !l.outputItemId) gaps.push(`line ${i + 1}: what comes back`)
    })
    return gaps
  }

  /** The order as the server is sent it: by the preview, and by the save. */
  const bodyOf = () => ({
      jobWorkerId,
      operationId,
      moId: forKind === 'MO' ? moId : null,
      soId: forKind === 'SO' ? soId : null,
      expectedBy: expectedBy || null,
      notes: notes.trim() || null,
      workType: workType || null,
      outputs: outsFilled
        .filter((r) => r.itemId && Number(r.qty) > 0)
        .map((r) => ({ itemId: r.itemId, color: r.color.trim() || null, sizeId: r.sizeId || null, qty: Number(r.qty), rolls: fabricProcess && Number(r.rolls) > 0 ? Math.round(Number(r.rolls)) : null })),
      ...(lossTouched && lossNorm !== '' ? { lossNormPct: Number(lossNorm) } : {}),
      ...(inspectTouched ? { inspectionRequired: inspect } : {}),
      lines: lines
        .filter((l) => l.inputItemId)
        .map((l) => ({
          inputItemId: l.inputItemId,
          plannedQty: Number(l.plannedQty),
          ownership: jobWorkFor ? l.ownership : 'OWNED',
          ownerCustomerId: jobWorkFor && l.ownership === 'CUSTOMER_OWNED' ? jobWorkFor.id : null,
          ...(converts ? { outputItemId: l.outputItemId, yieldPerInput: l.yieldPerInput ? Number(l.yieldPerInput) : null } : {}),
          notes: l.notes.trim() || null,
        })),
      })

  /**
   * Save changes: the form's checks, then the order as it will print (16 Dec
   * 2026). The server runs this very save and rolls it back to draw it —
   * nothing is kept — so what it would refuse is said here, before any
   * preview. Confirm & Save there sends exactly what was previewed. A new
   * order (made from Send out since #179) saves as before.
   */
  const attempt = async (release: boolean) => {
    if (!editing) return void save(release)
    if (saving || drawing) return
    const gaps = check(release)
    setMissing(gaps)
    if (gaps.length) {
      setTimeout(() => missingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
      return
    }
    setError(null)
    setDrawing(true)
    try {
      const body = bodyOf()
      const res = await api.post<{ data: JobWorkOrderPrint }>(`/inventory/job-work/orders/${order!.id}/preview`, body)
      sheetPreview.open({ release, sheet: res.data, body })
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setDrawing(false)
    }
  }

  /** `previewed`: exactly what the preview showed. */
  const save = async (release: boolean, previewed?: ReturnType<typeof bodyOf>) => {
    const gaps = previewed ? [] : check(release)
    setMissing(gaps)
    if (gaps.length) {
      setTimeout(() => missingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
      return
    }
    setSaving(release ? 'release' : 'draft')
    setError(null)
    const body = previewed ?? bodyOf()
    try {
      const res = editing
        ? await api.patch<{ data: JobWorkOrder; message: string }>(`/inventory/job-work/orders/${order!.id}`, body)
        : await api.post<{ data: JobWorkOrder; message: string }>('/inventory/job-work/orders', { ...body, release, requestId: requestId.current })
      onSaved(res.data, res.message)
    } catch (err) {
      setError(apiErrorMessage(err))
    } finally {
      setSaving(null)
    }
  }

  const unitOf = (id: string) => itemOf.get(id)?.uom?.symbol ?? ''
  const itemOptions = (
    <>
      <option value="">Pick the item</option>
      {items.map((i) => (
        <option key={i.id} value={i.id} data-sub={[i.code, i.category?.name].filter(Boolean).join(' · ')}>
          {itemLabel(i)}
        </option>
      ))}
    </>
  )

  return (
    <FormFrame
      icon={ClipboardList}
      title={editing ? `Change ${order!.orderNumber}` : 'New job work order'}
      subtitle="What goes to an outside unit, for which process, at what rate and by when"
      onClose={onClose}
      busy={!!saving}
      error={error}
      footerNote={editing ? 'Still a draft: release it when the goods can go out.' : 'Save draft to finish later, or release it so goods can go out on it.'}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={!!saving}>
            Cancel
          </button>
          {!editing && (
            <button type="button" className="btn-secondary" onClick={() => void attempt(false)} disabled={!!saving || drawing || loading}>
              {saving === 'draft' ? <Loader2 size={15} className="animate-spin" /> : null} Save draft
            </button>
          )}
        </>
      }
      primary={
        <button type="button" className="btn-primary" onClick={() => void attempt(!editing)} disabled={!!saving || drawing || loading}>
          {(saving && saving !== 'draft') || drawing ? <Loader2 size={15} className="animate-spin" /> : null} {editing ? 'Save changes' : 'Save and release'}
        </button>
      }
    >
      {loading ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 size={15} className="animate-spin" /> Loading job workers, processes and items…
        </p>
      ) : (
        <div className="space-y-5">
          <Section icon={ClipboardList} title="Order">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              <label className="space-y-1">
                <span className="form-label">Job worker *</span>
                <SmartSelect className="form-input" value={jobWorkerId} onChange={(e) => setJobWorkerId(e.target.value)}>
                  <option value="">Pick the job worker</option>
                  {workers.map((w) => (
                    <option key={w.id} value={w.id} data-sub={w.code}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
                {!workers.length && <span className="text-muted-foreground block text-xs">No job workers yet: switch on “Job worker” on a supplier in Masters → Suppliers.</span>}
              </label>
              <label className="space-y-1">
                <span className="form-label">Process *</span>
                <SmartSelect className="form-input" value={operationId} onChange={(e) => setOperationId(e.target.value)}>
                  <option value="">Pick the process</option>
                  {processes.map((p) => (
                    <option key={p.id} value={p.id} data-sub={p.code}>
                      {p.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="space-y-1">
                <span className="form-label">Purpose</span>
                <SmartSelect
                  className="form-input"
                  value={forKind}
                  onChange={(e) => {
                    setForKind(e.target.value as typeof forKind)
                    setMoId('')
                    setSoId('')
                  }}
                >
                  <option value="STOCK">Stock (no order)</option>
                  <option value="MO">A manufacturing order</option>
                  <option value="SO">A sales order</option>
                </SmartSelect>
              </label>
              <label className="space-y-1">
                <span className="form-label">Due back</span>
                <input type="date" className="form-input" value={expectedBy} onChange={(e) => setExpectedBy(e.target.value)} />
              </label>
              <label className="space-y-1 md:col-span-2">
                <span className="form-label">Job work type *</span>
                <SmartSelect className="form-input" value={workType} onChange={(e) => setWorkType(e.target.value as JobWorkType | '')} aria-label="Job work type" data-jwo-form-type>
                  <option value="">Pick what kind of job work it is</option>
                  {(Object.keys(JOB_WORK_TYPE_WORDS) as JobWorkType[]).map((t) => (
                    <option key={t} value={t} data-sub={JOB_WORK_TYPE_HINTS[t]}>
                      {JOB_WORK_TYPE_WORDS[t]}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              {forKind === 'MO' && (
                <label className="space-y-1 md:col-span-2">
                  <span className="form-label">Manufacturing order *</span>
                  <SmartSelect className="form-input" value={moId} onChange={(e) => setMoId(e.target.value)}>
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
                <label className="space-y-1 md:col-span-2">
                  <span className="form-label">Sales order *</span>
                  <SmartSelect className="form-input" value={soId} onChange={(e) => setSoId(e.target.value)}>
                    <option value="">Pick the sales order</option>
                    {sos.map((s) => (
                      <option key={s.id} value={s.id} data-sub={[s.customer.name, s.isJobWork ? 'job work' : null].filter(Boolean).join(' · ')}>
                        {s.soNumber}
                      </option>
                    ))}
                  </SmartSelect>
                </label>
              )}
            </div>

            {/* The rate is the card's or the process's, shown with where it came from; never typed here. */}
            <div className="mt-4 grid grid-cols-1 gap-4 rounded-lg border border-border bg-secondary/40 p-3 md:grid-cols-4">
              <div className="md:col-span-2">
                <span className="form-label">Rate</span>
                {!jobWorkerId || !operationId ? (
                  <p className="text-muted-foreground text-sm">Pick the job worker and the process to see the rate.</p>
                ) : previewing && !shownRate ? (
                  <p className="text-muted-foreground text-sm">Looking up the rate…</p>
                ) : shownRate?.needsRate ? (
                  <p className="text-sm">
                    <span className="badge-warning">No rate found</span> <span className="text-muted-foreground">The order is saved; set the rate before billing.</span>
                  </p>
                ) : shownRate?.rate != null ? (
                  <p className="text-sm">
                    <span className="font-semibold">{rateText(shownRate.rate, shownRate.basis)}</span>{' '}
                    <span className="text-muted-foreground text-xs">{shownRate.source}</span>
                  </p>
                ) : (
                  <p className="text-muted-foreground text-sm">Set by the rate card.</p>
                )}
                <p className="text-muted-foreground mt-1 text-xs">
                  {converts ? 'What comes back: something else made from it, by a yield.' : 'What comes back: the same item, one step on.'}
                </p>
              </div>
              <label className="space-y-1">
                <span className="form-label">Process loss allowed (%)</span>
                <StepInput
                  className="form-input"
                  value={lossNorm}
                  step={0.5}
                  max={100}
                  onValueChange={(v) => {
                    setLossNorm(v)
                    setLossTouched(true)
                  }}
                />
              </label>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={inspect}
                  onChange={(e) => {
                    setInspect(e.target.checked)
                    setInspectTouched(true)
                  }}
                />
                Inspect what comes back
              </label>
            </div>
          </Section>

          <Section
            icon={Plus}
            title="What goes out"
            actions={
              <button type="button" className="btn-ghost text-sm" onClick={() => setLines((ls) => [...ls, newLine(jobWorkFor ? 'CUSTOMER_OWNED' : 'OWNED')])}>
                <Plus size={14} /> Add line
              </button>
            }
          >
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>#</th>
                    <th>Item *</th>
                    {jobWorkFor && <th>Whose stock</th>}
                    <th style={{ textAlign: 'right' }}>Quantity *</th>
                    {converts && (
                      <>
                        <th>Comes back as *</th>
                        <th style={{ textAlign: 'right' }} title="How many come back from one unit of what goes out. Blank: from the MO's BOM.">
                          Per unit
                        </th>
                        <th style={{ textAlign: 'right' }}>Expected back</th>
                      </>
                    )}
                    <th>Note</th>
                    <th style={{ width: 36 }} />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => {
                    const expected = converts && Number(l.plannedQty) > 0 && Number(l.yieldPerInput) > 0 ? Number(l.plannedQty) * Number(l.yieldPerInput) : null
                    return (
                      <tr key={l.key}>
                        <td className="text-muted-foreground text-xs">{i + 1}</td>
                        <td className="min-w-[220px]">
                          <SmartSelect className="form-input" value={l.inputItemId} onChange={(e) => setLine(l.key, { inputItemId: e.target.value })}>
                            {itemOptions}
                          </SmartSelect>
                        </td>
                        {jobWorkFor && (
                          <td className="min-w-[150px]">
                            <SmartSelect className="form-input" value={l.ownership} onChange={(e) => setLine(l.key, { ownership: e.target.value as Line['ownership'] })}>
                              <option value="CUSTOMER_OWNED">{jobWorkFor.name}&apos;s</option>
                              <option value="OWNED">Ours</option>
                            </SmartSelect>
                          </td>
                        )}
                        <td className="min-w-[140px]">
                          <div className="flex items-center gap-1.5">
                            <StepInput className="form-input text-right" value={l.plannedQty} onValueChange={(v) => setLine(l.key, { plannedQty: v })} />
                            <span className="text-muted-foreground w-8 text-xs">{unitOf(l.inputItemId)}</span>
                          </div>
                        </td>
                        {converts && (
                          <>
                            <td className="min-w-[200px]">
                              <SmartSelect className="form-input" value={l.outputItemId} onChange={(e) => setLine(l.key, { outputItemId: e.target.value })}>
                                {itemOptions}
                              </SmartSelect>
                            </td>
                            <td className="min-w-[110px]">
                              <StepInput
                                className="form-input text-right"
                                value={l.yieldPerInput}
                                step={0.05}
                                placeholder={forKind === 'MO' ? 'From BOM' : ''}
                                onValueChange={(v) => setLine(l.key, { yieldPerInput: v })}
                              />
                            </td>
                            <td className="whitespace-nowrap text-right text-sm tabular-nums">
                              {expected != null ? `${qty(Math.round(expected * 1000) / 1000)} ${unitOf(l.outputItemId)}` : <span className="text-muted-foreground">—</span>}
                            </td>
                          </>
                        )}
                        <td className="min-w-[160px]">
                          <input className="form-input" value={l.notes} maxLength={500} onChange={(e) => setLine(l.key, { notes: e.target.value })} />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn-ghost p-1"
                            aria-label={`Remove line ${i + 1}`}
                            onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine()]))}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          <Section
            icon={Shirt}
            title="What must come back *"
            actions={
              <span className="flex items-center gap-2">
                <button type="button" className="btn-ghost text-sm" onClick={outsFromLines} title="The same items and quantities as what goes out" data-jwo-form-outs-copy>
                  Same as what goes out
                </button>
                <button type="button" className="btn-ghost text-sm" onClick={() => setOutRows((rs) => [...rs, newOut()])}>
                  <Plus size={14} /> Add row
                </button>
              </span>
            }
          >
            <p className="text-muted-foreground mb-3 text-sm">
              {workType ? JOB_WORK_TYPE_HINTS[workType] : 'Pick the job work type above'}. Needed before the order is confirmed: received against it later.
            </p>
            <div className="overflow-x-auto">
              <table className="data-table" data-jwo-form-outs>
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>#</th>
                    <th>{fabricProcess ? 'Processed fabric *' : 'Item *'}</th>
                    <th>Colour</th>
                    {!fabricProcess && <th>Size</th>}
                    <th style={{ textAlign: 'right' }}>{fabricProcess ? 'Metres *' : 'How many *'}</th>
                    {fabricProcess && <th style={{ textAlign: 'right' }}>Rolls</th>}
                    <th style={{ width: 36 }} />
                  </tr>
                </thead>
                <tbody>
                  {outRows.map((r, i) => (
                    <tr key={r.key} data-jwo-form-out={i + 1}>
                      <td className="text-muted-foreground text-xs">{i + 1}</td>
                      <td className="min-w-[220px]">
                        <SmartSelect className="form-input" value={r.itemId} onChange={(e) => setOut(r.key, { itemId: e.target.value })} aria-label={`What must come back, row ${i + 1}`}>
                          {itemOptions}
                        </SmartSelect>
                      </td>
                      <td className="min-w-[120px]">
                        <input className="form-input" value={r.color} maxLength={60} placeholder="Optional" onChange={(e) => setOut(r.key, { color: e.target.value })} />
                      </td>
                      {!fabricProcess && (
                        <td className="min-w-[110px]">
                          <SmartSelect className="form-input" value={r.sizeId} onChange={(e) => setOut(r.key, { sizeId: e.target.value })} aria-label={`Size, row ${i + 1}`}>
                            <option value="">No size</option>
                            {sizes.map((z) => (
                              <option key={z.id} value={z.id} data-sub={z.sizeGroup?.name ?? undefined}>
                                {z.code}
                              </option>
                            ))}
                          </SmartSelect>
                        </td>
                      )}
                      <td className="min-w-[130px]">
                        <div className="flex items-center gap-1.5">
                          <StepInput decimals={fabricProcess} className="form-input text-right" value={r.qty} onValueChange={(v) => setOut(r.key, { qty: v })} aria-label={`How many, row ${i + 1}`} />
                          <span className="text-muted-foreground w-8 text-xs">{unitOf(r.itemId)}</span>
                        </div>
                      </td>
                      {fabricProcess && (
                        <td className="min-w-[90px]">
                          <StepInput className="form-input text-right" value={r.rolls} onValueChange={(v) => setOut(r.key, { rolls: v })} aria-label={`Rolls, row ${i + 1}`} />
                        </td>
                      )}
                      <td>
                        <button type="button" className="btn-ghost p-1" aria-label={`Remove row ${i + 1}`} onClick={() => setOutRows((rs) => (rs.length > 1 ? rs.filter((x) => x.key !== r.key) : [newOut()]))}>
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <label className="block space-y-1">
            <span className="form-label">Note for the job worker</span>
            <textarea className="form-input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Logo on the left chest, as the approved sample" />
          </label>

          {missing.length > 0 && (
            <div ref={missingRef} className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
              <p className="font-medium">Still needed before it can be saved:</p>
              <p className="text-muted-foreground">{missing.join(' · ')}</p>
            </div>
          )}
        </div>
      )}
      <PreviewConfirmDialog
        preview={sheetPreview}
        docName="Job Work Order"
        docType="JWO"
        number={order?.orderNumber}
        actionNote="Saves the changes to this draft order."
        onConfirm={(a) => save(a.release, a.body)}
      >
        {(_header, a) => <JobWorkOrderDocument data={a.sheet} />}
      </PreviewConfirmDialog>
    </FormFrame>
  )
}
