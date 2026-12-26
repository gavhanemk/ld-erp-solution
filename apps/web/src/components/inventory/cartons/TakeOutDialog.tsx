'use client'

import { useEffect, useState } from 'react'
import { ClipboardList, Loader2, PackageOpen, X } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { Section } from '@/components/purchase/Section'
import { CheckPanel } from './CheckPanel'
import type { Carton } from './cartonTypes'

const key = (itemId: string, sizeId: string, grade: string) => `${itemId}|${sizeId}|${grade}`
const todayText = () => new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })

/**
 * Pieces taken out of a carton, loose in its store (barcodes Phase 3, §8.5): a carton of tagged pieces by scanning
 * their tags, so each tag says where its piece is; a carton without tags (customers' goods) by how many of each size.
 * The carton is then Open, or Empty when nothing is left. Today's "Open" still takes everything out at once.
 * In the purchase windows' look (owner, 24 Dec 2026).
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
      width="max-w-3xl"
      sheet
      primaryInHeader={false}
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
            <PackageOpen size={15} /> Take out{n ? ` · ${n} pcs` : ''}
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
      <Section icon={ClipboardList} title="Details">
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-3">
          <label className="block min-w-0">
            <span className="form-label">Date</span>
            <input className="form-input" value={todayText()} readOnly tabIndex={-1} aria-label="Date" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Taken out by</span>
            <input className="form-input" value={who ?? '—'} readOnly tabIndex={-1} aria-label="Taken out by" />
          </label>
          <label className="block min-w-0">
            <span className="form-label">Note</span>
            <input className="form-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. for the showroom" />
          </label>
        </div>
      </Section>

      {preview && (
        <CheckPanel
          facts={[
            ['Carton', <span key="c" className="font-mono">{carton.code}</span>],
            ['Taking out', `${n} pcs`],
            ['Left inside', `${inside - n} pcs`],
            ['Store', carton.store.name],
          ]}
          onBack={() => setPreview(false)}
          busy={busy}
        >
          They stay loose in {carton.store.name}; the carton reads Open{inside - n === 0 ? ', then Empty' : ''}.
        </CheckPanel>
      )}

      <Section
        icon={PackageOpen}
        title={tagged ? 'Tags of the pieces taken out' : 'Pieces taken out'}
        actions={
          tags === null ? null : tagged ? (
            <span className="text-muted-foreground text-[13px]">{codes.length ? `${codes.length} scanned` : 'None scanned yet'}</span>
          ) : (
            <button
              type="button"
              className="btn-secondary h-8"
              onClick={() => setTyped(Object.fromEntries(rows.map((r) => [key(r.it.itemId, r.z.sizeId, r.it.grade), String(r.inside)])))}
              disabled={preview}
            >
              Take everything out
            </button>
          )
        }
      >
        {tags === null ? (
          !error && (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={15} className="animate-spin" /> Opening the carton…
            </p>
          )
        ) : tagged ? (
          <div className="space-y-3">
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
              autoFocus
              aria-label="Scan a tag"
              disabled={preview}
            />
            {codes.length > 0 ? (
              <div className="border-border overflow-x-auto rounded-lg border">
                <table className="sheet-table w-full text-sm" aria-label="Tags taken out">
                  <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                    <tr>
                      <th className="w-14 px-3 py-2 text-right font-semibold">No.</th>
                      <th className="px-3 py-2 text-left font-semibold">Tag</th>
                      <th className="w-14 px-3 py-2">
                        <span className="sr-only">Drop</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {codes.map((c, i) => (
                      <tr key={c} className="border-border border-t">
                        <td className="px-3 py-2 text-right tabular-nums">{i + 1}</td>
                        <td className="text-foreground px-3 py-2 font-mono">{c}</td>
                        <td className="px-3 py-1.5 text-right">
                          <button type="button" className="btn-ghost h-8 px-2" onClick={() => setCodes((x) => x.filter((y) => y !== c))} aria-label={`Drop ${c}`} disabled={preview}>
                            <X size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">Each piece taken out is named by its tag, so the tag says where the piece is.</p>
            )}
          </div>
        ) : (
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="sheet-table w-full min-w-[480px] table-fixed text-sm tabular-nums">
              <colgroup>
                <col />
                <col className="w-[14%]" />
                <col className="w-[16%]" />
                <col className="w-[22%]" />
              </colgroup>
              <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
                <tr>
                  <th className="px-3 py-2 text-left font-semibold">Item</th>
                  <th className="px-3 py-2 text-left font-semibold">Size</th>
                  <th className="px-3 py-2 text-right font-semibold">Inside</th>
                  <th className="px-3 py-2 text-right font-semibold">Take out</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={key(r.it.itemId, r.z.sizeId, r.it.grade)} className="border-border border-t">
                    <td className="truncate px-3 py-2">
                      <span className="font-mono text-xs">{r.it.code}</span>
                      {r.it.grade === 'B' && <span className="badge-purple ml-1.5">B</span>}
                    </td>
                    <td className="text-foreground px-3 py-2 font-semibold">{r.z.code}</td>
                    <td className="px-3 py-2 text-right">{r.inside}</td>
                    <td className="px-3 py-1.5">
                      <StepInput
                        className="form-input h-8 text-right"
                        value={typed[key(r.it.itemId, r.z.sizeId, r.it.grade)] ?? ''}
                        onValueChange={(v) => setTyped((t) => ({ ...t, [key(r.it.itemId, r.z.sizeId, r.it.grade)]: v }))}
                        aria-label={`Take out ${r.it.code} size ${r.z.code}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-border bg-secondary/40 border-t">
                  <td className="text-foreground px-3 py-2 font-semibold" colSpan={2}>
                    In all
                  </td>
                  <td className="text-foreground px-3 py-2 text-right font-semibold">{inside}</td>
                  <td className="text-foreground px-3 py-2 text-right font-semibold">{n} pcs</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>
    </FormFrame>
  )
}
