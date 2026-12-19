'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ClipboardList, ExternalLink, Package, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { PickList } from './PickList'
import { ScanIssue } from './ScanIssue'
import { StickerToUse } from './StickerToUse'
import { qtyText } from './packageTypes'

/**
 * What the server hands back with a scan-only refusal (SCAN_TO_ISSUE, or
 * SCAN_ROLLS for rolls tracked on the floor): the one requisition line that
 * has to be issued by its stickers, and enough to show that line's packets.
 */
export interface ScanBlock {
  lineId: string
  mrId: string
  mrNumber: string
  department: string
  moNumber: string | null
  /** Still to issue on the line when it was refused. */
  owed: number
  itemId: string
  itemCode: string
  itemName: string
  shade: string | null
  warehouseId: string
  store: string | null
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  owner: string | null
  unit: string
}

/** The refusal's own `data`, when it is one of the two scan-only codes. */
export const scanBlockOf = (err: unknown): ScanBlock | null => {
  const e = err as { code?: string; data?: unknown } | null
  return e && (e.code === 'SCAN_TO_ISSUE' || e.code === 'SCAN_ROLLS') && e.data ? (e.data as ScanBlock) : null
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** One field of the summary, as the requisition and order windows draw them: a small label over its value. */
function Field({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 px-0 lg:px-4 lg:first:pl-0">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="text-foreground mt-0.5 break-words font-semibold">{children}</div>
      {sub && <div className="text-muted-foreground break-words text-sm">{sub}</div>}
    </div>
  )
}

/**
 * Issuing by scan, in a window of its own (18 Dec 2026, the owner: a refusal
 * under the line was too small to work in). Opens where a typed issue of
 * stickered stock was refused — the bulk issue, or one requisition's own
 * window — over it, so nothing behind is lost. Laid out as the purchase order
 * is: what is being issued, then the scan box, then every packet of the item
 * in its store, oldest first (the order FIFO holds the store to), each panel
 * the full width so a packet's number and note fit on one line.
 *
 * Two ways in, not treated alike (18 Dec 2026, the owner): scanning — the
 * sticker on the roll, or the same sticker drawn here on the screen (19 Dec
 * 2026: one sticker, never a second QR of the screen's own), by a scanner or a
 * phone — is the normal way and sits first. Picking a packet by eye
 * from the list and typing how much is the fallback for when neither is to
 * hand, kept one section down, always reachable, never the lead. Either way
 * the stock comes down the moment Issue is pressed. Several packets for one
 * line, a part of one, and several lines one after another all work here. The
 * server's own checks (FIFO, the owner of the stock, held packets) stay
 * exactly as they are.
 */
export function ScanIssueModal({
  blocks,
  onIssued,
  onClose,
  layer = 'z-[60]',
}: {
  blocks: ScanBlock[]
  /** After each sticker issued: the window behind reads its figures again. */
  onIssued: (message: string, mrId: string) => void
  onClose: () => void
  layer?: string
}) {
  const [active, setActive] = useState(0)
  const [owed, setOwed] = useState<Record<string, number>>(() => Object.fromEntries(blocks.map((b) => [b.lineId, b.owed])))
  const [refresh, setRefresh] = useState<Record<string, number>>({})
  const [picks, setPicks] = useState<Record<string, { code: string; n: number }>>({})
  const [last, setLast] = useState<string | null>(null)

  const left = (b: ScanBlock) => owed[b.lineId] ?? b.owed
  const isDone = (b: ScanBlock) => left(b) <= 0.0005
  const doneCount = blocks.filter(isDone).length
  const b = blocks[Math.min(active, blocks.length - 1)]

  /** The line's own figures, read again: what is still to issue after this sticker. */
  const readOwed = async (block: ScanBlock) => {
    try {
      const res = await api.get<{ data: { lines: Array<{ id: string; requestedQty: number | string; issuedQty: number | string }> } }>(
        `/inventory/requisitions/${block.mrId}`,
      )
      const line = res.data.lines.find((l) => l.id === block.lineId)
      return line ? Math.max(0, round3(Number(line.requestedQty) - Number(line.issuedQty))) : 0
    } catch {
      return left(block)
    }
  }

  // When this window last issued: a change the next look finds just after is its own, not a phone's.
  const issuedHereAt = useRef(0)

  const issued = async (message: string, mrId: string) => {
    issuedHereAt.current = Date.now()
    setLast(message)
    onIssued(message, mrId)
    const now = await readOwed(b)
    setOwed((o) => ({ ...o, [b.lineId]: now }))
    setRefresh((r) => ({ ...r, [b.lineId]: (r[b.lineId] ?? 0) + 1 }))
    // That line done: on to the next one still waiting, if there is one.
    if (now <= 0.0005) {
      const next = blocks.findIndex((x) => x.lineId !== b.lineId && (owed[x.lineId] ?? x.owed) > 0.0005)
      if (next >= 0) setActive(next)
    }
  }

  /*
   * A phone issuing the same line — the sticker on this screen, or the roll's,
   * scanned with it — shows up here by itself (19 Dec 2026): the line's
   * figures are read again every few seconds while the window is open and
   * something is still to issue, and the window behind is told when they move.
   */
  const watch = useRef<() => Promise<void>>(async () => {})
  watch.current = async () => {
    if (!b || isDone(b) || document.visibilityState !== 'visible') return
    const before = left(b)
    const now = await readOwed(b)
    if (now >= before - 0.0005) return
    setOwed((o) => ({ ...o, [b.lineId]: now }))
    setRefresh((r) => ({ ...r, [b.lineId]: (r[b.lineId] ?? 0) + 1 }))
    if (Date.now() - issuedHereAt.current < 10_000) return
    const message = `${qtyText(before - now)} ${b.unit} of ${b.itemName} issued against ${b.mrNumber} from a phone or another screen.`
    setLast(message)
    onIssued(message, b.mrId)
  }
  useEffect(() => {
    const id = window.setInterval(() => void watch.current(), 5000)
    return () => window.clearInterval(id)
  }, [])

  if (!b) return null
  const whose = b.ownership === 'CUSTOMER_OWNED' ? `${b.owner ?? 'the customer'}'s material` : 'Our stock'

  return (
    <FormFrame
      icon={ScanLine}
      title="Not scanned — pick the exact sticker"
      subtitle={
        blocks.length === 1
          ? `${b.mrNumber} · ${b.itemName} is stickered: a typed quantity is not enough — name the sticker it comes off`
          : `${blocks.length} items are stickered: a typed quantity is not enough — name the sticker each comes off`
      }
      onClose={onClose}
      width="max-w-6xl"
      layer={layer}
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={onClose}>
          <CheckCircle2 size={15} /> Done
        </button>
      }
      footerNote={
        last ? (
          <span className="text-primary">{last}</span>
        ) : (
          `${doneCount} of ${blocks.length} ${blocks.length === 1 ? 'item' : 'items'} issued in full · each sticker comes out of stock the moment you press Issue`
        )
      }
    >
      <div className="space-y-4">
        <p className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <span>
            <b className="text-foreground">This was not scanned.</b>{' '}
            <span className="text-muted-foreground">
              Stickered material is only ever issued by its sticker. Scan it with a phone or a scanner below — the usual way. No scanner to hand? Select the exact
              packet further down and enter how much, one packet or several. Packets marked <b>Use first</b> came in earliest and go first.
            </span>
          </span>
        </p>

        {blocks.length > 1 && (
          <div className="flex flex-wrap gap-2" role="tablist" aria-label="Items to issue by scan">
            {blocks.map((x, i) => {
              const done = isDone(x)
              return (
                <button
                  key={x.lineId}
                  type="button"
                  role="tab"
                  aria-selected={i === active}
                  onClick={() => setActive(i)}
                  className={`bg-card flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                    i === active ? 'border-primary ring-primary/30 ring-2' : 'border-border hover:border-primary/50'
                  }`}
                >
                  {done ? <CheckCircle2 size={15} className="shrink-0 text-emerald-500" /> : <ScanLine size={15} className="text-primary shrink-0" />}
                  <span className="min-w-0">
                    <span className="text-foreground block truncate font-medium">{x.itemName}</span>
                    <span className="text-muted-foreground block text-xs">
                      {x.mrNumber} · {done ? 'issued in full' : `${qtyText(left(x))} ${x.unit} to issue`}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        )}

        <Section
          icon={ClipboardList}
          title="What is being issued"
          actions={
            <a
              href={`/inventory/requisitions?open=${encodeURIComponent(b.mrId)}`}
              target="_blank"
              rel="noreferrer"
              className="text-primary inline-flex items-center gap-1 text-xs font-semibold hover:underline"
            >
              Open {b.mrNumber} on its own <ExternalLink size={12} />
            </a>
          }
        >
          <div className="grid grid-cols-2 items-center gap-x-6 gap-y-3 text-sm sm:grid-cols-4 lg:divide-x lg:divide-border lg:gap-x-0">
            <Field label="Item" sub={b.shade ?? <span className="font-mono text-xs">{b.itemCode}</span>}>
              {b.itemName}
            </Field>
            <Field label="From store" sub={whose}>
              {b.store ?? '—'}
            </Field>
            <Field label="Requisition" sub={[b.department, b.moNumber].filter(Boolean).join(' · ')}>
              <span className="font-mono">{b.mrNumber}</span>
            </Field>
            <div className="min-w-0 lg:px-4">
              <div className="text-muted-foreground text-xs">Still to issue</div>
              {isDone(b) ? (
                <div className="mt-0.5 flex items-center gap-1.5 text-lg font-bold text-emerald-600">
                  <CheckCircle2 size={18} /> Issued in full
                </div>
              ) : (
                <div className="text-foreground text-2xl font-bold leading-tight tabular-nums">
                  {qtyText(left(b))} <span className="text-muted-foreground text-sm font-semibold">{b.unit}</span>
                </div>
              )}
            </div>
          </div>
        </Section>

        <Section icon={ScanLine} title="Scan a sticker" actions={<span className="text-muted-foreground text-xs">it comes out of stock the moment you press Issue</span>}>
          {isDone(b) ? (
            <p className="rounded-lg bg-emerald-500/10 px-3 py-3 text-sm text-foreground">
              Everything {b.mrNumber} asked for of {b.itemName} has been issued.
              {doneCount < blocks.length ? ' Pick the next item above.' : ' Press Done to go back.'}
            </p>
          ) : (
            <div className="space-y-3">
              <ScanIssue
                key={b.lineId}
                mrId={b.mrId}
                mrNumber={b.mrNumber}
                itemIds={[b.itemId]}
                pick={picks[b.lineId] ?? null}
                onIssued={(message, mrId) => void issued(message, mrId)}
                bare
              />
              {/* The same sticker as on the roll to use first: scanned off the screen with a phone, or Use this. */}
              <StickerToUse
                itemId={b.itemId}
                warehouseId={b.warehouseId}
                ownership={b.ownership}
                ownerCustomerId={b.ownerCustomerId}
                item={b.itemName}
                shade={b.shade}
                unit={b.unit}
                store={b.store ?? ''}
                owner={b.ownership === 'CUSTOMER_OWNED' ? b.owner : null}
                refreshKey={`${b.lineId}:${refresh[b.lineId] ?? 0}`}
                onUse={(code) => setPicks((p) => ({ ...p, [b.lineId]: { code, n: Date.now() } }))}
              />
            </div>
          )}
        </Section>

        {/* The fallback, for when neither a phone nor a scanner is to hand: pick the exact
            packet by eye and type how much — never the primary way in, just always within reach. */}
        <Section
          icon={Package}
          title="Select sticker manually"
          actions={<span className="text-muted-foreground text-xs">if you can't scan it · oldest first</span>}
        >
          <p className="mb-2.5 text-xs text-muted-foreground">
            Only when scanning isn't possible. Find the packet below, press <b>Use this</b>, then enter how much.
          </p>
          <PickList
            item={b.itemName}
            code={b.itemCode}
            shade={b.shade ?? undefined}
            itemId={b.itemId}
            warehouseId={b.warehouseId}
            store={b.store ?? ''}
            ownership={b.ownership}
            ownerCustomerId={b.ownerCustomerId}
            owner={b.owner}
            unit={b.unit}
            owed={isDone(b) ? undefined : left(b)}
            refreshKey={refresh[b.lineId] ?? 0}
            onPick={(code) => setPicks((p) => ({ ...p, [b.lineId]: { code, n: Date.now() } }))}
            bare
          />
        </Section>
      </div>
    </FormFrame>
  )
}
