'use client'

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { Copy, Loader2, Pencil, Plus, Route, X } from 'lucide-react'
import { sameGarment } from '@ld-erp/shared'
import { api, apiErrorMessage, can } from '@/lib/api'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { ReasonDialog } from '@/components/ui/ReasonDialog'
import type { Routing, RoutingDraft } from './RoutingFormDialog'

/**
 * The field's value: the shared routing chosen (an id, '' for its garment
 * type's) and, on a new style, a routing made here to be saved with it.
 * A saved style's value is still just the id, as before.
 */
export interface StyleRoutingValue {
  id: string
  draft: RoutingDraft | null
}
export const routingValueOf = (value: unknown): StyleRoutingValue =>
  value && typeof value === 'object' ? (value as StyleRoutingValue) : { id: typeof value === 'string' ? value : '', draft: null }

/** The draft, back in the routing form's shape, to change it again before the style is saved. */
function routingOfDraft(d: RoutingDraft): Routing {
  const p = d.payload as Record<string, any>
  return {
    id: typeof p.copiedFromId === 'string' ? p.copiedFromId : '',
    code: d.sourceCode ?? '',
    name: d.name,
    styleId: null,
    category: p.category ?? null,
    fabricItemId: p.fabricItemId ?? null,
    version: typeof p.copiedFromVersion === 'number' ? p.copiedFromVersion : 1,
    updatedAt: typeof p.copiedFromUpdatedAt === 'string' ? p.copiedFromUpdatedAt : undefined,
    isLocked: false,
    isActive: p.isActive !== false,
    notes: p.notes ?? null,
    steps: Array.isArray(p.steps) ? p.steps : [],
  } as Routing
}

// Loaded when first opened: the routing form itself offers a new style, from this same style form.
const RoutingFormDialog = dynamic(() => import('./RoutingFormDialog').then((m) => m.RoutingFormDialog), { ssr: false })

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
 *
 * Both open here, over the style form (5 Dec 2026), not in a new tab; and a
 * style with a routing of its own edits that one ("Edit this style's
 * routing"), where Customise made it a second one of its own.
 *
 * On a sample's style form (`forSample`, 15 Dec 2026) the style is in sampling
 * and may not have a routing of its own: a routing picked or made here, on
 * Create or Edit, goes with the save and fills the sample's route in its
 * specification, never Routing Masters.
 */
export function StyleRoutingField({
  values,
  value,
  onChange,
  record,
  forSample = false,
}: {
  values: Record<string, unknown>
  value: unknown
  onChange: (v: unknown) => void
  record: Record<string, unknown> | null
  forSample?: boolean
}) {
  const styleId = typeof record?.id === 'string' ? record.id : ''
  const [data, setData] = useState<{ own: Choice[]; shared: Choice[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  // Two routings of its own in use: the one to keep, asked before the others stop.
  const [keeping, setKeeping] = useState<Choice | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  // The routing form, open over this one: this style's own to edit, or a copy for it to make;
  // on a new style, a routing kept here and saved with the style (`draft`).
  const [routingForm, setRoutingForm] = useState<{
    record: Routing | null
    preset: { styleId?: string; from: Routing | null } | null
    draft?: { styleName: string; forThisStyle?: boolean; forSample?: boolean; sourceCode?: string; onDone: (d: RoutingDraft) => void } | null
  } | null>(null)
  const [opening, setOpening] = useState(false)

  const current = routingValueOf(value)
  const setValue = (next: Partial<StyleRoutingValue>) => onChange({ ...current, ...next })
  const styleName = typeof values.name === 'string' && values.name.trim() ? values.name.trim() : 'this style'
  /** A routing for the new style, begun here: blank, a copy of one, or the draft again. */
  const openDraft = (from: Routing | null, sourceCode?: string, forThisStyle?: boolean) =>
    setRoutingForm({
      record: null,
      preset: from ? { from } : null,
      draft: { styleName, forThisStyle, forSample, sourceCode, onDone: (d) => setValue({ draft: d }) },
    })

  const openRouting = async (r: Choice, edit: boolean) => {
    setOpening(true)
    setNote(null)
    try {
      const res = await api.get<{ data: Routing }>(`/masters/routings/${r.id}`)
      if (!styleId || forSample) openDraft(res.data, res.data.code)
      else setRoutingForm(edit ? { record: res.data, preset: null } : { record: null, preset: { styleId, from: res.data } })
    } catch (err) {
      setNote({ ok: false, text: apiErrorMessage(err, `${r.code} could not be opened.`) })
    } finally {
      setOpening(false)
    }
  }

  useEffect(() => {
    let alive = true
    api
      .get<{ data: { own: Choice[]; shared: Choice[] } }>(`/masters/styles/routing-choices${styleId ? `?styleId=${styleId}` : ''}`)
      .then((r) => alive && setData(r.data))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [styleId, reload])

  const keepOnly = async (keep: Choice) => {
    const others = (data?.own ?? []).filter((r) => r.id !== keep.id)
    setBusy(true)
    setNote(null)
    try {
      for (const r of others) await api.patch(`/masters/routings/${r.id}`, { isActive: false })
      setNote({ ok: true, text: `${keep.code} is now this style's routing. ${others.map((r) => r.code).join(', ')} ${others.length === 1 ? 'is' : 'are'} no longer offered on new orders; switch back on in Routings any time.` })
      setReload((n) => n + 1)
    } catch (err) {
      setNote({ ok: false, text: apiErrorMessage(err, 'The other routings could not be stopped.') })
    } finally {
      setBusy(false)
      setKeeping(null)
    }
  }

  const garment = typeof values.category === 'string' ? values.category : ''
  const chosenId = current.id
  const draft = current.draft

  const view = useMemo(() => {
    if (!data) return null
    const live = data.shared.filter((r) => r.isActive)
    const byGarment = live.find((r) => r.category && sameGarment(r.category, garment)) ?? null
    const forAny = live.find((r) => !r.category?.trim()) ?? null
    const chosen = chosenId ? (data.shared.find((r) => r.id === chosenId) ?? null) : null
    const own = data.own[0] ?? null
    // A routing made here for the new style comes first, as its own would once saved.
    const drafted: Choice | null = draft?.forThisStyle
      ? { id: '', code: 'New', name: draft.name, category: null, isActive: true, version: 1, steps: draft.steps }
      : null
    const follows = drafted
      ? { r: drafted, why: forSample ? 'made here, for this sample’s route' : 'made here for this style, saved with it' }
      : own
      ? { r: own, why: 'its own routing, made for this style' }
      : chosen?.isActive
        ? { r: chosen, why: 'chosen for this style' }
        : byGarment
          ? { r: byGarment, why: `the ${byGarment.category} routing (its garment type)` }
          : forAny
            ? { r: forAny, why: 'the routing for any style' }
            : null
    return { live, byGarment, forAny, chosen, own, follows }
  }, [data, garment, chosenId, draft, forSample])

  if (failed) return <p className="text-muted-foreground text-xs">The routings could not be loaded. The style still saves; its routing is shown in Routings.</p>
  if (!view) return <p className="text-muted-foreground text-xs">Loading the routings…</p>

  const development = record?.stage === 'DEVELOPMENT'
  // Its own routing is edited; a shared one is copied for it, the shared one left as it is.
  const editOwn = Boolean(styleId && !forSample && view.own && can('masters', 'edit'))
  const customise = Boolean(styleId && !forSample && !view.own && view.follows && can('masters', 'create'))
  // A saved style with no routing of its own: one made here, saved straight to Routing Masters (8 Dec 2026).
  const makeOwn = Boolean(styleId && !forSample && !view.own && can('masters', 'create'))
  // A new style: a routing made here, saved with the style (8 Dec 2026); on a sample, Edit style too.
  const makeHere = (!styleId || forSample) && can('masters', 'create')
  const shared = draft ? null : view.follows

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
      ) : !draft ? (
        <p className="warn-text text-sm">
          No routing yet{garment ? ` for ${garment}` : ''}.{' '}
          {forSample
            ? 'Pick or make one here, or set the route in the specification.'
            : makeHere
            ? 'Make one here for this style (it is saved with the style), or in Masters → Routings.'
            : makeOwn
              ? 'Make one here for this style, or one for its garment type in Masters → Routings.'
              : 'Make one in Masters → Routings ("Used for: A garment type"), or import them from Excel there.'}
        </p>
      ) : null}
      {draft && (
        <p className="text-muted-foreground text-xs">
          {draft.forThisStyle ? '' : `New routing ${draft.name}, for ${(draft.payload as { category?: string | null }).category || 'any style'}, made here. `}
          {forSample
            ? 'On save, its steps fill this sample’s route in the specification. It is not added to Routing Masters; cancel and it is not kept.'
            : 'It goes into Routing Masters only when you save the style; cancel the style and it is not kept.'}
        </p>
      )}

      {view.chosen && !view.chosen.isActive && (
        <p className="warn-text text-xs">{view.chosen.code}, chosen for this style, is no longer offered on new orders, so the style follows {view.follows ? view.follows.r.code : 'none'} instead.</p>
      )}
      {view.own && (
        <p className="text-muted-foreground text-xs">A routing made for this style comes first. The choice below is used only if that one is stopped.</p>
      )}
      {data!.own.length > 1 && (
        <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
          <p className="warn-text text-xs font-medium">
            This style has {data!.own.length} routings of its own in use. New orders take {data!.own[0].code}, the one changed last. Keep one, so there is no doubt which:
          </p>
          <ul className="space-y-1.5">
            {data!.own.map((r, i) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-foreground font-semibold">{r.code}</span>
                <span className="text-foreground">— {r.name}</span>
                {i === 0 && <span className="badge-success">new orders take this</span>}
                <span className="text-muted-foreground min-w-0 flex-1 basis-60">{r.steps.join(' → ')}</span>
                {can('masters', 'edit') && (
                  <button type="button" className="btn-secondary h-7 px-2 text-xs" disabled={busy} onClick={() => setKeeping(r)}>
                    Keep this one
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {note && <p className={note.ok ? 'text-primary text-xs' : 'text-xs text-red-500'}>{note.text}</p>}
      {keeping && (
        <ReasonDialog
          title={`Keep ${keeping.code} only?`}
          description={`${data!.own
            .filter((r) => r.id !== keeping.id)
            .map((r) => r.code)
            .join(', ')} will no longer be offered on new orders. Orders that already have their steps keep them, and it can be switched back on in Routings.`}
          confirmLabel={`Keep ${keeping.code}`}
          cancelLabel="Not now"
          requireReason={false}
          busy={busy}
          onConfirm={() => void keepOnly(keeping)}
          onCancel={() => setKeeping(null)}
        />
      )}
      {forSample ? (
        // Once one is made here, the line above already says where it goes.
        !draft && (
          <p className="text-muted-foreground text-xs">
            A routing picked or made here fills this sample’s route in the specification when you save, where it can still be changed. Left as it is on a new style, the sample’s route follows the routing shown, unless the route was already changed. The production routing is made from the route at handover.
          </p>
        )
      ) : (
        development && <p className="text-muted-foreground text-xs">The style is still in sampling: its routing is settled at handover.</p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[16rem] flex-1">
          <span className="form-label">Routing to follow</span>
          <SmartSelect className="form-input w-full" value={chosenId} onChange={(e) => setValue({ id: e.target.value })} aria-label="Routing to follow">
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
        {editOwn ? (
          <button type="button" className="btn-secondary h-10 text-sm" disabled={opening} onClick={() => void openRouting(view.own!, true)} title={`Change ${view.own!.code}, made for this style`}>
            {opening ? <Loader2 size={14} className="animate-spin" /> : <Pencil size={14} />} Edit this style&apos;s routing
          </button>
        ) : makeOwn ? (
          <>
            {customise && (
              <button
                type="button"
                className="btn-secondary h-10 text-sm"
                disabled={opening}
                onClick={() => void openRouting(view.follows!.r, false)}
                title={`A copy of ${view.follows!.r.code}'s steps, to change for this style alone; ${view.follows!.r.code} stays as it is`}
              >
                {opening ? <Loader2 size={14} className="animate-spin" /> : <Copy size={14} />} Customise for this style
              </button>
            )}
            {/* The same routing form as Routing Masters, for this style; Create routing saves it there. */}
            <button
              type="button"
              className="btn-secondary h-10 text-sm"
              onClick={() => setRoutingForm({ record: null, preset: { styleId, from: null } })}
              title="A routing of its own for this style, step by step, saved to Routing Masters"
            >
              <Plus size={14} /> {customise ? 'New routing' : 'Make a routing for this style'}
            </button>
          </>
        ) : makeHere ? (
          // A new style: a routing made here, kept on the form and saved with the style (8 Dec 2026).
          draft ? (
            <>
              <button type="button" className="btn-secondary h-10 text-sm" onClick={() => openDraft(routingOfDraft(draft), draft.sourceCode, draft.forThisStyle)}>
                <Pencil size={14} /> Edit the new routing
              </button>
              <button type="button" className="btn-ghost h-10 text-sm" onClick={() => setValue({ draft: null })} title="Take the new routing off; nothing was saved">
                <X size={14} /> Remove
              </button>
            </>
          ) : (
            <>
              {shared && (
                <button
                  type="button"
                  className="btn-secondary h-10 text-sm"
                  disabled={opening}
                  onClick={() => void openRouting(shared.r, false)}
                  title={`A copy of ${shared.r.code}'s steps, to change for this style alone; ${shared.r.code} stays as it is`}
                >
                  {opening ? <Loader2 size={14} className="animate-spin" /> : <Copy size={14} />} Customise for this style
                </button>
              )}
              <button type="button" className="btn-secondary h-10 text-sm" onClick={() => openDraft(null)} title="A routing of its own for this style, step by step, saved with the style">
                <Plus size={14} /> {shared ? 'New routing' : 'Make a routing for this style'}
              </button>
            </>
          )
        ) : null}
      </div>
      {customise && <p className="text-muted-foreground text-xs">Customise makes a copy of {view.follows!.r.code}&apos;s steps for this style alone; {view.follows!.r.code} stays as it is for the others.</p>}

      {routingForm && (
        <RoutingFormDialog
          open
          layer="z-[60]"
          record={routingForm.record}
          preset={routingForm.preset}
          draft={routingForm.draft ?? null}
          onClose={() => setRoutingForm(null)}
          onSaved={(message) => {
            setNote({ ok: true, text: message })
            setReload((n) => n + 1)
          }}
        />
      )}
    </div>
  )
}
