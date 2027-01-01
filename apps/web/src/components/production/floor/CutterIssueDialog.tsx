'use client'

import { useEffect, useMemo, useState } from 'react'
import { Layers, Loader2, Scissors, X } from 'lucide-react'
import { mayReplaceCutRole, REPLACE_CUT_WHO } from '@ld-erp/shared'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { itemShade, type ShadeFields } from '@/lib/items'
import { ContractorPicker } from './ContractorPicker'
import { MasterFormDialog } from '@/components/masters/MasterFormDialog'
import { contractorFormFields } from '@/components/masters/contractorFormFields'
import { pcs, type JobCardDetail } from './types'
import { ColourFabricRule, colourFabricProblem, notOwnFabric, ownFirst, type CutLine } from './ColourFabricRule'

/**
 * The first entry on a cutting sheet: sizes issued to a cutting contractor —
 * a lay, with its lot, ratio and the fabric given for it. Each size shows
 * what is still to cut after what has been cut and what other contractors
 * already have. What comes back cut is received against this issue.
 */

/** A fabric issued to the order, with its design and colour: several can share a name. */
interface Fabric extends ShadeFields {
  itemId: string
  code: string
  name: string
  uom: string | null
  fabric: boolean
  issued: number
  left: number
  /** Not yet used, wasted or with cutters on other lays: what may be given now. */
  free?: number
}

/** A roll the lay may take (GET /production/orders/:id/cutting-rolls): on the floor for the order, of its fabric. */
interface GivableRoll {
  id: string
  code: string
  qty: number
  unit: string
  lotNo: string | null
  /** The supplier's (or an old ERP's) lot, beside the system's. */
  supplierLot: string | null
  itemCode: string
  /** With the cutting department, or with this contractor already. */
  with: 'cutting' | 'cutter'
}

/** Cutting done by a job worker (GET /production/orders/:id/cutting → outside). */
interface Outside {
  jobWorker: { id: string; name: string } | null
  orders: Array<{ id: string; orderNumber: string; status: string; jobWorker: { id: string; name: string }; fabrics: Fabric[] }>
}

/** The ratio typed, size by size: "XS:1 S:2", "M1 L2 XL2" or "42:3 44:5" → { XS: 1, S: 2 }. Null when a part is not a size. */
function ratioBySize(ratio: string, codes: string[]): Record<string, number> | null {
  const parts = ratio.split(/[\s,·]+/).filter(Boolean)
  if (!parts.length) return null
  const out: Record<string, number> = {}
  for (const part of parts) {
    const m = part.match(/^(.+?)[:=x×-]?(\d+(?:\.\d+)?)$/i)
    const code = m ? codes.find((c) => c.toLowerCase() === m[1].replace(/[:=x×-]$/i, '').toLowerCase()) : undefined
    if (!m || !code) return null
    out[code] = Number(m[2])
  }
  return out
}

export function CutterIssueDialog({
  d,
  replaces,
  onClose,
  onSaved,
}: {
  d: JobCardDetail
  /** A replacement cut (Step 6): a bundle's rejected pieces cut again — its size, these pieces, a production manager's. */
  replaces?: { bundleId: string; qty: number }
  onClose: () => void
  onSaved: (message: string) => void
}) {
  const replacing = replaces ? d.bundles.find((b) => b.id === replaces.bundleId) : undefined
  const cutting = d.steps.find((s) => s.kind === 'CUTTING')
  // The routing's cutting contractor, if it names one: who usually gets the lay.
  const routed = cutting?.contractor?.name ?? null
  const [fabrics, setFabrics] = useState<Fabric[]>([])
  const [cutterName, setCutterName] = useState(routed ?? '')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [lotNo, setLotNo] = useState(d.card.lotNo ?? '')
  const [ratio, setRatio] = useState(d.card.ratio ?? '')
  const [layers, setLayers] = useState('')
  const [fabricItemId, setFabricItemId] = useState('')
  const [fabricGiven, setFabricGiven] = useState('')
  // This colour's own fabrics (a colour-wise BOM), and a manager's reason for cutting it from another.
  const [cutLine, setCutLine] = useState<CutLine | null>(null)
  const [overrideReason, setOverrideReason] = useState('')
  const [qty, setQty] = useState<Record<string, string>>(() => (replacing?.size && replaces ? { [replacing.size.id]: String(replaces.qty) } : {}))
  // The sizes follow ratio × layers until someone types a size's pieces by hand.
  // A replacement cut's pieces are set: the ratio does not fill them.
  const [byHand, setByHand] = useState(!!replaces)
  // Issue pressed with something missing: said at the box it belongs to (the save is never silently greyed out).
  const [tried, setTried] = useState(false)
  // The rolls handed over with the lay, ticked (22 Dec 2026, the owner: scanned once already, at the store's issue —
  // not scanned again): the order's rolls of the fabric with the
  // cutting department or this contractor, and those picked. Their metres are the fabric given; their lots its lot.
  const [givable, setGivable] = useState<GivableRoll[] | null>(null)
  const [rollIds, setRollIds] = useState<string[]>([])
  const [lotByHand, setLotByHand] = useState(!!d.card.lotNo)
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Cutting done by a job worker (job work Part 6): its Job Work Out orders, the one this lay is on, and their fabric.
  const [outside, setOutside] = useState<Outside | null>(null)
  const [orderId, setOrderId] = useState('')
  const [prepFabrics, setPrepFabrics] = useState<Fabric[]>([])

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { fabrics: Fabric[]; lines: CutLine[]; outside?: Outside | null } }>(`/production/orders/${d.mo.id}/cutting`)
      .then((res) => {
        if (!alive) return
        const line = res.data.lines.find((l) => l.id === d.card.moLineId) ?? null
        setCutLine(line)
        setPrepFabrics(res.data.fabrics)
        const away = res.data.outside ?? null
        setOutside(away)
        if (away) {
          setCutterName(away.jobWorker?.name ?? away.orders[0]?.jobWorker.name ?? '')
          const withFabric = away.orders.find((o) => o.fabrics.some((f) => f.issued > 0)) ?? away.orders[0]
          setOrderId(withFabric?.id ?? '')
        }
      })
      .catch(() => alive && setError('Could not load the fabric issued to the order.'))
    return () => {
      alive = false
    }
  }, [d.mo.id])
  // The fabric a lay may take: the job worker's order's (sent on its challans), else the fabric issued to the order.
  const awayOrder = outside?.orders.find((o) => o.id === orderId) ?? null
  useEffect(() => {
    const source = outside ? (awayOrder?.fabrics ?? []) : prepFabrics
    // The colour's own fabric first (a colour-wise BOM), then the rest.
    const list = ownFirst(source.filter((f) => f.issued > 0), cutLine)
    setFabrics(list)
    const first = (cutLine?.ownFabrics ? list.find((f) => cutLine.ownFabrics!.includes(f.itemId)) : undefined) ?? list.find((f) => f.fabric) ?? list[0]
    setFabricItemId(first?.itemId ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepFabrics, outside, orderId, cutLine])

  // Every contractor named before, on any order, and the cutting contractors in the
  // Contractors master, to pick from — the routing's and this order's first.
  const [everyone, setEveryone] = useState<Array<{ name: string; cuts: number; inMaster?: boolean }>>([])
  // A new contractor, added to the Contractors master from here, its name what was typed in the search.
  const [addingContractor, setAddingContractor] = useState<string | null>(null)
  const mayAddContractor = can('masters', 'create')
  useEffect(() => {
    let alive = true
    api
      .get<{ data: Array<{ name: string; cuts: number; inMaster?: boolean }> }>('/production/cutting-contractors')
      .then((res) => alive && setEveryone(res.data))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const known = useMemo(() => {
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const here = [...new Set(d.cuttings.map((c) => c.cutterName).filter(Boolean) as string[])].filter((h) => !routed || !same(h, routed))
    const rest = everyone.filter((c) => !here.some((h) => same(h, c.name)) && !(routed && same(routed, c.name)))
    const before = (c: { cuts: number; inMaster?: boolean }) =>
      [c.cuts ? `${c.cuts} ${c.cuts === 1 ? 'cutting' : 'cuttings'} before` : null, c.inMaster ? 'Contractors master' : null].filter(Boolean).join(' · ')
    return [
      ...(routed ? [{ value: routed, label: 'on the routing' }] : []),
      ...here.map((name) => ({ value: name, label: 'on this order' })),
      ...rest.map((c) => ({ value: c.name, label: before(c) })),
    ]
  }, [d.cuttings, everyone, routed])
  useEffect(() => {
    // A job worker's rolls went on their challan: none are handed over from our floor.
    if (!fabricItemId || outside) {
      setGivable([])
      return
    }
    let alive = true
    const q = new URLSearchParams({ fabricItemId, ...(cutterName.trim() ? { cutter: cutterName.trim() } : {}) })
    api
      .get<{ data: GivableRoll[] }>(`/production/orders/${d.mo.id}/cutting-rolls?${q}`)
      .then((res) => {
        if (!alive) return
        setGivable(res.data)
        setRollIds((p) => p.filter((id) => res.data.some((r) => r.id === id)))
      })
      .catch(() => alive && setGivable([]))
    return () => {
      alive = false
    }
  }, [d.mo.id, fabricItemId, cutterName, outside])
  const pickedRolls = (givable ?? []).filter((r) => rollIds.includes(r.id))
  const rollsTotal = Math.round(pickedRolls.reduce((t, r) => t + r.qty, 0) * 1000) / 1000
  const rollLots = [...new Set(pickedRolls.map((r) => r.lotNo?.trim()).filter((x): x is string => !!x))]
  // Rolls of two supplier lots on one lay come out in two shades (22 Dec 2026): said before it goes.
  const supplierLots = [...new Set(pickedRolls.map((r) => r.supplierLot?.trim()).filter((x): x is string => !!x))]
  // Ticking them is required where the order has stickered rolls of the fabric to give.
  const mustScan = (givable?.length ?? 0) > 0
  // The rolls' metres are the fabric given; their lots its lot, unless one was typed.
  useEffect(() => {
    if (!mustScan) return
    setFabricGiven(pickedRolls.length ? String(rollsTotal) : '')
    if (!lotByHand) setLotNo(rollLots.join(', ').slice(0, 60))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rollIds, mustScan])
  const sizes = useMemo(
    () =>
      (d.line?.sizes ?? []).map((z) => {
        const cut = d.sizeFigures[z.id]?.find((f) => f.stepId === cutting?.id)?.completed ?? 0
        const withCutters = d.cuttings.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.plannedBreakup?.[z.id] ?? 0), 0)
        // A replacement cut may take its size over the order by the pieces it replaces.
        return { ...z, cut, withCutters, left: Math.max(0, z.qty - cut - withCutters) + (replacing?.size?.id === z.id && replaces ? replaces.qty : 0) }
      }),
    [d, cutting?.id],
  )
  const n = (v: string | undefined) => Number(v) || 0
  const total = sizes.reduce((s, z) => s + n(qty[z.id]), 0)
  const over = sizes.find((z) => n(qty[z.id]) > z.left)
  const manager = can('production', 'approve')
  // Replacing rejected pieces (Step 6): also Operations, the Store Manager and the admins (the owner, 24 Dec 2026).
  const mayReplace = manager || mayReplaceCutRole((currentUser() as { role?: string; superAdmin?: boolean } | null)?.role) || !!(currentUser() as { superAdmin?: boolean } | null)?.superAdmin
  const picked = fabrics.find((f) => f.itemId === fabricItemId)
  // A colour-wise BOM: the colour's own fabric issued, the fabric its own (or a manager's reason), no more given than is left.
  const ownIssued = !cutLine?.ownFabrics || fabrics.some((f) => cutLine.ownFabrics!.includes(f.itemId) && f.issued > 0)
  const overGiven = !!cutLine?.ownFabrics && !!picked && picked.free != null && Number(fabricGiven) > picked.free + 1e-9
  const wrongReplace =
    replaces && replacing ? sizes.some((z) => (z.id === replacing.size?.id ? n(qty[z.id]) !== replaces.qty : n(qty[z.id]) > 0)) : false
  const blocker = replaces && !mayReplace
    ? `Replacing rejected pieces cuts more than the order plans, so it is for ${REPLACE_CUT_WHO}.`
    : replaces && !replacing
      ? 'That bundle is not on this work card.'
      : wrongReplace
        ? `A replacement cut is ${replaces!.qty} pcs of size ${replacing!.size?.code ?? ''} only.`
        : outside && !awayOrder
          ? `Cut outside by ${outside.jobWorker?.name ?? 'the job worker'}: send the fabric on Job Work Out first (the order’s Job work tab).`
          : outside && !fabrics.length
            ? `${awayOrder!.orderNumber} has taken no fabric to ${awayOrder!.jobWorker.name} yet: send it on Job Work Out first.`
            : !outside && !d.materials.issued
    ? 'The order’s materials have not been issued yet.'
    : !ownIssued && !(notOwnFabric(cutLine, picked) && overrideReason.trim())
      ? `${cutLine!.color}’s fabric (${cutLine!.ownFabricCodes.join(', ')}) has not been issued to the order yet.`
      : colourFabricProblem(cutLine, picked, overrideReason, manager)
        ? colourFabricProblem(cutLine, picked, overrideReason, manager)
        : overGiven
          ? `Only ${picked!.free} ${picked!.uom ?? ''} of ${picked!.code} is left to give.`
          : !cutterName.trim()
      ? 'Name the cutting contractor.'
      : mustScan && !rollIds.length
        ? `Tick the rolls given: ${givable!.length} ${givable!.length === 1 ? 'roll' : 'rolls'} of this fabric ${givable!.length === 1 ? 'is' : 'are'} on the floor for the order.`
        : !total
        ? 'Enter the pieces of each size issued for cutting.'
        : over && !(allowExcess && manager)
          ? `Size ${over.code}: only ${over.left} left to cut.`
          : null

  const save = async () => {
    if (blocker) {
      setTried(true)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string }>(`/production/orders/${d.mo.id}/cutting-issues`, {
        moLineId: d.card.moLineId,
        cutterName: cutterName.trim(),
        issuedOn: date,
        lotNo: lotNo.trim() || null,
        ratio: ratio.trim() || null,
        noOfLayers: layers ? Number(layers) : null,
        fabricItemId: fabricItemId || null,
        fabricGiven: fabricGiven ? Number(fabricGiven) : null,
        ...(outside && awayOrder ? { jobWorkOrderId: awayOrder.id } : {}),
        ...(rollIds.length ? { packageIds: rollIds } : {}),
        ...(notOwnFabric(cutLine, picked) && overrideReason.trim() ? { fabricOverrideReason: overrideReason.trim() } : {}),
        planned: sizes.map((z) => ({ sizeId: z.id, qty: n(qty[z.id]) })).filter((z) => z.qty > 0),
        allowExcess: allowExcess && manager,
        ...(replaces ? { replaces: { bundleId: replaces.bundleId, qty: replaces.qty } } : {}),
        notes: notes.trim() || null,
      })
      onSaved(res.message ?? 'Issued.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not issue it.')
    } finally {
      setSaving(false)
    }
  }

  const fabric = fabrics.find((f) => f.itemId === fabricItemId)
  // Ratio × layers, size by size, once both are typed and the ratio names this colour's sizes.
  const ratioMap = ratioBySize(ratio, sizes.map((z) => z.code))
  const fromRatio = ratioMap && Number(layers) > 0 ? Object.fromEntries(sizes.map((z) => [z.id, ratioMap[z.code] ? String(Math.round(ratioMap[z.code] * Number(layers))) : ''])) : null
  useEffect(() => {
    if (fromRatio && !byHand) setQty(fromRatio)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratio, layers, byHand])
  /*
   * Sizes set by hand (or with Fill all remaining) and the layers, side by side (23 Dec 2026, the owner: 3 layers
   * showed beside 120 pieces of a 24-piece ratio). `fits` is the layers the sizes come to when every size is the
   * ratio × that number; null when they are no number of layers of it. Only said when the two disagree.
   */
  const layerCheck = (() => {
    if (!ratioMap) return null
    const perLayer = sizes.reduce((s, z) => s + (ratioMap[z.code] ?? 0), 0)
    const typed = sizes.map((z) => Number(qty[z.id] || 0))
    const total = typed.reduce((s, n) => s + n, 0)
    if (!perLayer || !total) return null
    const l = Math.round((total / perLayer) * 100) / 100
    const fits = sizes.every((z, i) => Math.abs((ratioMap[z.code] ?? 0) * l - typed[i]) < 0.5) ? l : null
    if (fits == null && !(Number(layers) > 0)) return null
    return { perLayer, fits, matches: fits != null && Number(layers) === fits }
  })()
  const layerWords = (n: number) => `${n} ${n === 1 ? 'layer' : 'layers'}`
  // The fabric these pieces take: the work card's fabric for one piece × the pieces issued now.
  const perPiece = d.card.average
  const needed = perPiece != null && total > 0 ? Math.round(perPiece * total * 1000) / 1000 : null
  const unit = fabric?.uom ?? 'm'
  const free = fabric ? (fabric.free ?? fabric.left) : null
  const missingCutter = tried && !cutterName.trim()
  const missingPieces = tried && !!cutterName.trim() && !total
  return (
    <FormFrame
      icon={Scissors}
      title={replaces ? 'Cut again: replace rejected pieces' : outside ? `Lay cut by ${outside.jobWorker?.name ?? 'the job worker'}` : 'Issue to cutting contractor'}
      subtitle={`${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
      // As wide as the cutting sheet it opens over (22 Dec 2026, the owner).
      width="max-w-7xl"
      sheet
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Scissors size={15} />} Issue {total ? `${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={tried && blocker ? <span className="warn-text">{blocker}</span> : 'Received back cut on the cutting sheet, which ties the bundles.'}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {outside && (
        <p className="border-primary/30 bg-primary/5 text-foreground mb-3 rounded-lg border px-3 py-2 text-sm" data-cut-outside>
          <b className="font-semibold">Cutting outside · {outside.jobWorker?.name ?? 'job worker'}.</b> The fabric is what went to them on Job Work Out; the cut pieces are
          received back here as bundles.
        </p>
      )}
      <Section icon={Scissors} title="Issue details">
        {/* Two rows on one set of columns (22 Dec 2026): who, when and a note; the fabric, its lot and how much. */}
        <div className="grid grid-cols-1 items-start gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-12">
          <label className="block sm:col-span-2 lg:col-span-6">
            <span className="form-label">{outside ? 'Job Work Out order' : 'Cutting contractor'}</span>
            {outside ? (
              <SmartSelect className="form-input" value={orderId} onChange={(e) => setOrderId(e.target.value)} aria-label="Job Work Out order">
                {!outside.orders.length && <option value="">None sent yet</option>}
                {outside.orders.map((o) => (
                  <option key={o.id} value={o.id} data-sub={o.fabrics.map((f) => `${f.code} ${f.free ?? f.left} ${f.uom ?? ''} free`).join(' · ') || 'no fabric sent yet'}>
                    {`${o.orderNumber} — ${o.jobWorker.name}`}
                  </option>
                ))}
              </SmartSelect>
            ) : (
              <ContractorPicker
                value={cutterName}
                onChange={setCutterName}
                known={known}
                resetTo={routed ?? ''}
                onAddNew={mayAddContractor ? (typed) => setAddingContractor(typed) : undefined}
              />
            )}
            {missingCutter && <span className="warn-text mt-1 block text-xs font-medium">Pick the cutting contractor, or add a new one.</span>}
          </label>
          <label className="block lg:col-span-3">
            <span className="form-label">Issued on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block lg:col-span-3">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={1000} placeholder="Optional" onChange={(e) => setNotes(e.target.value)} />
          </label>
          {/* The fabric as wide as the contractor above it, so its code and name read whole. */}
          <label className="block sm:col-span-2 lg:col-span-6">
            <span className="form-label">Fabric</span>
            <SmartSelect className="form-input" value={fabricItemId} onChange={(e) => setFabricItemId(e.target.value)} aria-label="Fabric">
              <option value="">—</option>
              {fabrics.map((f) => (
                // The code and the design and colour under the name, searched too.
                <option
                  key={f.itemId}
                  value={f.itemId}
                  data-sub={[
                    cutLine?.ownFabrics ? (cutLine.ownFabrics.includes(f.itemId) ? `${cutLine.color}’s fabric` : `not ${cutLine.color}’s`) : null,
                    f.code,
                    `${f.free ?? f.left} ${f.uom ?? ''} left`,
                    itemShade(f),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  {`${f.code} — ${f.name}`}
                </option>
              ))}
            </SmartSelect>
            {/* Its design and colour, and how much of it may still be given (22 Dec 2026). */}
            {fabric && (
              <span className="text-muted-foreground mt-1 block text-xs">
                {[itemShade(fabric), free != null ? `${free} ${unit} free to give` : null].filter(Boolean).join(' · ')}
              </span>
            )}
          </label>
          <label className="block lg:col-span-3">
            <span className="form-label">Lot no.</span>
            <input
              className="form-input"
              value={lotNo}
              maxLength={60}
              placeholder="As on the rolls"
              onChange={(e) => {
                setLotByHand(true)
                setLotNo(e.target.value)
              }}
            />
          </label>
          <label className="block lg:col-span-3">
            <span className="form-label">Fabric given{fabric?.uom ? ` (${fabric.uom})` : ''}</span>
            {mustScan ? (
              // The rolls' own metres: whole rolls, so it is not typed.
              <input className="form-input text-right tabular-nums" value={fabricGiven || '0'} readOnly aria-label="Fabric given" title="The metres on the rolls ticked below" />
            ) : (
              <StepInput decimals className="form-input text-right tabular-nums" value={fabricGiven} placeholder="0" onValueChange={setFabricGiven} aria-label="Fabric given" />
            )}
            {/* What these pieces take (the work card's fabric a piece × the pieces issued now), one click to use it. */}
            {mustScan ? (
              <span className={`mt-1 block text-xs ${needed != null && rollsTotal < needed ? 'warn-text' : 'text-muted-foreground'}`}>
                From {pickedRolls.length} {pickedRolls.length === 1 ? 'roll' : 'rolls'} below
                {needed != null ? ` · these pieces take ${needed} ${unit}` : ''}
              </span>
            ) : needed != null ? (
              <span className={`mt-1 block text-xs ${overGiven ? 'warn-text' : 'text-muted-foreground'}`}>
                {pcs(total)} pcs × {perPiece} {unit} = {needed} {unit}
                {Number(fabricGiven) !== needed && (
                  <>
                    {' · '}
                    <button type="button" className="text-primary font-semibold hover:underline" onClick={() => setFabricGiven(String(needed))}>
                      Use {needed}
                    </button>
                  </>
                )}
              </span>
            ) : overGiven ? (
              <span className="warn-text mt-1 block text-xs">{fabric?.free} {unit} left to give</span>
            ) : null}
          </label>
          <div className="sm:col-span-2 lg:col-span-12">
            <ColourFabricRule line={cutLine} fabric={fabric} reason={overrideReason} onReason={setOverrideReason} manager={manager} />
          </div>
        </div>
        {!outside && !d.materials.issued && (
          <p className="warn-text mt-2 text-xs">Cutting starts once the store has issued the order’s materials. Raise the requisition on the manufacturing order and have it issued first.</p>
        )}
      </Section>

      {/* The rolls handed over with the lay (22 Dec 2026): ticked from the order's rolls of the fabric, scanned once at the store.
          Not for a job worker: their rolls went on the challan. */}
      {!outside && (
      <Section icon={Layers} title="Rolls given">
        {!fabricItemId ? (
          <p className="text-muted-foreground text-sm">Pick the fabric above: its rolls for this order show here.</p>
        ) : givable === null ? (
          <p className="text-muted-foreground text-sm">Looking for the order&apos;s rolls…</p>
        ) : !givable.length ? (
          <p className="text-muted-foreground text-sm">
            No stickered rolls of this fabric are on the floor for this order, so type the fabric given above. Rolls issued from the store show here once they are counted in by
            the cutting department.
          </p>
        ) : (
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">
              The rolls the store issued to this order. Tick each one handed to {cutterName.trim() || 'the contractor'}: they are theirs once you issue.
            </p>
            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="data-table w-full table-fixed text-sm">
                <colgroup>
                  <col style={{ width: '3rem' }} />
                  <col />
                  <col />
                  <col />
                  <col style={{ width: '9rem' }} />
                  <col />
                  <col style={{ width: '3rem' }} />
                </colgroup>
                <thead>
                  <tr className="bg-secondary">
                    {/* Select all: every roll, or none; a dash while only some are ticked. */}
                    <th>
                      <input
                        type="checkbox"
                        className="accent-primary h-4 w-4 align-middle"
                        aria-label={rollIds.length === givable.length ? 'Untick every roll' : 'Tick every roll'}
                        checked={rollIds.length > 0 && rollIds.length === givable.length}
                        ref={(el) => {
                          if (el) el.indeterminate = rollIds.length > 0 && rollIds.length < givable.length
                        }}
                        onChange={() => setRollIds(rollIds.length === givable.length ? [] : givable.map((r) => r.id))}
                      />
                    </th>
                    <th>Roll</th>
                    <th>Lot no.</th>
                    <th>Supplier lot</th>
                    <th style={{ textAlign: 'right' }}>On the roll</th>
                    <th>With</th>
                    <th aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {givable.map((r) => {
                    const on = rollIds.includes(r.id)
                    return (
                      <tr key={r.id} className={on ? 'bg-primary/5' : undefined}>
                        <td>
                          <input
                            type="checkbox"
                            className="accent-primary h-4 w-4"
                            checked={on}
                            aria-label={`Give ${r.code}`}
                            onChange={() => setRollIds((p) => (on ? p.filter((x) => x !== r.id) : [...p, r.id]))}
                          />
                        </td>
                        <td className="font-mono font-semibold">{r.code}</td>
                        <td>{r.lotNo || <span className="text-muted-foreground">—</span>}</td>
                        <td>{r.supplierLot || <span className="text-muted-foreground">—</span>}</td>
                        <td className="text-right tabular-nums">
                          {r.qty} {r.unit}
                        </td>
                        <td className="text-muted-foreground">{r.with === 'cutter' ? `${cutterName.trim() || 'The contractor'} already` : 'Cutting department'}</td>
                        <td>
                          {on && (
                            <button type="button" className="btn-ghost h-7 w-7 p-0" aria-label={`Take ${r.code} off`} onClick={() => setRollIds((p) => p.filter((x) => x !== r.id))}>
                              <X size={14} />
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-secondary">
                    <td />
                    <td className="font-semibold" colSpan={3}>
                      {pickedRolls.length} of {givable.length} {givable.length === 1 ? 'roll' : 'rolls'} given
                    </td>
                    <td className="text-right font-semibold tabular-nums">
                      {rollsTotal} {pickedRolls[0]?.unit ?? givable[0]?.unit ?? ''}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
            {supplierLots.length > 1 && (
              <p className="warn-text rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium">
                The ticked rolls are from {supplierLots.length} supplier lots ({supplierLots.join(', ')}). Rolls of different lots on one lay can come out in different shades:
                keep one lot to a lay unless the shades match.
              </p>
            )}
            {tried && mustScan && !rollIds.length && <p className="warn-text text-xs font-medium">Tick the rolls handed to the contractor.</p>}
          </div>
        )}
      </Section>
      )}

      <Section icon={Scissors} title="Pieces to cut, by size">
        {replaces && replacing && (
          <p className="warn-text mb-3 text-sm" data-replacing>
            Replacing {replaces.qty} rejected {replaces.qty === 1 ? 'piece' : 'pieces'} of {replacing.code}, size {replacing.size?.code ?? '—'}. The new bundle gets its own number and a link to {replacing.code}, whose pieces stay rejected.
          </p>
        )}
        {/* The lay's plan first: ratio × layers fills the sizes below (a size typed by hand stays). */}
        <div className="mb-3 grid grid-cols-1 items-start gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-12">
          <label className="block lg:col-span-3">
            <span className="form-label">Ratio</span>
            <input className="form-input" value={ratio} maxLength={120} placeholder="M1 L2 XL2" onChange={(e) => setRatio(e.target.value)} />
          </label>
          <label className="block lg:col-span-3">
            <span className="form-label">Layers</span>
            {/* Part layers are allowed — 0.1, 0.25, 2.5 — to two decimals. */}
            <StepInput decimals className="form-input text-right tabular-nums" value={layers} placeholder="0" onValueChange={setLayers} aria-label="Layers" />
          </label>
          <p className="text-muted-foreground self-end pb-2 text-xs sm:col-span-2 lg:col-span-6">
            {byHand && layerCheck ? (
              layerCheck.matches ? (
                `These sizes are ${layerWords(layerCheck.fits!)} of the ratio (${pcs(layerCheck.perLayer)} pieces a layer).`
              ) : layerCheck.fits != null ? (
                <>
                  These sizes are <b className="text-foreground font-semibold">{layerWords(layerCheck.fits)}</b> of the ratio ({pcs(layerCheck.perLayer)} pieces a layer).{' '}
                  <button type="button" className="text-primary font-semibold hover:underline" onClick={() => setLayers(String(layerCheck.fits))}>
                    Use {layerWords(layerCheck.fits)}
                  </button>
                </>
              ) : (
                <span className="warn-text font-medium">
                  These sizes are not {layerWords(Number(layers))} of the ratio: that would be {pcs(Math.round(Number(layers) * layerCheck.perLayer))} pieces.
                </span>
              )
            ) : fromRatio && !byHand ? (
              `Sizes filled from the ratio × ${layers} layers. Change any size to set it by hand.`
            ) : ratio.trim() && !ratioMap ? (
              'Write the ratio as size and number, e.g. XS:1 S:2, to fill the sizes from the layers.'
            ) : (
              'Type the layers to fill the sizes from the ratio, or type each size below.'
            )}
          </p>
        </div>
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table table-totals w-full table-fixed text-sm">
            <colgroup>
              <col style={{ width: '18%' }} />
              <col />
              <col />
              <col />
              <col />
              <col style={{ width: '9.5rem' }} />
            </colgroup>
            <thead>
              <tr className="bg-secondary">
                <th>Size</th>
                <th style={{ textAlign: 'right' }}>To make</th>
                <th style={{ textAlign: 'right' }}>Cut</th>
                <th style={{ textAlign: 'right' }}>With contractors</th>
                <th style={{ textAlign: 'right' }}>Left</th>
                <th style={{ textAlign: 'right' }}>Issue now</th>
              </tr>
            </thead>
            <tbody>
              {sizes.map((z) => (
                <tr key={z.id}>
                  <td className="text-sm font-semibold">{z.code}</td>
                  <td className="text-right text-sm tabular-nums">{pcs(z.qty)}</td>
                  <td className="text-right text-sm tabular-nums">{pcs(z.cut)}</td>
                  <td className="text-right text-sm tabular-nums">{pcs(z.withCutters)}</td>
                  <td className={`text-right text-sm tabular-nums ${n(qty[z.id]) > z.left ? 'text-destructive font-semibold' : ''}`}>{pcs(z.left)}</td>
                  <td>
                    <StepInput
                      className={`form-input text-right text-sm tabular-nums ${missingPieces ? 'border-accent' : ''}`}
                      value={qty[z.id] ?? ''}
                      max={allowExcess && manager ? undefined : z.left}
                      placeholder="0"
                      onValueChange={(v) => {
                        setByHand(true)
                        setQty((q) => ({ ...q, [z.id]: v }))
                      }}
                      aria-label={`Size ${z.code} to issue`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-secondary">
                <td className="text-sm font-semibold">Total</td>
                <td className="text-right text-sm tabular-nums">{pcs(sizes.reduce((s, z) => s + z.qty, 0))}</td>
                <td className="text-right text-sm tabular-nums">{pcs(sizes.reduce((s, z) => s + z.cut, 0))}</td>
                <td className="text-right text-sm tabular-nums">{pcs(sizes.reduce((s, z) => s + z.withCutters, 0))}</td>
                <td className="text-right text-sm tabular-nums">{pcs(sizes.reduce((s, z) => s + z.left, 0))}</td>
                <td className="text-right text-sm font-semibold tabular-nums">{pcs(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn-secondary h-8 px-3 text-xs"
            onClick={() => {
              setByHand(true)
              setQty(Object.fromEntries(sizes.map((z) => [z.id, z.left ? String(z.left) : ''])))
            }}
          >
            Fill all remaining
          </button>
          {manager && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
              Allow extra pieces (over the order)
            </label>
          )}
          {missingPieces && <span className="warn-text text-xs font-medium">Enter the pieces of each size, or fill them from the ratio × layers.</span>}
        </div>
      </Section>

      {/* The Contractors master's form, over this window: saved there, then picked here. Cutting comes ticked. */}
      {addingContractor !== null && (
        <MasterFormDialog<{ id: string; name: string } & Record<string, unknown>>
          open
          stacked
          onClose={() => setAddingContractor(null)}
          onSaved={() => {}}
          onCreated={(row) => {
            setEveryone((list) => [{ name: row.name, cuts: 0, inMaster: true }, ...list.filter((c) => c.name.trim().toLowerCase() !== row.name.trim().toLowerCase())])
            setCutterName(row.name)
            setAddingContractor(null)
          }}
          resource="contractors"
          fields={contractorFormFields}
          initialValues={{ ...(addingContractor.trim() ? { name: addingContractor.trim() } : {}), operationIds: cutting?.operationId ? [cutting.operationId] : [], isActive: true }}
          title="Contractor"
          columns={3}
          sheet
        />
      )}
    </FormFrame>
  )
}
