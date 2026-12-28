'use client'

import { useEffect, useMemo, useState } from 'react'
import { Boxes, Loader2, PackagePlus, Repeat, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'

/*
 * Re-pack a dispatched challan's cartons before its invoice (28 Dec 2026, the owner: cartons stay flexible until the
 * invoice): pieces moved between its cartons, a new carton added, a carton emptied — each size's total as dispatched,
 * since the stock has left. Its packing list is drawn again under the same number. To change what went, the challan
 * is cancelled, as before. Once invoiced, it is final.
 */

interface RepackRow {
  key: string
  itemId: string
  sizeId: string
  grade: 'A' | 'B'
  item: string
  name: string
  size: string
  total: number
}
interface RepackView {
  dcId: string
  dcNumber: string
  status: string
  order: { soNumber: string; customer: string | null } | null
  invoices: string[]
  packingList: string | null
  rows: RepackRow[]
  cartons: Array<{ id: string; code: string; tags: number; inside: Record<string, number> }>
}
type Col = { id: string | null; code: string; tags: number; cells: Record<string, string> }
const num = (v: string | undefined) => Math.max(0, Math.floor(Number(v) || 0))

export function RepackCartonsDialog({ dcId, onClose, onDone }: { dcId: string; onClose: () => void; onDone: (message: string) => void }) {
  const [view, setView] = useState<RepackView | null>(null)
  const [cols, setCols] = useState<Col[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    api
      .get<{ data: RepackView }>(`/fg-cartons/repack/${encodeURIComponent(dcId)}`)
      .then((r) => {
        setView(r.data)
        setCols(r.data.cartons.map((c) => ({ id: c.id, code: c.code, tags: c.tags, cells: Object.fromEntries(Object.entries(c.inside).map(([k, n]) => [k, String(n)])) })))
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the cartons.'))
  }, [dcId])

  const rows = view?.rows ?? []
  const inCartons = (k: string) => cols.reduce((t, c) => t + num(c.cells[k]), 0)
  const off = useMemo(() => rows.filter((r) => inCartons(r.key) !== r.total), [rows, cols]) // eslint-disable-line react-hooks/exhaustive-deps
  const colTotal = (c: Col) => rows.reduce((t, r) => t + num(c.cells[r.key]), 0)
  const billed = (view?.invoices.length ?? 0) > 0
  const changed = view ? cols.some((c) => !c.id && colTotal(c) > 0) || cols.some((c) => c.id && rows.some((r) => num(c.cells[r.key]) !== (view.cartons.find((x) => x.id === c.id)?.inside[r.key] ?? 0))) : false

  const save = async () => {
    if (!view) return
    if (off.length) return setError(`${off[0].item} size ${off[0].size}: ${off[0].total} went on ${view.dcNumber}, ${inCartons(off[0].key)} are in the cartons. Each size's total stays as dispatched.`)
    if (!changed) return setError('Move some pieces first.')
    setBusy(true)
    setError(null)
    try {
      const cartons = cols.map((c) => ({ id: c.id, lines: rows.map((r) => ({ itemId: r.itemId, sizeId: r.sizeId, grade: r.grade, qty: num(c.cells[r.key]) })).filter((l) => l.qty > 0) }))
      const res = await api.post<{ message: string }>(`/fg-cartons/repack/${encodeURIComponent(dcId)}`, { cartons, note: note.trim() || null })
      onDone(res.message)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not re-pack the cartons.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={Repeat}
      title={`Re-pack cartons · ${view?.dcNumber ?? ''}`}
      subtitle={view ? `${view.order ? `${view.order.soNumber}${view.order.customer ? ` · ${view.order.customer}` : ''} · ` : ''}${cols.filter((c) => colTotal(c) > 0).length} cartons${view.packingList ? ` · packing list ${view.packingList}` : ''}` : 'Loading…'}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-6xl"
      sheet
      primaryInHeader={false}
      primary={
        billed ? undefined : (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy || !view}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Repeat size={15} />} Save re-pack
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          {billed ? 'Close' : 'Cancel'}
        </button>
      }
      footerNote={billed ? undefined : off.length ? `${off.length} ${off.length === 1 ? 'size does' : 'sizes do'} not add up yet` : 'Each size adds up to what went'}
    >
      {!view ? (
        !error && (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 size={14} className="animate-spin" /> Loading the cartons…
          </p>
        )
      ) : billed ? (
        <p className="border-border text-muted-foreground rounded-lg border px-4 py-6 text-center text-sm" data-repack-locked>
          {view.dcNumber} is billed on {view.invoices.join(', ')}: its cartons are final. Cancel the invoice first to re-pack.
        </p>
      ) : (
        <>
          <Section
            icon={Boxes}
            title="Cartons"
            actions={
              <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => setCols((c) => [...c, { id: null, code: `New ${c.filter((x) => !x.id).length + 1}`, tags: 0, cells: {} }])}>
                <PackagePlus size={13} /> Add a carton
              </button>
            }
          >
            <p className="text-muted-foreground mb-2 text-xs">
              Move pieces between cartons, into a new one, or empty one out. Every size must still add up to what went on {view.dcNumber}; the stock does not move.
            </p>
            <div className="border-border overflow-x-auto rounded-lg border" data-repack-grid>
              <table className="sheet-table w-full text-sm tabular-nums">
                <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                  <tr>
                    <th className="bg-secondary/60 sticky left-0 z-10 min-w-[180px] px-3 py-2 text-left font-semibold">Item · size</th>
                    {cols.map((c, i) => (
                      <th key={c.id ?? `new-${i}`} className="min-w-[104px] px-2 py-2 text-right font-semibold">
                        <span className={cn('font-mono normal-case', !c.id && 'text-primary')}>{c.code}</span>
                        {!c.id && (
                          <button type="button" className="text-muted-foreground hover:text-destructive ml-1 align-middle" onClick={() => setCols((x) => x.filter((_, j) => j !== i))} aria-label={`Drop ${c.code}`}>
                            <X size={12} />
                          </button>
                        )}
                      </th>
                    ))}
                    <th className="min-w-[90px] px-3 py-2 text-right font-semibold">In cartons</th>
                    <th className="min-w-[90px] px-3 py-2 text-right font-semibold">Went</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const sum = inCartons(r.key)
                    return (
                      <tr key={r.key} className="border-border border-t">
                        <td className="bg-card sticky left-0 z-10 px-3 py-2">
                          <span className="font-mono text-xs">{r.item}</span> <span className="text-foreground font-semibold">{r.size}</span>
                          {r.grade === 'B' && <span className="badge-purple ml-1.5">B</span>}
                        </td>
                        {cols.map((c, i) => (
                          <td key={c.id ?? `new-${i}`} className="px-2 py-1.5">
                            <StepInput
                              className="form-input h-8 text-right"
                              value={c.cells[r.key] ?? ''}
                              placeholder="0"
                              onValueChange={(v) => setCols((x) => x.map((cc, j) => (j === i ? { ...cc, cells: { ...cc.cells, [r.key]: v } } : cc)))}
                              aria-label={`${c.code}, ${r.item} size ${r.size}`}
                            />
                          </td>
                        ))}
                        <td className={cn('px-3 py-2 text-right font-semibold', sum !== r.total ? 'text-destructive' : 'text-emerald-600')}>{sum}</td>
                        <td className="text-foreground px-3 py-2 text-right">{r.total}</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-border bg-secondary/40 border-t">
                    <td className="bg-secondary/40 text-foreground sticky left-0 z-10 px-3 py-2 font-semibold">Pieces in each</td>
                    {cols.map((c, i) => (
                      <td key={c.id ?? `new-${i}`} className={cn('px-2 py-2 text-right font-semibold', colTotal(c) ? 'text-foreground' : 'text-muted-foreground')}>
                        {colTotal(c) || 'empty'}
                      </td>
                    ))}
                    <td className="text-foreground px-3 py-2 text-right font-semibold">{rows.reduce((t, r) => t + inCartons(r.key), 0)}</td>
                    <td className="text-foreground px-3 py-2 text-right font-semibold">{rows.reduce((t, r) => t + r.total, 0)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {cols.some((c) => c.tags > 0) && <p className="text-muted-foreground mt-2 text-xs">Pieces with our tags stay in their carton.</p>}
          </Section>
          <label className="block">
            <span className="form-label">Note</span>
            <input className="form-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. buyer asked for size-wise cartons" />
          </label>
        </>
      )}
    </FormFrame>
  )
}
