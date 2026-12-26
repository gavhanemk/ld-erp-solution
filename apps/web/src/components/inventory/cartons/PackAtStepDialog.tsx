'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Boxes, CheckCircle2, ClipboardList, Loader2, PackageCheck, Printer, Tag, Undo2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn, newRequestId } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { CheckPanel } from './CheckPanel'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { type ScannedBundle } from '@/components/production/floor/BundleScanBox'
import { BundleQtyTable, allScanned, capturedNow, overRows, type BundleRow, type QtyValues } from '@/components/production/floor/BundleQtyTable'
import { addedHowFor, useAddedHow, type UnavailableBundle } from '@/components/production/floor/BundlePicker'
import { EmployeeField } from '@/components/production/floor/EmployeeField'
import { bundleTail } from '@ld-erp/shared'

type ReadyLine = { moLineId: string; itemId: string | null; itemCode: string | null; color: string; style: string; sizes: Array<{ sizeId: string; code: string; a: number; b: number }> }
/** A bundle of the order: what it has ready by grade, and why it cannot go in a carton of each grade. */
type ReadyBundle = { id: string; code: string; moLineId: string; colour: string; style: string; size: string | null; sizes?: { A: string[]; B: string[] }; a: number; b: number; why: { A: string | null; B: string | null } }
type PackedCarton = { id: string; code: string; status: string; packedAtStep: boolean; grade: string; pieces: number; tags: number; canUndo: boolean; position: number; warehouseId?: string }
type Ready = {
  mo: { id: string; moNumber: string; soId?: string | null; soNumber: string | null; poRef: string | null; customer: string | null; brand: string; ownBrand: boolean; tags: boolean; isJobWork: boolean }
  lines: ReadyLine[]
  bundles: ReadyBundle[]
  cartons: PackedCarton[]
  lastStepIds: string[]
  handStepIds: string[]
}
type Closed = { cartonId: string; code: string; tagIds: string[]; position: number; message: string }

const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)

/**
 * Pack cartons at the Packing step (barcodes Phase 3, 23 Dec 2026): bundles picked into the carton with the floor's
 * own bundle picker (24 Dec 2026, the owner: scan, tap or type, every piece from a named bundle, part of a bundle
 * allowed). Closing it books its pieces into finished goods, makes our tags for them (own-brand orders) and seals the
 * carton; then its label and tags print, and the next carton starts. Customers' goods get no stickers and nothing is
 * asked about them. The same bundles can go into stock without a carton instead.
 */
export function PackAtStepDialog({ moId, onClose, onDone }: { moId: string; onClose: () => void; onDone: (message: string) => void }) {
  const [data, setData] = useState<Ready | null>(null)
  const [stores, setStores] = useState<Array<{ id: string; name: string; kind?: string | null }>>([])
  const [storeId, setStoreId] = useState('')
  const [date, setDate] = useState(today())
  const [packedById, setPackedById] = useState('')
  const [note, setNote] = useState('')
  const [grade, setGrade] = useState<'A' | 'B'>('A')
  const [gradeNote, setGradeNote] = useState<string | null>(null)
  // The bundles picked and their pieces, as the picker holds them; and which were scanned, and how each came in.
  const [values, setValues] = useState<QtyValues>({})
  const [scanned, setScanned] = useState<Set<string>>(new Set())
  const added = useAddedHow()
  const [grossKg, setGrossKg] = useState('')
  const [netKg, setNetKg] = useState('')
  // Close the carton, or put the same bundles into stock without one: checked first, then confirmed.
  const [preview, setPreview] = useState<'carton' | 'stock' | null>(null)
  const [closed, setClosed] = useState<Closed | null>(null)
  const [stocked, setStocked] = useState<string | null>(null)
  const [undoing, setUndoing] = useState<{ id: string; code: string; reason: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Opened straight from an address (?pack=), the window is drawn once the page is in the browser.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // One request a carton, and one for each putting into stock: a double click or a retry saves it once.
  const requestId = useRef(newRequestId())
  const stockRequestId = useRef(newRequestId())
  // When the check opened: a second click of a double click lands on Confirm, so a click that soon is ignored.
  const previewAt = useRef(0)
  const openPreview = (kind: 'carton' | 'stock') => {
    previewAt.current = Date.now()
    setPreview(kind)
  }
  const tooSoon = () => Date.now() - previewAt.current < 600

  const load = () =>
    api
      .get<{ data: Ready }>(`/fg-cartons/ready/${moId}`)
      .then((r) => setData(r.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the order.'))
  useEffect(() => {
    void load()
    api
      .get<{ data: Array<{ id: string; name: string; kind?: string | null; departmentId?: string | null }> }>('/masters/warehouses?active=true&limit=100')
      // Cartons go to a store, never a process floor.
      .then((r) => setStores(r.data.filter((w) => !w.departmentId)))
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moId])

  // The usual store, picked once: where this order's last carton went, else the finished-goods store, else the only one.
  useEffect(() => {
    if (storeId || !data || !stores.length) return
    const last = [...data.cartons].reverse().find((c) => c.warehouseId && stores.some((w) => w.id === c.warehouseId))?.warehouseId
    const fg = stores.filter((w) => w.kind === 'FINISHED_GOODS')
    setStoreId(last ?? (fg.length === 1 ? fg[0].id : undefined) ?? stores.find((w) => /finish|\bfg\b/i.test(w.name))?.id ?? (stores.length === 1 ? stores[0].id : ''))
  }, [data, stores, storeId])

  // The picker's rows: this grade's pieces only; the order's other bundles listed with why they cannot go in.
  const rows = useMemo<BundleRow[]>(
    () =>
      (data?.bundles ?? [])
        .filter((x) => (grade === 'B' ? x.b : x.a) > 0)
        // A bundle holding two sizes in this grade names both ("S + M").
        .map((x) => ({ id: x.id, code: x.code, size: x.sizes?.[grade].join(' + ') || x.size, line: `${x.style} ${x.colour}`.trim(), colour: x.colour, available: grade === 'B' ? x.b : x.a })),
    [data, grade],
  )
  const unavailable = useMemo<UnavailableBundle[]>(
    () => (data?.bundles ?? []).filter((x) => x.why[grade]).map((x) => ({ id: x.id, code: x.code, size: x.size, reason: x.why[grade]! })),
    [data, grade],
  )
  const columns = [{ key: 'qty', label: 'Pack pcs' }]
  const chosen = rows.map((r) => ({ row: r, n: Math.floor(Number(values[r.id]?.qty) || 0) })).filter((x) => x.n > 0)
  const total = chosen.reduce((t, x) => t + x.n, 0)
  const over = overRows(rows, values, columns)
  const sizesIn = new Set(chosen.flatMap((x) => (x.row.size ?? '').split(' + ')))
  const kind = !chosen.length ? null : new Set(chosen.map((x) => x.row.colour)).size > 1 ? 'Mixed' : sizesIn.size > 1 ? 'Ratio' : 'Solid'
  const nextPosition = Math.max(0, ...(data?.cartons ?? []).map((c) => c.position)) + 1
  const tagWord = !data ? '' : data.mo.tags ? `our tags: ${total}` : data.mo.ownBrand ? 'no tags ("Tag garments" is off for this order)' : 'no tags: customer goods'

  // The pieces first (what is on the screen in red), then the store.
  const check = (): string | null => {
    if (!total) return 'Scan, tap or type the bundles that go in. Every piece comes from a named bundle.'
    if (over.length) return `Only ${over[0].available} pcs of ${bundleTail(over[0].code)} are ready (grade ${grade}). Lower its Pack pcs.`
    const line = data?.lines.find((l) => chosen.some((x) => data.bundles.find((b) => b.id === x.row.id)?.moLineId === l.moLineId) && !l.itemId)
    if (line) return `${line.style} ${line.color} has no finished item in Masters → Items. Add it first.`
    if (!storeId) return 'Pick the finished-goods store first.'
    return null
  }
  const body = (request: string) => {
    const lines = chosen.map((x) => ({ bundleId: x.row.id, qty: x.n }))
    return {
      moId,
      warehouseId: storeId,
      receiptDate: date,
      notes: note.trim() || null,
      grade,
      bundles: lines,
      packedById: packedById || null,
      scanned: allScanned(lines, scanned),
      addedHow: addedHowFor(lines.map((l) => l.bundleId), added.how),
      capturedAt: capturedNow(),
      requestId: request,
    }
  }
  const clearPicked = () => {
    setValues({})
    setScanned(new Set())
    for (const id of Object.keys(added.how)) added.onRemoved(id)
  }

  const closeCarton = async () => {
    if (!data) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string; data: Omit<Closed, 'message'> }>('/fg-cartons/close', {
        ...body(requestId.current),
        grossKg: Number(grossKg) > 0 ? Number(grossKg) : null,
        netKg: Number(netKg) > 0 ? Number(netKg) : null,
      })
      setClosed({ ...res.data, message: res.message })
      // Its bundles are in the carton now: nothing stays picked to be packed twice or wiped by Next carton.
      clearPicked()
      setPreview(null)
      void load()
    } catch (err) {
      setPreview(null)
      setError(err instanceof ApiError ? err.message : 'Could not close the carton.')
    } finally {
      setBusy(false)
    }
  }

  // Put into stock without a carton: the same picked bundles, no carton made.
  const intoStock = async () => {
    if (!data) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>('/fg-cartons/into-stock', body(stockRequestId.current))
      setPreview(null)
      clearPicked()
      setStocked(res.message)
      stockRequestId.current = newRequestId()
      void load()
    } catch (err) {
      setPreview(null)
      setError(err instanceof ApiError ? err.message : 'Could not put the pieces into stock.')
    } finally {
      setBusy(false)
    }
  }

  const nextCarton = () => {
    setClosed(null)
    clearPicked()
    setGrossKg('')
    setNetKg('')
    setError(null)
    setStocked(null)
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

  // A bundle of this order that is not in the list: why it cannot go in a carton of this grade.
  const whyNot = (b: ScannedBundle): { tone: 'warn'; text: string } | null => {
    const x = data?.bundles.find((y) => y.id === b.id)
    const why = x?.why[grade]
    return why ? { tone: 'warn', text: `${bundleTail(b.code)} cannot go in: ${why}.` } : null
  }

  const primary = closed ? (
    <button type="button" className="btn-primary" onClick={nextCarton} disabled={busy}>
      <Boxes size={15} /> Next carton
    </button>
  ) : preview === 'carton' ? (
    <button type="button" className="btn-primary" onClick={() => !tooSoon() && void closeCarton()} disabled={busy}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : <PackageCheck size={15} />} Confirm: close carton
    </button>
  ) : preview === 'stock' ? (
    <button type="button" className="btn-primary" onClick={() => !tooSoon() && void intoStock()} disabled={busy}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : <PackageCheck size={15} />} Confirm: into stock · {total} pcs
    </button>
  ) : (
    <button
      type="button"
      className="btn-primary"
      onClick={() => {
        const why = check()
        setError(why)
        if (!why) openPreview('carton')
      }}
      disabled={busy || !data}
    >
      <PackageCheck size={15} /> Close carton{total ? ` · ${total} pcs` : ''}
    </button>
  )

  // One grade a carton: it cannot change while the carton has pieces in it.
  const switchGrade = (g: 'A' | 'B') => {
    if (g === grade) return
    if (total > 0) {
      setGradeNote(`This carton has ${total} grade ${grade} pcs. Clear them first to pack grade ${g}.`)
      return
    }
    setGradeNote(null)
    setGrade(g)
    clearPicked()
    setPreview(null)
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
      footerNote={closed ? closed.message : stocked ? stocked : total ? `Carton ${nextPosition} of the order · ${total} pcs · grade ${grade}` : 'One grade a carton'}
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
              <div className="min-w-0">
                <EmployeeField label="Packed by" value={packedById} onChange={setPackedById} placeholder="Select" />
              </div>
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

          {stocked && !closed && (
            <div className="flex items-center gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/5 px-4 py-3" role="status">
              <CheckCircle2 size={18} className="shrink-0 text-emerald-600" />
              <p className="text-foreground text-sm font-semibold">{stocked}</p>
            </div>
          )}

          {preview && !closed && (
            <CheckPanel
              title={preview === 'stock' ? 'Check before putting into stock without a carton' : 'Check before closing'}
              facts={
                preview === 'stock'
                  ? [
                      ['Carton', 'none'],
                      ['Grade', grade],
                      ['Pieces', `${total} pcs`],
                      ['Bundles', String(chosen.length)],
                    ]
                  : [
                      ['Carton', `${nextPosition} of the order`],
                      ['Grade', grade],
                      ['Pieces', `${total} pcs`],
                      ['Kind', kind ?? '—'],
                      ['Tags', tagWord],
                      ['Weight', weights || '—'],
                    ]
              }
              onBack={() => setPreview(null)}
              backLabel={preview === 'stock' ? 'Back' : 'Back to the carton'}
              busy={busy}
            >
              {chosen.map((x) => `${bundleTail(x.row.code)}${x.row.size ? ` ${x.row.size}` : ''} × ${x.n}`).join(' · ')}
            </CheckPanel>
          )}

          <Section icon={PackageCheck} title={`This carton · carton ${nextPosition} of the order`}>
            <div className="space-y-3">
              <BundleQtyTable
                rows={rows}
                columns={columns}
                values={values}
                onChange={(row, col, v) => setValues((x) => ({ ...x, [row]: { ...x[row], [col]: v } }))}
                availableLabel="Available pcs"
                fill={{ label: 'Pick all', column: 'qty' }}
                empty={grade === 'B' ? 'No B-grade pieces are ready to pack on this order.' : 'Nothing is ready to pack on this order yet: the pieces are still on the floor.'}
                scan={{
                  moId,
                  scanned,
                  onScanned: (id) => setScanned((x) => new Set(x).add(id)),
                  what: 'this carton',
                  repeat: 'Already in this carton.',
                  unavailable,
                  onUnknown: whyNot,
                  onAdded: added.onAdded,
                  onRemoved: (id) => {
                    added.onRemoved(id)
                    setScanned((x) => {
                      const next = new Set(x)
                      next.delete(id)
                      return next
                    })
                  },
                  grade: grade === 'B' ? 'B-grade' : undefined,
                  besideScan: (
                    <div className="border-border bg-secondary inline-flex shrink-0 rounded-lg border p-0.5" role="group" aria-label="Grade of this carton">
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
                  ),
                }}
              />
              {gradeNote && <p className="warn-text text-xs">{gradeNote}</p>}
              <div className="grid grid-cols-1 items-end gap-x-4 gap-y-3 sm:grid-cols-[repeat(2,minmax(0,12rem))_1fr]">
                <label className="block min-w-0">
                  <span className="form-label">Gross weight (kg)</span>
                  <StepInput className="form-input text-right" value={grossKg} decimals onValueChange={setGrossKg} aria-label="Gross weight in kg" placeholder="Optional" />
                </label>
                <label className="block min-w-0">
                  <span className="form-label">Net weight (kg)</span>
                  <StepInput className="form-input text-right" value={netKg} decimals onValueChange={setNetKg} aria-label="Net weight in kg" placeholder="Optional" />
                </label>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <span className="text-muted-foreground text-[13px]">Not packing these in a carton?</span>
                  <button
                    type="button"
                    className="btn-secondary h-8"
                    onClick={() => {
                      const why = check()
                      setError(why)
                      if (!why) openPreview('stock')
                    }}
                    disabled={busy || !!closed}
                  >
                    Put into stock without a carton{total ? ` · ${total} pcs` : ''}
                  </button>
                </div>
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
