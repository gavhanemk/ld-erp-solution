'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Palette, Plus, Ruler, SlidersHorizontal, Trash2 } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'

/**
 * The Parameter Master (30 Nov 2026): the colours and sizes items come in,
 * kept once and picked from when an item's variants are made — never typed
 * item by item, so "Black" and "black" never become two colours.
 *
 * Each value has a short code that goes into its variants' codes
 * (BUT-005/BK-24L). Which parameters a category's items take is set on Item
 * Categories; the variants themselves are made on each item.
 */

interface Value {
  id: string
  name: string
  code: string
  sortOrder: number
  isActive: boolean
  /** How many variants carry it. */
  items: number
}
interface Parameter {
  id: string
  name: string
  code: string
  isActive: boolean
  categories: Array<{ id: string; name: string }>
  values: Value[]
}

const ICON: Record<string, typeof Palette> = { COLOUR: Palette, SIZE: Ruler }

export default function ParametersPage() {
  const [parameters, setParameters] = useState<Parameter[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState({ name: '', code: '' })
  const [newParam, setNewParam] = useState<{ name: string; code: string } | null>(null)
  const [editing, setEditing] = useState<{ id: string; name: string; code: string } | null>(null)
  const mayAdd = can('masters', 'create')
  const mayEdit = can('masters', 'edit')
  const mayDelete = can('masters', 'delete')

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ data: Parameter[] }>('/masters/parameters')
      setParameters(r.data)
      setOpenId((id) => id ?? r.data[0]?.id ?? null)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the parameters. Is the API running?')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => setMessage(null), 5000)
    return () => clearTimeout(t)
  }, [message])

  const open = parameters.find((p) => p.id === openId) ?? null
  const act = async (run: () => Promise<{ message?: string }>) => {
    setBusy(true)
    setError(null)
    try {
      const r = await run()
      if (r.message) setMessage(r.message)
      await load()
      return true
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That could not be saved.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const addValue = async () => {
    if (!open) return
    if (!draft.name.trim() || !draft.code.trim()) {
      setError('Give the value a name and a short code.')
      return
    }
    if (await act(() => api.post(`/masters/parameters/${open.id}/values`, draft))) setDraft({ name: '', code: '' })
  }

  return (
    <div className="space-y-5">
      <div className="page-header flex-wrap gap-3">
        <div className="min-w-0">
          <h1 className="page-title">Parameters</h1>
          <p className="page-subtitle">
            The colours and sizes items come in. Pick from these when you make an item&rsquo;s variants; the short code goes into each variant&rsquo;s code.
          </p>
        </div>
        {mayAdd && !newParam && (
          <button type="button" className="btn-ghost" onClick={() => setNewParam({ name: '', code: '' })}>
            <Plus size={15} /> Add a parameter
          </button>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-500/40 bg-red-500/5 p-3" role="alert">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-400" />
          <p className="text-sm text-red-400">{error}</p>
        </div>
      )}
      {message && (
        <div className="border-primary/30 bg-primary/5 text-primary flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
          <CheckCircle2 size={15} className="shrink-0" /> {message}
        </div>
      )}

      {newParam && (
        <div className="glass-card flex flex-wrap items-end gap-3 p-4">
          <label className="min-w-48 flex-1 text-sm">
            <span className="text-muted-foreground mb-1 block text-xs">Name</span>
            <input className="form-input h-9 w-full" value={newParam.name} placeholder="Width" onChange={(e) => setNewParam({ ...newParam, name: e.target.value })} autoFocus />
          </label>
          <label className="w-40 text-sm">
            <span className="text-muted-foreground mb-1 block text-xs">Code</span>
            <input className="form-input h-9 w-full font-mono uppercase" value={newParam.code} placeholder="WIDTH" onChange={(e) => setNewParam({ ...newParam, code: e.target.value })} />
          </label>
          <button
            type="button"
            className="btn-primary h-9"
            disabled={busy}
            onClick={async () => {
              if (await act(() => api.post('/masters/parameters', newParam))) setNewParam(null)
            }}
          >
            Save
          </button>
          <button type="button" className="btn-ghost h-9" onClick={() => setNewParam(null)}>
            Cancel
          </button>
        </div>
      )}

      {/* One tab per parameter: Colour, Size, and any added. */}
      <div className="border-border overflow-x-auto border-b" role="tablist" aria-label="Parameters">
        <div className="flex min-w-max gap-1">
          {parameters.map((p) => {
            const Icon = ICON[p.code] ?? SlidersHorizontal
            const on = p.id === openId
            return (
              <button
                key={p.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => {
                  setOpenId(p.id)
                  setEditing(null)
                }}
                className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm whitespace-nowrap ${on ? 'border-primary text-foreground font-medium' : 'text-muted-foreground hover:text-foreground border-transparent'}`}
              >
                <Icon size={14} /> {p.name}
                <span className="text-muted-foreground text-xs">{p.values.filter((v) => v.isActive).length}</span>
              </button>
            )
          })}
        </div>
      </div>

      {open && (
        <div className="space-y-3">
          <p className="text-muted-foreground text-sm">
            {open.categories.length
              ? `Used by ${open.categories.map((c) => c.name).join(', ')} (set on Item Categories).`
              : 'No category uses it yet: choose it for a category on Item Categories.'}
          </p>

          {mayAdd && (
            <div className="glass-card flex flex-wrap items-end gap-3 p-4">
              <label className="min-w-48 flex-1 text-sm">
                <span className="text-muted-foreground mb-1 block text-xs">New {open.name.toLowerCase()}</span>
                <input
                  className="form-input h-9 w-full"
                  value={draft.name}
                  placeholder={open.code === 'SIZE' ? '24L' : 'Black'}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && void addValue()}
                />
              </label>
              <label className="w-36 text-sm">
                <span className="text-muted-foreground mb-1 block text-xs">Short code</span>
                <input
                  className="form-input h-9 w-full font-mono uppercase"
                  value={draft.code}
                  placeholder={open.code === 'SIZE' ? '24L' : 'BK'}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                />
              </label>
              <button type="button" className="btn-primary h-9" disabled={busy} onClick={() => void addValue()}>
                <Plus size={14} /> Add
              </button>
            </div>
          )}

          <div className="glass-card overflow-x-auto p-0">
            <table className="data-table w-full">
              <thead>
                <tr>
                  <th className="text-left">{open.name}</th>
                  <th className="text-left">Code</th>
                  <th className="text-right">On variants</th>
                  <th className="text-left">Status</th>
                  <th className="text-right" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {open.values.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-muted-foreground py-6 text-center text-sm">
                      No {open.name.toLowerCase()}s yet. Add the first one above.
                    </td>
                  </tr>
                )}
                {open.values.map((v) =>
                  editing?.id === v.id ? (
                    <tr key={v.id}>
                      <td>
                        <input className="form-input h-8 w-full" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus />
                      </td>
                      <td>
                        <input className="form-input h-8 w-28 font-mono uppercase" value={editing.code} onChange={(e) => setEditing({ ...editing, code: e.target.value })} />
                      </td>
                      <td className="text-muted-foreground text-right text-xs">{v.items ? 'Codes already given out stay' : ''}</td>
                      <td />
                      <td className="text-right whitespace-nowrap">
                        <button
                          type="button"
                          className="btn-primary h-8 px-3 text-xs"
                          disabled={busy}
                          onClick={async () => {
                            if (await act(() => api.patch(`/masters/parameter-values/${v.id}`, { name: editing.name, code: editing.code }))) setEditing(null)
                          }}
                        >
                          Save
                        </button>
                        <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={v.id} className={v.isActive ? undefined : 'opacity-60'}>
                      <td className="text-foreground font-medium">{v.name}</td>
                      <td>
                        <span className="bg-secondary border-border rounded border px-1.5 py-0.5 font-mono text-xs">{v.code}</span>
                      </td>
                      <td className="text-right tabular-nums">{v.items || <span className="text-muted-foreground">—</span>}</td>
                      <td>{v.isActive ? <span className="badge-success">In use</span> : <span className="badge-neutral">Switched off</span>}</td>
                      <td className="text-right whitespace-nowrap">
                        {mayEdit && (
                          <>
                            <button type="button" className="btn-ghost h-8 px-2 text-xs" onClick={() => setEditing({ id: v.id, name: v.name, code: v.code })}>
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn-ghost h-8 px-2 text-xs"
                              disabled={busy}
                              onClick={() => void act(() => api.patch(`/masters/parameter-values/${v.id}`, { isActive: !v.isActive }))}
                            >
                              {v.isActive ? 'Switch off' : 'Switch on'}
                            </button>
                          </>
                        )}
                        {mayDelete && !v.items && (
                          <button
                            type="button"
                            className="btn-ghost h-8 px-2 text-xs"
                            disabled={busy}
                            title="Remove: no variant carries it"
                            aria-label={`Remove ${v.name}`}
                            onClick={() => void act(() => api.delete(`/masters/parameter-values/${v.id}`))}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
          <p className="text-muted-foreground text-xs">
            A value on variants is never removed, only switched off: switched off, it is no longer offered, and the variants made with it keep it.
          </p>
        </div>
      )}
    </div>
  )
}
