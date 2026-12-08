'use client'

import { useRef, type KeyboardEvent } from 'react'
import { StepInput } from '@/components/ui/StepInput'

/*
 * Lot Configuration of one Job Work In line (5 Dec 2026, at the owner's word):
 * what the material came packed in — a unit from Masters → Units of Measure,
 * Roll, Box, Packet, Set — and what each package actually holds, in the item's
 * own unit. No package size is assumed: 40 rolls may hold 40 lengths.
 *
 * Since 8 Dec 2026 typed on the line itself, at the owner's word: the number
 * of packages and what they came in beside its quantities, and a box per
 * package for what it holds right under it (InlineRolls). The packages add up
 * to what was received: checked when the receipt is handed over for QC; a
 * draft may be half done.
 *
 * The key is the server's, never typed: the material's lot, under the
 * receipt's (JWLOT-2627-00001-02), and the package's number in it (-01).
 * Given on the first save, kept through
 * every save after, the hand-over, QC, approval and Cancel & correct. A
 * package taken off never gives its key to another; one added gets the next.
 */

/** The most packages one line takes, as the server keeps it. */
export const MAX_PACKS = 500

/** One package of the line. */
export interface LotRoll {
  /** For React only. */
  key: string
  meters: string
  /** Its number in the lot and its key, as the server gave them; empty until saved. */
  rollNo: number | null
  rollKey: string
  /** An old roll list's customer barcode, design and lot ride along with their roll. */
  barcode: string
  designNo: string
  lotNo: string
}

export interface LotDraft {
  /** Empty until one is picked: the item's usual package is offered meanwhile. */
  packUomId: string
  /** The line's lot, as the server gave it; empty until saved. */
  lotNumber: string
  rolls: LotRoll[]
}

/** A unit of Masters → Units of Measure. */
interface Unit {
  id: string
  name: string
  symbol: string
}

let seq = 0
export const emptyRoll = (meters = ''): LotRoll => ({ key: `r${++seq}`, meters, rollNo: null, rollKey: '', barcode: '', designNo: '', lotNo: '' })
export const emptyLot = (): LotDraft => ({ packUomId: '', lotNumber: '', rolls: [] })

/** A saved line's packages, with their keys. */
export function lotFromSaved(
  packUomId: string | null | undefined,
  lotNumber: string | null | undefined,
  rolls: Array<{ meters: string | number | null; rollNo?: number | null; rollKey?: string | null; barcode: string | null; designNo: string | null; lotNo: string | null }>,
): LotDraft {
  return {
    packUomId: packUomId ?? '',
    lotNumber: lotNumber ?? '',
    rolls: rolls.map((r) => ({
      ...emptyRoll(r.meters == null ? '' : String(Number(r.meters))),
      rollNo: r.rollNo ?? null,
      rollKey: r.rollKey ?? '',
      barcode: r.barcode ?? '',
      designNo: r.designNo ?? '',
      lotNo: r.lotNo ?? '',
    })),
  }
}

/**
 * The same packages without the lot and keys they were given: for a line
 * moved to another item, whose lot is that item's own.
 */
export const unkeyed = (lot: LotDraft): LotDraft => ({ ...lot, lotNumber: '', rolls: lot.rolls.map((r) => ({ ...r, rollNo: null, rollKey: '' })) })

/** The packages as they are saved: one each. */
export const packsOf = (lot: LotDraft): LotRoll[] => lot.rolls

const num = (v: string) => Number(v) || 0
const round3 = (n: number) => Math.round(n * 1000) / 1000
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })

/** How many packages, what they hold together, and how many still say nothing. */
export function lotSummary(lot: LotDraft) {
  const packs = packsOf(lot)
  return {
    count: packs.length,
    total: round3(packs.reduce((s, p) => s + num(p.meters), 0)),
    blank: packs.filter((p) => !(num(p.meters) > 0)).length,
  }
}

/** "roll" / "rolls", "box" / "boxes": a package unit's name in a sentence. */
export function packWord(name: string | undefined, n: number) {
  const w = (name ?? '').trim().toLowerCase() || 'package'
  if (n === 1) return w
  return /(s|x|z|ch|sh)$/.test(w) ? `${w}es` : `${w}s`
}

/**
 * What still stops the line being handed over for QC, or null. `forHandOver`
 * false (a draft): only what the server refuses on any save.
 */
export function lotProblem(lot: LotDraft, packUom: Unit | undefined, received: number, unit: string, forHandOver: boolean): string | null {
  const s = lotSummary(lot)
  if (s.count > MAX_PACKS) return `at most ${MAX_PACKS} packages go on one line; put the rest on another receipt`
  if (!forHandOver) return null
  if (!packUom) return 'say what it came packed in (rolls, boxes, packets)'
  const words = packWord(packUom.name, 2)
  if (s.count === 0) return `say how many ${words} came and what each holds`
  if (s.blank) return `${s.blank} of the ${s.count} ${words} ${s.blank === 1 ? 'has' : 'have'} no quantity yet`
  if (Math.abs(s.total - received) > 0.0005) {
    return `the ${words} hold ${fmt(s.total)} ${unit}, but ${fmt(received)} ${unit} was received — make the two agree`.replace(/ {2,}/g, ' ')
  }
  return null
}

/**
 * `total` shared out over `n` packages, to `places` after the point: the
 * same in each, and what does not divide given a smallest step more to the
 * first ones, so they add up to it exactly (250 over 3 whole: 84, 83, 83).
 */
export function splitEvenly(total: number, n: number, places: number): string[] {
  if (n <= 0) return []
  const unit = 10 ** places
  const all = Math.round(total * unit)
  const base = Math.floor(all / n)
  const extra = all - base * n
  return Array.from({ length: n }, (_, i) => String((base + (i < extra ? 1 : 0)) / unit))
}

/** The number of packages typed: added empty at the end, or taken off the end. */
export function resizeRolls(lot: LotDraft, n: number): LotRoll[] {
  const to = Math.max(0, Math.min(Math.floor(n), MAX_PACKS))
  return to > lot.rolls.length ? [...lot.rolls, ...Array.from({ length: to - lot.rolls.length }, () => emptyRoll())] : lot.rolls.slice(0, to)
}

/**
 * A line's packages, right under it in Item Details (8 Dec 2026, the owner:
 * "user first adds challan and received qty, then how many rolls came, then
 * each roll's qty, and all must match the received qty"). The number of rolls
 * and what they came in are typed on the line itself; here is a box per roll
 * for what it holds, with the running total against what was received and
 * Split evenly. The rules are Lot Configuration's own (lotProblem): checked
 * when the receipt is handed over for QC; a draft may be half done. Each
 * roll's key is the server's, given on the first save, shown on it then.
 */
export function InlineRolls({
  no,
  unit,
  places,
  received,
  packName,
  lot,
  onChange,
}: {
  /** The line's number on the screen: 3, or 3.2 for a colour row. */
  no: string
  /** The item's own unit, that every quantity here is in. */
  unit: string
  /** How many places after the point its quantities take. */
  places: number
  received: number
  /** What it came packed in: "Roll", "Box". */
  packName: string | undefined
  lot: LotDraft
  onChange: (patch: Partial<LotDraft>) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const one = packWord(packName, 1)
  const many = packWord(packName, 2)
  const Cap = one.charAt(0).toUpperCase() + one.slice(1)
  /** R for Roll, B for Box: the package's mark beside its number. */
  const mark = (packName ?? 'P').trim().charAt(0).toUpperCase() || 'P'
  const s = lotSummary(lot)
  const remaining = round3(received - s.total)
  const n = lot.rolls.length

  const setQty = (k: number, meters: string) => onChange({ rolls: lot.rolls.map((r, i) => (i === k ? { ...r, meters } : r)) })
  const split = () => {
    const each = splitEvenly(received, n, places)
    onChange({ rolls: lot.rolls.map((r, i) => ({ ...r, meters: each[i] })) })
  }
  /** Enter moves to the next roll, as in a sheet, and never sends the form. */
  const nextOnEnter = (k: number) => (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    boxRef.current?.querySelector<HTMLInputElement>(`input[data-roll="${k + 1}"]`)?.focus()
  }

  const status =
    s.blank > 0 ? (
      <span className="text-amber-600 dark:text-amber-400">
        {s.blank} {packWord(packName, s.blank)} without a quantity
      </span>
    ) : remaining === 0 ? (
      <span className="font-medium text-emerald-600 dark:text-emerald-400">Matches received ✓</span>
    ) : remaining > 0 ? (
      <span className="text-amber-600 dark:text-amber-400">
        {fmt(remaining)} {unit} still to put in {many}
      </span>
    ) : (
      <span className="text-red-500">
        {fmt(-remaining)} {unit} more than received
      </span>
    )

  return (
    <div ref={boxRef} className="border-border bg-card rounded-lg border px-3 py-2.5">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="text-foreground font-semibold">
          {n} {packWord(packName, n)} · {Cap} quantities
        </span>
        {lot.lotNumber && (
          <span className="text-muted-foreground">
            Lot <span className="text-foreground font-mono">{lot.lotNumber}</span>
          </span>
        )}
        <span className="text-muted-foreground tabular-nums">
          In {many} <span className="text-foreground font-semibold">{fmt(s.total)}</span> of {fmt(received)} {unit} received
        </span>
        {status}
        <button
          type="button"
          className="btn-secondary ml-auto h-7 px-2.5 py-0 text-xs"
          disabled={!n || !(received > 0)}
          onClick={split}
          title={`Shares ${fmt(received)} ${unit} over the ${n} ${packWord(packName, n)}; what does not divide goes to the first ones`}
        >
          Split received evenly
        </button>
      </div>
      <div className="grid gap-x-3 gap-y-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
        {lot.rolls.map((r, k) => (
          <label key={r.key} className="flex min-w-0 items-center gap-1.5" title={r.rollKey ? `Key ${r.rollKey}` : `Its key is given when the receipt is saved`}>
            <span className="text-muted-foreground w-9 shrink-0 font-mono text-[11px] tabular-nums">
              {mark}-{String(k + 1).padStart(2, '0')}
            </span>
            <StepInput
              decimals={places > 0}
              data-roll={k}
              className="form-input h-8 min-w-0 flex-1 px-2 py-0 text-right text-[13px] tabular-nums"
              value={r.meters}
              onValueChange={(v) => setQty(k, v)}
              onKeyDown={nextOnEnter(k)}
              placeholder={unit || '0'}
              aria-label={`${Cap} ${k + 1}, ${unit || 'quantity'}, line ${no}`}
            />
          </label>
        ))}
      </div>
    </div>
  )
}
