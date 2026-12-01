'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { AlertCircle, Check, Layers } from 'lucide-react'
import { api, ApiError, can } from '@/lib/api'
import { FormFrame } from '@/components/ui/FormFrame'

/**
 * An item's variants (30 Nov 2026): tick its colours and sizes from the
 * Parameter Master, and one variant is made for each combination, coded
 * from the item and the values' codes (BUT-005/BK-24L) — as RM0186/BK was in
 * the old ERP. Each variant keeps its own stock; the item itself holds none.
 * Values already on variants stay ticked: a variant is switched off, never
 * removed, so its history stays whole.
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
  const [message, setMessage] = useState<string | null>(null)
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
    const lists = used
      .map((p) => p.values.filter((v) => (ticked[p.id] ?? []).includes(v.id)).map((v) => ({ p, v })))
      .filter((l) => l.length)
    if (lists.length !== used.length || !lists.length) return []
    let combos: Array<Array<{ p: Parameter; v: Value }>> = [[]]
    for (const l of lists) combos = combos.flatMap((c) => l.map((x) => [...c, x]))
    const have = new Set(data.variants.map((v) => used.map((p) => v.values[p.id]?.id).join('+')))
    return combos
      .filter((c) => !have.has(c.map((x) => x.v.id).join('+')))
      .map((c) => ({ code: `${data.parent.code}/${c.map((x) => x.v.code).join('-')}`, words: c.map((x) => x.v.name).join(' · ') }))
  }, [data, used, ticked])

  const toggle = (pid: string, vid: string) => {
    if (locked.has(vid)) return
    setTicked((t) => {
      const list = t[pid] ?? []
      return { ...t, [pid]: list.includes(vid) ? list.filter((x) => x !== vid) : [...list, vid] }
    })
  }

  const make = async () => {
    if (!fresh.length) {
      setError(used.some((p) => !(ticked[p.id] ?? []).length) ? `Tick at least one ${used.find((p) => !(ticked[p.id] ?? []).length)!.name.toLowerCase()}.` : 'Every combination ticked is already a variant.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await api.post<{ message: string }>(`/masters/items/${item.id}/variants`, { values: ticked })
      setMessage(r.message)
      onSaved(r.message)
      await load()
    } catch (err) {
      const said = err instanceof ApiError ? err.message : 'The variants could not be made.'
      setError(said)
      onRefused?.(said)
    } finally {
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

  return (
    <FormFrame
      icon={Layers}
      title={data ? `Variants — ${data.parent.name}` : 'Variants'}
      subtitle={data ? `${data.parent.code} · one variant for each colour and size, each with its own code and stock` : undefined}
      width="max-w-4xl"
      busy={busy}
      error={error}
      onClose={onClose}
      primary={
        mayMake && !blocked && !noParams ? (
          <button type="button" className="btn-primary" disabled={busy || !data} onClick={() => void make()}>
            {fresh.length ? `Make ${fresh.length} ${fresh.length === 1 ? 'variant' : 'variants'}` : 'Make variants'}
          </button>
        ) : (
          <button type="button" className="btn-primary" onClick={onClose}>
            Close
          </button>
        )
      }
      footer={
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Close
        </button>
      }
      footerNote={data ? `${data.variants.length} ${data.variants.length === 1 ? 'variant' : 'variants'} so far` : undefined}
    >
      <div className="space-y-5 p-5">
        {message && (
          <div className="border-primary/30 bg-primary/5 text-primary flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
            <Check size={15} className="shrink-0" /> {message}
          </div>
        )}
        {!data && !error && <p className="text-muted-foreground text-sm">Loading…</p>}
        {data?.parent.parentItemId && (
          <p className="text-sm">This is a variant itself: its colours and sizes are set on its parent.</p>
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

        {data && !blocked && !noParams && !data.parent.parentItemId && (
          <section className="space-y-4">
            {used.map((p) => (
              <div key={p.id}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3">
                  <h3 className="text-foreground text-sm font-semibold">{p.name}</h3>
                  <span className="text-muted-foreground text-xs">
                    {(ticked[p.id] ?? []).length} ticked
                    {p.values.length === 0 && (
                      <>
                        {' '}· none in the master yet —{' '}
                        <Link href="/masters/parameters" className="text-primary hover:underline">
                          add some
                        </Link>
                      </>
                    )}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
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
              </div>
            ))}
            {data.variants.length > 0 && data.parameters.length > used.length && (
              <p className="text-muted-foreground text-xs">
                Its variants are made by {used.map((p) => p.name.toLowerCase()).join(' and ')} only, so the others its category has are not offered.
              </p>
            )}
            <div className="border-border bg-secondary/30 rounded-lg border p-3">
              <p className="text-foreground text-sm font-medium">
                {fresh.length ? `${fresh.length} new ${fresh.length === 1 ? 'variant' : 'variants'} to make` : 'Nothing new to make yet'}
              </p>
              {fresh.length > 0 && (
                <div className="mt-2 flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                  {fresh.map((f) => (
                    <span key={f.code} className="bg-card border-border rounded border px-1.5 py-0.5 text-xs" title={f.words}>
                      <span className="font-mono text-teal-400">{f.code}</span> <span className="text-muted-foreground">{f.words}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {data && data.variants.length > 0 && (
          <section>
            <h3 className="text-foreground mb-2 text-sm font-semibold">Its variants</h3>
            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="data-table w-full">
                <thead>
                  <tr>
                    <th className="text-left">Code</th>
                    {used.map((p) => (
                      <th key={p.id} className="text-left">
                        {p.name}
                      </th>
                    ))}
                    <th className="text-right">On hand</th>
                    <th className="text-left">Status</th>
                    <th className="text-right" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {data.variants.map((v) => (
                    <tr key={v.id} className={v.isActive ? undefined : 'opacity-60'}>
                      <td className="font-mono text-xs whitespace-nowrap text-teal-400">{v.code}</td>
                      {used.map((p) => (
                        <td key={p.id}>{v.values[p.id]?.name ?? '—'}</td>
                      ))}
                      <td className="text-right tabular-nums">
                        {v.onHand ? `${v.onHand.toLocaleString('en-IN')}${data.parent.unit ? ` ${data.parent.unit}` : ''}` : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td>{v.isActive ? <span className="badge-success">In use</span> : <span className="badge-neutral">Switched off</span>}</td>
                      <td className="text-right">
                        {mayEdit && (
                          <button type="button" className="btn-ghost h-8 px-2 text-xs" disabled={busy} onClick={() => void setActive(v)}>
                            {v.isActive ? 'Switch off' : 'Switch on'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-muted-foreground mt-2 text-xs">
              Each variant is listed in Items with its own code: edit its rate, stock levels or stickers there. Switched off, a variant is no longer offered; its stock and history stay.
            </p>
          </section>
        )}
      </div>
    </FormFrame>
  )
}
