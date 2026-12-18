'use client'

import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { PickList } from './PickList'
import { ScanIssue } from './ScanIssue'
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

/**
 * Issuing by scan, in a window of its own (18 Dec 2026, the owner: a refusal
 * under the line was too small to work in). Opens where a typed issue of
 * stickered stock was refused — the bulk issue, or one requisition's own
 * window — over it, so nothing behind is lost. For each line: what is still
 * to issue, a scan box, and every packet of the item in its store, oldest
 * first (the order FIFO holds the store to). Scan a sticker or press Issue
 * this on a packet, say how much, Issue: the stock comes down off that
 * sticker there and then. Several packets for one line, a part of one, and
 * several lines one after another all work here. The server's own checks
 * (FIFO, the owner of the stock, held packets) stay exactly as they are.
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

  const issued = async (message: string, mrId: string) => {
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

  if (!b) return null
  const whose = b.ownership === 'CUSTOMER_OWNED' ? `${b.owner ?? 'the customer'}'s material` : 'our stock'

  return (
    <FormFrame
      icon={ScanLine}
      title="Scan stickers to issue"
      subtitle={
        blocks.length === 1
          ? `${b.mrNumber} · ${b.itemName} is in stickered packages, so it is issued by scanning`
          : `${blocks.length} items are in stickered packages, so they are issued by scanning`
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
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-500" />
          <div className="text-sm">
            <p className="font-semibold text-foreground">Sticker scanning is required for this material.</p>
            <p className="text-muted-foreground">
              Stickered stock is never issued by a typed quantity, so every piece issued is recorded against its own sticker. Scan a sticker, or press <b>Issue this</b> on
              a packet below, then say how much. Packets marked <b>Use first</b> came in earliest and go first.
            </p>
          </div>
        </div>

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
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                    i === active ? 'border-primary bg-primary/10 ring-primary/30 ring-2' : 'border-border hover:border-primary/50'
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

        <section className="border-border overflow-hidden rounded-lg border" aria-label={`Issue ${b.itemName} by scan`}>
          <div className="bg-secondary/40 border-border flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
            <div className="min-w-0">
              <p className="text-foreground text-base font-semibold">
                <span className="text-muted-foreground mr-2 font-mono text-xs font-normal">{b.itemCode}</span>
                {b.itemName}
                {b.shade && <span className="text-muted-foreground ml-2 text-xs font-normal">{b.shade}</span>}
              </p>
              <p className="text-muted-foreground text-sm">
                {[b.store, whose].filter(Boolean).join(' · ')}
              </p>
              <p className="text-muted-foreground mt-0.5 text-sm">
                For <span className="text-foreground font-mono font-semibold">{b.mrNumber}</span> · {b.department}
                {b.moNumber ? ` · ${b.moNumber}` : ''}
                <a
                  href={`/inventory/requisitions?open=${encodeURIComponent(b.mrId)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary ml-3 inline-flex items-center gap-1 text-xs font-semibold hover:underline"
                >
                  Open {b.mrNumber} on its own <ExternalLink size={12} />
                </a>
              </p>
            </div>
            <div className="text-right">
              <p className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">Still to issue</p>
              {isDone(b) ? (
                <p className="flex items-center justify-end gap-1.5 text-lg font-bold text-emerald-600">
                  <CheckCircle2 size={18} /> Issued in full
                </p>
              ) : (
                <p className="text-foreground text-2xl font-bold tabular-nums">
                  {qtyText(left(b))} <span className="text-muted-foreground text-sm font-normal">{b.unit}</span>
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="min-w-0">
              {isDone(b) ? (
                <p className="rounded-lg bg-emerald-500/10 px-3 py-3 text-sm text-foreground">
                  Everything {b.mrNumber} asked for of {b.itemName} has been issued.
                  {doneCount < blocks.length ? ' Pick the next item above.' : ' Press Done to go back.'}
                </p>
              ) : (
                <ScanIssue
                  key={b.lineId}
                  mrId={b.mrId}
                  mrNumber={b.mrNumber}
                  itemIds={[b.itemId]}
                  pick={picks[b.lineId] ?? null}
                  onIssued={(message, mrId) => void issued(message, mrId)}
                />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-foreground mb-2 text-sm font-semibold">
                Packets in {b.store ?? 'the store'} <span className="text-muted-foreground text-xs font-normal">oldest first · the order they go out in</span>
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
            </div>
          </div>
        </section>
      </div>
    </FormFrame>
  )
}
