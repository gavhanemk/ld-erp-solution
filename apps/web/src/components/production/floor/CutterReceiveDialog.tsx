'use client'

import { useEffect, useRef, useState } from 'react'
import { Boxes, CopyCheck, Loader2, PackageOpen } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { itemShade, type ShadeFields } from '@/lib/items'
import { fabricQty, newClientKey, pcs, type JobCardCutting, type JobCardDetail } from './types'
import { MoreToComeChoice } from './MoreToComeChoice'
import { BundlesSection, bundlesFor } from './BundlesSection'
import { FabricUseLine, dateProblem, goToFirst, localDay, overCutterText } from './receiveRules'
import { ColourFabricRule, colourFabricProblem, notOwnFabric, ownFirst, type CutLine } from './ColourFabricRule'

/**
 * What came back cut from a cutting contractor, against what was issued to
 * them: the pieces by size, and the fabric — what they were given, what they
 * used and wasted, and what that leaves over with them. Then the bundles, a
 * step of their own (BundlesSection): each size in bundles of the standard
 * quantity, the last one smaller, any size changed by hand; each bundle gets
 * its own number and the stickers open to print. Cutting more than the order
 * needs a production manager.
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
}

const num = (v: string | number | null | undefined) => (v == null || v === '' ? '' : String(Number(v)))

export function CutterReceiveDialog({
  d,
  issue,
  presetPer = 0,
  smallLastBundle,
  overBomPct,
  onClose,
  onSaved,
}: {
  d: JobCardDetail
  issue: JobCardCutting
  /** Pieces per bundle saved in Settings: the box starts with it; 0 = it starts empty. */
  presetPer?: number
  /** A last bundle this small or smaller joins the one before it (Settings). */
  smallLastBundle: number
  /** Fabric per piece more than this % above the BOM is warned of (Settings). */
  overBomPct: number
  onClose: () => void
  onSaved: (message: string, cuttingId: string) => void
}) {
  const planned = issue.plannedBreakup ?? {}
  const sizes = (d.line?.sizes ?? []).filter((z) => planned[z.id] || !Object.keys(planned).length)
  const [qty, setQty] = useState<Record<string, string>>(Object.fromEntries(sizes.map((z) => [z.id, planned[z.id] ? String(planned[z.id]) : ''])))
  // Received on: not a day still to come, not before the issue (24 Dec 2026).
  const issueDay = localDay(issue.cutDate)
  const [date, setDate] = useState(localDay())
  // The bundles: pieces per bundle for this receipt, and the sizes whose bundles were changed by hand.
  // Empty until the user enters it, unless a number is saved in Settings (the owner, 24 Dec 2026).
  const [per, setPer] = useState(presetPer > 0 ? String(presetPer) : '')
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [fabrics, setFabrics] = useState<Fabric[]>([])
  const [fabricItemId, setFabricItemId] = useState(issue.fabricItem?.id ?? '')
  // This colour's own fabrics (a colour-wise BOM), and a manager's reason for another than the lay went with.
  const [cutLine, setCutLine] = useState<CutLine | null>(null)
  const [overrideReason, setOverrideReason] = useState('')
  // What the contractor was given with the lay: as issued, or put in here when it was left off.
  const [fabricGiven, setFabricGiven] = useState(num(issue.fabricIssued))
  const [fabricUsed, setFabricUsed] = useState(num(issue.fabricIssued))
  const [wastage, setWastage] = useState('')
  /** Each size received as issued: every piece still with the contractor. The fabric, and bundles changed by hand, stay as entered. */
  const receiveAll = () => setQty(Object.fromEntries(sizes.map((z) => [z.id, planned[z.id] ? String(planned[z.id]) : ''])))
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  // Less than is still with the contractor: more to come keeps the issue open (23 Dec 2026).
  const [moreToCome, setMoreToCome] = useState(true)
  const [saving, setSaving] = useState(false)
  // Held at once, before the screen can redraw: a second click does nothing (24 Dec 2026).
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { fabrics: Fabric[]; lines: CutLine[] } }>(`/production/orders/${d.mo.id}/cutting`)
      .then((res) => {
        if (!alive) return
        const line = res.data.lines.find((l) => l.id === d.card.moLineId) ?? null
        const list = ownFirst(res.data.fabrics.filter((f) => f.issued > 0), line)
        // A lay cut by a job worker: its fabric went to them on the Job Work Out challan, not issued to the
        // order, so it is not in the list. It is still the fabric the lay went with: shown, not "Pick the fabric".
        const laid = issue.fabricItem
        if (laid && !list.some((f) => f.itemId === laid.id)) {
          const { id, uom, ...rest } = laid
          const given = Number(issue.fabricIssued) || 0
          list.unshift({ ...rest, itemId: id, uom: uom?.symbol ?? null, fabric: true, issued: given, left: given })
        }
        setCutLine(line)
        setFabrics(list)
        const own = line?.ownFabrics ? list.find((f) => line.ownFabrics!.includes(f.itemId)) : undefined
        setFabricItemId((cur) => cur || (own ?? list.find((f) => f.fabric) ?? list[0])?.itemId || '')
      })
      .catch(() => alive && setError('Could not load the fabric issued to the order.'))
    return () => {
      alive = false
    }
  }, [d.mo.id])

  const n = (v: string | undefined) => Number(v) || 0
  const total = sizes.reduce((s, z) => s + n(qty[z.id]), 0)
  const perQty = n(per)
  const bundleSizes = sizes.map((z) => ({ id: z.id, code: z.code, good: n(qty[z.id]) }))
  const tied = bundlesFor(bundleSizes, perQty, typed, smallLastBundle)
  const bundles = tied.count
  const manager = can('production', 'approve')
  const fabric = fabrics.find((f) => f.itemId === fabricItemId)
  const unit = fabric?.uom ?? issue.fabricItem?.uom?.symbol ?? ''
  const who = issue.cutterName ?? 'the contractor'

  // Given, less used and waste: what is left over with the contractor.
  const given = fabricGiven.trim() === '' ? null : n(fabricGiven)
  const leftOver = given == null ? null : Math.round((given - n(fabricUsed) - n(wastage)) * 1000) / 1000
  // A batch with more to come: what is not used stays with them for the rest of the issue.
  const batch = moreToCome && total > 0 && total < issue.plannedPieces
  const leftNote =
    given == null
      ? { warn: false, text: `Put in the fabric given to ${who} to see what is left over with them.` }
      : batch && leftOver! > 0
        ? { warn: false, text: `${fabricQty(leftOver!, unit)} stays with ${who} for the rest of ${issue.cutOrderNumber}.` }
        : leftOver! > 0
        ? { warn: true, text: `${fabricQty(leftOver!, unit)} left over — it stays on record with ${who} until it is accounted for.` }
        : leftOver! < 0
          ? { warn: true, text: `Used and waste come to ${fabricQty(-leftOver!, unit)} more than the ${fabricQty(given, unit)} given — check the figures.` }
          : { warn: false, text: `All ${fabricQty(given, unit)} given is accounted for: used and waste.` }

  // Another fabric than the lay went with, not the colour's own: a production manager's reason (a colour-wise BOM).
  const fabricRule = fabricItemId !== (issue.fabricItem?.id ?? '') ? colourFabricProblem(cutLine, fabric, overrideReason, manager) : null
  /** What is wrong as filled, each shown under its own box; Save goes to the first. */
  const dateIssue = dateProblem(date, issueDay)
  /** A size received beyond what is pending: a production manager's, with the box ticked. */
  const overAt = (sizeId: string) => (n(qty[sizeId]) > Number(planned[sizeId] ?? 0) && !(allowExcess && manager) ? overCutterText(Number(planned[sizeId] ?? 0), manager) : null)
  const problems: Array<{ at: string; text: string }> = [
    ...(dateIssue ? [{ at: 'receive-date', text: dateIssue }] : []),
    ...(!total ? [{ at: 'receive-pieces', text: 'Enter the pieces received cut, by size.' }] : []),
    ...sizes.filter((z) => overAt(z.id)).map((z) => ({ at: `receive-size-${z.id}`, text: overAt(z.id)! })),
    ...(total > 0 && tied.missing.length ? [{ at: 'bundles-per', text: 'Enter pieces per bundle, or type each size’s bundles.' }] : []),
    // Said on its own row of the bundles.
    ...tied.rows.filter((r) => r.error).map((r) => ({ at: `bundles-${r.id}`, text: r.error! })),
    ...(!fabricItemId ? [{ at: 'receive-fabric', text: 'Say which fabric was cut.' }] : []),
    ...(fabricRule ? [{ at: 'receive-fabric', text: fabricRule }] : []),
  ]
  const problemAt = (at: string) => {
    const p = problems.find((x) => x.at === at)
    return p ? <span className="warn-text mt-1 block text-xs">{p.text}</span> : null
  }

  const save = async () => {
    if (sending.current) return
    if (problems.length) {
      goToFirst(problems.map((p) => p.at))
      return
    }
    sending.current = true
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/cutting/${issue.id}/receive`, {
        cutDate: date,
        fabricItemId,
        fabricGiven: given,
        fabricUsed: n(fabricUsed),
        wastage: n(wastage),
        // The bundles as shown, size by size, and the pieces per bundle they were split by.
        bundles: tied.list,
        bundleSize: perQty || undefined,
        planned: Object.entries(planned).map(([sizeId, q]) => ({ sizeId, qty: Number(q) })),
        sizes: sizes.map((z) => ({ sizeId: z.id, qty: n(qty[z.id]) })).filter((z) => z.qty > 0),
        allowExcess: allowExcess && manager,
        ...(notOwnFabric(cutLine, fabric) && overrideReason.trim() ? { fabricOverrideReason: overrideReason.trim() } : {}),
        notes: notes.trim() || null,
        clientKey,
        moreToCome,
      })
      onSaved(res.message ?? 'Received.', res.data.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not receive it.')
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  return (
    <FormFrame
      icon={PackageOpen}
      title={`Receive cut · ${issue.cutOrderNumber}`}
      subtitle={`From ${who} · ${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
      width="max-w-3xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Boxes size={15} />} Receive {total ? `${pcs(total)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={
        problems.length ? (
          <span className="warn-text">{problems.length === 1 ? 'One box needs putting right — see the note under it.' : `${problems.length} boxes need putting right — see the notes under them.`}</span>
        ) : (
          `${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}; the stickers open to print.`
        )
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      {/* When it came back, its bundles and its fabric — first, as the issuing window has its issue details first. */}
      <Section icon={PackageOpen} title="Receipt details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block" id="receive-date">
            <span className="form-label">Received on</span>
            <input type="date" className={`form-input ${dateIssue ? 'border-red-400' : ''}`} value={date} min={issueDay} max={localDay()} onChange={(e) => setDate(e.target.value)} aria-label="Received on" />
            {problemAt('receive-date')}
          </label>
          {/* From the issue, and not changed here: another contractor would break the tracking (24 Dec 2026). */}
          <div className="block">
            <span className="form-label">Cutting contractor</span>
            <div className="form-input bg-secondary/40 flex items-center" aria-label="Cutting contractor" aria-readonly="true">
              {issue.cutterName ?? 'Cutting department'}
            </div>
          </div>
          <label className="block sm:col-span-2 lg:col-span-2" id="receive-fabric">
            <span className="form-label">Fabric</span>
            <SmartSelect className="form-input" value={fabricItemId} onChange={(e) => setFabricItemId(e.target.value)} aria-label="Fabric">
              <option value="">Pick the fabric…</option>
              {fabrics.map((f) => (
                // The code and the design and colour under the name, searched too.
                <option key={f.itemId} value={f.itemId} data-sub={[f.code, `${f.left} ${f.uom ?? ''} not yet used`, itemShade(f)].filter(Boolean).join(' · ')}>
                  {f.name}
                </option>
              ))}
            </SmartSelect>
            {/* The box shows the name only: which design and colour was picked, under it. */}
            {fabric && itemShade(fabric) && <span className="text-muted-foreground mt-1 block text-xs">{itemShade(fabric)}</span>}
            {fabricItemId !== (issue.fabricItem?.id ?? '') && (
              <ColourFabricRule line={cutLine} fabric={fabric} reason={overrideReason} onReason={setOverrideReason} manager={manager} />
            )}
            {problemAt('receive-fabric')}
          </label>
          <label className="block">
            <span className="form-label">Fabric given{unit ? ` (${unit})` : ''}</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={fabricGiven} placeholder="0" onValueChange={setFabricGiven} aria-label="Fabric given" />
          </label>
          <label className="block">
            <span className="form-label">Fabric used{unit ? ` (${unit})` : ''}</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={fabricUsed} placeholder="0" onValueChange={setFabricUsed} aria-label="Fabric used" />
          </label>
          <label className="block">
            <span className="form-label">Cut waste{unit ? ` (${unit})` : ''}</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={wastage} placeholder="0" onValueChange={setWastage} aria-label="Cut waste" />
          </label>
          <div className="block">
            <span className="form-label">Left over{unit ? ` (${unit})` : ''}</span>
            <p
              className={`border-border flex min-h-[2.5rem] items-center justify-end rounded-lg border border-dashed px-3 text-sm font-semibold tabular-nums ${leftOver ? 'warn-text' : 'text-foreground'}`}
              aria-label="Left over"
            >
              {leftOver == null ? '—' : leftOver.toLocaleString('en-IN', { maximumFractionDigits: 3 })}
            </p>
          </div>
          <p className={`text-xs sm:col-span-2 lg:col-span-4 ${leftNote.warn ? 'warn-text' : 'text-muted-foreground'}`}>{leftNote.text}</p>
          <div className="sm:col-span-2 lg:col-span-4">
            <FabricUseLine used={n(fabricUsed)} pieces={total} bom={d.card.average != null && Number(d.card.average) > 0 ? Number(d.card.average) : null} unit={unit || 'm'} overPct={overBomPct} />
          </div>
          <label className="block sm:col-span-2 lg:col-span-4">
            <span className="form-label">Note (optional)</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} aria-label="Note" />
          </label>
        </div>
      </Section>
      <Section
        icon={Boxes}
        title="Pieces received, by size"
        actions={
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={receiveAll} title="Every piece still with the contractor, size by size: then change what differs">
            <CopyCheck size={14} /> Receive full quantity
          </button>
        }
      >
        <div id="receive-pieces">
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="data-table w-full table-fixed text-sm">
              <colgroup>
                <col style={{ width: '24%' }} />
                <col />
                <col style={{ width: '12rem' }} />
                <col />
              </colgroup>
              <thead>
                <tr className="bg-secondary whitespace-nowrap">
                  <th>Size</th>
                  <th style={{ textAlign: 'right' }} title="Still to come from the contractor before this receipt">
                    Pending qty
                  </th>
                  <th style={{ textAlign: 'right' }}>Received</th>
                  <th style={{ textAlign: 'right' }} title="Still with the contractor after this receipt, to be received later">
                    Balance qty
                  </th>
                </tr>
              </thead>
              <tbody data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
                {sizes.map((z) => (
                  <tr key={z.id} id={`receive-size-${z.id}`} data-grid-row>
                    <td className="font-semibold">{z.code}</td>
                    <td className="text-right tabular-nums">{pcs(Number(planned[z.id] ?? 0))}</td>
                    <td>
                      <StepInput
                        className={`form-input h-9 w-full text-right text-sm tabular-nums ${overAt(z.id) ? 'border-red-400' : ''}`}
                        value={qty[z.id] ?? ''}
                        placeholder="0"
                        onValueChange={(v) => setQty((q) => ({ ...q, [z.id]: v }))}
                        aria-label={`Size ${z.code} received`}
                      />
                      {overAt(z.id) && <span className="mt-1 block text-xs text-red-400">{overAt(z.id)}</span>}
                    </td>
                    <td className="text-right tabular-nums" aria-label={`Size ${z.code} balance qty`}>
                      {pcs(Math.max(0, Number(planned[z.id] ?? 0) - n(qty[z.id])))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {problemAt('receive-pieces')}
        </div>
        <MoreToComeChoice issueNo={issue.cutOrderNumber} withCutter={issue.plannedPieces} receiving={total} cutter={issue.cutterName} moreToCome={moreToCome} onChange={setMoreToCome} />
        {manager && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
            Allow more than the order (production manager)
          </label>
        )}
      </Section>
      <div id="receive-bundles">
        <BundlesSection sizes={bundleSizes} per={per} small={smallLastBundle} onPer={setPer} typed={typed} onTyped={setTyped} />
      </div>
    </FormFrame>
  )
}
