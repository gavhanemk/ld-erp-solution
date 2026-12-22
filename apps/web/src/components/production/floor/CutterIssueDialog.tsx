'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, Scissors } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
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

export function CutterIssueDialog({ d, onClose, onSaved }: { d: JobCardDetail; onClose: () => void; onSaved: (message: string) => void }) {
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
  const [qty, setQty] = useState<Record<string, string>>({})
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { fabrics: Fabric[]; lines: CutLine[] } }>(`/production/orders/${d.mo.id}/cutting`)
      .then((res) => {
        if (!alive) return
        const line = res.data.lines.find((l) => l.id === d.card.moLineId) ?? null
        // The colour's own fabric first (a colour-wise BOM), then the rest.
        const list = ownFirst(res.data.fabrics.filter((f) => f.issued > 0), line)
        setCutLine(line)
        setFabrics(list)
        const first = (line?.ownFabrics ? list.find((f) => line.ownFabrics!.includes(f.itemId)) : undefined) ?? list.find((f) => f.fabric) ?? list[0]
        if (first) setFabricItemId(first.itemId)
      })
      .catch(() => alive && setError('Could not load the fabric issued to the order.'))
    return () => {
      alive = false
    }
  }, [d.mo.id])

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
  const sizes = useMemo(
    () =>
      (d.line?.sizes ?? []).map((z) => {
        const cut = d.sizeFigures[z.id]?.find((f) => f.stepId === cutting?.id)?.completed ?? 0
        const withCutters = d.cuttings.filter((c) => c.status === 'IN_PROGRESS').reduce((s, c) => s + Number(c.plannedBreakup?.[z.id] ?? 0), 0)
        return { ...z, cut, withCutters, left: Math.max(0, z.qty - cut - withCutters) }
      }),
    [d, cutting?.id],
  )
  const n = (v: string | undefined) => Number(v) || 0
  const total = sizes.reduce((s, z) => s + n(qty[z.id]), 0)
  const over = sizes.find((z) => n(qty[z.id]) > z.left)
  const manager = can('production', 'approve')
  const picked = fabrics.find((f) => f.itemId === fabricItemId)
  // A colour-wise BOM: the colour's own fabric issued, the fabric its own (or a manager's reason), no more given than is left.
  const ownIssued = !cutLine?.ownFabrics || fabrics.some((f) => cutLine.ownFabrics!.includes(f.itemId) && f.issued > 0)
  const overGiven = !!cutLine?.ownFabrics && !!picked && picked.free != null && Number(fabricGiven) > picked.free + 1e-9
  const blocker = !d.materials.issued
    ? 'The order’s materials have not been issued yet.'
    : !ownIssued && !(notOwnFabric(cutLine, picked) && overrideReason.trim())
      ? `${cutLine!.color}’s fabric (${cutLine!.ownFabricCodes.join(', ')}) has not been issued to the order yet.`
      : colourFabricProblem(cutLine, picked, overrideReason, manager)
        ? colourFabricProblem(cutLine, picked, overrideReason, manager)
        : overGiven
          ? `Only ${picked!.free} ${picked!.uom ?? ''} of ${picked!.code} is left to give.`
          : !cutterName.trim()
      ? 'Name the cutting contractor.'
      : !total
        ? 'Enter the pieces of each size issued for cutting.'
        : over && !(allowExcess && manager)
          ? `Size ${over.code}: only ${over.left} left to cut.`
          : null

  const save = async () => {
    if (blocker) return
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
        ...(notOwnFabric(cutLine, picked) && overrideReason.trim() ? { fabricOverrideReason: overrideReason.trim() } : {}),
        planned: sizes.map((z) => ({ sizeId: z.id, qty: n(qty[z.id]) })).filter((z) => z.qty > 0),
        allowExcess: allowExcess && manager,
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
  return (
    <FormFrame
      icon={Scissors}
      title="Issue to cutting contractor"
      subtitle={`${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color} · ${d.mo.moNumber}`}
      width="max-w-4xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || !!blocker}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Scissors size={15} />} Issue {total ? `${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={blocker ? <span className="warn-text">{blocker}</span> : 'Received back cut on the cutting sheet, which ties the bundles.'}
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Scissors} title="Issue details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block sm:col-span-2">
            <span className="form-label">Cutting contractor</span>
            <ContractorPicker
              value={cutterName}
              onChange={setCutterName}
              known={known}
              resetTo={routed ?? ''}
              onAddNew={mayAddContractor ? (typed) => setAddingContractor(typed) : undefined}
            />
          </label>
          <label className="block">
            <span className="form-label">Issued on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Lot no.</span>
            <input className="form-input" value={lotNo} maxLength={60} onChange={(e) => setLotNo(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Ratio</span>
            <input className="form-input" value={ratio} maxLength={120} placeholder="M1 L2 XL2" onChange={(e) => setRatio(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Layers</span>
            {/* Part layers are allowed — 0.1, 0.25, 2.5 — to two decimals. */}
            <StepInput decimals className="form-input text-right tabular-nums" value={layers} placeholder="0" onValueChange={setLayers} aria-label="Layers" />
          </label>
          <label className="block">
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
                  {f.name}
                </option>
              ))}
            </SmartSelect>
            {/* The box shows the name only: which design and colour was picked, under it. */}
            {fabric && itemShade(fabric) && <span className="text-muted-foreground mt-1 block text-xs">{itemShade(fabric)}</span>}
          </label>
          <label className="block">
            <span className="form-label">Fabric given{fabric?.uom ? ` (${fabric.uom})` : ''}</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={fabricGiven} placeholder="0" onValueChange={setFabricGiven} aria-label="Fabric given" />
            {/* What may still be given: issued, less used and wasted, less what other cutters hold. */}
            {cutLine?.ownFabrics && fabric?.free != null && (
              <span className={`mt-1 block text-xs ${overGiven ? 'warn-text' : 'text-muted-foreground'}`}>
                {fabric.free} {fabric.uom ?? ''} left to give
              </span>
            )}
          </label>
          <div className="sm:col-span-2 lg:col-span-4">
            <ColourFabricRule line={cutLine} fabric={fabric} reason={overrideReason} onReason={setOverrideReason} manager={manager} />
          </div>
          <label className="block sm:col-span-2 lg:col-span-4">
            <span className="form-label">Note</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        {!d.materials.issued && (
          <p className="warn-text mt-2 text-xs">Cutting starts once the store has issued the order’s materials. Raise the requisition on the manufacturing order and have it issued first.</p>
        )}
      </Section>

      <Section icon={Scissors} title="Pieces to cut, by size">
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table table-totals w-full">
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
                  <td className="text-xs font-medium">{z.code}</td>
                  <td className="text-right text-xs tabular-nums">{pcs(z.qty)}</td>
                  <td className="text-right text-xs tabular-nums">{pcs(z.cut)}</td>
                  <td className="text-right text-xs tabular-nums">{pcs(z.withCutters)}</td>
                  <td className={`text-right text-xs tabular-nums ${n(qty[z.id]) > z.left ? 'text-destructive font-semibold' : ''}`}>{pcs(z.left)}</td>
                  <td className="w-28">
                    <StepInput
                      className="form-input h-8 text-right text-xs tabular-nums"
                      value={qty[z.id] ?? ''}
                      max={allowExcess && manager ? undefined : z.left}
                      placeholder="0"
                      onValueChange={(v) => setQty((q) => ({ ...q, [z.id]: v }))}
                      aria-label={`Size ${z.code} to issue`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-secondary">
                <td className="text-xs font-medium">Total</td>
                <td className="text-right text-xs tabular-nums">{pcs(sizes.reduce((s, z) => s + z.qty, 0))}</td>
                <td className="text-right text-xs tabular-nums">{pcs(sizes.reduce((s, z) => s + z.cut, 0))}</td>
                <td className="text-right text-xs tabular-nums">{pcs(sizes.reduce((s, z) => s + z.withCutters, 0))}</td>
                <td className="text-right text-xs tabular-nums">{pcs(sizes.reduce((s, z) => s + z.left, 0))}</td>
                <td className="text-right text-xs font-semibold tabular-nums">{pcs(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setQty(Object.fromEntries(sizes.map((z) => [z.id, z.left ? String(z.left) : ''])))}>
            Issue all that is left
          </button>
          {manager && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
              Allow cutting more than the order (an allowance)
            </label>
          )}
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
        />
      )}
    </FormFrame>
  )
}
