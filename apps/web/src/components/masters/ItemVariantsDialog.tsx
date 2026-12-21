'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, Ban, Boxes, Check, Layers, Loader2, Palette, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { api, ApiError, can, currentUser } from '@/lib/api'
import { isAdminRole } from '@/lib/access'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { ActiveBadge } from '@/components/masters/MasterTable'
import { VariantExtend } from '@/components/masters/VariantExtend'
import { VariantMatrix } from '@/components/masters/VariantMatrix'
import { extendedShape, freshFromCombos, NO_CHANGES, valuesKey, valuesOf, type Parameter, type Value, type VariantChanges } from '@/components/masters/variantCombos'

/**
 * An item's variants (30 Nov 2026): one variant for each colour and size
 * combination, coded from the item and the values' codes (BUT-005/BK-24L) —
 * as RM0186/BK was in the old ERP. Each variant keeps its own stock; the item
 * itself holds none. A variant is switched off, never removed, so its history
 * stays whole.
 *
 * Since 2 Dec 2026 the combinations are ticked on the same colour × size
 * matrix as the item form (VariantMatrix): exactly the cells ticked are made,
 * never every combination of them. Dressed as the master forms are (1 Dec
 * 2026): the same frame, a panel for the matrix and one for the variants, the
 * variants in the same table the Items list draws, with icon buttons to switch
 * one off or on. Read fresh each time it opens and after each change, so it
 * never shows an older set than the item has.
 */

interface Variant {
  id: string
  code: string
  isActive: boolean
  values: Record<string, Value>
  onHand: number
}
interface Data {
  parent: { id: string; code: string; name: string; unit: string | null; hasOwnStock: boolean; parentItemId: string | null }
  parameters: Parameter[]
  variants: Variant[]
}

/** Why an item with stock of its own can't take variants. */
const blockedText = (code: string) =>
  `${code} already has stock or orders of its own, so it can’t take variants: that stock would belong to no colour or size. Set up a new item for its colours and sizes.`

/** Make pressed with nothing new ticked: nothing is wrong, nothing to make. */
const ALL_MADE = 'Every combination ticked is already a variant. Tick a colour or size it does not have yet to add one, or press Close.'

export function ItemVariantsDialog({
  item,
  onClose,
  onSaved,
  onRefused,
  addColour,
}: {
  item: { id: string }
  /**
   * Opened to add this colour (21 Dec 2026: from a BOM's colour line, or a new item that would be this one in
   * another colour): it comes ticked, in whatever else the variants go by. Make still has to be pressed.
   */
  addColour?: string
  onClose: () => void
  onSaved: (message: string) => void
  /** Told why variants can't be made (it has stock, orders or open documents), for a screen to show it after the window (Opening Stock). */
  onRefused?: (message: string) => void
}) {
  const [data, setData] = useState<Data | null>(null)
  // The new cells ticked on its matrix (exactly these are made), and the variants unticked or ticked again.
  const [cells, setCells] = useState<VariantChanges>(NO_CHANGES)
  // Bumped on each load, so the matrix starts again from what the item has now.
  const [loads, setLoads] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // What is missing before anything can be made, said beside the ticks rather than at the top.
  const [missing, setMissing] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const missingRef = useRef<HTMLParagraphElement>(null)
  const inFlight = useRef(false)
  const mayMake = can('masters', 'create')
  const mayEdit = can('masters', 'edit')
  // Delete for good (2 Dec 2026): Admin or Super Admin, and only a variant never used anywhere (the server checks).
  const mayDelete = can('masters', 'delete') && isAdminRole(currentUser()?.role)
  // The variant whose Delete was pressed, waiting for Yes.
  const [deleting, setDeleting] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      // Never from the browser's cache: variants made a moment ago (on Edit Item, or here) are listed.
      const r = await api.get<{ data: Data }>(`/masters/items/${item.id}/variants`, { fresh: true })
      setData(r.data)
      setCells(NO_CHANGES)
      setLoads((n) => n + 1)
      if (!r.data.variants.length && r.data.parent.hasOwnStock) onRefused?.(blockedText(r.data.parent.code))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the variants.')
    }
    // Told once per item; a new onRefused each render must not load it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id])
  useEffect(() => {
    void load()
  }, [load])

  /*
   * The parameters its variants vary by: once some are made, the same ones —
   * and any its category has that they were made without, once the value they
   * are is picked (2 Dec 2026: BUT-001 made by size only, then in colours too);
   * before, every one its category has. `shown` is its variants as they will be.
   */
  const extend = cells.extend ?? {}
  const shape = useMemo(() => {
    if (!data) return { goBy: [] as Parameter[], shown: [] as Variant[], unused: [] as Parameter[] }
    if (!data.variants.length) return { goBy: data.parameters, shown: data.variants, unused: [] }
    const s = extendedShape(data.parent.code, data.parameters, data.variants, extend)
    const now = data.parameters.filter((p) => data.variants.some((v) => v.values[p.id]))
    return { goBy: s.goBy, shown: s.variants as Variant[], unused: data.parameters.filter((p) => !now.includes(p)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, JSON.stringify(extend)])
  const used = shape.goBy
  // The parameters its variants go by now, for its list of variants.
  const usedNow = data && data.variants.length ? data.parameters.filter((p) => data.variants.some((v) => v.values[p.id])) : used
  const extending = Object.keys(extend).length

  // The colour it was opened to add, ticked each time the item is read (a read clears the ticks, and it is
  // read again on opening and after each change) while it has no variant of that colour: with each of the
  // other values its variants have (a fabric goes by colour only, so just that colour).
  useEffect(() => {
    if (!addColour || !data) return
    const colour = used.find((p) => p.code === 'COLOUR')
    const value = colour?.values.find((v) => v.name.trim().toLowerCase() === addColour.trim().toLowerCase())
    if (!colour || !value || shape.shown.some((v) => v.values[colour.id]?.id === value.id)) return
    const others = used.filter((p) => p.id !== colour.id)
    const rest = others.length
      ? [
          ...new Map(
            shape.shown
              .map((v) => Object.fromEntries(others.map((p) => [p.id, v.values[p.id]?.id ?? ''])))
              .filter((c) => Object.values(c).every(Boolean))
              .map((c) => [JSON.stringify(c), c] as const),
          ).values(),
        ]
      : [{}]
    const add = rest.map((c) => ({ ...c, [colour.id]: value.id }))
    if (add.length) setCells((s) => ({ ...s, add: [...s.add.filter((c) => c[colour.id] !== value.id), ...add] }))
    // Once per read: `loads` moves with each one, and the ticks it set are not set again on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loads, addColour])

  // The cells ticked that are new, coded as the server will code them.
  const fresh = useMemo(() => {
    if (!data) return []
    const lists = new Map(used.map((p) => [p.id, valuesOf(p, shape.shown)]))
    return freshFromCombos(
      data.parent.code,
      used,
      cells.add,
      new Set(shape.shown.map((v) => valuesKey(v.values, used))),
      (p, id) => lists.get(p.id)?.find((v) => v.id === id),
    )
  }, [data, used, shape, cells])

  // Variants unticked (to switch off) or ticked again (to switch on).
  const switching = data ? data.variants.filter((v) => (v.isActive ? cells.off : cells.on).includes(v.id)).length : 0

  const make = async () => {
    // A second press while the first is on its way is let go: each combination is made once.
    if (inFlight.current) return
    if (!fresh.length && !switching && !extending) {
      // Save stays pressable: what is missing is said beside the ticks, and scrolled to.
      setMissing(
        data?.variants.length
          ? ALL_MADE
          : used.length === 1
            ? `Tick at least one ${used[0].name.toLowerCase()}.`
            : 'Tick at least one cell: each cell ticked is one variant.',
      )
      requestAnimationFrame(() => missingRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
      return
    }
    inFlight.current = true
    setBusy(true)
    setError(null)
    setMissing(null)
    try {
      const r = await api.post<{ message: string }>(`/masters/items/${item.id}/variants`, {
        combinations: cells.add,
        switchOff: cells.off,
        switchOn: cells.on,
        ...(extending ? { extend } : {}),
      })
      setMessage(r.message)
      onSaved(r.message)
      await load()
    } catch (err) {
      const said =
        err instanceof ApiError && (err.status < 500 || err.code === 'DB_UNAVAILABLE')
          ? err.message
          : 'The variants could not be made: the server ran into a problem. Nothing was made — try again in a moment.'
      setError(said)
      onRefused?.(said)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const setActive = async (v: Variant) => {
    setBusy(true)
    setError(null)
    try {
      await api.patch(`/masters/items/${v.id}`, { isActive: !v.isActive })
      setMessage(`${v.code} ${v.isActive ? 'switched off' : 'switched on'}.`)
      onSaved(`${v.code} ${v.isActive ? 'switched off' : 'switched on'}.`)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (v: Variant) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.delete<{ message: string }>(`/masters/items/${item.id}/variants/${v.id}`)
      setMessage(r.message)
      onSaved(r.message)
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That variant could not be deleted.')
    } finally {
      setDeleting(null)
      setBusy(false)
    }
  }

  const blocked = data && !data.variants.length && data.parent.hasOwnStock
  const noParams = data && !data.parameters.length
  const canTick = Boolean(data && !blocked && !noParams && !data.parent.parentItemId)
  const inUse = data?.variants.filter((v) => v.isActive).length ?? 0
  const switchedOff = (data?.variants.length ?? 0) - inUse

  const primary =
    mayMake && !blocked && !noParams ? (
      <button type="button" className="btn-primary" disabled={!data} aria-busy={busy} onClick={() => void make()}>
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
        {switching || extending ? 'Save changes' : fresh.length ? `Make ${fresh.length} ${fresh.length === 1 ? 'variant' : 'variants'}` : 'Make variants'}
      </button>
    ) : (
      <button type="button" className="btn-primary" onClick={onClose}>
        Close
      </button>
    )

  return (
    <FormFrame
      icon={Layers}
      title={data ? `Variants — ${data.parent.name}` : 'Variants'}
      subtitle={data ? `${data.parent.code} · one variant per colour and size, each with its own code and stock` : undefined}
      width="max-w-4xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={primary}
      footer={
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
          Close
        </button>
      }
      footerNote={data ? `${data.variants.length} ${data.variants.length === 1 ? 'variant' : 'variants'} so far${fresh.length ? ` · ${fresh.length} ticked to make` : ''}${switching ? ` · ${switching} to switch` : ''}` : undefined}
    >
      {message && (
        <div className="border-primary/30 bg-primary/5 text-primary flex items-center gap-2 rounded-lg border px-3 py-2 text-sm" role="status">
          <Check size={15} className="shrink-0" /> {message}
        </div>
      )}
      {!data && !error && (
        <div className="text-muted-foreground flex items-center gap-2 px-1 py-6 text-sm">
          <Loader2 size={15} className="animate-spin" /> Loading its colours, sizes and variants…
        </div>
      )}
      {data?.parent.parentItemId && (
        <div className="form-readout text-sm">This is a variant itself: its colours and sizes are set on its parent.</div>
      )}
      {blocked && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <span>{blockedText(data!.parent.code)}</span>
        </div>
      )}
      {noParams && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-500" />
          <span>
            Its category has no colours or sizes set. Choose them in{' '}
            <Link href="/masters/item-categories" className="text-primary hover:underline">
              Masters → Item Categories
            </Link>
            , and the values in{' '}
            <Link href="/masters/parameters" className="text-primary hover:underline">
              Masters → Parameters
            </Link>
            .
          </span>
        </div>
      )}

      {data && canTick && (
        <Section icon={Palette} title="Colours & sizes">
          <div className="space-y-2">
            <VariantExtend
              unused={shape.unused}
              variants={data.variants}
              extended={shape.shown}
              value={extend}
              readOnly={!mayMake}
              madeWhen="when you press Save"
              onChange={(next) => {
                setMissing(null)
                // A new shape for the grid: cells ticked for the old one no longer fit it.
                setCells({ ...NO_CHANGES, off: cells.off, on: cells.on, ...(Object.keys(next).length ? { extend: next } : {}) })
              }}
            />
            <VariantMatrix
              key={`${loads}-${JSON.stringify(extend)}`}
              parentCode={data.parent.code}
              parameters={used}
              variants={shape.shown}
              value={cells}
              onChange={(next) => {
                setMissing(null)
                setCells(next)
              }}
              readOnly={!mayMake}
              mayAddValues={mayMake}
              madeWhen="when you press Make"
              showHas={false}
            />
            {missing && (
              // Nothing is wrong when every combination is made already: said plainly, not in red (the owner read the red line as an error, 1 Dec 2026).
              <p ref={missingRef} className={`flex items-center gap-1.5 text-xs ${missing === ALL_MADE ? 'text-foreground' : 'text-red-400'}`} role="alert">
                <AlertCircle size={13} className="shrink-0" /> {missing}
              </p>
            )}
          </div>
        </Section>
      )}

      {data && (data.variants.length > 0 || canTick) && (
        <Section
          icon={Boxes}
          title="Its variants"
          actions={
            data.variants.length > 0 ? (
              <span className="text-muted-foreground text-xs">
                {inUse} active{switchedOff > 0 && ` · ${switchedOff} inactive`}
              </span>
            ) : undefined
          }
        >
          <div className="border-border overflow-x-auto rounded-lg border">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Code</th>
                  {usedNow.map((p) => (
                    <th key={p.id}>{p.name}</th>
                  ))}
                  <th className="text-right">On hand</th>
                  <th>Status</th>
                  {(mayEdit || mayDelete) && (
                    <th className="text-right" style={{ width: mayDelete ? 150 : 90 }}>
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.variants.length === 0 && (
                  <tr>
                    <td colSpan={usedNow.length + 3 + (mayEdit || mayDelete ? 1 : 0)} className="text-muted-foreground py-10 text-center">
                      No variants yet. Tick its {usedNow.map((p) => `${p.name.toLowerCase()}s`).join(' and ')} above, then press Make variants.
                    </td>
                  </tr>
                )}
                {data.variants.map((v) => (
                  <tr key={v.id} className={v.isActive ? undefined : 'opacity-50'}>
                    <td className="whitespace-nowrap font-mono text-xs text-teal-400">{v.code}</td>
                    {usedNow.map((p) => (
                      <td key={p.id} className="whitespace-nowrap">
                        {v.values[p.id]?.name ?? <span className="text-muted-foreground">—</span>}
                      </td>
                    ))}
                    <td className="whitespace-nowrap text-right tabular-nums">
                      {v.onHand ? `${v.onHand.toLocaleString('en-IN')}${data.parent.unit ? ` ${data.parent.unit}` : ''}` : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td>
                      <ActiveBadge isActive={v.isActive} />
                    </td>
                    {(mayEdit || mayDelete) && (
                      <td className="whitespace-nowrap text-right">
                        {deleting === v.id ? (
                          <span className="inline-flex items-center gap-1.5 text-xs">
                            Delete for good?
                            <button type="button" className="btn-ghost px-2 py-1 text-xs text-red-400" disabled={busy} onClick={() => void remove(v)}>
                              Yes, delete
                            </button>
                            <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={busy} onClick={() => setDeleting(null)}>
                              No
                            </button>
                          </span>
                        ) : (
                          <>
                        {!mayEdit ? null : v.isActive ? (
                          <button
                            type="button"
                            className="btn-ghost p-1.5 text-red-400"
                            title={`Switch ${v.code} off: no longer offered; its stock and history stay`}
                            aria-label={`Switch ${v.code} off`}
                            disabled={busy}
                            onClick={() => void setActive(v)}
                          >
                            <Ban size={14} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-ghost p-1.5"
                            title={`Switch ${v.code} on again`}
                            aria-label={`Switch ${v.code} on`}
                            disabled={busy}
                            onClick={() => void setActive(v)}
                          >
                            <RotateCcw size={14} />
                          </button>
                        )}
                        {mayDelete && (
                          <button
                            type="button"
                            className="btn-ghost p-1.5 text-red-400"
                            title={`Delete ${v.code} for good — only one never used (no stock, documents or BOMs); a used one can be switched off`}
                            aria-label={`Delete ${v.code}`}
                            disabled={busy}
                            onClick={() => setDeleting(v.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="form-help">
            Each variant is listed in Items with its own code: edit its rate, stock levels or stickers there. Switched off, a variant is no longer offered; its stock and history stay.{mayDelete && ' Delete removes one for good, only while it has never been used.'}
          </p>
        </Section>
      )}
    </FormFrame>
  )
}
