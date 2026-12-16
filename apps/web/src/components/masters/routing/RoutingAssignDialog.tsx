'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2, RotateCcw, Save, Search, Shirt } from 'lucide-react'
import { garmentKey } from '@ld-erp/shared'
import { api, apiErrorMessage } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { SmartSelect } from '@/components/ui/SmartSelect'

interface StyleRow {
  id: string
  code: string
  name: string
  category: string | null
  assignedRoutingId: string | null
  assigned: { code: string; name: string; isActive: boolean } | null
  follows: { id: string; code: string; name: string; applies: 'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY' } | null
}
interface Shared {
  id: string
  code: string
  name: string
  category: string | null
  isActive: boolean
  steps: string[]
}

/** What a style is following, as a short badge: strongest first. */
const FOLLOWS: Record<'STYLE' | 'ASSIGNED' | 'CATEGORY' | 'ANY', { label: string; badge: string }> = {
  STYLE: { label: 'Its own', badge: 'badge-success' },
  ASSIGNED: { label: 'Assigned', badge: 'badge-info' },
  CATEGORY: { label: 'Garment default', badge: 'badge-neutral' },
  ANY: { label: 'Any-style default', badge: 'badge-neutral' },
}

/**
 * Routings → Assign to styles (2 Dec 2026): one shared routing chosen for
 * many styles at once, or the choice cleared so each goes back to its
 * garment type's. A style with a routing of its own keeps following that.
 */
export function RoutingAssignDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const [styles, setStyles] = useState<StyleRow[] | null>(null)
  const [shared, setShared] = useState<Shared[]>([])
  const [routingId, setRoutingId] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const [garment, setGarment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    Promise.all([
      api.get<{ data: StyleRow[] }>('/masters/routings/assignments'),
      api.get<{ data: { shared: Shared[] } }>('/masters/styles/routing-choices'),
    ])
      .then(([s, r]) => {
        if (!alive) return
        setStyles(s.data)
        setShared(r.data.shared.filter((x) => x.isActive))
      })
      .catch((err) => alive && setError(apiErrorMessage(err, 'The styles and routings could not be loaded.')))
    return () => {
      alive = false
    }
  }, [])

  const garments = useMemo(() => {
    const byKey = new Map<string, string>()
    for (const s of styles ?? []) if (s.category && !byKey.has(garmentKey(s.category))) byKey.set(garmentKey(s.category), s.category)
    return [...byKey.values()].sort((a, b) => a.localeCompare(b))
  }, [styles])

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return (styles ?? []).filter(
      (s) => (!garment || garmentKey(s.category) === garmentKey(garment)) && (!t || `${s.code} ${s.name} ${s.category ?? ''}`.toLowerCase().includes(t)),
    )
  }, [styles, q, garment])

  const allShown = shown.length > 0 && shown.every((s) => picked.has(s.id))
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const target = shared.find((r) => r.id === routingId) ?? null
  const ownCount = (styles ?? []).filter((s) => picked.has(s.id) && s.follows?.applies === 'STYLE').length

  const save = async () => {
    if (!picked.size) return setError('Tick the styles this should apply to.')
    setBusy(true)
    setError(null)
    try {
      const res = await api.post<{ message: string }>('/masters/routings/assign', { routingId: routingId || null, styleIds: [...picked] })
      onSaved(res.message)
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'The routing could not be assigned.'))
    } finally {
      setBusy(false)
    }
  }

  const primary = (
    <button type="button" className={target ? 'btn-primary' : 'btn-secondary'} onClick={() => void save()} disabled={busy}>
      {busy ? <Loader2 size={15} className="animate-spin" /> : target ? <Save size={15} /> : <RotateCcw size={15} />}
      {picked.size ? `${target ? 'Assign to' : 'Clear the choice for'} ${picked.size} ${picked.size === 1 ? 'style' : 'styles'}` : 'Tick styles below'}
    </button>
  )

  return (
    <FormFrame
      icon={Shirt}
      title="Assign a routing to styles"
      subtitle="Give several styles the same shared routing at once — or send them back to their garment type's."
      primary={primary}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      }
      footerNote={
        ownCount > 0
          ? `${ownCount} of the ticked ${ownCount === 1 ? 'style has' : 'styles have'} a routing of its own (marked below) — it stays, whichever way this is set.`
          : 'Orders already planned keep the steps they were given, either way.'
      }
      error={error}
      onClose={onClose}
      busy={busy}
      width="max-w-5xl"
    >
      <div className="po-form space-y-3">
        <Section icon={Shirt} title="Routing">
          <label className="block">
            <span className="form-label">What the ticked styles should follow</span>
            <SmartSelect className="form-input w-full" value={routingId} onChange={(e) => setRoutingId(e.target.value)} aria-label="Routing to assign">
              <option value="">Clear it — back to their garment type's own</option>
              {shared.map((r) => (
                <option key={r.id} value={r.id} data-sub={`${r.category ? `For ${r.category} styles` : 'For any style'} · ${r.steps.join(' → ')}`}>
                  {r.code} — {r.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          {target && <p className="text-muted-foreground mt-1 text-xs">{target.steps.join(' → ')}</p>}
        </Section>

        <Section
          icon={Search}
          title="Styles"
          actions={<span className="text-muted-foreground text-xs">{picked.size} ticked</span>}
        >
          <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <input className="form-input" placeholder="Search code, name or garment type" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search styles" />
            <SmartSelect className="form-input w-full" value={garment} onChange={(e) => setGarment(e.target.value)} aria-label="Garment type">
              <option value="">Every garment type</option>
              {garments.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </SmartSelect>
          </div>
          {!styles ? (
            <p className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 size={15} className="animate-spin" /> Loading the styles…
            </p>
          ) : (
            <div className="max-h-[45vh] overflow-auto">
              <table className="line-table w-full min-w-[640px] text-sm">
                <thead>
                  <tr>
                    <th style={{ width: 40 }}>
                      <input
                        type="checkbox"
                        className="accent-teal-500"
                        checked={allShown}
                        onChange={() =>
                          setPicked((p) => {
                            const n = new Set(p)
                            for (const s of shown) {
                              if (allShown) n.delete(s.id)
                              else n.add(s.id)
                            }
                            return n
                          })
                        }
                        aria-label="Tick every style shown"
                      />
                    </th>
                    <th>Style</th>
                    <th style={{ width: 130 }}>Garment type</th>
                    <th>Follows now</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <tr key={s.id} className="cursor-pointer" onClick={() => toggle(s.id)}>
                      <td className="px-3 py-2">
                        <input type="checkbox" className="accent-teal-500" checked={picked.has(s.id)} onChange={() => toggle(s.id)} onClick={(e) => e.stopPropagation()} aria-label={`Tick ${s.code}`} />
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-mono text-xs text-teal-500">{s.code}</div>
                        <div className="text-foreground text-xs">{s.name}</div>
                      </td>
                      <td className="px-3 py-2 text-xs">{s.category ?? '—'}</td>
                      <td className="px-3 py-2 text-xs">
                        {s.follows ? (
                          <>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span>
                                <span className="font-semibold">{s.follows.code}</span> — {s.follows.name}
                              </span>
                              <span className={FOLLOWS[s.follows.applies].badge}>{FOLLOWS[s.follows.applies].label}</span>
                            </div>
                            {picked.has(s.id) && s.follows.applies === 'STYLE' && (
                              <div className="text-muted-foreground mt-0.5">Has its own — this choice won&apos;t reach it.</div>
                            )}
                          </>
                        ) : (
                          <span className="warn-text">No routing yet</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={4} className="text-muted-foreground px-3 py-6 text-center text-sm">
                        No production style matches.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>
    </FormFrame>
  )
}
