'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Printer, ScanLine } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { itemShade, type ShadeFields } from '@/lib/items'
import { Scanner } from './Scanner'
import { FifoOverride, isFifoStop } from './FifoOverride'
import { IssueStep, type IssueLine } from './IssueStep'
import { StickerFace } from './StickerFace'
import { STATUS, openPrintTab, packWord, printLabels, qtyText, type PackageDetail } from './packageTypes'

/** An item in a sentence, with its design and colour: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (i: { name: string } & ShadeFields) => (itemShade(i) ? `${i.name} (${itemShade(i)})` : i.name)

/** One sticker issued here, as the green panel and the list under it tell it. */
interface Issued {
  id: string
  code: string
  item: string
  /** Its design and colour, when it is a fabric or thread. */
  shade: string
  qty: number
  unit: string
  /** "roll", "box": what it was. */
  kind: string
  /** What is still on the scanned sticker afterwards: nought when it is empty or went whole to the floor. */
  left: number
  /** A roll tracked on the floor, part issued: the piece cut off, on a sticker of its own. */
  cutOff: { id: string; code: string } | null
  /** A roll tracked on the floor that went whole, with its own sticker. */
  wholeToFloor: boolean
  /** Who it went to: the receiver on the floor, the department, or the requisition when it names none. */
  to: string
}

/** What happened to the sticker, in one sentence: the one thing the store has to act on. */
const afterwards = (d: Issued) =>
  d.cutOff
    ? `The ${qtyText(d.qty)} ${d.unit} cut off is now ${d.cutOff.code} — its sticker has opened for printing: stick it on the piece. ${qtyText(d.left)} ${d.unit} stays on ${d.code}.`
    : d.wholeToFloor
      ? `The whole ${d.kind} ${d.code} went with its own sticker. It is theirs once they count it in.`
      : d.left > 0
        ? `${qtyText(d.left)} ${d.unit} stays on ${d.code} — the same sticker.`
        : `${d.code} is now empty.`

/**
 * Issuing an approved requisition by its stickers: scan one — the sticker on
 * the roll, or the same sticker shown on the screen — or select it, and the
 * issue step opens on it: what is on the sticker, what the requisition still
 * needs, how much to issue (filled in), and Confirm. The store's stock comes
 * down there and then, and the scan box is ready for the next one. A packet
 * only partly issued keeps its sticker with what is left on it; a roll kept
 * tracked on the floor has the part issued cut onto a sticker of its own,
 * which opens for printing at once. An older packet of the same item still on
 * the rack goes first (FIFO), unless the store manager lets this one go, with
 * a reason.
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
}: {
  mrId?: string
  mrNumber?: string
  /** Bulk mode, in place of `mrId`/`mrNumber`: every requisition a scan here may be issued against. */
  mrs?: Array<{ id: string; mrNumber: string }>
  /** The items on the requisition(s), to say why a sticker cannot be issued against them. */
  itemIds: string[]
  onIssued: (message: string, mrId: string) => void
  /** A sticker selected on the screen ("Use this", "Select sticker"): read exactly as if it had been scanned. */
  pick?: { code: string; n: number } | null
  /** Without its own "Scan items to issue" heading: a titled panel around it already says so. */
  bare?: boolean
}) {
  const allowed = mrs ?? (mrId ? [{ id: mrId, mrNumber: mrNumber ?? '' }] : [])
  const [pkg, setPkg] = useState<PackageDetail | null>(null)
  // The requisition lines this sticker may go to, of the ones being issued here.
  const [lines, setLines] = useState<IssueLine[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issued, setIssued] = useState<Issued[]>([])
  // The last issue just went through: its green panel shows until the next sticker is read.
  const [justIssued, setJustIssued] = useState(false)
  // FIFO stopped this one: the server's words, naming the older package, and the same issue again with a reason.
  const [fifo, setFifo] = useState<{ message: string; retry: (reason: string) => void } | null>(null)
  // Bumped after each issue, so the scan box is fresh and focused for the next sticker.
  const [round, setRound] = useState(0)
  // Set the moment Confirm is pressed, before any state settles: a second Enter
  // a scanner sends straight after the first is dropped here, and the id
  // below makes the server issue once even if both got through.
  const sending = useRef(false)
  const requestId = useRef<string>('')

  const clear = () => {
    setPkg(null)
    setLines([])
    setFifo(null)
  }

  const read = async (code: string) => {
    setError(null)
    setFifo(null)
    setJustIssued(false)
    setBusy(true)
    try {
      const res = await api.get<{ data: PackageDetail }>(`/packages/scan/${encodeURIComponent(code)}`)
      const p = res.data
      const allowedIds = new Set(allowed.map((a) => a.id))
      const matches = p.requisitions.filter((r) => allowedIds.has(r.mrId))
      if (p.status === 'SPLIT' || p.status === 'MERGED') {
        setError(
          p.replacedBy?.length
            ? `${p.code} is retired. What is left of it is now ${p.replacedBy.map((r) => `${r.code} (${qtyText(r.qty)} ${p.unit})`).join(', ')} — scan that sticker instead.`
            : `${p.code} is retired, and nothing of it is left in stock.`,
        )
      } else if (p.status !== 'IN_STOCK') {
        setError(`${p.code} is ${STATUS[p.status]?.label.toLowerCase() ?? p.status}: there is nothing on it to issue from the store.`)
      } else if (p.held) {
        setError(
          p.grade === 'Q'
            ? `${p.code} is To inspect: it came back from a job worker and cannot be issued until it is inspected.`
            : `${p.code} is on hold (rejected at receipt): it cannot be issued until an approver releases it.`,
        )
      } else if (!matches.length) {
        const subject = allowed.length === 1 ? allowed[0].mrNumber : `the ${allowed.length} requisitions you're issuing`
        setError(
          itemIds.includes(p.item.id)
            ? `${subject} ${allowed.length === 1 ? 'has' : 'have'} already been given all the ${named(p.item)} ${allowed.length === 1 ? 'it' : 'they'} asked for.`
            : `${p.code} is ${named(p.item)}, which is not on ${subject}.`,
        )
      } else {
        setPkg(p)
        setLines(matches)
        requestId.current = newRequestId()
        return
      }
      clear()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read that sticker.')
    } finally {
      setBusy(false)
    }
  }

  // A sticker selected on the screen: the same as scanning it.
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!pick) return
    void read(pick.code)
    panel.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // Only when another sticker is chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick?.n])

  const issue = async (b: { line: IssueLine; qty: number; toContractorId?: string | null }, fifoReason?: string) => {
    if (!pkg || sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    // A roll kept tracked on the floor, part issued: the piece cut off gets a sticker of its own,
    // opened for printing in a tab opened now, on the press itself, so no pop-up blocker stops it.
    const tab = pkg.keepsOnFloor && b.qty < pkg.qty - 1e-9 ? openPrintTab() : null
    try {
      const res = await api.post<{ message: string; data: PackageDetail }>(`/packages/${pkg.id}/issue`, {
        mrId: b.line.mrId,
        lineId: b.line.lineId,
        qty: b.qty,
        requestId: requestId.current,
        ...(b.toContractorId !== undefined ? { toContractorId: b.toContractorId } : {}),
        ...(fifoReason ? { fifoReason } : {}),
      })
      const cut = res.data.newSticker ?? null
      if (cut) printLabels([cut.id], tab)
      else tab?.close()
      setFifo(null)
      setIssued((list) => [
        {
          id: pkg.id,
          code: pkg.code,
          item: pkg.item.name,
          shade: itemShade(pkg.item),
          qty: b.qty,
          unit: pkg.unit,
          kind: packWord(pkg.packType).toLowerCase(),
          left: res.data.status === 'IN_STOCK' ? res.data.qty : 0,
          cutOff: cut ? { id: cut.id, code: cut.code } : null,
          wholeToFloor: !!res.data.onFloor && !cut,
          to: res.data.onFloor?.to ?? (b.line.department || b.line.mrNumber),
        },
        ...list,
      ])
      clear()
      requestId.current = newRequestId()
      setRound((r) => r + 1)
      setJustIssued(true)
      onIssued(res.message, b.line.mrId)
    } catch (err) {
      tab?.close()
      if (err instanceof ApiError && isFifoStop(err.code)) setFifo({ message: err.message, retry: (reason) => void issue(b, reason) })
      else setError(err instanceof ApiError ? err.message : 'Could not issue it.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const latest = issued[0] ?? null
  // The one in the green panel is not listed again under it.
  const earlier = justIssued ? issued.slice(1) : issued

  return (
    <div ref={panel} className="relative z-20 space-y-3">
      {!bare && (
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <ScanLine size={16} className="text-primary" /> Scan items to issue
        </p>
      )}

      {/* Just issued: said big, so nobody wonders whether it went through. */}
      {justIssued && latest && !pkg && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4" role="status">
          <CheckCircle2 size={28} className="mt-0.5 shrink-0 text-emerald-600" />
          <div className="min-w-0 flex-1">
            <p className="text-lg font-bold text-foreground">
              Issued {qtyText(latest.qty)} {latest.unit} to {latest.to}
            </p>
            <p className="text-sm text-foreground">
              {latest.item}
              {latest.shade ? ` (${latest.shade})` : ''} · from {latest.code}
            </p>
            <p className="mt-1 text-sm text-foreground">{afterwards(latest)}</p>
            {latest.cutOff && (
              <button type="button" className="btn-secondary mt-2 h-10 px-3 text-sm" onClick={() => printLabels([latest.cutOff!.id])}>
                <Printer size={15} /> Print {latest.cutOff.code} again
              </button>
            )}
          </div>
        </div>
      )}

      {/* A sticker only: scanned off the roll or the screen, or its code typed off the sticker when it won't scan. */}
      {!pkg && (
        <Scanner
          key={round}
          onCode={(c) => void read(c)}
          busy={busy}
          placeholder="Scan the sticker, or type the code printed under its bars"
          cameraLabel={latest ? 'Scan next sticker' : 'Scan sticker'}
        />
      )}

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-3 text-sm text-foreground" role="alert">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-500" />
          <span>{error}</span>
        </div>
      )}

      {/* The issue step, on the very sticker that was scanned or selected. */}
      {pkg && (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-foreground">
              Sticker <span className="font-mono text-primary">{pkg.code}</span>
              <span className="ml-2 font-normal text-muted-foreground">check it is the one on the material</span>
            </p>
            <button
              type="button"
              className="btn-ghost h-10 shrink-0 px-3 text-sm"
              onClick={() => {
                clear()
                setRound((r) => r + 1)
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            <div className="self-center lg:self-start">
              <StickerFace
                code={pkg.code}
                qr={pkg.qr}
                packType={pkg.packType}
                item={pkg.item.name}
                shade={itemShade(pkg.item) || null}
                qty={pkg.qty}
                unit={pkg.unit}
                lotNo={pkg.lotNo}
                rack={pkg.rack}
                store={pkg.warehouse.name}
                owner={pkg.ownerCustomer?.name ?? null}
              />
            </div>
            <div className="min-w-0 flex-1">
              <IssueStep key={pkg.id} pkg={pkg} lines={lines} busy={busy} onConfirm={(b) => void issue(b)} autoFocus />
            </div>
          </div>
          {fifo && <FifoOverride message={fifo.message} busy={busy} onAllow={fifo.retry} />}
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
                    to {d.to} — {afterwards(d)}
                  </span>
                </span>
                {d.cutOff ? (
                  <button type="button" className="btn-secondary h-8 px-2.5 text-xs" onClick={() => printLabels([d.cutOff!.id])} title={`The sticker for the piece cut off ${d.code}`}>
                    <Printer size={13} /> Print {d.cutOff.code}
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
