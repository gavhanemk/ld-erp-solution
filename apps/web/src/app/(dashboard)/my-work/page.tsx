'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, CheckCircle2, Clock, Hammer, HardHat, Loader2, PackageCheck, RefreshCw, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { codeFromScan, stickerPage } from '@/lib/stickerLink'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { Scanner } from '@/components/packages/Scanner'
import { ReasonPick, useLossReasons, type LossReasons } from '@/components/production/floor/FloorPicks'
import { ProcessFieldsForm } from '@/components/production/floor/ProcessFieldsForm'
import { fieldData, fieldProblem, type CaptureField, type FieldValues } from '@/lib/processFields'
import { KeptSavesPanel } from '@/components/production/floor/KeptSavesPanel'
import { sendOrKeep } from '@/lib/offlineSaves'

/*
 * My Work (docs/16 §8.3): a contractor's home on a phone. What is on its way
 * to them, with Count in on each roll and each bundle; what they hold, by
 * order, with the days held, and Record work on bundles in hand; and what they
 * did today. The scan box at the top (with the camera on a phone) picks a
 * bundle of theirs to count in or work on, and opens any other sticker. On the
 * production floor's own login it shows any contractor's, picked from the list,
 * and what is saved is recorded for that contractor (R37).
 */

type Order = { id: string; moNumber: string } | null
interface Roll {
  id: string
  code: string
  item: string
  qty: number
  unit: string
  lot: string | null
  order: Order
  handoverId: string | null
  from: string | null
  sentAt: string | null
  onItsWayTo: string | null
  since: string | null
  days: number | null
  old: boolean
}
interface Bundle {
  bundleId: string
  code: string
  pieces: number
  size: string | null
  style: string | null
  order: Order
  stepId: string
  step: string
  bucket: string
  /** A check: passed or failed, not done or damaged. */
  check: boolean
  /** What the step's process records with the work: washing's recipe, load no. (docs/16 R31). */
  fields?: CaptureField[]
  where: string
  since: string | null
  days: number | null
  old: boolean
  /** On its way: the transfer card and its line, to count it in. */
  transferId: string | null
  transferNumber: string | null
  lineId: string | null
}
interface Work {
  contractor: { id: string; code: string; name: string } | null
  oldAfterDays: number
  coming: { rolls: Roll[]; bundles: Bundle[] }
  withMe: { rolls: Roll[]; bundles: Bundle[] }
  doneToday: Array<{ id: string; type: string; at: string; step: string | null; order: string; pieces: number; scanned: boolean; planned?: boolean }>
  own: boolean
}

const EVENT_WORDS: Record<string, string> = {
  CUT: 'Cut',
  DISPATCH: 'Sent on',
  RECEIVE: 'Counted in',
  SHORT: 'Short',
  EXCESS: 'Over',
  SETTLE: 'Short settled',
  PROCESS: 'Work done',
  DECIDE: 'Decided',
  REWORK_DONE: 'Rework done',
  VENDOR_RETURN: 'Back from the unit',
  PACK: 'Packed',
  SPLIT: 'Split',
  SIZE_CHANGE: 'Size changed',
}
const when = (d: string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const time = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const qty = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const held = (days: number | null) => (days === null ? '' : days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`)

export default function MyWorkPage() {
  const router = useRouter()
  const [work, setWork] = useState<Work | null>(null)
  const [pick, setPick] = useState<Array<{ id: string; code: string; name: string }> | null>(null)
  const [contractorId, setContractorId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // The bundle just scanned: its count-in or work opens, and what is saved says it was scanned (R23).
  const [scannedCode, setScannedCode] = useState<string | null>(null)
  const loss = useLossReasons()

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api.get<{ data: Work | { pick: Array<{ id: string; code: string; name: string }> } }>(`/my-work${contractorId ? `?contractorId=${contractorId}` : ''}`)
      if ('pick' in res.data) {
        setPick(res.data.pick)
        setWork(null)
      } else setWork(res.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load your work.')
    } finally {
      setLoading(false)
    }
  }, [contractorId])
  useEffect(() => void load(), [load])

  // A bundle of theirs to count in or work on opens here; anything else, its sticker page (which refuses
  // one that is not theirs, R36).
  const onScan = (raw: string) => {
    const code = codeFromScan(raw)
    if (!code) return
    const actionable = work ? [...work.coming.bundles.filter((b) => b.lineId), ...work.withMe.bundles.filter((b) => b.bucket === 'WIP')] : []
    const b = actionable.find((x) => x.code.toUpperCase() === code.toUpperCase())
    if (!b) return router.push(stickerPage(code))
    setNotice(null)
    setError(null)
    setScannedCode(b.code)
    window.setTimeout(() => document.querySelector(`[data-my-bundle="${b.code}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0)
  }
  const saved = (message: string, kept = false) => {
    setNotice(message)
    setScannedCode(null)
    // Kept on the phone: there is no signal to load the list again with (docs/16 Phase 7).
    if (!kept) void load()
  }
  // Saved by the floor for a contractor (R37): recorded as theirs. Their own login records itself anyway.
  const forContractor = work?.contractor?.id

  const empty = work && !work.coming.rolls.length && !work.coming.bundles.length && !work.withMe.rolls.length && !work.withMe.bundles.length

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="bg-primary/10 text-primary flex h-10 w-10 items-center justify-center rounded-full">
          <HardHat size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-foreground text-xl font-semibold">My Work</h1>
          <p className="text-muted-foreground truncate text-sm">{work?.contractor ? `${work.contractor.code} ${work.contractor.name}` : 'What is coming, what is with you, what was done today'}</p>
        </div>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={() => void load()} disabled={loading} title="Load again">
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
        </button>
      </div>

      {/* The production floor looks at a contractor's work for them (R37). */}
      {(pick || (work && !work.own)) && (
        <div className="max-w-sm">
          <label className="form-label">Contractor</label>
          <SmartSelect className="form-input min-h-[44px]" value={contractorId} onChange={(e) => setContractorId(e.target.value)} aria-label="Contractor">
            <option value="">Pick the contractor…</option>
            {(pick ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} {c.name}
              </option>
            ))}
            {!pick && work?.contractor && <option value={work.contractor.id}>{`${work.contractor.code} ${work.contractor.name}`}</option>}
          </SmartSelect>
          {pick && !pick.length && <p className="text-muted-foreground mt-1 text-sm">No contractors in the Contractors master yet.</p>}
        </div>
      )}

      {/* The camera button on a phone (docs/16 §6, §8.1); a scanner or typing anywhere. */}
      <Scanner compact onCode={onScan} autoFocus={false} placeholder="Scan or type a sticker" ariaLabel="Scan a sticker" submitLabel="Open" />

      {error && (
        <p className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-400">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      {notice && (
        <p className="flex items-start gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm text-emerald-500">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> {notice}
        </p>
      )}

      {/* Saves kept on this phone with no signal: sent when it returns; any refused, listed (docs/16 Phase 7). */}
      <KeptSavesPanel onSent={(message) => saved(message)} />

      {work && (
        <>
          <Section icon={Truck} title="Coming to me" count={work.coming.rolls.length + work.coming.bundles.length}>
            {work.coming.rolls.map((r) => (
              <CountInRoll
                key={r.id}
                r={r}
                onDone={saved}
                onError={setError}
              />
            ))}
            {work.coming.bundles.map((b) =>
              b.lineId ? (
                <CountInBundle key={b.lineId} b={b} scanned={scannedCode === b.code} contractorId={forContractor} onDone={saved} onError={setError} />
              ) : (
                <BundleRow key={`${b.code}-${b.step}`} b={b} />
              ),
            )}
            {!work.coming.rolls.length && !work.coming.bundles.length && <Nothing text="Nothing on its way to you." />}
          </Section>

          <Section icon={PackageCheck} title="With me" count={work.withMe.rolls.length + work.withMe.bundles.length}>
            {work.withMe.rolls.map((r) => (
              <Card key={r.id} href={stickerPage(r.code)} old={r.old}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-primary font-mono font-semibold">{r.code}</span>
                  <span className="text-foreground text-lg font-bold">
                    {qty(r.qty)} <span className="text-muted-foreground text-sm font-normal">{r.unit}</span>
                  </span>
                </div>
                <p className="text-foreground truncate text-sm">{r.item}</p>
                <p className="text-muted-foreground text-xs">
                  {r.order ? `${r.order.moNumber} · ` : ''}
                  {r.onItsWayTo ? `handed on to ${r.onItsWayTo}, not yet counted in` : `with you ${held(r.days)}`}
                  {r.lot ? ` · lot ${r.lot}` : ''}
                </p>
              </Card>
            ))}
            {work.withMe.bundles.map((b) =>
              b.bucket === 'WIP' && b.order ? (
                <WorkBundle key={`${b.code}-${b.stepId}`} b={b} scanned={scannedCode === b.code} contractorId={forContractor} loss={loss} onDone={saved} onError={setError} />
              ) : (
                <BundleRow key={`${b.code}-${b.step}-${b.where}`} b={b} />
              ),
            )}
            {!work.withMe.rolls.length && !work.withMe.bundles.length && <Nothing text="You hold nothing now." />}
          </Section>

          <Section icon={Clock} title="Done today" count={work.doneToday.length}>
            {work.doneToday.map((e) => (
              <div key={e.id} className="border-border flex items-baseline justify-between gap-2 border-b py-2 text-sm last:border-b-0">
                <span className="text-foreground">
                  {EVENT_WORDS[e.type] ?? e.type} {e.step ? `at ${e.step}` : ''} · <span className="text-muted-foreground">{e.order}</span>
                  {e.planned && <span className="badge-warning ml-1" title="Put down to you as the planned contractor for that step; nobody named you">planned, not confirmed</span>}
                </span>
                <span className="text-muted-foreground whitespace-nowrap text-xs">
                  {e.pieces ? `${e.pieces} pcs · ` : ''}
                  {time(e.at)}
                </span>
              </div>
            ))}
            {!work.doneToday.length && <Nothing text="Nothing recorded for you today yet." />}
          </Section>
          {empty && <p className="text-muted-foreground text-center text-sm">When rolls or bundles are given to you, they show here.</p>}
          <p className="text-muted-foreground text-center text-xs">Marked old: with you longer than {work.oldAfterDays} days.</p>
        </>
      )}
      {loading && !work && !pick && (
        <p className="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm">
          <Loader2 size={16} className="animate-spin" /> Loading your work…
        </p>
      )}
    </div>
  )
}

function Section({ icon: Icon, title, count, children }: { icon: typeof Truck; title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="glass-card space-y-2 p-4">
      <h2 className="text-foreground flex items-center gap-2 text-base font-semibold">
        <Icon size={17} className="text-primary" /> {title}
        {count > 0 && <span className="badge-info">{count}</span>}
      </h2>
      {children}
    </section>
  )
}

function Nothing({ text }: { text: string }) {
  return <p className="text-muted-foreground text-sm">{text}</p>
}

function Card({ href, old, children }: { href: string; old?: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} className={`border-border hover:border-primary/50 block rounded-lg border p-3 transition-colors ${old ? 'border-amber-500/50' : ''}`}>
      {children}
      {old && <span className="badge-warning mt-1 inline-flex">Old</span>}
    </Link>
  )
}

function BundleRow({ b }: { b: Bundle }) {
  return (
    <Card href={stickerPage(b.code)} old={b.old}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-primary font-mono text-sm font-semibold">{b.code}</span>
        <span className="text-foreground text-lg font-bold">
          {b.pieces} <span className="text-muted-foreground text-sm font-normal">pcs</span>
        </span>
      </div>
      <p className="text-foreground truncate text-sm">
        {b.style ?? ''}
        {b.size ? ` · size ${b.size}` : ''}
      </p>
      <p className="text-muted-foreground text-xs">
        {b.where}
        {b.days !== null ? ` · ${held(b.days)}` : ''}
      </p>
    </Card>
  )
}

/** A bundle on its way to their step: counted in here, as sent or with what they count (S5). */
function CountInBundle({
  b,
  scanned,
  contractorId,
  onDone,
  onError,
}: {
  b: Bundle
  scanned: boolean
  contractorId: string | undefined
  onDone: (message: string, kept?: boolean) => void
  onError: (message: string) => void
}) {
  const [counted, setCounted] = useState(String(b.pieces))
  const [busy, setBusy] = useState(false)
  const [kept, setKept] = useState(false)
  const [clientKey] = useState(newRequestId)
  const n = Number(counted)
  const save = async () => {
    setBusy(true)
    try {
      const out = await sendOrKeep<{ message: string }>({
        id: clientKey,
        url: `/production/transfers/${b.transferId}/receive`,
        body: { lines: [{ lineId: b.lineId, qty: n }], clientKey, contractorId, scanned, capturedAt: new Date().toISOString() },
        label: `Count-in of ${b.code}: ${n} pcs`,
      })
      if (out.kept) setKept(true)
      onDone(out.kept ? `${b.code}: $Saved on this phone: it goes when the signal is back.` : out.res.message, out.kept)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not count it in.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`space-y-2 rounded-lg border p-3 ${scanned ? 'border-primary' : 'border-amber-500/40'}`} data-my-bundle={b.code}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-primary font-mono text-sm font-semibold">{b.code}</span>
        <span className="text-muted-foreground text-xs">{b.since ? `sent ${when(b.since)}` : ''}</span>
      </div>
      <p className="text-foreground truncate text-sm">
        {b.style ?? ''}
        {b.size ? ` · size ${b.size}` : ''} · {b.pieces} pcs to {b.step}
      </p>
      <p className="text-muted-foreground text-xs">
        {b.order ? `${b.order.moNumber} · ` : ''}
        {b.transferNumber}
        {scanned ? ' · scanned' : ''}
      </p>
      <div className="flex items-end gap-2">
        <div className="w-32">
          <label className="form-label">Counted (pcs)</label>
          <StepInput className="form-input min-h-[44px] text-lg font-semibold" value={counted} onValueChange={setCounted} aria-label={`${b.code} counted`} />
        </div>
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || kept || counted === '' || !(n >= 0)} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Count in
        </button>
      </div>
      {kept && <p className="warn-text text-xs" data-kept-save>Saved on this phone: waiting for the signal.</p>}
      {counted !== '' && n < b.pieces && <p className="text-muted-foreground text-xs">{b.pieces - n} still to come on {b.transferNumber}.</p>}
      {counted !== '' && n > b.pieces && <p className="warn-text text-xs">{n - b.pieces} more than was sent: taken off the sender&apos;s count, not yours.</p>}
    </div>
  )
}

/** A bundle in hand at their step: work recorded here, done or damaged (passed or failed at a check), with why (§4.4). */
function WorkBundle({
  b,
  scanned,
  contractorId,
  loss,
  onDone,
  onError,
}: {
  b: Bundle
  scanned: boolean
  contractorId: string | undefined
  loss: LossReasons
  onDone: (message: string, kept?: boolean) => void
  onError: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const showing = open || scanned
  const [done, setDone] = useState(String(b.pieces))
  const [bad, setBad] = useState('')
  const [why, setWhy] = useState('')
  const [note, setNote] = useState('')
  const [fieldValues, setFieldValues] = useState<FieldValues>({})
  const [busy, setBusy] = useState(false)
  const [kept, setKept] = useState(false)
  const [clientKey] = useState(newRequestId)
  const d = Number(done) || 0
  const x = Number(bad) || 0
  const fields = b.fields ?? []
  const badWord = b.check ? 'failed' : 'damaged'
  const problem =
    d + x <= 0
      ? 'Enter the pieces worked on.'
      : d + x > b.pieces
        ? `Only ${b.pieces} are in hand.`
        : x > 0 && loss.required && !why
          ? `Say why the ${x} ${x === 1 ? 'piece' : 'pieces'} ${b.check ? 'failed' : x === 1 ? 'is damaged' : 'are damaged'}.`
          : x > 0 && !loss.required && note.trim().length < 3
            ? `Say what was wrong with the ${badWord} pieces.`
            : fieldProblem(fields, fieldValues, d > 0)
  const save = async () => {
    if (problem) return
    setBusy(true)
    try {
      const body = {
        lines: [
          {
            bundleId: b.bundleId,
            done: d,
            ...(b.check ? { rejected: x, rejectedReasonId: x ? why || null : null } : { damaged: x, damagedReasonId: x ? why || null : null }),
          },
        ],
        reason: note.trim() || null,
        data: fieldData(fields, fieldValues),
        clientKey,
        contractorId,
        scanned,
        capturedAt: new Date().toISOString(),
      }
      const out = await sendOrKeep<{ message: string }>({
        id: clientKey,
        url: `/production/orders/${b.order!.id}/steps/${b.stepId}/work`,
        body,
        label: `Work on ${b.code}: ${d} ${b.check ? 'passed' : 'done'}${x ? `, ${x} ${badWord}` : ''}`,
      })
      if (out.kept) setKept(true)
      onDone(out.kept ? `${b.code}: Saved on this phone: it goes when the signal is back.` : out.res.message, out.kept)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not record the work.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`space-y-2 rounded-lg border p-3 ${scanned ? 'border-primary' : b.old ? 'border-amber-500/50' : 'border-border'}`} data-my-bundle={b.code}>
      <div className="flex items-baseline justify-between gap-2">
        <Link href={stickerPage(b.code)} className="text-primary font-mono text-sm font-semibold hover:underline">
          {b.code}
        </Link>
        <span className="text-foreground text-lg font-bold">
          {b.pieces} <span className="text-muted-foreground text-sm font-normal">pcs</span>
        </span>
      </div>
      <p className="text-foreground truncate text-sm">
        {b.style ?? ''}
        {b.size ? ` · size ${b.size}` : ''}
      </p>
      <p className="text-muted-foreground text-xs">
        {b.where}
        {b.days !== null ? ` · ${held(b.days)}` : ''}
        {b.old ? ' · old' : ''}
      </p>
      {!showing ? (
        <button type="button" className="btn-secondary min-h-[44px] w-full justify-center" onClick={() => setOpen(true)}>
          <Hammer size={16} /> Record work
        </button>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="form-label">{b.check ? 'Passed' : 'Done'}</span>
              <StepInput className="form-input min-h-[44px] text-lg font-semibold" value={done} max={b.pieces} onValueChange={setDone} aria-label={`${b.code} ${b.check ? 'passed' : 'done'}`} />
            </label>
            <label className="block">
              <span className="form-label warn-text">{b.check ? 'Failed' : 'Damaged'}</span>
              <StepInput className="form-input min-h-[44px] text-lg font-semibold" value={bad} max={b.pieces} placeholder="0" onValueChange={setBad} aria-label={`${b.code} ${badWord}`} />
            </label>
          </div>
          {x > 0 && loss.reasons.length > 0 && (
            <label className="block">
              <span className="form-label">Why {badWord}</span>
              <ReasonPick reasons={loss.reasons} value={why} onChange={setWhy} label={`${b.code} ${badWord}: why`} missing={loss.required && !why} />
            </label>
          )}
          {x > 0 && (
            <label className="block">
              <span className="form-label">{loss.required ? 'A note (optional)' : 'What was wrong'}</span>
              <input className="form-input min-h-[44px]" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-label={`${b.code} what was wrong`} />
            </label>
          )}
          {fields.length > 0 && (
            <ProcessFieldsForm fields={fields} values={fieldValues} onChange={(k, v) => setFieldValues((f) => ({ ...f, [k]: v }))} requireFilled={d > 0} phone idPrefix={`mw-${b.code}`} />
          )}
          {problem && d + x > 0 && <p className="warn-text text-xs">{problem}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn-primary min-h-[44px] flex-1 justify-center" disabled={busy || kept || !!problem} onClick={() => void save()}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : <Hammer size={16} />} Record {d + x ? `${d + x} pcs` : ''}
            </button>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </button>
          </div>
          {kept ? (
            <p className="warn-text text-xs" data-kept-save>Saved on this phone: waiting for the signal.</p>
          ) : (
            <p className="text-muted-foreground text-[11px]">{b.pieces - d - x > 0 ? `${b.pieces - d - x} stay in hand.` : 'All of it recorded.'}</p>
          )}
        </div>
      )}
    </div>
  )
}

/** A roll on its way to them: counted in here, as sent or with what they find (R4). */
function CountInRoll({ r, onDone, onError }: { r: Roll; onDone: (message: string, kept?: boolean) => void; onError: (message: string) => void }) {
  const [counted, setCounted] = useState(String(r.qty))
  const [busy, setBusy] = useState(false)
  const [kept, setKept] = useState(false)
  const [requestId] = useState(newRequestId)
  const n = Number(counted)
  const diff = Math.round((n - r.qty) * 1000) / 1000
  const save = async () => {
    setBusy(true)
    try {
      const out = await sendOrKeep<{ message: string }>({
        id: requestId,
        url: `/packages/handovers/${r.handoverId}/count-in`,
        body: { receivedQty: n, scanned: false, requestId },
        label: `Count-in of ${r.code}: ${qty(n)} ${r.unit}`,
      })
      if (out.kept) setKept(true)
      onDone(out.kept ? `${r.code}: Saved on this phone: it goes when the signal is back.` : out.res.message, out.kept)
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Could not count it in.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="border-border space-y-2 rounded-lg border border-amber-500/40 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-primary font-mono font-semibold">{r.code}</span>
        <span className="text-muted-foreground text-xs">{r.sentAt ? `sent ${when(r.sentAt)}` : ''}</span>
      </div>
      <p className="text-foreground truncate text-sm">
        {r.item} · {qty(r.qty)} {r.unit} from {r.from}
      </p>
      {r.order && <p className="text-muted-foreground text-xs">For {r.order.moNumber}</p>}
      <div className="flex items-end gap-2">
        <div className="w-36">
          <label className="form-label">Counted ({r.unit})</label>
          <StepInput className="form-input min-h-[44px] text-lg font-semibold" value={counted} onValueChange={setCounted} decimals aria-label={`${r.code} counted`} />
        </div>
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || kept || counted === '' || !(n >= 0)} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Count in
        </button>
      </div>
      {kept && <p className="warn-text text-xs" data-kept-save>Saved on this phone: waiting for the signal.</p>}
      {counted !== '' && diff !== 0 && (
        <p className="warn-text text-xs">
          {qty(Math.abs(diff))} {r.unit} {diff < 0 ? 'short' : 'over'}: it is put against the sender, not you.
        </p>
      )}
    </div>
  )
}
