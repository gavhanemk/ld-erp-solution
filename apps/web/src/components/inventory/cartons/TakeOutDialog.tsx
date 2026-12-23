'use client'

import { useEffect, useState } from 'react'
import { Loader2, PackageOpen, X } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import type { Carton } from './cartonTypes'

const key = (itemId: string, sizeId: string, grade: string) => `${itemId}|${sizeId}|${grade}`

/**
 * Pieces taken out of a carton, loose in its store (barcodes Phase 3, §8.5): a carton of tagged pieces by scanning
 * their tags, so each tag says where its piece is; a carton without tags (customers' goods) by how many of each size.
 * The carton is then Open, or Empty when nothing is left. Today's "Open" still takes everything out at once.
 */
export function TakeOutDialog({ carton, onClose, onDone }: { carton: Carton; onClose: () => void; onDone: (message: string) => void }) {
  const [tags, setTags] = useState<number | null>(null)
  const [codes, setCodes] = useState<string[]>([])
  const [scan, setScan] = useState('')
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const who = (currentUser() as { name?: string } | null)?.name ?? null

  useEffect(() => {
    api
      .get<{ data: { tags: number } }>(`/fg-cartons/scan/${encodeURIComponent(carton.code)}`)
      .then((r) => setTags(r.data.tags))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not open the carton.'))
  }, [carton.code])

  const rows = carton.items.flatMap((it) => it.sizes.map((z) => ({ it, z, inside: z.inside ?? z.qty })).filter((r) => r.inside > 0))
  const lines = rows.map((r) => ({ itemId: r.it.itemId, sizeId: r.z.sizeId, grade: r.it.grade as 'A' | 'B', qty: Math.floor(Number(typed[key(r.it.itemId, r.z.sizeId, r.it.grade)]) || 0) })).filter((l) => l.qty > 0)
  const tagged = (tags ?? 0) > 0
  const n = tagged ? codes.length : lines.reduce((s, l) => s + l.qty, 0)
  const inside = carton.inside ?? carton.pieces

  const addCode = () => {
    const c = scan.trim().toUpperCase().replace(/\s+/g, '')
    setScan('')
    if (!c) return
    setError(null)
    if (codes.includes(c)) setError(`${c} is already on the list.`)
    else setCodes((x) => [...x, c])
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/fg-cartons/${carton.id}/take-out`, tagged ? { garmentCodes: codes, note: note.trim() || null } : { lines, note: note.trim() || null })
      onDone(res.message)
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not take the pieces out.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={PackageOpen}
      title={`Take pieces out · ${carton.code}`}
      subtitle={`${inside} pcs inside · ${carton.store.name}${carton.order ? ` · ${carton.order.soNumber}` : ''}`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-2xl"
      primary={
        preview ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <PackageOpen size={15} />} Confirm: take out
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (!n) setError(tagged ? 'Scan the tags of the pieces you take out.' : 'Type how many pieces of each size come out.')
              else {
                setError(null)
                setPreview(true)
              }
            }}
            disabled={busy || tags === null}
          >
            <PackageOpen size={15} /> Take out{n ? ` (${n} pcs)` : ''}
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="The pieces stay in this store, loose"
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <p className="text-muted-foreground text-sm sm:col-span-1">
            {new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
            {who ? ` · ${who}` : ''}
          </p>
          <label className="block sm:col-span-2">
            <span className="form-label">Note</span>
            <input className="form-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. for the showroom" />
          </label>
        </div>
        {preview && (
          <div className="border-primary/40 bg-primary/5 rounded-lg border p-3 text-sm" role="status">
            <p className="text-foreground font-semibold">Check before saving</p>
            <p className="text-muted-foreground mt-1">
              {n} pcs come out of {carton.code}; {inside - n} stay inside. They stay loose in {carton.store.name}.
            </p>
            <button type="button" className="btn-ghost mt-2" onClick={() => setPreview(false)} disabled={busy}>
              Back
            </button>
          </div>
        )}
        {tags === null ? (
          !error && (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={15} className="animate-spin" /> Opening the carton…
            </p>
          )
        ) : tagged ? (
          <div className="space-y-2">
            <label className="block">
              <span className="form-label">Scan the tags of the pieces taken out</span>
              <input
                className="form-input font-mono"
                value={scan}
                onChange={(e) => setScan(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return
                  e.preventDefault()
                  addCode()
                }}
                placeholder="Scan a tag, or type its code and press Enter"
                aria-label="Scan a tag"
                disabled={preview}
              />
            </label>
            {codes.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Tags taken out">
                {codes.map((c) => (
                  <li key={c} className="bg-secondary inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-xs">
                    {c}
                    <button type="button" className="text-muted-foreground hover:text-red-500" onClick={() => setCodes((x) => x.filter((y) => y !== c))} aria-label={`Drop ${c}`} disabled={preview}>
                      <X size={11} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex justify-end">
              <button
                type="button"
                className="btn-ghost h-8 text-xs"
                onClick={() => setTyped(Object.fromEntries(rows.map((r) => [key(r.it.itemId, r.z.sizeId, r.it.grade), String(r.inside)])))}
                disabled={preview}
              >
                Take everything out
              </button>
            </div>
            <table className="data-table table-compact w-full">
              <thead>
                <tr className="bg-secondary">
                  <th>Item</th>
                  <th>Size</th>
                  <th style={{ textAlign: 'right' }}>Inside</th>
                  <th style={{ textAlign: 'right' }}>Take out</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={key(r.it.itemId, r.z.sizeId, r.it.grade)}>
                    <td className="font-mono text-xs">
                      {r.it.code} {r.it.grade === 'B' ? '(B)' : ''}
                    </td>
                    <td className="font-semibold">{r.z.code}</td>
                    <td className="text-right tabular-nums">{r.inside}</td>
                    <td className="text-right">
                      <StepInput
                        className="form-input ml-auto h-8 w-20 text-right text-xs"
                        value={typed[key(r.it.itemId, r.z.sizeId, r.it.grade)] ?? ''}
                        onValueChange={(v) => setTyped((t) => ({ ...t, [key(r.it.itemId, r.z.sizeId, r.it.grade)]: v }))}
                        aria-label={`Take out ${r.it.code} size ${r.z.code}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FormFrame>
  )
}
