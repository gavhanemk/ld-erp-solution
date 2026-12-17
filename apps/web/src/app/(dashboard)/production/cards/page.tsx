'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowLeft, Camera, CheckCircle2, ClipboardList, Eye, HelpCircle, History, Loader2, RotateCcw, Save, ScanLine, Scissors } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { ProcessFieldsForm } from '@/components/production/floor/ProcessFieldsForm'
import { WorkCardButton } from '@/components/production/floor/WorkCardButton'
import { fieldData, fieldProblem, type CaptureField, type FieldValues } from '@/lib/processFields'

/*
 * Enter from card (docs/16 §22): the office types a paper card back in, in the paper's order.
 * Scan the card's QR or type its number; the work date written on it; then each row as written,
 * or totals by size when the bundle tickets were lost. A row takes several entries over time (60 back
 * today, 40 tomorrow), each new pieces: what a phone, a floor scan or an earlier card entered shows
 * under the row, with how, who and when, and the floor ledger refuses the same pieces twice. A card is
 * entered in parts and stays open until every bundle on it has moved on.
 */

interface Who {
  how: string
  by: string
  at: string
  waiting?: boolean
}
/** Entered on a row before: its count-in or its work. */
interface Earlier extends Who {
  part: 'count-in' | 'work' | 'alteration'
  day: string
  /** "60 done, 2 damaged". */
  pieces: string
}
interface CardRow {
  bundleId: string
  code: string
  short: string
  bundleNo: number
  sizeId: string | null
  size: string | null
  sizeSeq: number
  printed: number
  sent: number
  pending: number
  inHand: number
  rework: number
  earlier: Earlier[]
}
interface CardData {
  code: string
  kind: 'WORK' | 'ALTERATION'
  version: number
  duplicate: number | null
  printedAt: string
  transfer: { id: string; number: string; moId: string; moNumber: string; fromStep: string; sentOn: string }
  step: { id: string; name: string }
  contractor: { id: string; code: string; name: string } | null
  rows: CardRow[]
  reasons: Array<{ no: number; id: string; name: string }>
  fields: CaptureField[]
  settings: { lateDays: number; photoOnDifference: boolean }
  entries: Array<{ id: string; status: string; workDate: string; createdAt: string; by: string; bySize: boolean; signed: boolean; version: number; kind: string; events: number; undoReason: string | null }>
}
interface EntryRow {
  id: string
  status: 'POSTED' | 'PENDING' | 'UNDONE'
  workDate: string
  createdAt: string
  by: string
  bySize: boolean
  signed: boolean
  undoReason: string | null
  contractor: string | null
  code: string
  step: string
  moNumber: string
  received: number
  done: number
  bundles: number
}
interface Preview {
  code: string
  late: boolean
  lateDays: number
  difference: boolean
  excess: Array<{ code: string; qty: number }>
  lines: Array<{ bundleId: string; code: string; card: string; size: string | null; received: number; excess: number; done: number; alter: number; damaged: number; short: number; contractorDone: number | null }>
}
type Vals = { received: string; done: string; alter: string; damaged: string; short: string; reasonNo: string; contractorDone: string }
const BLANK: Vals = { received: '', done: '', alter: '', damaged: '', short: '', reasonNo: '', contractorDone: '' }
const n = (s: string | undefined) => (s && s.trim() !== '' ? Math.max(0, Math.floor(Number(s) || 0)) : 0)
const day = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const key = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)

/** A row's earlier entry, under its bundle: "60 done · phone · Ravi · 13 Dec 2026". */
function EarlierNote({ e }: { e: Earlier }) {
  return (
    <span className="text-muted-foreground flex items-center gap-1 text-[11px]" data-earlier title={`${e.pieces}: entered ${e.how}, by ${e.by} on ${e.day}`}>
      <History size={11} /> {e.pieces} · {e.waiting ? 'waiting for approval' : e.how} · {e.by} · {day(e.day)}
    </span>
  )
}

export default function EnterFromCardPage() {
  return (
    <Suspense>
      <EnterFromCard />
    </Suspense>
  )
}

function EnterFromCard() {
  const params = useSearchParams()
  const [code, setCode] = useState(params.get('code') ?? '')
  const [card, setCard] = useState<CardData | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [workDate, setWorkDate] = useState('')
  const [contractors, setContractors] = useState<Array<{ id: string; code: string; name: string }>>([])
  const [contractorId, setContractorId] = useState('')
  const [changeReason, setChangeReason] = useState('')
  const [signed, setSigned] = useState(false)
  const [notes, setNotes] = useState('')
  const [mode, setMode] = useState<'rows' | 'sizes'>('rows')
  const [across, setAcross] = useState(false)
  const [rowVals, setRowVals] = useState<Record<string, Vals>>({})
  const [sizeVals, setSizeVals] = useState<Record<string, Vals>>({})
  const [fieldVals, setFieldVals] = useState<FieldValues>({})
  const [photo, setPhoto] = useState<{ path: string; name: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [saving, setSaving] = useState(false)
  const [tried, setTried] = useState(false)
  const [said, setSaid] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const [pending, setPending] = useState<EntryRow[]>([])
  const [recent, setRecent] = useState<EntryRow[]>([])
  const [undoing, setUndoing] = useState<EntryRow | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [showHelp, setShowHelp] = useState(false)

  const loadLists = () => {
    api
      .get<{ data: EntryRow[] }>('/production/cards/entries?status=PENDING')
      .then((r) => setPending(r.data))
      .catch(() => setPending([]))
    api
      .get<{ data: EntryRow[] }>('/production/cards/entries?take=15')
      .then((r) => setRecent(r.data))
      .catch(() => setRecent([]))
  }
  useEffect(loadLists, [])

  const open = async (raw = code) => {
    const c = raw.trim()
    if (!c) {
      setLoadError('Scan the card’s QR, or type its number as printed.')
      return
    }
    setLoading(true)
    setLoadError(null)
    setSaid(null)
    try {
      const r = await api.get<{ data: CardData }>(`/production/cards/view?code=${encodeURIComponent(c)}`)
      setCard(r.data)
      setCode(r.data.code)
      setRowVals({})
      setSizeVals({})
      setFieldVals({})
      setPreview(null)
      setPhoto(null)
      setTried(false)
      setContractorId(r.data.contractor?.id ?? '')
      setChangeReason('')
      api
        .get<{ data: Array<{ id: string; code: string; name: string }> }>(`/production/contractors?stepId=${r.data.step.id}`)
        .then((x) => setContractors(x.data))
        .catch(() => setContractors([]))
    } catch (err) {
      setCard(null)
      setLoadError(err instanceof ApiError ? err.message : 'Could not open that card.')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (params.get('code')) void open(params.get('code')!)
    // Opened once, from a link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const alteration = card?.kind === 'ALTERATION'
  const reasonById = (no: string) => card?.reasons.find((r) => r.no === n(no)) ?? null
  const setRow = (id: string, k: keyof Vals, v: string) => setRowVals((m) => ({ ...m, [id]: { ...(m[id] ?? BLANK), [k]: v } }))
  const setSize = (id: string, k: keyof Vals, v: string) => {
    setPreview(null)
    setSizeVals((m) => ({ ...m, [id]: { ...(m[id] ?? BLANK), [k]: v } }))
  }

  /** Each row's live check: received = done + alter + damaged + short + still in hand. */
  const rowCheck = (r: CardRow) => {
    const v = rowVals[r.bundleId] ?? BLANK
    const received = r.pending > 0 ? n(v.received) : 0
    const counted = Math.min(received, r.pending)
    const excess = received - counted
    const done = n(v.done)
    const diff = v.contractorDone.trim() !== '' && n(v.contractorDone) > done ? n(v.contractorDone) - done : 0
    const worked = alteration ? done + n(v.damaged) : done + n(v.alter) + n(v.damaged) + n(v.short) + diff
    const have = alteration ? r.rework : r.inHand + counted
    return { received, excess, diff, worked, left: have - worked, bad: n(v.damaged) + (alteration ? 0 : n(v.short)) + diff }
  }

  const sizes = useMemo(() => {
    const m = new Map<string, { sizeId: string; size: string; seq: number; pending: number; inHand: number }>()
    for (const r of card?.rows ?? []) {
      if (!r.sizeId) continue
      const s = m.get(r.sizeId) ?? { sizeId: r.sizeId, size: r.size ?? '—', seq: r.sizeSeq, pending: 0, inHand: 0 }
      s.pending += r.pending
      s.inHand += r.inHand
      m.set(r.sizeId, s)
    }
    return [...m.values()].sort((a, b) => a.seq - b.seq)
  }, [card])

  const changed = !!card && (contractorId || '') !== (card.contractor?.id ?? '')
  const anyWorked = mode === 'rows' ? Object.values(rowVals).some((v) => n(v.done) > 0) : Object.values(sizeVals).some((v) => n(v.done) > 0)

  /** What stops a save, said beside the button rather than greying it out. */
  const problems = useMemo(() => {
    if (!card) return ['Scan or type the card first.']
    const out: string[] = []
    if (!workDate) out.push('Enter the work date written on the card.')
    if (changed && changeReason.trim().length < 5) out.push(`Say why the work is not ${card.contractor ? `${card.contractor.code} ${card.contractor.name}` : 'nobody'}’s, as the card says.`)
    if (mode === 'rows') {
      const filled = card.rows.filter((r) => {
        const c = rowCheck(r)
        return c.received + c.worked > 0
      })
      if (!filled.length) out.push('Fill in at least one row as the card has it.')
      for (const r of filled) {
        const c = rowCheck(r)
        const v = rowVals[r.bundleId] ?? BLANK
        if (c.left < 0) out.push(`${r.short}: ${-c.left} more worked than ${alteration ? 'waiting to be put right' : 'in hand'}.`)
        if (c.bad > 0 && card.reasons.length && !reasonById(v.reasonNo)) out.push(`${r.short}: write the reason number for the ${c.bad} damaged or short.`)
        if (n(v.received) === 0 && c.worked > r.inHand && r.pending > 0) out.push(`${r.short}: count it in as well — only ${r.inHand} in hand.`)
      }
    } else {
      const filled = Object.entries(sizeVals).filter(([, v]) => n(v.received) + n(v.done) + n(v.alter) + n(v.damaged) + n(v.short) > 0)
      if (!filled.length) out.push('Fill in the totals for at least one size.')
      for (const [id, v] of filled) {
        const s = sizes.find((x) => x.sizeId === id)
        if (n(v.damaged) + n(v.short) > 0 && card.reasons.length && !reasonById(v.reasonNo)) out.push(`Size ${s?.size ?? ''}: write the reason number for the damaged or short.`)
      }
    }
    const fp = fieldProblem(
      card.fields.filter((f) => f.appliesAt === 'work'),
      fieldVals,
      anyWorked,
    )
    if (fp) out.push(fp)
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, workDate, changed, changeReason, mode, rowVals, sizeVals, fieldVals, sizes, anyWorked])

  const body = () => ({
    card: card!.code,
    workDate,
    ...(changed ? { contractorId: contractorId || null, contractorChangeReason: changeReason.trim() } : {}),
    signed,
    notes: notes.trim() || null,
    photoPath: photo?.path ?? null,
    data: card!.fields.length ? (fieldData(card!.fields.filter((f) => f.appliesAt === 'work'), fieldVals) ?? null) : null,
    ...(mode === 'rows'
      ? {
          rows: card!.rows
            .filter((r) => {
              const c = rowCheck(r)
              return c.received + c.worked > 0 || (rowVals[r.bundleId]?.contractorDone ?? '').trim() !== ''
            })
            .map((r) => {
              const v = rowVals[r.bundleId] ?? BLANK
              return {
                bundleId: r.bundleId,
                received: r.pending <= 0 || v.received.trim() === '' ? null : n(v.received),
                done: n(v.done),
                alter: n(v.alter),
                damaged: n(v.damaged),
                short: n(v.short),
                reasonId: reasonById(v.reasonNo)?.id ?? null,
                contractorDone: v.contractorDone.trim() === '' ? null : n(v.contractorDone),
              }
            }),
        }
      : {
          acrossCards: across,
          sizes: Object.entries(sizeVals)
            .filter(([, v]) => n(v.received) + n(v.done) + n(v.alter) + n(v.damaged) + n(v.short) > 0)
            .map(([sizeId, v]) => ({ sizeId, received: v.received.trim() === '' ? null : n(v.received), done: n(v.done), alter: n(v.alter), damaged: n(v.damaged), short: n(v.short), reasonId: reasonById(v.reasonNo)?.id ?? null })),
        }),
  })

  const showSplit = async () => {
    setTried(true)
    if (problems.length) return
    try {
      const r = await api.post<{ data: Preview }>('/production/cards/preview', body())
      setPreview(r.data)
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not work out the split.' })
    }
  }

  const save = async () => {
    setTried(true)
    if (!card || problems.length) return
    setSaving(true)
    setSaid(null)
    try {
      const r = await api.post<{ message: string }>('/production/cards/enter', { ...body(), clientKey: key() })
      setSaid({ tone: 'good', text: r.message })
      await open(card.transfer.number)
      setSaid({ tone: 'good', text: r.message })
      loadLists()
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not save the card.' })
    } finally {
      setSaving(false)
    }
  }

  const attach = async (file: File | null) => {
    if (!file || !card) return
    setUploading(true)
    try {
      const r = await api.post<{ data: { uploadUrl: string; storagePath: string } }>(`/production/cards/${card.transfer.id}/photo-url`, { fileName: file.name, sizeBytes: file.size })
      const put = await fetch(r.data.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } })
      if (!put.ok) throw new Error('upload')
      setPhoto({ path: r.data.storagePath, name: file.name })
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof ApiError ? err.message : 'The photo could not be uploaded. Save without it, or try again.' })
    } finally {
      setUploading(false)
    }
  }

  const approve = async (e: EntryRow) => {
    setBusyId(e.id)
    try {
      const r = await api.post<{ message: string }>(`/production/cards/entries/${e.id}/approve`, {})
      loadLists()
      // Opening the card again clears what was said: say it after.
      if (card) await open(card.transfer.number)
      setSaid({ tone: 'good', text: `${e.code}: ${r.message}` })
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not approve it.' })
    } finally {
      setBusyId(null)
    }
  }

  const undo = async (e: EntryRow, reason: string) => {
    setBusyId(e.id)
    try {
      await api.post(`/production/cards/entries/${e.id}/undo`, { reason })
      setUndoing(null)
      loadLists()
      if (card) await open(card.transfer.number)
      setSaid({ tone: 'good', text: `${e.code}: the entry of ${day(e.createdAt)} is taken back.` })
    } catch (err) {
      setSaid({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not take it back.' })
    } finally {
      setBusyId(null)
    }
  }

  const box = 'form-input h-8 w-16 px-1 text-right text-xs tabular-nums'
  return (
    <div className="space-y-4">
      <div className="page-header">
        <div>
          <h1 className="page-title text-xl sm:text-2xl">Enter from card</h1>
          <p className="page-subtitle hidden sm:block">A paper work card typed in, in the paper’s order. What a phone or the floor entered already shows locked.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className="btn-ghost" onClick={() => setShowHelp(true)} title="What this page is for">
            <HelpCircle size={15} />
            <span className="hidden sm:inline">What is this page?</span>
          </button>
          <Link href="/production/floor" className="btn-ghost">
            <ArrowLeft size={15} /> Production floor
          </Link>
        </div>
      </div>

      {said && (
        <div className={said.tone === 'good' ? 'border-border bg-muted rounded-md border px-3 py-2 text-sm' : 'border-destructive text-destructive rounded-md border px-3 py-2 text-sm'} role="status" data-card-said>
          {said.text}
        </div>
      )}

      <Section icon={ScanLine} title="Scan or type the card">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.6fr)]">
          <label className="block">
            <span className="form-label">Card</span>
            <div className="flex gap-2">
              <input
                className="form-input h-10 min-w-0 flex-1 font-mono"
                aria-label="Card"
                placeholder="Scan its QR, or type the card number"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void open()
                  }
                }}
                autoFocus
              />
              <button type="button" className="btn-secondary" onClick={() => void open()} disabled={loading}>
                {loading ? <Loader2 size={15} className="animate-spin" /> : <ScanLine size={15} />} Open
              </button>
            </div>
            {loadError && <span className="text-destructive mt-1 block text-xs">{loadError}</span>}
          </label>
          <label className="block">
            <span className="form-label">Work date, as written on the card</span>
            <input type="date" className="form-input h-10" aria-label="Work date" value={workDate} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setWorkDate(e.target.value)} />
            {card && <span className="text-muted-foreground mt-1 block text-[11px]">More than {card.settings.lateDays} days old waits for a production manager.</span>}
          </label>
          <label className="block">
            <span className="form-label">Note (a helper’s name, anything the card says)</span>
            <input className="form-input h-10" aria-label="Note" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </label>
        </div>
      </Section>

      {card && (
        <Section icon={ClipboardList} title={`${card.code} — ${card.step.name}`}>
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_auto]">
              <div className="text-sm" data-card-code={card.code}>
                {(card.duplicate || card.kind === 'ALTERATION') && (
                  <div className="mb-1">
                    {card.duplicate ? <span className="badge-warning mr-2">Duplicate {card.duplicate}</span> : null}
                    {card.kind === 'ALTERATION' ? <span className="badge-warning">Alteration</span> : null}
                  </div>
                )}
                <div className="text-muted-foreground text-xs">
                  {card.transfer.moNumber} · from {card.transfer.fromStep} · sent {day(card.transfer.sentOn)} · printed {day(card.printedAt)}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="block">
                  <span className="form-label">Contractor</span>
                  <SmartSelect className="form-input h-9" aria-label="Contractor" value={contractorId} onChange={(e) => setContractorId(e.target.value)}>
                    <option value="">Nobody named</option>
                    {card.contractor && !contractors.some((c) => c.id === card.contractor!.id) && (
                      <option value={card.contractor.id}>
                        {card.contractor.code} {card.contractor.name} (on the card)
                      </option>
                    )}
                    {contractors.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} {c.name}
                        {c.id === card.contractor?.id ? ' (on the card)' : ''}
                      </option>
                    ))}
                  </SmartSelect>
                </label>
                {changed && (
                  <label className="block">
                    <span className="form-label">Why another contractor</span>
                    <input className="form-input h-9" aria-label="Why another contractor" value={changeReason} onChange={(e) => setChangeReason(e.target.value)} placeholder="Who did it, and why" />
                  </label>
                )}
              </div>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} aria-label="Signed or thumbed by the contractor" />
                Signed or thumbed by the contractor
              </label>
            </div>

            {!alteration && (
              <div className="flex flex-wrap items-center gap-2 text-sm" role="tablist" aria-label="How the card is entered">
                <button type="button" role="tab" aria-selected={mode === 'rows'} className={mode === 'rows' ? 'btn-primary h-8' : 'btn-secondary h-8'} onClick={() => setMode('rows')}>
                  Row by row
                </button>
                <button type="button" role="tab" aria-selected={mode === 'sizes'} className={mode === 'sizes' ? 'btn-primary h-8' : 'btn-secondary h-8'} onClick={() => setMode('sizes')}>
                  Totals by size (tickets lost)
                </button>
                {mode === 'sizes' && (
                  <label className="ml-2 flex items-center gap-2">
                    <input type="checkbox" checked={across} onChange={(e) => { setAcross(e.target.checked); setPreview(null) }} aria-label="Across the open cards at this step" />
                    Across all open cards at {card.step.name}
                  </label>
                )}
              </div>
            )}

            {mode === 'rows' || alteration ? (
              <div className="overflow-x-auto">
                <table className="data-table w-full min-w-[900px]" data-grid>
                  <thead>
                    <tr>
                      <th className="text-left">Bundle</th>
                      <th>Size</th>
                      <th className="text-right">{alteration ? 'To put right' : 'Sent'}</th>
                      {!alteration && <th className="text-right">Received</th>}
                      <th className="text-right">{alteration ? 'Put right' : 'Done'}</th>
                      {!alteration && <th className="text-right">Alter</th>}
                      <th className="text-right">Damaged</th>
                      {!alteration && <th className="text-right">Short</th>}
                      <th className="text-right">Reason no.</th>
                      {!alteration && <th className="text-right" title="What the contractor wrote as done, when you counted differently">Contractor wrote</th>}
                      <th className="text-right">Still in hand</th>
                    </tr>
                  </thead>
                  <tbody>
                    {card.rows.map((r) => {
                      const v = rowVals[r.bundleId] ?? BLANK
                      const c = rowCheck(r)
                      const reason = reasonById(v.reasonNo)
                      // Nothing left on the row: everything on it was entered and has moved on.
                      const workOff = alteration ? r.rework <= 0 : r.pending + r.inHand <= 0
                      return (
                        <tr key={r.bundleId} data-grid-row data-card-row={r.code}>
                          <td className="font-mono text-xs">
                            <div className="font-semibold">{r.short}</div>
                            <div className="text-muted-foreground text-[11px]">{r.code}</div>
                            {r.earlier.slice(-3).map((e, i) => (
                              <EarlierNote key={i} e={e} />
                            ))}
                            {workOff && <div className="text-muted-foreground text-[11px]" data-row-done>Nothing left to enter</div>}
                          </td>
                          <td className="text-center">{r.size ?? '—'}</td>
                          <td className="text-right tabular-nums">{alteration ? r.rework : r.sent}</td>
                          {!alteration && (
                            <td className="text-right">
                              <StepInput className={box} aria-label={`${r.short} received`} value={r.pending <= 0 ? '' : v.received} onValueChange={(x) => setRow(r.bundleId, 'received', x)} disabled={r.pending <= 0} placeholder={r.pending <= 0 ? '—' : String(r.pending)} />
                            </td>
                          )}
                          <td className="text-right">
                            <StepInput className={box} aria-label={`${r.short} ${alteration ? 'put right' : 'done'}`} value={v.done} onValueChange={(x) => setRow(r.bundleId, 'done', x)} disabled={workOff} />
                          </td>
                          {!alteration && (
                            <td className="text-right">
                              <StepInput className={box} aria-label={`${r.short} alter`} value={v.alter} onValueChange={(x) => setRow(r.bundleId, 'alter', x)} disabled={workOff} />
                            </td>
                          )}
                          <td className="text-right">
                            <StepInput className={box} aria-label={`${r.short} damaged`} value={v.damaged} onValueChange={(x) => setRow(r.bundleId, 'damaged', x)} disabled={workOff} />
                          </td>
                          {!alteration && (
                            <td className="text-right">
                              <StepInput className={box} aria-label={`${r.short} short`} value={v.short} onValueChange={(x) => setRow(r.bundleId, 'short', x)} disabled={workOff} />
                            </td>
                          )}
                          <td className="text-right">
                            <StepInput className={box} aria-label={`${r.short} reason number`} value={v.reasonNo} onValueChange={(x) => setRow(r.bundleId, 'reasonNo', x)} min={0} max={card.reasons.length || undefined} disabled={workOff} />
                            {reason && <div className="text-muted-foreground max-w-[9rem] truncate text-[11px]">{reason.name}</div>}
                          </td>
                          {!alteration && (
                            <td className="text-right">
                              <StepInput className={box} aria-label={`${r.short} contractor wrote`} value={v.contractorDone} onValueChange={(x) => setRow(r.bundleId, 'contractorDone', x)} disabled={workOff} />
                              {c.diff > 0 && <div className="text-[11px]">{c.diff} short against them</div>}
                            </td>
                          )}
                          <td className={c.left < 0 ? 'text-destructive text-right font-semibold tabular-nums' : 'text-right tabular-nums'} data-still={r.code}>
                            {c.left}
                            {c.excess > 0 && <div className="text-[11px] font-normal">{c.excess} over: held, not added</div>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="overflow-x-auto">
                  <table className="data-table w-full min-w-[760px]" data-grid>
                    <thead>
                      <tr>
                        <th className="text-left">Size</th>
                        <th className="text-right">On its way</th>
                        <th className="text-right">In hand</th>
                        <th className="text-right">Received</th>
                        <th className="text-right">Done</th>
                        <th className="text-right">Alter</th>
                        <th className="text-right">Damaged</th>
                        <th className="text-right">Short</th>
                        <th className="text-right">Reason no.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sizes.map((s) => {
                        const v = sizeVals[s.sizeId] ?? BLANK
                        return (
                          <tr key={s.sizeId} data-grid-row data-card-size={s.size}>
                            <td className="font-semibold">{s.size}</td>
                            <td className="text-right tabular-nums">{s.pending}</td>
                            <td className="text-right tabular-nums">{s.inHand}</td>
                            {(['received', 'done', 'alter', 'damaged', 'short', 'reasonNo'] as const).map((k) => (
                              <td key={k} className="text-right">
                                <StepInput className={box} aria-label={`Size ${s.size} ${k === 'reasonNo' ? 'reason number' : k}`} value={v[k]} onValueChange={(x) => setSize(s.sizeId, k, x)} />
                              </td>
                            ))}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="text-muted-foreground text-xs">Totals are shared over the bundles of each size, oldest first{across ? `, on every open card at ${card.step.name}` : ''}. Show the split before saving.</p>
                {preview && (
                  <div className="overflow-x-auto" data-card-split>
                    <table className="data-table w-full min-w-[640px]">
                      <thead>
                        <tr>
                          <th className="text-left">Bundle</th>
                          <th className="text-left">Card</th>
                          <th>Size</th>
                          <th className="text-right">In</th>
                          <th className="text-right">Done</th>
                          <th className="text-right">Alter</th>
                          <th className="text-right">Damaged</th>
                          <th className="text-right">Short</th>
                        </tr>
                      </thead>
                      <tbody>
                        {preview.lines.map((l) => (
                          <tr key={l.bundleId}>
                            <td className="font-mono text-xs">{l.code}</td>
                            <td className="font-mono text-xs">{l.card}</td>
                            <td className="text-center">{l.size ?? '—'}</td>
                            <td className="text-right tabular-nums">
                              {l.received}
                              {l.excess ? ` (+${l.excess} held)` : ''}
                            </td>
                            <td className="text-right tabular-nums">{l.done}</td>
                            <td className="text-right tabular-nums">{l.alter}</td>
                            <td className="text-right tabular-nums">{l.damaged}</td>
                            <td className="text-right tabular-nums">{l.short}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {card.reasons.length > 0 && (
              <p className="text-muted-foreground text-xs" data-card-reasons>
                Reasons: {card.reasons.map((r) => `${r.no} ${r.name}`).join(' · ')}
              </p>
            )}

            {card.fields.filter((f) => f.appliesAt === 'work').length > 0 && (
              <div className="border-border border-t pt-3">
                <div className="form-label mb-2">{card.step.name} records</div>
                <ProcessFieldsForm fields={card.fields.filter((f) => f.appliesAt === 'work')} values={fieldVals} onChange={(k, v) => setFieldVals((m) => ({ ...m, [k]: v }))} requireFilled={anyWorked} idPrefix="card" />
              </div>
            )}

            <div className="border-border flex flex-wrap items-center gap-3 border-t pt-3">
              <label className="btn-secondary cursor-pointer">
                {uploading ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />} {photo ? 'Change photo' : 'Photo of the card'}
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void attach(e.target.files?.[0] ?? null)} />
              </label>
              {photo ? <span className="text-muted-foreground text-xs">{photo.name}</span> : card.settings.photoOnDifference ? <span className="text-muted-foreground text-xs">Needed when the card shows a difference.</span> : null}
              <span className="ml-auto flex flex-wrap items-center gap-2">
                <WorkCardButton transferId={card.transfer.id} transferNumber={card.transfer.number} kind={card.kind} onError={(m) => setSaid({ tone: 'bad', text: m })} />
                {card.kind === 'WORK' && <WorkCardButton transferId={card.transfer.id} transferNumber={card.transfer.number} kind="ALTERATION" onError={(m) => setSaid({ tone: 'bad', text: m })} />}
                {mode === 'sizes' && !alteration && (
                  <button type="button" className="btn-secondary" onClick={() => void showSplit()}>
                    <Eye size={15} /> Show the split
                  </button>
                )}
                <button type="button" className="btn-primary" onClick={() => void save()} disabled={saving} data-hotkey="save" aria-keyshortcuts="Control+S">
                  {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} Save card
                </button>
              </span>
            </div>
            {tried && problems.length > 0 && (
              <ul className="text-destructive list-disc pl-5 text-xs" data-card-problems>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}

            {card.entries.length > 0 && (
              <div className="text-muted-foreground text-xs">
                Entered from this card:{' '}
                {card.entries.map((e) => `${day(e.createdAt)} by ${e.by}${e.bySize ? ' (by size)' : ''}${e.status === 'PENDING' ? ' — waiting for approval' : e.status === 'UNDONE' ? ' — taken back' : ''}`).join(' · ')}
              </div>
            )}
          </div>
        </Section>
      )}

      {pending.length > 0 && (
        <Section icon={AlertCircle} title="Waiting for approval — entered late">
          <div data-card-pending>
            <EntryTable rows={pending} busyId={busyId} onApprove={can('production', 'approve') ? approve : undefined} onUndo={can('production', 'edit') ? setUndoing : undefined} />
          </div>
        </Section>
      )}
      <Section icon={History} title="Cards entered lately">
        {recent.length ? <EntryTable rows={recent} busyId={busyId} onUndo={can('production', 'edit') ? setUndoing : undefined} /> : <p className="text-muted-foreground text-sm">No card has been entered yet.</p>}
      </Section>

      <RecutPanel onSaid={setSaid} />

      {undoing && (
        <ReasonDialog
          title={`Take back ${undoing.code}`}
          description={undoing.status === 'PENDING' ? 'It has not counted yet: it is withdrawn.' : 'Only while nothing it recorded has moved on. Its work is undone, then its count-in.'}
          confirmLabel="Take it back"
          danger
          busy={busyId === undoing.id}
          onConfirm={(reason) => void undo(undoing, reason)}
          onCancel={() => setUndoing(null)}
        />
      )}

      {showHelp && (
        <FormFrame
          icon={HelpCircle}
          title="What this page is for"
          width="max-w-2xl"
          onClose={() => setShowHelp(false)}
          primaryInHeader={false}
          primary={
            <button type="button" className="btn-primary" onClick={() => setShowHelp(false)}>
              Close
            </button>
          }
        >
          <div className="space-y-4 text-sm">
            <p>
              Normally you record work as it happens, straight on <b>Production Floor</b>. You almost never need this page.
            </p>
            <Section icon={ScanLine} title="Catching up a paper card">
              <p className="text-muted-foreground">
                Some bundles go out to a contractor who has no phone or computer to log in with — a printed <b>work card</b> (with a QR code) travels with the pieces instead, and the
                contractor writes everything by hand on it: how many received, done, damaged, short.
              </p>
              <p className="text-muted-foreground mt-2">
                When that paper card comes back, this is where you type in exactly what it says. Scan the QR or type the number printed on <i>that</i> card, enter the date written on it,
                then fill in the same numbers — either bundle by bundle, as the card shows, or as totals by size if the little bundle tickets were lost. You can enter it in parts, over
                several days; what was already typed in shows under each row, so nothing is counted twice. A card entered many days late waits for a manager to approve it.
              </p>
            </Section>
            <Section icon={Scissors} title="The Recut tool, below">
              <p className="text-muted-foreground">
                This is a second, unrelated tool on the same page. When a cut piece turns out damaged, it cuts a replacement from spare fabric (an "end-bit") left over from the same lay,
                and puts it back into the bundle. It has nothing to do with the paper card above — open it only when you actually need to replace a damaged piece.
              </p>
            </Section>
          </div>
        </FormFrame>
      )}
    </div>
  )
}

function EntryTable({ rows, busyId, onApprove, onUndo }: { rows: EntryRow[]; busyId: string | null; onApprove?: (e: EntryRow) => void; onUndo?: (e: EntryRow) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table w-full min-w-[820px]">
        <thead>
          <tr>
            <th className="text-left">Card</th>
            <th className="text-left">MO · stage</th>
            <th className="text-left">Contractor</th>
            <th>Work date</th>
            <th className="text-right">In</th>
            <th className="text-right">Done</th>
            <th className="text-left">Entered</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.id} data-card-entry={e.code}>
              <td className="font-mono text-xs">
                <Link className="text-primary hover:underline" href={`/production/cards?code=${encodeURIComponent(e.code.split('#')[0])}`}>
                  {e.code}
                </Link>
                {e.bySize ? <span className="text-muted-foreground"> · by size</span> : null}
              </td>
              <td className="text-xs">
                {e.moNumber} · {e.step}
              </td>
              <td className="text-xs">
                {e.contractor ?? '—'}
                {e.signed ? ' · signed' : ''}
              </td>
              <td className="text-center text-xs">{day(e.workDate)}</td>
              <td className="text-right tabular-nums">{e.received}</td>
              <td className="text-right tabular-nums">{e.done}</td>
              <td className="text-xs">
                {e.by}, {day(e.createdAt)}
                {e.status === 'UNDONE' ? <span className="text-muted-foreground"> · taken back{e.undoReason ? `: ${e.undoReason}` : ''}</span> : null}
                {e.status === 'PENDING' ? <span className="badge-warning ml-1">Waiting</span> : null}
              </td>
              <td className="text-right whitespace-nowrap">
                {onApprove && e.status === 'PENDING' && (
                  <button type="button" className="btn-primary h-7 px-2 text-xs" disabled={busyId === e.id} onClick={() => onApprove(e)}>
                    <CheckCircle2 size={13} /> Approve
                  </button>
                )}
                {onUndo && e.status !== 'UNDONE' && (
                  <button type="button" className="btn-ghost h-7 px-2 text-xs" disabled={busyId === e.id} onClick={() => onUndo(e)} title="Take this entry back">
                    <RotateCcw size={13} /> Take back
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** P12: a damaged panel cut again from a same-shade end-bit, back into its bundle. */
type Recut = { id: string; at: string; step: string; pieces: number; what: string | null; by: string }

function RecutPanel({ onSaid }: { onSaid: (s: { tone: 'good' | 'bad'; text: string }) => void }) {
  const [code, setCode] = useState('')
  const [opt, setOpt] = useState<{ bundleId: string; code: string; moNumber: string; steps: Array<{ stepId: string; name: string; damaged: number }>; recuts: Recut[] } | null>(null)
  const [takingBack, setTakingBack] = useState<Recut | null>(null)
  const [stepId, setStepId] = useState('')
  const [pieces, setPieces] = useState('1')
  const [endBit, setEndBit] = useState('')
  const [metres, setMetres] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!can('production', 'create')) return null

  const find = async (c = code) => {
    setError(null)
    try {
      const r = await api.get<{ data: NonNullable<typeof opt> }>(`/production/cards/recut-options?code=${encodeURIComponent(c.trim())}`)
      setOpt(r.data)
      setStepId(r.data.steps[0]?.stepId ?? '')
      if (!r.data.steps.length && !r.data.recuts.length) setError(`${r.data.code} has no damaged pieces waiting at any step.`)
    } catch (err) {
      setOpt(null)
      setError(err instanceof ApiError ? err.message : 'Could not find that bundle.')
    }
  }
  const save = async () => {
    if (!opt || !stepId || !endBit.trim() || !(Number(metres) > 0) || n(pieces) < 1) {
      setError('Scan the bundle, pick the step, and give the pieces, the end-bit and the fabric used.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ message: string }>('/production/cards/recut', { bundleId: opt.bundleId, stepId, pieces: n(pieces), endBit: endBit.trim(), metres: Number(metres), clientKey: key() })
      onSaid({ tone: 'good', text: r.message })
      setEndBit('')
      setMetres('')
      setPieces('1')
      // The bundle stays open, with its recut listed for Take back.
      await find(opt.code)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the recut.')
    } finally {
      setBusy(false)
    }
  }
  /** A recut taken back, while its piece has not been worked on and its end-bit not used since. */
  const takeBack = async (r: Recut, reason: string) => {
    setBusy(true)
    setError(null)
    try {
      const out = await api.post<{ message: string }>(`/production/cards/recut/${r.id}/undo`, { reason })
      setTakingBack(null)
      onSaid({ tone: 'good', text: out.message })
      if (opt) await find(opt.code)
    } catch (err) {
      setTakingBack(null)
      setError(err instanceof ApiError ? err.message : 'Could not take the recut back.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section icon={Scissors} title="Recut a damaged panel from an end-bit" foldable openByDefault={false} summary="A separate tool, apart from the paper card above — open only when a cut piece needs replacing from spare fabric">
      <div className="space-y-3" data-recut>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
        <label className="block sm:col-span-2">
          <span className="form-label">Bundle</span>
          <div className="flex gap-2">
            <input className="form-input h-9 min-w-0 flex-1 font-mono" aria-label="Recut bundle" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void find())} placeholder="Scan the bundle" />
            <button type="button" className="btn-secondary h-9" onClick={() => void find()}>
              Find
            </button>
          </div>
        </label>
        <label className="block">
          <span className="form-label">At step</span>
          <SmartSelect className="form-input h-9" aria-label="Recut step" value={stepId} onChange={(e) => setStepId(e.target.value)} disabled={!opt?.steps.length}>
            {(opt?.steps ?? []).map((s) => (
              <option key={s.stepId} value={s.stepId}>
                {s.name} — {s.damaged} damaged
              </option>
            ))}
          </SmartSelect>
        </label>
        <label className="block">
          <span className="form-label">Pieces</span>
          <StepInput className="form-input h-9 text-right" aria-label="Recut pieces" value={pieces} onValueChange={setPieces} min={1} />
        </label>
        <label className="block">
          <span className="form-label">End-bit (PK) and fabric used</span>
          <div className="flex gap-2">
            <input className="form-input h-9 min-w-0 flex-1 font-mono" aria-label="End-bit" value={endBit} onChange={(e) => setEndBit(e.target.value)} placeholder="PK-…" />
            <StepInput className="form-input h-9 w-20 text-right" aria-label="Fabric used" value={metres} onValueChange={setMetres} decimals step={0.1} placeholder="m" />
          </div>
        </label>
      </div>
      {!!opt?.recuts.length && (
        <div className="space-y-1" data-recuts>
          <p className="form-label">Recuts of {opt.code}</p>
          {opt.recuts.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs" data-recut-row>
              <span>
                {day(r.at)} · {r.step} · {r.pieces} {r.pieces === 1 ? 'piece' : 'pieces'} · {r.what ?? ''} · {r.by}
              </span>
              {can('production', 'edit') && (
                <button type="button" className="btn-secondary h-7 px-2 text-xs" disabled={busy} onClick={() => setTakingBack(r)}>
                  <RotateCcw size={13} /> Take back
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {takingBack && (
        <ReasonDialog
          title="Take back the recut"
          description="Only while the recut piece has not been worked on and the end-bit not used since. The piece goes back among the damaged; the fabric goes back on the end-bit."
          confirmLabel="Take it back"
          danger
          busy={busy}
          onConfirm={(reason) => void takeBack(takingBack, reason)}
          onCancel={() => setTakingBack(null)}
        />
      )}
      {error && <p className="text-destructive text-xs">{error}</p>}
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">Same roll where possible; another roll only of the same fabric and lot. With no same-shade fabric, reject the piece for shade instead.</p>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}>
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Scissors size={15} />} Save recut
        </button>
      </div>
      </div>
    </Section>
  )
}
