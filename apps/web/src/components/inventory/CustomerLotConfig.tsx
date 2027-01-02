'use client'

import { useRef, type KeyboardEvent } from 'react'
import { StepInput } from '@/components/ui/StepInput'

/*
 * Lot Configuration of one Job Work In line (5 Dec 2026, at the owner's word):
 * what the material came packed in — a unit from Masters → Units of Measure,
 * Roll, Box, Packet, Set — and what each package actually holds, in the item's
 * own unit. No package size is assumed: 40 rolls may hold 40 lengths.
 *
 * Since 8 Dec 2026, at the owner's word: the number of packages and what they
 * came in are typed on the line in Item Details (its Packages box), and Lot
 * Configuration has a row per package for what it holds (LotLineCard). The
 * packages add up to what was received: checked when the receipt is handed
 * over for QC; a draft may be half done.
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
  /** A purchase roll's note (Receive goods, 10 Dec 2026). */
  note?: string
  /** Why a purchase roll already used in the store can no longer change size. */
  locked?: string | null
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

/** Rows in one block of the roll table before the next block starts beside it. */
const BLOCK = 10

/**
 * One line's Lot Configuration, laid out as SAB's roll detail (8 Dec 2026, the
 * owner: "first the item details, then in Lot Configuration a row for each
 * package, its quantity typed one by one, matching the received quantity").
 * The number of rows and what they came in are the line's Packages box in
 * Item Details; here is a table with a row per package for what it holds and
 * its key, and in the heading what was received, what is in the packages and
 * the balance. The rules are lotProblem's: checked when the receipt is handed
 * over for QC; a draft may be half done.
 */
export function LotLineCard({
  no,
  title,
  unit,
  places,
  received,
  packName,
  lot,
  onChange,
  columns,
  keyOf,
  keyLabel,
  lotLabel,
  hideKey = false,
  firstNo = 1,
  toolbar,
  emptyText,
  lotPreview,
  compactHead = false,
}: {
  /** The line's number on the screen: 3, or 3.2 for a colour row. */
  no: string
  /** "FAB-002 · Dream Cotton (Blue)". */
  title: string
  /** The item's own unit, that every quantity here is in. */
  unit: string
  /** How many places after the point its quantities take. */
  places: number
  received: number
  /** What it came packed in: "Roll", "Box". */
  packName: string | undefined
  lot: LotDraft
  onChange: (patch: Partial<LotDraft>) => void
  /*
   * Receive goods only (10 Dec 2026); Job Work In passes none of these and
   * looks as it always has.
   */
  /** Text columns after Qty: a purchase roll's note. */
  columns?: Array<{ field: 'note'; label: string; placeholder?: string; maxLength: number }>
  /** The key a row will be given, shown before saving; "given on save" without it. */
  keyOf?: (k: number) => string | null
  /**
   * The key's heading, set right after the mark (and the lot) instead of last:
   * "Unique Key", so a box reads Box · Lot No · Unique Key · Qty · Note
   * (owner, 10 Dec 2026).
   */
  keyLabel?: string
  /** The heading of a column giving the line's lot on every row: "Lot No". */
  lotLabel?: string
  /**
   * No key column: each row's key is on its mark, on hovering it (owner, 10 Dec
   * 2026: Box · Lot No · Qty · Note). The key is still the sticker's and the scan's.
   */
  hideKey?: boolean
  /** The first row's number: an item received into two stores numbers on across both. */
  firstNo?: number
  /** Beside "Split received evenly": Receive goods' "Paste a packing list". */
  toolbar?: React.ReactNode
  /** Said, with only Received in the heading, when the line lists no packages. */
  emptyText?: React.ReactNode
  /*
   * Job Work In only (owner, 2 Jan 2027); Receive goods passes neither and
   * looks as it always has.
   */
  /** The lot saving will give, shown (grey) while the line has none of its own. */
  lotPreview?: string
  /** Split received evenly and the "without a quantity" note in the heading line; a narrower quantity column. */
  compactHead?: boolean
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const one = packWord(packName, 1)
  const many = packWord(packName, 2)
  const Cap = one.charAt(0).toUpperCase() + one.slice(1)
  const Caps = many.charAt(0).toUpperCase() + many.slice(1)
  /** R for Roll, B for Box: the package's mark before its number. */
  const mark = (packName ?? 'P').trim().charAt(0).toUpperCase() || 'P'
  const s = lotSummary(lot)
  const balance = round3(received - s.total)
  const n = lot.rolls.length
  const complete = n > 0 && s.blank === 0 && balance === 0

  // Blocks of up to ten rows side by side, read down the first before the next;
  // one table when the rows carry more columns than fit side by side.
  const per = columns?.length ? Math.max(n, 1) : BLOCK
  const keyShown = !hideKey
  const blocks: number[][] = []
  for (let i = 0; i < n; i += per) blocks.push(Array.from({ length: Math.min(per, n - i) }, (_, j) => i + j))
  const setField = (k: number, field: 'note', value: string) =>
    onChange({ rolls: lot.rolls.map((r, i) => (i === k ? { ...r, [field]: value } : r)) })

  const setQty = (k: number, meters: string) => onChange({ rolls: lot.rolls.map((r, i) => (i === k ? { ...r, meters } : r)) })
  const split = () => {
    // A roll already used keeps its size; the rest share what is left (a purchase correction).
    const lockedTotal = round3(lot.rolls.filter((r) => r.locked).reduce((t, r) => t + num(r.meters), 0))
    const each = splitEvenly(received - lockedTotal, lot.rolls.filter((r) => !r.locked).length, places)
    let j = 0
    onChange({ rolls: lot.rolls.map((r) => (r.locked ? r : { ...r, meters: each[j++] })) })
  }
  /** Enter moves to the next row, as in a sheet, and never sends the form. */
  const nextOnEnter = (k: number, col = 'qty') => (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    boxRef.current?.querySelector<HTMLInputElement>(col === 'qty' ? `input[data-roll="${k + 1}"]` : `input[data-roll-col="${col}-${k + 1}"]`)?.focus()
  }
  const figure = (label: string, value: string, tone = 'text-foreground') => (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground">{label}</span> <span className={`font-semibold tabular-nums ${tone}`}>{value}</span>
    </span>
  )
  // Theme classes, not dark: pairs: the page always carries "dark", so those leaked into the light theme.
  const balanceTone = balance < -0.0005 ? 'text-red-500' : balance > 0.0005 ? 'warn-text' : 'teal-ink'
  const blankNote = s.blank > 0 ? `${s.blank} ${packWord(packName, s.blank)} without a quantity` : ''
  const splitButton = (
    <button
      type="button"
      className="btn-secondary h-7 px-2.5 py-0 text-xs"
      disabled={!(received > 0)}
      onClick={split}
      title={`Shares ${fmt(received)} ${unit} over the ${n} ${packWord(packName, n)}; what does not divide goes to the first ones`}
    >
      Split received evenly
    </button>
  )

  return (
    <div ref={boxRef} className="border-border overflow-hidden rounded-lg border">
      {/* Which line, and the figures that must agree. */}
      <div className="border-border bg-secondary/40 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-b px-4 py-2.5 text-xs">
        <span className="text-muted-foreground w-8 shrink-0 font-medium tabular-nums">{no}</span>
        <span className="text-foreground min-w-0 flex-1 truncate text-sm font-semibold" title={title}>
          {title}
        </span>
        {lot.lotNumber
          ? figure('Lot', lot.lotNumber)
          : lotPreview && (
              <span className="whitespace-nowrap" title="Given on save: if another Job Work In is saved first, this one takes the next number" data-lot-preview>
                <span className="text-muted-foreground">Lot</span> <span className="text-muted-foreground font-mono font-semibold">{lotPreview}</span>
              </span>
            )}
        {figure('Received', `${fmt(received)} ${unit}`)}
        {!(emptyText && n === 0) && (
          <>
            {figure(Caps, String(n))}
            {figure(`In ${many}`, `${fmt(s.total)} ${unit}`)}
            {figure('Balance', `${fmt(balance)} ${unit}`, balanceTone)}
            <span className={complete ? 'badge-success' : 'badge-neutral'}>{complete ? 'Matches' : 'Pending'}</span>
          </>
        )}
        {compactHead && n > 0 && (
          <>
            {blankNote && <span className="warn-text whitespace-nowrap">{blankNote}</span>}
            {toolbar}
            {splitButton}
          </>
        )}
      </div>

      {n === 0 ? (
        <p className="text-muted-foreground px-4 py-3 text-sm">
          {emptyText ?? (
            <>
              Enter the number of {many} in <span className="text-foreground font-medium">Packages</span> on line {no}.
            </>
          )}
        </p>
      ) : (
        <div className="space-y-2.5 p-3">
          {!compactHead && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="warn-text">{blankNote}</span>
              <span className="ml-auto flex items-center gap-2">
                {toolbar}
                {splitButton}
              </span>
            </div>
          )}
          <div
            className={columns?.length ? 'overflow-x-auto' : 'grid items-start gap-3'}
            style={columns?.length ? undefined : { gridTemplateColumns: `repeat(${Math.min(blocks.length, 3)}, minmax(0, 1fr))` }}
            // Job Work In (owner, 2 Jan 2027): ↑ ↓ walk the boxes in order, the tenth on to the eleventh beside it;
            // past the last, on to the next box (KeyboardLayer). Receive goods keeps its own keys.
            {...(compactHead ? { 'data-grid': '', 'data-grid-arrows': '', 'data-grid-end': 'next' } : {})}
          >
            {blocks.map((block) => (
              <table
                key={block[0]}
                className={`border-border w-full table-fixed overflow-hidden rounded-lg border text-[13px] ${columns?.length ? (lotLabel && keyShown ? 'min-w-[56rem]' : 'min-w-[40rem]') : ''}`}
              >
                <colgroup>
                  <col style={{ width: columns?.length ? 88 : 64 }} />
                  {lotLabel && <col style={{ width: 230 }} />}
                  {keyShown && keyLabel && <col style={{ width: 250 }} />}
                  <col style={columns?.length ? { width: 120 } : compactHead ? { width: 136 } : undefined} />
                  {columns?.map((c) => <col key={c.field} />)}
                  {keyShown && !keyLabel && <col style={compactHead ? undefined : { width: columns?.length ? 230 : '42%' }} />}
                </colgroup>
                <thead className="bg-secondary/70 border-border border-b">
                  <tr className="text-muted-foreground text-[10px] font-semibold uppercase tracking-wider">
                    <th className="px-3 py-2 text-left">{Cap}</th>
                    {lotLabel && <th className="px-3 py-2 text-left">{lotLabel}</th>}
                    {keyShown && keyLabel && <th className="px-3 py-2 text-left">{keyLabel}</th>}
                    <th className="px-3 py-2 text-right">Qty ({unit || '—'})</th>
                    {columns?.map((c) => (
                      <th key={c.field} className="px-3 py-2 text-left">
                        {c.label}
                      </th>
                    ))}
                    {keyShown && !keyLabel && <th className="px-3 py-2 text-left">Key</th>}
                  </tr>
                </thead>
                <tbody className="divide-border/60 divide-y">
                  {block.map((k) => {
                    const r = lot.rolls[k]
                    const shownKey = r.rollKey || keyOf?.(k) || ''
                    const keyCell = (
                      <td className="truncate px-3 py-1.5" title={shownKey || undefined}>
                        {shownKey ? (
                          <span className={`font-mono text-xs ${r.rollKey ? 'text-foreground' : 'text-muted-foreground'}`}>{shownKey}</span>
                        ) : (
                          <span className="text-muted-foreground text-xs italic">given on save</span>
                        )}
                      </td>
                    )
                    return (
                      <tr key={r.key} {...(compactHead ? { 'data-grid-row': '' } : {})}>
                        <td
                          className="text-muted-foreground px-3 py-1.5 font-mono text-xs tabular-nums"
                          title={hideKey ? `Unique key ${shownKey || 'given on save'}` : undefined}
                        >
                          {mark}-{String(firstNo + k).padStart(2, '0')}
                          {r.locked && <span className="warn-text block font-sans text-[10px] leading-tight">{r.locked}</span>}
                        </td>
                        {lotLabel && (
                          <td className="text-muted-foreground truncate px-3 py-1.5 font-mono text-xs" title={lot.lotNumber || undefined}>
                            {lot.lotNumber || <span className="font-sans italic">given on save</span>}
                          </td>
                        )}
                        {keyShown && keyLabel && keyCell}
                        <td className="px-2 py-1">
                          <StepInput
                            decimals={places > 0}
                            data-roll={k}
                            className="form-input h-8 w-full px-2 py-0 text-right text-[13px] tabular-nums"
                            value={r.meters}
                            onValueChange={(v) => setQty(k, v)}
                            onKeyDown={nextOnEnter(k)}
                            disabled={!!r.locked}
                            placeholder="0"
                            aria-label={`${Cap} ${firstNo + k}, ${unit || 'quantity'}, line ${no}`}
                          />
                        </td>
                        {columns?.map((c) => (
                          <td key={c.field} className="px-2 py-1">
                            <input
                              className="form-input h-8 w-full px-2 py-0 text-[13px]"
                              value={r[c.field] ?? ''}
                              maxLength={c.maxLength}
                              placeholder={c.placeholder}
                              onChange={(ev) => setField(k, c.field, ev.target.value)}
                              onKeyDown={nextOnEnter(k, c.field)}
                              data-roll-col={`${c.field}-${k}`}
                              aria-label={`${c.label} of ${one} ${firstNo + k}, line ${no}`}
                            />
                          </td>
                        ))}
                        {keyShown && !keyLabel && keyCell}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
