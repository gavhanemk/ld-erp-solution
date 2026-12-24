'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Boxes, CheckCircle2, CopyCheck, Layers, Loader2, XCircle } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { newClientKey, pcs, type JobCardCutting, type JobCardDetail } from './types'
import { ColourFabricNote } from './ColourFabricRule'
import { MoreToComeChoice } from './MoreToComeChoice'
import { bundlesOf } from './bundleSplit'

/*
 * Cut pieces received from a cutting contractor, with the rolls handed over to them (23 Dec 2026, the owner:
 * "users should enter the actual quantity received, in metres and pieces, directly"). No layers and no marker:
 *
 * - Each roll with the contractor is listed with a tick (scanned once, at the store's issue; not scanned again).
 *   For a roll cut from now, the fabric left over is entered, and any damaged (with why) or short; the metres
 *   used work themselves out as given − left over − damaged − short.
 * - Each size's pieces as received, and any rejected.
 * - "Receive full quantity" fills it all as issued: every piece still with the contractor, every roll used up.
 *   What differs is then changed.
 *
 * Saved as a lay with its rolls recorded, so each roll gives what it gave, keeps its end-bit and can be undone;
 * the pieces are tied into bundles as typed for each size (12+13), or one bundle a size when left empty. The server's own preview checks the rolls as it is filled.
 * The grids move like a spreadsheet: Enter to the next box, ↑ ↓ up and down a column, ← → along a row.
 */

type Reason = { id: string; name: string; paidBy: string; appliesTo: string }
type Row = {
  packageId: string
  code: string
  /** Cut from in this receipt: ticked. Unticked, it stays with the contractor for a later batch. */
  use: boolean
  /** What the contractor holds of it: its metres. */
  held: number | null
  unit: string
  item: string
  endBit: string
  damage: string
  damageReasonId: string
  short: string
}
/** A size as received: its pieces, its rejects, and its bundles as tied ("12+13"; empty = one bundle). */
type SizeRow = { cut: string; rejected: string; bundles: string }

interface Preview {
  rolls: Array<{ packageId: string; code: string; used: number; balanced: boolean; sum: string; lotNo: string | null }>
  sizes: Array<{ sizeId: string | null; code: string; cut: number; rejected: number; good: number }>
  totals: { received: number; used: number; endBit: number; damage: number; short: number; pieces: number; rejected: number }
  warnings: string[]
  problems: string[]
  /** The rolls are not the colour's own fabric (a colour-wise BOM): a production manager's reason is asked for. */
  colourFabric?: { colour: string; own: string[]; fabric: string } | null
}

/** A roll handed over with the issue and still with its contractor (GET /production/cutting-issues/:id/rolls). */
export interface GivenRoll {
  id: string
  code: string
  qty: number
  unit: string
  item: string
  holder: string | null
}

const n = (v: string) => Number(v) || 0
const r3 = (v: number) => Math.round(v * 1000) / 1000
const m = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const PAID_BY: Record<string, string> = { SUPPLIER: 'supplier', CONTRACTOR: 'contractor', VENDOR: 'outside unit', US: 'us' }

export function RollLayDialog({
  d,
  issue,
  givenRolls,
  onClose,
  onSaved,
}: {
  d: JobCardDetail
  issue: JobCardCutting
  /** The rolls with the contractor on the issue, in the order given (23 Dec 2026). */
  givenRolls?: GivenRoll[]
  onClose: () => void
  onSaved: (message: string, cuttingId: string) => void
}) {
  // Kept the same between renders: the preview runs again only when something typed changes.
  const sizes = useMemo(() => {
    const planned = issue.plannedBreakup ?? {}
    return (d.line?.sizes ?? []).filter((z) => planned[z.id] || !Object.keys(planned).length)
  }, [d.line, issue.plannedBreakup])
  /** Still with the contractor on the issue, size by size. */
  const withCutter = (sizeId: string) => Number(issue.plannedBreakup?.[sizeId] ?? 0)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [contractorId, setContractorId] = useState('')
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [perSize, setPerSize] = useState<Record<string, SizeRow>>(Object.fromEntries(sizes.map((z) => [z.id, { cut: '', rejected: '', bundles: '' }])))
  const [rows, setRows] = useState<Row[]>(() =>
    (givenRolls ?? []).map((r) => ({ packageId: r.id, code: r.code, use: true, held: r.qty, unit: r.unit, item: r.item, endBit: '', damage: '', damageReasonId: '', short: '' })),
  )
  const [reasons, setReasons] = useState<Reason[]>([])
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  // Less than is still with the contractor: more to come keeps the issue open.
  const [moreToCome, setMoreToCome] = useState(true)
  // Rolls not of the colour's own fabric (a colour-wise BOM): a production manager's reason, kept on the receipt.
  const [overrideReason, setOverrideReason] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Save pressed with something missing: the list turns from a hint to a stop.
  const [tried, setTried] = useState(false)
  const manager = can('production', 'approve')

  useEffect(() => {
    api
      .get<{ data: Array<{ id: string; code: string; name: string }> }>('/masters/contractors?limit=200&active=true&sort=name&order=asc')
      .then((r) => setContractors(r.data))
      .catch(() => setContractors([]))
    api
      .get<{ data: Reason[] }>('/masters/loss-reasons?limit=200&active=true&sort=sortOrder&order=asc')
      .then((r) => setReasons(r.data.filter((x) => x.appliesTo !== 'PIECES')))
      .catch(() => setReasons([]))
  }, [])
  // The rolls are with the issue's contractor: picked to start with.
  useEffect(() => {
    if (!givenRolls?.length) return
    const name = issue.cutterName?.trim().toLowerCase()
    const c = name ? contractors.find((x) => x.name.trim().toLowerCase() === name) : null
    if (c) setContractorId((now) => now || c.id)
  }, [contractors, givenRolls, issue.cutterName])

  /** A roll's metres used: what it held, less what is left over, damaged and short. */
  const usedOf = (r: Row) => r3((r.held ?? 0) - n(r.endBit) - n(r.damage) - n(r.short))
  const ticked = rows.filter((r) => r.use)
  const received = sizes.reduce((s, z) => s + n(perSize[z.id]?.cut ?? ''), 0)

  const body = useMemo(
    () => ({
      issueId: issue.id,
      cutDate: date,
      contractorId: contractorId || null,
      cutterName: issue.cutterName,
      ratio: issue.ratio,
      byMetres: true,
      // Each size's bundles as typed, in the size order; empty = one bundle of its good pieces.
      bundles: sizes.flatMap((z) => {
        const r = perSize[z.id] ?? { cut: '', rejected: '', bundles: '' }
        return bundlesOf(r.bundles, Math.max(0, n(r.cut) - n(r.rejected))).qtys.map((qty) => ({ sizeId: z.id, qty }))
      }),
      sizes: (sizes.length ? sizes : [{ id: null as string | null, code: '' }]).map((z) => {
        const r = perSize[z.id ?? ''] ?? { cut: '', rejected: '', bundles: '' }
        return { sizeId: z.id, perPly: 0, cut: n(r.cut), rejected: n(r.rejected) }
      }),
      rolls: ticked.map((r) => ({ packageId: r.packageId, used: Math.max(0, usedOf(r)), endBit: n(r.endBit), damage: n(r.damage), damageReasonId: r.damageReasonId || null, short: n(r.short) })),
      allowExcess: allowExcess && manager,
      fabricOverrideReason: overrideReason.trim() || null,
      notes: notes.trim() || null,
      clientKey,
      moreToCome,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [issue, date, contractorId, sizes, perSize, rows, allowExcess, manager, overrideReason, notes, clientKey, moreToCome],
  )
  const ready = ticked.length > 0 && received > 0

  // The server's own check, a moment after each change: the rolls (who holds them, whose fabric) and their sums.
  useEffect(() => {
    if (!ready) {
      setPreview(null)
      return
    }
    let alive = true
    setChecking(true)
    const t = setTimeout(() => {
      api
        .post<{ data: Preview }>(`/production/cutting/${d.mo.id}/lays/preview`, body)
        .then((r) => {
          if (!alive) return
          setPreview(r.data)
          setError(null)
        })
        .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not check it.'))
        .finally(() => alive && setChecking(false))
    }, 400)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [body, ready, d.mo.id])

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)))
  const setSize = (sizeId: string, patch: Partial<SizeRow>) => setPerSize((p) => ({ ...p, [sizeId]: { ...(p[sizeId] ?? { cut: '', rejected: '', bundles: '' }), ...patch } }))

  /** Received as issued: every piece still with the contractor, every roll used up. Then what differs is changed. */
  const receiveAll = () => {
    setRows((rs) => rs.map((r) => ({ ...r, use: true, endBit: '', damage: '', damageReasonId: '', short: '' })))
    setPerSize((p) => Object.fromEntries(sizes.map((z) => [z.id, { cut: withCutter(z.id) ? String(withCutter(z.id)) : '', rejected: '', bundles: p[z.id]?.bundles ?? '' }])))
  }

  /** What it still needs before it can be saved, in the order it is filled in. */
  const overUsed = ticked.filter((r) => usedOf(r) < 0).map((r) => r.code)
  const noReason = ticked.filter((r) => n(r.damage) > 0 && !r.damageReasonId).map((r) => r.code)
  const missing = [
    !ticked.length && 'a roll ticked',
    !received && 'the pieces received',
    noReason.length > 0 && `why ${noReason.join(', ')} ${noReason.length === 1 ? 'was' : 'were'} damaged`,
  ].filter((x): x is string => !!x)

  const save = async () => {
    if (missing.length || overUsed.length || badBundles.length) {
      setTried(true)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/cutting/${d.mo.id}/lays`, body)
      onSaved(res.message ?? 'Saved.', res.data.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save it.')
    } finally {
      setSaving(false)
    }
  }

  const unit = rows[0]?.unit || 'm'
  // The reason column only while a roll has damage on it.
  const anyDamage = ticked.some((r) => n(r.damage) > 0)
  const unbalanced = preview?.rolls.filter((r) => !r.balanced) ?? []
  /** A roll's fabric, without its code again: "DREAM COTTON". */
  const fabricOf = (r: Row) => r.item.split(' · ').slice(1).join(' · ') || r.item
  const lotOf = (r: Row) => preview?.rolls.find((x) => x.packageId === r.packageId)?.lotNo ?? null
  const totals = sizes.reduce(
    (t, z) => {
      const r = perSize[z.id]
      const cut = n(r?.cut ?? '')
      const rej = Math.min(cut, n(r?.rejected ?? ''))
      return { withCutter: t.withCutter + withCutter(z.id), received: t.received + cut, rejected: t.rejected + rej, good: t.good + cut - rej }
    },
    { withCutter: 0, received: 0, rejected: 0, good: 0 },
  )
  /** Each size's bundles, read from its box: the pieces in each, or why they do not add up. */
  const splitOf = (sizeId: string) => {
    const r = perSize[sizeId] ?? { cut: '', rejected: '', bundles: '' }
    return bundlesOf(r.bundles, Math.max(0, n(r.cut) - n(r.rejected)))
  }
  const bundles = sizes.reduce((s, z) => s + splitOf(z.id).qtys.length, 0)
  const badBundles = sizes.filter((z) => splitOf(z.id).error && n(perSize[z.id]?.cut ?? '') > 0).map((z) => z.code)
  const numberBox = 'form-input h-9 w-full text-right text-sm tabular-nums'
  const dash = <span className="text-muted-foreground">—</span>
  const blocked = (preview?.problems.length ?? 0) > 0

  return (
    <FormFrame
      icon={Layers}
      title={`Receive cut · ${issue.cutOrderNumber}`}
      subtitle={`${issue.cutterName ?? 'Cutting'} · ${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
      width="max-w-5xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving} data-hotkey="save">
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Boxes size={15} />} Save{totals.good ? ` · ${pcs(totals.good)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={
        missing.length ? (
          <span className={tried ? 'warn-text font-medium' : 'text-muted-foreground'}>To save, enter {missing.join(', ')}.</span>
        ) : overUsed.length ? (
          <span className="warn-text font-medium">{overUsed.join(', ')}: more is left over, damaged and short than was given.</span>
        ) : badBundles.length ? (
          <span className="warn-text font-medium">Size {badBundles.join(', ')}: the bundles do not add up to the good pieces.</span>
        ) : checking ? (
          <span className="text-muted-foreground">Checking…</span>
        ) : blocked ? (
          <span className="warn-text">{preview!.problems.length === 1 ? 'One thing stops the save: see above.' : `${preview!.problems.length} things stop the save: see above.`}</span>
        ) : (
          `${pcs(totals.good)} pcs in ${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}; their stickers open to print.`
        )
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section
        icon={Layers}
        title="Issue details"
        actions={
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={receiveAll} title="Every piece still with the contractor, every roll used up: then change what differs">
            <CopyCheck size={14} /> Receive full quantity
          </button>
        }
      >
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label className="block">
            <span className="form-label">Received on</span>
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="block">
            <span className="form-label">Cutting contractor</span>
            <SmartSelect className="form-input" value={contractorId} onChange={(e) => setContractorId(e.target.value)} aria-label="Cutting contractor">
              <option value="">The cutting department holds the rolls</option>
              {contractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} {c.name}
                </option>
              ))}
            </SmartSelect>
          </label>
        </div>
      </Section>

      <Section icon={Layers} title="Fabric rolls">
        <p className="text-muted-foreground mb-3 text-sm">
          Tick each roll cut from, and enter the fabric left over. The metres used work themselves out. A roll not ticked stays with the contractor for the next batch.
        </p>
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table w-full table-fixed text-sm" style={{ minWidth: anyDamage ? '50rem' : '42rem' }}>
            <colgroup>
              <col style={{ width: '3.25rem' }} />
              <col />
              <col style={{ width: '6.5rem' }} />
              <col style={{ width: '7.5rem' }} />
              <col style={{ width: '7rem' }} />
              {anyDamage && <col style={{ width: '10rem' }} />}
              <col style={{ width: '6.5rem' }} />
              <col style={{ width: '7rem' }} />
            </colgroup>
            <thead>
              <tr className="bg-secondary">
                <th title="Cut from in this receipt">Use</th>
                <th>Roll</th>
                <th style={{ textAlign: 'right' }}>Given ({unit})</th>
                <th style={{ textAlign: 'right' }} title="The end-bit: what came back of the roll">
                  Left over ({unit})
                </th>
                <th style={{ textAlign: 'right' }}>Damaged ({unit})</th>
                {anyDamage && <th>Why damaged</th>}
                <th style={{ textAlign: 'right' }} title="Less on the roll than its sticker said">
                  Short ({unit})
                </th>
                <th style={{ textAlign: 'right' }}>Used ({unit})</th>
              </tr>
            </thead>
            <tbody data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
              {rows.map((r, i) => {
                const used = usedOf(r)
                const f = preview?.rolls.find((x) => x.packageId === r.packageId)
                const lot = lotOf(r)
                return (
                  <tr key={r.packageId} data-grid-row className={r.use ? '' : 'opacity-55'}>
                    <td>
                      <input type="checkbox" data-grid-skip className="accent-primary h-4 w-4" checked={r.use} onChange={(e) => setRow(i, { use: e.target.checked })} aria-label={`Use ${r.code}`} />
                    </td>
                    <td className="min-w-0">
                      <span className="block truncate font-mono text-xs font-semibold" title={r.code}>
                        {r.code}
                      </span>
                      <span className="text-muted-foreground block truncate text-xs" title={[fabricOf(r), lot ? `lot ${lot}` : null].filter(Boolean).join(' · ')}>
                        {fabricOf(r)}
                        {lot ? ` · lot ${lot}` : ''}
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{r.held != null ? m(r.held) : dash}</td>
                    <td>
                      <StepInput decimals className={numberBox} value={r.use ? r.endBit : ''} placeholder={r.use ? '0.00' : '—'} disabled={!r.use} onValueChange={(v) => setRow(i, { endBit: v })} aria-label={`${r.code} left over`} />
                    </td>
                    <td>
                      <StepInput decimals className={numberBox} value={r.use ? r.damage : ''} placeholder={r.use ? '0.00' : '—'} disabled={!r.use} onValueChange={(v) => setRow(i, { damage: v })} aria-label={`${r.code} damaged`} />
                    </td>
                    {anyDamage && (
                      <td>
                        {r.use && n(r.damage) > 0 ? (
                          <SmartSelect className="form-input h-9 w-full text-sm" value={r.damageReasonId} onChange={(e) => setRow(i, { damageReasonId: e.target.value })} aria-label={`${r.code} why damaged`}>
                            <option value="">Pick…</option>
                            {reasons.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name} ({PAID_BY[x.paidBy] ?? x.paidBy})
                              </option>
                            ))}
                          </SmartSelect>
                        ) : (
                          dash
                        )}
                      </td>
                    )}
                    <td>
                      <StepInput decimals className={numberBox} value={r.use ? r.short : ''} placeholder={r.use ? '0.00' : '—'} disabled={!r.use} onValueChange={(v) => setRow(i, { short: v })} aria-label={`${r.code} short`} />
                    </td>
                    <td className={`text-right font-semibold tabular-nums ${r.use && used < 0 ? 'text-red-400' : ''}`}>
                      {r.use ? (
                        <span className="inline-flex items-center justify-end gap-1" title={f?.sum}>
                          {m(used)}
                          {f && (f.balanced ? <CheckCircle2 size={13} className="text-emerald-500" /> : <XCircle size={13} className="text-red-400" />)}
                        </span>
                      ) : (
                        dash
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {unbalanced.length > 0 && (
          <div className="mt-2 space-y-1 text-sm">
            {unbalanced.map((r) => (
              <p key={r.code} className="flex items-start gap-1.5 text-red-400">
                <XCircle size={15} className="mt-0.5 shrink-0" /> {r.sum}
              </p>
            ))}
          </div>
        )}
      </Section>

      <Section icon={Boxes} title="Pieces received, by size">
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table table-totals w-full table-fixed text-sm" style={{ minWidth: '44rem' }}>
            <colgroup>
              <col style={{ width: '14%' }} />
              <col />
              <col />
              <col />
              <col />
              <col style={{ width: '26%' }} />
            </colgroup>
            <thead>
              <tr className="bg-secondary">
                <th>Size</th>
                <th style={{ textAlign: 'right' }}>With cutter</th>
                <th style={{ textAlign: 'right' }}>Received</th>
                <th style={{ textAlign: 'right' }}>Rejected</th>
                <th style={{ textAlign: 'right' }}>Good pieces</th>
                <th title="The pieces in each bundle, as tied: 12+13. Empty: one bundle of all the good pieces.">Bundles</th>
              </tr>
            </thead>
            <tbody data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
              {sizes.map((z) => {
                const r = perSize[z.id] ?? { cut: '', rejected: '', bundles: '' }
                const good = Math.max(0, n(r.cut) - n(r.rejected))
                const split = splitOf(z.id)
                return (
                  <tr key={z.id} data-grid-row>
                    <td className="font-semibold">{z.code}</td>
                    <td className="text-right tabular-nums">{pcs(withCutter(z.id))}</td>
                    <td>
                      <StepInput className={numberBox} value={r.cut} placeholder="0" onValueChange={(v) => setSize(z.id, { cut: v })} aria-label={`Size ${z.code} received`} />
                    </td>
                    <td>
                      <StepInput className={numberBox} value={r.rejected} placeholder="0" onValueChange={(v) => setSize(z.id, { rejected: v })} aria-label={`Size ${z.code} rejected`} />
                    </td>
                    <td className="text-right font-semibold tabular-nums">{good ? pcs(good) : dash}</td>
                    <td>
                      <input
                        className={`form-input h-9 w-full text-sm tabular-nums ${split.error && n(r.cut) > 0 ? 'border-red-400' : ''}`}
                        value={r.bundles}
                        placeholder={good ? String(good) : 'One bundle'}
                        maxLength={200}
                        onChange={(e) => setSize(z.id, { bundles: e.target.value })}
                        aria-label={`Size ${z.code} bundles`}
                      />
                      {good > 0 && (
                        <span className={`mt-0.5 block text-xs ${split.error ? 'text-red-400' : 'text-muted-foreground'}`}>
                          {split.error ?? (split.qtys.length === 1 ? '1 bundle' : `${split.qtys.length} bundles`)}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td className="text-right tabular-nums">{pcs(totals.withCutter)}</td>
                <td className="text-right tabular-nums">{pcs(totals.received)}</td>
                <td className="text-right tabular-nums">{pcs(totals.rejected)}</td>
                <td className="text-right tabular-nums">{pcs(totals.good)}</td>
                <td className="tabular-nums">{bundles ? `${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}` : ''}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <MoreToComeChoice issueNo={issue.cutOrderNumber} withCutter={issue.plannedPieces} receiving={totals.received} cutter={issue.cutterName} moreToCome={moreToCome} onChange={setMoreToCome} />
        {manager && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
            Allow more than the order (production manager)
          </label>
        )}
        <label className="mt-3 block">
          <span className="form-label">Note (optional)</span>
          <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} aria-label="Note" />
        </label>
      </Section>

      {preview?.colourFabric && (
        <ColourFabricNote
          colour={preview.colourFabric.colour}
          own={preview.colourFabric.own}
          fabric={preview.colourFabric.fabric}
          reason={overrideReason}
          onReason={setOverrideReason}
          manager={manager}
        />
      )}

      {preview && (preview.problems.length > 0 || preview.warnings.length > 0) && (
        <div className="space-y-1.5">
          {preview.problems
            .filter((p) => !unbalanced.some((u) => p.startsWith(u.sum)))
            .map((p) => (
              <p key={p} className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-2 text-sm text-red-400">
                <XCircle size={15} className="mt-0.5 shrink-0" /> {p}
              </p>
            ))}
          {preview.warnings.map((w) => (
            <p key={w} className="warn-text flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {w}
            </p>
          ))}
        </div>
      )}
    </FormFrame>
  )
}
