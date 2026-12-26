'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Boxes, ClipboardList, Copy, Download, FileSpreadsheet, Loader2, Lock, Plus, Redo2, Search, Trash2, Undo2, Upload, X } from 'lucide-react'
import { api, ApiError, tokens } from '@/lib/api'
import { cn } from '@/lib/utils'
import { SmartSelect } from '@/components/ui/SmartSelect'
import { StepInput } from '@/components/ui/StepInput'
import { ColourDot } from '@/components/ui/PickPanel'
import { MultiFilter } from '@/components/ui/MultiFilter'
import { Section } from '@/components/purchase/Section'
import { CountPicker } from './CountPicker'

/*
 * Opening Stock for raw materials as one count sheet (26 Dec 2026, the owner: "Make Opening Stock faster", then
 * "I don't need all … make it like data entry in a traditional Excel spreadsheet"):
 *
 *   - Choose what to count: tick categories, then only the items you have and, for an item in colours and sizes, only
 *     the colours and sizes you have (CountPicker). A search adds one item.
 *   - A spreadsheet: row numbers, gridlines, the header and the code frozen; Enter goes down (Shift+Enter up), Tab
 *     right, the arrows move cell to cell; typing over a cell replaces it; Ctrl+D fills from the cell above; a block
 *     pasted from Excel fills Qty and Rate down; Ctrl+Z / Ctrl+Y undo and redo; a column heading sorts.
 *   - Smart filters: Filled / Empty / Errors, Item, Colour, Size, Store, and checks (counted as 0, store warning,
 *     already counted, no rate, rate not last bought), a search; a status bar with the rows shown, quantities and value.
 *   - Blank = not counted, not saved; 0 = counted, none found. The rate starts at the last purchase rate.
 *   - Download the sheet of the rows picked; upload it filled: good rows come in, error rows are listed with why.
 *   - A stock code already counted in its store is locked; "Add more to it" with a reason unlocks it. The store can be
 *     changed on any row; one that does not suit the item is warned about.
 *
 * The sheet itself saves nothing: its lines go to the entry's Review and Save, checked and posted as every entry is.
 */

export interface CountItem {
  id: string
  code: string
  name: string
  parent: { id: string; code: string; name: string } | null
  colour: string | null
  size: string | null
  unit: string
  decimals: number | null
  categoryId: string
  category: string
  fabric: boolean
  standardRate: number | null
  lastRate: number | null
  lastAt: string | null
  counted: Array<{ warehouseId: string; store: string; number: string }>
}
export interface Roll {
  key: string
  lot: string
  roll: string
  metres: string
}
export interface SheetRow {
  itemId: string
  /** '' = not counted; '0' = counted, none found. A fabric with rolls counts their metres instead. */
  qty: string
  rate: string
  /** '' = the entry's store. */
  storeId: string
  rolls: Roll[]
  /** "Add more to it": stock already counted in this store, more on purpose — and why. */
  adding: boolean
  addMore: string
}
export interface SheetState {
  items: CountItem[]
  rows: SheetRow[]
  /** Where each category's stock is kept now, most first. */
  usual: Record<string, Array<{ warehouseId: string; n: number }>>
  stores: Array<{ id: string; name: string; kind: string }>
  /** The uploaded sheet's fingerprint and name, when the rows came from one. */
  fileHash: string | null
  fileName: string | null
}
export const emptySheet = (): SheetState => ({ items: [], rows: [], usual: {}, stores: [], fileHash: null, fileName: null })

interface Category {
  id: string
  name: string
  fabric: boolean
}
interface Loaded {
  items: CountItem[]
  categories: Category[]
  usualStores: SheetState['usual']
  stores: SheetState['stores']
}
interface CheckResult {
  fileHash: string
  savedAs: string | null
  items: Array<{ itemId: string; code: string; qty: number; rate: number | null; storeId: string | null }>
  rolls: Array<{ itemId: string; code: string; qty: number; rate: number | null; storeId: string | null; lot: string; roll: string }>
  errors: Array<{ tab: string; row: number; code: string; problem: string }>
  checked: number
}

let rollSeq = 0
const rollKey = () => `r${Date.now().toString(36)}${(rollSeq++).toString(36)}`
const n = (s: string) => Number(s.replace(/,/g, ''))
const blank = (s: string) => s.trim() === ''
const money = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const qtyText = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const KIND_WORD: Record<string, string> = { FINISHED_GOODS: 'finished goods', WIP: 'work-in-progress', QC_HOLD: 'QC hold', REJECTED: 'rejected stock', SCRAP: 'scrap', JOB_WORK: 'job work', TRANSIT: 'goods-on-the-way', SAMPLE: 'sample' }

/** A row's metres from its rolls, or its quantity as typed (null when not counted). */
export function rowQty(row: SheetRow): number | null {
  if (row.rolls.length) return row.rolls.reduce((s, r) => s + (n(r.metres) || 0), 0)
  return blank(row.qty) ? null : n(row.qty)
}

/** The store a row is in: its own, else the entry's. */
const storeOf = (row: SheetRow, fallback: string) => row.storeId || fallback

/** A row's own slips, before the server sees it: not a number, below nought, a fraction of a whole-number item. */
export function rowErrors(row: SheetRow, it: CountItem | undefined): string[] {
  const out: string[] = []
  if (!it) return ['This item is no longer in Items & Products.']
  if (!row.rolls.length && !blank(row.qty)) {
    const q = n(row.qty)
    if (Number.isNaN(q)) out.push(`"${row.qty}" is not a number.`)
    else if (q < 0) out.push('A count cannot be below nought.')
    else if (it.decimals === 0 && !Number.isInteger(q)) out.push(`${it.code} is counted in whole ${it.unit || 'units'}.`)
  }
  for (const r of row.rolls) {
    if (blank(r.metres) || Number.isNaN(n(r.metres)) || !(n(r.metres) > 0)) out.push(`Roll ${r.roll || r.lot || '?'}: give its metres.`)
  }
  if (!blank(row.rate) && (Number.isNaN(n(row.rate)) || n(row.rate) < 0)) out.push(`Rate "${row.rate}" is not a rate.`)
  if (row.adding && !row.addMore.trim()) out.push('Say why more is added to stock already counted.')
  return out
}

/** Whether a row's stock code is already counted in the store it is in now. */
export const countedIn = (it: CountItem | undefined, storeId: string) => it?.counted.find((c) => c.warehouseId === storeId) ?? null

/**
 * The count sheet as entry lines: counted rows (a fabric's rolls a line per lot, each roll its own sticker), and the
 * rows counted as nought apart. Blank rows are not counted and not sent.
 */
export function sheetLines(
  sheet: SheetState,
  ctx: { date: string; status: string; storeId: string; storeName: (id: string) => string; customer: string },
) {
  const lines: Array<Record<string, unknown>> = []
  const refs: Array<{ key: string; label: string }> = []
  const zeros: Array<{ code: string; location: string; date: string }> = []
  const zeroKeys: string[] = []
  let value = 0
  const byId = new Map(sheet.items.map((i) => [i.id, i]))
  const base = { date: ctx.date, status: ctx.status, process: 'Store', ...(ctx.customer ? { customer: ctx.customer } : {}) }
  for (const row of sheet.rows) {
    const it = byId.get(row.itemId)
    if (!it) continue
    const q = rowQty(row)
    if (q === null || Number.isNaN(q)) continue
    const location = ctx.storeName(storeOf(row, ctx.storeId))
    const rate = ctx.customer ? '' : row.rate.trim()
    const more = row.adding && row.addMore.trim() ? { addMore: row.addMore.trim() } : {}
    if (q === 0 && !row.rolls.length) {
      zeros.push({ code: it.code, location, date: ctx.date })
      zeroKeys.push(it.id)
      continue
    }
    if (row.rolls.length) {
      // A line per lot, each roll its own sticker with its roll number.
      const lots = new Map<string, Roll[]>()
      for (const r of row.rolls) lots.set(r.lot.trim(), [...(lots.get(r.lot.trim()) ?? []), r])
      for (const [lot, rs] of lots) {
        const metres = rs.map((r) => n(r.metres) || 0)
        const total = Math.round(metres.reduce((s, m) => s + m, 0) * 1000) / 1000
        value += total * (n(rate) || 0)
        lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: total, rate, lot, pack: { type: 'ROLL', qtys: metres, refs: rs.map((r) => r.roll.trim() || null) }, ...more })
        refs.push({ key: it.id, label: `${it.code}${lot ? ` lot ${lot}` : ''}` })
      }
      continue
    }
    value += q * (n(rate) || 0)
    lines.push({ ...base, location, category: it.category, code: it.code, uom: it.unit, qty: q, rate, ...more })
    refs.push({ key: it.id, label: it.code })
  }
  const entered = sheet.rows.filter((r) => rowQty(r) !== null).length
  return { lines, refs, zeros, zeroKeys, value, entered, total: sheet.rows.length }
}

/** A file from the API with the sign-in token, handed to the browser to save. */
async function download(path: string, body?: unknown) {
  const base = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api'
  const res = await fetch(`${base}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${tokens.access() ?? ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let message = `The sheet could not be made (${res.status}).`
    try {
      message = ((await res.json()) as { message?: string }).message ?? message
    } catch {
      // Not JSON: the status says it.
    }
    throw new Error(message)
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'opening-stock-count-sheet.xlsx'
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const asBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:.*?;base64,/, ''))
    reader.onerror = () => reject(new Error('The file could not be read.'))
    reader.readAsDataURL(file)
  })

type Status = 'ALL' | 'FILLED' | 'EMPTY' | 'ERRORS'
type Check = 'ZERO' | 'WARN' | 'COUNTED' | 'NORATE' | 'NOTLAST'
type SortCol = 'item' | 'code' | 'colour' | 'size' | 'store' | 'qty' | 'value'
const CHECK_WORD: Record<Check, string> = {
  ZERO: 'Counted as 0',
  WARN: 'Store warning',
  COUNTED: 'Already counted',
  NORATE: 'No rate',
  NOTLAST: 'Rate not last bought',
}
type Col = 'store' | 'qty' | 'rate'

export function CountSheet({
  sheet,
  onChange,
  storeId,
  noRates,
  problems,
}: {
  sheet: SheetState
  onChange: (next: SheetState) => void
  /** The entry's store: every row's unless the row has its own. */
  storeId: string
  /** A customer's material: no rates. */
  noRates: boolean
  /** What the Review found, by stock code (item id). */
  problems: Map<string, string[]>
}) {
  const [categories, setCategories] = useState<Category[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [pickerItems, setPickerItems] = useState<CountItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<CountItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [openRolls, setOpenRolls] = useState<Set<string>>(new Set())
  const [upload, setUpload] = useState<CheckResult | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  // The smart filters, and the sort.
  const [status, setStatus] = useState<Status>('ALL')
  const [find, setFind] = useState('')
  const [fItem, setFItem] = useState<string[]>([])
  const [fColour, setFColour] = useState<string[]>([])
  const [fSize, setFSize] = useState<string[]>([])
  const [fStore, setFStore] = useState<string[]>([])
  const [fCheck, setFCheck] = useState<string[]>([])
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 }>({ col: 'item', dir: 1 })
  const fileRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLTableElement>(null)
  // The latest sheet, for handlers that finish after a render (a search, an upload, undo).
  const latest = useRef(sheet)
  latest.current = sheet

  // ── Undo and redo: every change remembered; typing in one box is one step. ──
  const past = useRef<SheetState[]>([])
  const future = useRef<SheetState[]>([])
  const lastStep = useRef<{ at: number; tag: string }>({ at: 0, tag: '' })
  const [, setTick] = useState(0)
  const change = (next: SheetState, tag = '') => {
    const now = Date.now()
    if (!(tag && tag === lastStep.current.tag && now - lastStep.current.at < 1500)) {
      past.current.push(latest.current)
      if (past.current.length > 150) past.current.shift()
    }
    lastStep.current = { at: now, tag }
    future.current = []
    onChange(next)
    setTick((t) => t + 1)
  }
  const undo = () => {
    const prev = past.current.pop()
    if (!prev) return
    future.current.push(latest.current)
    lastStep.current = { at: 0, tag: '' }
    onChange(prev)
    setTick((t) => t + 1)
  }
  const redo = () => {
    const next = future.current.pop()
    if (!next) return
    past.current.push(latest.current)
    lastStep.current = { at: 0, tag: '' }
    onChange(next)
    setTick((t) => t + 1)
  }

  // The categories to tick, and the stores, once.
  useEffect(() => {
    let live = true
    api
      .get<{ data: Loaded }>('/inventory/opening-stock/count-items?categoryIds=none')
      .then((r) => {
        if (!live) return
        setCategories(r.data.categories)
        if (!latest.current.stores.length) onChange({ ...latest.current, stores: r.data.stores })
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the categories. Is the API running?'))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [])

  // A search adds one item, as you type.
  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) {
      setHits(null)
      return
    }
    let live = true
    setSearching(true)
    const t = setTimeout(() => {
      api
        .get<{ data: Loaded }>(`/inventory/opening-stock/count-items?q=${encodeURIComponent(q)}`)
        .then((r) => live && setHits(r.data.items))
        .catch(() => live && setHits([]))
        .finally(() => live && setSearching(false))
    }, 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])

  const byId = useMemo(() => new Map(sheet.items.map((i) => [i.id, i])), [sheet.items])
  const onSheet = useMemo(() => new Set(sheet.rows.map((r) => r.itemId)), [sheet.rows])

  /** Stock codes added as rows (each once), the rate starting at the last purchase rate, else the standard rate. */
  const merge = (cur: SheetState, add: Partial<Loaded> & { items: CountItem[] }, fill?: (row: SheetRow, it: CountItem) => SheetRow): SheetState => {
    const have = new Set(cur.items.map((i) => i.id))
    const items = [...cur.items, ...add.items.filter((i) => !have.has(i.id))]
    const rows = [...cur.rows]
    for (const it of add.items) {
      let at = rows.findIndex((r) => r.itemId === it.id)
      if (at < 0) {
        const start = it.lastRate ?? it.standardRate
        rows.push({ itemId: it.id, qty: '', rate: !noRates && start != null ? String(start) : '', storeId: '', rolls: [], adding: false, addMore: '' })
        at = rows.length - 1
      }
      if (fill) rows[at] = fill(rows[at], it)
    }
    const order = (r: SheetRow) => {
      const it = items.find((i) => i.id === r.itemId)
      return `${it?.category ?? ''}|${it?.parent?.name ?? it?.name ?? ''}|${it?.size ?? ''}|${it?.colour ?? ''}|${it?.code ?? ''}`
    }
    rows.sort((a, b) => order(a).localeCompare(order(b), undefined, { numeric: true }))
    return { ...cur, items, rows, usual: { ...cur.usual, ...(add.usualStores ?? {}) }, stores: add.stores?.length ? add.stores : cur.stores }
  }

  /** The categories ticked: their items into the picker, to choose from. */
  const showItems = async (ids: string[]) => {
    setLoading(true)
    setError(null)
    try {
      const r = await api.get<{ data: Loaded }>(`/inventory/opening-stock/count-items?categoryIds=${encodeURIComponent(ids.join(','))}`)
      setPickerItems(r.data.items)
      // Where these categories are kept, for the store warning.
      onChange({ ...latest.current, usual: { ...latest.current.usual, ...r.data.usualStores }, stores: r.data.stores?.length ? r.data.stores : latest.current.stores })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the items.')
    } finally {
      setLoading(false)
    }
  }

  const setRow = (itemId: string, patch: Partial<SheetRow>, tag = '') => change({ ...sheet, rows: sheet.rows.map((r) => (r.itemId === itemId ? { ...r, ...patch } : r)) }, tag)
  const removeRow = (itemId: string) => change({ ...sheet, rows: sheet.rows.filter((r) => r.itemId !== itemId), items: sheet.items.filter((i) => i.id !== itemId) })

  const errorsOf = (row: SheetRow) => [...rowErrors(row, byId.get(row.itemId)), ...(problems.get(row.itemId) ?? [])]
  const lockedOf = (row: SheetRow) => {
    const c = countedIn(byId.get(row.itemId), storeOf(row, storeId))
    return c && !row.adding ? c : null
  }

  /** A store that does not suit the item: never refused, said on the item's line (or the row's own). */
  const storeWarning = (it: CountItem, sid: string): string | null => {
    const st = sheet.stores.find((s) => s.id === sid)
    if (!st) return null
    if (st.kind && !['GENERAL', 'RAW_MATERIAL'].includes(st.kind)) return `${st.name} is a ${KIND_WORD[st.kind] ?? st.kind.toLowerCase()} store: raw materials are not usually kept there.`
    const usual = sheet.usual[it.categoryId] ?? []
    if (usual.length) {
      if (usual.some((u) => u.warehouseId === sid)) return null
      const top = sheet.stores.find((s) => s.id === usual[0].warehouseId)
      return top ? `${it.category} is usually kept in ${top.name}.` : null
    }
    const fabricStore = /fabric/i.test(st.name)
    if (fabricStore && !it.fabric) return `${st.name} is for fabric: ${it.category} is usually kept in another store.`
    const other = sheet.stores.find((s) => /fabric/i.test(s.name))
    if (it.fabric && !fabricStore && other) return `Fabric is usually kept in ${other.name}.`
    return null
  }
  const isLastRate = (row: SheetRow, it: CountItem) => it.lastRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.lastRate) < 0.005
  const checksOf = (row: SheetRow, it: CountItem): Check[] => {
    const out: Check[] = []
    const q = rowQty(row)
    if (q === 0) out.push('ZERO')
    if (storeWarning(it, storeOf(row, storeId))) out.push('WARN')
    if (countedIn(it, storeOf(row, storeId))) out.push('COUNTED')
    if (!noRates && blank(row.rate)) out.push('NORATE')
    if (!noRates && !blank(row.rate) && !isLastRate(row, it)) out.push('NOTLAST')
    return out
  }

  // ── The rows shown: every filter, then the sort ──
  const parentKey = (it: CountItem | undefined) => it?.parent?.id ?? it?.id ?? ''
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase()
    const out = sheet.rows.filter((r) => {
      const it = byId.get(r.itemId)
      if (!it) return false
      const qty = rowQty(r)
      if (status === 'FILLED' && qty === null) return false
      if (status === 'EMPTY' && qty !== null) return false
      if (status === 'ERRORS' && !errorsOf(r).length) return false
      if (fItem.length && !fItem.includes(parentKey(it))) return false
      if (fColour.length && !fColour.includes(it.colour ?? '')) return false
      if (fSize.length && !fSize.includes(it.size ?? '')) return false
      if (fStore.length && !fStore.includes(storeOf(r, storeId))) return false
      if (fCheck.length && !checksOf(r, it).some((c) => fCheck.includes(c))) return false
      if (q && ![it.code, it.name, it.parent?.name, it.colour, it.size].some((x) => (x ?? '').toLowerCase().includes(q))) return false
      return true
    })
    if (sort.col === 'item' && sort.dir === 1) return out
    const valueOf = (r: SheetRow) => {
      const it = byId.get(r.itemId)!
      const q = rowQty(r)
      switch (sort.col) {
        case 'code':
          return it.code
        case 'colour':
          return it.colour ?? ''
        case 'size':
          return it.size ?? ''
        case 'store':
          return sheet.stores.find((s) => s.id === storeOf(r, storeId))?.name ?? ''
        case 'qty':
          return q ?? -1
        case 'value':
          return q === null ? -1 : q * (n(r.rate) || 0)
        default:
          return `${it.parent?.name ?? it.name}|${it.code}`
      }
    }
    return [...out].sort((a, b) => {
      const x = valueOf(a)
      const y = valueOf(b)
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- errorsOf / checksOf read sheet, problems and storeId
  }, [sheet, byId, status, find, fItem, fColour, fSize, fStore, fCheck, sort, problems, storeId, noRates])
  const grouped = sort.col === 'item' && sort.dir === 1

  const counts = useMemo(() => {
    let filled = 0
    let bad = 0
    for (const r of sheet.rows) {
      if (rowQty(r) !== null) filled += 1
      if (errorsOf(r).length) bad += 1
    }
    return { filled, empty: sheet.rows.length - filled, bad }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- errorsOf reads sheet and problems
  }, [sheet, problems])
  // The status bar: what the rows shown come to.
  const bar = useMemo(() => {
    const byUnit = new Map<string, number>()
    let value = 0
    let filled = 0
    for (const r of shown) {
      const q = rowQty(r)
      if (q === null || Number.isNaN(q)) continue
      filled += 1
      const it = byId.get(r.itemId)
      byUnit.set(it?.unit || '—', (byUnit.get(it?.unit || '—') ?? 0) + q)
      if (!noRates) value += q * (n(r.rate) || 0)
    }
    return { byUnit: [...byUnit.entries()], value, filled }
  }, [shown, byId, noRates])

  // Filter choices, each with how many rows have it.
  const tally = <T extends string>(f: (r: SheetRow, it: CountItem) => T[] | T) => {
    const m = new Map<string, number>()
    for (const r of sheet.rows) {
      const it = byId.get(r.itemId)
      if (!it) continue
      for (const v of ([] as T[]).concat(f(r, it))) m.set(v, (m.get(v) ?? 0) + 1)
    }
    return m
  }
  const itemOpts = [...tally((_r, it) => parentKey(it)).entries()].map(([v, c]) => {
    const it = sheet.items.find((i) => parentKey(i) === v)
    return { value: v, label: it?.parent?.name ?? it?.name ?? v, sub: it?.parent?.code ?? it?.code, lines: c }
  })
  const colourOpts = [...tally((_r, it) => it.colour ?? '').entries()].filter(([v]) => v).map(([v, c]) => ({ value: v, label: v, lines: c }))
  const sizeOpts = [...tally((_r, it) => it.size ?? '').entries()]
    .filter(([v]) => v)
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([v, c]) => ({ value: v, label: v, lines: c }))
  const storeOpts = [...tally((r) => storeOf(r, storeId)).entries()].map(([v, c]) => ({ value: v, label: sheet.stores.find((s) => s.id === v)?.name ?? '—', lines: c }))
  const checkOpts = [...tally((r, it) => checksOf(r, it)).entries()].map(([v, c]) => ({ value: v, label: CHECK_WORD[v as Check], lines: c }))
  const filtering = status !== 'ALL' || !!find.trim() || fItem.length + fColour.length + fSize.length + fStore.length + fCheck.length > 0
  const clearFilters = () => {
    setStatus('ALL')
    setFind('')
    setFItem([])
    setFColour([])
    setFSize([])
    setFStore([])
    setFCheck([])
  }

  // ── Moving like a spreadsheet ──
  const cols: Col[] = noRates ? ['store', 'qty'] : ['store', 'qty', 'rate']
  /** A cell's own box: the input itself, or the button of a dropdown cell. */
  const cellBox = (ri: number, col: Col) => {
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-cell="${ri}:${col}"]`)
    if (!el) return null
    return el.matches('input, button') ? el : el.querySelector<HTMLElement>('input, button')
  }
  /** To a cell: a row with no box there (locked, or counted by its rolls) is passed by, in the direction of travel. */
  const focusCell = (ri: number, ci: number, dir: 1 | -1 = 1) => {
    const c = Math.max(0, Math.min(cols.length - 1, ci))
    for (let k = Math.max(0, Math.min(shown.length - 1, ri)); k >= 0 && k < shown.length; k += dir) {
      const box = cellBox(k, cols[c])
      if (box && !(box as HTMLInputElement).disabled) {
        box.focus()
        if (box instanceof HTMLInputElement) box.select()
        box.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
    }
  }
  const onGridKey = (e: React.KeyboardEvent<HTMLTableElement>) => {
    const target = e.target as HTMLElement
    const cell = target.closest<HTMLElement>('[data-cell]')?.getAttribute('data-cell')
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      e.preventDefault()
      return undo()
    }
    if (ctrl && (e.key === 'y' || e.key === 'Y' || ((e.key === 'z' || e.key === 'Z') && e.shiftKey))) {
      e.preventDefault()
      return redo()
    }
    if (!cell) return
    const [rs, col] = cell.split(':') as [string, Col]
    const ri = Number(rs)
    const ci = cols.indexOf(col)
    const input = target instanceof HTMLInputElement ? target : null
    const all = input ? input.selectionStart === 0 && input.selectionEnd === input.value.length : true
    const go = (dr: number, dc: number) => {
      e.preventDefault()
      e.stopPropagation()
      focusCell(ri + dr, ci + dc, dr < 0 ? -1 : 1)
    }
    if (e.key === 'Enter' && !e.altKey && !ctrl) return go(e.shiftKey ? -1 : 1, 0)
    if (e.key === 'ArrowDown' && !e.altKey) return go(1, 0)
    if (e.key === 'ArrowUp' && !e.altKey) return go(-1, 0)
    if (e.key === 'ArrowLeft' && (all || (input && input.selectionStart === 0 && input.selectionEnd === 0))) return go(0, -1)
    if (e.key === 'ArrowRight' && (all || (input && input.selectionStart === input.value.length))) return go(0, 1)
    // Ctrl+D: the cell above, filled down into this one.
    if (ctrl && (e.key === 'd' || e.key === 'D') && (col === 'qty' || col === 'rate')) {
      e.preventDefault()
      const above = shown[ri - 1]
      const here = shown[ri]
      if (above && here && !lockedOf(here)) setRow(here.itemId, { [col]: above[col] } as Partial<SheetRow>)
    }
  }

  /** A block pasted from Excel: each line down the rows shown from this one; Qty then Rate across (locked rows passed by). */
  const pasteDown = (e: React.ClipboardEvent<HTMLInputElement>, from: string, field: 'qty' | 'rate') => {
    const text = e.clipboardData.getData('text')
    if (!/[\r\n\t]/.test(text)) return
    e.preventDefault()
    const lines = text.replace(/\r/g, '').split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    const cells = lines.map((l) => l.split('\t').map((v) => v.trim().replace(/,/g, '')))
    const start = shown.findIndex((r) => r.itemId === from)
    const targets = shown.slice(start).filter((r) => !lockedOf(r))
    const set = new Map<string, Partial<SheetRow>>()
    targets.slice(0, cells.length).forEach((r, i) => {
      const [a, b] = cells[i]
      const patch: Partial<SheetRow> = {}
      if (field === 'qty') {
        if (!r.rolls.length) patch.qty = a ?? ''
        if (b !== undefined && !noRates) patch.rate = b
      } else patch.rate = a ?? ''
      set.set(r.itemId, patch)
    })
    change({ ...sheet, rows: sheet.rows.map((r) => (set.has(r.itemId) ? { ...r, ...set.get(r.itemId) } : r)) })
    setNote(`${set.size} ${set.size === 1 ? 'row' : 'rows'} pasted from ${byId.get(from)?.code ?? 'here'}${cells[0]?.length > 1 && field === 'qty' ? ', Qty and Rate' : ''}. Ctrl+Z undoes it.`)
  }

  /** Copy rate to all colours: this row's rate to the item's other colours in the same size. */
  const copyRate = (row: SheetRow) => {
    const it = byId.get(row.itemId)
    if (!it) return
    const same = (x: CountItem | undefined) => !!x && parentKey(x) === parentKey(it) && (x.size ?? '') === (it.size ?? '')
    const targets = sheet.rows.filter((r) => r.itemId !== row.itemId && same(byId.get(r.itemId)))
    change({ ...sheet, rows: sheet.rows.map((r) => (targets.includes(r) ? { ...r, rate: row.rate } : r)) })
    setNote(`₹${row.rate || '0'} copied to ${targets.length} other ${targets.length === 1 ? 'colour' : 'colours'}${it.size ? ` in ${it.size}` : ''}. Ctrl+Z undoes it.`)
  }
  const copyGroupRates = (groupKey: string) => {
    const inGroup = sheet.rows.filter((r) => parentKey(byId.get(r.itemId)) === groupKey)
    const firstBySize = new Map<string, string>()
    for (const r of inGroup) {
      const z = byId.get(r.itemId)?.size ?? ''
      if (!firstBySize.has(z) && !blank(r.rate)) firstBySize.set(z, r.rate)
    }
    change({ ...sheet, rows: sheet.rows.map((r) => (inGroup.includes(r) && firstBySize.has(byId.get(r.itemId)?.size ?? '') ? { ...r, rate: firstBySize.get(byId.get(r.itemId)?.size ?? '')! } : r)) })
    setNote(`Each size's first rate copied to all its colours. Ctrl+Z undoes it.`)
  }

  const takeUpload = async (file: File) => {
    setBusy('upload')
    setError(null)
    setUpload(null)
    try {
      const r = await api.post<{ data: CheckResult }>('/inventory/opening-stock/count-sheet/check', { file: await asBase64(file), fileName: file.name })
      setUpload(r.data)
      if (!r.data.savedAs && (r.data.items.length || r.data.rolls.length)) {
        const ids = [...new Set([...r.data.items, ...r.data.rolls].map((x) => x.itemId))]
        const got = await api.get<{ data: Loaded }>(`/inventory/opening-stock/count-items?ids=${encodeURIComponent(ids.join(','))}`)
        const qtyOf = new Map(r.data.items.map((x) => [x.itemId, x]))
        const rollsOf = new Map<string, CheckResult['rolls']>()
        for (const x of r.data.rolls) rollsOf.set(x.itemId, [...(rollsOf.get(x.itemId) ?? []), x])
        const next = merge(latest.current, got.data, (row, it) => {
          const q = qtyOf.get(it.id)
          const rs = rollsOf.get(it.id)
          const rate = q?.rate ?? rs?.find((x) => x.rate != null)?.rate ?? null
          return {
            ...row,
            ...(q ? { qty: String(q.qty) } : {}),
            ...(rs ? { rolls: rs.map((x) => ({ key: rollKey(), lot: x.lot, roll: x.roll, metres: String(x.qty) })), qty: '' } : {}),
            ...(rate != null && !noRates ? { rate: String(rate) } : {}),
            ...((q?.storeId ?? rs?.[0]?.storeId) ? { storeId: (q?.storeId ?? rs?.[0]?.storeId)! } : {}),
          }
        })
        change({ ...next, fileHash: r.data.fileHash, fileName: file.name })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Could not read the sheet.')
    } finally {
      setBusy(null)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const head = (col: SortCol | null, label: string, cls = '') => (
    <th className={cn('border-border/70 text-muted-foreground border-b border-r px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide', cls)}>
      {col ? (
        <button
          type="button"
          className="hover:text-foreground inline-flex items-center gap-1 uppercase"
          onClick={() => setSort((s) => (s.col === col ? (s.dir === 1 ? { col, dir: -1 } : { col: 'item', dir: 1 }) : { col, dir: 1 }))}
          title={`Sort by ${label.toLowerCase()}`}
          data-sort={col}
        >
          {label}
          {sort.col === col && !(col === 'item' && sort.dir === 1) && (sort.dir === 1 ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
        </button>
      ) : (
        label
      )}
    </th>
  )
  const td = 'border-border/50 border-b border-r px-1.5 py-1 align-middle'
  const cellInput = 'h-7 w-full rounded-none border-0 bg-transparent px-1.5 text-right text-sm tabular-nums outline-none ring-inset focus:bg-card focus:ring-2 focus:ring-primary/70'
  const colCount = noRates ? 9 : 11

  return (
    <div className="space-y-3" data-count-sheet>
      <Section icon={Boxes} title="Choose what to count" actions={<span className="text-muted-foreground text-xs">Categories, then only the items, colours and sizes you have</span>}>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Categories to choose from">
            <button
              type="button"
              aria-pressed={picked.length === categories.length && categories.length > 0}
              onClick={() => setPicked(picked.length === categories.length ? [] : categories.map((c) => c.id))}
              className={cn('rounded-full border px-3 py-1 text-xs font-medium', picked.length === categories.length && categories.length ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground')}
            >
              All
            </button>
            {categories.map((c) => {
              const on = picked.includes(c.id)
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])}
                  className={cn('rounded-full border px-3 py-1 text-xs', on ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border text-foreground hover:border-primary/50')}
                  data-load-category={c.name}
                >
                  {c.name}
                </button>
              )
            })}
            <button type="button" className="btn-secondary ml-1 h-8 px-3 text-xs" disabled={loading || !picked.length} onClick={() => void showItems(picked)} data-show-items>
              {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />} Show their items
            </button>
          </div>
          <CountPicker
            items={pickerItems}
            loading={loading}
            onSheet={onSheet}
            onAdd={(codes) => {
              const before = latest.current.rows.length
              const next = merge(latest.current, { items: codes })
              change(next)
              // The list folds away, out of the sheet's way: Show their items brings it back for more.
              setPickerItems([])
              setNote(`${next.rows.length - before} ${next.rows.length - before === 1 ? 'row' : 'rows'} added to the count sheet. Show their items again to add more.`)
            }}
          />
          <div className="flex flex-wrap items-start gap-3">
            <div className="relative min-w-[16rem] flex-1">
              <Search size={14} className="text-muted-foreground pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
              <input className="form-input pl-9" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Or find one item by its code or name…" aria-label="Add one item" />
              {query.trim().length >= 2 && (
                <div className="bg-popover border-border absolute left-0 right-0 top-full z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border p-1 shadow-xl">
                  {searching && !hits && <p className="text-muted-foreground px-2 py-2 text-xs">Looking…</p>}
                  {hits?.length === 0 && <p className="text-muted-foreground px-2 py-2 text-xs">No raw material matches “{query.trim()}”.</p>}
                  {(() => {
                    const seen = new Map<string, CountItem[]>()
                    for (const h of hits ?? []) seen.set(h.parent?.id ?? h.id, [...(seen.get(h.parent?.id ?? h.id) ?? []), h])
                    return [...seen.values()].map((group) => {
                      const first = group[0]
                      return (
                        <button
                          key={first.parent?.id ?? first.id}
                          type="button"
                          className="hover:bg-secondary flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm"
                          onClick={() => {
                            setQuery('')
                            // One stock code: straight in. In colours or sizes: to the picker, to choose which.
                            if (group.length === 1) {
                              change(merge(latest.current, { items: group }))
                              setNote(`${first.code} added to the count sheet.`)
                            } else {
                              setPickerItems((cur) => [...cur.filter((x) => !group.some((g) => g.id === x.id)), ...group])
                              setNote(`${first.parent?.name ?? first.name} is in the list above: tick it, then pick its colours and sizes.`)
                            }
                          }}
                        >
                          <span className="min-w-0">
                            <span className="text-foreground block truncate font-medium">{first.parent?.name ?? first.name}</span>
                            <span className="text-muted-foreground block truncate font-mono text-[11px]">
                              {first.parent?.code ?? first.code} · {first.category}
                            </span>
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs">{group.length === 1 ? 'one stock code' : `${group.length} stock codes: choose`}</span>
                        </button>
                      )
                    })
                  })()}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-secondary h-10 text-sm"
                disabled={busy === 'download' || (!sheet.rows.length && !picked.length)}
                title={sheet.rows.length ? 'The rows on the count sheet, with their last rates, to fill offline' : 'Every item of the categories ticked, to fill offline'}
                onClick={async () => {
                  setBusy('download')
                  setError(null)
                  try {
                    if (sheet.rows.length) await download('/inventory/opening-stock/count-sheet', { ids: sheet.rows.map((r) => r.itemId), storeId: storeId || undefined })
                    else await download(`/inventory/opening-stock/count-sheet?categoryIds=${encodeURIComponent(picked.join(','))}&storeId=${encodeURIComponent(storeId)}`)
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Could not make the sheet.')
                  } finally {
                    setBusy(null)
                  }
                }}
                data-download-sheet
              >
                {busy === 'download' ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Download sheet
              </button>
              <button type="button" className="btn-secondary h-10 text-sm" disabled={busy === 'upload'} onClick={() => fileRef.current?.click()} data-upload-sheet>
                {busy === 'upload' ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />} Upload sheet
              </button>
              <input ref={fileRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && void takeUpload(e.target.files[0])} aria-label="The filled count sheet" />
            </div>
          </div>
          {error && (
            <p className="flex items-center gap-1.5 text-sm text-red-400" role="alert">
              <AlertTriangle size={14} /> {error}
            </p>
          )}
          {note && !error && (
            <p className="text-muted-foreground text-xs" role="status">
              {note}
            </p>
          )}
        </div>
      </Section>

      {upload && (
        <section className={cn('glass-card overflow-hidden', upload.savedAs ? 'border-red-500/40' : upload.errors.length ? 'border-amber-500/40' : 'border-emerald-500/30')} aria-label="The uploaded sheet" data-upload-result>
          <div className="border-border flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileSpreadsheet size={15} className="text-primary" />
              {upload.savedAs ? (
                <span className="text-red-400">This sheet was already saved as {upload.savedAs}. Nothing was taken from it.</span>
              ) : (
                <span>
                  {upload.items.length + upload.rolls.length} good {upload.items.length + upload.rolls.length === 1 ? 'row' : 'rows'} put in the count sheet
                  {upload.rolls.length ? ` (${upload.rolls.length} ${upload.rolls.length === 1 ? 'roll' : 'rolls'})` : ''}
                  {upload.errors.length ? ` · ${upload.errors.length} error ${upload.errors.length === 1 ? 'row' : 'rows'} left out` : ' · no errors'}
                </span>
              )}
            </p>
            <button type="button" className="btn-ghost p-1.5" aria-label="Close" onClick={() => setUpload(null)}>
              <X size={15} />
            </button>
          </div>
          {upload.errors.length > 0 && (
            <div className="max-h-56 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-secondary/60 text-muted-foreground">
                  <tr>
                    <th className="px-4 py-1.5 text-left font-medium">Tab · row</th>
                    <th className="px-2 py-1.5 text-left font-medium">Item code</th>
                    <th className="px-2 py-1.5 text-left font-medium">Why it was left out</th>
                  </tr>
                </thead>
                <tbody>
                  {upload.errors.map((e) => (
                    <tr key={`${e.tab}-${e.row}`} className="border-border/50 border-t" data-upload-error>
                      <td className="text-muted-foreground whitespace-nowrap px-4 py-1.5">
                        {e.tab} · {e.row}
                      </td>
                      <td className="px-2 py-1.5 font-mono">{e.code || '—'}</td>
                      <td className="px-2 py-1.5 text-red-400">{e.problem}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!upload.savedAs && <p className="text-muted-foreground px-4 py-2 text-xs">Nothing is saved yet: check the rows below, then Review stock.</p>}
        </section>
      )}

      <Section
        icon={ClipboardList}
        title="Count sheet"
        actions={
          sheet.rows.length ? (
            <span className="flex items-center gap-3 text-xs" data-count-summary>
              <span>
                <b className="text-foreground tabular-nums">{counts.filled}</b> <span className="text-muted-foreground">of {sheet.rows.length} entered</span>
              </span>
              <span className="flex items-center gap-0.5">
                <button type="button" className="btn-ghost p-1.5" onClick={undo} disabled={!past.current.length} title="Undo (Ctrl+Z)" aria-label="Undo">
                  <Undo2 size={14} />
                </button>
                <button type="button" className="btn-ghost p-1.5" onClick={redo} disabled={!future.current.length} title="Redo (Ctrl+Y)" aria-label="Redo">
                  <Redo2 size={14} />
                </button>
              </span>
            </span>
          ) : undefined
        }
      >
        {!sheet.rows.length ? (
          <div className="text-muted-foreground flex flex-col items-center gap-1.5 py-10 text-center text-sm">
            <Boxes size={22} className="text-primary" />
            <p className="text-foreground font-medium">Nothing to count yet</p>
            <p>Tick categories and Show their items, then tick only what you have. Blank means not counted; 0 means counted, none found.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {/* The smart filters. */}
            <div className="flex flex-wrap items-center gap-2" data-count-filters>
              <div role="tablist" aria-label="Show" className="border-border inline-flex rounded-lg border p-0.5">
                {(
                  [
                    ['ALL', 'All', sheet.rows.length],
                    ['FILLED', 'Filled', counts.filled],
                    ['EMPTY', 'Empty', counts.empty],
                    ['ERRORS', 'Errors', counts.bad],
                  ] as Array<[Status, string, number]>
                ).map(([k, label, c]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={status === k}
                    onClick={() => setStatus(k)}
                    className={cn('rounded-md px-2.5 py-1 text-xs font-medium', status === k ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground', k === 'ERRORS' && c > 0 && status !== k && 'text-red-400')}
                    data-count-filter={k}
                  >
                    {label} <span className="tabular-nums">{c}</span>
                  </button>
                ))}
              </div>
              <div className="relative">
                <Search size={12} className="text-muted-foreground pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input className="form-input h-8 w-48 pl-7 text-xs" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search the sheet" aria-label="Search the sheet" data-count-find />
              </div>
              <MultiFilter label="Item" options={itemOpts} selected={fItem} onChange={setFItem} />
              {colourOpts.length > 0 && <MultiFilter label="Colour" options={colourOpts} selected={fColour} onChange={setFColour} />}
              {sizeOpts.length > 0 && <MultiFilter label="Size" options={sizeOpts} selected={fSize} onChange={setFSize} />}
              <MultiFilter label="Store" options={storeOpts} selected={fStore} onChange={setFStore} />
              {checkOpts.length > 0 && <MultiFilter label="Checks" options={checkOpts} selected={fCheck} onChange={setFCheck} />}
              {filtering && (
                <button type="button" className="text-primary text-xs font-medium hover:underline" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>

            <div className="border-border max-h-[70vh] overflow-auto rounded-lg border" data-count-grid>
              <table ref={gridRef} className="w-full min-w-[980px] border-separate border-spacing-0 text-sm" data-grid-arrows onKeyDown={onGridKey}>
                <thead className="bg-secondary sticky top-0 z-20">
                  <tr>
                    <th className="border-border/70 bg-secondary text-muted-foreground sticky left-0 z-30 w-10 border-b border-r px-1 py-1.5 text-center text-[10px] font-semibold">#</th>
                    {head('code', 'Stock code', 'sticky left-10 z-30 bg-secondary text-left')}
                    {head('item', 'Item', 'text-left')}
                    {head('colour', 'Colour', 'text-left')}
                    {head('size', 'Size', 'text-left')}
                    {head('store', 'Store', 'w-44 text-left')}
                    {head('qty', 'Qty', 'w-28 text-right')}
                    {head(null, 'Unit', 'w-12 text-left')}
                    {!noRates && head(null, 'Rate (₹)', 'w-32 text-right')}
                    {!noRates && head('value', 'Value', 'w-28 text-right')}
                    <th className="border-border/70 border-b px-1 py-1.5">
                      <span className="sr-only">More</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={colCount} className="text-muted-foreground px-3 py-6 text-center text-sm">
                        No row matches these filters.{' '}
                        <button type="button" className="text-primary font-medium hover:underline" onClick={clearFilters}>
                          Clear filters
                        </button>
                      </td>
                    </tr>
                  )}
                  {shown.map((row, ri) => {
                    const it = byId.get(row.itemId)
                    if (!it) return null
                    const prev = ri > 0 ? byId.get(shown[ri - 1].itemId) : undefined
                    const newGroup = grouped && parentKey(prev) !== parentKey(it)
                    const gKey = parentKey(it)
                    const groupRows = newGroup ? shown.filter((r) => parentKey(byId.get(r.itemId)) === gKey) : []
                    const firstInEntryStore = newGroup ? byId.get(groupRows.find((r) => !r.storeId)?.itemId ?? '') : undefined
                    const groupWarn = firstInEntryStore && storeId ? storeWarning(firstInEntryStore, storeId) : null
                    const sid = storeOf(row, storeId)
                    const locked = lockedOf(row)
                    const counted = countedIn(it, sid)
                    const errs = errorsOf(row)
                    const ownWarn = row.storeId ? storeWarning(it, sid) : null
                    const q = rowQty(row)
                    const value = q !== null && !Number.isNaN(q) ? q * (n(row.rate) || 0) : null
                    const isLast = isLastRate(row, it)
                    const isStd = !isLast && it.lastRate == null && it.standardRate != null && !blank(row.rate) && Math.abs(n(row.rate) - it.standardRate) < 0.005
                    const rollsOpen = openRolls.has(row.itemId)
                    const label = `${it.code}${it.colour ? ` ${it.colour}` : ''}${it.size ? ` ${it.size}` : ''}`
                    return (
                      <Fragment key={row.itemId}>
                        {newGroup && (
                          <tr>
                            <td colSpan={colCount} className="border-border/70 bg-secondary/50 border-b px-3 py-1">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                <span className="text-foreground text-[13px] font-semibold">{it.parent?.name ?? it.name}</span>
                                <span className="text-muted-foreground font-mono text-[11px]">{it.parent?.code ?? it.code}</span>
                                <span className="text-muted-foreground text-[11px]">{it.category}</span>
                                {groupWarn && (
                                  <span className="warn-text flex items-center gap-1 text-[11px]" data-store-warning>
                                    <AlertTriangle size={11} /> {groupWarn} Change the store on a row, or keep it here.
                                  </span>
                                )}
                                {!noRates && groupRows.length > 1 && (
                                  <button type="button" className="text-primary ml-auto flex items-center gap-1 text-[11px] font-medium hover:underline" onClick={() => copyGroupRates(gKey)}>
                                    <Copy size={11} /> Copy rate to all colours
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                        <tr className={cn('group', errs.length ? 'bg-red-500/5' : 'hover:bg-secondary/30')} data-count-row={it.code}>
                          <td className="border-border/50 bg-card text-muted-foreground sticky left-0 z-10 border-b border-r px-1 text-center text-[10px] tabular-nums">{ri + 1}</td>
                          <td className={cn(td, 'bg-card sticky left-10 z-10')}>
                            <span className="text-foreground font-mono text-xs">{it.code}</span>
                          </td>
                          <td className={cn(td, 'text-muted-foreground max-w-[12rem] truncate text-xs')} title={it.parent?.name ?? it.name}>
                            {it.parent?.name ?? it.name}
                          </td>
                          <td className={td}>
                            {it.colour ? (
                              <span className="flex items-center gap-1.5 text-xs">
                                <ColourDot name={it.colour} /> {it.colour}
                              </span>
                            ) : (
                              <span className="text-muted-foreground text-xs">—</span>
                            )}
                          </td>
                          <td className={cn(td, 'text-xs')}>{it.size ?? <span className="text-muted-foreground">—</span>}</td>
                          <td className={cn(td, 'p-0')}>
                            <span data-cell={`${ri}:store`} className="block">
                              <SmartSelect
                                className={cn('h-7 w-full rounded-none border-0 bg-transparent px-1.5 py-0 text-xs focus:ring-2 focus:ring-primary/70', (ownWarn || (groupWarn && !row.storeId)) && 'text-amber-600')}
                                value={row.storeId || storeId}
                                aria-label={`${label} store`}
                                title={ownWarn ?? undefined}
                                onChange={(e) => setRow(row.itemId, { storeId: e.target.value === storeId ? '' : e.target.value })}
                              >
                                {sheet.stores.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.name}
                                  </option>
                                ))}
                              </SmartSelect>
                            </span>
                          </td>
                          <td className={cn(td, 'p-0 text-right')}>
                            {locked ? (
                              <span className="text-muted-foreground inline-flex items-center gap-1 px-1.5 text-[11px]" title={`Already counted in ${locked.store} on ${locked.number}`}>
                                <Lock size={11} /> Counted
                              </span>
                            ) : row.rolls.length ? (
                              <button type="button" className="text-foreground px-1.5 text-sm font-medium tabular-nums hover:underline" onClick={() => setOpenRolls((s) => new Set(s).add(row.itemId))}>
                                {qtyText(q ?? 0)}
                              </button>
                            ) : (
                              <StepInput
                                decimals={it.decimals !== 0}
                                step={1}
                                wheel={false}
                                className={cn(cellInput, errs.length && 'text-red-400')}
                                value={row.qty}
                                placeholder="—"
                                aria-label={`${label} quantity counted`}
                                data-cell={`${ri}:qty`}
                                onFocus={(e) => e.currentTarget.select()}
                                onValueChange={(v) => setRow(row.itemId, { qty: v }, `${row.itemId}:qty`)}
                                onPaste={(e) => pasteDown(e, row.itemId, 'qty')}
                              />
                            )}
                          </td>
                          <td className={cn(td, 'text-muted-foreground text-xs')}>{it.unit}</td>
                          {!noRates && (
                            <td className={cn(td, 'p-0 text-right')}>
                              <StepInput
                                decimals
                                step={0.01}
                                wheel={false}
                                className={cellInput}
                                value={row.rate}
                                placeholder="No rate"
                                aria-label={`${label} rate`}
                                data-cell={`${ri}:rate`}
                                disabled={!!locked}
                                onFocus={(e) => e.currentTarget.select()}
                                onValueChange={(v) => setRow(row.itemId, { rate: v }, `${row.itemId}:rate`)}
                                onPaste={(e) => pasteDown(e, row.itemId, 'rate')}
                              />
                              {(isLast || isStd) && <span className="text-muted-foreground block px-1.5 pb-0.5 text-[10px] leading-tight">{isLast ? 'last bought' : 'standard rate'}</span>}
                            </td>
                          )}
                          {!noRates && <td className={cn(td, 'text-right text-xs tabular-nums')}>{value === null ? <span className="text-muted-foreground">—</span> : money(value)}</td>}
                          <td className="border-border/50 border-b px-1 py-0.5">
                            <span className="flex items-center justify-end gap-0.5 opacity-60 group-hover:opacity-100">
                              {it.fabric && !locked && (
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  className={cn('btn-ghost h-6 px-1.5 text-[11px]', row.rolls.length && 'text-primary')}
                                  title="Its rolls: lot, roll number and metres, each roll its own sticker"
                                  onClick={() => setOpenRolls((s) => (s.has(row.itemId) ? new Set([...s].filter((x) => x !== row.itemId)) : new Set(s).add(row.itemId)))}
                                >
                                  Rolls{row.rolls.length ? ` ${row.rolls.length}` : ''}
                                </button>
                              )}
                              {!noRates && it.size && (
                                <button type="button" tabIndex={-1} className="btn-ghost p-1" title={`Copy this rate to all colours in ${it.size}`} aria-label={`Copy ${label} rate to all colours in ${it.size}`} onClick={() => copyRate(row)}>
                                  <Copy size={12} />
                                </button>
                              )}
                              <button type="button" tabIndex={-1} className="btn-ghost text-muted-foreground p-1" title="Take it off the sheet" aria-label={`Take ${label} off the sheet`} onClick={() => removeRow(row.itemId)}>
                                <Trash2 size={12} />
                              </button>
                            </span>
                          </td>
                        </tr>
                        {(counted || ownWarn || errs.length > 0) && (
                          <tr>
                            <td colSpan={colCount} className="border-border/50 border-b px-3 py-1">
                              <div className="space-y-1 pl-12 text-[11px]">
                                {counted && (
                                  <div className="flex flex-wrap items-center gap-2" data-count-locked>
                                    <span className="text-muted-foreground flex items-center gap-1">
                                      <Lock size={11} /> Already counted in {counted.store} on {counted.number}.
                                    </span>
                                    <label className="text-foreground flex items-center gap-1.5 font-medium">
                                      <input
                                        type="checkbox"
                                        className="h-3.5 w-3.5"
                                        checked={row.adding}
                                        onChange={(e) => setRow(row.itemId, { adding: e.target.checked, ...(e.target.checked ? {} : { addMore: '', qty: '', rolls: [] }) })}
                                      />
                                      Add more to it
                                    </label>
                                    {row.adding && (
                                      <input
                                        className="form-input h-7 max-w-md flex-1 py-0.5 text-xs"
                                        value={row.addMore}
                                        placeholder="Why: e.g. more rolls found after the first count"
                                        aria-label={`${label}: why more is added`}
                                        onChange={(e) => setRow(row.itemId, { addMore: e.target.value }, `${row.itemId}:why`)}
                                      />
                                    )}
                                  </div>
                                )}
                                {ownWarn && (
                                  <p className="warn-text flex items-center gap-1" data-store-warning>
                                    <AlertTriangle size={11} /> {ownWarn} You can still keep it here.
                                  </p>
                                )}
                                {errs.map((e) => (
                                  <p key={e} className="text-red-400">
                                    {e}
                                  </p>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                        {it.fabric && rollsOpen && !locked && (
                          <tr>
                            <td colSpan={colCount} className="border-border/50 border-b px-3 pb-3 pt-1">
                              <div className="bg-secondary/30 border-border ml-12 rounded-lg border p-2.5" data-rolls={it.code}>
                                <p className="text-muted-foreground mb-2 text-[11px]">{it.code}: one line per roll. Each roll gets its own sticker; paste a column of metres to add many at once.</p>
                                <div className="space-y-1.5">
                                  {row.rolls.map((r, i) => (
                                    <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_8rem_2rem] items-center gap-2">
                                      <input
                                        className="form-input h-8 py-1 text-xs"
                                        value={r.lot}
                                        placeholder="Lot"
                                        aria-label={`${it.code} roll ${i + 1} lot`}
                                        onChange={(e) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, lot: e.target.value } : x)) }, `${r.key}:lot`)}
                                      />
                                      <input
                                        className="form-input h-8 py-1 text-xs"
                                        value={r.roll}
                                        placeholder="Roll no."
                                        aria-label={`${it.code} roll ${i + 1} number`}
                                        onChange={(e) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, roll: e.target.value } : x)) }, `${r.key}:roll`)}
                                      />
                                      <StepInput
                                        decimals
                                        step={1}
                                        wheel={false}
                                        className="form-input h-8 py-1 text-right text-xs tabular-nums"
                                        value={r.metres}
                                        placeholder={it.unit || 'mtr'}
                                        aria-label={`${it.code} roll ${i + 1} ${it.unit || 'metres'}`}
                                        onValueChange={(v) => setRow(row.itemId, { rolls: row.rolls.map((x) => (x.key === r.key ? { ...x, metres: v } : x)) }, `${r.key}:m`)}
                                        onPaste={(e) => {
                                          const text = e.clipboardData.getData('text')
                                          if (!/[\r\n]/.test(text)) return
                                          e.preventDefault()
                                          const values = text
                                            .replace(/\r/g, '')
                                            .split('\n')
                                            .map((v) => v.split('\t')[0].trim().replace(/,/g, ''))
                                            .filter(Boolean)
                                          const rest = row.rolls.slice(i)
                                          const filled = values.map((v, k) => (rest[k] ? { ...rest[k], metres: v } : { key: rollKey(), lot: r.lot, roll: '', metres: v }))
                                          setRow(row.itemId, { qty: '', rolls: [...row.rolls.slice(0, i), ...filled, ...rest.slice(values.length)] })
                                        }}
                                      />
                                      <button type="button" className="btn-ghost text-muted-foreground p-1" aria-label={`Remove roll ${i + 1}`} onClick={() => setRow(row.itemId, { rolls: row.rolls.filter((x) => x.key !== r.key) })}>
                                        <X size={13} />
                                      </button>
                                    </div>
                                  ))}
                                </div>
                                <button
                                  type="button"
                                  className="text-primary mt-2 flex items-center gap-1 text-xs font-medium hover:underline"
                                  onClick={() => setRow(row.itemId, { qty: '', rolls: [...row.rolls, { key: rollKey(), lot: row.rolls[row.rolls.length - 1]?.lot ?? '', roll: '', metres: '' }] })}
                                >
                                  <Plus size={12} /> Add a roll
                                </button>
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
            {/* The status bar, as a spreadsheet's: what the rows shown come to. */}
            <div className="border-border bg-secondary/40 text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-1.5 text-[11px]" data-count-status>
              <span>
                Showing <b className="text-foreground tabular-nums">{shown.length}</b> of {sheet.rows.length} rows
              </span>
              <span>
                <b className="text-foreground tabular-nums">{bar.filled}</b> counted
                {bar.byUnit.map(([u, v]) => (
                  <span key={u}>
                    {' · '}
                    <b className="text-foreground tabular-nums">{qtyText(v)}</b> {u}
                  </span>
                ))}
              </span>
              {!noRates && (
                <span>
                  Value <b className="text-foreground tabular-nums">{money(bar.value)}</b>
                </span>
              )}
              <span className="ml-auto hidden lg:inline">Enter ↓ · Shift+Enter ↑ · Tab → · Ctrl+D fill down · paste a block from Excel · Ctrl+Z undo · Ctrl+Y redo</span>
            </div>
          </div>
        )}
      </Section>
    </div>
  )
}
