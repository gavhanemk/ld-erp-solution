'use client'

import { useRouter } from 'next/navigation'
import { Bar, BarChart, CartesianGrid, LabelList, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartTip, TONE, inr, markLabel } from '@/components/dashboard/DashKit'
import { NoData, Takeaway } from '@/components/home/HomeBars'

/** ₹ for an axis, short enough for one line: ₹38 L, ₹1.2 Cr, ₹45 K. */
const axisInr = (v: number) => {
  const a = Math.abs(v)
  const short = (n: number) => (n >= 10 ? String(Math.round(n)) : String(+n.toFixed(1)))
  if (a >= 1e7) return `₹${short(a / 1e7)} Cr`
  if (a >= 1e5) return `₹${short(a / 1e5)} L`
  if (a >= 1e3) return `₹${short(a / 1e3)} K`
  return `₹${Math.round(a)}`
}
const axis = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' }

/**
 * Buying over time, numbers first (owner, 11 Dec 2026): value ordered against
 * value received, as bars with the value written on them, in one unit (₹).
 * The sentence above says the point; a bar opens the orders. Replaces the
 * area chart that set rupees against an order count on two scales.
 */
export function BuyingBars({
  data,
  bucket,
}: {
  data: Array<{ key: string; label: string; ordered: number; received: number; orders: number }>
  bucket: 'day' | 'week' | 'month'
}) {
  const router = useRouter()
  const ordered = data.reduce((t, d) => t + d.ordered, 0)
  const received = data.reduce((t, d) => t + d.received, 0)
  const orders = data.reduce((t, d) => t + d.orders, 0)
  if (!ordered && !received) return <NoData text="Nothing was ordered or received in this period." href="/purchase/orders" action="Open Purchase Orders" />
  const share = ordered > 0 ? Math.round((received / ordered) * 100) : 0
  return (
    <>
      <Takeaway>
        Ordered {inr(ordered)} on {orders} {orders === 1 ? 'order' : 'orders'}, received {inr(received)}
        {ordered > 0 ? ` — ${share}% of what was ordered has come in.` : '.'}
      </Takeaway>
      <ResponsiveContainer width="100%" height={250}>
        <BarChart data={data} margin={{ top: 18, right: 4, left: 0, bottom: 0 }} barGap={2}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          <YAxis tick={axis} tickLine={false} axisLine={false} width={60} tickFormatter={(v) => axisInr(Number(v))} />
          <Tooltip content={<ChartTip />} cursor={{ fill: 'hsl(var(--secondary))', opacity: 0.5 }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
          <Bar name="Ordered" dataKey="ordered" fill={TONE.blue} radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/purchase/orders')}>
            <LabelList dataKey="ordered" content={markLabel(TONE.blue, inr)} />
          </Bar>
          <Bar name="Received" dataKey="received" fill={TONE.teal} radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/purchase/grn')}>
            <LabelList dataKey="received" content={markLabel(TONE.teal, inr)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1 text-[11px] text-muted-foreground">
        Each bar a {bucket} · before GST · click a bar for the orders or the receipts
      </p>
    </>
  )
}
