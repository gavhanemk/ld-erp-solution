'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronUp, Loader2, Lock, MapPin, PackageCheck, ScanLine } from 'lucide-react'
import { api } from '@/lib/api'
import { qtyText } from './packageTypes'

interface PickPackage {
  id: string
  code: string
  qty: number
  initialQty: number
  packType: string
  rack: string | null
  lotNo: string | null
  sourceRef: string | null
  receivedOn: string
  days: number
  note: string | null
  opened: boolean
  takeFirst: boolean
}
interface Pick {
  packages: PickPackage[]
  inPackages: number
  held: { packages: number; qty: number }
  loose: number
  inStore: number
}

const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const ago = (days: number) => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`)
const SHOWN = 5

/**
 * The packets of one item in one store — ours, or the customer's for a
 * customer's material — as a plain table, in the order they are to be used:
 * "Use first" for the ones that came in earliest, "Later" for the rest. Each
 * says where it is, how much is left in it and when it came in. The button
 * on a packet selects it for the confirm step above (quantity, then its own
 * Issue button) — the same as scanning its sticker — or opens it, on the Scan
 * page. Neither one hands stock over by itself.
 */
export function PickList({
  item,
  code,
  shade,
  itemId,
  warehouseId,
  store,
  ownership,
  ownerCustomerId,
  owner,
  unit,
  owed,
  refreshKey,
  onPick,
  action = 'Use this',
  bare = false,
  mrId,
}: {
  item: string
  /** The item's code, shown before its name so the storeman knows which item the packets are. */
  code?: string
  /** A fabric's "Design No: 1164 · Colour: Navy" after its name: same-name rolls told apart. */
  shade?: string
  itemId: string
  warehouseId: string
  store: string
  ownership?: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId?: string | null
  owner?: string | null
  unit: string
  /** Still to issue on the line. Left out on the Scan page, where packets are only opened. */
  owed?: number
  /** Bumped after an issue, to read the packets again. */
  refreshKey: number
  onPick: (code: string) => void
  /** What a packet's button says: "Use this" selects it for the confirm step above (quantity, then its own Issue button) — never issues by itself. "View" on the Scan page instead. */
  action?: string
  /** Without the item's own header: the Scan page's list already names it. */
  bare?: boolean
  /** Picking for this requisition: only the packets it may take (its MO's brand and central ones), as the issue checks. */
  mrId?: string
}) {
  const [pick, setPick] = useState<Pick | null>(null)
  const [all, setAll] = useState(false)

  useEffect(() => {
    let live = true
    const qs = new URLSearchParams({ itemId, warehouseId, ownership: ownership ?? 'OWNED', ...(ownerCustomerId ? { ownerCustomerId } : {}), ...(mrId ? { mrId } : {}) })
    api
      .get<{ data: Pick }>(`/packages/pick?${qs}`)
      .then((r) => live && setPick(r.data))
      .catch(() => live && setPick(null))
    return () => {
      live = false
    }
  }, [itemId, warehouseId, ownership, ownerCustomerId, mrId, refreshKey])

  const whose = ownership === 'CUSTOMER_OWNED' ? `${owner ?? 'the customer'}'s material` : 'our stock'
  const list = pick?.packages ?? []
  const shown = all ? list : list.slice(0, SHOWN)
  // The packets, oldest first, that cover what is still owed: their buttons are green.
  let left = owed ?? 0
  const covers = new Set<string>()
  for (const p of list) {
    if (left <= 0.0005) break
    covers.add(p.id)
    left -= p.qty
  }

  // A packet's button — the table's and the phone card's alike.
  // FIFO at a glance, not only when a click is refused: while an older packet
  // still has stock, a newer one is not even offered.
  const actionFor = (p: PickPackage) =>
    owed != null && !p.takeFirst ? (
      <span className="text-muted-foreground inline-flex items-center justify-end gap-1 whitespace-nowrap text-xs" title={`${p.code} is not next: an older packet of this item still has stock`}>
        <Lock size={12} /> Use older stock first
      </span>
    ) : (
      <button
        type="button"
        className={`${owed != null && covers.has(p.id) ? 'btn-primary' : 'btn-secondary'} h-8 whitespace-nowrap px-2.5 text-xs`}
        onClick={() => onPick(p.code)}
        title={owed != null ? `Give from ${p.code}, the same as scanning its sticker` : `See ${p.code}: what is left, where it is, and its history`}
      >
        <ScanLine size={13} /> {action}
      </button>
    )

  return (
    <div className="border-border overflow-hidden rounded-lg border">
      {!bare && (
        <div className="bg-secondary/40 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-3 py-2">
          <span className="text-foreground text-base font-semibold">
            {code && <span className="text-muted-foreground mr-1.5 font-mono text-xs font-normal">{code}</span>}
            {item}
            {shade && <span className="text-muted-foreground ml-1.5 text-xs font-normal">{shade}</span>}
          </span>
          <span className="text-muted-foreground text-xs">
            {store} · {whose}
            {owed != null ? ` · ${qtyText(owed)} ${unit} still to give` : ''}
          </span>
          {pick && list.length > 0 && (
            <span className="text-muted-foreground ml-auto text-xs">
              {list.length} {list.length === 1 ? 'packet' : 'packets'} · {qtyText(pick.inPackages)} {unit}
            </span>
          )}
        </div>
      )}

      {!pick ? (
        <div className="text-muted-foreground flex items-center gap-2 px-3 py-3 text-xs">
          <Loader2 size={13} className="animate-spin" /> Finding its packets…
        </div>
      ) : list.length === 0 ? (
        <p className="text-muted-foreground px-3 py-3 text-sm">
          No packets with a sticker in {store}.{' '}
          {pick.loose > 0 ? (
            <>
              There is {qtyText(pick.loose)} {unit} without a sticker. It is issued only once it has one: put stickers on it first in{' '}
              <Link href="/inventory/packages" className="text-primary font-medium hover:underline">
                Stickers → Packaging pending
              </Link>
              .
            </>
          ) : (
            'None of it is in this store.'
          )}
        </p>
      ) : (
        <>
          {/* On a phone: one card per packet, oldest first, its button on the right. */}
          <ul className="divide-border divide-y md:hidden">
            {shown.map((p) => (
              <li key={p.id} className={`flex items-start gap-3 px-3 py-2.5 ${p.takeFirst ? 'bg-primary/5' : ''}`}>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {p.takeFirst ? <span className="badge-success whitespace-nowrap text-[11px]">Use first</span> : <span className="text-muted-foreground text-xs">Later</span>}
                    <span className="text-primary break-all font-mono text-xs font-semibold">{p.code}</span>
                  </div>
                  <div className="text-foreground text-xs tabular-nums">
                    <b className="text-sm">{qtyText(p.qty)}</b> {p.opened ? `of ${qtyText(p.initialQty)} ${unit}` : `${unit} full`}
                  </div>
                  <div className="text-muted-foreground text-xs">
                    {p.rack ? `Rack ${p.rack}` : <span className="warn-text">No rack</span>} · came {day(p.receivedOn)} ({ago(p.days)})
                    {p.sourceRef ? ` · ${p.sourceRef}` : ''}
                    {p.note ? ` · ${p.note}` : p.lotNo ? ` · Lot ${p.lotNo}` : ''}
                  </div>
                </div>
                <div className="shrink-0 pt-0.5">{actionFor(p)}</div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-muted-foreground border-b border-border text-left text-[11px] uppercase tracking-wide">
                  <th className="px-3 py-1.5 font-semibold">Use</th>
                  <th className="px-3 py-1.5 font-semibold">Packet no.</th>
                  <th className="px-3 py-1.5 font-semibold">Where</th>
                  <th className="px-3 py-1.5 font-semibold">Left in it</th>
                  <th className="px-3 py-1.5 font-semibold">Came in</th>
                  <th className="px-3 py-1.5 font-semibold">Note</th>
                  <th className="px-3 py-1.5" />
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {shown.map((p) => {
                  const share = p.initialQty > 0 ? Math.max(0, Math.min(1, p.qty / p.initialQty)) : 1
                  return (
                    <tr key={p.id} className={p.takeFirst ? 'bg-primary/5' : ''}>
                      <td className="px-3 py-2">
                        {p.takeFirst ? (
                          <span className="badge-success whitespace-nowrap text-[11px]">Use first</span>
                        ) : (
                          <span className="text-muted-foreground text-xs">Later</span>
                        )}
                      </td>
                      <td className="text-primary whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{p.code}</td>
                      <td className="px-3 py-2 text-xs">
                        {p.rack ? (
                          <span className="text-foreground inline-flex items-center gap-1 whitespace-nowrap">
                            <MapPin size={12} className="text-muted-foreground" /> Rack {p.rack}
                          </span>
                        ) : (
                          <span className="warn-text whitespace-nowrap" title="Not put on a rack yet">
                            No rack
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <div className="text-foreground whitespace-nowrap text-xs tabular-nums">
                          {p.opened ? (
                            <>
                              <b className="text-sm">{qtyText(p.qty)}</b> of {qtyText(p.initialQty)} {unit}
                            </>
                          ) : (
                            <>
                              <b className="text-sm">{qtyText(p.qty)}</b> {unit} <span className="text-muted-foreground">full</span>
                            </>
                          )}
                        </div>
                        {/* How full it still is. */}
                        <div className="bg-secondary mt-1 h-1.5 w-24 overflow-hidden rounded-full">
                          <div className="bg-primary h-full rounded-full" style={{ width: `${Math.round(share * 100)}%` }} />
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <span className="text-foreground whitespace-nowrap">
                          {day(p.receivedOn)} <span className="text-muted-foreground">({ago(p.days)})</span>
                        </span>
                        {p.sourceRef && <span className="text-muted-foreground block">{p.sourceRef}</span>}
                      </td>
                      <td className="text-muted-foreground max-w-[12rem] truncate px-3 py-2 text-xs" title={p.note ?? undefined}>
                        {p.note || (p.lotNo ? `Lot ${p.lotNo}` : '—')}
                      </td>
                      <td className="px-3 py-2 text-right">{actionFor(p)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {list.length > SHOWN && (
            <button type="button" className="text-primary flex w-full items-center justify-center gap-1 border-t border-border py-1.5 text-xs font-medium hover:underline" onClick={() => setAll((a) => !a)}>
              {all ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              {all ? 'Show fewer' : `Show all ${list.length} packets`}
            </button>
          )}
          <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 border-t border-border px-3 py-1.5 text-[11px]">
            <PackageCheck size={12} className="text-primary" />
            <span>
              <b className="text-foreground">Use first</b> = came in earliest: FIFO, so only this one is offered — the rest wait their turn.
              {owed != null &&
                covers.size > 0 &&
                (covers.size > 1
                  ? ` It has less than the ${qtyText(owed)} ${unit} still to give; the next packet is offered once this one is empty.`
                  : ` It alone is enough for the ${qtyText(owed)} ${unit} still to give.`)}
              {pick.loose > 0 && ` ${qtyText(pick.loose)} ${unit} has no sticker yet — sticker it first (Stickers → Packaging pending) to issue it.`}
              {pick.held.packages > 0 && ` ${pick.held.packages} on hold (rejected, or to inspect), not shown.`}
            </span>
          </p>
        </>
      )}
    </div>
  )
}
