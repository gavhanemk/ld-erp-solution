'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Loader2, MapPin, PenLine, Plus, Printer, QrCode as QrIcon, RotateCw, ScanLine, Tags, X } from 'lucide-react'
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
import { pickQuery, type LooseStock, type RackSticker, type Receivers } from './IssueLines'
import { r3, type PlanRow } from './processPlan'
import { NO_SCAN_OTHER, NO_SCAN_REASONS } from '@/lib/noScanReasons'
import type { IssueCart, IssueWay, Pick } from './issueCart'
import { StickerScreenQr } from './StickerScreenQr'
import { NoScanWhy, noWhy, whyOf, whyProblem, type Why } from './NoScanWhy'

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

/** One of them: "roll", "box". */
const oneOf = (word: string) => (/(x|ch|sh)es$/.test(word) ? word.slice(0, -2) : word.replace(/s$/, ''))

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
export function IssueStepper({ step, className = '', send = false }: { step: IssueStep; className?: string; send?: boolean }) {
  const steps: Array<[IssueStep, string]> = [
    ['choose', 'Choose material'],
    ['check', send ? 'Check challan' : 'Check slip'],
    ['done', send ? 'Sent' : 'Issued'],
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
  onAllAtOnce,
  skipped,
  onSkip,
  onMakeStickers,
  onIndent,
  pickScope,
  send = false,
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
  /** The whole list as one QR for the store phone, instead of a sticker at a time. */
  onAllAtOnce?: () => void
  /** Materials put aside with Not now. */
  skipped: Set<string>
  onSkip: (lineId: string, on: boolean) => void
  /** Stock with no sticker yet, made into stickers here. Left out: the window offers no Make stickers. */
  onMakeStickers?: (r: PlanRow, stock: LooseStock) => void
  onReserve?: () => void
  /** Left out: no Raise indent (an order's Job Work Out buys nothing; the Materials tab does). */
  onIndent?: () => void
  /** Whose stickers the store list reads: the requisition's (its id, the default) or an order's (`{ moId }`). */
  pickScope?: string | { moId: string }
  /** The order's Job Work Out (Part 3): the same picking, worded as sending to the job worker. */
  send?: boolean
}) {
  const v = send
    ? { now: 'Send now', done: 'Sent', past: 'sent', doc: 'challan', verb: 'Send', inf: 'send' }
    : { now: 'Issue now', done: 'Issued', past: 'issued', doc: 'issue', verb: 'Issue', inf: 'issue' }
  const scope = pickScope ?? mrId
  const [rack, setRack] = useState<Record<string, RackSticker[] | 'loading'>>({})
  const [filling, setFilling] = useState<string | null>(null)
  const [receivers, setReceivers] = useState<Receivers | null>(null)
  /** Gives the scan box the cursor back after a sticker was added or taken off. */
  const [focusKey, setFocusKey] = useState(0)
  /** Add without scanning, open for a material: how much, and why (asked for an item issued by scanning). */
  // `why`: the reason picked from the list (31 Dec 2026, the owner); Other, and `reason` is typed.
  const [noScan, setNoScan] = useState<{ lineId: string; qty: string; why: string; reason: string; tried: boolean } | null>(null)
  /** Issue now, as typed for each material and not yet applied to its list. */
  const [issueNow, setIssueNow] = useState<Record<string, string>>({})
  /** Every sticker in store shown for a material, not the first few. */
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})
  /** Going out's stickers shown on the screen to be scanned off it, from this one (29 Dec 2026, the owner). */
  const [screenAt, setScreenAt] = useState<number | null>(null)
  /** Stickers picked on the screen and not scanned, marked as going without scanning: why, for each material. */
  const [markWhy, setMarkWhy] = useState<Record<string, Why>>({})
  const [markTried, setMarkTried] = useState<string | null>(null)
  const r = rows.find((x) => x.l.id === active) ?? rows[0]
  const way = r ? wayOf(r) : 'qty'
  const stickerStores = (x: PlanRow) => x.stores.filter((s) => s.packN > 0 && s.free > 0)

  // A roll kept tracked on the floor goes to somebody: the department, or one of its contractors.
  const needReceivers = cart.picks.some((p) => p.onFloor)
  useEffect(() => {
    if (!needReceivers || receivers || send) return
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
    Promise.all(stickerStores(r).map((s) => api.get<{ data: { packages: RackSticker[] } }>(`/packages/pick?${pickQuery(scope, r, s.id)}`)))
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
  }, [listKey, mrId, send])

  const entered = (x: PlanRow) => enteredOf(cart, x, wayOf(x))
  /** Where a material stands, in the list's words. */
  const statusOf = (x: PlanRow): { key: 'done' | 'ready' | 'part' | 'todo' | 'skip' | 'none'; text: string } => {
    if (x.owed <= 0) return { key: 'done', text: v.done }
    const e = entered(x)
    const kept = !!cart.selected[x.l.id]
    if (e > 0 && kept) return e + 1e-9 >= x.owed ? { key: 'ready', text: 'Ready' } : { key: 'part', text: `${fmt(r3(x.owed - e))} ${x.unit} left` }
    if (skipped.has(x.l.id) || (e > 0 && !kept)) return { key: 'skip', text: 'Not now' }
    if (x.free <= 0) return { key: 'none', text: 'Not in store' }
    return { key: 'todo', text: 'To do' }
  }
  /** How it goes, under its name in the list. */
  const hintOf = (x: PlanRow) => {
    if (x.owed <= 0) return `${fmt(x.issued)} ${x.unit} ${v.past}`
    if (wayOf(x) === 'qty') return 'By quantity'
    const n = x.stores.reduce((t, s) => t + (s.free > 0 ? s.packN : 0), 0)
    return n > 0 ? `${n} ${n === 1 ? oneOf(packWord(x)) : packWord(x)} in store` : 'No sticker in store'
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
          <div className="mb-3 md:hidden">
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
  const makeStickers = (onMakeStickers ? mineLoose : []).map((x) => (
    <div key={`${x.warehouseId}-${x.lotNo ?? ''}`} className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-500/10 px-3.5 py-2.5 text-sm">
      <span className="warn-text min-w-0 flex-1">
        {fmt(x.qty)} {r.unit} in {x.store} {x.qty === 1 ? 'has' : 'have'} no sticker yet.
      </span>
      <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => onMakeStickers?.(r, x)}>
        <Tags size={13} /> Make stickers
      </button>
    </div>
  ))

  // ─── By its stickers (29 Dec 2026, the owner): one list going out, three ways onto it ───
  // Scanned with the scanner or the camera, picked here with Add, or added without scanning (the oldest taken, with a
  // reason for an item issued by scanning). Each is a sticker whose quantity goes down when it is issued, so the
  // stickers always say what is on the racks.
  const all = rack[r.l.id]
  const listed = all && all !== 'loading' ? all : []
  const inStore = listed.filter((x) => !mine.some((p) => p.packageId === x.id))
  const toGo = r3(Math.max(0, r.owed - e))
  const full = e + 1e-9 >= r.owed
  // Every item says why it goes without scanning (31 Dec 2026, the owner: "manual issue only as an emergency
  // alternative, with mandatory reason selection"), whether issued by quantity or by scanning each sticker.
  const needsWhy = true
  /** Picked on the screen and not scanned yet: scanned before the desk issues them, or marked, with a reason. */
  const unchecked = mine.filter((p) => p.via === 'pick')
  const markProblem = whyProblem(markWhy[r.l.id])
  const markUnchecked = () => {
    if (markProblem) return setMarkTried(r.l.id)
    cart.markNoScan(r.l.id, whyOf(markWhy[r.l.id]))
    setMarkTried(null)
    cart.setSay({ tone: 'ok', text: `${unchecked.length} ${unchecked.length === 1 ? 'sticker goes' : 'stickers go'} without scanning: ${whyOf(markWhy[r.l.id])}.` })
  }
  const word = packWord(r)
  const noScanOpen = noScan?.lineId === r.l.id
  const openNoScan = (qty?: number) =>
    setNoScan({ lineId: r.l.id, qty: String(roundDownToPlaces(r3(Math.min(qty ?? toGo, r.free)), r.places)), why: '', reason: '', tried: false })
  const noScanWhy = !noScan ? '' : noScan.why === NO_SCAN_OTHER ? noScan.reason.trim() : noScan.why
  const noScanQty = noScanOpen ? num(noScan!.qty) : 0
  const noScanProblem = !noScanOpen
    ? null
    : !(noScanQty > 0)
      ? 'Type how much to add.'
      : noScanQty > toGo + 1e-9
        ? `Only ${fmt(toGo)} ${r.unit} is still needed.`
        : needsWhy && !noScan!.why
          ? `Pick why it is added without scanning — ${r.l.item.name.trim()} is issued by scanning its ${word}.`
          : needsWhy && noScanWhy.length < 3
            ? 'Say why, in a few words.'
            : null
  // Issue now (29 Dec 2026, the owner: "enters 2,000 PCS … the system should automatically select stickers from oldest
  // to newest (FIFO) until the entered quantity is fulfilled"): Going out made up to the quantity typed — the oldest
  // stickers not on it yet added, each as Add does it (picked on screen, through the same check as a scan), the last
  // only in part; a smaller quantity takes the last added off first. Nothing else about the list changes.
  const nowTyped = issueNow[r.l.id]
  const nowValue = nowTyped ?? (e > 0 ? String(e) : '')
  const nowV = num(nowValue)
  const nowProblem = nowTyped === undefined || !(nowV > 0) ? null : nowV > r.owed + 1e-9 ? `Only ${fmt(r.owed)} ${r.unit} is still to ${v.inf}.` : nowV > r.free + 1e-9 ? `Only ${fmt(r.free)} ${r.unit} in store.` : null
  const applyIssueNow = async (raw?: string) => {
    const target = roundDownToPlaces(r3(num(raw ?? nowValue)), r.places)
    if (!(target >= 0) || target > r.owed + 1e-9 || target > r.free + 1e-9) return
    setFilling(r.l.id)
    try {
      onSkip(r.l.id, false)
      let have = r3(mine.reduce((t, p) => t + num(p.qty), 0))
      if (target < have - 1e-9) {
        // Less than is on the list: off the end, the last added first.
        for (const p of [...mine].reverse()) {
          if (have - target <= 1e-9) break
          const q = num(p.qty)
          if (q <= have - target + 1e-9) {
            cart.remove(p.packageId)
            have = r3(have - q)
          } else {
            cart.setPickQty(p.packageId, String(r3(q - (have - target))))
            have = target
          }
        }
      } else {
        // More: the oldest stickers in store not on the list yet, until it is made up — checked in one go.
        const left = r3(target - have)
        if (left > 1e-9) await cart.fill(r.l.id, inStore.map((x) => x.id), left, { via: 'pick' })
      }
      setIssueNow((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== r.l.id)))
      setFocusKey((k) => k + 1)
    } finally {
      setFilling(null)
    }
  }
  const issueNowBox = (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-4" data-issue-now>
      <h4 className="font-semibold text-foreground">{v.now}</h4>
      <p className="mt-0.5 text-xs text-muted-foreground">Type how much — the oldest {word} are selected for it, first in first out. Or scan or add them one by one below.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className={`flex h-14 w-48 items-center gap-2 rounded-xl border bg-card px-4 ${nowProblem ? 'border-red-500' : 'border-border focus-within:border-primary'}`}>
          <StepInput
            decimals={r.places > 0}
            className="w-full min-w-0 border-0 bg-transparent p-0 text-right text-2xl font-semibold tabular-nums text-foreground outline-none"
            value={nowValue}
            max={most}
            placeholder="0"
            disabled={filling === r.l.id || cart.busy}
            onValueChange={(v) => setIssueNow((m) => ({ ...m, [r.l.id]: v }))}
            onKeyDown={(ev) => {
              if (ev.key !== 'Enter') return
              ev.preventDefault()
              void applyIssueNow()
            }}
            aria-label={`${r.l.item.name} quantity to ${v.inf} now`}
            data-issue-now-qty
          />
          <span className="text-sm text-muted-foreground">{r.unit}</span>
        </span>
        <button
          type="button"
          className="btn-primary h-11"
          onClick={() => void applyIssueNow()}
          disabled={filling === r.l.id || cart.busy || nowTyped === undefined || !!nowProblem}
          data-issue-now-apply
        >
          {filling === r.l.id ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Select {word}
        </button>
        {most > 0 && e + 1e-9 < most && (
          <button
            type="button"
            className="h-11 rounded-lg bg-primary/10 px-4 text-sm font-semibold text-primary hover:bg-primary/15 disabled:opacity-50"
            disabled={filling === r.l.id || cart.busy}
            onClick={() => void applyIssueNow(String(most))}
            data-issue-now-fill
          >
            Fill {fmt(most)} {r.unit}
          </button>
        )}
      </div>
      {nowProblem && (
        <p className="mt-2 rounded-lg bg-red-500/10 px-3.5 py-2.5 text-sm text-red-600" role="alert">
          {nowProblem}
        </p>
      )}
    </div>
  )
  // The oldest stickers not on the list yet, each through the same check as a scan, until the quantity is covered.
  const addWithoutScanning = async () => {
    if (!noScan) return
    if (noScanProblem) return setNoScan({ ...noScan, tried: true })
    setFilling(r.l.id)
    try {
      await cart.fill(r.l.id, inStore.map((x) => x.id), r3(noScanQty), { via: 'noscan', unscannedReason: noScanWhy || null })
      onSkip(r.l.id, false)
      setNoScan(null)
      setFocusKey((k) => k + 1)
    } finally {
      setFilling(null)
    }
  }
  const viaTag = (p: Pick) =>
    p.via === 'noscan' ? (
      <span className="badge badge-warning" title={p.unscannedReason ?? undefined}>
        Without scanning{p.unscannedReason ? `: ${p.unscannedReason}` : ''}
      </span>
    ) : p.via === 'pick' ? (
      <span className="badge badge-neutral">Picked on screen</span>
    ) : (
      <span className="badge badge-info">Scanned</span>
    )

  const scanBox = (
    <Scanner
      compact
      onCode={(c) => {
        onSkip(r.l.id, false)
        void scan(c)
        setFocusKey((k) => k + 1)
      }}
      busy={cart.busy}
      focusKey={focusKey}
      placeholder={`Scan a ${oneOf(word)}'s sticker — with the scanner or the camera`}
      submitLabel="Add"
      cameraLabel="Scan sticker"
      ariaLabel={`Scan ${r.l.item.name} stickers`}
    />
  )

  const goingOut = (
    <div data-going-out>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="flex items-center gap-2 font-semibold text-foreground">
          Going out
          {mine.length > 0 && (
            <span className={`badge ${mine.every((p) => p.via === 'scan') ? 'badge-success' : 'badge-neutral'}`} data-scanned-count>
              {mine.filter((p) => p.via === 'scan').length} of {mine.length} scanned
            </span>
          )}
        </h4>
        {mine.length > 0 && (
          <button type="button" className="btn-secondary ml-auto h-7 px-2.5 text-xs" onClick={() => setScreenAt(Math.max(0, mine.findIndex((p) => p.via !== 'scan')))} data-screen-open>
            <QrIcon size={13} /> Show on screen
          </button>
        )}
        <span className={`text-sm font-semibold tabular-nums ${full ? 'text-emerald-600' : 'text-foreground'}`} data-going-total>
          {fmt(e)} of {fmt(r.owed)} {r.unit}
          {full ? (
            <Check size={15} className="ml-1 inline" />
          ) : (
            <span className="text-muted-foreground font-normal">
              {' '}
              · {fmt(toGo)} {r.unit} to go
            </span>
          )}
        </span>
      </div>
      {!mine.length ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          Nothing yet. Scan a sticker, press Add on one below, or add without scanning.
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border" data-going-list>
          {mine.map((p) => {
            const part = num(p.qty) + 1e-9 < p.max
            return (
              <li key={p.packageId} className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-primary/5 px-3.5 py-2.5" data-going={p.code}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-foreground" title={p.code}>
                    {ownNumber(p.code, r.l.item.code)}
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {viaTag(p)}
                    {p.via !== 'scan' && (
                      <span className="text-primary flex items-center gap-0.5" title="Scan its sticker to check the box is here">
                        <ScanLine size={11} /> scan to check
                      </span>
                    )}
                    {p.fifoReason && <span title={p.fifoReason}>Newer, allowed: {p.fifoReason}</span>}
                    {listed.find((x) => x.id === p.packageId)?.rack ? (
                      <span className="text-foreground flex items-center gap-0.5 font-medium">
                        <MapPin size={11} /> Rack {listed.find((x) => x.id === p.packageId)!.rack}
                      </span>
                    ) : (
                      p.store && <span>{p.store}</span>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-sm">
                  <StepInput
                    decimals
                    className="form-input h-9 w-24 px-2 text-right text-sm font-semibold tabular-nums"
                    value={p.qty}
                    max={p.max}
                    onValueChange={(v) => cart.setPickQty(p.packageId, v)}
                    aria-label={`How much of ${p.code}`}
                  />
                  <span className="w-24 text-muted-foreground">{part ? `of ${fmt(p.max)} ${r.unit}` : r.unit}</span>
                </span>
                <button
                  type="button"
                  className="btn-ghost shrink-0 p-1.5 text-muted-foreground hover:text-primary"
                  onClick={() => setScreenAt(mine.findIndex((x) => x.packageId === p.packageId))}
                  aria-label={`Show ${p.code} on the screen to scan`}
                  title="Show its sticker on the screen, to scan it off the screen"
                  data-screen-one={p.code}
                >
                  <QrIcon size={15} />
                </button>
                <button
                  type="button"
                  className="btn-ghost shrink-0 p-1.5 text-muted-foreground hover:text-destructive"
                  onClick={() => {
                    cart.remove(p.packageId)
                    setFocusKey((k) => k + 1)
                  }}
                  aria-label={`Take ${p.code} off the list`}
                  title="Take it off the list"
                >
                  <X size={15} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {unchecked.length > 0 && (
        <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-3" data-unchecked>
          <p className="text-sm text-foreground">
            <b>
              {unchecked.length} picked on the screen, not scanned yet.
            </b>{' '}
            Scan {unchecked.length === 1 ? 'its sticker' : 'each sticker'} with the scanner or the camera, or Show on screen and scan {unchecked.length === 1 ? 'it' : 'them'} off it
            {onAllAtOnce ? ', or One QR for all to check every box on the store phone' : ''}.
          </p>
          <p className="mt-2 text-xs text-muted-foreground">Emergency only — no way to scan: mark {unchecked.length === 1 ? 'it' : 'them'} as going without scanning. The reason is kept on each sticker.</p>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <NoScanWhy compact name="mark" value={markWhy[r.l.id] ?? noWhy} onChange={(w) => setMarkWhy((m) => ({ ...m, [r.l.id]: w }))} />
            <button type="button" className="btn-secondary h-9" onClick={markUnchecked} disabled={cart.busy} data-mark-no-scan>
              <PenLine size={14} /> Mark {unchecked.length} without scanning
            </button>
          </div>
          {markTried === r.l.id && markProblem && <p className="warn-text mt-2 text-xs">{markProblem}</p>}
        </div>
      )}
    </div>
  )

  const screenQr =
    screenAt !== null && mine.length > 0 ? (
      <StickerScreenQr
        start={screenAt}
        onClose={() => {
          setScreenAt(null)
          setFocusKey((k) => k + 1)
        }}
        onAllAtOnce={
          onAllAtOnce
            ? () => {
                setScreenAt(null)
                onAllAtOnce()
              }
            : undefined
        }
        stickers={mine.map((p) => ({
          code: p.code,
          number: ownNumber(p.code, r.l.item.code),
          item: r.l.item.name.trim(),
          qty: num(p.qty),
          unit: r.unit,
          rack: listed.find((x) => x.id === p.packageId)?.rack ?? null,
          qr: listed.find((x) => x.id === p.packageId)?.qr,
          store: p.store,
          scanned: p.via === 'scan',
        }))}
      />
    ) : null

  const noScanForm = noScanOpen && (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3.5" data-no-scan-form>
      <p className="flex items-center gap-1.5 font-semibold text-foreground">
        <PenLine size={15} /> Add without scanning
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        The oldest {word} are taken and their stickers go down, as if scanned{needsWhy ? '. The reason is kept on each sticker.' : '.'}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted-foreground">Quantity</span>
          <span className="flex items-center gap-1.5">
            <StepInput
              decimals={r.places > 0}
              className="form-input h-9 w-28 px-2 text-right text-sm font-semibold tabular-nums"
              value={noScan!.qty}
              max={toGo}
              autoFocus
              onValueChange={(v) => setNoScan({ ...noScan!, qty: v })}
              aria-label="Quantity to add without scanning"
            />
            <span className="text-sm text-muted-foreground">{r.unit}</span>
          </span>
        </label>
        {needsWhy && (
          <label className="block min-w-[12rem]">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Why without scanning</span>
            <select className="form-input h-9 w-full text-sm" value={noScan!.why} onChange={(ev) => setNoScan({ ...noScan!, why: ev.target.value })} data-no-scan-why>
              <option value="">Pick a reason</option>
              {[...NO_SCAN_REASONS, NO_SCAN_OTHER].map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </label>
        )}
        {needsWhy && noScan!.why === NO_SCAN_OTHER && (
          <label className="block min-w-[14rem] flex-1">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Say why</span>
            <input
              className="form-input h-9 w-full text-sm"
              value={noScan!.reason}
              maxLength={200}
              autoFocus
              onChange={(ev) => setNoScan({ ...noScan!, reason: ev.target.value })}
              onKeyDown={(ev) => ev.key === 'Enter' && void addWithoutScanning()}
              placeholder="In a few words"
              data-no-scan-reason
            />
          </label>
        )}
        <button type="button" className="btn-primary h-9" onClick={() => void addWithoutScanning()} disabled={filling === r.l.id || cart.busy} data-no-scan-add>
          {filling === r.l.id ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Add
        </button>
        <button type="button" className="btn-ghost h-9 text-sm" onClick={() => setNoScan(null)}>
          Cancel
        </button>
      </div>
      {noScan!.tried && noScanProblem && <p className="warn-text mt-2 text-xs">{noScanProblem}</p>}
    </div>
  )

  const storeList = (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h4 className="font-semibold text-foreground">
          {word.replace(/^./, (c) => c.toUpperCase())} in store <span className="text-sm font-normal text-muted-foreground">· oldest first</span>
        </h4>
        {!full && inStore.length > 0 && !noScanOpen && (
          <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => openNoScan()} data-no-scan-open>
            <PenLine size={13} /> Add without scanning
          </button>
        )}
      </div>
      {noScanForm && <div className="mb-3">{noScanForm}</div>}
      {all === 'loading' || !all ? (
        <p className="text-sm text-muted-foreground">Reading what is in store…</p>
      ) : !inStore.length ? (
        <p className="text-sm text-muted-foreground">{listed.length ? `Every ${oneOf(word)} in store is on the list.` : `No ${oneOf(word)} of it is in store now.`}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border" data-store-list>
          {inStore.slice(0, showAll[r.l.id] ? 200 : 8).map((x, k) => (
            <li key={x.id} className="flex items-center gap-3 px-3.5 py-2.5" data-in-store={x.code}>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate font-medium text-foreground" title={x.code}>
                    {ownNumber(x.code, r.l.item.code)}
                  </span>
                  {k === 0 && <span className="badge badge-success">Oldest</span>}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {[day(x.receivedOn) ? `Received ${day(x.receivedOn)}` : null, x.rack ? `rack ${x.rack}` : null, x.lotNo ? `lot ${x.lotNo}` : null].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
                {fmt(x.qty)} <span className="font-normal text-muted-foreground">{r.unit}</span>
              </span>
              <button
                type="button"
                className="btn-secondary h-8 shrink-0 px-3 text-xs"
                disabled={cart.busy || full}
                onClick={() => {
                  onSkip(r.l.id, false)
                  void cart.scan(x.code, null, { via: 'pick' })
                }}
                title={full ? 'Everything needed is on the list' : 'Add it as if scanned'}
                data-add={x.code}
              >
                <Plus size={13} /> Add
              </button>
            </li>
          ))}
        </ul>
      )}
      {inStore.length > 8 && (
        <button type="button" className="text-primary mt-2 text-sm font-medium hover:underline" onClick={() => setShowAll((m) => ({ ...m, [r.l.id]: !m[r.l.id] }))} data-show-more>
          {showAll[r.l.id] ? 'Show fewer' : `Show ${Math.min(inStore.length, 200) - 8} more`}
        </button>
      )}
    </div>
  )

  const typedBox = (
    <div>
      <h4 className="mb-2 font-semibold text-foreground">{v.now}</h4>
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
            aria-label={`${r.l.item.name} quantity to ${v.inf}`}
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
      {/* Kept on stickers, with none on this stock yet (31 Dec 2026, the owner): stickered and scanned, or as it is with a reason. */}
      {byQuantity.has(r.l.id) && (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3" data-typed-no-sticker>
          <p className="text-sm text-foreground">
            <b>No sticker on it in store.</b> Best: make its stickers, then scan them. Emergency only: {v.inf} it as it is, with a reason — kept on the stock record.
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <NoScanWhy compact name="typed" label="Why without a sticker" value={cart.typedWhy[r.l.id] ?? noWhy} onChange={(w) => cart.setTypedWhy(r.l.id, w)} />
          </div>
        </div>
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
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {canIssue && r.owed > 0 && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                cart.select([r.l.id], false)
                onSkip(r.l.id, true)
                if (next) goTo(next.l.id)
              }}
              title={`Leave it out of this ${v.doc}`}
            >
              Not now
            </button>
          )}
          {next && next.l.id !== r.l.id && (
            <button type="button" className="btn-secondary" onClick={() => goTo(next.l.id)} data-issue-next>
              Next: {next.l.item.name.trim()}
              {/* Two materials of one name (two button sizes): told apart by code. */}
              {rows.some((y) => y.l.id !== next.l.id && y.l.item.name.trim() === next.l.item.name.trim()) && <span className="font-mono text-xs font-normal">{next.l.item.code}</span>}
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
        {fig('Required', r.asked)}
        {fig(`Already ${v.past}`, r.issued)}
        {fig('Remaining', r.owed, true)}
        {fig('In store', r.free)}
      </div>
      {r.stores.filter((s) => s.free > 0).length > 1 && (
        <p className="mt-1 text-xs text-muted-foreground">In {r.stores.filter((s) => s.free > 0).map((s) => s.name).join(', ')}</p>
      )}

      <div className="mt-6 space-y-5">
        {r.owed <= 0 ? (
          <p className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-4 py-3 text-sm text-foreground">
            <CheckCircle2 size={17} className="text-emerald-600" /> All of it is {v.past}.
          </p>
        ) : !canIssue ? (
          <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-4 py-3 text-sm text-foreground">
            <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-500" /> {blockedWhy}
          </p>
        ) : (
          <>
            {leftOut && (
              <p className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-4 py-2.5 text-sm">
                <span className="warn-text flex-1">Not now: left out of this {v.doc}.</span>
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => (cart.select([r.l.id], true), onSkip(r.l.id, false))}>
                  Put it back in
                </button>
              </p>
            )}
            {way === 'qty' ? (
              <>
                {makeStickers}
                {r.free > 0 && typedBox}
              </>
            ) : (
              <>
                {r.free > 0 && issueNowBox}
                {r.free > 0 && scanBox}
                {say}
                {goingOut}
                {screenQr}
                {goesTo}
                {r.free > 0 && storeList}
                {makeStickers}
              </>
            )}
            {way === 'qty' && say}
            {/* Not enough in store (the owner's messages design): what can go now, and the rest to buy. */}
            {short > 0 &&
              (r.free > 0 ? (
                <div className="rounded-lg bg-amber-500/10 px-4 py-3" data-issue-short>
                  <p className="text-sm text-foreground">
                    <b className="warn-text">
                      Only {fmt(r.free)} of {fmt(r.owed)} {r.unit} in store.
                    </b>{' '}
                    {r.theirs
                      ? `${v.verb} ${fmt(r.free)} ${r.unit} now; the customer sends the rest.`
                      : onIndent
                        ? `Issue ${fmt(r.free)} ${r.unit} now and raise an indent for ${fmt(short)} ${r.unit}.`
                        : `${v.verb} ${fmt(r.free)} ${r.unit} now, and the other ${fmt(short)} ${r.unit} once it is bought in.`}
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
                          else openNoScan(r.free)
                        }}
                      >
                        {v.verb} {fmt(r.free)} {r.unit}
                      </button>
                    )}
                    {!r.theirs && onIndent && (
                      <button type="button" className="btn-secondary h-9" onClick={onIndent}>
                        Raise indent
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg bg-amber-500/10 px-4 py-3 text-sm">
                  <b className="warn-text">Nothing of it is in store.</b>{' '}
                  {r.theirs ? 'The customer sends it.' : onIndent ? 'Raise an indent for it, or keep stock aside when it comes.' : 'Buy it in first (the order’s Materials tab), then send it.'}
                </div>
              ))}
          </>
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
