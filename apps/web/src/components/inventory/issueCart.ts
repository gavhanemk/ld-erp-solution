'use client'

import { useCallback, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { fitsPlaces, placesMessage } from '@ld-erp/shared'
import { r3, spread, type PlanRow } from './processPlan'
import { whyOf, whyProblem, type Why } from './NoScanWhy'

/**
 * The requisition window's list (26 Dec 2026, the owner: "scan, then confirm
 * once"). Every sticker scanned or picked is checked by the server at once and
 * goes onto its line with how much of it to take; items not issued by sticker
 * take a typed quantity. Nothing leaves the store until Review & Issue and
 * Confirm — then the whole list in one save.
 */

/** What the server says of a sticker scanned into the list (POST …/check-sticker). */
export type StickerCheck =
  | { ok: true; packageId: string; code: string; lineId: string; qty: number; max: number; unit: string; item: string; store: string; onFloor: boolean }
  | { ok: false; packageId: string | null; code: string; lineId: string | null; problem: { code: string; message: string } }

/** A sticker on the list. */
export interface Pick {
  packageId: string
  code: string
  lineId: string
  /** How much of it goes, as typed: what is still owed when it was scanned. */
  qty: string
  /** What the sticker holds. */
  max: number
  unit: string
  item: string
  store: string
  /** A roll kept tracked on the floor after issue: it goes to a receiver. */
  onFloor: boolean
  /** The store manager's reason for taking it before an older one. */
  fifoReason?: string | null
  /** How it came onto the list (29 Dec 2026): scanned, picked on the screen, or added without scanning (and why). */
  via?: AddVia
  unscannedReason?: string | null
}

/** How a sticker came onto the list. */
export type AddVia = 'scan' | 'pick' | 'noscan'

/**
 * How one item goes in this window (28 Dec 2026, the owner): its own way, whatever the others' —
 * a typed quantity (its stickers then taken oldest first), its stickers scanned or picked one at a
 * time, or Multiple scan (one after another, a running total). Ticking an item only selects it.
 */
export type IssueWay = 'qty' | 'sticker' | 'multi'

/** What the scan bar says about the last scan. */
export interface ScanSay {
  tone: 'ok' | 'bad' | 'fifo'
  text: string
  /** The sticker, for a newer one waiting on the store manager's reason. */
  code?: string
}

/** The body of POST …/issue-all and its preview. */
export interface IssueAllBody {
  stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason?: string | null; toContractorId?: string | null; unscanned?: boolean; unscannedReason?: string | null }>
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number; unscannedReason?: string | null }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const num = (v: string) => (v.trim() === '' ? 0 : Number(v))

/**
 * Where the list's stickers are checked: a requisition's own (the default), or another window's that picks the same way
 * — an order's Job Work Out (Part 3) — with what else its check needs sent beside each scan.
 */
export interface CartChecks {
  one: string
  many: string
  extra?: () => Record<string, unknown>
}

export function useIssueCart(mrId: string, checks?: CartChecks) {
  // Read at the time of a scan: the window's lines as they are then.
  const via = useRef<CartChecks>({ one: `/inventory/requisitions/${mrId}/check-sticker`, many: `/inventory/requisitions/${mrId}/check-stickers` })
  via.current = checks ?? { one: `/inventory/requisitions/${mrId}/check-sticker`, many: `/inventory/requisitions/${mrId}/check-stickers` }
  const [picks, setPicks] = useState<Pick[]>([])
  const [typed, setTypedAll] = useState<Record<string, string>>({})
  /** Why a typed quantity of an item kept on stickers goes with no sticker (31 Dec 2026, the owner): picked from the list. */
  const [typedWhy, setTypedWhyAll] = useState<Record<string, Why>>({})
  /** "To whom" for a line's rolls kept tracked on the floor: a contractor, or empty for the department. */
  const [receiver, setReceiverAll] = useState<Record<string, string>>({})
  /** The items ticked: only they go at Review & Issue. A tick fills nothing in. */
  const [selected, setSelectedAll] = useState<Record<string, boolean>>({})
  /** The way chosen for an item here; one not chosen goes its category's way. */
  const [way, setWayAll] = useState<Record<string, IssueWay>>({})
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState<ScanSay | null>(null)
  // The list as the next scan is checked against: never a stale copy from an earlier render.
  const latest = useRef<Pick[]>([])
  latest.current = picks

  /**
   * A code scanned, typed or picked: checked by the server and, when it may
   * go, put on its line. `reason`: the store manager's, for a newer sticker.
   * Returns the check, so a caller filling a line can carry on or stop.
   */
  const scan = useCallback(
    async (code: string, reason?: string | null, opts: { via?: AddVia; unscannedReason?: string | null; qty?: number } = {}): Promise<StickerCheck | null> => {
      const raw = code.trim()
      if (!raw) return null
      // The phone's issue QR scanned into the desk's box: it is for the store phone, not a sticker.
      if (raw.startsWith('/inventory/issue-pick?')) {
        setSay({ tone: 'bad', text: "That is the phone's issue QR: scan it with the store phone (its camera, Google Lens or the ERP's Scan screen) to open the list there." })
        return null
      }
      if ((opts.via ?? 'scan') === 'scan') {
        const up = raw.toUpperCase()
        const on = latest.current.find((p) => p.code.toUpperCase() === up || p.code.toUpperCase().endsWith(`-${up}`))
        if (on) {
          if (on.via !== 'scan') {
            latest.current = latest.current.map((p) => (p.packageId === on.packageId ? { ...p, via: 'scan' as const, unscannedReason: null } : p))
            setPicks(latest.current)
          }
          setSay({ tone: 'ok', text: on.via === 'scan' ? `${on.code} is already scanned.` : `${on.code} checked: the box is here.` })
          return { ok: true, packageId: on.packageId, code: on.code, lineId: on.lineId, qty: num(on.qty), max: on.max, unit: on.unit, item: on.item, store: on.store, onFloor: on.onFloor }
        }
      }
      setBusy(true)
      try {
        const picked = latest.current.map((p) => ({ packageId: p.packageId, lineId: p.lineId, qty: num(p.qty) }))
        const res = await api.post<{ data: StickerCheck }>(via.current.one, { ...via.current.extra?.(), code: raw, picked, fifoReason: reason ?? null })
        const c = res.data
        if (c.ok) {
          // Added without scanning for a set quantity: never more of this sticker than that.
          const qty = opts.qty && opts.qty > 0 ? Math.min(opts.qty, c.qty) : c.qty
          const pick: Pick = {
            packageId: c.packageId,
            code: c.code,
            lineId: c.lineId,
            qty: String(qty),
            max: c.max,
            unit: c.unit,
            item: c.item,
            store: c.store,
            onFloor: c.onFloor,
            fifoReason: reason ?? null,
            via: opts.via ?? 'scan',
            unscannedReason: opts.via === 'noscan' ? (opts.unscannedReason ?? null) : null,
          }
          latest.current = [...latest.current, pick]
          setPicks(latest.current)
          // A sticker scanned: its item is ticked and goes by its stickers, never a typed quantity as well.
          setSelectedAll((s) => (s[c.lineId] ? s : { ...s, [c.lineId]: true }))
          setWayAll((w) => (w[c.lineId] === 'multi' || w[c.lineId] === 'sticker' ? w : { ...w, [c.lineId]: 'sticker' }))
          setTypedAll((t) => (t[c.lineId] ? { ...t, [c.lineId]: '' } : t))
          setSay({ tone: 'ok', text: `${c.code}: ${fmt(qty)} ${c.unit} of ${c.item} is on the list${opts.via === 'noscan' ? ', added without scanning' : ''}.` })
        } else {
          setSay({ tone: c.problem.code === 'FIFO_OLDER' ? 'fifo' : 'bad', text: c.problem.message, code: c.code })
        }
        return c
      } catch (err) {
        setSay({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not read that sticker. Try again.' })
        return null
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  /**
   * The oldest stickers for a quantity, onto the list in one go (29 Dec 2026, the owner: "too much time" a sticker at a
   * time on live): one call checks them in order, each as a scan would; all that pass go on together. Stops at the
   * first refused, saying why. The order is the window's: oldest first.
   */
  const fill = async (
    lineId: string,
    candidates: string[],
    qty: number,
    opts: { via: AddVia; unscannedReason?: string | null },
  ): Promise<{ added: number; total: number; problem: StickerCheck | null }> => {
    setBusy(true)
    try {
      const picked = latest.current.map((p) => ({ packageId: p.packageId, lineId: p.lineId, qty: num(p.qty) }))
      const res = await api.post<{ data: StickerCheck[] }>(via.current.many, { ...via.current.extra?.(), lineId, qty, candidates, picked })
      const ok = res.data.filter((c): c is Extract<StickerCheck, { ok: true }> => c.ok)
      const problem = res.data.find((c) => !c.ok) ?? null
      const adds: Pick[] = ok.map((c) => ({
        packageId: c.packageId,
        code: c.code,
        lineId: c.lineId,
        qty: String(c.qty),
        max: c.max,
        unit: c.unit,
        item: c.item,
        store: c.store,
        onFloor: c.onFloor,
        fifoReason: null,
        via: opts.via,
        unscannedReason: opts.via === 'noscan' ? (opts.unscannedReason ?? null) : null,
      }))
      if (adds.length) {
        latest.current = [...latest.current, ...adds]
        setPicks(latest.current)
        setSelectedAll((s) => (s[lineId] ? s : { ...s, [lineId]: true }))
        setWayAll((w) => (w[lineId] === 'multi' || w[lineId] === 'sticker' ? w : { ...w, [lineId]: 'sticker' }))
        setTypedAll((t) => (t[lineId] ? { ...t, [lineId]: '' } : t))
      }
      const total = ok.reduce((t, c) => t + c.qty, 0)
      if (problem && !problem.ok) setSay({ tone: problem.problem.code === 'FIFO_OLDER' ? 'fifo' : 'bad', text: `${adds.length ? `${adds.length} on the list (${fmt(total)} ${ok[0].unit}); then ` : ''}${problem.problem.message}`, code: problem.code })
      else if (adds.length)
        setSay({ tone: 'ok', text: `${adds.length} ${adds.length === 1 ? 'sticker' : 'stickers'} on the list, oldest first: ${fmt(total)} ${ok[0].unit}${opts.via === 'noscan' ? ', added without scanning' : ''}.` })
      return { added: adds.length, total, problem }
    } catch (err) {
      setSay({ tone: 'bad', text: err instanceof ApiError ? err.message : 'Could not check the stickers. Try again.' })
      return { added: 0, total: 0, problem: null }
    } finally {
      setBusy(false)
    }
  }

  const remove = (packageId: string) => {
    latest.current = latest.current.filter((p) => p.packageId !== packageId)
    setPicks(latest.current)
  }
  const setPickQty = (packageId: string, qty: string) => {
    latest.current = latest.current.map((p) => (p.packageId === packageId ? { ...p, qty } : p))
    setPicks(latest.current)
  }
  /** A quantity typed: its item is ticked too. */
  const setTyped = (lineId: string, v: string) => {
    setTypedAll((t) => ({ ...t, [lineId]: v }))
    if (num(v) > 0) setSelectedAll((s) => (s[lineId] ? s : { ...s, [lineId]: true }))
  }
  /** Ticks or unticks items. Unticked, what is entered for it stays, left out of this issue. */
  const select = (lineIds: string[], on: boolean) =>
    setSelectedAll((s) => {
      const next = { ...s }
      for (const id of lineIds) next[id] = on
      return next
    })
  /** An item's way changed: it is ticked, and what the other way had entered for it is cleared. */
  const setWay = (lineId: string, w: IssueWay) => {
    setWayAll((x) => ({ ...x, [lineId]: w }))
    setSelectedAll((s) => ({ ...s, [lineId]: true }))
    if (w === 'qty') {
      latest.current = latest.current.filter((p) => p.lineId !== lineId)
      setPicks(latest.current)
    } else setTypedAll((t) => ({ ...t, [lineId]: '' }))
  }
  const setReceiver = (lineId: string, contractorId: string) => setReceiverAll((r) => ({ ...r, [lineId]: contractorId }))
  const setTypedWhy = (lineId: string, w: Why) => setTypedWhyAll((x) => ({ ...x, [lineId]: w }))
  /**
   * A line's stickers picked on the screen and not scanned, gone without scanning instead, with a reason (31 Dec 2026,
   * the owner: manual issue only as an emergency, with a reason). Scanning one afterwards makes it scanned again.
   */
  const markNoScan = (lineId: string, reason: string) => {
    latest.current = latest.current.map((p) => (p.lineId === lineId && p.via === 'pick' ? { ...p, via: 'noscan' as const, unscannedReason: reason } : p))
    setPicks(latest.current)
  }
  const reset = () => {
    latest.current = []
    setPicks([])
    setTypedAll({})
    setTypedWhyAll({})
    setReceiverAll({})
    setSelectedAll({})
    setWayAll({})
    setSay(null)
  }

  /** How much is on the list for a line: its stickers, or its typed quantity. */
  const onList = (lineId: string) => r3(latest.current.filter((p) => p.lineId === lineId).reduce((t, p) => t + num(p.qty), 0))

  /** The items going at Review & Issue: ticked, with something still owed. */
  const going = (rows: PlanRow[]) => rows.filter((r) => selected[r.l.id] && r.owed > 0)

  /**
   * What stops Review & Issue, in words — every ticked item checked on its own,
   * its own way — and the first line it is on; null when the list can go.
   * `wayOf`: how each item goes. `typedNeedsWhy`: a typed item kept on stickers, whose stock here has none: it goes
   * only with a reason. Since 31 Dec 2026 (the owner: "no material should be issued without valid scanning or
   * authorised manual issue with a selected reason") a sticker picked on the screen is scanned before it goes, or
   * marked as going without scanning, with a reason; the phone's issue QR checks each box there instead.
   */
  const problemOf = (
    rows: PlanRow[],
    wayOf: (r: PlanRow) => IssueWay,
    /** phone: the list goes to the store phone (One QR for all), which checks each box there, so a picked sticker may wait. */
    opts: { typedNeedsWhy?: (r: PlanRow) => boolean; phone?: boolean } = {},
  ): { text: string; lineId?: string } | null => {
    const go = going(rows)
    if (!go.length) return { text: 'Tick what to issue now, then type its quantity or scan its stickers.' }
    const out: Array<{ text: string; lineId: string }> = []
    for (const r of go) {
      const name = r.l.item.name
      const no = (text: string) => out.push({ text, lineId: r.l.id })
      if (wayOf(r) === 'qty') {
        const v = num(typed[r.l.id] ?? '')
        if (Number.isNaN(v) || v < 0) no(`${name}: enter a number.`)
        else if (!v) no(`${name}: type how much to issue, or untick it.`)
        else if (!fitsPlaces(v, r.places)) no(`${name}: ${placesMessage(r.places)}`)
        else if (v > r.owed + 1e-9) no(`${name}: only ${fmt(r.owed)} ${r.unit} is still needed.`)
        else if (v > r.free + 1e-9) no(`${name}: only ${fmt(r.free)} ${r.unit} is in the store.`)
        else if (opts.typedNeedsWhy?.(r) && whyProblem(typedWhy[r.l.id])) no(`${name} has no sticker in store: make its stickers and scan them, or pick why it goes without one.`)
        continue
      }
      const mine = picks.filter((p) => p.lineId === r.l.id)
      if (!mine.length) {
        no(`${name}: scan or pick its stickers, or untick it.`)
        continue
      }
      const bad = mine.find((p) => Number.isNaN(num(p.qty)) || num(p.qty) <= 0 || num(p.qty) > p.max + 1e-9)
      if (bad) no(num(bad.qty) > bad.max + 1e-9 ? `${bad.code} holds only ${fmt(bad.max)} ${bad.unit}.` : `${bad.code}: type how much of it goes, or take it off the list.`)
      else {
        const stickers = mine.reduce((t, p) => t + num(p.qty), 0)
        const unchecked = opts.phone ? 0 : mine.filter((p) => p.via === 'pick').length
        if (stickers > r.owed + 1e-9) no(`${name}: the stickers on the list come to ${fmt(r3(stickers))} ${r.unit}; only ${fmt(r.owed)} ${r.unit} is still needed. Lower one of them.`)
        else if (unchecked)
          no(
            `${name}: ${unchecked} ${unchecked === 1 ? 'sticker' : 'stickers'} picked on the screen ${unchecked === 1 ? 'is' : 'are'} not scanned yet. Scan ${unchecked === 1 ? 'it' : 'each'} (or Show on screen), use One QR for all to check them on the phone, or mark them without scanning with a reason.`,
          )
        else if (mine.some((p) => p.via === 'noscan' && !(p.unscannedReason ?? '').trim())) no(`${name}: pick why it goes without scanning.`)
      }
    }
    return out.length ? { text: out.map((x) => x.text).join(' '), lineId: out[0].lineId } : null
  }

  /** The ticked items as the server takes them: their stickers, and their typed quantities spread over the stores that have them. */
  const body = (rows: PlanRow[], wayOf: (r: PlanRow) => IssueWay): IssueAllBody => {
    const go = going(rows)
    const byStickers = new Set(go.filter((r) => wayOf(r) !== 'qty').map((r) => r.l.id))
    return {
      stickers: picks
        .filter((p) => byStickers.has(p.lineId))
        .map((p) => ({
          packageId: p.packageId,
          lineId: p.lineId,
          qty: num(p.qty),
          fifoReason: p.fifoReason ?? null,
          toContractorId: p.onFloor ? receiver[p.lineId] || null : null,
          ...(p.via === 'noscan' ? { unscanned: true, unscannedReason: p.unscannedReason ?? null } : {}),
        })),
      lines: go
        .filter((r) => wayOf(r) === 'qty' && num(typed[r.l.id] ?? '') > 0)
        .flatMap((r) =>
          [...spread(r, num(typed[r.l.id] ?? '')).entries()].map(([warehouseId, issueQty]) => ({ lineId: r.l.id, warehouseId, issueQty, ...(whyOf(typedWhy[r.l.id]) ? { unscannedReason: whyOf(typedWhy[r.l.id]) } : {}) })),
        ),
    }
  }

  /** The list in words, for the footer: "103.6 mtr MESSI and 20 pcs WASH CARE". */
  const summary = (rows: PlanRow[], wayOf: (r: PlanRow) => IssueWay) => {
    const parts = going(rows)
      .map((r) => {
        const v = wayOf(r) !== 'qty' ? onList(r.l.id) : num(typed[r.l.id] ?? '')
        return v > 0 ? `${fmt(v)} ${r.unit} ${r.l.item.name}` : null
      })
      .filter((x): x is string => !!x)
    if (!parts.length) return null
    return parts.length <= 2 ? parts.join(' and ') : `${parts.length} items`
  }

  return { picks, typed, typedWhy, receiver, selected, way, busy, say, setSay, scan, fill, remove, setPickQty, setTyped, setTypedWhy, markNoScan, select, setWay, setReceiver, reset, onList, problemOf, body, summary }
}

export type IssueCart = ReturnType<typeof useIssueCart>
