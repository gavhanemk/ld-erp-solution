'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Package } from 'lucide-react'
import { api, can } from '@/lib/api'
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

/** Pieces the stage's material still has room for, the item with the least room deciding. Null: not checked. */
export function materialRoom(st: StageMaterial | undefined): number | null {
  if (!st || st.kind !== 'CHECKED') return null
  const items = st.inHouse.items.filter((i) => i.mustIssue)
  if (!items.length) return null
  return Math.max(0, Math.min(...items.map((i) => i.covers - i.workedPieces)))
}

/** The stage's material in a word: Issued, Part issued, Not issued, or Not requested. */
function statusOf(p: StageMaterial['inHouse']) {
  const full = p.readyFor >= p.of && !p.short.length
  const mrs = requisitionsOf(p.short)
  const anyIssued = p.items.some((i) => i.mustIssue && i.issued + (i.handedOver ?? 0) > 1e-9)
  return full ? 'Issued' : !mrs.length ? 'Not requested' : anyIssued ? 'Part issued' : 'Not issued'
}

/**
 * Said before work is recorded or pieces are sent on from hand (28 Dec 2026, the owner: "if material is not issued for
 * that stage then how can user able to record"): what the stage's material allows. Work beyond it is refused; a
 * production manager may go ahead with a reason, kept as Material pending until the store issues it.
 */
export function MaterialGate({
  st,
  pieces,
  reason,
  onReason,
  verb = 'recorded',
}: {
  st: StageMaterial | undefined
  pieces: number
  reason: string
  onReason: (v: string) => void
  verb?: string
}) {
  const room = materialRoom(st)
  if (!st || room == null || pieces <= room) return null
  const mrs = requisitionsOf(st.inHouse.short.length ? st.inHouse.short : st.inHouse.items)
  const manager = can('production', 'approve')
  return (
    <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5" data-material-gate>
      <p className="warn-text flex items-start gap-1.5 text-sm font-semibold">
        <AlertTriangle size={15} className="mt-0.5 shrink-0" />
        {room === 0 ? `${st.name}'s material is not issued yet` : `${st.name}'s material is issued for ${pcs(room)} more`}
        {mrs.length ? ` · ${mrs.join(', ')}` : ' · no requisition raised'}
      </p>
      <p className="text-muted-foreground mt-0.5 pl-[21px] text-xs">
        {room === 0 ? `Work at ${st.name} cannot be ${verb} until the store issues it.` : `Up to ${pcs(room)} can be ${verb}; the rest wait for the store.`}
        {manager ? ' As a production manager you can go ahead with a reason.' : ' Ask the store to issue it, or a production manager to allow it.'}
      </p>
      {manager && (
        <label className="mt-2 block pl-[21px]">
          <span className="form-label">Reason to go ahead without the material</span>
          <input
            className="form-input"
            value={reason}
            maxLength={500}
            placeholder="e.g. Store closed today, trims taken from the counter"
            onChange={(e) => onReason(e.target.value)}
            aria-label="Reason to go ahead without the material"
          />
        </label>
      )}
    </div>
  )
}

function ItemTable({ items, outside }: { items: MaterialItem[]; outside: boolean }) {
  // Returned, given out and handed over only when something was (most orders have none).
  const returned = !outside && items.some((i) => i.returned > 1e-9)
  const givenOut = !outside && items.some((i) => i.givenOut > 1e-9)
  const handed = !outside && items.some((i) => Math.abs(i.handedOver ?? 0) > 1e-9)
  return (
    <div className="border-border overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="bg-secondary text-muted-foreground text-xs uppercase tracking-wide">
          <tr>
            <th className="px-4 py-2.5 text-left font-semibold">Item</th>
            <th className="px-4 py-2.5 text-right font-semibold">Per piece</th>
            <th className="px-4 py-2.5 text-right font-semibold">Needed</th>
            <th className="px-4 py-2.5 text-right font-semibold">{outside ? 'Given' : 'Issued'}</th>
            {returned && <th className="px-4 py-2.5 text-right font-semibold">Returned</th>}
            {givenOut && <th className="px-4 py-2.5 text-right font-semibold">Given out</th>}
            {handed && <th className="px-4 py-2.5 text-right font-semibold">Handed over</th>}
            <th className="px-4 py-2.5 text-right font-semibold">To issue</th>
            <th className="px-4 py-2.5 text-right font-semibold">Enough for</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const u = i.unit ? ` ${i.unit}` : ''
            const short = i.mustIssue && (i.covers < i.forPieces || i.used > i.ready + 1e-6)
            const toIssue = i.mustIssue ? Math.max(0, i.needed - i.ready) : 0
            return (
              <tr key={i.itemId} className="border-border hover:bg-secondary/20 border-t" data-material-item={i.code}>
                <td className="px-4 py-2.5">
                  <div className="text-foreground font-medium">{i.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {i.code}
                    {!i.mustIssue && ' · brought by the contractor'}
                  </div>
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {n(i.perPiece)}
                  {u}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {n(i.needed)}
                  {u}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {n(outside ? i.ready : i.issued)}
                  {u}
                </td>
                {returned && <td className="px-4 py-2.5 text-right tabular-nums">{n(i.returned)}</td>}
                {givenOut && <td className="px-4 py-2.5 text-right tabular-nums">{n(i.givenOut)}</td>}
                {handed && <td className="px-4 py-2.5 text-right tabular-nums">{i.handedOver > 0 ? `+${n(i.handedOver)}` : n(i.handedOver)}</td>}
                <td className={cn('px-4 py-2.5 text-right tabular-nums', toIssue > 1e-9 ? 'warn-text font-medium' : 'text-muted-foreground')}>
                  {i.mustIssue ? (toIssue > 1e-9 ? `${n(Math.round(toIssue * 1000) / 1000)}${u}` : '—') : '—'}
                </td>
                <td className={cn('px-4 py-2.5 text-right font-semibold tabular-nums', short ? 'warn-text' : 'text-emerald-600')}>{i.mustIssue ? pcs(i.covers) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** One figure on the window's strip. */
function Figure({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className="border-border bg-card min-w-0 rounded-lg border px-3.5 py-2.5">
      <p className="text-muted-foreground truncate text-[11px] font-medium uppercase tracking-wide">{label}</p>
      <p className={cn('mt-0.5 truncate text-base font-semibold tabular-nums', tone === 'ok' ? 'text-emerald-600' : tone === 'warn' ? 'warn-text' : 'text-foreground')}>{value}</p>
    </div>
  )
}

/** The stage's material, item by item (rebuilt 28 Dec 2026): a strip of figures, the items, and one plain sentence. */
export function StageMaterialDialog({ st, onClose }: { st: StageMaterial; onClose: () => void }) {
  const p = st.inHouse
  const mrs = requisitionsOf(p.items)
  const shortMrs = requisitionsOf(p.short)
  const status = statusOf(p)
  const full = status === 'Issued'
  return (
    <FormFrame
      icon={Package}
      title={`${st.name} — material`}
      subtitle={`For ${pcs(p.of)} · ${mrs.length ? mrs.join(', ') : 'no requisition raised yet'}`}
      width="max-w-4xl"
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={onClose}>
          Done
        </button>
      }
      onClose={onClose}
    >
      <div className="space-y-4" data-stage-material-list>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Pieces" value={n(p.of)} />
          <Figure label="Material ready for" value={pcs(p.readyFor)} tone={full ? 'ok' : 'warn'} />
          <Figure label="Status" value={status} tone={full ? 'ok' : 'warn'} />
          <Figure label="Requisition" value={mrs.length ? mrs.join(', ') : '—'} />
        </div>
        <ItemTable items={p.items} outside={false} />
        <p className={cn('flex items-start gap-1.5 text-sm', full ? 'text-emerald-600' : 'warn-text')}>
          {full ? <CheckCircle2 size={15} className="mt-0.5 shrink-0" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0" />}
          <span>
            {full
              ? `All of ${st.name}'s material is issued for ${pcs(p.of)}.`
              : `${st.name} can record work for ${n(p.readyFor)} of ${pcs(p.of)}. ${
                  shortMrs.length ? `The store has not issued ${shortMrs.join(', ')} in full yet.` : 'No requisition is raised for the rest yet.'
                }`}
          </span>
        </p>
        {st.units.map((u) => (
          <div key={u.vendorId} className="space-y-2">
            <p className="text-foreground text-sm font-semibold">
              With {u.vendorName}: enough for {n(u.readyFor)} of {pcs(u.of)} sent there
            </p>
            <ItemTable items={u.items} outside />
          </div>
        ))}
        {st.pending.length > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-material-pending-list>
            <p className="warn-text font-semibold">Worked without material</p>
            <ul className="mt-1 space-y-0.5">
              {st.pending.map((x) => (
                <li key={x.id}>
                  {x.itemName}: {n(x.shortQty)} short, for {pcs(x.pieces)} — {x.allowedBy ? `allowed by ${x.allowedBy}: "${x.reason}"` : x.reason}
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
