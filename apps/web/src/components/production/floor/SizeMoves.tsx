'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { bundleTail } from '@ld-erp/shared'
import { StepInput } from '@/components/ui/StepInput'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { pcs } from './types'

/*
 * Changing a size at stitching (26 Dec 2026, the owner's "Simple Receive at Stitching with size change"): a small,
 * separate step used only when needed, the same in the Receive window and in the Send window from stitching. Pieces of
 * a bundle that are another size of the order move into a bundle of that size at the same stage — the user picks
 * which — so no bundle or sticker is made and no bundle holds two sizes. Nothing is saved here: the window saves the
 * changes with its own Receive or Send, in the same go.
 *
 *   38 · 10 pcs  [✓ B001]  15  [ 15 ]
 *                ↳ 10 stay in 38 · 5 moved to B002 (size 40) · Cut in wrong size        Edit · Undo
 *   40 · 30 pcs  [✓ B002]  15  [ 15 ]                                                   Change size
 *                ↳ + 5 from B001 · now 20 pcs
 */

/** The reasons offered, in the floor's words; Other opens a box. */
export const WHY_LIST = ['Buyer asked', 'Cut in wrong size', 'Changed in stitching'] as const
const OTHER = 'Other'

export interface SizeOpt {
  id: string
  code: string
  /** The order's planned pieces of the size, for the size table. */
  qty?: number
}

/** A bundle the pieces may leave: a row of the window with its pieces here. */
export interface MoveFrom {
  rowId: string
  bundleId: string
  code: string
  size: string
  sizeId: string | null
  lot: string | null
  /** Who holds it: the contractor named, when the window knows. */
  holderId: string | null
  /** Pieces that may move: its pieces here less those other changes already take (and pieces it took in). */
  max: number
  /** Its pieces now, without the change being edited. */
  pieces: number
}

/** A bundle the pieces may join: of the new size, at this stage now or coming in on this card. */
export interface JoinOpt {
  bundleId: string
  code: string
  sizeId: string | null
  lot: string | null
  holderId: string | null
  holder: string | null
  /** Its row in the window, when it is one. */
  rowId: string | null
  /** Its pieces now, with the changes so far. */
  pieces: number
}

/** One change waiting for the window's save. */
export interface SizeMove {
  key: string
  fromRowId: string
  fromBundleId: string
  fromCode: string
  fromSize: string
  toSizeId: string
  toSize: string
  intoBundleId: string | null
  intoCode: string | null
  intoRowId: string | null
  /** No bundle of the new size here: a production manager makes one, with its own sticker. */
  newBundle: boolean
  qty: number
  reason: string
}

let seq = 0
const newKey = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`
const sameLot = (a: string | null, b: string | null) => !a || !b || a.toUpperCase().replace(/\s+/g, '') === b.toUpperCase().replace(/\s+/g, '')

/** What the changes so far do to each row and size: out of a row, into a row, its pieces now, a size's pieces now. */
export function moveFigures(moves: SizeMove[], base: (rowId: string) => number, rowsBySize: (size: string) => string[]) {
  const out = (rowId: string) => moves.reduce((s, m) => s + (m.fromRowId === rowId ? m.qty : 0), 0)
  const into = (rowId: string) => moves.reduce((s, m) => s + (m.intoRowId === rowId ? m.qty : 0), 0)
  const now = (rowId: string) => base(rowId) - out(rowId) + into(rowId)
  // A size's pieces after the changes: its rows now, and pieces joining a bundle of it that is not a row here.
  const sizeNow = (size: string) => rowsBySize(size).reduce((s, id) => s + now(id), 0) + moves.reduce((s, m) => s + (!m.intoRowId && m.toSize === size ? m.qty : 0), 0)
  return { out, into, now, sizeNow, moved: moves.reduce((s, m) => s + m.qty, 0) }
}

/** The bundles of a size the pieces of these bundles may join: same work card (the caller's list), fabric lot and holder. */
export function joinFor(from: MoveFrom[], toSizeId: string, all: JoinOpt[]) {
  const first = from[0]
  return all.filter(
    (j) =>
      j.sizeId === toSizeId &&
      !from.some((f) => f.bundleId === j.bundleId) &&
      j.pieces > 0 &&
      sameLot(j.lot, first?.lot ?? null) &&
      !(j.holderId && first?.holderId && j.holderId !== first.holderId),
  )
}

/** Under a bundle: what its changes do — "10 stay in 38 · 5 moved to B002 (size 40)" — and pieces it takes in. */
export function SizeMoveLines({
  rowId,
  size,
  moves,
  now,
  error,
  onEdit,
  onUndo,
  onAnother,
}: {
  rowId: string
  size: string | null
  moves: SizeMove[]
  /** Its pieces now. */
  now: number
  /** What is wrong with it: fewer received than moved. */
  error?: string | null
  onEdit: (m: SizeMove) => void
  onUndo: (m: SizeMove) => void
  /** Pieces left in its size: another change for them (5 to 40 and 3 to 42). */
  onAnother?: () => void
}) {
  const mine = moves.filter((m) => m.fromRowId === rowId)
  const came = moves.filter((m) => m.intoRowId === rowId)
  if (!mine.length && !came.length && !error) return null
  return (
    <div className="space-y-1 text-xs" data-size-lines={rowId}>
      {mine.map((m, i) => (
        <div key={m.key} className="flex flex-wrap items-center gap-x-2 gap-y-1" data-size-move={m.key}>
          <span className="warn-text">
            ↳ {i === 0 ? `${pcs(now)} stay in ${size} · ` : ''}
            {pcs(m.qty)} moved to {m.newBundle ? 'a new bundle' : bundleTail(m.intoCode ?? '')} (size {m.toSize}) · {m.reason}
          </span>
          <span className="ml-auto flex gap-1">
            <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => onEdit(m)}>
              Edit
            </button>
            <button type="button" className="btn-secondary h-7 px-2.5 text-xs" onClick={() => onUndo(m)}>
              Undo
            </button>
          </span>
        </div>
      ))}
      {mine.length > 0 && onAnother && now > 0 && (
        <button type="button" className="text-primary text-xs hover:underline" onClick={onAnother}>
          + Another size for the {pcs(now)} left
        </button>
      )}
      {came.length > 0 && (
        <div className="text-primary">
          ↳ {came.map((m) => `+ ${pcs(m.qty)} from ${bundleTail(m.fromCode)}`).join(' · ')} · now {pcs(now)} pcs
        </div>
      )}
      {error && (
        <div className="text-destructive font-medium" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}

/**
 * The small panel, under the bundle (or the size) it was opened for: how many pieces, the new size, the bundle they
 * join, and why — with what it will do said in words, live. "Save size change" hands the changes to the window.
 */
export function SizeChangePanel({
  from,
  sizes,
  join,
  editing,
  mayMake,
  onSave,
  onCancel,
}: {
  /** One bundle, or (opened on a size) every bundle of that size with pieces here. */
  from: MoveFrom[]
  sizes: SizeOpt[]
  /** Bundles the pieces may join, by new size. */
  join: (toSizeId: string) => JoinOpt[]
  /** The change being edited. */
  editing?: SizeMove | null
  /** A production manager: may make a new bundle when none of the size is here. */
  mayMake: boolean
  onSave: (moves: Array<Omit<SizeMove, 'key'> & { key?: string }>) => void
  onCancel: () => void
}) {
  const one = from.length === 1
  const size = from[0]?.size ?? ''
  const [qty, setQty] = useState<Record<string, string>>(() => (editing ? { [editing.fromRowId]: String(editing.qty) } : {}))
  const [toSizeId, setToSizeId] = useState(editing?.toSizeId ?? '')
  const [intoId, setIntoId] = useState(editing?.intoBundleId ?? '')
  const [newBundle, setNewBundle] = useState(editing?.newBundle ?? false)
  const knownWhy = editing && (WHY_LIST as readonly string[]).includes(editing.reason)
  const [why, setWhy] = useState(editing ? (knownWhy ? editing.reason : OTHER) : '')
  const [other, setOther] = useState(editing && !knownWhy ? editing.reason : '')
  const [tried, setTried] = useState(false)
  const firstBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    firstBox.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
  }, [])

  const offered = sizes.filter((z) => z.code !== size)
  const toSize = sizes.find((z) => z.id === toSizeId)?.code ?? ''
  const options = toSizeId ? join(toSizeId) : []
  // Only one bundle of the new size to join: chosen for the user.
  useEffect(() => {
    if (!toSizeId) return
    const list = join(toSizeId)
    if (editing && editing.toSizeId === toSizeId) return
    setNewBundle(false)
    setIntoId(list.length === 1 ? list[0].bundleId : '')
    // Only when the new size changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toSizeId])
  const into = options.find((o) => o.bundleId === intoId) ?? null

  const n = (rowId: string) => Number(qty[rowId]) || 0
  const total = from.reduce((s, f) => s + n(f.rowId), 0)
  const over = from.find((f) => n(f.rowId) > f.max)
  const reason = why === OTHER ? other.trim() : why
  const problems = {
    qty: over ? `${pcs(n(over.rowId))} is more than the ${pcs(over.max)} pcs in ${bundleTail(over.code)}.` : total <= 0 ? 'Enter how many pieces.' : null,
    size: !toSizeId ? 'Pick the new size.' : null,
    into: !toSizeId ? null : newBundle ? null : !options.length ? `No size ${toSize} bundle is here to join.` : !into ? 'Pick the bundle they join.' : null,
    why: !why ? 'Pick why.' : why === OTHER && other.trim().length < 5 ? 'Say why, in a few words.' : null,
  }
  const blocked = Object.values(problems).some(Boolean)

  const save = () => {
    if (blocked) return setTried(true)
    onSave(
      from
        .filter((f) => n(f.rowId) > 0)
        .map((f) => ({
          key: one && editing ? editing.key : undefined,
          fromRowId: f.rowId,
          fromBundleId: f.bundleId,
          fromCode: f.code,
          fromSize: f.size,
          toSizeId,
          toSize,
          intoBundleId: newBundle ? null : (into?.bundleId ?? null),
          intoCode: newBundle ? null : (into?.code ?? null),
          intoRowId: newBundle ? null : (into?.rowId ?? null),
          newBundle,
          qty: n(f.rowId),
          reason,
        })),
    )
  }

  // What it will do, in words, as the boxes are filled.
  const fromWords = one ? `${bundleTail(from[0].code)} (size ${size})` : `${from.filter((f) => n(f.rowId) > 0).map((f) => bundleTail(f.code)).join(', ') || 'these bundles'} (size ${size})`
  const intoWords = newBundle ? `a new bundle (size ${toSize})` : into ? `${bundleTail(into.code)} (size ${toSize})` : null
  const result =
    total > 0 && toSizeId && intoWords
      ? [
          `${pcs(total)} pcs move from ${fromWords} to ${intoWords}.${one ? ` ${bundleTail(from[0].code)} will have ${pcs(Math.max(0, from[0].pieces - total))} pcs` : ''}${
            into ? `${one ? ',' : ''} ${bundleTail(into.code)} will have ${pcs(into.pieces + total)} pcs.` : one ? '.' : ''
          }`,
          `Against the order: size ${size} will be ${pcs(total)} less, size ${toSize} will be ${pcs(total)} more.`,
        ]
      : null
  const err = (text: string | null) => (tried && text ? <span className="text-destructive mt-1 block text-[11px] font-medium">{text}</span> : null)

  return (
    <div className="border-border bg-secondary/60 mt-1 space-y-3 rounded-lg border p-3 text-sm" data-size-panel role="group" aria-label="Change size">
      <p className="text-foreground font-semibold">{one ? `Change size of ${bundleTail(from[0].code)} (now size ${size})` : `Change size of size ${size} bundles`}</p>

      {/* 1. How many pieces? */}
      <div ref={firstBox} className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span className="text-muted-foreground w-36 pt-1.5">How many pieces?</span>
        <div className="flex flex-wrap gap-3">
          {from.map((f) => (
            <label key={f.rowId} className="flex items-center gap-1.5">
              {!one && <span className="text-foreground w-12 font-medium">{bundleTail(f.code)}</span>}
              <StepInput
                wheel={false}
                className={`form-input h-9 w-20 text-right tabular-nums ${tried && problems.qty && (n(f.rowId) > f.max || total <= 0) ? 'border-destructive' : ''}`}
                value={qty[f.rowId] ?? ''}
                onValueChange={(v) => setQty((x) => ({ ...x, [f.rowId]: v }))}
                aria-label={`Pieces of ${bundleTail(f.code)} that change size`}
                aria-invalid={(tried && !!problems.qty) || undefined}
              />
              <span className="text-muted-foreground text-xs">of {pcs(f.max)}</span>
            </label>
          ))}
        </div>
        <div className="basis-full">{err(problems.qty)}</div>
      </div>

      {/* 2. New size: the order's sizes, not the present one. */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span className="text-muted-foreground w-36 pt-1.5">New size</span>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="New size">
          {offered.map((z) => (
            <button
              key={z.id}
              type="button"
              role="radio"
              aria-checked={toSizeId === z.id}
              onClick={() => setToSizeId(z.id)}
              className={`h-9 min-w-12 rounded-md border px-3 text-sm font-medium ${toSizeId === z.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'}`}
            >
              {z.code}
            </button>
          ))}
        </div>
        <div className="basis-full">{err(problems.size)}</div>
      </div>

      {/* 3. Which bundle do they join? */}
      {toSizeId && (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <span className="text-muted-foreground w-36 pt-1.5">Which bundle do they join?</span>
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Bundle they join">
            {options.map((o) => (
              <button
                key={o.bundleId}
                type="button"
                role="radio"
                aria-checked={!newBundle && intoId === o.bundleId}
                onClick={() => {
                  setNewBundle(false)
                  setIntoId(o.bundleId)
                }}
                className={`h-9 rounded-md border px-3 text-sm font-medium tabular-nums ${!newBundle && intoId === o.bundleId ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'}`}
                title={o.holder ? `With ${o.holder}` : undefined}
              >
                {bundleTail(o.code)} · {pcs(o.pieces)}
              </button>
            ))}
            {!options.length && <span className={newBundle ? 'text-muted-foreground text-xs' : 'warn-text text-xs font-medium'}>No size {toSize} bundle is here to join.</span>}
            {!options.length && mayMake && (
              <button
                type="button"
                role="radio"
                aria-checked={newBundle}
                onClick={() => setNewBundle((v) => !v)}
                className={`h-9 rounded-md border px-3 text-xs font-medium ${newBundle ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/60'}`}
                title="A new bundle with its own sticker, made by a production manager"
              >
                Make a new bundle
              </button>
            )}
          </div>
          <div className="basis-full">{err(problems.into)}</div>
        </div>
      )}

      {/* 4. Why? */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <span className="text-muted-foreground w-36 pt-1.5">Why?</span>
        <div className="min-w-48 flex-1 space-y-1.5">
          <SmartSelect className={`form-input ${tried && problems.why && !why ? 'border-destructive' : ''}`} value={why} onChange={(e) => setWhy(e.target.value)} aria-label="Why the size changes">
            <option value="">Select</option>
            {WHY_LIST.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
            <option value={OTHER}>Other</option>
          </SmartSelect>
          {why === OTHER && (
            <input className={`form-input ${tried && problems.why ? 'border-destructive' : ''}`} value={other} maxLength={500} placeholder="Say why" onChange={(e) => setOther(e.target.value)} aria-label="Why, in words" />
          )}
          {err(problems.why)}
        </div>
      </div>

      {result && (
        <div className="text-primary space-y-0.5 text-xs font-medium" aria-live="polite" data-size-result>
          {result.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary h-9" onClick={save}>
          Save size change
        </button>
        <button type="button" className="btn-secondary h-9" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/** The window's changes: kept until its Receive or Send, with what each needs to save and undo. */
export function useSizeMoves() {
  const [moves, setMoves] = useState<SizeMove[]>([])
  /** The panel open: on a row, on a size, or for a change being edited. */
  const [open, setOpen] = useState<{ rowId?: string; size?: string; editing?: SizeMove } | null>(null)
  const save = (list: Array<Omit<SizeMove, 'key'> & { key?: string }>) => {
    setMoves((all) => {
      const keep = all.filter((m) => !list.some((x) => x.key && x.key === m.key))
      return [...keep, ...list.map((x) => ({ ...x, key: x.key ?? newKey() }))]
    })
    setOpen(null)
  }
  const undo = (m: SizeMove) => setMoves((all) => all.filter((x) => x.key !== m.key))
  return useMemo(() => ({ moves, open, setOpen, save, undo, clear: () => setMoves([]) }), [moves, open])
}

/** The size table, closed until asked for: each size as cut, now, on the order, and the difference. */
export function SizeTable({ rows }: { rows: Array<{ code: string; cut: number; now: number; order: number | null }> }) {
  const sign = (v: number) => (v > 0 ? `+${pcs(v)}` : v < 0 ? `−${pcs(-v)}` : '—')
  const sum = (k: 'cut' | 'now') => rows.reduce((s, r) => s + r[k], 0)
  return (
    <div className="border-border bg-card overflow-x-auto rounded-lg border" data-size-table>
      <table className="w-full text-xs tabular-nums" aria-label="Sizes">
        <thead>
          <tr className="bg-secondary">
            <th className="text-muted-foreground px-2.5 py-1.5 text-left font-medium">Size</th>
            {rows.map((r) => (
              <th key={r.code} className="px-2.5 py-1.5 text-right font-semibold">
                {r.code}
              </th>
            ))}
            <th className="px-2.5 py-1.5 text-right font-semibold">Total</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-border border-t">
            <td className="text-muted-foreground px-2.5 py-1">Cut</td>
            {rows.map((r) => (
              <td key={r.code} className="px-2.5 py-1 text-right">
                {pcs(r.cut)}
              </td>
            ))}
            <td className="px-2.5 py-1 text-right">{pcs(sum('cut'))}</td>
          </tr>
          <tr className="border-border border-t">
            <td className="text-foreground px-2.5 py-1 font-medium">Now</td>
            {rows.map((r) => (
              <td key={r.code} className="text-foreground px-2.5 py-1 text-right font-semibold">
                {pcs(r.now)}
              </td>
            ))}
            <td className="text-foreground px-2.5 py-1 text-right font-semibold">{pcs(sum('now'))}</td>
          </tr>
          <tr className="border-border border-t">
            <td className="text-muted-foreground px-2.5 py-1">Order</td>
            {rows.map((r) => (
              <td key={r.code} className="text-muted-foreground px-2.5 py-1 text-right">
                {r.order != null ? pcs(r.order) : '—'}
              </td>
            ))}
            <td className="text-muted-foreground px-2.5 py-1 text-right">{pcs(rows.reduce((s, r) => s + (r.order ?? 0), 0))}</td>
          </tr>
          <tr className="border-border border-t">
            <td className="text-muted-foreground px-2.5 py-1">Difference</td>
            {rows.map((r) => (
              <td key={r.code} className={`px-2.5 py-1 text-right ${r.now > r.cut ? 'text-emerald-600' : r.now < r.cut ? 'warn-text' : 'text-muted-foreground'}`}>
                {sign(r.now - r.cut)}
              </td>
            ))}
            <td className="text-muted-foreground px-2.5 py-1 text-right">—</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
