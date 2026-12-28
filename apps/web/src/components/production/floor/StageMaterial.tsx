'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Package } from 'lucide-react'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import type { MaterialItem, MaterialReady, StageMaterial } from './types'

/*
 * Each stage's material (26 Dec 2026, the owner): "Material ready for X of Y pcs", the item with the least cover
 * deciding X; the items short and their requisition; work allowed ahead of it ("Material pending"). Cutting is by
 * rolls; a stage with nothing on the BOM needs no material. Read from GET /production/orders/:id/material.
 */

const n = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const pcs = (v: number) => `${n(v)} ${v === 1 ? 'pc' : 'pcs'}`

/** The order's material, stage by stage; read again whenever `version` changes (a count, or the order as loaded). */
export function useMaterial(moId: string | null | undefined, version: unknown = 0) {
  const [data, setData] = useState<MaterialReady | null>(null)
  useEffect(() => {
    if (!moId) return
    let alive = true
    api
      .get<{ data: MaterialReady }>(`/production/orders/${moId}/material`)
      .then((r) => alive && setData(r.data))
      .catch(() => alive && setData(null))
    return () => {
      alive = false
    }
  }, [moId, version])
  return data
}

/** "Not issued yet on MR-…" — the requisitions to issue for the items short. */
export const requisitionsOf = (items: MaterialItem[]) => [...new Set(items.flatMap((i) => i.mrNumbers))]

/**
 * The stage's line in Production Progress, in a word or two (28 Dec 2026, the owner): Issued, Not issued, Part issued
 * (enough for how many pieces), or Not requested, with the requisition to issue under it; a dash where the stage needs
 * no material. Opens the item-by-item list.
 */
export function MaterialCell({ st, onOpen }: { st: StageMaterial | undefined; onOpen: (st: StageMaterial) => void }) {
  if (!st || st.kind === 'NONE') return <span className="text-muted-foreground">—</span>
  if (st.kind === 'BY_ROLLS') return <span className="text-muted-foreground text-xs">Fabric rolls</span>
  const p = st.inHouse
  const full = p.readyFor >= p.of && !p.short.length
  const mrs = requisitionsOf(p.short)
  const anyIssued = p.items.some((i) => i.mustIssue && i.issued + (i.handedOver ?? 0) > 1e-9)
  const word = full ? 'Issued' : !mrs.length ? 'Not requested' : !anyIssued ? 'Not issued' : `Part issued: enough for ${n(p.readyFor)} of ${pcs(p.of)}`
  return (
    <button type="button" className="group text-left" onClick={() => onOpen(st)} data-stage-material={st.name} title={`${st.name}: each item`}>
      <span className={cn('flex items-center gap-1 text-xs font-medium', full ? 'text-emerald-600' : 'warn-text')}>
        {full ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
        <span className="group-hover:underline">{word}</span>
      </span>
      {!full && mrs.length > 0 && <span className="text-muted-foreground block font-mono text-[11px]">{mrs.join(', ')}</span>}
      {st.units.map((u) => (
        <span key={u.vendorId} className={cn('block text-[11px]', u.readyFor >= u.of && !u.short.length ? 'text-muted-foreground' : 'warn-text')}>
          {u.readyFor >= u.of && !u.short.length ? `With ${u.vendorName}: all given` : `With ${u.vendorName}: enough for ${n(u.readyFor)} of ${pcs(u.of)}`}
        </span>
      ))}
      {st.pending.length > 0 && (
        <span className="badge-warning mt-1 inline-block whitespace-nowrap" data-material-pending>
          Working without material: {pcs(Math.max(...st.pending.map((x) => x.pieces)))}
        </span>
      )}
    </button>
  )
}

/** An item's name, with its code when two items share a name (two buttons). */
const nameIn = (items: MaterialItem[], i: MaterialItem) => (items.filter((x) => x.name === i.name).length > 1 ? `${i.name} ${i.code}` : i.name)

/**
 * The Send window's warning (the owner: sending to a stage with material missing is allowed, with a warning naming
 * the missing items): the stage's material against the pieces there, on the way and in this send. Never stops it.
 */
export function SendMaterialWarning({ st, already, sending }: { st: StageMaterial | undefined; already: number; sending: number }) {
  if (!st || st.kind !== 'CHECKED' || sending <= 0) return null
  const p = st.inHouse
  const bound = already + sending
  if (p.readyFor >= bound) return null
  const ready = Math.max(0, Math.min(sending, p.readyFor - already))
  const missing = p.items
    .filter((i) => i.mustIssue)
    .map((i) => ({ i, pieces: Math.max(0, Math.min(bound, i.forPieces || bound) - i.covers) }))
    .filter((x) => x.pieces > 0)
  const mrs = requisitionsOf(missing.map((x) => x.i))
  return (
    <p className="warn-text flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-send-material>
      <AlertTriangle size={15} className="mt-0.5 shrink-0" />
      <span>
        {st.name}&apos;s material is ready for {n(ready)} of the {pcs(sending)} going there.{' '}
        {mrs.length ? `Not issued yet on ${mrs.join(', ')}: ` : 'Not asked for yet: '}
        {missing.map((x) => `${nameIn(p.items, x.i)} (${n(Math.round(x.i.perPiece * x.pieces * 1000) / 1000)}${x.i.unit ? ` ${x.i.unit}` : ''})`).join(', ')}. You can still send; the work cannot be
        recorded until the material is issued.
      </span>
    </p>
  )
}

function ItemTable({ items, outside }: { items: MaterialItem[]; outside: boolean }) {
  // Shown only when something was handed over between departments (an item's process changed on the order).
  const handed = items.some((i) => Math.abs(i.handedOver ?? 0) > 1e-9)
  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
          <tr>
            <th className="px-3 py-2 text-left font-semibold">Item</th>
            <th className="px-3 py-2 text-right font-semibold">Per pc</th>
            <th className="px-3 py-2 text-right font-semibold">Needed</th>
            <th className="px-3 py-2 text-right font-semibold">{outside ? 'Given' : 'Issued'}</th>
            {!outside && <th className="px-3 py-2 text-right font-semibold">Returned</th>}
            {!outside && <th className="px-3 py-2 text-right font-semibold">Given out</th>}
            {!outside && handed && <th className="px-3 py-2 text-right font-semibold">Handed over</th>}
            <th className="px-3 py-2 text-right font-semibold">Ready</th>
            <th className="px-3 py-2 text-right font-semibold">Covers</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const short = i.mustIssue && (i.covers < i.forPieces || i.used > i.ready + 1e-6)
            const u = i.unit ? ` ${i.unit}` : ''
            return (
              <tr key={i.itemId} className="border-border border-t" data-material-item={i.code}>
                <td className="px-3 py-2">
                  <span className="text-foreground font-medium">{i.name}</span> <span className="text-muted-foreground text-xs">{i.code}</span>
                  {!i.mustIssue && <span className="text-muted-foreground block text-[11px]">Brought by the contractor</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {n(i.perPiece)}
                  {u}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {n(i.needed)}
                  {u}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{outside ? n(i.ready) : n(i.issued)}</td>
                {!outside && <td className="px-3 py-2 text-right tabular-nums">{n(i.returned)}</td>}
                {!outside && <td className="px-3 py-2 text-right tabular-nums">{n(i.givenOut)}</td>}
                {!outside && handed && <td className="px-3 py-2 text-right tabular-nums">{i.handedOver > 0 ? `+${n(i.handedOver)}` : n(i.handedOver)}</td>}
                <td className="px-3 py-2 text-right tabular-nums">{n(i.ready)}</td>
                <td className={cn('px-3 py-2 text-right font-medium tabular-nums', short ? 'warn-text' : 'text-foreground')}>{i.mustIssue ? pcs(i.covers) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** The stage's material, item by item: what is needed for its pieces, issued, returned, given out, ready, covering. */
export function StageMaterialDialog({ st, onClose }: { st: StageMaterial; onClose: () => void }) {
  const p = st.inHouse
  const mrs = requisitionsOf(p.items)
  const shortMrs = requisitionsOf(p.short)
  return (
    <FormFrame
      icon={Package}
      title={`${st.name} — material for ${pcs(p.of)}`}
      subtitle={mrs.length ? mrs.join(', ') : 'No requisition raised for it yet'}
      width="max-w-3xl"
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={onClose}>
          Done
        </button>
      }
      onClose={onClose}
    >
      <div className="space-y-4" data-stage-material-list>
        <ItemTable items={p.items} outside={false} />
        <p className={cn('text-sm', p.readyFor >= p.of && !p.short.length ? 'text-muted-foreground' : 'warn-text font-medium')}>
          Material ready for {n(p.readyFor)} of {pcs(p.of)}
          {p.short.length ? (shortMrs.length ? ` — the store has not issued ${shortMrs.join(', ')} in full yet.` : ' — no requisition is raised for it yet.') : '.'}
        </p>
        {st.units.map((u) => (
          <div key={u.vendorId} className="space-y-2">
            <p className="text-foreground text-sm font-semibold">
              With {u.vendorName}: ready for {n(u.readyFor)} of {pcs(u.of)} sent there
            </p>
            <ItemTable items={u.items} outside />
          </div>
        ))}
        {st.pending.length > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-material-pending-list>
            <p className="warn-text font-semibold">Material pending</p>
            <ul className="mt-1 space-y-0.5">
              {st.pending.map((x) => (
                <li key={x.id}>
                  {x.itemName}: {n(x.shortQty)} short, for {pcs(x.pieces)} —{' '}
                  {x.allowedBy ? `allowed by ${x.allowedBy}: "${x.reason}"` : x.reason}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground mt-1 text-xs">Clears by itself once the store issues the material.</p>
          </div>
        )}
      </div>
    </FormFrame>
  )
}
