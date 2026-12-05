'use client'

import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'

/*
 * Lot Configuration of one Job Work In line (5 Dec 2026, at the owner's word):
 * what the material came packed in — a unit from Masters → Units of Measure,
 * Roll, Box, Packet, Set — and what each package actually holds, in the item's
 * own unit. No package size is assumed: 40 rolls may hold 40 lengths.
 *
 * One table, a row per package (the owner's pick, 5 Dec 2026): its place,
 * what it holds, and its unique key. Above it, tools for the many at once:
 * the number of packages, split what was received evenly, the same in each,
 * and add N × qty. The packages add up to what was received: checked when
 * the receipt is handed over for QC; a draft may be half done.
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

/** A small caption over a figure, as across the ERP's summary rows. */
function Fig({ label, children, tone }: { label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">{label}</div>
      <div className={`mt-0.5 truncate text-sm font-semibold tabular-nums ${tone ?? 'text-foreground'}`}>{children}</div>
    </div>
  )
}

/** One line's Lot Configuration: what it came packed in, and a row per package with its key. */
export function LotConfigEditor({
  no,
  title,
  unit,
  places,
  received,
  units,
  packUomId,
  usualPackId,
  lot,
  onChange,
  onAddUnit,
}: {
  /** The line's number on the screen: 3, or 3.2 for a colour row. */
  no: string
  /** "FAB-002 · Dream Cotton (Navy)". */
  title: string
  /** The item's own unit, that every quantity here is in. */
  unit: string
  /** How many places after the point its quantities take (the item's, or its unit's). */
  places: number
  received: number
  units: Unit[]
  /** Picked, or the item's usual package until one is. */
  packUomId: string
  usualPackId: string
  lot: LotDraft
  onChange: (patch: Partial<LotDraft>) => void
  onAddUnit?: (typed: string) => void
}) {
  const [same, setSame] = useState('')
  const [addCount, setAddCount] = useState('')
  const [addEach, setAddEach] = useState('')
  const tableRef = useRef<HTMLDivElement>(null)

  const pack = units.find((u) => u.id === packUomId)
  const one = packWord(pack?.name, 1)
  const many = packWord(pack?.name, 2)
  const Cap = one.charAt(0).toUpperCase() + one.slice(1)
  const Many = many.charAt(0).toUpperCase() + many.slice(1)
  /** R for Roll, B for Box: the package's mark beside its place. */
  const mark = (pack?.name ?? 'P').trim().charAt(0).toUpperCase() || 'P'
  const s = lotSummary(lot)
  const remaining = round3(received - s.total)
  const complete = !!pack && s.count > 0 && s.blank === 0 && remaining === 0
  const room = MAX_PACKS - lot.rolls.length

  const setRolls = (rolls: LotRoll[]) => onChange({ rolls })
  const setQty = (k: number, meters: string) => setRolls(lot.rolls.map((r, i) => (i === k ? { ...r, meters } : r)))
  const removeRoll = (k: number) => setRolls(lot.rolls.filter((_, i) => i !== k))
  /** The number of packages typed: added empty at the end, or taken off the end. */
  const resize = (n: number) => {
    const to = Math.max(0, Math.min(Math.floor(n), MAX_PACKS))
    setRolls(to > lot.rolls.length ? [...lot.rolls, ...Array.from({ length: to - lot.rolls.length }, () => emptyRoll())] : lot.rolls.slice(0, to))
  }
  const split = () => {
    const each = splitEvenly(received, lot.rolls.length, places)
    setRolls(lot.rolls.map((r, i) => ({ ...r, meters: each[i] })))
  }
  const addMany = () => {
    const n = Math.min(Math.floor(num(addCount)), room)
    if (n <= 0) return
    setRolls([...lot.rolls, ...Array.from({ length: n }, () => emptyRoll(num(addEach) > 0 ? addEach : ''))])
    setAddCount('')
    setAddEach('')
  }
  /** Enter moves down the column, as in a sheet, and never sends the form. */
  const nextOnEnter = (k: number) => (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    tableRef.current?.querySelector<HTMLInputElement>(`input[data-roll="${k + 1}"]`)?.focus()
  }
  /** The small tools' own Enter: does their job, never sends the form. */
  const onEnter = (run: () => void) => (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    run()
  }

  const status =
    s.count === 0 ? (
      <span className="text-muted-foreground">No {many} yet</span>
    ) : s.blank ? (
      <span className="text-amber-600 dark:text-amber-400">
        {s.blank} {packWord(pack?.name, s.blank)} without a quantity
      </span>
    ) : remaining === 0 ? (
      <span className="text-emerald-600 dark:text-emerald-400">Distribution complete</span>
    ) : remaining > 0 ? (
      <span className="text-amber-600 dark:text-amber-400">
        {fmt(remaining)} {unit} still to allocate
      </span>
    ) : (
      <span className="text-red-500">
        {fmt(-remaining)} {unit} more than received
      </span>
    )

  return (
    <div className="border-border overflow-hidden rounded-lg border">
      {/* Which line, its lot, and whether it is ready for QC. */}
      <div className="border-border bg-secondary/40 flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
        <span className="text-muted-foreground w-8 shrink-0 text-xs tabular-nums">{no}</span>
        <span className="text-foreground min-w-0 flex-1 truncate text-sm font-medium" title={title}>
          {title}
        </span>
        {lot.lotNumber ? (
          <span className="text-muted-foreground text-xs">
            Lot <span className="text-foreground font-mono font-semibold">{lot.lotNumber}</span>
          </span>
        ) : (
          <span className="text-muted-foreground text-xs italic" title="The lot number and each roll's key are given when the receipt is first saved">
            Lot no. given on save
          </span>
        )}
        <span className={complete ? 'badge-success' : 'badge-neutral'}>{complete ? 'Complete' : 'Draft'}</span>
      </div>

      <div className="space-y-2.5 px-3 py-2.5">
        {/* What it came in, and the figures that must agree. */}
        <div className="grid grid-cols-2 items-end gap-x-4 gap-y-2 sm:grid-cols-[minmax(9rem,11rem)_repeat(4,minmax(0,1fr))]">
          <label className="col-span-2 block sm:col-span-1">
            <span className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
              Packed in <span className="text-red-400">*</span>
            </span>
            <SmartSelect
              className="form-input mt-0.5 h-8 text-[13px]"
              value={packUomId}
              onChange={(ev) => onChange({ packUomId: ev.target.value })}
              aria-label={`Packed in, line ${no}`}
              onCreate={onAddUnit}
              createNoun="unit"
            >
              <option value="">Choose…</option>
              {units.map((u) => (
                <option key={u.id} value={u.id} data-sub={u.id === usualPackId ? `${u.symbol} · its usual package` : u.symbol}>
                  {u.name}
                </option>
              ))}
            </SmartSelect>
          </label>
          <Fig label="Received">
            {fmt(received)} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
          </Fig>
          <label className="block min-w-0">
            <span className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">Number of {many}</span>
            <StepInput
              className="form-input mt-0.5 h-8 w-full max-w-[6.5rem] px-2 text-right text-[13px] tabular-nums"
              value={lot.rolls.length ? String(lot.rolls.length) : ''}
              onValueChange={(v) => resize(num(v))}
              onKeyDown={onEnter(() => undefined)}
              max={MAX_PACKS}
              placeholder="0"
              aria-label={`Number of ${many}, line ${no}`}
            />
          </label>
          <Fig label="Allocated">
            {fmt(s.total)} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
          </Fig>
          <Fig label="Remaining" tone={remaining === 0 ? 'text-emerald-600 dark:text-emerald-400' : remaining < 0 ? 'text-red-500' : 'text-amber-600 dark:text-amber-400'}>
            {fmt(remaining)} <span className="text-muted-foreground text-xs font-normal">{unit}</span>
          </Fig>
        </div>

        {/* For many at once. */}
        <div className="border-border/60 bg-secondary/20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-2.5 py-1.5 text-xs">
          <button
            type="button"
            className="btn-secondary h-7 px-2.5 text-xs"
            disabled={!lot.rolls.length || !(received > 0)}
            onClick={split}
            title={lot.rolls.length ? `Shares ${fmt(received)} ${unit} over the ${lot.rolls.length} ${packWord(pack?.name, lot.rolls.length)}; what does not divide goes to the first ones` : `Give the number of ${many} first`}
          >
            Split received evenly
          </button>
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Same in each</span>
            <StepInput
              decimals={places > 0}
              className="form-input h-7 w-20 px-2 text-right text-xs tabular-nums"
              value={same}
              onValueChange={setSame}
              onKeyDown={onEnter(() => num(same) > 0 && lot.rolls.length && setRolls(lot.rolls.map((r) => ({ ...r, meters: same }))))}
              placeholder={unit}
              aria-label={`Quantity for every ${one}, line ${no}`}
            />
            <button
              type="button"
              className="btn-secondary h-7 px-2.5 text-xs"
              disabled={!(num(same) > 0) || !lot.rolls.length}
              onClick={() => setRolls(lot.rolls.map((r) => ({ ...r, meters: same })))}
              title={`Puts it in every ${one}`}
            >
              Apply
            </button>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Add</span>
            <StepInput
              className="form-input h-7 w-14 px-2 text-right text-xs tabular-nums"
              value={addCount}
              onValueChange={setAddCount}
              onKeyDown={onEnter(addMany)}
              max={Math.max(room, 0)}
              placeholder="0"
              aria-label={`How many ${many} to add, line ${no}`}
            />
            <span className="text-muted-foreground">×</span>
            <StepInput
              decimals={places > 0}
              className="form-input h-7 w-20 px-2 text-right text-xs tabular-nums"
              value={addEach}
              onValueChange={setAddEach}
              onKeyDown={onEnter(addMany)}
              placeholder={unit}
              aria-label={`${unit || 'Quantity'} in each ${one} added, line ${no}`}
            />
            <button type="button" className="btn-secondary h-7 px-2.5 text-xs" disabled={!(num(addCount) >= 1) || room <= 0} onClick={addMany}>
              Add {many}
            </button>
          </span>
        </div>

        {/* A row per package. */}
        {lot.rolls.length > 0 && (
          <div ref={tableRef} className="border-border max-h-72 overflow-auto rounded-md border">
            <table className="w-full text-[13px]">
              <thead className="bg-secondary sticky top-0 z-[1]">
                <tr className="text-muted-foreground text-left text-[10px] font-semibold uppercase tracking-wider">
                  <th className="w-20 px-2.5 py-1.5">{Cap}</th>
                  <th className="w-36 px-2.5 py-1.5 text-right">Qty ({unit || '—'})</th>
                  <th className="px-2.5 py-1.5">Unique key</th>
                  <th className="w-9 px-1 py-1.5">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border/60 divide-y">
                {lot.rolls.map((r, k) => (
                  <tr key={r.key} className="hover:bg-secondary/30">
                    <td className="text-muted-foreground px-2.5 py-1 font-mono text-xs tabular-nums" title={r.barcode ? `Customer's barcode ${r.barcode}` : undefined}>
                      {mark}-{String(k + 1).padStart(2, '0')}
                      {r.barcode && <span className="text-primary ml-1 align-super text-[9px]">●</span>}
                    </td>
                    <td className="px-2.5 py-1">
                      <StepInput
                        decimals={places > 0}
                        data-roll={k}
                        className="form-input ml-auto block h-7 w-full max-w-[8rem] px-2 text-right text-[13px] tabular-nums"
                        value={r.meters}
                        onValueChange={(v) => setQty(k, v)}
                        onKeyDown={nextOnEnter(k)}
                        placeholder="0"
                        aria-label={`${Cap} ${k + 1}, ${unit || 'quantity'}, line ${no}`}
                      />
                    </td>
                    <td className="px-2.5 py-1">
                      {r.rollKey ? (
                        <span className="text-foreground font-mono text-xs">{r.rollKey}</span>
                      ) : (
                        <span className="text-muted-foreground text-xs italic">given on save</span>
                      )}
                    </td>
                    <td className="px-1 py-1 text-center">
                      <button
                        type="button"
                        className="btn-ghost text-muted-foreground p-1 hover:text-red-400"
                        onClick={() => removeRoll(k)}
                        aria-label={`Remove ${one} ${k + 1}, line ${no}`}
                        title={r.rollKey ? `Remove this ${one}. Its key ${r.rollKey} is not given to another.` : `Remove this ${one}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <button
            type="button"
            className="text-primary inline-flex items-center gap-1 font-medium hover:underline disabled:opacity-50"
            disabled={room <= 0}
            onClick={() => setRolls([...lot.rolls, emptyRoll()])}
          >
            <Plus size={13} /> Add {one}
          </button>
          <span className="text-muted-foreground ml-auto">
            {Many} {s.count} · Total allocated{' '}
            <span className="text-foreground font-semibold tabular-nums">
              {fmt(s.total)} / {fmt(received)} {unit}
            </span>{' '}
            · {status}
          </span>
        </div>
      </div>
    </div>
  )
}
