'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, CheckCircle2, ClipboardList, Loader2, PackageCheck, Printer, Tag, Undo2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { BundleScanBox, type ScannedBundle } from '@/components/production/floor/BundleScanBox'
import { ContractorField } from '@/components/production/floor/FloorPicks'

type ReadyLine = { moLineId: string; itemId: string | null; itemCode: string | null; color: string; style: string; sizes: Array<{ sizeId: string; code: string; a: number; b: number }> }
type PackedCarton = { id: string; code: string; status: string; packedAtStep: boolean; grade: string; pieces: number; tags: number; canUndo: boolean; position: number }
type Ready = {
  mo: { id: string; moNumber: string; soId?: string | null; soNumber: string | null; poRef: string | null; customer: string | null; brand: string; ownBrand: boolean; tags: boolean; isJobWork: boolean }
  lines: ReadyLine[]
  cartons: PackedCarton[]
  lastStepIds: string[]
  handStepIds: string[]
}
type Closed = { cartonId: string; code: string; tagIds: string[]; position: number; message: string }

const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
const key = (moLineId: string, sizeId: string) => `${moLineId}|${sizeId}`

/**
 * Pack cartons at the Packing step (barcodes Phase 3, 23 Dec 2026): what the order has ready on the left, the carton
 * being filled on the right. Closing it books its pieces into finished goods, makes our tags for them (own-brand
 * orders) and seals the carton; then its label and tags print, and the next carton starts. Customers' goods get no
 * stickers and nothing is asked about them.
 */
export function PackAtStepDialog({ moId, onClose, onDone }: { moId: string; onClose: () => void; onDone: (message: string) => void }) {
  const [data, setData] = useState<Ready | null>(null)
  const [stores, setStores] = useState<Array<{ id: string; name: string }>>([])
  const [storeId, setStoreId] = useState('')
  const [date, setDate] = useState(today())
  const [contractorId, setContractorId] = useState('')
  const [note, setNote] = useState('')
  const [grade, setGrade] = useState<'A' | 'B'>('A')
  const [qty, setQty] = useState<Record<string, string>>({})
  const [grossKg, setGrossKg] = useState('')
  const [netKg, setNetKg] = useState('')
  const [bundleIds, setBundleIds] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState(false)
  const [closed, setClosed] = useState<Closed | null>(null)
  const [undoing, setUndoing] = useState<{ id: string; code: string; reason: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Opened straight from an address (?pack=), the window is drawn once the page is in the browser.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // One request a carton: a double click or a retry closes it once.
  const requestId = useRef(newRequestId())

  const load = () =>
    api
      .get<{ data: Ready }>(`/fg-cartons/ready/${moId}`)
      .then((r) => setData(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the order.'))
  useEffect(() => {
    void load()
    api
      .get<{ data: Array<{ id: string; name: string }> }>('/masters/warehouses?active=true&limit=100')
      .then((r) => {
        setStores(r.data)
        if (r.data.length === 1) setStoreId(r.data[0].id)
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moId])

  const readyOf = (s: { a: number; b: number }) => (grade === 'B' ? s.b : s.a)
  const lines = useMemo(
    () =>
      (data?.lines ?? []).flatMap((l) =>
        l.sizes
          .map((z) => ({ line: l, size: z, n: Math.floor(Number(qty[key(l.moLineId, z.sizeId)]) || 0) }))
          .filter((x) => x.n > 0),
      ),
    [data, qty],
  )
  const total = lines.reduce((s, x) => s + x.n, 0)
  const kind = !lines.length ? null : new Set(lines.map((x) => x.line.moLineId)).size > 1 ? 'Mixed' : lines.length > 1 ? 'Ratio' : 'Solid'
  const nextPosition = Math.max(0, ...(data?.cartons ?? []).map((c) => c.position)) + 1
  const tagWord = !data ? '' : data.mo.tags ? `our tags: ${total}` : data.mo.ownBrand ? 'no tags ("Tag garments" is off for this order)' : 'no tags: customer goods'

  const check = (): string | null => {
    if (!storeId) return 'Pick the finished-goods store first.'
    if (!total) return 'Type how many pieces of each size go in this carton, or scan bundles.'
    const over = lines.find((x) => x.n > readyOf(x.size))
    if (over) return `Only ${readyOf(over.size)} pcs of ${over.line.itemCode ?? over.line.color} size ${over.size.code} are ready (grade ${grade}).`
    const noItem = lines.find((x) => !x.line.itemId)
    if (noItem) return `${noItem.line.style} ${noItem.line.color} has no finished item in Masters → Items. Add it first.`
    return null
  }

  const closeCarton = async () => {
    if (!data) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: Omit<Closed, 'message'> }>('/fg-cartons/close', {
        moId,
        warehouseId: storeId,
        receiptDate: date,
        notes: note.trim() || null,
        grossKg: Number(grossKg) > 0 ? Number(grossKg) : null,
        netKg: Number(netKg) > 0 ? Number(netKg) : null,
        lines: lines.map((x) => ({ itemId: x.line.itemId, sizeId: x.size.sizeId, grade, qty: x.n })),
        bundleIds: [...bundleIds],
        contractorId: contractorId || null,
        scanned: bundleIds.size > 0,
        requestId: requestId.current,
      })
      setClosed({ ...res.data, message: res.message })
      setPreview(false)
      void load()
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not close the carton.')
    } finally {
      setBusy(false)
    }
  }

  const nextCarton = () => {
    setClosed(null)
    setQty({})
    setGrossKg('')
    setNetKg('')
    setBundleIds(new Set())
    setError(null)
    requestId.current = newRequestId()
  }

  const undo = async () => {
    if (!undoing) return
    if (undoing.reason.trim().length < 3) {
      setError(`Say why ${undoing.code} is undone, in a few words.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/fg-cartons/${undoing.id}/undo`, { reason: undoing.reason.trim() })
      setUndoing(null)
      if (closed?.code === undoing.code) nextCarton()
      onDone(res.message)
      void load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not undo the carton.')
    } finally {
      setBusy(false)
    }
  }

  // A scanned bundle: what it has ready (for this carton's grade) goes in, size by size, as the server counts it.
  async function addBundle(b: ScannedBundle): Promise<{ tone: 'ok' | 'info' | 'warn'; text: string }> {
    if (!data) return { tone: 'warn', text: 'Still opening the order.' }
    if (b.moId !== moId) return { tone: 'warn', text: `${b.code} is on ${b.moNumber}, not ${data.mo.moNumber}. ${b.where}` }
    if (bundleIds.has(b.id)) return { tone: 'info', text: `${b.code} is already in this carton.` }
    const last = new Set(data.lastStepIds)
    const hand = new Set(data.handStepIds)
    const add: Record<string, number> = {}
    let n = 0
    for (const p of b.places) {
      if (p.vendorId || p.qty <= 0) continue
      const ok = grade === 'B' ? p.bucket === 'B_GRADE' : (p.bucket === 'DONE' && last.has(p.stepId)) || (p.bucket === 'WIP' && hand.has(p.stepId))
      if (!ok) continue
      for (const part of p.sizes.length ? p.sizes : [{ sizeId: b.sizeId, qty: p.qty }]) {
        if (!part.sizeId || part.qty <= 0) continue
        add[part.sizeId] = (add[part.sizeId] ?? 0) + part.qty
        n += part.qty
      }
    }
    if (!n) return { tone: 'warn', text: `${b.where} Nothing of it is ready to pack as grade ${grade}.` }
    setQty((q) => {
      const next = { ...q }
      for (const [sizeId, v] of Object.entries(add)) next[key(b.moLineId, sizeId)] = String((Number(next[key(b.moLineId, sizeId)]) || 0) + v)
      return next
    })
    setBundleIds((s) => new Set(s).add(b.id))
    return { tone: 'ok', text: `${b.code} added: ${n} pcs.` }
  }

  const primary = closed ? (
    <button type="button" className="btn-primary" onClick={nextCarton} disabled={busy}>
      <Boxes size={15} /> Next carton
    </button>
  ) : preview ? (
    <button type="button" className="btn-primary" onClick={() => void closeCarton()} disabled={busy}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : <PackageCheck size={15} />} Confirm: close carton
    </button>
  ) : (
    <button
      type="button"
      className="btn-primary"
      onClick={() => {
        const why = check()
        setError(why)
        if (!why) setPreview(true)
      }}
      disabled={busy || !data}
    >
      <PackageCheck size={15} /> Close carton{total ? ` · ${total} pcs` : ''}
    </button>
  )

  const switchGrade = (g: 'A' | 'B') => {
    setGrade(g)
    setQty({})
    setBundleIds(new Set())
    setPreview(false)
  }
  const weights = [Number(grossKg) > 0 ? `gross ${grossKg} kg` : null, Number(netKg) > 0 ? `net ${netKg} kg` : null].filter(Boolean).join(', ')
  const packingListHref = `/print/packing-list?${data?.mo.soId ? `soId=${data.mo.soId}` : `moId=${moId}`}`

  if (!mounted) return null
  // In the purchase windows' look (owner, 24 Dec 2026: "structured, professional, well aligned … like our other modules").
  return (
    <FormFrame
      icon={Boxes}
      title={`Pack cartons${data ? ` · ${data.mo.moNumber}` : ''}`}
      subtitle={data ? [data.mo.customer, data.mo.soNumber, data.mo.poRef ? `PO ${data.mo.poRef}` : null, data.mo.brand].filter(Boolean).join(' · ') : 'Packing the order carton by carton'}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-6xl"
      sheet
      primaryInHeader={false}
      primary={primary}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Done
        </button>
      }
      footerNote={closed ? closed.message : total ? `Carton ${nextPosition} of the order · ${total} pcs · grade ${grade}` : 'One grade a carton'}
    >
      {!data ? (
        !error && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={15} className="animate-spin" /> Opening the order…
          </p>
        )
      ) : (
        <>
          <Section icon={ClipboardList} title="Packing details">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block min-w-0">
                <span className="form-label">Date</span>
                <input type="date" className="form-input" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
              </label>
              {data.lastStepIds[0] ? (
                <div className="min-w-0">
                  <ContractorField stepId={data.lastStepIds[0]} value={contractorId} onChange={setContractorId} label="Packed by" ariaLabel="Packed by" />
                </div>
              ) : null}
              <label className="block min-w-0">
                <span className="form-label">Store</span>
                <SmartSelect className="form-input" value={storeId} onChange={(e) => setStoreId(e.target.value)} aria-label="Store">
                  <option value="">Pick the store</option>
                  {stores.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </SmartSelect>
              </label>
              <label className="block min-w-0">
                <span className="form-label">Note</span>
                <input className="form-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
              </label>
            </div>
          </Section>

          {closed && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 px-4 py-3" role="status">
              <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
              <div className="mr-auto min-w-0">
                <p className="text-foreground text-sm font-semibold">
                  <span className="font-mono">{closed.code}</span> closed · carton {closed.position} of the order
                </p>
                <p className="text-muted-foreground text-xs">Print its label and tags now, then start the next carton.</p>
              </div>
              <button type="button" className="btn-secondary" onClick={() => window.open(`/print/fg-cartons?ids=${closed.cartonId}`, '_blank')}>
                <Printer size={15} /> Print label
              </button>
              {closed.tagIds.length > 0 && (
                <button type="button" className="btn-secondary" onClick={() => window.open(`/print/garments?cartonId=${closed.cartonId}`, '_blank')}>
                  <Tag size={15} /> Print tags ({closed.tagIds.length})
                </button>
              )}
            </div>
          )}

          {preview && !closed && (
            <div className="border-primary/40 bg-primary/5 rounded-xl border px-4 py-3" role="status">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-foreground mr-auto text-sm font-semibold">Check before closing</p>
                <button type="button" className="btn-ghost h-8" onClick={() => setPreview(false)} disabled={busy}>
                  Back to the carton
                </button>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
                {(
                  [
                    ['Carton', `${nextPosition} of the order`],
                    ['Grade', grade],
                    ['Pieces', `${total} pcs`],
                    ['Kind', kind ?? '—'],
                    ['Tags', tagWord],
                    ['Weight', weights || '—'],
                  ] as const
                ).map(([k, v]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-muted-foreground text-[11px] font-semibold uppercase tracking-wide">{k}</dt>
                    <dd className="text-foreground truncate font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-muted-foreground mt-2 text-[13px]">{lines.map((x) => `${x.line.itemCode ?? x.line.color} ${x.size.code} × ${x.n}`).join(' · ')}</p>
            </div>
          )}

          <Section
            icon={PackageCheck}
            title={`This carton · carton ${nextPosition} of the order`}
            actions={
              <div className="border-border bg-secondary inline-flex rounded-lg border p-0.5" role="group" aria-label="Grade of this carton">
                {(['A', 'B'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={cn('h-7 rounded-md px-3 text-[13px] font-semibold', grade === g ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                    onClick={() => switchGrade(g)}
                    disabled={busy || !!closed}
                    aria-pressed={grade === g}
                  >
                    Grade {g}
                  </button>
                ))}
              </div>
            }
          >
            <div className="space-y-3">
              <BundleScanBox rows={[]} scanned={bundleIds} onAdd={() => {}} what="this carton" onUnknown={addBundle} />
              <div className="border-border overflow-x-auto rounded-lg border">
                <table className="sheet-table w-full min-w-[560px] table-fixed text-sm tabular-nums" aria-label="Ready to pack">
                  <colgroup>
                    <col />
                    <col className="w-[22%]" />
                    <col className="w-[9%]" />
                    <col className="w-[13%]" />
                    <col className="w-[13%]" />
                    <col className="w-[16%]" />
                  </colgroup>
                  <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold">Colour</th>
                      <th className="px-3 py-2 text-left font-semibold">Item</th>
                      <th className="px-3 py-2 text-left font-semibold">Size</th>
                      <th className={cn('px-3 py-2 text-right font-semibold', grade === 'A' && 'text-primary')}>Grade A ready</th>
                      <th className={cn('px-3 py-2 text-right font-semibold', grade === 'B' && 'text-primary')}>Grade B ready</th>
                      <th className="px-3 py-2 text-right font-semibold">Pieces</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lines.flatMap((l) =>
                      l.sizes.map((z) => (
                        <tr key={key(l.moLineId, z.sizeId)} className="border-border border-t">
                          <td className="text-foreground truncate px-3 py-2">{l.color}</td>
                          <td className="truncate px-3 py-2 font-mono text-xs">{l.itemCode ?? '—'}</td>
                          <td className="text-foreground px-3 py-2 font-semibold">{z.code}</td>
                          <td className={cn('px-3 py-2 text-right', grade === 'A' ? 'text-foreground font-semibold' : 'text-muted-foreground')}>{z.a}</td>
                          <td className={cn('px-3 py-2 text-right', grade === 'B' ? 'text-foreground font-semibold' : 'text-muted-foreground')}>{z.b}</td>
                          <td className="px-3 py-1.5">
                            <StepInput
                              className="form-input h-8 text-right"
                              value={qty[key(l.moLineId, z.sizeId)] ?? ''}
                              onValueChange={(v) => setQty((q) => ({ ...q, [key(l.moLineId, z.sizeId)]: v }))}
                              aria-label={`Pieces of ${l.itemCode ?? l.color} size ${z.code}`}
                            />
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                  <tfoot>
                    <tr className="border-border bg-secondary/40 border-t">
                      <td className="text-foreground px-3 py-2 font-semibold" colSpan={5}>
                        {kind ? `${kind} carton` : 'Nothing in it yet'}
                      </td>
                      <td className="text-foreground px-3 py-2 text-right font-semibold">{total} pcs</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="grid grid-cols-1 items-end gap-x-4 gap-y-3 sm:grid-cols-[repeat(2,minmax(0,12rem))_1fr]">
                <label className="block min-w-0">
                  <span className="form-label">Gross weight (kg)</span>
                  <StepInput className="form-input text-right" value={grossKg} decimals onValueChange={setGrossKg} aria-label="Gross weight in kg" placeholder="Optional" />
                </label>
                <label className="block min-w-0">
                  <span className="form-label">Net weight (kg)</span>
                  <StepInput className="form-input text-right" value={netKg} decimals onValueChange={setNetKg} aria-label="Net weight in kg" placeholder="Optional" />
                </label>
                <p className="text-muted-foreground text-[13px] sm:text-right">
                  Not packing these in a carton?{' '}
                  <a className="text-primary font-medium hover:underline" href={`/inventory/finished-goods?mo=${moId}`}>
                    Put into stock without a carton
                  </a>
                </p>
              </div>
            </div>
          </Section>

          <Section
            icon={Boxes}
            title={`Cartons of this order (${data.cartons.length})`}
            actions={
              data.cartons.length > 0 && (
                // The order's draft packing list, for an inspector (barcodes Phase 4).
                <a className="btn-secondary h-8" href={packingListHref} target="_blank" rel="noreferrer">
                  <Printer size={14} /> Print packing list
                </a>
              )
            }
          >
            {data.cartons.length === 0 ? (
              <p className="text-muted-foreground text-sm">No carton packed for this order yet. The first one you close shows here.</p>
            ) : (
              <div className="border-border overflow-x-auto rounded-lg border">
                <table className="sheet-table w-full min-w-[560px] text-sm tabular-nums" aria-label="Cartons of this order">
                  <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold">Carton</th>
                      <th className="px-3 py-2 text-right font-semibold">No.</th>
                      <th className="px-3 py-2 text-left font-semibold">Grade</th>
                      <th className="px-3 py-2 text-right font-semibold">Pieces</th>
                      <th className="px-3 py-2 text-right font-semibold">Tags</th>
                      <th className="px-3 py-2 text-right font-semibold">
                        <span className="sr-only">Undo</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cartons.map((c) => (
                      <tr key={c.id} className="border-border border-t">
                        <td className="text-foreground px-3 py-2 font-mono font-semibold">{c.code}</td>
                        <td className="px-3 py-2 text-right">{c.position}</td>
                        <td className="px-3 py-2">{c.grade === 'B' ? <span className="badge-purple">Grade B</span> : 'Grade A'}</td>
                        <td className="text-foreground px-3 py-2 text-right font-semibold">{c.pieces}</td>
                        <td className="px-3 py-2 text-right">{c.tags || '—'}</td>
                        <td className="px-3 py-1.5 text-right">
                          {c.canUndo &&
                            (undoing?.id === c.id ? (
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <input
                                  className="form-input h-8 w-56"
                                  value={undoing.reason}
                                  onChange={(e) => setUndoing({ ...undoing, reason: e.target.value })}
                                  placeholder="Why, in a few words"
                                  aria-label={`Why undo ${c.code}`}
                                />
                                <button type="button" className="btn-secondary h-8" onClick={() => void undo()} disabled={busy}>
                                  Undo carton
                                </button>
                                <button type="button" className="btn-ghost h-8" onClick={() => setUndoing(null)} disabled={busy}>
                                  Keep it
                                </button>
                              </div>
                            ) : (
                              <button type="button" className="btn-ghost h-8" onClick={() => setUndoing({ id: c.id, code: c.code, reason: '' })} disabled={busy} aria-label={`Undo ${c.code}`}>
                                <Undo2 size={14} /> Undo
                              </button>
                            ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </FormFrame>
  )
}
