'use client'
import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  AlarmClock,
  CalendarClock,
  ClipboardCheck,
  FileEdit,
  Hammer,
  PackageCheck,
  RefreshCw,
  Send,
  ShoppingCart,
  Warehouse,
  BarChart3,
} from 'lucide-react'
import { api, apiErrorMessage } from '@/lib/api'
import { ChartTip, DashCard, EmptyChart, KpiTile, markLabel, TONE } from '@/components/dashboard/DashKit'

/** The figures behind the dashboard (GET /sampling/dashboard), each counted by the list it opens. */
interface Board {
  late: number
  dueThisWeek: number
  draft: number
  onFloor: number
  qcDue: number
  withBuyer: number
  toHandOver: number
  toBuy: number
  leftovers: number
  stages: Array<{ key: string; label: string; count: number }>
}

/** Where each stage's bar opens. */
const STAGE_HREF: Record<string, string> = {
  draft: '/sampling/requests',
  making: '/sampling/in-progress',
  buyer: '/sampling/with-buyer',
  changes: '/sampling/requests',
  approved: '/sampling/approved',
  rejected: '/sampling/requests',
}
const STAGE_COLOUR: Record<string, string> = {
  draft: '#94a3b8',
  making: TONE.blue,
  buyer: TONE.violet,
  changes: TONE.amber,
  approved: TONE.emerald,
  rejected: TONE.rose,
}

/**
 * The Sampling dashboard (11 Dec 2026), numbers first under the owner's chart
 * rules: figures that each open their list, and one chart with a takeaway
 * line, values on its bars, and a click through to the requests behind a bar.
 */
export function SamplingDashboard() {
  const router = useRouter()
  const [board, setBoard] = useState<Board | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setBoard((await api.get<{ data: Board }>('/sampling/dashboard')).data)
    } catch (e) {
      setError(apiErrorMessage(e, 'Could not load the dashboard.'))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  const b = board
  const v = (n: number | undefined) => (n === undefined ? '—' : n)
  const open = (b?.stages ?? []).reduce((t, s) => t + s.count, 0)
  const top = [...(b?.stages ?? [])].sort((x, y) => y.count - x.count)[0]
  const takeaway = !b
    ? ''
    : b.late
      ? `${b.late} ${b.late === 1 ? 'request is' : 'requests are'} past the date the buyer wants ${b.late === 1 ? 'it' : 'them'}.`
      : top && top.count
        ? `Most open requests are ${top.label.toLowerCase()}: ${top.count} of ${open}.`
        : 'No open sample requests.'

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Sampling Dashboard</h1>
          <p className="page-subtitle">What needs doing across every sample. Each figure opens its list.</p>
        </div>
        <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
      </div>
      {error && (
        <p className="warn-text" role="alert">
          {error}
        </p>
      )}
      {/* Due dates first: the buyer is waiting on these. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile
          icon={AlarmClock}
          tone={TONE.rose}
          label="Late"
          value={v(b?.late)}
          valueClass={b?.late ? 'text-rose-600' : 'text-foreground'}
          sub="past the required date"
          href="/sampling/requests?due=late"
        />
        <KpiTile
          icon={CalendarClock}
          tone={TONE.amber}
          label="Due this week"
          value={v(b?.dueThisWeek)}
          sub="required in the next 7 days"
          href="/sampling/requests?due=week"
        />
        <KpiTile icon={FileEdit} tone="#64748b" label="Drafts" value={v(b?.draft)} sub="specification not released" href="/sampling/requests" />
        <KpiTile
          icon={ShoppingCart}
          tone={TONE.orange}
          label="Material to buy"
          value={v(b?.toBuy)}
          sub="lines still to order"
          href="/sampling/materials"
        />
        <KpiTile icon={Hammer} tone={TONE.blue} label="Being made" value={v(b?.onFloor)} sub="rounds on the floor" href="/sampling/floor" />
        <KpiTile icon={ClipboardCheck} tone={TONE.sky} label="QC due" value={v(b?.qcDue)} sub="making done, to inspect" href="/sampling/qc" />
        <KpiTile icon={Send} tone={TONE.violet} label="With the buyer" value={v(b?.withBuyer)} sub="to send, or awaiting the buyer" href="/sampling/with-buyer" />
        <KpiTile
          icon={PackageCheck}
          tone={TONE.emerald}
          label="To hand over"
          value={v(b?.toHandOver)}
          sub="approved, not accepted yet"
          href="/sampling/handover"
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <DashCard title="Open requests by stage" hint={takeaway} icon={BarChart3} href="/sampling/requests" hrefLabel="All requests">
          {b && open ? (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={b.stages} margin={{ top: 18, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="currentColor" strokeOpacity={0.08} />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                  <Tooltip content={<ChartTip money={false} />} cursor={{ fillOpacity: 0.06 }} />
                  <Bar
                    dataKey="count"
                    name="Requests"
                    radius={[6, 6, 0, 0]}
                    className="cursor-pointer"
                    onClick={(d: { key?: string; payload?: { key: string } }) =>
                      router.push(STAGE_HREF[d.payload?.key ?? d.key ?? 'draft'] ?? '/sampling/requests')
                    }
                  >
                    {b.stages.map((s) => (
                      <Cell key={s.key} fill={STAGE_COLOUR[s.key] ?? TONE.teal} />
                    ))}
                    {/* The value on each bar, as every dashboard shows it. */}
                    <LabelList dataKey="count" content={markLabel('#64748b', (n) => String(n))} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyChart h={256} text={loading ? 'Loading…' : 'No open sample requests.'} />
          )}
        </DashCard>
        <DashCard title="Material in the sample stores" hint="Held for samples now, and what is left over to close out." icon={Warehouse}>
          <div className="grid gap-3">
            <KpiTile
              compact
              icon={Warehouse}
              tone={TONE.teal}
              label="Leftovers to close out"
              value={v(b?.leftovers)}
              sub="requests that no longer need them"
              href="/sampling/leftovers"
            />
            <KpiTile
              compact
              icon={ShoppingCart}
              tone={TONE.orange}
              label="Lines still to buy"
              value={v(b?.toBuy)}
              sub="for rounds being made"
              href="/sampling/materials"
            />
          </div>
        </DashCard>
      </div>
    </div>
  )
}
