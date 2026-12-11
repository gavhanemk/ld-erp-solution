'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle, AlertTriangle, BarChart3, CalendarClock, CheckCircle2, IndianRupee, Layers, ListChecks,
  ListOrdered, Package, PackageCheck, PackageOpen, Receipt, RefreshCw, Ruler, Table2, Tags, Timer, Truck,
  Users, Wallet,
} from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { DashCard, TONE, inr, qtyFmt } from '@/components/dashboard/DashKit'
import { ActionTag, ChangeTag, Figure, MiniTable } from '@/components/dashboard/DashFigures'
import { Takeaway } from '@/components/home/HomeBars'
import { BreakdownTable, ScheduleBars } from '@/components/purchase/PurchaseDashboardCharts'
import { BuyingBars, SupplierRanking } from '@/components/purchase/PurchaseDashboardBars'
import {
  ChaseList, ChaseTabs, PriceWatchList, SupplierScorecard, TopItemsTable,
  type ChaseTab, type PurchaseDashboard,
} from '@/components/purchase/PurchaseDashboardTables'
import { SmartSelect } from '@/components/ui/SmartSelect'

/**
 * Purchase at a glance, numbers first (owner, 11 Dec 2026, under the home
 * dashboard's rules of 9 Dec): what needs doing now, eight key figures, the
 * road from indent to payment and the categories as tables, quantity unit by
 * unit, three charts that each say their point in a sentence, then the lists
 * to act on.
 *
 * What is open, late, unsent or unbilled is as of now, whatever the period —
 * an order raised in March that is still late is the one to see. What was
 * ordered, from whom and of what is for the chosen period. Metres and pieces
 * never add up: quantity is always unit by unit. A supplier or category
 * picked anywhere narrows the whole page.
 */

const rupees = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
/** A share as a bar and a figure, for a table's last column. */
const ShareBar = ({ pct }: { pct: number | null }) =>
  pct == null ? (
    <span className="text-muted-foreground">—</span>
  ) : (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="bg-secondary hidden h-1.5 w-20 overflow-hidden rounded-full sm:block" aria-hidden>
        <span className="bg-primary block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
      </span>
      <span className="w-10 text-right">{pct}%</span>
    </span>
  )

const PERIODS = [
  { days: 7, label: '7D' },
  { days: 30, label: '30D' },
  { days: 90, label: '90D' },
  { days: 365, label: '1Y' },
]

/** Today on the Indian calendar, and the day `days - 1` before it, as YYYY-MM-DD. */
function periodDates(days: number) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const start = new Date(`${today}T00:00:00Z`)
  start.setUTCDate(start.getUTCDate() - (days - 1))
  return { from: start.toISOString().slice(0, 10), to: today }
}

export default function PurchaseDashboardPage() {
  const [data, setData] = useState<PurchaseDashboard | null>(null)
  const [days, setDays] = useState(30)
  const [supplier, setSupplier] = useState('')
  const [category, setCategory] = useState('')
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<ChaseTab>('overdue')
  const tabChosen = useRef(false)

  // The view the address asked for, read once — straight off window.location,
  // as the order list does, rather than opting the page into Suspense.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const d = Number(p.get('days'))
    if (PERIODS.some((x) => x.days === d)) setDays(d)
    setSupplier(p.get('supplier') ?? '')
    setCategory(p.get('category') ?? '')
    setReady(true)
  }, [])

  const latest = useRef(0)
  const load = useCallback(async () => {
    const id = ++latest.current
    setLoading(true)
    setError(null)
    try {
      const { from, to } = periodDates(days)
      const qs = new URLSearchParams({ from, to })
      if (supplier) qs.set('supplierId', supplier)
      if (category) qs.set('categoryId', category)
      const res = await api.get<{ data: PurchaseDashboard }>(`/purchase/orders-dashboard?${qs}`)
      if (id !== latest.current) return
      setData(res.data)
      // Open the chase list on whatever needs doing first, until somebody picks.
      if (!tabChosen.current) {
        const n = res.data.now
        setTab(n.overdue.length ? 'overdue' : n.dueSoon.length ? 'dueSoon' : n.unbilled.length ? 'unbilled' : n.drafts.length ? 'drafts' : 'overdue')
      }
    } catch (err) {
      if (id !== latest.current) return
      setError(
        err instanceof ApiError
          ? err.status === 403
            ? 'Your role does not allow viewing purchase.'
            : err.message
          : 'Could not reach the server. Is the API running?',
      )
    } finally {
      if (id === latest.current) setLoading(false)
    }
  }, [days, supplier, category])

  useEffect(() => {
    if (!ready) return
    void load()
    const url = new URLSearchParams({ days: String(days) })
    if (supplier) url.set('supplier', supplier)
    if (category) url.set('category', category)
    window.history.replaceState(null, '', `${window.location.pathname}?${url}`)
  }, [ready, load, days, supplier, category])

  const pickSupplier = (id: string) => setSupplier((s) => (s === id ? '' : id))
  const pickCategory = (id: string) => setCategory((c) => (c === id ? '' : id))
  /** Straight to the orders behind a figure. */
  const chase = (t: ChaseTab) => {
    tabChosen.current = true
    setTab(t)
    requestAnimationFrame(() => document.getElementById('orders-to-chase')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  const n = data?.now.kpis
  const a = data?.analysis
  const k = a?.kpis
  const supplierName = data?.options.suppliers.find((s) => s.id === supplier)?.name
  const categoryName = data?.options.categories.find((c) => c.id === category)?.name
  const scope = [supplierName, categoryName].filter(Boolean).join(' · ')
  const periodWords = days === 365 ? 'the last year' : `the last ${days} days`

  const todo: Array<{ text: string; tone: 'rose' | 'amber'; href?: string; onClick?: () => void }> = []
  if (n) {
    if (n.overdueOrders) todo.push({ text: `${n.overdueOrders} ${n.overdueOrders === 1 ? 'order' : 'orders'} late · ${inr(n.overdueValue)}`, tone: 'rose', onClick: () => chase('overdue') })
    if (n.unbilledOrders) todo.push({ text: `${n.unbilledOrders} ${n.unbilledOrders === 1 ? 'delivery' : 'deliveries'} to bill · ${inr(n.unbilledValue)}`, tone: 'amber', onClick: () => chase('unbilled') })
    if (n.indentLines) todo.push({ text: `${n.indentLines} indent ${n.indentLines === 1 ? 'line' : 'lines'} to order`, tone: 'amber', href: '/reports/indent-against-po' })
    if (n.drafts) todo.push({ text: `${n.drafts} ${n.drafts === 1 ? 'order' : 'orders'} not sent`, tone: 'amber', onClick: () => chase('drafts') })
    if (n.dueThisWeek) todo.push({ text: `${n.dueThisWeek} due this week · ${inr(n.dueThisWeekValue)}`, tone: 'amber', onClick: () => chase('dueSoon') })
    if (n.noDate) todo.push({ text: `${n.noDate} open ${n.noDate === 1 ? 'PO has' : 'POs have'} no wanted-by date`, tone: 'amber', href: '/purchase/orders' })
  }

  return (
    <div className="space-y-5">
      {/* Title on the left, the filters and the period on the right. */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">Purchase Dashboard</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Open POs as of now · buying over {periodWords}
            {scope ? ` · ${scope}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card pl-3 pr-1 shadow-sm">
            <Truck size={14} className="text-muted-foreground" />
            <SmartSelect
              className="h-full max-w-[11rem] cursor-pointer bg-transparent pr-1 text-sm text-foreground outline-none"
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              aria-label="Supplier"
            >
              <option value="">All suppliers</option>
              {data?.options.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SmartSelect>
          </div>
          <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-card pl-3 pr-1 shadow-sm">
            <Layers size={14} className="text-muted-foreground" />
            <SmartSelect
              className="h-full max-w-[10rem] cursor-pointer bg-transparent pr-1 text-sm text-foreground outline-none"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Category"
            >
              <option value="">All categories</option>
              {data?.options.categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SmartSelect>
          </div>
          <div className="flex rounded-lg border border-border bg-card p-0.5 shadow-sm" role="tablist" aria-label="Period">
            {PERIODS.map((p) => (
              <button
                key={p.days}
                type="button"
                role="tab"
                aria-selected={days === p.days}
                onClick={() => setDays(p.days)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  days === p.days ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button className="btn-ghost h-9" onClick={() => void load()} disabled={loading} title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}

      {!data || !n || !a || !k ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="glass-card h-32 animate-pulse rounded-xl" />
          ))}
        </div>
      ) : (
        <div className={`space-y-5 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {/* ── What needs doing now ── */}
          <section aria-label="To do now" className="glass-card flex flex-wrap items-center gap-2 rounded-xl px-4 py-3">
            <span className="text-foreground mr-1 text-sm font-semibold">To do now</span>
            {todo.length ? (
              todo.map((t) =>
                t.href ? (
                  <Link key={t.text} href={t.href} className="hover:opacity-80">
                    <ActionTag text={t.text} tone={t.tone} />
                  </Link>
                ) : (
                  <button key={t.text} type="button" onClick={t.onClick} className="hover:opacity-80">
                    <ActionTag text={t.text} tone={t.tone} />
                  </button>
                ),
              )
            ) : (
              <span className="flex items-center gap-1.5 text-sm text-emerald-500">
                <CheckCircle2 size={15} /> Nothing needs doing right now
              </span>
            )}
          </section>

          {/* ── Eight key figures ── */}
          <section aria-label="Key figures" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Figure
              icon={IndianRupee}
              tone={TONE.teal}
              label="Value ordered"
              value={inr(k.value)}
              sub={`${k.orders} ${k.orders === 1 ? 'order' : 'orders'} · ${k.suppliers} ${k.suppliers === 1 ? 'supplier' : 'suppliers'} · before GST`}
              foot={
                <>
                  <ChangeTag change={k.valueChange} good="none" /> on the {days === 365 ? 'year' : `${days} days`} before
                </>
              }
              href="/purchase/orders"
            />
            <Figure
              icon={PackageCheck}
              tone={TONE.sky}
              label="Goods received"
              value={inr(k.received)}
              sub={`${pctOf(k.received, k.value)}% of what was ordered`}
              foot="Into the store in the period"
              href="/purchase/grn"
            />
            <Figure
              icon={Receipt}
              tone={TONE.blue}
              label="Billed"
              value={inr(k.billed)}
              sub={`${pctOf(k.billed, k.value)}% of what was ordered`}
              foot="Supplier bills booked"
              href="/purchase/bills"
            />
            <Figure
              icon={Wallet}
              tone={TONE.emerald}
              label="Paid"
              value={inr(k.paid)}
              sub={`${pctOf(k.paid, k.value)}% of what was ordered`}
              foot="Paid to suppliers"
              href="/purchase/payments"
            />
            <Figure
              icon={PackageOpen}
              tone={TONE.violet}
              label="Open PO"
              value={String(n.openOrders)}
              sub={`${inr(n.openValue)} still to arrive`}
              foot={n.dueThisWeek ? `${n.dueThisWeek} due this week · ${inr(n.dueThisWeekValue)}` : 'Nothing due this week'}
              onClick={() => chase('dueSoon')}
            />
            <Figure
              icon={AlertTriangle}
              tone={TONE.rose}
              label="Late"
              value={String(n.overdueOrders)}
              alert={n.overdueOrders > 0}
              sub={n.overdueOrders ? `${inr(n.overdueValue)} of goods past their date` : 'Nothing past its date'}
              foot="Open the late orders"
              onClick={() => chase('overdue')}
            />
            <Figure
              icon={Receipt}
              tone={TONE.amber}
              label="Received, not billed"
              value={inr(n.unbilledValue)}
              sub={n.unbilledOrders ? `${n.unbilledOrders} ${n.unbilledOrders === 1 ? 'order' : 'orders'} · chase the bills` : 'Every delivery is billed'}
              foot="Open the deliveries waiting for a bill"
              onClick={() => chase('unbilled')}
            />
            <Figure
              icon={Timer}
              tone={TONE.emerald}
              label="Delivered on time"
              value={k.onTimeRate == null ? '—' : `${Math.round(k.onTimeRate * 100)}%`}
              sub={k.onTime + k.late ? `${k.onTime} of ${k.onTime + k.late} deliveries` : 'No dated deliveries yet'}
              foot={k.avgLead != null ? `${Math.round(k.avgLead)} days on average from order to goods` : 'Days to come: not enough deliveries yet'}
            />
          </section>

          {/* ── The road from indent to payment, and quantity unit by unit ── */}
          <div className="grid gap-5 xl:grid-cols-2">
            <DashCard icon={ListOrdered} title="From indent to payment" hint="Where the period's buying has got to" href="/reports/indent-against-po" hrefLabel="Indents">
              <MiniTable
                heads={[{ label: 'Stage' }, { label: 'Value (₹)', right: true }, { label: 'Count', right: true }, { label: '% of ordered', right: true }]}
                rows={[
                  [<Link key="i" href="/reports/indent-against-po" className="hover:text-primary hover:underline">Indent lines waiting</Link>, '—', `${n.indentLines} ${n.indentLines === 1 ? 'line' : 'lines'}`, <ShareBar key="p" pct={null} />],
                  [<Link key="o" href="/purchase/orders" className="hover:text-primary hover:underline">Ordered</Link>, rupees(k.value), `${k.orders} ${k.orders === 1 ? 'order' : 'orders'}`, <ShareBar key="p" pct={k.value ? 100 : 0} />],
                  [<Link key="r" href="/purchase/grn" className="hover:text-primary hover:underline">Goods received</Link>, rupees(k.received), '—', <ShareBar key="p" pct={pctOf(k.received, k.value)} />],
                  [<Link key="b" href="/purchase/bills" className="hover:text-primary hover:underline">Billed</Link>, rupees(k.billed), '—', <ShareBar key="p" pct={pctOf(k.billed, k.value)} />],
                  [<Link key="y" href="/purchase/payments" className="hover:text-primary hover:underline">Paid</Link>, rupees(k.paid), '—', <ShareBar key="p" pct={pctOf(k.paid, k.value)} />],
                ]}
                empty="Nothing to show for this period."
              />
            </DashCard>
            <DashCard icon={Ruler} title="Quantity by unit" hint="Metres with metres, pieces with pieces — ordered in the period, and how much has come">
              <MiniTable
                heads={[{ label: 'Unit' }, { label: 'Ordered', right: true }, { label: 'Received', right: true }, { label: 'Still to come', right: true }, { label: 'Value (₹)', right: true }]}
                rows={a.units.map((u) => [
                  u.uom || '—',
                  qtyFmt(u.orderedQty),
                  qtyFmt(u.receivedQty),
                  u.orderedQty - u.receivedQty > 0 ? qtyFmt(+(u.orderedQty - u.receivedQty).toFixed(3)) : '—',
                  rupees(u.value),
                ])}
                empty="Nothing was ordered in this period."
              />
            </DashCard>
          </div>

          {/* ── Category, sub-category and department (the owner, 30 Nov 2026) ── */}
          <DashCard icon={Table2} title="Category, sub-category and department" hint="Items, lines and value ordered — open a row to see what is inside it">
            <BreakdownTable categories={a.breakdown.categories} departments={a.breakdown.departments} />
          </DashCard>

          {/* ── Three charts, each with its point in a sentence ── */}
          <div className="grid gap-5 xl:grid-cols-3">
            <DashCard className="xl:col-span-2" icon={BarChart3} title="Buying over time" hint={`Value ordered and received each ${data.period.bucket}`} href="/purchase/orders" hrefLabel="Orders">
              <BuyingBars data={a.trend} bucket={data.period.bucket} />
            </DashCard>
            <DashCard icon={CalendarClock} title="When the goods are due" hint="Value still to arrive on open POs — pick a bar for its orders">
              <Takeaway tone={n.overdueOrders ? 'text-rose-500' : 'text-foreground'}>
                {n.openOrders
                  ? `${inr(n.openValue)} still to arrive on ${n.openOrders} open ${n.openOrders === 1 ? 'PO' : 'POs'}${n.overdueOrders ? ` — ${inr(n.overdueValue)} of it is late.` : ', none of it late.'}`
                  : 'No open PO is waiting on goods.'}
              </Takeaway>
              <ScheduleBars
                what={{ one: 'open PO', many: 'open POs' }}
                data={data.now.schedule}
                onPick={(key) => {
                  if (key === 'overdue') chase('overdue')
                  else if (key === 'week' || key === 'next') chase('dueSoon')
                }}
              />
            </DashCard>
          </div>

          <div className="grid gap-5 xl:grid-cols-3">
            <DashCard className="xl:col-span-2" icon={Users} title="Biggest suppliers" hint="Value ordered in the period — pick one to see only them">
              <Takeaway>
                {a.suppliers[0] && k.value
                  ? `${a.suppliers[0].name} takes ${pctOf(a.suppliers[0].value, k.value)}% of the period's ordering (${inr(a.suppliers[0].value)}).`
                  : 'No supplier has an order in this period.'}
              </Takeaway>
              <SupplierRanking data={a.suppliers} total={k.value} active={supplier} onPick={pickSupplier} />
            </DashCard>
            <DashCard icon={Timer} title="How long goods take" hint="Orders by days from the order to its first delivery">
              <MiniTable
                heads={[{ label: 'Days to first delivery' }, { label: 'Orders', right: true }, { label: '% of orders', right: true }]}
                rows={a.leadTime.map((l) => [l.label, String(l.orders), <ShareBar key="p" pct={pctOf(l.orders, a.leadTime.reduce((t, x) => t + x.orders, 0))} />])}
                empty="No delivery yet to measure."
              />
              {k.avgLead != null && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Average <span className="font-semibold text-foreground">{Math.round(k.avgLead)} days</span> from order to first delivery
                </p>
              )}
            </DashCard>
          </div>

          {/* ── Suppliers and items first (owner, 11 Dec 2026), then the lists to act on ── */}
          <DashCard icon={Users} title="Supplier scorecard" hint="What was ordered in the period, how they delivered, and what is outstanding with each today — sort by any column" href="/masters/suppliers" hrefLabel="Suppliers">
            <SupplierScorecard rows={a.scorecard} active={supplier} onPick={pickSupplier} />
          </DashCard>

          <DashCard icon={Package} title="Most-ordered items" hint="Quantity in its own unit, and the value behind it">
            <TopItemsTable rows={a.topItems} total={k.value} />
          </DashCard>

          {/* ── The lists to act on ── */}
          <div className="grid gap-5 xl:grid-cols-3">
            <div id="orders-to-chase" className="scroll-mt-4 xl:col-span-2">
              <DashCard
                className="h-full"
                icon={ListChecks}
                title="Orders to chase"
                hint="Late, due soon, not sent, or in the gate without a bill — open one to act on it"
                action={<ChaseTabs now={data.now} tab={tab} onTab={(t) => { tabChosen.current = true; setTab(t) }} />}
              >
                <ChaseList now={data.now} tab={tab} />
              </DashCard>
            </div>
            <DashCard icon={Tags} title="Price watch" hint="The last rate against the usual one, for items bought more than once">
              <PriceWatchList rows={a.priceWatch} />
            </DashCard>
          </div>
        </div>
      )}
    </div>
  )
}
