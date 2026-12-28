'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Briefcase, CheckCircle2, ChevronDown, Clock, Hammer, HardHat, History, Loader2, PackageCheck, RefreshCw, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, newRequestId } from '@/lib/utils'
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
/** One thing they did on the floor: received, worked, sent on, packed… */
interface Done {
  id: string
  type: string
  at: string
  recordedAt?: string
  step: string | null
  order: string
  moId?: string
  transferNumber?: string | null
  pieces: number
  scanned: boolean
  planned?: boolean
}
interface Work {
  contractor: { id: string; code: string; name: string } | null
  oldAfterDays: number
  coming: { rolls: Roll[]; bundles: Bundle[] }
  withMe: { rolls: Roll[]; bundles: Bundle[] }
  doneToday: Done[]
  /** The last 30 days, newest first (28 Dec 2026). */
  done?: Done[]
  own: boolean
}

const EVENT_WORDS: Record<string, string> = {
  CUT: 'Cut',
  DISPATCH: 'Sent on',
  RECEIVE: 'Received',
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
/** "Work done at Stitching", "Received at Stitching", "Sent to Kaj Button": a sent event names the stage it went to. */
const workWords = (e: Done) => {
  const w = EVENT_WORDS[e.type] ?? e.type
  if (!e.step) return w
  return e.type === 'DISPATCH' ? `Sent to ${e.step}` : `${w} at ${e.step}`
}
const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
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
    <div className="space-y-4">
      {/* ── Title ── */}
      <div className="flex items-center gap-4">
        <span className="bg-primary/10 text-primary border-primary/20 flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border sm:h-14 sm:w-14">
          <Briefcase size={24} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-foreground text-xl font-semibold tracking-tight sm:text-2xl">My Work</h1>
          <p className="text-muted-foreground text-sm sm:truncate">What is coming to you, what you hold, and the work you have done</p>
        </div>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={() => void load()} disabled={loading} title="Load again" aria-label="Load again">
          {loading ? <Loader2 size={18} className="animate-spin" /> : <RefreshCw size={18} />}
        </button>
      </div>

      {/* ── Whose work, and the scan box ── */}
      <section className="glass-card flex flex-col gap-4 p-4 sm:p-5 md:flex-row md:items-center">
        <div className="flex min-w-0 items-center gap-4 md:w-[46%]">
          <span className="bg-primary/10 text-primary flex h-12 w-12 shrink-0 items-center justify-center rounded-full sm:h-14 sm:w-14">
            <HardHat size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-foreground mb-1 text-base font-semibold">Contractor</p>
            {/* The production floor looks at a contractor's work for them (R37); a contractor's own login is theirs. */}
            {pick || (work && !work.own) ? (
              <>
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
              </>
            ) : (
              <p className="text-foreground truncate text-sm">{work?.contractor ? `${work.contractor.code} ${work.contractor.name}` : '—'}</p>
            )}
          </div>
        </div>
        <span className="bg-border hidden h-14 w-px shrink-0 md:block" aria-hidden />
        {/* The camera button on a phone (docs/16 §6, §8.1); a scanner or typing anywhere. */}
        <div className="min-w-0 flex-1">
          <Scanner compact onCode={onScan} autoFocus={false} placeholder="Scan or type a sticker" ariaLabel="Scan a sticker" submitLabel="Open" />
        </div>
      </section>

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
          <Panel icon={Truck} title="Coming to me" subtitle="Rolls and bundles on their way to you — count them in" count={work.coming.rolls.length + work.coming.bundles.length}>
            {work.coming.rolls.map((r) => (
              <CountInRoll key={r.id} r={r} onDone={saved} onError={setError} />
            ))}
            {work.coming.bundles.map((b) =>
              b.lineId ? (
                <CountInBundle key={b.lineId} b={b} scanned={scannedCode === b.code} contractorId={forContractor} onDone={saved} onError={setError} />
              ) : (
                <BundleRow key={`${b.code}-${b.step}`} b={b} />
              ),
            )}
            {!work.coming.rolls.length && !work.coming.bundles.length && <Nothing text="Nothing on its way to you." />}
          </Panel>

          <Panel icon={PackageCheck} title="With me" subtitle="What you hold now — record the work on it" count={work.withMe.rolls.length + work.withMe.bundles.length}>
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
            {[...work.withMe.bundles].sort((x, y) => (x.order?.moNumber ?? '').localeCompare(y.order?.moNumber ?? '') || x.code.localeCompare(y.code, undefined, { numeric: true })).map((b) =>
              b.bucket === 'WIP' && b.order ? (
                <WorkBundle key={`${b.code}-${b.stepId}`} b={b} scanned={scannedCode === b.code} contractorId={forContractor} loss={loss} onDone={saved} onError={setError} />
              ) : (
                <BundleRow key={`${b.code}-${b.step}-${b.where}`} b={b} />
              ),
            )}
            {!work.withMe.rolls.length && !work.withMe.bundles.length && <Nothing text="You hold nothing now." />}
          </Panel>

          <Panel icon={Clock} title="Done today" subtitle="What you recorded today" count={work.doneToday.length} list>
            {work.doneToday.map((e) => (
              <div key={e.id} className="border-border flex items-baseline justify-between gap-3 border-b py-2.5 text-sm last:border-b-0">
                <span className="text-foreground min-w-0">
                  <span className="font-medium">{workWords(e)}</span> · <span className="text-muted-foreground">{e.order}</span>
                  {e.planned && <span className="badge-warning ml-1.5" title="Put down to you as the planned contractor for that step; nobody named you">planned, not confirmed</span>}
                </span>
                <span className="text-muted-foreground whitespace-nowrap text-xs tabular-nums">
                  {e.pieces ? `${qty(e.pieces)} pcs · ` : ''}
                  {time(e.recordedAt ?? e.at)}
                </span>
              </div>
            ))}
            {!work.doneToday.length && <Nothing text="Nothing recorded for you today yet." />}
          </Panel>

          <CompletedWork done={work.done ?? work.doneToday} />

          <p className="text-muted-foreground text-center text-xs">
            {empty ? 'When rolls or bundles are given to you, they show here. ' : ''}Marked old: with you longer than {work.oldAfterDays} days.
          </p>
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

/**
 * One of the three: its icon, title and what it holds, the count, and its list opened under it (open by itself while
 * it holds something). `list` lays its items one under another, not as cards side by side.
 */
function Panel({
  icon: Icon,
  title,
  subtitle,
  count,
  list = false,
  children,
}: {
  icon: typeof Truck
  title: string
  subtitle: string
  count: number
  list?: boolean
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(count > 0)
  useEffect(() => setOpen(count > 0), [count])
  return (
    <section className="glass-card overflow-hidden" data-my-panel={title}>
      <button type="button" className="hover:bg-secondary/20 flex w-full items-center gap-4 px-4 py-4 text-left transition-colors sm:px-5" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="bg-primary/10 text-primary flex h-11 w-11 shrink-0 items-center justify-center rounded-full sm:h-12 sm:w-12">
          <Icon size={22} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-foreground block text-base font-semibold sm:text-lg">{title}</span>
          <span className="text-muted-foreground block text-sm sm:truncate">{subtitle}</span>
        </span>
        <span className={cn('rounded-full px-4 py-1.5 text-lg font-semibold tabular-nums', count > 0 ? 'bg-primary/10 text-primary' : 'bg-secondary text-muted-foreground')}>{count}</span>
        <ChevronDown size={18} className={cn('text-muted-foreground shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className={cn('border-border border-t px-4 py-3 sm:px-5', list ? '' : 'grid gap-3 lg:grid-cols-2')}>{children}</div>}
    </section>
  )
}

/** Completed work (28 Dec 2026, the owner): every thing they did on the floor, newest first, for tracking. */
function CompletedWork({ done }: { done: Done[] }) {
  const [range, setRange] = useState<'today' | '7' | '30'>('30')
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  if (range !== 'today') from.setDate(from.getDate() - (Number(range) - 1))
  const rows = done.filter((e) => new Date(e.at) >= from)
  const pieces = rows.reduce((t, e) => t + (e.type === 'PROCESS' ? e.pieces : 0), 0)
  return (
    <section className="glass-card overflow-hidden" data-completed-work>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
        <div className="flex items-center gap-2.5">
          <History size={18} className="text-primary" />
          <div>
            <h2 className="text-foreground text-base font-semibold">Completed work</h2>
            <p className="text-muted-foreground text-xs">
              {rows.length} {rows.length === 1 ? 'entry' : 'entries'}
              {pieces ? ` · ${qty(pieces)} pcs worked` : ''}
            </p>
          </div>
        </div>
        <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="tablist" aria-label="Period">
          {(
            [
              ['today', 'Today'],
              ['7', '7 days'],
              ['30', '30 days'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={range === key}
              onClick={() => setRange(key)}
              className={cn('rounded-md px-3 py-1 text-xs', range === key ? 'bg-card text-foreground font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {!rows.length ? (
        <p className="border-border text-muted-foreground border-t px-5 py-6 text-center text-sm">Nothing recorded for you in this period.</p>
      ) : (
        <>
          <div className="border-border hidden overflow-x-auto border-t md:block">
            <table className="w-full text-sm">
              <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
                <tr>
                  <th className="px-5 py-2.5 text-left font-semibold">Date &amp; time</th>
                  <th className="px-5 py-2.5 text-left font-semibold">Work</th>
                  <th className="px-5 py-2.5 text-left font-semibold">Order</th>
                  <th className="px-5 py-2.5 text-left font-semibold">Card</th>
                  <th className="px-5 py-2.5 text-right font-semibold">Pieces</th>
                  <th className="px-5 py-2.5 text-left font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-border hover:bg-secondary/20 border-t">
                    <td className="text-muted-foreground whitespace-nowrap px-5 py-2.5 tabular-nums">
                      {day(e.at)}, {time(e.recordedAt ?? e.at)}
                    </td>
                    <td className="text-foreground px-5 py-2.5 font-medium">
                      {workWords(e)}
                      {e.planned && <span className="badge-warning ml-1.5" title="Put down to you as the planned contractor for that step; nobody named you">planned, not confirmed</span>}
                    </td>
                    <td className="text-foreground px-5 py-2.5 font-mono text-xs">{e.order}</td>
                    <td className="text-muted-foreground px-5 py-2.5 font-mono text-xs">{e.transferNumber ?? '—'}</td>
                    <td className="text-foreground px-5 py-2.5 text-right tabular-nums">{e.pieces ? qty(e.pieces) : '—'}</td>
                    <td className="px-5 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-sm">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden /> Completed
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* On a phone: one line an entry. */}
          <ul className="divide-border border-border divide-y border-t md:hidden">
            {rows.map((e) => (
              <li key={e.id} className="px-4 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-foreground text-sm font-medium">{workWords(e)}</span>
                  <span className="text-foreground text-sm tabular-nums">{e.pieces ? `${qty(e.pieces)} pcs` : ''}</span>
                </div>
                <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
                  <span>
                    {day(e.at)}, {time(e.recordedAt ?? e.at)}
                  </span>
                  <span>· {e.order}</span>
                  <span className="inline-flex items-center gap-1">
                    · <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden /> Completed
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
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
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Receive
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
  const badWord = b.check ? 'rejected' : 'damaged'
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
              <span className="form-label">{b.check ? 'Good' : 'Done'}</span>
              <StepInput className="form-input min-h-[44px] text-lg font-semibold" value={done} max={b.pieces} onValueChange={setDone} aria-label={`${b.code} ${b.check ? 'good' : 'done'}`} />
            </label>
            <label className="block">
              <span className="form-label warn-text">{b.check ? 'Rejected' : 'Damaged'}</span>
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
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Receive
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
