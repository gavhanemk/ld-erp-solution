'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Boxes, CheckCircle2, Layers, Loader2, ScanLine, Trash2, XCircle } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { codeFromScan } from '@/lib/stickerLink'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { newClientKey, pcs, type JobCardCutting, type JobCardDetail } from './types'
import { ColourFabricNote } from './ColourFabricRule'

/*
 * A lay with its rolls recorded (docs/16 Phase 2, R8–R14). The cutter scans
 * the rolls in the order laid and gives the plies on each; after cutting, the
 * end-bit, what was damaged (with why) and any short. The ERP works out the
 * metres used, checks every roll balances, and shows the bundles it will tie
 * by ply range before the save. The figures and the bundles come from the
 * server's own preview, so what is shown is what is saved.
 */

type Reason = { id: string; name: string; paidBy: string; appliesTo: string }
type Row = {
  packageId: string
  code: string
  /** What its sticker says, the moment it is scanned: metres on it, the item, who holds it. */
  held: number | null
  unit: string
  item: string
  holder: string | null
  plies: string
  endBit: string
  damage: string
  damageReasonId: string
  short: string
}
type SizeRow = { perPly: string; cut: string; rejected: string }

interface Preview {
  rolls: Array<{ packageId: string; code: string; seq: number; plyFrom: number; plyTo: number; received: number; used: number; total: number; balanced: boolean; sum: string; held: string; unit: string; lotNo: string | null }>
  sizes: Array<{ sizeId: string | null; code: string; perPly: number; planned: number; cut: number; rejected: number; good: number }>
  bundles: Array<{ sizeCode: string; part: number; plyFrom: number; plyTo: number; qty: number; rolls: Array<{ code: string; plies: number }> }>
  totals: { plies: number; received: number; used: number; endBit: number; damage: number; short: number; pieces: number; rejected: number }
  warnings: string[]
  problems: string[]
  oneRoll: boolean
  bundleSize: number | null
  /** The rolls are not the colour's own fabric (a colour-wise BOM): a production manager's reason is asked for. */
  colourFabric?: { colour: string; own: string[]; fabric: string } | null
}

const n = (v: string) => Number(v) || 0
const m = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const PAID_BY: Record<string, string> = { SUPPLIER: 'supplier', CONTRACTOR: 'contractor', VENDOR: 'outside unit', US: 'us' }

/** "S1 M2 L2 XL1" → how many of each size the marker holds. */
function ratioOf(text: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const part of (text ?? '').split(/[\s,]+/)) {
    const hit = /^([A-Za-z0-9]+?)[\s:x×-]*(\d+)$/.exec(part.trim())
    if (hit) out[hit[1].toUpperCase()] = Number(hit[2])
  }
  return out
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

export function RollLayDialog({
  d,
  issue,
  givenRolls,
  onClose,
  onSaved,
  onOtherColours,
}: {
  d: JobCardDetail
  issue: JobCardCutting
  /** The rolls handed over with the issue: listed to start with, in the order given (23 Dec 2026). */
  givenRolls?: GivenRoll[]
  onClose: () => void
  onSaved: (message: string, cuttingId: string) => void
  /** Cut on one table with other colours of the order: the same window turns into the several-colours form. */
  onOtherColours?: () => void
}) {
  // Kept the same between renders: the preview runs again only when something typed changes.
  const sizes = useMemo(() => {
    const planned = issue.plannedBreakup ?? {}
    return (d.line?.sizes ?? []).filter((z) => planned[z.id] || !Object.keys(planned).length)
  }, [d.line, issue.plannedBreakup])
  const fromRatio = ratioOf(issue.ratio)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [contractorId, setContractorId] = useState('')
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [marker, setMarker] = useState('')
  const [bundleSize, setBundleSize] = useState(String(issue.bundleSize ?? 20))
  const [perSize, setPerSize] = useState<Record<string, SizeRow>>(
    Object.fromEntries(sizes.map((z) => [z.id, { perPly: fromRatio[z.code.toUpperCase()] ? String(fromRatio[z.code.toUpperCase()]) : '', cut: '', rejected: '' }])),
  )
  const [rows, setRows] = useState<Row[]>(() =>
    (givenRolls ?? []).map((r) => ({ packageId: r.id, code: r.code, held: r.qty, unit: r.unit, item: r.item, holder: r.holder, plies: '', endBit: '', damage: '', damageReasonId: '', short: '' })),
  )
  const [scan, setScan] = useState('')
  const [scanError, setScanError] = useState<string | null>(null)
  const [reasons, setReasons] = useState<Reason[]>([])
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  // Rolls not of the colour's own fabric (a colour-wise BOM): a production manager's reason, kept on the lay.
  const [overrideReason, setOverrideReason] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  // Save pressed with something missing: the list turns from a hint to a stop.
  const [tried, setTried] = useState(false)
  const scanBox = useRef<HTMLInputElement>(null)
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
  // Rolls handed over with the issue are with its contractor: picked to start with, as the several-colours form does.
  useEffect(() => {
    if (!givenRolls?.length) return
    const name = issue.cutterName?.trim().toLowerCase()
    const c = name ? contractors.find((x) => x.name.trim().toLowerCase() === name) : null
    if (c) setContractorId((now) => now || c.id)
  }, [contractors, givenRolls, issue.cutterName])

  const body = useMemo(
    () => ({
      issueId: issue.id,
      cutDate: date,
      contractorId: contractorId || null,
      cutterName: issue.cutterName,
      markerLength: n(marker),
      ratio: issue.ratio,
      bundleSize: n(bundleSize) || undefined,
      sizes: (sizes.length ? sizes : [{ id: null as string | null, code: '' }]).map((z) => {
        const r = perSize[z.id ?? ''] ?? { perPly: '', cut: '', rejected: '' }
        return { sizeId: z.id, perPly: n(r.perPly), cut: r.cut === '' ? null : n(r.cut), rejected: r.rejected === '' ? null : n(r.rejected) }
      }),
      rolls: rows.map((r) => ({ packageId: r.packageId, plies: n(r.plies), endBit: n(r.endBit), damage: n(r.damage), damageReasonId: r.damageReasonId || null, short: n(r.short) })),
      allowExcess: allowExcess && manager,
      fabricOverrideReason: overrideReason.trim() || null,
      notes: notes.trim() || null,
      clientKey,
    }),
    [issue, date, contractorId, marker, bundleSize, sizes, perSize, rows, allowExcess, manager, overrideReason, notes, clientKey],
  )
  const ready = rows.length > 0 && n(marker) > 0 && rows.every((r) => n(r.plies) > 0) && body.sizes.some((z) => z.perPly > 0)

  // The server's own figures, a moment after each change.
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
        .then((r) => alive && setPreview(r.data))
        .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not work it out.'))
        .finally(() => alive && setChecking(false))
    }, 400)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [body, ready, d.mo.id])

  const addRoll = async () => {
    const code = codeFromScan(scan)
    if (!code) return
    setScanError(null)
    try {
      const res = await api.get<{ data: { kind: string; id: string; code: string; title?: string; left?: { qty: number; unit: string } | null; holder?: { name: string } | null } }>(
        `/scan/${encodeURIComponent(code)}`,
      )
      if (res.data.kind !== 'PACKAGE') {
        setScanError(`${res.data.code} is not a roll.`)
        return
      }
      if (rows.some((r) => r.packageId === res.data.id)) {
        setScanError(`${res.data.code} is already listed.`)
      } else {
        const r = res.data
        setRows((rs) => [
          ...rs,
          { packageId: r.id, code: r.code, held: r.left?.qty ?? null, unit: r.left?.unit ?? '', item: r.title ?? '', holder: r.holder?.name ?? null, plies: '', endBit: '', damage: '', damageReasonId: '', short: '' },
        ])
      }
      setScan('')
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : 'Could not read that code.')
    } finally {
      scanBox.current?.focus()
    }
  }
  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)))
  const move = (i: number, by: number) =>
    setRows((rs) => {
      const j = i + by
      if (j < 0 || j >= rs.length) return rs
      const next = [...rs]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  /** What the lay still needs before it can be worked out, in the order it is filled in. */
  const noPlies = rows.filter((r) => !(n(r.plies) > 0)).map((r) => r.code)
  const missing = [
    !(n(marker) > 0) && 'the marker length',
    !rows.length && 'a roll',
    noPlies.length > 0 && `the plies on ${noPlies.join(', ')}`,
    !body.sizes.some((z) => z.perPly > 0) && 'how many of each size the marker holds',
  ].filter((x): x is string => !!x)

  const save = async () => {
    if (missing.length) {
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

  const figure = (code: string) => preview?.rolls.find((r) => r.code === code)
  const unit = preview?.rolls[0]?.unit ?? 'm'

  return (
    <FormFrame
      icon={Layers}
      title={`Receive cut · ${issue.cutOrderNumber}`}
      subtitle={`${issue.cutterName ?? 'Cutting'} · ${d.card.jobCardNumber} · ${d.line?.style.code} ${d.line?.color}`}
      width="max-w-5xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Boxes size={15} />} Save{preview?.totals.pieces ? ` · ${pcs(preview.totals.pieces)} pcs` : ''}
        </button>
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
      }
      footerNote={
        missing.length ? (
          <span className={tried ? 'warn-text font-medium' : 'text-muted-foreground'}>Still needed: {missing.join(' · ')}.</span>
        ) : checking ? (
          <span className="text-muted-foreground">Working it out…</span>
        ) : preview?.problems.length ? (
          <span className="warn-text">{preview.problems.length === 1 ? 'One thing stops the save — see above.' : `${preview.problems.length} things stop the save — see above.`}</span>
        ) : preview ? (
          `${preview.bundles.length} ${preview.bundles.length === 1 ? 'bundle' : 'bundles'}; the stickers open to print.`
        ) : null
      }
      error={error}
      onClose={onClose}
      busy={saving}
    >
      <Section icon={Layers} title="Issue details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="form-label">Cut on</span>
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
          <label className="block">
            <span className="form-label">Marker length ({unit} a ply)</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={marker} onValueChange={setMarker} aria-label="Marker length" />
          </label>
          <label className="block">
            <span className="form-label">Pieces to a bundle</span>
            <StepInput className="form-input text-right tabular-nums" value={bundleSize} onValueChange={setBundleSize} aria-label="Pieces to a bundle" />
          </label>
        </div>
        {preview && (
          <p className="text-muted-foreground mt-2 text-xs">
            {preview.oneRoll ? 'Bundles keep to one roll: every bundle is from a single roll, so one shade.' : 'Bundles may span rolls: each is linked to every roll it took plies from.'} (Settings → Preferences → Stickers and floor.)
          </p>
        )}
      </Section>

      <Section icon={ScanLine} title="Rolls, in the order laid">
        {givenRolls?.length ? (
          <p className="text-muted-foreground mb-2 text-xs">
            The {givenRolls.length === 1 ? 'roll' : `${givenRolls.length} rolls`} handed over with {issue.cutOrderNumber} {givenRolls.length === 1 ? 'is' : 'are'} listed: give each its plies, end-bit, damage and short. Scan another only if one more roll was laid.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={scanBox}
            className="form-input h-11 w-64 font-mono"
            value={scan}
            onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void addRoll()
              }
            }}
            placeholder={givenRolls?.length ? 'One more roll? Scan it: PK-0812' : 'Scan or type a roll: PK-0812'}
            aria-label="Scan a roll"
            autoFocus={!givenRolls?.length}
          />
          <button type="button" className="btn-secondary h-11" onClick={() => void addRoll()} disabled={!scan.trim()}>
            <ScanLine size={15} /> Add roll
          </button>
          {scanError && <span className="warn-text text-sm">{scanError}</span>}
        </div>
        {rows.length > 0 && (
          <div className="border-border mt-3 overflow-x-auto rounded-lg border">
            <table className="data-table w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>#</th>
                  <th>Roll</th>
                  <th style={{ textAlign: 'right' }}>Held</th>
                  <th style={{ textAlign: 'right' }}>Plies</th>
                  <th style={{ textAlign: 'right' }}>Used</th>
                  <th style={{ textAlign: 'right' }}>End-bit</th>
                  <th style={{ textAlign: 'right' }}>Damaged</th>
                  <th>Why damaged</th>
                  <th style={{ textAlign: 'right' }}>Short</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const f = figure(r.code)
                  return (
                    <tr key={r.packageId}>
                      <td className="text-xs tabular-nums">{i + 1}</td>
                      <td className="text-xs">
                        <span className="font-mono font-semibold">{r.code}</span>
                        {f ? (
                          <span className="text-muted-foreground block">
                            plies {f.plyFrom}–{f.plyTo} · {f.held}
                            {f.lotNo ? ` · lot ${f.lotNo}` : ''}
                          </span>
                        ) : (
                          <span className="text-muted-foreground block max-w-56 truncate">{[r.item, r.holder].filter(Boolean).join(' · ')}</span>
                        )}
                      </td>
                      <td className="text-right text-xs tabular-nums">{f ? m(f.received) : r.held != null ? `${m(r.held)} ${r.unit}` : '—'}</td>
                      <td className="w-20">
                        <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={r.plies} placeholder="0" onValueChange={(v) => setRow(i, { plies: v })} aria-label={`${r.code} plies`} />
                      </td>
                      <td className="text-right text-xs tabular-nums">{f ? m(f.used) : '—'}</td>
                      <td className="w-24">
                        <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.endBit} placeholder="0" onValueChange={(v) => setRow(i, { endBit: v })} aria-label={`${r.code} end-bit`} />
                      </td>
                      <td className="w-24">
                        <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.damage} placeholder="0" onValueChange={(v) => setRow(i, { damage: v })} aria-label={`${r.code} damaged`} />
                      </td>
                      <td className="min-w-40">
                        {n(r.damage) > 0 ? (
                          <SmartSelect className="form-input h-8 text-xs" value={r.damageReasonId} onChange={(e) => setRow(i, { damageReasonId: e.target.value })} aria-label={`${r.code} why damaged`}>
                            <option value="">Pick…</option>
                            {reasons.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name} ({PAID_BY[x.paidBy] ?? x.paidBy})
                              </option>
                            ))}
                          </SmartSelect>
                        ) : (
                          <span className="text-muted-foreground text-xs">—</span>
                        )}
                      </td>
                      <td className="w-24">
                        <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.short} placeholder="0" onValueChange={(v) => setRow(i, { short: v })} aria-label={`${r.code} short`} />
                      </td>
                      <td className="whitespace-nowrap">
                        <button type="button" className="btn-ghost h-7 px-1.5" title="Laid earlier" onClick={() => move(i, -1)} disabled={i === 0}>
                          <ArrowUp size={13} />
                        </button>
                        <button type="button" className="btn-ghost h-7 px-1.5" title="Laid later" onClick={() => move(i, 1)} disabled={i === rows.length - 1}>
                          <ArrowDown size={13} />
                        </button>
                        <button type="button" className="btn-ghost h-7 px-1.5" title="Take it off" onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}>
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {/* Each roll's sum (R11): green when it balances, red with what is out. */}
        {preview && (
          <ul className="mt-2 space-y-1 text-sm">
            {preview.rolls.map((r) => (
              <li key={r.code} className={`flex items-start gap-1.5 ${r.balanced ? 'text-emerald-500' : 'text-red-400'}`}>
                {r.balanced ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <XCircle size={15} className="mt-0.5 shrink-0" />} {r.sum}
              </li>
            ))}
          </ul>
        )}
        {onOtherColours && (
          <p className="text-muted-foreground mt-3 text-xs">
            Cut on the same table with other colours of this order?{' '}
            <button type="button" className="text-primary font-semibold hover:underline" onClick={onOtherColours}>
              Add other colours
            </button>
          </p>
        )}
      </Section>

      <Section icon={Boxes} title="Pieces, by size">
        <div className="border-border overflow-x-auto rounded-lg border">
          <table className="data-table w-full">
            <thead>
              <tr className="bg-secondary">
                <th>Size</th>
                <th style={{ textAlign: 'right' }}>In the marker</th>
                <th style={{ textAlign: 'right' }}>From the plies</th>
                <th style={{ textAlign: 'right' }}>Actually cut</th>
                <th style={{ textAlign: 'right' }}>Rejected</th>
                <th style={{ textAlign: 'right' }}>Into bundles</th>
              </tr>
            </thead>
            <tbody>
              {sizes.map((z) => {
                const r = perSize[z.id] ?? { perPly: '', cut: '', rejected: '' }
                const f = preview?.sizes.find((s) => s.sizeId === z.id)
                const set = (patch: Partial<SizeRow>) => setPerSize((p) => ({ ...p, [z.id]: { ...r, ...patch } }))
                return (
                  <tr key={z.id}>
                    <td className="text-xs font-medium">{z.code}</td>
                    <td className="w-24">
                      <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={r.perPly} placeholder="0" onValueChange={(v) => set({ perPly: v })} aria-label={`Size ${z.code} in the marker`} />
                    </td>
                    <td className="text-right text-xs tabular-nums">{f ? pcs(f.planned) : '—'}</td>
                    <td className="w-24">
                      <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={r.cut} placeholder={f ? String(f.planned) : '0'} onValueChange={(v) => set({ cut: v })} aria-label={`Size ${z.code} actually cut`} />
                    </td>
                    <td className="w-24">
                      <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={r.rejected} placeholder="0" onValueChange={(v) => set({ rejected: v })} aria-label={`Size ${z.code} rejected`} />
                    </td>
                    <td className="text-right text-xs font-semibold tabular-nums">{f ? pcs(f.good) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {manager && (
          <label className="mt-2 flex items-center gap-2 text-xs">
            <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
            More was cut than the order needs: allow it
          </label>
        )}
        <label className="mt-3 block">
          <span className="form-label">Note</span>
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
          {preview.problems.map((p) => (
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

      {preview && preview.bundles.length > 0 && (
        <Section icon={Boxes} title={`Bundles to tie · ${preview.bundles.length}`}>
          <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {preview.bundles.map((b, i) => (
              <div key={i} className="border-border rounded-lg border px-3 py-2 text-xs">
                <span className="font-semibold">
                  {b.sizeCode || 'Pieces'} · {pcs(b.qty)} pcs
                </span>
                <span className="text-muted-foreground">
                  {' '}
                  · plies {b.plyFrom}–{b.plyTo} · {b.rolls.map((r) => `${r.code}${b.rolls.length > 1 ? ` (${r.plies})` : ''}`).join(', ')}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}
    </FormFrame>
  )
}
