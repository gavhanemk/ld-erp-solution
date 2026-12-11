'use client'

import { useRouter } from 'next/navigation'
import { Bar, BarChart, CartesianGrid, LabelList, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartTip, TONE, inr } from '@/components/dashboard/DashKit'
import { NoData, Takeaway } from '@/components/home/HomeBars'

const axis = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' }
/** At most this many periods: past it, neighbouring days or weeks are put together. */
const MOST = 12

type Point = { key: string; label: string; ordered: number; received: number; orders: number }

/**
 * The trend as at most twelve periods: thirty days become five weeks, ninety
 * days stay weeks (two at a time past twelve), a year stays months. Periods
 * before the first purchase are left off, so the chart starts where the
 * buying does.
 */
function periodsOf(data: Point[], bucket: 'day' | 'week' | 'month'): Point[] {
  const first = data.findIndex((d) => d.ordered || d.received)
  const live = first < 0 ? [] : data.slice(first)
  if (live.length <= MOST) return live
  // Days a week at a time; weeks or months just enough of them together to stay within twelve.
  const size = bucket === 'day' ? 7 : Math.ceil(live.length / MOST)
  const out: Point[] = []
  for (let i = 0; i < live.length; i += size) {
    const part = live.slice(i, i + size)
    const a = part[0].label
    const b = part[part.length - 1].label
    out.push({
      key: part[0].key,
      label: a === b ? a : `${a} – ${b}`,
      ordered: part.reduce((t, p) => t + p.ordered, 0),
      received: part.reduce((t, p) => t + p.received, 0),
      orders: part.reduce((t, p) => t + p.orders, 0),
    })
  }
  return out
}

/** A value at the end of its bar, on the bar's own line: never on top of another. */
const endLabel = (colour: string) =>
  function EndLabel(props: any) {
    const { x, y, width = 0, height = 0, value } = props
    const v = Number(value)
    if (!v || x === undefined || y === undefined) return null
    return (
      <text x={Number(x) + Number(width) + 6} y={Number(y) + Number(height) / 2} dominantBaseline="central" fontSize={11} fontWeight={600} fill={colour}>
        {inr(v)}
      </text>
    )
  }

/**
 * Buying over time, numbers first (owner, 11 Dec 2026): value ordered against
 * value received, one row a period, each value at the end of its own bar so
 * none can sit on another, in one unit (₹). The sentence above says the
 * point; a bar opens the orders or the receipts. Replaces the area chart on
 * two scales, then thirty slivers of columns whose figures ran into each
 * other ("not readable").
 */
export function BuyingBars({ data, bucket }: { data: Point[]; bucket: 'day' | 'week' | 'month' }) {
  const router = useRouter()
  const ordered = data.reduce((t, d) => t + d.ordered, 0)
  const received = data.reduce((t, d) => t + d.received, 0)
  const orders = data.reduce((t, d) => t + d.orders, 0)
  if (!ordered && !received) return <NoData text="Nothing was ordered or received in this period." href="/purchase/orders" action="Open Purchase Orders" />
  const rows = periodsOf(data, bucket)
  const grouped = rows.length < data.length && rows.some((r) => r.label.includes('–'))
  const share = ordered > 0 ? Math.round((received / ordered) * 100) : 0
  return (
    <>
      <Takeaway>
        Ordered {inr(ordered)} on {orders} {orders === 1 ? 'order' : 'orders'}, received {inr(received)}
        {ordered > 0 ? ` — ${share}% of what was ordered has come in.` : '.'}
      </Takeaway>
      <ResponsiveContainer width="100%" height={rows.length * 46 + 44}>
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 88, left: 0, bottom: 0 }} barGap={3} barCategoryGap={10}>
          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border))" />
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="label" tick={axis} tickLine={false} axisLine={false} width={grouped ? 118 : 74} />
          <Tooltip content={<ChartTip />} cursor={{ fill: 'hsl(var(--secondary))', opacity: 0.5 }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
          <Bar name="Ordered" dataKey="ordered" fill={TONE.blue} barSize={14} minPointSize={2} radius={[0, 3, 3, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/purchase/orders')}>
            <LabelList dataKey="ordered" content={endLabel(TONE.blue)} />
          </Bar>
          <Bar name="Received" dataKey="received" fill={TONE.teal} barSize={14} minPointSize={2} radius={[0, 3, 3, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/purchase/grn')}>
            <LabelList dataKey="received" content={endLabel(TONE.teal)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1 text-[11px] text-muted-foreground">
        One row a {grouped ? (bucket === 'day' ? 'week' : 'fortnight') : bucket} · before GST · click a bar for the orders or the receipts
      </p>
    </>
  )
}

/**
 * Biggest suppliers as a ranked list (owner, 11 Dec 2026: the chart was "not
 * readable" — one big supplier left the rest as slivers, names floated in
 * empty space). A row a supplier: its place, its whole name, a bar for its
 * share of the biggest that always shows, then value, orders and share lined
 * up on the right. A row narrows the page to that supplier, as the bars did.
 */
export function SupplierRanking({
  data,
  total,
  active,
  onPick,
}: {
  data: Array<{ id: string; name: string; value: number; orders: number }>
  total: number
  active: string
  onPick: (id: string) => void
}) {
  const rows = data.slice(0, 8)
  if (!rows.length) return <NoData text="No supplier has an order in this period." href="/purchase/orders" action="Open Purchase Orders" />
  const top = rows[0].value || 1
  return (
    <ol className="divide-border/60 divide-y">
      {rows.map((r, i) => {
        const share = total > 0 ? Math.round((r.value / total) * 100) : 0
        const dim = active && active !== r.id
        return (
          <li key={r.id} data-supplier-row>
            <button
              type="button"
              onClick={() => onPick(r.id)}
              aria-pressed={active === r.id}
              title={active === r.id ? 'Show every supplier again' : `Show only ${r.name}`}
              className={`hover:bg-secondary/60 grid w-full grid-cols-[1.75rem_minmax(7rem,13rem)_minmax(3rem,1fr)_auto] items-center gap-3 rounded-md px-2 py-2.5 text-left transition-colors ${dim ? 'opacity-45' : ''}`}
            >
              <span className="text-muted-foreground text-xs tabular-nums">{i + 1}</span>
              <span data-supplier-name className="text-foreground truncate text-sm font-medium" title={r.name}>
                {r.name}
              </span>
              <span className="bg-secondary h-2.5 overflow-hidden rounded-full" aria-hidden>
                <span data-supplier-bar className="bg-primary block h-full rounded-full" style={{ width: `max(4px, ${(r.value / top) * 100}%)` }} />
              </span>
              <span data-supplier-value className="w-44 text-right">
                <span className="text-foreground block text-sm font-semibold tabular-nums">{inr(r.value)}</span>
                <span className="text-muted-foreground block text-[11px] tabular-nums">
                  {r.orders.toLocaleString('en-IN')} {r.orders === 1 ? 'order' : 'orders'} · {share}%
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}
