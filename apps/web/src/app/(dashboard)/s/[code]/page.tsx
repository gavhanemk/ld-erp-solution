'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Lock, MapPin, PackageCheck, Printer, RefreshCw, Route, ScanLine } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Lineage } from '@/components/sticker/Lineage'
import { StickerHistory } from '@/components/sticker/StickerHistory'
import { BundleFacts } from '@/components/sticker/BundleFacts'
import { TransferFacts } from '@/components/sticker/TransferFacts'
import { KIND_WORD, PRINT_PAGE, TONE_BADGE, type Sticker } from '@/components/sticker/stickerTypes'
import { isContractorLogin } from '@/lib/contractorLogin'
import { PackageCard } from '@/components/packages/PackageCard'
import type { PackageDetail } from '@/components/packages/packageTypes'

const when = (d: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : null
const amount = (n: number) => Number(n.toFixed(3)).toLocaleString('en-IN')

/**
 * The sticker page (R29, docs/16 Phase 1): what one scan opens, phone first.
 * What it is, how much is left, who has it and since when, the order it is
 * for, where it came from, where it went, and its history. Opened from a
 * sticker's QR (<address>/s/<code>), from the scan screen, or from a link.
 * A roll or box in the store opens on its own card instead, issue first —
 * the same card Stickers & Scan shows — with where it came from and went below.
 */
export default function StickerPage() {
  const params = useParams<{ code: string }>()
  const code = decodeURIComponent(params.code ?? '')
  const [s, setS] = useState<Sticker | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'forbidden' | 'error'>('loading')
  const [message, setMessage] = useState('')
  // A roll or box in the store, opened on its own card (19 Dec 2026, the owner: a
  // sticker scanned to issue opens straight onto issuing it, not one tap away).
  const [pkg, setPkg] = useState<PackageDetail | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const load = useCallback(async () => {
    setState('loading')
    try {
      const r = await api.get<{ data: Sticker }>(`/scan/${encodeURIComponent(code)}`)
      // The card needs the store's own view of the package; without it (another
      // role's screen), the page below still says what it is and links to it.
      const card =
        r.data.kind === 'PACKAGE' && r.data.status === 'In store' && !isContractorLogin()
          ? await api.get<{ data: PackageDetail }>(`/packages/scan/${encodeURIComponent(r.data.code)}`).then((p) => p.data).catch(() => null)
          : null
      setPkg(card)
      setS(r.data)
      setState('ready')
    } catch (err) {
      const e = err instanceof ApiError ? err : null
      setMessage(e?.message ?? 'Could not look that up. Is the API running?')
      setState(e?.status === 404 ? 'missing' : e?.status === 403 ? 'forbidden' : 'error')
    }
  }, [code])

  useEffect(() => {
    void load()
  }, [load])

  const scanAnother = (
    <Link href="/inventory/scan" className="btn-ghost min-h-[44px]">
      <ScanLine size={15} /> Scan another
    </Link>
  )

  if (state === 'loading') {
    return (
      <div className="mx-auto max-w-3xl">
        <div className="glass-card flex items-center gap-2 p-6 text-sm text-muted-foreground">
          <Loader2 size={16} className="animate-spin" /> Looking up <span className="font-mono">{code}</span>…
        </div>
      </div>
    )
  }

  if (state !== 'ready' || !s) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="page-header">
          <div className="min-w-0">
            <h1 className="page-title break-words font-mono">{code}</h1>
            <p className="page-subtitle">{state === 'missing' ? 'Not on file' : state === 'forbidden' ? 'Not open to your role' : 'Could not be opened'}</p>
          </div>
          {scanAnother}
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-500/5 p-4 text-red-400" role="alert">
          {state === 'forbidden' ? <Lock size={20} className="mt-0.5 shrink-0" /> : <AlertTriangle size={20} className="mt-0.5 shrink-0" />}
          <div className="space-y-2">
            <p className="text-sm">{message}</p>
            {state === 'error' && (
              <button type="button" className="btn-secondary min-h-[44px]" onClick={() => void load()}>
                <RefreshCw size={15} /> Try again
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const print = s.printable ? PRINT_PAGE[s.kind] : undefined
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="page-header">
        <div className="min-w-0">
          <h1 className="page-title break-words font-mono">{s.code}</h1>
          <p className="page-subtitle">
            {KIND_WORD[s.kind]} · {s.title}
          </p>
        </div>
        {scanAnother}
      </div>

      {pkg && (
        <>
          {done && (
            <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-emerald-600" role="status">
              <CheckCircle2 size={20} className="mt-0.5 shrink-0" />
              <p className="text-base font-medium">{done}</p>
            </div>
          )}
          <PackageCard key={pkg.id} pkg={pkg} onChange={setPkg} onDone={setDone} />
          {s.trace && (
            <div className="flex justify-end">
              <Link href={`/inventory/trace?${s.trace}`} className="btn-ghost min-h-[44px]">
                <Route size={15} /> Track &amp; trace
              </Link>
            </div>
          )}
        </>
      )}

      {!pkg && (
      <section className="glass-card space-y-4 p-4" aria-label="What it is now">
        <div className="flex flex-wrap items-center gap-2">
          <span className="badge-info">{KIND_WORD[s.kind]}</span>
          <span className={TONE_BADGE[s.tone]}>{s.status}</span>
          {s.details.map((d) => (
            <span key={d} className="badge-neutral">
              {d}
            </span>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {s.left && (
            <div>
              <p className="text-xs text-muted-foreground">Left</p>
              <p className="text-2xl font-bold text-foreground">
                {amount(s.left.qty)} <span className="text-sm font-normal text-muted-foreground">{s.left.unit}</span>
              </p>
            </div>
          )}
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Where it is</p>
            {s.holder ? (
              <p className="flex items-start gap-1.5 text-sm">
                <MapPin size={14} className="mt-0.5 shrink-0 text-primary" />
                <span>
                  {s.holder.name}
                  {s.holder.since && <span className="text-muted-foreground"> · since {when(s.holder.since)}</span>}
                </span>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Not held anywhere now</p>
            )}
          </div>
          {s.order && (
            <div>
              <p className="text-xs text-muted-foreground">For order</p>
              <Link href={`/inventory/trace?${s.order.kind}=${s.order.id}`} className="teal-ink font-mono text-sm">
                {s.order.number}
              </Link>
            </div>
          )}
        </div>

        {/* A contractor's own login works from My Work: count in there; the office's screens are not theirs (docs/16 R36). */}
        {isContractorLogin() ? (
          <div className="flex flex-wrap gap-2">
            <Link href="/my-work" className="btn-primary min-h-[44px]">
              <PackageCheck size={15} /> {s.status === 'In transit' ? 'Count it in on My Work' : 'Back to My Work'}
            </Link>
          </div>
        ) : (
        <div className="flex flex-wrap gap-2">
          {/* A roll or package is worked on its card in Stickers & Scan: count in, return, issue (docs/16 Phase 2). */}
          {s.kind === 'PACKAGE' && (
            <Link href={`/inventory/scan?code=${encodeURIComponent(s.code)}`} className="btn-primary min-h-[44px]">
              <PackageCheck size={15} />{' '}
              {s.status === 'In transit' ? 'Count it in' : s.status === 'On the floor' ? 'Return, hand on or declare waste' : s.status === 'In store' ? 'Issue, move or split' : 'Open its card'}
            </Link>
          )}
          {s.trace && (
            <Link href={`/inventory/trace?${s.trace}`} className="btn-secondary min-h-[44px]">
              <Route size={15} /> Track &amp; trace
            </Link>
          )}
          {s.screen &&
            (s.screen.startsWith('/print/') ? (
              <a href={s.screen} target="_blank" rel="noreferrer" className="btn-secondary min-h-[44px]">
                <Printer size={15} /> Print the {s.title.toLowerCase()}
              </a>
            ) : (
              <Link href={s.screen} className="btn-secondary min-h-[44px]">
                <ExternalLink size={15} /> Open the {s.title.toLowerCase()} screen
              </Link>
            ))}
          {print && (
            <a href={print(s.id)} target="_blank" rel="noreferrer" className="btn-ghost min-h-[44px]">
              <Printer size={15} /> Print its sticker again
            </a>
          )}
        </div>
        )}
      </section>
      )}

      {s.bundle && <BundleFacts b={s.bundle} />}
      {/* A transfer card or challan from its QR: what went, and the outside unit's acknowledgement (Step 2). */}
      {s.kind === 'DOCUMENT' && s.title === 'Transfer card' && !isContractorLogin() && <TransferFacts id={s.id} />}

      {s.traceKind && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Lineage key={`up-${s.code}`} code={s.code} dir="up" first={s.cameFrom} />
          <Lineage key={`down-${s.code}`} code={s.code} dir="down" first={s.wentTo} />
        </div>
      )}

      <StickerHistory s={s} />
    </div>
  )
}
