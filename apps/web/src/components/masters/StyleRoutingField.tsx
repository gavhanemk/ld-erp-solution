'use client'

import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, Route } from 'lucide-react'
import { sameGarment } from '@ld-erp/shared'
import { api } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'

interface Choice {
  id: string
  code: string
  name: string
  category: string | null
  isActive: boolean
  version: number
  steps: string[]
}

/**
 * The Style form's Routing (2 Dec 2026): which routing the style follows and
 * why — its own, the one chosen here, its garment type's, or the one for any
 * style — worked out as the garment type is typed. A different shared routing
 * can be chosen without copying it; "Customise for this style" opens a copy
 * of the one it follows, to change for this style alone, the template left as
 * it is.
 */
export function StyleRoutingField({
  values,
  value,
  onChange,
  record,
}: {
  values: Record<string, unknown>
  value: unknown
  onChange: (v: unknown) => void
  record: Record<string, unknown> | null
}) {
  const styleId = typeof record?.id === 'string' ? record.id : ''
  const [data, setData] = useState<{ own: Choice[]; shared: Choice[] } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { own: Choice[]; shared: Choice[] } }>(`/masters/styles/routing-choices${styleId ? `?styleId=${styleId}` : ''}`)
      .then((r) => alive && setData(r.data))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [styleId])

  const garment = typeof values.category === 'string' ? values.category : ''
  const chosenId = typeof value === 'string' ? value : ''

  const view = useMemo(() => {
    if (!data) return null
    const live = data.shared.filter((r) => r.isActive)
    const byGarment = live.find((r) => r.category && sameGarment(r.category, garment)) ?? null
    const forAny = live.find((r) => !r.category?.trim()) ?? null
    const chosen = chosenId ? (data.shared.find((r) => r.id === chosenId) ?? null) : null
    const own = data.own[0] ?? null
    const follows = own
      ? { r: own, why: 'its own routing, made for this style' }
      : chosen?.isActive
        ? { r: chosen, why: 'chosen for this style' }
        : byGarment
          ? { r: byGarment, why: `the ${byGarment.category} routing (its garment type)` }
          : forAny
            ? { r: forAny, why: 'the routing for any style' }
            : null
    return { live, byGarment, forAny, chosen, own, follows }
  }, [data, garment, chosenId])

  if (failed) return <p className="text-muted-foreground text-xs">The routings could not be loaded. The style still saves; its routing is shown in Routings.</p>
  if (!view) return <p className="text-muted-foreground text-xs">Loading the routings…</p>

  const development = record?.stage === 'DEVELOPMENT'
  const customise = view.follows && styleId ? `/masters/routings?customise=${view.follows.r.id}&style=${styleId}` : null

  return (
    <div className="border-border space-y-3 rounded-lg border p-3">
      {view.follows ? (
        <div className="flex items-start gap-2">
          <Route size={16} className="text-primary mt-0.5 shrink-0" />
          <div className="min-w-0 text-sm">
            <p className="text-foreground">
              Follows <span className="font-semibold">{view.follows.r.code}</span> — {view.follows.r.name}
              <span className="text-muted-foreground"> · {view.follows.why}</span>
            </p>
            <p className="text-muted-foreground mt-0.5 text-xs">{view.follows.r.steps.join(' → ')}</p>
          </div>
        </div>
      ) : (
        <p className="warn-text text-sm">
          No routing yet{garment ? ` for ${garment}` : ''}. Make one in Masters → Routings ("Used for: A garment type"), or import them from Excel there.
        </p>
      )}

      {view.chosen && !view.chosen.isActive && (
        <p className="warn-text text-xs">{view.chosen.code}, chosen for this style, is no longer offered on new orders, so the style follows {view.follows ? view.follows.r.code : 'none'} instead.</p>
      )}
      {view.own && (
        <p className="text-muted-foreground text-xs">
          A routing made for this style comes first. The choice below is used only if that one is stopped.
          {data!.own.length > 1 ? ` It has ${data!.own.length} of its own in use; the one changed last is followed.` : ''}
        </p>
      )}
      {development && <p className="text-muted-foreground text-xs">The style is still in sampling: its routing is settled at handover.</p>}

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[16rem] flex-1">
          <span className="form-label">Routing to follow</span>
          <SmartSelect className="form-input w-full" value={chosenId} onChange={(e) => onChange(e.target.value)} aria-label="Routing to follow">
            <option value="">
              {view.byGarment ? `Its garment type's — ${view.byGarment.code} (${view.byGarment.name})` : view.forAny ? `The one for any style — ${view.forAny.code}` : 'Its garment type’s (none yet)'}
            </option>
            {view.live.map((r) => (
              <option key={r.id} value={r.id} data-sub={`${r.category ? `For ${r.category} styles` : 'For any style'} · ${r.steps.join(' → ')}`}>
                {r.code} — {r.name}
              </option>
            ))}
          </SmartSelect>
        </label>
        {customise ? (
          <a className="btn-secondary h-10 text-sm" href={customise} target="_blank" rel="noreferrer">
            Customise for this style <ExternalLink size={13} />
          </a>
        ) : (
          !styleId && <p className="text-muted-foreground pb-2 text-xs">Save the style first to customise its routing.</p>
        )}
      </div>
    </div>
  )
}
