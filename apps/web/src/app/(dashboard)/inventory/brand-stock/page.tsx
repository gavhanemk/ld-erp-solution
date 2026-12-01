'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, ArrowRight, Building2, Clock, Plus, RefreshCw, Search, ShieldAlert, Tag, Tags } from 'lucide-react'
import { api, apiErrorMessage, can } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { MultiFilter } from '@/components/ui/MultiFilter'
import { loadInHouseBrands, type OwnBrand } from '@/components/sales/brand'
import { ReallocationDialog } from '@/components/inventory/ReallocationDialog'
import { REALLOCATION_STATUS, ReallocationView, type Reallocation } from '@/components/inventory/ReallocationView'
import { CustomersMaterial } from '@/components/inventory/CustomersMaterial'

type View = 'MANUAL' | 'PENDING' | 'AUTO' | 'CLOSED' | 'ALL'
const VIEWS: Array<{ key: View; label: string }> = [
  { key: 'MANUAL', label: 'Raised by people' },
  { key: 'PENDING', label: 'Waiting for approval' },
  { key: 'AUTO', label: 'Automatic (MOs and challans)' },
  { key: 'CLOSED', label: 'Refused, withdrawn, reversed' },
  { key: 'ALL', label: 'All' },
]

/** One share of our own stock: central stock, or a brand's. */
interface ShareFigure {
  brandId: string | null
  name: string
  value: number
  items: number
}
interface Summary {
  central: ShareFigure
  brands: ShareFigure[]
  pending: number
}

const when = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const qtyOf = (n: string | number) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 })
const itemsOf = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A brand's name as a chip; central stock, which is the company's, in grey. */
function Share({ name }: { name: string | null }) {
  return name ? <span className="badge-info whitespace-nowrap">{name}</span> : <span className="badge-neutral whitespace-nowrap">Central stock</span>
}

/** Which brand a line is about: the one that got the stock, gave it back, or both for a move. */
function BrandCell({ r }: { r: Reallocation }) {
  if (r.kind === 'MOVE')
    return (
      <span className="flex flex-wrap items-center gap-1">
        <Share name={r.fromBrand?.name ?? null} />
        <ArrowRight size={12} className="text-muted-foreground" />
        <Share name={r.toBrand?.name ?? null} />
      </span>
    )
  return <Share name={(r.kind === 'RELEASE' ? r.fromBrand?.name : r.toBrand?.name) ?? null} />
}

/** What happened, in a few words a store keeper would say; the Brand column already names the brand. */
function what(r: Reallocation): string {
  if (r.kind === 'EARMARK') return 'Assigned from central stock'
  if (r.kind === 'MOVE') return 'Handed from one brand to the other'
  if (r.kind === 'RELEASE') return 'Returned to central stock'
  if (r.dc) return `From central stock, for challan ${r.dc.dcNumber}`
  if (r.mo) return `From central stock, for ${r.mo.moNumber}`
  return 'From central stock'
}

/** The first item on it, and how many more. */
function ItemCell({ r }: { r: Reallocation }) {
  const first = r.lines[0]
  if (!first) return <span className="text-muted-foreground">—</span>
  const shade = itemShade(first.item)
  return (
    <>
      <span className="text-foreground">{first.item.name}</span>
      {shade && <span className="text-muted-foreground"> · {shade}</span>}
      {first.size && <span className="text-muted-foreground"> · {first.size.code}</span>}
      <span className="text-muted-foreground block tabular-nums">
        {qtyOf(first.qty)} {first.item.uom?.symbol ?? ''}
        {r.lines.length > 1 ? ` · and ${r.lines.length - 1} more item${r.lines.length > 2 ? 's' : ''}` : ''}
      </span>
    </>
  )
}

/** Who approved it: a person, "Automatic", or an override by the raiser. */
function Approver({ r }: { r: Reallocation }) {
  return (
    <>
      {r.approvedBy?.name ?? (r.kind === 'AUTO' ? 'Automatic' : <span className="text-muted-foreground">—</span>)}
      {r.selfApproved && (
        <span className="badge-warning ml-1" title={r.overrideReason ?? ''}>
          <ShieldAlert size={11} /> override
        </span>
      )}
    </>
  )
}

/**
 * Inventory → Brand Stock. All stock is the company's. Central stock is kept
 * for no brand; a brand's share is set aside for it, on the same rack. The
 * figures at the top say what each share holds; the register lists every
 * change of whose stock it is: what people raised (an earmark, a move between
 * brands, a release back to central), each approved by someone else, and what
 * MOs and challans took from central stock by themselves.
 */
export default function BrandStockPage() {
  const [view, setView] = useState<View>('MANUAL')
  const [brandIds, setBrandIds] = useState<string[]>([])
  const [storeIds, setStoreIds] = useState<string[]>([])
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [stores, setStores] = useState<Array<{ id: string; name: string }>>([])
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Reallocation[]>([])
  const [total, setTotal] = useState(0)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [raising, setRaising] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  // Our brands' stock, or customers' material shown apart (1 Dec 2026).
  const [section, setSection] = useState<'BRANDS' | 'CUSTOMERS'>('BRANDS')
  const mayRaise = can('inventory.brand-stock', 'create')

  useEffect(() => {
    loadInHouseBrands()
      .then(setBrands)
      .catch(() => setBrands([]))
    api
      .get<{ data: Array<{ id: string; name: string; departmentId?: string | null }> }>('/masters/warehouses?limit=100&active=true')
      .then((r) => setStores(r.data.filter((w) => !w.departmentId)))
      .catch(() => setStores([]))
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const qs = new URLSearchParams({ limit: '100' })
      if (view === 'PENDING' || view === 'CLOSED') qs.set('status', view)
      if (view === 'MANUAL' || view === 'AUTO') qs.set('kind', view)
      if (brandIds.length) qs.set('brandId', brandIds.join(','))
      if (storeIds.length) qs.set('warehouseId', storeIds.join(','))
      if (q.trim()) qs.set('q', q.trim())
      const [list, figures] = await Promise.all([
        api.get<{ data: Reallocation[]; pending: number; pagination: { total: number } }>(`/inventory/reallocations?${qs}`),
        api.get<{ data: Summary }>('/inventory/reallocations/summary').catch(() => null),
      ])
      setRows(list.data)
      setTotal(list.pagination?.total ?? list.data.length)
      if (figures) setSummary(figures.data)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not load brand stock.'))
    } finally {
      setLoading(false)
    }
  }, [view, brandIds, storeIds, q])

  useEffect(() => {
    void load()
    const params = new URLSearchParams(window.location.search)
    const id = params.get('open')
    if (params.get('tab') === 'customers') setSection('CUSTOMERS')
    if (id) setOpen(id)
  }, [load])

  const pending = summary?.pending ?? 0
  const narrowed = brandIds.length > 0 || storeIds.length > 0 || q.trim() !== ''
  const card = (active: boolean) => `glass-card p-4 text-left transition-colors hover:border-primary/50 ${active ? 'border-primary ring-2 ring-primary/30' : ''}`
  const onlyBrand = (id: string) => brandIds.length === 1 && brandIds[0] === id
  const pill = (active: boolean) =>
    `whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium transition-colors ${active ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'}`

  return (
    <div className="space-y-5">
      <div className="page-header gap-3">
        <div className="min-w-0">
          <h1 className="page-title text-xl sm:text-2xl">Brand Stock</h1>
          <p className="page-subtitle">Whose stock it is: central stock, kept for no brand, or a brand&rsquo;s share. Nothing moves on the rack.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button className="btn-ghost" onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh">
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} />
          </button>
          {section === 'BRANDS' && mayRaise && (
            <button type="button" className="btn-primary" onClick={() => setRaising(true)} data-hotkey="new" aria-keyshortcuts="Alt+N">
              <Plus size={15} /> <span className="hidden sm:inline">New Reallocation</span>
              <span className="sm:hidden">New</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 flex items-start gap-3 rounded-lg border p-3">
          <AlertCircle size={16} className="text-destructive mt-0.5 shrink-0" />
          <p className="text-destructive text-sm">{error}</p>
        </div>
      )}
      {message && (
        <div className="border-primary/40 bg-primary/5 rounded-lg border p-3">
          <p className="text-primary text-sm">{message}</p>
        </div>
      )}

      {/* Two kinds of stock, never mixed: our own brands' shares, and customers' material. */}
      <div className="border-border flex gap-1 border-b" role="tablist" aria-label="Whose stock">
        {(
          [
            { key: 'BRANDS', label: 'Our brands’ stock' },
            { key: 'CUSTOMERS', label: 'Customers’ material' },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={section === t.key}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${section === t.key ? 'border-primary text-primary' : 'text-muted-foreground hover:text-foreground border-transparent'}`}
            onClick={() => setSection(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {section === 'CUSTOMERS' && <CustomersMaterial />}

      {section === 'BRANDS' && (
      <>
      {/* What each share holds, at its value; a brand's card shows only that brand's changes. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <button type="button" className={card(false)} onClick={() => setBrandIds([])} title="Show every brand">
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Building2 size={13} /> Central stock
          </p>
          <p className="text-foreground mt-1 text-lg font-bold tabular-nums sm:text-2xl">₹{money(summary?.central.value ?? 0)}</p>
          <p className="text-muted-foreground mt-0.5 text-[11px]">kept for no brand · {itemsOf(summary?.central.items ?? 0)}</p>
        </button>
        {(summary?.brands ?? brands.map((b) => ({ brandId: b.id, name: b.name, value: 0, items: 0 }))).map((b) => (
          <button
            key={b.brandId}
            type="button"
            className={card(onlyBrand(b.brandId!))}
            onClick={() => setBrandIds(onlyBrand(b.brandId!) ? [] : [b.brandId!])}
            title={onlyBrand(b.brandId!) ? 'Show every brand' : `Show only ${b.name}'s changes`}
          >
            <p className="text-muted-foreground flex items-center gap-1.5 truncate text-xs">
              <Tag size={13} className="shrink-0" /> <span className="truncate">{b.name} share</span>
            </p>
            <p className="text-foreground mt-1 text-lg font-bold tabular-nums sm:text-2xl">₹{money(b.value)}</p>
            <p className="text-muted-foreground mt-0.5 text-[11px]">{onlyBrand(b.brandId!) ? 'showing its changes · click for all' : `set aside for it · ${itemsOf(b.items)}`}</p>
          </button>
        ))}
        <button type="button" className={card(view === 'PENDING')} onClick={() => setView(view === 'PENDING' ? 'MANUAL' : 'PENDING')}>
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Clock size={13} /> Waiting for approval
          </p>
          <p className={`mt-1 text-lg font-bold tabular-nums sm:text-2xl ${pending > 0 ? 'text-amber-400' : 'text-foreground'}`}>{pending}</p>
          <p className="text-muted-foreground mt-0.5 text-[11px]">{view === 'PENDING' ? 'showing only these · click for all' : 'someone else approves each one'}</p>
        </button>
      </div>

      <div className="glass-card overflow-hidden p-0">
        {/* Search, the filters and what to show, in one row over the register (the owner, 30 Nov 2026). */}
        <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <div className="bg-field border-field-edge flex w-full items-center gap-2 rounded-lg border px-3 py-1.5 sm:w-52">
            <Search size={14} className="text-muted-foreground shrink-0" />
            <input
              className="text-foreground placeholder:text-muted-foreground w-full border-0 bg-transparent text-sm outline-none"
              placeholder="Number, item, MO…"
              title="Search by number, item, MO or challan"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search brand stock"
              data-hotkey="search"
            />
          </div>
          <MultiFilter label="Brand" options={brands.map((b) => ({ value: b.id, label: b.name }))} selected={brandIds} onChange={setBrandIds} />
          <MultiFilter label="Store" options={stores.map((w) => ({ value: w.id, label: w.name }))} selected={storeIds} onChange={setStoreIds} />
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Show">
            {VIEWS.map((f) => (
              <button key={f.key} type="button" role="radio" aria-checked={view === f.key} className={pill(view === f.key)} onClick={() => setView(f.key)}>
                {f.label}
                {f.key === 'PENDING' && pending > 0 && <span className="bg-amber-500/15 text-amber-500 ml-1.5 rounded-full px-1.5 text-[10px] font-semibold">{pending}</span>}
              </button>
            ))}
          </div>
          {narrowed && (
            <button
              type="button"
              className="text-primary whitespace-nowrap text-xs hover:underline"
              onClick={() => {
                setBrandIds([])
                setStoreIds([])
                setQ('')
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {loading && !rows.length ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton h-12 w-full rounded-lg" />
            ))}
          </div>
        ) : !rows.length ? (
          <div className="px-4 py-12 text-center">
            <Tags size={28} className="text-muted-foreground mx-auto" />
            <p className="text-foreground mt-2 text-sm font-medium">
              {narrowed || view !== 'MANUAL' ? 'Nothing matches these filters.' : 'No reallocation yet.'}
            </p>
            <p className="text-muted-foreground mx-auto mt-1 max-w-lg text-sm">
              {narrowed || view !== 'MANUAL'
                ? 'Try another brand, store or view, or clear the filters.'
                : 'Stock stays central until someone assigns it to a brand. MOs and challans take what they need from central stock by themselves: see “Automatic”.'}
            </p>
            {mayRaise && !narrowed && view === 'MANUAL' && (
              <button type="button" className="btn-primary mx-auto mt-4" onClick={() => setRaising(true)}>
                <Plus size={15} /> New Reallocation
              </button>
            )}
          </div>
        ) : (
          <>
            {/* A phone gets one card a record; wider screens the register. */}
            <div className="divide-border/60 divide-y md:hidden">
              {rows.map((r) => (
                <button key={r.id} type="button" onClick={() => setOpen(r.id)} className="hover:bg-secondary/60 block w-full space-y-1.5 px-4 py-3 text-left">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-primary font-mono text-xs">{r.number}</span>
                    <span className={REALLOCATION_STATUS[r.status].badge}>{REALLOCATION_STATUS[r.status].label}</span>
                  </div>
                  <div className="text-xs">
                    <BrandCell r={r} />
                  </div>
                  <p className="text-foreground text-sm">{what(r)}</p>
                  <div className="text-xs">
                    <ItemCell r={r} />
                  </div>
                  <p className="text-muted-foreground flex flex-wrap justify-between gap-x-3 text-[11px]">
                    <span>
                      {when(r.createdAt)} · {r.warehouse.name}
                    </span>
                    <span className="text-foreground tabular-nums">{r.status === 'PENDING' ? '' : `₹${money(r.value)}`}</span>
                  </p>
                </button>
              ))}
            </div>
            <div className="hidden overflow-x-auto md:block">
              <table className="data-table table-compact w-full min-w-[980px]">
                <thead>
                  <tr className="bg-secondary">
                    <th>Number</th>
                    <th>Raised</th>
                    <th>Brand</th>
                    <th>What happened</th>
                    <th>Item</th>
                    <th>Store</th>
                    <th className="whitespace-nowrap text-right">Value (₹)</th>
                    <th>Status</th>
                    <th>Approved by</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="cursor-pointer" onClick={() => setOpen(r.id)}>
                      <td className="whitespace-nowrap">
                        <button type="button" className="text-primary font-mono text-xs hover:underline" onClick={() => setOpen(r.id)}>
                          {r.number}
                        </button>
                      </td>
                      <td className="text-xs">
                        <span className="whitespace-nowrap">{when(r.createdAt)}</span>
                        <span className="text-muted-foreground block text-[11px]">by {r.requestedBy.name}</span>
                      </td>
                      <td className="text-xs">
                        <BrandCell r={r} />
                      </td>
                      <td className="min-w-[150px] text-xs">{what(r)}</td>
                      <td className="min-w-[200px] text-xs">
                        <ItemCell r={r} />
                      </td>
                      <td className="whitespace-nowrap text-xs">{r.warehouse.name}</td>
                      <td className="text-right tabular-nums">{r.status === 'PENDING' ? <span className="text-muted-foreground">—</span> : money(r.value)}</td>
                      <td className="whitespace-nowrap">
                        <span className={REALLOCATION_STATUS[r.status].badge}>{REALLOCATION_STATUS[r.status].label}</span>
                      </td>
                      <td className="text-xs">
                        <Approver r={r} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* What the chips mean, kept short, under the register. */}
        <div className="border-border text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t px-4 py-2.5 text-[11px]">
          <span className="flex items-center gap-1.5">
            <span className="badge-neutral">Central stock</span> the company&rsquo;s, kept for no brand
          </span>
          <span className="flex items-center gap-1.5">
            <span className="badge-info">Brand</span> set aside for that brand
          </span>
          <span>Only whose stock it is changes, never where it is; each share keeps its own average cost.</span>
          <span className="ml-auto whitespace-nowrap tabular-nums">
            {total > rows.length ? `Showing the latest ${rows.length} of ${total}: pick a brand or search to narrow it` : `${total} ${total === 1 ? 'record' : 'records'}`}
          </span>
        </div>
      </div>
      </>
      )}

      {raising && (
        <ReallocationDialog
          onClose={() => setRaising(false)}
          onSaved={(m, id) => {
            setRaising(false)
            setMessage(m)
            setOpen(id)
            void load()
          }}
        />
      )}
      {open && (
        <ReallocationView
          id={open}
          onClose={() => setOpen(null)}
          onChanged={(m) => {
            setMessage(m)
            void load()
          }}
        />
      )}
    </div>
  )
}
