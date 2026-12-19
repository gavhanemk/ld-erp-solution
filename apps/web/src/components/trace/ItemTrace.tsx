'use client'

import { CheckCircle2, ClipboardList, Scissors, ShoppingCart, TrendingUp } from 'lucide-react'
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

/** One figure, with its icon badge — the item header's stat row. */
function Stat({ icon: Icon, tone, value, label }: { icon: React.ElementType; tone: string; value: React.ReactNode; label: string }) {
  return (
    <div className="border-border bg-card flex min-w-0 flex-1 items-center gap-3 rounded-xl border px-3.5 py-3">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>
        <Icon size={18} />
      </span>
      <div className="min-w-0">
        <div className="text-foreground truncate text-xl font-bold tabular-nums leading-tight">{value}</div>
        <div className="text-muted-foreground truncate text-xs">{label}</div>
      </div>
    </div>
  )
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
  const totalCut = i.orders.reduce((s, o) => s + (o.cut?.qty ?? 0), 0)
  const totalFg = i.orders.reduce((s, o) => s + (o.fgReceived?.qty ?? 0), 0)
  return (
    <div className="space-y-4">
      <div className="glass-card flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="min-w-0 sm:w-56 sm:shrink-0">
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
        <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            icon={ShoppingCart}
            tone="bg-primary/10 text-primary"
            value={qty(i.figures.orders)}
            label={i.figures.orders === 1 ? 'order issued to' : 'orders issued to'}
          />
          <Stat
            icon={TrendingUp}
            tone="bg-sky-500/10 text-sky-500"
            value={
              <>
                {qty(i.figures.issued)} <span className="text-sm font-medium text-muted-foreground">{it.unit}</span>
              </>
            }
            label="issued to production"
          />
          <Stat
            icon={Scissors}
            tone="bg-orange-500/10 text-orange-500"
            value={
              <>
                {qty(totalCut)} <span className="text-sm font-medium text-muted-foreground">{it.unit}</span>
              </>
            }
            label="total cut"
          />
          <Stat
            icon={CheckCircle2}
            tone="bg-teal-500/10 text-teal-500"
            value={
              <>
                {qty(totalFg)} <span className="text-sm font-medium text-muted-foreground">pcs</span>
              </>
            }
            label="finished goods in"
          />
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
