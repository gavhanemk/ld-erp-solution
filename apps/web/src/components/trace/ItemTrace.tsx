'use client'

import { ClipboardList } from 'lucide-react'
import { Go, Section } from './TraceBits'
import { Timeline } from './Timeline'
import { MO_STATUS, badge, fmtDay, qty, type Step, type Target } from './traceTypes'

/** "RAW_MATERIAL" → "Raw material". */
const sentenceCase = (v: string) => {
  const s = v.replace(/_/g, ' ').toLowerCase()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** One order an item's material went to, and what became of that order since. */
export interface ItemOrderRow {
  moId: string
  moNumber: string
  status: string
  soNumber: string | null
  customer: string | null
  styles: string[]
  issuedQty: number
  cut: { qty: number; pieces: number; at: string } | null
  fgReceived: { qty: number; at: string } | null
}

/** One item (a SKU), as Track & Trace is handed it (GET /trace/item/:id). */
export interface ItemStory {
  item: { id: string; code: string; name: string; type: string; color: string | null; size: string | null; isToolOrDie: boolean; category: string; style: { code: string; name: string } | null; unit: string }
  figures: { orders: number; issued: number }
  orders: ItemOrderRow[]
  ledger: Step[]
}

/**
 * An item's story (19 Dec 2026): every time it moved in or out of a store,
 * and — for raw material issued to a manufacturing order — what happened to
 * that order afterwards, so the story does not go dark the moment it leaves
 * the store. A trim or thread with no cutting record of its own still shows
 * the order's finished-goods receipt: it went in, and this is what came out.
 */
export function ItemTrace({ i, open }: { i: ItemStory; open: (t: Target) => void }) {
  const it = i.item
  return (
    <div className="space-y-4">
      <div className="glass-card flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-2xl font-bold tracking-wide text-primary">{it.code}</span>
            {it.isToolOrDie && <span className="badge badge-info">Tool / die — tagged one by one</span>}
          </div>
          <h2 className="text-foreground mt-1 text-xl font-semibold leading-tight">{it.name}</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            {[it.category, it.color, it.size ? `size ${it.size}` : null, it.style ? `${it.style.code} ${it.style.name}` : null, sentenceCase(it.type), it.unit]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="flex shrink-0 gap-6 sm:gap-8 sm:border-l sm:border-border sm:pl-6">
          <div>
            <div className="text-2xl font-bold tabular-nums text-foreground">{qty(i.figures.orders)}</div>
            <div className="text-xs text-muted-foreground">{i.figures.orders === 1 ? 'order issued to' : 'orders issued to'}</div>
          </div>
          <div>
            <div className="text-2xl font-bold tabular-nums text-foreground">
              {qty(i.figures.issued)} <span className="text-base font-medium text-muted-foreground">{it.unit}</span>
            </div>
            <div className="text-xs text-muted-foreground">issued to production</div>
          </div>
        </div>
      </div>

      <Section icon={ClipboardList} title="Issued to these orders" note="Open one for its whole story">
        {!i.orders.length ? (
          <p className="p-6 text-center text-sm text-muted-foreground">Never issued to a manufacturing order.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>Manufacturing order</th>
                  <th>Sales order</th>
                  <th>Customer</th>
                  <th>Styles</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Issued</th>
                  <th>Cut</th>
                  <th>Finished goods in</th>
                </tr>
              </thead>
              <tbody>
                {i.orders.map((o) => {
                  const ms = badge(MO_STATUS, o.status)
                  return (
                    <tr key={o.moId}>
                      <td>
                        <Go to={{ kind: 'mo', id: o.moId }} open={open} mono>
                          {o.moNumber}
                        </Go>
                      </td>
                      <td className="whitespace-nowrap font-mono text-sm">{o.soNumber ?? '—'}</td>
                      <td className="text-sm">{o.customer ?? 'For stock'}</td>
                      <td className="text-sm">{o.styles.join(', ') || '—'}</td>
                      <td>
                        <span className={`badge ${ms.cls}`}>{ms.label}</span>
                      </td>
                      <td className="text-right tabular-nums">
                        {qty(o.issuedQty)} {it.unit}
                      </td>
                      <td className="whitespace-nowrap text-sm">
                        {o.cut ? (
                          <>
                            {qty(o.cut.qty)} {it.unit} · {qty(o.cut.pieces)} pcs
                            <div className="text-muted-foreground text-xs">{fmtDay(o.cut.at)}</div>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-sm">
                        {o.fgReceived ? (
                          <>
                            {qty(o.fgReceived.qty)} pcs
                            <div className="text-muted-foreground text-xs">{fmtDay(o.fgReceived.at)}</div>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Timeline steps={i.ledger} />
    </div>
  )
}
