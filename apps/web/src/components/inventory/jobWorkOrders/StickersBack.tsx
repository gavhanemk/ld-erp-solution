'use client'

import { Fragment } from 'react'
import { AlertTriangle, Plus, ScanLine, Trash2 } from 'lucide-react'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ReasonSelect } from './InspectDialog'
import type { LineStickers, LossReason, PendingLine } from './orderTypes'

/*
 * Receive back by sticker (docs/15 §24): a line that went out on stickers comes
 * back by them. Each roll is scanned (or picked from the list when its label is
 * torn) and says what came back on it; what cannot be read comes back by count,
 * with a reason; a short held from before can be cleared. The server works out
 * the quantities from these, so the form only checks them the same way.
 */

const num = (v: string) => Number(v) || 0
const round3 = (n: number) => Math.round(n * 1000) / 1000
const fmt = (v: number) => v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
const TOL = 0.0005
/** By count, the line has rolls of several lots and nobody knows which: closes across them. */
export const LOT_NOT_KNOWN = '__lot_not_known__'

export type ByCountReason = 'TORN_OR_MISSING' | 'REROLLED_OR_JOINED' | 'CANT_TELL'
export const BY_COUNT_REASONS: Array<{ value: ByCountReason; label: string; sub: string }> = [
  { value: 'TORN_OR_MISSING', label: 'Sticker torn or missing', sub: 'The roll is there; its label is not' },
  { value: 'REROLLED_OR_JOINED', label: 'Re-rolled or joined there', sub: 'The job worker made new rolls' },
  { value: 'CANT_TELL', label: "Can't tell which roll", sub: 'Labels unreadable or mixed up' },
]

/** One roll counted back on its sticker. */
export interface RollRow {
  packageId: string
  code: string
  lotNo: string | null
  /** "JW-2627-0012/1". */
  label: string
  sent: number
  /** What it holds at the job worker now. */
  still: number
  /** Closed by count earlier, scanned now: it opens again, another closes in its place. */
  wasClosed: boolean
  /** Scanned at the desk; false: picked from the list (torn label, reprinted). */
  scanned: boolean
  as: 'PROCESSED' | 'UNUSED'
  back: string
  /** A process that makes something else: what of the roll went into it. */
  used: string
  loss: string
  lossReason: string
  damaged: string
  damagedReason: string
  /** A whole roll back measuring less: the part declared short, held against the job worker. */
  short: string
  whole: boolean
}

export interface ByCountState {
  on: boolean
  reason: ByCountReason | ''
  as: 'PROCESSED' | 'UNUSED'
  /** '' not picked yet; LOT_NOT_KNOWN; or the lot. */
  lot: string
  challanLineId: string
  rolls: Array<{ qty: string; joined: boolean; parts: Record<string, string> }>
  loss: string
  lossReason: string
}

export interface ShortClear {
  challanLineId: string
  qty: string
  as: 'LOSS' | 'LOST'
  reason: string
}

export interface StickerState {
  rolls: RollRow[]
  byCount: ByCountState
  shorts: ShortClear[]
  /** A process that makes something else: each new sticker it came back on. */
  madeInto: string[]
  /** Scanned by mistake and put right: its label is on another roll, still there. */
  wrongLabel: string[]
}

export const emptyStickers = (): StickerState => ({
  rolls: [],
  byCount: { on: false, reason: '', as: 'PROCESSED', lot: '', challanLineId: '', rolls: [{ qty: '', joined: false, parts: {} }], loss: '', lossReason: '' },
  shorts: [],
  madeInto: [''],
  wrongLabel: [],
})

/** The challan lines of an order line that went out on stickers. */
export const stickeredLines = (p: PendingLine) => p.challanLines.filter((c): c is typeof c & { stickers: LineStickers } => c.stickers != null)
export const onStickers = (p: PendingLine) => stickeredLines(p).length > 0

/** A sticker this order line can take, by its code: still there, or closed by count earlier. */
export function findSticker(p: PendingLine, code: string) {
  const want = code.trim().toUpperCase()
  for (const c of stickeredLines(p)) {
    const open = c.stickers.open.find((s) => s.code.toUpperCase() === want)
    if (open) return { line: c, sticker: { ...open, wasClosed: false } }
    const closed = c.stickers.closedByCount.find((s) => s.code.toUpperCase() === want)
    if (closed) return { line: c, sticker: { id: closed.id, code: closed.code, lotNo: closed.lotNo, sent: closed.qty, qty: closed.qty, wasClosed: true } }
  }
  return null
}

export function rollRow(found: NonNullable<ReturnType<typeof findSticker>>, scanned: boolean, converts: boolean): RollRow {
  const s = found.sticker
  return {
    packageId: s.id,
    code: s.code,
    lotNo: s.lotNo,
    label: found.line.stickers.label,
    sent: s.sent,
    still: s.qty,
    wasClosed: s.wasClosed,
    scanned,
    as: converts ? 'UNUSED' : 'PROCESSED',
    // Same item: the whole roll back, as it went. Making something else: all of it used, to start.
    back: converts ? '' : String(s.qty),
    used: converts ? String(s.qty) : '',
    loss: '',
    lossReason: '',
    damaged: '',
    damagedReason: '',
    short: '',
    whole: true,
  }
}

/** A whole roll back measuring less than it held: the part not accounted for, held against the job worker. */
const accountedOf = (r: RollRow) => round3(num(r.back) + num(r.used) + num(r.loss) + num(r.damaged) + (r.whole ? num(r.short) : 0))
/** The short the clerk declared on a whole roll. */
export const shortOf = (r: RollRow) => (r.whole ? num(r.short) : 0)
/** A whole roll's difference nobody has said what it is yet: short, process loss or damaged. */
export const unaccountedOf = (r: RollRow) => (r.whole ? round3(r.still - accountedOf(r)) : 0)

/** What the stickers say came back, for the line's figures and their challan's count. */
export function stickerTotals(st: StickerState, converts: boolean) {
  const t = { back: 0, unused: 0, used: 0, loss: 0, damaged: 0, short: 0, byCount: 0, madeInto: 0 }
  for (const r of st.rolls) {
    if (!converts && r.as === 'PROCESSED') t.back += num(r.back)
    else t.unused += num(r.back)
    t.used += num(r.used)
    t.loss += num(r.loss)
    t.damaged += num(r.damaged)
    t.short += Math.max(0, shortOf(r))
  }
  if (st.byCount.on) {
    const q = st.byCount.rolls.reduce((s, x) => s + num(x.qty), 0)
    t.byCount = q
    if (st.byCount.as === 'PROCESSED') t.back += q
    else t.unused += q
    t.loss += num(st.byCount.loss)
  }
  t.madeInto = converts ? st.madeInto.reduce((s, x) => s + num(x), 0) : 0
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, round3(v)])) as typeof t
}

/** What stops the save, worded as the server words it; null when the line can go. */
export function stickerProblem(st: StickerState, p: PendingLine, converts: boolean): string | null {
  const lines = stickeredLines(p)
  if (!st.rolls.length && !st.byCount.on && !st.shorts.length) return 'went out on stickers: scan or pick the rolls that came back, or receive them by count with a reason.'
  for (const r of st.rolls) {
    const accounted = accountedOf(r)
    if (num(r.loss) > 0 && !r.lossReason) return `${r.code}: say why ${fmt(num(r.loss))} was lost in the process — pick a loss reason.`
    if (num(r.damaged) > 0 && !r.damagedReason) return `${r.code}: say why ${fmt(num(r.damaged))} was damaged there — pick a loss reason.`
    if (accounted > r.still + TOL) return `${r.code} holds ${fmt(r.still)} there; ${fmt(accounted)} is more than that. Check the measure, or whether it is another roll.`
    if (!r.whole && accounted >= r.still - TOL) return `${r.code}: all of it is accounted for — tick Whole roll.`
    if (unaccountedOf(r) > TOL) return `${r.code}: the whole roll is back measuring ${fmt(num(r.back))} against ${fmt(r.still)}. Say what the ${fmt(unaccountedOf(r))} difference is — short (still with the job worker) or process loss (with its reason).`
    if (accounted <= TOL && !(r.whole && r.still > 0)) return `${r.code}: say what came back on it.`
  }
  const b = st.byCount
  if (b.on) {
    if (!b.reason) return 'By count: say why these came back without a readable sticker.'
    if (!b.rolls.some((x) => num(x.qty) > 0)) return 'By count: type each roll that came back.'
    if (b.rolls.some((x) => x.qty !== '' && num(x.qty) <= 0)) return 'By count: each roll holds more than nothing.'
    const lots = lotsOf(p)
    if (lots.length > 1 && !b.lot) return `By count: the rolls out are of ${lots.length} lots — pick the lot, or Lot not known.`
    if (lines.length > 1 && !b.challanLineId && !b.rolls.some((x) => x.joined)) return 'By count: it is out on more than one challan — pick the challan these came back on.'
    for (const x of b.rolls.filter((y) => y.joined)) {
      const sum = round3(Object.values(x.parts).reduce((s, v) => s + num(v), 0))
      if (Math.abs(sum - num(x.qty)) > TOL) return `By count: a joined roll of ${fmt(num(x.qty))} is split as ${fmt(sum)} — the parts must add up to the roll.`
    }
    if (num(b.loss) > 0 && !b.lossReason) return 'By count: say why the process loss — pick a loss reason.'
  }
  for (const sc of st.shorts) {
    const held = lines.find((c) => c.id === sc.challanLineId)?.stickers.shortHeld ?? 0
    if (num(sc.qty) <= 0) return 'Short held: type how much is cleared.'
    if (num(sc.qty) > held + TOL) return `Only ${fmt(held)} is held short there.`
    if (!sc.reason) return 'Short held: say why — pick a loss reason.'
  }
  if (converts && st.rolls.some((r) => num(r.used) > 0) && !st.madeInto.some((x) => num(x) > 0)) return 'Type what it was made into: one box per new sticker.'
  return null
}

/** The line's stickers as the server takes them (stickersBackSchema). */
export function stickerPayload(st: StickerState, converts: boolean) {
  const b = st.byCount
  return {
    rolls: st.rolls.map((r) => {
      const short = shortOf(r)
      const used = num(r.used)
      return {
        packageId: r.packageId,
        scanned: r.scanned,
        as: converts ? (used > 0 ? ('MADE_INTO' as const) : ('UNUSED' as const)) : r.as,
        backQty: num(r.back),
        wholeRoll: r.whole,
        ...(short > TOL ? { shortQty: short } : {}),
        ...(num(r.loss) > 0 ? { lossQty: num(r.loss), lossReasonId: r.lossReason } : {}),
        ...(num(r.damaged) > 0 ? { damagedQty: num(r.damaged), damagedReasonId: r.damagedReason } : {}),
        ...(converts && used > 0 ? { usedQty: used } : {}),
      }
    }),
    byCount: b.on
      ? {
          reason: b.reason as ByCountReason,
          as: b.as,
          ...(b.lot ? { lotNo: b.lot === LOT_NOT_KNOWN ? null : b.lot } : {}),
          ...(b.challanLineId ? { challanLineId: b.challanLineId } : {}),
          rolls: b.rolls
            .filter((x) => num(x.qty) > 0)
            .map((x) => ({
              qty: num(x.qty),
              ...(x.joined
                ? {
                    parts: Object.entries(x.parts)
                      .filter(([, v]) => num(v) > 0)
                      .map(([challanLineId, v]) => ({ challanLineId, qty: num(v) })),
                  }
                : {}),
            })),
          ...(num(b.loss) > 0 ? { lossQty: num(b.loss), lossReasonId: b.lossReason } : {}),
        }
      : null,
    shorts: st.shorts.map((s) => ({ challanLineId: s.challanLineId, qty: num(s.qty), as: s.as, reasonId: s.reason })),
    ...(converts ? { madeInto: st.madeInto.map(num).filter((x) => x > 0) } : {}),
    wrongLabel: st.wrongLabel,
  }
}

/** The lots of the rolls still there: by count asks which when there is more than one. */
const lotsOf = (p: PendingLine) => [...new Set(stickeredLines(p).flatMap((c) => c.stickers.open.map((s) => s.lotNo ?? '')))]

function Qty({ value, onChange, uom, label, bad = false, disabled = false }: { value: string; onChange: (v: string) => void; uom: string; label: string; bad?: boolean; disabled?: boolean }) {
  return (
    <div className="relative">
      <StepInput
        decimals
        className={`form-input h-9 pr-9 text-right tabular-nums ${bad ? 'border-red-500/60' : ''}`}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        placeholder="0"
        aria-label={label}
      />
      {uom && <span className="text-muted-foreground pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px]">{uom}</span>}
    </div>
  )
}

const TH = 'border-border text-muted-foreground border-b px-2 py-2 text-[10px] font-semibold uppercase tracking-wider'

/**
 * One order line's stickers on Receive back: the rolls counted back, the list
 * to pick a torn one from, by count, and a short held from before.
 */
export function StickersBackBlock({
  p,
  st,
  onChange,
  reasons,
  workerName,
  converts,
  inUom,
  outUom,
  stillOpen,
  onStillOpenDone,
}: {
  p: PendingLine
  st: StickerState
  onChange: (next: StickerState) => void
  reasons: LossReason[]
  workerName: string
  converts: boolean
  inUom: string
  outUom: string
  /** Refused on save: stickers of this line still open while it would settle (B12-5). */
  stillOpen: Array<{ id: string; code: string; qty: number }> | null
  onStillOpenDone: () => void
}) {
  const lines = stickeredLines(p)
  const taken = new Set(st.rolls.map((r) => r.packageId))
  const pickable = lines.flatMap((c) => c.stickers.open.filter((s) => !taken.has(s.id)).map((s) => ({ c, s })))
  const lots = lotsOf(p)
  const set = (patch: Partial<StickerState>) => onChange({ ...st, ...patch })
  const setRoll = (i: number, patch: Partial<RollRow>) => set({ rolls: st.rolls.map((r, k) => (k === i ? { ...r, ...patch } : r)) })
  const setBy = (patch: Partial<ByCountState>) => set({ byCount: { ...st.byCount, ...patch } })
  const add = (code: string, scanned: boolean) => {
    const found = findSticker(p, code)
    if (found && !taken.has(found.sticker.id)) set({ rolls: [...st.rolls, rollRow(found, scanned, converts)] })
  }
  /** Not this roll: its label was on another one, still there. That one's sticker is flagged; the real roll is picked. */
  const notThisRoll = (i: number, otherCode: string) => {
    const was = st.rolls[i]
    const found = findSticker(p, otherCode)
    if (!found) return
    set({ rolls: st.rolls.map((r, k) => (k === i ? { ...rollRow(found, false, converts), back: r.back, used: r.used } : r)), wrongLabel: [...new Set([...st.wrongLabel, was.packageId])] })
  }
  const norm = p.order.lossNormPct
  const heads = converts
    ? ['Sticker', 'Lot', 'Sent', 'Still There', 'Used', 'Back Unused', 'Process Loss', 'Damaged There', 'Whole Roll', 'Short', '']
    : ['Sticker', 'Lot', 'Sent', 'Still There', 'Back', 'As', 'Process Loss', 'Damaged There', 'Whole Roll', 'Short', '']
  const right = new Set(['Sent', 'Still There', 'Back', 'Used', 'Back Unused', 'Process Loss', 'Damaged There', 'Short'])

  return (
    <div className="space-y-2.5">
      {stillOpen && stillOpen.length > 0 && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-foreground">This receipt settles the line, but {stillOpen.length === 1 ? 'a sticker is' : 'stickers are'} still open at {workerName}. What happened?</p>
              <div className="mt-2 space-y-1.5">
                {stillOpen.map((s) => (
                  <div key={s.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold">{s.code}</span>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {fmt(s.qty)} {inUom}
                    </span>
                    <button
                      type="button"
                      className="btn-secondary h-7 px-2 text-xs"
                      onClick={() => {
                        add(s.code, true)
                        onStillOpenDone()
                      }}
                    >
                      It came back too
                    </button>
                    <button type="button" className="btn-secondary h-7 px-2 text-xs" onClick={onStillOpenDone} title="Correct what was typed as back on the other rolls: the line settles only when nothing is left there">
                      It is still there
                    </button>
                    <button
                      type="button"
                      className="btn-secondary h-7 px-2 text-xs"
                      onClick={() => {
                        const found = findSticker(p, s.code)
                        if (found && !taken.has(found.sticker.id)) set({ rolls: [...st.rolls, { ...rollRow(found, true, converts), back: '', used: '', loss: String(s.qty) }] })
                        onStillOpenDone()
                      }}
                      title="Adds it with nothing back: move the quantity to process loss or damaged, with the reason"
                    >
                      Used, lost in the process, or lost
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-muted-foreground mt-1.5 text-[11px]">It is still there: lower what was typed as back on the other rolls, so the line is not settled.</p>
            </div>
          </div>
        </div>
      )}

      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[1040px] border-collapse text-sm">
          <thead>
            <tr className="bg-secondary">
              {heads.map((h, i) => (
                <th key={`${h}-${i}`} className={`${TH} ${right.has(h) ? 'text-right' : h === 'Whole Roll' ? 'text-center' : 'text-left'}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody data-grid>
            {st.rolls.length === 0 && (
              <tr>
                <td colSpan={heads.length} className="text-muted-foreground px-3 py-3 text-xs">
                  Scan each roll that came back, or pick it from the list below when its sticker is torn.
                </td>
              </tr>
            )}
            {st.rolls.map((r, i) => {
              const over = accountedOf(r) > r.still + TOL
              const gap = unaccountedOf(r)
              // Measuring far from its sticker, with nothing said about the difference: is it another roll's sticker?
              const declared = num(r.short) + num(r.loss) + num(r.damaged) > TOL
              const far = !converts && r.whole && num(r.back) > 0 && !declared && Math.abs(r.still - num(r.back)) > (r.still * Math.max(0, norm)) / 100 + TOL
              const others = lines.flatMap((c) => c.stickers.open.filter((s) => s.id !== r.packageId && !taken.has(s.id)))
              return (
                <Fragment key={r.packageId}>
                  <tr data-grid-row className="border-border border-t align-top [&>td]:px-2 [&>td]:py-1.5">
                    <td className="whitespace-nowrap pt-2.5">
                      <span className="font-mono text-xs font-semibold">{r.code}</span>
                      {!r.scanned && <span className="badge-warning ml-1.5" title="Picked from the list: reprint its sticker after saving">Picked</span>}
                      {r.wasClosed && <span className="badge-info ml-1.5" title="Closed by count earlier: it opens again, and another closes in its place">Was by count</span>}
                      <div className="text-muted-foreground text-[11px]">{r.label}</div>
                    </td>
                    <td className="text-muted-foreground pt-2.5 text-xs">{r.lotNo || '—'}</td>
                    <td className="whitespace-nowrap pt-2.5 text-right tabular-nums">
                      {fmt(r.sent)} <span className="text-muted-foreground text-[11px]">{inUom}</span>
                    </td>
                    <td className="whitespace-nowrap pt-2.5 text-right font-semibold tabular-nums">
                      {fmt(r.still)} <span className="text-muted-foreground text-[11px] font-normal">{inUom}</span>
                    </td>
                    {converts && (
                      <td className="w-[110px]">
                        <Qty label={`${r.code}: used`} value={r.used} onChange={(v) => setRoll(i, { used: v })} uom={inUom} bad={over} />
                      </td>
                    )}
                    <td className="w-[110px]">
                      <Qty label={`${r.code}: back`} value={r.back} onChange={(v) => setRoll(i, { back: v })} uom={inUom} bad={over} />
                    </td>
                    {!converts && (
                      <td className="w-[130px]">
                        <SmartSelect className="form-input h-9" value={r.as} onChange={(e) => setRoll(i, { as: e.target.value as RollRow['as'] })} aria-label={`${r.code}: back as`}>
                          <option value="PROCESSED" data-sub="The work was done">
                            Processed
                          </option>
                          <option value="UNUSED" data-sub="Came back as it went">
                            Unused
                          </option>
                        </SmartSelect>
                      </td>
                    )}
                    <td className="w-[110px]">
                      <Qty label={`${r.code}: process loss`} value={r.loss} onChange={(v) => setRoll(i, { loss: v })} uom={inUom} />
                    </td>
                    <td className="w-[110px]">
                      <Qty label={`${r.code}: damaged there`} value={r.damaged} onChange={(v) => setRoll(i, { damaged: v })} uom={inUom} />
                    </td>
                    <td className="pt-2.5 text-center">
                      <input type="checkbox" checked={r.whole} onChange={(e) => setRoll(i, { whole: e.target.checked })} aria-label={`${r.code}: the whole roll is back`} title="Untick when part of the roll is back and the rest stays there on this sticker" />
                    </td>
                    <td className="w-[110px]">
                      {r.whole ? (
                        <Qty label={`${r.code}: short`} value={r.short} onChange={(v) => setRoll(i, { short: v })} uom={inUom} />
                      ) : (
                        <div className="text-muted-foreground pt-2.5 text-right text-[11px]" title="The rest stays there on this sticker">
                          {fmt(round3(r.still - accountedOf(r)))} {inUom} stays
                        </div>
                      )}
                    </td>
                    <td className="pt-1.5 text-right">
                      <button type="button" className="btn-ghost h-8 px-2" onClick={() => set({ rolls: st.rolls.filter((_, k) => k !== i) })} aria-label={`Take ${r.code} off`}>
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                  {(num(r.loss) > 0 || num(r.damaged) > 0 || over || far || gap > TOL) && (
                    <tr className="bg-secondary/30">
                      <td colSpan={heads.length} className="px-3 pb-2.5 pt-1.5">
                        <div className="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
                          {num(r.loss) > 0 && (
                            <label className="block min-w-0">
                              <span className="form-label">
                                Why the process loss<span className="ml-0.5 text-red-500">*</span>
                              </span>
                              <ReasonSelect reasons={reasons} kind={p.kind} value={r.lossReason} onChange={(v) => setRoll(i, { lossReason: v })} label={`${r.code}: why the process loss`} />
                            </label>
                          )}
                          {num(r.damaged) > 0 && (
                            <label className="block min-w-0">
                              <span className="form-label">
                                Why damaged there<span className="ml-0.5 text-red-500">*</span>
                              </span>
                              <ReasonSelect reasons={reasons} kind={p.kind} value={r.damagedReason} onChange={(v) => setRoll(i, { damagedReason: v })} label={`${r.code}: why damaged there`} />
                            </label>
                          )}
                          {over && <p className="self-end pb-2 text-xs text-red-500">More than the {fmt(r.still)} it holds there.</p>}
                          {gap > TOL && !over && (
                            <div className="min-w-0 sm:col-span-2">
                              <p className="text-xs text-red-500">
                                {fmt(gap)} {inUom} not accounted for: say what it is.
                              </p>
                              <div className="mt-1 flex flex-wrap gap-2">
                                <button type="button" className="btn-secondary h-7 px-2 text-xs" onClick={() => setRoll(i, { short: String(round3(num(r.short) + gap)) })} title={`Still with ${workerName}, with no sticker`}>
                                  {fmt(gap)} as short
                                </button>
                                <button type="button" className="btn-secondary h-7 px-2 text-xs" onClick={() => setRoll(i, { loss: String(round3(num(r.loss) + gap)) })}>
                                  {fmt(gap)} as process loss
                                </button>
                              </div>
                            </div>
                          )}
                          {far && (
                            <div className="min-w-0 sm:col-span-2">
                              <p className="text-xs text-amber-600">
                                Measures {fmt(num(r.back))} against {fmt(r.still)} — more than the {fmt(norm)}% the process allows. Is it another roll&apos;s sticker?
                              </p>
                              {others.length > 0 && (
                                <SmartSelect className="form-input mt-1 h-9" value="" onChange={(e) => e.target.value && notThisRoll(i, e.target.value)} aria-label={`${r.code}: the roll it really is`}>
                                  <option value="">Not this roll — it is…</option>
                                  {others.map((s) => (
                                    <option key={s.id} value={s.code} data-sub={`${fmt(s.qty)} ${inUom}${s.lotNo ? ` · lot ${s.lotNo}` : ''}`}>
                                      {s.code}
                                    </option>
                                  ))}
                                </SmartSelect>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        {pickable.length > 0 && (
          <label className="block w-full min-w-0 sm:w-72">
            <span className="form-label">Sticker torn? Pick the roll from the list</span>
            <SmartSelect className="form-input h-9" value="" onChange={(e) => e.target.value && add(e.target.value, false)} aria-label={`Pick a roll of ${p.inputItem.name} from the list`}>
              <option value="">Pick a roll…</option>
              {pickable.map(({ c, s }) => (
                <option key={s.id} value={s.code} data-sub={`${fmt(s.qty)} ${inUom}${s.lotNo ? ` · lot ${s.lotNo}` : ''} · ${c.stickers.label}`}>
                  {s.code}
                </option>
              ))}
            </SmartSelect>
          </label>
        )}
        <label className="flex items-center gap-2 pb-2 text-sm text-foreground">
          <input type="checkbox" checked={st.byCount.on} onChange={(e) => setBy({ on: e.target.checked })} />
          Some came back without a readable sticker (by count)
        </label>
      </div>

      {st.byCount.on && (
        <div className="border-border rounded-lg border bg-secondary/20 p-3">
          <div className="grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block min-w-0">
              <span className="form-label">
                Why<span className="ml-0.5 text-red-500">*</span>
              </span>
              <SmartSelect className={`form-input h-9 ${!st.byCount.reason ? 'border-amber-500/60' : ''}`} value={st.byCount.reason} onChange={(e) => setBy({ reason: e.target.value as ByCountReason })} aria-label="Why by count">
                <option value="">Pick the reason…</option>
                {BY_COUNT_REASONS.map((x) => (
                  <option key={x.value} value={x.value} data-sub={x.sub}>
                    {x.label}
                  </option>
                ))}
              </SmartSelect>
            </label>
            {!converts && (
              <label className="block min-w-0">
                <span className="form-label">Came back</span>
                <SmartSelect className="form-input h-9" value={st.byCount.as} onChange={(e) => setBy({ as: e.target.value as ByCountState['as'] })} aria-label="By count: came back as">
                  <option value="PROCESSED">Processed</option>
                  <option value="UNUSED">Unused</option>
                </SmartSelect>
              </label>
            )}
            {lots.length > 1 && (
              <label className="block min-w-0">
                <span className="form-label">
                  Lot<span className="ml-0.5 text-red-500">*</span>
                </span>
                <SmartSelect className={`form-input h-9 ${!st.byCount.lot ? 'border-amber-500/60' : ''}`} value={st.byCount.lot} onChange={(e) => setBy({ lot: e.target.value })} aria-label="By count: lot">
                  <option value="">Pick the lot…</option>
                  {lots.map((l) => (
                    <option key={l || 'none'} value={l}>
                      {l || 'No lot'}
                    </option>
                  ))}
                  <option value={LOT_NOT_KNOWN} data-sub="Closes across the lots, oldest first">
                    Lot not known
                  </option>
                </SmartSelect>
              </label>
            )}
            {lines.length > 1 && (
              <label className="block min-w-0">
                <span className="form-label">
                  Challan<span className="ml-0.5 text-red-500">*</span>
                </span>
                <SmartSelect className={`form-input h-9 ${!st.byCount.challanLineId ? 'border-amber-500/60' : ''}`} value={st.byCount.challanLineId} onChange={(e) => setBy({ challanLineId: e.target.value })} aria-label="By count: challan">
                  <option value="">Pick the challan…</option>
                  {lines.map((c) => (
                    <option key={c.id} value={c.id} data-sub={`${fmt(c.out)} ${inUom} out`}>
                      {c.stickers.label}
                    </option>
                  ))}
                </SmartSelect>
              </label>
            )}
          </div>
          <div className="mt-2.5">
            <span className="form-label">Each roll that came back ({converts ? outUom : inUom}): one new sticker each</span>
            <div className="mt-1 flex flex-wrap items-start gap-2">
              {st.byCount.rolls.map((x, k) => (
                <div key={k} className="w-36">
                  <div className="flex items-center gap-1">
                    <Qty
                      label={`By count: roll ${k + 1}`}
                      value={x.qty}
                      onChange={(v) => setBy({ rolls: st.byCount.rolls.map((y, j) => (j === k ? { ...y, qty: v } : y)) })}
                      uom={converts ? outUom : inUom}
                    />
                    {st.byCount.rolls.length > 1 && (
                      <button type="button" className="btn-ghost h-8 px-1.5" onClick={() => setBy({ rolls: st.byCount.rolls.filter((_, j) => j !== k) })} aria-label={`Take roll ${k + 1} off`}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                  {lines.length > 1 && (
                    <label className="text-muted-foreground mt-1 flex items-center gap-1 text-[11px]">
                      <input type="checkbox" checked={x.joined} onChange={(e) => setBy({ rolls: st.byCount.rolls.map((y, j) => (j === k ? { ...y, joined: e.target.checked } : y)) })} />
                      Joined from two challans
                    </label>
                  )}
                  {x.joined &&
                    lines.map((c) => (
                      <div key={c.id} className="mt-1">
                        <span className="text-muted-foreground text-[10px]">{c.stickers.label}</span>
                        <Qty
                          label={`Roll ${k + 1}: part from ${c.stickers.label}`}
                          value={x.parts[c.id] ?? ''}
                          onChange={(v) => setBy({ rolls: st.byCount.rolls.map((y, j) => (j === k ? { ...y, parts: { ...y.parts, [c.id]: v } } : y)) })}
                          uom={converts ? outUom : inUom}
                        />
                      </div>
                    ))}
                </div>
              ))}
              <button type="button" className="btn-secondary h-9 px-2.5 text-xs" onClick={() => setBy({ rolls: [...st.byCount.rolls, { qty: '', joined: false, parts: {} }] })}>
                <Plus size={13} /> Roll
              </button>
            </div>
          </div>
          <div className="mt-2.5 grid grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block min-w-0">
              <span className="form-label">Process loss on these</span>
              <Qty label="By count: process loss" value={st.byCount.loss} onChange={(v) => setBy({ loss: v })} uom={inUom} />
            </label>
            {num(st.byCount.loss) > 0 && (
              <label className="block min-w-0">
                <span className="form-label">
                  Why<span className="ml-0.5 text-red-500">*</span>
                </span>
                <ReasonSelect reasons={reasons} kind={p.kind} value={st.byCount.lossReason} onChange={(v) => setBy({ lossReason: v })} label="By count: why the process loss" />
              </label>
            )}
          </div>
          <p className="text-muted-foreground mt-2 text-[11px]">The rolls still there are closed for the same quantity, oldest first, within the lot and challan.</p>
        </div>
      )}

      {lines.some((c) => c.stickers.shortHeld > TOL) && (
        <div className="border-border rounded-lg border p-3">
          <span className="text-xs font-medium text-foreground">Short held from before, with no sticker</span>
          <div className="mt-1.5 space-y-2">
            {lines
              .filter((c) => c.stickers.shortHeld > TOL)
              .map((c) => {
                const k = st.shorts.findIndex((x) => x.challanLineId === c.id)
                const sc = k >= 0 ? st.shorts[k] : null
                const setShort = (patch: Partial<ShortClear>) => set({ shorts: st.shorts.map((x, j) => (j === k ? { ...x, ...patch } : x)) })
                return (
                  <div key={c.id} className="grid grid-cols-1 items-end gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="text-sm">
                      <span className="font-semibold tabular-nums text-amber-600">
                        {fmt(c.stickers.shortHeld)} {inUom}
                      </span>{' '}
                      <span className="text-muted-foreground">short on {c.stickers.label}</span>
                      {!sc && (
                        <button type="button" className="btn-ghost ml-2 h-7 px-2 text-xs" onClick={() => set({ shorts: [...st.shorts, { challanLineId: c.id, qty: String(c.stickers.shortHeld), as: 'LOSS', reason: '' }] })}>
                          Clear it
                        </button>
                      )}
                    </div>
                    {sc && (
                      <>
                        <Qty label={`Short on ${c.stickers.label}: cleared`} value={sc.qty} onChange={(v) => setShort({ qty: v })} uom={inUom} />
                        <SmartSelect className="form-input h-9" value={sc.as} onChange={(e) => setShort({ as: e.target.value as ShortClear['as'] })} aria-label={`Short on ${c.stickers.label}: as`}>
                          <option value="LOSS" data-sub="Lost in the process">
                            Process loss
                          </option>
                          <option value="LOST" data-sub="Never coming back">
                            Write off as lost
                          </option>
                        </SmartSelect>
                        <div className="flex items-center gap-1">
                          <div className="min-w-0 flex-1">
                            <ReasonSelect reasons={reasons} kind={p.kind} value={sc.reason} onChange={(v) => setShort({ reason: v })} label={`Short on ${c.stickers.label}: why`} />
                          </div>
                          <button type="button" className="btn-ghost h-8 px-1.5" onClick={() => set({ shorts: st.shorts.filter((_, j) => j !== k) })} aria-label="Do not clear it">
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
          </div>
          <p className="text-muted-foreground mt-1.5 text-[11px]">If it came back after all, receive it by count above: that clears the short.</p>
        </div>
      )}

      {converts && st.rolls.some((r) => num(r.used) > 0) && (
        <div>
          <span className="form-label">What it was made into ({outUom}): one box per new sticker</span>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {st.madeInto.map((x, k) => (
              <div key={k} className="flex w-36 items-center gap-1">
                <Qty label={`Made into: sticker ${k + 1}`} value={x} onChange={(v) => set({ madeInto: st.madeInto.map((y, j) => (j === k ? v : y)) })} uom={outUom} />
                {st.madeInto.length > 1 && (
                  <button type="button" className="btn-ghost h-8 px-1.5" onClick={() => set({ madeInto: st.madeInto.filter((_, j) => j !== k) })} aria-label={`Take sticker ${k + 1} off`}>
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
            <button type="button" className="btn-secondary h-9 px-2.5 text-xs" onClick={() => set({ madeInto: [...st.madeInto, ''] })}>
              <Plus size={13} /> Sticker
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The scan box over Receive back: each code goes to the line it is on. */
export function ScanBox({ value, onChange, onScan, note }: { value: string; onChange: (v: string) => void; onScan: () => void; note: { ok: boolean; text: string } | null }) {
  return (
    <div className="mb-3 flex flex-wrap items-end gap-3">
      <label className="block w-full min-w-0 sm:w-80">
        <span className="form-label">Scan a sticker</span>
        <div className="relative">
          <ScanLine size={15} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            className="form-input pl-8 font-mono placeholder:font-sans placeholder:text-muted-foreground/60"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                e.stopPropagation()
                onScan()
              }
            }}
            placeholder="Scan or type PK-…, then Enter"
            aria-label="Scan a sticker"
          />
        </div>
      </label>
      {note && <p className={`pb-2 text-xs ${note.ok ? 'text-emerald-600' : 'text-red-500'}`}>{note.text}</p>}
    </div>
  )
}
