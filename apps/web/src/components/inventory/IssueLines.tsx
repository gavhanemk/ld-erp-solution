'use client'

import { Fragment, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, Plus, ScanLine, Tags, X } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { itemShade } from '@/lib/items'
import { StepInput } from '@/components/ui/StepInput'
import { Scanner } from '@/components/packages/Scanner'
import { FifoOverride } from '@/components/packages/FifoOverride'
import { r3, type PlanRow } from './processPlan'
import type { IssueCart, IssueWay } from './issueCart'

/** Stock of a line's item in one store with no sticker yet (GET …/fulfil `stickers.loose`). */
export interface LooseStock {
  lineId: string
  warehouseId: string
  store: string
  qty: number
  packType: string
  perPack: number | null
  /** The lot it came in with: its stickers carry it. */
  lotNo?: string | null
}

/** A sticker on a store's rack, oldest first, as GET /packages/pick lists them. */
export interface RackSticker {
  id: string
  code: string
  /** What its printed label's QR carries (the company's link, or the bare code on an older print). */
  qr?: string
  qty: number
  rack: string | null
  lotNo: string | null
  receivedOn: string | null
  takeFirst?: boolean
}

export interface Receivers {
  department: { id: string; name: string }
  contractors: Array<{ id: string; label: string; onOrder: boolean }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
/** The ways an item can go, in the owner's words (28 Dec 2026). */
const WAY_LABEL: Record<IssueWay, string> = { qty: 'Quantity', sticker: 'Scan sticker', multi: 'Multiple scan' }
/** A sticker's own number, its item's code left off when it starts with it: "2627-00642" for BUT-001/14L-BR-2627-00642. */
const ownNumber = (code: string, itemCode: string) => (code.startsWith(`${itemCode}-`) ? `No. ${code.slice(itemCode.length + 1)}` : code)
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : null)

/**
 * The query for a line's stickers in one store, as the pick list reads them: for a requisition (its id), or for an
 * order's Job Work Out (`{ moId }`, Part 3) — the order's own brand's share either way.
 */
export const pickQuery = (scope: string | { moId: string }, r: PlanRow, warehouseId: string) =>
  new URLSearchParams({
    itemId: r.l.item.id,
    warehouseId,
    ownership: r.theirs ? 'CUSTOMER_OWNED' : 'OWNED',
    ...(r.theirs && r.l.ownerCustomer?.id ? { ownerCustomerId: r.l.ownerCustomer.id } : {}),
    ...(typeof scope === 'string' ? { mrId: scope } : { moId: scope.moId }),
  }).toString()

/**
 * A line's stickers onto the list, oldest first in each store, until what is
 * still owed is covered — after Make stickers, or "Add oldest first". Stops at
 * the first sticker the server will not take; the scan bar says why.
 */
export async function fillLine(mrId: string, cart: IssueCart, r: PlanRow, storeIds: string[]) {
  for (const w of storeIds) {
    const res = await api.get<{ data: { packages: RackSticker[] } }>(`/packages/pick?${pickQuery(mrId, r, w)}`)
    for (const p of res.data.packages) {
      if (cart.onList(r.l.id) >= r.owed - 1e-9) return
      if (cart.picks.some((x) => x.packageId === p.id)) continue
      const c = await cart.scan(p.code)
      if (!c || !c.ok) return
    }
  }
}

/**
 * The Issue tab of the requisition window (26 Dec 2026, the owner: scan and
 * issue quickly; make stickers here for stock that has none). One scan bar,
 * then the lines: what each still needs, what is on the list for it, what the
 * store has, and the one thing to do next — Pick sticker, Make stickers, a
 * typed quantity, or Buy. Nothing is issued until Review & Issue, below.
 */
export function IssueLines({
  mrId,
  rows,
  cart,
  bySticker,
  byQuantity,
  wayOf,
  waysOf,
  loose,
  canIssue,
  blockedWhy,
  onMakeStickers,
  onBuy,
}: {
  mrId: string
  rows: PlanRow[]
  cart: IssueCart
  bySticker: Set<string>
  /** Lines issued by quantity whose item has stickers: typed, the stickers taken oldest first. */
  byQuantity: Set<string>
  /** How each item goes in this window: its own way, chosen on its row. */
  wayOf: (r: PlanRow) => IssueWay
  /** The ways an item can go: fabric and tagged items never by a typed quantity; an item with no sticker only by one. */
  waysOf: (r: PlanRow) => IssueWay[]
  loose: LooseStock[]
  /** False: nothing here can be issued by this person, or yet; `blockedWhy` says why. */
  canIssue: boolean
  blockedWhy?: string | null
  onMakeStickers: (r: PlanRow, stock: LooseStock) => void
  onBuy: (lineId: string) => void
}) {
  /** The line whose stickers are listed under it. */
  const [openLine, setOpenLine] = useState<string | null>(null)
  const [rack, setRack] = useState<Record<string, RackSticker[] | 'loading'>>({})
  const [filling, setFilling] = useState<string | null>(null)
  const [receivers, setReceivers] = useState<Receivers | null>(null)
  /** The line being scanned by Multiple scan: its scan box open under it. */
  const [scanFor, setScanFor] = useState<string | null>(null)
  /** Changed to give the Multiple scan box the cursor back, after a sticker was taken off. */
  const [focusKey, setFocusKey] = useState(0)
  const needReceivers = cart.picks.some((p) => p.onFloor)

  useEffect(() => {
    if (!needReceivers || receivers) return
    api
      .get<{ data: Receivers }>(`/packages/requisitions/${mrId}/receivers`)
      .then((r) => setReceivers(r.data))
      .catch(() => setReceivers({ department: { id: '', name: 'the department' }, contractors: [] }))
  }, [needReceivers, receivers, mrId])

  /** The stores where a line has stickers to give. */
  const stickerStores = (r: PlanRow) => r.stores.filter((s) => s.packN > 0 && s.free > 0)

  const openStickers = async (r: PlanRow) => {
    if (openLine === r.l.id) return setOpenLine(null)
    setOpenLine(r.l.id)
    setRack((m) => ({ ...m, [r.l.id]: 'loading' }))
    try {
      const lists = await Promise.all(stickerStores(r).map((s) => api.get<{ data: { packages: RackSticker[] } }>(`/packages/pick?${pickQuery(mrId, r, s.id)}`)))
      setRack((m) => ({ ...m, [r.l.id]: lists.flatMap((x) => x.data.packages) }))
    } catch (err) {
      setRack((m) => ({ ...m, [r.l.id]: [] }))
      cart.setSay({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not list its stickers.' })
    }
  }

  const fill = async (r: PlanRow) => {
    setFilling(r.l.id)
    try {
      await fillLine(mrId, cart, r, stickerStores(r).map((s) => s.id))
    } finally {
      setFilling(null)
    }
  }

  const small = 'text-[11px] text-muted-foreground'

  /**
   * A line with something still owed and in store: what the ticks are on. A tick
   * only selects it (28 Dec 2026, the owner: "Select All means select all materials,
   * NOT issue all materials"); each goes its own way, and only at Review & Issue.
   */
  const tickable = (r: PlanRow) => canIssue && r.owed > 0 && r.free > 0
  const isTicked = (r: PlanRow) => !!cart.selected[r.l.id]
  const tick = (r: PlanRow, on: boolean) => cart.select([r.l.id], on)
  const tickRows = rows.filter(tickable)
  /** The line Multiple scan is open on, while it still goes that way. */
  const scanning = rows.find((r) => r.l.id === scanFor && canIssue && r.owed > 0 && wayOf(r) === 'multi') ?? null
  const chooseWay = (r: PlanRow, w: IssueWay) => {
    cart.setWay(r.l.id, w)
    if (w === 'multi') {
      setScanFor(r.l.id)
      if (openLine === r.l.id) setOpenLine(null)
    } else if (scanFor === r.l.id) setScanFor(null)
  }
  /** How the item goes, chosen on its row: shown only where it has more than one way. */
  const waySwitch = (r: PlanRow) => {
    const ways = waysOf(r)
    if (!canIssue || r.owed <= 0 || r.free <= 0 || ways.length < 2) return null
    const now = wayOf(r)
    return (
      <div className="mb-1.5">
        <div role="group" aria-label={`How ${r.l.item.name} is issued`} className="inline-flex rounded-md border border-border bg-secondary p-0.5">
          {ways.map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={now === w}
              aria-label={`${r.l.item.name}: ${WAY_LABEL[w]}`}
              className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${now === w ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              onClick={() => chooseWay(r, w)}
            >
              {WAY_LABEL[w]}
            </button>
          ))}
        </div>
      </div>
    )
  }
  const allTicked = tickRows.length > 0 && tickRows.every(isTicked)
  const tickBox = (r: PlanRow) =>
    tickable(r) ? (
      <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]" checked={isTicked(r)} onChange={(e) => tick(r, e.target.checked)} aria-label={`Issue ${r.l.item.name}`} />
    ) : null
  const btn = 'btn-secondary h-8 px-2.5 text-xs'

  /** What is on the list for a line, its own way: a typed quantity, its stickers (each with its quantity), or what Multiple scan added up. */
  const onListCell = (r: PlanRow) => {
    if (r.owed <= 0) return <span className={small}>—</span>
    const w = wayOf(r)
    const mine = cart.picks.filter((p) => p.lineId === r.l.id)
    const entered = w === 'qty' ? Number(cart.typed[r.l.id] || 0) > 0 : mine.length > 0
    // Entered but unticked: kept, and said to be left out, so nothing goes unseen.
    const leftOut = entered && tickable(r) && !isTicked(r) ? <div className="warn-text mt-1 text-[11px]">Not ticked: left out of this issue</div> : null
    if (w === 'qty') {
      const most = r3(Math.min(r.owed, r.free))
      return (
        <div>
          {waySwitch(r)}
          <StepInput
            decimals={r.places > 0}
            className="form-input h-8 w-28 text-right tabular-nums"
            value={cart.typed[r.l.id] ?? ''}
            max={most}
            placeholder="0"
            disabled={!canIssue || r.free <= 0}
            onValueChange={(v) => cart.setTyped(r.l.id, v)}
            aria-label={`${r.l.item.name} quantity to issue`}
          />
          {leftOut}
        </div>
      )
    }
    const total = cart.onList(r.l.id)
    if (w === 'multi')
      return (
        <div>
          {waySwitch(r)}
          <div className={mine.length ? 'text-sm font-semibold tabular-nums text-foreground' : small}>
            {mine.length ? `${mine.length === 1 ? '1 sticker' : `${mine.length} stickers`} = ${fmt(total)} ${r.unit}` : 'Nothing scanned yet'}
          </div>
          {leftOut}
        </div>
      )
    if (!mine.length)
      return (
        <div>
          {waySwitch(r)}
          <span className={small}>Nothing yet</span>
        </div>
      )
    const floor = mine.some((p) => p.onFloor)
    return (
      <div className="space-y-1">
        {waySwitch(r)}
        {mine.map((p) => (
          <div key={p.packageId} className="flex items-center gap-1.5">
            <span className="min-w-0 truncate font-mono text-[11px] text-foreground" title={`${p.code} holds ${fmt(p.max)} ${p.unit}`}>
              {ownNumber(p.code, r.l.item.code)}
            </span>
            <StepInput
              decimals
              className="form-input h-7 w-20 px-1.5 text-right text-xs tabular-nums"
              value={p.qty}
              max={p.max}
              onValueChange={(v) => cart.setPickQty(p.packageId, v)}
              aria-label={`How much of ${p.code}`}
            />
            <span className={small}>{p.unit}</span>
            <button type="button" className="btn-ghost p-1 text-muted-foreground hover:text-destructive" onClick={() => cart.remove(p.packageId)} aria-label={`Take ${p.code} off the list`} title="Take it off the list">
              <X size={13} />
            </button>
          </div>
        ))}
        {mine.length > 1 && (
          <div className="text-[11px] font-semibold tabular-nums text-foreground">
            = {fmt(total)} {r.unit}
          </div>
        )}
        {floor && receivers && receivers.contractors.length > 0 && (
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            Goes to
            <select className="form-input h-7 px-1.5 text-xs" value={cart.receiver[r.l.id] ?? ''} onChange={(e) => cart.setReceiver(r.l.id, e.target.value)} aria-label={`${r.l.item.name} goes to`}>
              <option value="">{receivers.department.name} department</option>
              {receivers.contractors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                  {c.onOrder ? ' (on this order)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {leftOut}
      </div>
    )
  }

  /** What the store has of it: free stock, its stickers, and any without a sticker. */
  const inStoreCell = (r: PlanRow) => {
    const packN = r.stores.reduce((t, s) => t + (s.free > 0 ? s.packN : 0), 0)
    return (
      <div>
        <span className={r.free > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'}>{fmt(r.free)}</span> <span className={small}>{r.unit}</span>
        {packN > 0 && <div className={small}>{packN === 1 ? '1 sticker' : `${packN} stickers`}</div>}
        {r.stores.length > 1 && <div className={small}>{r.stores.filter((s) => s.free > 0).map((s) => s.name).join(', ')}</div>}
      </div>
    )
  }

  /** The one thing to do next on a line, in words, with its button. */
  const actionCell = (r: PlanRow) => {
    if (r.owed <= 0)
      return (
        <span className="badge-success inline-flex items-center gap-1">
          <CheckCircle2 size={12} /> Issued in full
        </span>
      )
    if (!canIssue) return <span className={small}>{blockedWhy}</span>
    const short = r3(Math.max(0, r.owed - r.free))
    const buy = short > 0 && !r.theirs && (
      <button type="button" className="text-[11px] font-medium text-primary hover:underline" onClick={() => onBuy(r.l.id)}>
        {r.free > 0 ? `Short ${fmt(short)} ${r.unit} · Buy` : 'Not in store · Buy'}
      </button>
    )
    const theirsShort = short > 0 && r.theirs && <span className="warn-text text-[11px]">Short {fmt(short)} {r.unit}: the customer sends it</span>
    const w = wayOf(r)
    if (w === 'multi') {
      const open = scanning?.l.id === r.l.id
      return (
        <div className="flex flex-col items-start gap-1.5">
          {r3(r.owed - cart.onList(r.l.id)) <= 1e-9 && (
            <span className="badge-success inline-flex items-center gap-1">
              <CheckCircle2 size={12} /> On the list
            </span>
          )}
          <button type="button" className={btn} onClick={() => setScanFor(open ? null : r.l.id)} aria-expanded={open}>
            <ScanLine size={13} /> {open ? 'Close scanner' : 'Scan stickers'}
          </button>
          {buy || theirsShort}
        </div>
      )
    }
    if (w === 'qty') {
      const n = r.stores.reduce((t, s) => t + (s.free > 0 ? s.packN : 0), 0)
      return (
        <div className="space-y-1">
          {r.free <= 0 ? (
            <span className={small}>Nothing in store</span>
          ) : byQuantity.has(r.l.id) && n > 0 ? (
            // By quantity (28 Dec 2026): its stickers are taken oldest first, and the slip says which boxes.
            <span className={small}>From its stickers, oldest first — the slip lists the boxes</span>
          ) : (
            <span className={small}>By quantity</span>
          )}
          <div>{buy || theirsShort}</div>
        </div>
      )
    }
    const left = r3(r.owed - cart.onList(r.l.id))
    const stores = stickerStores(r)
    const mine = loose.filter((x) => x.lineId === r.l.id)
    return (
      <div className="flex flex-col items-start gap-1.5">
        {left <= 1e-9 ? (
          <span className="badge-success inline-flex items-center gap-1">
            <CheckCircle2 size={12} /> On the list
          </span>
        ) : (
          <>
            {stores.length > 0 && (
              <button type="button" className={btn} onClick={() => void openStickers(r)} aria-expanded={openLine === r.l.id}>
                {openLine === r.l.id ? <ChevronUp size={13} /> : <ChevronDown size={13} />} Pick sticker
              </button>
            )}
            {mine.map((x) => (
              <div key={`${x.warehouseId}-${x.lotNo ?? ''}`} className="space-y-1">
                <p className="warn-text flex items-start gap-1 text-[11px] leading-snug">
                  <AlertTriangle size={12} className="mt-px shrink-0" />
                  {fmt(x.qty)} {r.unit} in {x.store} {x.qty === 1 ? 'has' : 'have'} no sticker yet
                </p>
                <button type="button" className={btn} onClick={() => onMakeStickers(r, x)}>
                  <Tags size={13} /> Make stickers
                </button>
              </div>
            ))}
            {!stores.length && !mine.length && r.free <= 0 && <span className={small}>Nothing in store</span>}
          </>
        )}
        {buy || theirsShort}
      </div>
    )
  }

  /** Under a line: its stickers on the racks, oldest first, to add one by one or oldest first. */
  const stickersPanel = (r: PlanRow) => {
    const list = rack[r.l.id]
    return (
      <div className="rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <p className="text-xs font-semibold text-foreground">
            Stickers of {r.l.item.name} in store <span className="font-normal text-muted-foreground">· oldest first</span>
          </p>
          <button type="button" className={btn} onClick={() => void fill(r)} disabled={filling === r.l.id || cart.busy}>
            {filling === r.l.id ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />} Add oldest first
          </button>
        </div>
        {list === 'loading' || !list ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">Reading its stickers…</p>
        ) : !list.length ? (
          <p className="px-3 py-3 text-xs text-muted-foreground">No sticker of it is in store now.</p>
        ) : (
          <ul className="divide-y divide-border">
            {list.slice(0, 30).map((p, i) => {
              const on = cart.picks.some((x) => x.packageId === p.id)
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs">
                  <span className="w-5 text-right tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="font-mono text-foreground">{p.code}</span>
                  <span className="tabular-nums text-foreground">
                    {fmt(p.qty)} {r.unit}
                  </span>
                  <span className="text-muted-foreground">{[p.rack ? `rack ${p.rack}` : null, p.lotNo ? `lot ${p.lotNo}` : null, day(p.receivedOn) ? `came in ${day(p.receivedOn)}` : null].filter(Boolean).join(' · ')}</span>
                  <span className="ml-auto">
                    {on ? (
                      <span className="text-[11px] font-medium text-emerald-600">On the list</span>
                    ) : (
                      <button type="button" className="btn-ghost h-7 px-2 text-xs font-medium text-primary" onClick={() => void cart.scan(p.code)} disabled={cart.busy}>
                        Add
                      </button>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    )
  }

  /** What the last scan said: on the list, refused and why, or a newer sticker waiting on the store manager's reason. */
  const sayBlock = () =>
    cart.say?.tone === 'fifo' && cart.say.code ? (
      // A newer sticker than one on the rack: the older goes first, unless the store manager lets this one go, with a reason.
      <FifoOverride message={cart.say.text} busy={cart.busy} onAllow={(reason) => void cart.scan(cart.say!.code!, reason)} />
    ) : cart.say ? (
      <div role="status" className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${cart.say.tone === 'ok' ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-destructive/30 bg-destructive/5'}`}>
        {cart.say.tone === 'ok' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" /> : <AlertTriangle size={16} className="mt-0.5 shrink-0 text-destructive" />}
        <p className="min-w-0 flex-1 text-foreground">{cart.say.text}</p>
        <button type="button" className="btn-ghost p-1 text-muted-foreground" onClick={() => cart.setSay(null)} aria-label="Dismiss">
          <X size={13} />
        </button>
      </div>
    ) : null

  /**
   * Multiple scan, under its line (28 Dec 2026, the owner): one scan box that keeps
   * the cursor, each sticker added as it is scanned, the total and what is still
   * to scan kept up live, and a wrong one taken off before Review & Issue.
   */
  const scanPanel = (r: PlanRow) => {
    const mine = cart.picks.filter((p) => p.lineId === r.l.id)
    const total = cart.onList(r.l.id)
    const left = r3(Math.max(0, r.owed - total))
    return (
      <div className="rounded-lg border border-primary/30 bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <p className="text-xs font-semibold text-foreground">
            Multiple scan · {r.l.item.name} <span className="font-normal text-muted-foreground">· scan its stickers one after another</span>
          </p>
          <span data-scan-progress className={`text-xs font-semibold tabular-nums ${left <= 1e-9 ? 'text-emerald-600' : 'text-foreground'}`}>
            {fmt(total)} of {fmt(r.owed)} {r.unit} scanned · {left <= 1e-9 ? 'all scanned' : `${fmt(left)} ${r.unit} to go`}
          </span>
        </div>
        <div className="space-y-2 p-3">
          <Scanner
            compact
            onCode={(c) => void cart.scan(c)}
            busy={cart.busy}
            focusKey={focusKey}
            placeholder={`Scan a ${r.l.item.name} sticker`}
            submitLabel="Add"
            cameraLabel="Scan sticker"
            ariaLabel={`Scan ${r.l.item.name} stickers`}
          />
          {sayBlock()}
          {mine.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {mine.map((p, i) => (
                <li key={p.packageId} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                  <span className="w-5 text-right tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground">{p.code}</span>
                  <StepInput
                    decimals
                    className="form-input h-7 w-20 px-1.5 text-right text-xs tabular-nums"
                    value={p.qty}
                    max={p.max}
                    onValueChange={(v) => cart.setPickQty(p.packageId, v)}
                    aria-label={`How much of ${p.code}`}
                  />
                  <span className={small}>{p.unit}</span>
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
                    <X size={13} />
                  </button>
                </li>
              ))}
              <li className="flex items-center justify-between px-2.5 py-1.5 text-xs font-semibold text-foreground">
                <span>Total · {mine.length === 1 ? '1 sticker' : `${mine.length} stickers`}</span>
                <span className="tabular-nums">
                  {fmt(total)} {r.unit}
                </span>
              </li>
            </ul>
          )}
        </div>
      </div>
    )
  }

  const nameCell = (r: PlanRow, i: number) => (
    <div className="min-w-0">
      <div className="font-medium text-foreground">
        <span className="mr-1.5 tabular-nums text-muted-foreground">{i + 1}.</span>
        {r.l.item.name}
      </div>
      {itemShade(r.l.item) && <div className={small}>{itemShade(r.l.item)}</div>}
      <div className="font-mono text-[11px] text-muted-foreground">{r.l.item.code}</div>
      {r.theirs && <div className="text-[11px] text-sky-600">Customer&apos;s own{r.l.ownerCustomer ? ` · ${r.l.ownerCustomer.name}` : ''}</div>}
    </div>
  )

  return (
    <div className="space-y-3">
      {/* One scan box at a time: this one, unless Multiple scan has its own open under a line. */}
      {canIssue && !scanning && rows.some((r) => r.owed > 0 && waysOf(r).some((w) => w !== 'qty')) && (
        <div className="space-y-2">
          <Scanner compact onCode={(c) => void cart.scan(c)} busy={cart.busy} placeholder="Scan a sticker, or type the code under its bars" submitLabel="Add" cameraLabel="Scan sticker" ariaLabel="Sticker code" />
          {sayBlock()}
        </div>
      )}

      {/* At a desk: one table, the purchase order's look. */}
      <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
        <table className="sheet-table w-full min-w-[960px] table-fixed border-collapse text-sm">
          <thead>
            <tr className="bg-secondary">
              <th className="w-10 border-b border-border px-3 py-2">
                {tickRows.length > 0 && (
                  <input
                    type="checkbox"
                    className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]"
                    checked={allTicked}
                    ref={(el) => {
                      if (el) el.indeterminate = !allTicked && tickRows.some(isTicked)
                    }}
                    onChange={() => cart.select(tickRows.map((r) => r.l.id), !allTicked)}
                    aria-label="Select all"
                    title="Select all"
                  />
                )}
              </th>
              {[
                ['Item', ''],
                ['Still needed', 'w-28 text-right'],
                ['Issued', 'w-24 text-right'],
                ['To issue now', 'w-64'],
                ['In store', 'w-36'],
                ['Next', 'w-52'],
              ].map(([label, cls]) => (
                <th key={label} className={`${cls} border-b border-border px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground ${cls.includes('right') ? '' : 'text-left'}`}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody data-grid>
            {rows.map((r, i) => (
              <Fragment key={r.l.id}>
                <tr data-grid-row className={`${i % 2 ? 'zebra-row' : 'bg-card'} [&>td]:px-3 [&>td]:py-2.5 [&>td]:align-top`}>
                  <td>{tickBox(r)}</td>
                  <td>{nameCell(r, i)}</td>
                  <td className="text-right tabular-nums">
                    <span className="font-semibold text-foreground">{fmt(r.owed)}</span> <span className={small}>{r.unit}</span>
                    {r.issued > 0 && <div className={small}>of {fmt(r.asked)}</div>}
                  </td>
                  <td className="text-right tabular-nums">{r.issued > 0 ? <span className="text-foreground">{fmt(r.issued)}</span> : <span className={small}>—</span>}</td>
                  <td>{onListCell(r)}</td>
                  <td>{inStoreCell(r)}</td>
                  <td>{actionCell(r)}</td>
                </tr>
                {openLine === r.l.id && (
                  <tr className={i % 2 ? 'zebra-row' : 'bg-card'}>
                    <td colSpan={7} className="px-3 pb-3 pt-0">
                      {stickersPanel(r)}
                    </td>
                  </tr>
                )}
                {scanning?.l.id === r.l.id && (
                  <tr className={i % 2 ? 'zebra-row' : 'bg-card'}>
                    <td colSpan={7} className="px-3 pb-3 pt-0">
                      {scanPanel(r)}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {/* On a phone: a card per item. */}
      <div className="space-y-2 md:hidden">
        {rows.map((r, i) => (
          <div key={r.l.id} className="space-y-2 rounded-lg border border-border bg-card p-3">
            <div className="flex items-start gap-2.5">
              {tickBox(r)}
              {nameCell(r, i)}
            </div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Still needed</div>
                <span className="font-semibold text-foreground">{fmt(r.owed)}</span> <span className={small}>{r.unit}</span>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Issued</div>
                {r.issued > 0 ? fmt(r.issued) : '—'}
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">In store</div>
                {inStoreCell(r)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">To issue now</div>
              {onListCell(r)}
            </div>
            {actionCell(r)}
            {openLine === r.l.id && stickersPanel(r)}
            {scanning?.l.id === r.l.id && scanPanel(r)}
          </div>
        ))}
      </div>
    </div>
  )
}
