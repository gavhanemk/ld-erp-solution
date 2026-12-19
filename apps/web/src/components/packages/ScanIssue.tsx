'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, Printer, ScanLine } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { itemShade, type ShadeFields } from '@/lib/items'
import { isMobileIssueLink } from '@/lib/stickerLink'
import { StepInput } from '@/components/ui/StepInput'
import { Scanner } from './Scanner'
import { FifoOverride, isFifoStop } from './FifoOverride'
import { Fact } from './PackageCard'
import { STATUS, packCount, printLabels, qtyText, type PackageDetail } from './packageTypes'

type Waiting = PackageDetail['requisitions'][number]

/** An item in a sentence, with its design and colour: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (i: { name: string } & ShadeFields) => (itemShade(i) ? `${i.name} (${itemShade(i)})` : i.name)

interface Issued {
  id: string
  code: string
  item: string
  /** Its design and colour, when it is a fabric or thread. */
  shade: string
  qty: number
  /** What is left on the same sticker: nought when the whole of it went. */
  left: number
  /** Only for an issue made before part of a roll kept its sticker: the new sticker for what was left. */
  newSticker: { id: string; code: string } | null
  unit: string
  /** "roll", "box": what it was. */
  kind: string
  lot: string | null
  store: string
  /** Who it went to: the department, or the requisition when it names none. */
  to: string
}

/**
 * Issuing an approved requisition by scanning its stickers: scan one, say how
 * much of it goes, press Issue — the store's stock comes down there and then.
 * Scan the next one straight after. A packet only partly issued keeps its
 * sticker, and what is left stays on it: 50, then 40, then 35. An older
 * packet of the same item still on the rack goes first (FIFO), unless the
 * store manager lets this one go, with a reason.
 *
 * Usually for one requisition (`mrId`), from its own Process window. The bulk
 * issue screen hands it several at once (`mrs`) instead: a scan is matched
 * against whichever of them still wants the item, asking which one only when
 * more than one does.
 */
export function ScanIssue({
  mrId,
  mrNumber,
  mrs,
  itemIds,
  onIssued,
  pick,
  bare = false,
  token,
  fallback,
}: {
  mrId?: string
  mrNumber?: string
  /** Bulk mode, in place of `mrId`/`mrNumber`: every requisition a scan here may be issued against. */
  mrs?: Array<{ id: string; mrNumber: string }>
  /** The items on the requisition(s), to say why a sticker cannot be issued against them. */
  itemIds: string[]
  onIssued: (message: string, mrId: string) => void
  /** A packet chosen from the pick list: read as if its sticker had been scanned. */
  pick?: { code: string; n: number } | null
  /** Without its own "Scan items to issue" heading: a titled panel around it already says so. */
  bare?: boolean
  /** A phone-issue session's own token (/m/issue): calls go out under it instead of this browser's sign-in. Omitted everywhere else. */
  token?: string | null
  /** On a phone, under "Sticker won't scan?": another way to name the sticker, such as a list to pick from. */
  fallback?: ReactNode
}) {
  const allowed = mrs ?? (mrId ? [{ id: mrId, mrNumber: mrNumber ?? '' }] : [])
  const [pkg, setPkg] = useState<PackageDetail | null>(null)
  const [line, setLine] = useState<Waiting | null>(null)
  // More than one of these requisitions wants this item: which one it goes to, chosen before the qty box shows.
  const [choices, setChoices] = useState<Waiting[] | null>(null)
  const [qty, setQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issued, setIssued] = useState<Issued[]>([])
  // The last issue just went through: its green panel shows until the next sticker is read.
  const [justIssued, setJustIssued] = useState(false)
  // FIFO stopped this one: the server's words, naming the older package.
  const [fifo, setFifo] = useState<string | null>(null)
  // Bumped after each issue, so the scan box is fresh and focused for the next sticker.
  const [round, setRound] = useState(0)
  // Set the moment Issue is pressed, before any state settles: a second Enter
  // a scanner sends straight after the first is dropped here, and the id
  // below makes the server issue once even if both got through.
  const sending = useRef(false)
  const requestId = useRef<string>('')

  const choose = (w: Waiting, p: PackageDetail) => {
    setChoices(null)
    setLine(w)
    requestId.current = newRequestId()
    setQty(String(Math.round(Math.min(w.owed, p.qty) * 1000) / 1000))
  }

  const read = async (code: string) => {
    setError(null)
    setFifo(null)
    setChoices(null)
    setJustIssued(false)
    // The "Scan using Mobile" QR itself, scanned again by mistake: it opens
    // this very page, never a package — said plainly, not sent to the server.
    if (isMobileIssueLink(code)) {
      setError('That is the QR that opened this page on your phone, not a sticker. Scan the roll or box’s own sticker to issue it.')
      return
    }
    setBusy(true)
    try {
      const res = await api.get<{ data: PackageDetail }>(`/packages/scan/${encodeURIComponent(code)}`, token !== undefined ? { token } : undefined)
      const p = res.data
      const allowedIds = new Set(allowed.map((a) => a.id))
      const matches = p.requisitions.filter((r) => allowedIds.has(r.mrId))
      if (p.status === 'SPLIT') {
        setError(
          p.replacedBy?.length
            ? `${p.code} is retired. What is left of its roll is now ${p.replacedBy.map((r) => `${r.code} (${qtyText(r.qty)} ${p.unit})`).join(', ')} — scan that sticker instead.`
            : `${p.code} is retired, and nothing of its roll is left in stock.`,
        )
      } else if (p.status !== 'IN_STOCK') {
        setError(`${p.code} is ${STATUS[p.status]?.label.toLowerCase() ?? p.status}: there is nothing on it to issue.`)
      } else if (!matches.length) {
        const subject = allowed.length === 1 ? allowed[0].mrNumber : `the ${allowed.length} requisitions you're issuing`
        setError(
          itemIds.includes(p.item.id)
            ? `${subject} ${allowed.length === 1 ? 'has' : 'have'} already been given all the ${named(p.item)} ${allowed.length === 1 ? 'it' : 'they'} asked for.`
            : `${p.code} is ${named(p.item)}, which is not on ${subject}.`,
        )
      } else if (matches.length === 1) {
        setPkg(p)
        choose(matches[0], p)
        return
      } else {
        setPkg(p)
        setChoices(matches)
        return
      }
      setPkg(null)
      setLine(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read that sticker.')
    } finally {
      setBusy(false)
    }
  }

  // A packet chosen from the pick list below: the same as scanning it.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pick) return
    void read(pick.code)
    panel.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // Only when another packet is chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick?.n])

  const n = Number(qty) || 0
  const problem = !pkg || !line ? null : !(n > 0) ? 'Enter how much goes.' : n > pkg.qty + 1e-9 ? `${pkg.code} has only ${qtyText(pkg.qty)} ${pkg.unit} on it.` : n > line.owed + 1e-9 ? `${line.mrNumber} needs only ${qtyText(line.owed)} ${pkg.unit} more.` : null

  const issue = async (fifoReason?: string) => {
    if (!pkg || !line || problem || sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: PackageDetail & { newSticker: { id: string; code: string; qty: number } | null } }>(`/packages/${pkg.id}/issue`, {
        mrId: line.mrId,
        lineId: line.lineId,
        qty: n,
        requestId: requestId.current,
        ...(fifoReason ? { fifoReason } : {}),
      }, token !== undefined ? { token } : undefined)
      setFifo(null)
      const fresh = res.data.newSticker
      setIssued((list) => [
        {
          id: pkg.id,
          code: pkg.code,
          item: pkg.item.name,
          shade: itemShade(pkg.item),
          qty: n,
          left: fresh?.qty ?? (res.data.status === 'IN_STOCK' ? res.data.qty : 0),
          newSticker: fresh ? { id: fresh.id, code: fresh.code } : null,
          unit: pkg.unit,
          kind: packCount(1, pkg.packType).replace(/^1 /, ''),
          lot: pkg.lotNo,
          store: pkg.warehouse.name,
          to: line.department || line.mrNumber,
        },
        ...list,
      ])
      setPkg(null)
      setLine(null)
      setQty('')
      setRound((r) => r + 1)
      setJustIssued(true)
      onIssued(res.message, line.mrId)
    } catch (err) {
      if (err instanceof ApiError && isFifoStop(err.code)) setFifo(err.message)
      else setError(err instanceof ApiError ? err.message : 'Could not issue it.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  // A sticker read and waiting for its quantity: the scan box steps aside, one thing at a time.
  const confirming = !!pkg && !!(choices || line)
  const latest = issued[0] ?? null
  // The one in the green panel is not listed again under it.
  const earlier = justIssued ? issued.slice(1) : issued
  const leftOf = (d: Issued) =>
    d.newSticker ? `${qtyText(d.left)} ${d.unit} left — now on a new sticker, ${d.newSticker.code}` : d.left > 0 ? `${qtyText(d.left)} ${d.unit} left on ${d.code}` : `${d.code} is now empty`

  return (
    <div ref={panel} className="relative z-20 space-y-3">
      {!bare && (
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <ScanLine size={16} className="text-primary" /> Scan items to issue
        </p>
      )}

      {/* Just issued: said big, so nobody wonders whether it went through. */}
      {justIssued && latest && !confirming && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4" role="status">
          <CheckCircle2 size={28} className="mt-0.5 shrink-0 text-emerald-600" />
          <div className="min-w-0 flex-1">
            <p className="text-lg font-bold text-foreground">
              Issued {qtyText(latest.qty)} {latest.unit}
            </p>
            <p className="text-sm text-foreground">
              {latest.item}
              {latest.shade ? ` (${latest.shade})` : ''} · to {latest.to}
            </p>
            <p className="text-xs text-muted-foreground">{leftOf(latest)}</p>
            {latest.newSticker && (
              <button type="button" className="btn-secondary mt-2 h-10 px-3 text-sm" onClick={() => printLabels([latest.newSticker!.id])}>
                <Printer size={15} /> Print {latest.newSticker.code}
              </button>
            )}
          </div>
        </div>
      )}

      {/* A sticker only: scanned, or its code typed off the sticker in hand when it won't scan. */}
      {!confirming && (
        <Scanner
          key={round}
          onCode={(c) => void read(c)}
          busy={busy}
          placeholder="Scan the sticker, or type the code printed under its bars"
          cameraLabel={latest ? 'Scan next sticker' : 'Scan sticker'}
          fallback={fallback}
        />
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-3 text-sm text-foreground" role="alert">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-500" />
          <span>{error}</span>
        </div>
      )}

      {confirming && pkg && (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-foreground">
                <span className="font-mono text-primary">{pkg.item.code}</span> — {pkg.item.name}
              </div>
              {itemShade(pkg.item) && <div className="text-xs text-muted-foreground">{itemShade(pkg.item)}</div>}
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
                <Fact label="In it now">
                  <span className="text-base font-bold text-foreground">{qtyText(pkg.qty)}</span> <span className="text-muted-foreground">{pkg.unit}</span>
                </Fact>
                <Fact label="Location">
                  {pkg.warehouse.name}
                  {pkg.rack ? `, rack ${pkg.rack}` : ''}
                </Fact>
                {pkg.lotNo && <Fact label="Lot">{pkg.lotNo}</Fact>}
                <Fact label="Sticker">
                  <span className="font-mono">{pkg.code}</span>
                </Fact>
              </div>
            </div>
            <button
              type="button"
              className="btn-ghost h-10 shrink-0 px-3 text-sm"
              onClick={() => {
                setPkg(null)
                setLine(null)
                setChoices(null)
                setFifo(null)
                setRound((r) => r + 1)
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </div>

          {choices && !line && (
            <>
              <p className="text-sm font-semibold text-foreground">Which requisition does it go to?</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {choices.map((w) => (
                  <button
                    key={w.lineId}
                    type="button"
                    className="min-h-[56px] rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-primary/50"
                    onClick={() => choose(w, pkg)}
                  >
                    <div className="font-mono text-sm font-semibold text-foreground">{w.mrNumber}</div>
                    <div className="text-xs text-muted-foreground">
                      {w.department}
                      {w.moNumber ? ` · ${w.moNumber}` : ''} · wants {qtyText(w.owed)} {pkg.unit}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {line && (
            <div className="flex flex-wrap items-end gap-3 border-t border-primary/20 pt-3">
              <p className="w-full text-xs text-muted-foreground">
                Going to <span className="font-semibold text-foreground">{line.department || 'its department'}</span> on{' '}
                <span className="font-mono font-semibold text-foreground">{line.mrNumber}</span>
                {line.moNumber ? ` (${line.moNumber})` : ''}, which still needs {qtyText(line.owed)} {pkg.unit}.
              </p>
              <label className="text-sm text-muted-foreground">
                How much goes
                <div className="mt-1 flex items-center gap-1.5">
                  <StepInput
                    className="form-input h-12 w-32 text-right text-lg"
                    value={qty}
                    onValueChange={setQty}
                    decimals
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return
                      e.preventDefault()
                      if (!fifo) void issue()
                    }}
                    aria-label={`How much of ${pkg.code} to issue`}
                  />
                  <span className="text-sm text-foreground">{pkg.unit}</span>
                </div>
              </label>
              <button type="button" className="btn-primary h-12 w-full justify-center text-base sm:w-auto" onClick={() => void issue()} disabled={busy || !!problem || !!fifo}>
                {busy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
                Issue {n > 0 ? `${qtyText(n)} ${pkg.unit}` : ''}
              </button>
              {problem && n > 0 && <p className="w-full text-sm text-red-400">{problem}</p>}
              {fifo && (
                <div className="w-full">
                  <FifoOverride message={fifo} busy={busy} onAllow={(reason) => void issue(reason)} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {earlier.length > 0 && (
        <div>
        <p className="mb-1 text-xs font-semibold text-muted-foreground">Issued so far</p>
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {earlier.map((d, i) => (
            <li key={`${d.code}-${i}`} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <CheckCircle2 size={14} className="shrink-0 text-emerald-500" />
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-foreground">
                  {qtyText(d.qty)} {d.unit} {d.item}
                </span>{' '}
                {d.shade && <span className="text-muted-foreground">({d.shade}) </span>}
                <span className="text-muted-foreground">
                  {d.newSticker
                    ? `issued from a ${d.kind}${d.lot ? ` (lot ${d.lot})` : ''} — the ${qtyText(d.left)} ${d.unit} left in ${d.store} is now ${d.newSticker.code}; ${d.code} is retired`
                    : d.left > 0
                      ? `issued from a ${d.kind}${d.lot ? ` (lot ${d.lot})` : ''} — ${qtyText(d.left)} ${d.unit} left on the same sticker in ${d.store}`
                      : `issued — the whole ${d.kind}${d.lot ? ` (lot ${d.lot})` : ''}, now out of ${d.store}`}
                </span>{' '}
                <span className="font-mono text-[11px] text-muted-foreground">{d.code}</span>
              </span>
              {d.newSticker ? (
                <button
                  type="button"
                  className="btn-secondary h-8 px-2.5 text-xs"
                  onClick={() => printLabels([d.newSticker!.id])}
                  title={`Put it on the roll in place of ${d.code}`}
                >
                  <Printer size={13} /> Print {d.newSticker.code}
                </button>
              ) : (
                d.left > 0 && (
                  // Not needed: the sticker on it still scans to what is left. Only for a packet opened often.
                  <button
                    type="button"
                    className="btn-ghost h-8 px-2.5 text-xs text-muted-foreground"
                    onClick={() => printLabels([d.id])}
                    title={`The same code, printed with the ${qtyText(d.left)} ${d.unit} left`}
                  >
                    <Printer size={13} /> Reprint with balance
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
        </div>
      )}
    </div>
  )
}
