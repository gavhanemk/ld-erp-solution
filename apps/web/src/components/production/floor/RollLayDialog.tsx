'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Boxes, CheckCircle2, CopyCheck, Layers, Loader2, XCircle } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { newClientKey, pcs, type JobCardCutting, type JobCardDetail } from './types'
import { ColourFabricNote } from './ColourFabricRule'
import { MoreToComeChoice } from './MoreToComeChoice'
import { BundlesSection, bundlesFor } from './BundlesSection'
import { FabricUseLine, dateProblem, goToFirst, localDay, overCutterText } from './receiveRules'

/*
 * Cut pieces received from a cutting contractor, with the rolls handed over to them (23 Dec 2026, the owner:
 * "users should enter the actual quantity received, in metres and pieces, directly"). No layers and no marker:
 *
 * - Receipt details: the day received (not in the future, not before the issue) and the contractor, from the
 *   issue and not changed here — another contractor would break the tracking (24 Dec 2026).
 * - Each roll with the contractor is listed with a tick (scanned once, at the store's issue; not scanned again).
 *   For a roll cut from now, the fabric left over is entered, and any damaged (with why) or short; the metres
 *   used work themselves out as given − left over − damaged − short, and must come to more than nought. The
 *   rolls ticked are of one lot; their metres per piece are set against the BOM's, warned of past a setting.
 * - Each size's pieces as received, and any rejected; the pending and balance quantities are shown, and more than
 *   that needs a production manager. "Receive full quantity" fills each size as issued.
 * - Then the bundles, a step of their own (BundlesSection).
 *
 * Every check is said beside its own box, and Save goes to the first; the server checks each again. Saved as a
 * lay with its rolls recorded, so each roll gives what it gave, keeps its end-bit and can be undone. The grids
 * move like a spreadsheet: Enter to the next box, ↑ ↓ up and down a column, ← → along a row.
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
  lotNo: string | null
  endBit: string
  damage: string
  damageReasonId: string
  short: string
}
/** A size as received: its pieces and its rejects. */
type SizeRow = { cut: string; rejected: string }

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
  lotNo?: string | null
  holder: string | null
}

const n = (v: string) => Number(v) || 0
const r3 = (v: number) => Math.round(v * 1000) / 1000
const m = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const PAID_BY: Record<string, string> = { SUPPLIER: 'supplier', CONTRACTOR: 'contractor', VENDOR: 'outside unit', US: 'us' }
const LOTS = 'These rolls are from different lots. Save each lot as a separate receipt.'
/** The server's own words for what this form already says beside a box: not said twice. */
const SAID_HERE = [/: nothing was used from it/, /^These rolls are from different lots/, /bundles add up to/, /rejected is more than/, /: receive it from them, not from another contractor/]

export function RollLayDialog({
  d,
  issue,
  givenRolls,
  presetPer = 0,
  smallLastBundle,
  overBomPct,
  onClose,
  onSaved,
}: {
  d: JobCardDetail
  issue: JobCardCutting
  /** The rolls with the contractor on the issue, in the order given (23 Dec 2026). */
  givenRolls?: GivenRoll[]
  /** Pieces per bundle saved in Settings: the box starts with it; 0 = it starts empty. */
  presetPer?: number
  /** A last bundle this small or smaller joins the one before it (Settings). */
  smallLastBundle: number
  /** Fabric per piece more than this % above the BOM is warned of (Settings). */
  overBomPct: number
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
  const issueDay = localDay(issue.cutDate)
  const [date, setDate] = useState(localDay())
  const [contractorId, setContractorId] = useState('')
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [perSize, setPerSize] = useState<Record<string, SizeRow>>(Object.fromEntries(sizes.map((z) => [z.id, { cut: '', rejected: '' }])))
  const [rows, setRows] = useState<Row[]>(() =>
    (givenRolls ?? []).map((r) => ({ packageId: r.id, code: r.code, use: true, held: r.qty, unit: r.unit, item: r.item, lotNo: r.lotNo ?? null, endBit: '', damage: '', damageReasonId: '', short: '' })),
  )
  const [reasons, setReasons] = useState<Reason[]>([])
  // The bundles: pieces per bundle for this receipt, and the sizes whose bundles were changed by hand.
  // Empty until the user enters it, unless a number is saved in Settings (the owner, 24 Dec 2026).
  const [per, setPer] = useState(presetPer > 0 ? String(presetPer) : '')
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  // Less than is still with the contractor: more to come keeps the issue open.
  const [moreToCome, setMoreToCome] = useState(true)
  // Rolls not of the colour's own fabric (a colour-wise BOM): a production manager's reason, kept on the receipt.
  const [overrideReason, setOverrideReason] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  // Held at once, before the screen can redraw: a second click on Save does nothing (24 Dec 2026).
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Save pressed with something missing: what is still to fill in is said too.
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
  // The contractor the issue went to: the receipt is from them, and it is not changed here.
  const cutter = useMemo(() => {
    const name = issue.cutterName?.trim().toLowerCase()
    return name ? (contractors.find((x) => x.name.trim().toLowerCase() === name) ?? null) : null
  }, [contractors, issue.cutterName])
  useEffect(() => setContractorId(cutter?.id ?? ''), [cutter])

  /** A roll's metres used: what it held, less what is left over, damaged and short. */
  const usedOf = (r: Row) => r3((r.held ?? 0) - n(r.endBit) - n(r.damage) - n(r.short))
  const ticked = rows.filter((r) => r.use)
  const received = sizes.reduce((s, z) => s + n(perSize[z.id]?.cut ?? ''), 0)
  const perQty = n(per)
  const bundleSizes = sizes.map((z) => ({ id: z.id, code: z.code, good: Math.max(0, n(perSize[z.id]?.cut ?? '') - n(perSize[z.id]?.rejected ?? '')) }))
  const tied = bundlesFor(bundleSizes, perQty, typed, smallLastBundle)

  const body = useMemo(
    () => ({
      issueId: issue.id,
      cutDate: date,
      contractorId: contractorId || null,
      cutterName: issue.cutterName,
      ratio: issue.ratio,
      byMetres: true,
      // The bundles as shown, size by size, and the pieces per bundle they were split by.
      bundles: tied.list,
      bundleSize: perQty || undefined,
      sizes: (sizes.length ? sizes : [{ id: null as string | null, code: '' }]).map((z) => {
        const r = perSize[z.id ?? ''] ?? { cut: '', rejected: '' }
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
    [issue, date, contractorId, sizes, perSize, per, typed, rows, allowExcess, manager, overrideReason, notes, clientKey, moreToCome],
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
  const setSize = (sizeId: string, patch: Partial<SizeRow>) => setPerSize((p) => ({ ...p, [sizeId]: { ...(p[sizeId] ?? { cut: '', rejected: '' }), ...patch } }))

  /** Each size received as issued: every piece still with the contractor. The rolls, and bundles changed by hand, stay as entered. */
  const receiveAll = () => setPerSize(Object.fromEntries(sizes.map((z) => [z.id, { cut: withCutter(z.id) ? String(withCutter(z.id)) : '', rejected: '' }])))

  // ── What is to be put right, each beside its own box. Conflicts are said at once; what is still to fill in, once Save is pressed.
  const dateIssue = dateProblem(date, issueDay)
  const rollIssue = (r: Row): string | null => {
    if (!r.use) return null
    const used = usedOf(r)
    if (used < 0) return 'More is left over, damaged and short than was given.'
    if (used <= 0) return 'Nothing used from this roll. Untick it if it was not cut from.'
    if (tried && n(r.damage) > 0 && !r.damageReasonId) return 'Say why it was damaged.'
    return null
  }
  const lots = [...new Set(ticked.map((r) => (r.lotNo ?? '').trim()).filter(Boolean))]
  const rollsIssue = !ticked.length ? (tried ? 'Tick at least one roll cut from.' : null) : lots.length > 1 ? LOTS : null
  const sizeIssue = (sizeId: string): { at: 'cut' | 'rejected'; text: string } | null => {
    const r = perSize[sizeId] ?? { cut: '', rejected: '' }
    if (n(r.rejected) > n(r.cut)) return { at: 'rejected', text: 'More rejected than received.' }
    if (n(r.cut) > withCutter(sizeId) && !(allowExcess && manager)) return { at: 'cut', text: overCutterText(withCutter(sizeId), manager) }
    return null
  }
  const piecesIssue = !received && tried ? 'Enter the pieces received.' : null
  /** Every box with something to put right, in the order the form is filled in. */
  const toFix = [
    dateIssue && 'rc-date',
    rollsIssue && 'rc-rolls',
    ...rows.filter((r) => rollIssue(r)).map((r) => `rc-roll-${r.packageId}`),
    piecesIssue && 'rc-pieces',
    ...sizes.filter((z) => sizeIssue(z.id)).map((z) => `rc-size-${z.id}`),
    ...tied.rows.filter((r) => r.error).map((r) => `bundles-${r.id}`),
  ].filter((x): x is string => !!x)
  // What Save needs that the boxes do not say until it is pressed.
  const stillToFill = [
    !ticked.length && 'tick the rolls cut from',
    !received && 'enter the pieces received',
    ticked.some((r) => n(r.damage) > 0 && !r.damageReasonId) && 'say why the rolls were damaged',
    received > 0 && tied.missing.length > 0 && 'enter the pieces per bundle',
  ].filter((x): x is string => !!x)

  const save = async () => {
    if (sending.current) return
    if (toFix.length || stillToFill.length) {
      setTried(true)
      // Once the notes are drawn: to the first.
      setTimeout(() => {
        const ids = [
          dateIssue && 'rc-date',
          !ticked.length || lots.length > 1 ? 'rc-rolls' : null,
          ...rows.filter((r) => r.use && (usedOf(r) <= 0 || (n(r.damage) > 0 && !r.damageReasonId))).map((r) => `rc-roll-${r.packageId}`),
          !received ? 'rc-pieces' : null,
          ...sizes.filter((z) => sizeIssue(z.id)).map((z) => `rc-size-${z.id}`),
          tied.missing.length ? 'bundles-per' : null,
          ...tied.rows.filter((r) => r.error).map((r) => `bundles-${r.id}`),
        ].filter((x): x is string => !!x)
        goToFirst(ids)
      }, 30)
      return
    }
    sending.current = true
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { id: string } }>(`/production/cutting/${d.mo.id}/lays`, body)
      onSaved(res.message ?? 'Saved.', res.data.id)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save it.')
    } finally {
      sending.current = false
      setSaving(false)
    }
  }

  const unit = rows[0]?.unit || 'm'
  // The reason column only while a roll has damage on it.
  const anyDamage = ticked.some((r) => n(r.damage) > 0)
  const unbalanced = preview?.rolls.filter((r) => !r.balanced) ?? []
  /** A roll's fabric, without its code again: "DREAM COTTON". */
  const fabricOf = (r: Row) => r.item.split(' · ').slice(1).join(' · ') || r.item
  const lotOf = (r: Row) => r.lotNo ?? preview?.rolls.find((x) => x.packageId === r.packageId)?.lotNo ?? null
  const totals = sizes.reduce(
    (t, z) => {
      const r = perSize[z.id]
      const cut = n(r?.cut ?? '')
      const rej = Math.min(cut, n(r?.rejected ?? ''))
      return { withCutter: t.withCutter + withCutter(z.id), received: t.received + cut, rejected: t.rejected + rej, good: t.good + cut - rej, still: t.still + Math.max(0, withCutter(z.id) - cut) }
    },
    { withCutter: 0, received: 0, rejected: 0, good: 0, still: 0 },
  )
  const totalUsed = r3(ticked.reduce((s, r) => s + Math.max(0, usedOf(r)), 0))
  const bom = d.card.average != null && Number(d.card.average) > 0 ? Number(d.card.average) : null
  const bundles = tied.count
  const numberBox = 'form-input h-9 w-full text-right text-sm tabular-nums'
  const bad = 'border-red-400'
  const note = (text: string | null) => (text ? <span className="mt-1 block text-xs text-red-400">{text}</span> : null)
  const dash = <span className="text-muted-foreground">—</span>
  const serverProblems = (preview?.problems ?? []).filter((p) => !unbalanced.some((u) => p.startsWith(u.sum)) && !SAID_HERE.some((x) => x.test(p)))
  const blocked = serverProblems.length > 0 || unbalanced.length > 0

  return (
    <FormFrame
      icon={Layers}
      title={`Receive cut · ${issue.cutOrderNumber}`}
      subtitle={`${issue.cutterName ?? 'Cutting'} · ${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
      width="max-w-6xl"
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
        toFix.length ? (
          <span className="warn-text font-medium">{toFix.length === 1 ? 'One thing to put right: see the note on the form.' : `${toFix.length} things to put right: see the notes on the form.`}</span>
        ) : stillToFill.length ? (
          <span className={tried ? 'warn-text font-medium' : 'text-muted-foreground'}>To save: {stillToFill.join(', ')}.</span>
        ) : checking ? (
          <span className="text-muted-foreground">Checking…</span>
        ) : blocked ? (
          <span className="warn-text">{serverProblems.length + unbalanced.length === 1 ? 'One thing stops the save: see above.' : `${serverProblems.length + unbalanced.length} things stop the save: see above.`}</span>
        ) : (
          `${pcs(totals.good)} pcs in ${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}; their stickers open to print.`
        )
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Layers} title="Receipt details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <label className="block" id="rc-date">
            <span className="form-label">Received on</span>
            <input type="date" className={`form-input ${dateIssue ? bad : ''}`} value={date} min={issueDay} max={localDay()} onChange={(e) => setDate(e.target.value)} aria-label="Received on" />
            {note(dateIssue)}
          </label>
          <div className="block">
            <span className="form-label">Cutting contractor</span>
            <div className="form-input bg-secondary/40 flex items-center" aria-label="Cutting contractor" aria-readonly="true">
              {cutter ? `${cutter.code} ${cutter.name}` : (issue.cutterName ?? 'Cutting department')}
            </div>
            <span className="text-muted-foreground mt-1 block text-xs">From the issue. It cannot be changed here.</span>
          </div>
          <label className="block sm:col-span-2">
            <span className="form-label">Note (optional)</span>
            <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} aria-label="Note" />
          </label>
        </div>
      </Section>

      <Section icon={Layers} title="Fabric rolls" id="rc-rolls">
        <p className="text-muted-foreground mb-3 text-sm">
          Tick each roll cut from, and enter the fabric left over. The metres used work themselves out. A roll not ticked stays with the contractor for the next batch.
        </p>
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table w-full table-fixed text-sm" style={{ minWidth: anyDamage ? '62rem' : '52rem' }}>
            <colgroup>
              <col style={{ width: '3.5rem' }} />
              <col />
              <col style={{ width: '7.5rem' }} />
              <col style={{ width: '9rem' }} />
              <col style={{ width: '9rem' }} />
              {anyDamage && <col style={{ width: '10rem' }} />}
              <col style={{ width: '7.5rem' }} />
              <col style={{ width: '8rem' }} />
            </colgroup>
            <thead>
              <tr className="bg-secondary whitespace-nowrap">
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
                const issueHere = rollIssue(r)
                return (
                  <tr key={r.packageId} id={`rc-roll-${r.packageId}`} data-grid-row className={r.use ? '' : 'opacity-55'}>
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
                      {note(issueHere)}
                    </td>
                    <td className="text-right tabular-nums">{r.held != null ? m(r.held) : dash}</td>
                    <td>
                      <StepInput decimals className={`${numberBox} ${r.use && used <= 0 ? bad : ''}`} value={r.use ? r.endBit : ''} placeholder={r.use ? '0.00' : '—'} disabled={!r.use} onValueChange={(v) => setRow(i, { endBit: v })} aria-label={`${r.code} left over`} />
                    </td>
                    <td>
                      <StepInput decimals className={numberBox} value={r.use ? r.damage : ''} placeholder={r.use ? '0.00' : '—'} disabled={!r.use} onValueChange={(v) => setRow(i, { damage: v })} aria-label={`${r.code} damaged`} />
                    </td>
                    {anyDamage && (
                      <td>
                        {r.use && n(r.damage) > 0 ? (
                          <SmartSelect className={`form-input h-9 w-full text-sm ${tried && !r.damageReasonId ? bad : ''}`} value={r.damageReasonId} onChange={(e) => setRow(i, { damageReasonId: e.target.value })} aria-label={`${r.code} why damaged`}>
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
                    <td className={`text-right font-semibold tabular-nums ${r.use && used <= 0 ? 'text-red-400' : ''}`}>
                      {r.use ? (
                        <span className="inline-flex items-center justify-end gap-1" title={f?.sum}>
                          {m(used)}
                          {f && (f.balanced && used > 0 ? <CheckCircle2 size={13} className="text-emerald-500" /> : <XCircle size={13} className="text-red-400" />)}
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
        {rollsIssue && (
          <p className="mt-2 flex items-start gap-1.5 text-sm text-red-400">
            <XCircle size={15} className="mt-0.5 shrink-0" /> {rollsIssue}
          </p>
        )}
        {unbalanced.length > 0 && (
          <div className="mt-2 space-y-1 text-sm">
            {unbalanced.map((r) => (
              <p key={r.code} className="flex items-start gap-1.5 text-red-400">
                <XCircle size={15} className="mt-0.5 shrink-0" /> {r.sum}
              </p>
            ))}
          </div>
        )}
        <FabricUseLine used={totalUsed} pieces={totals.received} bom={bom} unit={unit} overPct={overBomPct} />
      </Section>

      <Section
        icon={Boxes}
        title="Pieces received, by size"
        id="rc-pieces"
        actions={
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={receiveAll} title="Every piece still with the contractor, size by size: then change what differs">
            <CopyCheck size={14} /> Receive full quantity
          </button>
        }
      >
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table table-totals w-full table-fixed text-sm" style={{ minWidth: '40rem' }}>
            <colgroup>
              <col style={{ width: '14%' }} />
              <col />
              <col />
              <col />
              <col />
              <col />
            </colgroup>
            <thead>
              <tr className="bg-secondary whitespace-nowrap">
                <th>Size</th>
                <th style={{ textAlign: 'right' }} title="Still to come from the contractor before this receipt">
                  Pending qty
                </th>
                <th style={{ textAlign: 'right' }}>Received</th>
                <th style={{ textAlign: 'right' }}>Rejected</th>
                <th style={{ textAlign: 'right' }}>Good pieces</th>
                <th style={{ textAlign: 'right' }} title="Still with the contractor after this receipt, to be received later">
                  Balance qty
                </th>
              </tr>
            </thead>
            <tbody data-grid data-grid-arrows data-grid-enter="next" data-grid-end="next">
              {sizes.map((z) => {
                const r = perSize[z.id] ?? { cut: '', rejected: '' }
                const good = Math.max(0, n(r.cut) - n(r.rejected))
                const still = Math.max(0, withCutter(z.id) - n(r.cut))
                const issueHere = sizeIssue(z.id)
                return (
                  <tr key={z.id} id={`rc-size-${z.id}`} data-grid-row>
                    <td className="font-semibold">{z.code}</td>
                    <td className="text-right tabular-nums">{pcs(withCutter(z.id))}</td>
                    <td>
                      <StepInput className={`${numberBox} ${issueHere?.at === 'cut' ? bad : ''}`} value={r.cut} placeholder="0" onValueChange={(v) => setSize(z.id, { cut: v })} aria-label={`Size ${z.code} received`} />
                      {issueHere?.at === 'cut' && note(issueHere.text)}
                    </td>
                    <td>
                      <StepInput className={`${numberBox} ${issueHere?.at === 'rejected' ? bad : ''}`} value={r.rejected} placeholder="0" onValueChange={(v) => setSize(z.id, { rejected: v })} aria-label={`Size ${z.code} rejected`} />
                      {issueHere?.at === 'rejected' && note(issueHere.text)}
                    </td>
                    <td className="text-right font-semibold tabular-nums">{good ? pcs(good) : dash}</td>
                    <td className="text-right tabular-nums" aria-label={`Size ${z.code} balance qty`}>
                      {pcs(still)}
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
                <td className="text-right tabular-nums">{pcs(totals.still)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        {note(piecesIssue)}
        <MoreToComeChoice issueNo={issue.cutOrderNumber} withCutter={issue.plannedPieces} receiving={totals.received} cutter={issue.cutterName} moreToCome={moreToCome} onChange={setMoreToCome} />
        {manager && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
            Allow more than the order (production manager)
          </label>
        )}
      </Section>

      <BundlesSection sizes={bundleSizes} per={per} small={smallLastBundle} onPer={setPer} typed={typed} onTyped={setTyped} />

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

      {preview && (serverProblems.length > 0 || preview.warnings.length > 0) && (
        <div className="space-y-1.5">
          {serverProblems.map((p) => (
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
