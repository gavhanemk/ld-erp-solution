'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, Boxes, CheckCircle2, ClipboardList, ExternalLink, Package } from 'lucide-react'
import { api, can } from '@/lib/api'
import { cn } from '@/lib/utils'
import { FormFrame } from '@/components/ui/FormFrame'
import { Section } from '@/components/purchase/Section'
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

/** Every piece of the stage is with outside units (a complete outsource's stages, Part 4): their material is theirs. */
const allOut = (st: StageMaterial) => st.inHouse.of === 0 && st.units.length > 0
const unitDone = (u: StageMaterial['units'][number]) => u.readyFor >= u.of && !u.short.length
/** "Sent to X", "Sent to X: enough for 60 of 100 pcs", or "Not sent to X yet". */
const unitWord = (u: StageMaterial['units'][number]) =>
  unitDone(u) ? `Sent to ${u.vendorName}` : u.readyFor > 0 ? `Sent to ${u.vendorName}: enough for ${n(u.readyFor)} of ${pcs(u.of)}` : `Not sent to ${u.vendorName} yet`

/**
 * The stage's line in Production Progress, in a word or two (28 Dec 2026, the owner): Issued, Not issued, Part issued
 * (enough for how many pieces), or Not requested, with the requisition to issue under it; a dash where the stage needs
 * no material. Opens the item-by-item list.
 */
export function MaterialCell({ st, onOpen }: { st: StageMaterial | undefined; onOpen: (st: StageMaterial) => void }) {
  if (!st || st.kind === 'NONE') return <span className="text-muted-foreground">—</span>
  if (st.kind === 'BY_ROLLS') return <span className="text-muted-foreground text-xs">Fabric rolls</span>
  if (allOut(st))
    return (
      <button type="button" className="group text-left" onClick={() => onOpen(st)} data-stage-material={st.name} title={`${st.name}: each item`}>
        {st.units.map((u) => (
          <span key={u.vendorId} className={cn('flex items-center gap-1 text-xs font-medium', unitDone(u) ? 'text-emerald-600' : 'warn-text')}>
            {unitDone(u) ? <CheckCircle2 size={13} className="shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
            <span className="group-hover:underline">{unitWord(u)}</span>
          </span>
        ))}
      </button>
    )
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

/** An item's own word: issued in full, part issued, not issued, or brought by the contractor. */
function itemStatus(i: MaterialItem): { label: string; cls: string } {
  if (i.notNeeded) return { label: 'Not needed on this order', cls: 'badge-neutral' }
  if (!i.mustIssue) return { label: 'Contractor brings', cls: 'badge-neutral' }
  if (i.covers >= i.forPieces && i.used <= i.ready + 1e-6) return { label: 'Issued', cls: 'badge-success' }
  if (i.issued + (i.handedOver ?? 0) > 1e-9) return { label: 'Part issued', cls: 'badge-warning' }
  return { label: 'Not issued', cls: 'badge-danger' }
}

/** A quantity with its unit beside it, the unit quieter. */
function Qty({ v, unit, tone }: { v: number; unit: string | null; tone?: string }) {
  return (
    <span className={tone}>
      {n(v)}
      {unit && (
        <span className="text-muted-foreground text-xs font-normal">
          {' '}
          {unit}
        </span>
      )}
    </span>
  )
}

/** The stage's items, in the purchase windows' table look (28 Dec 2026, the owner). */
function ItemTable({ items, outside }: { items: MaterialItem[]; outside: boolean }) {
  // Returned, given out and handed over only when something was (most orders have none).
  const returned = !outside && items.some((i) => i.returned > 1e-9)
  const givenOut = !outside && items.some((i) => i.givenOut > 1e-9)
  const handed = !outside && items.some((i) => Math.abs(i.handedOver ?? 0) > 1e-9)
  const extra = [returned, givenOut, handed].filter(Boolean).length
  const issuedInFull = items.filter((i) => itemStatus(i).label === 'Issued').length
  const leastCover = items.filter((i) => i.mustIssue).reduce((m, i) => Math.min(m, i.covers), Infinity)
  return (
    <>
    <div className="border-border hidden overflow-x-auto rounded-lg border md:block">
      <table className="sheet-table w-full table-fixed text-sm tabular-nums" style={{ minWidth: 680 + extra * 90 }}>
        <colgroup>
          <col />
          <col className="w-[11%]" />
          <col className="w-[13%]" />
          <col className="w-[12%]" />
          {returned && <col className="w-[10%]" />}
          {givenOut && <col className="w-[10%]" />}
          {handed && <col className="w-[10%]" />}
          <col className="w-[13%]" />
          <col className="w-[12%]" />
          <col className="w-[15%]" />
        </colgroup>
        <thead className="bg-secondary/60 text-muted-foreground text-[11px] uppercase tracking-wide">
          <tr>
            <th className="px-3 py-2.5 text-left font-semibold">Item</th>
            <th className="px-3 py-2.5 text-right font-semibold">Per piece</th>
            <th className="px-3 py-2.5 text-right font-semibold">Needed</th>
            <th className="px-3 py-2.5 text-right font-semibold">{outside ? 'Given' : 'Issued'}</th>
            {returned && <th className="px-3 py-2.5 text-right font-semibold">Returned</th>}
            {givenOut && <th className="px-3 py-2.5 text-right font-semibold">Given out</th>}
            {handed && <th className="px-3 py-2.5 text-right font-semibold">Handed over</th>}
            <th className="px-3 py-2.5 text-right font-semibold">To issue</th>
            <th className="px-3 py-2.5 text-right font-semibold">Enough for</th>
            <th className="px-3 py-2.5 text-left font-semibold">Status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const toIssue = i.mustIssue ? Math.max(0, i.needed - i.ready) : 0
            const st = itemStatus(i)
            const short = i.mustIssue && i.covers < i.forPieces
            return (
              <tr key={i.itemId} className="border-border hover:bg-secondary/20 border-t" data-material-item={i.code}>
                <td className="px-3 py-2.5">
                  <div className="text-foreground truncate font-semibold">{i.name}</div>
                  <div className="text-muted-foreground truncate font-mono text-[11px]">{i.code}</div>
                </td>
                <td className="px-3 py-2.5 text-right">
                  <Qty v={i.perPiece} unit={i.unit} />
                </td>
                <td className="text-foreground px-3 py-2.5 text-right font-medium">
                  <Qty v={i.needed} unit={i.unit} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <Qty v={outside ? i.ready : i.issued} unit={i.unit} />
                </td>
                {returned && <td className="px-3 py-2.5 text-right">{n(i.returned)}</td>}
                {givenOut && <td className="px-3 py-2.5 text-right">{n(i.givenOut)}</td>}
                {handed && <td className="px-3 py-2.5 text-right">{i.handedOver > 0 ? `+${n(i.handedOver)}` : n(i.handedOver)}</td>}
                <td className="px-3 py-2.5 text-right font-medium">
                  {toIssue > 1e-9 ? <Qty v={Math.round(toIssue * 1000) / 1000} unit={i.unit} tone="warn-text" /> : <span className="text-muted-foreground">—</span>}
                </td>
                <td className={cn('px-3 py-2.5 text-right font-semibold', short ? 'warn-text' : 'text-emerald-600')}>{i.mustIssue ? pcs(i.covers) : '—'}</td>
                <td className="px-3 py-2.5">
                  <span className={`badge ${st.cls} whitespace-nowrap`}>{st.label}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-border bg-secondary/40 border-t">
            <td className="text-foreground px-3 py-2 font-semibold" colSpan={4 + extra}>
              {items.length} {items.length === 1 ? 'item' : 'items'}
              <span className="text-muted-foreground font-normal"> · {issuedInFull} issued in full</span>
            </td>
            <td className="text-muted-foreground px-3 py-2 text-right text-xs">Stage ready for</td>
            <td className="text-foreground px-3 py-2 text-right font-semibold">{Number.isFinite(leastCover) ? pcs(leastCover) : '—'}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
    {/* On a phone: a card an item, its figures under it. */}
    <ul className="space-y-2 md:hidden">
      {items.map((i) => {
        const toIssue = i.mustIssue ? Math.max(0, i.needed - i.ready) : 0
        const st = itemStatus(i)
        return (
          <li key={i.itemId} className="border-border rounded-lg border p-3" data-material-card={i.code}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-foreground truncate font-semibold">{i.name}</div>
                <div className="text-muted-foreground font-mono text-[11px] break-words">
                  {i.code} · {n(i.perPiece)}
                  {i.unit ? ` ${i.unit}` : ''} a piece
                </div>
              </div>
              <span className={`badge ${st.cls} shrink-0 whitespace-nowrap`}>{st.label}</span>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-1.5 text-center text-sm tabular-nums">
              {(
                [
                  ['Needed', i.needed, ''],
                  [outside ? 'Given' : 'Issued', outside ? i.ready : i.issued, ''],
                  ['To issue', toIssue, toIssue > 1e-9 ? 'warn-text' : 'text-muted-foreground'],
                ] as const
              ).map(([label, v, tone]) => (
                <div key={label} className="bg-secondary/50 rounded-md px-1 py-1.5">
                  <div className={cn('font-semibold', tone)}>{n(Math.round(v * 1000) / 1000)}</div>
                  <div className="text-muted-foreground text-[10px]">{label}</div>
                </div>
              ))}
              <div className="bg-secondary/50 rounded-md px-1 py-1.5">
                <div className={cn('font-semibold', i.mustIssue && i.covers < i.forPieces ? 'warn-text' : 'text-emerald-600')}>{i.mustIssue ? n(i.covers) : '—'}</div>
                <div className="text-muted-foreground text-[10px]">Enough for</div>
              </div>
            </div>
          </li>
        )
      })}
    </ul>
    </>
  )
}

/** One fact in the summary: a quiet label over its value. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-muted-foreground text-[11px] font-medium uppercase tracking-wide">{label}</p>
      <div className="text-foreground mt-1 truncate text-base font-semibold tabular-nums">{children}</div>
    </div>
  )
}

/**
 * The stage's material, item by item (rebuilt 28 Dec 2026, the owner: "structured professional elegant … as our
 * other modules"): a summary, the items with a status each, one plain note, and the requisition a click away.
 */
export function StageMaterialDialog({ st, onClose }: { st: StageMaterial; onClose: () => void }) {
  const p = st.inHouse
  const mrs = requisitionsOf(p.items)
  const shortMrs = requisitionsOf(p.short)
  const status = statusOf(p)
  const full = status === 'Issued'
  const cls = full ? 'badge-success' : status === 'Part issued' ? 'badge-warning' : 'badge-danger'
  const away = allOut(st)
  const names = st.units.map((u) => u.vendorName).join(', ')
  return (
    <FormFrame
      icon={Package}
      title={`Material · ${st.name}`}
      subtitle={away ? `All ${pcs(Math.max(...st.units.map((u) => u.of)))} made by ${names}` : `For ${pcs(p.of)}${mrs.length ? ` · ${mrs.join(', ')}` : ' · no requisition raised yet'}`}
      width="max-w-5xl"
      sheet
      primaryInHeader={false}
      primary={
        <button type="button" className="btn-primary" onClick={onClose}>
          Done
        </button>
      }
      footer={
        shortMrs[0] ? (
          <a href={`/inventory/requisitions?q=${encodeURIComponent(shortMrs[0])}`} target="_blank" rel="noreferrer" className="btn-secondary">
            <ExternalLink size={15} /> Open {shortMrs[0]}
          </a>
        ) : undefined
      }
      footerNote={
        away
          ? 'Their material goes out on the order’s Job Work Out; what they used is settled on its Job work tab'
          : full
            ? 'Everything is issued'
            : shortMrs.length
              ? 'The store issues it from Material Requisitions'
              : 'Raise a requisition from the order’s Materials'
      }
      onClose={onClose}
    >
      <div data-stage-material-list>
        {!away && (
          <>
            <Section icon={ClipboardList} title="Summary">
              <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
                <Fact label="Pieces at this stage">{n(p.of)}</Fact>
                <Fact label="Material ready for">
                  <span className={full ? 'text-emerald-600' : 'warn-text'}>{pcs(p.readyFor)}</span>
                </Fact>
                <Fact label="Status">
                  <span className={`badge ${cls}`}>{status}</span>
                </Fact>
                <Fact label="Requisition">
                  <span className="font-mono text-sm">{mrs.length ? mrs.join(', ') : '—'}</span>
                </Fact>
              </div>
            </Section>

            <Section icon={Boxes} title="Items">
              <ItemTable items={p.items} outside={false} />
              <div
                className={cn(
                  'mt-3 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm',
                  full ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700' : 'border-amber-500/40 bg-amber-500/10 warn-text',
                )}
              >
                {full ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
                <span>
                  {full ? (
                    <>All of {st.name}&apos;s material is issued for {pcs(p.of)}.</>
                  ) : (
                    <>
                      <strong>
                        {st.name} can record work for {n(p.readyFor)} of {pcs(p.of)}.
                      </strong>{' '}
                      {shortMrs.length ? `The store has not issued ${shortMrs.join(', ')} in full yet.` : 'No requisition is raised for the rest yet.'}
          </>
              )}
            </span>
          </div>
        </Section>
          </>
        )}

        {st.units.map((u) => (
          <Section key={u.vendorId} icon={Boxes} title={`With ${u.vendorName}`}>
            <p className="text-muted-foreground mb-2 text-xs">
              {away ? `${unitWord(u)}.` : `Enough for ${n(u.readyFor)} of ${pcs(u.of)} sent there.`}
            </p>
            <ItemTable items={u.items} outside />
          </Section>
        ))}

        {st.pending.length > 0 && (
          <Section icon={AlertTriangle} title="Worked without material">
            <ul className="space-y-1 text-sm" data-material-pending-list>
              {st.pending.map((x) => (
                <li key={x.id}>
                  <span className="text-foreground font-medium">{x.itemName}</span>: {n(x.shortQty)} short, for {pcs(x.pieces)} —{' '}
                  {x.allowedBy ? `allowed by ${x.allowedBy}: "${x.reason}"` : x.reason}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground mt-1 text-xs">Clears by itself once the store issues the material.</p>
          </Section>
        )}
      </div>
    </FormFrame>
  )
}
