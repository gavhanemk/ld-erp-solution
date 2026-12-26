'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Info, Loader2, Printer, Tags } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { itemShade, type ShadeFields } from '@/lib/items'
import { FormFrame } from '@/components/ui/FormFrame'
import { StepInput } from '@/components/ui/StepInput'
import { PACK_TYPES, openPrintTab, printLabels, qtyText } from './packageTypes'
import { PackageRows, emptyRow, notesOf, rowsOf, sizesOf, type SizeRow } from './PackageRows'

/** The inward documents the sticker window opens after. */
export type InwardSource = 'GRN' | 'STOCK_IN' | 'OPENING' | 'CUSTOMER_GRN' | 'JOB_WORK_RETURN' | 'MR_RETURN' | 'SUPPLIER_REPLACEMENT'

/** What the window is for: a document, and — for a return from the floor — what came back on it. */
export interface InwardRef {
  type: InwardSource
  id: string
  lines?: Array<{
    itemId: string
    warehouseId: string
    ownership: 'OWNED' | 'CUSTOMER_OWNED'
    ownerCustomerId: string | null
    qty: number
  }>
  /** Opened by hand ("Print stickers"), so it says so when there is nothing left, rather than not opening. */
  explicit?: boolean
}

/** Stock to sticker: one item in one store, and how much of it can be. */
export interface LabelTarget extends ShadeFields {
  itemId: string
  item: string
  itemCode: string
  unit: string
  warehouseId: string
  store: string
  ownership: 'OWNED' | 'CUSTOMER_OWNED'
  ownerCustomerId: string | null
  owner?: string | null
  grnLineId?: string | null
  /** The lot the stock came in with (the lots register): its stickers carry it. Never typed. */
  lotNo?: string | null
  /** The lot was given when it came in: shown, not edited. */
  lotLocked?: boolean
  packType: string
  /** What one sticker usually holds: the item's own setting, or 1 for a roll or box. */
  perPack?: number | null
  /** How much can be stickered. */
  max: number
  /** Where it came in, for the window's title: GRN-0004. */
  sourceRef?: string | null
  /** What one unit holds, when the item says: 144 pcs to a box. */
  content?: { each: number; unit: string } | null
}

interface Plan {
  sourceRef: string
  targets: Array<LabelTarget & { key: string; qtys: number[] }>
  untracked: Array<{ itemId: string; code: string; name: string; category: string }>
}

/**
 * How one item's stock goes on stickers: all on one, a pack a sticker (the
 * item's own pack size), so many of so much, or each package's own size.
 */
type Mode = 'one' | 'pack' | 'custom' | 'sizes'

interface Row {
  mode: Mode
  skip: boolean
  /** Custom: what one sticker holds. */
  each: string
  /** Custom: how many; empty is as many as it takes to cover everything. */
  count: string
  /** Each package's own size, for rolls of 48 m, 51 m… */
  list: SizeRow[]
  /** Changed by hand: a custom size is remembered as the item's usual. */
  changed: boolean
}

const r3 = (n: number) => Math.round(n * 1000) / 1000
/** An item in a sentence, with its design and colour: "Cotton Twill (Design No: 1164 · Colour: Navy)". */
const named = (t: { item: string } & ShadeFields) => (itemShade(t) ? `${t.item} (${itemShade(t)})` : t.item)
const many = (packType: string) => (PACK_TYPES.find((p) => p.value === packType) ?? PACK_TYPES[6]).many
const one = (packType: string) => (PACK_TYPES.find((p) => p.value === packType) ?? PACK_TYPES[6]).one

/** Everything, at so much a sticker: 12 at 1 → twelve 1s; 25 at 10 → 10, 10, 5. */
function cover(max: number, each: number): number[] {
  if (!(each > 0) || !(max > 0)) return []
  if (each >= max) return [r3(max)]
  const n = Math.floor(max / each + 1e-9)
  if (n > 500) return []
  const out = Array.from({ length: n }, () => r3(each))
  const rest = r3(max - n * each)
  if (rest >= 0.0105) out.push(rest)
  else if (rest > 0) out[out.length - 1] = r3(out[out.length - 1] + rest)
  return out
}

/** The item's own pack size, when it is less than all of it: "4 × 25 pcs" is a choice worth a button. */
const packOf = (t: LabelTarget) => (t.perPack && t.perPack > 0 && t.perPack < t.max - 1e-9 ? t.perPack : null)

function qtysOf(t: LabelTarget, r: Row): number[] {
  if (r.skip) return []
  if (r.mode === 'one') return [r3(t.max)]
  if (r.mode === 'pack') return cover(t.max, packOf(t) ?? t.max)
  if (r.mode === 'sizes') return sizesOf(r.list)
  const each = Number(r.each)
  const count = Math.floor(Number(r.count) || 0)
  return count > 0 ? (each > 0 ? Array.from({ length: Math.min(count, 500) }, () => r3(each)) : []) : cover(t.max, each)
}

/** How an item starts: as the inward listed it, else a pack a sticker when the item has a pack size, else all on one. */
function startRow(t: LabelTarget, suggested?: number[]): Row {
  const base: Row = { mode: 'one', skip: false, each: '', count: '', list: [], changed: false }
  if (suggested?.length) {
    const same = suggested.slice(0, -1).every((x) => x === suggested[0])
    if (!same) return { ...base, mode: 'sizes', list: rowsOf(suggested) }
    if (suggested.length === 1 && Math.abs(suggested[0] - t.max) < 1e-9) return base
    if (packOf(t) && suggested[0] === packOf(t)) return { ...base, mode: 'pack' }
    return { ...base, mode: 'custom', each: String(suggested[0]) }
  }
  const pack = packOf(t)
  if (!pack) return base
  // Too many to cover in one go — 1,211 rolls on the rack: what each holds is known, how many to print now is asked.
  return cover(t.max, pack).length ? { ...base, mode: 'pack' } : { ...base, mode: 'custom', each: String(pack), count: '' }
}

/** One item's plan in a few words: "4 stickers · 25 pcs each". */
function said(t: LabelTarget, r: Row, qtys: number[]) {
  if (r.skip) return 'Skipped'
  if (!qtys.length) return r.mode === 'sizes' ? `Type what is in each ${one(t.packType)}` : 'Say how many'
  const n = `${qtys.length} ${qtys.length === 1 ? 'sticker' : 'stickers'}`
  if (r.mode === 'sizes') return `${n} · ${qtys.map(qtyText).join(', ')} ${t.unit}`
  const last = qtys[qtys.length - 1]
  return qtys.length > 1 && last !== qtys[0] ? `${n} · ${qtyText(qtys[0])} ${t.unit} each, last ${qtyText(last)}` : `${n} · ${qtyText(qtys[0])} ${t.unit}${qtys.length > 1 ? ' each' : ''}`
}

/**
 * The one sticker window (26 Dec 2026, the owner: less to type, fewer words):
 * after stock comes in, from Packaging pending — one row or several ticked —
 * and from the requisition window. Each item starts worked out from the item
 * (its pack size, or all on one sticker), so the usual case is one press; the
 * lot is the one its stock came in with, never typed. Several items go one at
 * a time — Next, Next — and every sticker is made and printed together at the
 * end, so Back changes nothing already made. Later leaves the stock without
 * stickers, under Stickers → Packaging pending.
 */
export function InwardStickers({
  source,
  targets: given,
  onClose,
  onDone,
}: {
  /** After an inward: the document, its lines read from the server. */
  source?: InwardRef
  /** From Packaging pending or a requisition: the stock to sticker, already known. */
  targets?: LabelTarget[]
  onClose: () => void
  /** The message, and the packages made, so they can be printed again. */
  onDone: (message: string, ids: string[]) => void
}) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [rows, setRows] = useState<Record<string, Row>>({})
  /** The item being looked at, by its place in the plan. */
  const [at, setAt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nextRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (given) {
      const targets = given.map((t, i) => ({ ...t, key: `${t.itemId}-${t.warehouseId}-${t.lotNo ?? ''}-${t.grnLineId ?? i}`, qtys: [] as number[] }))
      setPlan({ sourceRef: given.length === 1 ? (given[0]?.sourceRef ?? '') : '', targets, untracked: [] })
      setRows(Object.fromEntries(targets.map((t) => [t.key, startRow(t)])))
      return
    }
    if (!source) return onClose()
    let live = true
    api
      .post<{ data: Plan }>('/packages/plan', { sourceType: source.type, sourceId: source.id, lines: source.lines })
      .then((res) => {
        if (!live) return
        // Nothing to sticker and nothing to explain: no window at all, unless
        // somebody asked for it — then it says why there is nothing.
        if (!res.data.targets.length && !res.data.untracked.length && !source.explicit) return onClose()
        setPlan(res.data)
        setRows(Object.fromEntries(res.data.targets.map((t) => [t.key, startRow(t, t.qtys)])))
      })
      // The document is saved either way; a window that cannot open is not worth an error over it.
      .catch(() => live && onClose())
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.type, source?.id])

  const set = (key: string, patch: Partial<Row>, byHand = true) => setRows((p) => ({ ...p, [key]: { ...p[key], ...patch, changed: byHand || p[key].changed } }))

  const all = useMemo(
    () =>
      (plan?.targets ?? []).map((t) => {
        const r = rows[t.key]
        const qtys = r ? qtysOf(t, r) : []
        const total = r3(qtys.reduce((s, q) => s + q, 0))
        const problem = !r || r.skip
          ? null
          : !qtys.length
            ? `${named(t)}: ${r.mode === 'sizes' ? 'type what is in each' : 'say how many stickers'}.`
            : total > t.max + 1e-9
              ? `${named(t)}: that is ${qtyText(total)} ${t.unit}; only ${qtyText(t.max)} can have stickers.`
              : null
        return { t, r, qtys, total, problem }
      }),
    [plan, rows],
  )
  const picked = all.filter((x) => x.r && !x.r.skip)
  const stickers = picked.reduce((s, p) => s + p.qtys.length, 0)
  const n = all.length
  const cur = all[Math.min(at, Math.max(0, n - 1))]
  const last = at >= n - 1
  const blocker = !picked.length ? 'Nothing to print: every item is skipped.' : (picked.find((p) => p.problem)?.problem ?? (stickers > 500 ? 'Up to 500 stickers at a time.' : null))

  // The step's main button has the cursor, so Enter goes on to the next item.
  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true })
  }, [at, plan])

  const print = async () => {
    if (!plan || blocker) return
    setSaving(true)
    setError(null)
    // Opened on the click itself: a tab opened after the save is blocked as a pop-up.
    const tab = openPrintTab()
    try {
      const groups = picked.map(({ t, r, qtys }) => ({
        itemId: t.itemId,
        warehouseId: t.warehouseId,
        ownership: t.ownership,
        ownerCustomerId: t.ownerCustomerId,
        grnLineId: t.grnLineId ?? null,
        packType: t.packType,
        qtys,
        // The lot its stock came in with; none when it never had one.
        lotNo: t.lotNo ?? null,
        // A size typed here is remembered for the item; all on one, or each package's own size, is not.
        remember: r.changed && r.mode === 'custom',
        ...(r.mode === 'sizes' && notesOf(r.list).some(Boolean) ? { notesEach: notesOf(r.list) } : {}),
      }))
      const ids: string[] = []
      let message = ''
      if (source) {
        const res = await api.post<{ message: string; data: Array<{ id: string }> }>('/packages/batch', { sourceType: source.type, sourceId: source.id, groups })
        ids.push(...res.data.map((p) => p.id))
        message = res.message
      } else {
        for (const g of groups) {
          const res = await api.post<{ message: string; data: Array<{ id: string }> }>('/packages', g)
          ids.push(...res.data.map((p) => p.id))
          message = groups.length > 1 ? `${ids.length} stickers made for ${groups.length} items.` : res.message
        }
      }
      printLabels(ids, tab)
      onDone(`${message} The stickers have opened in a new tab: press Print there.`, ids)
    } catch (err) {
      tab?.close()
      setError(err instanceof ApiError ? err.message : 'Could not make the stickers. Is the API running?')
    } finally {
      setSaving(false)
    }
  }

  if (!plan) {
    return (
      <FormFrame icon={Tags} title="Make stickers" subtitle="Getting them ready…" onClose={onClose} primary={null} width="max-w-md" sheet>
        <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
          <Loader2 size={16} className="animate-spin" /> One moment…
        </div>
      </FormFrame>
    )
  }

  /** On to the next item; on the last, make and print them all. A step with something missing stays. */
  const next = () => {
    if (cur?.problem) return setError(cur.problem)
    setError(null)
    if (last) return blocker ? setError(blocker) : void print()
    setAt((i) => i + 1)
  }

  const primary = !n ? (
    <button type="button" className="btn-primary" onClick={onClose}>
      Close
    </button>
  ) : last ? (
    <button ref={nextRef} type="button" className="btn-primary" onClick={next} disabled={saving}>
      {saving ? <Loader2 size={15} className="animate-spin" /> : <Printer size={15} />}
      Print {stickers || ''} {stickers === 1 ? 'sticker' : 'stickers'}
    </button>
  ) : (
    <button ref={nextRef} type="button" className="btn-primary" onClick={next}>
      Next <ArrowRight size={15} />
    </button>
  )

  const choice = (on: boolean) =>
    `rounded-lg border px-3 py-2 text-left text-sm transition-colors ${on ? 'border-primary bg-primary/10 text-foreground ring-1 ring-primary/30' : 'border-border bg-card text-foreground hover:border-primary/40'}`

  return (
    <FormFrame
      icon={Tags}
      title={plan.sourceRef ? `Stickers for ${plan.sourceRef}` : 'Make stickers'}
      subtitle={n > 1 ? `${n} items · ${stickers} ${stickers === 1 ? 'sticker' : 'stickers'} so far` : cur ? `${qtyText(cur.t.max)} ${cur.t.unit} · ${cur.t.store}` : undefined}
      onClose={onClose}
      busy={saving}
      error={error}
      width="max-w-2xl"
      sheet
      primary={primary}
      primaryInHeader={false}
      footer={
        <>
          {n > 1 && at > 0 && (
            <button type="button" className="btn-secondary" onClick={() => (setError(null), setAt((i) => i - 1))} disabled={saving}>
              <ArrowLeft size={15} /> Back
            </button>
          )}
          {n > 0 && (
            <button type="button" className="btn-secondary" onClick={onClose} disabled={saving}>
              Later
            </button>
          )}
        </>
      }
      footerNote={n > 1 ? `Item ${Math.min(at, n - 1) + 1} of ${n}` : null}
    >
      {!n && !plan.untracked.length && (
        <p className="text-muted-foreground py-4 text-center text-sm">Nothing left to sticker on {plan.sourceRef || 'this'}: it all has stickers, or has been used.</p>
      )}

      {/* Several items: each one, done or to do; any is a press away. */}
      {n > 1 && (
        <div className="flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Items">
          {all.map((x, i) => (
            <button
              key={x.t.key}
              type="button"
              role="tab"
              aria-selected={i === at}
              onClick={() => (setError(null), setAt(i))}
              className={`flex min-w-[9rem] max-w-[13rem] shrink-0 items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs ${
                i === at ? 'border-primary bg-primary/10' : 'border-border bg-card hover:border-primary/40'
              }`}
            >
              <span
                className={`mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${
                  x.r?.skip ? 'bg-secondary text-muted-foreground' : i < at && !x.problem ? 'bg-emerald-500 text-white' : i === at ? 'bg-primary text-primary-foreground' : 'bg-secondary text-foreground'
                }`}
              >
                {i < at && !x.r?.skip && !x.problem ? <Check size={10} /> : i + 1}
              </span>
              <span className="min-w-0">
                <span className="text-foreground block truncate font-medium">{x.t.itemCode}</span>
                <span className={`block truncate ${x.problem && i < at ? 'warn-text' : 'text-muted-foreground'}`}>{x.r ? said(x.t, x.r, x.qtys) : ''}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {cur && cur.r && (
        <section className="form-section border-border bg-card space-y-4 rounded-xl border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-foreground text-base font-semibold">
                {cur.t.item} <span className="text-muted-foreground font-mono text-xs font-normal">{cur.t.itemCode}</span>
              </div>
              {itemShade(cur.t) && <div className="text-muted-foreground text-xs">{itemShade(cur.t)}</div>}
              {cur.t.lotNo && (
                <div className="text-muted-foreground mt-1 text-xs" title="The lot it came in with. Its stickers carry it.">
                  Lot <span className="text-foreground font-mono">{cur.t.lotNo}</span>
                </div>
              )}
            </div>
            <div className="text-right">
              <div className="text-foreground text-lg font-semibold tabular-nums">
                {qtyText(cur.t.max)} <span className="text-muted-foreground text-sm font-normal">{cur.t.unit}</span>
              </div>
              <div className="text-muted-foreground text-xs">
                {cur.t.store}
                {cur.t.owner ? ` · ${cur.t.owner}'s` : ''}
              </div>
            </div>
          </div>

          {cur.r.skip ? (
            <p className="text-muted-foreground rounded-lg border border-dashed border-border px-3 py-3 text-sm">No stickers for this item now. It stays under Packaging pending.</p>
          ) : (
            <>
              {/* The usual ways it is packed, each one press. */}
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="How it is packed">
                <button type="button" role="radio" aria-checked={cur.r.mode === 'one'} className={choice(cur.r.mode === 'one')} onClick={() => set(cur.t.key, { mode: 'one' }, false)}>
                  <span className="block font-semibold">1 sticker</span>
                  <span className="text-muted-foreground text-xs">
                    all {qtyText(cur.t.max)} {cur.t.unit} in one {one(cur.t.packType)}
                  </span>
                </button>
                {packOf(cur.t) && (
                  <button type="button" role="radio" aria-checked={cur.r.mode === 'pack'} className={choice(cur.r.mode === 'pack')} onClick={() => set(cur.t.key, { mode: 'pack' }, false)}>
                    <span className="block font-semibold">{cover(cur.t.max, packOf(cur.t)!).length || '—'} stickers</span>
                    <span className="text-muted-foreground text-xs">
                      {qtyText(packOf(cur.t)!)} {cur.t.unit} a {one(cur.t.packType)}, as usual
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="radio"
                  aria-checked={cur.r.mode === 'custom' || cur.r.mode === 'sizes'}
                  className={choice(cur.r.mode === 'custom' || cur.r.mode === 'sizes')}
                  onClick={() => set(cur.t.key, { mode: cur.r!.mode === 'sizes' ? 'sizes' : 'custom', each: cur.r!.each || String(packOf(cur.t) ?? '') }, false)}
                >
                  <span className="block font-semibold">Other</span>
                  <span className="text-muted-foreground text-xs">so many of so much</span>
                </button>
              </div>

              {cur.r.mode === 'custom' && (
                <div className="flex flex-wrap items-end gap-3">
                  <label className="block">
                    <span className="form-label">Stickers</span>
                    <StepInput
                      className="form-input h-10 w-24 text-right"
                      value={cur.r.count || (cur.qtys.length ? String(cur.qtys.length) : '')}
                      onValueChange={(v) => set(cur.t.key, { count: v })}
                      min={1}
                      aria-label={`How many stickers for ${cur.t.item}`}
                    />
                  </label>
                  <span className="text-muted-foreground pb-2.5">×</span>
                  <label className="block">
                    <span className="form-label">On each</span>
                    <div className="relative w-32">
                      <StepInput
                        className="form-input h-10 pr-10 text-right"
                        value={cur.r.each}
                        // A new amount a sticker: cover everything again, unless a count was typed.
                        onValueChange={(v) => set(cur.t.key, { each: v })}
                        decimals
                        aria-label={`How much on each sticker for ${cur.t.item}`}
                      />
                      <span className="text-muted-foreground pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs">{cur.t.unit}</span>
                    </div>
                  </label>
                  <button type="button" className="text-primary pb-2.5 text-sm font-medium hover:underline" onClick={() => set(cur.t.key, { mode: 'sizes', list: rowsOf(cur.qtys.length ? cur.qtys : [cur.t.max]) })}>
                    {many(cur.t.packType).replace(/^./, (c) => c.toUpperCase())} of different sizes
                  </button>
                </div>
              )}
              {cur.r.mode === 'sizes' && (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="form-label mb-0">What is in each {one(cur.t.packType)}</span>
                    <button type="button" className="text-primary text-sm font-medium hover:underline" onClick={() => set(cur.t.key, { mode: 'custom', each: String(cur.qtys[0] ?? packOf(cur.t) ?? ''), count: '' })}>
                      All the same size
                    </button>
                  </div>
                  <PackageRows rows={cur.r.list.length ? cur.r.list : [emptyRow()]} onChange={(list) => set(cur.t.key, { list })} unit={cur.t.unit} idPrefix={`inward-${cur.t.key}`} />
                </div>
              )}
            </>
          )}

          <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <span className={`flex items-center gap-1.5 text-sm font-medium ${cur.r.skip ? 'text-muted-foreground' : cur.problem ? 'warn-text' : 'text-foreground'}`}>
              <Tags size={14} className="text-primary shrink-0" />
              {said(cur.t, cur.r, cur.qtys)}
              {!cur.r.skip && cur.total > 0 && cur.total < cur.t.max - 0.0005 && (
                <span className="text-muted-foreground font-normal">
                  · {qtyText(r3(cur.t.max - cur.total))} {cur.t.unit} stays without a sticker
                </span>
              )}
            </span>
            <button type="button" className="text-muted-foreground hover:text-foreground text-sm hover:underline" onClick={() => set(cur.t.key, { skip: !cur.r!.skip }, false)}>
              {cur.r.skip ? 'Make stickers for this item' : 'Skip this item'}
            </button>
          </div>
        </section>
      )}

      {plan.untracked.length > 0 && (
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <Info size={13} className="mt-0.5 shrink-0" />
          No stickers for {plan.untracked.map((u) => u.name).join(', ')}: switched off for {[...new Set(plan.untracked.map((u) => u.category))].join(', ')} in Masters → Item Categories.
        </p>
      )}
      {n > 1 && blocker && last && <p className="warn-text text-xs">{blocker}</p>}
    </FormFrame>
  )
}
