'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertTriangle, CheckCircle2, Clock, HardHat, Loader2, PackageCheck, RefreshCw, ScanLine, Truck } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { codeFromScan, stickerPage } from '@/lib/stickerLink'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'

/*
 * My Work (docs/16 §8.3): a contractor's home on a phone. What is on its way
 * to them, with Count in on each roll; what they hold, by order, with the days
 * held; and what they did today. A scan box at the top opens any sticker of
 * theirs. On the production floor's own login it shows any contractor's, picked
 * from the list (R37).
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
  code: string
  pieces: number
  size: string | null
  style: string | null
  order: Order
  step: string
  where: string
  since: string | null
  days: number | null
  old: boolean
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
  const [scan, setScan] = useState('')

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

  const open = () => {
    const code = codeFromScan(scan)
    if (code) router.push(stickerPage(code))
  }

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

      <div className="flex gap-2">
        <input
          className="form-input min-h-[48px] flex-1 font-mono"
          value={scan}
          onChange={(e) => setScan(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              open()
            }
          }}
          placeholder="Scan or type a sticker"
          aria-label="Scan a sticker"
        />
        <button type="button" className="btn-primary min-h-[48px]" onClick={open} disabled={!scan.trim()}>
          <ScanLine size={16} /> Open
        </button>
      </div>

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

      {work && (
        <>
          <Section icon={Truck} title="Coming to me" count={work.coming.rolls.length + work.coming.bundles.length}>
            {work.coming.rolls.map((r) => (
              <CountInRoll
                key={r.id}
                r={r}
                onDone={(message) => {
                  setNotice(message)
                  void load()
                }}
                onError={setError}
              />
            ))}
            {work.coming.bundles.map((b) => (
              <BundleRow key={`${b.code}-${b.step}`} b={b} />
            ))}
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
            {work.withMe.bundles.map((b) => (
              <BundleRow key={`${b.code}-${b.step}-${b.where}`} b={b} />
            ))}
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

/** A roll on its way to them: counted in here, as sent or with what they find (R4). */
function CountInRoll({ r, onDone, onError }: { r: Roll; onDone: (message: string) => void; onError: (message: string) => void }) {
  const [counted, setCounted] = useState(String(r.qty))
  const [busy, setBusy] = useState(false)
  const [requestId] = useState(newRequestId)
  const n = Number(counted)
  const diff = Math.round((n - r.qty) * 1000) / 1000
  const save = async () => {
    setBusy(true)
    try {
      const res = await api.post<{ message: string }>(`/packages/handovers/${r.handoverId}/count-in`, { receivedQty: n, scanned: false, requestId })
      onDone(res.message)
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
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || counted === '' || !(n >= 0)} onClick={() => void save()}>
          {busy ? <Loader2 size={16} className="animate-spin" /> : <PackageCheck size={16} />} Count in
        </button>
      </div>
      {counted !== '' && diff !== 0 && (
        <p className="warn-text text-xs">
          {qty(Math.abs(diff))} {r.unit} {diff < 0 ? 'short' : 'over'}: it is put against the sender, not you.
        </p>
      )}
    </div>
  )
}
