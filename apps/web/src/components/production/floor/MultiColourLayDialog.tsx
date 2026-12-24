'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Boxes, CheckCircle2, FileSpreadsheet, Layers, Loader2, Palette, ScanLine, Trash2, XCircle } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { codeFromScan } from '@/lib/stickerLink'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { newClientKey, pcs } from './types'

/*
 * A lay of several colours (docs/16 §23, Phase 9): several colours of one order, each from its own
 * rolls, laid together on one table and cut together. Each colour has its own ratio — and its own
 * marker length when it differs — and is received against its own issue to the cutter, so its job
 * card, bundles and fabric stay its own. The figures come from the server's own preview, colour by
 * colour, so what is shown is what is saved. All colours are saved together, or none.
 */

type Reason = { id: string; name: string; paidBy: string; appliesTo: string }
type Issue = {
  id: string
  cutOrderNumber: string
  cutterName: string | null
  ratio: string | null
  bundleSize: number | null
  plannedPieces: number
  plannedBreakup: Record<string, number> | null
  fabric: string | null
  unit: string
  colour: string | null
  style: string | null
  jobCard: string | null
  sizes: Array<{ id: string; code: string; ordered: number }>
}
type Row = { packageId: string; code: string; plies: string; endBit: string; damage: string; damageReasonId: string; short: string }
type Part = { issueId: string; marker: string; perPly: Record<string, string>; rows: Row[] }
interface PartCheck {
  issueId: string
  cutOrderNumber: string
  colour: string
  check: {
    rolls: Array<{ packageId: string; code: string; plyFrom: number; plyTo: number; received: number; used: number; balanced: boolean; sum: string; held: string; unit: string }>
    sizes: Array<{ sizeId: string | null; code: string; good: number; rejected: number }>
    bundles: unknown[]
    totals: { plies: number; pieces: number }
    problems: string[]
    warnings: string[]
  }
}
interface GroupPreview {
  code: string | null
  parts: PartCheck[]
  problems: string[]
  totals: { plies: number; pieces: number; bundles: number; rolls: number }
}

const n = (v: string) => Number(v) || 0
const m = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const PAID_BY: Record<string, string> = { SUPPLIER: 'supplier', CONTRACTOR: 'contractor', VENDOR: 'outside unit', US: 'us' }

/** "S1 M2 L2 XL1" → how many of each size the marker holds. */
function ratioOf(text: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const piece of (text ?? '').split(/[\s,]+/)) {
    const hit = /^([A-Za-z0-9]+?)[\s:x×-]*(\d+)$/.exec(piece.trim())
    if (hit) out[hit[1].toUpperCase()] = Number(hit[2])
  }
  return out
}
/** The sizes a colour's issue plans, in the line's order. */
const sizesOf = (i: Issue) => i.sizes.filter((z) => !i.plannedBreakup || !Object.keys(i.plannedBreakup).length || (i.plannedBreakup[z.id] ?? 0) > 0)
const newPart = (i: Issue): Part => {
  const r = ratioOf(i.ratio)
  return { issueId: i.id, marker: '', perPly: Object.fromEntries(sizesOf(i).map((z) => [z.id, r[z.code.toUpperCase()] ? String(r[z.code.toUpperCase()]) : ''])), rows: [] }
}

export function MultiColourLayDialog({
  moId,
  startIssueId,
  onClose,
  onSaved,
  onBack,
}: {
  moId: string
  startIssueId: string
  onClose: () => void
  onSaved: (message: string, cuttingIds: string[]) => void
  /** Back to receiving only the colour it was opened from, in the same Receive cut window (23 Dec 2026). */
  onBack?: () => void
}) {
  const [issues, setIssues] = useState<Issue[]>([])
  const [loading, setLoading] = useState(true)
  const [parts, setParts] = useState<Part[]>([])
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [contractorId, setContractorId] = useState('')
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [marker, setMarker] = useState('')
  const [bundleSize, setBundleSize] = useState('20')
  const [reasons, setReasons] = useState<Reason[]>([])
  const [allowExcess, setAllowExcess] = useState(false)
  const [notes, setNotes] = useState('')
  const [scans, setScans] = useState<Record<string, string>>({})
  const [scanErrors, setScanErrors] = useState<Record<string, string | null>>({})
  const [preview, setPreview] = useState<GroupPreview | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [clientKey] = useState(newClientKey)
  const scanBoxes = useRef<Record<string, HTMLInputElement | null>>({})
  const manager = can('production', 'approve')

  // A colour's rolls handed over with its issue, listed to start with (23 Dec 2026): scanned once, at the
  // store's issue, not again. Only into a colour with no rolls yet, and never a roll another colour lists.
  const fillRolls = (issueId: string) =>
    api
      .get<{ data: Array<{ id: string; code: string }> }>(`/production/cutting-issues/${issueId}/rolls`)
      .then((r) => {
        if (!r.data.length) return
        setParts((ps) =>
          ps.map((p) =>
            p.issueId === issueId && !p.rows.length
              ? {
                  ...p,
                  rows: r.data
                    .filter((x) => !ps.some((q) => q.rows.some((row) => row.packageId === x.id)))
                    .map((x) => ({ packageId: x.id, code: x.code, plies: '', endBit: '', damage: '', damageReasonId: '', short: '' })),
                }
              : p,
          ),
        )
      })
      .catch(() => {})

  useEffect(() => {
    api
      .get<{ data: Issue[] }>(`/production/cutting/${moId}/open-issues`)
      .then((r) => {
        setIssues(r.data)
        const start = r.data.find((i) => i.id === startIssueId)
        if (start) {
          setParts([newPart(start)])
          setBundleSize(String(start.bundleSize ?? 20))
          void fillRolls(start.id)
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not read the colours with the cutter.'))
      .finally(() => setLoading(false))
    api
      .get<{ data: Array<{ id: string; code: string; name: string }> }>('/masters/contractors?limit=200&active=true&sort=name&order=asc')
      .then((r) => setContractors(r.data))
      .catch(() => setContractors([]))
    api
      .get<{ data: Reason[] }>('/masters/loss-reasons?limit=200&active=true&sort=sortOrder&order=asc')
      .then((r) => setReasons(r.data.filter((x) => x.appliesTo !== 'PIECES')))
      .catch(() => setReasons([]))
  }, [moId, startIssueId])

  // The cutter the issue names, picked to start with: the rolls are usually with them.
  useEffect(() => {
    const name = issues.find((i) => i.id === startIssueId)?.cutterName?.trim().toLowerCase()
    const c = name ? contractors.find((x) => x.name.trim().toLowerCase() === name) : null
    if (c) setContractorId((now) => now || c.id)
  }, [issues, contractors, startIssueId])

  const issueOf = (id: string) => issues.find((i) => i.id === id)
  const on = (id: string) => parts.some((p) => p.issueId === id)
  // A colour added starts with the first colour's ratio and marker length (the owner, 14 Dec 2026).
  const toggle = (i: Issue) => {
    const adding = !parts.some((p) => p.issueId === i.id)
    setParts((ps) => {
      if (ps.some((p) => p.issueId === i.id)) return ps.filter((p) => p.issueId !== i.id)
      const first = ps[0]
      const fresh = newPart(i)
      return [...ps, first ? { ...fresh, marker: first.marker, perPly: Object.fromEntries(Object.keys(fresh.perPly).map((id) => [id, first.perPly[id] ?? ''])) } : fresh]
    })
    if (adding) void fillRolls(i.id)
  }
  /** A colour laid to another marker than the first colour's: its marker length, or what a ply of it gives. */
  const differs = (p: Part) => {
    const first = parts[0]
    if (!first || p.issueId === first.issueId) return false
    if ((n(p.marker) || n(marker)) !== (n(first.marker) || n(marker))) return true
    return [...new Set([...Object.keys(first.perPly), ...Object.keys(p.perPly)])].some((id) => n(first.perPly[id] ?? '') !== n(p.perPly[id] ?? ''))
  }
  const setPart = (id: string, patch: Partial<Part>) => setParts((ps) => ps.map((p) => (p.issueId === id ? { ...p, ...patch } : p)))
  const setRow = (id: string, k: number, patch: Partial<Row>) => setParts((ps) => ps.map((p) => (p.issueId === id ? { ...p, rows: p.rows.map((r, j) => (j === k ? { ...r, ...patch } : r)) } : p)))

  const body = useMemo(
    () => ({
      cutDate: date,
      contractorId: contractorId || null,
      cutterName: issueOf(startIssueId)?.cutterName ?? null,
      markerLength: n(marker),
      bundleSize: n(bundleSize) || undefined,
      allowExcess: allowExcess && manager,
      notes: notes.trim() || null,
      clientKey,
      parts: parts.map((p) => {
        const i = issueOf(p.issueId)
        const sizes = i ? sizesOf(i) : []
        return {
          issueId: p.issueId,
          markerLength: n(p.marker) || null,
          ratio: i?.ratio ?? null,
          sizes: (sizes.length ? sizes : [{ id: null as string | null, code: '' }]).map((z) => ({ sizeId: z.id, perPly: n(p.perPly[z.id ?? ''] ?? '') })),
          rolls: p.rows.map((r) => ({ packageId: r.packageId, plies: n(r.plies), endBit: n(r.endBit), damage: n(r.damage), damageReasonId: r.damageReasonId || null, short: n(r.short) })),
        }
      }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [date, contractorId, marker, bundleSize, allowExcess, manager, notes, clientKey, parts, issues, startIssueId],
  )
  const ready = parts.length >= 2 && n(marker) > 0 && body.parts.every((p) => p.rolls.length > 0 && p.rolls.every((r) => r.plies > 0) && p.sizes.some((z) => z.perPly > 0))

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
        .post<{ data: GroupPreview }>(`/production/cutting/${moId}/lay-groups/preview`, body)
        .then((r) => {
          if (!alive) return
          setPreview(r.data)
          setError(null)
        })
        .catch((err) => alive && setError(err instanceof ApiError ? err.message : 'Could not work it out.'))
        .finally(() => alive && setChecking(false))
    }, 400)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [body, ready, moId])

  const addRoll = async (partId: string) => {
    const code = codeFromScan(scans[partId] ?? '')
    if (!code) return
    setScanErrors((e) => ({ ...e, [partId]: null }))
    try {
      const res = await api.get<{ data: { kind: string; id: string; code: string } }>(`/scan/${encodeURIComponent(code)}`)
      if (res.data.kind !== 'PACKAGE') {
        setScanErrors((e) => ({ ...e, [partId]: `${res.data.code} is not a roll.` }))
        return
      }
      const where = parts.find((p) => p.rows.some((r) => r.packageId === res.data.id))
      if (where) {
        setScanErrors((e) => ({ ...e, [partId]: `${res.data.code} is already listed${where.issueId !== partId ? ` as ${issueOf(where.issueId)?.colour ?? 'another colour'}` : ''}.` }))
      } else {
        setParts((ps) => ps.map((p) => (p.issueId === partId ? { ...p, rows: [...p.rows, { packageId: res.data.id, code: res.data.code, plies: '', endBit: '', damage: '', damageReasonId: '', short: '' }] } : p)))
      }
      setScans((s) => ({ ...s, [partId]: '' }))
    } catch (err) {
      setScanErrors((e) => ({ ...e, [partId]: err instanceof ApiError ? err.message : 'Could not read that code.' }))
    } finally {
      scanBoxes.current[partId]?.focus()
    }
  }

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const res = await api.post<{ message?: string; data: { parts: Array<{ cutId: string }> } }>(`/production/cutting/${moId}/lay-groups`, body)
      onSaved(res.message ?? 'Saved.', res.data.parts.map((p) => p.cutId))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save it.')
    } finally {
      setSaving(false)
    }
  }

  const start = issueOf(startIssueId)
  const blocked = !ready || !preview || preview.problems.length > 0
  const others = issues.filter((i) => i.id !== startIssueId)
  const sheetIds = parts.map((p) => p.issueId)

  return (
    <FormFrame
      icon={Palette}
      title="Receive cut · several colours"
      subtitle={start ? `${start.style ?? ''} · from ${start.cutOrderNumber}${start.cutterName ? ` · ${start.cutterName}` : ''}` : undefined}
      width="max-w-6xl"
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving || blocked}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Boxes size={15} />} Save{preview?.totals.pieces ? ` · ${pcs(preview.totals.pieces)} pcs` : ''}
        </button>
      }
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          {onBack && (
            <button type="button" className="btn-secondary" onClick={onBack} disabled={saving}>
              Only this colour
            </button>
          )}
          {sheetIds.length > 0 && (
            <button
              type="button"
              className="btn-secondary"
              title="The lay sheet with every colour ticked, for the cutter to fill in"
              onClick={() => window.open(`/print/lay-sheet/${sheetIds[0]}${sheetIds.length > 1 ? `?with=${sheetIds.slice(1).join(',')}` : ''}`, '_blank', 'noopener')}
            >
              <FileSpreadsheet size={15} /> Lay sheet, all colours
            </button>
          )}
        </>
      }
      footerNote={
        parts.length < 2 ? (
          <span className="text-muted-foreground">Tick at least one more colour of this order to lay with it.</span>
        ) : !ready ? (
          <span className="text-muted-foreground">For each colour: scan its rolls, give the plies on each and its ratio; and the marker length.</span>
        ) : checking ? (
          <span className="text-muted-foreground">Working it out…</span>
        ) : preview?.problems.length ? (
          <span className="warn-text">{preview.problems.length === 1 ? 'One thing stops the save — see above.' : `${preview.problems.length} things stop the save — see above.`}</span>
        ) : preview ? (
          `${preview.parts.length} colours, ${preview.totals.bundles} ${preview.totals.bundles === 1 ? 'bundle' : 'bundles'}; the stickers open to print.`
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
            <input type="date" className="form-input" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Cut on" />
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
            <span className="form-label">Marker length (m a ply)</span>
            <StepInput decimals className="form-input text-right tabular-nums" value={marker} placeholder="9.20" onValueChange={setMarker} aria-label="Marker length" />
          </label>
          <label className="block">
            <span className="form-label">Pieces to a bundle</span>
            <StepInput className="form-input text-right tabular-nums" value={bundleSize} onValueChange={setBundleSize} aria-label="Pieces to a bundle" />
          </label>
        </div>
      </Section>

      <Section icon={Palette} title="Colours cut together">
        {loading ? (
          <p className="text-muted-foreground text-sm">Reading the colours with the cutter…</p>
        ) : (
          <div className="flex flex-wrap gap-2" data-lay-colours>
            {start && (
              <span className="btn-secondary h-8 cursor-default px-3 text-xs" title="The colour this lay was opened from">
                <CheckCircle2 size={13} /> {start.colour} · {start.cutOrderNumber}
              </span>
            )}
            {others.map((i) => (
              <label key={i.id} className={`flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-3 text-xs ${on(i.id) ? 'border-primary' : 'border-border'}`}>
                <input type="checkbox" className="accent-primary" checked={on(i.id)} onChange={() => toggle(i)} aria-label={`Lay ${i.colour} too`} />
                {i.colour} · {i.cutOrderNumber}
                {i.fabric ? <span className="text-muted-foreground">· {i.fabric}</span> : null}
              </label>
            ))}
            {!others.length && <p className="text-muted-foreground text-sm">No other colour of this order is with a cutter. Issue it to the cutter first, then lay them together.</p>}
          </div>
        )}
      </Section>

      {parts.map((p) => {
        const i = issueOf(p.issueId)
        if (!i) return null
        const pc = preview?.parts.find((x) => x.issueId === p.issueId)
        const sizes = sizesOf(i)
        return (
          <Section key={p.issueId} icon={Layers} title={`${i.colour ?? 'Colour'} · ${i.cutOrderNumber}${pc ? ` · ${pcs(pc.check.totals.pieces)} pcs from ${pc.check.totals.plies} plies` : ''}`}>
            <div data-lay-part={i.colour ?? i.cutOrderNumber} className="space-y-3">
              {differs(p) && (
                <p className="warn-text flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm" data-lay-different>
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" /> Different marker: only possible as a step lay on a longer table
                </p>
              )}
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
                <div className="text-muted-foreground text-xs sm:col-span-2">
                  {i.jobCard ? `${i.jobCard} · ` : ''}
                  {i.fabric ?? 'Fabric not named on the issue'}
                </div>
                <label className="block">
                  <span className="form-label">Its own marker length</span>
                  <StepInput decimals className="form-input h-9 text-right tabular-nums" value={p.marker} placeholder={marker || 'the lay’s'} onValueChange={(v) => setPart(p.issueId, { marker: v })} aria-label={`${i.colour} marker length`} />
                </label>
              </div>
              <div className="overflow-x-auto">
                <table className="data-table w-full">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Size</th>
                      {sizes.map((z) => (
                        <th key={z.id} style={{ textAlign: 'right' }}>
                          {z.code}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="text-xs">A ply gives</td>
                      {sizes.map((z) => (
                        <td key={z.id} className="w-20">
                          <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={p.perPly[z.id] ?? ''} placeholder="0" onValueChange={(v) => setPart(p.issueId, { perPly: { ...p.perPly, [z.id]: v } })} aria-label={`${i.colour} size ${z.code} a ply`} />
                        </td>
                      ))}
                    </tr>
                    {pc && (
                      <tr>
                        <td className="text-xs">Into bundles</td>
                        {sizes.map((z) => (
                          <td key={z.id} className="text-right text-xs font-semibold tabular-nums">
                            {pcs(pc.check.sizes.find((s) => s.sizeId === z.id)?.good ?? 0)}
                          </td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={(el) => {
                    scanBoxes.current[p.issueId] = el
                  }}
                  className="form-input h-10 w-64 font-mono"
                  value={scans[p.issueId] ?? ''}
                  onChange={(e) => setScans((s) => ({ ...s, [p.issueId]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void addRoll(p.issueId)
                    }
                  }}
                  placeholder={`Scan a ${i.colour ?? ''} roll: PK-0812`}
                  aria-label={`Scan a roll of ${i.colour}`}
                />
                <button type="button" className="btn-secondary h-10" onClick={() => void addRoll(p.issueId)} disabled={!(scans[p.issueId] ?? '').trim()}>
                  <ScanLine size={15} /> Add roll
                </button>
                {scanErrors[p.issueId] && <span className="warn-text text-sm">{scanErrors[p.issueId]}</span>}
              </div>
              {p.rows.length > 0 && (
                <div className="border-border overflow-x-auto rounded-lg border">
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
                      {p.rows.map((r, k) => {
                        const f = pc?.check.rolls.find((x) => x.code === r.code)
                        return (
                          <tr key={r.packageId}>
                            <td className="text-xs tabular-nums">{k + 1}</td>
                            <td className="text-xs">
                              <span className="font-mono font-semibold">{r.code}</span>
                              {f && (
                                <span className="text-muted-foreground block">
                                  plies {f.plyFrom}–{f.plyTo} · {f.held}
                                </span>
                              )}
                            </td>
                            <td className="text-right text-xs tabular-nums">{f ? m(f.received) : '—'}</td>
                            <td className="w-20">
                              <StepInput className="form-input h-8 text-right text-xs tabular-nums" value={r.plies} placeholder="0" onValueChange={(v) => setRow(p.issueId, k, { plies: v })} aria-label={`${r.code} plies`} />
                            </td>
                            <td className="text-right text-xs tabular-nums">{f ? m(f.used) : '—'}</td>
                            <td className="w-24">
                              <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.endBit} placeholder="0" onValueChange={(v) => setRow(p.issueId, k, { endBit: v })} aria-label={`${r.code} end-bit`} />
                            </td>
                            <td className="w-24">
                              <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.damage} placeholder="0" onValueChange={(v) => setRow(p.issueId, k, { damage: v })} aria-label={`${r.code} damaged`} />
                            </td>
                            <td className="min-w-40">
                              {n(r.damage) > 0 ? (
                                <SmartSelect className="form-input h-8 text-xs" value={r.damageReasonId} onChange={(e) => setRow(p.issueId, k, { damageReasonId: e.target.value })} aria-label={`${r.code} why damaged`}>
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
                              <StepInput decimals className="form-input h-8 text-right text-xs tabular-nums" value={r.short} placeholder="0" onValueChange={(v) => setRow(p.issueId, k, { short: v })} aria-label={`${r.code} short`} />
                            </td>
                            <td>
                              <button type="button" className="btn-ghost h-7 px-1.5" title="Take off this lay" onClick={() => setPart(p.issueId, { rows: p.rows.filter((_, j) => j !== k) })}>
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
              {pc && (
                <ul className="space-y-1 text-sm">
                  {pc.check.rolls.map((r) => (
                    <li key={r.code} className={`flex items-start gap-1.5 ${r.balanced ? 'text-emerald-500' : 'text-red-400'}`}>
                      {r.balanced ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <XCircle size={15} className="mt-0.5 shrink-0" />} {r.sum}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>
        )
      })}

      <Section icon={Boxes} title="Note">
        {manager && (
          <label className="mb-2 flex items-center gap-2 text-xs">
            <input type="checkbox" className="accent-primary" checked={allowExcess} onChange={(e) => setAllowExcess(e.target.checked)} />
            More was cut than the order needs: allow it
          </label>
        )}
        <input className="form-input" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} aria-label="Note" />
      </Section>

      {preview && preview.problems.length > 0 && (
        <div className="space-y-1.5" data-lay-problems>
          {preview.problems.map((p) => (
            <p key={p} className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-2 text-sm text-red-400">
              <XCircle size={15} className="mt-0.5 shrink-0" /> {p}
            </p>
          ))}
        </div>
      )}
      {preview && preview.parts.some((x) => x.check.warnings.length) && (
        <div className="space-y-1.5">
          {preview.parts.flatMap((x) => x.check.warnings.map((w) => `${x.colour}: ${w}`)).map((w) => (
            <p key={w} className="warn-text flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" /> {w}
            </p>
          ))}
        </div>
      )}
    </FormFrame>
  )
}
