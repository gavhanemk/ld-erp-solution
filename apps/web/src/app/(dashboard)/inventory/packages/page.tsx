'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, Boxes, CheckCircle2, Printer, RefreshCw, ScanLine, Search, Settings2, Tags, Warehouse, X } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { itemShade, type ShadeFields } from '@/lib/items'
import { EASY_SIDEWAYS_BAR, ScrollableTable, TABLE_FOOT_ROOM } from '@/components/tables/ScrollableTable'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { InwardStickers, type LabelTarget } from '@/components/packages/InwardStickers'
import { printLabels, qtyText } from '@/components/packages/packageTypes'
import { PackageGroups, type PackageGroup } from '@/components/packages/PackageGroups'
import { ChangeStickers } from '@/components/packages/ChangeStickers'
import { StickerSettings } from '@/components/packages/StickerSettings'

interface ToLabel {
  tracked: boolean
  grns: Array<{ id: string; grnNumber: string; grnDate: string; supplier: string }>
  lines: Array<ShadeFields & {
    grnLineId: string
    grnId: string
    grnNumber: string
    grnDate: string
    supplier: string
    itemId: string
    itemCode: string
    item: string
    unit: string
    warehouseId: string
    store: string
    lotNo: string | null
    accepted: number
    toLabel: number
    packType: string
    perPack: number | null
  }>
  loose: Array<ShadeFields & {
    itemId: string
    itemCode: string
    item: string
    unit: string
    warehouseId: string
    store: string
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    owner: string | null
    qty: number
    packType: string
    perPack: number | null
    /** When stock of it last came in: the list puts what was just added first. */
    lastIn: string | null
    /** The lot this part of it came in with (one row a lot); its stickers carry it. */
    lotNo?: string | null
    lotLocked?: boolean
  }>
}

const day = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })

/**
 * Every labelled package, and what is still waiting for a sticker.
 *
 * Stock arrives on a GRN, gets stickers here, and from then on is issued and
 * moved by scanning. Stock that was on the racks before packages were
 * switched on shows under "To label" until somebody stickers it.
 */
function PackagesScreen() {
  const params = useSearchParams()
  const router = useRouter()
  // Ready to print first: stickers are made by themselves when stock comes in,
  // and printing them is what somebody comes here to do.
  const tabParam = params.get('tab')
  const tab: Tab = tabParam === 'label' ? 'label' : tabParam === 'list' ? 'list' : tabParam === 'reprint' ? 'reprint' : 'ready'
  const grnFilter = params.get('grn') ?? ''
  // To label is two lists: what came in on GRNs, and what was already on the racks.
  const fromParam = params.get('from')

  const [groups, setGroups] = useState<PackageGroup[]>([])
  const [summary, setSummary] = useState({ packages: 0, items: 0, stores: 0, mismatches: 0 })
  const [todo, setTodo] = useState<ToLabel | null>(null)
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('IN_STOCK')
  const [store, setStore] = useState('')
  const [stores, setStores] = useState<Array<{ id: string; name: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  // The packages just labelled, so a closed print tab is one click from coming back.
  const [lastBatch, setLastBatch] = useState<string[]>([])
  /** The stock the sticker window is open on: one row, or several ticked. */
  const [labelling, setLabelling] = useState<LabelTarget[] | null>(null)
  // Finding one item among dozens waiting: searched and filtered here, without a reload.
  const [lq, setLq] = useState('')
  const [lstore, setLstore] = useState('')
  const [ready, setReady] = useState<ReadyList | null>(null)
  // Printed, then changed: to print again.
  const [changed, setChanged] = useState<ChangedRow[] | null>(null)
  const [settings, setSettings] = useState(false)

  const go = (next: Tab, from?: LabelFrom) =>
    router.replace(
      next === 'label'
        ? `/inventory/packages?tab=label${from ? `&from=${from}` : ''}`
        : next === 'list'
          ? '/inventory/packages?tab=list'
          : next === 'reprint'
            ? '/inventory/packages?tab=reprint'
            : '/inventory/packages',
      { scroll: false },
    )

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ status })
      if (q.trim()) qs.set('q', q.trim())
      if (store) qs.set('warehouseId', store)
      const [list, label, toPrint, again] = await Promise.all([
        api.get<{ data: PackageGroup[]; summary: typeof summary }>(`/packages/groups?${qs}`),
        api.get<{ data: ToLabel }>(`/packages/to-label${grnFilter ? `?grnId=${grnFilter}` : ''}`),
        api.get<{ data: ReadyList }>('/packages/ready'),
        api.get<{ data: ChangedRow[] }>('/packages/changed'),
      ])
      setGroups(list.data)
      setSummary(list.summary)
      setTodo(label.data)
      setReady(toPrint.data)
      setChanged(again.data)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the packages.')
    } finally {
      setLoading(false)
    }
  }, [q, status, store, grnFilter])

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 300 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  // Back from the print tab: what was printed has left "Ready to print".
  useEffect(() => {
    const back = () => void load()
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [load])

  useEffect(() => {
    api
      .get<{ data: Array<{ id: string; name: string }> }>('/masters/warehouses?limit=100&active=true')
      .then((r) => setStores(r.data))
      .catch(() => {})
  }, [])

  const total = groups.reduce((s, g) => s + g.packages, 0)
  const waiting = (todo?.lines.filter((l) => l.toLabel > 0).length ?? 0) + (todo?.loose.length ?? 0)
  const creator = can('inventory', 'create')

  const needle = lq.trim().toLowerCase()
  const hit = (...v: Array<string | null | undefined>) => !needle || v.some((x) => (x ?? '').toLowerCase().includes(needle))
  const grnRows = (todo?.lines ?? []).filter((l) => l.toLabel > 0 && (!lstore || l.warehouseId === lstore) && hit(l.item, l.itemCode, itemShade(l), l.store, l.grnNumber, l.supplier, l.lotNo))
  const rackRows = grnFilter ? [] : (todo?.loose ?? []).filter((l) => (!lstore || l.warehouseId === lstore) && hit(l.item, l.itemCode, itemShade(l), l.store, l.owner))
  // Opens on whichever list has something in it, unless one was chosen.
  const from: LabelFrom = grnFilter ? 'grn' : fromParam === 'grn' || fromParam === 'racks' ? fromParam : grnRows.length || !rackRows.length ? 'grn' : 'racks'

  return (
    <div className="space-y-3">
      {/* Title, the figures and the two buttons on one line: the tiles took a
        third of the screen that the packages themselves need. */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="page-title mr-auto" title="Every labelled box, roll and carton, and stock still waiting for a sticker">
          Stickers
        </h1>
        {/* On a phone the four figures are tiles of their own, two by two, under the title and buttons. */}
        <div className="order-last grid w-full grid-cols-2 gap-2 sm:order-none sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          <Figure icon={Boxes} value={summary.packages} label={`stickers · ${summary.items} ${summary.items === 1 ? 'item' : 'items'}`} />
          <Figure icon={Warehouse} value={summary.stores} label={summary.stores === 1 ? 'store' : 'stores'} />
          <Figure icon={Tags} value={waiting} label="packaging pending" tone={waiting ? 'warn' : undefined} onClick={() => go('label')} />
          <Figure
            icon={AlertTriangle}
            value={summary.mismatches}
            label="don't match the stock"
            tone={summary.mismatches ? 'bad' : undefined}
            title="Items issued without scanning: scan their packages and correct the quantity"
          />
        </div>
        {can('inventory', 'edit') && (
          <button
            className="btn-ghost h-9"
            onClick={() => setSettings(true)}
            title="How each kind of package's sticker prints: size, codes, what it shows, logo, copies"
            aria-label="Sticker settings"
          >
            <Settings2 size={15} /> <span className="hidden sm:inline">Sticker settings</span>
          </button>
        )}
        <button className="btn-ghost h-9" onClick={() => void load()} disabled={loading} title="Refresh">
          <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
        </button>
        <Link href="/inventory/scan" className="btn-primary h-9">
          <ScanLine size={15} /> Scan
        </Link>
      </div>

      {message && (
        <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-emerald-600">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          <p className="font-medium">{message}</p>
          {lastBatch.length > 0 && (
            <button className="btn-secondary ml-auto h-9 shrink-0" onClick={() => printLabels(lastBatch)}>
              <Printer size={15} /> Print {lastBatch.length === 1 ? 'this sticker' : `these ${lastBatch.length} stickers`} again
            </button>
          )}
          <button
            className={lastBatch.length ? 'shrink-0' : 'ml-auto'}
            onClick={() => {
              setMessage(null)
              setLastBatch([])
            }}
            aria-label="Dismiss"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}

      {/* The tabs share the bar with the search, rather than taking a row of their own. */}
      <div className="glass-card overflow-hidden p-0">
        <div className="relative z-20 flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          {/* Two by two on a phone, so no list is hidden off the edge; one row on a desk. */}
          <div className="grid w-full shrink-0 grid-cols-2 gap-0.5 rounded-lg border border-border bg-secondary p-0.5 sm:inline-flex sm:w-auto" role="tablist">
            {(
              [
                ['ready', `Ready to print (${ready?.count ?? 0})`],
                ['reprint', `Reprint needed (${changed?.length ?? 0})`],
                ['list', `All stickers (${total})`],
                ['label', `Packaging pending (${waiting})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={tab === key}
                onClick={() => go(key)}
                className={`h-9 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold sm:h-8 sm:px-3 sm:text-sm ${tab === key ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'list' && (
            <>
              <div className="flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
                <Search size={14} className="text-muted-foreground" />
                <input
                  className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                  placeholder="Search code, item or lot…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  aria-label="Search packages"
                  data-hotkey="search"
                />
              </div>
              <SmartSelect className="form-input h-9 min-w-0 flex-1 sm:w-40 sm:flex-none" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="IN_STOCK">In stock</option>
                <option value="EMPTY">Empty</option>
                <option value="SPLIT">Split</option>
                <option value="MERGED">Put together</option>
                <option value="VOID">Withdrawn</option>
                <option value="ALL">All</option>
              </SmartSelect>
              <SmartSelect className="form-input h-9 min-w-0 flex-1 sm:w-44 sm:flex-none" value={store} onChange={(e) => setStore(e.target.value)}>
                <option value="">All stores</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SmartSelect>
            </>
          )}
          {tab === 'label' && (
            <>
              <div className="grid w-full shrink-0 grid-cols-2 rounded-lg border border-border p-0.5 sm:inline-flex sm:w-auto" role="tablist" aria-label="Which stock to label">
                {(
                  [
                    ['grn', `Received on GRNs (${grnRows.length})`],
                    ['racks', `On the racks (${rackRows.length})`],
                  ] as const
                )
                  .filter(([key]) => !(grnFilter && key === 'racks'))
                  .map(([key, label]) => (
                    <button
                      key={key}
                      role="tab"
                      aria-selected={from === key}
                      onClick={() => go('label', key)}
                      className={`h-8 whitespace-nowrap rounded-md px-2 text-xs font-semibold sm:px-3 ${from === key ? 'bg-primary text-white' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      {label}
                    </button>
                  ))}
              </div>
              <div className="flex h-9 min-w-[200px] flex-1 items-center gap-2 rounded-lg border border-border bg-secondary px-3">
                <Search size={14} className="text-muted-foreground" />
                <input
                  className="flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                  placeholder={from === 'grn' ? 'Search item, code, GRN, supplier or lot…' : 'Search item, code or store…'}
                  value={lq}
                  onChange={(e) => setLq(e.target.value)}
                  aria-label="Search stock to label"
                  data-hotkey="search"
                />
                {lq && (
                  <button onClick={() => setLq('')} aria-label="Clear the search" className="text-muted-foreground hover:text-foreground">
                    <X size={14} />
                  </button>
                )}
              </div>
              <SmartSelect className="form-input h-9 min-w-0 flex-1 sm:w-44 sm:flex-none" value={lstore} onChange={(e) => setLstore(e.target.value)}>
                <option value="">All stores</option>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </SmartSelect>
            </>
          )}
        </div>
        {tab === 'label' && (
          <ToLabelView
            todo={todo}
            from={from}
            grnRows={grnRows}
            rackRows={rackRows}
            searching={Boolean(needle || lstore)}
            loading={loading}
            grnFilter={grnFilter}
            creator={creator}
            onLabel={(t) => setLabelling([t])}
            onLabelMany={setLabelling}
            onClearGrn={() => go('label', 'grn')}
          />
        )}
        {/* Stock just added is not here until its stickers are printed: say so, and where it is. */}
        {tab === 'ready' && (
          <ReadyView
            ready={ready}
            loading={loading}
            onChanged={(m) => {
              setMessage(m)
              void load()
            }}
          />
        )}
        {tab === 'list' && waiting > 0 && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-amber-500/5 px-4 py-2 text-sm">
            <Tags size={14} className="text-amber-500" />
            <span className="text-muted-foreground">
              This list shows stock that has stickers. {waiting} {waiting === 1 ? 'item has' : 'items have'} stock with no stickers.
            </span>
            <button className="font-semibold text-primary hover:underline" onClick={() => go('label', 'racks')}>
              Show them
            </button>
          </div>
        )}
        {tab === 'reprint' && <ChangedView rows={changed} loading={loading} />}
        {tab === 'list' && (
          <PackageGroups
            groups={groups}
            filters={{ q, status }}
            changedIds={new Set((changed ?? []).map((c) => c.id))}
            onChanged={(m, ids) => {
              setLastBatch(ids)
              setMessage(m)
              void load()
            }}
            emptyText={
              loading
                ? 'Loading…'
                : q || store || status !== 'IN_STOCK'
                  ? 'No package matches that.'
                  : 'Nothing has stickers yet. Stock that needs them is under "Packaging pending".'
            }
          />
        )}
      </div>

      {settings && (
        <StickerSettings
          onClose={() => setSettings(false)}
          onSaved={(m) => {
            setSettings(false)
            setMessage(m)
          }}
        />
      )}
      {labelling && (
        <InwardStickers
          targets={labelling}
          onClose={() => setLabelling(null)}
          onDone={(m, ids) => {
            setLastBatch(ids)
            setLabelling(null)
            setMessage(m)
            void load()
          }}
        />
      )}
    </div>
  )
}

/** One figure in the title line: an icon, the number, what it counts. */
function Figure({
  icon: Icon,
  value,
  label,
  tone,
  onClick,
  title,
}: {
  icon: typeof Boxes
  value: number
  label: string
  tone?: 'warn' | 'bad'
  onClick?: () => void
  title?: string
}) {
  const colour = tone === 'bad' ? 'text-red-500' : tone === 'warn' ? 'warn-text' : 'text-foreground'
  const body = (
    <>
      <Icon size={15} className={tone ? colour : 'text-primary'} />
      <span className={`font-bold tabular-nums ${colour}`}>{value}</span>
      <span className="text-muted-foreground">{label}</span>
    </>
  )
  // A full tile on a phone (two by two), a pill on the title line on a desk.
  const cls = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-left text-sm sm:h-9 sm:py-0'
  return onClick ? (
    <button type="button" className={`${cls} hover:border-primary/50`} onClick={onClick} title={title}>
      {body}
    </button>
  ) : (
    <span className={cls} title={title}>
      {body}
    </span>
  )
}

type Tab = 'ready' | 'reprint' | 'list' | 'label'

/** A sticker printed, then changed: what it holds now, and what changed. */
interface ChangedRow {
  id: string
  code: string
  packType: string
  qty: number
  initialQty: number
  unit: string
  lotNo: string | null
  rack: string | null
  lastPrintedAt: string | null
  item: { code: string; name: string } & ShadeFields
  warehouse: { name: string }
  changed: string[]
}

/**
 * Stickers printed, then changed — issued from, moved, corrected, details
 * edited, taken off hold. The sticker on the roll still says what it held
 * when printed; print it again, or leave it (a scan always shows what it
 * holds now). Printing takes it off this list.
 */
function ChangedView({ rows, loading }: { rows: ChangedRow[] | null; loading: boolean }) {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  if (!rows) return <p className="p-6 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : ''}</p>
  if (!rows.length) {
    return <p className="p-8 text-center text-sm text-muted-foreground">Every printed sticker still says what its package holds. Nothing to print again.</p>
  }
  const chosen = picked.size ? rows.filter((r) => picked.has(r.id)).map((r) => r.id) : rows.map((r) => r.id)
  const all = rows.every((r) => picked.has(r.id))
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <span className="text-sm text-muted-foreground">Changed since their stickers were printed. A scan always shows what a package holds now; print again for the sticker to say so too.</span>
        <button className="btn-primary h-10 w-full justify-center sm:h-9 sm:w-auto" onClick={() => printLabels(chosen)}>
          <Printer size={15} /> Print {picked.size ? `${picked.size} selected` : `all ${rows.length}`} again
        </button>
      </div>
      {/* On a phone: one card per sticker, ticked to print a few. */}
      <ul className="divide-y divide-border md:hidden">
        {rows.map((r) => (
          <li key={r.id} className="flex gap-3 px-4 py-3">
            <input
              type="checkbox"
              className="mt-1 h-5 w-5 shrink-0"
              aria-label={`Select ${r.code}`}
              checked={picked.has(r.id)}
              onChange={(e) =>
                setPicked((p) => {
                  const n = new Set(p)
                  if (e.target.checked) n.add(r.id)
                  else n.delete(r.id)
                  return n
                })
              }
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium leading-snug text-foreground">{r.item.name}</div>
                  {itemShade(r.item) && <div className="text-xs text-muted-foreground">{itemShade(r.item)}</div>}
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <span className="font-semibold text-foreground">{qtyText(r.qty)}</span> <span className="text-xs text-muted-foreground">{r.unit}</span>
                  {Math.abs(r.qty - r.initialQty) > 0.0005 && <div className="text-[11px] text-muted-foreground">of {qtyText(r.initialQty)}</div>}
                </div>
              </div>
              <Link href={`/inventory/scan?code=${r.code}`} className="block break-all font-mono text-xs font-semibold text-primary hover:underline">
                {r.code}
              </Link>
              <div className="text-xs text-muted-foreground">
                {r.warehouse.name}
                {r.rack ? ` · Rack ${r.rack}` : ''}
                {r.lotNo ? ` · Lot ${r.lotNo}` : ''} · printed {r.lastPrintedAt ? day(r.lastPrintedAt) : '—'}
              </div>
              <div className="text-xs">
                <span className="text-muted-foreground">Changed:</span> <span className="text-foreground">{r.changed.join(', ')}</span>
              </div>
              <button className="btn-secondary mt-1 h-10 w-full justify-center" onClick={() => printLabels([r.id])}>
                <Printer size={14} /> Print again
              </button>
            </div>
          </li>
        ))}
      </ul>
      <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`hidden md:block ${EASY_SIDEWAYS_BAR}`}>
        <table className="data-table table-compact min-w-full">
          <thead>
            <tr className="bg-secondary">
              <th className="w-8">
                <input type="checkbox" aria-label="Select all" checked={all} onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
              </th>
              <th>Sticker</th>
              <th>Lot</th>
              <th>Item</th>
              <th>Design · Colour</th>
              <th>Store</th>
              <th>Rack</th>
              <th className="text-right whitespace-nowrap">Holds now</th>
              <th className="text-right whitespace-nowrap">Printed with</th>
              <th className="whitespace-nowrap">What changed</th>
              <th className="whitespace-nowrap">Last printed</th>
              <th className={pinnedHead} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${r.code}`}
                    checked={picked.has(r.id)}
                    onChange={(e) =>
                      setPicked((p) => {
                        const n = new Set(p)
                        if (e.target.checked) n.add(r.id)
                        else n.delete(r.id)
                        return n
                      })
                    }
                  />
                </td>
                <td className="whitespace-nowrap">
                  <Link href={`/inventory/scan?code=${r.code}`} className="teal-ink font-mono text-[12.5px] font-semibold hover:underline">
                    {r.code}
                  </Link>
                </td>
                <td className={`${cCode} whitespace-nowrap`}>{r.lotNo ?? none}</td>
                <td>
                  <div className={`${cMain} max-w-[14rem] truncate font-medium`} title={r.item.name}>{r.item.name}</div>
                  <div className={`${cUnder} font-mono`}>{r.item.code}</div>
                </td>
                <td className={`${cMain} max-w-[14rem] truncate`} title={itemShade(r.item) || undefined}>{itemShade(r.item) || none}</td>
                <td className={`${cMain} whitespace-nowrap`}>{r.warehouse.name}</td>
                <td className={`${cMain} whitespace-nowrap`}>{r.rack ?? none}</td>
                <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">
                  {qtyText(r.qty)} <span className="text-muted-foreground text-[11px] font-normal">{r.unit}</span>
                </td>
                <td className="text-right tabular-nums text-[13px] whitespace-nowrap">
                  {qtyText(r.initialQty)} <span className="text-muted-foreground text-[11px]">{r.unit}</span>
                </td>
                <td className={`${cMain} max-w-[16rem]`}>{r.changed.join(', ')}</td>
                <td className={`${cMain} whitespace-nowrap`}>{r.lastPrintedAt ? day(r.lastPrintedAt) : '—'}</td>
                <td className={pinned}>
                  <button className="btn-secondary h-8" onClick={() => printLabels([r.id])}>
                    <Printer size={14} /> Print again
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTable>
    </>
  )
}
/** A cell's first line, and the small grey line under it — the purchase lists' two (24 Dec 2026, the owner: "all
 * important fields in separate columns … like our other modules"). */
const cMain = 'text-foreground text-[13px] leading-snug'
const cUnder = 'text-muted-foreground text-[11px] leading-tight mt-0.5'
const cCode = 'text-foreground font-mono text-[12.5px]'
const pinned = 'border-border bg-card sticky right-0 z-10 border-l text-right whitespace-nowrap'
const pinnedHead = 'border-border bg-secondary sticky right-0 z-10 border-l'
const none = <span className="text-muted-foreground">—</span>

/** Stickers made by themselves when stock came in, not printed yet: a group a document and item. */
interface ReadyList {
  count: number
  groups: Array<ShadeFields & {
    key: string
    sourceRef: string | null
    date: string
    itemCode: string
    item: string
    store: string
    unit: string
    qty: number
    /** What each sticker holds, when they all hold the same. */
    each?: number | null
    packType?: string
    lots?: string[]
    ids: string[]
  }>
}

/**
 * What is waiting at the printer: stickers made by themselves when stock came
 * in. Print one line, or all of it; printed ones leave the list.
 */
function ReadyView({ ready, loading, onChanged }: { ready: ReadyList | null; loading: boolean; onChanged: (message: string) => void }) {
  // One line's stickers being changed: how many, and how much on each.
  const [changing, setChanging] = useState<ReadyList['groups'][number] | null>(null)
  if (!ready) return <p className="p-6 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : ''}</p>
  if (!ready.groups.length) {
    return (
      <p className="p-8 text-center text-sm text-muted-foreground">
        Nothing waiting to print. Stickers are made by themselves when stock comes in, and wait here until they are printed.
      </p>
    )
  }
  const all = ready.groups.flatMap((g) => g.ids)
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <span className="text-sm text-muted-foreground">Made when the stock came in. Print them and stick one on each roll or box.</span>
        <button className="btn-primary h-10 w-full justify-center sm:h-9 sm:w-auto" onClick={() => printLabels(all)}>
          <Printer size={15} /> Print all {all.length}
        </button>
      </div>
      {/* On a phone: one card per line, read top to bottom, its buttons at the foot. */}
      <ul className="divide-y divide-border md:hidden">
        {ready.groups.map((g) => (
          <li key={g.key} className="space-y-2.5 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-medium leading-snug text-foreground">{g.item}</div>
                {itemShade(g) && <div className="text-xs text-muted-foreground">{itemShade(g)}</div>}
                <div className="break-words text-xs text-muted-foreground">
                  <span className="font-mono">{g.itemCode}</span>
                  {g.lots?.length ? ` · Lot ${g.lots.join(', ')}` : ''}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-lg font-bold leading-none tabular-nums text-foreground">{g.ids.length}</div>
                <div className="text-[11px] text-muted-foreground">{g.ids.length === 1 ? 'sticker' : 'stickers'}</div>
              </div>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>{g.store}</span>
              <span>
                <span className="font-mono">{g.sourceRef ?? '—'}</span> · {day(g.date)}
              </span>
              <span>
                {g.ids.length === 1 || g.each != null
                  ? `${qtyText(g.ids.length === 1 ? g.qty : (g.each ?? 0))} ${g.unit} each`
                  : `${qtyText(g.qty)} ${g.unit} in all`}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button className="btn-secondary h-10 justify-center" onClick={() => setChanging(g)} title="Make more or fewer stickers, or change how much is on each">
                Change
              </button>
              <button className="btn-secondary h-10 justify-center" onClick={() => printLabels(g.ids)}>
                <Printer size={14} /> Print {g.ids.length}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`hidden md:block ${EASY_SIDEWAYS_BAR}`}>
        <table className="data-table table-compact min-w-full">
          <thead>
            <tr className="bg-secondary">
              <th className="whitespace-nowrap">Came in on</th>
              <th>Date</th>
              <th>Item</th>
              <th>Design · Colour</th>
              <th>Lot</th>
              <th>Store</th>
              <th className="text-right">Stickers</th>
              <th className="text-right whitespace-nowrap">On each</th>
              <th className="text-right">In all</th>
              <th className={pinnedHead} />
            </tr>
          </thead>
          <tbody>
            {ready.groups.map((g) => (
              <tr key={g.key}>
                <td className="whitespace-nowrap">
                  <span className="teal-ink font-mono text-[12.5px] font-semibold">{g.sourceRef ?? '—'}</span>
                </td>
                <td className={`${cMain} whitespace-nowrap`}>{day(g.date)}</td>
                <td>
                  <div className={`${cMain} max-w-[14rem] truncate font-medium`} title={g.item}>{g.item}</div>
                  <div className={`${cUnder} font-mono`}>{g.itemCode}</div>
                </td>
                <td className={`${cMain} max-w-[14rem] truncate`} title={itemShade(g) || undefined}>{itemShade(g) || none}</td>
                <td className={`${cCode} max-w-[14rem] truncate`} title={g.lots?.join(', ')}>{g.lots?.length ? g.lots.join(', ') : none}</td>
                <td className={`${cMain} whitespace-nowrap`}>{g.store}</td>
                <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">{g.ids.length}</td>
                <td className="text-right tabular-nums text-[13px] whitespace-nowrap">
                  {g.ids.length === 1 || g.each != null ? (
                    <>
                      {qtyText(g.ids.length === 1 ? g.qty : (g.each ?? 0))} <span className="text-muted-foreground text-[11px]">{g.unit}</span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">varies</span>
                  )}
                </td>
                <td className="text-right tabular-nums text-[13px] whitespace-nowrap">
                  {qtyText(g.qty)} <span className="text-muted-foreground text-[11px]">{g.unit}</span>
                </td>
                <td className={pinned}>
                  <button className="btn-secondary mr-2 h-9" onClick={() => setChanging(g)} title="Make more or fewer stickers, or change how much is on each">
                    Change
                  </button>
                  <button className="btn-secondary h-9" onClick={() => printLabels(g.ids)}>
                    <Printer size={14} /> Print {g.ids.length}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTable>
      {changing && (
        <ChangeStickers
          line={changing}
          onClose={() => setChanging(null)}
          onDone={(message) => {
            setChanging(null)
            onChanged(message)
          }}
        />
      )}
    </>
  )
}

type LabelFrom = 'grn' | 'racks'
type GrnRow = ToLabel['lines'][number]
type RackRow = ToLabel['loose'][number]

/** What "Make stickers" opens on, for a line received on a GRN: the table's button and the phone card's alike. */
const grnTarget = (l: GrnRow): LabelTarget => ({
  itemId: l.itemId,
  item: l.item,
  itemCode: l.itemCode,
  designNo: l.designNo,
  color: l.color,
  styleId: l.styleId,
  unit: l.unit,
  warehouseId: l.warehouseId,
  store: l.store,
  ownership: 'OWNED',
  ownerCustomerId: null,
  grnLineId: l.grnLineId,
  sourceRef: l.grnNumber,
  lotNo: l.lotNo,
  packType: l.packType,
  perPack: l.perPack,
  max: l.toLabel,
})

/** The same for stock already on the racks without a sticker. */
const rackTarget = (l: RackRow): LabelTarget => ({
  itemId: l.itemId,
  item: l.item,
  itemCode: l.itemCode,
  designNo: l.designNo,
  color: l.color,
  styleId: l.styleId,
  unit: l.unit,
  warehouseId: l.warehouseId,
  store: l.store,
  ownership: l.ownership,
  ownerCustomerId: l.ownerCustomerId,
  owner: l.owner,
  lotNo: l.lotNo ?? null,
  lotLocked: !!l.lotLocked,
  packType: l.packType,
  perPack: l.perPack,
  max: l.qty,
})

/** A row's place in the ticks: a GRN line, or an item, store, owner and lot on the racks. */
const grnKey = (l: GrnRow) => `g:${l.grnLineId}`
const rackKey = (l: RackRow) => `r:${l.itemId}-${l.warehouseId}-${l.ownerCustomerId ?? ''}-${l.lotNo ?? ''}`

/** A tick box the size the tables read at. */
function Tick({ on, label, onChange, some = false }: { on: boolean; label: string; onChange: () => void; some?: boolean }) {
  return (
    <input
      type="checkbox"
      className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]"
      checked={on}
      ref={(el) => {
        if (el) el.indeterminate = some && !on
      }}
      onChange={onChange}
      aria-label={label}
    />
  )
}

/**
 * Stock waiting for stickers, one list at a time: what came in on a GRN, or
 * what was already on the racks. Searched and filtered from the bar above, so
 * one item among dozens is a few letters away rather than a long scroll.
 */
function ToLabelView({
  todo,
  from,
  grnRows,
  rackRows,
  searching,
  loading,
  grnFilter,
  creator,
  onLabel,
  onLabelMany,
  onClearGrn,
}: {
  todo: ToLabel | null
  from: LabelFrom
  grnRows: GrnRow[]
  rackRows: RackRow[]
  searching: boolean
  loading: boolean
  grnFilter: string
  creator: boolean
  onLabel: (t: LabelTarget) => void
  /** Several rows ticked (26 Dec 2026, the owner): their stickers made one item after another. */
  onLabelMany: (t: LabelTarget[]) => void
  onClearGrn: () => void
}) {
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  // A tick belongs to the list it was made on.
  useEffect(() => setTicked(new Set()), [from])
  const flip = (key: string) =>
    setTicked((t) => {
      const n = new Set(t)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  const flipAll = (keys: string[]) => setTicked((t) => (keys.every((k) => t.has(k)) ? new Set([...t].filter((k) => !keys.includes(k))) : new Set([...t, ...keys])))
  /** What the ticks are on, in the list's order: what the sticker window goes through. */
  const tickedTargets = from === 'grn' ? grnRows.filter((l) => ticked.has(grnKey(l))).map(grnTarget) : rackRows.filter((l) => ticked.has(rackKey(l))).map(rackTarget)
  /** Over the list, once something is ticked: how many, and the one button. */
  const tickBar =
    creator && tickedTargets.length > 0 ? (
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-primary/5 px-4 py-2">
        <span className="text-sm font-medium text-foreground">
          {tickedTargets.length} {tickedTargets.length === 1 ? 'item' : 'items'} ticked
        </span>
        <button className="btn-primary h-9" onClick={() => onLabelMany(tickedTargets)}>
          <Tags size={14} /> Make stickers ({tickedTargets.length})
        </button>
        <button className="btn-ghost h-9 text-sm" onClick={() => setTicked(new Set())}>
          Clear
        </button>
      </div>
    ) : null
  if (!todo) return <p className="p-6 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : ''}</p>
  if (!todo.tracked) {
    return (
      <div className="p-8 text-center text-muted-foreground">
        No category is kept in packages yet. Open{' '}
        <Link href="/masters/item-categories" className="font-semibold text-primary hover:underline">
          Masters → Item Categories
        </Link>
        , edit a category such as Fabric or Trims, and tick <span className="font-semibold text-foreground">Track by package</span>.
      </div>
    )
  }

  if (from === 'grn') {
    return (
      <>
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2 text-xs text-muted-foreground">
          <span>{grnFilter ? 'This GRN' : 'GRNs of the last 90 days'}: what came in and has no sticker yet.</span>
          {grnFilter && (
            <button className="btn-ghost h-8" onClick={onClearGrn}>
              <X size={14} /> Show all GRNs
            </button>
          )}
        </div>
        {grnRows.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{searching ? 'Nothing received matches that.' : 'Everything received is labelled.'}</p>
        ) : (
          <>
          {tickBar}
          {/* On a phone: one card per line received, its button at the foot. */}
          <ul className="divide-y divide-border md:hidden">
            {grnRows.map((l) => (
              <li key={l.grnLineId} className="space-y-2 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  {creator && <Tick on={ticked.has(grnKey(l))} onChange={() => flip(grnKey(l))} label={`Tick ${l.item}`} />}
                  <div className="min-w-0 flex-1">
                    <div className="font-medium leading-snug text-foreground">{l.item}</div>
                    {itemShade(l) && <div className="text-xs text-muted-foreground">{itemShade(l)}</div>}
                    <div className="font-mono text-xs text-muted-foreground">{l.itemCode}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-semibold tabular-nums text-foreground">
                      {qtyText(l.toLabel)} <span className="text-xs font-normal text-muted-foreground">{l.unit}</span>
                    </div>
                    <div className="text-[11px] text-muted-foreground">to label, of {qtyText(l.accepted)}</div>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground">
                  <span className="font-mono">{l.grnNumber}</span> · {day(l.grnDate)} · {l.supplier}
                  <br />
                  {l.store}
                  {l.lotNo ? ` · Lot ${l.lotNo}` : ''}
                </div>
                {creator && (
                  <button className="btn-primary h-10 w-full justify-center" onClick={() => onLabel(grnTarget(l))}>
                    <Tags size={14} /> Make stickers
                  </button>
                )}
              </li>
            ))}
          </ul>
          <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`hidden md:block ${EASY_SIDEWAYS_BAR}`}>
            <table className="data-table table-compact min-w-full">
              <thead>
                <tr className="bg-secondary">
                  {creator && (
                    <th className="w-10">
                      <Tick
                        on={grnRows.length > 0 && grnRows.every((l) => ticked.has(grnKey(l)))}
                        some={grnRows.some((l) => ticked.has(grnKey(l)))}
                        onChange={() => flipAll(grnRows.map(grnKey))}
                        label="Tick them all"
                      />
                    </th>
                  )}
                  <th>GRN</th>
                  <th>Date</th>
                  <th>Supplier</th>
                  <th>Item</th>
                  <th>Design · Colour</th>
                  <th>Lot</th>
                  <th>Store</th>
                  <th className="text-right">Received</th>
                  <th className="text-right whitespace-nowrap">To label</th>
                  <th className={pinnedHead} />
                </tr>
              </thead>
              <tbody>
                {grnRows.map((l, i) => (
                  <tr key={l.grnLineId} data-row tabIndex={i === 0 ? 0 : -1} className={ticked.has(grnKey(l)) ? 'bg-primary/5' : undefined}>
                    {creator && (
                      <td>
                        <Tick on={ticked.has(grnKey(l))} onChange={() => flip(grnKey(l))} label={`Tick ${l.item}`} />
                      </td>
                    )}
                    <td className="whitespace-nowrap">
                      <span className="teal-ink font-mono text-[12.5px] font-semibold">{l.grnNumber}</span>
                    </td>
                    <td className={`${cMain} whitespace-nowrap`}>{day(l.grnDate)}</td>
                    <td className={`${cMain} max-w-[12rem] truncate`} title={l.supplier ?? undefined}>{l.supplier ?? none}</td>
                    <td>
                      <div className={`${cMain} max-w-[14rem] truncate font-medium`} title={l.item}>{l.item}</div>
                      <div className={`${cUnder} font-mono`}>{l.itemCode}</div>
                    </td>
                    <td className={`${cMain} max-w-[14rem] truncate`} title={itemShade(l) || undefined}>{itemShade(l) || none}</td>
                    <td className={`${cCode} whitespace-nowrap`}>{l.lotNo ?? none}</td>
                    <td className={`${cMain} whitespace-nowrap`}>{l.store}</td>
                    <td className="text-right tabular-nums text-[13px] whitespace-nowrap">
                      {qtyText(l.accepted)} <span className="text-muted-foreground text-[11px]">{l.unit}</span>
                    </td>
                    <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">
                      {qtyText(l.toLabel)} <span className="text-muted-foreground text-[11px] font-normal">{l.unit}</span>
                    </td>
                    <td className={pinned}>
                      {creator && (
                        <button data-row-open className="btn-primary h-9" onClick={() => onLabel(grnTarget(l))}>
                          <Tags size={14} /> Make stickers
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
          </>
        )}
      </>
    )
  }

  return (
    <>
      <div className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
        Stock without stickers, what came in last at the top.
      </div>
      {rackRows.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">{searching ? 'Nothing on the racks matches that.' : 'All the stock of these items is in labelled packages.'}</p>
      ) : (
        <>
        {tickBar}
        {/* On a phone: one card per item and store, its button at the foot. */}
        <ul className="divide-y divide-border md:hidden">
          {rackRows.map((l) => (
            <li key={rackKey(l)} className="space-y-2 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                {creator && <Tick on={ticked.has(rackKey(l))} onChange={() => flip(rackKey(l))} label={`Tick ${l.item}`} />}
                <div className="min-w-0 flex-1">
                  <div className="font-medium leading-snug text-foreground">{l.item}</div>
                  {itemShade(l) && <div className="text-xs text-muted-foreground">{itemShade(l)}</div>}
                  <div className="font-mono text-xs text-muted-foreground">{l.itemCode}</div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="font-semibold tabular-nums text-foreground">
                    {qtyText(l.qty)} <span className="text-xs font-normal text-muted-foreground">{l.unit}</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">without a sticker</div>
                </div>
              </div>
              <div className="text-xs text-muted-foreground">
                {l.store} · {l.owner ?? 'Ours'} · came in {l.lastIn ? day(l.lastIn) : '—'}
                {l.lotNo ? ` · Lot ${l.lotNo}` : ''}
              </div>
              {creator && (
                <button className="btn-secondary h-10 w-full justify-center" onClick={() => onLabel(rackTarget(l))}>
                  <Tags size={14} /> Make stickers
                </button>
              )}
            </li>
          ))}
        </ul>
        <ScrollableTable fitScreen={TABLE_FOOT_ROOM} className={`hidden md:block ${EASY_SIDEWAYS_BAR}`}>
          <table className="data-table table-compact min-w-full">
            <thead>
              <tr className="bg-secondary">
                {creator && (
                  <th className="w-10">
                    <Tick
                      on={rackRows.length > 0 && rackRows.every((l) => ticked.has(rackKey(l)))}
                      some={rackRows.some((l) => ticked.has(rackKey(l)))}
                      onChange={() => flipAll(rackRows.map(rackKey))}
                      label="Tick them all"
                    />
                  </th>
                )}
                <th>Item</th>
                <th>Design · Colour</th>
                <th>Lot</th>
                <th>Store</th>
                <th>Owner</th>
                <th className="whitespace-nowrap">Came in</th>
                <th className="text-right whitespace-nowrap">Without a sticker</th>
                <th className={pinnedHead} />
              </tr>
            </thead>
            <tbody>
              {rackRows.map((l, i) => (
                <tr key={rackKey(l)} data-row tabIndex={i === 0 ? 0 : -1} className={ticked.has(rackKey(l)) ? 'bg-primary/5' : undefined}>
                  {creator && (
                    <td>
                      <Tick on={ticked.has(rackKey(l))} onChange={() => flip(rackKey(l))} label={`Tick ${l.item}`} />
                    </td>
                  )}
                  <td>
                    <div className={`${cMain} max-w-[14rem] truncate font-medium`} title={l.item}>{l.item}</div>
                    <div className={`${cUnder} font-mono`}>{l.itemCode}</div>
                  </td>
                  <td className={`${cMain} max-w-[14rem] truncate`} title={itemShade(l) || undefined}>{itemShade(l) || none}</td>
                  <td className={`${cCode} whitespace-nowrap`}>{l.lotNo ?? none}</td>
                  <td className={`${cMain} whitespace-nowrap`}>{l.store}</td>
                  <td className={`${cMain} whitespace-nowrap`}>{l.owner ?? 'Ours'}</td>
                  <td className={`${cMain} whitespace-nowrap`}>{l.lastIn ? day(l.lastIn) : '—'}</td>
                  <td className="text-right tabular-nums text-[13px] font-semibold whitespace-nowrap">
                    {qtyText(l.qty)} <span className="text-muted-foreground text-[11px] font-normal">{l.unit}</span>
                  </td>
                  <td className={pinned}>
                    {creator && (
                      <button data-row-open className="btn-secondary h-9" onClick={() => onLabel(rackTarget(l))}>
                        <Tags size={14} /> Make stickers
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>
        </>
      )}
    </>
  )
}

export default function PackagesPage() {
  return (
    <Suspense fallback={null}>
      <PackagesScreen />
    </Suspense>
  )
}
