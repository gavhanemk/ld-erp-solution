'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bar, BarChart, CartesianGrid, LabelList, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartTip, TONE, inr, markLabel } from '@/components/dashboard/DashKit'
import type { HomeData, TrendPoint } from './types'

/**
 * The dashboard's three charts (9 Dec 2026, the owner): orders in against
 * orders out, production made against its target, money in against money out.
 * Each says its point in one plain sentence above it; the bars only back it
 * up. One unit a chart, values on the bars, a clear line when there is
 * nothing to draw, and a bar opens the list it is made of.
 */

const pcs = (n: number) => `${Math.round(n).toLocaleString('en-IN')} pcs`
const qty = (n: number) => Math.round(n).toLocaleString('en-IN')
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
/** ₹ for an axis, short enough for one line: ₹38 L, ₹1.2 Cr, ₹45 K. */
const axisInr = (v: number) => {
  const a = Math.abs(v)
  const short = (n: number) => (n >= 10 ? String(Math.round(n)) : String(+n.toFixed(1)))
  if (a >= 1e7) return `₹${short(a / 1e7)} Cr`
  if (a >= 1e5) return `₹${short(a / 1e5)} L`
  if (a >= 1e3) return `₹${short(a / 1e3)} K`
  return `₹${Math.round(a)}`
}

/** The days a bar of the trend stands for, clipped to the period: for the list it opens. */
function rangeOf(key: string, bucket: HomeData['period']['bucket'], period: HomeData['period']) {
  const day = (d: Date) => d.toISOString().slice(0, 10)
  let from = key
  let to = key
  if (bucket === 'week') {
    const end = new Date(`${key}T00:00:00Z`)
    end.setUTCDate(end.getUTCDate() + 6)
    to = day(end)
  } else if (bucket === 'month') {
    from = `${key}-01`
    const end = new Date(`${key}-01T00:00:00Z`)
    end.setUTCMonth(end.getUTCMonth() + 1)
    end.setUTCDate(0)
    to = day(end)
  }
  if (from < period.from) from = period.from
  if (to > period.to) to = period.to
  return { from, to }
}

const bucketWord = (b: HomeData['period']['bucket']) => (b === 'day' ? 'day' : b === 'week' ? 'week' : 'month')

/** A chart's one plain sentence, and the chart under it. */
export function Takeaway({ children, tone = 'text-foreground', flush = false }: { children: React.ReactNode; tone?: string; flush?: boolean }) {
  return (
    <p data-takeaway className={`${flush ? '' : 'mb-3'} text-sm font-medium leading-snug ${tone}`}>
      {children}
    </p>
  )
}

/** No data: said plainly, with where to put it right. */
export function NoData({ text, href, action }: { text: string; href?: string; action?: string }) {
  return (
    <div className="flex h-[220px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border px-4 text-center text-sm text-muted-foreground">
      <span>{text}</span>
      {href && action && (
        <Link href={href} className="text-primary text-xs font-medium hover:underline">
          {action}
        </Link>
      )}
    </div>
  )
}

const axis = { fontSize: 11, fill: 'hsl(var(--muted-foreground))' }

/* ─────────────── 1. Orders in vs orders out ─────────────── */

export function OrdersInOut({ data }: { data: HomeData }) {
  const router = useRouter()
  const [unit, setUnit] = useState<'value' | 'pieces'>('value')
  const s = data.sales
  if (!s) return null
  const inKey = unit === 'value' ? 'booked' : 'bookedPcs'
  const outKey = unit === 'value' ? 'dispatched' : 'dispatchedPcs'
  const fmt = unit === 'value' ? inr : qty
  const rows = data.trend.map((t) => ({ ...t, in: Number(t[inKey as keyof TrendPoint] ?? 0), out: Number(t[outKey as keyof TrendPoint] ?? 0) }))
  const booked = s.booked
  const out = s.dispatched
  const gap = booked.value - out.value
  const open = (series: 'in' | 'out', key: string) => {
    const r = rangeOf(key, data.period.bucket, data.period)
    router.push(`${series === 'in' ? '/sales/orders' : '/sales/challan'}?from=${r.from}&to=${r.to}`)
  }

  if (!booked.value && !out.value)
    return <NoData text="No sales order booked and nothing dispatched in this period." href="/sales/orders" action="Open Sales Orders" />
  return (
    <>
      <div className="mb-3 flex items-start justify-between gap-3">
        <Takeaway tone={gap > 0 ? 'text-foreground' : 'text-emerald-500'} flush>
          Booked {inr(booked.value)} ({pcs(booked.pieces)}), dispatched {inr(out.value)} ({pcs(out.pieces)}) —{' '}
          {Math.abs(gap) < 1 ? 'the order book held steady.' : gap > 0 ? `the order book grew by ${inr(gap)}.` : `the order book came down by ${inr(-gap)}.`}
        </Takeaway>
        <div className="flex shrink-0 rounded-md border border-border p-0.5 text-[11px]" role="tablist" aria-label="Show in">
          {(['value', 'pieces'] as const).map((u) => (
            <button
              key={u}
              type="button"
              role="tab"
              aria-selected={unit === u}
              onClick={() => setUnit(u)}
              className={`rounded px-2 py-0.5 font-medium ${unit === u ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {u === 'value' ? '₹' : 'Pieces'}
            </button>
          ))}
        </div>
      </div>
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={rows} margin={{ top: 18, right: 4, left: 0, bottom: 0 }} barGap={2}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          <YAxis tick={axis} tickLine={false} axisLine={false} width={60} tickFormatter={(v) => (unit === 'value' ? axisInr : qty)(Number(v))} />
          <Tooltip content={<ChartTip money={unit === 'value'} />} cursor={{ fill: 'hsl(var(--secondary))', opacity: 0.5 }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
          <Bar name={unit === 'value' ? 'Booked' : 'Booked pcs'} dataKey="in" fill={TONE.blue} radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={(d: { key?: string }) => d.key && open('in', d.key)}>
            <LabelList dataKey="in" content={markLabel(TONE.blue, fmt)} />
          </Bar>
          <Bar name={unit === 'value' ? 'Dispatched' : 'Dispatched pcs'} dataKey="out" fill={TONE.teal} radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={(d: { key?: string }) => d.key && open('out', d.key)}>
            <LabelList dataKey="out" content={markLabel(TONE.teal, fmt)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1 text-[11px] text-muted-foreground">Each bar a {bucketWord(data.period.bucket)} · before GST · click a bar for its orders or challans</p>
    </>
  )
}

/* ─────────────── 2. Production: made against target ─────────────── */

export function MadeVsTarget({ data }: { data: HomeData }) {
  const router = useRouter()
  const pr = data.production
  if (!pr) return null
  const days = pr.fortnight.map((d) => ({
    ...d,
    label: new Date(`${d.day}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
  }))
  const target = days.reduce((t, d) => t + d.target, 0)
  const made = days.reduce((t, d) => t + d.achieved, 0)
  const rejected = days.reduce((t, d) => t + d.rejection, 0)

  if (!target && !made) {
    return <NoData text="No production entered in the last 14 days, and no target set." href="/production/floor" action="Enter today's production on the Production Floor" />
  }
  return (
    <>
      <Takeaway tone={target && made < target ? 'text-amber-500' : 'text-foreground'}>
        {target
          ? `Made ${pcs(made)} of ${pcs(target)} in the last 14 days (${pct(made, target)}%)`
          : `Made ${pcs(made)} in the last 14 days — no target set`}
        {rejected ? ` · ${pcs(rejected)} rejected (${pct(rejected, made + rejected)}%)` : ''}.
      </Takeaway>
      {!target && (
        <p className="-mt-2 mb-2 text-[11px] text-muted-foreground">
          <Link href="/production/floor" className="text-primary hover:underline">
            Set a daily target on the Production Floor
          </Link>{' '}
          to see how far each day got.
        </p>
      )}
      <ResponsiveContainer width="100%" height={240}>
        <BarChart data={days} margin={{ top: 18, right: 4, left: 0, bottom: 0 }} barGap={2}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval={1} />
          <YAxis tick={axis} tickLine={false} axisLine={false} width={44} tickFormatter={(v) => qty(Number(v))} />
          <Tooltip content={<ChartTip money={false} />} cursor={{ fill: 'hsl(var(--secondary))', opacity: 0.5 }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
          {target > 0 && (
            <Bar name="Target pcs" dataKey="target" fill="#cbd5e1" radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/production/floor')}>
              <LabelList dataKey="target" content={markLabel('#64748b', qty)} />
            </Bar>
          )}
          <Bar name="Made pcs" dataKey="achieved" fill={TONE.teal} radius={[3, 3, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={() => router.push('/production/floor')}>
            <LabelList dataKey="achieved" content={markLabel(TONE.teal, qty)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <p className="mt-1 text-[11px] text-muted-foreground">Each bar a day · pieces · click a bar for the Production Floor</p>
    </>
  )
}

/* ─────────────── 3. Money in vs money out ─────────────── */

/**
 * An axis in even, round steps (₹5 L, ₹10 L, ₹20 L…) with room above the
 * tallest bar and below the deepest, so the values on them clear the dates.
 */
function evenScale(up: number, down: number) {
  const span = Math.max(up, down) || 1
  const rough = span / 3
  const power = 10 ** Math.floor(Math.log10(rough))
  const f = rough / power
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * power
  const top = up > 0 ? Math.ceil((up * 1.12) / step) * step : 0
  const bottom = down > 0 ? -Math.ceil((down * 1.3) / step) * step : 0
  const ticks: number[] = []
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(Math.round(v))
  return { top, bottom, ticks }
}

/** One of the three money figures over the chart, with a coloured edge. */
function MoneyStat({ label, value, tone, foot }: { label: string; value: string; tone: string; foot: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-secondary/30 px-3 py-2.5" style={{ borderLeftColor: tone, borderLeftWidth: 3 }}>
      <p className="truncate text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate text-lg font-semibold tabular-nums text-foreground">{value}</p>
      <p className="truncate text-[11px] text-muted-foreground" title={foot}>
        {foot}
      </p>
    </div>
  )
}

export function MoneyInOut({ data }: { data: HomeData }) {
  const router = useRouter()
  const m = data.money
  if (!m) return null
  // Money in stands above the line and money out hangs below it, so each bar reads as that week's flow.
  const rows = data.trend.map((t) => ({ ...t, in: Number(t.collected ?? 0), out: -Number(t.paid ?? 0) }))
  const scale = evenScale(Math.max(0, ...rows.map((r) => r.in)), Math.max(0, ...rows.map((r) => -r.out)))
  const cin = m.collected.value
  const cout = m.paid.value
  const net = cin - cout
  const open = (series: 'in' | 'out', key: string) => {
    const r = rangeOf(key, data.period.bucket, data.period)
    router.push(series === 'in' ? `/sales/payments?from=${r.from}&to=${r.to}` : '/purchase/payments')
  }

  if (!cin && !cout) return <NoData text="No money collected from customers and nothing paid to suppliers in this period." href="/sales/payments" action="Open Payments Received" />
  return (
    <>
      <Takeaway>
        Collected {inr(cin)}, paid {inr(cout)} —{' '}
        <span className={net < 0 ? 'text-rose-500' : 'text-emerald-500'}>
          {Math.abs(net) < 1 ? 'as much came in as went out.' : net > 0 ? `${inr(net)} more came in than went out.` : `${inr(-net)} more went out than came in.`}
        </span>
      </Takeaway>
      <div className="mb-4 grid grid-cols-3 gap-2">
        <MoneyStat label="Money in" value={inr(cin)} tone={TONE.emerald} foot={`from customers · before ${inr(m.collected.previous)}`} />
        <MoneyStat label="Money out" value={inr(cout)} tone={TONE.rose} foot={`to suppliers · before ${inr(m.paid.previous)}`} />
        <MoneyStat
          label="Net"
          value={net > 0 ? `+${inr(net)}` : inr(net)}
          tone={net < 0 ? TONE.rose : TONE.emerald}
          foot={net < 0 ? 'more went out than came in' : 'more came in than went out'}
        />
      </div>
      <ResponsiveContainer width="100%" height={250}>
        <BarChart data={rows} stackOffset="sign" margin={{ top: 20, right: 8, left: 0, bottom: 6 }} maxBarSize={48}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={axis} tickLine={false} axisLine={false} interval="preserveStartEnd" />
          {/* Room above the tallest bar and below the deepest, so their values clear the dates. */}
          <YAxis
            tick={axis}
            tickLine={false}
            axisLine={false}
            width={60}
            tickFormatter={(v) => axisInr(Number(v))}
            domain={[scale.bottom, scale.top]}
            ticks={scale.ticks}
          />
          <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.6} />
          <Tooltip content={<ChartTip />} cursor={{ fill: 'hsl(var(--secondary))', opacity: 0.5 }} />
          <Bar name="Money in" dataKey="in" stackId="flow" fill={TONE.emerald} radius={[4, 4, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={(d: { key?: string }) => d.key && open('in', d.key)}>
            <LabelList dataKey="in" content={markLabel(TONE.emerald, inr)} />
          </Bar>
          <Bar name="Money out" dataKey="out" stackId="flow" fill={TONE.rose} radius={[4, 4, 0, 0]} isAnimationActive={false} cursor="pointer" onClick={(d: { key?: string }) => d.key && open('out', d.key)}>
            <LabelList dataKey="out" content={markLabel(TONE.rose, inr, { below: true })} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: TONE.emerald }} />
            Money in (above the line)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: TONE.rose }} />
            Money out (below)
          </span>
        </span>
        <span>Each bar a {bucketWord(data.period.bucket)} · click a bar for its receipts or payments</span>
      </div>
    </>
  )
}
