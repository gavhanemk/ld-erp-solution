'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, Ban, Boxes, Check, Layers, Loader2, Palette, Plus, RotateCcw } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
import { ActiveBadge } from '@/components/masters/MasterTable'

/**
 * An item's variants (30 Nov 2026): tick its colours and sizes from the
 * Parameter Master, and one variant is made for each combination, coded
 * from the item and the values' codes (BUT-005/BK-24L) — as RM0186/BK was in
 * the old ERP. Each variant keeps its own stock; the item itself holds none.
 * Values already on variants stay ticked: a variant is switched off, never
 * removed, so its history stays whole.
 *
 * Dressed as the master forms are (1 Dec 2026): the same frame, a panel for
 * the colours and sizes and one for the variants, the variants in the same
 * table the Items list draws, with icon buttons to switch one off or on.
 */

interface Value {
  id: string
  name: string
  code: string
}
interface Parameter {
  id: string
  code: string
  name: string
  values: Value[]
}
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

/** How many new codes the preview line names before it says "and N more". */
export const PREVIEW_CODES = 12

/** A variant's values as one key, in its parameters' order: how freshVariants tells it is made already. */
export const valuesKey = (values: Record<string, { id: string } | undefined>, used: Parameter[]) => used.map((p) => values[p.id]?.id).join('+')

/**
 * Every combination of the values ticked (two colours × three sizes = six)
 * that is not a variant yet, coded as the server codes it (lib/variants
 * makeVariants: FAB-001/BK-24L). Nothing while a parameter has none ticked.
 * The Variants window's "Will make" line, and the item form's (VariantPicker).
 */
export function freshVariants(parentCode: string, used: Parameter[], ticked: Record<string, string[]>, have: Set<string>) {
  const lists = used.map((p) => p.values.filter((v) => (ticked[p.id] ?? []).includes(v.id)).map((v) => ({ p, v }))).filter((l) => l.length)
  if (lists.length !== used.length || !lists.length) return []
  let combos: Array<Array<{ p: Parameter; v: Value }>> = [[]]
  for (const l of lists) combos = combos.flatMap((c) => l.map((x) => [...c, x]))
  return combos
    .filter((c) => !have.has(c.map((x) => x.v.id).join('+')))
    .map((c) => ({ code: `${parentCode}/${c.map((x) => x.v.code).join('-')}`, words: c.map((x) => x.v.name).join(' · ') }))
}

export function ItemVariantsDialog({
  item,
  onClose,
  onSaved,
  onRefused,
}: {
  item: { id: string }
  onClose: () => void
  onSaved: (message: string) => void
  /** Told why variants can't be made (it has stock, orders or open documents), for a screen to show it after the window (Opening Stock). */
  onRefused?: (message: string) => void
}) {
  const [data, setData] = useState<Data | null>(null)
  const [ticked, setTicked] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // What is missing before anything can be made, said beside the ticks rather than at the top.
  const [missing, setMissing] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const missingRef = useRef<HTMLParagraphElement>(null)
  const inFlight = useRef(false)
  const mayMake = can('masters', 'create')
  const mayEdit = can('masters', 'edit')

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ data: Data }>(`/masters/items/${item.id}/variants`)
      setData(r.data)
      // What its variants already carry starts ticked.
      const on: Record<string, string[]> = {}
      for (const v of r.data.variants) for (const [pid, val] of Object.entries(v.values)) on[pid] = [...new Set([...(on[pid] ?? []), val.id])]
      setTicked(on)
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

  // The parameters its variants vary by: once some are made, the same ones; before, every one its category has.
  const used = useMemo(() => {
    if (!data) return []
    if (!data.variants.length) return data.parameters
    return data.parameters.filter((p) => data.variants.some((v) => v.values[p.id]))
  }, [data])
  const locked = useMemo(() => {
    const out = new Set<string>()
    for (const v of data?.variants ?? []) for (const val of Object.values(v.values)) out.add(val.id)
    return out
  }, [data])

  // Every combination ticked, and which of them are new.
  const fresh = useMemo(() => {
    if (!data) return []
    return freshVariants(data.parent.code, used, ticked, new Set(data.variants.map((v) => valuesKey(v.values, used))))
  }, [data, used, ticked])

  const toggle = (pid: string, vid: string) => {
    if (locked.has(vid)) return
    setMissing(null)
    setTicked((t) => {
      const list = t[pid] ?? []
      return { ...t, [pid]: list.includes(vid) ? list.filter((x) => x !== vid) : [...list, vid] }
    })
  }

  const make = async () => {
    // A second press while the first is on its way is let go: each combination is made once.
    if (inFlight.current) return
    if (!fresh.length) {
      // Save stays pressable: what is missing is said beside the ticks, and scrolled to.
      setMissing(used.some((p) => !(ticked[p.id] ?? []).length) ? `Tick at least one ${used.find((p) => !(ticked[p.id] ?? []).length)!.name.toLowerCase()}.` : ALL_MADE)
      requestAnimationFrame(() => missingRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
      return
    }
    inFlight.current = true
    setBusy(true)
    setError(null)
    setMissing(null)
    try {
      const r = await api.post<{ message: string }>(`/masters/items/${item.id}/variants`, { values: ticked })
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

  const blocked = data && !data.variants.length && data.parent.hasOwnStock
  const noParams = data && !data.parameters.length
  const canTick = Boolean(data && !blocked && !noParams && !data.parent.parentItemId)
  const inUse = data?.variants.filter((v) => v.isActive).length ?? 0
  const switchedOff = (data?.variants.length ?? 0) - inUse
  const usedNames = used.map((p) => p.name.toLowerCase())

  const primary =
    mayMake && !blocked && !noParams ? (
      <button type="button" className="btn-primary" disabled={!data} aria-busy={busy} onClick={() => void make()}>
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
        {fresh.length ? `Make ${fresh.length} ${fresh.length === 1 ? 'variant' : 'variants'}` : 'Make variants'}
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
      footerNote={data ? `${data.variants.length} ${data.variants.length === 1 ? 'variant' : 'variants'} so far` : undefined}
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
          <div className="space-y-4">
            {used.map((p) => {
              const count = (ticked[p.id] ?? []).length
              return (
                <div key={p.id}>
                  <div className="mb-1.5 flex items-baseline justify-between gap-3">
                    <p className="text-muted-foreground text-xs font-semibold uppercase tracking-wide">{p.name}</p>
                    <span className={`text-xs tabular-nums ${count ? 'text-foreground' : 'text-muted-foreground'}`}>{count} ticked</span>
                  </div>
                  {p.values.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      No {p.name.toLowerCase()}s yet.{' '}
                      <Link href="/masters/parameters" className="text-primary hover:underline">
                        Add them in Masters → Parameters
                      </Link>
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label={p.name}>
                      {p.values.map((v) => {
                        const on = (ticked[p.id] ?? []).includes(v.id)
                        const fixed = locked.has(v.id)
                        return (
                          <button
                            key={v.id}
                            type="button"
                            aria-pressed={on}
                            disabled={!mayMake || fixed}
                            onClick={() => toggle(p.id, v.id)}
                            title={fixed ? 'Already on variants: switch a variant off below instead' : `${v.name} (${v.code})`}
                            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-sm transition-colors ${
                              on ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/40'
                            } ${fixed ? 'cursor-default' : ''}`}
                          >
                            {on && <Check size={12} className="text-primary" />}
                            {v.name}
                            <span className="text-muted-foreground font-mono text-[10px]">{v.code}</span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}

            <div className="border-border/70 border-t pt-3">
              {fresh.length > 0 ? (
                <p className="form-help mt-0">
                  <span className="text-foreground font-medium">
                    Will make {fresh.length} new:
                  </span>{' '}
                  {fresh.slice(0, PREVIEW_CODES).map((f, i) => (
                    <span key={f.code} title={f.words}>
                      {i > 0 && ', '}
                      <span className="font-mono text-teal-400">{f.code}</span>
                    </span>
                  ))}
                  {fresh.length > PREVIEW_CODES && <> and {fresh.length - PREVIEW_CODES} more</>}
                  . Each gets its own code and stock; the item itself holds none.
                </p>
              ) : (
                <p className="form-help mt-0">
                  {data.variants.length
                    ? `Nothing new to make — tick a ${usedNames.join(' or ')} it doesn’t have yet.`
                    : `Nothing to make yet — tick the ${usedNames.map((n) => `${n}s`).join(' and ')} it comes in.`}
                </p>
              )}
              {missing && (
                // Nothing is wrong when every combination is made already: said plainly, not in red (the owner read the red line as an error, 1 Dec 2026).
                <p ref={missingRef} className={`mt-1.5 flex items-center gap-1.5 text-xs ${missing === ALL_MADE ? 'text-foreground' : 'text-red-400'}`} role="alert">
                  <AlertCircle size={13} className="shrink-0" /> {missing}
                </p>
              )}
              {data.variants.length > 0 && data.parameters.length > used.length && (
                <p className="form-help">
                  Its variants are made by {usedNames.join(' and ')} only, so the others its category has are not offered.
                </p>
              )}
            </div>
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
                  {used.map((p) => (
                    <th key={p.id}>{p.name}</th>
                  ))}
                  <th className="text-right">On hand</th>
                  <th>Status</th>
                  {mayEdit && (
                    <th className="text-right" style={{ width: 90 }}>
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.variants.length === 0 && (
                  <tr>
                    <td colSpan={used.length + 3 + (mayEdit ? 1 : 0)} className="text-muted-foreground py-10 text-center">
                      No variants yet. Tick its {usedNames.map((n) => `${n}s`).join(' and ')} above, then press Make variants.
                    </td>
                  </tr>
                )}
                {data.variants.map((v) => (
                  <tr key={v.id} className={v.isActive ? undefined : 'opacity-50'}>
                    <td className="whitespace-nowrap font-mono text-xs text-teal-400">{v.code}</td>
                    {used.map((p) => (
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
                    {mayEdit && (
                      <td className="whitespace-nowrap text-right">
                        {v.isActive ? (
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
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="form-help">
            Each variant is listed in Items with its own code: edit its rate, stock levels or stickers there. Switched off, a variant is no longer offered; its stock and history stay.
          </p>
        </Section>
      )}
    </FormFrame>
  )
}
