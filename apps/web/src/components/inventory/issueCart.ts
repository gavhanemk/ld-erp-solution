'use client'

import { useCallback, useRef, useState } from 'react'
import { api, ApiError } from '@/lib/api'
import { fitsPlaces, placesMessage } from '@ld-erp/shared'
import { r3, spread, type PlanRow } from './processPlan'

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
}

/** What the scan bar says about the last scan. */
export interface ScanSay {
  tone: 'ok' | 'bad' | 'fifo'
  text: string
  /** The sticker, for a newer one waiting on the store manager's reason. */
  code?: string
}

/** The body of POST …/issue-all and its preview. */
export interface IssueAllBody {
  stickers: Array<{ packageId: string; lineId: string; qty: number; fifoReason?: string | null; toContractorId?: string | null }>
  lines: Array<{ lineId: string; warehouseId: string; issueQty: number }>
}

const fmt = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const num = (v: string) => (v.trim() === '' ? 0 : Number(v))

export function useIssueCart(mrId: string) {
  const [picks, setPicks] = useState<Pick[]>([])
  const [typed, setTypedAll] = useState<Record<string, string>>({})
  /** "To whom" for a line's rolls kept tracked on the floor: a contractor, or empty for the department. */
  const [receiver, setReceiverAll] = useState<Record<string, string>>({})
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
    async (code: string, reason?: string | null): Promise<StickerCheck | null> => {
      const raw = code.trim()
      if (!raw) return null
      setBusy(true)
      try {
        const picked = latest.current.map((p) => ({ packageId: p.packageId, lineId: p.lineId, qty: num(p.qty) }))
        const res = await api.post<{ data: StickerCheck }>(`/inventory/requisitions/${mrId}/check-sticker`, { code: raw, picked, fifoReason: reason ?? null })
        const c = res.data
        if (c.ok) {
          const pick: Pick = { packageId: c.packageId, code: c.code, lineId: c.lineId, qty: String(c.qty), max: c.max, unit: c.unit, item: c.item, store: c.store, onFloor: c.onFloor, fifoReason: reason ?? null }
          latest.current = [...latest.current, pick]
          setPicks(latest.current)
          setSay({ tone: 'ok', text: `${c.code}: ${fmt(c.qty)} ${c.unit} of ${c.item} is on the list.` })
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
    [mrId],
  )

  const remove = (packageId: string) => {
    latest.current = latest.current.filter((p) => p.packageId !== packageId)
    setPicks(latest.current)
  }
  const setPickQty = (packageId: string, qty: string) => {
    latest.current = latest.current.map((p) => (p.packageId === packageId ? { ...p, qty } : p))
    setPicks(latest.current)
  }
  const setTyped = (lineId: string, v: string) => setTypedAll((t) => ({ ...t, [lineId]: v }))
  const setReceiver = (lineId: string, contractorId: string) => setReceiverAll((r) => ({ ...r, [lineId]: contractorId }))
  const reset = () => {
    latest.current = []
    setPicks([])
    setTypedAll({})
    setReceiverAll({})
    setSay(null)
  }

  /** How much is on the list for a line: its stickers, or its typed quantity. */
  const onList = (lineId: string) => r3(latest.current.filter((p) => p.lineId === lineId).reduce((t, p) => t + num(p.qty), 0))

  /**
   * What stops Review & Issue, in words, and the line it is on; null when the
   * list can go. `bySticker`: the lines issued by their sticker.
   */
  const problemOf = (rows: PlanRow[], bySticker: Set<string>): { text: string; lineId?: string } | null => {
    const nameOf = (r: PlanRow) => r.l.item.name
    for (const p of picks) {
      const v = num(p.qty)
      if (Number.isNaN(v) || v <= 0) return { text: `${p.code}: type how much of it goes, or take it off the list.`, lineId: p.lineId }
      if (v > p.max + 1e-9) return { text: `${p.code} holds only ${fmt(p.max)} ${p.unit}.`, lineId: p.lineId }
    }
    for (const r of rows) {
      const stickers = picks.filter((p) => p.lineId === r.l.id).reduce((t, p) => t + num(p.qty), 0)
      if (stickers > r.owed + 1e-9) return { text: `${nameOf(r)}: the stickers on the list come to ${fmt(r3(stickers))} ${r.unit}; only ${fmt(r.owed)} ${r.unit} is still needed. Lower one of them.`, lineId: r.l.id }
      if (bySticker.has(r.l.id)) continue
      const v = num(typed[r.l.id] ?? '')
      if (!v) continue
      if (Number.isNaN(v) || v < 0) return { text: `${nameOf(r)}: enter a number.`, lineId: r.l.id }
      if (!fitsPlaces(v, r.places)) return { text: `${nameOf(r)}: ${placesMessage(r.places)}`, lineId: r.l.id }
      if (v > r.owed + 1e-9) return { text: `${nameOf(r)}: only ${fmt(r.owed)} ${r.unit} is still needed.`, lineId: r.l.id }
      if (v > r.free + 1e-9) return { text: `${nameOf(r)}: only ${fmt(r.free)} ${r.unit} is in the store.`, lineId: r.l.id }
    }
    if (!picks.length && !rows.some((r) => !bySticker.has(r.l.id) && num(typed[r.l.id] ?? '') > 0)) return { text: 'Nothing on the list yet: scan a sticker, press Pick sticker, or type a quantity.' }
    return null
  }

  /** The list as the server takes it: each sticker, and each typed quantity spread over the stores that have it. */
  const body = (rows: PlanRow[], bySticker: Set<string>): IssueAllBody => ({
    stickers: picks.map((p) => ({ packageId: p.packageId, lineId: p.lineId, qty: num(p.qty), fifoReason: p.fifoReason ?? null, toContractorId: p.onFloor ? receiver[p.lineId] || null : null })),
    lines: rows
      .filter((r) => !bySticker.has(r.l.id) && num(typed[r.l.id] ?? '') > 0)
      .flatMap((r) => [...spread(r, num(typed[r.l.id] ?? '')).entries()].map(([warehouseId, issueQty]) => ({ lineId: r.l.id, warehouseId, issueQty }))),
  })

  /** The list in words, for the footer: "103.6 mtr MESSI and 20 pcs WASH CARE". */
  const summary = (rows: PlanRow[], bySticker: Set<string>) => {
    const parts = rows
      .map((r) => {
        const v = bySticker.has(r.l.id) ? onList(r.l.id) : num(typed[r.l.id] ?? '')
        return v > 0 ? `${fmt(v)} ${r.unit} ${r.l.item.name}` : null
      })
      .filter((x): x is string => !!x)
    if (!parts.length) return null
    return parts.length <= 2 ? parts.join(' and ') : `${parts.length} items`
  }

  return { picks, typed, receiver, busy, say, setSay, scan, remove, setPickQty, setTyped, setReceiver, reset, onList, problemOf, body, summary }
}

export type IssueCart = ReturnType<typeof useIssueCart>
