'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowRightLeft, FileText, Lock, Package, Plus, Tag, Trash2, Undo2, type LucideIcon } from 'lucide-react'
import { api, apiErrorMessage, masterResource } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { everyItem, itemShade, type ShadeFields } from '@/lib/items'
import { loadInHouseBrands, type OwnBrand } from '@/components/sales/brand'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'

type Kind = 'EARMARK' | 'MOVE' | 'RELEASE'
interface Store {
  id: string
  name: string
  kind?: string
}
type Item = ShadeFields & { id: string; code: string; name: string; uom?: { symbol: string } | null }
interface HeldRow {
  itemId: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  sizeId: string | null
  sizeCode: string | null
  grade?: string
  brandId?: string | null
  qty: number
}
interface ShareInfo {
  brandId: string | null
  share: string
  qty: number
  held: number
  free: number
  avgRate: number
  loose: number
  stickers: Array<{ code: string; qty: number; lotNo: string | null; rack: string | null; onRoll: string | null }>
  tags: string[]
}
interface Line {
  key: string
  pick: string
  qty: string
  stickers: string[]
  tags: string
}

/** The three things it can do, each with the way the stock goes. */
const KINDS: Array<{ kind: Kind; label: string; hint: string; from: string; to: string; icon: LucideIcon }> = [
  { kind: 'EARMARK', label: 'Earmark for a brand', hint: 'Set central stock aside for one brand', from: 'Central stock', to: 'A brand', icon: Tag },
  { kind: 'MOVE', label: 'Move between brands', hint: 'Hand one brand’s stock to another brand', from: 'A brand', to: 'Another brand', icon: ArrowRightLeft },
  { kind: 'RELEASE', label: 'Release to central', hint: 'Give a brand’s stock back to central stock', from: 'A brand', to: 'Central stock', icon: Undo2 },
]

/** A box that cannot change here: central stock on the side it is fixed to. */
function Fixed({ children }: { children: React.ReactNode }) {
  return (
    <div className="form-input text-muted-foreground flex cursor-not-allowed items-center gap-2 opacity-75" title="Fixed for this kind of reallocation">
      <Lock size={13} className="shrink-0" />
      {children}
    </div>
  )
}

const pickKey = (h: Pick<HeldRow, 'itemId' | 'sizeId' | 'grade'>) => `${h.itemId}|${h.sizeId ?? ''}|${h.grade ?? 'A'}`
const parsePick = (k: string) => {
  const [itemId, sizeId, grade] = k.split('|')
  return { itemId, sizeId: sizeId || null, grade: grade || 'A' }
}
const emptyLine = (): Line => ({ key: Math.random().toString(36).slice(2), pick: '', qty: '', stickers: [], tags: '' })
const splitCodes = (t: string) => [...new Set(t.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean))]
const round3 = (n: number) => Math.round(n * 1000) / 1000

/**
 * Raising a Stock Reallocation: central stock earmarked for a brand, one
 * brand's stock handed to another, or an earmark released. Nothing moves on
 * the rack; it waits for someone other than its maker to approve it.
 */
export function ReallocationDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string, id: string) => void }) {
  const [kind, setKind] = useState<Kind>('EARMARK')
  const [stores, setStores] = useState<Store[]>([])
  const [brands, setBrands] = useState<OwnBrand[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [warehouseId, setWarehouseId] = useState('')
  const [fromBrandId, setFromBrandId] = useState('')
  const [toBrandId, setToBrandId] = useState('')
  const [reason, setReason] = useState('')
  const [held, setHeld] = useState<HeldRow[]>([])
  const [shares, setShares] = useState<Record<string, ShareInfo[]>>({})
  const [lines, setLines] = useState<Line[]>([emptyLine()])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(newRequestId())

  useEffect(() => {
    void (async () => {
      try {
        const [w, b, i] = await Promise.all([
          masterResource<Store>('warehouses').list({ limit: 100, active: true }),
          loadInHouseBrands(),
          // Every item, switched off or not: one switched off can still have stock to move, and needs its name.
          everyItem<Item>({ sort: 'name', order: 'asc' }),
        ])
        const real = w.data.filter((x) => x.kind !== 'TRANSIT')
        setStores(real)
        if (real.length === 1) setWarehouseId(real[0].id)
        setBrands(b)
        setItems(i)
      } catch (err) {
        setError(apiErrorMessage(err, 'Could not load stores, brands and items.'))
      }
    })()
  }, [])

  // What the store holds, share by share: the giving share's items are offered.
  useEffect(() => {
    if (!warehouseId) return setHeld([])
    api
      .get<{ data: HeldRow[] }>(`/inventory/held?warehouseId=${warehouseId}&grades=all&shares=1`)
      .then((r) => setHeld(r.data.filter((h) => h.ownership === 'OWNED')))
      .catch(() => setHeld([]))
    setShares({})
  }, [warehouseId])

  const giving = kind === 'EARMARK' ? null : fromBrandId || undefined
  const offered = useMemo(() => (giving === undefined ? [] : held.filter((h) => (h.brandId ?? null) === giving)), [held, giving])
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const brandName = (id: string | null) => (id ? (brands.find((b) => b.id === id)?.name ?? 'a brand') : 'Central stock')

  // Each picked balance's shares, for what is free, its stickers and its tags.
  useEffect(() => {
    if (!warehouseId) return
    const want = [...new Set(lines.map((l) => l.pick).filter(Boolean))].filter((k) => !(k in shares))
    if (!want.length) return
    void Promise.all(
      want.map(async (k) => {
        const p = parsePick(k)
        const qs = new URLSearchParams({ warehouseId, itemId: p.itemId, grade: p.grade })
        if (p.sizeId) qs.set('sizeId', p.sizeId)
        try {
          return [k, (await api.get<{ data: ShareInfo[] }>(`/inventory/reallocations/shares?${qs}`)).data] as const
        } catch {
          return [k, [] as ShareInfo[]] as const
        }
      }),
    ).then((got) => setShares((s) => ({ ...s, ...Object.fromEntries(got) })))
  }, [lines, warehouseId, shares])

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  const shareOf = (l: Line) => (l.pick ? (shares[l.pick] ?? []).find((s) => s.brandId === (giving ?? null)) : undefined)

  const problem = (() => {
    if (!warehouseId) return 'Pick the store'
    if (kind !== 'EARMARK' && !fromBrandId) return 'Pick the brand it comes from'
    if (kind !== 'RELEASE' && !toBrandId) return 'Pick the brand it goes to'
    if (kind === 'MOVE' && fromBrandId === toBrandId) return 'The two brands are the same'
    if (reason.trim().length < 5) return 'Say why, in a few words'
    const filled = lines.filter((l) => l.pick && Number(l.qty) > 0)
    if (!filled.length) return 'Add an item and how much'
    for (const l of filled) {
      const s = shareOf(l)
      const name = itemsById.get(parsePick(l.pick).itemId)?.name ?? 'An item'
      if (s && Number(l.qty) > s.free + 0.0005) return `${name}: only ${s.free} is free in ${s.share}`
      if (s && !parsePick(l.pick).sizeId) {
        const need = round3(Math.max(0, Number(l.qty) - s.loose))
        const named = round3(l.stickers.reduce((t, c) => t + (s.stickers.find((x) => x.code === c)?.qty ?? 0), 0))
        if (named + 0.0005 < need) return `${name}: tick rolls for at least ${need} (only ${s.loose} is loose)`
      }
      if (s && parsePick(l.pick).sizeId) {
        const need = Math.max(0, Math.ceil(Number(l.qty) - (s.qty - s.tags.length) - 1e-9))
        if (splitCodes(l.tags).length < need) return `${name}: scan at least ${need} of the pieces’ tags`
      }
    }
    return null
  })()

  const save = async () => {
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    try {
      const body = {
        kind,
        warehouseId,
        fromBrandId: kind === 'EARMARK' ? null : fromBrandId,
        toBrandId: kind === 'RELEASE' ? null : toBrandId,
        reason: reason.trim(),
        requestId: requestId.current,
        lines: lines
          .filter((l) => l.pick && Number(l.qty) > 0)
          .map((l) => {
            const p = parsePick(l.pick)
            return {
              itemId: p.itemId,
              sizeId: p.sizeId,
              grade: p.grade,
              qty: Number(l.qty),
              ...(l.stickers.length ? { packageCodes: l.stickers } : {}),
              ...(splitCodes(l.tags).length ? { garmentCodes: splitCodes(l.tags) } : {}),
            }
          }),
      }
      const res = await api.post<{ data: { id: string }; message: string }>('/inventory/reallocations', body)
      onSaved(res.message, res.data.id)
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not raise it.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={ArrowRightLeft}
      title="New Reallocation"
      subtitle="Earmark, move or release brand stock. Nothing moves on the rack; someone other than you approves it."
      width="max-w-5xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
          {busy ? 'Saving…' : 'Raise for approval'}
        </button>
      }
      footer={
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={problem ? <span className="text-amber-600">{problem}</span> : 'Its value moves at the giving share’s average: the company’s stock and value do not change.'}
    >
      <div className="space-y-4">
        <Section icon={ArrowRightLeft} title="What do you want to do?">
          <div className="grid gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="What it does">
            {KINDS.map((k) => {
              const on = kind === k.kind
              return (
                <button
                  key={k.kind}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    setKind(k.kind)
                    setLines([emptyLine()])
                  }}
                  className={`rounded-xl border p-3 text-left transition-colors ${on ? 'border-primary bg-primary/5 ring-primary/30 ring-2' : 'border-border hover:border-primary/50'}`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${on ? 'border-primary/40 bg-primary/15' : 'border-border bg-secondary'}`}>
                      <k.icon size={15} className={on ? 'text-primary' : 'text-muted-foreground'} />
                    </span>
                    <span className={`text-sm font-semibold ${on ? 'text-primary' : 'text-foreground'}`}>{k.label}</span>
                  </span>
                  <span className="text-muted-foreground mt-2 block text-xs">{k.hint}</span>
                  <span className="text-muted-foreground mt-1.5 flex items-center gap-1.5 text-[11px]">
                    <span className="text-foreground">{k.from}</span>
                    <ArrowRight size={11} />
                    <span className="text-foreground">{k.to}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </Section>

        <Section icon={FileText} title="Details">
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            <label className="block">
              <span className="form-label">
                Store <span className="text-red-400">*</span>
              </span>
              <SmartSelect className="form-input" value={warehouseId} onChange={(e) => (setWarehouseId(e.target.value), setLines([emptyLine()]))} aria-label="Store">
                <option value="">Choose a store…</option>
                {stores.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </SmartSelect>
            </label>
            <label className="block">
              <span className="form-label">
                From {kind !== 'EARMARK' && <span className="text-red-400">*</span>}
              </span>
              {kind === 'EARMARK' ? (
                <Fixed>Central stock</Fixed>
              ) : (
                <SmartSelect className="form-input" value={fromBrandId} onChange={(e) => (setFromBrandId(e.target.value), setLines([emptyLine()]))} aria-label="From brand">
                  <option value="">Choose the brand it comes from…</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </SmartSelect>
              )}
            </label>
            <label className="block">
              <span className="form-label">
                To {kind !== 'RELEASE' && <span className="text-red-400">*</span>}
              </span>
              {kind === 'RELEASE' ? (
                <Fixed>Central stock</Fixed>
              ) : (
                <SmartSelect className="form-input" value={toBrandId} onChange={(e) => setToBrandId(e.target.value)} aria-label="To brand">
                  <option value="">Choose the brand it goes to…</option>
                  {brands
                    .filter((b) => b.id !== fromBrandId)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </SmartSelect>
              )}
            </label>
            <label className="block sm:col-span-3">
              <span className="form-label">
                Reason <span className="text-red-400">*</span>
              </span>
              <input className="form-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Fabric for the Stich Code summer range" maxLength={500} />
            </label>
          </div>
        </Section>

        <Section
          icon={Package}
          title="Items"
          actions={
            <button type="button" className="btn-secondary h-8 text-xs" onClick={() => setLines([...lines, emptyLine()])}>
              <Plus size={13} /> Add item
            </button>
          }
        >
          <div className="border-border -mx-1 overflow-x-auto rounded-lg border">
            <table className="data-table table-compact w-full min-w-[760px]">
              <thead>
                <tr className="bg-secondary">
                  <th className="w-10">#</th>
                  <th>Item from {giving === undefined ? 'the brand' : brandName(giving ?? null)}</th>
                  <th className="w-56">Available</th>
                  <th className="w-36 text-right">Quantity</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
            {lines.map((l, i) => {
              const s = shareOf(l)
              const p = l.pick ? parsePick(l.pick) : null
              const item = p ? itemsById.get(p.itemId) : undefined
              const unit = item?.uom?.symbol ?? ''
              const need = s && p && !p.sizeId ? round3(Math.max(0, Number(l.qty || 0) - s.loose)) : 0
              return (
                <Fragment key={l.key}>
                  <tr>
                    <td className="text-muted-foreground tabular-nums">{i + 1}</td>
                    <td>
                      <SmartSelect
                        className="form-input h-9"
                        value={l.pick}
                        onChange={(e) => setLine(l.key, { pick: e.target.value, stickers: [], tags: '' })}
                        aria-label={`Item on line ${i + 1}`}
                        disabled={!warehouseId || giving === undefined}
                      >
                        <option value="">{!warehouseId ? 'Pick the store above first' : giving === undefined ? 'Pick the brand it comes from, above' : offered.length ? 'Choose an item…' : `Nothing of ${brandName(giving ?? null)} in this store`}</option>
                        {offered.map((h) => {
                          const it = itemsById.get(h.itemId)
                          return (
                            <option key={pickKey(h)} value={pickKey(h)}>
                              {it ? `${it.code} · ${it.name}` : h.itemId}
                              {itemShade(it) ? ` · ${itemShade(it)}` : ''}
                              {h.sizeCode ? ` · size ${h.sizeCode}` : ''}
                              {h.grade && h.grade !== 'A' ? ` · grade ${h.grade}` : ''} · {h.qty.toLocaleString('en-IN')} {it?.uom?.symbol ?? ''}
                            </option>
                          )
                        })}
                      </SmartSelect>
                    </td>
                    <td className="text-xs">
                      {s ? (
                        <>
                          <span className="text-foreground font-medium tabular-nums">
                            {s.free.toLocaleString('en-IN')} {unit} free
                          </span>
                          <span className="text-muted-foreground block tabular-nums">
                            of {s.qty.toLocaleString('en-IN')}
                            {s.held > 0 ? ` (${s.held} held)` : ''} · ₹{s.avgRate.toLocaleString('en-IN')} each{!p?.sizeId ? ` · ${s.loose} loose` : ''}
                          </span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="text-right">
                      <StepInput className="form-input h-9 text-right" value={l.qty} onValueChange={(v) => setLine(l.key, { qty: v })} decimals min={0} aria-label={`Quantity on line ${i + 1}`} />
                    </td>
                    <td>
                      {lines.length > 1 && (
                        <button type="button" className="btn-ghost h-8 px-2" onClick={() => setLines(lines.filter((x) => x.key !== l.key))} aria-label={`Remove line ${i + 1}`}>
                          <Trash2 size={13} />
                        </button>
                      )}
                    </td>
                  </tr>
                  {s && p && !p.sizeId && s.stickers.length > 0 && (
                    <tr>
                      <td colSpan={5} className="pb-2 pt-0">
                        <div className={`rounded-lg border p-2 ${need > 0 ? 'border-amber-500/60' : 'border-border'} bg-secondary/40`}>
                          <p className="text-xs font-medium">
                            Rolls · <span className="text-muted-foreground font-normal">{need > 0 ? `tick rolls for at least ${need} ${unit}; the last one ticked can go in part, riding on its roll as a sticker of its own` : 'loose stock covers it; tick rolls only if these are the ones'}</span>
                          </p>
                          <div className="mt-1.5 grid max-h-40 grid-cols-2 gap-x-3 overflow-y-auto sm:grid-cols-4">
                            {s.stickers.map((st) => (
                              <label key={st.code} className="flex items-center gap-1.5 font-mono text-[11px]">
                                <input
                                  type="checkbox"
                                  checked={l.stickers.includes(st.code)}
                                  onChange={(e) => setLine(l.key, { stickers: e.target.checked ? [...l.stickers, st.code] : l.stickers.filter((x) => x !== st.code) })}
                                />
                                {st.code} · {st.qty} {unit}
                                {st.lotNo ? ` · lot ${st.lotNo}` : ''}
                              </label>
                            ))}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                  {s && p?.sizeId && s.tags.length > 0 && (
                    <tr>
                      <td colSpan={5} className="pb-2 pt-0">
                        <textarea
                          className="form-input min-h-[38px] w-full font-mono text-xs"
                          placeholder={`Scan the tags of the pieces moving (${s.tags.length} of the ${s.qty} here are tagged)`}
                          value={l.tags}
                          onChange={(e) => setLine(l.key, { tags: e.target.value })}
                          aria-label={`Tags on line ${i + 1}`}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
              </tbody>
            </table>
          </div>
          <p className="text-muted-foreground mt-2 text-[11px]">Only items this share holds in the store are offered. Stock on rolls asks which rolls; tagged pieces ask for their tags.</p>
        </Section>
      </div>
    </FormFrame>
  )
}
