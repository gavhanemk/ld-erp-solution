'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, Loader2, Plus, Printer, RotateCw, Tags, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { roundDownToPlaces } from '@ld-erp/shared'
import { StepInput } from '@/components/ui/StepInput'
import { Scanner } from '@/components/packages/Scanner'
import { FifoOverride } from '@/components/packages/FifoOverride'
import { openPrintTab, printLabels } from '@/components/packages/packageTypes'
import { SheetModeProvider } from '@/components/print/sheetMode'
import { SheetFit } from '@/components/print/preview/PreviewConfirmDialog'
import { MaterialIssueDocument, type MaterialIssuePrint } from '@/components/print/docs/MaterialIssueDocument'
import { fillLine, pickQuery, type LooseStock, type RackSticker, type Receivers } from './IssueLines'
import { r3, type PlanRow } from './processPlan'
import type { IssueCart, IssueWay } from './issueCart'

/*
 * The Material Issue window in three steps (28 Dec 2026, the owner's designs: "Change only the layout,
 * wording and steps. Keep all stock, sticker, reserve, indent and issue logic as it is"):
 *
 *   1 Choose material — the materials on the left, one at a time on the right, each its own way
 *   2 Check slip      — the issue slip as it will print; nothing leaves the store yet
 *   3 Issued          — what went, and the stickers and slip to print
 *
 * Every quantity, sticker and rule is the issue list's (issueCart) and the server's, as before: this
 * file only lays them out. On a phone the list and the material take the screen in turn.
 */

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const num = (v: string) => (v.trim() === '' ? 0 : Number(v))
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' }) : null)
/** A sticker's own number, its item's code left off: "2627-00642" for BUT-001/14L-BR-2627-00642. */
const ownNumber = (code: string, itemCode: string) => (code.startsWith(`${itemCode}-`) ? code.slice(itemCode.length + 1) : code)
const materials = (n: number) => `${n} ${n === 1 ? 'material' : 'materials'}`

/** What the stickers of an item are called in its stores: "rolls", "boxes"; "stickers" when the store does not say. */
function packWord(r: PlanRow) {
  const said = r.stores.find((s) => s.packs)?.packs ?? ''
  let w = said.replace(/^[\d.,\s]+/, '').trim().toLowerCase()
  if (!w) return 'stickers'
  if (!/s$/.test(w)) w = /x$/.test(w) ? `${w}es` : `${w}s`
  return w
}

const WAYS: Record<IssueWay, { title: string; sub: string }> = {
  qty: { title: 'Type quantity', sub: 'How much to hand over' },
  sticker: { title: 'Scan or tick', sub: 'One sticker at a time' },
  multi: { title: 'Scan many', sub: 'All together, then add' },
}

/** How much of an item is on the list now: its typed quantity, or its stickers. */
export function enteredOf(cart: IssueCart, r: PlanRow, way: IssueWay) {
  return way === 'qty' ? num(cart.typed[r.l.id] ?? '') : cart.onList(r.l.id)
}

/** The items going at Check slip: something entered, kept in this issue, and still owed. */
export function goingRows(cart: IssueCart, rows: PlanRow[], wayOf: (r: PlanRow) => IssueWay) {
  return rows.filter((r) => r.owed > 0 && cart.selected[r.l.id] && enteredOf(cart, r, wayOf(r)) > 0)
}

export type IssueStep = 'choose' | 'check' | 'done'

/** The three steps, beside the title: done ones ticked, the one on in colour. */
export function IssueStepper({ step, className = '' }: { step: IssueStep; className?: string }) {
  const steps: Array<[IssueStep, string]> = [
    ['choose', 'Choose material'],
    ['check', 'Check slip'],
    ['done', 'Issued'],
  ]
  const at = steps.findIndex(([s]) => s === step)
  return (
    <ol className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${className}`} aria-label="Steps" data-issue-steps>
      {steps.map(([s, label], i) => {
        const done = i < at || (step === 'done' && i === at)
        const on = i === at
        return (
          <li key={s} className="flex items-center gap-2" aria-current={on ? 'step' : undefined}>
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                done || on ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground'
              }`}
            >
              {done ? <Check size={13} /> : i + 1}
            </span>
            <span className={on ? 'font-medium text-foreground' : 'text-muted-foreground'}>{label}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** While the requisition is read. */
export function IssueLoading() {
  return (
    <div className="rounded-xl border border-border bg-card p-5" aria-busy>
      {[0, 1, 2].map((i) => (
        <div key={i} className="mb-4 flex items-center gap-3">
          <span className="skeleton h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <span className="skeleton block h-3 w-1/3 rounded" />
            <span className="skeleton block h-2.5 w-2/3 rounded" />
          </div>
        </div>
      ))}
      <p className="text-sm text-muted-foreground">Getting the materials…</p>
    </div>
  )
}

/** Everything on the requisition is issued. */
export function IssueAllDone({ count, department, slipHref }: { count: number; department: string; slipHref: string }) {
  return (
    <div className="mx-auto max-w-md rounded-xl border border-border bg-card px-6 py-8 text-center" data-issue-all-done>
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
        <Check size={26} />
      </span>
      <h3 className="mt-4 text-lg font-semibold text-foreground">All {materials(count)} are issued</h3>
      <p className="mt-1 text-sm text-muted-foreground">{department} has everything it asked for.</p>
      <a href={slipHref} target="_blank" rel="noreferrer" className="btn-secondary mt-5 inline-flex">
        <Printer size={15} /> See issued slips
      </a>
    </div>
  )
}

/**
 * Step 1: the materials, one at a time. The list says where each stands; the material on the right
 * asks how it goes (where it can go more than one way), then takes a quantity, its rolls ticked or
 * scanned, or a run of scans. Not now leaves it out of this issue; Next moves on.
 */
export function IssueChoose({
  mrId,
  rows,
  cart,
  byQuantity,
  wayOf,
  waysOf,
  loose,
  canIssue,
  blockedWhy,
  active,
  onActive,
  phoneItem,
  onPhoneItem,
  skipped,
  onSkip,
  onMakeStickers,
  onReserve,
  onIndent,
}: {
  mrId: string
  rows: PlanRow[]
  cart: IssueCart
  byQuantity: Set<string>
  wayOf: (r: PlanRow) => IssueWay
  waysOf: (r: PlanRow) => IssueWay[]
  loose: LooseStock[]
  canIssue: boolean
  blockedWhy: ReactNode
  /** The material shown on the right. */
  active: string | null
  onActive: (lineId: string) => void
  /** On a phone: the material is on the screen, not the list. */
  phoneItem: boolean
  onPhoneItem: (on: boolean) => void
  /** Materials put aside with Not now. */
  skipped: Set<string>
  onSkip: (lineId: string, on: boolean) => void
  onMakeStickers: (r: PlanRow, stock: LooseStock) => void
  onReserve: () => void
  onIndent: () => void
}) {
  const [rack, setRack] = useState<Record<string, RackSticker[] | 'loading'>>({})
  const [filling, setFilling] = useState<string | null>(null)
  const [receivers, setReceivers] = useState<Receivers | null>(null)
  /** Gives Scan many's box the cursor back after a sticker was taken off. */
  const [focusKey, setFocusKey] = useState(0)
  const r = rows.find((x) => x.l.id === active) ?? rows[0]
  const way = r ? wayOf(r) : 'qty'
  const stickerStores = (x: PlanRow) => x.stores.filter((s) => s.packN > 0 && s.free > 0)

  // A roll kept tracked on the floor goes to somebody: the department, or one of its contractors.
  const needReceivers = cart.picks.some((p) => p.onFloor)
  useEffect(() => {
    if (!needReceivers || receivers) return
    api
      .get<{ data: Receivers }>(`/packages/requisitions/${mrId}/receivers`)
      .then((x) => setReceivers(x.data))
      .catch(() => setReceivers({ department: { id: '', name: 'the department' }, contractors: [] }))
  }, [needReceivers, receivers, mrId])

  // The rolls of the material on the right, oldest first, read when it is ticked or scanned one at a time.
  const listKey = r && way === 'sticker' && canIssue && r.owed > 0 ? `${r.l.id}|${stickerStores(r).map((s) => `${s.id}:${s.packN}:${s.free}`).join(',')}` : null
  useEffect(() => {
    if (!listKey || !r) return
    let alive = true
    setRack((m) => ({ ...m, [r.l.id]: m[r.l.id] && m[r.l.id] !== 'loading' ? m[r.l.id] : 'loading' }))
    Promise.all(stickerStores(r).map((s) => api.get<{ data: { packages: RackSticker[] } }>(`/packages/pick?${pickQuery(mrId, r, s.id)}`)))
      .then((lists) => alive && setRack((m) => ({ ...m, [r.l.id]: lists.flatMap((x) => x.data.packages) })))
      .catch((err) => {
        if (!alive) return
        setRack((m) => ({ ...m, [r.l.id]: [] }))
        cart.setSay({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not list its rolls.' })
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, mrId])

  const entered = (x: PlanRow) => enteredOf(cart, x, wayOf(x))
  /** Where a material stands, in the list's words. */
  const statusOf = (x: PlanRow): { key: 'done' | 'ready' | 'part' | 'todo' | 'skip' | 'none'; text: string } => {
    if (x.owed <= 0) return { key: 'done', text: 'Issued' }
    const e = entered(x)
    const kept = !!cart.selected[x.l.id]
    if (e > 0 && kept) return e + 1e-9 >= x.owed ? { key: 'ready', text: 'Ready' } : { key: 'part', text: `${fmt(r3(x.owed - e))} ${x.unit} left` }
    if (skipped.has(x.l.id) || (e > 0 && !kept)) return { key: 'skip', text: 'Not now' }
    if (x.free <= 0) return { key: 'none', text: 'Not in store' }
    return { key: 'todo', text: 'To do' }
  }
  /** How it goes, under its name in the list. */
  const hintOf = (x: PlanRow) => {
    if (x.owed <= 0) return `${fmt(x.issued)} ${x.unit} issued`
    const ways = waysOf(x)
    if (ways.length === 1 && ways[0] === 'qty') return 'Type quantity'
    if (!ways.includes('qty')) return `Scan or tick ${packWord(x)}`
    return `Type or scan ${packWord(x)}`
  }
  const live = rows.filter((x) => x.owed > 0)
  const readyCount = live.filter((x) => statusOf(x).key === 'ready').length
  /** To another material by hand: the last scan's words were about the one before. */
  const goTo = (lineId: string) => {
    cart.setSay(null)
    onActive(lineId)
  }
  const choose = (x: PlanRow) => {
    goTo(x.l.id)
    onPhoneItem(true)
  }
  /** The material after this one that still needs something, round to the first. */
  const nextOf = (x: PlanRow) => {
    const i = rows.findIndex((y) => y.l.id === x.l.id)
    for (let k = 1; k < rows.length; k++) {
      const y = rows[(i + k) % rows.length]
      if (y.owed > 0) return y
    }
    return null
  }
  /** Each typed-quantity material filled with what is still needed, as far as the store has it. */
  const fillTyped = () => {
    for (const x of live) {
      if (wayOf(x) !== 'qty' || x.free <= 0) continue
      const most = roundDownToPlaces(r3(Math.min(x.owed, x.free)), x.places)
      if (most > 0) {
        cart.setTyped(x.l.id, String(most))
        onSkip(x.l.id, false)
      }
    }
  }
  const anyTyped = live.some((x) => wayOf(x) === 'qty' && x.free > 0)

  const scan = async (code: string) => {
    const c = await cart.scan(code)
    if (c?.lineId) {
      onActive(c.lineId)
      onSkip(c.lineId, false)
      onPhoneItem(true)
    }
  }
  const fill = async (x: PlanRow) => {
    setFilling(x.l.id)
    try {
      await fillLine(mrId, cart, x, stickerStores(x).map((s) => s.id))
      onSkip(x.l.id, false)
    } finally {
      setFilling(null)
    }
  }

  // ─── The list ───
  const scanningMany = !!r && canIssue && r.owed > 0 && way === 'multi'
  const list = (
    <section className={`rounded-xl border border-border bg-card p-4 ${phoneItem ? 'hidden md:block' : ''}`} aria-label="Materials" data-issue-list>
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-foreground">Materials</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {readyCount} of {live.length} ready
        </span>
      </div>
      {canIssue && live.some((x) => waysOf(x).some((w) => w !== 'qty')) &&
        (scanningMany ? (
          <p className="mb-3 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">Scanning {r.l.item.name} one after another, on the right.</p>
        ) : (
          <div className="mb-3">
            <Scanner compact onCode={(c) => void scan(c)} busy={cart.busy} placeholder="Scan any sticker to find its material" submitLabel="Find" cameraLabel="Scan sticker" ariaLabel="Scan any sticker" />
          </div>
        ))}
      <ul className="space-y-1">
        {rows.map((x, i) => {
          const st = statusOf(x)
          const on = r?.l.id === x.l.id
          const badge =
            st.key === 'done' || st.key === 'ready' ? (
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                <Check size={14} />
              </span>
            ) : (
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                  st.key === 'part' ? 'bg-amber-500/15 text-amber-700' : 'bg-secondary text-muted-foreground'
                }`}
              >
                {i + 1}
              </span>
            )
          const tone = st.key === 'ready' || st.key === 'done' ? 'text-emerald-600' : st.key === 'part' ? 'warn-text' : st.key === 'none' ? 'text-red-500' : 'text-muted-foreground'
          return (
            <li key={x.l.id}>
              <button
                type="button"
                onClick={() => choose(x)}
                aria-current={on ? 'true' : undefined}
                className={`flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors ${on ? 'bg-primary/10' : 'hover:bg-secondary/60'}`}
                data-issue-item={x.l.item.code}
              >
                {badge}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold text-foreground">{x.l.item.name}</span>
                    <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                      {fmt(x.owed > 0 ? x.owed : x.asked)} <span className="font-normal">{x.unit}</span>
                    </span>
                  </span>
                  <span className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="truncate text-muted-foreground">{hintOf(x)}</span>
                    <span className={`shrink-0 font-medium ${tone}`} data-issue-status>
                      {st.text}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {canIssue && anyTyped && (
        <div className="mt-3 border-t border-border pt-3">
          <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={fillTyped} data-fill-typed>
            Fill all typed quantities
          </button>
        </div>
      )}
    </section>
  )

  if (!r) return list

  // ─── The material on the right ───
  const e = entered(r)
  const ways = waysOf(r)
  const mine = cart.picks.filter((p) => p.lineId === r.l.id)
  const most = roundDownToPlaces(r3(Math.min(r.owed, r.free)), r.places)
  const typedV = num(cart.typed[r.l.id] ?? '')
  const tooHigh = way === 'qty' && typedV > 0 ? (typedV > r.owed + 1e-9 ? `Only ${fmt(r.owed)} ${r.unit} needed.` : typedV > r.free + 1e-9 ? `Only ${fmt(r.free)} ${r.unit} in store.` : null) : null
  const short = r3(Math.max(0, r.owed - r.free))
  const next = nextOf(r)
  const kept = !!cart.selected[r.l.id]
  const leftOut = e > 0 && !kept
  const mineLoose = loose.filter((x) => x.lineId === r.l.id)
  const shade = itemShade(r.l.item)
  const fig = (label: string, v: number, strong?: boolean) => (
    <div>
      <div className={`text-sm ${strong ? 'font-medium text-primary' : 'text-muted-foreground'}`}>{label}</div>
      <div className={`mt-0.5 text-2xl font-semibold tabular-nums ${strong ? 'text-primary' : 'text-foreground'}`}>
        {fmt(v)} <span className="text-sm font-normal">{r.unit}</span>
      </div>
    </div>
  )
  const say =
    cart.say?.tone === 'fifo' && cart.say.code ? (
      // A newer sticker than one on the rack: the older goes first, unless the store manager lets this one go, with a reason.
      <FifoOverride message={cart.say.text} busy={cart.busy} onAllow={(reason) => void cart.scan(cart.say!.code!, reason)} />
    ) : cart.say ? (
      <div role="status" className={`flex items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm ${cart.say.tone === 'ok' ? 'bg-emerald-500/10 text-foreground' : 'bg-red-500/10 text-red-600'}`} data-issue-say>
        {cart.say.tone === 'ok' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
        <p className="min-w-0 flex-1">{cart.say.text}</p>
        <button type="button" className="btn-ghost p-1 text-muted-foreground" onClick={() => cart.setSay(null)} aria-label="Dismiss">
          <X size={13} />
        </button>
      </div>
    ) : null
  const progress = (
    <div className="rounded-lg bg-secondary/60 px-4 py-3" data-issue-progress>
      <div className="h-1.5 overflow-hidden rounded-full bg-border" aria-hidden>
        <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.min(100, r.owed > 0 ? Math.round((Math.min(e, r.owed) / r.owed) * 100) : 0)}%` }} />
      </div>
      <p className="mt-2 text-sm text-foreground">
        {e <= 0
          ? `Nothing added yet. ${fmt(r.owed)} ${r.unit} to issue.`
          : e + 1e-9 < r.owed
            ? `Issuing ${fmt(e)} of ${fmt(r.owed)} ${r.unit}. ${fmt(r3(r.owed - e))} ${r.unit} will still be needed.`
            : `Issuing all ${fmt(r.owed)} ${r.unit}.`}
      </p>
    </div>
  )
  const goesTo =
    mine.some((p) => p.onFloor) && receivers && receivers.contractors.length > 0 ? (
      <label className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        Goes to
        <select className="form-input h-9 w-auto px-2 text-sm" value={cart.receiver[r.l.id] ?? ''} onChange={(ev) => cart.setReceiver(r.l.id, ev.target.value)} aria-label={`${r.l.item.name} goes to`}>
          <option value="">{receivers.department.name} department</option>
          {receivers.contractors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
              {c.onOrder ? ' (on this order)' : ''}
            </option>
          ))}
        </select>
      </label>
    ) : null
  const makeStickers = mineLoose.map((x) => (
    <div key={`${x.warehouseId}-${x.lotNo ?? ''}`} className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-500/10 px-3.5 py-2.5 text-sm">
      <span className="warn-text min-w-0 flex-1">
        {fmt(x.qty)} {r.unit} in {x.store} {x.qty === 1 ? 'has' : 'have'} no sticker yet.
      </span>
      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onMakeStickers(r, x)}>
        <Tags size={13} /> Make stickers
      </button>
    </div>
  ))

  // Ticked or scanned one at a time: the rolls in store, oldest first, each ticked onto the list.
  const rolls = (() => {
    const all = rack[r.l.id]
    const listed = all && all !== 'loading' ? all : []
    // Rolls on the list from a scan, not in the rack list read (another store, or read before): shown too.
    const extra = mine.filter((p) => !listed.some((x) => x.id === p.packageId))
    return (
      <div>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h4 className="font-semibold text-foreground">
            {all === 'loading' || !all ? `${packWord(r).replace(/^./, (c) => c.toUpperCase())} in store` : `${listed.length} ${listed.length === 1 ? packWord(r).replace(/s$/, '').replace(/xe$/, 'x') : packWord(r)} in store`}
          </h4>
          <span className="flex items-center gap-3 whitespace-nowrap text-sm text-muted-foreground">
            Oldest first
            {listed.length > 0 && e + 1e-9 < r.owed && (
              <button type="button" className="font-medium text-primary hover:underline disabled:opacity-50" onClick={() => void fill(r)} disabled={filling === r.l.id || cart.busy}>
                {filling === r.l.id ? <Loader2 size={13} className="mr-1 inline animate-spin" /> : <Plus size={13} className="mr-0.5 inline" />}
                Add oldest first
              </button>
            )}
          </span>
        </div>
        {all === 'loading' || !all ? (
          <p className="text-sm text-muted-foreground">Reading what is in store…</p>
        ) : !listed.length && !extra.length ? (
          <p className="text-sm text-muted-foreground">No sticker of it is in store now.</p>
        ) : (
          <ul className="space-y-2" data-roll-list>
            {[...listed.slice(0, 30).map((x) => ({ id: x.id, code: x.code, qty: x.qty, sub: [day(x.receivedOn) ? `Received ${day(x.receivedOn)}` : null, x.rack ? `rack ${x.rack}` : null, x.lotNo ? `lot ${x.lotNo}` : null].filter(Boolean).join(' · ') })), ...extra.map((p) => ({ id: p.packageId, code: p.code, qty: p.max, sub: p.store }))].map((x) => {
              const pick = mine.find((p) => p.packageId === x.id)
              const part = pick && num(pick.qty) + 1e-9 < pick.max
              return (
                <li key={x.id}>
                  <div className={`flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors ${pick ? 'border-primary bg-primary/5' : 'border-border bg-card'}`}>
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
                      checked={!!pick}
                      disabled={cart.busy || (!pick && e + 1e-9 >= r.owed)}
                      onChange={(ev) => {
                        if (ev.target.checked) {
                          onSkip(r.l.id, false)
                          void cart.scan(x.code)
                        } else cart.remove(x.id)
                      }}
                      aria-label={`Issue ${x.code}`}
                      data-roll={x.code}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground" title={x.code}>
                        {ownNumber(x.code, r.l.item.code)}
                      </span>
                      {x.sub && <span className="block truncate text-xs text-muted-foreground">{x.sub}</span>}
                    </span>
                    {pick ? (
                      // Part of a roll can go: what is still needed, or less; the rest stays on its sticker.
                      <span className="flex shrink-0 items-center gap-1.5 text-sm">
                        <StepInput
                          decimals
                          className="form-input h-8 w-24 px-2 text-right text-sm font-semibold tabular-nums"
                          value={pick.qty}
                          max={pick.max}
                          onValueChange={(v) => cart.setPickQty(pick.packageId, v)}
                          aria-label={`How much of ${x.code}`}
                        />
                        <span className="text-muted-foreground">{part ? `of ${fmt(pick.max)} ${r.unit}` : r.unit}</span>
                      </span>
                    ) : (
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                        {fmt(x.qty)} {r.unit}
                      </span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    )
  })()

  // Scan many: one box that keeps the cursor, each sticker added as it is scanned, a wrong one taken off.
  const many = (
    <div className="space-y-3">
      <Scanner
        compact
        onCode={(c) => {
          onSkip(r.l.id, false)
          void cart.scan(c)
        }}
        busy={cart.busy}
        focusKey={focusKey}
        placeholder={`Scan ${r.l.item.name} stickers one after another`}
        submitLabel="Add"
        cameraLabel="Scan sticker"
        ariaLabel={`Scan ${r.l.item.name} stickers`}
      />
      <p className={`text-sm font-semibold tabular-nums ${e + 1e-9 >= r.owed ? 'text-emerald-600' : 'text-foreground'}`} data-scan-progress>
        {fmt(e)} of {fmt(r.owed)} {r.unit} scanned · {e + 1e-9 >= r.owed ? 'all scanned' : `${fmt(r3(r.owed - e))} ${r.unit} to go`}
      </p>
      {mine.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {mine.map((p, i) => (
            <li key={p.packageId} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="w-5 text-right tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={p.code}>
                {ownNumber(p.code, r.l.item.code)}
              </span>
              <StepInput decimals className="form-input h-8 w-24 px-2 text-right text-sm tabular-nums" value={p.qty} max={p.max} onValueChange={(v) => cart.setPickQty(p.packageId, v)} aria-label={`How much of ${p.code}`} />
              <span className="text-muted-foreground">{r.unit}</span>
              <button
                type="button"
                className="btn-ghost p-1 text-muted-foreground hover:text-destructive"
                onClick={() => {
                  cart.remove(p.packageId)
                  setFocusKey((k) => k + 1)
                }}
                aria-label={`Take ${p.code} off the list`}
                title="Take it off the list"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )

  const typedBox = (
    <div>
      <h4 className="mb-2 font-semibold text-foreground">How much to issue now?</h4>
      <div className="flex flex-wrap items-center gap-3">
        <span className={`flex h-14 w-44 items-center gap-2 rounded-xl border bg-card px-4 ${tooHigh ? 'border-red-500' : 'border-border focus-within:border-primary'}`}>
          <StepInput
            decimals={r.places > 0}
            className="w-full min-w-0 border-0 bg-transparent p-0 text-right text-2xl font-semibold tabular-nums text-foreground outline-none"
            value={cart.typed[r.l.id] ?? ''}
            max={most}
            placeholder="0"
            disabled={r.free <= 0}
            onValueChange={(v) => {
              onSkip(r.l.id, false)
              cart.setTyped(r.l.id, v)
            }}
            aria-label={`${r.l.item.name} quantity to issue`}
          />
          <span className="text-sm text-muted-foreground">{r.unit}</span>
        </span>
        {most > 0 && typedV !== most && (
          <button
            type="button"
            className="h-11 rounded-lg bg-primary/10 px-4 text-sm font-semibold text-primary hover:bg-primary/15"
            onClick={() => {
              onSkip(r.l.id, false)
              cart.setTyped(r.l.id, String(most))
            }}
          >
            Fill {fmt(most)} {r.unit}
          </button>
        )}
      </div>
      {tooHigh && (
        <p className="mt-2 rounded-lg bg-red-500/10 px-3.5 py-2.5 text-sm text-red-600" role="alert">
          {tooHigh}
        </p>
      )}
    </div>
  )

  const panel = (
    <section className={`min-w-0 rounded-xl border border-border bg-card p-5 ${phoneItem ? '' : 'hidden md:block'}`} aria-label={r.l.item.name} data-issue-panel>
      <button type="button" className="mb-3 flex items-center gap-1.5 text-sm font-medium text-primary md:hidden" onClick={() => onPhoneItem(false)}>
        <ArrowLeft size={15} /> All materials
      </button>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-2xl font-semibold tracking-tight text-foreground">{r.l.item.name}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">{[shade, r.l.item.code].filter(Boolean).join(' · ')}</p>
          {r.theirs && <p className="text-xs text-sky-600">Customer&apos;s own{r.l.ownerCustomer ? ` · ${r.l.ownerCustomer.name}` : ''}</p>}
        </div>
        {canIssue && r.owed > 0 && (
          <button
            type="button"
            className="btn-secondary shrink-0"
            onClick={() => {
              cart.select([r.l.id], false)
              onSkip(r.l.id, true)
              if (next) goTo(next.l.id)
            }}
            title="Leave it out of this issue"
          >
            Not now
          </button>
        )}
      </div>

      <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {fig('Required', r.asked)}
        {fig('Already issued', r.issued)}
        {fig('Remaining', r.owed, true)}
        {fig('In store', r.free)}
      </div>
      {r.stores.filter((s) => s.free > 0).length > 1 && (
        <p className="mt-1 text-xs text-muted-foreground">In {r.stores.filter((s) => s.free > 0).map((s) => s.name).join(', ')}</p>
      )}

      <div className="mt-6 space-y-5">
        {r.owed <= 0 ? (
          <p className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-4 py-3 text-sm text-foreground">
            <CheckCircle2 size={17} className="text-emerald-600" /> All of it is issued.
          </p>
        ) : !canIssue ? (
          <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-4 py-3 text-sm text-foreground">
            <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" /> {blockedWhy}
          </p>
        ) : (
          <>
            {leftOut && (
              <p className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-4 py-2.5 text-sm">
                <span className="warn-text flex-1">Not now: left out of this issue.</span>
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => (cart.select([r.l.id], true), onSkip(r.l.id, false))}>
                  Put it back in
                </button>
              </p>
            )}
            {r.free > 0 && ways.length > 1 && (
              <div>
                <h4 className="mb-2 font-semibold text-foreground">How do you want to issue it?</h4>
                <div className={`grid gap-3 ${ways.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`} role="radiogroup" aria-label={`How ${r.l.item.name} is issued`}>
                  {ways.map((w) => (
                    <button
                      key={w}
                      type="button"
                      role="radio"
                      aria-checked={way === w}
                      onClick={() => {
                        if (way === w) return
                        cart.setWay(r.l.id, w)
                        onSkip(r.l.id, false)
                      }}
                      className={`rounded-xl border px-4 py-3 text-left transition-colors ${way === w ? 'border-primary bg-primary/5' : 'border-border bg-card hover:bg-secondary/50'}`}
                      data-way={w}
                    >
                      <span className={`block font-semibold ${way === w ? 'text-primary' : 'text-foreground'}`}>{WAYS[w].title}</span>
                      <span className="block text-sm text-muted-foreground">{w === 'qty' && byQuantity.has(r.l.id) ? 'Oldest stock is taken for you' : WAYS[w].sub}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {r.free > 0 && (way === 'qty' ? typedBox : way === 'multi' ? many : rolls)}
            {way !== 'qty' && makeStickers}
            {way !== 'qty' && goesTo}
            {say}
            {r.free > 0 && progress}
            {/* Not enough in store (the owner's messages design): what can go now, and the rest to buy. */}
            {short > 0 &&
              (r.free > 0 ? (
                <div className="rounded-lg bg-amber-500/10 px-4 py-3" data-issue-short>
                  <p className="text-sm text-foreground">
                    <b className="warn-text">
                      Only {fmt(r.free)} of {fmt(r.owed)} {r.unit} in store.
                    </b>{' '}
                    {r.theirs ? `Issue ${fmt(r.free)} ${r.unit} now; the customer sends the rest.` : `Issue ${fmt(r.free)} ${r.unit} now and raise an indent for ${fmt(short)} ${r.unit}.`}
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {e + 1e-9 < r.free && (
                      <button
                        type="button"
                        className="h-9 rounded-lg bg-primary/10 px-3.5 text-sm font-semibold text-primary hover:bg-primary/15 disabled:opacity-50"
                        disabled={cart.busy || filling === r.l.id}
                        onClick={() => {
                          onSkip(r.l.id, false)
                          if (way === 'qty') cart.setTyped(r.l.id, String(most))
                          else void fill(r)
                        }}
                      >
                        Issue {fmt(r.free)} {r.unit}
                      </button>
                    )}
                    {!r.theirs && (
                      <button type="button" className="btn-secondary h-9" onClick={onIndent}>
                        Raise indent
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg bg-amber-500/10 px-4 py-3 text-sm">
                  <b className="warn-text">Nothing of it is in store.</b> {r.theirs ? 'The customer sends it.' : 'Raise an indent for it, or keep stock aside when it comes.'}
                </div>
              ))}
          </>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border pt-4">
        <span className="text-sm text-muted-foreground">Not enough in store?</span>
        <button type="button" className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-primary" onClick={onReserve}>
          Reserve stock
        </button>
        <button type="button" className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-primary" onClick={onIndent}>
          Raise indent
        </button>
        {next && next.l.id !== r.l.id && (
          <button type="button" className="btn-secondary ml-auto" onClick={() => goTo(next.l.id)} data-issue-next>
            Next: {next.l.item.name}
          </button>
        )}
      </div>
    </section>
  )

  return (
    <div className="grid items-start gap-4 md:grid-cols-[minmax(260px,340px)_minmax(0,1fr)]">
      {list}
      {panel}
    </div>
  )
}

/**
 * Step 2: the issue slip as it will print — drawn by the server from this very issue and rolled
 * back, so nothing has left the store — and, beside it, the one press that issues it.
 */
export function IssueCheck({
  sheet,
  count,
  stillNeeded,
  busy,
  error,
  onIssue,
  onBack,
}: {
  sheet: MaterialIssuePrint
  count: number
  /** What will still be owed after this issue: "MESSI 45.4 mtr". */
  stillNeeded: string[]
  busy: boolean
  /** The save went wrong: nothing was issued, and the list is still here. */
  error: string | null
  onIssue: () => void
  onBack: () => void
}) {
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]" data-issue-check>
      <div className="preview-desk min-w-0 rounded-xl p-2 sm:p-4">
        <SheetModeProvider value="preview">
          <SheetFit>
            <MaterialIssueDocument data={sheet} />
          </SheetFit>
        </SheetModeProvider>
      </div>
      <aside className="rounded-xl border border-border bg-card p-5 lg:sticky lg:top-0">
        <h3 className="text-lg font-semibold text-foreground">Ready to issue?</h3>
        <p className="mt-2 text-sm text-muted-foreground">Check the slip. Nothing leaves the store until you press Issue.</p>
        {stillNeeded.length > 0 && (
          <p className="mt-4 rounded-lg bg-amber-500/10 px-4 py-3 text-sm warn-text">
            Still needed after this: {stillNeeded.slice(0, 3).join(', ')}
            {stillNeeded.length > 3 ? ` and ${stillNeeded.length - 3} more` : ''}.
          </p>
        )}
        {error && (
          <div className="mt-4 rounded-lg bg-red-500/10 px-4 py-3" role="alert" data-issue-save-error>
            <p className="font-semibold text-red-600">Nothing was issued</p>
            <p className="mt-0.5 text-sm text-red-600">{error} Your quantities and stickers are still here.</p>
          </div>
        )}
        <button type="button" className="btn-primary mt-4 w-full justify-center" onClick={onIssue} disabled={busy} data-issue-confirm>
          {busy ? <Loader2 size={15} className="animate-spin" /> : error ? <RotateCw size={15} /> : null}
          {error ? 'Try again' : `Issue ${materials(count)}`}
        </button>
        <button type="button" className="btn-secondary mt-2 w-full justify-center" onClick={onBack} disabled={busy}>
          Go back and change
        </button>
      </aside>
    </div>
  )
}

/** Step 3: what went, the slip to print, the stickers a part roll needs, and the rest still to issue. */
export function IssueDone({
  message,
  slipHref,
  toPrint,
  allDone,
  count,
  department,
  onMore,
}: {
  message: string
  slipHref: string
  toPrint: { balance: string[]; fresh: string[] } | null
  allDone: boolean
  count: number
  department: string
  onMore: () => void
}) {
  return (
    <div className="mx-auto max-w-lg rounded-xl border border-border bg-card px-6 py-8 text-center" data-issue-done>
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
        <Check size={26} />
      </span>
      <h3 className="mt-4 text-lg font-semibold text-foreground">{allDone ? `All ${materials(count)} are issued` : 'Issued'}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{allDone ? `${department} has everything it asked for.` : message}</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <a href={slipHref} target="_blank" rel="noreferrer" className="btn-secondary">
          <Printer size={15} /> Print issue slip
        </a>
        {/* A sticker part used keeps its code with less on it; a part cut off a roll has a sticker of its own. */}
        {toPrint && toPrint.balance.length > 0 && (
          <button type="button" className="btn-secondary" onClick={() => printLabels(toPrint.balance, openPrintTab())}>
            <Tags size={15} /> Reprint with balance ({toPrint.balance.length})
          </button>
        )}
        {toPrint && toPrint.fresh.length > 0 && (
          <button type="button" className="btn-secondary" onClick={() => printLabels(toPrint.fresh, openPrintTab())}>
            <Tags size={15} /> Print new stickers ({toPrint.fresh.length})
          </button>
        )}
        {!allDone && (
          <button type="button" className="btn-primary" onClick={onMore}>
            Issue the rest
          </button>
        )}
      </div>
    </div>
  )
}
