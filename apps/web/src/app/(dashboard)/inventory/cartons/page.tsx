'use client'

import { Fragment, Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, ArrowRightLeft, Boxes, CheckCircle2, ChevronDown, ChevronRight, Combine, Loader2, PackageMinus, PackageOpen, Pencil, Printer, ScanLine, Search, Split, Truck, X } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Scanner } from '@/components/packages/Scanner'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { openPrintTab } from '@/components/packages/packageTypes'
import { PackCartonDialog } from '@/components/inventory/cartons/PackCartonDialog'
import { PackAtStepDialog } from '@/components/inventory/cartons/PackAtStepDialog'
import { TakeOutDialog } from '@/components/inventory/cartons/TakeOutDialog'
import { MoveCartonDialog } from '@/components/inventory/cartons/MoveCartonDialog'
import { CartonChangeWindow, type CartonChange } from '@/components/inventory/cartons/CartonChangeDialogs'
import { printCartons, sizesLine, STATUS_LABEL, type Carton, type CartonOrder } from '@/components/inventory/cartons/cartonTypes'
import { Section } from '@/components/purchase/Section'
import { ActionMenu, type RowAction } from '@/components/tables/ActionMenu'
import { EASY_SIDEWAYS_BAR, ScrollableTable, TABLE_FOOT_ROOM } from '@/components/tables/ScrollableTable'
import { RowPanel } from '@/components/tables/RowPanel'
import { ReasonDialog } from '@/components/ui/ReasonDialog'

/*
 * Inventory → Finished Goods → Cartons: finished garments packed in the
 * store, each carton with its own sticker — what is in it by style, item and
 * size, and the order it is for — then loaded onto a delivery challan by
 * scanning or picking the cartons.
 */

interface Loading {
  dcId: string
  dcNumber: string
  status: string
  soId: string
  store: { id: string; name: string } | null
  /** In the order they were loaded: carton 1, 2, … of the packing list. */
  cartons: Array<Carton & { n: number }>
  /** Pieces scanned by their tag, not in a carton (barcodes Phase 4). */
  loose: Array<{ id: string; code: string; grade: string; size: string; what: string }>
  pieces: number
  bySize: Array<{ code: string; qty: number }>
}

type Done = { message: string; links?: Array<{ href: string; label: string }> }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const pcs = (n: number) => plural(n, 'pc', 'pcs')

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' }) : '—')
/** A cell's first line, and the small grey line under it — the purchase lists' two. */
const main = 'text-foreground text-[13px] leading-snug'
const under = 'text-muted-foreground text-[11px] leading-tight mt-0.5'
const ACTIONS_WIDTH = 64
/** The status tabs over the list, as Goods Receipt's: each with how many cartons it holds. */
const STATUS_TABS: Array<[string, string]> = [
  ['PACKED', 'In store'],
  ['DISPATCHED', 'Dispatched'],
  ['OPENED', 'Opened'],
  ['EMPTY', 'Empty'],
  ['ALL', 'All'],
]

export default function CartonsPage() {
  return (
    <Suspense fallback={null}>
      <Cartons />
    </Suspense>
  )
}

function Cartons() {
  const params = useSearchParams()
  const router = useRouter()
  const tab = params.get('tab') === 'dispatch' ? 'dispatch' : 'cartons'
  const [done, setDone] = useState<Done | null>(null)
  // Bumped when the Pack window closes, so the list behind reads its cartons again.
  const [listKey, setListKey] = useState(0)
  // Pack cartons at the Packing step (barcodes Phase 3): opened from the floor with ?pack=<MO>.
  const packMo = params.get('pack')

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h1 className="page-title">Cartons</h1>
          <p className="text-muted-foreground text-sm">Finished garments packed in the store, each carton with its own sticker, sent by scanning onto a delivery challan.</p>
        </div>
        <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="tablist" aria-label="Cartons">
          {(
            [
              ['cartons', 'Cartons'],
              ['dispatch', 'Dispatch'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => router.replace(key === 'dispatch' ? '/inventory/cartons?tab=dispatch' : '/inventory/cartons', { scroll: false })}
              className={cn('h-8 rounded-md px-3 text-sm font-semibold', tab === key ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground')}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {done && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-emerald-600" role="status">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <p className="font-medium">{done.message}</p>
          {done.links?.map((l, i) => (
            <Link key={l.href} href={l.href} target="_blank" className={cn('btn-secondary h-9 shrink-0', i === 0 && 'ml-auto')}>
              <Printer size={15} /> {l.label}
            </Link>
          ))}
          <button className={done.links?.length ? 'shrink-0' : 'ml-auto'} onClick={() => setDone(null)} aria-label="Dismiss">
            <X size={16} />
          </button>
        </div>
      )}
      {tab === 'cartons' ? <CartonList key={listKey} onDone={setDone} /> : <DispatchCartons onDone={setDone} />}
      {packMo && (
        <PackAtStepDialog
          moId={packMo}
          onClose={() => {
            // The cartons just closed show in the list behind.
            setListKey((k) => k + 1)
            router.replace('/inventory/cartons', { scroll: false })
          }}
          onDone={(message) => setDone({ message })}
        />
      )}
    </div>
  )
}

/** The cartons, in the store by default: what each holds, for which order, and where it is. */
function CartonList({ onDone }: { onDone: (d: { message: string }) => void }) {
  const [rows, setRows] = useState<Carton[] | null>(null)
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [status, setStatus] = useState('PACKED')
  const [q, setQ] = useState('')
  const [packing, setPacking] = useState(false)
  const [opening, setOpening] = useState<Carton | null>(null)
  // Beside today's Open (barcodes Phase 3): take some pieces out, or move the carton whole.
  const [takingOut, setTakingOut] = useState<Carton | null>(null)
  const [moving, setMoving] = useState<Carton | null>(null)
  // Edit contents, split, merge (28 Dec 2026): in the store, or on a draft challan.
  const [change, setChange] = useState<CartonChange | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openingBusy, setOpeningBusy] = useState(false)
  // The carton whose contents are open under its row.
  const [expanded, setExpanded] = useState<string | null>(null)
  const mayPack = can('inventory', 'create')
  const mayEdit = can('inventory', 'edit')

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status })
      if (q.trim()) qs.set('q', q.trim())
      const r = await api.get<{ data: Carton[]; counts: Record<string, number> }>(`/fg-cartons?${qs}`)
      setRows(r.data)
      setCounts(r.counts)
      setError(null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the cartons.')
    }
  }, [status, q])
  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 300 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  const open = async (reason: string) => {
    if (!opening) return
    setOpeningBusy(true)
    try {
      const r = await api.post<{ message: string }>(`/fg-cartons/${opening.id}/open`, { reason })
      setOpening(null)
      onDone({ message: r.message })
      void load()
    } catch (err) {
      setOpening(null)
      setError(err instanceof ApiError ? err.message : 'Could not open the carton.')
    } finally {
      setOpeningBusy(false)
    }
  }
  // What can be done to a carton still in the store, as the list pages offer it.
  const actionsFor = (c: Carton): RowAction[] => {
    if (c.status !== 'PACKED' && c.status !== 'OPEN') return []
    const items: RowAction[] = [
      { key: 'print', label: c.reprint ? 'Print its new sticker' : 'Print its sticker', icon: <Printer size={15} />, onClick: () => printCartons([c.id], openPrintTab()) },
    ]
    // Flexible until the invoice (28 Dec 2026, the owner): in the store, or on a draft challan, whose lines follow.
    if (mayEdit && (!c.challan || c.challan.status === 'DRAFT')) {
      items.push(
        { key: 'edit', label: 'Edit contents', icon: <Pencil size={15} />, onClick: () => setChange({ kind: 'edit', carton: c }) },
        { key: 'split', label: 'Split into a new carton', icon: <Split size={15} />, onClick: () => setChange({ kind: 'split', carton: c }) },
        { key: 'merge', label: 'Merge into another carton', icon: <Combine size={15} />, onClick: () => setChange({ kind: 'merge', carton: c }) },
      )
    }
    if (!c.challan && mayEdit) {
      items.push(
        { key: 'take-out', label: 'Take some pieces out', icon: <PackageMinus size={15} />, onClick: () => setTakingOut(c) },
        { key: 'move', label: 'Move to another store', icon: <ArrowRightLeft size={15} />, onClick: () => setMoving(c) },
        { key: 'open', label: 'Open the carton', icon: <PackageOpen size={15} />, danger: true, onClick: () => setOpening(c) },
      )
    }
    return items
  }

  const shown = rows ?? []
  // A search that finds nothing under this status says where it does find cartons (barcodes Phase 5).
  const STATUS_WORD: Record<string, string> = { PACKED: 'in store', DISPATCHED: 'dispatched', OPENED: 'opened', EMPTY: 'empty' }
  const elsewhere = Object.entries(STATUS_WORD)
    .filter(([k]) => k !== status && (counts[k] ?? 0) > 0)
    .map(([k, w]) => `${counts[k]} ${w}`)
  const noMatch =
    status === 'ALL' || !elsewhere.length ? 'No carton matches that.' : `Nothing ${STATUS_WORD[status] ?? ''} matches that. It finds ${elsewhere.join(', ')}: pick that in the list above.`
  return (
    <div className="glass-card overflow-hidden p-0">
      <div className="border-border flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <div className="border-border bg-secondary inline-flex flex-wrap rounded-lg border p-0.5" role="tablist" aria-label="Which cartons">
          {STATUS_TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={status === key}
              onClick={() => setStatus(key)}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-semibold', status === key ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground')}
            >
              {label}
              {key !== 'ALL' && (
                <span className={cn('rounded px-1.5 text-[11px] tabular-nums', status === key ? 'bg-primary/10 text-primary' : 'bg-card text-muted-foreground')}>{counts[key] ?? 0}</span>
              )}
            </button>
          ))}
        </div>
        <div className="border-border bg-secondary flex h-9 min-w-60 flex-1 items-center gap-2 rounded-lg border px-3">
          <Search size={14} className="text-muted-foreground" />
          <input
            className="text-foreground placeholder:text-muted-foreground flex-1 border-0 bg-transparent text-sm outline-none"
            placeholder="Search carton, style, item, order, customer, store or packing list…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search cartons"
            data-hotkey="search"
          />
        </div>
        {shown.some((c) => c.status === 'PACKED') && (
          <button className="btn-secondary h-9" onClick={() => printCartons(shown.filter((c) => c.status === 'PACKED').map((c) => c.id))}>
            <Printer size={15} /> Print stickers ({shown.filter((c) => c.status === 'PACKED').length})
          </button>
        )}
        {mayPack && (
          <button className="btn-primary h-9" onClick={() => setPacking(true)}>
            <Boxes size={15} /> Pack a carton
          </button>
        )}
      </div>
      {error && (
        <p className="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-500" role="alert">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}
      {opening && (
        <ReasonDialog
          title={`Open ${opening.code}?`}
          description={`Its ${opening.inside ?? opening.pieces} pcs go back loose in ${opening.store.name}, and the carton is done with.`}
          confirmLabel="Open carton"
          placeholder="Why, e.g. repacked by size"
          minLength={3}
          busy={openingBusy}
          onCancel={() => setOpening(null)}
          onConfirm={(reason) => void open(reason)}
        />
      )}
      {rows === null ? (
        <p className="text-muted-foreground p-8 text-center text-sm">Loading…</p>
      ) : !shown.length ? (
        <p className="text-muted-foreground p-10 text-center text-sm">
          {q ? noMatch : status !== 'PACKED' ? 'No carton matches that.' : 'No cartons in the store yet. Pack one from the finished pieces in a store.'}
        </p>
      ) : (
        <ScrollableTable fitScreen={16} className={EASY_SIDEWAYS_BAR}>
          <table className="data-table table-compact min-w-full">
            <thead>
              <tr className="bg-secondary">
                <th style={{ width: 44 }} />
                <th className="whitespace-nowrap">Carton</th>
                <th className="whitespace-nowrap">Packed on</th>
                <th className="whitespace-nowrap">Order</th>
                <th>Customer</th>
                <th>Style</th>
                <th>Item · Colour</th>
                <th>Sizes</th>
                <th>Grade</th>
                <th className="text-right whitespace-nowrap">Pcs</th>
                <th className="text-right whitespace-nowrap">Inside</th>
                <th>Store</th>
                <th className="whitespace-nowrap">Challan</th>
                {/* Pinned beside the actions, as on Purchase Orders: a carton's state is in view however far the table is scrolled. */}
                <th className="border-border bg-secondary sticky z-10 border-l" style={{ right: ACTIONS_WIDTH }}>
                  Status
                </th>
                <th className="border-border bg-secondary sticky right-0 z-10 border-l" style={{ width: ACTIONS_WIDTH }} />
              </tr>
            </thead>
            <tbody>
              {shown.map((c, ri) => {
                const st = STATUS_LABEL[c.status]
                const first = c.items[0]
                const styles = [...new Set(c.items.map((it) => it.style).filter(Boolean))]
                const grades = [...new Set(c.items.map((it) => it.grade))]
                const actions = actionsFor(c)
                const open = expanded === c.id
                return (
                  <Fragment key={c.id}>
                    <tr data-row tabIndex={ri === 0 ? 0 : -1}>
                      <td>
                        <button
                          type="button"
                          className="bg-primary/10 text-primary hover:bg-primary/20 flex h-7 w-7 items-center justify-center rounded-lg transition-colors"
                          onClick={() => setExpanded(open ? null : c.id)}
                          title={open ? 'Hide what is inside' : 'Show what is inside, size by size'}
                          aria-label={`${open ? 'Hide' : 'Show'} what is inside ${c.code}`}
                          aria-expanded={open}
                          data-row-open
                        >
                          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        </button>
                      </td>
                      <td className="whitespace-nowrap">
                        <Link href={`/inventory/scan?code=${c.code}`} className="teal-ink font-mono text-[12.5px] font-semibold hover:underline" title={`Scan ${c.code}: its contents and history`}>
                          {c.code}
                        </Link>
                        {/* Changed after its sticker was printed: the sticker on it is out of date. */}
                        {c.reprint && (c.status === 'PACKED' || c.status === 'OPEN') && (
                          <span className="block whitespace-nowrap text-[11px] font-medium text-amber-600" title="Its contents changed after the sticker was printed" data-reprint>
                            Reprint sticker
                          </span>
                        )}
                        {c.position ? <div className={under}>Carton {c.position} of the order</div> : null}
                      </td>
                      <td className={`${main} whitespace-nowrap`}>{day(c.createdAt)}</td>
                      <td className="whitespace-nowrap">
                        {c.order ? (
                          <>
                            <div className="text-foreground font-mono text-[12.5px]">{c.order.soNumber}</div>
                            {c.order.poRef && <div className={under}>PO {c.order.poRef}</div>}
                          </>
                        ) : (
                          <span className="text-muted-foreground text-[13px]">Any buyer</span>
                        )}
                      </td>
                      <td>
                        <div className={`${main} max-w-[12rem] truncate`} title={c.order?.customer ?? undefined}>
                          {c.order?.customer ?? <span className="text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className="whitespace-nowrap">
                        <div className="text-foreground font-mono text-[12.5px] font-semibold">{styles[0] ?? '—'}</div>
                        {styles.length > 1 && <div className={under}>+{styles.length - 1} more</div>}
                      </td>
                      <td>
                        {first ? (
                          <>
                            <div className={`${main} max-w-[14rem] truncate`} title={`${first.code} · ${first.name}`}>
                              {first.colour ?? first.name}
                              {c.items.length > 1 && <span className="text-muted-foreground"> +{c.items.length - 1} more</span>}
                            </div>
                            <div className={`${under} font-mono`}>{first.code}</div>
                          </>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="max-w-[12rem]">
                        <div className={`${main} truncate tabular-nums`} title={c.items.map((it) => sizesLine(it.sizes)).join(' | ')}>
                          {first ? sizesLine(first.sizes) : '—'}
                        </div>
                        {c.items.length > 1 && <div className={under}>{c.items.length} items</div>}
                      </td>
                      <td className="whitespace-nowrap">{grades.includes('B') ? <span className="badge-purple">{grades.length > 1 ? 'A + B' : 'Grade B'}</span> : <span className={main}>A</span>}</td>
                      <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">{c.pieces}</td>
                      <td className="text-right tabular-nums whitespace-nowrap">
                        <div className="text-[13px]">{c.inside ?? c.pieces}</div>
                        {(c.out ?? 0) > 0 && <div className={under}>{c.out} taken out</div>}
                      </td>
                      <td className={`${main} whitespace-nowrap`}>{c.store.name}</td>
                      <td className="whitespace-nowrap">
                        {c.challan ? <span className="text-foreground font-mono text-[12.5px]">{c.challan.dcNumber}</span> : <span className="text-muted-foreground text-[13px]">—</span>}
                      </td>
                      <td className="border-border bg-card sticky z-10 whitespace-nowrap border-l" style={{ right: ACTIONS_WIDTH }}>
                        <span className={`badge ${st.cls}`}>{st.label}</span>
                      </td>
                      <td className="border-border bg-card sticky right-0 z-10 border-l text-right">
                        {actions.length > 0 ? <ActionMenu label={`Actions for ${c.code}`} items={actions} /> : <span className="text-muted-foreground text-xs">—</span>}
                      </td>
                    </tr>

                    {open && (
                      <tr>
                        <td colSpan={13} className="bg-secondary/40 !px-2 !pb-2 !pt-0">
                          {/* Kept on screen: as wide as the view, not the whole table, and staying put when it scrolls. */}
                          <div className="sticky left-2 max-w-[64rem]">
                          <RowPanel
                            icon={Boxes}
                            title="What is inside"
                            note={[c.packedBy ? `Packed by ${c.packedBy}` : null, c.grossKg != null ? `gross ${c.grossKg} kg` : null, c.netKg != null ? `net ${c.netKg} kg` : null, c.notes].filter(Boolean).join(' · ') || undefined}
                          >
                            <table className="subtable w-full">
                              <thead className="sticky top-0 z-10">
                                <tr>
                                  <th>Style</th>
                                  <th>Item</th>
                                  <th>Colour</th>
                                  <th>Grade</th>
                                  <th>Size</th>
                                  <th className="text-right">Packed</th>
                                  <th className="text-right">Taken out</th>
                                  <th className="text-right">Inside</th>
                                </tr>
                              </thead>
                              <tbody>
                                {c.items.flatMap((it) =>
                                  it.sizes.map((z, i) => (
                                    <tr key={`${it.itemId}|${it.grade}|${z.sizeId}`}>
                                      <td className="font-mono">{i === 0 ? (it.style ?? '—') : ''}</td>
                                      <td>
                                        {i === 0 ? (
                                          <>
                                            <div className="text-foreground">{it.name}</div>
                                            <div className="text-muted-foreground font-mono text-[10px]">{it.code}</div>
                                          </>
                                        ) : null}
                                      </td>
                                      <td>{i === 0 ? (it.colour ?? '—') : ''}</td>
                                      <td>{i === 0 ? (it.grade === 'B' ? 'B' : 'A') : ''}</td>
                                      <td className="font-semibold">{z.code}</td>
                                      <td className="text-right tabular-nums">{z.qty}</td>
                                      <td className="text-right tabular-nums">{z.out ?? 0}</td>
                                      <td className="text-right tabular-nums font-semibold">{z.inside ?? z.qty}</td>
                                    </tr>
                                  )),
                                )}
                                <tr className="font-semibold">
                                  <td colSpan={5}>Total</td>
                                  <td className="text-right tabular-nums">{c.pieces}</td>
                                  <td className="text-right tabular-nums">{c.out ?? 0}</td>
                                  <td className="text-right tabular-nums">{c.inside ?? c.pieces}</td>
                                </tr>
                              </tbody>
                            </table>
                          </RowPanel>
                          </div>
                        </td>
                        <td className="border-border bg-card sticky z-10 border-l" style={{ right: ACTIONS_WIDTH }} />
                        <td className="border-border bg-card sticky right-0 z-10 border-l" />
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </ScrollableTable>
      )}
      {takingOut && (
        <TakeOutDialog
          carton={takingOut}
          onClose={() => setTakingOut(null)}
          onDone={(message) => {
            setTakingOut(null)
            onDone({ message })
            void load()
          }}
        />
      )}
      {change && (
        <CartonChangeWindow
          change={change}
          onClose={() => setChange(null)}
          onDone={(message) => {
            setChange(null)
            onDone({ message })
            void load()
          }}
        />
      )}
      {moving && (
        <MoveCartonDialog
          carton={moving}
          onClose={() => setMoving(null)}
          onDone={(message) => {
            setMoving(null)
            onDone({ message })
            void load()
          }}
        />
      )}
      {packing && (
        <PackCartonDialog
          onClose={() => setPacking(false)}
          onDone={(message) => {
            setPacking(false)
            onDone({ message })
            setStatus('PACKED')
            void load()
          }}
        />
      )}
    </div>
  )
}

/**
 * Cartons loaded onto a delivery challan: pick the order, then scan each
 * carton as it goes on the lorry — or pick it from the list. The first one
 * starts the challan; its lines are what the cartons hold. A loose piece's tag
 * goes on the same challan (barcodes Phase 4), and dispatching issues its
 * packing list.
 */
function DispatchCartons({ onDone }: { onDone: (d: Done) => void }) {
  const [orders, setOrders] = useState<CartonOrder[]>([])
  const [soId, setSoId] = useState('')
  const [load, setLoad] = useState<Loading | null>(null)
  const [available, setAvailable] = useState<Carton[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [vehicle, setVehicle] = useState('')
  const [lr, setLr] = useState('')
  const [transporter, setTransporter] = useState('')

  const refresh = useCallback(async () => {
    const r = await api.get<{ data: CartonOrder[] }>('/fg-cartons/dispatch/orders')
    setOrders(r.data)
  }, [])
  useEffect(() => {
    void refresh().catch(() => setError('Could not load the orders.'))
  }, [refresh])
  const loadAvailable = useCallback(async (id: string) => {
    if (!id) return setAvailable([])
    const r = await api.get<{ data: Carton[] }>(`/fg-cartons/dispatch/available?soId=${id}`)
    setAvailable(r.data)
  }, [])

  const order = orders.find((o) => o.soId === soId)
  const openDraft = async (dcId: string) => {
    const r = await api.get<{ data: Loading }>(`/fg-cartons/dispatch/${dcId}`)
    setLoad(r.data)
  }
  const pickOrder = async (id: string) => {
    setSoId(id)
    setLoad(null)
    setError(null)
    const o = orders.find((x) => x.soId === id)
    // A challan already being loaded for the order carries on.
    if (o?.drafts.length === 1) await openDraft(o.drafts[0].dcId).catch(() => {})
    await loadAvailable(id).catch(() => setAvailable([]))
  }

  const add = async (code: string) => {
    if (!soId) return setError('Pick the order first.')
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ data: Loading }>('/fg-cartons/dispatch/scan', { soId, dcId: load?.dcId ?? null, code })
      setLoad(r.data)
      await loadAvailable(soId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load that.')
    } finally {
      setBusy(false)
    }
  }

  const takeOff = async (cartonId: string) => {
    if (!load) return
    setBusy(true)
    try {
      const r = await api.delete<{ message: string; data: Loading | null }>(`/fg-cartons/dispatch/${load.dcId}/cartons/${cartonId}`)
      setLoad(r.data)
      // Nothing left, so the draft went: said as news, not as an error.
      if (!r.data) {
        onDone({ message: r.message })
        await refresh()
      }
      await loadAvailable(soId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take it off.')
    } finally {
      setBusy(false)
    }
  }

  // A loose piece back off the challan: the challan is cancelled if nothing is left on it.
  const takePieceOff = async (garmentId: string) => {
    if (!load) return
    setBusy(true)
    try {
      const r = await api.delete<{ message: string; data: unknown }>(`/garments/dispatch/${load.dcId}/pieces/${garmentId}`)
      if (r.data) setLoad((await api.get<{ data: Loading }>(`/fg-cartons/dispatch/${load.dcId}`)).data)
      else {
        setLoad(null)
        onDone({ message: r.message })
        await refresh()
      }
      await loadAvailable(soId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not take it off.')
    } finally {
      setBusy(false)
    }
  }

  const dispatch = async () => {
    if (!load) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ message: string; data: { packingList: { id: string; plNumber: string } | null } }>(`/fg-cartons/dispatch/${load.dcId}/dispatch`, {
        vehicleNumber: vehicle || null,
        lrNumber: lr || null,
        transporter: transporter || null,
      })
      const pl = r.data.packingList
      onDone({
        message: r.message,
        links: [{ href: `/print/delivery-challan/${load.dcId}`, label: 'Print challan' }, ...(pl ? [{ href: `/print/packing-list?id=${pl.id}`, label: `Print packing list ${pl.plNumber}` }] : [])],
      })
      setLoad(null)
      setVehicle('')
      setLr('')
      setTransporter('')
      await refresh()
      await loadAvailable(soId)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not dispatch.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
      <Section
        icon={ScanLine}
        title="Load the challan"
        actions={
          soId && (
            // The draft, for an inspector before dispatch: the order's cartons not yet sent.
            <a className="btn-secondary h-8" href={`/print/packing-list?soId=${soId}`} target="_blank" rel="noreferrer">
              <Printer size={14} /> Print packing list
            </a>
          )
        }
      >
        <div className="space-y-3">
          <label className="block">
            <span className="form-label">Sales order</span>
            <SmartSelect className="form-input" value={soId} onChange={(e) => void pickOrder(e.target.value)} aria-label="Sales order">
              <option value="">{orders.length ? 'Pick the order to send…' : 'No open order'}</option>
              {orders.map((o) => (
                <option key={o.soId} value={o.soId} data-sub={[o.customer, o.packed ? `${o.packed} packed for it` : '', o.poRef ? `PO ${o.poRef}` : ''].filter(Boolean).join(' · ')}>
                  {o.soNumber}
                </option>
              ))}
            </SmartSelect>
          </label>
          {order && order.drafts.length > 0 && !load && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Being loaded:</span>
              {order.drafts.map((d) => (
                <button key={d.dcId} className="btn-secondary h-8" onClick={() => void openDraft(d.dcId)}>
                  {d.dcNumber} · {plural(d.cartons, 'carton', 'cartons')}
                  {d.loose ? ` + ${d.loose} loose` : ''}
                </button>
              ))}
            </div>
          )}
          <Scanner onCode={(c) => void add(c)} busy={busy} placeholder={soId ? 'Scan a carton or a piece onto the challan' : 'Pick the order first'} />
          {error && (
            <p className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm text-red-500" role="alert">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
            </p>
          )}
          {soId && (
            <div className="space-y-1.5">
              <p className="form-label">Or pick from the cartons for it ({available.length})</p>
              {!available.length ? (
                <p className="text-muted-foreground text-[13px]">No carton in the store holds only this order&apos;s items. Pack one on the Cartons tab.</p>
              ) : (
                <div className="border-border max-h-80 overflow-auto rounded-lg border">
                  <table className="sheet-table w-full text-sm tabular-nums">
                    <thead className="bg-secondary/60 text-muted-foreground sticky top-0 text-[11px] uppercase tracking-wide">
                      <tr>
                        <th className="px-3 py-2 text-left font-semibold">Carton</th>
                        <th className="px-3 py-2 text-right font-semibold">Pcs</th>
                        <th className="px-3 py-2">
                          <span className="sr-only">Load</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {available.map((c) => (
                        <tr key={c.id} className="border-border border-t">
                          <td className="max-w-0 px-3 py-2">
                            <div className="text-foreground font-mono font-semibold">{c.code}</div>
                            <div className="text-muted-foreground truncate text-xs">
                              {c.store.name} · {c.items.map((it) => `${it.code} ${it.colour ?? ''} ${sizesLine(it.sizes)}`).join(' | ')}
                            </div>
                          </td>
                          <td className="text-foreground px-3 py-2 text-right font-semibold">{c.inside ?? c.pieces}</td>
                          <td className="px-3 py-1.5 text-right">
                            <button className="btn-secondary h-8" disabled={busy} onClick={() => void add(c.code)} aria-label={`Load ${c.code}`}>
                              Load
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </Section>

      <Section
        icon={Truck}
        title={load ? `On the challan · ${load.dcNumber}` : 'On the challan'}
        actions={
          load && (
            <span className="text-foreground text-sm font-semibold tabular-nums" aria-label="Loaded in all">
              {plural(load.cartons.length, 'carton', 'cartons')}
              {load.loose.length ? ` · ${load.loose.length} loose` : ''} · {pcs(load.pieces)}
            </span>
          )
        }
      >
        {load ? (
          <div className="space-y-3">
            <p className="text-muted-foreground text-[13px]">
              {order?.soNumber} · {order?.customer} · from {load.store?.name}
            </p>
            {load.bySize.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {load.bySize.map((s) => (
                  <span key={s.code} className="border-border bg-secondary rounded-lg border px-2.5 py-1 text-sm tabular-nums">
                    <span className="font-semibold">{s.code}</span> <span className="text-primary font-bold">× {s.qty}</span>
                  </span>
                ))}
              </div>
            )}
            <ol className="border-border divide-border divide-y rounded-lg border" aria-label="Loaded on the challan">
              {load.cartons.map((c) => (
                <li key={c.id} className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2 text-sm">
                  <span className="bg-secondary text-foreground inline-flex h-7 w-7 items-center justify-center rounded-md text-xs font-bold tabular-nums" title="Carton number on the packing list">
                    {c.n}
                  </span>
                  <div className="min-w-0">
                    <div className="text-foreground font-mono font-semibold">{c.code}</div>
                    {c.items.map((it) => (
                      <div key={`${it.itemId}|${it.grade}`} className="text-muted-foreground truncate text-xs">
                        {it.style} · {it.code} {it.colour ?? it.name}
                        {it.grade === 'B' ? ' (B)' : ''} · {sizesLine(it.sizes.map((s) => ({ code: s.code, qty: s.inside ?? s.qty })).filter((s) => s.qty > 0))}
                      </div>
                    ))}
                  </div>
                  <span className="text-foreground font-semibold tabular-nums">{pcs(c.inside ?? c.pieces)}</span>
                  <button className="btn-ghost h-8 px-2" disabled={busy} onClick={() => void takeOff(c.id)} aria-label={`Take ${c.code} off`}>
                    <X size={15} />
                  </button>
                </li>
              ))}
              {load.loose.map((g) => (
                <li key={g.id} className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] items-center gap-3 px-3 py-2 text-sm">
                  <span className="badge-neutral justify-self-start text-[10px]">Loose</span>
                  <div className="min-w-0">
                    <div className="text-foreground truncate font-mono font-semibold">{g.code}</div>
                    <div className="text-muted-foreground truncate text-xs">
                      {g.what} · {g.size}
                      {g.grade === 'B' ? ' (B)' : ''}
                    </div>
                  </div>
                  <span className="text-foreground font-semibold tabular-nums">1 pc</span>
                  <button className="btn-ghost h-8 px-2" disabled={busy} onClick={() => void takePieceOff(g.id)} aria-label={`Take ${g.code} off`}>
                    <X size={15} />
                  </button>
                </li>
              ))}
            </ol>
            <div className="border-border space-y-3 border-t pt-3">
              <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
                <label className="block min-w-0">
                  <span className="form-label">Vehicle no.</span>
                  <input className="form-input" value={vehicle} onChange={(e) => setVehicle(e.target.value)} aria-label="Vehicle number" placeholder="Optional" />
                </label>
                <label className="block min-w-0">
                  <span className="form-label">LR no.</span>
                  <input className="form-input" value={lr} onChange={(e) => setLr(e.target.value)} aria-label="LR number" placeholder="Optional" />
                </label>
                <label className="block min-w-0">
                  <span className="form-label">Transporter</span>
                  <input className="form-input" value={transporter} onChange={(e) => setTransporter(e.target.value)} aria-label="Transporter" placeholder="Optional" />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <p className="text-muted-foreground mr-auto max-w-md text-xs">The stock drops by exactly what is inside these cartons and the pieces scanned. Until then they stay in the store, held for this challan.</p>
                <button className="btn-primary" disabled={busy} onClick={() => void dispatch()}>
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <Truck size={15} />}
                  Dispatch {plural(load.cartons.length, 'carton', 'cartons')}
                  {load.loose.length ? ` + ${load.loose.length} loose` : ''} on {load.dcNumber}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-muted-foreground py-8 text-center text-sm">Pick the order, then scan or pick each carton (or a loose piece) as it is loaded. The first one starts the challan.</p>
        )}
      </Section>
    </div>
  )
}
