'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, Loader2, PackageCheck, Printer, Tag, Undo2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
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
      <PackageCheck size={15} /> Close carton{total ? ` (${total} pcs)` : ''}
    </button>
  )

  if (!mounted) return null
  return (
    <FormFrame
      icon={Boxes}
      title={`Pack cartons${data ? ` · ${data.mo.moNumber}` : ''}`}
      subtitle={data ? [data.mo.customer, data.mo.soNumber, data.mo.poRef ? `PO ${data.mo.poRef}` : null, data.mo.brand].filter(Boolean).join(' · ') : 'Packing the order carton by carton'}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-6xl"
      primary={primary}
      footer={
        <>
          <a className="btn-ghost text-xs" href={`/inventory/finished-goods?mo=${moId}`}>
            Put into stock without a carton
          </a>
          {/* The order's draft packing list, for an inspector (barcodes Phase 4). */}
          <a className="btn-ghost text-xs" href={`/print/packing-list?${data?.mo.soId ? `soId=${data.mo.soId}` : `moId=${moId}`}`} target="_blank" rel="noreferrer">
            <Printer size={13} /> Print packing list
          </a>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Close
          </button>
        </>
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
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <label className="block">
              <span className="form-label">Date</span>
              <input type="date" className="form-input" value={date} max={today()} onChange={(e) => setDate(e.target.value)} />
            </label>
            {data.lastStepIds[0] ? (
              <div>
                <ContractorField stepId={data.lastStepIds[0]} value={contractorId} onChange={setContractorId} label="Packed by" ariaLabel="Packed by" />
              </div>
            ) : null}
            <label className="block">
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
            <label className="block">
              <span className="form-label">Note</span>
              <input className="form-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
            </label>
          </div>

          {closed && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
              <p className="text-foreground font-semibold">
                {closed.code} closed · carton {closed.position} of the order
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="btn-secondary" onClick={() => window.open(`/print/fg-cartons?ids=${closed.cartonId}`, '_blank')}>
                  <Printer size={15} /> Print label
                </button>
                {closed.tagIds.length > 0 && (
                  <button type="button" className="btn-secondary" onClick={() => window.open(`/print/garments?cartonId=${closed.cartonId}`, '_blank')}>
                    <Tag size={15} /> Print tags ({closed.tagIds.length})
                  </button>
                )}
              </div>
            </div>
          )}

          {preview && !closed && (
            <div className="border-primary/40 bg-primary/5 rounded-lg border p-3 text-sm" role="status">
              <p className="text-foreground font-semibold">Check before closing</p>
              <p className="text-muted-foreground mt-1">
                Carton {nextPosition} of the order · {total} pcs · grade {grade} · {kind} · {tagWord}
                {Number(grossKg) > 0 || Number(netKg) > 0 ? ` · ${[Number(grossKg) > 0 ? `gross ${grossKg} kg` : null, Number(netKg) > 0 ? `net ${netKg} kg` : null].filter(Boolean).join(', ')}` : ''}
              </p>
              <p className="text-muted-foreground mt-1">
                {lines.map((x) => `${x.line.itemCode ?? x.line.color} ${x.size.code} × ${x.n}`).join(' · ')}
              </p>
              <button type="button" className="btn-ghost mt-2" onClick={() => setPreview(false)} disabled={busy}>
                Back
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="border-border rounded-xl border p-3">
              <h3 className="text-foreground mb-2 text-sm font-semibold">Ready to pack</h3>
              <div className="overflow-x-auto">
                <table className="data-table table-compact w-full" aria-label="Ready to pack">
                  <thead>
                    <tr className="bg-secondary">
                      <th>Colour</th>
                      <th>Item</th>
                      <th>Size</th>
                      <th style={{ textAlign: 'right' }}>Grade A</th>
                      <th style={{ textAlign: 'right' }}>Grade B</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.lines.flatMap((l) =>
                      l.sizes.map((z) => (
                        <tr key={key(l.moLineId, z.sizeId)}>
                          <td>{l.color}</td>
                          <td className="font-mono text-xs">{l.itemCode ?? '—'}</td>
                          <td className="font-semibold">{z.code}</td>
                          <td className="text-right tabular-nums">{z.a}</td>
                          <td className="text-right tabular-nums">{z.b}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="border-border rounded-xl border p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <h3 className="text-foreground mr-auto text-sm font-semibold">This carton</h3>
                {(['A', 'B'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={grade === g ? 'btn-primary h-8' : 'btn-secondary h-8'}
                    onClick={() => {
                      setGrade(g)
                      setQty({})
                      setBundleIds(new Set())
                      setPreview(false)
                    }}
                    disabled={busy || !!closed}
                    aria-pressed={grade === g}
                  >
                    Grade {g}
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                {data.lines.map((l) => (
                  <div key={l.moLineId}>
                    <p className="text-muted-foreground text-xs">
                      {l.color} · <span className="font-mono">{l.itemCode ?? l.style}</span>
                    </p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      {l.sizes.map((z) => (
                        <label key={z.sizeId} className="block w-20">
                          <span className="text-muted-foreground block text-[11px]">
                            {z.code} · {readyOf(z)} ready
                          </span>
                          <StepInput
                            className="form-input h-8 text-right text-xs"
                            value={qty[key(l.moLineId, z.sizeId)] ?? ''}
                            onValueChange={(v) => setQty((q) => ({ ...q, [key(l.moLineId, z.sizeId)]: v }))}
                            aria-label={`Pieces of ${l.itemCode ?? l.color} size ${z.code}`}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <label className="block">
                    <span className="form-label">Gross kg</span>
                    <StepInput className="form-input h-8 text-right text-xs" value={grossKg} decimals onValueChange={setGrossKg} aria-label="Gross weight in kg" />
                  </label>
                  <label className="block">
                    <span className="form-label">Net kg</span>
                    <StepInput className="form-input h-8 text-right text-xs" value={netKg} decimals onValueChange={setNetKg} aria-label="Net weight in kg" />
                  </label>
                  <p className="text-muted-foreground self-end text-xs">{kind ? `${kind} carton` : 'Empty so far'}</p>
                </div>
                <BundleScanBox rows={[]} scanned={bundleIds} onAdd={() => {}} what="this carton" onUnknown={addBundle} />
              </div>
            </section>
          </div>

          {data.cartons.length > 0 && (
            <section className="border-border rounded-xl border p-3">
              <h3 className="text-foreground mb-2 text-sm font-semibold">Cartons of this order</h3>
              <ul className="space-y-1 text-sm" aria-label="Cartons of this order">
                {data.cartons.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{c.code}</span>
                    <span className="text-muted-foreground">
                      carton {c.position} · {c.pieces} pcs · grade {c.grade}
                      {c.tags ? ` · ${c.tags} tags` : ''}
                    </span>
                    {c.canUndo &&
                      (undoing?.id === c.id ? (
                        <>
                          <input
                            className="form-input h-8 w-56 text-xs"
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
                        </>
                      ) : (
                        <button type="button" className="btn-ghost h-8 text-xs" onClick={() => setUndoing({ id: c.id, code: c.code, reason: '' })} disabled={busy} aria-label={`Undo ${c.code}`}>
                          <Undo2 size={13} /> Undo
                        </button>
                      ))}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </FormFrame>
  )
}
