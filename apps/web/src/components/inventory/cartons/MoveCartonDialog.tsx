'use client'

import { useEffect, useState } from 'react'
import { ArrowRightLeft, Loader2 } from 'lucide-react'
import { api, ApiError, currentUser } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { SmartSelect } from '@/components/ui/SmartSelect'
import type { Carton } from './cartonTypes'

/**
 * A carton moved whole to another store, without opening it (barcodes Phase 3, §8.5): what is still inside moves
 * store with it; pieces already taken out stay where they are.
 */
export function MoveCartonDialog({ carton, onClose, onDone }: { carton: Carton; onClose: () => void; onDone: (message: string) => void }) {
  const [stores, setStores] = useState<Array<{ id: string; name: string }>>([])
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const who = (currentUser() as { name?: string } | null)?.name ?? null
  const inside = carton.inside ?? carton.pieces

  useEffect(() => {
    api
      .get<{ data: Array<{ id: string; name: string }> }>('/masters/warehouses?active=true&limit=100')
      .then((r) => setStores(r.data.filter((w) => w.id !== carton.store.id)))
      .catch(() => {})
  }, [carton.store.id])

  const toName = stores.find((s) => s.id === to)?.name ?? ''
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>(`/fg-cartons/${carton.id}/move`, { toWarehouseId: to, note: note.trim() || null })
      onDone(res.message)
    } catch (err) {
      setPreview(false)
      setError(err instanceof ApiError ? err.message : 'Could not move the carton.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormFrame
      icon={ArrowRightLeft}
      title={`Move carton · ${carton.code}`}
      subtitle={`${inside} pcs inside · now in ${carton.store.name}`}
      onClose={onClose}
      busy={busy}
      error={error}
      width="max-w-xl"
      primary={
        preview ? (
          <button type="button" className="btn-primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <ArrowRightLeft size={15} />} Confirm: move
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              if (!to) setError('Pick the store it goes to.')
              else {
                setError(null)
                setPreview(true)
              }
            }}
            disabled={busy}
          >
            <ArrowRightLeft size={15} /> Move
          </button>
        )
      }
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote="It stays sealed; its pieces move store with it"
    >
      <div className="space-y-3">
        <p className="text-muted-foreground text-sm">
          {new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
          {who ? ` · ${who}` : ''}
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="form-label">To store</span>
            <SmartSelect
              className="form-input"
              value={to}
              onChange={(e) => {
                setTo(e.target.value)
                setPreview(false)
              }}
              aria-label="To store"
            >
              <option value="">Pick the store</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          <label className="block">
            <span className="form-label">Note</span>
            <input className="form-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </label>
        </div>
        {preview && (
          <div className="border-primary/40 bg-primary/5 rounded-lg border p-3 text-sm" role="status">
            <p className="text-foreground font-semibold">Check before saving</p>
            <p className="text-muted-foreground mt-1">
              {carton.code} and its {inside} pcs move from {carton.store.name} to {toName}.
            </p>
            <button type="button" className="btn-ghost mt-2" onClick={() => setPreview(false)} disabled={busy}>
              Back
            </button>
          </div>
        )}
      </div>
    </FormFrame>
  )
}
